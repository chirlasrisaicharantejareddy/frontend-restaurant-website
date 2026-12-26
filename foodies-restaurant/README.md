# Foodies Restaurant

Static website (HTML, CSS, JavaScript) with **Firebase Authentication**, **Cloud Firestore**, and an Express backend (`server/server.js`) supporting Firebase ID token verification and optional **Razorpay** online payments.

## Features
- **Firebase Authentication** (`foodies-restaurant-904dc`): Email/Password registration & login, automatic login after registration, email verification links, real Google Sign-In, Forgot Password email reset, Remember Me persistence (`local` vs `session`), and secure logout.
- **Cloud Firestore**: Stores customer profiles (`users/{uid}`), saved delivery addresses, and customer orders (`orders/{orderId}`) isolated per Firebase UID.
- **Guest Support**: Visitors can still browse, keep items in their cart across login/signup, or Continue as Guest.
- **Protected Backend APIs**: Verifies Firebase ID tokens (`Authorization: Bearer <token>`) against Google's public X.509 certificates without exposing private service account credentials.

## Local Setup (`npm start`)
1. Install Node.js 18+ and run `npm install` inside `foodies-restaurant/`.
2. Open [Firebase Console](https://console.firebase.google.com/) → project `foodies-restaurant-904dc` → **Project Settings** → **Your apps** (Web app) and copy your `firebaseConfig` values.
3. Paste the public `firebaseConfig` fields (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`) into **`firebase-config.js`** (used on both Vercel static hosting and localhost), OR copy `.env.example` to `.env` and fill in `FIREBASE_*` variables for localhost `npm start`.
4. Deploy the security rules from **`firestore.rules`** in Firebase Console → **Firestore Database → Rules → Publish**.
5. Start the server:
   ```bash
   npm start
   ```
   Open **http://localhost:3000**.

## Environment Variables (`.env` / Vercel)
| Variable | Required | Purpose |
| --- | --- | --- |
| `FIREBASE_API_KEY` | For server-supplied config | Public Firebase Web API Key |
| `FIREBASE_AUTH_DOMAIN` | Optional (defaults to `foodies-restaurant-904dc.firebaseapp.com`) | Firebase Auth domain |
| `FIREBASE_PROJECT_ID` | Yes for ID token verification | Firebase Project ID (`foodies-restaurant-904dc`) |
| `FIREBASE_STORAGE_BUCKET` | Optional | Firebase Storage bucket |
| `FIREBASE_MESSAGING_SENDER_ID` | Optional | Firebase Messaging Sender ID |
| `FIREBASE_APP_ID` | For server-supplied config | Firebase Web App ID |
| `RAZORPAY_KEY_ID` | Optional | Razorpay public key ID |
| `RAZORPAY_KEY_SECRET` | Optional (server-only) | Razorpay key secret (never expose) |
| `PORT` | Optional (default `3000`) | Local server port |

Never put Firebase Admin SDK private keys (`serviceAccountKey.json`) in client code, git, or public environment variables.

## Vercel Deployment
- Set Vercel **Root Directory** to `foodies-restaurant`.
- `vercel.json` routes `/api/*` to `api/index.js` while serving static assets (`index.html`, `firebase-config.js`, `firebase-service.js`, `script.js`, `style.css`) from the edge.
- Add your `FIREBASE_*` (and optional `RAZORPAY_*`) environment variables in Vercel → Project Settings → Environment Variables, or keep public web config in `firebase-config.js`.
- Verify `localhost` and your `*.vercel.app` domain are listed under Firebase Console → **Authentication → Settings → Authorized domains**.

## Firestore Security Rules (`firestore.rules`)
- `users/{uid}`: Only `request.auth.uid == uid` can read or create their profile; updating profile details or saved delivery addresses requires `request.auth.token.email_verified == true`; privilege/admin fields are blocked; deletes are denied.
- `orders/{orderId}`: Only `resource.data.uid == request.auth.uid` can read orders; creates require matching `uid`, initial `status == 'Order Placed'`, and `paymentVerified == false`; updates and deletes by customers are denied (`if false`) so customers cannot modify order status, verified payment flags, or permissions.

## Testing Checklist
1. **Unconfigured guard**: With empty `apiKey`/`appId`, clicking Login, Sign Up, Google Sign-In, or Forgot Password displays a configuration error and never simulates success.
2. **Registration & auto-login**: Register with Full Name, Email, 10-digit Mobile, and Password (6+ chars) → account is created in Firebase Auth, user is logged in immediately, navbar replaces `Login` with profile icon + first name, `users/{uid}` is saved in Firestore, verification email is sent, and cart items remain intact.
3. **Duplicate registration**: Re-registering the same email displays `"An account with this email already exists. Please log in instead."`
4. **Incorrect password & validation**: Wrong password shows `"Incorrect email or password..."`; mismatched passwords or invalid mobile/email show inline errors.
5. **Remember Me & session persistence**: Refresh the page and confirm the session stays active; test logout (`Profile → Logout`) and repeated login.
6. **Google Sign-In**: Click `Continue with Google`, sign in, and verify profile icon + name appear and `users/{uid}` exists in Firestore.
7. **Forgot Password**: Enter email in Login modal and click `Forgot Password?` → sends Firebase reset email.
8. **Email verification & profile/addresses**: Before verifying email, profile/address updates are blocked; after clicking verification link and clicking `Refresh` in Profile, profile edits and saved delivery addresses succeed in Firestore and pre-fill Home Delivery checkout.
9. **UID-isolated orders & token verification**: Place an order while signed in → stored in Firestore with `uid` and visible in My Orders; another signed-in user or guest cannot view it. Verify `GET /api/me` and `POST /api/orders` return `401` without a valid Firebase Bearer token and `403` on mismatched UID or tampered `paymentVerified`/`status`.
