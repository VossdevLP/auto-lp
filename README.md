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
README.md     this file
index.html    the website (one static page, no build step)
```

The keeper (`keeper/`) is not built yet.

## Run the site locally

```bash
npx serve .
```

Or just open `index.html` in a browser. To host it, point GitHub Pages at the repo root.

## Disclaimer

This is not financial advice. Tokens are risky and can go to zero.
