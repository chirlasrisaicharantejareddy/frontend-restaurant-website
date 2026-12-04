'use strict';
/* Lazily initializes firebase-admin from environment variables.
   Supports either a full service-account JSON in FIREBASE_SERVICE_ACCOUNT_JSON,
   or the three split vars FIREBASE_PROJECT_ID / FIREBASE_CLIENT_EMAIL /
   FIREBASE_PRIVATE_KEY (\n escaped newlines are handled).
   Never commit the service account JSON to the repo. */
let cached = null, tried = false;

function getAdmin() {
  if (tried) return cached;
  tried = true;
  try {
    const json = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    let cred = null;
    if (json) {
      cred = JSON.parse(json);
    } else if (process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY) {
      cred = {
        projectId: process.env.FIREBASE_PROJECT_ID,
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
      };
    }
    if (!cred || !cred.projectId || !cred.clientEmail || !cred.privateKey) return null;
    const admin = require('firebase-admin');
    if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(cred) });
    cached = admin;
  } catch (e) {
    console.error('Firebase Admin init failed:', e.message);
    cached = null;
  }
  return cached;
}

module.exports = { getAdmin };
