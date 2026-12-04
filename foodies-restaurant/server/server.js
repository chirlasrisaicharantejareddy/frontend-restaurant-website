'use strict';
/* Foodies Restaurant: small payment server (Razorpay).
   - Serves the website and exposes /api/config, /api/create-order, /api/verify-payment.
   - Prices are recalculated here from the menu in script.js, so a customer cannot change the amount.
   - Keys come from environment variables (.env). They are never sent to the browser except the public Key ID. */
const path = require('path'), crypto = require('crypto'), vm = require('vm'), fs = require('fs');
const express = require('express');
const ROOT = path.join(__dirname, '..');

function loadPricing() {            // reads the same menu, tax, delivery fee and coupons the website uses
  const src = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
  const grab = re => { const m = src.match(re); if (!m) throw new Error('Pricing data not found in script.js: ' + re); return vm.runInNewContext('(' + m[1] + ')'); };
  return {
    menu: grab(/const RAW = (\[[\s\S]*?\n\]);/).map((a, i) => ({ id: i, name: a[1], price: a[3], veg: a[4] })),
    tax: grab(/const TAX_RATE = ([\d.]+)/), fee: grab(/const DELIVERY_FEE = (\d+)/),
    coupons: grab(/const COUPONS = (\{[\s\S]*?\n\});/)
  };
}
const httpErr = (status, message) => Object.assign(new Error(message), { status });

function priceCart(P, items, couponCode, type, overrides) {
  if (!['dinein', 'takeaway', 'delivery'].includes(type)) throw httpErr(400, 'Invalid order type.');
  if (!Array.isArray(items) || !items.length || items.length > 40) throw httpErr(400, 'Your cart is empty or invalid.');
  let sub = 0;
  for (const it of items) {
    const id = Number(it.id), qty = Number(it.qty), m = P.menu[id];
    if (!Number.isInteger(id) || !m || !Number.isInteger(qty) || qty < 1 || qty > 20) throw httpErr(400, 'Invalid item in cart.');
    const ov = overrides && overrides.get(id);
    if (ov && ov.available === false) throw httpErr(400, `"${m.name}" is currently unavailable.`);
    const price = ov && typeof ov.price === 'number' && ov.price > 0 ? ov.price : m.price;
    sub += price * qty;
  }
  const code = String(couponCode || '').toUpperCase(), c = P.coupons[code];
  const discount = c && sub >= c.min ? (c.flat ? c.flat : Math.min(c.max, Math.round(sub * c.pct / 100))) : 0;
  const tax = Math.round((sub - discount) * P.tax), fee = type === 'delivery' ? P.fee : 0;
  return { sub, discount, code: discount ? code : '', tax, fee, total: sub - discount + tax + fee };
}

function createApp({ razorpay, keyId, keySecret, firebase = {}, admin = null, pricing = loadPricing() }) {
  const app = express(), pending = new Map(), hits = new Map();
  const online = !!(razorpay && keyId && keySecret);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));
  app.use('/api', (req, res, next) => {          // basic rate limit: 30 requests per minute per IP
    const k = req.ip, now = Date.now(), h = (hits.get(k) || []).filter(t => now - t < 60000);
    if (h.length >= 30) return res.status(429).json({ error: 'Too many requests. Please wait a minute.' });
    h.push(now); hits.set(k, h); next();
  });
  app.get('/api/config', (req, res) => res.json({ online, keyId: online ? keyId : null }));

  // Public Firebase web config. Firebase client keys are identifiers, not secrets;
  // they only allow the exact operations allowed by Firestore/Auth security rules.
  const fb = ['apiKey', 'authDomain', 'projectId', 'appId'].every(k => typeof firebase[k] === 'string' && firebase[k]);
  app.get('/api/firebase-config', (req, res) => res.json(fb
    ? { enabled: true, apiKey: firebase.apiKey, authDomain: firebase.authDomain, projectId: firebase.projectId,
        storageBucket: firebase.storageBucket || '', messagingSenderId: firebase.messagingSenderId || '', appId: firebase.appId }
    : { enabled: false }));

  /* ---------- Customer orders (Firebase Auth required) ---------- */
  const accountsOn = !!(admin && admin.apps && admin.apps.length);
  const bearer = req => { const m = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i); return m ? m[1] : null; };
  async function verifyUser(req) {
    if (!accountsOn) throw httpErr(503, 'Customer accounts are not configured on the server.');
    const token = bearer(req);
    if (!token) throw httpErr(401, 'Please sign in to save your order to your account.');
    try { return await admin.auth().verifyIdToken(token); }
    catch { throw httpErr(401, 'Your session has expired. Please sign in again.'); }
  }
  const isAdmin = d => d.admin === true;
  const str = (v, n) => String(v ?? '').trim().slice(0, n);
  const num = v => { const n = Number(v); return Number.isFinite(n) ? n : undefined; };

  // Admin-managed menu overrides (Firestore menuItems), cached for 60s.
  let ovCache = { at: 0, map: null };
  async function menuOverrides() {
    if (!accountsOn) return null;
    if (ovCache.map && Date.now() - ovCache.at < 60000) return ovCache.map;
    try {
      const snap = await admin.firestore().collection('menuItems').get();
      const map = new Map();
      snap.forEach(d => { const id = parseInt(d.id, 10); if (Number.isInteger(id)) map.set(id, d.data()); });
      ovCache = { at: Date.now(), map };
    } catch { /* keep stale cache */ }
    return ovCache.map;
  }

  app.post('/api/orders', async (req, res, next) => {
    try {
      const d = await verifyUser(req);
      const b = req.body || {};
      const ov = await menuOverrides();
      const calc = priceCart(pricing, b.items, b.coupon, b.type, ov);   // totals are always recomputed here
      const items = b.items.map(it => {
        const m = pricing.menu[Number(it.id)];
        const o = ov && ov.get(m.id);
        const price = o && typeof o.price === 'number' && o.price > 0 ? o.price : m.price;
        return { id: m.id, name: m.name, qty: Number(it.qty), price, veg: !!m.veg,
          instr: str(it.instr, 80) };
      });
      const order = {
        uid: d.uid, id: str(b.id, 40) || ('FD' + Date.now().toString(36).toUpperCase()), ts: Date.now(),
        type: b.type, name: str(b.name, 80), mobile: str(b.mobile, 15),
        table: str(b.table, 10), guests: num(b.guests), pickup: str(b.pickup, 5),
        house: str(b.house, 120), street: str(b.street, 120), area: str(b.area, 80),
        city: str(b.city, 80), pin: str(b.pin, 6), landmark: str(b.landmark, 120),
        items, sub: calc.sub, discount: calc.discount, coupon: calc.code,
        tax: calc.tax, fee: calc.fee, total: calc.total,
        pay: str(b.pay, 20), payStatus: str(b.payStatus, 60),
        paymentId: str(b.paymentId, 60), gatewayOrderId: str(b.gatewayOrderId, 60),
        status: 'placed', createdAt: admin.firestore.FieldValue.serverTimestamp()
      };
      if (order.guests === undefined) delete order.guests;
      const ref = await admin.firestore().collection('orders').add(order);
      res.json({ ok: true, id: order.id, docId: ref.id });
    } catch (e) { next(e); }
  });

  app.get('/api/admin/ping', async (req, res, next) => {
    try {
      if (!accountsOn) throw httpErr(503, 'Accounts are not configured.');
      const d = await verifyUser(req);
      if (!isAdmin(d)) throw httpErr(403, 'Admin access required.');
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  app.post('/api/create-order', async (req, res, next) => {
    try {
      if (!online) throw httpErr(503, 'Online payments are not configured.');
      const { items, coupon, type } = req.body || {};
      const calc = priceCart(pricing, items, coupon, type, await menuOverrides());
      const order = await razorpay.orders.create({ amount: calc.total * 100, currency: 'INR', receipt: 'FD' + Date.now(), notes: { type } });
      pending.set(order.id, { calc, amount: calc.total * 100, verified: null, at: Date.now() });
      for (const [k, v] of pending) if (Date.now() - v.at > 3600000) pending.delete(k);
      res.json({ orderId: order.id, amount: order.amount, currency: order.currency, keyId, calc });
    } catch (e) { next(e); }
  });

  app.post('/api/verify-payment', async (req, res, next) => {
    try {
      if (!online) throw httpErr(503, 'Online payments are not configured.');
      const { razorpay_order_id: oid, razorpay_payment_id: pid, razorpay_signature: sig } = req.body || {};
      const rec = pending.get(oid);
      if (!rec || typeof pid !== 'string' || typeof sig !== 'string') throw httpErr(400, 'Unknown payment. Please contact the restaurant with your payment ID.');
      const expected = crypto.createHmac('sha256', keySecret).update(oid + '|' + pid).digest('hex');
      const a = Buffer.from(expected), b = Buffer.from(sig);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw httpErr(400, 'Payment signature could not be verified.');
      if (rec.verified && rec.verified.paymentId !== pid) throw httpErr(409, 'This order already has a different payment.');
      if (!rec.verified) {                       // confirm with Razorpay that the money matches the order
        const p = await razorpay.payments.fetch(pid);
        if (p.order_id !== oid || p.amount !== rec.amount || !['captured', 'authorized'].includes(p.status)) throw httpErr(400, 'Payment details do not match the order.');
        rec.verified = { paymentId: pid };
      }
      res.json({ verified: true, paymentId: pid, calc: rec.calc });
    } catch (e) { next(e); }
  });

  app.use((req, res, next) => /^\/(server|node_modules|package|\.env|\.git|README)/i.test(req.path) ? res.status(404).end() : next());
  app.use(express.static(ROOT, { dotfiles: 'deny', index: 'index.html' }));
  app.use((err, req, res, next) => {              // never leak internal details
    const status = err.status || (err.statusCode >= 400 && err.statusCode < 500 ? 502 : 500);
    if (status >= 500) console.error('Payment server error:', err.error ? JSON.stringify(err.error) : err.message);
    res.status(status).json({ error: status >= 500 ? 'The payment service had a problem. Please try again.' : err.message });
  });
  return app;
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(ROOT, '.env') });
  const { RAZORPAY_KEY_ID: keyId, RAZORPAY_KEY_SECRET: keySecret, PORT = 3000 } = process.env;
  const firebase = {
    apiKey: process.env.FIREBASE_API_KEY, authDomain: process.env.FIREBASE_AUTH_DOMAIN,
    projectId: process.env.FIREBASE_PROJECT_ID, storageBucket: process.env.FIREBASE_STORAGE_BUCKET,
    messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID, appId: process.env.FIREBASE_APP_ID
  };
  let razorpay = null;
  if (keyId && keySecret) { const Razorpay = require('razorpay'); razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret }); }
  const admin = require('./firebase-admin').getAdmin();
  createApp({ razorpay, keyId, keySecret, firebase, admin }).listen(PORT, () => {
    console.log(`Foodies Restaurant running at http://localhost:${PORT}`);
    console.log(razorpay ? `Online payments: ON (${keyId.startsWith('rzp_live') ? 'LIVE' : 'TEST'} mode)` : 'Online payments: OFF (add Razorpay keys to .env). Demo payments still work.');
  });
}
module.exports = { createApp, priceCart, loadPricing };
