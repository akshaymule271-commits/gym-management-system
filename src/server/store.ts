import type { Transaction, WriteBatch } from 'firebase-admin/firestore';
import { COLLECTIONS, getDb } from './firebase.ts';

export type DbRow = Record<string, any>;

/**
 * SQLite's `datetime('now')` returns `YYYY-MM-DD HH:MM:SS` in UTC. Existing
 * code and UI formats rely on that shape, so keep it when writing timestamps.
 */
export function sqlNow(): string {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

export function utcDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function nowISO(): string {
  return new Date().toISOString();
}

/** Load every document in a collection, keeping the numeric `id` field. */
export async function loadRows<T = DbRow>(collection: string): Promise<T[]> {
  const snapshot = await getDb().collection(collection).get();
  return snapshot.docs.map((doc) => {
    const data = doc.data() as DbRow;
    const numericId = Number(data.id ?? doc.id);
    return { ...data, id: Number.isFinite(numericId) ? numericId : doc.id } as T;
  });
}

export async function getRow<T = DbRow>(
  collection: string,
  id: string | number
): Promise<T | null> {
  const doc = await getDb().collection(collection).doc(String(id)).get();
  if (!doc.exists) return null;
  const data = doc.data() as DbRow;
  const numericId = Number(data.id ?? doc.id);
  return { ...data, id: Number.isFinite(numericId) ? numericId : doc.id } as T;
}

export async function countRows(collection: string): Promise<number> {
  const snapshot = await getDb().collection(collection).count().get();
  return snapshot.data().count;
}

async function nextIdInTransaction(tx: Transaction, collection: string): Promise<number> {
  const db = getDb();
  const counterRef = db.collection('counters').doc(collection);
  const counter = await tx.get(counterRef);

  let next: number;
  if (counter.exists) {
    next = Number(counter.get('seq') || 0) + 1;
  } else {
    const lastSnap = await tx.get(db.collection(collection).orderBy('id', 'desc').limit(1));
    next = lastSnap.empty ? 1 : Number(lastSnap.docs[0].get('id') || 0) + 1;
  }

  tx.set(counterRef, { seq: next }, { merge: true });
  return next;
}

export async function nextId(collection: string): Promise<number> {
  return getDb().runTransaction((tx) => nextIdInTransaction(tx, collection));
}

/**
 * Insert a row and allocate its numeric ID in one transaction so concurrent
 * inserts cannot produce duplicate IDs.
 */
export async function insertRow<T extends DbRow>(
  collection: string,
  data: T
): Promise<number> {
  const db = getDb();
  return db.runTransaction(async (tx) => {
    const id = await nextIdInTransaction(tx, collection);
    const row: DbRow = { ...data, id };
    if (row.created_at === undefined) row.created_at = sqlNow();
    tx.set(db.collection(collection).doc(String(id)), row);
    return id;
  });
}

/** Write a row with an explicit numeric ID (used by seeding and migration). */
export async function setRowWithId<T extends DbRow>(
  collection: string,
  id: number,
  data: T
): Promise<void> {
  await getDb()
    .collection(collection)
    .doc(String(id))
    .set({ ...data, id });
}

export async function updateRow(
  collection: string,
  id: string | number,
  data: DbRow
): Promise<void> {
  await getDb().collection(collection).doc(String(id)).update(data);
}

export async function deleteRow(collection: string, id: string | number): Promise<void> {
  await getDb().collection(collection).doc(String(id)).delete();
}

export async function deleteRows(collection: string, ids: Array<string | number>): Promise<void> {
  if (ids.length === 0) return;
  const db = getDb();
  for (let i = 0; i < ids.length; i += 400) {
    const batch = db.batch();
    for (const id of ids.slice(i, i + 400)) {
      batch.delete(db.collection(collection).doc(String(id)));
    }
    await batch.commit();
  }
}

export async function deleteWhere(
  collection: string,
  predicate: (row: DbRow) => boolean
): Promise<void> {
  const rows = await loadRows(collection);
  const ids = rows.filter(predicate).map((row) => row.id);
  await deleteRows(collection, ids);
}

export async function patchWhere(
  collection: string,
  predicate: (row: DbRow) => boolean,
  data: DbRow
): Promise<void> {
  const rows = await loadRows(collection);
  const matches = rows.filter(predicate);
  if (matches.length === 0) return;

  const db = getDb();
  for (let i = 0; i < matches.length; i += 400) {
    const batch: WriteBatch = db.batch();
    for (const row of matches.slice(i, i + 400)) {
      batch.update(db.collection(collection).doc(String(row.id)), data);
    }
    await batch.commit();
  }
}

/** Set a collection's numeric ID counter, e.g. after migrating rows. */
export async function setCounter(collection: string, seq: number): Promise<void> {
  await getDb().collection('counters').doc(collection).set({ seq }, { merge: true });
}

/**
 * Insert an attendance row only if the member has no check-in for that date.
 * A deterministic lock document makes this safe under concurrent requests.
 * Returns null when a duplicate already exists.
 */
export async function insertAttendanceOnce(
  data: DbRow
): Promise<DbRow | null> {
  const db = getDb();
  const lockId = `${data.member_id}_${data.date}`;

  return db.runTransaction(async (tx) => {
    const lockRef = db.collection('locks').doc(`attendance_${lockId}`);
    const lock = await tx.get(lockRef);
    if (lock.exists) return null;

    const id = await nextIdInTransaction(tx, 'attendance');
    const row: DbRow = { ...data, id, created_at: sqlNow() };
    tx.set(db.collection('attendance').doc(String(id)), row);
    tx.set(lockRef, { kind: 'attendance', member_id: data.member_id, date: data.date, row_id: id });
    return row;
  });
}

/**
 * Check out an open attendance row atomically. Concurrent scans can both read
 * the same open row, so the transaction re-checks `check_out_time` before it
 * writes. Returns null when another request already completed the checkout.
 */
export async function checkoutAttendanceOnce(
  attendanceId: string | number,
  data: DbRow
): Promise<DbRow | null> {
  const db = getDb();
  return db.runTransaction(async (tx) => {
    const ref = db.collection('attendance').doc(String(attendanceId));
    const doc = await tx.get(ref);
    if (!doc.exists || doc.get('check_out_time')) return null;
    tx.update(ref, data);
    const numericId = Number(doc.id);
    return { ...(doc.data() as DbRow), ...data, id: Number.isFinite(numericId) ? numericId : doc.id };
  });
}

/**
 * Atomically claim a one-time initialization task. Concurrent serverless cold
 * starts all call seedDatabaseIfEmpty(); without a shared lock, several
 * instances can each observe an empty collection and seed duplicate rows.
 */
export async function claimOnce(lockName: string): Promise<boolean> {
  const db = getDb();
  const ref = db.collection(COLLECTIONS.locks).doc(lockName);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) return false;
    tx.set(ref, { created_at: sqlNow() });
    return true;
  });
}

/** Add the lock document for an existing attendance row (migration helper). */
export async function setAttendanceLock(memberId: number, date: string, rowId: number): Promise<void> {
  await getDb()
    .collection('locks')
    .doc(`attendance_${memberId}_${date}`)
    .set({ kind: 'attendance', member_id: memberId, date, row_id: rowId }, { merge: true });
}
