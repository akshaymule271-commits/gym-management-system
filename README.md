# IronPeak Gym Management System

A self-contained multi-role gym management app. One Express server serves both the
React frontend and the REST API, and stores data in a local SQLite file.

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
- SQLite through Node's built-in `node:sqlite` (no external database server)
- Session auth: opaque bearer tokens, stored hashed in the database

## Requirements

- **Node.js 24 or newer** (`node:sqlite` is required and is only stable on recent Node versions)
- npm

## Run locally

```bash
npm install
npm run dev
```

Open http://localhost:3000.

The database is created automatically at `data/ironpeak_gym.db` and seeded with
demo data the first time it runs.

### Demo accounts

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@ironpeak.gym` | `Admin@123` |
| Trainer | `trainer@ironpeak.gym` | `Trainer@123` |
| Member | `member@ironpeak.gym` | `Member@123` |

You can also register a new member account from the login screen.

## Production build

```bash
npm run build
npm start
```

`npm run build` creates the frontend in `dist/` and bundles the server into
`server.js`. `npm start` runs the server with `NODE_ENV=production` and serves
`dist/` plus the API on the same port.

## Environment variables

Copy `.env.example` to `.env` if you need to override defaults:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DB_PATH` | `./data/ironpeak_gym.db` | SQLite database file location |
| `NODE_ENV` | unset (development) | Set to `production` by `npm start` |

## Scripts

| Script | Description |
| --- | --- |
| `npm run dev` | Start Express + Vite middleware with HMR |
| `npm run build` | Build the frontend and bundle the server |
| `npm start` | Run the production build |
| `npm run lint` | Type-check with `tsc --noEmit` |
| `npm run clean` | Remove `dist/` and `server.js` |

## Project structure

```
server.ts                  Express app and all /api routes
src/
  App.tsx                  Auth gate, sidebar, tab routing
  lib/api.ts               fetch wrapper + persisted auth token
  components/              One component per feature module
  server/db.ts             SQLite schema, seed data, password hashing
  server/auth.ts           Session tokens, requireAuth / requireRole
  types/gym.ts             Shared types
django_mysql_project/      Legacy, unused Django + MySQL variant (not part of the app)
```

## Notes and limitations

- Auth tokens are kept in `localStorage` so a page refresh keeps you signed in.
  Signing out removes the token and deletes the server session.
- There is no email/SMS service. Password reset verifies the registered email
  and phone, then shows the one-time code directly in the UI.
- SQLite is a single-file database. For a real deployment, run this on a host
  with a persistent disk (or migrate to a managed database). Vercel's static/
  serverless hosting does not run this Express server or persist its database
  without additional configuration.
- The `django_mysql_project/` folder is an incomplete, unused alternative
  implementation and is not wired into any script.
