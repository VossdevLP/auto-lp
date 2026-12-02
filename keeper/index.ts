// Auto-LP keeper: on every buy in a PumpSwap pool, add liquidity from the treasury and burn the LP.
// Dry-run by default. Sending needs KEEPER_KEYPAIR + SEND=1, and only on devnet unless ALLOW_MAINNET=1.
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createBurnInstruction, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { BorshCoder, EventParser } from "@coral-xyz/anchor";
import { OnlinePumpAmmSdk, PUMP_AMM_SDK, PUMP_AMM_PROGRAM_ID, pumpAmmJson } from "@pump-fun/pump-swap-sdk";
import BN from "bn.js";

const env = process.env;
const RPC_URL = env.RPC_URL ?? "https://api.devnet.solana.com";
const POOL = new PublicKey(env.POOL ?? die("set POOL to the PumpSwap pool address"));
const LP_RATIO = Number(env.LP_RATIO ?? "0.1"); // share of each buy's SOL to add as liquidity
const SLIPPAGE = Number(env.SLIPPAGE ?? "1"); // percent
const SEND = env.SEND === "1";

if (SEND && !RPC_URL.includes("devnet") && env.ALLOW_MAINNET !== "1") die("SEND=1 only runs on devnet (set ALLOW_MAINNET=1 to override)");
const keeper = env.KEEPER_KEYPAIR
  ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(env.KEEPER_KEYPAIR, "utf8"))))
  : SEND ? die("SEND=1 needs KEEPER_KEYPAIR (path to a keypair JSON)") : null;
const treasury = keeper?.publicKey ?? Keypair.generate().publicKey; // dry-run: any pubkey works for quoting

const connection = new Connection(RPC_URL, "confirmed");
const sdk = new OnlinePumpAmmSdk(connection);
const parser = new EventParser(PUMP_AMM_PROGRAM_ID, new BorshCoder(pumpAmmJson as any));
const seen = new Set<string>();
let queue = Promise.resolve(); // handle buys one at a time so deposits don't race

console.log(`watching ${POOL.toBase58()} on ${RPC_URL} | ratio ${LP_RATIO} | ${SEND ? "SENDING" : "dry-run"} | treasury ${treasury.toBase58()}`);

connection.onLogs(POOL, ({ signature, err, logs }) => {
  if (err || seen.has(signature)) return;
  seen.add(signature);
  for (const ev of parser.parseLogs(logs)) {
    if (ev.name !== "buyEvent" && ev.name !== "BuyEvent") continue;
    const d = ev.data as any;
    if (!new PublicKey(d.pool).equals(POOL)) continue;
    if (keeper && new PublicKey(d.user).equals(keeper.publicKey)) continue; // never react to ourselves
    const quoteIn = new BN((d.quoteAmountIn ?? d.quote_amount_in).toString());
    queue = queue.then(() => addLiquidity(signature, quoteIn)).catch((e) => console.error(`  ${signature} failed:`, e.message ?? e));
  }
});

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
