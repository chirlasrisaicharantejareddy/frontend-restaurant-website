'use strict';
/* Vercel serverless entry point: exposes the same Express app (payment + config APIs)
   as server/server.js. Static files are served by Vercel; only /api/* requests
   reach this function (see vercel.json rewrites). */
const { createApp } = require('../server/server.js');
const { getAdmin } = require('../server/firebase-admin.js');

const keyId = process.env.RAZORPAY_KEY_ID;
const keySecret = process.env.RAZORPAY_KEY_SECRET;
const firebase = {
  apiKey: process.env.FIREBASE_API_KEY,
  authDomain: process.env.FIREBASE_AUTH_DOMAIN,
  projectId: process.env.FIREBASE_PROJECT_ID,
  storageBucket: process.env.FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.FIREBASE_APP_ID
};

let razorpay = null;
if (keyId && keySecret) {
  const Razorpay = require('razorpay');
  razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
}

module.exports = createApp({ razorpay, keyId, keySecret, firebase, admin: getAdmin() });
