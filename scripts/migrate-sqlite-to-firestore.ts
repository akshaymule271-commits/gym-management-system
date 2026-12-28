/**
 * One-time migration: local SQLite -> Cloud Firestore (existing production project).
 *
 * Usage:
 *   npm run migrate:firestore:plan   # show planned writes; performs no writes
 *   npm run migrate:firestore        # perform the migration
 *
 * Safety rules:
 * - Sessions and password_reset_tokens are intentionally NOT migrated.
 * - Refuses to run if ANY target collection already contains a document.
 * - There is no --force option; existing Firestore data is never overwritten.
 * - Numeric IDs and relationships are preserved. Counters and attendance
 *   uniqueness locks are rebuilt from the migrated rows.
 *
 * Credentials are the same as the server. `npm run migrate:firestore*` sets
 * NODE_ENV=production, so it loads .env.production (never the emulator file).
 */
import '../src/server/env.ts';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { COLLECTIONS, getDb } from '../src/server/firebase.ts';

const planOnly = process.argv.includes('--plan');

const TABLES: Array<{ table: string; collection: string }> = [
  { table: 'users', collection: COLLECTIONS.users },
  { table: 'membership_plans', collection: COLLECTIONS.plans },
  { table: 'trainers', collection: COLLECTIONS.trainers },
  { table: 'members', collection: COLLECTIONS.members },
  { table: 'payments', collection: COLLECTIONS.payments },
  { table: 'workout_plans', collection: COLLECTIONS.workouts },
  { table: 'diet_plans', collection: COLLECTIONS.diets },
  { table: 'attendance', collection: COLLECTIONS.attendance },
  { table: 'fitness_progress', collection: COLLECTIONS.progress },
  { table: 'notifications', collection: COLLECTIONS.notifications },
];

const SKIPPED_TABLES = ['sessions', 'password_reset_tokens'] as const;
const GENERATED_COLLECTIONS = [COLLECTIONS.counters, COLLECTIONS.locks];

async function main() {
  const dbPath = process.env.DB_PATH
    ? path.resolve(process.env.DB_PATH)
    : path.resolve(process.cwd(), 'data', 'ironpeak_gym.db');

  if (!fs.existsSync(dbPath)) {
    throw new Error(
      `SQLite database not found at ${dbPath}. Set DB_PATH if it lives somewhere else.`
    );
  }

  const firestore = getDb();
  const projectId = process.env.FIREBASE_PROJECT_ID || '(from service account)';

  // Read-only safety check: never write into a non-empty target collection.
  const targetCollections = [
    ...TABLES.map((entry) => entry.collection),
    ...GENERATED_COLLECTIONS,
  ];
  for (const collection of targetCollections) {
    const existing = await firestore.collection(collection).limit(1).get();
    if (!existing.empty) {
      throw new Error(
        `Firestore collection "${collection}" already has documents. ` +
          'Migration refuses to overwrite existing data.'
      );
    }
  }

  const sqlite = new DatabaseSync(dbPath, { readOnly: true });

  try {
    const rowsByTable = TABLES.map(({ table, collection }) => {
      const rows = sqlite.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
      const maxId = rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0);
      return { table, collection, rows, maxId };
    });

    const skipped = SKIPPED_TABLES.map((table) => ({
      table,
      count: (sqlite.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c,
    }));

    const attendanceRows = sqlite
      .prepare('SELECT id, member_id, date FROM attendance')
      .all() as Array<Record<string, unknown>>;

    console.log(`${planOnly ? 'Plan' : 'Migrating'} ${dbPath} -> Firestore project "${projectId}"`);
    for (const { table, rows, collection, maxId } of rowsByTable) {
      console.log(
        `  ${table.padEnd(22)} ${String(rows.length).padStart(5)} rows -> ${collection.padEnd(20)} next id ${maxId + 1}`
      );
    }
    for (const { table, count } of skipped) {
      console.log(`  ${table.padEnd(22)} ${String(count).padStart(5)} rows -> SKIPPED (transient)`);
    }
    console.log(`  ${'counters'.padEnd(22)} ${String(TABLES.length).padStart(5)} docs -> ${COLLECTIONS.counters}`);
    console.log(
      `  ${'attendance locks'.padEnd(22)} ${String(attendanceRows.length).padStart(5)} docs -> ${COLLECTIONS.locks}`
    );

    if (planOnly) {
      console.log('Plan only: no writes were performed.');
      return;
    }

    for (const { rows, collection, maxId } of rowsByTable) {
      for (let i = 0; i < rows.length; i += 400) {
        const batch = firestore.batch();
        for (const raw of rows.slice(i, i + 400)) {
          const id = Number(raw.id);
          const data: Record<string, unknown> = { ...raw, id };
          batch.set(firestore.collection(collection).doc(String(id)), data);
        }
        await batch.commit();
      }

      await firestore
        .collection(COLLECTIONS.counters)
        .doc(collection)
        .set({ seq: maxId }, { merge: true });
    }

    let lockBatch = firestore.batch();
    let pending = 0;
    for (const row of attendanceRows) {
      lockBatch.set(
        firestore.collection(COLLECTIONS.locks).doc(`attendance_${row.member_id}_${row.date}`),
        {
          kind: 'attendance',
          member_id: Number(row.member_id),
          date: String(row.date),
          row_id: Number(row.id),
        },
        { merge: true }
      );
      pending += 1;
      if (pending === 400) {
        await lockBatch.commit();
        lockBatch = firestore.batch();
        pending = 0;
      }
    }
    if (pending > 0) await lockBatch.commit();

    console.log('Migration complete.');
  } finally {
    sqlite.close();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
