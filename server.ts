import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
import {
  db,
  initSchema,
  seedDatabaseIfEmpty,
  syncMembershipStatusesAndNotify,
  hashPassword,
  verifyPassword,
  todayISO,
  addDaysISO,
  nowTimeHHMM,
  purgeExpiredSessions,
} from './src/server/db.ts';
import {
  createSession,
  deleteSession,
  getAuthUserById,
  requireAuth,
  requireRole,
  type AuthRequest,
} from './src/server/auth.ts';
import { formatCurrency } from './src/lib/currency.ts';

initSchema();
seedDatabaseIfEmpty();
purgeExpiredSessions();
syncMembershipStatusesAndNotify();
setInterval(() => {
  try {
    syncMembershipStatusesAndNotify();
  } catch (err) {
    console.error('Scheduled membership reminders failed:', err);
  }
}, 60 * 60 * 1000);

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Simple in-memory limiter for credential endpoints. Good enough for a
// single-process deployment; use a shared store if this ever runs on
// multiple instances.
const authAttempts = new Map<string, { count: number; resetAt: number }>();
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const AUTH_MAX_ATTEMPTS = 20;

function rateLimitAuth(req: express.Request, res: express.Response, next: express.NextFunction): void {
  const key = req.ip || 'unknown';
  const now = Date.now();
  const entry = authAttempts.get(key);

  if (!entry || entry.resetAt <= now) {
    authAttempts.set(key, { count: 1, resetAt: now + AUTH_WINDOW_MS });
    next();
    return;
  }

  entry.count += 1;
  if (entry.count > AUTH_MAX_ATTEMPTS) {
    res.status(429).json({ error: 'Too many attempts. Please try again in 15 minutes.' });
    return;
  }
  next();
}

function parsePositiveInt(val: unknown, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function dashboardDateRange(query: express.Request['query']): { start: string; end: string; period: string } {
  const today = todayISO();
  const period = String(query.period || 'this_month');
  const validDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (period === 'custom') {
    if (!validDate(query.startDate) || !validDate(query.endDate) || query.startDate > query.endDate) {
      throw new Error('Choose a valid custom start and end date.');
    }
    return { start: query.startDate, end: query.endDate, period };
  }
  if (period === 'today') return { start: today, end: today, period };
  if (period === 'this_week') return { start: addDaysISO(today, -6), end: today, period };
  if (period === 'last_month') {
    const monthStart = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
    monthStart.setUTCMonth(monthStart.getUTCMonth() - 1);
    const start = monthStart.toISOString().slice(0, 10);
    const end = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    return { start, end, period };
  }
  if (period === 'quarterly') {
    const monthStart = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
    monthStart.setUTCMonth(monthStart.getUTCMonth() - 2);
    return { start: monthStart.toISOString().slice(0, 10), end: today, period };
  }
  if (period === 'yearly') return { start: `${today.slice(0, 4)}-01-01`, end: today, period };
  if (period === 'this_month') return { start: `${today.slice(0, 7)}-01`, end: today, period };
  throw new Error('Unsupported dashboard date range.');
}

function generateReceiptNumber(): string {
  const yr = new Date().getFullYear();
  const suffix = crypto.randomInt(1000, 9999);
  const stamp = Date.now().toString().slice(-4);
  return `RCP-${yr}-${stamp}${suffix}`;
}

function generateMemberCode(): string {
  const row = db.prepare(`SELECT COALESCE(MAX(id), 0) + 1001 as next_num FROM members`).get() as {
    next_num: number;
  };
  return `MEM-${row.next_num}`;
}

function createNotification(
  userId: number,
  title: string,
  message: string,
  category: 'membership' | 'payment' | 'workout' | 'diet' | 'general'
): void {
  db.prepare(`INSERT INTO notifications (user_id, title, message, category) VALUES (?, ?, ?, ?)`).run(
    userId,
    title,
    message,
    category
  );
}

// -------------------- AUTH ROUTES --------------------

app.post('/api/auth/register', (req, res) => {
  try {
    const {
      full_name,
      email,
      username,
      password,
      phone,
      age,
      gender,
      address,
    } = req.body ?? {};

    if (!full_name || !email || !password) {
      res.status(400).json({ error: 'Full name, email, and password are required.' });
      return;
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const cleanName = String(full_name).trim();
    const cleanUsername = String(username || cleanEmail.split('@')[0])
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '');
    const rawPassword = String(password);

    if (rawPassword.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters long.' });
      return;
    }

    const existing = db
      .prepare(`SELECT id FROM users WHERE email = ? OR username = ?`)
      .get(cleanEmail, cleanUsername);
    if (existing) {
      res.status(409).json({ error: 'An account with this email or username already exists.' });
      return;
    }

    const cleanPhone = String(phone || '').trim();
    const cleanAge = Math.max(14, Math.min(100, Number(age) || 25));
    const cleanGender = ['Male', 'Female', 'Other'].includes(gender) ? gender : 'Other';
    const cleanAddress = String(address || '').trim();

    db.exec('BEGIN');
    try {
      const userRes = db
        .prepare(
          `INSERT INTO users (email, username, password_hash, role, full_name, phone) VALUES (?, ?, ?, 'member', ?, ?)`
        )
        .run(cleanEmail, cleanUsername, hashPassword(rawPassword), cleanName, cleanPhone);
      const userId = Number(userRes.lastInsertRowid);

      const memberCode = generateMemberCode();
      db.prepare(
        `INSERT INTO members (user_id, member_code, age, gender, address, joining_date, qr_token, membership_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'Pending')`
      ).run(userId, memberCode, cleanAge, cleanGender, cleanAddress, todayISO(), crypto.randomUUID());

      createNotification(
        userId,
        'Welcome to IronPeak Gym',
        `Your member account (${memberCode}) is registered. Visit the front desk or select a membership plan to activate full access.`,
        'general'
      );

      db.exec('COMMIT');

      const token = createSession(userId);
      const user = getAuthUserById(userId);
      res.status(201).json({ token, user });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Unable to complete registration.' });
  }
});

app.post('/api/auth/login', rateLimitAuth, (req, res) => {
  try {
    const { identifier, password } = req.body ?? {};
    if (!identifier || !password) {
      res.status(400).json({ error: 'Email/username and password are required.' });
      return;
    }
    const cleanId = String(identifier).trim().toLowerCase();
    const userRow = db
      .prepare(`SELECT id, password_hash, is_active FROM users WHERE lower(email) = ? OR lower(username) = ?`)
      .get(cleanId, cleanId) as { id: number; password_hash: string; is_active: number } | undefined;

    if (!userRow || !userRow.is_active || !verifyPassword(String(password), userRow.password_hash)) {
      res.status(401).json({ error: 'Invalid credentials. Please check your email/username and password.' });
      return;
    }

    syncMembershipStatusesAndNotify();
    const token = createSession(userRow.id);
    const user = getAuthUserById(userRow.id);
    res.json({ token, user });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Authentication failed.' });
  }
});

app.post('/api/auth/logout', requireAuth, (req: AuthRequest, res) => {
  if (req.sessionTokenHash) {
    deleteSession(req.sessionTokenHash);
  }
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req: AuthRequest, res) => {
  res.json({ user: req.user });
});

app.patch('/api/auth/profile', requireAuth, (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const { full_name, phone, age, gender, address, specialization, bio } = req.body ?? {};

    if (!full_name || String(full_name).trim().length < 2) {
      res.status(400).json({ error: 'Full name is required.' });
      return;
    }

    db.prepare(`UPDATE users SET full_name = ?, phone = ? WHERE id = ?`).run(
      String(full_name).trim(),
      String(phone || '').trim(),
      user.id
    );

    if (user.role === 'member' && user.member_id) {
      const cleanAge = Math.max(14, Math.min(100, Number(age) || 25));
      const cleanGender = ['Male', 'Female', 'Other'].includes(gender) ? gender : 'Other';
      db.prepare(`UPDATE members SET age = ?, gender = ?, address = ? WHERE id = ?`).run(
        cleanAge,
        cleanGender,
        String(address || '').trim(),
        user.member_id
      );
    }

    if (user.role === 'trainer' && user.trainer_id) {
      if (specialization) {
        db.prepare(`UPDATE trainers SET specialization = ?, bio = ? WHERE id = ?`).run(
          String(specialization).trim(),
          String(bio || '').trim(),
          user.trainer_id
        );
      }
    }

    const updatedUser = getAuthUserById(user.id);
    res.json({ user: updatedUser });
  } catch (err) {
    console.error('Profile update error:', err);
    res.status(500).json({ error: 'Failed to update profile.' });
  }
});

app.post('/api/auth/change-password', requireAuth, (req: AuthRequest, res) => {
  try {
    const { currentPassword, newPassword } = req.body ?? {};
    if (!currentPassword || !newPassword) {
      res.status(400).json({ error: 'Current password and new password are required.' });
      return;
    }
    if (String(newPassword).length < 6) {
      res.status(400).json({ error: 'New password must be at least 6 characters.' });
      return;
    }

    const row = db.prepare(`SELECT password_hash FROM users WHERE id = ?`).get(req.user!.id) as {
      password_hash: string;
    };
    if (!verifyPassword(String(currentPassword), row.password_hash)) {
      res.status(400).json({ error: 'Current password is incorrect.' });
      return;
    }

    db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(
      hashPassword(String(newPassword)),
      req.user!.id
    );
    res.json({ message: 'Password updated successfully.' });
  } catch (err) {
    console.error('Change password error:', err);
    res.status(500).json({ error: 'Failed to update password.' });
  }
});

app.post('/api/auth/forgot-password', rateLimitAuth, (req, res) => {
  try {
    const { email, phone } = req.body ?? {};
    if (!email || !phone) {
      res.status(400).json({ error: 'Both registered email and phone number are required to verify identity.' });
      return;
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const cleanPhone = String(phone).trim();
    const userRow = db
      .prepare(`SELECT id, phone, is_active FROM users WHERE lower(email) = ?`)
      .get(cleanEmail) as { id: number; phone: string; is_active: number } | undefined;

    if (!userRow || !userRow.is_active || !userRow.phone || userRow.phone !== cleanPhone) {
      res.status(400).json({ error: 'Email and registered phone number did not match an active account.' });
      return;
    }

    const resetCode = String(crypto.randomInt(100000, 999999));
    const tokenHash = crypto.createHash('sha256').update(resetCode).digest('hex');
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

    db.prepare(`UPDATE password_reset_tokens SET used = 1 WHERE user_id = ? AND used = 0`).run(userRow.id);
    db.prepare(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)`
    ).run(userRow.id, tokenHash, expiresAt);

    res.json({
      message: 'Identity verified. Use the one-time reset code below within 15 minutes.',
      resetCode,
    });
  } catch (err) {
    console.error('Forgot password error:', err);
    res.status(500).json({ error: 'Unable to process password reset request.' });
  }
});

app.post('/api/auth/reset-password', (req, res) => {
  try {
    const { email, resetCode, newPassword } = req.body ?? {};
    if (!email || !resetCode || !newPassword) {
      res.status(400).json({ error: 'Email, reset code, and new password are required.' });
      return;
    }
    if (String(newPassword).length < 6) {
      res.status(400).json({ error: 'New password must be at least 6 characters.' });
      return;
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const userRow = db.prepare(`SELECT id FROM users WHERE lower(email) = ?`).get(cleanEmail) as
      | { id: number }
      | undefined;

    if (!userRow) {
      res.status(400).json({ error: 'Invalid email or reset code.' });
      return;
    }

    const tokenHash = crypto.createHash('sha256').update(String(resetCode).trim()).digest('hex');
    const tokenRow = db
      .prepare(
        `SELECT id, expires_at, used FROM password_reset_tokens
         WHERE user_id = ? AND token_hash = ? AND used = 0
         ORDER BY id DESC LIMIT 1`
      )
      .get(userRow.id, tokenHash) as { id: number; expires_at: string; used: number } | undefined;

    if (!tokenRow || new Date(tokenRow.expires_at).getTime() < Date.now()) {
      res.status(400).json({ error: 'Reset code is invalid or expired.' });
      return;
    }

    db.exec('BEGIN');
    try {
      db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(
        hashPassword(String(newPassword)),
        userRow.id
      );
      db.prepare(`UPDATE password_reset_tokens SET used = 1 WHERE id = ?`).run(tokenRow.id);
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userRow.id);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    res.json({ message: 'Password reset successfully. You can now sign in with your new password.' });
  } catch (err) {
    console.error('Reset password error:', err);
    res.status(500).json({ error: 'Unable to reset password.' });
  }
});

// -------------------- DASHBOARDS --------------------

app.get('/api/dashboard/admin', requireAuth, requireRole('admin'), (req, res) => {
  try {
    syncMembershipStatusesAndNotify();
    const today = todayISO();
    const in7Days = addDaysISO(today, 7);
    const range = dashboardDateRange(req.query);

    const counts = db
      .prepare(
        `SELECT
           COUNT(*) as totalMembers,
           SUM(CASE WHEN membership_status = 'Active' THEN 1 ELSE 0 END) as activeMembers,
           SUM(CASE WHEN membership_status = 'Expired' THEN 1 ELSE 0 END) as expiredMembers,
           SUM(CASE WHEN membership_status = 'Pending' THEN 1 ELSE 0 END) as pendingMembers
         FROM members`
      )
      .get() as Record<string, number>;

    const trainerCount = (db.prepare(`SELECT COUNT(*) as cnt FROM trainers`).get() as { cnt: number }).cnt;
    const todayAttendance = (
      db.prepare(`SELECT COUNT(*) as cnt FROM attendance WHERE date = ?`).get(today) as { cnt: number }
    ).cnt;
    const currentlyInside = (db.prepare(`SELECT COUNT(*) as cnt FROM attendance WHERE check_out_time IS NULL`).get() as { cnt: number }).cnt;
    const absentSince = (days: number) => (db.prepare(
      `SELECT COUNT(*) as cnt FROM members m WHERE m.membership_status = 'Active'
       AND (m.membership_end_date IS NULL OR m.membership_end_date >= ?)
       AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.member_id = m.id AND a.date >= ?)`
    ).get(today, addDaysISO(today, -days)) as { cnt: number }).cnt;
    const absent7Days = absentSince(7);
    const absent15Days = absentSince(15);
    const absent30Days = absentSince(30);

    const paymentStats = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN status = 'Completed' AND payment_date BETWEEN ? AND ? THEN amount ELSE 0 END), 0) as totalRevenue,
           COALESCE(SUM(CASE WHEN status = 'Pending' THEN amount ELSE 0 END), 0) as pendingAmount,
           SUM(CASE WHEN status = 'Pending' THEN 1 ELSE 0 END) as pendingCount
         FROM payments`
      )
      .get(range.start, range.end) as { totalRevenue: number; pendingAmount: number; pendingCount: number };

    const newRegistrations = (db.prepare(`SELECT COUNT(*) as cnt FROM members WHERE joining_date BETWEEN ? AND ?`).get(range.start, range.end) as { cnt: number }).cnt;
    const regularAttendance = (db.prepare(
      `SELECT COUNT(*) as cnt FROM attendance WHERE date BETWEEN ? AND ? GROUP BY member_id HAVING COUNT(*) >= 12`
    ).all(addDaysISO(today, -29), today) as unknown[]).length;
    const inactiveMembers = (db.prepare(
      `SELECT COUNT(*) as cnt FROM members m WHERE m.membership_status = 'Active' AND NOT EXISTS
       (SELECT 1 FROM attendance a WHERE a.member_id = m.id AND a.date >= ?)`
    ).get(addDaysISO(today, -29)) as { cnt: number }).cnt;
    const upcomingCount = (db.prepare(
      `SELECT COUNT(*) as cnt FROM members WHERE membership_status = 'Active' AND membership_end_date BETWEEN ? AND ?`
    ).get(today, in7Days) as { cnt: number }).cnt;
    const totalFineAmount = (db.prepare(
      `SELECT COALESCE(SUM(amount), 0) as total FROM fines`
    ).get() as { total: number }).total;

    const upcomingExpirations = db
      .prepare(
        `SELECT m.id, m.member_code, u.full_name, u.email, u.phone,
                p.name as plan_name, m.membership_end_date, m.membership_status
         FROM members m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = m.plan_id
         WHERE m.membership_status = 'Active'
           AND m.membership_end_date IS NOT NULL
           AND m.membership_end_date BETWEEN ? AND ?
         ORDER BY m.membership_end_date ASC
         LIMIT 8`
      )
      .all(today, in7Days);

    const recentRegistrations = db
      .prepare(
        `SELECT m.id, m.member_code, u.full_name, u.email, m.joining_date, m.membership_status,
                p.name as plan_name
         FROM members m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = m.plan_id
         ORDER BY m.id DESC
         LIMIT 5`
      )
      .all();

    const recentPayments = db
      .prepare(
        `SELECT py.id, py.receipt_number, py.amount, py.payment_date, py.payment_method, py.status,
                u.full_name as member_name, m.member_code, p.name as plan_name
         FROM payments py
         JOIN members m ON m.id = py.member_id
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = py.plan_id
         ORDER BY py.id DESC
         LIMIT 6`
      )
      .all();

    const dailyAttendanceStart = range.start > addDaysISO(range.end, -30) ? range.start : addDaysISO(range.end, -30);
    const attendanceCounts = db.prepare(
      `SELECT date, COUNT(*) as count FROM attendance WHERE date BETWEEN ? AND ? GROUP BY date ORDER BY date`
    ).all(dailyAttendanceStart, range.end) as Array<{ date: string; count: number }>;
    const attendanceByDate = new Map(attendanceCounts.map((entry) => [entry.date, entry.count]));
    const attendanceSeries: Array<{ date: string; label: string; count: number }> = [];
    for (let date = dailyAttendanceStart; date <= range.end; date = addDaysISO(date, 1)) {
      attendanceSeries.push({ date, label: date.slice(5), count: attendanceByDate.get(date) || 0 });
    }

    const monthlyRevenue = db.prepare(
      `SELECT substr(payment_date, 1, 7) as label, COALESCE(SUM(amount), 0) as value FROM payments
       WHERE status = 'Completed' AND payment_date BETWEEN ? AND ? GROUP BY substr(payment_date, 1, 7) ORDER BY label`
    ).all(range.start, range.end);
    const monthlyRegistrations = db.prepare(
      `SELECT substr(joining_date, 1, 7) as label, COUNT(*) as value FROM members
       WHERE joining_date BETWEEN ? AND ? GROUP BY substr(joining_date, 1, 7) ORDER BY label`
    ).all(range.start, range.end);
    const monthlyAttendance = db.prepare(
      `SELECT substr(date, 1, 7) as label, COUNT(*) as value FROM attendance
       WHERE date BETWEEN ? AND ? GROUP BY substr(date, 1, 7) ORDER BY label`
    ).all(range.start, range.end);
    const memberStatusDistribution = db.prepare(
      `SELECT CASE WHEN membership_end_date < ? THEN 'Expired' WHEN membership_end_date BETWEEN ? AND ? THEN 'Expiring Soon' WHEN membership_status = 'Active' THEN 'Active' ELSE 'Pending Renewal' END as label,
       COUNT(*) as value FROM members GROUP BY label ORDER BY label`
    ).all(today, today, in7Days);
    const planDistribution = db.prepare(
      `SELECT COALESCE(p.name, 'No plan') as label, COUNT(m.id) as value FROM members m LEFT JOIN membership_plans p ON p.id = m.plan_id GROUP BY p.id, p.name ORDER BY value DESC`
    ).all();
    const trainerPerformance = db.prepare(
      `SELECT u.full_name as label, COUNT(DISTINCT m.id) as members,
        (SELECT COUNT(*) FROM workout_plans w WHERE w.trainer_id = t.id AND w.is_completed = 1 AND date(w.completed_at) BETWEEN ? AND ?) as value
       FROM trainers t JOIN users u ON u.id = t.user_id LEFT JOIN members m ON m.trainer_id = t.id
       GROUP BY t.id ORDER BY value DESC, members DESC`
    ).all(range.start, range.end);
    const paymentStatus = db.prepare(
      `SELECT status as label, COUNT(*) as value FROM payments WHERE payment_date BETWEEN ? AND ? GROUP BY status ORDER BY status`
    ).all(range.start, range.end);

    // Revenue by payment method
    const revenueByMethod = db
      .prepare(
        `SELECT payment_method as method, COALESCE(SUM(amount), 0) as total, COUNT(*) as count
         FROM payments
         WHERE status = 'Completed'
         GROUP BY payment_method`
      )
      .all();

    res.json({
      kpis: {
        totalMembers: counts.totalMembers || 0,
        activeMembers: counts.activeMembers || 0,
        expiredMembers: counts.expiredMembers || 0,
        pendingMembers: counts.pendingMembers || 0,
        totalTrainers: trainerCount,
        todayAttendance,
        presentToday: todayAttendance,
        totalCheckInsToday: todayAttendance,
        currentlyInside,
        absent7Days,
        absent15Days,
        absent30Days,
        upcomingExpiryMembers: upcomingCount,
        regularAttendanceMembers: regularAttendance,
        inactiveMembers,
        newRegistrations,
        monthlyRevenue: paymentStats.totalRevenue || 0,
        totalFineAmount,
        totalRevenue: paymentStats.totalRevenue || 0,
        pendingPaymentsAmount: paymentStats.pendingAmount || 0,
        pendingPaymentsCount: paymentStats.pendingCount || 0,
      },
      upcomingExpirations,
      recentRegistrations,
      recentPayments,
      attendanceSeries,
      revenueByMethod,
      charts: { monthlyRevenue, monthlyRegistrations, dailyAttendance: attendanceSeries, monthlyAttendance,
        memberStatusDistribution, planDistribution, trainerPerformance, paymentStatus },
      filters: range,
    });
  } catch (err) {
    console.error('Admin dashboard error:', err);
    res.status(500).json({ error: 'Failed to load admin dashboard.' });
  }
});

app.get('/api/dashboard/trainer', requireAuth, requireRole('trainer', 'admin'), (req: AuthRequest, res) => {
  try {
    syncMembershipStatusesAndNotify();
    const today = todayISO();
    const in14Days = addDaysISO(today, 14);

    let trainerId = req.user!.trainer_id;
    if (!trainerId && req.user!.role === 'admin' && req.query.trainerId) {
      trainerId = Number(req.query.trainerId);
    }

    const trainerProfile = trainerId
      ? db
          .prepare(
            `SELECT t.id, u.full_name, u.email, u.phone, u.avatar_url, t.specialization, t.experience_years, t.bio
             FROM trainers t JOIN users u ON u.id = t.user_id WHERE t.id = ?`
          )
          .get(trainerId)
      : null;

    if (!trainerProfile) {
      res.status(404).json({ error: 'Trainer profile not found.' });
      return;
    }

    const assignedMembers = db
      .prepare(
        `SELECT m.id, m.member_code, u.full_name, u.email, u.phone, m.age, m.gender,
                m.membership_status, m.membership_end_date, p.name as plan_name,
                (SELECT fp.weight_kg FROM fitness_progress fp WHERE fp.member_id = m.id ORDER BY fp.recorded_date DESC, fp.id DESC LIMIT 1) as latest_weight,
                (SELECT fp.bmi FROM fitness_progress fp WHERE fp.member_id = m.id ORDER BY fp.recorded_date DESC, fp.id DESC LIMIT 1) as latest_bmi
         FROM members m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = m.plan_id
         WHERE m.trainer_id = ?
         ORDER BY u.full_name ASC`
      )
      .all(trainerId);

    const todayAttendance = db
      .prepare(
        `SELECT a.id, a.member_id, a.date, a.check_in_time, a.check_out_time, u.full_name, m.member_code
         FROM attendance a
         JOIN members m ON m.id = a.member_id
         JOIN users u ON u.id = m.user_id
         WHERE m.trainer_id = ? AND a.date = ?
         ORDER BY a.check_in_time DESC`
      )
      .all(trainerId, today);

    const workoutCount = (
      db.prepare(`SELECT COUNT(*) as cnt FROM workout_plans WHERE trainer_id = ?`).get(trainerId) as { cnt: number }
    ).cnt;
    const dietCount = (
      db.prepare(`SELECT COUNT(*) as cnt FROM diet_plans WHERE trainer_id = ?`).get(trainerId) as { cnt: number }
    ).cnt;

    const upcomingExpirations = db
      .prepare(
        `SELECT m.id, m.member_code, u.full_name, p.name as plan_name, m.membership_end_date, m.membership_status
         FROM members m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = m.plan_id
         WHERE m.trainer_id = ?
           AND m.membership_end_date IS NOT NULL
           AND m.membership_end_date <= ?
         ORDER BY m.membership_end_date ASC`
      )
      .all(trainerId, in14Days);

    res.json({
      trainer: trainerProfile,
      kpis: {
        assignedMembers: assignedMembers.length,
        todayAttendance: todayAttendance.length,
        assignedWorkouts: workoutCount,
        assignedDiets: dietCount,
      },
      assignedMembers,
      todayAttendance,
      upcomingExpirations,
    });
  } catch (err) {
    console.error('Trainer dashboard error:', err);
    res.status(500).json({ error: 'Failed to load trainer dashboard.' });
  }
});

app.get('/api/dashboard/member', requireAuth, requireRole('member'), (req: AuthRequest, res) => {
  try {
    syncMembershipStatusesAndNotify();
    const memberId = req.user!.member_id;
    if (!memberId) {
      res.status(404).json({ error: 'Member profile not found.' });
      return;
    }

    const member = db
      .prepare(
        `SELECT m.*, u.full_name, u.email, u.username, u.phone, u.avatar_url,
                p.name as plan_name, p.duration_days as plan_duration, p.price as plan_price, p.benefits as plan_benefits,
                tu.full_name as trainer_name, tu.email as trainer_email, tu.phone as trainer_phone,
                t.specialization as trainer_specialization, t.experience_years as trainer_experience
         FROM members m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = m.plan_id
         LEFT JOIN trainers t ON t.id = m.trainer_id
         LEFT JOIN users tu ON tu.id = t.user_id
         WHERE m.id = ?`
      )
      .get(memberId);

    const payments = db
      .prepare(
        `SELECT py.*, p.name as plan_name
         FROM payments py
         LEFT JOIN membership_plans p ON p.id = py.plan_id
         WHERE py.member_id = ?
         ORDER BY py.payment_date DESC, py.id DESC`
      )
      .all(memberId);

    const workouts = db
      .prepare(
        `SELECT w.*, tu.full_name as trainer_name
         FROM workout_plans w
         JOIN trainers t ON t.id = w.trainer_id
         JOIN users tu ON tu.id = t.user_id
         WHERE w.member_id = ?
         ORDER BY w.is_completed ASC, w.id DESC`
      )
      .all(memberId);

    const diets = db
      .prepare(
        `SELECT d.*, tu.full_name as trainer_name
         FROM diet_plans d
         JOIN trainers t ON t.id = d.trainer_id
         JOIN users tu ON tu.id = t.user_id
         WHERE d.member_id = ?
         ORDER BY CASE d.meal_category
           WHEN 'Breakfast' THEN 1
           WHEN 'Lunch' THEN 2
           WHEN 'Snacks' THEN 3
           ELSE 4 END, d.id DESC`
      )
      .all(memberId);

    const attendance = db
      .prepare(`SELECT * FROM attendance WHERE member_id = ? ORDER BY date DESC LIMIT 30`)
      .all(memberId);
    const attendanceStats = db.prepare(
      `SELECT COUNT(*) AS total_days,
              SUM(CASE WHEN substr(date, 1, 7) = ? THEN 1 ELSE 0 END) AS month_days,
              SUM(CASE WHEN date = ? THEN 1 ELSE 0 END) AS present_today
       FROM attendance WHERE member_id = ?`
    ).get(todayISO().slice(0, 7), todayISO(), memberId);

    const progress = db
      .prepare(`SELECT * FROM fitness_progress WHERE member_id = ? ORDER BY recorded_date ASC, id ASC`)
      .all(memberId);

    const notifications = db
      .prepare(`SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 30`)
      .all(req.user!.id);

    res.json({
      member,
      payments,
      workouts,
      diets,
      attendance,
      attendanceStats,
      progress,
      notifications,
    });
  } catch (err) {
    console.error('Member dashboard error:', err);
    res.status(500).json({ error: 'Failed to load member dashboard.' });
  }
});

// -------------------- MEMBERS MANAGEMENT --------------------

app.get('/api/members', requireAuth, requireRole('admin', 'trainer'), (req: AuthRequest, res) => {
  try {
    syncMembershipStatusesAndNotify();
    const q = String(req.query.q || '').trim().toLowerCase();
    const status = String(req.query.status || '').trim();
    const sortBy = String(req.query.sortBy || 'id');
    const sortDir = String(req.query.sortDir || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    const page = parsePositiveInt(req.query.page, 1);
    const pageSize = Math.min(50, parsePositiveInt(req.query.pageSize, 10));

    const whereClauses: string[] = [];
    const params: (string | number)[] = [];

    if (req.user!.role === 'trainer') {
      whereClauses.push('m.trainer_id = ?');
      params.push(req.user!.trainer_id ?? -1);
    } else if (req.query.trainerId) {
      whereClauses.push('m.trainer_id = ?');
      params.push(Number(req.query.trainerId));
    }

    if (status === 'Expiring Soon') {
      whereClauses.push(`m.membership_status = 'Active' AND m.membership_end_date BETWEEN ? AND ?`);
      params.push(todayISO(), addDaysISO(todayISO(), 7));
    } else if (status === 'Pending Renewal') {
      whereClauses.push(`m.membership_status = 'Pending'`);
    } else if (status && ['Active', 'Expired', 'Pending'].includes(status)) {
      whereClauses.push('m.membership_status = ?');
      params.push(status);
    }

    if (q) {
      whereClauses.push('(lower(u.full_name) LIKE ? OR lower(u.email) LIKE ? OR lower(m.member_code) LIKE ? OR lower(u.phone) LIKE ?)');
      const like = `%${q}%`;
      params.push(like, like, like, like);
    }

    const whereSQL = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const sortColumnMap: Record<string, string> = {
      name: 'u.full_name',
      joining_date: 'm.joining_date',
      membership_end_date: 'm.membership_end_date',
      status: 'm.membership_status',
      id: 'm.id',
    };
    const orderCol = sortColumnMap[sortBy] || 'm.id';

    const countRow = db
      .prepare(`SELECT COUNT(*) as total FROM members m JOIN users u ON u.id = m.user_id ${whereSQL}`)
      .get(...params) as { total: number };

    const offset = (page - 1) * pageSize;
    const rows = db
      .prepare(
        `SELECT m.*, u.full_name, u.email, u.username, u.phone, u.avatar_url,
                p.name as plan_name, p.price as plan_price, p.duration_days as plan_duration,
                tu.full_name as trainer_name,
                COALESCE((SELECT py.status FROM payments py WHERE py.member_id = m.id ORDER BY py.id DESC LIMIT 1), 'Unpaid') as payment_status,
                (SELECT h.renewal_date FROM membership_history h WHERE h.member_id = m.id ORDER BY h.id DESC LIMIT 1) as last_renewal_date
         FROM members m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = m.plan_id
         LEFT JOIN trainers t ON t.id = m.trainer_id
         LEFT JOIN users tu ON tu.id = t.user_id
         ${whereSQL}
         ORDER BY ${orderCol} ${sortDir}
         LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset)
      .map((member: any) => ({
        ...member,
        membership_status: member.membership_status === 'Pending'
          ? 'Pending Renewal'
          : member.membership_status === 'Expired' || (member.membership_end_date && member.membership_end_date < todayISO())
            ? 'Expired'
            : member.membership_end_date && member.membership_end_date <= addDaysISO(todayISO(), 7)
              ? 'Expiring Soon'
              : 'Active',
      }));

    res.json({
      items: rows,
      total: countRow.total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(countRow.total / pageSize)),
    });
  } catch (err) {
    console.error('List members error:', err);
    res.status(500).json({ error: 'Failed to load members.' });
  }
});

app.get('/api/members/me/qr', requireAuth, (req: AuthRequest, res) => {
  if (req.user!.role !== 'member' || !req.user!.member_id) {
    res.status(403).json({ error: 'Member QR passes are available to member accounts.' });
    return;
  }
  const member = db.prepare(
    `SELECT m.member_code, m.qr_token, p.name as plan_name, m.membership_start_date, m.membership_end_date,
      CASE WHEN m.membership_end_date < date('now') OR m.membership_status = 'Expired' THEN 'Expired'
        WHEN m.membership_status = 'Pending' THEN 'Pending Renewal'
        WHEN m.membership_end_date <= date('now', '+7 day') THEN 'Expiring Soon' ELSE 'Active' END as membership_status,
      COALESCE((SELECT py.status FROM payments py WHERE py.member_id = m.id ORDER BY py.id DESC LIMIT 1), 'Unpaid') as payment_status,
      (SELECT h.renewal_date FROM membership_history h WHERE h.member_id = m.id ORDER BY h.id DESC LIMIT 1) as last_renewal_date
     FROM members m LEFT JOIN membership_plans p ON p.id = m.plan_id WHERE m.id = ?`
  ).get(req.user!.member_id) as
    | { member_code: string; qr_token: string; plan_name: string | null; membership_start_date: string | null; membership_end_date: string | null; membership_status: string; payment_status: string; last_renewal_date: string | null }
    | undefined;
  if (!member?.qr_token) {
    res.status(404).json({ error: 'Member QR pass was not found.' });
    return;
  }
  res.json(member);
});

app.get('/api/members/:id/qr', requireAuth, requireRole('admin'), (req, res) => {
  const member = db.prepare(`SELECT m.id, m.member_code, m.qr_token, u.full_name FROM members m JOIN users u ON u.id = m.user_id WHERE m.id = ?`).get(Number(req.params.id));
  if (!member) { res.status(404).json({ error: 'Member was not found.' }); return; }
  res.json(member);
});

app.post('/api/members', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const {
      full_name,
      email,
      phone,
      password,
      age,
      gender,
      address,
      joining_date,
      trainer_id,
      plan_id,
    } = req.body ?? {};

    if (!full_name || !email) {
      res.status(400).json({ error: 'Member name and email are required.' });
      return;
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const existing = db.prepare(`SELECT id FROM users WHERE lower(email) = ?`).get(cleanEmail);
    if (existing) {
      res.status(409).json({ error: 'A user with this email already exists.' });
      return;
    }

    const usernameBase = cleanEmail.split('@')[0].replace(/[^a-z0-9._-]/g, '');
    const username = `${usernameBase}${crypto.randomInt(10, 99)}`;
    const rawPass = password && String(password).length >= 6 ? String(password) : 'Member@123';
    const joinDate = joining_date || todayISO();

    let startDate: string | null = null;
    let endDate: string | null = null;
    let status: 'Active' | 'Pending' = 'Pending';

    if (plan_id) {
      const plan = db.prepare(`SELECT id, duration_days, name, is_active FROM membership_plans WHERE id = ?`).get(Number(plan_id)) as
        | { id: number; duration_days: number; name: string; is_active: number }
        | undefined;
      if (!plan || !plan.is_active) {
        res.status(400).json({ error: 'Select an active membership plan.' });
        return;
      }
      if (plan) {
        startDate = joinDate;
        endDate = addDaysISO(joinDate, plan.duration_days);
        status = 'Active';
      }
    }

    db.exec('BEGIN');
    try {
      const uRes = db
        .prepare(
          `INSERT INTO users (email, username, password_hash, role, full_name, phone) VALUES (?, ?, ?, 'member', ?, ?)`
        )
        .run(cleanEmail, username, hashPassword(rawPass), String(full_name).trim(), String(phone || '').trim());
      const userId = Number(uRes.lastInsertRowid);
      const memberCode = generateMemberCode();

      const mRes = db
        .prepare(
          `INSERT INTO members (user_id, member_code, age, gender, address, joining_date, trainer_id, plan_id, membership_start_date, membership_end_date, qr_token, membership_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          userId,
          memberCode,
          Math.max(14, Math.min(100, Number(age) || 25)),
          ['Male', 'Female', 'Other'].includes(gender) ? gender : 'Other',
          String(address || '').trim(),
          joinDate,
          trainer_id ? Number(trainer_id) : null,
          plan_id ? Number(plan_id) : null,
          startDate,
          endDate,
          crypto.randomUUID(),
          status
        );

      if (plan_id && startDate && endDate) {
        db.prepare(`INSERT INTO membership_history (member_id, plan_id, start_date, end_date, renewal_date) VALUES (?, ?, ?, ?, ?)`).run(
          Number(mRes.lastInsertRowid), Number(plan_id), startDate, endDate, startDate
        );
      }

      createNotification(
        userId,
        'Membership Profile Created',
        `Welcome ${String(full_name).trim()}! Your member ID is ${memberCode}.`,
        'membership'
      );

      db.exec('COMMIT');
      res.status(201).json({ id: Number(mRes.lastInsertRowid), member_code: memberCode });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch (err) {
    console.error('Create member error:', err);
    res.status(500).json({ error: 'Failed to create member.' });
  }
});

app.patch('/api/members/:id', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const memberId = Number(req.params.id);
    const existing = db.prepare(`SELECT user_id FROM members WHERE id = ?`).get(memberId) as
      | { user_id: number }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }

    const { full_name, email, phone, age, gender, address, joining_date, trainer_id, membership_status } =
      req.body ?? {};

    db.exec('BEGIN');
    try {
      if (full_name || email || phone !== undefined) {
        const userCur = db.prepare(`SELECT full_name, email, phone FROM users WHERE id = ?`).get(existing.user_id) as {
          full_name: string;
          email: string;
          phone: string;
        };
        db.prepare(`UPDATE users SET full_name = ?, email = ?, phone = ? WHERE id = ?`).run(
          full_name ? String(full_name).trim() : userCur.full_name,
          email ? String(email).trim().toLowerCase() : userCur.email,
          phone !== undefined ? String(phone).trim() : userCur.phone,
          existing.user_id
        );
      }

      const memCur = db.prepare(`SELECT * FROM members WHERE id = ?`).get(memberId) as Record<string, any>;
      const validStatus = ['Active', 'Expired', 'Pending'].includes(membership_status)
        ? membership_status
        : memCur.membership_status;

      db.prepare(
        `UPDATE members SET age = ?, gender = ?, address = ?, joining_date = ?, trainer_id = ?, membership_status = ? WHERE id = ?`
      ).run(
        age ? Math.max(14, Math.min(100, Number(age))) : memCur.age,
        ['Male', 'Female', 'Other'].includes(gender) ? gender : memCur.gender,
        address !== undefined ? String(address).trim() : memCur.address,
        joining_date || memCur.joining_date,
        trainer_id === '' || trainer_id === null ? null : trainer_id ? Number(trainer_id) : memCur.trainer_id,
        validStatus,
        memberId
      );

      db.exec('COMMIT');
      res.json({ ok: true });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch (err) {
    console.error('Update member error:', err);
    res.status(500).json({ error: 'Failed to update member.' });
  }
});

app.delete('/api/members/:id', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const memberId = Number(req.params.id);
    const existing = db.prepare(`SELECT user_id FROM members WHERE id = ?`).get(memberId) as
      | { user_id: number }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }
    db.prepare(`DELETE FROM users WHERE id = ?`).run(existing.user_id);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete member error:', err);
    res.status(500).json({ error: 'Failed to delete member.' });
  }
});

app.post('/api/members/:id/assign-trainer', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const memberId = Number(req.params.id);
    const { trainer_id } = req.body ?? {};
    const member = db.prepare(`SELECT user_id FROM members WHERE id = ?`).get(memberId) as
      | { user_id: number }
      | undefined;
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }

    if (!trainer_id) {
      db.prepare(`UPDATE members SET trainer_id = NULL WHERE id = ?`).run(memberId);
      res.json({ ok: true });
      return;
    }

    const trainer = db
      .prepare(`SELECT t.id, u.full_name FROM trainers t JOIN users u ON u.id = t.user_id WHERE t.id = ?`)
      .get(Number(trainer_id)) as { id: number; full_name: string } | undefined;
    if (!trainer) {
      res.status(404).json({ error: 'Trainer not found.' });
      return;
    }

    db.prepare(`UPDATE members SET trainer_id = ? WHERE id = ?`).run(trainer.id, memberId);
    createNotification(
      member.user_id,
      'Trainer Assigned',
      `${trainer.full_name} has been assigned as your personal trainer.`,
      'general'
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('Assign trainer error:', err);
    res.status(500).json({ error: 'Failed to assign trainer.' });
  }
});

app.post('/api/members/:id/assign-plan', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const memberId = Number(req.params.id);
    const { plan_id, start_date } = req.body ?? {};
    const member = db.prepare(`SELECT user_id FROM members WHERE id = ?`).get(memberId) as
      | { user_id: number }
      | undefined;
    const plan = db
      .prepare(`SELECT id, name, duration_days, price, is_active FROM membership_plans WHERE id = ?`)
      .get(Number(plan_id)) as { id: number; name: string; duration_days: number; price: number; is_active: number } | undefined;

    if (!member || !plan) {
      res.status(404).json({ error: 'Member or membership plan not found.' });
      return;
    }
    if (!plan.is_active) {
      res.status(400).json({ error: 'This plan is inactive and cannot be assigned.' });
      return;
    }

    const start = start_date || todayISO();
    const end = addDaysISO(start, plan.duration_days);

    db.exec('BEGIN');
    try {
    db.prepare(
      `UPDATE members
       SET plan_id = ?, membership_start_date = ?, membership_end_date = ?, membership_status = 'Active'
       WHERE id = ?`
    ).run(plan.id, start, end, memberId);
    db.prepare(`INSERT INTO membership_history (member_id, plan_id, start_date, end_date, renewal_date) VALUES (?, ?, ?, ?, ?)`).run(memberId, plan.id, start, end, start);

    createNotification(
      member.user_id,
      'Membership Plan Assigned',
      `Your ${plan.name} plan is active from ${start} to ${end}.`,
      'membership'
    );

    db.exec('COMMIT');

    res.json({ start_date: start, end_date: end, status: 'Active' });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch (err) {
    console.error('Assign plan error:', err);
    res.status(500).json({ error: 'Failed to assign membership plan.' });
  }
});

app.post('/api/members/:id/renew', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const memberId = Number(req.params.id);
    const { plan_id, payment_method, transaction_id } = req.body ?? {};
    const member = db.prepare(`SELECT * FROM members WHERE id = ?`).get(memberId) as Record<string, any> | undefined;
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }

    const chosenPlanId = plan_id ? Number(plan_id) : member.plan_id;
    const plan = db
      .prepare(`SELECT id, name, duration_days, price, is_active FROM membership_plans WHERE id = ?`)
      .get(chosenPlanId) as { id: number; name: string; duration_days: number; price: number; is_active: number } | undefined;

    if (!plan) {
      res.status(400).json({ error: 'Please select a valid membership plan to renew.' });
      return;
    }
    if (!plan.is_active) {
      res.status(400).json({ error: 'This plan is inactive and cannot be renewed.' });
      return;
    }
    if (!['Cash', 'UPI', 'Card'].includes(payment_method) || !String(transaction_id || '').trim()) {
      res.status(400).json({ error: 'Choose a payment method and enter a payment reference for the renewal.' });
      return;
    }

    const today = todayISO();
    const newStart =
      member.membership_status === 'Active' && member.membership_end_date && member.membership_end_date >= today
        ? addDaysISO(member.membership_end_date, 1)
        : today;
    const newEnd = addDaysISO(newStart, plan.duration_days);

    db.exec('BEGIN');
    try {
    db.prepare(
      `UPDATE members
       SET plan_id = ?, membership_start_date = ?, membership_end_date = ?, membership_status = 'Active'
       WHERE id = ?`
    ).run(plan.id, newStart, newEnd, memberId);

    const receiptNumber = generateReceiptNumber();
    const paymentRes = db.prepare(
      `INSERT INTO payments (member_id, plan_id, amount, payment_date, payment_method, transaction_id, status, receipt_number, notes)
       VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?, 'Membership renewal awaiting payment confirmation')`
    ).run(memberId, plan.id, plan.price, today, payment_method, String(transaction_id).trim(), receiptNumber);
    db.prepare(`INSERT INTO membership_history (member_id, plan_id, start_date, end_date, renewal_date, payment_id) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(memberId, plan.id, newStart, newEnd, today, Number(paymentRes.lastInsertRowid));

    createNotification(
      member.user_id,
      'Membership Renewed',
      `Your ${plan.name} membership has been renewed and is valid through ${newEnd}.`,
      'membership'
    );

    db.exec('COMMIT');

    res.json({ start_date: newStart, end_date: newEnd, status: 'Active', payment_status: 'Pending', receipt_number: receiptNumber });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch (err) {
    console.error('Renew error:', err);
    res.status(500).json({ error: 'Failed to renew membership.' });
  }
});

// -------------------- TRAINERS MANAGEMENT --------------------

app.get('/api/trainers', requireAuth, (_req, res) => {
  try {
    const rows = db
      .prepare(
        `SELECT t.*, u.full_name, u.email, u.username, u.phone, u.avatar_url,
                (SELECT COUNT(*) FROM members m WHERE m.trainer_id = t.id) as assigned_count
         FROM trainers t
         JOIN users u ON u.id = t.user_id
         ORDER BY t.id DESC`
      )
      .all();
    res.json({ items: rows });
  } catch (err) {
    console.error('List trainers error:', err);
    res.status(500).json({ error: 'Failed to load trainers.' });
  }
});

app.post('/api/trainers', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const { full_name, email, phone, password, specialization, experience_years, salary, bio } = req.body ?? {};
    if (!full_name || !email || !specialization) {
      res.status(400).json({ error: 'Trainer name, email, and specialization are required.' });
      return;
    }

    const cleanEmail = String(email).trim().toLowerCase();
    if (db.prepare(`SELECT id FROM users WHERE lower(email) = ?`).get(cleanEmail)) {
      res.status(409).json({ error: 'Email is already registered.' });
      return;
    }

    const username = `${cleanEmail.split('@')[0].replace(/[^a-z0-9._-]/g, '')}${crypto.randomInt(10, 99)}`;
    const rawPass = password && String(password).length >= 6 ? String(password) : 'Trainer@123';

    db.exec('BEGIN');
    try {
      const uRes = db
        .prepare(
          `INSERT INTO users (email, username, password_hash, role, full_name, phone) VALUES (?, ?, ?, 'trainer', ?, ?)`
        )
        .run(cleanEmail, username, hashPassword(rawPass), String(full_name).trim(), String(phone || '').trim());
      const tRes = db
        .prepare(
          `INSERT INTO trainers (user_id, specialization, experience_years, salary, bio) VALUES (?, ?, ?, ?, ?)`
        )
        .run(
          Number(uRes.lastInsertRowid),
          String(specialization).trim(),
          Math.max(0, Number(experience_years) || 1),
          Math.max(0, Number(salary) || 0),
          String(bio || '').trim()
        );
      db.exec('COMMIT');
      res.status(201).json({ id: Number(tRes.lastInsertRowid) });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch (err) {
    console.error('Create trainer error:', err);
    res.status(500).json({ error: 'Failed to add trainer.' });
  }
});

app.patch('/api/trainers/:id', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const trainerId = Number(req.params.id);
    const existing = db.prepare(`SELECT * FROM trainers WHERE id = ?`).get(trainerId) as
      | Record<string, any>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Trainer not found.' });
      return;
    }

    const { full_name, email, phone, specialization, experience_years, salary, bio } = req.body ?? {};
    const uCur = db.prepare(`SELECT full_name, email, phone FROM users WHERE id = ?`).get(existing.user_id) as {
      full_name: string;
      email: string;
      phone: string;
    };

    db.exec('BEGIN');
    try {
      db.prepare(`UPDATE users SET full_name = ?, email = ?, phone = ? WHERE id = ?`).run(
        full_name ? String(full_name).trim() : uCur.full_name,
        email ? String(email).trim().toLowerCase() : uCur.email,
        phone !== undefined ? String(phone).trim() : uCur.phone,
        existing.user_id
      );

      db.prepare(`UPDATE trainers SET specialization = ?, experience_years = ?, salary = ?, bio = ? WHERE id = ?`).run(
        specialization ? String(specialization).trim() : existing.specialization,
        experience_years !== undefined ? Math.max(0, Number(experience_years)) : existing.experience_years,
        salary !== undefined ? Math.max(0, Number(salary)) : existing.salary,
        bio !== undefined ? String(bio).trim() : existing.bio,
        trainerId
      );
      db.exec('COMMIT');
      res.json({ ok: true });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch (err) {
    console.error('Update trainer error:', err);
    res.status(500).json({ error: 'Failed to update trainer.' });
  }
});

app.delete('/api/trainers/:id', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const trainerId = Number(req.params.id);
    const existing = db.prepare(`SELECT user_id FROM trainers WHERE id = ?`).get(trainerId) as
      | { user_id: number }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Trainer not found.' });
      return;
    }
    db.prepare(`DELETE FROM users WHERE id = ?`).run(existing.user_id);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete trainer error:', err);
    res.status(500).json({ error: 'Failed to delete trainer.' });
  }
});

// -------------------- MEMBERSHIP PLANS --------------------

app.get('/api/plans', requireAuth, (req: AuthRequest, res) => {
  try {
    const rows = db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM members m WHERE m.plan_id = p.id AND m.membership_status = 'Active') as active_subscribers
         FROM membership_plans p ${req.user!.role === 'admin' ? '' : 'WHERE p.is_active = 1'}
         ORDER BY p.duration_days ASC`
      )
      .all();
    res.json({ items: rows });
  } catch (err) {
    console.error('List plans error:', err);
    res.status(500).json({ error: 'Failed to load membership plans.' });
  }
});

app.post('/api/plans', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const { name, duration_days, price, benefits, description, is_active } = req.body ?? {};
    if (!name || !duration_days || price === undefined) {
      res.status(400).json({ error: 'Plan name, duration days, and price are required.' });
      return;
    }
    const r = db
      .prepare(`INSERT INTO membership_plans (name, duration_days, price, benefits, description, is_active) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(
        String(name).trim(),
        Math.max(1, Number(duration_days)),
        Math.max(0, Number(price)),
        String(benefits || '').trim(),
        String(description || '').trim(),
        is_active === 0 ? 0 : 1
      );
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  } catch (err) {
    console.error('Create plan error:', err);
    res.status(500).json({ error: 'Failed to create membership plan (name must be unique).' });
  }
});

app.patch('/api/plans/:id', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const planId = Number(req.params.id);
    const existing = db.prepare(`SELECT * FROM membership_plans WHERE id = ?`).get(planId) as
      | Record<string, any>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Membership plan not found.' });
      return;
    }
    const { name, duration_days, price, benefits, description, is_active } = req.body ?? {};
    db.prepare(`UPDATE membership_plans SET name = ?, duration_days = ?, price = ?, benefits = ?, description = ?, is_active = ? WHERE id = ?`).run(
      name ? String(name).trim() : existing.name,
      duration_days ? Math.max(1, Number(duration_days)) : existing.duration_days,
      price !== undefined ? Math.max(0, Number(price)) : existing.price,
      benefits !== undefined ? String(benefits).trim() : existing.benefits,
      description !== undefined ? String(description).trim() : existing.description,
      is_active === undefined ? existing.is_active : is_active ? 1 : 0,
      planId
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('Update plan error:', err);
    res.status(500).json({ error: 'Failed to update membership plan.' });
  }
});

app.delete('/api/plans/:id', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const planId = Number(req.params.id);
    const exists = db.prepare(`SELECT id FROM membership_plans WHERE id = ?`).get(planId);
    if (!exists) {
      res.status(404).json({ error: 'Membership plan not found.' });
      return;
    }
    const used = db.prepare(`SELECT (SELECT COUNT(*) FROM members WHERE plan_id = ?) + (SELECT COUNT(*) FROM membership_history WHERE plan_id = ?) as count`).get(planId, planId) as { count: number };
    if (used.count > 0) {
      res.status(409).json({ error: 'This plan is assigned to members. Deactivate it instead.' });
      return;
    }
    db.prepare(`DELETE FROM membership_plans WHERE id = ?`).run(planId);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete plan error:', err);
    res.status(500).json({ error: 'Failed to delete plan.' });
  }
});

// -------------------- PAYMENTS & RECEIPTS --------------------

app.get('/api/payments', requireAuth, requireRole('admin', 'member'), (req: AuthRequest, res) => {
  try {
    const q = String(req.query.q || '').trim().toLowerCase();
    const status = String(req.query.status || '').trim();
    const method = String(req.query.method || '').trim();
    const page = parsePositiveInt(req.query.page, 1);
    const pageSize = Math.min(50, parsePositiveInt(req.query.pageSize, 12));

    const whereClauses: string[] = [];
    const params: (string | number)[] = [];

    if (req.user!.role === 'member') {
      whereClauses.push('py.member_id = ?');
      params.push(req.user!.member_id ?? -1);
    }

    if (status && ['Pending', 'Completed'].includes(status)) {
      whereClauses.push('py.status = ?');
      params.push(status);
    }
    if (method && ['Cash', 'UPI', 'Card'].includes(method)) {
      whereClauses.push('py.payment_method = ?');
      params.push(method);
    }
    if (q) {
      whereClauses.push('(lower(u.full_name) LIKE ? OR lower(py.transaction_id) LIKE ? OR lower(py.receipt_number) LIKE ?)');
      const like = `%${q}%`;
      params.push(like, like, like);
    }

    const whereSQL = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const totalRow = db
      .prepare(
        `SELECT COUNT(*) as total
         FROM payments py
         JOIN members m ON m.id = py.member_id
         JOIN users u ON u.id = m.user_id
         ${whereSQL}`
      )
      .get(...params) as { total: number };

    const items = db
      .prepare(
        `SELECT py.*, u.full_name as member_name, u.email as member_email, m.member_code,
                p.name as plan_name, cu.full_name as confirmed_by_name
         FROM payments py
         JOIN members m ON m.id = py.member_id
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = py.plan_id
         LEFT JOIN users cu ON cu.id = py.confirmed_by
         ${whereSQL}
         ORDER BY py.payment_date DESC, py.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, (page - 1) * pageSize);

    const scopeClauses: string[] = [];
    const scopeParams: (string | number)[] = [];
    if (req.user!.role === 'member') {
      scopeClauses.push('py.member_id = ?');
      scopeParams.push(req.user!.member_id ?? -1);
    }
    const scopeSQL = scopeClauses.length ? `WHERE ${scopeClauses.join(' AND ')}` : '';

    const summary = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN py.status = 'Completed' THEN py.amount ELSE 0 END), 0) as total_completed,
           COALESCE(SUM(CASE WHEN py.status = 'Pending' THEN py.amount ELSE 0 END), 0) as total_pending
         FROM payments py
         ${scopeSQL}`
      )
      .get(...scopeParams);

    res.json({
      items,
      total: totalRow.total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(totalRow.total / pageSize)),
      summary,
    });
  } catch (err) {
    console.error('List payments error:', err);
    res.status(500).json({ error: 'Failed to load payments.' });
  }
});

app.post('/api/payments', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const { member_id, plan_id, amount, payment_date, payment_method, transaction_id, notes } = req.body ?? {};
    if (!member_id || amount === undefined || !payment_method || !transaction_id) {
      res.status(400).json({ error: 'Member, amount, payment method, and transaction ID are required.' });
      return;
    }
    if (!['Cash', 'UPI', 'Card'].includes(payment_method)) {
      res.status(400).json({ error: 'Payment method must be Cash, UPI, or Card.' });
      return;
    }

    const member = db.prepare(`SELECT id, user_id FROM members WHERE id = ?`).get(Number(member_id)) as
      | { id: number; user_id: number }
      | undefined;
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }

    const receiptNumber = generateReceiptNumber();
    const cleanAmount = Math.max(0.01, Number(amount));
    const payDate = payment_date || todayISO();

    // Payments always start as Pending until explicitly confirmed by Admin
    const r = db
      .prepare(
        `INSERT INTO payments (member_id, plan_id, amount, payment_date, payment_method, transaction_id, status, receipt_number, notes)
         VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`
      )
      .run(
        member.id,
        plan_id ? Number(plan_id) : null,
        cleanAmount,
        payDate,
        payment_method,
        String(transaction_id).trim(),
        receiptNumber,
        String(notes || '').trim()
      );

    createNotification(
      member.user_id,
      'Payment Recorded (Pending Confirmation)',
      `Payment of ${formatCurrency(cleanAmount)} via ${payment_method} (${String(transaction_id).trim()}) is recorded and awaiting confirmation.`,
      'payment'
    );

    res.status(201).json({ id: Number(r.lastInsertRowid), receipt_number: receiptNumber, status: 'Pending' });
  } catch (err) {
    console.error('Record payment error:', err);
    res.status(500).json({ error: 'Failed to record payment.' });
  }
});

app.patch('/api/payments/:id/confirm', requireAuth, requireRole('admin'), (req: AuthRequest, res) => {
  try {
    const paymentId = Number(req.params.id);
    const payment = db.prepare(`SELECT * FROM payments WHERE id = ?`).get(paymentId) as Record<string, any> | undefined;
    if (!payment) {
      res.status(404).json({ error: 'Payment record not found.' });
      return;
    }
    if (payment.status === 'Completed') {
      res.status(400).json({ error: 'Payment is already confirmed.' });
      return;
    }

    const member = db.prepare(`SELECT * FROM members WHERE id = ?`).get(payment.member_id) as Record<string, any>;

    db.exec('BEGIN');
    try {
      db.prepare(
        `UPDATE payments SET status = 'Completed', confirmed_by = ?, confirmed_at = ? WHERE id = ?`
      ).run(req.user!.id, new Date().toISOString(), paymentId);

      // If linked to a plan, activate or extend membership
      if (payment.plan_id) {
        const alreadyRecorded = db.prepare(`SELECT id FROM membership_history WHERE payment_id = ?`).get(paymentId);
        const plan = db
          .prepare(`SELECT id, name, duration_days FROM membership_plans WHERE id = ?`)
          .get(payment.plan_id) as { id: number; name: string; duration_days: number } | undefined;
        if (plan && !alreadyRecorded) {
          const today = todayISO();
          const baseDate =
            member.membership_status === 'Active' && member.membership_end_date && member.membership_end_date >= today
              ? addDaysISO(member.membership_end_date, 1)
              : today;
          const startDate = baseDate;
          const endDate = addDaysISO(startDate, plan.duration_days);

          db.prepare(
            `UPDATE members
             SET plan_id = ?, membership_start_date = ?, membership_end_date = ?, membership_status = 'Active'
             WHERE id = ?`
          ).run(plan.id, startDate, endDate, member.id);
          db.prepare(`INSERT INTO membership_history (member_id, plan_id, start_date, end_date, renewal_date, payment_id) VALUES (?, ?, ?, ?, ?, ?)`)
            .run(member.id, plan.id, startDate, endDate, today, paymentId);
        }
      }

      createNotification(
        member.user_id,
        'Payment Confirmed',
        `Your payment of ${formatCurrency(payment.amount)} (Receipt ${payment.receipt_number}) has been confirmed.`,
        'payment'
      );

      db.exec('COMMIT');
      res.json({ ok: true, status: 'Completed' });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch (err) {
    console.error('Confirm payment error:', err);
    res.status(500).json({ error: 'Failed to confirm payment.' });
  }
});

app.get('/api/payments/:id/receipt', requireAuth, requireRole('admin', 'member'), (req: AuthRequest, res) => {
  try {
    const paymentId = Number(req.params.id);
    const receipt = db
      .prepare(
        `SELECT py.*, u.full_name as member_name, u.email as member_email, u.phone as member_phone,
                m.member_code, m.address as member_address,
                p.name as plan_name, p.duration_days as plan_duration,
                cu.full_name as confirmed_by_name
         FROM payments py
         JOIN members m ON m.id = py.member_id
         JOIN users u ON u.id = m.user_id
         LEFT JOIN membership_plans p ON p.id = py.plan_id
         LEFT JOIN users cu ON cu.id = py.confirmed_by
         WHERE py.id = ?`
      )
      .get(paymentId) as Record<string, any> | undefined;

    if (!receipt) {
      res.status(404).json({ error: 'Receipt not found.' });
      return;
    }

    if (req.user!.role === 'member' && receipt.member_id !== req.user!.member_id) {
      res.status(403).json({ error: 'Access denied to this receipt.' });
      return;
    }

    res.json({ receipt });
  } catch (err) {
    console.error('Receipt error:', err);
    res.status(500).json({ error: 'Failed to load receipt.' });
  }
});

app.get('/api/fines', requireAuth, requireRole('admin', 'member'), (req: AuthRequest, res) => {
  try {
    const scope = req.user!.role === 'member' ? 'WHERE f.member_id = ?' : '';
    const rows = db.prepare(
      `SELECT f.*, u.full_name as member_name, m.member_code FROM fines f
       JOIN members m ON m.id = f.member_id JOIN users u ON u.id = m.user_id
       ${scope} ORDER BY f.issued_at DESC, f.id DESC LIMIT 200`
    ).all(...(req.user!.role === 'member' ? [req.user!.member_id ?? -1] : []));
    res.json({ items: rows });
  } catch (err) {
    console.error('List fines error:', err);
    res.status(500).json({ error: 'Failed to load fines.' });
  }
});

app.post('/api/fines', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const memberId = Number(req.body?.member_id);
    const amount = Number(req.body?.amount);
    const reason = String(req.body?.reason || '').trim();
    const member = db.prepare(`SELECT m.id, m.user_id FROM members m WHERE m.id = ?`).get(memberId) as { id: number; user_id: number } | undefined;
    if (!member || !Number.isFinite(amount) || amount <= 0 || reason.length < 3) {
      res.status(400).json({ error: 'Select a member and provide a positive fine amount and reason.' });
      return;
    }
    const result = db.prepare(`INSERT INTO fines (member_id, amount, reason, issued_by) VALUES (?, ?, ?, ?)`).run(memberId, amount, reason, (req as AuthRequest).user!.id);
    createNotification(member.user_id, 'Gym Fine Issued', `A fine of ${formatCurrency(amount)} was added: ${reason}`, 'general');
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  } catch (err) {
    console.error('Create fine error:', err);
    res.status(500).json({ error: 'Failed to record fine.' });
  }
});

app.patch('/api/fines/:id', requireAuth, requireRole('admin'), (req, res) => {
  try {
    const status = String(req.body?.status || '');
    if (!['Paid', 'Waived'].includes(status)) {
      res.status(400).json({ error: 'Fine status must be Paid or Waived.' });
      return;
    }
    const result = db.prepare(`UPDATE fines SET status = ?, paid_at = CASE WHEN ? = 'Paid' THEN datetime('now') ELSE paid_at END WHERE id = ? AND status = 'Pending'`).run(status, status, Number(req.params.id));
    if (!result.changes) {
      res.status(404).json({ error: 'Pending fine not found.' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('Update fine error:', err);
    res.status(500).json({ error: 'Failed to update fine.' });
  }
});

// -------------------- WORKOUT PLANS --------------------

app.get('/api/workouts', requireAuth, (req: AuthRequest, res) => {
  try {
    const memberFilter = req.query.memberId ? Number(req.query.memberId) : null;
    const whereClauses: string[] = [];
    const params: (string | number)[] = [];

    if (req.user!.role === 'member') {
      whereClauses.push('w.member_id = ?');
      params.push(req.user!.member_id ?? -1);
    } else if (req.user!.role === 'trainer') {
      whereClauses.push('m.trainer_id = ?');
      params.push(req.user!.trainer_id ?? -1);
      if (memberFilter) {
        whereClauses.push('w.member_id = ?');
        params.push(memberFilter);
      }
    } else if (memberFilter) {
      whereClauses.push('w.member_id = ?');
      params.push(memberFilter);
    }

    const whereSQL = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT w.*, mu.full_name as member_name, m.member_code, tu.full_name as trainer_name
         FROM workout_plans w
         JOIN members m ON m.id = w.member_id
         JOIN users mu ON mu.id = m.user_id
         JOIN trainers t ON t.id = w.trainer_id
         JOIN users tu ON tu.id = t.user_id
         ${whereSQL}
         ORDER BY w.is_completed ASC, w.id DESC`
      )
      .all(...params);
    res.json({ items: rows });
  } catch (err) {
    console.error('List workouts error:', err);
    res.status(500).json({ error: 'Failed to load workout plans.' });
  }
});

app.post('/api/workouts', requireAuth, requireRole('trainer', 'admin'), (req: AuthRequest, res) => {
  try {
    const { member_id, title, goal, exercise_name, sets, repetitions, duration_minutes, rest_seconds, schedule_day } =
      req.body ?? {};
    if (!member_id || !title || !exercise_name) {
      res.status(400).json({ error: 'Member, plan title, and exercise name are required.' });
      return;
    }

    const member = db.prepare(`SELECT id, user_id, trainer_id FROM members WHERE id = ?`).get(Number(member_id)) as
      | { id: number; user_id: number; trainer_id: number | null }
      | undefined;
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }

    if (req.user!.role === 'trainer' && member.trainer_id !== req.user!.trainer_id) {
      res.status(403).json({ error: 'You can only create workout plans for your assigned members.' });
      return;
    }

    const trainerId = req.user!.trainer_id || member.trainer_id;
    if (!trainerId) {
      res.status(400).json({ error: 'Member must have an assigned trainer before assigning a workout plan.' });
      return;
    }

    const r = db
      .prepare(
        `INSERT INTO workout_plans (member_id, trainer_id, title, goal, exercise_name, sets, repetitions, duration_minutes, rest_seconds, schedule_day)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        member.id,
        trainerId,
        String(title).trim(),
        String(goal || '').trim(),
        String(exercise_name).trim(),
        Math.max(1, Number(sets) || 3),
        String(repetitions || '10-12').trim(),
        Math.max(1, Number(duration_minutes) || 30),
        Math.max(10, Number(rest_seconds) || 60),
        String(schedule_day || 'Monday').trim()
      );

    createNotification(
      member.user_id,
      'Workout Plan Assigned',
      `New exercise "${String(exercise_name).trim()}" added under "${String(title).trim()}".`,
      'workout'
    );

    res.status(201).json({ id: Number(r.lastInsertRowid) });
  } catch (err) {
    console.error('Create workout error:', err);
    res.status(500).json({ error: 'Failed to create workout plan.' });
  }
});

app.patch('/api/workouts/:id', requireAuth, requireRole('trainer', 'admin'), (req: AuthRequest, res) => {
  try {
    const workoutId = Number(req.params.id);
    const existing = db
      .prepare(
        `SELECT w.*, m.user_id as member_user_id, m.trainer_id as member_trainer_id
         FROM workout_plans w JOIN members m ON m.id = w.member_id WHERE w.id = ?`
      )
      .get(workoutId) as Record<string, any> | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Workout plan not found.' });
      return;
    }
    if (req.user!.role === 'trainer' && existing.member_trainer_id !== req.user!.trainer_id) {
      res.status(403).json({ error: 'Not authorized to modify this workout plan.' });
      return;
    }

    const { title, goal, exercise_name, sets, repetitions, duration_minutes, rest_seconds, schedule_day } =
      req.body ?? {};

    db.prepare(
      `UPDATE workout_plans
       SET title = ?, goal = ?, exercise_name = ?, sets = ?, repetitions = ?, duration_minutes = ?, rest_seconds = ?, schedule_day = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      title ? String(title).trim() : existing.title,
      goal !== undefined ? String(goal).trim() : existing.goal,
      exercise_name ? String(exercise_name).trim() : existing.exercise_name,
      sets ? Math.max(1, Number(sets)) : existing.sets,
      repetitions ? String(repetitions).trim() : existing.repetitions,
      duration_minutes ? Math.max(1, Number(duration_minutes)) : existing.duration_minutes,
      rest_seconds ? Math.max(10, Number(rest_seconds)) : existing.rest_seconds,
      schedule_day ? String(schedule_day).trim() : existing.schedule_day,
      workoutId
    );

    createNotification(
      existing.member_user_id,
      'Workout Plan Updated',
      `Your workout plan "${title ? String(title).trim() : existing.title}" has been updated.`,
      'workout'
    );

    res.json({ ok: true });
  } catch (err) {
    console.error('Update workout error:', err);
    res.status(500).json({ error: 'Failed to update workout plan.' });
  }
});

app.patch('/api/workouts/:id/toggle-complete', requireAuth, (req: AuthRequest, res) => {
  try {
    const workoutId = Number(req.params.id);
    const existing = db
      .prepare(
        `SELECT w.*, m.trainer_id as member_trainer_id FROM workout_plans w JOIN members m ON m.id = w.member_id WHERE w.id = ?`
      )
      .get(workoutId) as Record<string, any> | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Workout plan not found.' });
      return;
    }

    if (req.user!.role === 'member' && existing.member_id !== req.user!.member_id) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    if (req.user!.role === 'trainer' && existing.member_trainer_id !== req.user!.trainer_id) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const nextCompleted = existing.is_completed ? 0 : 1;
    const completedAt = nextCompleted ? new Date().toISOString() : null;
    db.prepare(`UPDATE workout_plans SET is_completed = ?, completed_at = ? WHERE id = ?`).run(
      nextCompleted,
      completedAt,
      workoutId
    );
    res.json({ is_completed: nextCompleted, completed_at: completedAt });
  } catch (err) {
    console.error('Toggle workout error:', err);
    res.status(500).json({ error: 'Failed to update workout status.' });
  }
});

app.delete('/api/workouts/:id', requireAuth, requireRole('trainer', 'admin'), (req: AuthRequest, res) => {
  try {
    const workoutId = Number(req.params.id);
    const existing = db
      .prepare(
        `SELECT w.id, m.trainer_id as member_trainer_id FROM workout_plans w JOIN members m ON m.id = w.member_id WHERE w.id = ?`
      )
      .get(workoutId) as { id: number; member_trainer_id: number | null } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Workout plan not found.' });
      return;
    }
    if (req.user!.role === 'trainer' && existing.member_trainer_id !== req.user!.trainer_id) {
      res.status(403).json({ error: 'Not authorized to remove this workout plan.' });
      return;
    }

    db.prepare(`DELETE FROM workout_plans WHERE id = ?`).run(workoutId);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete workout error:', err);
    res.status(500).json({ error: 'Failed to delete workout plan.' });
  }
});

// -------------------- DIET PLANS --------------------

app.get('/api/diets', requireAuth, (req: AuthRequest, res) => {
  try {
    const memberFilter = req.query.memberId ? Number(req.query.memberId) : null;
    const category = String(req.query.category || '').trim();
    const whereClauses: string[] = [];
    const params: (string | number)[] = [];

    if (req.user!.role === 'member') {
      whereClauses.push('d.member_id = ?');
      params.push(req.user!.member_id ?? -1);
    } else if (req.user!.role === 'trainer') {
      whereClauses.push('m.trainer_id = ?');
      params.push(req.user!.trainer_id ?? -1);
      if (memberFilter) {
        whereClauses.push('d.member_id = ?');
        params.push(memberFilter);
      }
    } else if (memberFilter) {
      whereClauses.push('d.member_id = ?');
      params.push(memberFilter);
    }

    if (category && ['Breakfast', 'Lunch', 'Dinner', 'Snacks'].includes(category)) {
      whereClauses.push('d.meal_category = ?');
      params.push(category);
    }

    const whereSQL = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT d.*, mu.full_name as member_name, m.member_code, tu.full_name as trainer_name
         FROM diet_plans d
         JOIN members m ON m.id = d.member_id
         JOIN users mu ON mu.id = m.user_id
         JOIN trainers t ON t.id = d.trainer_id
         JOIN users tu ON tu.id = t.user_id
         ${whereSQL}
         ORDER BY CASE d.meal_category
           WHEN 'Breakfast' THEN 1
           WHEN 'Lunch' THEN 2
           WHEN 'Snacks' THEN 3
           ELSE 4 END, d.id DESC`
      )
      .all(...params);
    res.json({ items: rows });
  } catch (err) {
    console.error('List diets error:', err);
    res.status(500).json({ error: 'Failed to load diet plans.' });
  }
});

app.post('/api/diets', requireAuth, requireRole('trainer', 'admin'), (req: AuthRequest, res) => {
  try {
    const { member_id, meal_category, meal_name, food_items, quantity, calories, protein_grams, notes } =
      req.body ?? {};
    if (!member_id || !meal_category || !meal_name || !food_items || !quantity) {
      res.status(400).json({ error: 'Member, meal category, meal name, food items, and quantity are required.' });
      return;
    }
    if (!['Breakfast', 'Lunch', 'Dinner', 'Snacks'].includes(meal_category)) {
      res.status(400).json({ error: 'Meal category must be Breakfast, Lunch, Dinner, or Snacks.' });
      return;
    }

    const member = db.prepare(`SELECT id, user_id, trainer_id FROM members WHERE id = ?`).get(Number(member_id)) as
      | { id: number; user_id: number; trainer_id: number | null }
      | undefined;
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }
    if (req.user!.role === 'trainer' && member.trainer_id !== req.user!.trainer_id) {
      res.status(403).json({ error: 'You can only assign diet plans to your assigned members.' });
      return;
    }

    const trainerId = req.user!.trainer_id || member.trainer_id;
    if (!trainerId) {
      res.status(400).json({ error: 'Member must have an assigned trainer first.' });
      return;
    }

    const r = db
      .prepare(
        `INSERT INTO diet_plans (member_id, trainer_id, meal_category, meal_name, food_items, quantity, calories, protein_grams, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        member.id,
        trainerId,
        meal_category,
        String(meal_name).trim(),
        String(food_items).trim(),
        String(quantity).trim(),
        Math.max(0, Number(calories) || 0),
        Math.max(0, Number(protein_grams) || 0),
        String(notes || '').trim()
      );

    createNotification(
      member.user_id,
      'Diet Plan Assigned',
      `New ${meal_category} meal "${String(meal_name).trim()}" (${Math.max(0, Number(calories) || 0)} kcal) has been added to your diet plan.`,
      'diet'
    );

    res.status(201).json({ id: Number(r.lastInsertRowid) });
  } catch (err) {
    console.error('Create diet error:', err);
    res.status(500).json({ error: 'Failed to create diet plan.' });
  }
});

app.patch('/api/diets/:id', requireAuth, requireRole('trainer', 'admin'), (req: AuthRequest, res) => {
  try {
    const dietId = Number(req.params.id);
    const existing = db
      .prepare(
        `SELECT d.*, m.user_id as member_user_id, m.trainer_id as member_trainer_id
         FROM diet_plans d JOIN members m ON m.id = d.member_id WHERE d.id = ?`
      )
      .get(dietId) as Record<string, any> | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Diet plan not found.' });
      return;
    }
    if (req.user!.role === 'trainer' && existing.member_trainer_id !== req.user!.trainer_id) {
      res.status(403).json({ error: 'Not authorized to update this diet plan.' });
      return;
    }

    const { meal_category, meal_name, food_items, quantity, calories, protein_grams, notes } = req.body ?? {};
    const validCat = ['Breakfast', 'Lunch', 'Dinner', 'Snacks'].includes(meal_category)
      ? meal_category
      : existing.meal_category;

    db.prepare(
      `UPDATE diet_plans
       SET meal_category = ?, meal_name = ?, food_items = ?, quantity = ?, calories = ?, protein_grams = ?, notes = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      validCat,
      meal_name ? String(meal_name).trim() : existing.meal_name,
      food_items ? String(food_items).trim() : existing.food_items,
      quantity ? String(quantity).trim() : existing.quantity,
      calories !== undefined ? Math.max(0, Number(calories)) : existing.calories,
      protein_grams !== undefined ? Math.max(0, Number(protein_grams)) : existing.protein_grams,
      notes !== undefined ? String(notes).trim() : existing.notes,
      dietId
    );

    createNotification(
      existing.member_user_id,
      'Diet Plan Updated',
      `Your ${validCat} meal "${meal_name ? String(meal_name).trim() : existing.meal_name}" has been updated.`,
      'diet'
    );

    res.json({ ok: true });
  } catch (err) {
    console.error('Update diet error:', err);
    res.status(500).json({ error: 'Failed to update diet plan.' });
  }
});

app.delete('/api/diets/:id', requireAuth, requireRole('trainer', 'admin'), (req: AuthRequest, res) => {
  try {
    const dietId = Number(req.params.id);
    const existing = db
      .prepare(
        `SELECT d.id, m.trainer_id as member_trainer_id FROM diet_plans d JOIN members m ON m.id = d.member_id WHERE d.id = ?`
      )
      .get(dietId) as { id: number; member_trainer_id: number | null } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Diet plan not found.' });
      return;
    }
    if (req.user!.role === 'trainer' && existing.member_trainer_id !== req.user!.trainer_id) {
      res.status(403).json({ error: 'Not authorized to delete this diet plan.' });
      return;
    }

    db.prepare(`DELETE FROM diet_plans WHERE id = ?`).run(dietId);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete diet error:', err);
    res.status(500).json({ error: 'Failed to delete diet plan.' });
  }
});

// -------------------- ATTENDANCE MANAGEMENT --------------------

app.get('/api/attendance', requireAuth, (req: AuthRequest, res) => {
  try {
    const dateFilter = String(req.query.date || '').trim();
    const monthFilter = String(req.query.month || todayISO().slice(0, 7)).trim();
    const memberFilter = req.query.memberId ? Number(req.query.memberId) : null;

    const whereClauses: string[] = [];
    const params: (string | number)[] = [];

    if (req.user!.role === 'member') {
      whereClauses.push('a.member_id = ?');
      params.push(req.user!.member_id ?? -1);
    } else if (req.user!.role === 'trainer') {
      whereClauses.push('m.trainer_id = ?');
      params.push(req.user!.trainer_id ?? -1);
      if (memberFilter) {
        whereClauses.push('a.member_id = ?');
        params.push(memberFilter);
      }
    } else if (memberFilter) {
      whereClauses.push('a.member_id = ?');
      params.push(memberFilter);
    }

    if (dateFilter) {
      whereClauses.push('a.date = ?');
      params.push(dateFilter);
    } else if (monthFilter) {
      whereClauses.push("substr(a.date, 1, 7) = ?");
      params.push(monthFilter);
    }

    const whereSQL = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const items = db
      .prepare(
        `SELECT a.*, u.full_name as member_name, m.member_code, tu.full_name as trainer_name,
                CASE WHEN a.check_out_time IS NULL THEN NULL ELSE CAST((julianday(COALESCE(a.check_out_date, a.date) || ' ' || a.check_out_time) - julianday(a.date || ' ' || a.check_in_time)) * 1440 AS INTEGER) END as duration_minutes
         FROM attendance a
         JOIN members m ON m.id = a.member_id
         JOIN users u ON u.id = m.user_id
         LEFT JOIN trainers t ON t.id = m.trainer_id
         LEFT JOIN users tu ON tu.id = t.user_id
         ${whereSQL}
         ORDER BY a.date DESC, a.check_in_time DESC`
      )
      .all(...params);

    const today = todayISO();
    const monthlySummary = db
      .prepare(
        `SELECT a.date, COUNT(*) as check_ins
         FROM attendance a
         JOIN members m ON m.id = a.member_id
         ${whereSQL}
         GROUP BY a.date
         ORDER BY a.date ASC`
      )
      .all(...params);

    const todayRow = db
      .prepare(
        `SELECT COUNT(*) as cnt FROM attendance a JOIN members m ON m.id = a.member_id
         WHERE a.date = ? ${req.user!.role === 'trainer' ? 'AND m.trainer_id = ?' : req.user!.role === 'member' ? 'AND a.member_id = ?' : ''}`
      )
      .get(
        ...(req.user!.role === 'trainer'
          ? [today, req.user!.trainer_id ?? -1]
          : req.user!.role === 'member'
            ? [today, req.user!.member_id ?? -1]
            : [today])
      ) as { cnt: number };
    const insideScope = req.user!.role === 'trainer' ? 'AND m.trainer_id = ?' : req.user!.role === 'member' ? 'AND a.member_id = ?' : '';
    const insideParams = req.user!.role === 'trainer' ? [req.user!.trainer_id ?? -1] : req.user!.role === 'member' ? [req.user!.member_id ?? -1] : [];
    const insideRow = db.prepare(`SELECT COUNT(*) as cnt FROM attendance a JOIN members m ON m.id = a.member_id WHERE a.check_out_time IS NULL ${insideScope}`).get(...insideParams) as { cnt: number };

    let absentMembers: Array<Record<string, any>> = [];
    if (req.user!.role !== 'member') {
      const scope = req.user!.role === 'trainer' ? 'AND m.trainer_id = ?' : '';
      const absentParams = req.user!.role === 'trainer' ? [today, req.user!.trainer_id ?? -1, today] : [today, today];
      absentMembers = db.prepare(
        `SELECT m.id, m.member_code, u.full_name FROM members m JOIN users u ON u.id = m.user_id
       WHERE m.membership_status = 'Active' AND m.membership_end_date >= ?
         ${scope} AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.member_id = m.id AND a.date = ?)
         ORDER BY u.full_name`
      ).all(...absentParams) as Array<Record<string, any>>;
    }

    res.json({
      items,
      monthlySummary,
      todayCount: todayRow.cnt,
      totalCheckInsToday: todayRow.cnt,
      currentlyInside: insideRow.cnt,
      absentMembers,
      month: monthFilter,
    });
  } catch (err) {
    console.error('List attendance error:', err);
    res.status(500).json({ error: 'Failed to load attendance records.' });
  }
});

app.post('/api/attendance/check-in', requireAuth, (req: AuthRequest, res) => {
  try {
    let targetMemberId = req.user!.member_id;
    if (req.user!.role === 'admin' && req.body?.member_id) {
      targetMemberId = Number(req.body.member_id);
    }
    if (!targetMemberId) {
      res.status(400).json({ error: 'Member profile required to check in.' });
      return;
    }

    const today = todayISO();
    const target = db.prepare(`SELECT membership_status, membership_end_date FROM members WHERE id = ?`).get(targetMemberId) as
      | { membership_status: string; membership_end_date: string | null }
      | undefined;
    if (!target) {
      res.status(404).json({ error: 'Member record not found.' });
      return;
    }
    const hasAccess = target.membership_status === 'Active' && !!target.membership_end_date && target.membership_end_date >= today;
    const exception = req.user!.role === 'admin' && req.body?.allow_expired === true && String(req.body?.exception_note || '').trim().length >= 4;
    if (!hasAccess && !exception) {
      res.status(403).json({ error: 'Membership is expired or inactive. An admin must grant and document an access exception.' });
      return;
    }
    const existing = db
      .prepare(`SELECT id, check_in_time, date FROM attendance WHERE member_id = ? AND (date = ? OR check_out_time IS NULL) ORDER BY date DESC LIMIT 1`)
      .get(targetMemberId, today) as { id: number; check_in_time: string; date: string } | undefined;

    if (existing) {
      res.status(409).json({
        error: `Attendance already marked for today (${today}) at ${existing.check_in_time}. Duplicate entries on the same day are not allowed.`,
      });
      return;
    }

    const checkInTime = nowTimeHHMM();
    const notes = exception ? `Admin access exception: ${String(req.body.exception_note).trim()}` : String(req.body?.notes || '').trim();
    const r = db
      .prepare(`INSERT INTO attendance (member_id, date, check_in_time, notes) VALUES (?, ?, ?, ?)`)
      .run(targetMemberId, today, checkInTime, notes);
    if (exception) db.prepare(`INSERT INTO attendance_exceptions (member_id, attendance_id, admin_id, reason, kind) VALUES (?, ?, ?, ?, 'membership_access')`).run(targetMemberId, Number(r.lastInsertRowid), req.user!.id, String(req.body.exception_note).trim());

    res.status(201).json({ id: Number(r.lastInsertRowid), date: today, check_in_time: checkInTime });
  } catch (err: any) {
    if (String(err?.message || '').includes('UNIQUE')) {
      res.status(409).json({ error: 'Duplicate attendance entry for today is not permitted.' });
      return;
    }
    console.error('Check-in error:', err);
    res.status(500).json({ error: 'Failed to mark attendance check-in.' });
  }
});

app.post('/api/attendance/qr-check-in', requireAuth, requireRole('admin', 'trainer'), (req: AuthRequest, res) => {
  try {
    const token = String(req.body?.qr_token || '').trim();
    if (!token) {
      res.status(400).json({ error: 'Scan a member QR code first.' });
      return;
    }
    const member = db.prepare(
      `SELECT m.id, m.user_id, m.member_code, m.membership_status, m.membership_end_date, u.full_name
       FROM members m JOIN users u ON u.id = m.user_id WHERE m.qr_token = ?`
    ).get(token) as { id: number; user_id: number; member_code: string; membership_status: string; membership_end_date: string | null; full_name: string } | undefined;
    if (!member) {
      res.status(404).json({ error: 'This QR code does not match a member.' });
      return;
    }
    if (req.user!.role === 'trainer') {
      const assigned = db.prepare(`SELECT 1 FROM members WHERE id = ? AND trainer_id = ?`).get(member.id, req.user!.trainer_id ?? -1);
      if (!assigned) {
        res.status(403).json({ error: 'You can only check in members assigned to you.' });
        return;
      }
    }
    const today = todayISO();
    const hasAccess = member.membership_status === 'Active' && !!member.membership_end_date && member.membership_end_date >= today;
    const exception = req.user!.role === 'admin' && req.body?.allow_expired === true && String(req.body?.exception_note || '').trim().length >= 4;
    if (!hasAccess && !exception) {
      res.status(403).json({ error: 'Membership is expired or inactive. An admin must grant and document an access exception.' });
      return;
    }
    const existing = db.prepare(`SELECT check_in_time, date FROM attendance WHERE member_id = ? AND (date = ? OR check_out_time IS NULL) ORDER BY date DESC LIMIT 1`).get(member.id, today) as { check_in_time: string; date: string } | undefined;
    if (existing) {
      res.status(409).json({ error: `Attendance is already recorded for ${member.full_name} at ${existing.check_in_time}.` });
      return;
    }
    const checkIn = nowTimeHHMM();
    const notes = exception ? `Admin access exception: ${String(req.body.exception_note).trim()}` : 'QR check-in';
    const result = db.prepare(`INSERT INTO attendance (member_id, date, check_in_time, notes) VALUES (?, ?, ?, ?)`).run(member.id, today, checkIn, notes);
    if (exception) db.prepare(`INSERT INTO attendance_exceptions (member_id, attendance_id, admin_id, reason, kind) VALUES (?, ?, ?, ?, 'membership_access')`).run(member.id, Number(result.lastInsertRowid), req.user!.id, String(req.body.exception_note).trim());
    res.status(201).json({ id: Number(result.lastInsertRowid), member_name: member.full_name, member_code: member.member_code, date: today, check_in_time: checkIn, message: `Welcome, ${member.full_name}. Check-in successful.` });
  } catch (err: any) {
    if (String(err?.message || '').includes('UNIQUE')) {
      res.status(409).json({ error: 'This member already has attendance recorded today.' });
      return;
    }
    console.error('QR check-in error:', err);
    res.status(500).json({ error: 'Unable to complete QR check-in.' });
  }
});

app.post('/api/attendance/qr-check-out', requireAuth, requireRole('admin', 'trainer'), (req: AuthRequest, res) => {
  try {
    const token = String(req.body?.qr_token || '').trim();
    const member = db.prepare(
      `SELECT m.id, m.member_code, u.full_name, m.trainer_id FROM members m JOIN users u ON u.id = m.user_id WHERE m.qr_token = ?`
    ).get(token) as { id: number; member_code: string; full_name: string; trainer_id: number | null } | undefined;
    if (!member) {
      res.status(404).json({ error: 'This QR code does not match a member.' });
      return;
    }
    if (req.user!.role === 'trainer' && member.trainer_id !== req.user!.trainer_id) {
      res.status(403).json({ error: 'You can only check out members assigned to you.' });
      return;
    }
    const today = todayISO();
    const attendance = db.prepare(`SELECT id, date, check_in_time, check_out_time FROM attendance WHERE member_id = ? AND check_out_time IS NULL ORDER BY date DESC LIMIT 1`).get(member.id) as { id: number; date: string; check_in_time: string; check_out_time: string | null } | undefined;
    if (!attendance) {
      res.status(404).json({ error: 'No check-in was recorded for this member today.' });
      return;
    }
    if (attendance.check_out_time) {
      res.status(409).json({ error: `${member.full_name} already checked out at ${attendance.check_out_time}.` });
      return;
    }
    const checkOut = nowTimeHHMM();
    db.prepare(`UPDATE attendance SET check_out_time = ?, check_out_date = ? WHERE id = ?`).run(checkOut, today, attendance.id);
    const duration = Math.max(0, Math.round((new Date(`${today}T${checkOut}:00`).getTime() - new Date(`${attendance.date}T${attendance.check_in_time}:00`).getTime()) / 60000));
    res.json({ member_name: member.full_name, member_code: member.member_code, date: today, check_out_time: checkOut, duration_minutes: duration, message: `${member.full_name} checked out after ${duration} minutes.` });
  } catch (err) {
    console.error('QR check-out error:', err);
    res.status(500).json({ error: 'Unable to complete QR check-out.' });
  }
});

app.post('/api/attendance/check-out', requireAuth, (req: AuthRequest, res) => {
  try {
    let targetMemberId = req.user!.member_id;
    if (req.user!.role === 'admin' && req.body?.member_id) {
      targetMemberId = Number(req.body.member_id);
    }
    if (!targetMemberId) {
      res.status(400).json({ error: 'Member profile required to check out.' });
      return;
    }

    const today = todayISO();
    const existing = db
      .prepare(`SELECT id, date, check_in_time, check_out_time FROM attendance WHERE member_id = ? AND check_out_time IS NULL ORDER BY date DESC LIMIT 1`)
      .get(targetMemberId) as { id: number; date: string; check_in_time: string; check_out_time: string | null } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'No active check-in found for today. Please check in first.' });
      return;
    }
    if (existing.check_out_time) {
      res.status(400).json({ error: `Already checked out today at ${existing.check_out_time}.` });
      return;
    }

    const checkOutTime = nowTimeHHMM();
    db.prepare(`UPDATE attendance SET check_out_time = ?, check_out_date = ? WHERE id = ?`).run(checkOutTime, today, existing.id);
    const durationMinutes = Math.max(0, Math.round((new Date(`${today}T${checkOutTime}:00`).getTime() - new Date(`${existing.date}T${existing.check_in_time}:00`).getTime()) / 60000));
    res.json({ date: today, check_out_time: checkOutTime, duration_minutes: durationMinutes });
  } catch (err) {
    console.error('Check-out error:', err);
    res.status(500).json({ error: 'Failed to record check-out.' });
  }
});

app.post('/api/attendance/scan', requireAuth, requireRole('admin', 'trainer'), (req: AuthRequest, res) => {
  const memberCode = String(req.body?.member_code || '').trim().toUpperCase();
  const qrToken = String(req.body?.qr_token || '').trim();
  const action = String(req.body?.action || '');
  if ((!memberCode && !qrToken) || !['check-in', 'check-out'].includes(action)) { res.status(400).json({ error: 'Enter a Gym ID or scan a member QR code, then choose check-in or check-out.' }); return; }
  const member = db.prepare(`SELECT m.id, m.user_id, m.member_code, m.trainer_id, m.membership_status, m.membership_end_date, u.full_name FROM members m JOIN users u ON u.id = m.user_id WHERE ${qrToken ? 'm.qr_token = ?' : 'upper(m.member_code) = ?'}`).get(qrToken || memberCode) as { id: number; user_id: number; member_code: string; trainer_id: number | null; membership_status: string; membership_end_date: string | null; full_name: string } | undefined;
  if (!member) { res.status(404).json({ error: 'No member matches that Gym ID.' }); return; }
  if (req.user!.role === 'trainer' && member.trainer_id !== req.user!.trainer_id) { res.status(403).json({ error: 'You can only record attendance for assigned members.' }); return; }
  const today = todayISO();
  try {
    db.exec('BEGIN IMMEDIATE');
    if (action === 'check-in') {
      const eligible = member.membership_status === 'Active' && !!member.membership_end_date && member.membership_end_date >= today;
      const reason = String(req.body?.exception_note || '').trim();
      const exception = req.user!.role === 'admin' && req.body?.allow_exception === true && reason.length >= 4;
      if (!eligible && !exception) throw Object.assign(new Error('Membership is expired or inactive. An admin must grant and document an attendance exception.'), { statusCode: 403 });
      const existing = db.prepare(`SELECT id, check_in_time FROM attendance WHERE member_id = ? AND (date = ? OR check_out_time IS NULL) ORDER BY date DESC LIMIT 1`).get(member.id, today) as { id: number; check_in_time: string } | undefined;
      if (existing) throw Object.assign(new Error(`An attendance session is already open or recorded today (${existing.check_in_time}).`), { statusCode: 409 });
      const checkIn = nowTimeHHMM();
      const notes = exception ? `Admin access exception: ${reason}` : 'Gym ID check-in';
      const result = db.prepare(`INSERT INTO attendance (member_id, date, check_in_time, notes) VALUES (?, ?, ?, ?)`).run(member.id, today, checkIn, notes);
      if (exception) db.prepare(`INSERT INTO attendance_exceptions (member_id, attendance_id, admin_id, reason, kind) VALUES (?, ?, ?, ?, 'membership_access')`).run(member.id, Number(result.lastInsertRowid), req.user!.id, reason);
      db.exec('COMMIT');
      res.status(201).json({ member_name: member.full_name, member_code: member.member_code, date: today, check_in_time: checkIn, message: `${member.full_name} checked in successfully.` });
      return;
    }
    const attendance = db.prepare(`SELECT id, date, check_in_time FROM attendance WHERE member_id = ? AND check_out_time IS NULL ORDER BY date DESC LIMIT 1`).get(member.id) as { id: number; date: string; check_in_time: string } | undefined;
    if (!attendance) throw Object.assign(new Error('No open check-in exists for this member.'), { statusCode: 409 });
    const checkOut = nowTimeHHMM();
    db.prepare(`UPDATE attendance SET check_out_time = ?, check_out_date = ? WHERE id = ? AND check_out_time IS NULL`).run(checkOut, today, attendance.id);
    const duration = Math.max(0, Math.round((new Date(`${today}T${checkOut}:00`).getTime() - new Date(`${attendance.date}T${attendance.check_in_time}:00`).getTime()) / 60000));
    db.exec('COMMIT');
    res.json({ member_name: member.full_name, member_code: member.member_code, date: today, check_out_time: checkOut, duration_minutes: duration, message: `${member.full_name} checked out after ${duration} minutes.` });
  } catch (err: any) {
    try { db.exec('ROLLBACK'); } catch { /* transaction may already be closed */ }
    res.status(err.statusCode || 500).json({ error: err.message || 'Unable to record attendance.' });
  }
});

app.patch('/api/attendance/:id/correct', requireAuth, requireRole('admin'), (req: AuthRequest, res) => {
  const id = Number(req.params.id); const checkOut = req.body?.check_out_time === '' || req.body?.check_out_time == null ? null : String(req.body.check_out_time);
  const checkOutDate = checkOut ? String(req.body?.check_out_date || '') : null;
  const reason = String(req.body?.reason || '').trim();
  if ((checkOut && (!/^([01]\d|2[0-3]):[0-5]\d$/.test(checkOut) || !validISODate(checkOutDate) || checkOutDate! > todayISO())) || reason.length < 4) { res.status(400).json({ error: 'Provide a valid checkout date/time and a correction reason of at least 4 characters.' }); return; }
  const record = db.prepare(`SELECT id, member_id, date, check_out_time FROM attendance WHERE id = ?`).get(id) as { id: number; member_id: number; date: string; check_out_time: string | null } | undefined;
  if (!record) { res.status(404).json({ error: 'Attendance record not found.' }); return; }
  const checkInTime = (db.prepare(`SELECT check_in_time FROM attendance WHERE id = ?`).get(id) as { check_in_time: string }).check_in_time;
  if (checkOut && (checkOutDate! < record.date || (checkOutDate === record.date && timeToMinutes(checkOut) < timeToMinutes(checkInTime)))) { res.status(400).json({ error: 'Checkout cannot be earlier than the check-in date and time.' }); return; }
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`UPDATE attendance SET check_out_time = ?, check_out_date = ? WHERE id = ?`).run(checkOut, checkOutDate, id);
    db.prepare(`INSERT INTO attendance_exceptions (member_id, attendance_id, admin_id, reason, kind) VALUES (?, ?, ?, ?, 'attendance_correction')`).run(record.member_id, id, req.user!.id, `Checkout ${record.check_out_time || 'blank'} → ${checkOut ? `${checkOutDate} ${checkOut}` : 'blank'}: ${reason}`);
    db.exec('COMMIT'); res.json({ ok: true });
  } catch (err) { db.exec('ROLLBACK'); throw err; }
});

app.get('/api/attendance/exceptions', requireAuth, requireRole('admin'), (req, res) => {
  const memberId = Number(req.query.memberId) || null;
  const items = db.prepare(
    `SELECT x.*, m.member_code, u.full_name AS member_name, admin.full_name AS admin_name
     FROM attendance_exceptions x JOIN members m ON m.id = x.member_id JOIN users u ON u.id = m.user_id
     JOIN users admin ON admin.id = x.admin_id ${memberId ? 'WHERE x.member_id = ?' : ''}
     ORDER BY x.id DESC LIMIT 200`
  ).all(...(memberId ? [memberId] : []));
  res.json({ items });
});

// -------------------- FITNESS PROGRESS TRACKING --------------------

app.get('/api/progress', requireAuth, (req: AuthRequest, res) => {
  try {
    const memberFilter = req.query.memberId ? Number(req.query.memberId) : null;
    const whereClauses: string[] = [];
    const params: (string | number)[] = [];

    if (req.user!.role === 'member') {
      whereClauses.push('fp.member_id = ?');
      params.push(req.user!.member_id ?? -1);
    } else if (req.user!.role === 'trainer') {
      whereClauses.push('m.trainer_id = ?');
      params.push(req.user!.trainer_id ?? -1);
      if (memberFilter) {
        whereClauses.push('fp.member_id = ?');
        params.push(memberFilter);
      }
    } else if (memberFilter) {
      whereClauses.push('fp.member_id = ?');
      params.push(memberFilter);
    }

    const whereSQL = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const items = db
      .prepare(
        `SELECT fp.*, u.full_name as member_name, m.member_code
         FROM fitness_progress fp
         JOIN members m ON m.id = fp.member_id
         JOIN users u ON u.id = m.user_id
         ${whereSQL}
         ORDER BY fp.recorded_date ASC, fp.id ASC`
      )
      .all(...params);

    res.json({ items });
  } catch (err) {
    console.error('List progress error:', err);
    res.status(500).json({ error: 'Failed to load fitness progress records.' });
  }
});

app.post('/api/progress', requireAuth, (req: AuthRequest, res) => {
  try {
    const {
      member_id,
      recorded_date,
      weight_kg,
      height_cm,
      body_fat_pct,
      chest_cm,
      waist_cm,
      arm_cm,
      notes,
    } = req.body ?? {};

    let targetMemberId = req.user!.role === 'member' ? req.user!.member_id : Number(member_id);
    if (!targetMemberId) {
      res.status(400).json({ error: 'Target member is required.' });
      return;
    }

    const member = db.prepare(`SELECT id, trainer_id FROM members WHERE id = ?`).get(targetMemberId) as
      | { id: number; trainer_id: number | null }
      | undefined;
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }
    if (req.user!.role === 'trainer' && member.trainer_id !== req.user!.trainer_id) {
      res.status(403).json({ error: 'You can only record progress for your assigned members.' });
      return;
    }

    const w = Number(weight_kg);
    const h = Number(height_cm);
    if (!Number.isFinite(w) || w <= 20 || w > 350 || !Number.isFinite(h) || h <= 80 || h > 260) {
      res.status(400).json({ error: 'Please provide valid weight (kg) and height (cm).' });
      return;
    }

    const bmi = Number((w / Math.pow(h / 100, 2)).toFixed(1));
    const dateVal = recorded_date || todayISO();

    const r = db
      .prepare(
        `INSERT INTO fitness_progress (member_id, recorded_date, weight_kg, height_cm, bmi, body_fat_pct, chest_cm, waist_cm, arm_cm, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        member.id,
        dateVal,
        w,
        h,
        bmi,
        body_fat_pct !== undefined && body_fat_pct !== '' ? Number(body_fat_pct) : null,
        chest_cm !== undefined && chest_cm !== '' ? Number(chest_cm) : null,
        waist_cm !== undefined && waist_cm !== '' ? Number(waist_cm) : null,
        arm_cm !== undefined && arm_cm !== '' ? Number(arm_cm) : null,
        String(notes || '').trim()
      );

    res.status(201).json({ id: Number(r.lastInsertRowid), bmi });
  } catch (err) {
    console.error('Create progress error:', err);
    res.status(500).json({ error: 'Failed to save fitness progress.' });
  }
});

// -------------------- NOTIFICATIONS --------------------

// -------------------- STEAM BATH APPOINTMENTS --------------------

type SteamSettings = {
  id: number; operating_days: string; opens_at: string; closes_at: string;
  duration_minutes: number; buffer_minutes: number; capacity: number;
  cancellation_cutoff_hours: number; service_description: string;
};

function steamSettings(): SteamSettings {
  return db.prepare(`SELECT * FROM steam_bath_settings WHERE id = 1`).get() as SteamSettings;
}

function timeToMinutes(value: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return NaN;
  const hour = Number(match[1]); const minute = Number(match[2]);
  return hour < 24 && minute < 60 ? hour * 60 + minute : NaN;
}

function validISODate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function getSteamSlots(date: string, excludeAppointmentId?: number) {
  const settings = steamSettings();
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  const days = JSON.parse(settings.operating_days) as number[];
  const open = timeToMinutes(settings.opens_at); const close = timeToMinutes(settings.closes_at);
  const blocks = db.prepare(`SELECT starts_at, ends_at FROM steam_bath_blocks WHERE block_date = ?`).all(date) as Array<{ starts_at: string | null; ends_at: string | null }>;
  const booked = db.prepare(
    `SELECT confirmed_time FROM steam_bath_appointments WHERE confirmed_date = ? AND status = 'CONFIRMED' ${excludeAppointmentId ? 'AND id <> ?' : ''}`
  ).all(...(excludeAppointmentId ? [date, excludeAppointmentId] : [date])) as Array<{ confirmed_time: string }>;
  const result: Array<{ time: string; available: number; capacity: number }> = [];
  if (!days.includes(day)) return result;
  for (let start = open; start + settings.duration_minutes <= close; start += 15) {
    if (date === todayISO() && start <= timeToMinutes(nowTimeHHMM())) continue;
    const end = start + settings.duration_minutes;
    if (blocks.some((b) => !b.starts_at || (start < timeToMinutes(b.ends_at!) && end > timeToMinutes(b.starts_at!)))) continue;
    let occupied = 0;
    for (const item of booked) {
      const other = timeToMinutes(item.confirmed_time);
      if (start < other + settings.duration_minutes + settings.buffer_minutes && end + settings.buffer_minutes > other) occupied++;
    }
    if (occupied < settings.capacity) {
      result.push({ time: `${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`, available: settings.capacity - occupied, capacity: settings.capacity });
    }
  }
  return result;
}

function notifyUser(userId: number, title: string, message: string): void {
  db.prepare(`INSERT INTO notifications (user_id, title, message, category) VALUES (?, ?, ?, 'general')`).run(userId, title, message);
}

app.get('/api/steam-bath/settings', requireAuth, (req: AuthRequest, res) => {
  if (req.user!.role === 'trainer') { res.status(403).json({ error: 'Steam bath appointments are available to members and admins.' }); return; }
  res.json({ settings: steamSettings() });
});

app.patch('/api/steam-bath/settings', requireAuth, requireRole('admin'), (req: AuthRequest, res) => {
  const { operating_days, opens_at, closes_at, duration_minutes, buffer_minutes, capacity, cancellation_cutoff_hours, service_description } = req.body ?? {};
  const days = Array.isArray(operating_days) ? operating_days.map(Number) : [];
  const opening = String(opens_at || ''); const closing = String(closes_at || '');
  const duration = Number(duration_minutes); const buffer = Number(buffer_minutes); const seats = Number(capacity); const cutoff = Number(cancellation_cutoff_hours);
  if (!days.length || days.some((d: number) => !Number.isInteger(d) || d < 0 || d > 6) || !Number.isInteger(duration) || duration < 5 || duration > 180 || !Number.isInteger(buffer) || buffer < 0 || buffer > 120 || !Number.isInteger(seats) || seats < 1 || seats > 100 || !Number.isInteger(cutoff) || cutoff < 0 || cutoff > 168 || !Number.isFinite(timeToMinutes(opening)) || !Number.isFinite(timeToMinutes(closing)) || timeToMinutes(opening) >= timeToMinutes(closing)) {
    res.status(400).json({ error: 'Check operating days, hours, duration, buffer, capacity and cancellation cutoff.' }); return;
  }
  db.prepare(`UPDATE steam_bath_settings SET operating_days = ?, opens_at = ?, closes_at = ?, duration_minutes = ?, buffer_minutes = ?, capacity = ?, cancellation_cutoff_hours = ?, service_description = ? WHERE id = 1`)
    .run(JSON.stringify([...new Set(days)]), opening, closing, duration, buffer, seats, cutoff, String(service_description || '').trim().slice(0, 1000));
  res.json({ settings: steamSettings() });
});

app.get('/api/steam-bath/slots', requireAuth, (req: AuthRequest, res) => {
  if (req.user!.role === 'trainer') { res.status(403).json({ error: 'Not permitted.' }); return; }
  const date = String(req.query.date || '');
  if (!validISODate(date) || date < todayISO()) { res.status(400).json({ error: 'Choose a valid date from today onward.' }); return; }
  const requestedExcludeId = Number(req.query.excludeId);
  const excludeId = req.user!.role === 'admin' && Number.isSafeInteger(requestedExcludeId) && requestedExcludeId > 0 ? requestedExcludeId : undefined;
  res.json({ date, slots: getSteamSlots(date, excludeId), settings: steamSettings() });
});

app.get('/api/steam-bath/blocks', requireAuth, requireRole('admin'), (_req, res) => {
  res.json({ items: db.prepare(`SELECT * FROM steam_bath_blocks ORDER BY block_date, starts_at`).all() });
});

app.post('/api/steam-bath/blocks', requireAuth, requireRole('admin'), (req: AuthRequest, res) => {
  const date = String(req.body?.date || ''); const start = req.body?.starts_at ? String(req.body.starts_at) : null; const end = req.body?.ends_at ? String(req.body.ends_at) : null;
  if (!validISODate(date) || (start && (!Number.isFinite(timeToMinutes(start)) || !Number.isFinite(timeToMinutes(end || '')) || timeToMinutes(start) >= timeToMinutes(end!))) || (!start && end)) {
    res.status(400).json({ error: 'Provide a date and either a full-day block or a valid start and end time.' }); return;
  }
  const settings = steamSettings();
  const confirmed = db.prepare(`SELECT confirmed_time FROM steam_bath_appointments WHERE confirmed_date = ? AND status = 'CONFIRMED'`).all(date) as Array<{ confirmed_time: string }>;
  const overlaps = confirmed.some((appointment) => {
    const appointmentStart = timeToMinutes(appointment.confirmed_time); const appointmentEnd = appointmentStart + settings.duration_minutes;
    return !start || (timeToMinutes(start) < appointmentEnd && timeToMinutes(end!) > appointmentStart);
  });
  if (overlaps) { res.status(409).json({ error: 'This block overlaps a confirmed appointment. Reschedule or cancel it first.' }); return; }
  const result = db.prepare(`INSERT INTO steam_bath_blocks (block_date, starts_at, ends_at, reason, created_by) VALUES (?, ?, ?, ?, ?)`)
    .run(date, start, end, String(req.body?.reason || 'Unavailable').trim().slice(0, 300), req.user!.id);
  res.status(201).json({ id: Number(result.lastInsertRowid) });
});

app.delete('/api/steam-bath/blocks/:id', requireAuth, requireRole('admin'), (req, res) => {
  db.prepare(`DELETE FROM steam_bath_blocks WHERE id = ?`).run(Number(req.params.id));
  res.json({ ok: true });
});

app.get('/api/steam-bath/appointments', requireAuth, (req: AuthRequest, res) => {
  if (req.user!.role === 'trainer') { res.status(403).json({ error: 'Not permitted.' }); return; }
  const where = req.user!.role === 'admin' ? '' : 'WHERE a.member_id = ?';
  const items = db.prepare(
    `SELECT a.*, m.member_code, u.full_name AS member_name, u.phone AS member_phone
     FROM steam_bath_appointments a JOIN members m ON m.id = a.member_id JOIN users u ON u.id = m.user_id
     ${where} ORDER BY CASE a.status WHEN 'PENDING' THEN 0 ELSE 1 END, a.created_at DESC`
  ).all(...(req.user!.role === 'admin' ? [] : [req.user!.member_id ?? -1]));
  res.json({ items });
});

app.post('/api/steam-bath/appointments', requireAuth, requireRole('member'), (req: AuthRequest, res) => {
  const date = String(req.body?.requested_date || ''); const time = String(req.body?.preferred_time || '');
  if (!req.user!.member_id || !validISODate(date) || date < todayISO()) {
    res.status(400).json({ error: 'Choose a currently available date and time slot.' }); return;
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!getSteamSlots(date).some((slot) => slot.time === time)) { db.exec('ROLLBACK'); res.status(409).json({ error: 'That time is no longer available. Please choose another slot.' }); return; }
    const result = db.prepare(`INSERT INTO steam_bath_appointments (member_id, requested_date, preferred_time, notes) VALUES (?, ?, ?, ?)`)
      .run(req.user!.member_id, date, time, String(req.body?.notes || '').trim().slice(0, 1000));
    const member = db.prepare(`SELECT member_code FROM members WHERE id = ?`).get(req.user!.member_id) as { member_code: string };
    const admins = db.prepare(`SELECT id FROM users WHERE role = 'admin' AND is_active = 1`).all() as Array<{ id: number }>;
    for (const admin of admins) notifyUser(admin.id, 'New steam bath request', `${req.user!.full_name} (${member.member_code}) requested ${date} at ${time}.`);
    notifyUser(req.user!.id, 'Steam bath request received', `Your request for ${date} at ${time} is pending admin approval.`);
    db.exec('COMMIT'); res.status(201).json({ id: Number(result.lastInsertRowid), status: 'PENDING' });
  } catch (err) { try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } throw err; }
});

app.patch('/api/steam-bath/appointments/:id', requireAuth, requireRole('admin'), (req: AuthRequest, res) => {
  const id = Number(req.params.id); const status = String(req.body?.status || '');
  const appointment = db.prepare(`SELECT a.*, m.user_id, u.full_name FROM steam_bath_appointments a JOIN members m ON m.id = a.member_id JOIN users u ON u.id = m.user_id WHERE a.id = ?`).get(id) as (Record<string, any> & { user_id: number; full_name: string }) | undefined;
  if (!appointment) { res.status(404).json({ error: 'Appointment not found.' }); return; }
  if (!['CONFIRMED', 'REJECTED', 'CANCELLED', 'COMPLETED'].includes(status)) { res.status(400).json({ error: 'Choose a valid appointment action.' }); return; }
  if (!['PENDING', 'CONFIRMED'].includes(String(appointment.status)) || (status === 'REJECTED' && appointment.status !== 'PENDING') || (status === 'COMPLETED' && appointment.status !== 'CONFIRMED')) {
    res.status(409).json({ error: `An appointment in ${String(appointment.status).toLowerCase()} status cannot be changed to ${status.toLowerCase()}.` }); return;
  }
  const remarks = String(req.body?.admin_remarks || '').trim().slice(0, 1000);
  let confirmedDate = appointment.confirmed_date as string | null; let confirmedTime = appointment.confirmed_time as string | null;
  if (status === 'CONFIRMED') {
    confirmedDate = String(req.body?.confirmed_date || appointment.requested_date); confirmedTime = String(req.body?.confirmed_time || appointment.preferred_time);
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!validISODate(confirmedDate) || confirmedDate < todayISO() || !getSteamSlots(confirmedDate, id).some((slot) => slot.time === confirmedTime)) throw new Error('That time is no longer available. Select another available slot.');
      db.prepare(`UPDATE steam_bath_appointments SET status = ?, confirmed_date = ?, confirmed_time = ?, admin_remarks = ?, reviewed_by = ?, updated_at = datetime('now') WHERE id = ?`)
        .run(status, confirmedDate, confirmedTime, remarks, req.user!.id, id);
      db.exec('COMMIT');
    } catch (err: any) {
      db.exec('ROLLBACK');
      res.status(err.message?.includes('no longer available') ? 409 : 500).json({ error: err.message || 'Unable to confirm appointment.' }); return;
    }
  } else {
    db.prepare(`UPDATE steam_bath_appointments SET status = ?, admin_remarks = ?, reviewed_by = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(status, remarks, req.user!.id, id);
  }
  const message = status === 'CONFIRMED'
    ? `Your ${steamSettings().duration_minutes}-minute steam bath appointment is confirmed for ${confirmedDate} at ${confirmedTime}. Please arrive five minutes early.`
    : `Your steam bath appointment request is ${status.toLowerCase()}.${remarks ? ` Admin note: ${remarks}` : ''}`;
  notifyUser(appointment.user_id, `Steam bath appointment ${status.toLowerCase()}`, message);
  res.json({ ok: true, status, confirmed_date: confirmedDate, confirmed_time: confirmedTime });
});

app.post('/api/steam-bath/appointments/:id/cancel', requireAuth, requireRole('member'), (req: AuthRequest, res) => {
  const appointment = db.prepare(`SELECT a.*, m.user_id FROM steam_bath_appointments a JOIN members m ON m.id = a.member_id WHERE a.id = ? AND a.member_id = ?`)
    .get(Number(req.params.id), req.user!.member_id ?? -1) as (Record<string, any> & { user_id: number }) | undefined;
  if (!appointment) { res.status(404).json({ error: 'Appointment not found.' }); return; }
  if (!['PENDING', 'CONFIRMED'].includes(appointment.status)) { res.status(409).json({ error: 'This appointment can no longer be cancelled.' }); return; }
  if (appointment.status === 'CONFIRMED' && appointment.confirmed_date && appointment.confirmed_time) {
    const appointmentAt = new Date(`${appointment.confirmed_date}T${appointment.confirmed_time}:00`);
    if ((appointmentAt.getTime() - Date.now()) / 3600000 < steamSettings().cancellation_cutoff_hours) { res.status(409).json({ error: `Cancel at least ${steamSettings().cancellation_cutoff_hours} hours before the appointment.` }); return; }
  }
  db.prepare(`UPDATE steam_bath_appointments SET status = 'CANCELLED', updated_at = datetime('now') WHERE id = ?`).run(appointment.id);
  const admins = db.prepare(`SELECT id FROM users WHERE role = 'admin' AND is_active = 1`).all() as Array<{ id: number }>;
  for (const admin of admins) notifyUser(admin.id, 'Steam bath appointment cancelled', `${req.user!.full_name} cancelled appointment #${appointment.id}.`);
  res.json({ ok: true });
});

app.get('/api/notifications', requireAuth, (req: AuthRequest, res) => {
  try {
    syncMembershipStatusesAndNotify();
    const items = db
      .prepare(`SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50`)
      .all(req.user!.id);
    const unreadRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM notifications WHERE user_id = ? AND is_read = 0`)
      .get(req.user!.id) as { cnt: number };
    res.json({ items, unreadCount: unreadRow.cnt });
  } catch (err) {
    console.error('Notifications error:', err);
    res.status(500).json({ error: 'Failed to load notifications.' });
  }
});

app.patch('/api/notifications/read-all', requireAuth, (req: AuthRequest, res) => {
  try {
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE user_id = ?`).run(req.user!.id);
    res.json({ ok: true });
  } catch (err) {
    console.error('Read all notifications error:', err);
    res.status(500).json({ error: 'Failed to update notifications.' });
  }
});

app.patch('/api/notifications/:id/read', requireAuth, (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?`).run(id, req.user!.id);
    res.json({ ok: true });
  } catch (err) {
    console.error('Read notification error:', err);
    res.status(500).json({ error: 'Failed to mark notification as read.' });
  }
});

// -------------------- HEALTH & 404 --------------------

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, uptimeSeconds: Math.round(process.uptime()) });
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API route not found.' });
});

// -------------------- SERVER & VITE SETUP --------------------

async function startServer() {
  const PORT = parsePositiveInt(process.env.PORT, 3000);
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`IronPeak Gym Management System listening on http://0.0.0.0:${PORT}`);
  });

  const sessionCleanup = setInterval(purgeExpiredSessions, 60 * 60 * 1000);
  sessionCleanup.unref();
}

startServer();
