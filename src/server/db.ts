import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(DATA_DIR, 'ironpeak_gym.db');
const DB_DIR = path.dirname(DB_PATH);
if (!fs.existsSync(DB_DIR)) {
  fs.mkdirSync(DB_DIR, { recursive: true });
}
export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

/** Convert a legacy USD database exactly once, before it is exposed by the API. */
function migrateLegacyCurrency(): void {
  db.exec(`CREATE TABLE IF NOT EXISTS application_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  const current = db.prepare(`SELECT value FROM application_settings WHERE key = 'currency'`).get() as { value: string } | undefined;
  if (current?.value === 'INR') return;

  const configuredRate = Number(process.env.USD_INR_EXCHANGE_RATE ?? '83');
  if (!Number.isFinite(configuredRate) || configuredRate <= 0) {
    throw new Error('USD_INR_EXCHANGE_RATE must be a positive number.');
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    // Only existing records are converted. New installs seed INR values below.
    for (const table of ['membership_plans', 'trainers', 'payments', 'fines']) {
      db.prepare(`UPDATE ${table} SET ${table === 'membership_plans' ? 'price' : table === 'trainers' ? 'salary' : 'amount'} = ROUND(${table === 'membership_plans' ? 'price' : table === 'trainers' ? 'salary' : 'amount'} * ?, 2)`).run(configuredRate);
    }
    const notificationRows = db.prepare(`SELECT id, message FROM notifications WHERE message LIKE '%$%'`).all() as Array<{ id: number; message: string }>;
    const updateNotification = db.prepare(`UPDATE notifications SET message = ? WHERE id = ?`);
    const notificationFormatter = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    for (const notification of notificationRows) {
      const message = notification.message.replace(/\$\s?([\d,]+(?:\.\d{1,2})?)/g, (_match, rawAmount: string) => {
        const usdAmount = Number(rawAmount.replaceAll(',', ''));
        return `₹${notificationFormatter.format(usdAmount * configuredRate)}`;
      });
      updateNotification.run(message, notification.id);
    }
    db.prepare(`INSERT INTO application_settings (key, value) VALUES ('currency', 'INR') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
    db.prepare(`INSERT INTO application_settings (key, value) VALUES ('legacy_usd_inr_rate', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(String(configuredRate));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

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

export function purgeExpiredSessions(): void {
  db.prepare(`DELETE FROM sessions WHERE expires_at < ?`).run(new Date().toISOString());
}

export function initSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'trainer', 'member')),
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      avatar_url TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS application_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS membership_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      duration_days INTEGER NOT NULL,
      price REAL NOT NULL,
      benefits TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS trainers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      specialization TEXT NOT NULL,
      experience_years INTEGER NOT NULL DEFAULT 1,
      salary REAL NOT NULL DEFAULT 0,
      bio TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      member_code TEXT NOT NULL UNIQUE,
      age INTEGER NOT NULL DEFAULT 25,
      gender TEXT NOT NULL DEFAULT 'Other' CHECK(gender IN ('Male', 'Female', 'Other')),
      address TEXT NOT NULL DEFAULT '',
      joining_date TEXT NOT NULL,
      trainer_id INTEGER REFERENCES trainers(id) ON DELETE SET NULL,
      plan_id INTEGER REFERENCES membership_plans(id) ON DELETE SET NULL,
      membership_start_date TEXT,
      membership_end_date TEXT,
      qr_token TEXT UNIQUE,
      membership_status TEXT NOT NULL DEFAULT 'Pending' CHECK(membership_status IN ('Active', 'Expired', 'Pending')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      plan_id INTEGER REFERENCES membership_plans(id) ON DELETE SET NULL,
      amount REAL NOT NULL,
      payment_date TEXT NOT NULL,
      payment_method TEXT NOT NULL CHECK(payment_method IN ('Cash', 'UPI', 'Card')),
      transaction_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending', 'Completed')),
      confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      confirmed_at TEXT,
      receipt_number TEXT NOT NULL UNIQUE,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS workout_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      trainer_id INTEGER NOT NULL REFERENCES trainers(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      goal TEXT NOT NULL DEFAULT '',
      exercise_name TEXT NOT NULL,
      sets INTEGER NOT NULL DEFAULT 3,
      repetitions TEXT NOT NULL DEFAULT '10-12',
      duration_minutes INTEGER NOT NULL DEFAULT 45,
      rest_seconds INTEGER NOT NULL DEFAULT 60,
      schedule_day TEXT NOT NULL DEFAULT 'Monday',
      is_completed INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS diet_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      trainer_id INTEGER NOT NULL REFERENCES trainers(id) ON DELETE CASCADE,
      meal_category TEXT NOT NULL CHECK(meal_category IN ('Breakfast', 'Lunch', 'Dinner', 'Snacks')),
      meal_name TEXT NOT NULL,
      food_items TEXT NOT NULL,
      quantity TEXT NOT NULL,
      calories INTEGER NOT NULL DEFAULT 0,
      protein_grams REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      check_in_time TEXT NOT NULL,
      check_out_time TEXT,
      check_out_date TEXT,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(member_id, date)
    );

    CREATE TABLE IF NOT EXISTS fitness_progress (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      recorded_date TEXT NOT NULL,
      weight_kg REAL NOT NULL,
      height_cm REAL NOT NULL,
      bmi REAL NOT NULL,
      body_fat_pct REAL,
      chest_cm REAL,
      waist_cm REAL,
      arm_cm REAL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'general' CHECK(category IN ('membership', 'payment', 'workout', 'diet', 'general')),
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS membership_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      plan_id INTEGER REFERENCES membership_plans(id) ON DELETE SET NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      renewal_date TEXT NOT NULL DEFAULT (date('now')),
      payment_id INTEGER REFERENCES payments(id) ON DELETE SET NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS membership_reminder_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      membership_end_date TEXT NOT NULL,
      days_before INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(member_id, membership_end_date, days_before)
    );

    CREATE TABLE IF NOT EXISTS fines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      amount REAL NOT NULL CHECK(amount > 0),
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending', 'Paid', 'Waived')),
      issued_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      issued_at TEXT NOT NULL DEFAULT (datetime('now')),
      paid_at TEXT
    );

    CREATE TABLE IF NOT EXISTS attendance_exceptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      attendance_id INTEGER REFERENCES attendance(id) ON DELETE SET NULL,
      admin_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      reason TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'membership_access',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_attendance_exceptions_member ON attendance_exceptions(member_id, created_at);

    CREATE TABLE IF NOT EXISTS steam_bath_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      operating_days TEXT NOT NULL DEFAULT '[1,2,3,4,5,6]',
      opens_at TEXT NOT NULL DEFAULT '06:00',
      closes_at TEXT NOT NULL DEFAULT '21:00',
      duration_minutes INTEGER NOT NULL DEFAULT 20 CHECK(duration_minutes BETWEEN 5 AND 180),
      buffer_minutes INTEGER NOT NULL DEFAULT 10 CHECK(buffer_minutes BETWEEN 0 AND 120),
      capacity INTEGER NOT NULL DEFAULT 1 CHECK(capacity BETWEEN 1 AND 100),
      cancellation_cutoff_hours INTEGER NOT NULL DEFAULT 4 CHECK(cancellation_cutoff_hours BETWEEN 0 AND 168),
      service_description TEXT NOT NULL DEFAULT 'Private steam bath sessions. Please arrive five minutes before your appointment.'
    );
    INSERT OR IGNORE INTO steam_bath_settings (id) VALUES (1);

    CREATE TABLE IF NOT EXISTS steam_bath_blocks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      block_date TEXT NOT NULL,
      starts_at TEXT,
      ends_at TEXT,
      reason TEXT NOT NULL DEFAULT 'Unavailable',
      created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK((starts_at IS NULL AND ends_at IS NULL) OR (starts_at IS NOT NULL AND ends_at IS NOT NULL AND starts_at < ends_at))
    );
    CREATE INDEX IF NOT EXISTS idx_steam_bath_blocks_date ON steam_bath_blocks(block_date);

    CREATE TABLE IF NOT EXISTS steam_bath_appointments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      requested_date TEXT NOT NULL,
      preferred_time TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','CONFIRMED','REJECTED','CANCELLED','COMPLETED')),
      confirmed_date TEXT,
      confirmed_time TEXT,
      admin_remarks TEXT NOT NULL DEFAULT '',
      reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_steam_bath_appointments_member ON steam_bath_appointments(member_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_steam_bath_appointments_slot ON steam_bath_appointments(confirmed_date, confirmed_time, status);
  `);

  const memberColumns = db.prepare(`PRAGMA table_info(members)`).all() as Array<{ name: string }>;
  if (!memberColumns.some((column) => column.name === 'qr_token')) {
    db.exec(`ALTER TABLE members ADD COLUMN qr_token TEXT`);
  }
  const missingQrTokens = db.prepare(`SELECT id FROM members WHERE qr_token IS NULL OR qr_token = ''`).all() as Array<{ id: number }>;
  const updateQrToken = db.prepare(`UPDATE members SET qr_token = ? WHERE id = ?`);
  for (const member of missingQrTokens) updateQrToken.run(crypto.randomUUID(), member.id);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_members_qr_token ON members(qr_token) WHERE qr_token IS NOT NULL`);
  const attendanceColumns = db.prepare(`PRAGMA table_info(attendance)`).all() as Array<{ name: string }>;
  if (!attendanceColumns.some((column) => column.name === 'check_out_date')) {
    db.exec(`ALTER TABLE attendance ADD COLUMN check_out_date TEXT`);
  }
  const planColumns = db.prepare(`PRAGMA table_info(membership_plans)`).all() as Array<{ name: string }>;
  if (!planColumns.some((column) => column.name === 'description')) {
    db.exec(`ALTER TABLE membership_plans ADD COLUMN description TEXT NOT NULL DEFAULT ''`);
  }
  db.exec(`
    INSERT INTO membership_history (member_id, plan_id, start_date, end_date, renewal_date)
    SELECT m.id, m.plan_id, m.membership_start_date, m.membership_end_date, m.membership_start_date
    FROM members m
    WHERE m.plan_id IS NOT NULL AND m.membership_start_date IS NOT NULL AND m.membership_end_date IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM membership_history h WHERE h.member_id = m.id)
  `);

  migrateLegacyCurrency();
}

export function syncMembershipStatusesAndNotify(): void {
  const today = todayISO();

  // Mark Active memberships whose end_date < today as Expired
  const expiredMembers = db
    .prepare(
      `SELECT m.id, m.user_id, m.membership_end_date, u.full_name
       FROM members m
       JOIN users u ON u.id = m.user_id
       WHERE m.membership_status = 'Active' AND m.membership_end_date IS NOT NULL AND m.membership_end_date < ?`
    )
    .all(today) as Array<{ id: number; user_id: number; membership_end_date: string; full_name: string }>;

  for (const m of expiredMembers) {
    db.prepare(`UPDATE members SET membership_status = 'Expired' WHERE id = ?`).run(m.id);
    db.prepare(
      `INSERT INTO notifications (user_id, title, message, category)
       SELECT ?, 'Membership Expired', ?, 'membership'
       WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE user_id = ? AND title = 'Membership Expired' AND message = ?)`
    ).run(
      m.user_id,
      `Your gym membership expired on ${m.membership_end_date}. Please renew to continue access.`,
      m.user_id,
      `Your gym membership expired on ${m.membership_end_date}. Please renew to continue access.`
    );
  }

  const dueReminders = db
    .prepare(
      `SELECT m.id, m.user_id, m.member_code, u.full_name, m.membership_end_date, p.name as plan_name,
              CAST(julianday(m.membership_end_date) - julianday(?) AS INTEGER) as days_left
       FROM members m
       JOIN users u ON u.id = m.user_id
       LEFT JOIN membership_plans p ON p.id = m.plan_id
       WHERE m.membership_status = 'Active'
         AND m.membership_end_date IS NOT NULL
         AND CAST(julianday(m.membership_end_date) - julianday(?) AS INTEGER) IN (7, 3, 1, 0)`
    )
    .all(today, today) as Array<{ id: number; user_id: number; member_code: string; full_name: string; membership_end_date: string; plan_name: string | null; days_left: number }>;

  const logReminder = db.prepare(
    `INSERT OR IGNORE INTO membership_reminder_logs (member_id, membership_end_date, days_before) VALUES (?, ?, ?)`
  );
  const addReminder = db.prepare(
    `INSERT INTO notifications (user_id, title, message, category) VALUES (?, ?, ?, 'membership')`
  );
  const admins = db.prepare(`SELECT id FROM users WHERE role = 'admin' AND is_active = 1`).all() as Array<{ id: number }>;
  for (const m of dueReminders) {
    const label = m.days_left === 0 ? 'today' : `in ${m.days_left} day${m.days_left === 1 ? '' : 's'}`;
    const title = m.days_left === 0 ? 'Membership Expires Today' : `Membership Expires in ${m.days_left} Days`;
    const message = `Your ${m.plan_name ?? 'gym'} membership expires ${label} (${m.membership_end_date}). Please renew to avoid an interruption.`;
    const inserted = logReminder.run(m.id, m.membership_end_date, m.days_left);
    if (inserted.changes) {
      addReminder.run(m.user_id, title, message);
      for (const admin of admins) {
        addReminder.run(
          admin.id,
          `${title}: ${m.plan_name ?? 'Membership'}`,
          `${m.full_name} (${m.member_code}) expires ${label} on ${m.membership_end_date}.`,
        );
      }
    }
  }
}

export function seedDatabaseIfEmpty(): void {
  const row = db.prepare(`SELECT COUNT(*) as cnt FROM users`).get() as { cnt: number };
  if (row.cnt > 0) return;

  const today = todayISO();

  const insertUser = db.prepare(
    `INSERT INTO users (email, username, password_hash, role, full_name, phone, avatar_url) VALUES (?, ?, ?, ?, ?, ?, ?)`
  );

  // Admin
  const adminRes = insertUser.run(
    'admin@ironpeak.gym',
    'admin',
    hashPassword('Admin@123'),
    'admin',
    'Daniel Mercer',
    '555-0100',
    '/src/assets/images/avatar_admin_director_1795926727704.jpg'
  );
  const adminUserId = Number(adminRes.lastInsertRowid);

  // Trainers
  const trainer1Res = insertUser.run(
    'trainer@ironpeak.gym',
    'elena.jenkins',
    hashPassword('Trainer@123'),
    'trainer',
    'Elena Jenkins',
    '555-0112',
    '/src/assets/images/avatar_head_trainer_1795926727410.jpg'
  );
  const trainer2Res = insertUser.run(
    'marcus.vance@ironpeak.gym',
    'marcus.vance',
    hashPassword('Trainer@123'),
    'trainer',
    'Marcus Vance',
    '555-0118',
    ''
  );
  const trainer3Res = insertUser.run(
    'priya.nair@ironpeak.gym',
    'priya.nair',
    hashPassword('Trainer@123'),
    'trainer',
    'Priya Nair',
    '555-0124',
    ''
  );

  const insertTrainer = db.prepare(
    `INSERT INTO trainers (user_id, specialization, experience_years, salary, bio) VALUES (?, ?, ?, ?, ?)`
  );
  const t1 = Number(
    insertTrainer.run(
      Number(trainer1Res.lastInsertRowid),
      'Strength & Conditioning',
      8,
      62000,
      'NSCA certified coach focused on barbell mechanics, Olympic lifts, and athletic power.'
    ).lastInsertRowid
  );
  const t2 = Number(
    insertTrainer.run(
      Number(trainer2Res.lastInsertRowid),
      'Hypertrophy & Sports Nutrition',
      6,
      54000,
      'Specialist in structured body recomposition, progressive overload, and macro planning.'
    ).lastInsertRowid
  );
  const t3 = Number(
    insertTrainer.run(
      Number(trainer3Res.lastInsertRowid),
      'Mobility & Functional Conditioning',
      5,
      49000,
      'Focused on endurance conditioning, core stability, and injury-preventive mobility.'
    ).lastInsertRowid
  );

  // Membership Plans
  const insertPlan = db.prepare(
    `INSERT INTO membership_plans (name, duration_days, price, benefits) VALUES (?, ?, ?, ?)`
  );
  const pMonthly = Number(
    insertPlan.run(
      'Monthly',
      30,
      4900,
      'Full gym floor access, Locker room & showers, 1 baseline fitness assessment'
    ).lastInsertRowid
  );
  const pQuarterly = Number(
    insertPlan.run(
      'Quarterly',
      90,
      13200,
      'Full gym floor access, 2 trainer check-ins, Custom workout split, Body composition tracking'
    ).lastInsertRowid
  );
  const pHalfYearly = Number(
    insertPlan.run(
      'Half-Yearly',
      180,
      23900,
      'Unlimited floor & turf access, Bi-weekly trainer coaching, Custom workout & diet plans, Priority booking'
    ).lastInsertRowid
  );
  const pYearly = Number(
    insertPlan.run(
      'Yearly',
      365,
      41400,
      'All-access pass, Dedicated personal trainer, Weekly nutrition & progress reviews, Guest passes (2/month)'
    ).lastInsertRowid
  );

  // Members
  const sampleMembers = [
    {
      email: 'member@ironpeak.gym',
      username: 'sophia.chen',
      name: 'Sophia Chen',
      phone: '555-0201',
      avatar: '/src/assets/images/avatar_gym_member_1795926727987.jpg',
      code: 'MEM-1001',
      age: 27,
      gender: 'Female',
      address: '412 Oakridge Ave, Apt 4B',
      joining: addDaysISO(today, -120),
      trainerId: t1,
      planId: pYearly,
      start: addDaysISO(today, -120),
      end: addDaysISO(today, 245),
      status: 'Active',
    },
    {
      email: 'liam.okafor@ironpeak.gym',
      username: 'liam.okafor',
      name: 'Liam Okafor',
      phone: '555-0202',
      avatar: '',
      code: 'MEM-1002',
      age: 31,
      gender: 'Male',
      address: '89 Harbor St, Suite 12',
      joining: addDaysISO(today, -86),
      trainerId: t1,
      planId: pQuarterly,
      start: addDaysISO(today, -86),
      end: addDaysISO(today, 4), // expiring in 4 days
      status: 'Active',
    },
    {
      email: 'noah.patel@ironpeak.gym',
      username: 'noah.patel',
      name: 'Noah Patel',
      phone: '555-0203',
      avatar: '',
      code: 'MEM-1003',
      age: 24,
      gender: 'Male',
      address: '720 Pineview Ln',
      joining: addDaysISO(today, -45),
      trainerId: t2,
      planId: pHalfYearly,
      start: addDaysISO(today, -45),
      end: addDaysISO(today, 135),
      status: 'Active',
    },
    {
      email: 'maya.lin@ironpeak.gym',
      username: 'maya.lin',
      name: 'Maya Lin',
      phone: '555-0204',
      avatar: '',
      code: 'MEM-1004',
      age: 29,
      gender: 'Female',
      address: '15 Cedar Court',
      joining: addDaysISO(today, -40),
      trainerId: t1,
      planId: pMonthly,
      start: addDaysISO(today, -40),
      end: addDaysISO(today, -10), // expired
      status: 'Expired',
    },
    {
      email: 'ethan.brooks@ironpeak.gym',
      username: 'ethan.brooks',
      name: 'Ethan Brooks',
      phone: '555-0205',
      avatar: '',
      code: 'MEM-1005',
      age: 35,
      gender: 'Male',
      address: '301 Maple Boulevard',
      joining: addDaysISO(today, -2),
      trainerId: t3,
      planId: pQuarterly,
      start: null,
      end: null,
      status: 'Pending',
    },
    {
      email: 'chloe.santos@ironpeak.gym',
      username: 'chloe.santos',
      name: 'Chloe Santos',
      phone: '555-0206',
      avatar: '',
      code: 'MEM-1006',
      age: 26,
      gender: 'Female',
      address: '98 Elm Street',
      joining: addDaysISO(today, -25),
      trainerId: t2,
      planId: pMonthly,
      start: addDaysISO(today, -25),
      end: addDaysISO(today, 5), // expiring in 5 days
      status: 'Active',
    },
  ];

  const insertMember = db.prepare(
    `INSERT INTO members (user_id, member_code, age, gender, address, joining_date, trainer_id, plan_id, membership_start_date, membership_end_date, qr_token, membership_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const memberIds: number[] = [];
  const memberUserIds: number[] = [];

  for (const m of sampleMembers) {
    const uRes = insertUser.run(
      m.email,
      m.username,
      hashPassword('Member@123'),
      'member',
      m.name,
      m.phone,
      m.avatar
    );
    const uid = Number(uRes.lastInsertRowid);
    const mRes = insertMember.run(
      uid,
      m.code,
      m.age,
      m.gender,
      m.address,
      m.joining,
      m.trainerId,
      m.planId,
      m.start,
      m.end,
      crypto.randomUUID(),
      m.status
    );
    memberUserIds.push(uid);
    memberIds.push(Number(mRes.lastInsertRowid));
  }

  // Payments
  const insertPayment = db.prepare(
    `INSERT INTO payments (member_id, plan_id, amount, payment_date, payment_method, transaction_id, status, confirmed_by, confirmed_at, receipt_number, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  insertPayment.run(memberIds[0], pYearly, 41400, addDaysISO(today, -120), 'Card', 'TXN-984120', 'Completed', adminUserId, addDaysISO(today, -120) + 'T09:15:00Z', 'RCP-2026-0001', 'Annual upfront payment');
  insertPayment.run(memberIds[1], pQuarterly, 13200, addDaysISO(today, -86), 'UPI', 'UPI-442190', 'Completed', adminUserId, addDaysISO(today, -86) + 'T11:20:00Z', 'RCP-2026-0002', 'Quarterly renewal');
  insertPayment.run(memberIds[2], pHalfYearly, 23900, addDaysISO(today, -45), 'Card', 'TXN-991043', 'Completed', adminUserId, addDaysISO(today, -45) + 'T16:40:00Z', 'RCP-2026-0003', 'Half-yearly enrollment');
  insertPayment.run(memberIds[3], pMonthly, 4900, addDaysISO(today, -40), 'Cash', 'CASH-0018', 'Completed', adminUserId, addDaysISO(today, -40) + 'T10:05:00Z', 'RCP-2026-0004', 'Initial monthly fee');
  insertPayment.run(memberIds[4], pQuarterly, 13200, addDaysISO(today, -1), 'UPI', 'UPI-882104', 'Pending', null, null, 'RCP-2026-0005', 'Awaiting UPI settlement verification');
  insertPayment.run(memberIds[5], pMonthly, 4900, addDaysISO(today, -25), 'Card', 'TXN-998812', 'Completed', adminUserId, addDaysISO(today, -25) + 'T14:10:00Z', 'RCP-2026-0006', 'Monthly card payment');

  // Workout plans for Sophia (memberIds[0]), Liam (memberIds[1]), Noah (memberIds[2])
  const insertWorkout = db.prepare(
    `INSERT INTO workout_plans (member_id, trainer_id, title, goal, exercise_name, sets, repetitions, duration_minutes, rest_seconds, schedule_day, is_completed, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  insertWorkout.run(memberIds[0], t1, 'Lower Body Strength Foundation', 'Build posterior chain strength', 'Barbell Back Squat', 4, '6-8', 25, 120, 'Monday', 1, addDaysISO(today, -2) + 'T08:30:00Z');
  insertWorkout.run(memberIds[0], t1, 'Lower Body Strength Foundation', 'Build posterior chain strength', 'Romanian Deadlift', 3, '8-10', 20, 90, 'Monday', 1, addDaysISO(today, -2) + 'T08:50:00Z');
  insertWorkout.run(memberIds[0], t1, 'Upper Body Push & Pull', 'Upper body muscular endurance', 'Incline Dumbbell Press', 4, '10-12', 20, 75, 'Wednesday', 0, null);
  insertWorkout.run(memberIds[0], t1, 'Upper Body Push & Pull', 'Upper body muscular endurance', 'Weighted Pull-Ups / Lat Pulldown', 4, '8-10', 20, 90, 'Wednesday', 0, null);
  insertWorkout.run(memberIds[1], t1, 'Athletic Power Split', 'Explosive strength & conditioning', 'Trap Bar Deadlift', 5, '5', 30, 120, 'Tuesday', 1, addDaysISO(today, -1) + 'T18:10:00Z');
  insertWorkout.run(memberIds[1], t1, 'Athletic Power Split', 'Explosive strength & conditioning', 'Overhead Barbell Press', 4, '6-8', 20, 90, 'Thursday', 0, null);
  insertWorkout.run(memberIds[2], t2, 'Hypertrophy Upper/Lower', 'Lean muscle gain', 'Flat Barbell Bench Press', 4, '8-10', 25, 90, 'Monday', 0, null);

  // Diet plans
  const insertDiet = db.prepare(
    `INSERT INTO diet_plans (member_id, trainer_id, meal_category, meal_name, food_items, quantity, calories, protein_grams, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  insertDiet.run(memberIds[0], t1, 'Breakfast', 'High-Protein Oats & Berries', 'Rolled oats, whey isolate, blueberries, chia seeds', '1 bowl (320g)', 460, 36, 'Consume 60-90 mins before morning lift');
  insertDiet.run(memberIds[0], t1, 'Lunch', 'Grilled Chicken Quinoa Bowl', 'Chicken breast, quinoa, roasted broccoli, olive oil', '420g plate', 590, 48, 'Add sea salt for electrolyte balance');
  insertDiet.run(memberIds[0], t1, 'Snacks', 'Greek Yogurt & Almonds', 'Plain 2% Greek yogurt, raw almonds', '200g + 20g nuts', 290, 22, 'Afternoon recovery snack');
  insertDiet.run(memberIds[0], t1, 'Dinner', 'Wild Salmon & Sweet Potato', 'Baked salmon fillet, sweet potato mash, asparagus', '380g plate', 560, 42, 'Light dinner at least 2 hours before sleep');
  insertDiet.run(memberIds[1], t1, 'Breakfast', 'Egg White & Avocado Toast', '4 eggs (2 whole, 2 whites), sourdough, avocado', '2 slices + eggs', 510, 34, 'High-satiety morning meal');
  insertDiet.run(memberIds[1], t1, 'Lunch', 'Lean Beef Stir-Fry', 'Sirloin strips, jasmine rice, bell peppers', '450g bowl', 670, 52, 'Post-training glycogen replenishment');

  // Attendance history (last 10 days + today)
  const insertAttendance = db.prepare(
    `INSERT INTO attendance (member_id, date, check_in_time, check_out_time, notes) VALUES (?, ?, ?, ?, ?)`
  );
  const recentOffsets = [-9, -7, -6, -4, -3, -1];
  for (const offset of recentOffsets) {
    insertAttendance.run(memberIds[0], addDaysISO(today, offset), '07:15', '08:30', 'Morning strength session');
    if (offset % 2 !== 0) {
      insertAttendance.run(memberIds[1], addDaysISO(today, offset), '17:45', '19:00', 'Evening conditioning');
    }
    if (offset > -7) {
      insertAttendance.run(memberIds[2], addDaysISO(today, offset), '18:10', '19:20', 'Hypertrophy split');
    }
  }
  // Today's check-ins
  insertAttendance.run(memberIds[1], today, '06:50', '08:05', 'Early barbell session');
  insertAttendance.run(memberIds[2], today, '08:15', null, 'Currently checked in');

  // Fitness Progress History (for Sophia Chen & Liam Okafor)
  const insertProgress = db.prepare(
    `INSERT INTO fitness_progress (member_id, recorded_date, weight_kg, height_cm, bmi, body_fat_pct, chest_cm, waist_cm, arm_cm, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const sophiaHistory = [
    { offset: -115, weight: 67.4, height: 166, bf: 24.5, chest: 90, waist: 75, arm: 28.5, note: 'Initial onboarding assessment' },
    { offset: -85, weight: 65.8, height: 166, bf: 23.2, chest: 89.5, waist: 73, arm: 28.8, note: 'Month 1 strength block' },
    { offset: -55, weight: 64.1, height: 166, bf: 21.8, chest: 89.5, waist: 71.5, arm: 29.1, note: 'Consistent calorie & protein target' },
    { offset: -25, weight: 62.9, height: 166, bf: 20.6, chest: 89, waist: 70, arm: 29.4, note: 'Improved squat 1RM by 12kg' },
    { offset: -3, weight: 62.2, height: 166, bf: 19.9, chest: 89, waist: 69.2, arm: 29.6, note: 'Current baseline check' },
  ];
  for (const h of sophiaHistory) {
    const bmi = Number((h.weight / Math.pow(h.height / 100, 2)).toFixed(1));
    insertProgress.run(memberIds[0], addDaysISO(today, h.offset), h.weight, h.height, bmi, h.bf, h.chest, h.waist, h.arm, h.note);
  }

  const liamHistory = [
    { offset: -80, weight: 88.5, height: 181, bf: 20.4, chest: 104, waist: 88, arm: 36, note: 'Baseline intake' },
    { offset: -40, weight: 86.2, height: 181, bf: 18.6, chest: 105, waist: 85, arm: 36.5, note: 'Mid-quarter check-in' },
    { offset: -5, weight: 84.9, height: 181, bf: 17.5, chest: 105.5, waist: 83.5, arm: 37, note: 'Strength & conditioning progress' },
  ];
  for (const h of liamHistory) {
    const bmi = Number((h.weight / Math.pow(h.height / 100, 2)).toFixed(1));
    insertProgress.run(memberIds[1], addDaysISO(today, h.offset), h.weight, h.height, bmi, h.bf, h.chest, h.waist, h.arm, h.note);
  }

  // Initial notifications
  const insertNotif = db.prepare(
    `INSERT INTO notifications (user_id, title, message, category, is_read) VALUES (?, ?, ?, ?, ?)`
  );
  insertNotif.run(memberUserIds[0], 'Payment Confirmed', 'Your payment of ₹41,400.00 (Receipt RCP-2026-0001) for Yearly plan is confirmed.', 'payment', 1);
  insertNotif.run(memberUserIds[0], 'New Workout Plan Assigned', 'Coach Elena Jenkins assigned "Upper Body Push & Pull" to your weekly schedule.', 'workout', 0);
  insertNotif.run(memberUserIds[0], 'Diet Plan Updated', 'Coach Elena Jenkins updated your Breakfast, Lunch, Snacks, and Dinner targets.', 'diet', 0);
  insertNotif.run(memberUserIds[4], 'Payment Pending Verification', 'Your UPI payment of ₹13,200.00 (UPI-882104) is awaiting admin confirmation.', 'payment', 0);

  db.exec(`
    INSERT INTO membership_history (member_id, plan_id, start_date, end_date, renewal_date)
    SELECT m.id, m.plan_id, m.membership_start_date, m.membership_end_date, m.membership_start_date
    FROM members m
    WHERE m.plan_id IS NOT NULL AND m.membership_start_date IS NOT NULL AND m.membership_end_date IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM membership_history h WHERE h.member_id = m.id)
  `);

  syncMembershipStatusesAndNotify();
}
