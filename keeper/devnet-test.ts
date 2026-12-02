// Devnet test rig for the keeper. Throwaway test wallets live in keeper/.devnet/ (gitignored).
//   node devnet-test.ts setup   -> test wallets, airdrop, token mint, PumpSwap pool
//   node devnet-test.ts buy     -> a separate buyer wallet buys 0.05 SOL of the token
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo, NATIVE_MINT } from "@solana/spl-token";
import { OnlinePumpAmmSdk, PUMP_AMM_SDK } from "@pump-fun/pump-swap-sdk";
import BN from "bn.js";

const connection = new Connection("https://api.devnet.solana.com", "confirmed");
const sdk = new OnlinePumpAmmSdk(connection);
mkdirSync(".devnet", { recursive: true });
const treasury = wallet("treasury");
const buyer = wallet("buyer");
const send = (ixs: any[], signer: Keypair) => sendAndConfirmTransaction(connection, new Transaction().add(...ixs), [signer]);

if (process.argv[2] === "setup") {
  if ((await connection.getBalance(treasury.publicKey)) < 1.5 * LAMPORTS_PER_SOL) {
    try {
      await connection.confirmTransaction(await connection.requestAirdrop(treasury.publicKey, 2 * LAMPORTS_PER_SOL));
    } catch {
      console.error(`Airdrop refused. Fund ${treasury.publicKey.toBase58()} with 2 devnet SOL at https://faucet.solana.com, then rerun.`);
      process.exit(1);
    }
  }
  const mint = await createMint(connection, treasury, treasury.publicKey, null, 6);
  const ata = await getOrCreateAssociatedTokenAccount(connection, treasury, mint, treasury.publicKey);
  await mintTo(connection, treasury, mint, ata.address, treasury, 1_000_000_000n * 1_000_000n);
  const state = await sdk.createPoolSolanaState(0, treasury.publicKey, mint, NATIVE_MINT);
  await send(await PUMP_AMM_SDK.createPoolInstructions(state, new BN(500_000_000).mul(new BN(1_000_000)), new BN(0.5 * LAMPORTS_PER_SOL)), treasury);
  await send([SystemProgram.transfer({ fromPubkey: treasury.publicKey, toPubkey: buyer.publicKey, lamports: 0.2 * LAMPORTS_PER_SOL })], treasury);
  writeFileSync(".devnet/pool.txt", state.poolKey.toBase58());
  console.log(`mint ${mint.toBase58()}\npool ${state.poolKey.toBase58()}\ntreasury ${treasury.publicKey.toBase58()}`);
} else if (process.argv[2] === "buy") {
  const pool = new PublicKey(readFileSync(".devnet/pool.txt", "utf8"));
  const state = await sdk.swapSolanaState(pool, buyer.publicKey);
  console.log("buy:", await send(await PUMP_AMM_SDK.buyQuoteInput(state, new BN(0.05 * LAMPORTS_PER_SOL), 5), buyer));
} else {
  console.log("usage: node devnet-test.ts setup|buy");
}

function wallet(name: string): Keypair {
  const path = `.devnet/${name}.json`;
  if (!existsSync(path)) writeFileSync(path, JSON.stringify([...Keypair.generate().secretKey]));
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
}
