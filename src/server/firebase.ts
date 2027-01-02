import fs from 'node:fs';
import path from 'node:path';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

/** The only Firebase project this production build is allowed to use. */
const PRODUCTION_PROJECT_ID = 'gym-mgmt-d758f';

/**
 * Central Firebase Admin SDK configuration.
 *
 * Firestore is the only Firebase product used. Firebase Hosting and Firebase
 * Auth are intentionally NOT used: the Express server keeps its existing
 * custom auth and is the only Firestore client. Browsers never receive
 * credentials, and Firestore rules deny all direct client access.
 *
 * Supported credential sources (first match wins):
 *   1. FIREBASE_SERVICE_ACCOUNT_PATH  -> path to a service account JSON file
 *   2. GOOGLE_APPLICATION_CREDENTIALS -> same, standard Google variable
 *   3. FIREBASE_SERVICE_ACCOUNT       -> full service account JSON in one value
 *   4. FIREBASE_SERVICE_ACCOUNT_BASE64 -> base64 encoded service account JSON
 *   5. FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY
 *
 * For local development only, FIRESTORE_EMULATOR_HOST can be used without
 * credentials. In production it is rejected before any SDK initialization,
 * so a leaked emulator variable can never redirect the app away from the
 * real project.
 */

export const COLLECTIONS = {
  users: 'users',
  sessions: 'sessions',
  passwordResetTokens: 'password_reset_tokens',
  plans: 'membership_plans',
  trainers: 'trainers',
  members: 'members',
  payments: 'payments',
  workouts: 'workout_plans',
  diets: 'diet_plans',
  attendance: 'attendance',
  progress: 'fitness_progress',
  notifications: 'notifications',
  membershipHistory: 'membership_history',
  reminderLogs: 'membership_reminder_logs',
  fines: 'fines',
  attendanceExceptions: 'attendance_exceptions',
  steamSettings: 'steam_bath_settings',
  steamBlocks: 'steam_bath_blocks',
  steamAppointments: 'steam_bath_appointments',
  settings: 'application_settings',
  counters: 'counters',
  locks: 'locks',
} as const;

function readServiceAccount(): Record<string, unknown> | null {
  const filePath =
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH || process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (filePath) {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Firebase service account file not found: ${resolved}`);
    }
    return JSON.parse(fs.readFileSync(resolved, 'utf8')) as Record<string, unknown>;
  }

  const inlineJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (inlineJson) {
    return JSON.parse(inlineJson) as Record<string, unknown>;
  }

  const base64Json = process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
  if (base64Json) {
    return JSON.parse(Buffer.from(base64Json, 'base64').toString('utf8')) as Record<string, unknown>;
  }

  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY;
  if (projectId && clientEmail && privateKey) {
    return {
      project_id: projectId,
      client_email: clientEmail,
      private_key: privateKey.replace(/\\n/g, '\n'),
    };
  }

  return null;
}

let firestoreInstance: Firestore | null = null;

export function getDb(): Firestore {
  const isProduction = process.env.NODE_ENV === 'production';

  // Production safety guard: never allow the emulator, even if credentials
  // are also present. The Admin SDK would otherwise silently route writes to
  // 127.0.0.1:8088 when this variable leaks into a production environment.
  if (isProduction && process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error(
      'FIRESTORE_EMULATOR_HOST must not be set in production. Remove it from ' +
        'the production environment before starting the server.'
    );
  }

  if (firestoreInstance) return firestoreInstance;

  if (getApps().length > 0) {
    firestoreInstance = getFirestore();
    return firestoreInstance;
  }

  const serviceAccount = readServiceAccount();

  if (isProduction) {
    const envProjectId = process.env.FIREBASE_PROJECT_ID;
    const credentialProjectId = serviceAccount?.project_id;
    if (envProjectId && envProjectId !== PRODUCTION_PROJECT_ID) {
      throw new Error(
        `Production is locked to Firebase project "${PRODUCTION_PROJECT_ID}", ` +
          `but FIREBASE_PROJECT_ID is "${envProjectId}".`
      );
    }
    if (credentialProjectId && credentialProjectId !== PRODUCTION_PROJECT_ID) {
      throw new Error(
        `Production is locked to Firebase project "${PRODUCTION_PROJECT_ID}", ` +
          `but the service account belongs to "${String(credentialProjectId)}".`
      );
    }
  }

  const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;

  if (serviceAccount) {
    initializeApp({
      credential: cert(serviceAccount as Parameters<typeof cert>[0]),
      projectId:
        (serviceAccount.project_id as string | undefined) ||
        process.env.FIREBASE_PROJECT_ID ||
        undefined,
    });
  } else if (emulatorHost) {
    initializeApp({
      projectId: process.env.FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT || 'demo-ironpeak',
    });
  } else {
    throw new Error(
      'Firebase Admin credentials are missing. For production, set ' +
        'FIREBASE_SERVICE_ACCOUNT_PATH in .env.production (recommended), or provide ' +
        'FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY. ' +
        'For local development only, set FIRESTORE_EMULATOR_HOST in .env.development.'
    );
  }

  firestoreInstance = getFirestore();
  // Existing routes occasionally pass optional fields as undefined; drop those
  // instead of failing the write (Firestore rejects undefined by default).
  firestoreInstance.settings({ ignoreUndefinedProperties: true });
  return firestoreInstance;
}
