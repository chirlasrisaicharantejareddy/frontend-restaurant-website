# Firebase Setup Guide — Foodies Restaurant

Complete guide for the authentication system: customer accounts (email/password +
Google), profiles, saved addresses, order sync, and the admin dashboard.

Authentication is **optional**: without the `FIREBASE_*` env vars the site works
exactly as before (guest checkout, local orders) and the Login button stays hidden.

---

## 1. Create the Firebase project

1. https://console.firebase.google.com → **Add project** (e.g. `foodies-restaurant`).
2. **Project settings (⚙) → General → Your apps → Web (`</>`)** → register a web app.
3. Copy the `firebaseConfig` values — you need all of: `apiKey`, `authDomain`,
   `projectId`, `storageBucket`, `messagingSenderId`, `appId`.

## 2. Enable sign-in providers

**Build → Authentication → Get started → Sign-in method:**

- Enable **Email/Password**.
- Enable **Google** (set a support email).

## 3. Create Firestore Database

**Build → Firestore Database → Create database** → pick a region near your customers
→ start in **production mode**.

### Security rules (paste into Rules tab, then Publish)

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {

    // Customer profiles: each user reads/writes only their own document.
    match /users/{uid} {
      allow read, write: if request.auth != null && request.auth.uid == uid;

      match /addresses/{addressId} {
        allow read, write: if request.auth != null && request.auth.uid == uid;
      }
    }

    // Orders: customers read only their own; admins read all.
    // Creates go through the backend (/api/orders) which verifies the ID token,
    // recomputes prices and stamps the uid — clients can never create orders.
    // Only admins may update, and only the status field.
    match /orders/{orderId} {
      allow read: if request.auth != null &&
        (resource.data.uid == request.auth.uid || request.auth.token.admin == true);
      allow create, delete: if false;
      allow update: if request.auth != null && request.auth.token.admin == true
        && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['status']);
    }

    // Menu price/availability overrides: everyone can read (guests included),
    // only admins can write.
    match /menuItems/{itemId} {
      allow read: if true;
      allow write: if request.auth != null && request.auth.token.admin == true;
    }
  }
}
```

## 4. Backend credentials (Admin SDK)

The server verifies Firebase ID tokens and writes orders, so it needs a
**service account**. This is a SECRET — never commit it.

1. Firebase Console → **Project settings → Service accounts → Generate new private key**
   → download the JSON.
2. Choose ONE way to provide it:

   **Option A (recommended):** set `FIREBASE_SERVICE_ACCOUNT_JSON` to the entire
   JSON file contents (single line). On Vercel this is easiest — paste it as one
   env var.

   **Option B:** set `FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY`
   (the `private_key` value, keep the `\n` escapes) alongside `FIREBASE_PROJECT_ID`.

3. **Vercel:** Project → **Settings → Environment Variables** → add all variables
   below for Production (and Preview if wanted) → **Redeploy**.

   | Variable | Where it comes from |
   |---|---|
   | `FIREBASE_API_KEY` | web app config |
   | `FIREBASE_AUTH_DOMAIN` | web app config |
   | `FIREBASE_PROJECT_ID` | web app config (= service account `project_id`) |
   | `FIREBASE_STORAGE_BUCKET` | web app config |
   | `FIREBASE_MESSAGING_SENDER_ID` | web app config |
   | `FIREBASE_APP_ID` | web app config |
   | `FIREBASE_SERVICE_ACCOUNT_JSON` | service account JSON (secret) |
   | `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | Razorpay dashboard (optional) |

   **Local:** copy `.env.example` → `.env`, fill values, `npm start`.

## 5. Grant admin access (manual, once)

Customers can **never** make themselves admin — the role is a custom claim that
only the service account can set:

```bash
# with the service-account env vars set:
node server/set-admin.js admin@yourrestaurant.com
```

The user must **sign out and back in** afterwards. They will then see
"Admin Dashboard" in the profile menu and can manage orders, statuses, prices
and availability.

## 6. Authorized domains

**Authentication → Settings → Authorized domains** — add:

- `localhost` (already present by default)
- your Vercel domain, e.g. `foodies-restaurant.vercel.app`
- your custom domain if you have one

## 7. Test checklist

1. `npm install && npm start` → http://localhost:3000 → **Login** button appears.
2. **Create an Account** → verify the verification email arrives → login.
3. Add items to cart → checkout → prompt shows "Signed in as …" → place order →
   check Firestore `orders` collection (has `uid`, `status: "placed"`).
4. Guest checkout still works with no login.
5. Sign in on another browser → orders sync via Firestore.
6. Run `set-admin.js` → sign out/in → Admin Dashboard shows orders + menu editor.

## Troubleshooting

- **Login button missing** → `/api/firebase-config` returned `enabled:false`;
  check the six `FIREBASE_*` client vars and redeploy.
- **Orders not syncing / `permission-denied`** → publish the rules above; check
  the service-account vars for `/api/orders` (503 = Admin SDK not configured).
- **`auth/unauthorized-domain`** → add your domain in Authorized domains.
- **Admin dashboard denied** → run `set-admin.js`, then sign out/in.
- **Prices not enforced** → the payment server also reads `menuItems` overrides
  when Admin SDK is configured; without it, built-in menu prices apply.
