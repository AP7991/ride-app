import { CONFIG } from './config.js';
import { createBackend } from './data.js';
import * as M from './map.js';
import { DEFAULT_PRICING, AIRPORT_PLACE, quote, commissionOf, mergePricing } from './pricing.js';
import { initUpdates, checkForUpdates, applyUpdate, currentVersion } from './update.js';
import {
  $, $$, esc, money, fmtTime, fmtDate, haversineKm, etaMin, durationText,
  encodeCoords, decodeCoords, thin, toLocalInput, initials,
} from './util.js';

// ============================================================ state
const ACTIVE = ['requested', 'accepted', 'arrived', 'in_progress'];
const freshRider = () => ({ stage: 'home', field: 'dropoff', pickup: null, dropoff: null, route: null, type: 'standard', when: 'now', at: '', notes: '', results: [], quoting: false });

const S = {
  user: null, profile: null, pricing: DEFAULT_PRICING,
  mode: localStorage.getItem('mode') || 'rider',
  myLoc: null,
  driver: null, driverLoaded: false, compliance: null,
  ride: null, upcoming: [], rideDriver: null, nearby: [], rateStars: 0,
  dride: null, dUpcoming: [], open: [], openSeen: null,
  rider: freshRider(),
  signingUp: false, fitKey: null, adminTab: 'drivers',
};
let B = null; // backend

// keyed subscriptions so reconcile() can be called as often as we like
const subs = {};
function ensureSub(key, sig, start) {
  if (subs[key]?.sig === sig) return;
  dropSub(key);
  subs[key] = { sig, unsub: start() };
}
function dropSub(key) { if (subs[key]) { try { subs[key].unsub(); } catch {} delete subs[key]; } }
function dropAllSubs() { Object.keys(subs).forEach(dropSub); }

// ============================================================ small UI helpers
function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show'), ms);
}
function friendlyError(e) {
  const map = {
    'auth/invalid-credential': 'Wrong email or password.',
    'auth/wrong-password': 'Wrong email or password.',
    'auth/user-not-found': 'No account with that email.',
    'auth/email-already-in-use': 'That email already has an account.',
    'auth/weak-password': 'Password must be at least 6 characters.',
    'auth/invalid-email': 'That email address looks wrong.',
    'auth/network-request-failed': 'No internet connection.',
    'auth/too-many-requests': 'Too many attempts. Try again in a few minutes.',
    'permission-denied': "You don't have permission to do that.",
    unavailable: 'Connection problem. Check your internet.',
  };
  return map[e?.code] || e?.message || 'Something went wrong.';
}

let lastSheetHtml = '';
function sheet(html) {
  const el = $('#sheet');
  if (!el || html === lastSheetHtml) return;
  lastSheetHtml = html;
  el.innerHTML = '<div class="handle"></div>' + html;
}

function modal({ title, text = '', okText = 'OK', cancelText = 'Cancel', danger = false, input = null }) {
  return new Promise((resolve) => {
    const m = $('#modal');
    m.innerHTML = `<div class="modal-card">
      <h3>${esc(title)}</h3>${text ? `<p>${text}</p>` : ''}
      ${input ? `<input id="modalInput" type="${input.type || 'text'}" placeholder="${esc(input.placeholder || '')}">` : ''}
      <div class="modal-btns">
        ${cancelText ? `<button class="btn" id="mCancel">${esc(cancelText)}</button>` : ''}
        <button class="btn ${danger ? 'danger' : 'primary'}" id="mOk">${esc(okText)}</button>
      </div></div>`;
    m.hidden = false;
    const done = (v) => { m.hidden = true; m.innerHTML = ''; resolve(v); };
    $('#mOk').onclick = () => done(input ? $('#modalInput').value : true);
    if ($('#mCancel')) $('#mCancel').onclick = () => done(false);
    $('#modalInput')?.focus();
  });
}

function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25].forEach((t) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.25, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.2);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.22);
    });
    navigator.vibrate?.([200, 100, 200]);
  } catch {}
}

const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };
const firstName = () => esc((S.profile?.name || '').split(' ')[0]);
const ratingText = (d) => (d?.ratingCount ? (d.ratingSum / d.ratingCount).toFixed(1) : 'New');
const carText = (c) => esc([c?.colour, c?.make, c?.model].filter(Boolean).join(' '));
const isAdmin = () => S.profile?.role === 'admin';
const rideCommission = (r) => commissionOf(r.fare, r.commissionPct);

// ============================================================ actions (data-act="name")
const A = {};
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const fn = A[el.dataset.act];
  if (!fn) return;
  e.preventDefault();
  if (el.disabled) return;
  const restore = el.tagName === 'BUTTON' && el.classList.contains('primary');
  if (restore) el.disabled = true;
  Promise.resolve(fn(el, e))
    .catch((err) => { console.error(err); toast(friendlyError(err)); })
    .finally(() => { if (restore && el.isConnected) el.disabled = false; });
});

// ============================================================ boot + auth
async function boot() {
  $('#app').innerHTML = `<div class="splash"><div class="brand">${esc(CONFIG.appName)}</div></div>`;
  initUpdates(showUpdateBanner);
  B = await createBackend();
  B.onAuth((u) => handleAuth(u));
  setInterval(() => { if (S.user) render(); }, 30000);
}

async function handleAuth(user) {
  if (S.signingUp) return;
  dropAllSubs();
  stopTracking();
  lastSheetHtml = '';
  Object.assign(S, { user, profile: null, driver: null, driverLoaded: false, compliance: null, ride: null, upcoming: [], dride: null, dUpcoming: [], open: [], openSeen: null, rider: freshRider() });
  if (!user) return renderAuth('signin');
  try {
    S.profile = await B.getProfile(user.uid);
    if (!S.profile) {
      S.profile = { name: user.email.split('@')[0], phone: '', email: user.email, role: 'rider', createdAt: Date.now() };
      await B.createProfile(user.uid, S.profile);
    }
    S.pricing = await B.getPricing();
  } catch (e) { console.error(e); toast(friendlyError(e)); S.profile ||= { name: '', role: 'rider' }; }
  if (!localStorage.getItem('mode')) S.mode = S.profile.role === 'driver' ? 'driver' : 'rider';
  renderShell();
  locate(false);
  reconcile();
  render();
}

function renderAuth(mode) {
  const signup = mode === 'signup';
  $('#app').innerHTML = `<div class="auth">
    <div class="brand">${esc(CONFIG.appName)}</div>
    <p class="muted">${signup ? 'Create your account' : 'Sign in to continue'}</p>
    ${B.mode === 'demo' ? '<div class="note">Demo mode — accounts are saved on this device only.</div>' : ''}
    <form id="authForm" autocomplete="on">
      ${signup ? `<input name="name" placeholder="Full name" required autocomplete="name">
        <input name="phone" type="tel" placeholder="Mobile number" required autocomplete="tel">` : ''}
      <input name="email" type="email" placeholder="Email" required autocomplete="email">
      <input name="password" type="password" placeholder="Password (6+ characters)" required minlength="6" autocomplete="${signup ? 'new-password' : 'current-password'}">
      ${signup ? `<div class="seg">
          <label><input type="radio" name="role" value="rider" checked><span>I want to ride</span></label>
          <label><input type="radio" name="role" value="driver"><span>I want to drive</span></label>
          ${B.mode === 'demo' ? '<label><input type="radio" name="role" value="admin"><span>Admin</span></label>' : ''}
        </div>
        <label class="check"><input type="checkbox" name="agree" required> I agree to the <a href="privacy.html" target="_blank">privacy policy</a></label>` : ''}
      <button class="btn primary big" type="submit">${signup ? 'Create account' : 'Sign in'}</button>
    </form>
    ${signup
      ? `<p>Already have an account? <button class="link" data-act="toSignin">Sign in</button></p>`
      : `<button class="link" data-act="forgot">Forgot password?</button>
         <p>New here? <button class="link" data-act="toSignup">Create an account</button></p>`}
  </div>`;
  $('#authForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      if (signup) {
        S.signingUp = true;
        await B.signUp({ email: f.email.trim(), password: f.password, name: f.name.trim(), phone: f.phone.trim(), role: f.role });
        S.signingUp = false;
        localStorage.setItem('mode', f.role === 'driver' ? 'driver' : 'rider');
        S.mode = f.role === 'driver' ? 'driver' : 'rider';
        await handleAuth(B.currentUser());
      } else {
        await B.signIn(f.email.trim(), f.password);
      }
    } catch (err) {
      S.signingUp = false;
      toast(friendlyError(err));
      btn.disabled = false;
    }
  };
}
A.toSignup = () => renderAuth('signup');
A.toSignin = () => renderAuth('signin');
A.forgot = async () => {
  const email = await modal({ title: 'Reset password', text: "We'll email you a reset link.", okText: 'Send link', input: { type: 'email', placeholder: 'Your email' } });
  if (!email) return;
  await B.resetPassword(email.trim());
  toast('Reset link sent. Check your email.');
};

// ============================================================ shell
function renderShell() {
  $('#app').innerHTML = `
    <div id="map"></div>
    <div id="crosshair" hidden><div class="pin"></div></div>
    <div class="topbar">
      <button class="fab" data-act="openMenu" aria-label="Menu">☰</button>
      <div id="modePill" class="pill"></div>
      <button class="fab" data-act="recenter" aria-label="My location">◎</button>
    </div>
    ${B.mode === 'demo' ? '<div class="demo-flag">DEMO MODE</div>' : ''}
    <div id="sheet" class="sheet"></div>
    <div id="drawerBg" class="drawer-bg" data-act="closeMenu" hidden></div>
    <nav id="drawer" class="drawer" aria-hidden="true"></nav>
    <section id="page" class="page" hidden></section>
    <div id="modal" class="modal" hidden></div>`;
  M.initMap($('#map'), S.myLoc ? [S.myLoc.lat, S.myLoc.lng] : CONFIG.defaultCenter);
  lastSheetHtml = '';
}

function renderDrawer() {
  const d = S.driver;
  $('#drawer').innerHTML = `
    <div class="drawer-head">
      <div class="avatar">${esc(initials(S.profile?.name))}</div>
      <div><b>${esc(S.profile?.name)}</b><small>${esc(S.profile?.email || S.user?.email)}</small></div>
    </div>
    <div class="seg mode-seg">
      <button data-act="setMode" data-m="rider" class="${S.mode === 'rider' ? 'on' : ''}">Ride</button>
      <button data-act="setMode" data-m="driver" class="${S.mode === 'driver' ? 'on' : ''}">Drive</button>
    </div>
    <button class="nav" data-act="page" data-p="trips">🧾 Your trips</button>
    ${d ? '<button class="nav" data-act="page" data-p="earnings">💰 Earnings</button>' : ''}
    <button class="nav" data-act="page" data-p="account">👤 Account</button>
    ${isAdmin() ? '<button class="nav" data-act="page" data-p="admin">🛠️ Admin</button>' : ''}
    <a class="nav" href="privacy.html" target="_blank">🔒 Privacy policy</a>
    <button class="nav" data-act="checkUpdates">⬇️ Check for updates</button>
    <button class="nav" data-act="signOut">↩ Sign out</button>
    <div class="ver">${esc(CONFIG.appName)} v${esc(currentVersion())}${B.mode === 'demo' ? ' · demo' : ''}</div>`;
}
A.openMenu = () => { renderDrawer(); $('#drawer').classList.add('open'); $('#drawerBg').hidden = false; };
A.closeMenu = () => { $('#drawer').classList.remove('open'); $('#drawerBg').hidden = true; };
A.setMode = async (el) => {
  const m = el.dataset.m;
  A.closeMenu();
  if (m === S.mode) return;
  if (S.mode === 'driver' && S.driver?.online) await B.setOnline(S.user.uid, false);
  S.mode = m;
  localStorage.setItem('mode', m);
  S.fitKey = null;
  M.clearRoute(); M.clearMarkersWithPrefix('');
  if (S.myLoc) M.setMarker('me', S.myLoc, 'me');
  reconcile(); render();
};
A.signOut = async () => {
  A.closeMenu();
  if (S.driver?.online) await B.setOnline(S.user.uid, false).catch(() => {});
  await B.signOut();
};
A.recenter = () => locate(true);
A.checkUpdates = async () => {
  A.closeMenu();
  toast('Checking for updates…');
  const r = await checkForUpdates(false);
  if (!r.available) toast(`You're on the latest version (v${currentVersion()}).`);
};
A.applyUpdate = () => applyUpdate();

function showUpdateBanner(info) {
  const b = $('#banner');
  b.innerHTML = `<span>New version ${esc(info.version)} available${info.notes ? ` — ${esc(info.notes)}` : ''}</span>
    <button class="btn small primary" data-act="applyUpdate">Update now</button>`;
  b.hidden = false;
}

// ============================================================ location
function locate(fly) {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(
    (p) => {
      S.myLoc = { lat: p.coords.latitude, lng: p.coords.longitude };
      M.setMarker('me', S.myLoc, 'me');
      if (fly || !S.fitKey) M.fitTo([S.myLoc]);
    },
    () => { if (fly) toast('Turn on location so we can find you.'); },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
  );
}

let watchId = null, lastSent = null, wakeLock = null;
function startTracking() {
  if (watchId != null || !navigator.geolocation) return;
  watchId = navigator.geolocation.watchPosition(
    (p) => {
      const loc = { lat: p.coords.latitude, lng: p.coords.longitude };
      S.myLoc = loc;
      M.setMarker('me', loc, 'me');
      const now = Date.now();
      const moved = lastSent ? haversineKm(loc, lastSent.loc) : 1;
      // Throttled to stay inside Firestore's free 20k writes/day.
      if (!lastSent || (now - lastSent.t > 15000 && moved > 0.03) || now - lastSent.t > 120000) {
        lastSent = { t: now, loc };
        B.updateDriverLocation(S.user.uid, loc).catch(() => {});
      }
    },
    (e) => toast('Location problem: ' + e.message),
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 },
  );
  requestWakeLock();
}
function stopTracking() {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null; lastSent = null;
  wakeLock?.release?.().catch(() => {}); wakeLock = null;
}
async function requestWakeLock() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && watchId != null) requestWakeLock();
});

function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Location is not available on this device.'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => reject(new Error('Please allow location access to continue.')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 },
    );
  });
}

// ============================================================ subscriptions
// Splits a user's open rides into the one happening now and future scheduled ones.
function splitRides(list) {
  const win = CONFIG.scheduledActiveWindowMin * 60000;
  const isFuture = (r) => r.scheduledFor && ['requested', 'accepted'].includes(r.status) && r.scheduledFor - Date.now() > win;
  // Prefer the trip that's actually under way, then newest.
  const rank = { in_progress: 0, arrived: 1, accepted: 2, completed: 3, cancelled: 4, requested: 5 };
  const sorted = [...list].sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || b.createdAt - a.createdAt);
  return {
    current: sorted.find((r) => !isFuture(r)) || null,
    upcoming: sorted.filter(isFuture).sort((a, b) => a.scheduledFor - b.scheduledFor),
  };
}

function reconcile() {
  if (!S.user) return;
  const uid = S.user.uid;
  ensureSub('me', uid, () => B.watchDriver(uid, (d) => {
    const statusChanged = d?.status !== S.driver?.status;
    S.driver = d; S.driverLoaded = true;
    if (statusChanged && d) B.getCompliance(uid).then((c) => { S.compliance = c; render(); });
    reconcile(); render();
  }));

  if (S.mode === 'rider') {
    dropSub('drvRides'); dropSub('open'); stopTracking(); M.clearMarkersWithPrefix('req-');
    ensureSub('riderRides', uid, () => B.watchRiderRides(uid, (list) => {
      const { current, upcoming } = splitRides(list);
      if (current?.id !== S.ride?.id) { S.rateStars = 0; S.fitKey = null; }
      S.ride = current; S.upcoming = upcoming;
      reconcile(); render();
    }));
    const dId = S.ride && S.ride.driverId && ACTIVE.includes(S.ride.status) ? S.ride.driverId : null;
    if (dId) {
      ensureSub('rideDriver', dId, () => B.watchDriver(dId, (d) => { S.rideDriver = d; render(); }));
    } else { dropSub('rideDriver'); S.rideDriver = null; M.clearMarker('driver'); }
    if (!S.ride || S.ride.status === 'requested') {
      ensureSub('nearby', 'on', () => B.watchOnlineDrivers((list) => { S.nearby = list.filter((d) => d.id !== S.user?.uid); drawNearby(); render(); }));
    } else { dropSub('nearby'); S.nearby = []; drawNearby(); }
  } else {
    dropSub('riderRides'); dropSub('rideDriver'); dropSub('nearby'); S.nearby = []; drawNearby(); M.clearMarker('driver');
    const approved = S.driver?.status === 'approved';
    if (approved) {
      ensureSub('drvRides', uid, () => B.watchDriverRides(uid, (list) => {
        const { current, upcoming } = splitRides(list);
        if (current?.id !== S.dride?.id) S.fitKey = null;
        S.dride = current; S.dUpcoming = upcoming;
        reconcile(); render();
      }));
    } else { dropSub('drvRides'); S.dride = null; S.dUpcoming = []; }
    if (approved && S.driver.online && !S.dride) {
      ensureSub('open', 'on', () => B.watchOpenRides((list) => { onOpenRides(list); render(); }));
    } else { dropSub('open'); S.open = []; S.openSeen = null; M.clearMarkersWithPrefix('req-'); }
    if (approved && S.driver.online) startTracking(); else stopTracking();
  }
}

function drawNearby() {
  M.clearMarkersWithPrefix('car-');
  if (S.mode !== 'rider') return;
  S.nearby.filter((d) => d.location && d.id !== S.user?.uid).forEach((d) => M.setMarker('car-' + d.id, d.location, 'car'));
}

function render() {
  if (!$('#sheet')) return;
  const pill = $('#modePill');
  pill.textContent = S.mode === 'driver' ? (S.driver?.online ? '● Online' : 'Driver') : CONFIG.appName;
  pill.classList.toggle('online', !!(S.mode === 'driver' && S.driver?.online));
  if (S.mode === 'rider') renderRider(); else renderDriver();
}

function drawRide(r, who) {
  const pts = [r.pickup, r.dropoff];
  M.setMarker('pickup', r.pickup, 'pickup');
  M.setMarker('dropoff', r.dropoff, 'dropoff');
  M.setRoute(decodeCoords(r.routeCoords));
  const key = r.id + ':' + r.status + ':' + who;
  if (S.fitKey !== key) {
    S.fitKey = key;
    requestAnimationFrame(() => M.fitTo(decodeCoords(r.routeCoords).length ? decodeCoords(r.routeCoords) : pts));
  }
}
function clearRideDrawing() {
  M.clearRoute(); M.clearMarker('pickup'); M.clearMarker('dropoff'); M.clearMarker('driver');
}

// ============================================================ RIDER
function renderRider() {
  const r = S.ride;
  $('#crosshair').hidden = !(!r && S.rider.stage === 'pin');
  if (r) return renderRiderRide(r);
  const st = S.rider.stage;
  if (st === 'home') {
    clearRideDrawing();
    S.fitKey = null;
    return sheet(`
      <h2>${greeting()}, ${firstName()}</h2>
      <button class="search-btn" data-act="startSearch">🔍 <span>Where to?</span></button>
      <div class="chips">
        <button class="chip" data-act="quickAirport">✈️ Brisbane Airport</button>
        <button class="chip" data-act="startSchedule">🕑 Schedule ahead</button>
      </div>
      ${S.upcoming.length ? `<h4>Upcoming</h4>${S.upcoming.map(upcomingCard).join('')}` : ''}
      ${S.nearby.length ? `<p class="muted small">${S.nearby.length} driver${S.nearby.length > 1 ? 's' : ''} online near you</p>` : ''}`);
  }
  if (st === 'search') return renderSearch();
  if (st === 'pin') {
    return sheet(`
      <div class="row"><button class="icon-btn" data-act="backSearch">←</button><h3>Move the map to set ${S.rider.field === 'pickup' ? 'pickup' : 'destination'}</h3></div>
      <button class="btn primary big" data-act="confirmPin">Confirm ${S.rider.field === 'pickup' ? 'pickup' : 'destination'}</button>`);
  }
  if (st === 'quote') return renderQuote();
}

function upcomingCard(r) {
  return `<div class="card">
    <div class="card-top"><b>🕑 ${esc(fmtTime(r.scheduledFor))}</b><span class="tag ${r.status === 'accepted' ? 'ok' : ''}">${r.status === 'accepted' ? 'Driver confirmed' : 'Awaiting driver'}</span></div>
    <div class="line"><span class="dot green"></span>${esc(r.pickup.label)}</div>
    <div class="line"><span class="dot black"></span>${esc(r.dropoff.label)}</div>
    ${r.driverName ? `<div class="muted small">${esc(r.driverName)} · ${carText(r.driverCar)} · ${esc(r.driverCar?.plate)}</div>` : ''}
    <div class="card-bottom"><b>${money(r.fare)}</b><button class="btn small" data-act="cancelRide" data-id="${r.id}">Cancel</button></div>
  </div>`;
}

A.startSearch = () => {
  S.rider = { ...freshRider(), field: 'dropoff' };
  S.rider.stage = 'search';
  if (S.myLoc) S.rider.pickup = { ...S.myLoc, label: 'Current location', current: true };
  render();
  setTimeout(() => $('#inDrop')?.focus(), 50);
};
A.startSchedule = () => { A.startSearch(); S.rider.when = 'later'; };
A.quickAirport = async () => {
  A.startSearch();
  S.rider.dropoff = { ...AIRPORT_PLACE };
  if (!S.rider.pickup) { render(); setTimeout(() => $('#inPickup')?.focus(), 50); toast('Where should we pick you up?'); return; }
  await goQuote();
};
A.backHome = () => { S.rider = freshRider(); render(); };
A.backSearch = () => { S.rider.stage = 'search'; S.rider.route = null; render(); };

function renderSearch() {
  clearRideDrawing();
  const R = S.rider;
  sheet(`
    <div class="row"><button class="icon-btn" data-act="backHome">←</button><h3>Plan your ride</h3></div>
    <div class="route-inputs">
      <div class="ri"><span class="dot green"></span><input id="inPickup" placeholder="Pickup location" value="${esc(R.pickup?.label || '')}" autocomplete="off"></div>
      <div class="ri"><span class="dot black"></span><input id="inDrop" placeholder="Where to?" value="${esc(R.dropoff?.label || '')}" autocomplete="off"></div>
    </div>
    <div class="list">
      <button class="list-item" data-act="useMyLoc">◎ <span>Use my current location for pickup</span></button>
      <button class="list-item" data-act="pinOnMap">📍 <span>Set location on map</span></button>
      <div id="results"></div>
    </div>`);
  const bind = (id, field) => {
    const el = $('#' + id);
    el.onfocus = () => { S.rider.field = field; el.select(); };
    el.oninput = () => {
      clearTimeout(el._t);
      const q = el.value.trim();
      if (q.length < 3) { $('#results').innerHTML = ''; return; }
      el._t = setTimeout(async () => {
        $('#results').innerHTML = '<div class="muted pad">Searching…</div>';
        try {
          S.rider.results = await M.searchPlaces(q, S.myLoc);
          $('#results').innerHTML = S.rider.results.length
            ? S.rider.results.map((p, i) => `<button class="list-item place" data-act="pickResult" data-i="${i}">📍 <span><b>${esc(p.label)}</b><small>${esc(p.area)}</small></span></button>`).join('')
            : '<div class="muted pad">No matches. Try a street or suburb name.</div>';
        } catch {
          $('#results').innerHTML = '<div class="muted pad">Search unavailable. Check your connection or set the location on the map.</div>';
        }
      }, 350);
    };
  };
  bind('inPickup', 'pickup');
  bind('inDrop', 'dropoff');
}

A.pickResult = async (el) => {
  const p = S.rider.results[+el.dataset.i];
  await setPlace(S.rider.field, { lat: p.lat, lng: p.lng, label: p.label });
};
A.useMyLoc = async () => {
  try {
    const loc = await getPosition();
    S.myLoc = loc; M.setMarker('me', loc, 'me');
    await setPlace('pickup', { ...loc, label: 'Current location', current: true });
  } catch (e) { toast(e.message); }
};
A.pinOnMap = () => {
  S.rider.stage = 'pin';
  const p = S.rider[S.rider.field] || S.myLoc;
  if (p) M.getMap().setView([p.lat, p.lng], 16);
  render();
};
A.confirmPin = async () => {
  const c = M.centerOf();
  const label = await M.reverseGeocode(c);
  S.rider.stage = 'search';
  await setPlace(S.rider.field, { ...c, label });
};

async function setPlace(field, place) {
  S.rider[field] = place;
  S.rider.results = [];
  if (S.rider.pickup && S.rider.dropoff) return goQuote();
  S.rider.field = field === 'pickup' ? 'dropoff' : 'pickup';
  S.rider.stage = 'search';
  lastSheetHtml = '';
  render();
  setTimeout(() => $(S.rider.field === 'pickup' ? '#inPickup' : '#inDrop')?.focus(), 50);
}

async function goQuote() {
  const R = S.rider;
  if (R.pickup.current) {
    // Give the driver a real address rather than "Current location".
    M.reverseGeocode(R.pickup).then((label) => { if (S.rider.pickup === R.pickup) { R.pickup = { ...R.pickup, label, current: false }; render(); } });
  }
  R.stage = 'quote';
  R.quoting = true;
  R.route = null;
  render();
  R.route = await M.getRoute(R.pickup, R.dropoff);
  R.quoting = false;
  if (S.rider !== R) return;
  render();
  requestAnimationFrame(() => M.fitTo(R.route.coords));
}

function currentQuote(type) {
  const R = S.rider;
  return quote(S.pricing, { km: R.route.km, min: R.route.min, type: type || R.type, pickup: R.pickup, dropoff: R.dropoff });
}

function renderQuote() {
  const R = S.rider;
  M.setMarker('pickup', R.pickup, 'pickup');
  M.setMarker('dropoff', R.dropoff, 'dropoff');
  if (R.quoting || !R.route) {
    M.clearRoute();
    return sheet(`<div class="row"><button class="icon-btn" data-act="backSearch">←</button><h3>Getting prices…</h3></div><div class="spinner"></div>`);
  }
  M.setRoute(R.route.coords);
  const minAt = toLocalInput(Date.now() + (CONFIG.scheduleMinLeadMin + 1) * 60000);
  const q = currentQuote();
  const typeLabel = S.pricing.types[R.type]?.label || 'Standard';
  sheet(`
    <div class="row"><button class="icon-btn" data-act="backSearch">←</button>
      <div class="trip-sum"><b>${esc(R.pickup.label)}</b> → <b>${esc(R.dropoff.label)}</b>
      <small>${R.route.km.toFixed(1)} km · ${Math.round(R.route.min)} min${R.route.estimated ? ' (estimate)' : ''}</small></div></div>
    <div class="types">
      ${Object.entries(S.pricing.types).map(([k, t]) => `
        <button class="type ${R.type === k ? 'on' : ''}" data-act="selType" data-t="${k}">
          <span class="car">${t.icon || '🚗'}</span>
          <span class="tinfo"><b>${esc(t.label)}</b><small>${t.seats} seats</small></span>
          <b class="price">${money(currentQuote(k).total)}</b>
        </button>`).join('')}
    </div>
    <div class="seg small">
      <button data-act="whenNow" class="${R.when === 'now' ? 'on' : ''}">Now</button>
      <button data-act="whenLater" class="${R.when === 'later' ? 'on' : ''}">Schedule</button>
    </div>
    ${R.when === 'later' ? `<input id="inAt" type="datetime-local" min="${minAt}" value="${esc(R.at || minAt)}">` : ''}
    <input id="inNotes" placeholder="Note for driver (optional) — e.g. gate code, luggage" maxlength="140" value="${esc(R.notes)}">
    <div class="pay">💳 Upfront price${q.airport ? ` incl. ${money(q.airport)} airport fee` : ''}. Pay your driver directly by PayID or card.</div>
    <button class="btn primary big" data-act="requestRide">${R.when === 'later' ? 'Schedule' : 'Request'} ${esc(typeLabel)} · ${money(q.total)}</button>`);
}
function keepQuoteInputs() {
  if ($('#inNotes')) S.rider.notes = $('#inNotes').value;
  if ($('#inAt')) S.rider.at = $('#inAt').value;
}
A.selType = (el) => { keepQuoteInputs(); S.rider.type = el.dataset.t; render(); };
A.whenNow = () => { keepQuoteInputs(); S.rider.when = 'now'; render(); };
A.whenLater = () => { keepQuoteInputs(); S.rider.when = 'later'; render(); };

A.requestRide = async () => {
  keepQuoteInputs();
  const R = S.rider;
  let scheduledFor = null;
  if (R.when === 'later') {
    scheduledFor = new Date(R.at).getTime();
    if (!scheduledFor || scheduledFor < Date.now() + CONFIG.scheduleMinLeadMin * 60000 - 60000) {
      toast(`Scheduled rides must be at least ${CONFIG.scheduleMinLeadMin} minutes ahead.`);
      return;
    }
  }
  if (S.ride) { toast('You already have a ride in progress.'); return; }
  const q = currentQuote();
  const clean = (p) => ({ lat: p.lat, lng: p.lng, label: p.label });
  await B.createRide({
    riderId: S.user.uid,
    riderName: S.profile.name || '',
    riderPhone: S.profile.phone || '',
    pickup: clean(R.pickup),
    dropoff: clean(R.dropoff),
    distanceKm: +R.route.km.toFixed(2),
    durationMin: Math.round(R.route.min),
    routeCoords: encodeCoords(thin(R.route.coords)),
    rideType: R.type,
    fare: q.total,
    fareBreakdown: q,
    commissionPct: S.pricing.commissionPct,
    notes: (R.notes || '').trim(),
    scheduledFor,
    paymentMethod: 'direct',
    status: 'requested',
    driverId: null,
    riderDone: false,
    driverDone: false,
    createdAt: Date.now(),
  });
  S.rider = freshRider();
  if (scheduledFor) toast(`Ride scheduled for ${fmtTime(scheduledFor)}.`);
};

A.cancelRide = async (el) => {
  const id = el.dataset.id || S.ride?.id;
  const ok = await modal({ title: 'Cancel this ride?', okText: 'Yes, cancel', cancelText: 'Keep ride', danger: true });
  if (!ok) return;
  await B.updateRide(id, { status: 'cancelled', cancelledBy: 'rider', cancelledAt: Date.now(), riderDone: true });
};

function driverCard(r, live) {
  const phone = esc(r.driverPhone || '');
  return `<div class="driver-card">
      <div class="avatar">${esc(initials(r.driverName))}</div>
      <div class="dinfo"><b>${esc(r.driverName)}</b> <span class="rating">★ ${ratingText(live) !== 'New' ? ratingText(live) : esc(r.driverRating || 'New')}</span>
        <div class="muted">${carText(r.driverCar)}</div></div>
      <div class="plate">${esc(r.driverCar?.plate || '')}</div>
    </div>
    <div class="actions">
      <a class="btn" href="tel:${phone}">📞 Call</a>
      <a class="btn" href="sms:${phone}">💬 Message</a>
    </div>`;
}

function renderRiderRide(r) {
  drawRide(r, 'rider');
  const live = S.rideDriver;
  if (live?.location && ['accepted', 'arrived', 'in_progress'].includes(r.status)) M.setMarker('driver', live.location, 'car');
  else M.clearMarker('driver');
  const tripLine = `<div class="line"><span class="dot green"></span>${esc(r.pickup.label)}</div><div class="line"><span class="dot black"></span>${esc(r.dropoff.label)}</div>`;

  if (r.status === 'requested') {
    const waited = Date.now() - r.createdAt;
    const limit = r.scheduledFor ? r.scheduledFor + 10 * 60000 : r.createdAt + CONFIG.requestTimeoutMin * 60000;
    if (Date.now() > limit) {
      B.updateRide(r.id, { status: 'cancelled', cancelledBy: 'timeout', cancelledAt: Date.now() }).catch(() => {});
    }
    return sheet(`
      <h3>${r.scheduledFor ? `Scheduled for ${esc(fmtTime(r.scheduledFor))}` : 'Finding your driver…'}</h3>
      ${r.scheduledFor ? '<p class="muted">Waiting for a driver to confirm.</p>' : `<div class="searching"><div class="bar"></div></div><p class="muted small">Searching for ${durationText(waited)} · ${S.nearby.length} driver${S.nearby.length === 1 ? '' : 's'} online</p>`}
      ${tripLine}
      <div class="fare-row"><span>${esc(S.pricing.types[r.rideType]?.label || 'Standard')}</span><b>${money(r.fare)}</b></div>
      <button class="btn danger-outline" data-act="cancelRide" data-id="${r.id}">Cancel request</button>`);
  }
  if (r.status === 'accepted' || r.status === 'arrived' || r.status === 'in_progress') {
    let head;
    if (r.status === 'accepted') {
      if (r.scheduledFor && r.scheduledFor - Date.now() > 15 * 60000) head = `<h3>Driver confirmed for ${esc(fmtTime(r.scheduledFor))}</h3>`;
      else head = `<h3>Your driver is on the way</h3><p class="eta">${live?.location ? `Arriving in about ${etaMin(live.location, r.pickup)} min` : 'Getting driver location…'}</p>`;
    } else if (r.status === 'arrived') {
      head = `<h3>Your driver has arrived</h3><p class="eta">Look for <b>${esc(r.driverCar?.plate || '')}</b></p>`;
    } else {
      head = `<h3>On the way to ${esc(r.dropoff.label)}</h3><p class="eta">${live?.location ? `About ${etaMin(live.location, r.dropoff)} min to go` : ''}</p>`;
    }
    return sheet(`${head}${driverCard(r, live)}${tripLine}
      <div class="fare-row"><span>Pay driver directly</span><b>${money(r.fare)}</b></div>
      ${r.status === 'in_progress'
        ? '<a class="btn danger-outline" href="tel:000">🚨 Emergency 000</a>'
        : `<button class="btn danger-outline" data-act="cancelRide" data-id="${r.id}">Cancel ride</button>`}`);
  }
  if (r.status === 'completed') {
    return sheet(`
      <h2>You've arrived 🎉</h2>
      <div class="fare-big">${money(r.fare)}</div>
      <div class="note">Please pay ${esc(r.driverName)} now${r.driverPayId ? ` — PayID: <b>${esc(r.driverPayId)}</b> <button class="link" data-act="copy" data-v="${esc(r.driverPayId)}">Copy</button>` : ' (PayID or card)'}.</div>
      <h4>How was your trip with ${esc((r.driverName || '').split(' ')[0])}?</h4>
      <div class="stars">${[1, 2, 3, 4, 5].map((n) => `<button data-act="star" data-n="${n}" class="${n <= S.rateStars ? 'on' : ''}" aria-label="${n} stars">★</button>`).join('')}</div>
      <button class="btn primary big" data-act="finishRide">${S.rateStars ? 'Submit rating' : 'Done'}</button>`);
  }
  if (r.status === 'cancelled') {
    const why = r.cancelledBy === 'driver' ? 'Your driver cancelled the trip.' : r.cancelledBy === 'timeout' ? 'No drivers were available. Sorry about that.' : 'This ride was cancelled.';
    return sheet(`<h3>Ride cancelled</h3><p>${why}</p>${tripLine}
      <button class="btn primary big" data-act="rebook">Request again</button>
      <button class="btn" data-act="dismissRide">OK</button>`);
  }
  sheet(`<h3>Ride ${esc(r.status)}</h3><button class="btn" data-act="dismissRide">OK</button>`);
}
A.star = (el) => { S.rateStars = +el.dataset.n; render(); };
A.copy = async (el) => { try { await navigator.clipboard.writeText(el.dataset.v); toast('Copied'); } catch { toast(el.dataset.v); } };
A.finishRide = async () => {
  const r = S.ride;
  if (S.rateStars) {
    await B.updateRide(r.id, { riderRating: S.rateStars, ratedAt: Date.now(), riderDone: true });
    await B.rateDriver(r.driverId, S.rateStars).catch((e) => console.warn(e));
    toast('Thanks for your rating!');
  } else {
    await B.updateRide(r.id, { riderDone: true });
  }
  S.rateStars = 0;
};
A.dismissRide = async () => { await B.updateRide(S.ride.id, { riderDone: true }); };
A.rebook = async () => {
  const r = S.ride;
  await B.updateRide(r.id, { riderDone: true });
  S.rider = { ...freshRider(), pickup: r.pickup, dropoff: r.dropoff, type: r.rideType || 'standard', notes: r.notes || '' };
  await goQuote();
};

// ============================================================ DRIVER
function expiryWarnings() {
  const c = S.compliance;
  if (!c) return { blocking: false, html: '' };
  const items = [['Driver authorisation', c.daExpiry], ['Booked hire service licence', c.bhslExpiry]];
  let blocking = false;
  const html = items.map(([label, exp]) => {
    if (!exp) return '';
    const days = Math.floor((new Date(exp + 'T23:59:59').getTime() - Date.now()) / 86400000);
    if (days < 0) { blocking = true; return `<div class="warn">⛔ Your ${label} expired on ${esc(exp)}. Renew it and update your details before driving.</div>`; }
    if (days <= 30) return `<div class="warn soft">⚠️ Your ${label} expires in ${days} day${days === 1 ? '' : 's'}.</div>`;
    return '';
  }).join('');
  return { blocking, html };
}

function onOpenRides(list) {
  const maxAge = CONFIG.requestTimeoutMin * 60000;
  const seats = S.driver?.car?.seats || 4;
  const visible = list.filter((r) =>
    r.riderId !== S.user.uid &&
    (r.scheduledFor ? r.scheduledFor > Date.now() - 10 * 60000 : Date.now() - r.createdAt < maxAge) &&
    (S.pricing.types[r.rideType]?.seats || 4) <= seats);
  const ids = new Set(visible.map((r) => r.id));
  if (S.openSeen && visible.some((r) => !S.openSeen.has(r.id))) beep();
  S.openSeen = ids;
  const me = S.myLoc;
  S.open = visible.sort((a, b) => {
    if (!!a.scheduledFor !== !!b.scheduledFor) return a.scheduledFor ? 1 : -1;
    if (a.scheduledFor) return a.scheduledFor - b.scheduledFor;
    return me ? haversineKm(me, a.pickup) - haversineKm(me, b.pickup) : a.createdAt - b.createdAt;
  });
  M.clearMarkersWithPrefix('req-');
  S.open.forEach((r) => M.setMarker('req-' + r.id, r.pickup, 'request'));
}

function renderDriver() {
  $('#crosshair').hidden = true;
  const d = S.driver;
  if (!S.driverLoaded) return sheet('<div class="spinner"></div>');
  if (!d) {
    clearRideDrawing();
    return sheet(`<h2>Drive with ${esc(CONFIG.appName)}</h2>
      <p>Keep more of every fare. You'll need a current <b>Booked Hire/Taxi driver authorisation</b> and a <b>booked hire service licence</b> for your vehicle.</p>
      <button class="btn primary big" data-act="page" data-p="driverForm">Start driver application</button>`);
  }
  if (d.status === 'pending') {
    clearRideDrawing();
    return sheet(`<h3>Application under review</h3>
      <p>We're checking your driver authorisation and vehicle licence. You can go online as soon as you're approved.</p>
      <button class="btn" data-act="page" data-p="driverForm">Edit details</button>`);
  }
  if (d.status === 'suspended') {
    clearRideDrawing();
    return sheet(`<h3>Account paused</h3><p>Your driver account is currently suspended. Contact ${esc(CONFIG.supportEmail)}.</p>`);
  }
  if (S.dride) return renderDriverRide(S.dride);
  clearRideDrawing();
  const warn = expiryWarnings();
  const upcoming = S.dUpcoming.length
    ? `<h4>Your upcoming trips</h4>${S.dUpcoming.map((r) => `<div class="card"><div class="card-top"><b>🕑 ${esc(fmtTime(r.scheduledFor))}</b><b>${money(r.fare)}</b></div>
        <div class="line"><span class="dot green"></span>${esc(r.pickup.label)}</div><div class="line"><span class="dot black"></span>${esc(r.dropoff.label)}</div>
        <div class="card-bottom"><span class="muted small">${esc(r.riderName)}</span><button class="btn small" data-act="driverCancel" data-id="${r.id}">Cancel</button></div></div>`).join('')}`
    : '';
  if (!d.online) {
    return sheet(`<h3>You're offline</h3>${warn.html}
      <button class="btn go big" data-act="goOnline" ${warn.blocking ? 'disabled' : ''}>GO ONLINE</button>
      ${upcoming}`);
  }
  const hours = d.onlineSince ? Date.now() - d.onlineSince : 0;
  const fatigue = hours > CONFIG.fatigueWarnHours * 3600000
    ? `<div class="warn">😴 You've been online ${durationText(hours)}. Take a proper break — fatigue rules apply to booked hire drivers.</div>` : '';
  const seatsOk = S.driver?.car?.seats || 4;
  sheet(`
    <div class="status-row"><span class="live-dot"></span><b>You're online</b><small>${durationText(hours)}</small></div>
    ${fatigue}${warn.html}
    <h4>Trip requests ${S.open.length ? `(${S.open.length})` : ''}</h4>
    ${S.open.length ? S.open.map((r) => requestCard(r)).join('') : '<p class="muted">Waiting for requests… Keep the app open and your screen on.</p>'}
    ${upcoming}
    <button class="btn" data-act="goOffline">Go offline</button>
    <p class="muted small">Vehicle: ${carText(d.car)} · ${seatsOk} seats</p>`);
}

function requestCard(r) {
  const away = S.myLoc ? haversineKm(S.myLoc, r.pickup).toFixed(1) + ' km away' : '';
  const net = r.fare - commissionOf(r.fare, r.commissionPct);
  return `<div class="card req">
    <div class="card-top"><b class="fare">${money(r.fare)}</b>
      <span class="tag">${esc(S.pricing.types[r.rideType]?.label || 'Standard')}</span>
      ${r.scheduledFor ? `<span class="tag sched">🕑 ${esc(fmtTime(r.scheduledFor))}</span>` : '<span class="tag ok">Now</span>'}</div>
    <div class="line"><span class="dot green"></span>${esc(r.pickup.label)} <small class="muted">${away}</small></div>
    <div class="line"><span class="dot black"></span>${esc(r.dropoff.label)}</div>
    ${r.notes ? `<div class="muted small">📝 ${esc(r.notes)}</div>` : ''}
    <div class="card-bottom"><small class="muted">${r.distanceKm} km · ${r.durationMin} min · you earn ${money(net)}</small>
      <button class="btn primary small" data-act="accept" data-id="${r.id}">Accept</button></div>
  </div>`;
}

A.goOnline = async () => {
  const warn = expiryWarnings();
  if (warn.blocking) { toast('Update your expired documents first.'); return; }
  let loc;
  try { loc = await getPosition(); } catch (e) { toast(e.message); return; }
  S.myLoc = loc;
  M.setMarker('me', loc, 'me');
  M.fitTo([loc]);
  await B.setOnline(S.user.uid, true, loc);
  beep(); // unlocks audio so request alerts can play later
};
A.goOffline = async () => { await B.setOnline(S.user.uid, false); };

A.accept = async (el) => {
  const d = S.driver;
  await B.acceptRide(el.dataset.id, {
    driverName: d.name || S.profile.name,
    driverPhone: d.phone || S.profile.phone || '',
    driverCar: { make: d.car?.make || '', model: d.car?.model || '', colour: d.car?.colour || '', plate: d.car?.plate || '' },
    driverPayId: d.payId || '',
    driverRating: ratingText(d),
  });
  toast('Trip accepted');
};

function renderDriverRide(r) {
  drawRide(r, 'driver');
  const phone = esc(r.riderPhone || '');
  const contact = `<div class="actions"><a class="btn" href="tel:${phone}">📞 Call</a><a class="btn" href="sms:${phone}">💬 Message</a></div>`;
  const notes = r.notes ? `<div class="note">📝 ${esc(r.notes)}</div>` : '';
  const fareRow = `<div class="fare-row"><span>${esc(S.pricing.types[r.rideType]?.label || 'Standard')} · ${r.distanceKm} km</span><b>${money(r.fare)}</b></div>`;
  if (r.status === 'accepted') {
    return sheet(`<h3>Pick up ${esc(r.riderName)}</h3>
      ${r.scheduledFor ? `<p class="eta">Scheduled for ${esc(fmtTime(r.scheduledFor))}</p>` : ''}
      <div class="line big"><span class="dot green"></span>${esc(r.pickup.label)}</div>
      ${notes}
      <a class="btn" href="${M.navUrl(r.pickup)}" target="_blank" rel="noopener">🧭 Navigate to pickup</a>
      ${contact}${fareRow}
      <button class="btn primary big" data-act="tripStatus" data-s="arrived">I've arrived</button>
      <button class="btn danger-outline" data-act="driverCancel" data-id="${r.id}">Cancel trip</button>`);
  }
  if (r.status === 'arrived') {
    const waited = r.arrivedAt ? durationText(Date.now() - r.arrivedAt) : '';
    return sheet(`<h3>Waiting for ${esc(r.riderName)}</h3><p class="eta">Arrived ${waited} ago</p>
      ${notes}${contact}${fareRow}
      <button class="btn primary big" data-act="tripStatus" data-s="in_progress">Start trip</button>
      <button class="btn danger-outline" data-act="driverCancel" data-id="${r.id}">Rider didn't show — cancel</button>`);
  }
  if (r.status === 'in_progress') {
    return sheet(`<h3>Drop off ${esc(r.riderName)}</h3>
      <div class="line big"><span class="dot black"></span>${esc(r.dropoff.label)}</div>
      <a class="btn" href="${M.navUrl(r.dropoff)}" target="_blank" rel="noopener">🧭 Navigate to drop-off</a>
      ${fareRow}
      <button class="btn primary big" data-act="tripStatus" data-s="completed">Complete trip</button>`);
  }
  if (r.status === 'completed') {
    return sheet(`<h2>Collect ${money(r.fare)}</h2>
      <p>Ask ${esc(r.riderName)} to pay by PayID${S.driver?.payId ? ` (<b>${esc(S.driver.payId)}</b>)` : ''} or card.</p>
      <div class="fare-row"><span>Commission (${r.commissionPct}%)</span><b>−${money(rideCommission(r))}</b></div>
      <div class="fare-row"><span>You keep</span><b>${money(r.fare - rideCommission(r))}</b></div>
      <button class="btn primary big" data-act="paymentReceived">Payment received</button>`);
  }
  if (r.status === 'cancelled') {
    return sheet(`<h3>Trip cancelled</h3><p>${r.cancelledBy === 'rider' ? `${esc(r.riderName)} cancelled the trip.` : 'This trip was cancelled.'}</p>
      <button class="btn primary big" data-act="driverDismiss">OK</button>`);
  }
  sheet(`<h3>Trip ${esc(r.status)}</h3><button class="btn" data-act="driverDismiss">OK</button>`);
}

A.tripStatus = async (el) => {
  const r = S.dride, s = el.dataset.s, now = Date.now();
  const patch = { status: s };
  if (s === 'arrived') patch.arrivedAt = now;
  if (s === 'in_progress') patch.startedAt = now;
  if (s === 'completed') {
    const ok = await modal({ title: 'Complete this trip?', text: `Fare: <b>${money(r.fare)}</b>`, okText: 'Complete' });
    if (!ok) return;
    patch.completedAt = now;
    patch.commission = commissionOf(r.fare, r.commissionPct);
  }
  await B.updateRide(r.id, patch);
};
A.driverCancel = async (el) => {
  const reason = await modal({ title: 'Cancel this trip?', text: 'The rider will be told straight away.', okText: 'Cancel trip', cancelText: 'Back', danger: true, input: { placeholder: 'Reason (optional)' } });
  if (reason === false) return;
  await B.updateRide(el.dataset.id, { status: 'cancelled', cancelledBy: 'driver', cancelReason: reason || '', cancelledAt: Date.now(), driverDone: true });
};
A.paymentReceived = async () => { await B.updateRide(S.dride.id, { driverDone: true, paidAt: Date.now() }); toast('Nice one! Back to finding trips.'); };
A.driverDismiss = async () => { await B.updateRide(S.dride.id, { driverDone: true }); };

// ============================================================ PAGES
A.page = (el) => { A.closeMenu(); openPage(el.dataset.p); };
A.closePage = () => { const p = $('#page'); if (p) { p.hidden = true; p.innerHTML = ''; } };

async function openPage(name) {
  const p = $('#page');
  const titles = { trips: 'Your trips', earnings: 'Earnings', account: 'Account', admin: 'Admin', driverForm: 'Driver details' };
  p.innerHTML = `<header><button class="icon-btn" data-act="closePage">←</button><h2>${titles[name] || ''}</h2></header><div class="page-body" id="pageBody"><div class="spinner"></div></div>`;
  p.hidden = false;
  try { await PAGES[name](); } catch (e) { console.error(e); $('#pageBody').innerHTML = `<p class="warn">${esc(friendlyError(e))}</p>`; }
}

const statusLabel = (s) => ({ requested: 'Requested', accepted: 'Accepted', arrived: 'Driver arrived', in_progress: 'In progress', completed: 'Completed', cancelled: 'Cancelled' }[s] || s);

const PAGES = {
  async trips() {
    const list = await B.listRides({ riderId: S.user.uid });
    $('#pageBody').innerHTML = list.length ? list.map((r) => `<div class="card">
      <div class="card-top"><b>${esc(fmtTime(r.scheduledFor || r.createdAt))}</b><span class="tag ${r.status === 'completed' ? 'ok' : ''}">${statusLabel(r.status)}</span></div>
      <div class="line"><span class="dot green"></span>${esc(r.pickup.label)}</div>
      <div class="line"><span class="dot black"></span>${esc(r.dropoff.label)}</div>
      <div class="card-bottom"><span class="muted small">${r.driverName ? esc(r.driverName) + ' · ' + esc(r.driverCar?.plate || '') : ''}${r.riderRating ? ' · ' + '★'.repeat(r.riderRating) : ''}</span><b>${money(r.fare)}</b></div>
    </div>`).join('') : '<p class="muted">No trips yet.</p>';
  },

  async earnings() {
    const list = (await B.listRides({ driverId: S.user.uid })).filter((r) => r.status === 'completed');
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
    const weekAgo = Date.now() - 7 * 86400000;
    const sum = (arr) => arr.reduce((a, r) => ({ fare: a.fare + r.fare, com: a.com + rideCommission(r), n: a.n + 1 }), { fare: 0, com: 0, n: 0 });
    const block = (label, s) => `<div class="stat"><small>${label}</small><b>${money(s.fare - s.com)}</b><small>${s.n} trips · ${money(s.fare)} fares</small></div>`;
    $('#pageBody').innerHTML = `<div class="stats">
        ${block('Today', sum(list.filter((r) => r.completedAt >= startOfDay.getTime())))}
        ${block('Last 7 days', sum(list.filter((r) => r.completedAt >= weekAgo)))}
        ${block('All time', sum(list))}
      </div>
      <p class="muted small">Amounts after ${S.pricing.commissionPct}% commission. Remember: rideshare drivers must register for GST from their first dollar.</p>
      ${list.map((r) => `<div class="card"><div class="card-top"><b>${esc(fmtTime(r.completedAt))}</b><b>${money(r.fare - rideCommission(r))}</b></div>
        <div class="muted small">${esc(r.pickup.label)} → ${esc(r.dropoff.label)} · fare ${money(r.fare)}</div></div>`).join('')}`;
  },

  async account() {
    const pr = S.profile;
    $('#pageBody').innerHTML = `
      <form id="accForm" class="form">
        <label>Name<input name="name" value="${esc(pr.name)}" required></label>
        <label>Mobile<input name="phone" type="tel" value="${esc(pr.phone)}" required></label>
        <label>Email<input value="${esc(pr.email || S.user.email)}" disabled></label>
        <button class="btn primary" type="submit">Save</button>
      </form>
      ${S.driver ? '<button class="btn" data-act="page" data-p="driverForm">Edit driver & vehicle details</button>' : ''}
      <hr>
      <p class="muted small">Version ${esc(currentVersion())}${B.mode === 'demo' ? ' · demo mode' : ''}</p>
      <button class="btn" data-act="checkUpdates">Check for updates</button>
      <a class="btn" href="privacy.html" target="_blank">Privacy policy</a>
      <button class="btn danger-outline" data-act="deleteAccount">Delete my account</button>`;
    $('#accForm').onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      const patch = { name: f.name.trim(), phone: f.phone.trim() };
      await B.updateProfile(S.user.uid, patch).catch((err) => toast(friendlyError(err)));
      Object.assign(S.profile, patch);
      toast('Saved');
    };
  },

  async driverForm() {
    const d = S.driver || {};
    const c = (await B.getCompliance(S.user.uid)) || {};
    const car = d.car || {};
    $('#pageBody').innerHTML = `
      <form id="drvForm" class="form">
        <h4>You</h4>
        <label>Full name (as on licence)<input name="name" value="${esc(d.name || S.profile.name)}" required></label>
        <label>Mobile<input name="phone" type="tel" value="${esc(d.phone || S.profile.phone)}" required></label>
        <label>PayID for rider payments (phone, email or ABN)<input name="payId" value="${esc(d.payId || '')}" placeholder="e.g. 0412 345 678"></label>
        <h4>Vehicle</h4>
        <div class="two"><label>Make<input name="make" value="${esc(car.make)}" required placeholder="Toyota"></label>
        <label>Model<input name="model" value="${esc(car.model)}" required placeholder="Camry Hybrid"></label></div>
        <div class="two"><label>Colour<input name="colour" value="${esc(car.colour)}" required placeholder="White"></label>
        <label>Year<input name="year" type="number" min="2000" max="2035" value="${esc(car.year)}" required></label></div>
        <div class="two"><label>Number plate<input name="plate" value="${esc(car.plate)}" required style="text-transform:uppercase"></label>
        <label>Passenger seats<select name="seats">${[4, 5, 6, 7].map((n) => `<option ${+car.seats === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>
        <h4>Queensland compliance</h4>
        <div class="two"><label>Driver authorisation no.<input name="daNumber" value="${esc(c.daNumber)}" required></label>
        <label>DA expiry<input name="daExpiry" type="date" value="${esc(c.daExpiry)}" required></label></div>
        <div class="two"><label>BHSL no.<input name="bhslNumber" value="${esc(c.bhslNumber)}" required></label>
        <label>BHSL expiry<input name="bhslExpiry" type="date" value="${esc(c.bhslExpiry)}" required></label></div>
        <label class="check"><input type="checkbox" required ${c.declared ? 'checked' : ''} name="declared"> I hold a current Booked Hire/Taxi driver authorisation, and this vehicle has a current BHSL, certificate of inspection, booked-hire CTP and approved signage.</label>
        <p class="muted small">Saving sends your details for review. You can't go online until they're approved.</p>
        <button class="btn primary big" type="submit">${S.driver ? 'Save & resubmit' : 'Submit application'}</button>
      </form>`;
    $('#drvForm').onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      const btn = e.target.querySelector('button[type=submit]');
      btn.disabled = true;
      try {
        await B.saveDriverApplication(
          S.user.uid,
          {
            name: f.name.trim(), phone: f.phone.trim(), payId: f.payId.trim(),
            car: { make: f.make.trim(), model: f.model.trim(), colour: f.colour.trim(), year: +f.year, plate: f.plate.trim().toUpperCase(), seats: +f.seats },
          },
          { daNumber: f.daNumber.trim(), daExpiry: f.daExpiry, bhslNumber: f.bhslNumber.trim(), bhslExpiry: f.bhslExpiry, declared: true },
          !S.driver,
        );
        S.compliance = await B.getCompliance(S.user.uid);
        if (S.profile.role === 'rider') S.profile.role = 'driver';
        toast('Submitted for review');
        A.closePage();
        if (S.mode !== 'driver') { S.mode = 'driver'; localStorage.setItem('mode', 'driver'); reconcile(); render(); }
      } catch (err) { toast(friendlyError(err)); btn.disabled = false; }
    };
  },

  async admin() {
    if (!isAdmin()) { $('#pageBody').innerHTML = '<p>Admins only.</p>'; return; }
    const tab = S.adminTab;
    const tabs = ['drivers', 'rides', 'pricing'].map((t) => `<button data-act="adminTab" data-t="${t}" class="${tab === t ? 'on' : ''}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('');
    $('#pageBody').innerHTML = `<div class="seg">${tabs}</div><div id="adminBody"><div class="spinner"></div></div>`;
    await ADMIN[tab]();
  },
};
A.adminTab = async (el) => { S.adminTab = el.dataset.t; await PAGES.admin(); };

const ADMIN = {
  async drivers() {
    const list = await B.listDrivers();
    const order = { pending: 0, approved: 1, suspended: 2 };
    list.sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3));
    const comps = await Promise.all(list.map((d) => B.getCompliance(d.id).catch(() => null)));
    const exp = (dt) => {
      if (!dt) return '—';
      const days = Math.floor((new Date(dt + 'T23:59:59') - Date.now()) / 86400000);
      return `${esc(dt)}${days < 0 ? ' <b class="bad">EXPIRED</b>' : days <= 30 ? ` <b class="bad">${days}d</b>` : ''}`;
    };
    $('#adminBody').innerHTML = list.length ? list.map((d, i) => {
      const c = comps[i] || {};
      return `<div class="card">
        <div class="card-top"><b>${esc(d.name)}</b><span class="tag ${d.status === 'approved' ? 'ok' : d.status === 'pending' ? 'sched' : ''}">${esc(d.status)}${d.online ? ' · online' : ''}</span></div>
        <div class="small">${esc(d.phone)} · PayID ${esc(d.payId || '—')} · ★ ${ratingText(d)}</div>
        <div class="small">${carText(d.car)} ${esc(d.car?.year || '')} · <b>${esc(d.car?.plate || '')}</b> · ${esc(d.car?.seats || '')} seats</div>
        <div class="small">DA <b>${esc(c.daNumber || '—')}</b> exp ${exp(c.daExpiry)}</div>
        <div class="small">BHSL <b>${esc(c.bhslNumber || '—')}</b> exp ${exp(c.bhslExpiry)}</div>
        <p class="muted small">Check DA and BHSL with TMR before approving.</p>
        <div class="card-bottom">
          ${d.status !== 'approved' ? `<button class="btn small primary" data-act="setDriverStatus" data-id="${d.id}" data-s="approved">Approve</button>` : ''}
          ${d.status !== 'suspended' ? `<button class="btn small" data-act="setDriverStatus" data-id="${d.id}" data-s="suspended">Suspend</button>` : ''}
        </div></div>`;
    }).join('') : '<p class="muted">No driver applications yet.</p>';
  },

  async rides() {
    const list = await B.listRides({ max: 500 });
    S.adminRides = list;
    const done = list.filter((r) => r.status === 'completed');
    const total = done.reduce((a, r) => a + r.fare, 0);
    const com = done.reduce((a, r) => a + rideCommission(r), 0);
    $('#adminBody').innerHTML = `
      <div class="stats">
        <div class="stat"><small>Bookings</small><b>${list.length}</b></div>
        <div class="stat"><small>Completed fares</small><b>${money(total)}</b></div>
        <div class="stat"><small>Your commission</small><b>${money(com)}</b></div>
      </div>
      <button class="btn" data-act="exportCsv">⬇️ Export CSV (TMR records)</button>
      <div class="table-wrap"><table>
        <tr><th>Booked</th><th>Rider</th><th>Driver</th><th>From</th><th>To</th><th>km</th><th>Fare</th><th>Status</th></tr>
        ${list.map((r) => `<tr><td>${esc(fmtTime(r.createdAt))}</td><td>${esc(r.riderName)}</td><td>${esc(r.driverName || '')}<br><small>${esc(r.driverCar?.plate || '')}</small></td>
          <td>${esc(r.pickup.label)}</td><td>${esc(r.dropoff.label)}</td><td>${r.distanceKm}</td><td>${money(r.fare)}</td><td>${statusLabel(r.status)}</td></tr>`).join('')}
      </table></div>`;
  },

  async pricing() {
    const p = S.pricing = await B.getPricing();
    const f = (k, label, step = '0.01') => `<label>${label}<input name="${k}" type="number" step="${step}" min="0" value="${p[k]}" required></label>`;
    $('#adminBody').innerHTML = `<form id="priceForm" class="form">
      <div class="two">${f('base', 'Base fare $')}${f('perKm', 'Per km $')}</div>
      <div class="two">${f('perMin', 'Per minute $')}${f('minFare', 'Minimum fare $')}</div>
      <div class="two">${f('bookingFee', 'Booking fee $')}${f('airportFee', 'Airport fee $')}</div>
      <div class="two">${f('commissionPct', 'Commission %', '0.5')}<label>XL multiplier<input name="xlMult" type="number" step="0.05" min="1" value="${p.types.xl.mult}"></label></div>
      <p class="muted small">Example 10 km / 15 min Standard trip: <b>${money(quote(p, { km: 10, min: 15, type: 'standard' }).total)}</b></p>
      <button class="btn primary" type="submit">Save pricing</button></form>`;
    $('#priceForm').onsubmit = async (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(e.target));
      const num = (k) => +(+v[k]).toFixed(2);
      const next = {
        base: num('base'), perKm: num('perKm'), perMin: num('perMin'), minFare: num('minFare'),
        bookingFee: num('bookingFee'), airportFee: num('airportFee'), commissionPct: num('commissionPct'),
        types: { standard: { mult: 1 }, xl: { mult: num('xlMult') } },
      };
      await B.savePricing(next);
      S.pricing = mergePricing(next);
      toast('Pricing saved');
      await ADMIN.pricing();
    };
  },
};
A.setDriverStatus = async (el) => {
  await B.setDriverStatus(el.dataset.id, el.dataset.s);
  toast(`Driver ${el.dataset.s}`);
  await ADMIN.drivers();
};
A.exportCsv = () => {
  const cols = ['bookingId', 'bookedAt', 'scheduledFor', 'acceptedAt', 'pickupAt', 'completedAt', 'status', 'cancelledBy', 'riderName', 'riderPhone', 'driverName', 'driverPhone', 'vehiclePlate', 'pickup', 'dropoff', 'distanceKm', 'fare', 'commission'];
  const iso = (ms) => (ms ? new Date(ms).toISOString() : '');
  const rows = (S.adminRides || []).map((r) => [r.id, iso(r.createdAt), iso(r.scheduledFor), iso(r.acceptedAt), iso(r.startedAt), iso(r.completedAt), r.status, r.cancelledBy || '', r.riderName, r.riderPhone, r.driverName || '', r.driverPhone || '', r.driverCar?.plate || '', r.pickup.label, r.dropoff.label, r.distanceKm, r.fare, r.status === 'completed' ? rideCommission(r) : '']);
  const csv = [cols, ...rows].map((row) => row.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `bookings-${fmtDate(Date.now()).replace(/ /g, '-')}.csv`;
  a.click();
};
A.deleteAccount = async () => {
  const pw = await modal({ title: 'Delete your account?', text: 'This permanently deletes your profile and driver details. Trip records are kept as required by Queensland transport law.', okText: 'Delete account', danger: true, input: { type: 'password', placeholder: 'Enter your password to confirm' } });
  if (!pw) return;
  if (S.driver?.online) await B.setOnline(S.user.uid, false).catch(() => {});
  await B.deleteAccount(pw);
  toast('Your account has been deleted.');
};

boot();
