// DEMO backend: stores everything in this browser's localStorage and syncs between tabs,
// so you can open a "rider" tab and a "driver" tab side by side and test a full trip.
// Not secure and not shared between devices — add your Firebase config to go live.
import { mergePricing } from './pricing.js';

const KEY = 'brisride_demo_db';
const SESSION = 'brisride_demo_uid';
const empty = () => ({ accounts: {}, users: {}, drivers: {}, driverCompliance: {}, rides: {}, config: {} });
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || empty(); } catch { return empty(); } };
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const rid = () => Math.random().toString(36).slice(2, 12);
const err = (code, message) => Object.assign(new Error(message), { code });

export function create() {
  let db = load();
  const listeners = new Set();
  const bc = 'BroadcastChannel' in self ? new BroadcastChannel('brisride_demo') : null;
  const notify = () => listeners.forEach((l) => l());
  const save = () => { localStorage.setItem(KEY, JSON.stringify(db)); bc?.postMessage(1); notify(); };
  const reload = () => { db = load(); notify(); };
  if (bc) bc.onmessage = reload;
  addEventListener('storage', (e) => { if (e.key === KEY) reload(); });

  function watch(select, cb) {
    let last;
    const run = () => {
      const v = select();
      const s = JSON.stringify(v ?? null);
      if (s !== last) { last = s; cb(clone(v ?? null)); }
    };
    listeners.add(run);
    setTimeout(run, 0);
    return () => listeners.delete(run);
  }
  const withId = (obj, id) => (obj ? { id, ...obj } : null);
  const rides = (pred) => Object.entries(db.rides).map(([id, r]) => ({ id, ...r })).filter(pred);

  let authCb = null;
  const current = () => {
    const uid = sessionStorage.getItem(SESSION);
    return uid && db.users[uid] ? { uid, email: db.users[uid].email } : null;
  };
  const delay = (v) => new Promise((r) => setTimeout(() => r(v), 120));

  return {
    mode: 'demo',

    onAuth(cb) { authCb = cb; setTimeout(() => cb(current()), 0); return () => (authCb = null); },
    currentUser: current,
    async signUp({ email, password, name, phone, role }) {
      email = email.trim().toLowerCase();
      if (db.accounts[email]) throw err('auth/email-already-in-use');
      if (password.length < 6) throw err('auth/weak-password');
      const uid = 'u_' + rid();
      db.accounts[email] = { password, uid };
      db.users[uid] = { name, phone, email, role, createdAt: Date.now() };
      save();
      sessionStorage.setItem(SESSION, uid);
      return delay();
    },
    async signIn(email, password) {
      email = email.trim().toLowerCase();
      const a = db.accounts[email];
      if (!a || a.password !== password) throw err('auth/invalid-credential');
      sessionStorage.setItem(SESSION, a.uid);
      await delay();
      authCb?.(current());
    },
    async signOut() { sessionStorage.removeItem(SESSION); authCb?.(null); },
    async resetPassword() { throw new Error('Password reset needs Firebase (not available in demo mode).'); },
    async deleteAccount(password) {
      const u = current();
      const a = db.accounts[u.email];
      if (!a || a.password !== password) throw err('auth/invalid-credential');
      delete db.accounts[u.email]; delete db.users[u.uid]; delete db.drivers[u.uid]; delete db.driverCompliance[u.uid];
      save();
      sessionStorage.removeItem(SESSION);
      authCb?.(null);
    },

    getProfile: async (uid) => clone(db.users[uid] || null),
    createProfile: async (uid, data) => { db.users[uid] = data; save(); },
    updateProfile: async (uid, patch) => { Object.assign(db.users[uid], patch); save(); },

    watchDriver: (uid, cb) => watch(() => withId(db.drivers[uid], uid), cb),
    getCompliance: async (uid) => clone(db.driverCompliance[uid] || null),
    async saveDriverApplication(uid, pub, compliance, isNew) {
      if (isNew) {
        db.drivers[uid] = { ...pub, status: 'pending', online: false, location: null, ratingSum: 0, ratingCount: 0, createdAt: Date.now() };
      } else {
        Object.assign(db.drivers[uid], pub, { status: 'pending', online: false });
      }
      db.driverCompliance[uid] = { ...compliance, updatedAt: Date.now() };
      if (db.users[uid] && db.users[uid].role !== 'admin') db.users[uid].role = 'driver';
      save();
    },
    async setOnline(uid, online, location) {
      Object.assign(db.drivers[uid], { online, location: location || null, onlineSince: online ? Date.now() : null, updatedAt: Date.now() });
      save();
    },
    async updateDriverLocation(uid, location) {
      if (!db.drivers[uid]) return;
      Object.assign(db.drivers[uid], { location, updatedAt: Date.now() });
      save();
    },
    watchOnlineDrivers: (cb) =>
      watch(() => Object.entries(db.drivers).filter(([, x]) => x.online).map(([id, x]) => ({ id, ...x })), cb),
    listDrivers: async () => clone(Object.entries(db.drivers).map(([id, x]) => ({ id, ...x }))),
    async setDriverStatus(uid, status) {
      db.drivers[uid].status = status;
      if (status !== 'approved') db.drivers[uid].online = false;
      save();
    },
    async rateDriver(driverId, stars) {
      const x = db.drivers[driverId];
      if (!x) return;
      x.ratingSum = (x.ratingSum || 0) + stars;
      x.ratingCount = (x.ratingCount || 0) + 1;
      save();
    },

    async createRide(data) { const id = 'r_' + rid(); db.rides[id] = clone(data); save(); return id; },
    watchRiderRides: (uid, cb) => watch(() => rides((r) => r.riderId === uid && r.riderDone === false), cb),
    watchDriverRides: (uid, cb) => watch(() => rides((r) => r.driverId === uid && r.driverDone === false), cb),
    watchOpenRides: (cb) => watch(() => rides((r) => r.status === 'requested'), cb),
    async acceptRide(id, info) {
      db = load();
      const r = db.rides[id];
      if (!r || r.status !== 'requested') throw new Error('Sorry, that trip was already taken.');
      Object.assign(r, { status: 'accepted', driverId: current().uid, acceptedAt: Date.now() }, info);
      save();
    },
    async updateRide(id, patch) { Object.assign(db.rides[id], clone(patch)); save(); },
    async listRides({ riderId, driverId, max = 200 } = {}) {
      return clone(
        rides((r) => (riderId ? r.riderId === riderId : driverId ? r.driverId === driverId : true))
          .sort((a, b) => b.createdAt - a.createdAt)
          .slice(0, max),
      );
    },

    getPricing: async () => mergePricing(db.config.pricing),
    async savePricing(p) { db.config.pricing = clone(p); save(); },
  };
}
