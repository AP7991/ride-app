# Notes for Claude

This is Chubra (formerly BrisRide), an Uber-style booked-hire app for a solo Brisbane operator (rider, driver, admin modes).
Plain static web app on GitHub Pages, wrapped as an Android TWA for Google Play. **No build step, no npm at runtime.**

## Golden rules
1. **Bump `version.json` on every change you push** (semver patch for fixes, minor for features) and write a short
   user-facing `notes` string. That's what triggers "Update now" inside installed apps. It's the single source of truth.
2. Everything must stay **free**: no paid APIs, no keys that bill. Maps = OSM tiles, search = Photon, routing = OSRM,
   backend = Firebase Spark (Auth + Firestore only; no Cloud Functions, no Storage, no phone auth).
3. Keep both backends in sync: `js/backend-firebase.js` and `js/backend-demo.js` expose identical functions.
   If you add a Firestore field or write path, update `firestore.rules` too and **tell the user to re-publish the rules
   in the Firebase console** (rules don't deploy from GitHub).
4. Firestore writes are limited (20k/day free). Don't add frequent writes; driver GPS is already throttled in `startTracking()`.
5. Escape all user text with `esc()` before putting it in HTML.
6. Don't change the app name/icon/manifest `id` casually — those require a new Play Store package.
7. Brand: never reference Uber in names, taglines or styling. Colours: royal blue `#1A3D8F` (primary), sunflower `#FFC53D` (accent),
   sky `#3FA9F5` (secondary), emerald `#10B981` (pickup/online). No black primary buttons (Uber's look).

## Structure
- `js/app.js` — state `S`, `reconcile()` sets up live subscriptions per mode, `render()` draws the bottom sheet.
  Buttons use `data-act="name"` handled by `A.name`. Full-screen pages live in `PAGES`, admin tabs in `ADMIN`.
- Ride lifecycle: `requested → accepted → arrived → in_progress → completed` (or `cancelled`).
  `riderDone` / `driverDone` flags control when each side stops seeing a ride.
- `vendor/firebase.js` is a pre-bundled Firebase v10.12.2 subset (esbuild). If you need another Firebase export,
  rebuild it: `npm i firebase@10.12.2 esbuild`, add the export to an entry file, `esbuild entry.js --bundle --format=esm --minify`.

## Testing
```
python3 -m http.server 8080          # from repo root (demo mode when firebase.apiKey is empty)
python3 tests/e2e.py                 # needs: pip install playwright, and Chrome/Chromium
```
The test fakes Photon/OSRM/tiles, runs admin + driver + rider through a complete trip, cancellation, scheduling,
CSV export, pricing, the update banner and account deletion. Run it before pushing non-trivial changes.
