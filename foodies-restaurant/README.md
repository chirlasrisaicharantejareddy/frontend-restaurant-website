# Foodies Restaurant

Static website (HTML, CSS, JavaScript) plus an optional small Node server for **real online payments with Razorpay** (UPI, Google Pay, PhonePe, cards).

## Without the server (demo mode)
Open `index.html`. Everything works; UPI, Google Pay, PhonePe and Card are clearly labelled **Demo** and never charge money.

## With real payments
1. Create a Razorpay account (https://razorpay.com) and copy your **Test** Key ID and Key Secret (Dashboard → Account & Settings → API Keys).
2. Install Node.js 18 or newer, then in this folder run: `npm install`
3. Copy `.env.example` to `.env` and paste the two keys.
4. Run `npm start` and open http://localhost:3000 . The payment step now shows **Secure** instead of **Demo**.
5. Test with Razorpay's test cards/UPI (https://razorpay.com/docs/payments/payments/test-card-details/). No real money moves in test mode.

## Going live
- Complete Razorpay KYC/business activation, then replace the keys with **Live** keys.
- Host the folder on a Node host (Render, Railway, a VPS…) with **HTTPS**, and set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` as environment variables there. Do not upload `.env`.
- Orders are still saved in each customer's browser (localStorage). For real operations add a database and a staff screen, and set up a Razorpay **webhook** so payments are never missed if a customer closes the tab.

## Security notes
- The server recalculates the amount from the menu in `script.js`; the browser cannot change prices.
- Payments are confirmed on the server (signature check + a lookup with Razorpay) before an order is created.
- Card numbers, UPI PINs and OTPs are entered only inside Razorpay's window, never on this site.

## Menu
49 dishes. Edit `RAW` at the top of `script.js` (new dishes go at the END of the list so existing carts and saved orders keep working). Photos are in `assets/images/<dish-name>.jpg`; the new dish photos are 840x320.

## Customer accounts & admin (Firebase)
Full authentication with Firebase Auth (email/password + Google), customer profiles,
saved addresses and order sync via Firestore, plus a role-restricted admin dashboard
for orders, statuses, prices and availability.

Setup: create a Firebase project, enable Email/Password + Google providers, create
Firestore with the rules in `FIREBASE_SETUP.md`, then set the `FIREBASE_*` env vars
(listed in `.env.example`) locally or on Vercel (**Settings → Environment Variables**).
Grant admin access once with `node server/set-admin.js admin@yourdomain.com`.

Without Firebase configured the site works exactly as before (guest checkout).

## Deployment (Vercel)
Static files are served by Vercel; `api/index.js` is a serverless function that runs
the same Express app (`/api/config`, `/api/firebase-config`, `/api/orders`,
`/api/admin/ping`, Razorpay endpoints). `vercel.json` rewrites `/api/*` to it.
Set the project **Root Directory** to `foodies-restaurant` in the Vercel dashboard.

## Running in Google Antigravity / any editor
- Quick look (no payments): open `index.html`, or run `npx serve .` / `python3 -m http.server` in this folder.
- With payments: `npm install`, copy `.env.example` to `.env`, `npm start`, open http://localhost:3000.
