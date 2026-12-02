# Running the keeper 24/7

The keeper has to run all the time, so it goes on a small Linux server, not your laptop.

**Before mainnet:** run the devnet test in the README first. The sending code hasn't been tested end to end.

## What you need

| What        | Suggestion                                                    | Cost          |
| ----------- | ------------------------------------------------------------- | ------------- |
| Server      | Hetzner CX22 or DigitalOcean Basic, Ubuntu 24.04              | about $5/month |
| RPC         | Helius, Triton or QuickNode (an account with a mainnet URL)   | free tier to start |
| Treasury    | the wallet that created the token on pump.fun                 | n/a           |

The treasury has to be the token's creator wallet, otherwise the keeper can't collect the creator fee
(it still adds liquidity).

## Security, read this first

- **The server holds the treasury's private key.** Anyone who gets into the server can empty it.
- **Keep only a small amount in the treasury,** enough for a day or two of liquidity adds. Top it up as needed.
- Use a **fresh wallet** that only does this job. Never your main wallet.
- Log in to the server with an **SSH key**, not a password.
- Never paste the private key into a website, chat or "converter". Copy it straight to the server (step 4).

## 1. Create the server

Create an Ubuntu 24.04 server at your provider and add your SSH key when asked. Then, from your Mac:

```bash
ssh root@SERVER_IP
```

## 2. Install Node and create a user (on the server)

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | bash - && apt-get install -y nodejs git
```

```bash
adduser --disabled-password --gecos "" keeper
```

## 3. Get the code (on the server)

```bash
sudo -u keeper git clone https://github.com/VossdevLP/auto-lp.git /home/keeper/auto-lp
```

```bash
cd /home/keeper/auto-lp/keeper && sudo -u keeper npm ci --legacy-peer-deps
```

## 4. Add the treasury key (on the server)

Export the treasury wallet's private key from your wallet app (in Phantom: Settings → Manage Accounts → the
account → Show Private Key). Then on the server:

```bash
sudo -u keeper nano /home/keeper/treasury.json
```

Paste the key (the base58 string from Phantom, or a Solana CLI JSON array both work), save, then lock the file down:

```bash
chmod 600 /home/keeper/treasury.json
```

## 5. Configure (on the server)

```bash
cp /home/keeper/auto-lp/keeper/deploy/keeper.env.example /etc/auto-lp-keeper.env && chmod 600 /etc/auto-lp-keeper.env
```

```bash
nano /etc/auto-lp-keeper.env
```

Set `POOL` (the PumpSwap pool) and `RPC_URL` (your paid RPC URL). Leave `SEND` commented out for now.

## 6. Start it in dry-run (on the server)

```bash
cp /home/keeper/auto-lp/keeper/deploy/auto-lp-keeper.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now auto-lp-keeper
```

Watch the log:

```bash
journalctl -u auto-lp-keeper -f
```

Check that it shows your treasury address, logs `buy …` lines as people buy, and logs a `creator fees …` line
**without** "can't collect".

## 7. Go live

In `/etc/auto-lp-keeper.env`, uncomment `SEND=1` and `ALLOW_MAINNET=1`, then:

```bash
systemctl restart auto-lp-keeper
```

You should now see `added + burned: <signature>` after buys and `collected: <signature>` every 10 minutes.
Check a few signatures on solscan.io.

## Day to day

| Task          | Command                                                                     |
| ------------- | --------------------------------------------------------------------------- |
| Live log      | `journalctl -u auto-lp-keeper -f`                                           |
| Stop / start  | `systemctl stop auto-lp-keeper` / `systemctl start auto-lp-keeper`          |
| Update code   | `cd /home/keeper/auto-lp && sudo -u keeper git pull && systemctl restart auto-lp-keeper` |
| Pause sending | comment out `SEND=1` in `/etc/auto-lp-keeper.env`, then restart             |

The keeper restarts by itself if it crashes or the server reboots, and catches up on buys it missed.
If the treasury runs out of SOL or tokens, deposits fail and show as `failed` in the log until you top it up.
