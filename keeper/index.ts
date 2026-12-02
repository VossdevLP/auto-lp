// Auto-LP keeper: on every buy in a PumpSwap pool, add liquidity from the treasury and burn the LP.
// Dry-run by default. Sending needs KEEPER_KEYPAIR + SEND=1, and only on devnet unless ALLOW_MAINNET=1.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createBurnInstruction, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { BorshCoder, EventParser } from "@coral-xyz/anchor";
import { OnlinePumpAmmSdk, PUMP_AMM_SDK, PUMP_AMM_PROGRAM_ID, pumpAmmJson } from "@pump-fun/pump-swap-sdk";
import BN from "bn.js";
import bs58 from "bs58";

const env = process.env;
const RPC_URL = env.RPC_URL ?? "https://api.devnet.solana.com";
const POOL = new PublicKey(env.POOL ?? die("set POOL to the PumpSwap pool address"));
const LP_RATIO = Number(env.LP_RATIO ?? "0.1"); // share of each buy's SOL to add as liquidity
const SLIPPAGE = Number(env.SLIPPAGE ?? "1"); // percent
const SEND = env.SEND === "1";

if (SEND && !RPC_URL.includes("devnet") && env.ALLOW_MAINNET !== "1") die("SEND=1 only runs on devnet (set ALLOW_MAINNET=1 to override)");
const keeper = env.KEEPER_KEYPAIR
  ? Keypair.fromSecretKey(readKey(readFileSync(env.KEEPER_KEYPAIR, "utf8").trim()))
  : SEND ? die("SEND=1 needs KEEPER_KEYPAIR (path to a key file)") : null;
// Key file: Solana CLI JSON array, or the base58 string a wallet like Phantom exports.
function readKey(text: string) { return text.startsWith("[") ? Uint8Array.from(JSON.parse(text)) : bs58.decode(text); }
const treasury = keeper?.publicKey ?? Keypair.generate().publicKey; // dry-run: any pubkey works for quoting

const connection = new Connection(RPC_URL, "confirmed");
const sdk = new OnlinePumpAmmSdk(connection);
const parser = new EventParser(PUMP_AMM_PROGRAM_ID, new BorshCoder(pumpAmmJson as any));
// Saved between runs: `cursor` = newest pool tx the catch-up poll has covered, `seen` = txs already handled.
const STATE_FILE = env.STATE_FILE ?? `.keeper-state-${POOL.toBase58()}${SEND ? "" : "-dryrun"}.json`;
const POLL_SECONDS = Number(env.POLL_SECONDS ?? "30");
const saved = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : {};
let cursor: string | undefined = saved.cursor;
const seen = new Set<string>(saved.seen ?? []);
let queue = Promise.resolve(); // handle buys one at a time so deposits don't race

console.log(`watching ${POOL.toBase58()} on ${RPC_URL} | ratio ${LP_RATIO} | ${SEND ? "SENDING" : "dry-run"} | treasury ${treasury.toBase58()}`);

// Live feed for speed; the poll below catches anything it misses (dropped socket, restart).
connection.onLogs(POOL, ({ signature, err, logs }) => { if (!err) handle(signature, logs); });
let polling = false; // one catch-up at a time
const poll = async () => {
  if (polling) return;
  polling = true;
  await catchUp().catch((e) => console.error("catch-up paused, resumes next poll:", e.message ?? e));
  polling = false;
};
await poll();
setInterval(poll, POLL_SECONDS * 1000);

// Refill the treasury from the pool's creator fee. Goes through the same queue as deposits.
const COLLECT_MINUTES = Number(env.COLLECT_MINUTES ?? "10"); // 0 = off
const collect = () => { queue = queue.then(collectFees).catch((e) => console.error("fee collection failed:", e.message ?? e)); };
if (COLLECT_MINUTES > 0) { collect(); setInterval(collect, COLLECT_MINUTES * 60_000); }

async function collectFees() {
  const pool = await sdk.fetchPool(POOL);
  const vault = await sdk.getCoinCreatorVaultBalance(pool.coinCreator, pool.quoteMint);
  const pending = pool.creatorFees.add(vault);
  const ours = pool.coinCreator.equals(treasury);
  console.log(`creator fees for ${pool.coinCreator.toBase58()}: ${sol(pending)} SOL (${sol(pool.creatorFees)} in pool, ${sol(vault)} in vault)` +
    (ours ? "" : " | not the treasury, so the keeper can't collect them"));
  if (!SEND || !keeper || !ours || pending.isZero()) return;

  const ixs = [];
  if (!pool.creatorFees.isZero()) ixs.push(await sdk.sweepCreatorFeeInstruction(POOL, keeper.publicKey)); // pool -> vault
  const state = await sdk.collectCoinCreatorFeeSolanaState(keeper.publicKey, undefined, pool.quoteMint);
  ixs.push(...(await PUMP_AMM_SDK.collectCoinCreatorFee(state, keeper.publicKey))); // vault -> treasury (unwrapped to SOL)
  console.log(`  collected: ${await sendAndConfirmTransaction(connection, new Transaction().add(...ixs), [keeper])}`);
}

async function catchUp() {
  if (!cursor) { // first run: start from now, don't replay the pool's history
    cursor = (await connection.getSignaturesForAddress(POOL, { limit: 1 }))[0]?.signature;
    return save();
  }
  const missed = [];
  for (let before: string | undefined; ; ) { // newest first, paged back to the cursor
    const page = await connection.getSignaturesForAddress(POOL, { until: cursor, before, limit: 1000 });
    missed.push(...page);
    if (page.length < 1000) break;
    before = page[page.length - 1].signature;
  }
  const todo = missed.filter((s) => !s.err && !seen.has(s.signature)).length;
  if (todo) console.log(`catch-up: ${todo} tx missed by the live feed`);
  for (const s of missed.reverse()) { // oldest first; cursor moves per tx so a failure resumes here
    if (!s.err && !seen.has(s.signature)) {
      const tx = await connection.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
      if (tx?.meta?.logMessages) handle(s.signature, tx.meta.logMessages);
      await new Promise((r) => setTimeout(r, 150)); // stay under public RPC rate limits
    }
    cursor = s.signature;
    save();
  }
}

function save() {
  writeFileSync(STATE_FILE, JSON.stringify({ cursor, seen: [...seen].slice(-5000) }));
}

function handle(signature: string, logs: string[]) {
  if (seen.has(signature)) return;
  seen.add(signature);
  save();
  for (const ev of parser.parseLogs(logs)) {
    if (ev.name !== "buyEvent" && ev.name !== "BuyEvent") continue;
    const d = ev.data as any;
    if (!new PublicKey(d.pool).equals(POOL)) continue;
    if (keeper && new PublicKey(d.user).equals(keeper.publicKey)) continue; // never react to ourselves
    const quoteIn = new BN((d.quoteAmountIn ?? d.quote_amount_in).toString());
    queue = queue.then(() => addLiquidity(signature, quoteIn)).catch((e) => console.error(`  ${signature} failed:`, e.message ?? e));
  }
}

async function addLiquidity(buySig: string, quoteIn: BN) {
  const quote = quoteIn.muln(LP_RATIO * 1e6).divn(1e6);
  if (quote.isZero()) return;
  const state = await sdk.liquiditySolanaState(POOL, treasury);
  const { base, lpToken } = PUMP_AMM_SDK.depositAutocompleteBaseAndLpTokenFromQuote(state, quote, SLIPPAGE);
  console.log(`buy ${buySig}: ${sol(quoteIn)} SOL in -> add ${sol(quote)} SOL + ${base.toString()} base units, burn ${lpToken.toString()} LP`);
  if (!SEND || !keeper) return;

  const ixs = await PUMP_AMM_SDK.depositInstructions(state, lpToken, SLIPPAGE);
  ixs.push(createBurnInstruction(state.userPoolTokenAccount, state.pool.lpMint, keeper.publicKey, BigInt(lpToken.toString()), [], TOKEN_2022_PROGRAM_ID));
  const sig = await sendAndConfirmTransaction(connection, new Transaction().add(...ixs), [keeper]);
  console.log(`  added + burned: ${sig}`);
}

function sol(lamports: BN) { return (Number(lamports.toString()) / 1e9).toFixed(4); }
function die(msg: string): never { console.error(msg); process.exit(1); }
