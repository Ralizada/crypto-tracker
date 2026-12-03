# Crypto Tracker (PWA)

A private crypto portfolio, PnL and French tax tracker. It runs entirely in your browser and installs on your iPhone home screen.
It is the web version of the desktop CryptoTaxTracker. It uses the same transaction types and the same form 2086 calculation (art. 150 VH bis CGI).

**Your data never goes to GitHub.** The repository only holds the app's code. Your wallets, transactions and prices are stored on the device where you use the app.
The app only uses **public addresses**. Never enter your recovery phrase anywhere.

## Features
- **Portfolio & PnL:** total value, all-time profit/loss vs euros invested, 24h change, change since your last transaction, unrealized and realized PnL, fees paid, and a value chart (7D / 1M / 3M / YTD / All) with the PnL for each period.
- **Per asset:** amount, value, average cost, unrealized €/%, 24h %, % since your last transaction, realized PnL. Tap a card for details.
- **Sync** for Ethereum, Base (Blockscout), Bitcoin (mempool.space) and Zcash (Blockchair), with daily EUR prices from CoinGecko. Fake look-alike tokens (address poisoning) and spam are dropped.
- **Tax report:** form 2086 lines 211–224, the €305 exemption check, the 31.4% estimate, and a CSV export.
- **Import your desktop database** (`cryptotax.db`), backup/restore as JSON, works offline.

## Put it on GitHub Pages (5 minutes, free)
1. On github.com: **New repository** → name it e.g. `crypto-tracker` → **Public** (GitHub Pages is free only for public repos; that's fine because only code goes there) → Create.
2. **Add file → Upload files** → drag in **everything from this folder** (including the `icons` and `vendor` folders, and the `.nojekyll` file) → Commit.
   - On a Mac, press Cmd+Shift+. in Finder to show `.nojekyll`. If it's missing, the app still works.
3. **Settings → Pages** → Source: *Deploy from a branch* → Branch: `main`, folder `/ (root)` → Save.
4. After about a minute the app is live at `https://<your-username>.github.io/crypto-tracker/`.

With git instead:
```
cd crypto-tracker-pwa
git init && git add . && git commit -m "Crypto tracker PWA"
git branch -M main
git remote add origin https://github.com/<your-username>/crypto-tracker.git
git push -u origin main
```

## Install on your iPhone
1. Open the URL in **Safari** → **Share** → **Add to Home Screen**.
2. Open the app **from the Home Screen icon**. On iPhone the installed app keeps its own data, separate from Safari, so set it up from inside the app.

## First use
**Option A – bring your desktop data:** put `cryptotax.db` (from your CryptoTaxTracker folder) in iCloud Drive or OneDrive.
In the app: **Settings → Import desktop database** → pick the file. Then tap **Sync**.

**Option B – start fresh:** Settings → add your public addresses → **Sync** → in Transactions, tick "Needs attention" and classify each item.
For purchases, enter the total € paid, fees included (from the MoonPay/Ramp receipt).

## Good to know
- **Back up regularly:** Settings → Export backup (.json). Save it to iCloud Drive or OneDrive. If you delete the app, its data is gone.
- **Each device has its own copy.** To move data between your PC and your phone, use Export backup / Restore backup.
- **BNB Chain** has no free data source. Enter those transactions manually (+ Add manually).
- **Prices:** free CoinGecko only gives daily prices for the last 365 days. Prices are saved once downloaded, so sync at least a few times a year. A free CoinGecko demo key (Settings) makes syncing faster.
- **How PnL is calculated:** weighted-average cost per asset. Coins received in a swap get their market value that day as their cost by default (you can switch to "carry over" in Settings). PnL is a performance view. French tax uses the whole-portfolio formula and is shown separately in the Tax tab.
- **Updating the app:** upload the changed files to the repo. The app picks up the new version next time it's opened online. If a change doesn't show, close and reopen it.

This is a helper tool, not tax advice. Check the figures before filing.
