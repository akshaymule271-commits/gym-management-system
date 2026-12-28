# IronPeak Gym Management System

A self-contained multi-role gym management app. One Express server serves both the
React frontend and the REST API, and stores data in **Cloud Firestore** (Firebase).

Firestore is used only as the database. The app is **not** deployed to Firebase
Hosting and does not use Firebase Auth; the existing role-based login and UI are
unchanged.

## Roles

| Role | Access |
| --- | --- |
| Admin | Members, trainers, plans, payments, attendance, workouts, diets, progress, notifications |
| Trainer | Only their assigned members, workout/diet plans, attendance, progress |
| Member | Own dashboard, workouts, diet, attendance, progress, plans, payments/receipts |

## Tech stack

- React 19 + TypeScript, built with Vite 8
- Tailwind CSS 4
- Express 4 (TypeScript, bundled with esbuild for production)
- Firebase Admin SDK + Cloud Firestore (server-side access only)
- Session auth: opaque bearer tokens, stored hashed in Firestore

## Requirements

- Node.js 24 or newer (needed by the optional SQLite migration script; the app
  itself now uses Firestore)
- npm
- A Firebase project with Cloud Firestore enabled
- A Firebase service account (Project settings -> Service accounts -> Generate
  new private key)

## Firebase setup

This repository is already configured for the existing project
`gym-mgmt-d758f` (Firestore database `(default)` in `asia-south1`, production
mode, Spark plan). Do not create another project.

1. Generate an Admin SDK service account key in **Project settings → Service
   accounts → Generate new private key**.
2. Save it outside git as `secrets/firebase-service-account.json`
   (the `secrets/` folder and `*service-account*.json` are gitignored).
3. Copy `.env.production.example` to `.env.production` (gitignored) and keep:

   ```bash
   FIREBASE_PROJECT_ID=gym-mgmt-d758f
   FIREBASE_SERVICE_ACCOUNT_PATH=./secrets/firebase-service-account.json
   ALLOW_DEMO_SEED=false
   ```

   Alternatively use `GOOGLE_APPLICATION_CREDENTIALS`,
   `FIREBASE_SERVICE_ACCOUNT`, `FIREBASE_SERVICE_ACCOUNT_BASE64`, or
   `FIREBASE_PROJECT_ID` + `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`.

4. The project was created in production mode with deny-all rules, matching
   `firestore.rules`. The Express server uses the Admin SDK, which bypasses
   those rules, so browsers cannot read/write Firestore directly. Deploy the
   rules only when you are ready:

   ```bash
   firebase deploy --only firestore:rules --project gym-mgmt-d758f
   ```

**Do not** put these credentials in `VITE_*` variables or any frontend code.
`FIRESTORE_EMULATOR_HOST` is rejected whenever `NODE_ENV=production`.

## Run locally

```bash
npm install
npm run emulators   # in one terminal
npm run dev         # in another terminal
```

`npm run dev` loads `.env.development` (gitignored), which points at the local
Firestore emulator on `127.0.0.1:8088`. Open http://localhost:3000.

To develop against the real project instead, remove `FIRESTORE_EMULATOR_HOST`
from `.env.development` and set `FIREBASE_SERVICE_ACCOUNT_PATH` there.

When the selected Firestore database has no users, development seeds the demo
data. Production does **not** auto-seed unless `ALLOW_DEMO_SEED=true` is set
explicitly.

### Demo accounts

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@ironpeak.gym` | `Admin@123` |
| Trainer | `trainer@ironpeak.gym` | `Trainer@123` |
| Member | `member@ironpeak.gym` | `Member@123` |

You can also register a new member account from the login screen.

## Migrate existing SQLite data

The previous version stored data in `data/ironpeak_gym.db`. A timestamped copy
is kept in `data/` before migration. To see exactly what would be written
without changing Firestore:

```bash
npm run migrate:firestore:plan
```

After approving the plan, run the one-time migration:

```bash
npm run migrate:firestore
```

The script preserves numeric IDs and relationships, rebuilds ID counters, and
creates attendance uniqueness locks. It **skips** `sessions` and
`password_reset_tokens`. It refuses to run if any target collection already
has documents and has no `--force` option, so existing data is never
overwritten.

Both commands set `NODE_ENV=production` and load `.env.production`. Use
`DB_PATH=...` to point at a different SQLite file. The migration script is the
only part of the app that still reads SQLite.

## Production build

```bash
npm run build
npm start
```

`npm run build` creates the frontend in `dist/` and bundles the server into
`server.js`. `npm start` runs the server with `NODE_ENV=production` and serves
`dist/` plus the API on the same port.

## Environment variables

Use `.env.development.example` and `.env.production.example` as templates.
The resulting `.env.development` and `.env.production` are gitignored; a plain
`.env` is accepted as a fallback.

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port (default `3000`) |
| `FIREBASE_PROJECT_ID` | Must be `gym-mgmt-d758f` in production |
| `FIREBASE_SERVICE_ACCOUNT_PATH` | Path to the service account JSON (recommended) |
| `GOOGLE_APPLICATION_CREDENTIALS` | Standard Google alternative to the above |
| `FIREBASE_SERVICE_ACCOUNT` | Full service account JSON in one variable |
| `FIREBASE_SERVICE_ACCOUNT_BASE64` | Base64-encoded service account JSON |
| `FIREBASE_CLIENT_EMAIL` / `FIREBASE_PRIVATE_KEY` | Individual credential fields |
| `ALLOW_DEMO_SEED` | Set `true` only to intentionally seed demo data in production |
| `FIRESTORE_EMULATOR_HOST` | Development only; rejected in production |
| `DB_PATH` | SQLite file for the one-time migration only |
| `NODE_ENV` | `production` selects `.env.production`; development selects `.env.development` |

## Scripts

| Script | Description |
| --- | --- |
| `npm run dev` | Start Express + Vite middleware with HMR |
| `npm run build` | Build the frontend and bundle the server |
| `npm start` | Run the production build |
| `npm run lint` | Type-check with `tsc --noEmit` |
| `npm run migrate:firestore:plan` | Show the migration plan without writing |
| `npm run migrate:firestore` | Copy SQLite data into Firestore (one time) |
| `npm run emulators` | Start the local Firestore emulator |
| `npm run clean` | Remove `dist/` and `server.js` |

## Firestore collections

| Collection | Contents |
| --- | --- |
| `users` | Accounts, roles, password hashes |
| `sessions` | Hashed bearer-session tokens |
| `password_reset_tokens` | One-time reset codes |
| `membership_plans` | Plans and pricing |
| `trainers` | Trainer profiles |
| `members` | Member profiles and membership state |
| `payments` | Payments and receipts |
| `workout_plans` | Workout plan entries |
| `diet_plans` | Diet plan entries |
| `attendance` | Daily check-ins/check-outs |
| `fitness_progress` | Weight/measurement history |
| `notifications` | In-app notifications |
| `counters` | Internal numeric ID counters |
| `locks` | Internal attendance duplicate-prevention locks |

Numeric `id` fields are kept inside documents so the existing API response
shapes and links between records stay the same. The one-time SQLite migration
copies the ten business collections plus `counters` and `locks`; `sessions`
and `password_reset_tokens` are intentionally skipped so everyone signs in
fresh after migration.

## Project structure

```
server.ts                  Express app and all /api routes
firebase.json              Firestore rules + local emulator config
firestore.rules            Deny-all direct client access
scripts/
  migrate-sqlite-to-firestore.ts  One-time SQLite -> Firestore migration
src/
  App.tsx                  Auth gate, sidebar, tab routing
  lib/api.ts               fetch wrapper + persisted auth token
  components/              One component per feature module
  server/env.ts            Loads .env.development or .env.production
  server/firebase.ts       Firebase Admin SDK initialization + prod guard
  server/store.ts          Firestore read/write helpers, ID allocation
  server/db.ts             Seed data, password hashing, membership sync
  server/auth.ts           Session tokens, requireAuth / requireRole
  types/gym.ts             Shared types
django_mysql_project/      Legacy, unused Django + MySQL variant (not part of the app)
```

## Notes and limitations

- Auth tokens are kept in `localStorage` so a page refresh keeps you signed in.
  Signing out removes the token and deletes the server session.
- Firestore is accessed only by the Express server. The browser never receives
  Firebase credentials, so the deny-all Firestore rules do not interfere with
  the app. If you later migrate auth to Firebase Auth, replace those rules with
  narrowly scoped role-based rules.
- There is no email/SMS service. Password reset verifies the registered email
  and phone, then shows the one-time code directly in the UI.
- Firestore queries are performed server-side; the app loads small collections
  and filters/joins in memory to preserve the original API behaviour.
- The `django_mysql_project/` folder is an incomplete, unused alternative
  implementation and is not wired into any script.
