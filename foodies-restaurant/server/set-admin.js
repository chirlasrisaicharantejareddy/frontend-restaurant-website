'use strict';
/* Grants the "admin" custom claim to a Firebase user.
   Customers can NEVER self-register as admin — the claim can only be set
   with a service account (server-side), and the backend + Firestore rules
   enforce it on every protected request.

   Usage (from the foodies-restaurant folder):
     node server/set-admin.js admin@example.com

   Requires the same service-account env vars as the server
   (FIREBASE_SERVICE_ACCOUNT_JSON, or FIREBASE_PROJECT_ID +
   FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY). See .env.example. */
const { getAdmin } = require('./firebase-admin');

const email = process.argv[2];
if (!email) { console.error('Usage: node server/set-admin.js <email>'); process.exit(1); }
const admin = getAdmin();
if (!admin) {
  console.error('Firebase Admin is not configured. Set FIREBASE_SERVICE_ACCOUNT_JSON or');
  console.error('FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY first.');
  process.exit(1);
}

(async () => {
  const user = await admin.auth().getUserByEmail(email);
  await admin.auth().setCustomUserClaims(user.uid, { ...(await admin.auth().getUser(user.uid)).customClaims, admin: true });
  console.log(`Admin claim granted to ${email} (${user.uid}).`);
  console.log('The user must sign out and sign back in for the claim to appear in their token.');
})().catch(e => { console.error('Failed:', e.message); process.exit(1); });
