'use strict';
/* Foodies Restaurant – Firebase Authentication, profiles, addresses, order sync, admin.
   Enabled only when GET /api/firebase-config returns {enabled:true} (FIREBASE_* env vars).
   Without it the site works exactly as before and auth UI stays hidden/disabled. */
(function () {
  const $ = (s, r) => (r || document).querySelector(s);
  const qa = (s, r) => [...(r || document).querySelectorAll(s)];
  const btn = $('#authBtn'), drop = $('#userDrop');
  if (!btn || typeof firebase === 'undefined' || !window.FDApp) return;

  let app = null, auth = null, db = null, configured = false, isAdminUser = false, authReady = false;
  let guestDismissed = false;

  const ERR = {
    'auth/invalid-email': 'Enter a valid email address.',
    'auth/user-not-found': 'No account found for that email. Try Create an Account.',
    'auth/wrong-password': 'Wrong password. Try again or reset it.',
    'auth/email-already-in-use': 'That email already has an account. Login instead.',
    'auth/weak-password': 'Password must be at least 6 characters.',
    'auth/invalid-credential': 'Email or password is incorrect.',
    'auth/too-many-requests': 'Too many attempts. Please wait a little and try again.',
    'auth/popup-closed-by-user': 'Google sign-in was cancelled.',
    'auth/popup-blocked': 'Your browser blocked the sign-in window. Allow pop-ups and try again.',
    'auth/account-exists-with-different-credential': 'That email is already registered another way. Login with email instead.',
    'auth/requires-recent-login': 'For security, please sign in again and retry.',
    'auth/network-request-failed': 'Network problem. Check your connection and try again.',
    'auth/unverified-email' : ''
  };
  const errText = c => ERR[c] || 'Something went wrong. Please try again.';
  const setErr = (id, m) => { const e = $(id); if (e) e.textContent = m || ''; };
  const busy = (form, on) => { const b = form.querySelector('[type=submit]'); if (b) { b.disabled = on; b.dataset.label = b.dataset.label || b.textContent; b.textContent = on ? 'Please wait…' : b.dataset.label; } };

  /* ---------- Config ---------- */
  fetch('/api/firebase-config').then(r => r.ok ? r.json() : null).then(j => {
    if (!j || !j.enabled || !j.apiKey) { authDisabled(); return; }
    configured = true;
    app = firebase.initializeApp({
      apiKey: j.apiKey, authDomain: j.authDomain, projectId: j.projectId,
      storageBucket: j.storageBucket || undefined, messagingSenderId: j.messagingSenderId || undefined, appId: j.appId
    });
    auth = firebase.auth(app); db = firebase.firestore(app);
    btn.hidden = false;
    auth.onAuthStateChanged(onUser);
    wireUI(); loadMenuOverrides();
  }).catch(authDisabled);

  function authDisabled() {
    // Site keeps working; auth pages show a notice instead of forms.
    qa('#view-login .authcard,#view-register .authcard').forEach(c => {
      c.insertAdjacentHTML('afterbegin', '<p class="note">Online accounts are not available right now. You can continue as a guest.</p>');
    });
  }

  /* ---------- Header menu ---------- */
  function wireUI() {
    btn.addEventListener('click', e => { e.stopPropagation(); drop.hidden = !drop.hidden; });
    document.addEventListener('click', e => { if (!e.target.closest('.usermenu')) drop.hidden = true; });
    drop.addEventListener('click', e => {
      const b = e.target.closest('[data-uact]'); if (!b) return;
      drop.hidden = true;
      const a = b.dataset.uact;
      if (a === 'logout') doLogout();
      else if (a === 'orders') location.hash = '#orders';
      else if (a === 'addresses') { location.hash = '#profile'; sessionStorage.setItem('fd_profile_tab', 'addresses'); }
      else location.hash = '#' + a;
    });
    document.addEventListener('click', e => {
      const eye = e.target.closest('[data-eye]');
      if (eye) { const inp = eye.parentElement.querySelector('input'); inp.type = inp.type === 'password' ? 'text' : 'password'; eye.textContent = inp.type === 'password' ? 'Show' : 'Hide'; }
    });
    $('#loginForm').addEventListener('submit', onLogin);
    $('#registerForm').addEventListener('submit', onRegister);
    $('#googleLogin').addEventListener('click', () => googleSignIn('login'));
    $('#googleRegister').addEventListener('click', () => googleSignIn('register'));
    $('#guestBtn').addEventListener('click', onGuest);
    $('#forgotLink').addEventListener('click', onForgot);
    $('#resendVerify').addEventListener('click', onResendVerify);
    FDApp.onRoute = onRoute;
    window.addEventListener('hashchange', () => renderCheckoutAuth());
  }

  function onRoute(v) {
    if (v === 'login' || v === 'register') { if (auth.currentUser) backToCheckout(); }
    if ((v === 'profile' || v === 'admin') && authReady && !auth.currentUser) { location.hash = '#login'; return; }
    if (v === 'profile') renderProfile();
    if (v === 'admin') renderAdmin();
    if (v === 'details') renderCheckoutAuth();
  }

  function backToCheckout() { location.hash = (typeof count === 'function' && count() > 0) ? '#details' : '#home'; }
  const afterAuth = () => { closeDrop(); backToCheckout(); };

  /* ---------- Login ---------- */
  async function onLogin(e) {
    e.preventDefault();
    if (!auth) return setErr('#loginErr', 'Online accounts are not available right now.');
    const f = e.target, em = f.email.value.trim(), pw = f.password.value;
    setErr('#loginErr', '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(em)) return setErr('#loginErr', 'Enter a valid email address.');
    if (!pw) return setErr('#loginErr', 'Enter your password.');
    const remember = f.remember.checked;
    busy(f, true);
    try {
      await auth.setPersistence(remember ? firebase.auth.Auth.Persistence.LOCAL : firebase.auth.Auth.Persistence.SESSION);
      await auth.signInWithEmailAndPassword(em, pw);
      toast('Welcome back!');
    } catch (err) { setErr('#loginErr', errText(err.code)); }
    finally { busy(f, false); }
  }

  async function onRegister(e) {
    e.preventDefault();
    if (!auth) return setErr('#registerErr', 'Online accounts are not available right now.');
    const f = e.target, name = f.name.value.trim(), em = f.email.value.trim(),
      mob = f.mobile.value.trim(), pw = f.password.value, cf = f.confirm.value;
    setErr('#registerErr', '');
    let bad = '';
    if (name.length < 2) bad = 'Enter your full name.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(em)) bad = 'Enter a valid email address.';
    else if (mob && !/^[6-9]\d{9}$/.test(mob)) bad = 'Enter a valid 10-digit mobile number.';
    else if (pw.length < 6) bad = 'Password must be at least 6 characters.';
    else if (pw !== cf) bad = 'Passwords do not match.';
    else if (!f.terms.checked) bad = 'Please accept the Terms and Conditions.';
    if (bad) return setErr('#registerErr', bad);
    busy(f, true);
    try {
      const cred = await auth.createUserWithEmailAndPassword(em, pw);
      await cred.user.updateProfile({ displayName: name });
      if (mob) saveProfile({ mobile: mob });
      await cred.user.sendEmailVerification().catch(() => {});
      toast('Account created! Check your email to verify your address.');
    } catch (err) { setErr('#registerErr', errText(err.code)); }
    finally { busy(f, false); }
  }

  async function googleSignIn(which) {
    if (!auth) return setErr(which === 'login' ? '#loginErr' : '#registerErr', 'Online accounts are not available right now.');
    setErr(which === 'login' ? '#loginErr' : '#registerErr', '');
    try {
      await auth.signInWithPopup(new firebase.auth.GoogleAuthProvider());
      toast('Signed in with Google');
    } catch (err) { setErr(which === 'login' ? '#loginErr' : '#registerErr', errText(err.code)); }
  }

  function onGuest() {
    if (typeof count === 'function' && count() > 0) location.hash = '#details'; else location.hash = '#menu';
  }

  async function onForgot() {
    if (!auth) return setErr('#loginErr', 'Online accounts are not available right now.');
    const em = $('#loginForm').email.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(em)) return setErr('#loginErr', 'Enter your email above first, then tap Forgot password.');
    try { await auth.sendPasswordResetEmail(em); toast('Password reset email sent. Check your inbox.'); }
    catch (err) { setErr('#loginErr', errText(err.code)); }
  }

  let resendAt = 0;
  async function onResendVerify() {
    const u = auth.currentUser; if (!u) return;
    if (Date.now() < resendAt) return toast('Please wait before resending.');
    try { await u.sendEmailVerification(); resendAt = Date.now() + 60000; toast('Verification email sent.'); }
    catch (err) { toast(errText(err.code)); }
  }

  /* ---------- Auth state ---------- */
  async function onUser(u) {
    authReady = true;
    if (!u) {
      isAdminUser = false;
      btn.textContent = 'Login'; btn.title = 'Login'; btn.innerHTML = 'Login';
      $('#adminMenuItem').hidden = true;
      guestDismissed = false;
      if (window.FDAuth) window.FDAuth.user = null;
      if (window.FDApp.view === 'profile' || window.FDApp.view === 'admin') location.hash = '#login';
      renderCheckoutAuth();
      return;
    }
    // Admin role from verified ID token custom claim (set server-side only).
    try {
      const res = await u.getIdTokenResult();
      isAdminUser = res.claims.admin === true;
    } catch { isAdminUser = false; }
    btn.innerHTML = '';
    const img = document.createElement('img');
    img.src = u.photoURL || ''; img.alt = ''; img.onerror = () => img.remove();
    if (u.photoURL) btn.appendChild(img);
    btn.appendChild(document.createTextNode(u.displayName ? u.displayName.split(' ')[0] : 'Account'));
    btn.title = u.email || 'My account';
    $('#adminMenuItem').hidden = !isAdminUser;
    if (window.FDAuth) window.FDAuth.user = u;
    syncProfile(u); prefillDraft(u); renderCheckoutAuth();
    if (['login', 'register'].includes(window.FDApp.view)) backToCheckout();
    if (window.FDApp.view === 'profile') renderProfile();
    if (window.FDApp.view === 'admin') renderAdmin();
    loadOrders(u.uid); saveProfile({ lastLogin: Date.now() });
  }

  function closeDrop() { drop.hidden = true; }
  async function doLogout() {
    try { await auth.signOut(); toast('Signed out.'); }
    catch { toast('Could not sign out. Try again.'); }
  }

  /* ---------- Firestore profile ---------- */
  function saveProfile(fields) {
    const u = auth.currentUser; if (!u || !db) return Promise.resolve();
    return db.collection('users').doc(u.uid).set({
      uid: u.uid, email: u.email || '', displayName: u.displayName || '',
      photoURL: u.photoURL || '', ...fields,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    }, { merge: true }).catch(() => {});
  }

  function syncProfile(u) {
    saveProfile({ displayName: u.displayName || '', email: u.email || '', photoURL: u.photoURL || '' });
  }

  function prefillDraft(u) {
    const d = window.FDApp.draft;
    if (!d) return;
    if (!String(d.name || '').trim() && u.displayName) {
      d.name = u.displayName;
      const inp = document.querySelector('#detailsForm [name=name]');
      if (inp && !inp.value) inp.value = u.displayName;
    }
    loadProfile().then(p => {
      if (p && p.mobile && !String(d.mobile || '').trim()) {
        d.mobile = p.mobile;
        const inp = document.querySelector('#detailsForm [name=mobile]');
        if (inp && !inp.value) inp.value = p.mobile;
      }
    });
  }

  async function loadProfile() {
    const u = auth.currentUser; if (!u || !db) return null;
    try { const s = await db.collection('users').doc(u.uid).get(); return s.exists ? s.data() : null; }
    catch { return null; }
  }

  /* ---------- Menu overrides (admin-managed price/availability) ---------- */
  async function loadMenuOverrides() {
    if (!db) return;
    try {
      const snap = await db.collection('menuItems').get();
      let changed = false;
      snap.forEach(doc => {
        const id = parseInt(doc.id, 10), it = window.FDApp.items[id], d = doc.data();
        if (it && d) {
          if (typeof d.price === 'number' && d.price !== it.price) { it.price = d.price; changed = true; }
          if (d.available === false && it.available !== false) { it.available = false; changed = true; }
          if (d.available === true && it.available === false) { it.available = true; changed = true; }
        }
      });
      if (changed) window.FDApp.refreshMenu();
    } catch { /* rules may deny; menu still works with built-in prices */ }
  }

  /* ---------- Orders ---------- */
  function toLocalOrder(doc) {
    const o = { ...doc.data() };
    delete o.createdAt; delete o.uid;
    o.docId = doc.id; o.fromServer = true;
    return o;
  }
  async function loadOrders(uid) {
    if (!db || !window.FDApp) return;
    try {
      const snap = await db.collection('orders').where('uid', '==', uid).get();
      const remote = snap.docs.map(toLocalOrder).filter(o => o && o.id);
      const local = window.FDApp.orders || [];
      const byId = new Map(local.map(o => [o.id, o]));
      remote.forEach(o => byId.set(o.id, o));           // server copy wins (has status)
      const merged = [...byId.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 60);
      window.FDApp.orders = merged;
      window.FDApp.persistOrders();
      window.FDApp.refreshOrdersView();
    } catch { /* orders stay local */ }
  }

  // Called by script.js after an order is placed: verify + store server-side.
  window.FDAuth = {
    get configured() { return configured; },
    get user() { return auth && auth.currentUser; },
    set user(v) {},
    async saveOrder(o) {
      const u = auth && auth.currentUser;
      if (!u || !configured) return;
      try {
        const token = await u.getIdToken();
        const payload = {
          id: o.id, type: o.type, name: o.name, mobile: o.mobile,
          table: o.table, guests: o.guests, pickup: o.pickup,
          house: o.house, street: o.street, area: o.area, city: o.city, pin: o.pin, landmark: o.landmark,
          coupon: o.coupon || '', pay: o.pay, payStatus: o.payStatus,
          paymentId: o.paymentId || '', gatewayOrderId: o.gatewayOrderId || '',
          items: o.items.map(i => ({ id: i.id, qty: i.qty, instr: i.instr || '' }))
        };
        const r = await fetch('/api/orders', {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify(payload)
        });
        const j = await r.json().catch(() => ({}));
        if (r.ok && j.docId) {
          const local = window.FDApp.orders.find(x => x.id === o.id);
          if (local) { local.docId = j.docId; local.fromServer = true; window.FDApp.persistOrders(); }
        }
      } catch { /* offline/server not configured: order stays local */ }
    }
  };
  FDApp.onOrderPlaced = o => { if (window.FDAuth.saveOrder) window.FDAuth.saveOrder(o); };

  /* ---------- Checkout prompt ---------- */
  function renderCheckoutAuth() {
    const el = $('#checkoutAuth'); if (!el) return;
    if (window.FDApp.view !== 'details') { el.innerHTML = ''; guestDismissed = false; return; }
    const u = auth && auth.currentUser;
    if (u) {
      el.innerHTML = `<div class="panel acctnote">Signed in as <b>${esc(u.displayName || u.email)}</b> — this order will be saved to your account.${isAdminUser ? ' <a href="#admin">Admin</a>' : ''}</div>`;
    } else if (guestDismissed) {
      el.innerHTML = '';
    } else {
      el.innerHTML = `<div class="panel acctnote"><b>Have an account?</b> Login or create one to save your orders and addresses, or continue as a guest.<div class="btns" style="margin-top:.6rem">
        <a class="btn" href="#login">Login</a><a class="btn ghost dark" href="#register">Create Account</a>
        <button class="btn ghost dark" id="guestCheckout" type="button">Continue as Guest</button></div></div>`;
      $('#guestCheckout').onclick = () => { guestDismissed = true; renderCheckoutAuth(); };
    }
  }

  /* ---------- Profile page ---------- */
  async function renderProfile() {
    const el = $('#profileBody'); if (!el) return;
    const u = auth.currentUser;
    if (!u) { el.innerHTML = authReady ? '<p class="empty">Please <a href="#login">login</a> to view your profile.</p>' : '<p class="empty">Loading…</p>'; return; }
    const p = (await loadProfile()) || {};
    const tab = sessionStorage.getItem('fd_profile_tab') || 'details';
    sessionStorage.removeItem('fd_profile_tab');
    el.innerHTML = `
      <div class="cols"><div>
        <section class="panel"><div class="ph"><h3>Profile</h3>${u.emailVerified ? '' : `<button class="lnk" id="resendProfile" type="button">Resend verification email</button>`}</div>
          <div class="acct">
            ${u.photoURL ? `<img src="${esc(u.photoURL)}" alt="">` : '<div class="avatar-fb">🧑</div>'}
            <div><b>${esc(u.displayName || 'Customer')}</b><br><small>${esc(u.email || '')}</small></div>
          </div>
          <form id="profileForm" novalidate>
            <label>Full name<input name="name" value="${esc(u.displayName || '')}" autocomplete="name"><small class="err"></small></label>
            <label>Mobile number<input name="mobile" value="${esc(p.mobile || '')}" inputmode="numeric" maxlength="10" autocomplete="tel" placeholder="10-digit number"><small class="err"></small></label>
            <p class="err autherr" id="profileErr"></p>
            <div class="btns"><button class="btn" type="submit">Save changes</button><button class="btn ghost dark" id="profileLogout" type="button">Logout</button></div>
          </form>
        </section>
        <section class="panel" id="addressesPanel">
          <div class="ph"><h3>Saved delivery addresses</h3><button class="lnk" id="addAddrBtn" type="button">+ Add address</button></div>
          <div id="addrList"></div>
          <form id="addrForm" hidden novalidate>
            <label>Label<input name="label" placeholder="Home / Work / Other" maxlength="20"><small class="err"></small></label>
            <label>House / flat / street<input name="line1" maxlength="120" required><small class="err"></small></label>
            <label>Area<input name="area" maxlength="80"><small class="err"></small></label>
            <label>City<input name="city" maxlength="80" required><small class="err"></small></label>
            <label>PIN code<input name="pin" inputmode="numeric" maxlength="6" required><small class="err"></small></label>
            <p class="err autherr" id="addrErr"></p>
            <div class="btns"><button class="btn" type="submit">Save address</button><button class="btn ghost dark" id="addrCancel" type="button">Cancel</button></div>
          </form>
        </section>
      </div>
      <aside class="panel"><h3>Quick links</h3>
        <p><a class="lnk" href="#orders">My Orders →</a></p>
        <p><a class="lnk" href="#menu">Continue Shopping →</a></p>
        ${isAdminUser ? '<p><a class="lnk" href="#admin">Admin Dashboard →</a></p>' : ''}
      </aside></div>`;

    $('#profileForm').addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.target, name = f.name.value.trim(), mob = f.mobile.value.trim();
      setErr('#profileErr', '');
      if (name.length < 2) return setErr('#profileErr', 'Enter your full name.');
      if (mob && !/^[6-9]\d{9}$/.test(mob)) return setErr('#profileErr', 'Enter a valid 10-digit mobile number.');
      busy(f, true);
      try {
        if (name !== (u.displayName || '')) await u.updateProfile({ displayName: name });
        await saveProfile({ displayName: name, mobile: mob });
        toast('Profile updated.'); renderProfile();
      } catch (err) { setErr('#profileErr', errText(err.code)); }
      finally { busy(f, false); }
    });
    $('#profileLogout').onclick = doLogout;
    const rp = $('#resendProfile'); if (rp) rp.onclick = onResendVerify;
    $('#addAddrBtn').onclick = () => { $('#addrForm').hidden = false; $('#addAddrBtn').hidden = true; };
    $('#addrCancel').onclick = () => { $('#addrForm').hidden = true; $('#addAddrBtn').hidden = false; $('#addrForm').reset(); };
    $('#addrForm').addEventListener('submit', saveAddress);
    loadAddresses();
    if (tab === 'addresses') $('#addressesPanel').scrollIntoView();
  }

  async function loadAddresses() {
    const u = auth.currentUser, list = $('#addrList'); if (!u || !db || !list) return;
    try {
      const snap = await db.collection('users').doc(u.uid).collection('addresses').get();
      const docs = snap.docs;
      list.innerHTML = docs.length ? docs.map(d => {
        const a = d.data();
        return `<div class="addr"><div><b>${esc(a.label || 'Address')}</b><br><small>${esc([a.line1, a.area, a.city, a.pin].filter(Boolean).join(', '))}</small></div>
          <button class="rmbtn" data-deladdr="${d.id}" type="button">Remove</button></div>`;
      }).join('') : '<p class="empty">No saved addresses yet.</p>';
      qa('[data-deladdr]', list).forEach(b => b.onclick = async () => {
        await db.collection('users').doc(u.uid).collection('addresses').doc(b.dataset.deladdr).delete().catch(() => {});
        loadAddresses();
      });
    } catch { list.innerHTML = '<p class="empty">Could not load addresses.</p>'; }
  }

  async function saveAddress(e) {
    e.preventDefault();
    const f = e.target, u = auth.currentUser;
    const a = { label: f.label.value.trim() || 'Address', line1: f.line1.value.trim(), area: f.area.value.trim(), city: f.city.value.trim(), pin: f.pin.value.trim() };
    setErr('#addrErr', '');
    if (a.line1.length < 3) return setErr('#addrErr', 'Enter house / flat / street.');
    if (a.city.length < 2) return setErr('#addrErr', 'Enter your city.');
    if (!/^[1-9]\d{5}$/.test(a.pin)) return setErr('#addrErr', 'Enter a valid 6-digit PIN code.');
    busy(f, true);
    try {
      await db.collection('users').doc(u.uid).collection('addresses').add({ ...a, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
      f.reset(); f.hidden = true; $('#addAddrBtn').hidden = false; loadAddresses(); toast('Address saved.');
    } catch { setErr('#addrErr', 'Could not save address. Try again.'); }
    finally { busy(f, false); }
  }

  /* ---------- Admin dashboard ---------- */
  const ORDER_STATUS = ['placed', 'confirmed', 'preparing', 'out_for_delivery', 'ready', 'delivered', 'completed', 'cancelled'];
  async function renderAdmin() {
    const el = $('#adminBody'); if (!el) return;
    const u = auth.currentUser;
    if (!u) { el.innerHTML = authReady ? '<p class="empty">Please <a href="#login">login</a> first.</p>' : '<p class="empty">Loading…</p>'; return; }
    if (!isAdminUser) {
      // Server-side role check with the verified ID token.
      try {
        const token = await u.getIdToken();
        const r = await fetch('/api/admin/ping', { headers: { Authorization: 'Bearer ' + token } });
        if (!r.ok) { el.innerHTML = '<p class="empty">⛔ Admin access required. This account does not have admin permissions.</p>'; return; }
      } catch { el.innerHTML = '<p class="empty">Could not verify admin access. Try again later.</p>'; return; }
    }
    el.innerHTML = '<p class="empty">Loading dashboard…</p>';
    try {
      const [os, ms] = await Promise.all([
        db.collection('orders').limit(300).get(),
        db.collection('menuItems').get()
      ]);
      const orders = os.docs.map(d => ({ docId: d.id, ...toLocalOrder(d) })).sort((a, b) => (b.ts || 0) - (a.ts || 0));
      const overrides = {}; ms.forEach(d => { overrides[d.id] = d.data(); });
      renderAdminBody(el, orders, overrides);
    } catch (err) {
      el.innerHTML = '<p class="empty">Could not load admin data. Make sure Firestore rules allow admin reads.</p>';
    }
  }

  function renderAdminBody(el, orders, overrides) {
    const total = orders.reduce((s, o) => s + (o.total || 0), 0);
    const today = new Date().toDateString();
    const todayOrders = orders.filter(o => new Date(o.ts).toDateString() === today);
    const revenue = orders.filter(o => !['cancelled', 'rejected'].includes(o.status)).reduce((s, o) => s + (o.total || 0), 0);
    el.innerHTML = `
      <div class="stats">
        <div class="stat"><b>${orders.length}</b><span>Total orders</span></div>
        <div class="stat"><b>${todayOrders.length}</b><span>Today</span></div>
        <div class="stat"><b>${money(revenue)}</b><span>Revenue</span></div>
        <div class="stat"><b>${orders.filter(o => o.status === 'placed').length}</b><span>Pending</span></div>
      </div>
      <section class="panel"><h3>Orders</h3>
        <div class="tblwrap"><table class="atbl">
          <thead><tr><th>Order</th><th>Customer</th><th>Type</th><th>Total</th><th>Payment</th><th>Status</th><th></th></tr></thead>
          <tbody>${orders.map(o => `<tr>
            <td><b>${esc(o.id)}</b><br><small>${new Date(o.ts).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</small></td>
            <td>${esc(o.name || '')}<br><small>${esc(o.mobile || '')}</small></td>
            <td>${esc(o.type || '')}</td><td><b>${money(o.total || 0)}</b></td>
            <td><small>${esc(o.pay || '')}<br>${esc(o.payStatus || '')}${o.paymentId ? '<br>ID: ' + esc(o.paymentId) : ''}</small></td>
            <td><select data-status="${o.docId}" class="stsel">${ORDER_STATUS.map(s => `<option ${o.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></td>
            <td><button class="lnk" data-vieworder="${o.docId}">View</button></td></tr>`).join('') || '<tr><td colspan="7">No orders yet.</td></tr>'}</tbody>
        </table></div>
      </section>
      <section class="panel"><h3>Menu items — price &amp; availability</h3>
        <p class="note">Changes apply to the menu for all customers (price overrides are also enforced by the payment server).</p>
        <div class="tblwrap"><table class="atbl">
          <thead><tr><th>Item</th><th>Category</th><th>Price (₹)</th><th>Available</th></tr></thead>
          <tbody>${window.FDApp.items.map((it, id) => {
            const ov = overrides[String(id)] || {};
            const price = ov.price ?? it.price, avail = ov.available ?? it.available !== false;
            return `<tr><td>${esc(it.name)}</td><td>${esc(it.cat)}</td>
              <td><input type="number" min="1" value="${price}" data-mprice="${id}" class="mprice"></td>
              <td><input type="checkbox" ${avail ? 'checked' : ''} data-mavail="${id}"></td></tr>`;
          }).join('')}</tbody></table></div>
        <button class="btn" id="saveMenu" type="button" style="margin-top:.8rem">Save menu changes</button>
      </section>`;

    qa('[data-status]', el).forEach(sel => sel.onchange = async () => {
      const status = sel.value, docId = sel.dataset.status;
      try {
        await db.collection('orders').doc(docId).update({ status });
        toast('Order status updated to ' + status);
        const o = orders.find(x => x.docId === docId); if (o) o.status = status;
      } catch { toast('Could not update status. Admin permission required.'); sel.value = orders.find(x => x.docId === docId)?.status || 'placed'; }
    });
    $('#saveMenu').onclick = saveMenuChanges;
    qa('[data-vieworder]', el).forEach(b => b.onclick = () => {
      const o = orders.find(x => x.docId === b.dataset.vieworder);
      if (o) toast(`${o.id}: ${o.name} · ${o.items.map(i => i.qty + '× ' + i.name).join(', ')}`);
    });
  }

  async function saveMenuChanges() {
    const items = window.FDApp.items, batch = [];
    qa('[data-mprice]').forEach(inp => {
      const id = inp.dataset.mprice, price = Math.round(Number(inp.value));
      if (price > 0) batch.push([id, { price }]);
    });
    qa('[data-mavail]').forEach(inp => batch.push([inp.dataset.mavail, { available: inp.checked }]));
    // merge price+available per id
    const merged = {};
    batch.forEach(([id, p]) => { merged[id] = { ...(merged[id] || {}), ...p }; });
    try {
      for (const [id, fields] of Object.entries(merged)) {
        await db.collection('menuItems').doc(id).set({ ...fields, updatedAt: firebase.firestore.FieldValue.serverTimestamp(), updatedBy: auth.currentUser.uid }, { merge: true });
        const it = items[Number(id)];
        if (it) { if (fields.price) it.price = fields.price; if ('available' in fields) it.available = fields.available; }
      }
      window.FDApp.refreshMenu(); toast('Menu updated.');
    } catch { toast('Could not save menu changes. Admin permission required.'); }
  }
})();
