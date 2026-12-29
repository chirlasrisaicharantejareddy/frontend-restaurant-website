'use strict';
/* ---------- Menu Data (single source of truth: Cloud Firestore `menu` collection) ---------- */
const BASE_CATS = { all: 'All', veg: 'Veg Meals', nonveg: 'Non-Veg Meals', starters: 'Starters', kebabs: 'Special Kebabs', curries: 'Curries', biryani: 'Special Biryani', family: 'Family Packs', icecream: 'Ice Creams', drinks: 'Cool Drinks' };
let CATS = { ...BASE_CATS };
let ITEMS = [];
let menuLoaded = false, menuError = '';
const itemById = id => ITEMS.find(i => String(i.id) === String(id)) || ITEMS.find(i => i.legacyIndex !== null && String(i.legacyIndex) === String(id));
const POPULAR = ['Chicken Biryani', 'Paneer Butter Masala', 'Chicken 65', 'Mutton Biryani', 'Paneer Tikka', 'Butterscotch'];
const VIEWS = ['home', 'menu', 'about', 'contact', 'orders', 'cart', 'details', 'summary', 'payment', 'confirm'];

/* ---------- Helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const money = n => '₹' + Number(n).toLocaleString('en-IN');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } }
};

/* ---------- Settings (demo values, edit freely) ---------- */
const TAX_RATE = 0.05;      // GST on food (5%)
const DELIVERY_FEE = 40;    // ₹ flat charge for Home Delivery only
const COUPONS = {
  FOODIE10: { pct: 10, max: 100, min: 200, text: '10% off up to ₹100 on orders of ₹200 or more' },
  WELCOME50: { flat: 50, min: 300, text: '₹50 off on orders of ₹300 or more' }
};
const TYPES = { dinein: { label: 'Dine-In', icon: '🍽️' }, takeaway: { label: 'Takeaway', icon: '🥡' }, delivery: { label: 'Home Delivery', icon: '🛵' } };
const PAYS = {
  upi: { label: 'UPI', icon: 'assets/images/payments/upi.svg', online: 1 }, gpay: { label: 'Google Pay', icon: 'assets/images/payments/google-pay.svg', online: 1 }, phonepe: { label: 'PhonePe', icon: 'assets/images/payments/phonepe.svg', online: 1 },
  card: { label: 'Credit / Debit Card', icon: 'assets/images/payments/card.png', online: 1 }, cod: { label: 'Cash on Delivery', icon: 'assets/images/payments/cod.svg' }, restaurant: { label: 'Pay at Restaurant', icon: 'assets/images/payments/restaurant.svg' }
};
const payOptions = t => ['upi', 'gpay', 'phonepe', 'card', t === 'delivery' ? 'cod' : 'restaurant'];
const FLOW = {
  delivery: ['Order Placed', 'Confirmed', 'Preparing', 'Out for Delivery', 'Delivered'],
  takeaway: ['Order Placed', 'Confirmed', 'Preparing', 'Ready for Pickup', 'Collected'],
  dinein: ['Order Placed', 'Confirmed', 'Preparing', 'Ready to Serve', 'Served']
};
const STEPS = ['Cart', 'Customer Details', 'Order Summary', 'Payment', 'Confirmation'];
const STEP_OF = { cart: 0, details: 1, summary: 2, payment: 3, confirm: 4 };

/* ---------- State ---------- */
let cart = store.get('fd_cart', {}), inst = store.get('fd_inst', {}), coupon = store.get('fd_coupon', '');
let draft = store.get('fd_draft', { type: 'dinein' }), orders = store.get('fd_orders', []);
let view = 'home', cat = 'all', query = '', toastTimer, placing = false, token = '', couponMsg = '', orderTab = 'active';
let authUser = null, userProfile = null, postAuthView = '', ordersUnsub = null, authReady = false;
const isAuthedUser = u => !!(u && !u.isAnonymous && u.uid);
const lastOrderStatuses = new Map();
if (!COUPONS[coupon]) coupon = '';
const saveDraft = () => store.set('fd_draft', draft);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

function toast(msg) {
  if (!msg) return;
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}
const lines = () => Object.entries(cart).map(([id, qty]) => ({ item: itemById(id), qty })).filter(l => l.item && l.item.available !== false && l.qty > 0);
const unavailableLines = () => Object.entries(cart).map(([id, qty]) => ({ id, item: itemById(id), qty })).filter(l => l.item && l.item.available === false && l.qty > 0);
const count = () => lines().reduce((s, l) => s + l.qty, 0);
const subtotal = () => lines().reduce((s, l) => s + l.qty * l.item.price, 0);
function discountOf(sub) {
  const c = COUPONS[coupon]; if (!c || sub < c.min) return 0;
  return c.flat ? c.flat : Math.min(c.max, Math.round(sub * c.pct / 100));
}
function calc(t) {
  const sub = subtotal(), discount = discountOf(sub), tax = Math.round((sub - discount) * TAX_RATE), fee = t === 'delivery' ? DELIVERY_FEE : 0;
  return { sub, discount, code: discount ? coupon : '', tax, fee, total: sub - discount + tax + fee };
}
const typeLabel = t => TYPES[t] ? TYPES[t].icon + ' ' + TYPES[t].label : t;
const fmtTime = v => { if (!v) return ''; const [h, m] = v.split(':').map(Number); return String((h % 12) || 12).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM'); };
const mini = it => `<div class="mini"><span aria-hidden="true">${it.icon}</span><img src="${it.img}" alt="${esc(it.name)}" loading="lazy" onerror="this.remove()"></div>`;
const vd = it => `<i class="vd ${it.veg ? 'veg' : 'nv'}" title="${it.veg ? 'Veg' : 'Non-veg'}"></i>`;
const rows = (c, feeText, label) => `<div class="pr"><span>Item subtotal</span><span>${money(c.sub)}</span></div>`
  + (c.discount ? `<div class="pr disc"><span>Discount (${esc(c.code)})</span><span>−${money(c.discount)}</span></div>` : '')
  + `<div class="pr"><span>GST (${Math.round(TAX_RATE * 100)}%)</span><span>${money(c.tax)}</span></div>`
  + `<div class="pr"><span>Delivery charges</span><span>${feeText || money(c.fee)}</span></div>`
  + `<div class="pr tot"><span>${label || 'Grand total'}</span><b>${money(c.total)}</b></div>`;

/* ---------- Menu ---------- */
function actHTML(id) {
  const it = itemById(id);
  if (!it || it.available === false) return `<button type="button" class="btn unavail" disabled>Unavailable</button>`;
  const q = cart[it.id] || 0;
  return q ? `<div class="qty"><button type="button" data-cq="-1" data-id="${esc(it.id)}" aria-label="Decrease quantity">−</button><output>${q}</output><button type="button" data-cq="1" data-id="${esc(it.id)}" aria-label="Increase quantity">+</button></div><button type="button" class="rmbtn" data-rm="${esc(it.id)}" aria-label="Remove ${esc(it.name)} from cart">Remove from cart</button>`
    : `<button class="btn" data-add="${esc(it.id)}">Add to cart</button>`;
}
function syncCards() { $$('.act').forEach(a => { a.innerHTML = actHTML(a.dataset.id); }); }
function cardHTML(it) {
  return `<article class="card${it.available === false ? ' is-unavail' : ''}"><div class="thumb"><span class="ico" aria-hidden="true">${it.icon}</span>
  <img src="${esc(it.img)}" alt="${esc(it.name)}" loading="lazy" onerror="this.remove()">
  <i class="dot ${it.veg ? 'veg' : 'nv'}" title="${it.veg ? 'Vegetarian' : 'Non-vegetarian'}"></i>${it.available === false ? '<span class="unavail-tag">Unavailable</span>' : ''}</div>
  <div class="cbody"><h3>${esc(it.name)}</h3><p>${esc(it.desc)}</p>
  <div class="row"><b>${money(it.price)}</b></div><div class="act" data-id="${esc(it.id)}"></div></div></article>`;
}
function renderMenu() {
  if (!menuLoaded && !ITEMS.length) {
    $('#menuGrid').innerHTML = menuError ? `<p class="empty">${esc(menuError)}</p>` : '<p class="empty">Loading live menu…</p>';
    $('#noMatch').hidden = true;
    $('#chips').innerHTML = '';
    return;
  }
  const order = Object.keys(CATS);
  const list = ITEMS.filter(i => (cat === 'all' || i.cat === cat) && i.name.toLowerCase().includes(query.toLowerCase().trim())).sort((a, b) => order.indexOf(a.cat) - order.indexOf(b.cat) || ((a.legacyIndex ?? 9999) - (b.legacyIndex ?? 9999)) || a.name.localeCompare(b.name));
  $('#menuGrid').innerHTML = list.map(cardHTML).join('');
  $('#noMatch').hidden = list.length > 0;
  $('#chips').innerHTML = Object.entries(CATS).map(([k, v]) => `<button class="${k === cat ? 'on' : ''}" data-cat="${esc(k)}">${esc(v)}</button>`).join('');
  syncCards();
}
function renderPopular() {
  if (!menuLoaded && !ITEMS.length) {
    $('#popular').innerHTML = menuError ? `<p class="empty">${esc(menuError)}</p>` : '<p class="empty">Loading popular dishes…</p>';
    return;
  }
  const picks = POPULAR.map(n => ITEMS.find(i => i.name === n)).filter(Boolean);
  const list = picks.length ? picks : ITEMS.slice(0, 6);
  $('#popular').innerHTML = list.map(cardHTML).join('');
  syncCards();
}

/* ---------- Cart ---------- */
function saveCart() { store.set('fd_cart', cart); store.set('fd_inst', inst); store.set('fd_coupon', coupon); refresh(); }
function refresh() { $('#count').textContent = count(); syncCards(); updateBar(); if (view === 'cart') renderCart(); }
function changeQty(id, d) { cart[id] = (cart[id] || 0) + d; if (cart[id] <= 0) { delete cart[id]; delete inst[id]; } saveCart(); }
function updateBar() {
  const bar = $('#cartBar'), n = count(), show = !!n && ['home', 'menu', 'about', 'contact', 'orders', 'cart'].includes(view);
  bar.hidden = !show; document.body.classList.toggle('hasbar', show); if (!show) { bar.innerHTML = ''; return; }
  bar.classList.toggle('cartpage', view === 'cart');
  bar.innerHTML = `<span><b>${n} item${n > 1 ? 's' : ''}</b> · ${money(subtotal())}</span>`
    + (view === 'cart' ? '<button class="btn" data-go="details">Proceed to Checkout</button>' : '<a class="btn" href="#cart">View Cart</a>');
}
const couponHTML = c => coupon
  ? `<div class="cpn ok"><span>🏷️ <b>${coupon}</b> ${c.discount ? 'applied, you save ' + money(c.discount) : 'needs more items (' + COUPONS[coupon].text + ')'}</span><button class="lnk" data-coupon="remove">Remove</button></div>`
  : `<div class="cpn"><div class="cprow"><input id="couponIn" placeholder="Coupon code" maxlength="12" aria-label="Coupon code"><button class="btn" data-coupon="apply">Apply</button></div><small>${esc(couponMsg) || 'Demo codes: FOODIE10, WELCOME50'}</small></div>`;
function applyCoupon() {
  const code = $('#couponIn').value.trim().toUpperCase(), c = COUPONS[code], s = subtotal();
  if (!c) couponMsg = 'Invalid coupon code.';
  else if (s < c.min) couponMsg = `Add ${money(c.min - s)} more to use ${code}.`;
  else { coupon = code; couponMsg = ''; toast('Coupon applied'); }
  saveCart();
}
function renderCart() {
  const ls = lines(), unavail = unavailableLines(), el = $('#cartBody');
  const unavailBanner = unavail.length ? `<p class="note">Some items in your cart are currently unavailable and were excluded: ${unavail.map(u => `${esc(u.item.name)} <button type="button" class="lnk" data-rm="${esc(u.id)}">Remove</button>`).join(', ')}</p>` : '';
  if (!ls.length) { el.innerHTML = unavailBanner + '<p class="empty">Your cart is empty. Add a dish from the menu to begin.</p><div class="btns row"><button class="btn" data-go="menu">Continue Shopping</button></div>'; return; }
  const c = calc('dinein');
  el.innerHTML = unavailBanner + `<div class="cols"><div>${ls.map(({ item, qty }) => `<article class="citem">${mini(item)}
    <div class="cinfo"><h3>${esc(item.name)} ${vd(item)}</h3><small>${money(item.price)} each</small>
    <div class="cact"><div class="qty"><button type="button" data-cq="-1" data-id="${esc(item.id)}" aria-label="Decrease ${esc(item.name)}">−</button><output>${qty}</output><button type="button" data-cq="1" data-id="${esc(item.id)}" aria-label="Increase ${esc(item.name)}">+</button></div><button class="lnk" data-rm="${esc(item.id)}">Remove</button></div>
    <input class="inst" data-inst="${esc(item.id)}" maxlength="80" placeholder="Cooking instructions (e.g. less spicy)" aria-label="Cooking instructions for ${esc(item.name)}" value="${esc(inst[item.id] || '')}"></div>
    <b>${money(qty * item.price)}</b></article>`).join('')}
    <button class="btn ghost dark" data-go="menu">Continue Shopping</button></div>
    <aside class="panel price"><h3>Price details</h3>${couponHTML(c)}${rows(c, 'Added at checkout', 'Total (before delivery)')}
    <button class="btn wide" data-go="details">Proceed to Checkout</button></aside></div>`;
}

/* ---------- Customer details ---------- */
const orderType = () => $('#detailsForm input[name=type]:checked').value;
function setErr(input, msg) {
  input.classList.toggle('bad', !!msg);
  if (input.name === 'pickup') { const p = $('#pickupTime12'); if (p) p.classList.toggle('bad', !!msg); }
  if (input.name === 'arrivalTime') { const p = $('#arrivalTime12'); if (p) p.classList.toggle('bad', !!msg); }
  const e = input.parentElement.querySelector('.err'); if (e) e.textContent = msg || '';
}
function nowIstHHMM(offsetMins = 0) {
  const d = new Date(Date.now() + offsetMins * 60000);
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
  const h = parts.find(p => p.type === 'hour')?.value || '00';
  const m = parts.find(p => p.type === 'minute')?.value || '00';
  return (h === '24' ? '00' : h) + ':' + m;
}
function defaultIstTimePlus30() {
  const t = nowIstHHMM(30);
  return (t >= '11:00' && t <= '23:00') ? t : '';
}
function validateTimeField(t, label) {
  if (!t) return `Choose a ${label}.`;
  if (t < '11:00' || t > '23:00') return `${label.charAt(0).toUpperCase() + label.slice(1)} must be between 11:00 AM and 11:00 PM IST.`;
  if (t < nowIstHHMM()) return `${label.charAt(0).toUpperCase() + label.slice(1)} cannot be in the past (IST).`;
  return '';
}
function errorsFor(d) {
  const e = {}, v = k => String(d[k] ?? '').trim();
  if (v('name').length < 2) e.name = 'Enter your full name.';
  if (!/^[6-9]\d{9}$/.test(v('mobile'))) e.mobile = 'Enter a valid 10-digit mobile number.';
  if (d.type === 'dinein') {
    const err = validateTimeField(v('arrivalTime'), 'preferred arrival time');
    if (err) e.arrivalTime = err;
  }
  if (d.type === 'takeaway') {
    const err = validateTimeField(v('pickup'), 'preferred pickup time');
    if (err) e.pickup = err;
  }
  if (d.type === 'delivery') {
    if (!v('house')) e.house = 'Enter your house or flat number.';
    if (v('street').length < 3) e.street = 'Enter your street name.';
    if (v('area').length < 2) e.area = 'Enter your area.';
    if (v('city').length < 2) e.city = 'Enter your city.';
    if (!/^[1-9]\d{5}$/.test(v('pin'))) e.pin = 'Enter a valid 6-digit PIN code.';
  }
  return e;
}
const valid = d => !Object.keys(errorsFor(d)).length;
function readForm() {
  const d = { ...draft, type: orderType() };
  [...$('#detailsForm').elements].forEach(el => { if (el.name && el.name !== 'type') d[el.name] = el.value; });
  return d;
}
function renderSavedAddresses() {
  const wrap = $('#savedAddrWrap'), chips = $('#savedAddrChips');
  if (!wrap || !chips) return;
  const t = orderType(), list = (authUser && userProfile && Array.isArray(userProfile.addresses)) ? userProfile.addresses : [];
  const show = t === 'delivery' && list.length > 0;
  wrap.hidden = !show;
  if (!show) { chips.innerHTML = ''; return; }
  chips.innerHTML = list.map((a, idx) => `<button type="button" data-use-addr="${idx}">${esc(a.label || 'Address ' + (idx + 1))} (${esc(a.pin || '')})</button>`).join('');
}
function updateFields() {
  const t = orderType();
  $$('#detailsForm [data-for]').forEach(l => { l.hidden = l.dataset.for !== t; });
  renderSavedAddresses();
  $$('#detailsForm .err').forEach(e => e.textContent = ''); $$('#detailsForm .bad').forEach(i => i.classList.remove('bad'));
}
function syncTimeSelects(v, hrId, mnId, apId) {
  const hr = $('#' + hrId), mn = $('#' + mnId), ap = $('#' + apId);
  if (!hr || !mn || !ap) return;
  if (!mn.options.length) {
    mn.innerHTML = '<option value="">Min</option>' + Array.from({ length: 60 }, (_, i) => {
      const s = String(i).padStart(2, '0');
      return `<option value="${s}">${s}</option>`;
    }).join('');
  }
  if (!v || !/^\d{2}:\d{2}$/.test(v)) { hr.value = ''; mn.value = ''; ap.value = 'PM'; return; }
  const [h, m] = v.split(':').map(Number);
  hr.value = String((h % 12) || 12).padStart(2, '0');
  mn.value = String(m).padStart(2, '0');
  ap.value = h < 12 ? 'AM' : 'PM';
}
function readTimeSelects(hrId, mnId, apId, fieldName) {
  const hr = $('#' + hrId)?.value, mn = $('#' + mnId)?.value, ap = $('#' + apId)?.value;
  const hidden = $(`#detailsForm input[name=${fieldName}]`);
  if (!hidden) return;
  if (!hr || !mn || !ap) { hidden.value = ''; return; }
  let h = Number(hr) % 12;
  if (ap === 'PM') h += 12;
  hidden.value = String(h).padStart(2, '0') + ':' + mn;
}
function fillForm() {
  const f = $('#detailsForm');
  if (authUser && userProfile) {
    if (!String(draft.name || '').trim() && userProfile.name) draft.name = userProfile.name;
    if (!String(draft.mobile || '').trim() && userProfile.mobile) draft.mobile = userProfile.mobile;
  }
  const defTime = defaultIstTimePlus30();
  if (defTime) {
    if (!draft.arrivalTime || draft.arrivalTime < nowIstHHMM()) draft.arrivalTime = defTime;
    if (!draft.pickup || draft.pickup < nowIstHHMM()) draft.pickup = defTime;
  }
  saveDraft();
  f.querySelectorAll('input[name=type]').forEach(r => { r.checked = r.value === (draft.type || 'dinein'); });
  [...f.elements].forEach(el => { if (el.name && el.name !== 'type') el.value = draft[el.name] ?? ''; });
  syncTimeSelects(draft.pickup, 'pickupHr', 'pickupMin', 'pickupAmp');
  syncTimeSelects(draft.arrivalTime, 'arrivalHr', 'arrivalMin', 'arrivalAmp');
  updateFields();
}
function submitDetails() {
  draft = readForm(); saveDraft();
  const e = errorsFor(draft);
  $$('#detailsForm [name]').forEach(el => { if (el.name !== 'type') setErr(el, e[el.name]); });
  if (Object.keys(e).length) return toast('Please fix the highlighted fields.');
  location.hash = '#summary';
}

/* ---------- Summary, payment, confirmation ---------- */
const addrOf = o => [o.house, o.street, o.area, o.city, o.pin].filter(Boolean).join(', ') + (o.landmark ? ' (near ' + o.landmark + ')' : '');
function custRows(o) {
  const L = [['Order type', typeLabel(o.type)], ['Customer name', o.name], ['Mobile', o.mobile]];
  if (o.type === 'dinein' && o.arrivalTime) L.push(['Preferred Arrival Time', fmtTime(o.arrivalTime)]);
  if (o.type === 'dinein' && o.table) L.push(['Table number', o.table]);
  if (o.type === 'dinein' && o.guests) L.push(['Guests', o.guests]);
  if (o.type === 'takeaway' && o.pickup) L.push(['Pickup time', fmtTime(o.pickup)]);
  if (o.type === 'delivery') { const a = o.house ? addrOf(o) : o.address; if (a) L.push(['Delivery address', a]); }
  return L.map(([k, v]) => `<p class="kv"><b>${k}</b><span>${esc(v)}</span></p>`).join('');
}
function renderSummary() {
  const c = calc(draft.type);
  $('#sumBody').innerHTML = `<div class="cols"><div>
   <section class="panel"><div class="ph"><h3>Customer details</h3><button class="lnk" data-go="details">Edit</button></div>${custRows(draft)}</section>
   <section class="panel"><div class="ph"><h3>Your items</h3><button class="lnk" data-go="cart">Edit cart</button></div>
   ${lines().map(({ item, qty }) => `<div class="sitem">${mini(item)}<div><b>${esc(item.name)}</b> ${vd(item)}<small>${qty} × ${money(item.price)}${inst[item.id] ? ' · ' + esc(inst[item.id]) : ''}</small></div><b>${money(qty * item.price)}</b></div>`).join('')}</section></div>
   <aside class="panel price"><h3>Price details</h3>${rows(c)}<button class="btn wide" data-go="payment">Continue to Payment</button><button class="btn ghost dark wide" data-go="details">Back</button></aside></div>`;
}
function renderPayment() {
  token = token || uid();
  const t = draft.type, c = calc(t), opts = payOptions(t);
  if (!opts.includes(draft.pay)) { draft.pay = opts[opts.length - 1]; saveDraft(); }
  $('#payBody').innerHTML = `<div class="cols"><section class="panel"><h3>Choose a payment method</h3>
   <p class="note">${gateway.online ? 'Online payments are processed securely by Razorpay. Card numbers, UPI PINs and OTPs are entered only in the secure payment window, never on this site.' : 'Demo mode: no payment gateway is connected, so no money is charged. Never enter card details, OTPs or UPI PINs on this site.'}</p><p class="note" id="payErr" role="alert" hidden></p>
   ${opts.map(k => `<label class="payopt"><input type="radio" name="pay" value="${k}" ${draft.pay === k ? 'checked' : ''}><span><i aria-hidden="true"><img src="${PAYS[k].icon}" alt="" width="44" height="44"></i><b>${PAYS[k].label}</b><em>${PAYS[k].online ? (gateway.online ? 'Secure' : 'Demo') : 'Pay later'}</em></span></label>`).join('')}</section>
   <aside class="panel price"><h3>Price details</h3>${rows(c)}<button class="btn wide" id="placeBtn" data-place>${btnLabel(t, draft.pay)}</button><button class="btn ghost dark wide" data-go="summary">Back</button></aside></div>`;
}
const payLabel = o => PAYS[o.pay] ? PAYS[o.pay].label : 'Not recorded';
const api = async (url, body) => {
  const headers = body ? { 'Content-Type': 'application/json' } : {};
  if (authUser && window.FoodiesFirebase) {
    const tok = await window.FoodiesFirebase.getIdToken();
    if (tok) headers.Authorization = 'Bearer ' + tok;
  }
  const r = await fetch(url, { method: body ? 'POST' : 'GET', headers: Object.keys(headers).length ? headers : undefined, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j;
};
let gateway = { online: false }, paid = null;   // gateway.online becomes true only when the payment server has Razorpay keys
function initGateway() {
  if (location.protocol === 'file:') return;
  fetch('/api/config').then(r => r.ok && (r.headers.get('content-type') || '').includes('json') ? r.json() : null)
    .then(j => { if (j && j.online) { gateway = { online: true, keyId: j.keyId }; if (view === 'payment') renderPayment(); } }).catch(() => { });
}
const loadCheckout = () => window.Razorpay ? Promise.resolve() : new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://checkout.razorpay.com/v1/checkout.js'; s.onload = res; s.onerror = () => rej(new Error('Could not load the secure payment window. Check your internet connection.')); document.head.appendChild(s); });
const payBtn = (label, dis) => { const b = $('#placeBtn'); if (b) { b.disabled = !!dis; b.textContent = label; } };
const showPayErr = m => { const e = $('#payErr'); if (e) { e.textContent = m || ''; e.hidden = !m; } };
const btnLabel = (t, pay) => (PAYS[pay] && PAYS[pay].online && gateway.online) ? `Pay ${money(calc(t).total)} securely` : `Place Order · ${money(calc(t).total)}`;
function buildOrder(c, pay, payStatus, extra = {}) {
  const d = draft, t = d.type, pick = (on, ...ks) => on ? Object.fromEntries(ks.map(k => [k, String(d[k] ?? '').trim()])) : {};
  const o = {
    id: 'FD' + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 36).toString(36).toUpperCase(),
    ts: Date.now(), token, type: t, name: String(d.name).trim(), mobile: String(d.mobile).trim(),
    ...pick(t === 'dinein', 'arrivalTime'), ...pick(t === 'takeaway', 'pickup'), ...pick(t === 'delivery', 'house', 'street', 'area', 'city', 'pin', 'landmark'),
    items: lines().map(l => ({ id: l.item.id, name: l.item.name, qty: l.qty, price: l.item.price, veg: l.item.veg, instr: inst[l.item.id] || '' })),
    sub: c.sub, discount: c.discount, coupon: c.code, tax: c.tax, fee: c.fee, total: c.total, pay, payStatus, ...extra
  };
  return o;
}
async function finishOrder(o) {   // the cart is cleared only after the order has been created
  try {
    const svc = window.FoodiesFirebase;
    const liveUser = (svc && svc.getCurrentUser && svc.getCurrentUser()) || authUser;
    if (!isAuthedUser(liveUser) || !svc || !svc.isConfigured()) {
      placing = false;
      payBtn(btnLabel(draft.type, draft.pay), false);
      if (window.openLoginForCheckout) window.openLoginForCheckout('payment');
      else toast('Please log in to place your order.');
      return;
    }
    if (!orders.some(x => x.token === o.token)) {
      if (location.protocol !== 'file:') {
        await api('/api/orders', { uid: liveUser.uid, type: o.type, coupon, items: o.items.map(i => ({ id: i.id, qty: i.qty })) });
      }
      const saved = await svc.saveOrder(liveUser.uid, o);
      orders.unshift(saved);
      cart = {}; inst = {}; coupon = ''; draft.pay = ''; saveDraft(); saveCart();
    }
    placing = false; token = ''; location.hash = '#confirm';
  } catch (e) {
    placing = false;
    payBtn(btnLabel(draft.type, draft.pay), false);
    showPayErr(e.message || 'Could not save your order. Please try again.');
  }
}
function placeOrder() {
  const liveUser = (window.FoodiesFirebase && window.FoodiesFirebase.getCurrentUser && window.FoodiesFirebase.getCurrentUser()) || authUser;
  if (!isAuthedUser(liveUser)) {
    if (window.openLoginForCheckout) window.openLoginForCheckout('payment');
    else toast('Please log in to place your order.');
    return;
  }
  if (paid) return confirmPaid();
  if (placing || !count()) return;
  if (!valid(draft)) { location.hash = '#details'; return; }
  const t = draft.type, pay = draft.pay;
  if (!payOptions(t).includes(pay)) return toast('Choose a payment method.');
  placing = true; showPayErr('');
  if (PAYS[pay].online && gateway.online) return payOnline(t, pay);
  payBtn('Placing your order…', true);
  setTimeout(() => finishOrder(buildOrder(calc(t), pay, PAYS[pay].online ? 'Paid (demo: no money charged)' : pay === 'cod' ? 'Pending: pay cash on delivery' : 'Pending: pay at the restaurant')), 900);
}
async function payOnline(t, pay) {
  const liveUser = (window.FoodiesFirebase && window.FoodiesFirebase.getCurrentUser && window.FoodiesFirebase.getCurrentUser()) || authUser;
  if (!isAuthedUser(liveUser)) {
    placing = false;
    if (window.openLoginForCheckout) window.openLoginForCheckout('payment');
    return;
  }
  payBtn('Opening secure payment…', true);
  const reset = msg => { if (paid) return; placing = false; payBtn(btnLabel(t, pay), false); if (msg) toast(msg); };
  try {
    const [o] = await Promise.all([api('/api/create-order', { type: t, coupon, items: lines().map(l => ({ id: l.item.id, qty: l.qty })) }), loadCheckout()]);
    const rz = new Razorpay({
      key: o.keyId, amount: o.amount, currency: o.currency, order_id: o.orderId, name: 'Foodies Restaurant', description: TYPES[t].label + ' order',
      prefill: { name: draft.name, contact: draft.mobile, method: pay === 'card' ? 'card' : 'upi' }, theme: { color: '#f26a1b' },
      modal: { ondismiss: () => reset('Payment cancelled. You were not charged.') },
      handler: r => { paid = { r, pay }; confirmPaid(); }
    });
    rz.on('payment.failed', () => reset('Payment failed. Please try again or choose another method.'));
    rz.open();
  } catch (e) { reset(e.message || 'Could not start the payment.'); }
}
async function confirmPaid() {   // server verifies the signature and amount before the order is created
  placing = true; payBtn('Confirming payment…', true); showPayErr('');
  try {
    const v = await api('/api/verify-payment', paid.r), p = paid; paid = null;
    await finishOrder(buildOrder(v.calc, p.pay, 'Paid (verified)', { paymentId: v.paymentId, gatewayOrderId: p.r.razorpay_order_id }));
  } catch (e) {
    placing = false; payBtn('Retry confirming payment', false);
    showPayErr(`Your payment (ID ${paid.r.razorpay_payment_id}) was received but we could not confirm it yet: ${e.message} Tap the button to retry and do not pay again. If it keeps failing, contact the restaurant with this payment ID.`);
  }
}
const itemsHTML = o => '<ul class="il">' + o.items.map(i => `<li>${esc(i.name)} × ${i.qty} – ${money(i.qty * i.price)}${i.instr ? ` <small>(${esc(i.instr)})</small>` : ''}</li>`).join('') + '</ul>';
const ordTotals = o => ({ sub: o.sub ?? o.subtotal ?? o.items.reduce((s, i) => s + i.qty * i.price, 0), discount: o.discount || 0, code: o.coupon, tax: o.tax || 0, fee: o.fee || 0, total: o.total });
function renderConfirm() {
  const o = orders[0]; if (!o) return;
  $('#confirmBox').innerHTML = `<div class="panel okbox"><div class="check" aria-hidden="true">✓</div><h2>Order Placed Successfully</h2>
   <p class="ctr">Order ID <b>${esc(o.id)}</b></p>${custRows(o)}
   <p class="kv"><b>Payment method</b><span>${esc(payLabel(o))}</span></p><p class="kv"><b>Payment status</b><span>${esc(o.payStatus || 'Not recorded')}</span></p>${o.paymentId ? `<p class="kv"><b>Payment ID</b><span>${esc(o.paymentId)}</span></p>` : ''}
   <h3>Ordered items</h3>${itemsHTML(o)}${rows(ordTotals(o))}
   <div class="btns row"><button class="btn" data-go="orders">View My Orders</button><button class="btn ghost dark" data-go="menu">Continue Shopping</button></div></div>`;
}

/* ---------- My Orders (Real-Time Firestore Tracking) ---------- */
const normStatus = s => String(s || '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
const isCancelledOrder = o => /cancel|reject|declin|fail/.test(normStatus(o?.status));
const isCompletedOrder = o => {
  if (isCancelledOrder(o)) return false;
  const s = normStatus(o?.status), flow = FLOW[o?.type] || FLOW.delivery;
  return s === normStatus(flow[flow.length - 1]) || ['completed', 'delivered', 'collected', 'picked up', 'served'].includes(s);
};
const stageOf = o => {
  const flow = FLOW[o?.type] || FLOW.delivery, s = normStatus(o?.status || 'Order Placed');
  if (isCompletedOrder(o)) return flow.length - 1;
  const exact = flow.findIndex(st => normStatus(st) === s);
  if (exact >= 0) return exact;
  if (/^(order )?placed$|^pending$|^new$/.test(s)) return 0;
  if (/confirm|accept/.test(s)) return 1;
  if (/prepar|cook|kitchen/.test(s)) return 2;
  if (/ready|out for delivery|dispatch|pickup|serve/.test(s)) return Math.min(3, flow.length - 1);
  return 0;
};
const when = o => new Date(o.ts).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata', hour12: true });
const timeline = (flow, i, allDone) => `<div class="steps">${flow.map((s, k) => `<div class="st ${k < i || (k === i && allDone) ? 'done' : k === i ? 'cur' : ''}"><i>${k < i || (k === i && allDone) ? '✓' : k === i ? '●' : ''}</i><span>${s}</span></div>`).join('')}</div>`;
function downloadInvoice(id) {
  const o = orders.find(x => x.id === id); if (!o) return;
  const t = ordTotals(o);
  const linesTxt = [
    'FOODIES RESTAURANT - ORDER INVOICE',
    '==================================',
    `Order ID: ${o.id}`,
    `Date: ${when(o)}`,
    `Order Type: ${TYPES[o.type] ? TYPES[o.type].label : o.type}`,
    `Status: ${o.status || 'Order Placed'}`,
    `Customer: ${o.name || ''} (${o.mobile || ''})`,
    '----------------------------------',
    'Items:',
    ...(o.items || []).map(it => `- ${it.name} x ${it.qty} : ${money(it.qty * it.price)}${it.instr ? ' (' + it.instr + ')' : ''}`),
    '----------------------------------',
    `Subtotal: ${money(t.sub)}`,
    ...(t.discount ? [`Discount (${t.code}): -${money(t.discount)}`] : []),
    `GST (5%): ${money(t.tax)}`,
    `Delivery Charges: ${money(t.fee)}`,
    `Grand Total: ${money(t.total)}`,
    `Payment: ${payLabel(o)}${o.payStatus ? ' (' + o.payStatus + ')' : ''}`,
    '==================================',
    'Thank you for ordering from Foodies Restaurant!'
  ].join('\n');
  const blob = new Blob([linesTxt], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = `Foodies-Invoice-${o.id}.txt`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function renderOrders() {
  const openIds = new Set($$('#ordersList .odin:not([hidden])').map(el => el.id));
  const chkIcon = '<svg aria-hidden="true" viewBox="0 0 16 16" fill="none"><path d="M3.2 8.4L6.4 11.6L12.8 4.8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  $$('.otab').forEach(b => {
    const on = b.dataset.otab === orderTab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
  const list = orders.filter(o => orderTab === 'past' ? (isCompletedOrder(o) || isCancelledOrder(o)) : (!isCompletedOrder(o) && !isCancelledOrder(o)));
  if (!list.length) {
    $('#ordersList').innerHTML = orderTab === 'active'
      ? '<p class="empty">You have no active orders right now. Visit the menu to place a new order or check Past Orders.</p>'
      : '<p class="empty">You have no past orders yet.</p>';
    return;
  }
  $('#ordersList').innerHTML = list.map(o => {
    const flow = FLOW[o.type] || FLOW.delivery, cancelled = isCancelledOrder(o), done = isCompletedOrder(o), i = stageOf(o);
    const statusText = o.status || flow[i];
    const badgeCls = cancelled ? 'cancelled' : done ? 'done' : '';
    const eta = o.estimatedTime || o.prepTime || o.eta || '';
    const reason = o.cancelReason || o.rejectionReason || o.reason || '';
    return `<article class="order${cancelled ? ' is-cancelled' : ''}"><header><div><b>Order ${esc(o.id)}</b><div class="order-meta"><span>${when(o)}</span><span>${typeLabel(o.type)}</span>${eta && !cancelled && !done ? `<span class="order-eta">⏱ Est. Prep: ${esc(eta)}</span>` : ''}</div></div><span class="badge ${badgeCls}">${done ? chkIcon : ''}${esc(statusText)}</span></header>
    ${cancelled ? (reason ? `<p class="order-reason">Reason: ${esc(reason)}</p>` : '<p class="order-reason">This order was cancelled.</p>') : timeline(flow, i, done)}
    <p class="kv"><b>Total</b><b>${money(o.total)}</b></p>
    <div class="btns row"><button class="btn ghost dark" data-od="${esc(o.id)}">${openIds.has('od-' + o.id) ? 'Hide Order Details' : 'View Order Details'}</button><button class="btn ghost dark" data-invoice="${esc(o.id)}">Download Invoice</button>${done ? `<button class="btn" data-reorder="${esc(o.id)}">Reorder</button>` : ''}</div>
    <div class="odin" id="od-${esc(o.id)}" ${openIds.has('od-' + o.id) ? '' : 'hidden'}>${custRows(o)}<p class="kv"><b>Payment</b><span>${esc(payLabel(o))}${o.payStatus ? ' · ' + esc(o.payStatus) : ''}</span></p>${itemsHTML(o)}${rows(ordTotals(o))}</div></article>`;
  }).join('');
}
function reorder(id) {
  const o = orders.find(x => x.id === id); if (!o) return;
  o.items.forEach(i => { const it = ITEMS.find(x => x.name === i.name); if (it) { cart[it.id] = (cart[it.id] || 0) + i.qty; if (i.instr) inst[it.id] = i.instr; } });
  saveCart(); toast('Items added to your cart'); location.hash = '#cart';
}

/* ---------- Routing ---------- */
function route() {
  let v = location.hash.slice(1) || 'home';
  if (v === 'checkout') v = 'details';
  if (!VIEWS.includes(v)) v = 'home';
  const redirect = (h, msg) => { if (msg) toast(msg); v = h; history.replaceState(null, '', '#' + h); };
  if (['details', 'summary', 'payment'].includes(v)) {
    if (!count()) redirect('cart', 'Your cart is empty. Add a dish first.');
    else if (!authReady) {
      if (window.FoodiesFirebase && window.FoodiesFirebase.waitReady) {
        window.FoodiesFirebase.waitReady().then(() => setTimeout(route, 80));
      }
      v = 'cart';
    } else if (!isAuthedUser(authUser)) {
      const desired = v;
      redirect('cart');
      if (window.openLoginForCheckout) window.openLoginForCheckout(desired);
      else toast('Please log in to place your order.');
    }
  }
  if (['summary', 'payment'].includes(v) && !valid(draft)) redirect('details', 'Please complete your details first.');
  if (v === 'confirm' && !orders.length) redirect('orders');
  view = v; document.body.dataset.view = v;
  $$('.view').forEach(s => s.hidden = s.id !== 'view-' + v);
  $$('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === v));
  if (v === 'menu') renderMenu();
  if (v === 'cart') renderCart();
  if (v === 'details') fillForm();
  if (v === 'summary') renderSummary();
  if (v === 'payment') renderPayment();
  if (v === 'orders') renderOrders();
  if (v === 'confirm') renderConfirm();
  if (v in STEP_OF) {
    const a = STEP_OF[v];
    $$('.steps', $('#view-' + v)).forEach(s => { s.innerHTML = STEPS.map((n, i) => `<div class="st ${i < a || a === 4 ? 'done' : i === a ? 'cur' : ''}"><i>${i < a || a === 4 ? '✓' : i + 1}</i><span>${n}</span></div>`).join(''); });
  }
  updateBar();
  $('#nav').classList.remove('open'); $('#burger').setAttribute('aria-expanded', 'false');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

const chk = (i, m) => { setErr(i, m); return !m; };
/* ---------- Contact form ---------- */
function submitContact(f) {
  let ok = true;
  ok = chk(f.name, f.name.value.trim().length < 2 ? 'Enter your name.' : '') && ok;
  ok = chk(f.email, !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email.value.trim()) ? 'Enter a valid email address.' : '') && ok;
  ok = chk(f.message, f.message.value.trim().length < 10 ? 'Write at least 10 characters.' : '') && ok;
  if (!ok) return toast('Please fix the highlighted fields.');
  f.reset(); toast('Message received. This demo form does not send it anywhere.');
}

/* ---------- Foodie Assistant (rule-based chatbot: no AI service, API key or backend) ---------- */
const BOT_KEY = 'fd_chat';
const sess = { get() { try { return JSON.parse(sessionStorage.getItem(BOT_KEY)); } catch { return null; } }, set(v) { try { sessionStorage.setItem(BOT_KEY, JSON.stringify(v)); } catch { } } };
const QUICK = ['View Menu', 'Place an Order', 'Track My Order', 'Opening Hours', 'Contact Restaurant'];
const FOLLOW = QUICK;
const QUICK_SET = new Set(QUICK);
let MENU_CATS = Object.keys(CATS).filter(k => k !== 'all' && ITEMS.some(i => i.cat === k));
const MENU_PROMPT = 'Here is our delicious menu! Please select your preferred food category.';
const WELCOME = "Hi! Welcome to Foodies Restaurant. I'm your Foodie Assistant. I can help you explore our menu, recommend delicious dishes, place orders and answer your questions. How can I help you today?";
const FALLBACK = "I'm sorry, I couldn't understand your question. I can help you with food recommendations, menu prices, ordering, restaurant timings and contact information.";
const G = { menu: { label: '📖 Open Menu', go: 'menu' }, cart: { label: '🛒 View Cart', go: 'cart' }, checkout: { label: '✅ Go to Checkout', go: 'details' }, orders: { label: '📦 Open My Orders', go: 'orders' }, contact: { label: '📞 Contact Page', go: 'contact' }, about: { label: 'ℹ️ About Us', go: 'about' } };
const SYN = {
  vegetarian: 'veg', veggie: 'veg', vegan: 'veg', meat: 'nonveg', hii: 'greet', hiii: 'greet', hi: 'greet', hello: 'greet', hey: 'greet', namaste: 'greet', hola: 'greet',
  dessert: 'icecream', desserts: 'icecream', sweet: 'icecream', sweets: 'icecream', icecreams: 'icecream',
  drinks: 'drink', beverage: 'drink', beverages: 'drink', cooldrink: 'drink', cooldrinks: 'drink',
  kebabs: 'kebab', curries: 'curry', packs: 'pack', pack: 'pack', starters: 'starter', snack: 'starter', snacks: 'starter', appetizer: 'starter', appetizers: 'starter',
  meals: 'meal', thali: 'meal', lunch: 'meal', dinner: 'meal', course: 'main',
  rates: 'price', rate: 'price', prices: 'price', cost: 'price', costs: 'price', charges: 'price',
  when: 'hours', open: 'hours', opening: 'hours', close: 'hours', closing: 'hours', timing: 'hours', timings: 'hours', time: 'hours', hour: 'hours', schedule: 'hours',
  where: 'address', location: 'address', located: 'address', situated: 'address', directions: 'address', map: 'address',
  phone: 'contact', call: 'contact', email: 'contact', mail: 'contact',
  buy: 'order', book: 'order', purchase: 'order', ordering: 'order', orders: 'order',
  tracking: 'track', cheap: 'budget', cheaper: 'budget', affordable: 'budget',
  hot: 'spicy', spice: 'spicy', chilli: 'spicy', group: 'family', party: 'family', sharing: 'family',
  suggest: 'recommend', suggestion: 'recommend', suggestions: 'recommend', recommendation: 'recommend', recommendations: 'recommend', best: 'recommend', popular: 'recommend', special: 'recommend', famous: 'recommend',
  basket: 'cart', pay: 'payment', upi: 'payment', gpay: 'payment', phonepe: 'payment', cod: 'payment',
  discount: 'coupon', offer: 'coupon', offers: 'coupon', promo: 'coupon', coupons: 'coupon',
  thanks: 'thanks', thank: 'thanks', thx: 'thanks', bye: 'bye', goodbye: 'bye',
  hygiene: 'about', hygienic: 'about', quality: 'about', clean: 'about', dishes: 'food', items: 'food', available: 'food', serve: 'food', eat: 'food'
};
const KEYWORDS = ['menu', 'price', 'order', 'track', 'status', 'contact', 'address', 'recommend', 'spicy', 'budget', 'family', 'cart', 'checkout', 'payment', 'delivery', 'dinein', 'takeaway', 'restaurant', 'food', 'starter', 'drink', 'icecream', 'coupon', 'thanks', 'hello', 'veg', 'nonveg', 'meal', 'about', 'help', 'much', 'under', 'below', 'within', 'hours', 'greet', 'main', 'biryani', 'available', 'menu', 'kebab', 'curry', 'pack'];
const STOP = new Set(['what', 'have', 'with', 'show', 'this', 'that', 'there', 'your', 'from', 'want', 'need', 'give', 'tell', 'please', 'which', 'does', 'will', 'would', 'could', 'should', 'some', 'also', 'here', 'they', 'them', 'then', 'than', 'know', 'like', 'make', 'take', 'list', 'more', 'best', 'good', 'nice', 'cool', 'home', 'near', 'full', 'only', 'just', 'item', 'you', 'the', 'and', 'for', 'are', 'can', 'how', 'any']);
const norm = s => String(s).toLowerCase()
  .replace(/non[\s-]*veg(etarian)?/g, ' nonveg ').replace(/\bice[\s-]*creams?\b/g, ' icecream ').replace(/\bdine[\s-]*in\b/g, ' dinein ')
  .replace(/\btake[\s-]*(away|out)\b/g, ' takeaway ').replace(/\b(cold|soft)[\s-]*drinks?\b/g, ' drink ').replace(/\bhome[\s-]*delivery\b/g, ' delivery ')
  .replace(/₹/g, ' rs ').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
let ITEM_TOK = ITEMS.map(i => norm(i.name).split(' '));
let ITEM_WORDS = new Set(ITEM_TOK.flat());
const GENERIC = new Set(['veg', 'meals', 'up', 'fresh', 'cold', 'black', 'south', 'north', 'indian']);
let VOCAB = [...new Set([...Object.keys(SYN), ...Object.values(SYN), ...KEYWORDS, ...ITEM_WORDS])];
let VOCAB_SET = new Set(VOCAB);
function rebuildMenuDerived() {
  const nextCats = { ...BASE_CATS };
  ITEMS.forEach(i => { if (i.cat && !nextCats[i.cat]) nextCats[i.cat] = i.category || i.cat; });
  CATS = nextCats;
  MENU_CATS = Object.keys(CATS).filter(k => k !== 'all' && ITEMS.some(i => i.cat === k));
  ITEM_TOK = ITEMS.map(i => norm(i.name).split(' '));
  ITEM_WORDS = new Set(ITEM_TOK.flat());
  VOCAB = [...new Set([...Object.keys(SYN), ...Object.values(SYN), ...KEYWORDS, ...ITEM_WORDS])];
  VOCAB_SET = new Set(VOCAB);
}
const lev = (a, b) => { let p = Array.from({ length: b.length + 1 }, (_, j) => j); for (let i = 1; i <= a.length; i++) { const c = [i]; for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; } return p[b.length]; };
function fixTok(w) {   // corrects common spelling mistakes against known menu and chatbot words
  if (w.length < 4 || /\d/.test(w) || STOP.has(w) || VOCAB_SET.has(w)) return w;
  let best = w, bd = w.length <= 5 ? 2 : 3;
  for (const v of VOCAB) { if (v[0] !== w[0] || Math.abs(v.length - w.length) > 2) continue; const d = lev(w, v); if (d < bd) { bd = d; best = v; } }
  return best;
}
const info = l => { const li = $$('#view-contact .info li').find(x => x.querySelector('b') && x.querySelector('b').textContent.trim().toLowerCase() === l); const t = li ? li.textContent.replace(li.querySelector('b').textContent, '').trim() : ''; return /^\[/.test(t) ? '' : t; };
const pickNames = ns => ns.map(n => ITEMS.find(i => i.name === n)).filter(Boolean);
const RECO = {
  veg: ['Paneer Butter Masala', 'Palak Paneer', 'Dal Makhani', 'Malai Kofta', 'Chilli Paneer', 'Hara Bhara Kebab'], nonveg: ['Special Chicken Biryani', 'Boneless Butter Chicken', 'Mutton Seekh Kebab', 'Chicken 65', 'Apollo Fish', 'Golden Fried Prawns'],
  main: ['Paneer Butter Masala', 'Boneless Butter Chicken', 'Dal Makhani', 'Special Chicken Biryani', 'Special Mutton Biryani', 'North Indian Thali'], family: ['Chicken Biryani Family Pack', 'Mutton Biryani Family Pack', 'Special Chicken Biryani', 'Malai Kofta', 'Chicken Reshmi Kebab', 'Paneer 65']
};
const R = (text, o = {}) => ({ text, items: (o.items || []).map(i => i.id), go: o.go || [], chips: o.chips || FOLLOW, ...(o.cats ? { cats: o.cats } : {}), ...(o.backToCats ? { backToCats: true } : {}), ...(o.continueShop ? { continueShop: true } : {}) });
const goView = v => { if (location.hash === '#' + v) route(); else location.hash = '#' + v; };
const range = l => l.length ? `${money(Math.min(...l.map(i => i.price)))}–${money(Math.max(...l.map(i => i.price)))}` : '';
const lineOf = i => `• ${i.name}: ${money(i.price)}`;
const budgetOf = n => { const m = n.match(/(?:under|below|within|less than|upto|up to|max|maximum|budget(?: of)?|around|cheaper than|not more than)\s*(?:rs\s*)?(\d{2,4})/) || n.match(/\brs\s*(\d{2,4})/) || n.match(/\b(\d{2,4})\s*(?:rs|rupees?|inr)\b/); return m ? +m[1] : null; };

function trackReply() {
  if (!orders.length) return R("You don't have any orders yet. Once you place an order, you can track its live status here or on the My Orders page.", { go: [G.orders, G.menu] });
  const L = orders.slice(0, 3).map(o => `**${o.id}**\n${typeLabel(o.type)} · ${money(o.total)} · Status: **${o.status || 'Order Placed'}**`);
  return R(`Here ${orders.length > 1 ? 'are your latest orders' : 'is your order'}:\n\n${L.join('\n\n')}`, { go: [G.orders] });
}
function cartReply() {
  const ls = lines();
  if (!ls.length) return R('Your cart is empty. Pick something tasty from the menu!', { go: [G.menu] });
  return R(`Your cart (${count()} item${count() > 1 ? 's' : ''}):\n${ls.map(l => `• ${l.qty} × ${l.item.name}: ${money(l.qty * l.item.price)}`).join('\n')}\n\nItem total: **${money(subtotal())}** (taxes and delivery charges are added at checkout).`, { go: [G.cart, G.checkout] });
}
function answer(raw) {
  const n = norm(raw), W = n.split(' ').filter(Boolean).map(fixTok), Wset = new Set(W);
  const S = new Set(W.flatMap(w => SYN[w] ? [w, SYN[w]] : [w])), has = (...k) => k.some(x => S.has(x));
  const diet = has('nonveg') ? 'nonveg' : has('veg') ? 'veg' : '';
  const dietF = l => diet === 'nonveg' ? l.filter(i => !i.veg) : diet === 'veg' ? l.filter(i => i.veg) : l;
  const named = ITEMS.some((it, k) => ITEM_TOK[k].every(t => Wset.has(t)));   // a dish name was typed, so it wins over category words
  const catKey = has('starter') ? 'starters' : (!named && has('kebab')) ? 'kebabs' : (!named && has('pack')) ? 'family' : (!named && has('curry')) ? 'curries' : (!named && has('biryani') && Wset.has('special')) ? 'biryani' : has('icecream') ? 'icecream' : has('drink') ? 'drinks' : (has('meal') && diet) ? diet : '';
  if (has('thanks') && W.length <= 4) return R("You're welcome! 😊 Is there anything else I can help you with?");
  if (has('bye') && W.length <= 3) return R('Goodbye! Enjoy your meal at Foodies Restaurant. 👋', { chips: [] });
  if (has('greet') && W.length <= 4) return R('Hello! 👋 Great to see you at Foodies Restaurant. What would you like to do?', { chips: QUICK });
  if (n === 'view menu' || n === 'open menu') return R(MENU_PROMPT, { cats: MENU_CATS, chips: [] });
  const trackIt = has('track') || /\b(status|history)\b/.test(n) || (/\bwhere\b/.test(n) && has('order')) || (/\bmy orders?\b/.test(n) && !/\b(place|how|want|make|can i|to)\b/.test(n));
  if (trackIt) { if (n === 'track my order' && view !== 'orders') goView('orders'); return trackReply(); }
  if (has('hours') && !has('cart', 'checkout', 'menu', 'order')) {
    const hrs = info('opening hours'); if (!hrs) return R("The restaurant's opening hours haven't been added yet. Please check the Contact page.", { go: [G.contact] });
    const p = hrs.split(/\s+to\s+/i);
    return R(`🕐 **Opening hours:** ${hrs}${p.length === 2 ? `\nWe open at ${p[0]} and close at ${p[1]}.` : ''}`, { go: [G.menu] });
  }
  if (has('address') && !has('order')) { const a = info('address'); return R(a ? `📍 **Restaurant address:**\n${a}` : 'The restaurant address is not available yet. Please check the Contact page.', { go: [G.contact] }); }
  if (has('contact')) {
    const ph = info('phone'), em = info('email'), ad = info('address'), go = [];
    if (ph) go.push({ label: '📞 Call us', href: 'tel:' + ph.replace(/[^\d+]/g, '') }); if (em) go.push({ label: '✉️ Email us', href: 'mailto:' + em }); go.push(G.contact);
    return R(`**Foodies Restaurant**\n${ph ? '📞 ' + ph + '\n' : ''}${em ? '✉️ ' + em + '\n' : ''}${ad ? '📍 ' + ad + '\n' : ''}${info('opening hours') ? '🕐 ' + info('opening hours') : ''}`.trim(), { go });
  }
  const mb = budgetOf(n);
  if (mb !== null) {
    let pool = ITEMS.filter(i => i.price <= mb); if (catKey) pool = pool.filter(i => i.cat === catKey); pool = dietF(pool).sort((a, b) => a.price - b.price);
    if (!pool.length) { const c = [...ITEMS].sort((a, b) => a.price - b.price)[0]; return R(`Sorry, I couldn't find matching dishes at ${money(mb)} or less. Our lowest price is ${money(c.price)} (${c.name}).`); }
    return R(`I found **${pool.length}** dish${pool.length > 1 ? 'es' : ''} at ${money(mb)} or less${diet ? ` (${diet === 'veg' ? 'vegetarian' : 'non-vegetarian'})` : ''}${pool.length > 8 ? '. Here are the first 8' : ''}:`, { items: pool.slice(0, 8), go: [G.cart] });
  }
  let exact = ITEMS.filter((it, k) => ITEM_TOK[k].every(t => Wset.has(t)));
  exact = exact.filter(a => {
    const ai = ITEMS.indexOf(a);
    return !exact.some(b => {
      if (b === a) return false;
      const bi = ITEMS.indexOf(b);
      return ITEM_TOK[ai].every(t => ITEM_TOK[bi].includes(t)) && ITEM_TOK[bi].length > ITEM_TOK[ai].length;
    });
  });
  if (exact.length) {
    const t = exact.length === 1 ? `**${exact[0].name}** costs **${money(exact[0].price)}**. ${exact[0].desc}.` : `Here are the matching dishes and prices:\n${exact.map(lineOf).join('\n')}`;
    return R(t + '\nTap Add to Cart to add it to your cart.', { items: exact.slice(0, 6), go: [G.cart] });
  }
  if (has('dinein')) return R(`🍽️ **Yes, Dine-In is available!**\nAdd dishes to your cart, go to Checkout and choose **Dine-In**. You'll enter your name, mobile number, table number and number of guests. There are no delivery charges for Dine-In, and you can pay at the restaurant.`, { go: [G.menu, G.cart] });
  if (has('takeaway')) return R(`🥡 **Takeaway** is available. At Checkout choose Takeaway and enter your name, mobile number and a preferred pickup time${info('opening hours') ? ' within our opening hours (' + info('opening hours') + ')' : ''}. There are no delivery charges for Takeaway, and you can pay at the restaurant.`, { go: [G.menu, G.cart] });
  if (has('delivery')) return R(`🛵 **Home Delivery** is available. At Checkout choose Home Delivery and enter your name, mobile number, house number, street, area, city, PIN code and landmark. A delivery charge of **${money(DELIVERY_FEE)}** applies. You can choose Cash on Delivery or a demo online option.`, { go: [G.menu, G.cart] });
  if (has('payment')) return R(`💳 **Payment options:** UPI, Google Pay, PhonePe and Card are **demo options** here, so no real money is charged. Home Delivery offers Cash on Delivery, and Dine-In and Takeaway offer Pay at Restaurant. Please never share card details, OTPs or UPI PINs in any chat or form on this site.`, { go: [G.cart] });
  if (has('coupon')) return R(`🏷️ **Demo coupon codes** (apply them on the Cart page):\n${Object.entries(COUPONS).map(([k, c]) => `• ${k}: ${c.text}`).join('\n')}`, { go: [G.cart] });
  if (has('order') || has('checkout')) {
    const c = count();
    return R(`🛍️ **How to order:**\n1. Open the menu and tap Add to Cart (or add dishes right here in chat).\n2. Open your cart, review items and tap Proceed to Checkout.\n3. Choose **Dine-In**, **Takeaway** or **Home Delivery** and fill in your details.\n4. Check the order summary, pick a payment method and tap Place Order.\n\nNothing is ordered until you confirm at the final step.${c ? `\n\nYou have ${c} item${c > 1 ? 's' : ''} in your cart (${money(subtotal())}).` : ''}`, { go: c ? [G.cart, G.checkout, G.menu] : [G.menu, G.cart] });
  }
  if (has('cart')) return cartReply();
  const reco = has('recommend', 'spicy', 'family', 'budget');
  if (reco || (diet && !catKey)) {
    let pool, label;
    if (has('spicy')) { pool = ITEMS.filter(i => /spicy|chilli/i.test(i.name + ' ' + i.desc)); label = 'spicy dishes'; }
    else if (has('family') && catKey !== 'family') { pool = pickNames(RECO.family); label = 'dishes that are great for sharing with family'; }
    else if (has('budget') && !catKey && !diet) { pool = [...ITEMS].sort((a, b) => a.price - b.price).slice(0, 6); label = 'our most affordable dishes'; }
    else if (catKey) pool = ITEMS.filter(i => i.cat === catKey);
    else if (diet === 'nonveg') pool = pickNames(RECO.nonveg); else if (diet === 'veg') pool = pickNames(RECO.veg);
    else if (has('main', 'meal')) pool = pickNames(RECO.main);
    else pool = pickNames(POPULAR);
    if (!label) label = catKey ? CATS[catKey].toLowerCase() : diet === 'nonveg' ? 'non-vegetarian dishes' : diet === 'veg' ? 'vegetarian dishes' : has('main', 'meal') ? 'main-course dishes' : 'popular dishes';
    pool = dietF(pool).slice(0, 6);
    if (!pool.length) return R(`I couldn't find ${label} that match. Try another preference!`);
    return R(`Here are my picks – ${label}:`, { items: pool, go: [G.cart] });
  }
  if (catKey) {
    const l = dietF(ITEMS.filter(i => i.cat === catKey));
    return R(`Here are our **${CATS[catKey]}** (${l.length} dishes, ${range(l)}):`, { items: l, go: [G.cart], backToCats: true });
  }
  if (has('meal')) return R('We have **Veg Meals** and **Non-Veg Meals**. Type "veg meals" or "non-veg meals" to see the dishes and prices, or open the menu.', { go: [G.menu] });
  const keys = W.filter(w => !GENERIC.has(w) && ITEM_WORDS.has(w));
  if (keys.length) {
    const l = dietF(ITEMS.filter((it, k) => ITEM_TOK[k].some(t => keys.includes(t))));
    if (l.length) return R(`Yes! We have **${l.length}** matching dish${l.length > 1 ? 'es' : ''}:\n${l.slice(0, 8).map(lineOf).join('\n')}`, { items: l.slice(0, 8), go: [G.cart] });
  }
  if (has('food', 'menu', 'price')) {
    const cats = Object.keys(CATS).filter(k => k !== 'all').map(k => { const l = ITEMS.filter(i => i.cat === k); return `• **${CATS[k]}**: ${l.length} dishes, ${range(l)}`; });
    return R(`Here's what we serve:\n${cats.join('\n')}\n\nAsk me about any dish, category or price (e.g. "price of chicken biryani" or "veg meals").`, { go: [G.menu] });
  }
  if (has('about')) return R('Foodies Restaurant serves Indian food made with fresh ingredients, hygienic preparation and friendly service. You can read more on the About Us page.', { go: [G.about] });
  if (has('help') || /what can you/.test(n)) return R('I can show the menu and prices, recommend dishes, help you order (Dine-In, Takeaway or Home Delivery), show your saved orders and share opening hours and contact details.', { chips: QUICK });
  return R(FALLBACK, { chips: QUICK });
}

/* ---------- Foodie Assistant interface ---------- */
let bot = sess.get() || { open: 'closed', msgs: [], hint: 0 }, botTyping = false, botQueue = Promise.resolve();
const botDelay = ms => new Promise(r => setTimeout(r, ms));
const botFmt = t => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
const botCard = it => `<div class="bcard">${mini(it)}<div class="bi"><b>${esc(it.name)} ${vd(it)}</b><span class="bp">${money(it.price)}</span><div class="act" data-id="${it.id}"></div></div></div>`;
function botMsgHTML(m, showChips) {
  const time = new Date(m.ts).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  let h = `<div class="m ${m.from}"><div class="bub">${botFmt(m.text)}</div>`;
  if (m.items && m.items.length) h += `<div class="bcards">${m.items.map(id => { const it = itemById(id); return it ? botCard(it) : ''; }).join('')}</div>`;
  if (m.cats && m.cats.length) h += `<div class="chips2">${m.cats.map(k => CATS[k] ? `<button type="button" class="chip bcat" data-botcat="${esc(k)}">${esc(CATS[k])}</button>` : '').join('')}</div>`;
  if ((m.go && m.go.length) || m.continueShop || m.backToCats) {
    h += '<div class="chips2">';
    if (m.go && m.go.length) h += m.go.map(g => g.href ? `<a class="chip go" href="${esc(g.href)}">${esc(g.label)}</a>` : `<button type="button" class="chip go" data-go="${g.go}">${esc(g.label)}</button>`).join('');
    if (m.continueShop) h += '<button type="button" class="chip" data-bc="continue">Continue Shopping</button>';
    if (m.backToCats) h += '<button type="button" class="chip bback" data-bc="categories">← Back to Categories</button>';
    h += '</div>';
  }
  if (showChips && m.chips && m.chips.length) h += `<div class="chips2">${m.chips.map(c => `<button type="button" class="chip" data-bot="${esc(c)}">${esc(c)}</button>`).join('')}</div>`;
  return h + `<time>${time}</time></div>`;
}
function botRender() {
  const log = $('#botLog'); let last = -1; bot.msgs.forEach((m, i) => { if (m.from === 'bot') last = i; });
  log.innerHTML = bot.msgs.map((m, i) => botMsgHTML(m, i === last && !botTyping)).join('') + (botTyping ? '<div class="m bot"><div class="bub typing" aria-label="Foodie Assistant is typing"><span></span><span></span><span></span></div></div>' : '');
  const lastMsg = bot.msgs[bot.msgs.length - 1];
  if (!botTyping && lastMsg && lastMsg.items && lastMsg.items.length > 3 && log.lastElementChild) {
    log.scrollTop = Math.max(0, log.lastElementChild.offsetTop - log.offsetTop - 8);
  } else {
    log.scrollTop = log.scrollHeight;
  }
  syncCards();
}
function botPush(m) { bot.msgs.push({ ...m, ts: Date.now() }); bot.msgs = bot.msgs.slice(-60); sess.set(bot); botRender(); }
function botState(s) {
  bot.open = s; sess.set(bot);
  $('#botWin').hidden = s === 'closed'; $('#botWin').classList.toggle('min', s === 'min');
  $('#botFab').hidden = s !== 'closed'; $('#botFab').setAttribute('aria-expanded', String(s !== 'closed'));
  if (s !== 'closed') $('#botHint').hidden = true;
  if (s === 'open') { botRender(); $('#botIn').focus(); }
}
function botWelcome() { bot.msgs = []; botPush({ from: 'bot', text: WELCOME, chips: QUICK }); }
function botShowMenu() { botPush({ from: 'bot', ...R(MENU_PROMPT, { cats: MENU_CATS, chips: [] }) }); }
function botPickCat(k) {
  if (!CATS[k]) return;
  const items = ITEMS.filter(i => i.cat === k);
  botPush({ from: 'user', text: CATS[k] });
  botQueue = botQueue.then(async () => {
    botTyping = true; botRender(); await botDelay(350);
    botTyping = false;
    botPush({ from: 'bot', ...R(`Here are our **${CATS[k]}** (${items.length} item${items.length > 1 ? 's' : ''}):`, { items, backToCats: true, chips: [] }) });
  });
}
function botAddedToCart(it) {
  const n = count();
  botPush({ from: 'bot', ...R(`✅ **${it.name}** (${money(it.price)}) has been added to your cart!\nCart: **${n} item${n > 1 ? 's' : ''}** · **${money(subtotal())}**`, { go: [G.cart], continueShop: true, chips: [] }) });
}
function botSend(text) {
  text = String(text).trim().slice(0, 200); if (!text) return;
  botPush({ from: 'user', text });
  botQueue = botQueue.then(async () => {
    botTyping = true; botRender(); await botDelay(500 + Math.min(text.length * 10, 450));
    botTyping = false; botPush({ from: 'bot', ...answer(text) });
  });
}
function botInit() {
  if (Array.isArray(bot.msgs) && bot.msgs.length) {
    bot.msgs.forEach(m => {
      if (m.from === 'bot' && Array.isArray(m.chips) && m.chips.length) {
        const kept = m.chips.filter(c => QUICK_SET.has(c));
        m.chips = kept.length ? kept : QUICK;
      }
    });
    sess.set(bot);
  }
  if (!bot.msgs.length) botWelcome();
  botState(bot.open || 'closed');
  $('#botFab').onclick = () => botState('open');
  $('#botHint').onclick = () => botState('open');
  $('#botForm').addEventListener('submit', e => { e.preventDefault(); const i = $('#botIn'); if (!i.value.trim()) { i.focus(); return; } botSend(i.value); i.value = ''; });
  $('#botWin').addEventListener('click', e => {
    const b = e.target.closest('button,a');
    if (b && b.dataset.bc) {
      e.stopPropagation(); const a = b.dataset.bc;
      if (a === 'close') botState('closed'); else if (a === 'min') botState('min');
      else if (a === 'clear') { botWelcome(); toast('Chat cleared'); }
      else if (a === 'options') botPush({ from: 'bot', text: 'Here are the things I can help with:', chips: QUICK });
      else if (a === 'categories' || a === 'continue') botShowMenu();
      return;
    }
    if (b && b.dataset.botcat) { botPickCat(b.dataset.botcat); return; }
    if (b && b.dataset.bot) {
      const q = b.dataset.bot;
      if (q === 'Track My Order') { goView('orders'); if (window.innerWidth < 700) botState('min'); }
      botSend(q); return;
    }
    if (b && b.dataset.go && window.innerWidth < 700) botState('min');       // keep the page visible after navigating on small screens
    else if (!b && bot.open === 'min' && e.target.closest('#botHead')) botState('open');
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#authOverlay').hidden && bot.open === 'open') botState('min'); });
  setTimeout(() => { if (bot.open === 'closed' && !bot.hint) { bot.hint = 1; sess.set(bot); $('#botHint').hidden = false; setTimeout(() => { $('#botHint').hidden = true; }, 9000); } }, 1500);
}

/* ---------- Firebase Authentication & Customer Profile ---------- */
function authInit() {
  const overlay = $('#authOverlay'), loginMod = $('#loginModal'), regMod = $('#regModal'), profMod = $('#profileModal');
  const loginBtn = $('#loginBtn'), loginBtnText = $('#loginBtnText');
  if (!overlay || !loginMod || !regMod || !profMod || !loginBtn) return;
  let closeTimer = 0, active = '', busy = false;
  const CHECKOUT_VIEWS = ['cart', 'details', 'summary', 'payment'];
  const emailOk = v => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
  const mobileOk = v => /^[6-9]\d{9}$/.test(v);
  const fb = () => window.FoodiesFirebase || null;
  const setAErr = (inp, msg) => {
    inp.classList.toggle('bad', !!msg);
    const err = inp.closest('.auth-fg')?.querySelector('.auth-err');
    if (err) err.textContent = msg || '';
  };
  const showNotice = (id, msg, kind = 'warn') => {
    const el = $('#' + id); if (!el) return;
    el.textContent = msg || ''; el.hidden = !msg;
    el.classList.toggle('ok', kind === 'ok');
    el.classList.toggle('err', kind === 'err');
  };
  const setBusy = (btn, isBusy, busyLabel, idleLabel) => {
    busy = isBusy;
    if (!btn) return;
    btn.disabled = isBusy;
    btn.textContent = isBusy ? busyLabel : idleLabel;
  };
  const resetEyes = root => {
    $$('[data-eye]', root).forEach(b => {
      const inp = $('#' + b.dataset.eye);
      if (inp) inp.type = 'password';
      b.setAttribute('aria-pressed', 'false');
      b.setAttribute('aria-label', b.dataset.eye === 'regConfirm' ? 'Show confirm password' : 'Show password');
    });
  };
  const clearModal = root => {
    $$('input', root).forEach(i => setAErr(i, ''));
    $$('.auth-notice', root).forEach(n => { n.textContent = ''; n.hidden = true; n.classList.remove('ok', 'err'); });
    resetEyes(root);
  };
  const showMode = mode => {
    active = mode;
    clearModal(loginMod); clearModal(regMod); clearModal(profMod);
    loginMod.hidden = mode !== 'login';
    regMod.hidden = mode !== 'register';
    profMod.hidden = mode !== 'profile';
    if (mode === 'profile') renderProfileModal();
    const target = mode === 'login' ? $('#loginEmail') : mode === 'register' ? $('#regName') : $('#profName');
    if (target) target.focus();
  };
  const openAuth = (mode = 'login') => {
    clearTimeout(closeTimer);
    if (mode !== 'profile' && CHECKOUT_VIEWS.includes(view)) postAuthView = view;
    else if (mode !== 'profile') postAuthView = '';
    $('#nav').classList.remove('open'); $('#burger').setAttribute('aria-expanded', 'false');
    overlay.hidden = false;
    document.body.style.overflow = 'hidden';
    loginBtn.setAttribute('aria-expanded', 'true');
    showMode(mode);
    void overlay.offsetWidth;
    overlay.classList.add('open');
  };
  const closeAuth = (restoreFocus = true) => {
    if (overlay.hidden) return;
    active = '';
    overlay.classList.remove('open');
    document.body.style.overflow = '';
    loginBtn.setAttribute('aria-expanded', 'false');
    clearModal(loginMod); clearModal(regMod); clearModal(profMod);
    const addrF = $('#addrForm'); if (addrF) addrF.hidden = true;
    const wait = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 220;
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      if (!overlay.classList.contains('open')) {
        overlay.hidden = true; loginMod.hidden = true; regMod.hidden = true; profMod.hidden = true;
      }
    }, wait);
    if (restoreFocus) loginBtn.focus();
  };

  function updateNavbarAuth() {
    if (authUser) {
      const raw = (userProfile && userProfile.name) || authUser.displayName || authUser.email || 'Profile';
      const first = String(raw).trim().split(/\s+/)[0] || 'Profile';
      if (loginBtnText) loginBtnText.textContent = first;
      loginBtn.classList.add('is-user');
      loginBtn.setAttribute('aria-label', 'Open customer profile for ' + raw);
    } else {
      if (loginBtnText) loginBtnText.textContent = 'Login';
      loginBtn.classList.remove('is-user');
      loginBtn.setAttribute('aria-label', 'Login');
    }
  }

  function renderAddressList() {
    const box = $('#addrList'); if (!box) return;
    const list = (userProfile && Array.isArray(userProfile.addresses)) ? userProfile.addresses : [];
    const defId = (userProfile && userProfile.defaultAddressId) || '';
    if (!list.length) {
      box.innerHTML = '<p class="addr-empty">No saved delivery addresses yet.</p>';
      return;
    }
    box.innerHTML = list.map((a, idx) => {
      const full = [a.house, a.street, a.area, a.city, a.pin].filter(Boolean).join(', ') + (a.landmark ? ' (near ' + a.landmark + ')' : '');
      const isDef = defId ? (a.id === defId) : idx === 0;
      return `<div class="addr-item"><div><b>${esc(a.house || a.label || 'Address')}${isDef ? ' <span class="prof-badge ok">Default</span>' : ''}</b><small>${esc(full)}</small></div><div class="addr-acts">${isDef ? '' : `<button type="button" class="auth-link" data-def-addr="${esc(a.id)}">Set Default</button>`}<button type="button" class="auth-link" data-edit-addr="${esc(a.id)}">Edit</button><button type="button" class="addr-del" data-del-addr="${esc(a.id)}">Delete</button></div></div>`;
    }).join('');
  }

  function renderProfileModal() {
    if (!authUser) return;
    const name = (userProfile && userProfile.name) || authUser.displayName || 'Customer';
    $('#profTitle').textContent = name;
    $('#profEmailText').textContent = authUser.email || '';
    $('#profName').value = name;
    $('#profMobile').value = (userProfile && userProfile.mobile) || '';
    const badge = $('#profVerifyBadge'), resend = $('#resendVerifyBtn'), refreshBtn = $('#refreshVerifyBtn');
    const verified = !!authUser.emailVerified;
    badge.textContent = verified ? 'Email Verified' : 'Email Not Verified';
    badge.className = 'prof-badge ' + (verified ? 'ok' : 'warn');
    if (resend) resend.hidden = verified;
    if (refreshBtn) refreshBtn.hidden = verified;
    renderAddressList();
  }

  function afterAuthSuccess(msg) {
    const target = (postAuthView && CHECKOUT_VIEWS.includes(postAuthView) && count()) ? postAuthView : 'home';
    postAuthView = '';
    closeAuth(false);
    if (msg) toast(msg);
    if (location.hash !== '#' + target) location.hash = '#' + target;
  }

  async function syncSignedInUser(user) {
    if (ordersUnsub) { try { ordersUnsub(); } catch { } ordersUnsub = null; }
    authUser = user || null;
    updateNavbarAuth();
    const svc = fb();
    if (!authUser || !svc || !svc.isConfigured()) {
      userProfile = null;
      lastOrderStatuses.clear();
      orders = store.get('fd_orders', []);
      updateNavbarAuth();
      if (view === 'orders') renderOrders();
      if (view === 'details') fillForm();
      return;
    }
    try {
      userProfile = await svc.getProfile(authUser.uid);
    } catch {
      userProfile = { uid: authUser.uid, name: authUser.displayName || 'Customer', email: authUser.email || '', mobile: '', addresses: [] };
    }
    updateNavbarAuth();
    if (active === 'profile') renderProfileModal();
    if (view === 'details') fillForm();
    if (svc.subscribeOrders) {
      let firstSnap = true;
      ordersUnsub = svc.subscribeOrders(
        authUser.uid,
        list => {
          if (!firstSnap) {
            list.forEach(o => {
              const prev = lastOrderStatuses.get(o.id);
              const cur = o.status || 'Order Placed';
              if (prev && prev !== cur) toast(`Order ${o.id}: ${cur}`);
            });
          }
          lastOrderStatuses.clear();
          list.forEach(o => lastOrderStatuses.set(o.id, o.status || 'Order Placed'));
          firstSnap = false;
          orders = list;
          if (view === 'orders') renderOrders();
        },
        () => { orders = []; if (view === 'orders') renderOrders(); }
      );
    } else {
      try { orders = await svc.loadOrders(authUser.uid); } catch { orders = []; }
      if (view === 'orders') renderOrders();
    }
  }

  function bindFirebase() {
    const svc = fb();
    if (!svc) return;
    svc.onAuthChange(user => { authReady = true; syncSignedInUser(user); });
  }
  if (fb()) bindFirebase();
  window.addEventListener('fd:fb-ready', bindFirebase, { once: true });
  window.openLoginForCheckout = (targetView = 'details') => {
    openAuth('login');
    postAuthView = targetView;
    showNotice('loginNotice', 'Please log in to place your order.', 'warn');
    toast('Please log in to place your order.');
  };

  async function ensureConfigured(noticeId) {
    const svc = fb();
    if (!svc) {
      showNotice(noticeId, 'Firebase SDK failed to load. Check your internet connection and reload.', 'err');
      return null;
    }
    await svc.waitReady();
    if (!svc.isConfigured()) {
      showNotice(noticeId, 'Firebase is not configured yet. Add your Firebase Web Configuration in firebase-config.js (or .env on the server).', 'err');
      return null;
    }
    return svc;
  }

  loginBtn.addEventListener('click', () => openAuth(authUser ? 'profile' : 'login'));
  overlay.addEventListener('click', e => {
    if (e.target === overlay) return closeAuth();
    if (e.target.closest('[data-auth-close]')) return closeAuth();
    const sw = e.target.closest('[data-auth-switch]');
    if (sw) return showMode(sw.dataset.authSwitch);
    const eye = e.target.closest('[data-eye]');
    if (eye) {
      const inp = $('#' + eye.dataset.eye); if (!inp) return;
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      eye.setAttribute('aria-pressed', String(show));
      const base = eye.dataset.eye === 'regConfirm' ? 'confirm password' : 'password';
      eye.setAttribute('aria-label', (show ? 'Hide ' : 'Show ') + base);
    }
  });
  overlay.addEventListener('input', e => {
    const inp = e.target;
    if (inp.matches('.auth-in input')) {
      setAErr(inp, '');
      const f = inp.closest('form');
      if (f) {
        const map = { loginForm: 'loginNotice', regForm: 'regNotice', profileForm: 'profNotice', addrForm: 'addrNotice' };
        if (map[f.id]) showNotice(map[f.id], '');
      }
    }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !overlay.hidden) { e.preventDefault(); closeAuth(); }
  });

  $('#forgotBtn').addEventListener('click', async () => {
    if (busy) return;
    const emailInput = $('#loginEmail'), email = emailInput.value.trim();
    if (!email || !emailOk(email)) {
      setAErr(emailInput, 'Enter your registered email address first, then click Forgot Password.');
      emailInput.focus();
      return;
    }
    const svc = await ensureConfigured('loginNotice'); if (!svc) return;
    try {
      await svc.sendReset(email);
      showNotice('loginNotice', `Password reset email sent to ${email}. Check your inbox and spam folder.`, 'ok');
    } catch (err) {
      const fe = svc.friendlyError(err);
      if (fe.field === 'email') setAErr(emailInput, fe.msg);
      else showNotice('loginNotice', fe.msg, 'err');
    }
  });

  $('#googleBtn').addEventListener('click', async () => {
    if (busy) return;
    const svc = await ensureConfigured('loginNotice'); if (!svc) return;
    const btn = $('#googleBtn');
    btn.disabled = true;
    try {
      const res = await svc.loginWithGoogle();
      await syncSignedInUser(res.user);
      afterAuthSuccess(`Signed in as ${(res.profile && res.profile.name) || res.user.displayName || res.user.email}`);
    } catch (err) {
      const fe = svc.friendlyError(err);
      showNotice('loginNotice', fe.msg, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  $('#loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (busy) return;
    const f = e.target, email = f.email.value.trim(), pass = f.password.value, remember = !!f.remember.checked;
    let ok = true;
    if (!email) { setAErr(f.email, 'Enter your email address.'); ok = false; }
    else if (!emailOk(email)) { setAErr(f.email, 'Enter a valid email address.'); ok = false; }
    else setAErr(f.email, '');
    if (!pass) { setAErr(f.password, 'Enter your password.'); ok = false; }
    else setAErr(f.password, '');
    if (!ok) { showNotice('loginNotice', ''); return; }
    const svc = await ensureConfigured('loginNotice'); if (!svc) return;
    const btn = f.querySelector('.auth-submit');
    setBusy(btn, true, 'Logging in…', 'Login');
    try {
      const res = await svc.login({ email, password: pass, remember });
      f.password.value = '';
      await syncSignedInUser(res.user);
      afterAuthSuccess(`Welcome back, ${(res.profile && res.profile.name) || res.user.displayName || email}!`);
    } catch (err) {
      const fe = svc.friendlyError(err);
      if (fe.field === 'email') setAErr(f.email, fe.msg);
      else if (fe.field === 'password') setAErr(f.password, fe.msg);
      else showNotice('loginNotice', fe.msg, 'err');
    } finally {
      setBusy(btn, false, 'Logging in…', 'Login');
    }
  });

  $('#regForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (busy) return;
    const f = e.target, name = f.name.value.trim(), email = f.email.value.trim(), mob = f.mobile.value.trim(), p1 = f.password.value, p2 = f.confirmPassword.value;
    let ok = true;
    if (!name) { setAErr(f.name, 'Enter your full name.'); ok = false; }
    else if (name.length < 2) { setAErr(f.name, 'Enter at least 2 characters.'); ok = false; }
    else setAErr(f.name, '');
    if (!email) { setAErr(f.email, 'Enter your email address.'); ok = false; }
    else if (!emailOk(email)) { setAErr(f.email, 'Enter a valid email address.'); ok = false; }
    else setAErr(f.email, '');
    if (!mob) { setAErr(f.mobile, 'Enter your mobile number.'); ok = false; }
    else if (!mobileOk(mob)) { setAErr(f.mobile, 'Enter a valid 10-digit mobile number.'); ok = false; }
    else setAErr(f.mobile, '');
    if (!p1) { setAErr(f.password, 'Create a password.'); ok = false; }
    else if (p1.length < 6) { setAErr(f.password, 'Password must be at least 6 characters.'); ok = false; }
    else setAErr(f.password, '');
    if (!p2) { setAErr(f.confirmPassword, 'Confirm your password.'); ok = false; }
    else if (p1 !== p2) { setAErr(f.confirmPassword, 'Passwords do not match.'); ok = false; }
    else setAErr(f.confirmPassword, '');
    if (!ok) { showNotice('regNotice', ''); return; }
    const svc = await ensureConfigured('regNotice'); if (!svc) return;
    const btn = f.querySelector('.auth-submit');
    setBusy(btn, true, 'Creating Account…', 'Create Account');
    try {
      const res = await svc.register({ name, email, mobile: mob, password: p1 });
      f.password.value = ''; f.confirmPassword.value = '';
      await syncSignedInUser(res.user);
      afterAuthSuccess(res.verificationSent ? `Account created! Verification link sent to ${email}` : 'Account created and signed in!');
    } catch (err) {
      if (svc.getCurrentUser()) await syncSignedInUser(svc.getCurrentUser());
      const fe = svc.friendlyError(err);
      if (fe.field === 'email') setAErr(f.email, fe.msg);
      else if (fe.field === 'password') setAErr(f.password, fe.msg);
      else showNotice('regNotice', fe.msg, 'err');
    } finally {
      setBusy(btn, false, 'Creating Account…', 'Create Account');
    }
  });

  $('#resendVerifyBtn').addEventListener('click', async () => {
    const svc = fb(); if (!svc || !authUser) return;
    try {
      await svc.resendVerification();
      showNotice('profNotice', `Verification link sent to ${authUser.email}. Check your inbox.`, 'ok');
    } catch (err) {
      showNotice('profNotice', svc.friendlyError(err).msg, 'err');
    }
  });

  $('#refreshVerifyBtn').addEventListener('click', async () => {
    const svc = fb(); if (!svc || !authUser) return;
    try {
      authUser = await svc.reloadUser();
      renderProfileModal();
      showNotice('profNotice', authUser && authUser.emailVerified ? 'Email verified! You can now edit your profile and saved addresses.' : 'Email is still not verified yet. Please click the link in your email.', authUser && authUser.emailVerified ? 'ok' : 'warn');
    } catch (err) {
      showNotice('profNotice', svc.friendlyError(err).msg, 'err');
    }
  });

  $('#profileForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (busy || !authUser) return;
    const f = e.target, name = f.name.value.trim(), mob = f.mobile.value.trim();
    let ok = true;
    if (name.length < 2) { setAErr(f.name, 'Enter at least 2 characters.'); ok = false; } else setAErr(f.name, '');
    if (mob && !mobileOk(mob)) { setAErr(f.mobile, 'Enter a valid 10-digit mobile number.'); ok = false; } else setAErr(f.mobile, '');
    if (!ok) return;
    const svc = fb(); if (!svc) return;
    const btn = $('#profSaveBtn');
    setBusy(btn, true, 'Saving…', 'Save Profile');
    try {
      userProfile = await svc.updateProfileData(authUser.uid, { name, mobile: mob });
      updateNavbarAuth();
      renderProfileModal();
      if (view === 'details') fillForm();
      showNotice('profNotice', 'Profile updated successfully.', 'ok');
    } catch (err) {
      showNotice('profNotice', svc.friendlyError(err).msg, 'err');
    } finally {
      setBusy(btn, false, 'Saving…', 'Save Profile');
    }
  });

  $('#toggleAddrBtn').addEventListener('click', () => {
    const af = $('#addrForm');
    af.reset(); clearModal(af);
    if (af.editId) af.editId.value = '';
    af.hidden = !af.hidden;
    if (!af.hidden) $('#addrHouse').focus();
  });
  $('#cancelAddrBtn').addEventListener('click', () => {
    const af = $('#addrForm'); af.reset(); clearModal(af);
    if (af.editId) af.editId.value = '';
    af.hidden = true;
  });

  $('#addrForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (busy || !authUser) return;
    const f = e.target, editId = (f.editId && f.editId.value) || '';
    const house = f.house.value.trim(), street = f.street.value.trim(), city = f.city.value.trim(), pin = f.pin.value.trim();
    let ok = true;
    if (!house) { setAErr(f.house, 'Enter house / flat number.'); ok = false; } else setAErr(f.house, '');
    if (street.length < 3) { setAErr(f.street, 'Enter street / area / village.'); ok = false; } else setAErr(f.street, '');
    if (city.length < 2) { setAErr(f.city, 'Enter city / town.'); ok = false; } else setAErr(f.city, '');
    if (!/^\d{6}$/.test(pin)) { setAErr(f.pin, 'Enter a valid 6-digit PIN code.'); ok = false; } else setAErr(f.pin, '');
    if (!ok) return;
    const svc = fb(); if (!svc) return;
    const existing = (userProfile && Array.isArray(userProfile.addresses)) ? userProfile.addresses : [];
    if (!editId && existing.length >= 10) { showNotice('addrNotice', 'You can save up to 10 delivery addresses.', 'err'); return; }
    const entry = { id: editId || uid(), house, street, city, pin };
    const next = editId ? existing.map(a => a.id === editId ? entry : a) : [...existing, entry];
    const defId = (userProfile && userProfile.defaultAddressId) || entry.id;
    const btn = $('#addrSaveBtn');
    setBusy(btn, true, 'Saving…', 'Save Address');
    try {
      const saved = await svc.saveAddresses(authUser.uid, next, defId);
      userProfile = { ...userProfile, addresses: saved, defaultAddressId: defId };
      f.reset(); if (f.editId) f.editId.value = ''; f.hidden = true;
      renderAddressList();
      renderSavedAddresses();
      showNotice('addrNotice', editId ? 'Delivery address updated.' : 'Delivery address saved.', 'ok');
    } catch (err) {
      showNotice('addrNotice', svc.friendlyError(err).msg, 'err');
    } finally {
      setBusy(btn, false, 'Saving…', 'Save Address');
    }
  });

  $('#addrList').addEventListener('click', async e => {
    if (!authUser) return;
    const svc = fb(); if (!svc) return;
    const existing = (userProfile && Array.isArray(userProfile.addresses)) ? userProfile.addresses : [];
    const editBtn = e.target.closest('[data-edit-addr]');
    if (editBtn) {
      const a = existing.find(x => x.id === editBtn.dataset.editAddr);
      if (!a) return;
      const af = $('#addrForm');
      clearModal(af);
      af.editId.value = a.id;
      af.house.value = a.house || '';
      af.street.value = [a.street, a.area].filter(Boolean).join(', ');
      af.city.value = a.city || '';
      af.pin.value = a.pin || '';
      af.hidden = false;
      $('#addrHouse').focus();
      return;
    }
    const defBtn = e.target.closest('[data-def-addr]');
    if (defBtn) {
      const newDef = defBtn.dataset.defAddr;
      try {
        await svc.saveAddresses(authUser.uid, existing, newDef);
        userProfile = { ...userProfile, defaultAddressId: newDef };
        renderAddressList();
        renderSavedAddresses();
        showNotice('addrNotice', 'Default delivery address updated.', 'ok');
      } catch (err) {
        showNotice('addrNotice', svc.friendlyError(err).msg, 'err');
      }
      return;
    }
    const del = e.target.closest('[data-del-addr]');
    if (!del) return;
    const next = existing.filter(a => a.id !== del.dataset.delAddr);
    const curDef = (userProfile && userProfile.defaultAddressId) || '';
    const nextDef = curDef === del.dataset.delAddr ? (next[0] ? next[0].id : '') : curDef;
    try {
      const saved = await svc.saveAddresses(authUser.uid, next, nextDef);
      userProfile = { ...userProfile, addresses: saved, defaultAddressId: nextDef };
      renderAddressList();
      renderSavedAddresses();
      showNotice('addrNotice', 'Address removed.', 'ok');
    } catch (err) {
      showNotice('addrNotice', svc.friendlyError(err).msg, 'err');
    }
  });

  $('#profOrdersBtn').addEventListener('click', () => {
    closeAuth(false);
    location.hash = '#orders';
  });

  $('#logoutBtn').addEventListener('click', async () => {
    const svc = fb(); if (!svc) return;
    try {
      await svc.logout();
      draft = { type: draft.type || 'dinein' };
      saveDraft();
      await syncSignedInUser(null);
      closeAuth(false);
      toast('Logged out securely');
      if (location.hash !== '#home') location.hash = '#home';
    } catch (err) {
      showNotice('profNotice', svc.friendlyError(err).msg, 'err');
    }
  });
}

/* ---------- Events ---------- */
document.addEventListener('click', e => {
  const t = e.target.closest('button,a'); if (!t) return;
  const d = t.dataset;
  if (d.add) {
    const it = itemById(d.add);
    if (!it || it.available === false) { toast('This item is currently unavailable'); return; }
    cart[it.id] = (cart[it.id] || 0) + 1; saveCart(); toast(`${it.name} added to cart`);
    if (t.closest('#botWin')) botAddedToCart(it);
  }
  else if (d.cq) changeQty(d.id, +d.cq);
  else if (d.rm) { delete cart[d.rm]; delete inst[d.rm]; saveCart(); toast('Item removed'); }
  else if (d.cat) { cat = d.cat; renderMenu(); }
  else if (d.go) {
    if (['details', 'summary', 'payment'].includes(d.go) && count() && !isAuthedUser(authUser)) {
      if (window.openLoginForCheckout) window.openLoginForCheckout(d.go);
      else toast('Please log in to place your order.');
    } else location.hash = '#' + d.go;
  }
  else if (d.coupon === 'apply') applyCoupon();
  else if (d.coupon === 'remove') { coupon = ''; couponMsg = ''; saveCart(); }
  else if ('place' in d) placeOrder();
  else if (d.od) { const x = $('#od-' + d.od); x.hidden = !x.hidden; t.textContent = x.hidden ? 'View Order Details' : 'Hide Order Details'; }
  else if (d.invoice) downloadInvoice(d.invoice);
  else if (d.otab) { orderTab = d.otab; renderOrders(); }
  else if (d.reorder) reorder(d.reorder);
  else if (d.useAddr !== undefined) {
    const a = userProfile && userProfile.addresses && userProfile.addresses[+d.useAddr];
    if (a) {
      const f = $('#detailsForm');
      ['house', 'street', 'area', 'city', 'pin', 'landmark'].forEach(k => { draft[k] = a[k] || ''; if (f && f[k]) f[k].value = draft[k]; });
      saveDraft(); toast(`Applied "${a.label || 'Address'}"`);
    }
  }
  else if (d.soc) { e.preventDefault(); toast(d.soc + ' link is a placeholder'); }
});
document.addEventListener('input', e => {
  if (e.target.dataset.inst !== undefined) { inst[e.target.dataset.inst] = e.target.value; store.set('fd_inst', inst); }
  if (e.target.closest('#detailsForm')) { draft = readForm(); saveDraft(); }
});
document.addEventListener('change', e => {
  if (e.target.closest('#pickupTime12')) {
    readTimeSelects('pickupHr', 'pickupMin', 'pickupAmp', 'pickup');
    draft = readForm(); saveDraft();
    setErr($('#detailsForm input[name=pickup]'), draft.pickup ? validateTimeField(draft.pickup, 'preferred pickup time') : '');
  }
  if (e.target.closest('#arrivalTime12')) {
    readTimeSelects('arrivalHr', 'arrivalMin', 'arrivalAmp', 'arrivalTime');
    draft = readForm(); saveDraft();
    setErr($('#detailsForm input[name=arrivalTime]'), draft.arrivalTime ? validateTimeField(draft.arrivalTime, 'preferred arrival time') : '');
  }
  if (e.target.name === 'pay') { draft.pay = e.target.value; saveDraft(); if (!placing && !paid) payBtn(btnLabel(draft.type, draft.pay), false); }
  if (e.target.name === 'type' && e.target.closest('#detailsForm')) { draft = readForm(); saveDraft(); updateFields(); }
});
$('#orderNow').onclick = () => { if (count()) location.hash = '#cart'; else { location.hash = '#menu'; toast('Pick your dishes, then check out'); } };
$('#burger').onclick = () => { const n = $('#nav'); n.classList.toggle('open'); $('#burger').setAttribute('aria-expanded', n.classList.contains('open')); };
$('#search').addEventListener('input', e => { query = e.target.value; renderMenu(); });
$('#detailsForm').addEventListener('submit', e => { e.preventDefault(); submitDetails(); });
$('#contactForm').addEventListener('submit', e => { e.preventDefault(); submitContact(e.target); });
window.addEventListener('hashchange', route);
window.addEventListener('load', () => setTimeout(() => $('#loader').classList.add('done'), 600));

function applyMenuItems(items) {
  ITEMS = Array.isArray(items) ? items : [];
  menuLoaded = true;
  menuError = '';
  // Migrate any legacy numeric cart/instruction keys to Firestore document IDs
  let migrated = false;
  Object.keys(cart).forEach(k => {
    const it = itemById(k);
    if (it && String(it.id) !== String(k)) {
      cart[it.id] = (cart[it.id] || 0) + cart[k];
      delete cart[k];
      if (inst[k] !== undefined && inst[it.id] === undefined) { inst[it.id] = inst[k]; delete inst[k]; }
      migrated = true;
    }
  });
  if (migrated) { store.set('fd_cart', cart); store.set('fd_inst', inst); }
  rebuildMenuDerived();
  renderPopular();
  if (view === 'menu') renderMenu();
  refresh();
  if (view === 'summary') renderSummary();
  if (view === 'payment') renderPayment();
  if ($('#botWin') && !$('#botWin').hidden) botRender();
}

function initMenuSync() {
  const start = () => {
    if (!window.FoodiesFirebase || !window.FoodiesFirebase.subscribeMenu) return;
    window.FoodiesFirebase.subscribeMenu(
      items => applyMenuItems(items),
      err => {
        menuError = 'Unable to load live menu from Firestore. Please check your connection.';
        if (!ITEMS.length) { renderPopular(); if (view === 'menu') renderMenu(); }
        console.error('Firestore menu sync error:', err);
      }
    );
  };
  if (window.FoodiesFirebase) start();
  else window.addEventListener('fd:fb-ready', start, { once: true });
}

$('#yr').textContent = new Date().getFullYear();
renderPopular(); route(); refresh();
initMenuSync();
botInit();
authInit();
initGateway();
