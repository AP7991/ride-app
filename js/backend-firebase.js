import { CONFIG } from './config.js';
import * as F from '../vendor/firebase.js';
import { mergePricing } from './pricing.js';

export function create() {
  const app = F.initializeApp(CONFIG.firebase);
  const auth = F.getAuth(app);
  const db = F.initializeFirestore(app, {});
  const d = (...p) => F.doc(db, ...p);
  const col = (name) => F.collection(db, name);
  const one = (s) => (s.exists() ? { id: s.id, ...s.data() } : null);
  const many = (qs) => qs.docs.map((x) => ({ id: x.id, ...x.data() }));
  const watchDoc = (ref, cb) => F.onSnapshot(ref, (s) => cb(one(s)), (e) => console.error(e));
  const watchQuery = (q, cb) => F.onSnapshot(q, (s) => cb(many(s)), (e) => console.error(e));
  const userOut = (u) => (u ? { uid: u.uid, email: u.email } : null);

  return {
    mode: 'firebase',

    // ---------- auth
    onAuth: (cb) => F.onAuthStateChanged(auth, (u) => cb(userOut(u))),
    currentUser: () => userOut(auth.currentUser),
    async signUp({ email, password, name, phone, role }) {
      const c = await F.createUserWithEmailAndPassword(auth, email, password);
      await F.setDoc(d('users', c.user.uid), {
        name, phone, email, role: role === 'driver' ? 'driver' : 'rider', createdAt: Date.now(),
      });
    },
    signIn: (email, password) => F.signInWithEmailAndPassword(auth, email, password),
    signOut: () => F.signOut(auth),
    resetPassword: (email) => F.sendPasswordResetEmail(auth, email),
    async deleteAccount(password) {
      const u = auth.currentUser;
      await F.reauthenticateWithCredential(u, F.EmailAuthProvider.credential(u.email, password));
      await F.deleteDoc(d('driverCompliance', u.uid)).catch(() => {});
      await F.deleteDoc(d('drivers', u.uid)).catch(() => {});
      await F.deleteDoc(d('users', u.uid)).catch(() => {});
      await F.deleteUser(u);
    },

    // ---------- profiles
    getProfile: async (uid) => one(await F.getDoc(d('users', uid))),
    createProfile: (uid, data) => F.setDoc(d('users', uid), data),
    updateProfile: (uid, patch) => F.updateDoc(d('users', uid), patch),

    // ---------- drivers
    watchDriver: (uid, cb) => watchDoc(d('drivers', uid), cb),
    getCompliance: async (uid) => one(await F.getDoc(d('driverCompliance', uid))),
    async saveDriverApplication(uid, pub, compliance, isNew) {
      if (isNew) {
        await F.setDoc(d('drivers', uid), {
          ...pub, status: 'pending', online: false, location: null,
          ratingSum: 0, ratingCount: 0, createdAt: Date.now(),
        });
      } else {
        await F.updateDoc(d('drivers', uid), { ...pub, status: 'pending', online: false });
      }
      await F.setDoc(d('driverCompliance', uid), { ...compliance, updatedAt: Date.now() });
      const u = await F.getDoc(d('users', uid));
      if (u.exists() && u.data().role === 'rider') await F.updateDoc(d('users', uid), { role: 'driver' }).catch(() => {});
    },
    setOnline: (uid, online, location) =>
      F.updateDoc(d('drivers', uid), {
        online, location: location || null, onlineSince: online ? Date.now() : null, updatedAt: Date.now(),
      }),
    updateDriverLocation: (uid, location) => F.updateDoc(d('drivers', uid), { location, updatedAt: Date.now() }),
    watchOnlineDrivers: (cb) => watchQuery(F.query(col('drivers'), F.where('online', '==', true)), cb),
    listDrivers: async () => many(await F.getDocs(col('drivers'))),
    setDriverStatus: (uid, status) =>
      F.updateDoc(d('drivers', uid), status === 'approved' ? { status } : { status, online: false }),
    rateDriver: (driverId, stars) =>
      F.updateDoc(d('drivers', driverId), { ratingSum: F.increment(stars), ratingCount: F.increment(1) }),

    // ---------- rides
    createRide: async (data) => (await F.addDoc(col('rides'), data)).id,
    watchRiderRides: (uid, cb) =>
      watchQuery(F.query(col('rides'), F.where('riderId', '==', uid), F.where('riderDone', '==', false)), cb),
    watchDriverRides: (uid, cb) =>
      watchQuery(F.query(col('rides'), F.where('driverId', '==', uid), F.where('driverDone', '==', false)), cb),
    watchOpenRides: (cb) => watchQuery(F.query(col('rides'), F.where('status', '==', 'requested')), cb),
    async acceptRide(id, info) {
      const uid = auth.currentUser.uid;
      await F.runTransaction(db, async (tx) => {
        const ref = d('rides', id);
        const s = await tx.get(ref);
        if (!s.exists() || s.data().status !== 'requested') throw new Error('Sorry, that trip was already taken.');
        tx.update(ref, { status: 'accepted', driverId: uid, acceptedAt: Date.now(), ...info });
      });
    },
    updateRide: (id, patch) => F.updateDoc(d('rides', id), patch),
    async listRides({ riderId, driverId, max = 200 } = {}) {
      let q;
      if (riderId) q = F.query(col('rides'), F.where('riderId', '==', riderId), F.limit(max));
      else if (driverId) q = F.query(col('rides'), F.where('driverId', '==', driverId), F.limit(max));
      else q = F.query(col('rides'), F.orderBy('createdAt', 'desc'), F.limit(max));
      return many(await F.getDocs(q)).sort((a, b) => b.createdAt - a.createdAt);
    },

    // ---------- settings
    getPricing: async () => mergePricing(one(await F.getDoc(d('config', 'pricing')))),
    savePricing: (p) => F.setDoc(d('config', 'pricing'), p),
  };
}
