'use strict';
/* Foodies Restaurant: backend server (Razorpay + Firebase ID token verification).
   - Serves the website and exposes /api/config, /api/me, /api/orders, /api/create-order, /api/verify-payment.
   - Prices are recalculated here from the menu in script.js, so a customer cannot change the amount.
   - Verifies Firebase ID tokens against Google's public X.509 certificates (no private service account key required).
   - Keys come from environment variables (.env). Private secrets are never sent to the browser. */
const path = require('path'), crypto = require('crypto'), vm = require('vm'), fs = require('fs');
const express = require('express');
const ROOT = path.join(__dirname, '..');
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

function loadPricing() {            // reads tax, delivery fee and coupons from script.js; menu prices are fetched live from Firestore
  const src = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
  const grab = re => { const m = src.match(re); if (!m) throw new Error('Pricing data not found in script.js: ' + re); return vm.runInNewContext('(' + m[1] + ')'); };
  return {
    menu: [],
    tax: grab(/const TAX_RATE = ([\d.]+)/), fee: grab(/const DELIVERY_FEE = (\d+)/),
    coupons: grab(/const COUPONS = (\{[\s\S]*?\n\});/)
  };
}

let menuCache = { items: [], expiresAt: 0 };
async function getLiveMenu(projectId, fallbackMenu = []) {
  const now = Date.now();
  if (menuCache.items.length && now < menuCache.expiresAt) return menuCache.items;
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/menu?pageSize=200`;
    const r = await fetch(url);
    if (!r.ok) throw new Error('Firestore menu fetch failed: ' + r.status);
    const j = await r.json();
    const docs = Array.isArray(j.documents) ? j.documents : [];
    const items = docs.map(d => {
      const f = d.fields || {};
      const id = String(d.name || '').split('/').pop();
      const priceVal = f.price ? Number(f.price.integerValue ?? f.price.doubleValue ?? 0) : 0;
      const legacyVal = f.legacyIndex ? Number(f.legacyIndex.integerValue ?? f.legacyIndex.doubleValue) : null;
      const avail = f.available ? Boolean(f.available.booleanValue) : true;
      return {
        id,
        legacyIndex: Number.isFinite(legacyVal) ? legacyVal : null,
        name: f.name?.stringValue || id,
        price: priceVal,
        available: avail
      };
    });
    if (items.length) {
      menuCache = { items, expiresAt: now + 15000 };
      return items;
    }
  } catch (e) {
    if (fallbackMenu.length) return fallbackMenu;
    throw e;
  }
  return fallbackMenu;
}

const httpErr = (status, message) => Object.assign(new Error(message), { status });

function priceCart(P, items, couponCode, type) {
  if (!['dinein', 'takeaway', 'delivery'].includes(type)) throw httpErr(400, 'Invalid order type.');
  if (!Array.isArray(items) || !items.length || items.length > 40) throw httpErr(400, 'Your cart is empty or invalid.');
  const findMenuItem = rawId => {
    if (Array.isArray(P.menu)) {
      return P.menu.find(m => m && (String(m.id) === String(rawId) || (m.legacyIndex !== null && m.legacyIndex !== undefined && String(m.legacyIndex) === String(rawId))));
    }
    return null;
  };
  let sub = 0;
  for (const it of items) {
    const qty = Number(it.qty);
    const m = findMenuItem(it.id);
    if (!m || !Number.isInteger(qty) || qty < 1 || qty > 20) throw httpErr(400, 'Invalid item in cart.');
    if (m.available === false) throw httpErr(400, `${m.name || 'An item'} is currently unavailable.`);
    sub += m.price * qty;
  }
  const code = String(couponCode || '').toUpperCase(), c = P.coupons[code];
  const discount = c && sub >= c.min ? (c.flat ? c.flat : Math.min(c.max, Math.round(sub * c.pct / 100))) : 0;
  const tax = Math.round((sub - discount) * P.tax), fee = type === 'delivery' ? P.fee : 0;
  return { sub, discount, code: discount ? code : '', tax, fee, total: sub - discount + tax + fee };
}

function readFirebasePublicConfig(env = process.env) {
  const pick = k => String(env[k] || '').trim();
  return {
    apiKey: pick('FIREBASE_API_KEY'),
    authDomain: pick('FIREBASE_AUTH_DOMAIN') || 'foodies-restaurant-904dc.firebaseapp.com',
    projectId: pick('FIREBASE_PROJECT_ID') || 'foodies-restaurant-904dc',
    storageBucket: pick('FIREBASE_STORAGE_BUCKET') || 'foodies-restaurant-904dc.firebasestorage.app',
    messagingSenderId: pick('FIREBASE_MESSAGING_SENDER_ID'),
    appId: pick('FIREBASE_APP_ID')
  };
}

let certCache = { certs: null, fetchedAt: 0, expiresAt: 0 };
async function getGoogleCerts(force = false) {
  const now = Date.now();
  if (!force && certCache.certs && now < certCache.expiresAt) return certCache.certs;
  const res = await fetch(GOOGLE_CERTS_URL);
  if (!res.ok) throw httpErr(503, 'Could not fetch Firebase signing certificates.');
  const cc = res.headers.get('cache-control') || '';
  const m = cc.match(/max-age=(\d+)/i);
  const maxAgeMs = (m ? Number(m[1]) : 3600) * 1000;
  const certs = await res.json();
  certCache = { certs, fetchedAt: now, expiresAt: now + maxAgeMs };
  return certs;
}

function b64UrlJson(seg) {
  const pad = seg.replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(Buffer.from(pad, 'base64').toString('utf8'));
}

async function verifyFirebaseIdToken(idToken, projectId) {
  if (!projectId) throw httpErr(503, 'Firebase project ID is not configured on the server.');
  if (typeof idToken !== 'string' || !idToken) throw httpErr(401, 'Missing authentication token.');
  const parts = idToken.split('.');
  if (parts.length !== 3) throw httpErr(401, 'Invalid authentication token.');
  let header, payload;
  try {
    header = b64UrlJson(parts[0]);
    payload = b64UrlJson(parts[1]);
  } catch {
    throw httpErr(401, 'Malformed authentication token.');
  }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw httpErr(401, 'Unsupported authentication token header.');
  }
  let certs = await getGoogleCerts(false);
  if (!certs[header.kid] && Date.now() - certCache.fetchedAt > 30000) {
    certs = await getGoogleCerts(true);
  }
  const certPem = certs[header.kid];
  if (!certPem) throw httpErr(401, 'Unknown token signing key.');

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(parts[0] + '.' + parts[1]);
  verifier.end();
  const sigBuf = Buffer.from(parts[2].replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (!verifier.verify(crypto.createPublicKey(certPem), sigBuf)) {
    throw httpErr(401, 'Invalid token signature.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) throw httpErr(401, 'Authentication session expired. Please log in again.');
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 60) throw httpErr(401, 'Token issued-at time is invalid.');
  if (payload.auth_time !== undefined && (typeof payload.auth_time !== 'number' || payload.auth_time > nowSec + 60)) {
    throw httpErr(401, 'Token auth_time is invalid.');
  }
  if (payload.aud !== projectId) throw httpErr(401, 'Token audience mismatch.');
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw httpErr(401, 'Token issuer mismatch.');
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128) {
    throw httpErr(401, 'Token subject (UID) is invalid.');
  }
  if (payload.firebase && payload.firebase.sign_in_provider === 'anonymous') {
    throw httpErr(401, 'Anonymous accounts cannot place orders. Please log in.');
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : '',
    emailVerified: !!payload.email_verified,
    name: typeof payload.name === 'string' ? payload.name : '',
    claims: payload
  };
}

function bearerToken(req) {
  const h = String(req.headers.authorization || '');
  const m = h.match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : '';
}

function createApp({
  razorpay = null,
  keyId = null,
  keySecret = null,
  pricing = loadPricing(),
  firebaseConfig = readFirebasePublicConfig(),
  verifyIdToken = null
} = {}) {
  const app = express(), pending = new Map(), hits = new Map();
  const online = !!(razorpay && keyId && keySecret);
  const projectId = firebaseConfig.projectId || 'foodies-restaurant-904dc';
  const verifyToken = verifyIdToken || (tok => verifyFirebaseIdToken(tok, projectId));

  const requireAuth = async (req, res, next) => {
    try {
      const tok = bearerToken(req);
      if (!tok) throw httpErr(401, 'Authentication required. Please log in.');
      req.user = await verifyToken(tok);
      next();
    } catch (e) {
      next(e.status ? e : httpErr(401, 'Invalid or expired authentication token.'));
    }
  };

  const optionalAuth = async (req, res, next) => {
    try {
      const tok = bearerToken(req);
      if (!tok) { req.user = null; return next(); }
      req.user = await verifyToken(tok);
      next();
    } catch (e) {
      next(e.status ? e : httpErr(401, 'Invalid or expired authentication token.'));
    }
  };

  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  app.use('/api', (req, res, next) => {          // basic rate limit: 60 requests per minute per IP
    const k = req.ip, now = Date.now(), h = (hits.get(k) || []).filter(t => now - t < 60000);
    if (h.length >= 60) return res.status(429).json({ error: 'Too many requests. Please wait a minute.' });
    h.push(now); hits.set(k, h); next();
  });

  app.get('/api/config', (req, res) => {
    res.json({ online, keyId: online ? keyId : null, firebase: firebaseConfig });
  });

  app.get('/api/me', requireAuth, (req, res) => {
    res.json({
      uid: req.user.uid,
      email: req.user.email,
      emailVerified: req.user.emailVerified,
      name: req.user.name
    });
  });

  app.post('/api/orders', requireAuth, async (req, res, next) => {
    try {
      const body = req.body || {};
      if (body.uid && body.uid !== req.user.uid) {
        throw httpErr(403, 'You cannot place or access orders for another user.');
      }
      if (body.paymentVerified === true || (body.status && body.status !== 'Order Placed') ||
          'role' in body || 'isAdmin' in body || 'admin' in body || 'permissions' in body) {
        throw httpErr(403, 'Customers cannot modify order status, verified payment flags, or permissions.');
      }
      const liveMenu = await getLiveMenu(projectId, pricing.menu);
      const calc = priceCart({ ...pricing, menu: liveMenu }, body.items, body.coupon, body.type);
      res.json({
        ok: true,
        uid: req.user.uid,
        calc,
        status: 'Order Placed',
        paymentVerified: false
      });
    } catch (e) { next(e); }
  });

  app.post('/api/create-order', requireAuth, async (req, res, next) => {
    try {
      if (!online) throw httpErr(503, 'Online payments are not configured.');
      const { items, coupon, type } = req.body || {};
      const liveMenu = await getLiveMenu(projectId, pricing.menu);
      const calc = priceCart({ ...pricing, menu: liveMenu }, items, coupon, type);
      const notes = { type };
      if (req.user) notes.uid = req.user.uid;
      const order = await razorpay.orders.create({ amount: calc.total * 100, currency: 'INR', receipt: 'FD' + Date.now(), notes });
      pending.set(order.id, { calc, amount: calc.total * 100, verified: null, uid: req.user ? req.user.uid : null, at: Date.now() });
      for (const [k, v] of pending) if (Date.now() - v.at > 3600000) pending.delete(k);
      res.json({ orderId: order.id, amount: order.amount, currency: order.currency, keyId, calc });
    } catch (e) { next(e); }
  });

  app.post('/api/verify-payment', requireAuth, async (req, res, next) => {
    try {
      if (!online) throw httpErr(503, 'Online payments are not configured.');
      const { razorpay_order_id: oid, razorpay_payment_id: pid, razorpay_signature: sig } = req.body || {};
      const rec = pending.get(oid);
      if (!rec || typeof pid !== 'string' || typeof sig !== 'string') throw httpErr(400, 'Unknown payment. Please contact the restaurant with your payment ID.');
      if (rec.uid && (!req.user || req.user.uid !== rec.uid)) {
        throw httpErr(req.user ? 403 : 401, 'You are not authorized to verify this payment.');
      }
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

  app.use((req, res, next) => /^\/(server|api|node_modules|package|\.env|\.git|README|firestore\.rules|firebase\.json|\.firebaserc|vercel\.json)/i.test(req.path) ? res.status(404).end() : next());
  app.use(express.static(ROOT, { dotfiles: 'deny', index: 'index.html' }));
  app.use((err, req, res, next) => {              // never leak internal details
    const status = err.status || (err.statusCode >= 400 && err.statusCode < 500 ? 502 : 500);
    if (status >= 500) console.error('Server error:', err.error ? JSON.stringify(err.error) : err.message);
    res.status(status).json({ error: status >= 500 ? 'The server encountered a problem. Please try again.' : err.message });
  });
  return app;
}

function initFromEnv() {
  require('dotenv').config({ path: path.join(ROOT, '.env') });
  const { RAZORPAY_KEY_ID: keyId, RAZORPAY_KEY_SECRET: keySecret } = process.env;
  let razorpay = null;
  if (keyId && keySecret) { const Razorpay = require('razorpay'); razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret }); }
  return createApp({ razorpay, keyId, keySecret, firebaseConfig: readFirebasePublicConfig(process.env) });
}

if (require.main === module) {
  const app = initFromEnv();
  const PORT = process.env.PORT || 3000;
  const hasRz = !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
  app.listen(PORT, () => {
    console.log(`Foodies Restaurant running at http://localhost:${PORT}`);
    console.log(hasRz ? `Online payments: ON` : 'Online payments: OFF (add Razorpay keys to .env). Demo payments still work.');
  });
}
module.exports = { createApp, initFromEnv, priceCart, loadPricing, verifyFirebaseIdToken, readFirebasePublicConfig };
