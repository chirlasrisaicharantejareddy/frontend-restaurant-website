import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  GoogleAuthProvider,
  sendEmailVerification,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  updateProfile
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  collection,
  query,
  where,
  getDocs,
  onSnapshot,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';

const PLACEHOLDER_RE = /^(YOUR_|PASTE_|REPLACE_|<)/i;
let app = null;
let auth = null;
let db = null;
let activeConfig = null;
let initError = null;
let currentUser = null;
let suppressAuthNotify = false;
const pendingProfiles = new Map();
const authListeners = new Set();

function validConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return false;
  const req = ['apiKey', 'authDomain', 'projectId', 'appId'];
  return req.every(k => {
    const v = String(cfg[k] || '').trim();
    return v.length > 0 && !PLACEHOLDER_RE.test(v);
  });
}

function mergeConfig(base, remote) {
  const out = { ...(base || {}) };
  if (remote && typeof remote === 'object') {
    for (const [k, v] of Object.entries(remote)) {
      if (typeof v === 'string' && v.trim()) out[k] = v.trim();
    }
  }
  return out;
}

function friendlyError(err) {
  const code = err?.code || '';
  switch (code) {
    case 'auth/email-already-in-use':
      return { field: 'email', msg: 'An account with this email already exists. Please log in instead.' };
    case 'auth/invalid-email':
      return { field: 'email', msg: 'Enter a valid email address.' };
    case 'auth/weak-password':
      return { field: 'password', msg: 'Password is too weak. Use at least 6 characters.' };
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return { field: '', msg: 'Incorrect email or password. Please check your credentials and try again.' };
    case 'auth/user-disabled':
      return { field: '', msg: 'This account has been disabled. Please contact support.' };
    case 'auth/too-many-requests':
      return { field: '', msg: 'Too many attempts. Please wait a few minutes and try again.' };
    case 'auth/network-request-failed':
      return { field: '', msg: 'Network error. Please check your internet connection and try again.' };
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return { field: '', msg: 'Google sign-in was cancelled.' };
    case 'auth/popup-blocked':
      return { field: '', msg: 'Pop-up was blocked by your browser. Please allow pop-ups and try again.' };
    case 'auth/unauthorized-domain':
      return { field: '', msg: 'This domain is not authorized in Firebase Authentication settings.' };
    case 'auth/operation-not-allowed':
      return { field: '', msg: 'This sign-in method is not enabled in Firebase Authentication.' };
    case 'auth/requires-recent-login':
      return { field: '', msg: 'Please log in again before performing this action.' };
    case 'permission-denied':
      return { field: '', msg: 'Permission denied. Make sure your email is verified and Firestore security rules are published.' };
    default:
      return { field: '', msg: err?.message || 'Authentication failed. Please try again.' };
  }
}

function cleanName(name, email) {
  let s = String(name || '').trim().slice(0, 80);
  if (s.length < 2 && email) s = String(email).split('@')[0].trim().slice(0, 80);
  if (s.length < 2) s = 'Customer';
  return s;
}

function validMobileOrEmpty(m) {
  const s = String(m || '').trim();
  return /^[6-9]\d{9}$/.test(s) ? s : '';
}

async function fetchRemoteConfig() {
  if (location.protocol === 'file:') return null;
  try {
    const r = await fetch('/api/config');
    if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) return null;
    const j = await r.json();
    return j && j.firebase ? j.firebase : null;
  } catch {
    return null;
  }
}

async function ensureInit() {
  if (auth && db) return true;
  if (initError) return false;
  const remote = await fetchRemoteConfig();
  activeConfig = mergeConfig(window.FIREBASE_CONFIG, remote);
  if (!validConfig(activeConfig)) return false;
  try {
    app = getApps().length ? getApps()[0] : initializeApp(activeConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    onAuthStateChanged(auth, u => {
      currentUser = u || null;
      if (suppressAuthNotify) return;
      authListeners.forEach(cb => {
        try { cb(currentUser); } catch {}
      });
    });
    return true;
  } catch (e) {
    initError = e;
    return false;
  }
}

const readyPromise = ensureInit();

function assertConfigured() {
  if (!auth || !db) {
    const err = new Error('Firebase is not configured yet. Add your Firebase Web Configuration in firebase-config.js (or .env on the server).');
    err.code = 'app/not-configured';
    throw err;
  }
}

async function ensureUserProfile(user, extra = {}) {
  assertConfigured();
  if (pendingProfiles.has(user.uid) && !extra.forceCreate) {
    return await pendingProfiles.get(user.uid);
  }
  const run = (async () => {
    const ref = doc(db, 'users', user.uid);
    if (!extra.forceCreate) {
      const snap = await getDoc(ref);
      if (snap.exists()) return snap.data();
    }
    const profile = {
      uid: user.uid,
      name: cleanName(extra.name || user.displayName, user.email),
      email: String(user.email || '').trim(),
      mobile: validMobileOrEmpty(extra.mobile),
      addresses: [],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };
    await setDoc(ref, profile);
    return { ...profile, createdAt: Date.now(), updatedAt: Date.now() };
  })();
  pendingProfiles.set(user.uid, run);
  try {
    return await run;
  } finally {
    if (pendingProfiles.get(user.uid) === run) pendingProfiles.delete(user.uid);
  }
}

const api = {
  async waitReady() {
    return await readyPromise;
  },
  isConfigured() {
    return !!(auth && db);
  },
  getCurrentUser() {
    return currentUser;
  },
  onAuthChange(cb) {
    authListeners.add(cb);
    if (auth && !suppressAuthNotify) {
      try { cb(currentUser); } catch {}
    }
    return () => authListeners.delete(cb);
  },
  friendlyError,
  async register({ name, email, mobile, password }) {
    await readyPromise;
    assertConfigured();
    await setPersistence(auth, browserLocalPersistence);
    suppressAuthNotify = true;
    try {
      const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
      const displayName = cleanName(name, email);
      await updateProfile(cred.user, { displayName });
      let verificationSent = false;
      try {
        await sendEmailVerification(cred.user);
        verificationSent = true;
      } catch {}
      currentUser = cred.user;
      const profile = await ensureUserProfile(cred.user, { name: displayName, mobile, forceCreate: true });
      return { user: cred.user, profile, verificationSent };
    } finally {
      suppressAuthNotify = false;
    }
  },
  async login({ email, password, remember }) {
    await readyPromise;
    assertConfigured();
    await setPersistence(auth, remember ? browserLocalPersistence : browserSessionPersistence);
    suppressAuthNotify = true;
    try {
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
      const profile = await ensureUserProfile(cred.user);
      currentUser = cred.user;
      return { user: cred.user, profile };
    } finally {
      suppressAuthNotify = false;
    }
  },
  async loginWithGoogle() {
    await readyPromise;
    assertConfigured();
    await setPersistence(auth, browserLocalPersistence);
    suppressAuthNotify = true;
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const cred = await signInWithPopup(auth, provider);
      const profile = await ensureUserProfile(cred.user);
      currentUser = cred.user;
      return { user: cred.user, profile };
    } finally {
      suppressAuthNotify = false;
    }
  },
  async sendReset(email) {
    await readyPromise;
    assertConfigured();
    await sendPasswordResetEmail(auth, email.trim());
  },
  async resendVerification() {
    await readyPromise;
    assertConfigured();
    if (!auth.currentUser) throw new Error('Please log in first.');
    await sendEmailVerification(auth.currentUser);
  },
  async reloadUser() {
    await readyPromise;
    assertConfigured();
    if (!auth.currentUser) return null;
    await auth.currentUser.reload();
    await auth.currentUser.getIdToken(true);
    currentUser = auth.currentUser;
    return currentUser;
  },
  async logout() {
    await readyPromise;
    assertConfigured();
    await signOut(auth);
  },
  async getIdToken(forceRefresh = false) {
    await readyPromise;
    if (!auth || !auth.currentUser) return null;
    return await auth.currentUser.getIdToken(forceRefresh);
  },
  async getProfile(uid) {
    await readyPromise;
    assertConfigured();
    if (!auth.currentUser || auth.currentUser.uid !== uid) throw new Error('Unauthorized profile access.');
    return await ensureUserProfile(auth.currentUser);
  },
  async updateProfileData(uid, { name, mobile }) {
    await readyPromise;
    assertConfigured();
    const u = auth.currentUser;
    if (!u || u.uid !== uid) throw new Error('Unauthorized profile access.');
    if (!u.emailVerified) {
      const err = new Error('Please verify your email address before updating your profile.');
      err.code = 'auth/email-unverified';
      throw err;
    }
    const clean = cleanName(name, u.email);
    const phone = validMobileOrEmpty(mobile);
    if (clean !== u.displayName) await updateProfile(u, { displayName: clean });
    await updateDoc(doc(db, 'users', uid), {
      name: clean,
      mobile: phone,
      updatedAt: serverTimestamp()
    });
    return await this.getProfile(uid);
  },
  async saveAddresses(uid, addresses, defaultAddressId = '') {
    await readyPromise;
    assertConfigured();
    const u = auth.currentUser;
    if (!u || u.uid !== uid) throw new Error('Unauthorized address update.');
    if (!u.emailVerified) {
      const err = new Error('Please verify your email address before managing saved delivery addresses.');
      err.code = 'auth/email-unverified';
      throw err;
    }
    const list = Array.isArray(addresses) ? addresses.slice(0, 10) : [];
    const payload = { addresses: list, updatedAt: serverTimestamp() };
    if (typeof defaultAddressId === 'string') payload.defaultAddressId = defaultAddressId;
    await updateDoc(doc(db, 'users', uid), payload);
    return list;
  },
  async loadOrders(uid) {
    await readyPromise;
    assertConfigured();
    if (!auth.currentUser || auth.currentUser.uid !== uid) throw new Error('Unauthorized order access.');
    const q = query(collection(db, 'orders'), where('uid', '==', uid));
    const snap = await getDocs(q);
    return snap.docs.map(d => d.data()).sort((a, b) => (b.ts || 0) - (a.ts || 0));
  },
  subscribeOrders(uid, onUpdate, onError) {
    let unsub = () => {};
    let cancelled = false;
    readyPromise.then(ok => {
      if (cancelled) return;
      if (!ok || !db || !auth.currentUser || auth.currentUser.uid !== uid) {
        if (onError) onError(new Error('Unauthorized order subscription.'));
        return;
      }
      const q = query(collection(db, 'orders'), where('uid', '==', uid));
      unsub = onSnapshot(
        q,
        snap => {
          const list = snap.docs.map(d => d.data()).sort((a, b) => (b.ts || 0) - (a.ts || 0));
          if (onUpdate) onUpdate(list);
        },
        err => {
          if (onError) onError(err);
        }
      );
    });
    return () => {
      cancelled = true;
      try { unsub(); } catch {}
    };
  },
  async saveOrder(uid, order) {
    await readyPromise;
    assertConfigured();
    if (!auth.currentUser || auth.currentUser.uid !== uid) throw new Error('Unauthorized order creation.');
    const cleanOrder = {
      ...order,
      uid,
      customerEmail: String(auth.currentUser.email || ''),
      status: 'Order Placed',
      paymentVerified: false,
      createdAt: serverTimestamp()
    };
    await setDoc(doc(db, 'orders', order.id), cleanOrder);
    return { ...cleanOrder, createdAt: Date.now() };
  },
  subscribeMenu(onUpdate, onError) {
    let unsub = () => {};
    let cancelled = false;
    readyPromise.then(ok => {
      if (cancelled) return;
      if (!ok || !db) {
        if (onError) onError(new Error('Firebase Firestore is not configured.'));
        return;
      }
      unsub = onSnapshot(
        collection(db, 'menu'),
        snap => {
          const items = snap.docs.map(d => {
            const data = d.data() || {};
            const name = String(data.name || '').trim();
            const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
            const catKey = String(data.catKey || '').trim() || String(data.category || 'other').toLowerCase().replace(/[^a-z0-9]+/g, '');
            return {
              id: d.id,
              legacyIndex: typeof data.legacyIndex === 'number' ? data.legacyIndex : null,
              cat: catKey,
              category: String(data.category || '').trim(),
              name,
              desc: String(data.description || data.desc || '').trim(),
              price: Number(data.price) || 0,
              veg: data.isVeg !== undefined ? Boolean(data.isVeg) : Boolean(data.veg),
              available: data.available !== false,
              icon: String(data.icon || '🍽️'),
              img: String(data.imageUrl || data.img || (slug ? `assets/images/${slug}.jpg` : ''))
            };
          }).sort((a, b) => {
            const ai = a.legacyIndex !== null ? a.legacyIndex : 9999;
            const bi = b.legacyIndex !== null ? b.legacyIndex : 9999;
            if (ai !== bi) return ai - bi;
            return a.name.localeCompare(b.name);
          });
          if (onUpdate) onUpdate(items);
        },
        err => {
          if (onError) onError(err);
        }
      );
    });
    return () => {
      cancelled = true;
      try { unsub(); } catch {}
    };
  }
};

window.FoodiesFirebase = api;
readyPromise.finally(() => {
  window.dispatchEvent(new CustomEvent('fd:fb-ready', { detail: { configured: api.isConfigured() } }));
});
