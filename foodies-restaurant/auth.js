'use strict';
/* Foodies Restaurant – optional Firebase Authentication + Firestore order sync.
   Enabled only when the server returns a Firebase config from /api/firebase-config
   (set FIREBASE_* environment variables; see .env.example and FIREBASE_SETUP.md).
   Without it the site works exactly as before and the Sign in button stays hidden. */
(function () {
  const $ = (s, r) => (r || document).querySelector(s);
  const btn = $('#authBtn'), modal = $('#authModal');
  if (!btn || !modal || typeof firebase === 'undefined') return;

  let app = null, auth = null, db = null, configured = false, merging = false;
  let mode = 'in'; // 'in' | 'up'

  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const errText = c => ({
    'auth/invalid-email': 'Enter a valid email address.',
    'auth/user-not-found': 'No account found for that email. Try Create account.',
    'auth/wrong-password': 'Wrong password. Try again or reset it.',
    'auth/email-already-in-use': 'That email already has an account. Sign in instead.',
    'auth/weak-password': 'Password must be at least 6 characters.',
    'auth/invalid-credential': 'Email or password is incorrect.',
    'auth/too-many-requests': 'Too many attempts. Please wait a little and try again.',
    'auth/popup-closed-by-user': 'Google sign-in was cancelled.',
    'auth/popup-blocked': 'Your browser blocked the sign-in window. Allow pop-ups and try again.',
    'auth/account-exists-with-different-credential': 'That email is already registered another way. Sign in with email instead.',
    'auth/network-request-failed': 'Network problem. Check your connection and try again.'
  }[c] || 'Something went wrong. Please try again.');
  const setErr = (el, m) => { el.textContent = m || ''; };

  /* ---------- Config ---------- */
  fetch('/api/firebase-config').then(r => r.ok ? r.json() : null).then(j => {
    if (!j || !j.enabled || !j.apiKey) return;
    configured = true;
    app = firebase.initializeApp({
      apiKey: j.apiKey, authDomain: j.authDomain, projectId: j.projectId,
      storageBucket: j.storageBucket || undefined, messagingSenderId: j.messagingSenderId || undefined, appId: j.appId
    });
    auth = firebase.auth(app); db = firebase.firestore(app);
    btn.hidden = false;
    auth.onAuthStateChanged(onUser);
    wireUI();
  }).catch(() => {});

  /* ---------- Modal ---------- */
  function openModal(signedIn) {
    modal.hidden = false;
    $('#authSignedOut').hidden = !!signedIn;
    $('#authSignedIn').hidden = !signedIn;
    if (!signedIn) setMode(mode);
  }
  function closeModal() { modal.hidden = true; setErr($('#authErr'), ''); setErr($('#authErr2'), ''); }
  function setMode(m) {
    mode = m;
    $('#tabIn').classList.toggle('on', m === 'in'); $('#tabUp').classList.toggle('on', m === 'up');
    $('#tabIn').setAttribute('aria-selected', m === 'in'); $('#tabUp').setAttribute('aria-selected', m === 'up');
    $('#authNameWrap').hidden = m !== 'up';
    $('#authSubmit').textContent = m === 'up' ? 'Create account' : 'Sign in';
    $('#forgotBtn').style.visibility = m === 'up' ? 'hidden' : 'visible';
    $('#authForm').querySelector('[name=password]').autocomplete = m === 'up' ? 'new-password' : 'current-password';
    setErr($('#authErr'), '');
  }
  function wireUI() {
    btn.addEventListener('click', () => openModal(!!auth.currentUser));
    $('#authClose').addEventListener('click', closeModal);
    modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !modal.hidden) closeModal(); });
    $('#tabIn').addEventListener('click', () => setMode('in'));
    $('#tabUp').addEventListener('click', () => setMode('up'));
    $('#authForm').addEventListener('submit', onSubmit);
    $('#googleBtn').addEventListener('click', onGoogle);
    $('#forgotBtn').addEventListener('click', onForgot);
    $('#signOutBtn').addEventListener('click', () => { auth.signOut().then(closeModal).catch(() => setErr($('#authErr2'), 'Could not sign out. Try again.')); });
  }

  function onSubmit(e) {
    e.preventDefault();
    const f = e.target, em = f.querySelector('[name=email]').value.trim(), pw = f.querySelector('[name=password]').value,
      name = f.querySelector('[name=name]').value.trim();
    setErr($('#authErr'), '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(em)) return setErr($('#authErr'), 'Enter a valid email address.');
    if (pw.length < 6) return setErr($('#authErr'), 'Password must be at least 6 characters.');
    if (mode === 'up' && name.length < 2) return setErr($('#authErr'), 'Enter your full name.');
    const btn2 = $('#authSubmit'); btn2.disabled = true; btn2.textContent = 'Please wait…';
    const done = () => { btn2.disabled = false; setMode(mode); };
    const p = mode === 'up'
      ? auth.createUserWithEmailAndPassword(em, pw).then(c => c.user.updateProfile({ displayName: name }).then(() => c.user))
      : auth.signInWithEmailAndPassword(em, pw);
    p.then(() => { toast(mode === 'up' ? 'Account created. Welcome!' : 'Signed in. Welcome back!'); closeModal(); })
     .catch(err => setErr($('#authErr'), errText(err.code)))
     .finally(done);
  }

  function onGoogle() {
    setErr($('#authErr'), '');
    const b = $('#googleBtn'); b.disabled = true;
    auth.signInWithPopup(new firebase.auth.GoogleAuthProvider())
      .then(() => { toast('Signed in with Google'); closeModal(); })
      .catch(err => setErr($('#authErr'), errText(err.code)))
      .finally(() => { b.disabled = false; });
  }

  function onForgot() {
    const em = $('#authForm').querySelector('[name=email]').value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(em)) return setErr($('#authErr'), 'Enter your email above first, then tap Forgot password.');
    auth.sendPasswordResetEmail(em)
      .then(() => toast('Password reset email sent. Check your inbox.'))
      .catch(err => setErr($('#authErr'), errText(err.code)));
  }

  /* ---------- Signed-in state ---------- */
  function onUser(u) {
    if (!u) {
      btn.textContent = 'Sign in'; btn.title = 'Sign in';
      if (window.FDAuth) window.FDAuth.user = null;
      return;
    }
    btn.innerHTML = '';
    const img = document.createElement('img');
    img.src = u.photoURL || ''; img.alt = ''; img.onerror = () => img.remove();
    if (u.photoURL) btn.appendChild(img);
    btn.appendChild(document.createTextNode(u.displayName ? u.displayName.split(' ')[0] : 'Account'));
    btn.title = u.email || 'My account';
    if (window.FDAuth) window.FDAuth.user = u;
    syncProfile(u); mergeOrders(u.uid); prefillName(u);
  }

  /* Firestore: users/{uid} profile + users/{uid}/orders */
  function syncProfile(u) {
    db.collection('users').doc(u.uid).set({
      uid: u.uid, email: u.email || '', displayName: u.displayName || '',
      photoURL: u.photoURL || '', updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    }, { merge: true }).catch(() => {});
  }

  function toLocalOrder(d) {
    const o = { ...d };
    delete o.createdAt; delete o.fsId;
    return o;
  }

  async function mergeOrders(uid) {
    if (merging || !db || !window.FDApp) return;
    merging = true;
    try {
      const snap = await db.collection('users').doc(uid).collection('orders').orderBy('ts', 'desc').limit(50).get();
      const remote = snap.docs.map(x => toLocalOrder(x.data())).filter(o => o && o.id);
      const local = window.FDApp.orders || [];
      const seen = new Set(local.map(o => o.id));
      const merged = [...local, ...remote.filter(o => !seen.has(o.id))]
        .sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 60);
      if (merged.length !== local.length || merged.some((o, i) => o !== local[i])) {
        window.FDApp.orders = merged;
        window.FDApp.persistOrders();
        if (window.FDApp.refreshOrdersView) window.FDApp.refreshOrdersView();
      }
    } catch (e) { /* Firestore rules may deny reads; local orders still work */ }
    merging = false;
  }

  function prefillName(u) {
    const d = window.FDApp && window.FDApp.draft;
    if (d && !String(d.name || '').trim() && u.displayName) {
      d.name = u.displayName;
      const inp = document.querySelector('#detailsForm [name=name]');
      if (inp && !inp.value) inp.value = u.displayName;
    }
  }

  // Called by script.js after an order is placed.
  window.FDAuth = {
    get configured() { return configured; },
    get user() { return auth && auth.currentUser; },
    set user(v) { /* replaced on auth state change */ },
    saveOrder(o) {
      const u = auth && auth.currentUser;
      if (!u || !db) return Promise.resolve();
      return db.collection('users').doc(u.uid).collection('orders').add({
        ...o, createdAt: firebase.firestore.FieldValue.serverTimestamp()
      }).catch(() => {});
    }
  };
})();
