# Firebase Authentication + Firestore Setup

This site uses **Firebase Authentication** (email/password + Google sign-in) and
**Cloud Firestore** (customer profile + order history sync). Authentication is
optional: if Firebase is not configured, the site works exactly as before and the
"Sign in" button stays hidden.

## 1. Create a Firebase project

1. Go to https://console.firebase.google.com and click **Add project**.
2. Name it (e.g. `foodies-restaurant`), disable Google Analytics unless you want it, and create it.
3. In the project overview, click the **Web (`</>`)** icon to register a web app.
4. Copy the `firebaseConfig` values shown (apiKey, authDomain, projectId,
   storageBucket, messagingSenderId, appId).

## 2. Enable sign-in providers

1. **Build → Authentication → Get started**.
2. **Sign-in method** tab → enable **Email/Password**.
3. Enable **Google** and set a support email.

## 3. Create the Firestore database

1. **Build → Firestore Database → Create database**.
2. Choose a location close to your customers and start in **production mode**.
3. Paste the security rules below into the **Rules** tab and publish.

### Recommended Firestore rules

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    // Each user can only read/write their own profile and orders.
    match /users/{uid} {
      allow read, write: if request.auth != null && request.auth.uid == uid;

      match /orders/{orderId} {
        allow read, write: if request.auth != null && request.auth.uid == uid;
      }
    }
  }
}
```

> Orders are also kept in the customer's browser (localStorage) as a fallback,
> so the site keeps working even if Firestore is unreachable.

## 4. Configure environment variables

The server exposes the **public** Firebase web config at `GET /api/firebase-config`.
Set these variables wherever the site is hosted:

| Variable | Value (from step 1) |
|---|---|
| `FIREBASE_API_KEY` | `apiKey` |
| `FIREBASE_AUTH_DOMAIN` | `authDomain` (e.g. `foodies-restaurant.firebaseapp.com`) |
| `FIREBASE_PROJECT_ID` | `projectId` |
| `FIREBASE_STORAGE_BUCKET` | `storageBucket` |
| `FIREBASE_MESSAGING_SENDER_ID` | `messagingSenderId` |
| `FIREBASE_APP_ID` | `appId` |

**Local:** copy `.env.example` to `.env` and fill in the values, then `npm start`.

**Vercel:** Project → **Settings → Environment Variables** → add the same six
variables for Production (and Preview if you want). Redeploy after adding them.
The Firebase web config is a public client identifier — it is safe for browsers
to see. Real protection comes from the Firestore rules above, so **never** put a
Firebase **service account key** or Admin SDK JSON in the repo or in
`VITE_`/`NEXT_PUBLIC_`-style variables you don't control.

## 5. Test

1. `npm install && npm start`, open http://localhost:3000.
2. Click **Sign in** → **Create account** with an email + password.
3. Sign out, then try **Continue with Google**.
4. Place a test order while signed in, then check
   **Firestore → users → your uid → orders** in the console — the order should
   appear there and sync to "My Orders" on any device where you sign in.

## Troubleshooting

- **Sign in button missing** → `/api/firebase-config` returned `{"enabled":false}`;
  the `FIREBASE_*` env vars are not set (check Vercel env vars + redeploy, or `.env` locally).
- **`auth/unauthorized-domain`** → in Firebase Console → Authentication →
  Settings → Authorized domains, add your domain (`localhost` is allowed by default).
- **Firestore `permission-denied`** → publish the rules from step 3.
- **Popup blocked** → allow pop-ups for the site and retry Google sign-in.
