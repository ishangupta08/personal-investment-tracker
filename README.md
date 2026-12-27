# Personal Investment Tracker

A private, local-first net-worth tracker for an individual or a family. It tracks mutual funds and SIPs, stocks and ETFs, gold (physical, digital, SGB), EPF, PPF, NPS, bank accounts, FDs, RDs, bonds, real estate and anything else. It includes live prices, stock and fund overlap analysis, and rule-based insights. No AI and no server of ours.

## Status

A personal project, shared as is. Not investment advice.

**Works:** encrypted local vault with PIN and recovery code · all the asset types above · live stock, ETF and gold prices in development · XIRR, CAGR and risk metrics for stocks, with Nifty 500 percentiles · splits and bonuses · overlap analysis · insights · screenshot, PDF and CSV import · optional Google Drive backup.

**Known problems:**

- **Mutual fund NAVs and NAV history don't load at the moment.** mfapi.in stopped allowing browser requests to them, so funds show at cost (or their last saved price) and have no return history or percentiles. Fund search still works.
- **The "Today" gain or loss is wrong.** It compares with a price from several trading days ago. Prices and total gains aren't affected.
- **The development server uses Vite 5.4.10, which has known security problems:** a website you visit while it runs could read files it serves. Run it only when you need it, or upgrade Vite to 5.4.21 or later. Your holdings are in the browser, not on that server.

**Not tested yet:** linking two real Google accounts, a real CAS statement (only sample lines), and a deployed price relay.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests for finance math, encryption, overlap, imports
npm run build      # static site in dist/ (installable as an app on phone and desktop)
```

## How your data is protected

- Everything is stored in the browser's IndexedDB, **encrypted** with AES-256-GCM.
- You open the app with a **6-digit PIN**. The PIN works only together with a non-extractable device key that the browser keeps for this site, so a copied vault can't be opened with the PIN elsewhere. Wrong PINs: 4 free tries, then waits of 30 s doubling up to 8 min, and after 10 PIN unlock is turned off on that device.
- A **recovery code** (shown once at setup) is the only key in backups and Drive files. A 6-digit PIN has just a million combinations, so it never protects anything that leaves the device. Use the recovery code to restore on a new device or if you forget the PIN; you then set a new PIN. If you lose the recovery code and the device, nobody can recover the data.
- **Google Drive backup is optional and off by default.** Turn it on at sign-up or in Settings; turning it off can also move the existing Drive copy to the trash. It uploads only the encrypted file. The app uses the `drive.file` scope, so it can see only files it created or files you pick.
- **Family linking**: each person has a *family file* in their own Drive with a copy of their holdings, encrypted separately for each person they've approved (ECDH P-256 key pairs). Drive shares it read-only per person, and the encryption means only approved members can read it. Settings, keys and backups are never shared.
- The vault auto-locks after 10 idle minutes (configurable).

## Live prices

| Data | Source | Setup |
|---|---|---|
| Mutual fund NAV, fund search, NAV history | mfapi.in (AMFI data) | none (NAVs currently blocked, see [Status](#status)) |
| Stocks, ETFs, gold (COMEX × USD/INR + import duty) | Yahoo Finance | Dev: built-in proxy. Production: deploy `worker/price-relay.js` to Cloudflare Workers (free) and paste the URL in Settings → Live prices |

You can also set a manual gold rate (e.g. your jeweller's rate) in Settings.

## Google Drive setup (about 10 minutes, once, by whoever runs the app)

1. Go to <https://console.cloud.google.com/>, create a project, and note its **project number**.
2. **APIs & Services → Library**: enable **Google Drive API** and **Google Picker API**.
3. **OAuth consent screen**: choose External, add yourself and your partner as **test users**. Testing mode is fine for personal use.
4. **Credentials → Create credentials → OAuth client ID → Web application**. Add your app's address (e.g. `http://localhost:5173` and your hosted URL) under *Authorized JavaScript origins*, and the same address with a trailing slash (e.g. `http://localhost:5173/`) under *Authorized redirect URIs*. The redirect URI is used by "Sign in with Google in this window" when popups are blocked (embedded browsers, installed phone apps). Google can take several minutes to apply it. Copy the **client ID**.
5. **Credentials → Create credentials → API key**. Restrict it to the Picker API and your site's address.
6. Copy `.env.example` to `.env.local`, fill in `VITE_GOOGLE_CLIENT_ID`, `VITE_GOOGLE_API_KEY` and `VITE_GOOGLE_APP_ID` (the project number), and restart `npm run dev`.

The app then offers **Start on this device** or **Continue with Google**. With Google, it looks for a Drive backup (asking for your recovery code to restore it); otherwise it creates a new vault, with a checkbox to also back it up to Drive. Signing in with Google is needed for partner linking, but not for backup to be on.

## Linking with your partner

1. **You:** Family → copy **Your code** (starts with `WV-`) and send it to your partner.
2. **Partner:** Family → paste it into **Enter your partner's code** → **Send request**. Google emails you that a file was shared.
3. **You:** Family → **Check requests**. A Google window lists Personal Investment Tracker files shared with you. Select your partner's file, then **Approve**. Google emails your partner.
4. **Partner:** click **Complete link** next to your name and select your file in the Google window.
5. **You:** press **Refresh**. You're both **Linked**. Use the **Family** switch at the top for combined totals, overlap and insights.

The two Google-window clicks (steps 3 and 4) are how Drive's privacy model grants the app access to one specific file someone shared with you. The app never asks to read your whole Drive. Either of you can **Unlink** at any time; that stops sharing and re-encrypts your file without them.

## Performance and peer percentiles

The **Performance** page shows, for each fund and stock:

- **Your returns:** XIRR (from your transaction dates), CAGR since first purchase, absolute return, and **vs Nifty**: your XIRR minus the XIRR of the same cash flows invested in the Nifty 50 on the same dates.
- **The instrument's track record:** 1Y return, 3Y and 5Y CAGR, volatility (3Y, annualised weekly), max fall from peak (3Y), beta vs Nifty 50 (3Y), and 3Y CAGR minus Nifty 50's.
- **Hover any metric** for its percentile and quartile among **market peers**: funds in the same SEBI category with the same plan (Direct/Regular, Growth), from AMFI's daily scheme list; stocks among the **Nifty 500** (plus their industry). Peer data is computed in your browser and cached for 3 days.

Fund NAV history comes from mfapi.in (AMFI). Stock and index history uses Yahoo's adjusted prices. Demergers aren't always adjusted, so a one-step fall of 35%+ is flagged "⚠ Data jump". Holdings imported from a snapshot (dated today) need real purchase dates before XIRR can be computed.

## Importing from screenshots and PDFs

Import → **From screenshots or PDFs** reads phone screenshots (Zerodha/Kite, Groww, Kuvera, Coin, INDmoney…), holdings PDFs, CAS PDFs and FD receipts, then shows everything in an editable review table before importing.

- Text PDFs are read directly; screenshots and scanned PDFs use **Tesseract OCR running in your browser**. The OCR engine and English language data (a few MB) are downloaded once from the jsDelivr CDN; your files never leave the device.
- Recognised: stock rows (symbol, qty, avg price), fund holdings (units / invested / current), CAS transactions, and FD amount / rate / dates / bank.
- Holdings snapshots are recorded as one purchase on the date you choose, so XIRR is approximate; add individual buys later for accuracy.
- Tip: crop screenshots to the holdings list. Dark-mode screenshots are fine.

## Overlap data

Fund-to-stock overlap needs each fund's portfolio. Load a CSV (`scheme_code, stock_name, weight_pct[, isin, symbol, as_of]`) on the Import page. Fund houses publish these monthly. Same-fund overlap across family members and direct-stock overlap work without it.

## Known limitations

- Stock splits and bonus issues are detected from Yahoo Finance (checked daily) and applied automatically. Yahoo doesn't say whether an event was a split or a bonus, and it sometimes misses BSE-only stocks. Add or ignore events in the stock's editor. Demergers and rights issues are not handled.
- The CAS parser targets the CAMS/KFintech **detailed** statement. It is tested against sample lines, not every statement variant, so review the matches before importing.
- EPF, PPF and NPS have no public live feed. Update balances from your statements; the app reminds you after 4 months.
