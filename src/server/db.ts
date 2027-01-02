import crypto from 'node:crypto';
import { COLLECTIONS, getDb } from './firebase.ts';
import { formatCurrency } from '../lib/currency.ts';
import {
  claimOnce,
  countRows,
  deleteRow,
  deleteWhere,
  getRow,
  insertRow,
  loadRows,
  patchWhere,
  setAttendanceLock,
  setRowWithId,
  sqlNow,
  updateRow,
} from './store.ts';

export type DbRow = Record<string, any>;

/**
 * Firestore-backed data layer.
 *
 * The original SQLite persistence was replaced by this Firestore layer, while
 * keeping the existing API contracts and business rules. All access is
 * server-side through the Firebase Admin SDK. The additional collections from
 * the main branch (QR tokens, membership history, fines, attendance
 * exceptions, and steam-bath bookings) are represented as Firestore
 * collections here.
 */

const STEAM_SETTINGS_DEFAULTS = {
  id: 1,
  operating_days: '[1,2,3,4,5,6]',
  opens_at: '06:00',
  closes_at: '21:00',
  duration_minutes: 20,
  buffer_minutes: 10,
  capacity: 1,
  cancellation_cutoff_hours: 4,
  service_description:
    'Private steam bath sessions. Please arrive five minutes before your appointment.',
};

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function todayISO(): string {
  // Use the server's local calendar date. `toISOString()` is UTC and would
  // report the previous day for users east of UTC between midnight and 05:30.
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDaysISO(baseDateStr: string, days: number): string {
  const d = new Date(`${baseDateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function nowTimeHHMM(): string {
  const now = new Date();
  return now.toTimeString().slice(0, 5);
}

export async function purgeExpiredSessions(): Promise<void> {
  const now = new Date().toISOString();
  await deleteWhere(COLLECTIONS.sessions, (s) => String(s.expires_at) < now);
}

async function backfillMembershipHistory(): Promise<void> {
  const [members, history] = await Promise.all([
    loadRows(COLLECTIONS.members),
    loadRows(COLLECTIONS.membershipHistory),
  ]);
  const seen = new Set(history.map((h) => Number(h.member_id)));
  for (const m of members) {
    if (!m.plan_id || !m.membership_start_date || !m.membership_end_date) continue;
    if (seen.has(Number(m.id))) continue;
    await insertRow(COLLECTIONS.membershipHistory, {
      member_id: Number(m.id),
      plan_id: Number(m.plan_id),
      start_date: String(m.membership_start_date),
      end_date: String(m.membership_end_date),
      renewal_date: String(m.membership_start_date),
      payment_id: null,
      notes: '',
      created_at: sqlNow(),
    });
    seen.add(Number(m.id));
  }
}

export async function initSchema(): Promise<void> {
  // Firestore is schemaless; this hook seeds only the singleton configuration
  // document that the main branch created with `INSERT OR IGNORE` in SQLite,
  // and ports its QR-token and membership-history backfills. It never creates
  // demo accounts.
  const settings = await getRow(COLLECTIONS.steamSettings, 1);
  if (!settings) {
    await setRowWithId(COLLECTIONS.steamSettings, 1, {
      ...STEAM_SETTINGS_DEFAULTS,
      created_at: sqlNow(),
    });
  }

  await migrateLegacyCurrencyToINR();

  for (const member of await loadRows(COLLECTIONS.members)) {
    if (!member.qr_token) {
      await updateRow(COLLECTIONS.members, member.id, { qr_token: crypto.randomUUID() });
    }
  }

  await backfillMembershipHistory();
}

/**
 * Convert existing unmarked Firestore money values once. Each document is
 * transactionally marked as INR with its amount update, so overlapping
 * serverless cold starts and retries cannot multiply a value twice.
 */
async function migrateLegacyCurrencyToINR(): Promise<void> {
  const configuredRate = Number(process.env.USD_INR_EXCHANGE_RATE ?? '83');
  if (!Number.isFinite(configuredRate) || configuredRate <= 0) {
    throw new Error('USD_INR_EXCHANGE_RATE must be a positive number.');
  }

  const db = getDb();
  const settingRef = db.collection(COLLECTIONS.settings).doc('currency');
  const rate = await db.runTransaction(async (transaction) => {
    const setting = await transaction.get(settingRef);
    const savedRate = Number(setting.get('legacy_usd_inr_rate'));
    if (Number.isFinite(savedRate) && savedRate > 0) return savedRate;
    transaction.set(
      settingRef,
      { currency_code: 'USD', legacy_usd_inr_rate: configuredRate, migration_state: 'in_progress', updated_at: sqlNow() },
      { merge: true }
    );
    return configuredRate;
  });
  const moneyCollections = [
    [COLLECTIONS.plans, 'price'],
    [COLLECTIONS.trainers, 'salary'],
    [COLLECTIONS.payments, 'amount'],
    [COLLECTIONS.fines, 'amount'],
  ] as const;

  for (const [collection, field] of moneyCollections) {
    const rows = await db.collection(collection).get();
    for (const row of rows.docs) {
      await db.runTransaction(async (transaction) => {
        const current = await transaction.get(row.ref);
        if (!current.exists || current.get('currency_code') === 'INR') return;
        const legacyAmount = Number(current.get(field));
        if (!Number.isFinite(legacyAmount)) {
          throw new Error(`Cannot convert ${collection}/${row.id}: invalid ${field}.`);
        }
        transaction.update(row.ref, {
          [field]: Math.round((legacyAmount * rate + Number.EPSILON) * 100) / 100,
          currency_code: 'INR',
          currency_conversion_rate: rate,
        });
      });
    }
  }

  const notifications = await db.collection(COLLECTIONS.notifications).get();
  for (const row of notifications.docs) {
    await db.runTransaction(async (transaction) => {
      const current = await transaction.get(row.ref);
      if (!current.exists || current.get('currency_code') === 'INR') return;
      const oldMessage = String(current.get('message') ?? '');
      if (!/\$\s?[\d,]+(?:\.\d{1,2})?/.test(oldMessage)) return;
      const message = oldMessage.replace(/\$\s?([\d,]+(?:\.\d{1,2})?)/g, (_match, amount: string) => {
        return formatCurrency(Number(amount.replaceAll(',', '')) * rate);
      });
      transaction.update(row.ref, { message, currency_code: 'INR', currency_conversion_rate: rate });
    });
  }

  await settingRef.set({ currency_code: 'INR', legacy_usd_inr_rate: rate, updated_at: sqlNow() }, { merge: true });
}

function daysBetween(fromDate: string, toDate: string): number {
  const from = new Date(`${fromDate}T00:00:00Z`).getTime();
  const to = new Date(`${toDate}T00:00:00Z`).getTime();
  return Math.round((to - from) / 86_400_000);
}

export async function syncMembershipStatusesAndNotify(): Promise<void> {
  const today = todayISO();

  const [members, plans, notifications, reminderLogs, users] = await Promise.all([
    loadRows(COLLECTIONS.members),
    loadRows(COLLECTIONS.plans),
    loadRows(COLLECTIONS.notifications),
    loadRows(COLLECTIONS.reminderLogs),
    loadRows(COLLECTIONS.users),
  ]);

  const planNameById = new Map(plans.map((p) => [Number(p.id), String(p.name)]));
  const adminIds = users
    .filter((u) => u.role === 'admin' && Number(u.is_active) === 1)
    .map((u) => Number(u.id));

  // Mark Active memberships whose end_date < today as Expired, and notify once.
  const expiredMembers = members.filter(
    (m) =>
      m.membership_status === 'Active' &&
      m.membership_end_date &&
      String(m.membership_end_date) < today
  );

  for (const m of expiredMembers) {
    await patchWhere(COLLECTIONS.members, (row) => Number(row.id) === Number(m.id), {
      membership_status: 'Expired',
    });
    const message = `Your gym membership expired on ${m.membership_end_date}. Please renew to continue access.`;
    const exists = notifications.some(
      (n) => Number(n.user_id) === Number(m.user_id) && String(n.message) === message
    );
    if (!exists) {
      await insertRow(COLLECTIONS.notifications, {
        user_id: Number(m.user_id),
        title: 'Membership Expired',
        message,
        category: 'membership',
        is_read: 0,
        created_at: sqlNow(),
      });
      notifications.push({ user_id: Number(m.user_id), message });
    }
  }

  // Exact 7/3/1/0-day reminders with a one-per-milestone log, matching main.
  for (const m of members) {
    if (m.membership_status !== 'Active' || !m.membership_end_date) continue;
    const endDate = String(m.membership_end_date);
    const daysLeft = daysBetween(today, endDate);
    if (![7, 3, 1, 0].includes(daysLeft)) continue;

    const alreadyLogged = reminderLogs.some(
      (log) =>
        Number(log.member_id) === Number(m.id) &&
        String(log.membership_end_date) === endDate &&
        Number(log.days_before) === daysLeft
    );
    if (alreadyLogged) continue;

    const label = daysLeft === 0 ? 'today' : `in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`;
    const title = daysLeft === 0 ? 'Membership Expires Today' : `Membership Expires in ${daysLeft} Days`;
    const fullName = String(
      users.find((u) => Number(u.id) === Number(m.user_id))?.full_name || 'Member'
    );
    const planName = m.plan_id ? planNameById.get(Number(m.plan_id)) : null;
    const message = `Your ${planName ?? 'gym'} membership expires ${label} (${endDate}). Please renew to avoid an interruption.`;

    await insertRow(COLLECTIONS.reminderLogs, {
      member_id: Number(m.id),
      membership_end_date: endDate,
      days_before: daysLeft,
      created_at: sqlNow(),
    });
    reminderLogs.push({ member_id: Number(m.id), membership_end_date: endDate, days_before: daysLeft });

    await insertRow(COLLECTIONS.notifications, {
      user_id: Number(m.user_id),
      title,
      message,
      category: 'membership',
      is_read: 0,
      created_at: sqlNow(),
    });
    for (const adminId of adminIds) {
      await insertRow(COLLECTIONS.notifications, {
        user_id: adminId,
        title: `${title}: ${planName ?? 'Membership'}`,
        message: `${fullName} (${String(m.member_code ?? '')}) expires ${label} on ${endDate}.`,
        category: 'membership',
        is_read: 0,
        created_at: sqlNow(),
      });
    }
    notifications.push({ user_id: Number(m.user_id), title, message });
  }
}

export async function createNotification(
  userId: number,
  title: string,
  message: string,
  category: 'membership' | 'payment' | 'workout' | 'diet' | 'general'
): Promise<void> {
  await insertRow(COLLECTIONS.notifications, {
    user_id: userId,
    title,
    message,
    category,
    is_read: 0,
    created_at: sqlNow(),
  });
}

async function seedDemoData(): Promise<void> {
  const existingUsers = await countRows(COLLECTIONS.users);
  if (existingUsers > 0) return;

  const today = todayISO();

  const createUser = async (data: DbRow): Promise<number> =>
    insertRow(COLLECTIONS.users, { is_active: 1, avatar_url: '', phone: '', created_at: sqlNow(), ...data });

  // Admin
  const adminUserId = await createUser({
    email: 'admin@ironpeak.gym',
    username: 'admin',
    password_hash: hashPassword('Admin@123'),
    role: 'admin',
    full_name: 'Daniel Mercer',
    phone: '555-0100',
    avatar_url: '/src/assets/images/avatar_admin_director_1795926727704.jpg',
  });

  // Trainers
  const trainer1UserId = await createUser({
    email: 'trainer@ironpeak.gym',
    username: 'elena.jenkins',
    password_hash: hashPassword('Trainer@123'),
    role: 'trainer',
    full_name: 'Elena Jenkins',
    phone: '555-0112',
    avatar_url: '/src/assets/images/avatar_head_trainer_1795926727410.jpg',
  });
  const trainer2UserId = await createUser({
    email: 'marcus.vance@ironpeak.gym',
    username: 'marcus.vance',
    password_hash: hashPassword('Trainer@123'),
    role: 'trainer',
    full_name: 'Marcus Vance',
    phone: '555-0118',
    avatar_url: '',
  });
  const trainer3UserId = await createUser({
    email: 'priya.nair@ironpeak.gym',
    username: 'priya.nair',
    password_hash: hashPassword('Trainer@123'),
    role: 'trainer',
    full_name: 'Priya Nair',
    phone: '555-0124',
    avatar_url: '',
  });

  const t1 = await insertRow(COLLECTIONS.trainers, {
    user_id: trainer1UserId,
    specialization: 'Strength & Conditioning',
    experience_years: 8,
    salary: 62000,
    currency_code: 'INR',
    bio: 'NSCA certified coach focused on barbell mechanics, Olympic lifts, and athletic power.',
    created_at: sqlNow(),
  });
  const t2 = await insertRow(COLLECTIONS.trainers, {
    user_id: trainer2UserId,
    specialization: 'Hypertrophy & Sports Nutrition',
    experience_years: 6,
    salary: 54000,
    currency_code: 'INR',
    bio: 'Specialist in structured body recomposition, progressive overload, and macro planning.',
    created_at: sqlNow(),
  });
  const t3 = await insertRow(COLLECTIONS.trainers, {
    user_id: trainer3UserId,
    specialization: 'Mobility & Functional Conditioning',
    experience_years: 5,
    salary: 49000,
    currency_code: 'INR',
    bio: 'Focused on endurance conditioning, core stability, and injury-preventive mobility.',
    created_at: sqlNow(),
  });

  // Membership Plans
  const pMonthly = await insertRow(COLLECTIONS.plans, {
    name: 'Monthly',
    duration_days: 30,
    price: 4897,
    currency_code: 'INR',
    benefits: 'Full gym floor access, Locker room & showers, 1 baseline fitness assessment',
    description: '',
    is_active: 1,
    created_at: sqlNow(),
  });
  const pQuarterly = await insertRow(COLLECTIONS.plans, {
    name: 'Quarterly',
    duration_days: 90,
    price: 13197,
    currency_code: 'INR',
    benefits: 'Full gym floor access, 2 trainer check-ins, Custom workout split, Body composition tracking',
    description: '',
    is_active: 1,
    created_at: sqlNow(),
  });
  const pHalfYearly = await insertRow(COLLECTIONS.plans, {
    name: 'Half-Yearly',
    duration_days: 180,
    price: 23987,
    currency_code: 'INR',
    benefits: 'Unlimited floor & turf access, Bi-weekly trainer coaching, Custom workout & diet plans, Priority booking',
    description: '',
    is_active: 1,
    created_at: sqlNow(),
  });
  const pYearly = await insertRow(COLLECTIONS.plans, {
    name: 'Yearly',
    duration_days: 365,
    price: 41417,
    currency_code: 'INR',
    benefits: 'All-access pass, Dedicated personal trainer, Weekly nutrition & progress reviews, Guest passes (2/month)',
    description: '',
    is_active: 1,
    created_at: sqlNow(),
  });

  const sampleMembers = [
    { email: 'member@ironpeak.gym', username: 'sophia.chen', name: 'Sophia Chen', phone: '555-0201', avatar: '/src/assets/images/avatar_gym_member_1795926727987.jpg', code: 'MEM-1001', age: 27, gender: 'Female', address: '412 Oakridge Ave, Apt 4B', joining: addDaysISO(today, -120), trainerId: t1, planId: pYearly, start: addDaysISO(today, -120), end: addDaysISO(today, 245), status: 'Active' },
    { email: 'liam.okafor@ironpeak.gym', username: 'liam.okafor', name: 'Liam Okafor', phone: '555-0202', avatar: '', code: 'MEM-1002', age: 31, gender: 'Male', address: '89 Harbor St, Suite 12', joining: addDaysISO(today, -86), trainerId: t1, planId: pQuarterly, start: addDaysISO(today, -86), end: addDaysISO(today, 4), status: 'Active' },
    { email: 'noah.patel@ironpeak.gym', username: 'noah.patel', name: 'Noah Patel', phone: '555-0203', avatar: '', code: 'MEM-1003', age: 24, gender: 'Male', address: '720 Pineview Ln', joining: addDaysISO(today, -45), trainerId: t2, planId: pHalfYearly, start: addDaysISO(today, -45), end: addDaysISO(today, 135), status: 'Active' },
    { email: 'maya.lin@ironpeak.gym', username: 'maya.lin', name: 'Maya Lin', phone: '555-0204', avatar: '', code: 'MEM-1004', age: 29, gender: 'Female', address: '15 Cedar Court', joining: addDaysISO(today, -40), trainerId: t1, planId: pMonthly, start: addDaysISO(today, -40), end: addDaysISO(today, -10), status: 'Expired' },
    { email: 'ethan.brooks@ironpeak.gym', username: 'ethan.brooks', name: 'Ethan Brooks', phone: '555-0205', avatar: '', code: 'MEM-1005', age: 35, gender: 'Male', address: '301 Maple Boulevard', joining: addDaysISO(today, -2), trainerId: t3, planId: pQuarterly, start: null, end: null, status: 'Pending' },
    { email: 'chloe.santos@ironpeak.gym', username: 'chloe.santos', name: 'Chloe Santos', phone: '555-0206', avatar: '', code: 'MEM-1006', age: 26, gender: 'Female', address: '98 Elm Street', joining: addDaysISO(today, -25), trainerId: t2, planId: pMonthly, start: addDaysISO(today, -25), end: addDaysISO(today, 5), status: 'Active' },
  ];

  const memberIds: number[] = [];
  const memberUserIds: number[] = [];
  const memberPlanIds: Array<number | null> = [];
  const memberStartDates: Array<string | null> = [];
  const memberEndDates: Array<string | null> = [];

  for (const m of sampleMembers) {
    const uid = await createUser({
      email: m.email,
      username: m.username,
      password_hash: hashPassword('Member@123'),
      role: 'member',
      full_name: m.name,
      phone: m.phone,
      avatar_url: m.avatar,
    });
    const mid = await insertRow(COLLECTIONS.members, {
      user_id: uid,
      member_code: m.code,
      age: m.age,
      gender: m.gender,
      address: m.address,
      joining_date: m.joining,
      trainer_id: m.trainerId,
      plan_id: m.planId,
      membership_start_date: m.start,
      membership_end_date: m.end,
      membership_status: m.status,
      qr_token: crypto.randomUUID(),
      created_at: sqlNow(),
    });
    memberUserIds.push(uid);
    memberIds.push(mid);
    memberPlanIds.push(m.planId);
    memberStartDates.push(m.start);
    memberEndDates.push(m.end);
  }

  // Membership history, matching the main branch's backfill on init.
  for (let i = 0; i < memberIds.length; i += 1) {
    if (memberPlanIds[i] && memberStartDates[i] && memberEndDates[i]) {
      await insertRow(COLLECTIONS.membershipHistory, {
        member_id: memberIds[i],
        plan_id: memberPlanIds[i],
        start_date: memberStartDates[i],
        end_date: memberEndDates[i],
        renewal_date: memberStartDates[i],
        notes: '',
        created_at: sqlNow(),
      });
    }
  }

  // Payments
  const mkPayment = (d: DbRow) => insertRow(COLLECTIONS.payments, { created_at: sqlNow(), currency_code: 'INR', ...d });
  await mkPayment({ member_id: memberIds[0], plan_id: pYearly, amount: 41417, payment_date: addDaysISO(today, -120), payment_method: 'Card', transaction_id: 'TXN-984120', status: 'Completed', confirmed_by: adminUserId, confirmed_at: addDaysISO(today, -120) + 'T09:15:00Z', receipt_number: 'RCP-2026-0001', notes: 'Annual upfront payment' });
  await mkPayment({ member_id: memberIds[1], plan_id: pQuarterly, amount: 13197, payment_date: addDaysISO(today, -86), payment_method: 'UPI', transaction_id: 'UPI-442190', status: 'Completed', confirmed_by: adminUserId, confirmed_at: addDaysISO(today, -86) + 'T11:20:00Z', receipt_number: 'RCP-2026-0002', notes: 'Quarterly renewal' });
  await mkPayment({ member_id: memberIds[2], plan_id: pHalfYearly, amount: 23987, payment_date: addDaysISO(today, -45), payment_method: 'Card', transaction_id: 'TXN-991043', status: 'Completed', confirmed_by: adminUserId, confirmed_at: addDaysISO(today, -45) + 'T16:40:00Z', receipt_number: 'RCP-2026-0003', notes: 'Half-yearly enrollment' });
  await mkPayment({ member_id: memberIds[3], plan_id: pMonthly, amount: 4897, payment_date: addDaysISO(today, -40), payment_method: 'Cash', transaction_id: 'CASH-0018', status: 'Completed', confirmed_by: adminUserId, confirmed_at: addDaysISO(today, -40) + 'T10:05:00Z', receipt_number: 'RCP-2026-0004', notes: 'Initial monthly fee' });
  await mkPayment({ member_id: memberIds[4], plan_id: pQuarterly, amount: 13197, payment_date: addDaysISO(today, -1), payment_method: 'UPI', transaction_id: 'UPI-882104', status: 'Pending', confirmed_by: null, confirmed_at: null, receipt_number: 'RCP-2026-0005', notes: 'Awaiting UPI settlement verification' });
  await mkPayment({ member_id: memberIds[5], plan_id: pMonthly, amount: 4897, payment_date: addDaysISO(today, -25), payment_method: 'Card', transaction_id: 'TXN-998812', status: 'Completed', confirmed_by: adminUserId, confirmed_at: addDaysISO(today, -25) + 'T14:10:00Z', receipt_number: 'RCP-2026-0006', notes: 'Monthly card payment' });

  const mkWorkout = (d: DbRow) => insertRow(COLLECTIONS.workouts, { is_completed: 0, completed_at: null, created_at: sqlNow(), updated_at: sqlNow(), ...d });
  await mkWorkout({ member_id: memberIds[0], trainer_id: t1, title: 'Lower Body Strength Foundation', goal: 'Build posterior chain strength', exercise_name: 'Barbell Back Squat', sets: 4, repetitions: '6-8', duration_minutes: 25, rest_seconds: 120, schedule_day: 'Monday', is_completed: 1, completed_at: addDaysISO(today, -2) + 'T08:30:00Z' });
  await mkWorkout({ member_id: memberIds[0], trainer_id: t1, title: 'Lower Body Strength Foundation', goal: 'Build posterior chain strength', exercise_name: 'Romanian Deadlift', sets: 3, repetitions: '8-10', duration_minutes: 20, rest_seconds: 90, schedule_day: 'Monday', is_completed: 1, completed_at: addDaysISO(today, -2) + 'T08:50:00Z' });
  await mkWorkout({ member_id: memberIds[0], trainer_id: t1, title: 'Upper Body Push & Pull', goal: 'Upper body muscular endurance', exercise_name: 'Incline Dumbbell Press', sets: 4, repetitions: '10-12', duration_minutes: 20, rest_seconds: 75, schedule_day: 'Wednesday' });
  await mkWorkout({ member_id: memberIds[0], trainer_id: t1, title: 'Upper Body Push & Pull', goal: 'Upper body muscular endurance', exercise_name: 'Weighted Pull-Ups / Lat Pulldown', sets: 4, repetitions: '8-10', duration_minutes: 20, rest_seconds: 90, schedule_day: 'Wednesday' });
  await mkWorkout({ member_id: memberIds[1], trainer_id: t1, title: 'Athletic Power Split', goal: 'Explosive strength & conditioning', exercise_name: 'Trap Bar Deadlift', sets: 5, repetitions: '5', duration_minutes: 30, rest_seconds: 120, schedule_day: 'Tuesday', is_completed: 1, completed_at: addDaysISO(today, -1) + 'T18:10:00Z' });
  await mkWorkout({ member_id: memberIds[1], trainer_id: t1, title: 'Athletic Power Split', goal: 'Explosive strength & conditioning', exercise_name: 'Overhead Barbell Press', sets: 4, repetitions: '6-8', duration_minutes: 20, rest_seconds: 90, schedule_day: 'Thursday' });
  await mkWorkout({ member_id: memberIds[2], trainer_id: t2, title: 'Hypertrophy Upper/Lower', goal: 'Lean muscle gain', exercise_name: 'Flat Barbell Bench Press', sets: 4, repetitions: '8-10', duration_minutes: 25, rest_seconds: 90, schedule_day: 'Monday' });

  const mkDiet = (d: DbRow) => insertRow(COLLECTIONS.diets, { notes: '', created_at: sqlNow(), updated_at: sqlNow(), ...d });
  await mkDiet({ member_id: memberIds[0], trainer_id: t1, meal_category: 'Breakfast', meal_name: 'High-Protein Oats & Berries', food_items: 'Rolled oats, whey isolate, blueberries, chia seeds', quantity: '1 bowl (320g)', calories: 460, protein_grams: 36, notes: 'Consume 60-90 mins before morning lift' });
  await mkDiet({ member_id: memberIds[0], trainer_id: t1, meal_category: 'Lunch', meal_name: 'Grilled Chicken Quinoa Bowl', food_items: 'Chicken breast, quinoa, roasted broccoli, olive oil', quantity: '420g plate', calories: 590, protein_grams: 48, notes: 'Add sea salt for electrolyte balance' });
  await mkDiet({ member_id: memberIds[0], trainer_id: t1, meal_category: 'Snacks', meal_name: 'Greek Yogurt & Almonds', food_items: 'Plain 2% Greek yogurt, raw almonds', quantity: '200g + 20g nuts', calories: 290, protein_grams: 22, notes: 'Afternoon recovery snack' });
  await mkDiet({ member_id: memberIds[0], trainer_id: t1, meal_category: 'Dinner', meal_name: 'Wild Salmon & Sweet Potato', food_items: 'Baked salmon fillet, sweet potato mash, asparagus', quantity: '380g plate', calories: 560, protein_grams: 42, notes: 'Light dinner at least 2 hours before sleep' });
  await mkDiet({ member_id: memberIds[1], trainer_id: t1, meal_category: 'Breakfast', meal_name: 'Egg White & Avocado Toast', food_items: '4 eggs (2 whole, 2 whites), sourdough, avocado', quantity: '2 slices + eggs', calories: 510, protein_grams: 34, notes: 'High-satiety morning meal' });
  await mkDiet({ member_id: memberIds[1], trainer_id: t1, meal_category: 'Lunch', meal_name: 'Lean Beef Stir-Fry', food_items: 'Sirloin strips, jasmine rice, bell peppers', quantity: '450g bowl', calories: 670, protein_grams: 52, notes: 'Post-training glycogen replenishment' });

  // Attendance history
  const recentOffsets = [-9, -7, -6, -4, -3, -1];
  for (const offset of recentOffsets) {
    const date = addDaysISO(today, offset);
    await insertRow(COLLECTIONS.attendance, { member_id: memberIds[0], date, check_in_time: '07:15', check_out_time: '08:30', check_out_date: date, notes: 'Morning strength session', created_at: sqlNow() });
    if (offset % 2 !== 0) {
      await insertRow(COLLECTIONS.attendance, { member_id: memberIds[1], date, check_in_time: '17:45', check_out_time: '19:00', check_out_date: date, notes: 'Evening conditioning', created_at: sqlNow() });
    }
    if (offset > -7) {
      await insertRow(COLLECTIONS.attendance, { member_id: memberIds[2], date, check_in_time: '18:10', check_out_time: '19:20', check_out_date: date, notes: 'Hypertrophy split', created_at: sqlNow() });
    }
  }
  await insertRow(COLLECTIONS.attendance, { member_id: memberIds[1], date: today, check_in_time: '06:50', check_out_time: '08:05', check_out_date: today, notes: 'Early barbell session', created_at: sqlNow() });
  await insertRow(COLLECTIONS.attendance, { member_id: memberIds[2], date: today, check_in_time: '08:15', check_out_time: null, check_out_date: null, notes: 'Currently checked in', created_at: sqlNow() });

  // Create the duplicate-prevention locks used by /api/attendance/check-in.
  for (const row of await loadRows(COLLECTIONS.attendance)) {
    await setAttendanceLock(Number(row.member_id), String(row.date), Number(row.id));
  }

  // Progress
  const mkProgress = (memberId: number, h: any) => {
    const bmi = Number((h.weight / Math.pow(h.height / 100, 2)).toFixed(1));
    return insertRow(COLLECTIONS.progress, { member_id: memberId, recorded_date: addDaysISO(today, h.offset), weight_kg: h.weight, height_cm: h.height, bmi, body_fat_pct: h.bf, chest_cm: h.chest, waist_cm: h.waist, arm_cm: h.arm, notes: h.note, created_at: sqlNow() });
  };
  for (const h of [
    { offset: -115, weight: 67.4, height: 166, bf: 24.5, chest: 90, waist: 75, arm: 28.5, note: 'Initial onboarding assessment' },
    { offset: -85, weight: 65.8, height: 166, bf: 23.2, chest: 89.5, waist: 73, arm: 28.8, note: 'Month 1 strength block' },
    { offset: -55, weight: 64.1, height: 166, bf: 21.8, chest: 89.5, waist: 71.5, arm: 29.1, note: 'Consistent calorie & protein target' },
    { offset: -25, weight: 62.9, height: 166, bf: 20.6, chest: 89, waist: 70, arm: 29.4, note: 'Improved squat 1RM by 12kg' },
    { offset: -3, weight: 62.2, height: 166, bf: 19.9, chest: 89, waist: 69.2, arm: 29.6, note: 'Current baseline check' },
  ]) await mkProgress(memberIds[0], h);
  for (const h of [
    { offset: -80, weight: 88.5, height: 181, bf: 20.4, chest: 104, waist: 88, arm: 36, note: 'Baseline intake' },
    { offset: -40, weight: 86.2, height: 181, bf: 18.6, chest: 105, waist: 85, arm: 36.5, note: 'Mid-quarter check-in' },
    { offset: -5, weight: 84.9, height: 181, bf: 17.5, chest: 105.5, waist: 83.5, arm: 37, note: 'Strength & conditioning progress' },
  ]) await mkProgress(memberIds[1], h);

  await insertRow(COLLECTIONS.notifications, { user_id: memberUserIds[0], title: 'Payment Confirmed', message: `Your payment of ${formatCurrency(41417)} (Receipt RCP-2026-0001) for Yearly plan is confirmed.`, category: 'payment', is_read: 1, currency_code: 'INR', created_at: sqlNow() });
  await insertRow(COLLECTIONS.notifications, { user_id: memberUserIds[0], title: 'New Workout Plan Assigned', message: 'Coach Elena Jenkins assigned "Upper Body Push & Pull" to your weekly schedule.', category: 'workout', is_read: 0, created_at: sqlNow() });
  await insertRow(COLLECTIONS.notifications, { user_id: memberUserIds[0], title: 'Diet Plan Updated', message: 'Coach Elena Jenkins updated your Breakfast, Lunch, Snacks, and Dinner targets.', category: 'diet', is_read: 0, created_at: sqlNow() });
  await insertRow(COLLECTIONS.notifications, { user_id: memberUserIds[4], title: 'Payment Pending Verification', message: `Your UPI payment of ${formatCurrency(13197)} (UPI-882104) is awaiting admin confirmation.`, category: 'payment', is_read: 0, currency_code: 'INR', created_at: sqlNow() });

  await syncMembershipStatusesAndNotify();
}

/**
 * Seed demo data at most once across concurrent serverless cold starts.
 * The lock is released if seeding fails so a later request can retry.
 */
export async function seedDatabaseIfEmpty(): Promise<void> {
  if (!(await claimOnce('demo_seed'))) return;
  try {
    await seedDemoData();
  } catch (err) {
    await deleteRow(COLLECTIONS.locks, 'demo_seed').catch(() => undefined);
    throw err;
  }
}

// Helpers used by server routes (moved from server.ts so they are async/Firestore-backed).
export function memberCodeForId(memberId: number): string {
  return `MEM-${1000 + memberId}`;
}

export function generateReceiptNumber(): string {
  const yr = new Date().getFullYear();
  const suffix = crypto.randomInt(1000, 9999);
  const stamp = Date.now().toString().slice(-4);
  return `RCP-${yr}-${stamp}${suffix}`;
}
