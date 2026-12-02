# $TOKEN — auto-LP on every buy

$TOKEN launches on **pump.fun**. After it graduates to its **PumpSwap** pool, every buy
adds liquidity back to that pool. The pool gets deeper as people trade.

> Replace `$TOKEN`, `MINT_ADDRESS` and `POOL_ADDRESS` once the token is live.

## How it works

1. **Launch:** the token trades on the pump.fun bonding curve.
2. **Migration:** when the curve completes, pump.fun moves liquidity into a PumpSwap pool.
3. **Auto-LP:** a keeper watches the PumpSwap pool. For each buy it:
   - reads the buy size from the transaction,
   - adds a matching share of liquidity (token + SOL) from the project treasury,
   - burns the LP tokens it receives, so that liquidity can't be pulled.
4. **Funding:** the treasury is refilled from the PumpSwap creator fee on this pool.

PumpSwap is a standard AMM and has no hook into individual swaps, so the "on every buy" step is
done off-chain by the keeper, a few seconds after each buy, not inside the buy transaction itself.
Every LP add and burn is a public transaction you can check on-chain.

## Addresses

| What     | Address        |
| -------- | -------------- |
| Mint     | `MINT_ADDRESS` |
| Pool     | `POOL_ADDRESS` |
| Treasury | `TREASURY`     |

## Repo layout

```
README.md         this file
index.html        the website (one static page, no build step)
keeper/index.ts   the auto-LP keeper
```

## Run the keeper

Needs Node 23.6+ (runs the `.ts` file directly).

```bash
cd keeper && npm install --legacy-peer-deps
```

Dry run: watches the pool and logs what it would add. No keys needed, nothing is sent.

```bash
POOL=POOL_ADDRESS RPC_URL=https://api.mainnet-beta.solana.com node index.ts
```

Send for real on devnet with a test keypair that holds devnet SOL and the token:

```bash
POOL=DEVNET_POOL KEEPER_KEYPAIR=./test.keypair.json SEND=1 node index.ts
```

| Env              | Default  | Meaning                                                   |
| ---------------- | -------- | --------------------------------------------------------- |
| `POOL`           | required | PumpSwap pool address                                     |
| `RPC_URL`        | devnet   | Solana RPC                                                |
| `LP_RATIO`       | `0.1`    | share of each buy's SOL to add as liquidity               |
| `SLIPPAGE`       | `1`      | percent                                                   |
| `KEEPER_KEYPAIR` | none     | treasury keypair JSON (needs SOL + token)                 |
| `SEND`           | off      | `1` to actually send                                      |
| `ALLOW_MAINNET`  | off      | `SEND=1` refuses to run off devnet unless this is `1`     |

Per buy, one transaction deposits `LP_RATIO × buy SOL` plus the matching token amount, then burns
exactly the LP tokens it got. The keeper ignores its own transactions and handles buys one at a time.

### Devnet test (not run yet)

`keeper/devnet-test.ts` sets up a full test on devnet with throwaway wallets in `keeper/.devnet/` (gitignored).
The sending path has not been tested end to end yet. Run this before any mainnet use.

```bash
cd keeper && node devnet-test.ts setup
```

`setup` prints the treasury address if it has no SOL. Devnet's RPC airdrop is closed, so fund it with
2 devnet SOL at https://faucet.solana.com and run `setup` again. It creates a test token and a PumpSwap pool.
Then, in one terminal:

```bash
cd keeper && POOL=$(cat .devnet/pool.txt) KEEPER_KEYPAIR=.devnet/treasury.json SEND=1 node index.ts
```

And in another:

```bash
cd keeper && node devnet-test.ts buy
```

The keeper should log `added + burned: <signature>`.

## Run the site locally

```bash
npx serve .
```

Or just open `index.html` in a browser. To host it, point GitHub Pages at the repo root.

## Disclaimer

This is not financial advice. Tokens are risky and can go to zero.
