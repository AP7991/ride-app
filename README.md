# BrisRide

An Uber-style ride-booking app (rider + driver + admin) built for a small Queensland booked-hire business.
**Runs entirely on free services.** No build step: it's plain HTML/CSS/JS served by GitHub Pages and wrapped for the Play Store.

- **Riders:** search address → upfront price (Standard / XL) → book now or schedule → see driver, car and plate → live driver on map → pay driver directly (PayID / card) → rate.
- **Drivers:** apply with DA + BHSL details → admin approves → go online → hear new requests → accept → navigate (Google Maps app) → arrived / start / complete → earnings after commission. Expired licences block going online; expiry warnings at 30 days; fatigue reminder.
- **Admin:** approve/suspend drivers, all bookings + CSV export (for TMR record keeping), edit fares and commission.
- **Updates:** push to GitHub → every installed copy shows **"Update now"** (or use Menu → *Check for updates*). No Play Store re-upload needed.

| Piece | Free service |
|---|---|
| Hosting | GitHub Pages |
| Login + database + live updates | Firebase Spark plan (Auth + Firestore) |
| Map tiles | OpenStreetMap |
| Address search | Photon (Komoot) |
| Routes, distance, time | OSRM public server |
| Turn-by-turn navigation | Opens the driver's Google Maps app |
| Payments | Direct to driver (PayID / their own card reader) |

---

## 1. Put it online (5 min)

1. Push this folder to a **public** GitHub repo (e.g. `AP7991/ride-app`).
2. Repo → **Settings → Pages** → Source: *Deploy from a branch* → Branch `main`, folder `/ (root)` → Save.
3. After ~1 minute it's live at `https://ap7991.github.io/ride-app/`.

It starts in **DEMO MODE** (orange badge): data stays in that browser only. To try a full trip, open the URL in **two tabs of the same browser** — sign up as a driver in one and a rider in the other (pick *Admin* on a third tab to approve the driver).

## 2. Go live with Firebase (10 min, free)

1. Go to <https://console.firebase.google.com> → **Add project** (Analytics off is fine). You stay on the free **Spark** plan — no card needed.
2. **Build → Authentication → Get started → Email/Password → Enable.**
   Then **Authentication → Settings → Authorized domains → Add** `ap7991.github.io`.
3. **Build → Firestore Database → Create database** → location **australia-southeast1 (Sydney)** → *production mode*.
4. Firestore → **Rules** tab → paste everything in [`firestore.rules`](firestore.rules) → **Publish**.
5. **Project settings (⚙️) → Your apps → Web (`</>`)** → register app → copy the `firebaseConfig` values into [`js/config.js`](js/config.js).
6. Bump `version.json` (e.g. `1.0.1`), commit, push. The demo badge disappears.

**Make yourself admin:** sign up in the app → Firebase console → Firestore → `users` → your document → change `role` to `admin` → reopen the app. *Admin* now appears in the menu.

**Drive yourself:** Menu → *Drive* → *Start driver application* → fill in your DA/BHSL → Menu → *Admin* → *Approve*.

## 3. Publish on Google Play

1. **Play Console account:** <https://play.google.com/console> — one-off US$25.
   - *Personal* accounts must run a **closed test with 12+ testers for 14 days in a row** before going public.
   - *Organisation* accounts skip that but need a D-U-N-S number.
2. **Make the Android package (free):** go to <https://www.pwabuilder.com> → enter your app URL → *Package for stores* → **Android**.
   - Package ID: e.g. `com.brisride.app` · App name: BrisRide
   - Turn **Location delegation ON** (drivers and riders need GPS).
   - Download the zip. It contains the **`.aab`** to upload, a **signing key** (back it up somewhere safe — you can never update the listing without it) and an **`assetlinks.json`**.
3. **Remove the browser bar (asset links):** create another public repo named exactly **`AP7991.github.io`**, add:
   - `.nojekyll` (empty file)
   - `.well-known/assetlinks.json` (the file from PWABuilder)

   Enable Pages on that repo too. Check `https://ap7991.github.io/.well-known/assetlinks.json` loads.
4. Play Console → create app → **Testing → Closed testing** → upload the `.aab`. Fill in:
   - Privacy policy: `https://ap7991.github.io/ride-app/privacy.html` (edit the yellow placeholders first)
   - Account deletion URL: `https://ap7991.github.io/ride-app/delete-account.html`
   - Data safety: collects name, email, phone, precise location, in-app actions; encrypted in transit; not sold; users can request deletion.
   - Content rating questionnaire, target audience **18+**.
5. Get 12 testers opted in, wait 14 days, then *Apply for production*.

You only need a new `.aab` if you change the app **name, icon or package ID**. Everything else updates through GitHub.

## 4. Updating the app

In a Claude session with this repo attached, just describe the change ("make the XL price 1.6x", "add a tip button"). Claude edits the code, bumps `version.json`, and pushes. GitHub Pages redeploys in about a minute and open apps show **Update now**.

If a change touches `firestore.rules`, paste the new rules into the Firebase console again.

## Free-tier limits (when you'd start paying)

- **Firestore:** 50k reads / 20k writes per day. Driver GPS is throttled (every 15 s while moving) — fine for roughly 10–20 drivers. Beyond that, upgrade to Blaze (pay-as-you-go, still cheap).
- **OpenStreetMap tiles / OSRM / Photon** are community servers for light use. If you grow, switch tiles to a free-tier provider (e.g. MapTiler) and self-host OSRM — one-line changes in `js/map.js`.
- **No push notifications while the app is closed** (needs Firebase Cloud Functions = paid plan). Drivers must keep the app open while online; the screen is kept awake automatically.

## Before taking real bookings

- Booking Entity Authorisation (BEA) from TMR, and TMR approval of your vehicle identification sign.
- Fill in the placeholders in `privacy.html` / `delete-account.html` and `supportEmail` in `js/config.js`.
- Check with TMR whether your payment method (PayID vs card reader in the car) triggers the security-camera requirement.
- Public liability insurance before scaling past trusted drivers.

## Project layout

```
index.html            app shell
css/styles.css        all styling
js/config.js          ← settings you edit (Firebase config, app name, timeouts)
js/app.js             screens + logic (rider, driver, admin)
js/pricing.js         default fares + fare calculation
js/map.js             map, address search, routing
js/update.js          "Check for updates"
js/backend-*.js       Firebase backend + on-device demo backend (same functions)
firestore.rules       database security rules
version.json          bump this on every release
sw.js                 offline cache (network-first)
tests/e2e.py          full rider/driver/admin test in headless Chrome
```
