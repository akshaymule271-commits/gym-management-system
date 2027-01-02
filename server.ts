import './src/server/env.ts';
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { COLLECTIONS } from './src/server/firebase.ts';
import {
  initSchema,
  seedDatabaseIfEmpty,
  syncMembershipStatusesAndNotify,
  hashPassword,
  verifyPassword,
  todayISO,
  addDaysISO,
  nowTimeHHMM,
  purgeExpiredSessions,
  memberCodeForId,
  generateReceiptNumber,
  createNotification,
  type DbRow,
} from './src/server/db.ts';
import {
  deleteRow,
  deleteRows,
  getRow,
  insertRow,
  loadRows,
  nextId,
  patchWhere,
  setRowWithId,
  updateRow,
  insertAttendanceOnce,
  checkoutAttendanceOnce,
  sqlNow,
} from './src/server/store.ts';
import {
  createSession,
  deleteSession,
  getAuthUserById,
  requireAuth,
  requireRole,
  type AuthRequest,
} from './src/server/auth.ts';
import { formatCurrency } from './src/lib/currency.ts';

export const app = express();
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

function asId(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : -1;
}

function dashboardDateRange(query: express.Request['query']): { start: string; end: string; period: string } {
  const today = todayISO();
  const period = String(query.period || 'this_month');
  const validDate = (value: unknown): value is string =>
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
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
    const end = new Date(
      Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0)
    ).toISOString().slice(0, 10);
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

function displayMembershipStatus(member: DbRow, today = todayISO()): string {
  if (member.membership_status === 'Pending') return 'Pending Renewal';
  if (member.membership_status === 'Expired') return 'Expired';
  if (member.membership_end_date && String(member.membership_end_date) < today) return 'Expired';
  if (member.membership_end_date && String(member.membership_end_date) <= addDaysISO(today, 7)) {
    return 'Expiring Soon';
  }
  return 'Active';
}

function includesText(hay: unknown, needle: string): boolean {
  return String(hay ?? '').toLowerCase().includes(needle);
}

function byIdDesc<T extends DbRow>(a: T, b: T): number {
  return Number(b.id) - Number(a.id);
}

function sortByField<T extends DbRow>(items: T[], field: string, dir: 'ASC' | 'DESC'): T[] {
  const mul = dir === 'ASC' ? 1 : -1;
  return [...items].sort((a, b) => {
    const av = a[field];
    const bv = b[field];
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * mul;
    return String(av).localeCompare(String(bv)) * mul;
  });
}

async function getUserById(userId: number): Promise<DbRow | null> {
  return getRow<DbRow>(COLLECTIONS.users, userId);
}

async function getMemberById(memberId: number): Promise<DbRow | null> {
  return getRow<DbRow>(COLLECTIONS.members, memberId);
}

async function getTrainerById(trainerId: number): Promise<DbRow | null> {
  return getRow<DbRow>(COLLECTIONS.trainers, trainerId);
}

async function getPlanById(planId: number): Promise<DbRow | null> {
  return getRow<DbRow>(COLLECTIONS.plans, planId);
}

// -------------------- AUTH ROUTES --------------------

app.post('/api/auth/register', async (req, res) => {
  try {
    const { full_name, email, username, password, phone, age, gender, address } = req.body ?? {};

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

    const users = await loadRows(COLLECTIONS.users);
    const existing = users.find(
      (u) => String(u.email).toLowerCase() === cleanEmail || String(u.username).toLowerCase() === cleanUsername
    );
    if (existing) {
      res.status(409).json({ error: 'An account with this email or username already exists.' });
      return;
    }

    const cleanPhone = String(phone || '').trim();
    const cleanAge = Math.max(14, Math.min(100, Number(age) || 25));
    const cleanGender = ['Male', 'Female', 'Other'].includes(gender) ? gender : 'Other';
    const cleanAddress = String(address || '').trim();

    const userId = await insertRow(COLLECTIONS.users, {
      email: cleanEmail,
      username: cleanUsername,
      password_hash: hashPassword(rawPassword),
      role: 'member',
      full_name: cleanName,
      phone: cleanPhone,
      avatar_url: '',
      is_active: 1,
      created_at: sqlNow(),
    });

    const newMemberId = await nextId(COLLECTIONS.members);
    const memberCode = memberCodeForId(newMemberId);
    await setRowWithId(COLLECTIONS.members, newMemberId, {
      user_id: userId,
      member_code: memberCode,
      age: cleanAge,
      gender: cleanGender,
      address: cleanAddress,
      joining_date: todayISO(),
      trainer_id: null,
      plan_id: null,
      membership_start_date: null,
      membership_end_date: null,
      membership_status: 'Pending',
      qr_token: crypto.randomUUID(),
      created_at: sqlNow(),
    });

    await createNotification(
      userId,
      'Welcome to IronPeak Gym',
      `Your member account (${memberCode}) is registered. Visit the front desk or select a membership plan to activate full access.`,
      'general'
    );

    const token = await createSession(userId);
    const user = await getAuthUserById(userId);
    res.status(201).json({ token, user });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Unable to complete registration.' });
  }
});

app.post('/api/auth/login', rateLimitAuth, async (req, res) => {
  try {
    const { identifier, password } = req.body ?? {};
    if (!identifier || !password) {
      res.status(400).json({ error: 'Email/username and password are required.' });
      return;
    }
    const cleanId = String(identifier).trim().toLowerCase();
    const users = await loadRows(COLLECTIONS.users);
    const userRow = users.find(
      (u) => String(u.email).toLowerCase() === cleanId || String(u.username).toLowerCase() === cleanId
    );

    if (!userRow || !userRow.is_active || !verifyPassword(String(password), String(userRow.password_hash))) {
      res.status(401).json({ error: 'Invalid credentials. Please check your email/username and password.' });
      return;
    }

    await syncMembershipStatusesAndNotify();
    const token = await createSession(Number(userRow.id));
    const user = await getAuthUserById(Number(userRow.id));
    res.json({ token, user });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Authentication failed.' });
  }
});

app.post('/api/auth/logout', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (req.sessionTokenHash) {
      await deleteSession(req.sessionTokenHash);
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('Logout error:', err);
    res.status(500).json({ error: 'Failed to log out.' });
  }
});

app.get('/api/auth/me', requireAuth, (req: AuthRequest, res) => {
  res.json({ user: req.user });
});

app.patch('/api/auth/profile', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const { full_name, phone, age, gender, address, specialization, bio } = req.body ?? {};

    if (!full_name || String(full_name).trim().length < 2) {
      res.status(400).json({ error: 'Full name is required.' });
      return;
    }

    await updateRow(COLLECTIONS.users, user.id, {
      full_name: String(full_name).trim(),
      phone: String(phone || '').trim(),
    });

    if (user.role === 'member' && user.member_id) {
      const cleanAge = Math.max(14, Math.min(100, Number(age) || 25));
      const cleanGender = ['Male', 'Female', 'Other'].includes(gender) ? gender : 'Other';
      await updateRow(COLLECTIONS.members, user.member_id, {
        age: cleanAge,
        gender: cleanGender,
        address: String(address || '').trim(),
      });
    }

    if (user.role === 'trainer' && user.trainer_id && specialization) {
      await updateRow(COLLECTIONS.trainers, user.trainer_id, {
        specialization: String(specialization).trim(),
        bio: String(bio || '').trim(),
      });
    }

    const updatedUser = await getAuthUserById(user.id);
    res.json({ user: updatedUser });
  } catch (err) {
    console.error('Profile update error:', err);
    res.status(500).json({ error: 'Failed to update profile.' });
  }
});

app.post('/api/auth/change-password', requireAuth, async (req: AuthRequest, res) => {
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

    const row = await getUserById(req.user!.id);
    if (!row || !verifyPassword(String(currentPassword), String(row.password_hash))) {
      res.status(400).json({ error: 'Current password is incorrect.' });
      return;
    }

    await updateRow(COLLECTIONS.users, req.user!.id, { password_hash: hashPassword(String(newPassword)) });
    res.json({ message: 'Password updated successfully.' });
  } catch (err) {
    console.error('Change password error:', err);
    res.status(500).json({ error: 'Failed to update password.' });
  }
});

app.post('/api/auth/forgot-password', rateLimitAuth, async (req, res) => {
  try {
    const { email, phone } = req.body ?? {};
    if (!email || !phone) {
      res.status(400).json({ error: 'Both registered email and phone number are required to verify identity.' });
      return;
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const cleanPhone = String(phone).trim();
    const users = await loadRows(COLLECTIONS.users);
    const userRow = users.find((u) => String(u.email).toLowerCase() === cleanEmail);

    if (!userRow || !userRow.is_active || !userRow.phone || String(userRow.phone) !== cleanPhone) {
      res.status(400).json({ error: 'Email and registered phone number did not match an active account.' });
      return;
    }

    const resetCode = String(crypto.randomInt(100000, 999999));
    const tokenHash = crypto.createHash('sha256').update(resetCode).digest('hex');
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

    await patchWhere(
      COLLECTIONS.passwordResetTokens,
      (t) => Number(t.user_id) === Number(userRow.id) && Number(t.used) === 0,
      { used: 1 }
    );
    await insertRow(COLLECTIONS.passwordResetTokens, {
      user_id: Number(userRow.id),
      token_hash: tokenHash,
      expires_at: expiresAt,
      used: 0,
      created_at: sqlNow(),
    });

    res.json({
      message: 'Identity verified. Use the one-time reset code below within 15 minutes.',
      resetCode,
    });
  } catch (err) {
    console.error('Forgot password error:', err);
    res.status(500).json({ error: 'Unable to process password reset request.' });
  }
});

app.post('/api/auth/reset-password', async (req, res) => {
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
    const users = await loadRows(COLLECTIONS.users);
    const userRow = users.find((u) => String(u.email).toLowerCase() === cleanEmail);

    if (!userRow) {
      res.status(400).json({ error: 'Invalid email or reset code.' });
      return;
    }

    const tokenHash = crypto.createHash('sha256').update(String(resetCode).trim()).digest('hex');
    const tokens = (await loadRows(COLLECTIONS.passwordResetTokens))
      .filter((t) => Number(t.user_id) === Number(userRow.id) && String(t.token_hash) === tokenHash && Number(t.used) === 0)
      .sort(byIdDesc);
    const tokenRow = tokens[0];

    if (!tokenRow || new Date(String(tokenRow.expires_at)).getTime() < Date.now()) {
      res.status(400).json({ error: 'Reset code is invalid or expired.' });
      return;
    }

    await updateRow(COLLECTIONS.users, userRow.id, { password_hash: hashPassword(String(newPassword)) });
    await updateRow(COLLECTIONS.passwordResetTokens, tokenRow.id, { used: 1 });
    await deleteRows(
      COLLECTIONS.sessions,
      (await loadRows(COLLECTIONS.sessions)).filter((s) => Number(s.user_id) === Number(userRow.id)).map((s) => s.id)
    );

    res.json({ message: 'Password reset successfully. You can now sign in with your new password.' });
  } catch (err) {
    console.error('Reset password error:', err);
    res.status(500).json({ error: 'Unable to reset password.' });
  }
});

// -------------------- DASHBOARDS --------------------

app.get('/api/dashboard/admin', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    await syncMembershipStatusesAndNotify();
    const range = dashboardDateRange(req.query);
    const today = todayISO();
    const in7Days = addDaysISO(today, 7);
    const in14Days = addDaysISO(today, 14);
    const last29Days = addDaysISO(today, -29);

    const [members, trainers, attendance, payments, plans, users, fines, workouts] = await Promise.all([
      loadRows(COLLECTIONS.members),
      loadRows(COLLECTIONS.trainers),
      loadRows(COLLECTIONS.attendance),
      loadRows(COLLECTIONS.payments),
      loadRows(COLLECTIONS.plans),
      loadRows(COLLECTIONS.users),
      loadRows(COLLECTIONS.fines),
      loadRows(COLLECTIONS.workouts),
    ]);

    const userById = new Map(users.map((u) => [Number(u.id), u]));
    const planById = new Map(plans.map((p) => [Number(p.id), p]));
    const inRange = (date: unknown) => {
      const value = String(date || '');
      return !!value && value >= range.start && value <= range.end;
    };

    const counts = {
      totalMembers: members.length,
      activeMembers: members.filter((m) => m.membership_status === 'Active').length,
      expiredMembers: members.filter((m) => m.membership_status === 'Expired').length,
      pendingMembers: members.filter((m) => m.membership_status === 'Pending').length,
    };
    const todayAttendance = attendance.filter((a) => String(a.date) === today).length;
    const currentlyInside = attendance.filter((a) => !a.check_out_time).length;
    const absentSince = (days: number) =>
      members.filter(
        (m) =>
          m.membership_status === 'Active' &&
          (!m.membership_end_date || String(m.membership_end_date) >= today) &&
          !attendance.some(
            (a) =>
              Number(a.member_id) === Number(m.id) &&
              String(a.date) >= addDaysISO(today, -days)
          )
      ).length;
    const absent7Days = absentSince(7);
    const absent15Days = absentSince(15);
    const absent30Days = absentSince(30);
    const attendanceByMember = new Map<number, number>();
    for (const a of attendance) {
      if (String(a.date) >= last29Days && String(a.date) <= today) {
        const id = Number(a.member_id);
        attendanceByMember.set(id, (attendanceByMember.get(id) || 0) + 1);
      }
    }
    const regularAttendanceMembers = Array.from(attendanceByMember.values()).filter((n) => n >= 12).length;
    const inactiveMembers = members.filter(
      (m) =>
        m.membership_status === 'Active' &&
        !attendance.some((a) => Number(a.member_id) === Number(m.id) && String(a.date) >= last29Days)
    ).length;
    const upcomingCount = members.filter(
      (m) =>
        m.membership_status === 'Active' &&
        m.membership_end_date &&
        String(m.membership_end_date) >= today &&
        String(m.membership_end_date) <= in7Days
    ).length;
    const newRegistrations = members.filter((m) => inRange(m.joining_date)).length;
    const totalFineAmount = fines.reduce((sum, f) => sum + Number(f.amount || 0), 0);

    const rangePayments = payments.filter((p) => inRange(p.payment_date));
    const paymentStats = {
      totalRevenue: rangePayments
        .filter((p) => p.status === 'Completed')
        .reduce((s, p) => s + Number(p.amount || 0), 0),
      pendingAmount: payments
        .filter((p) => p.status === 'Pending')
        .reduce((s, p) => s + Number(p.amount || 0), 0),
      pendingCount: payments.filter((p) => p.status === 'Pending').length,
    };

    const upcomingExpirations = members
      .filter((m) => m.membership_status === 'Active' && m.membership_end_date && String(m.membership_end_date) >= today && String(m.membership_end_date) <= in14Days)
      .sort((a, b) => String(a.membership_end_date).localeCompare(String(b.membership_end_date)))
      .slice(0, 8)
      .map((m) => {
        const u = userById.get(Number(m.user_id));
        const p = planById.get(Number(m.plan_id));
        return { id: m.id, member_code: m.member_code, full_name: u?.full_name, email: u?.email, phone: u?.phone, plan_name: p?.name ?? null, membership_end_date: m.membership_end_date, membership_status: m.membership_status };
      });

    const recentRegistrations = [...members]
      .sort(byIdDesc)
      .slice(0, 5)
      .map((m) => {
        const u = userById.get(Number(m.user_id));
        const p = planById.get(Number(m.plan_id));
        return { id: m.id, member_code: m.member_code, full_name: u?.full_name, email: u?.email, joining_date: m.joining_date, membership_status: m.membership_status, plan_name: p?.name ?? null };
      });

    const recentPayments = [...payments]
      .sort(byIdDesc)
      .slice(0, 6)
      .map((py) => {
        const m = members.find((x) => Number(x.id) === Number(py.member_id));
        const u = m ? userById.get(Number(m.user_id)) : null;
        const p = planById.get(Number(py.plan_id));
        return { id: py.id, receipt_number: py.receipt_number, amount: py.amount, payment_date: py.payment_date, payment_method: py.payment_method, status: py.status, member_name: u?.full_name, member_code: m?.member_code, plan_name: p?.name ?? null };
      });

    const dailyStart = range.start > addDaysISO(range.end, -30) ? range.start : addDaysISO(range.end, -30);
    const attendanceCounts = new Map<string, number>();
    for (const a of attendance) {
      const date = String(a.date || '');
      if (date >= dailyStart && date <= range.end) attendanceCounts.set(date, (attendanceCounts.get(date) || 0) + 1);
    }
    const attendanceSeries: Array<{ date: string; label: string; count: number }> = [];
    for (let date = dailyStart; date <= range.end; date = addDaysISO(date, 1)) {
      attendanceSeries.push({ date, label: date.slice(5), count: attendanceCounts.get(date) || 0 });
    }

    const byMethod = new Map<string, { method: string; total: number; count: number }>();
    for (const py of payments.filter((p) => p.status === 'Completed')) {
      const method = String(py.payment_method);
      const cur = byMethod.get(method) || { method, total: 0, count: 0 };
      cur.total += Number(py.amount || 0);
      cur.count += 1;
      byMethod.set(method, cur);
    }

    const groupByMonth = (rows: DbRow[], field: string, completedOnly = false) => {
      const grouped = new Map<string, number>();
      for (const row of rows) {
        if (completedOnly && row.status !== 'Completed') continue;
        const date = String(row[field] || '');
        if (!inRange(date)) continue;
        const label = date.slice(0, 7);
        grouped.set(label, (grouped.get(label) || 0) + 1);
      }
      return Array.from(grouped.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([label, value]) => ({ label, value }));
    };
    const monthlyRevenueMap = new Map<string, number>();
    for (const py of rangePayments.filter((p) => p.status === 'Completed')) {
      const label = String(py.payment_date).slice(0, 7);
      monthlyRevenueMap.set(label, (monthlyRevenueMap.get(label) || 0) + Number(py.amount || 0));
    }
    const monthlyRevenue = Array.from(monthlyRevenueMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([label, value]) => ({ label, value }));

    const statusDistribution = new Map<string, number>();
    for (const m of members) {
      const label = displayMembershipStatus(m, today);
      statusDistribution.set(label, (statusDistribution.get(label) || 0) + 1);
    }
    const planDistributionMap = new Map<string, number>();
    for (const m of members) {
      const label = planById.get(Number(m.plan_id))?.name ? String(planById.get(Number(m.plan_id))!.name) : 'No plan';
      planDistributionMap.set(label, (planDistributionMap.get(label) || 0) + 1);
    }
    const trainerPerformance = trainers.map((t) => {
      const user = userById.get(Number(t.user_id));
      const completedWorkouts = workouts.filter(
        (w) => Number(w.trainer_id) === Number(t.id) && w.is_completed && inRange(String(w.completed_at || '').slice(0, 10))
      ).length;
      return {
        label: user?.full_name ?? String(t.id),
        members: members.filter((m) => Number(m.trainer_id) === Number(t.id)).length,
        value: completedWorkouts,
      };
    });
    const paymentStatusMap = new Map<string, number>();
    for (const py of rangePayments) {
      const label = String(py.status || 'Unknown');
      paymentStatusMap.set(label, (paymentStatusMap.get(label) || 0) + 1);
    }

    res.json({
      kpis: {
        ...counts,
        totalTrainers: trainers.length,
        presentToday: todayAttendance,
        todayAttendance,
        totalCheckInsToday: todayAttendance,
        currentlyInside,
        absent7Days,
        absent15Days,
        absent30Days,
        upcomingExpiryMembers: upcomingCount,
        regularAttendanceMembers,
        inactiveMembers,
        newRegistrations,
        monthlyRevenue: paymentStats.totalRevenue,
        totalRevenue: paymentStats.totalRevenue,
        totalFineAmount,
        pendingPaymentsAmount: paymentStats.pendingAmount,
        pendingPaymentsCount: paymentStats.pendingCount,
      },
      upcomingExpirations,
      recentRegistrations,
      recentPayments,
      attendanceSeries,
      revenueByMethod: Array.from(byMethod.values()),
      charts: {
        monthlyRevenue,
        monthlyRegistrations: groupByMonth(members, 'joining_date'),
        dailyAttendance: attendanceSeries,
        monthlyAttendance: groupByMonth(attendance, 'date'),
        memberStatusDistribution: Array.from(statusDistribution.entries()).map(([label, value]) => ({ label, value })),
        planDistribution: Array.from(planDistributionMap.entries())
          .map(([label, value]) => ({ label, value }))
          .sort((a, b) => b.value - a.value),
        trainerPerformance,
        paymentStatus: Array.from(paymentStatusMap.entries()).map(([label, value]) => ({ label, value })),
      },
      filters: range,
    });
  } catch (err) {
    console.error('Admin dashboard error:', err);
    res.status(500).json({ error: 'Failed to load admin dashboard.' });
  }
});

app.get('/api/dashboard/trainer', requireAuth, requireRole('trainer', 'admin'), async (req: AuthRequest, res) => {
  try {
    await syncMembershipStatusesAndNotify();
    const today = todayISO();
    const in14Days = addDaysISO(today, 14);

    let trainerId = req.user!.trainer_id;
    if (!trainerId && req.user!.role === 'admin' && req.query.trainerId) {
      trainerId = Number(req.query.trainerId);
    }
    if (!trainerId) {
      res.status(404).json({ error: 'Trainer profile not found.' });
      return;
    }

    const [trainer, users, members, plans, attendance, workouts, diets, progress] = await Promise.all([
      getTrainerById(Number(trainerId)),
      loadRows(COLLECTIONS.users),
      loadRows(COLLECTIONS.members),
      loadRows(COLLECTIONS.plans),
      loadRows(COLLECTIONS.attendance),
      loadRows(COLLECTIONS.workouts),
      loadRows(COLLECTIONS.diets),
      loadRows(COLLECTIONS.progress),
    ]);
    if (!trainer) {
      res.status(404).json({ error: 'Trainer profile not found.' });
      return;
    }
    const trainerUser = users.find((u) => Number(u.id) === Number(trainer.user_id));
    const userById = new Map(users.map((u) => [Number(u.id), u]));
    const planById = new Map(plans.map((p) => [Number(p.id), p]));

    const assignedMembers = members
      .filter((m) => Number(m.trainer_id) === Number(trainerId))
      .sort((a, b) => String(userById.get(Number(a.user_id))?.full_name || '').localeCompare(String(userById.get(Number(b.user_id))?.full_name || '')))
      .map((m) => {
        const u = userById.get(Number(m.user_id));
        const p = planById.get(Number(m.plan_id));
        const memberProgress = progress.filter((fp) => Number(fp.member_id) === Number(m.id)).sort((a, b) => String(a.recorded_date).localeCompare(String(b.recorded_date)) || Number(a.id) - Number(b.id));
        const latest = memberProgress[memberProgress.length - 1];
        return {
          id: m.id, member_code: m.member_code, full_name: u?.full_name, email: u?.email, phone: u?.phone,
          age: m.age, gender: m.gender, membership_status: m.membership_status, membership_end_date: m.membership_end_date,
          plan_name: p?.name ?? null, latest_weight: latest?.weight_kg ?? null, latest_bmi: latest?.bmi ?? null,
        };
      });

    const todayAttendance = attendance
      .filter((a) => String(a.date) === today && members.some((m) => Number(m.id) === Number(a.member_id) && Number(m.trainer_id) === Number(trainerId)))
      .sort((a, b) => String(b.check_in_time).localeCompare(String(a.check_in_time)))
      .map((a) => {
        const m = members.find((x) => Number(x.id) === Number(a.member_id));
        const u = m ? userById.get(Number(m.user_id)) : null;
        return { id: a.id, member_id: a.member_id, date: a.date, check_in_time: a.check_in_time, check_out_time: a.check_out_time, full_name: u?.full_name, member_code: m?.member_code };
      });

    const upcomingExpirations = members
      .filter((m) => Number(m.trainer_id) === Number(trainerId) && m.membership_end_date && String(m.membership_end_date) <= in14Days)
      .sort((a, b) => String(a.membership_end_date).localeCompare(String(b.membership_end_date)))
      .map((m) => {
        const u = userById.get(Number(m.user_id));
        const p = planById.get(Number(m.plan_id));
        return { id: m.id, member_code: m.member_code, full_name: u?.full_name, plan_name: p?.name ?? null, membership_end_date: m.membership_end_date, membership_status: m.membership_status };
      });

    res.json({
      trainer: {
        id: trainer.id, full_name: trainerUser?.full_name, email: trainerUser?.email, phone: trainerUser?.phone,
        avatar_url: trainerUser?.avatar_url, specialization: trainer.specialization, experience_years: trainer.experience_years, bio: trainer.bio,
      },
      kpis: {
        assignedMembers: assignedMembers.length,
        todayAttendance: todayAttendance.length,
        assignedWorkouts: workouts.filter((w) => Number(w.trainer_id) === Number(trainerId)).length,
        assignedDiets: diets.filter((d) => Number(d.trainer_id) === Number(trainerId)).length,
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

app.get('/api/dashboard/member', requireAuth, requireRole('member'), async (req: AuthRequest, res) => {
  try {
    await syncMembershipStatusesAndNotify();
    const memberId = req.user!.member_id;
    if (!memberId) {
      res.status(404).json({ error: 'Member profile not found.' });
      return;
    }

    const [member, users, plans, trainers, payments, workouts, diets, attendance, progress, notifications] = await Promise.all([
      getMemberById(Number(memberId)),
      loadRows(COLLECTIONS.users),
      loadRows(COLLECTIONS.plans),
      loadRows(COLLECTIONS.trainers),
      loadRows(COLLECTIONS.payments),
      loadRows(COLLECTIONS.workouts),
      loadRows(COLLECTIONS.diets),
      loadRows(COLLECTIONS.attendance),
      loadRows(COLLECTIONS.progress),
      loadRows(COLLECTIONS.notifications),
    ]);
    if (!member) {
      res.status(404).json({ error: 'Member profile not found.' });
      return;
    }
    const user = users.find((u) => Number(u.id) === Number(member.user_id));
    const plan = plans.find((p) => Number(p.id) === Number(member.plan_id));
    const trainer = trainers.find((t) => Number(t.id) === Number(member.trainer_id));
    const trainerUser = trainer ? users.find((u) => Number(u.id) === Number(trainer.user_id)) : null;
    const userById = new Map(users.map((u) => [Number(u.id), u]));
    const trainerById = new Map(trainers.map((t) => [Number(t.id), t]));

    const memberPayload = {
      ...member,
      full_name: user?.full_name, email: user?.email, username: user?.username, phone: user?.phone, avatar_url: user?.avatar_url,
      plan_name: plan?.name ?? null, plan_duration: plan?.duration_days ?? null, plan_price: plan?.price ?? null, plan_benefits: plan?.benefits ?? null,
      trainer_name: trainerUser?.full_name ?? null, trainer_email: trainerUser?.email ?? null, trainer_phone: trainerUser?.phone ?? null,
      trainer_specialization: trainer?.specialization ?? null, trainer_experience: trainer?.experience_years ?? null,
    };

    const myPayments = payments
      .filter((p) => Number(p.member_id) === Number(memberId))
      .sort((a, b) => String(b.payment_date).localeCompare(String(a.payment_date)) || Number(b.id) - Number(a.id))
      .map((p) => ({ ...p, plan_name: plans.find((pl) => Number(pl.id) === Number(p.plan_id))?.name ?? null }));

    const myWorkouts = workouts
      .filter((w) => Number(w.member_id) === Number(memberId))
      .sort((a, b) => Number(a.is_completed || 0) - Number(b.is_completed || 0) || Number(b.id) - Number(a.id))
      .map((w) => {
        const t = trainerById.get(Number(w.trainer_id));
        const tu = t ? userById.get(Number(t.user_id)) : null;
        return { ...w, trainer_name: tu?.full_name ?? null };
      });

    const mealOrder: Record<string, number> = { Breakfast: 1, Lunch: 2, Snacks: 3, Dinner: 4 };
    const myDiets = diets
      .filter((d) => Number(d.member_id) === Number(memberId))
      .sort((a, b) => (mealOrder[String(a.meal_category)] || 9) - (mealOrder[String(b.meal_category)] || 9) || Number(b.id) - Number(a.id))
      .map((d) => {
        const t = trainerById.get(Number(d.trainer_id));
        const tu = t ? userById.get(Number(t.user_id)) : null;
        return { ...d, trainer_name: tu?.full_name ?? null };
      });

    const myAttendance = attendance
      .filter((a) => Number(a.member_id) === Number(memberId))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || Number(b.id) - Number(a.id))
      .slice(0, 30);

    const myProgress = progress
      .filter((p) => Number(p.member_id) === Number(memberId))
      .sort((a: DbRow, b: DbRow) => String(a.recorded_date).localeCompare(String(b.recorded_date)) || Number(a.id) - Number(b.id));

    const myNotifications = notifications
      .filter((n) => Number(n.user_id) === Number(req.user!.id))
      .sort(byIdDesc)
      .slice(0, 30);

    const memberAttendance = attendance.filter((a) => Number(a.member_id) === Number(memberId));
    const monthPrefix = todayISO().slice(0, 7);
    const attendanceStats = {
      total_days: memberAttendance.length,
      month_days: memberAttendance.filter((a) => String(a.date).startsWith(monthPrefix)).length,
      present_today: memberAttendance.some((a) => String(a.date) === todayISO()) ? 1 : 0,
    };

    res.json({ member: memberPayload, payments: myPayments, workouts: myWorkouts, diets: myDiets, attendance: myAttendance, attendanceStats, progress: myProgress, notifications: myNotifications });
  } catch (err) {
    console.error('Member dashboard error:', err);
    res.status(500).json({ error: 'Failed to load member dashboard.' });
  }
});

// -------------------- MEMBERS MANAGEMENT --------------------

app.get('/api/members', requireAuth, requireRole('admin', 'trainer'), async (req: AuthRequest, res) => {
  try {
    await syncMembershipStatusesAndNotify();
    const q = String(req.query.q || '').trim().toLowerCase();
    const status = String(req.query.status || '').trim();
    const sortBy = String(req.query.sortBy || 'id');
    const sortDir = String(req.query.sortDir || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    const page = parsePositiveInt(req.query.page, 1);
    const pageSize = Math.min(50, parsePositiveInt(req.query.pageSize, 10));

    const [members, users, plans, trainers, payments, history] = await Promise.all([
      loadRows(COLLECTIONS.members),
      loadRows(COLLECTIONS.users),
      loadRows(COLLECTIONS.plans),
      loadRows(COLLECTIONS.trainers),
      loadRows(COLLECTIONS.payments),
      loadRows(COLLECTIONS.membershipHistory),
    ]);
    const userById = new Map(users.map((u) => [Number(u.id), u]));
    const planById = new Map(plans.map((p) => [Number(p.id), p]));
    const trainerById = new Map(trainers.map((t) => [Number(t.id), t]));
    const latestPaymentByMember = new Map<number, string>();
    for (const py of [...payments].sort(byIdDesc)) {
      const id = Number(py.member_id);
      if (!latestPaymentByMember.has(id)) latestPaymentByMember.set(id, String(py.status || 'Unpaid'));
    }
    const latestRenewalByMember = new Map<number, string | null>();
    for (const h of [...history].sort(byIdDesc)) {
      const id = Number(h.member_id);
      if (!latestRenewalByMember.has(id)) latestRenewalByMember.set(id, h.renewal_date ? String(h.renewal_date) : null);
    }

    let items: DbRow[] = members.map((m) => {
      const u = userById.get(Number(m.user_id));
      const plan = planById.get(Number(m.plan_id));
      const trainer = trainerById.get(Number(m.trainer_id));
      const trainerUser = trainer ? userById.get(Number(trainer.user_id)) : null;
      return {
        ...m,
        full_name: u?.full_name,
        email: u?.email,
        username: u?.username,
        phone: u?.phone,
        avatar_url: u?.avatar_url,
        plan_name: plan?.name ?? null,
        plan_price: plan?.price ?? null,
        plan_duration: plan?.duration_days ?? null,
        trainer_name: trainerUser?.full_name ?? null,
        payment_status: latestPaymentByMember.get(Number(m.id)) ?? 'Unpaid',
        last_renewal_date: latestRenewalByMember.get(Number(m.id)) ?? null,
        membership_status: displayMembershipStatus(m),
      };
    });

    if (req.user!.role === 'trainer') {
      items = items.filter((m) => Number(m.trainer_id) === Number(req.user!.trainer_id ?? -1));
    } else if (req.query.trainerId) {
      items = items.filter((m) => Number(m.trainer_id) === Number(req.query.trainerId));
    }

    if (status === 'Expiring Soon') {
      items = items.filter((m) => m.membership_status === 'Expiring Soon');
    } else if (status === 'Pending Renewal') {
      items = items.filter((m) => m.membership_status === 'Pending Renewal');
    } else if (status && ['Active', 'Expired', 'Pending'].includes(status)) {
      items = items.filter((m) => m.membership_status === status);
    }
    if (q) {
      items = items.filter((m) => includesText(m.full_name, q) || includesText(m.email, q) || includesText(m.member_code, q) || includesText(m.phone, q));
    }

    const sortColumnMap: Record<string, string> = { name: 'full_name', joining_date: 'joining_date', membership_end_date: 'membership_end_date', status: 'membership_status', id: 'id' };
    const orderCol = sortColumnMap[sortBy] || 'id';
    items = sortByField(items, orderCol, sortDir);

    const total = items.length;
    const offset = (page - 1) * pageSize;
    const paged = items.slice(offset, offset + pageSize);

    res.json({ items: paged, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) });
  } catch (err) {
    console.error('List members error:', err);
    res.status(500).json({ error: 'Failed to load members.' });
  }
});

app.get('/api/members/me/qr', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (req.user!.role !== 'member' || !req.user!.member_id) {
      res.status(403).json({ error: 'Member QR passes are available to member accounts.' });
      return;
    }
    const member = await getMemberById(Number(req.user!.member_id));
    if (!member?.qr_token) {
      res.status(404).json({ error: 'Member QR pass was not found.' });
      return;
    }
    const [plans, payments, history] = await Promise.all([
      loadRows(COLLECTIONS.plans),
      loadRows(COLLECTIONS.payments),
      loadRows(COLLECTIONS.membershipHistory),
    ]);
    const plan = plans.find((p) => Number(p.id) === Number(member.plan_id));
    const memberPayments = payments
      .filter((p) => Number(p.member_id) === Number(member.id))
      .sort(byIdDesc);
    const memberHistory = history
      .filter((h) => Number(h.member_id) === Number(member.id))
      .sort(byIdDesc);
    res.json({
      id: member.id,
      member_code: member.member_code,
      qr_token: member.qr_token,
      plan_name: plan?.name ?? null,
      membership_start_date: member.membership_start_date ?? null,
      membership_end_date: member.membership_end_date ?? null,
      membership_status: displayMembershipStatus(member),
      payment_status: memberPayments[0]?.status ?? 'Unpaid',
      last_renewal_date: memberHistory[0]?.renewal_date ?? null,
    });
  } catch (err) {
    console.error('Member QR pass error:', err);
    res.status(500).json({ error: 'Failed to load member QR pass.' });
  }
});

app.get('/api/members/:id/qr', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const member = await getMemberById(Number(req.params.id));
    if (!member) {
      res.status(404).json({ error: 'Member was not found.' });
      return;
    }
    const user = await getUserById(Number(member.user_id));
    res.json({
      id: member.id,
      member_code: member.member_code,
      qr_token: member.qr_token ?? null,
      full_name: user?.full_name ?? null,
    });
  } catch (err) {
    console.error('Member QR lookup error:', err);
    res.status(500).json({ error: 'Failed to load member QR code.' });
  }
});

app.post('/api/members', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const { full_name, email, phone, password, age, gender, address, joining_date, trainer_id, plan_id } = req.body ?? {};
    if (!full_name || !email) {
      res.status(400).json({ error: 'Member name and email are required.' });
      return;
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const users = await loadRows(COLLECTIONS.users);
    if (users.find((u) => String(u.email).toLowerCase() === cleanEmail)) {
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
    let planRow: DbRow | null = null;
    if (plan_id) {
      planRow = await getPlanById(Number(plan_id));
      if (!planRow || !planRow.is_active) {
        res.status(400).json({ error: 'Select an active membership plan.' });
        return;
      }
      startDate = joinDate;
      endDate = addDaysISO(joinDate, Number(planRow.duration_days));
      status = 'Active';
    }

    const userId = await insertRow(COLLECTIONS.users, {
      email: cleanEmail,
      username,
      password_hash: hashPassword(rawPass),
      role: 'member',
      full_name: String(full_name).trim(),
      phone: String(phone || '').trim(),
      avatar_url: '',
      is_active: 1,
      created_at: sqlNow(),
    });
    const memberId = await nextId(COLLECTIONS.members);
    const memberCode = memberCodeForId(memberId);
    await setRowWithId(COLLECTIONS.members, memberId, {
      user_id: userId,
      member_code: memberCode,
      age: Math.max(14, Math.min(100, Number(age) || 25)),
      gender: ['Male', 'Female', 'Other'].includes(gender) ? gender : 'Other',
      address: String(address || '').trim(),
      joining_date: joinDate,
      trainer_id: trainer_id ? Number(trainer_id) : null,
      plan_id: plan_id ? Number(plan_id) : null,
      membership_start_date: startDate,
      membership_end_date: endDate,
      membership_status: status,
      qr_token: crypto.randomUUID(),
      created_at: sqlNow(),
    });

    if (planRow && startDate && endDate) {
      await insertRow(COLLECTIONS.membershipHistory, {
        member_id: memberId,
        plan_id: Number(planRow.id),
        start_date: startDate,
        end_date: endDate,
        renewal_date: startDate,
        payment_id: null,
        notes: '',
        created_at: sqlNow(),
      });
    }

    await createNotification(userId, 'Membership Profile Created', `Welcome ${String(full_name).trim()}! Your member ID is ${memberCode}.`, 'membership');
    res.status(201).json({ id: memberId, member_code: memberCode });
  } catch (err) {
    console.error('Create member error:', err);
    res.status(500).json({ error: 'Failed to create member.' });
  }
});

app.patch('/api/members/:id', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const memberId = Number(req.params.id);
    const existing = await getMemberById(memberId);
    if (!existing) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }

    const { full_name, email, phone, age, gender, address, joining_date, trainer_id, membership_status } = req.body ?? {};
    const userCur = await getUserById(Number(existing.user_id));
    if (!userCur) {
      res.status(404).json({ error: 'Member user record not found.' });
      return;
    }

    if (full_name || email || phone !== undefined) {
      await updateRow(COLLECTIONS.users, existing.user_id, {
        full_name: full_name ? String(full_name).trim() : userCur.full_name,
        email: email ? String(email).trim().toLowerCase() : userCur.email,
        phone: phone !== undefined ? String(phone).trim() : userCur.phone,
      });
    }

    const validStatus = ['Active', 'Expired', 'Pending'].includes(membership_status) ? membership_status : existing.membership_status;
    await updateRow(COLLECTIONS.members, memberId, {
      age: age ? Math.max(14, Math.min(100, Number(age))) : existing.age,
      gender: ['Male', 'Female', 'Other'].includes(gender) ? gender : existing.gender,
      address: address !== undefined ? String(address).trim() : existing.address,
      joining_date: joining_date || existing.joining_date,
      trainer_id: trainer_id === '' || trainer_id === null ? null : trainer_id ? Number(trainer_id) : existing.trainer_id,
      membership_status: validStatus,
    });

    res.json({ ok: true });
  } catch (err) {
    console.error('Update member error:', err);
    res.status(500).json({ error: 'Failed to update member.' });
  }
});

app.delete('/api/members/:id', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const memberId = Number(req.params.id);
    const existing = await getMemberById(memberId);
    if (!existing) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }
    // Delete the user; cascade-like cleanup for related rows.
    const userId = Number(existing.user_id);
    await deleteRow(COLLECTIONS.users, userId);
    // clean related collections
    const [
      members, sessions, tokens, payments, workouts, diets, attendance, progress, notifications,
      history, reminderLogs, fines, exceptions, steamAppointments,
    ] = await Promise.all([
      loadRows(COLLECTIONS.members), loadRows(COLLECTIONS.sessions), loadRows(COLLECTIONS.passwordResetTokens),
      loadRows(COLLECTIONS.payments), loadRows(COLLECTIONS.workouts), loadRows(COLLECTIONS.diets),
      loadRows(COLLECTIONS.attendance), loadRows(COLLECTIONS.progress), loadRows(COLLECTIONS.notifications),
      loadRows(COLLECTIONS.membershipHistory), loadRows(COLLECTIONS.reminderLogs), loadRows(COLLECTIONS.fines),
      loadRows(COLLECTIONS.attendanceExceptions), loadRows(COLLECTIONS.steamAppointments),
    ]);
    const memberIds = members.filter((m) => Number(m.user_id) === userId).map((m) => Number(m.id));
    const deleteForMembers = (rows: DbRow[]) =>
      rows.filter((row) => memberIds.includes(Number(row.member_id))).map((row) => row.id);
    await Promise.all([
      deleteRows(COLLECTIONS.members, members.filter((m) => Number(m.user_id) === userId).map((m) => m.id)),
      deleteRows(COLLECTIONS.sessions, sessions.filter((s) => Number(s.user_id) === userId).map((s) => s.id)),
      deleteRows(COLLECTIONS.passwordResetTokens, tokens.filter((t) => Number(t.user_id) === userId).map((t) => t.id)),
      deleteRows(COLLECTIONS.notifications, notifications.filter((n) => Number(n.user_id) === userId).map((n) => n.id)),
      deleteRows(COLLECTIONS.payments, deleteForMembers(payments)),
      deleteRows(COLLECTIONS.workouts, deleteForMembers(workouts)),
      deleteRows(COLLECTIONS.diets, deleteForMembers(diets)),
      deleteRows(COLLECTIONS.attendance, deleteForMembers(attendance)),
      deleteRows(COLLECTIONS.progress, deleteForMembers(progress)),
      deleteRows(COLLECTIONS.membershipHistory, deleteForMembers(history)),
      deleteRows(COLLECTIONS.reminderLogs, deleteForMembers(reminderLogs)),
      deleteRows(COLLECTIONS.fines, deleteForMembers(fines)),
      deleteRows(COLLECTIONS.attendanceExceptions, deleteForMembers(exceptions)),
      deleteRows(COLLECTIONS.steamAppointments, deleteForMembers(steamAppointments)),
    ]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete member error:', err);
    res.status(500).json({ error: 'Failed to delete member.' });
  }
});

app.post('/api/members/:id/assign-trainer', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const memberId = Number(req.params.id);
    const { trainer_id } = req.body ?? {};
    const member = await getMemberById(memberId);
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }

    if (!trainer_id) {
      await updateRow(COLLECTIONS.members, memberId, { trainer_id: null });
      res.json({ ok: true });
      return;
    }

    const trainer = await getTrainerById(Number(trainer_id));
    if (!trainer) {
      res.status(404).json({ error: 'Trainer not found.' });
      return;
    }
    const trainerUser = await getUserById(Number(trainer.user_id));

    await updateRow(COLLECTIONS.members, memberId, { trainer_id: Number(trainer.id) });
    await createNotification(Number(member.user_id), 'Trainer Assigned', `${trainerUser?.full_name || 'A trainer'} has been assigned as your personal trainer.`, 'general');
    res.json({ ok: true });
  } catch (err) {
    console.error('Assign trainer error:', err);
    res.status(500).json({ error: 'Failed to assign trainer.' });
  }
});

app.post('/api/members/:id/assign-plan', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const memberId = Number(req.params.id);
    const { plan_id, start_date } = req.body ?? {};
    const member = await getMemberById(memberId);
    const plan = await getPlanById(Number(plan_id));
    if (!member || !plan) {
      res.status(404).json({ error: 'Member or membership plan not found.' });
      return;
    }
    if (!plan.is_active) {
      res.status(400).json({ error: 'Select an active membership plan.' });
      return;
    }

    const start = start_date || todayISO();
    const end = addDaysISO(start, Number(plan.duration_days));
    await updateRow(COLLECTIONS.members, memberId, { plan_id: Number(plan.id), membership_start_date: start, membership_end_date: end, membership_status: 'Active' });
    await insertRow(COLLECTIONS.membershipHistory, {
      member_id: memberId,
      plan_id: Number(plan.id),
      start_date: start,
      end_date: end,
      renewal_date: start,
      payment_id: null,
      notes: '',
      created_at: sqlNow(),
    });
    await createNotification(Number(member.user_id), 'Membership Plan Assigned', `Your ${plan.name} plan is active from ${start} to ${end}.`, 'membership');
    res.json({ start_date: start, end_date: end, status: 'Active' });
  } catch (err) {
    console.error('Assign plan error:', err);
    res.status(500).json({ error: 'Failed to assign membership plan.' });
  }
});

app.post('/api/members/:id/renew', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const memberId = Number(req.params.id);
    const { plan_id, payment_method, transaction_id } = req.body ?? {};
    const member = await getMemberById(memberId);
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }
    const chosenPlanId = plan_id ? Number(plan_id) : Number(member.plan_id);
    const plan = await getPlanById(chosenPlanId);
    if (!plan || !plan.is_active) {
      res.status(400).json({ error: 'Please select a valid active membership plan to renew.' });
      return;
    }
    const method = String(payment_method || '').trim();
    const txnId = String(transaction_id || '').trim();
    if (!method || !txnId) {
      res.status(400).json({ error: 'Payment method and transaction ID are required for renewal.' });
      return;
    }

    const today = todayISO();
    const newStart =
      member.membership_status === 'Active' && member.membership_end_date && String(member.membership_end_date) >= today
        ? addDaysISO(String(member.membership_end_date), 1)
        : today;
    const newEnd = addDaysISO(newStart, Number(plan.duration_days));

    await updateRow(COLLECTIONS.members, memberId, {
      plan_id: Number(plan.id),
      membership_start_date: newStart,
      membership_end_date: newEnd,
      membership_status: 'Active',
    });
    const paymentId = await insertRow(COLLECTIONS.payments, {
      member_id: memberId,
      plan_id: Number(plan.id),
      amount: Number(plan.price || 0),
      currency_code: 'INR',
      payment_date: today,
      payment_method: method,
      transaction_id: txnId,
      status: 'Pending',
      confirmed_by: null,
      confirmed_at: null,
      receipt_number: generateReceiptNumber(),
      notes: 'Membership renewal awaiting payment confirmation',
      created_at: sqlNow(),
    });
    await insertRow(COLLECTIONS.membershipHistory, {
      member_id: memberId,
      plan_id: Number(plan.id),
      start_date: newStart,
      end_date: newEnd,
      renewal_date: today,
      payment_id: paymentId,
      notes: '',
      created_at: sqlNow(),
    });
    await createNotification(Number(member.user_id), 'Membership Renewed', `Your ${plan.name} membership has been renewed and is valid through ${newEnd}.`, 'membership');
    const payment = await getRow<DbRow>(COLLECTIONS.payments, paymentId);
    res.json({ start_date: newStart, end_date: newEnd, status: 'Active', payment_status: 'Pending', receipt_number: payment?.receipt_number ?? null });
  } catch (err) {
    console.error('Renew error:', err);
    res.status(500).json({ error: 'Failed to renew membership.' });
  }
});

// -------------------- TRAINERS MANAGEMENT --------------------

app.get('/api/trainers', requireAuth, async (_req, res) => {
  try {
    const [trainers, users, members] = await Promise.all([
      loadRows(COLLECTIONS.trainers),
      loadRows(COLLECTIONS.users),
      loadRows(COLLECTIONS.members),
    ]);
    const userById = new Map(users.map((u) => [Number(u.id), u]));
    const items = [...trainers]
      .sort(byIdDesc)
      .map((t) => {
        const u = userById.get(Number(t.user_id));
        return {
          ...t,
          full_name: u?.full_name,
          email: u?.email,
          username: u?.username,
          phone: u?.phone,
          avatar_url: u?.avatar_url,
          assigned_count: members.filter((m) => Number(m.trainer_id) === Number(t.id)).length,
        };
      });
    res.json({ items });
  } catch (err) {
    console.error('List trainers error:', err);
    res.status(500).json({ error: 'Failed to load trainers.' });
  }
});

app.post('/api/trainers', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const { full_name, email, phone, password, specialization, experience_years, salary, bio } = req.body ?? {};
    if (!full_name || !email || !specialization) {
      res.status(400).json({ error: 'Trainer name, email, and specialization are required.' });
      return;
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const users = await loadRows(COLLECTIONS.users);
    if (users.find((u) => String(u.email).toLowerCase() === cleanEmail)) {
      res.status(409).json({ error: 'Email is already registered.' });
      return;
    }

    const username = `${cleanEmail.split('@')[0].replace(/[^a-z0-9._-]/g, '')}${crypto.randomInt(10, 99)}`;
    const rawPass = password && String(password).length >= 6 ? String(password) : 'Trainer@123';

    const userId = await insertRow(COLLECTIONS.users, {
      email: cleanEmail,
      username,
      password_hash: hashPassword(rawPass),
      role: 'trainer',
      full_name: String(full_name).trim(),
      phone: String(phone || '').trim(),
      avatar_url: '',
      is_active: 1,
      created_at: sqlNow(),
    });
    const trainerId = await insertRow(COLLECTIONS.trainers, {
      user_id: userId,
      specialization: String(specialization).trim(),
      experience_years: Math.max(0, Number(experience_years) || 1),
      salary: Math.max(0, Number(salary) || 0),
      currency_code: 'INR',
      bio: String(bio || '').trim(),
      created_at: sqlNow(),
    });
    res.status(201).json({ id: trainerId });
  } catch (err) {
    console.error('Create trainer error:', err);
    res.status(500).json({ error: 'Failed to add trainer.' });
  }
});

app.patch('/api/trainers/:id', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const trainerId = Number(req.params.id);
    const existing = await getTrainerById(trainerId);
    if (!existing) {
      res.status(404).json({ error: 'Trainer not found.' });
      return;
    }

    const { full_name, email, phone, specialization, experience_years, salary, bio } = req.body ?? {};
    const uCur = await getUserById(Number(existing.user_id));
    if (!uCur) {
      res.status(404).json({ error: 'Trainer user record not found.' });
      return;
    }

    await updateRow(COLLECTIONS.users, existing.user_id, {
      full_name: full_name ? String(full_name).trim() : uCur.full_name,
      email: email ? String(email).trim().toLowerCase() : uCur.email,
      phone: phone !== undefined ? String(phone).trim() : uCur.phone,
    });
    await updateRow(COLLECTIONS.trainers, trainerId, {
      specialization: specialization ? String(specialization).trim() : existing.specialization,
      experience_years: experience_years !== undefined ? Math.max(0, Number(experience_years)) : existing.experience_years,
      salary: salary !== undefined ? Math.max(0, Number(salary)) : existing.salary,
      currency_code: 'INR',
      bio: bio !== undefined ? String(bio).trim() : existing.bio,
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('Update trainer error:', err);
    res.status(500).json({ error: 'Failed to update trainer.' });
  }
});

app.delete('/api/trainers/:id', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const trainerId = Number(req.params.id);
    const existing = await getTrainerById(trainerId);
    if (!existing) {
      res.status(404).json({ error: 'Trainer not found.' });
      return;
    }
    const userId = Number(existing.user_id);
    const [
      members, workouts, diets, sessions, tokens, notifications, trainers,
      payments, fines, exceptions, steamBlocks, steamAppointments,
    ] = await Promise.all([
      loadRows(COLLECTIONS.members), loadRows(COLLECTIONS.workouts), loadRows(COLLECTIONS.diets),
      loadRows(COLLECTIONS.sessions), loadRows(COLLECTIONS.passwordResetTokens),
      loadRows(COLLECTIONS.notifications), loadRows(COLLECTIONS.trainers),
      loadRows(COLLECTIONS.payments), loadRows(COLLECTIONS.fines),
      loadRows(COLLECTIONS.attendanceExceptions), loadRows(COLLECTIONS.steamBlocks),
      loadRows(COLLECTIONS.steamAppointments),
    ]);
    if (
      steamBlocks.some((b) => Number(b.created_by) === userId) ||
      exceptions.some((x) => Number(x.admin_id) === userId)
    ) {
      res.status(409).json({ error: 'This trainer is referenced by attendance exceptions or steam bath blocks. Reassign those records first.' });
      return;
    }
    await deleteRow(COLLECTIONS.users, userId);
    await Promise.all([
      deleteRows(COLLECTIONS.trainers, trainers.filter((t) => Number(t.user_id) === userId).map((t) => t.id)),
      deleteRows(COLLECTIONS.workouts, workouts.filter((w) => Number(w.trainer_id) === trainerId).map((w) => w.id)),
      deleteRows(COLLECTIONS.diets, diets.filter((d) => Number(d.trainer_id) === trainerId).map((d) => d.id)),
      deleteRows(COLLECTIONS.sessions, sessions.filter((s) => Number(s.user_id) === userId).map((s) => s.id)),
      deleteRows(COLLECTIONS.passwordResetTokens, tokens.filter((t) => Number(t.user_id) === userId).map((t) => t.id)),
      deleteRows(COLLECTIONS.notifications, notifications.filter((n) => Number(n.user_id) === userId).map((n) => n.id)),
      patchWhere(COLLECTIONS.members, (m) => Number(m.trainer_id) === trainerId, { trainer_id: null }),
      patchWhere(COLLECTIONS.payments, (p) => Number(p.confirmed_by) === userId, { confirmed_by: null }),
      patchWhere(COLLECTIONS.fines, (f) => Number(f.issued_by) === userId, { issued_by: null }),
      patchWhere(COLLECTIONS.steamAppointments, (a) => Number(a.reviewed_by) === userId, { reviewed_by: null }),
    ]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete trainer error:', err);
    res.status(500).json({ error: 'Failed to delete trainer.' });
  }
});

// -------------------- MEMBERSHIP PLANS --------------------

app.get('/api/plans', requireAuth, async (req: AuthRequest, res) => {
  try {
    const [plans, members] = await Promise.all([loadRows(COLLECTIONS.plans), loadRows(COLLECTIONS.members)]);
    const visiblePlans = req.user!.role === 'admin' ? plans : plans.filter((p) => Number(p.is_active) === 1);
    const items = visiblePlans
      .sort((a, b) => Number(a.duration_days) - Number(b.duration_days))
      .map((p) => ({
        ...p,
        description: p.description ?? '',
        active_subscribers: members.filter((m) => Number(m.plan_id) === Number(p.id) && m.membership_status === 'Active').length,
      }));
    res.json({ items });
  } catch (err) {
    console.error('List plans error:', err);
    res.status(500).json({ error: 'Failed to load membership plans.' });
  }
});

app.post('/api/plans', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const { name, duration_days, price, benefits, description, is_active } = req.body ?? {};
    if (!name || !duration_days || price === undefined) {
      res.status(400).json({ error: 'Plan name, duration days, and price are required.' });
      return;
    }
    const existing = (await loadRows(COLLECTIONS.plans)).find((p) => String(p.name).toLowerCase() === String(name).trim().toLowerCase());
    if (existing) {
      res.status(409).json({ error: 'A plan with this name already exists.' });
      return;
    }
    const id = await insertRow(COLLECTIONS.plans, {
      name: String(name).trim(),
      duration_days: Math.max(1, Number(duration_days)),
      price: Math.max(0, Number(price)),
      currency_code: 'INR',
      benefits: String(benefits || '').trim(),
      description: String(description || '').trim(),
      is_active: is_active === 0 ? 0 : 1,
      created_at: sqlNow(),
    });
    res.status(201).json({ id });
  } catch (err) {
    console.error('Create plan error:', err);
    res.status(500).json({ error: 'Failed to create membership plan (name must be unique).' });
  }
});

app.patch('/api/plans/:id', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const planId = Number(req.params.id);
    const existing = await getPlanById(planId);
    if (!existing) {
      res.status(404).json({ error: 'Membership plan not found.' });
      return;
    }
    const { name, duration_days, price, benefits, description, is_active } = req.body ?? {};
    await updateRow(COLLECTIONS.plans, planId, {
      name: name ? String(name).trim() : existing.name,
      duration_days: duration_days ? Math.max(1, Number(duration_days)) : existing.duration_days,
      price: price !== undefined ? Math.max(0, Number(price)) : existing.price,
      currency_code: 'INR',
      benefits: benefits !== undefined ? String(benefits).trim() : existing.benefits,
      description: description !== undefined ? String(description).trim() : existing.description ?? '',
      is_active: is_active === undefined ? (existing.is_active === undefined ? 1 : existing.is_active) : is_active ? 1 : 0,
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('Update plan error:', err);
    res.status(500).json({ error: 'Failed to update membership plan.' });
  }
});

app.delete('/api/plans/:id', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const planId = Number(req.params.id);
    const [members, history] = await Promise.all([
      loadRows(COLLECTIONS.members),
      loadRows(COLLECTIONS.membershipHistory),
    ]);
    if (members.some((m) => Number(m.plan_id) === planId) || history.some((h) => Number(h.plan_id) === planId)) {
      res.status(409).json({ error: 'This plan is assigned to members. Deactivate it instead.' });
      return;
    }
    await deleteRow(COLLECTIONS.plans, planId);
    await Promise.all([
      patchWhere(COLLECTIONS.members, (m) => Number(m.plan_id) === planId, { plan_id: null }),
      patchWhere(COLLECTIONS.payments, (p) => Number(p.plan_id) === planId, { plan_id: null }),
    ]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete plan error:', err);
    res.status(500).json({ error: 'Failed to delete plan.' });
  }
});

// -------------------- PAYMENTS & RECEIPTS --------------------

app.get('/api/payments', requireAuth, requireRole('admin', 'member'), async (req: AuthRequest, res) => {
  try {
    const q = String(req.query.q || '').trim().toLowerCase();
    const status = String(req.query.status || '').trim();
    const method = String(req.query.method || '').trim();
    const page = parsePositiveInt(req.query.page, 1);
    const pageSize = Math.min(50, parsePositiveInt(req.query.pageSize, 12));

    const [payments, members, users, plans] = await Promise.all([
      loadRows(COLLECTIONS.payments),
      loadRows(COLLECTIONS.members),
      loadRows(COLLECTIONS.users),
      loadRows(COLLECTIONS.plans),
    ]);
    const memberById = new Map(members.map((m) => [Number(m.id), m]));
    const userById = new Map(users.map((u) => [Number(u.id), u]));
    const planById = new Map(plans.map((p) => [Number(p.id), p]));

    const scopedForMember = payments.filter((p) => req.user!.role !== 'member' || Number(p.member_id) === Number(req.user!.member_id ?? -1));
    let items: DbRow[] = scopedForMember.map((p) => {
      const m = memberById.get(Number(p.member_id));
      const u = m ? userById.get(Number(m.user_id)) : null;
      const plan = planById.get(Number(p.plan_id));
      const confirmer = p.confirmed_by ? userById.get(Number(p.confirmed_by)) : null;
      return {
        ...p,
        member_name: u?.full_name,
        member_email: u?.email,
        member_code: m?.member_code,
        plan_name: plan?.name ?? null,
        confirmed_by_name: confirmer?.full_name ?? null,
      };
    });

    if (status && ['Pending', 'Completed'].includes(status)) items = items.filter((p) => p.status === status);
    if (method && ['Cash', 'UPI', 'Card'].includes(method)) items = items.filter((p) => p.payment_method === method);
    if (q) items = items.filter((p) => includesText(p.member_name, q) || includesText(p.transaction_id, q) || includesText(p.receipt_number, q));

    items = items.sort((a, b) => String(b.payment_date).localeCompare(String(a.payment_date)) || Number(b.id) - Number(a.id));
    const total = items.length;
    const paged = items.slice((page - 1) * pageSize, (page - 1) * pageSize + pageSize);

    const summary = {
      total_completed: scopedForMember.filter((p) => p.status === 'Completed').reduce((s, p) => s + Number(p.amount || 0), 0),
      total_pending: scopedForMember.filter((p) => p.status === 'Pending').reduce((s, p) => s + Number(p.amount || 0), 0),
    };

    res.json({ items: paged, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)), summary });
  } catch (err) {
    console.error('List payments error:', err);
    res.status(500).json({ error: 'Failed to load payments.' });
  }
});

app.post('/api/payments', requireAuth, requireRole('admin'), async (req, res) => {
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

    const member = await getMemberById(Number(member_id));
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }

    const receiptNumber = generateReceiptNumber();
    const cleanAmount = Math.max(0.01, Number(amount));
    const payDate = payment_date || todayISO();
    const id = await insertRow(COLLECTIONS.payments, {
      member_id: Number(member.id),
      plan_id: plan_id ? Number(plan_id) : null,
      amount: cleanAmount,
      currency_code: 'INR',
      payment_date: payDate,
      payment_method,
      transaction_id: String(transaction_id).trim(),
      status: 'Pending',
      confirmed_by: null,
      confirmed_at: null,
      receipt_number: receiptNumber,
      notes: String(notes || '').trim(),
      created_at: sqlNow(),
    });

    await createNotification(
      Number(member.user_id),
      'Payment Recorded (Pending Confirmation)',
      `Payment of ${formatCurrency(cleanAmount)} via ${payment_method} (${String(transaction_id).trim()}) is recorded and awaiting confirmation.`,
      'payment'
    );
    res.status(201).json({ id, receipt_number: receiptNumber, status: 'Pending' });
  } catch (err) {
    console.error('Record payment error:', err);
    res.status(500).json({ error: 'Failed to record payment.' });
  }
});

app.patch('/api/payments/:id/confirm', requireAuth, requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const paymentId = Number(req.params.id);
    const payment = await getRow<DbRow>(COLLECTIONS.payments, paymentId);
    if (!payment) {
      res.status(404).json({ error: 'Payment record not found.' });
      return;
    }
    if (payment.status === 'Completed') {
      res.status(400).json({ error: 'Payment is already confirmed.' });
      return;
    }

    const member = await getMemberById(Number(payment.member_id));
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }

    await updateRow(COLLECTIONS.payments, paymentId, { status: 'Completed', confirmed_by: req.user!.id, confirmed_at: new Date().toISOString() });

    if (payment.plan_id) {
      const [plan, history] = await Promise.all([
        getPlanById(Number(payment.plan_id)),
        loadRows(COLLECTIONS.membershipHistory),
      ]);
      const alreadyRecorded = history.some((h) => Number(h.payment_id) === paymentId);
      if (plan && !alreadyRecorded) {
        const today = todayISO();
        const baseDate =
          member.membership_status === 'Active' && member.membership_end_date && String(member.membership_end_date) >= today
            ? addDaysISO(String(member.membership_end_date), 1)
            : today;
        const endDate = addDaysISO(baseDate, Number(plan.duration_days));
        await updateRow(COLLECTIONS.members, Number(member.id), {
          plan_id: Number(plan.id),
          membership_start_date: baseDate,
          membership_end_date: endDate,
          membership_status: 'Active',
        });
        await insertRow(COLLECTIONS.membershipHistory, {
          member_id: Number(member.id),
          plan_id: Number(plan.id),
          start_date: baseDate,
          end_date: endDate,
          renewal_date: today,
          payment_id: paymentId,
          notes: '',
          created_at: sqlNow(),
        });
      }
    }

    await createNotification(
      Number(member.user_id),
      'Payment Confirmed',
      `Your payment of ${formatCurrency(payment.amount)} (Receipt ${payment.receipt_number}) has been confirmed.`,
      'payment'
    );
    res.json({ ok: true, status: 'Completed' });
  } catch (err) {
    console.error('Confirm payment error:', err);
    res.status(500).json({ error: 'Failed to confirm payment.' });
  }
});

app.get('/api/payments/:id/receipt', requireAuth, requireRole('admin', 'member'), async (req: AuthRequest, res) => {
  try {
    const paymentId = Number(req.params.id);
    const [payment, members, users, plans] = await Promise.all([
      getRow<DbRow>(COLLECTIONS.payments, paymentId),
      loadRows(COLLECTIONS.members),
      loadRows(COLLECTIONS.users),
      loadRows(COLLECTIONS.plans),
    ]);
    if (!payment) {
      res.status(404).json({ error: 'Receipt not found.' });
      return;
    }
    const member = members.find((m) => Number(m.id) === Number(payment.member_id));
    const user = member ? users.find((u) => Number(u.id) === Number(member.user_id)) : null;
    const plan = plans.find((p) => Number(p.id) === Number(payment.plan_id));
    const confirmer = payment.confirmed_by ? users.find((u) => Number(u.id) === Number(payment.confirmed_by)) : null;

    const receipt: DbRow = {
      ...payment,
      member_name: user?.full_name, member_email: user?.email, member_phone: user?.phone,
      member_code: member?.member_code, member_address: member?.address,
      plan_name: plan?.name ?? null, plan_duration: plan?.duration_days ?? null,
      confirmed_by_name: confirmer?.full_name ?? null,
    };

    if (req.user!.role === 'member' && Number(receipt.member_id) !== Number(req.user!.member_id)) {
      res.status(403).json({ error: 'Access denied to this receipt.' });
      return;
    }
    res.json({ receipt });
  } catch (err) {
    console.error('Receipt error:', err);
    res.status(500).json({ error: 'Failed to load receipt.' });
  }
});

// -------------------- FINES --------------------

app.get('/api/fines', requireAuth, requireRole('admin', 'member'), async (req: AuthRequest, res) => {
  try {
    const [fines, members, users] = await Promise.all([
      loadRows(COLLECTIONS.fines),
      loadRows(COLLECTIONS.members),
      loadRows(COLLECTIONS.users),
    ]);
    const memberById = new Map(members.map((m) => [Number(m.id), m]));
    const userById = new Map(users.map((u) => [Number(u.id), u]));

    const items = fines
      .filter((f) => req.user!.role !== 'member' || Number(f.member_id) === Number(req.user!.member_id ?? -1))
      .map((f) => {
        const member = memberById.get(Number(f.member_id));
        const user = member ? userById.get(Number(member.user_id)) : null;
        return {
          ...f,
          status: f.status ?? 'Pending',
          member_name: user?.full_name ?? null,
          member_code: member?.member_code ?? null,
        };
      })
      .sort((a: DbRow, b: DbRow) => String(b.issued_at || '').localeCompare(String(a.issued_at || '')) || Number(b.id) - Number(a.id))
      .slice(0, 200);

    res.json({ items });
  } catch (err) {
    console.error('List fines error:', err);
    res.status(500).json({ error: 'Failed to load fines.' });
  }
});

app.post('/api/fines', requireAuth, requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const memberId = Number(req.body?.member_id);
    const amount = Number(req.body?.amount);
    const reason = String(req.body?.reason || '').trim();
    const member = await getMemberById(memberId);
    if (!member || !Number.isFinite(amount) || amount <= 0 || reason.length < 3) {
      res.status(400).json({ error: 'Select a member and provide a positive fine amount and reason.' });
      return;
    }

    const fineId = await insertRow(COLLECTIONS.fines, {
      member_id: memberId,
      amount,
      currency_code: 'INR',
      reason,
      status: 'Pending',
      issued_by: req.user!.id,
      issued_at: sqlNow(),
      paid_at: null,
    });
    await createNotification(
      Number(member.user_id),
      'Gym Fine Issued',
      `A fine of ${formatCurrency(amount)} was added: ${reason}`,
      'general'
    );
    res.status(201).json({ id: fineId });
  } catch (err) {
    console.error('Create fine error:', err);
    res.status(500).json({ error: 'Failed to record fine.' });
  }
});

app.patch('/api/fines/:id', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const fineId = Number(req.params.id);
    const status = String(req.body?.status || '');
    if (!['Paid', 'Waived'].includes(status)) {
      res.status(400).json({ error: 'Fine status must be Paid or Waived.' });
      return;
    }
    const fine = await getRow<DbRow>(COLLECTIONS.fines, fineId);
    if (!fine || fine.status !== 'Pending') {
      res.status(404).json({ error: 'Pending fine not found.' });
      return;
    }
    await updateRow(COLLECTIONS.fines, fineId, {
      status,
      ...(status === 'Paid' ? { paid_at: sqlNow() } : {}),
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('Update fine error:', err);
    res.status(500).json({ error: 'Failed to update fine.' });
  }
});

// -------------------- WORKOUT PLANS --------------------

async function getWorkoutViewContext() {
  const [workouts, members, users, trainers] = await Promise.all([
    loadRows(COLLECTIONS.workouts),
    loadRows(COLLECTIONS.members),
    loadRows(COLLECTIONS.users),
    loadRows(COLLECTIONS.trainers),
  ]);
  const memberById = new Map(members.map((m) => [Number(m.id), m]));
  const userById = new Map(users.map((u) => [Number(u.id), u]));
  const trainerById = new Map(trainers.map((t) => [Number(t.id), t]));

  const view = (w: DbRow): DbRow => {
    const m = memberById.get(Number(w.member_id));
    const mu = m ? userById.get(Number(m.user_id)) : null;
    const t = trainerById.get(Number(w.trainer_id));
    const tu = t ? userById.get(Number(t.user_id)) : null;
    return { ...w, member_name: mu?.full_name, member_code: m?.member_code, trainer_name: tu?.full_name };
  };

  return { workouts, members, users, trainers, memberById, userById, trainerById, view };
}

app.get('/api/workouts', requireAuth, async (req: AuthRequest, res) => {
  try {
    const memberFilter = req.query.memberId ? Number(req.query.memberId) : null;
    const ctx = await getWorkoutViewContext();
    let rows = ctx.workouts;

    if (req.user!.role === 'member') {
      rows = rows.filter((w) => Number(w.member_id) === Number(req.user!.member_id ?? -1));
    } else if (req.user!.role === 'trainer') {
      const assignedIds = ctx.members.filter((m) => Number(m.trainer_id) === Number(req.user!.trainer_id ?? -1)).map((m) => Number(m.id));
      rows = rows.filter((w) => assignedIds.includes(Number(w.member_id)));
      if (memberFilter) rows = rows.filter((w) => Number(w.member_id) === memberFilter);
    } else if (memberFilter) {
      rows = rows.filter((w) => Number(w.member_id) === memberFilter);
    }

    const items: DbRow[] = rows
      .map(ctx.view)
      .sort((a, b) => Number(a.is_completed || 0) - Number(b.is_completed || 0) || Number(b.id) - Number(a.id));
    res.json({ items });
  } catch (err) {
    console.error('List workouts error:', err);
    res.status(500).json({ error: 'Failed to load workout plans.' });
  }
});

app.post('/api/workouts', requireAuth, requireRole('trainer', 'admin'), async (req: AuthRequest, res) => {
  try {
    const { member_id, title, goal, exercise_name, sets, repetitions, duration_minutes, rest_seconds, schedule_day } = req.body ?? {};
    if (!member_id || !title || !exercise_name) {
      res.status(400).json({ error: 'Member, plan title, and exercise name are required.' });
      return;
    }

    const member = await getMemberById(Number(member_id));
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }
    if (req.user!.role === 'trainer' && Number(member.trainer_id) !== Number(req.user!.trainer_id)) {
      res.status(403).json({ error: 'You can only create workout plans for your assigned members.' });
      return;
    }

    const trainerId = req.user!.trainer_id || member.trainer_id;
    if (!trainerId) {
      res.status(400).json({ error: 'Member must have an assigned trainer before assigning a workout plan.' });
      return;
    }

    const id = await insertRow(COLLECTIONS.workouts, {
      member_id: Number(member.id),
      trainer_id: Number(trainerId),
      title: String(title).trim(),
      goal: String(goal || '').trim(),
      exercise_name: String(exercise_name).trim(),
      sets: Math.max(1, Number(sets) || 3),
      repetitions: String(repetitions || '10-12').trim(),
      duration_minutes: Math.max(1, Number(duration_minutes) || 30),
      rest_seconds: Math.max(10, Number(rest_seconds) || 60),
      schedule_day: String(schedule_day || 'Monday').trim(),
      is_completed: 0,
      completed_at: null,
      created_at: sqlNow(),
      updated_at: sqlNow(),
    });

    await createNotification(Number(member.user_id), 'Workout Plan Assigned', `New exercise "${String(exercise_name).trim()}" added under "${String(title).trim()}".`, 'workout');
    res.status(201).json({ id });
  } catch (err) {
    console.error('Create workout error:', err);
    res.status(500).json({ error: 'Failed to create workout plan.' });
  }
});

app.patch('/api/workouts/:id', requireAuth, requireRole('trainer', 'admin'), async (req: AuthRequest, res) => {
  try {
    const workoutId = Number(req.params.id);
    const existing = await getRow<DbRow>(COLLECTIONS.workouts, workoutId);
    if (!existing) {
      res.status(404).json({ error: 'Workout plan not found.' });
      return;
    }
    const member = await getMemberById(Number(existing.member_id));
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }
    if (req.user!.role === 'trainer' && Number(member.trainer_id) !== Number(req.user!.trainer_id)) {
      res.status(403).json({ error: 'Not authorized to modify this workout plan.' });
      return;
    }

    const { title, goal, exercise_name, sets, repetitions, duration_minutes, rest_seconds, schedule_day } = req.body ?? {};
    await updateRow(COLLECTIONS.workouts, workoutId, {
      title: title ? String(title).trim() : existing.title,
      goal: goal !== undefined ? String(goal).trim() : existing.goal,
      exercise_name: exercise_name ? String(exercise_name).trim() : existing.exercise_name,
      sets: sets ? Math.max(1, Number(sets)) : existing.sets,
      repetitions: repetitions ? String(repetitions).trim() : existing.repetitions,
      duration_minutes: duration_minutes ? Math.max(1, Number(duration_minutes)) : existing.duration_minutes,
      rest_seconds: rest_seconds ? Math.max(10, Number(rest_seconds)) : existing.rest_seconds,
      schedule_day: schedule_day ? String(schedule_day).trim() : existing.schedule_day,
      updated_at: sqlNow(),
    });

    await createNotification(Number(member.user_id), 'Workout Plan Updated', `Your workout plan "${title ? String(title).trim() : existing.title}" has been updated.`, 'workout');
    res.json({ ok: true });
  } catch (err) {
    console.error('Update workout error:', err);
    res.status(500).json({ error: 'Failed to update workout plan.' });
  }
});

app.patch('/api/workouts/:id/toggle-complete', requireAuth, async (req: AuthRequest, res) => {
  try {
    const workoutId = Number(req.params.id);
    const existing = await getRow<DbRow>(COLLECTIONS.workouts, workoutId);
    if (!existing) {
      res.status(404).json({ error: 'Workout plan not found.' });
      return;
    }
    const member = await getMemberById(Number(existing.member_id));
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }
    if (req.user!.role === 'member' && Number(existing.member_id) !== Number(req.user!.member_id)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    if (req.user!.role === 'trainer' && Number(member.trainer_id) !== Number(req.user!.trainer_id)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const nextCompleted = existing.is_completed ? 0 : 1;
    const completedAt = nextCompleted ? new Date().toISOString() : null;
    await updateRow(COLLECTIONS.workouts, workoutId, { is_completed: nextCompleted, completed_at: completedAt });
    res.json({ is_completed: nextCompleted, completed_at: completedAt });
  } catch (err) {
    console.error('Toggle workout error:', err);
    res.status(500).json({ error: 'Failed to update workout status.' });
  }
});

app.delete('/api/workouts/:id', requireAuth, requireRole('trainer', 'admin'), async (req: AuthRequest, res) => {
  try {
    const workoutId = Number(req.params.id);
    const existing = await getRow<DbRow>(COLLECTIONS.workouts, workoutId);
    if (!existing) {
      res.status(404).json({ error: 'Workout plan not found.' });
      return;
    }
    const member = await getMemberById(Number(existing.member_id));
    if (req.user!.role === 'trainer' && Number(member?.trainer_id) !== Number(req.user!.trainer_id)) {
      res.status(403).json({ error: 'Not authorized to remove this workout plan.' });
      return;
    }
    await deleteRow(COLLECTIONS.workouts, workoutId);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete workout error:', err);
    res.status(500).json({ error: 'Failed to delete workout plan.' });
  }
});

// -------------------- DIET PLANS --------------------

app.get('/api/diets', requireAuth, async (req: AuthRequest, res) => {
  try {
    const memberFilter = req.query.memberId ? Number(req.query.memberId) : null;
    const category = String(req.query.category || '').trim();

    const [diets, members, users, trainers] = await Promise.all([
      loadRows(COLLECTIONS.diets),
      loadRows(COLLECTIONS.members),
      loadRows(COLLECTIONS.users),
      loadRows(COLLECTIONS.trainers),
    ]);
    const memberById = new Map(members.map((m) => [Number(m.id), m]));
    const userById = new Map(users.map((u) => [Number(u.id), u]));
    const trainerById = new Map(trainers.map((t) => [Number(t.id), t]));

    let rows = diets;
    if (req.user!.role === 'member') {
      rows = rows.filter((d) => Number(d.member_id) === Number(req.user!.member_id ?? -1));
    } else if (req.user!.role === 'trainer') {
      const assignedIds = members.filter((m) => Number(m.trainer_id) === Number(req.user!.trainer_id ?? -1)).map((m) => Number(m.id));
      rows = rows.filter((d) => assignedIds.includes(Number(d.member_id)));
      if (memberFilter) rows = rows.filter((d) => Number(d.member_id) === memberFilter);
    } else if (memberFilter) {
      rows = rows.filter((d) => Number(d.member_id) === memberFilter);
    }
    if (category && ['Breakfast', 'Lunch', 'Dinner', 'Snacks'].includes(category)) {
      rows = rows.filter((d) => d.meal_category === category);
    }

    const mealOrder: Record<string, number> = { Breakfast: 1, Lunch: 2, Snacks: 3, Dinner: 4 };
    const items: DbRow[] = rows
      .map((d) => {
        const m = memberById.get(Number(d.member_id));
        const mu = m ? userById.get(Number(m.user_id)) : null;
        const t = trainerById.get(Number(d.trainer_id));
        const tu = t ? userById.get(Number(t.user_id)) : null;
        return { ...d, member_name: mu?.full_name, member_code: m?.member_code, trainer_name: tu?.full_name };
      })
      .sort((a: DbRow, b: DbRow) => (mealOrder[String(a.meal_category)] || 9) - (mealOrder[String(b.meal_category)] || 9) || Number(b.id) - Number(a.id));

    res.json({ items });
  } catch (err) {
    console.error('List diets error:', err);
    res.status(500).json({ error: 'Failed to load diet plans.' });
  }
});

app.post('/api/diets', requireAuth, requireRole('trainer', 'admin'), async (req: AuthRequest, res) => {
  try {
    const { member_id, meal_category, meal_name, food_items, quantity, calories, protein_grams, notes } = req.body ?? {};
    if (!member_id || !meal_category || !meal_name || !food_items || !quantity) {
      res.status(400).json({ error: 'Member, meal category, meal name, food items, and quantity are required.' });
      return;
    }
    if (!['Breakfast', 'Lunch', 'Dinner', 'Snacks'].includes(meal_category)) {
      res.status(400).json({ error: 'Meal category must be Breakfast, Lunch, Dinner, or Snacks.' });
      return;
    }

    const member = await getMemberById(Number(member_id));
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }
    if (req.user!.role === 'trainer' && Number(member.trainer_id) !== Number(req.user!.trainer_id)) {
      res.status(403).json({ error: 'You can only assign diet plans to your assigned members.' });
      return;
    }
    const trainerId = req.user!.trainer_id || member.trainer_id;
    if (!trainerId) {
      res.status(400).json({ error: 'Member must have an assigned trainer first.' });
      return;
    }

    const id = await insertRow(COLLECTIONS.diets, {
      member_id: Number(member.id),
      trainer_id: Number(trainerId),
      meal_category,
      meal_name: String(meal_name).trim(),
      food_items: String(food_items).trim(),
      quantity: String(quantity).trim(),
      calories: Math.max(0, Number(calories) || 0),
      protein_grams: Math.max(0, Number(protein_grams) || 0),
      notes: String(notes || '').trim(),
      created_at: sqlNow(),
      updated_at: sqlNow(),
    });

    await createNotification(Number(member.user_id), 'Diet Plan Assigned', `New ${meal_category} meal "${String(meal_name).trim()}" (${Math.max(0, Number(calories) || 0)} kcal) has been added to your diet plan.`, 'diet');
    res.status(201).json({ id });
  } catch (err) {
    console.error('Create diet error:', err);
    res.status(500).json({ error: 'Failed to create diet plan.' });
  }
});

app.patch('/api/diets/:id', requireAuth, requireRole('trainer', 'admin'), async (req: AuthRequest, res) => {
  try {
    const dietId = Number(req.params.id);
    const existing = await getRow<DbRow>(COLLECTIONS.diets, dietId);
    if (!existing) {
      res.status(404).json({ error: 'Diet plan not found.' });
      return;
    }
    const member = await getMemberById(Number(existing.member_id));
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }
    if (req.user!.role === 'trainer' && Number(member.trainer_id) !== Number(req.user!.trainer_id)) {
      res.status(403).json({ error: 'Not authorized to update this diet plan.' });
      return;
    }

    const { meal_category, meal_name, food_items, quantity, calories, protein_grams, notes } = req.body ?? {};
    const validCat = ['Breakfast', 'Lunch', 'Dinner', 'Snacks'].includes(meal_category) ? meal_category : existing.meal_category;
    await updateRow(COLLECTIONS.diets, dietId, {
      meal_category: validCat,
      meal_name: meal_name ? String(meal_name).trim() : existing.meal_name,
      food_items: food_items ? String(food_items).trim() : existing.food_items,
      quantity: quantity ? String(quantity).trim() : existing.quantity,
      calories: calories !== undefined ? Math.max(0, Number(calories)) : existing.calories,
      protein_grams: protein_grams !== undefined ? Math.max(0, Number(protein_grams)) : existing.protein_grams,
      notes: notes !== undefined ? String(notes).trim() : existing.notes,
      updated_at: sqlNow(),
    });

    await createNotification(Number(member.user_id), 'Diet Plan Updated', `Your ${validCat} meal "${meal_name ? String(meal_name).trim() : existing.meal_name}" has been updated.`, 'diet');
    res.json({ ok: true });
  } catch (err) {
    console.error('Update diet error:', err);
    res.status(500).json({ error: 'Failed to update diet plan.' });
  }
});

app.delete('/api/diets/:id', requireAuth, requireRole('trainer', 'admin'), async (req: AuthRequest, res) => {
  try {
    const dietId = Number(req.params.id);
    const existing = await getRow<DbRow>(COLLECTIONS.diets, dietId);
    if (!existing) {
      res.status(404).json({ error: 'Diet plan not found.' });
      return;
    }
    const member = await getMemberById(Number(existing.member_id));
    if (req.user!.role === 'trainer' && Number(member?.trainer_id) !== Number(req.user!.trainer_id)) {
      res.status(403).json({ error: 'Not authorized to delete this diet plan.' });
      return;
    }
    await deleteRow(COLLECTIONS.diets, dietId);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete diet error:', err);
    res.status(500).json({ error: 'Failed to delete diet plan.' });
  }
});

// -------------------- ATTENDANCE MANAGEMENT --------------------

function timeToMinutes(value: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return NaN;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour < 24 && minute < 60 ? hour * 60 + minute : NaN;
}

function validISODate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function hasActiveMembership(member: DbRow, today = todayISO()): boolean {
  return (
    member.membership_status === 'Active' &&
    !!member.membership_end_date &&
    String(member.membership_end_date) >= today
  );
}

function adminAccessException(
  req: AuthRequest,
  flag: 'allow_expired' | 'allow_exception' = 'allow_expired'
): string | null {
  if (req.user!.role !== 'admin' || req.body?.[flag] !== true) return null;
  const reason = String(req.body?.exception_note || '').trim();
  return reason.length >= 4 ? reason : null;
}

async function recordAttendanceException(
  memberId: number,
  attendanceId: number,
  adminId: number,
  reason: string,
  kind = 'membership_access'
): Promise<void> {
  await insertRow(COLLECTIONS.attendanceExceptions, {
    member_id: memberId,
    attendance_id: attendanceId,
    admin_id: adminId,
    reason,
    kind,
    created_at: sqlNow(),
  });
}

function attendanceDurationMinutes(record: DbRow, checkOut: string, checkoutDate = todayISO()): number {
  const started = new Date(`${String(record.date)}T${String(record.check_in_time)}:00`).getTime();
  const ended = new Date(`${checkoutDate}T${checkOut}:00`).getTime();
  return Math.max(0, Math.round((ended - started) / 60_000));
}

async function findMemberByQrToken(token: string): Promise<DbRow | null> {
  const members = await loadRows(COLLECTIONS.members);
  return members.find((m) => String(m.qr_token || '') === token) ?? null;
}

app.get('/api/attendance', requireAuth, async (req: AuthRequest, res) => {
  try {
    const dateFilter = String(req.query.date || '').trim();
    const monthFilter = String(req.query.month || todayISO().slice(0, 7)).trim();
    const memberFilter = req.query.memberId ? Number(req.query.memberId) : null;

    const [attendance, members, users, trainers] = await Promise.all([
      loadRows(COLLECTIONS.attendance),
      loadRows(COLLECTIONS.members),
      loadRows(COLLECTIONS.users),
      loadRows(COLLECTIONS.trainers),
    ]);
    const memberById = new Map(members.map((m) => [Number(m.id), m]));
    const userById = new Map(users.map((u) => [Number(u.id), u]));
    const trainerById = new Map(trainers.map((t) => [Number(t.id), t]));

    let rows = attendance;
    if (req.user!.role === 'member') {
      rows = rows.filter((a) => Number(a.member_id) === Number(req.user!.member_id ?? -1));
    } else if (req.user!.role === 'trainer') {
      const assignedIds = members.filter((m) => Number(m.trainer_id) === Number(req.user!.trainer_id ?? -1)).map((m) => Number(m.id));
      rows = rows.filter((a) => assignedIds.includes(Number(a.member_id)));
      if (memberFilter) rows = rows.filter((a) => Number(a.member_id) === memberFilter);
    } else if (memberFilter) {
      rows = rows.filter((a) => Number(a.member_id) === memberFilter);
    }

    if (dateFilter) {
      rows = rows.filter((a) => String(a.date) === dateFilter);
    } else if (monthFilter) {
      rows = rows.filter((a) => String(a.date).startsWith(monthFilter));
    }

    const items: DbRow[] = rows
      .map((a) => {
        const m = memberById.get(Number(a.member_id));
        const u = m ? userById.get(Number(m.user_id)) : null;
        const t = m ? trainerById.get(Number(m.trainer_id)) : null;
        const tu = t ? userById.get(Number(t.user_id)) : null;
        const checkOutDate = a.check_out_date || a.date;
        return {
          ...a,
          member_name: u?.full_name,
          member_code: m?.member_code,
          trainer_name: tu?.full_name,
          duration_minutes:
            a.check_out_time && a.check_in_time
              ? attendanceDurationMinutes(a, String(a.check_out_time), String(checkOutDate))
              : null,
        };
      })
      .sort((a: DbRow, b: DbRow) => String(b.date).localeCompare(String(a.date)) || String(b.check_in_time).localeCompare(String(a.check_in_time)));

    const summaryMap = new Map<string, number>();
    for (const a of rows) {
      const d = String(a.date);
      summaryMap.set(d, (summaryMap.get(d) || 0) + 1);
    }
    const monthlySummary = Array.from(summaryMap.entries())
      .map(([date, check_ins]) => ({ date, check_ins }))
      .sort((a, b) => a.date.localeCompare(b.date));

    const today = todayISO();
    const scopeMemberIds = members
      .filter((m) => {
        if (req.user!.role === 'member') return Number(m.id) === Number(req.user!.member_id ?? -1);
        if (req.user!.role === 'trainer') return Number(m.trainer_id) === Number(req.user!.trainer_id ?? -1);
        return true;
      })
      .map((m) => Number(m.id));
    const todayRows = attendance.filter(
      (a) => String(a.date) === today && scopeMemberIds.includes(Number(a.member_id))
    );
    const currentlyInside = attendance.filter(
      (a) => !a.check_out_time && scopeMemberIds.includes(Number(a.member_id))
    ).length;

    let absentMembers: DbRow[] = [];
    if (req.user!.role !== 'member') {
      const presentToday = new Set(todayRows.map((a) => Number(a.member_id)));
      absentMembers = members
        .filter(
          (m) =>
            scopeMemberIds.includes(Number(m.id)) &&
            m.membership_status === 'Active' &&
            !!m.membership_end_date &&
            String(m.membership_end_date) >= today &&
            !presentToday.has(Number(m.id))
        )
        .map((m) => {
          const user = userById.get(Number(m.user_id));
          return { id: m.id, member_code: m.member_code, full_name: user?.full_name ?? null };
        })
        .sort((a, b) => String(a.full_name || '').localeCompare(String(b.full_name || '')));
    }

    res.json({
      items,
      monthlySummary,
      todayCount: todayRows.length,
      totalCheckInsToday: todayRows.length,
      currentlyInside,
      absentMembers,
      month: monthFilter,
    });
  } catch (err) {
    console.error('List attendance error:', err);
    res.status(500).json({ error: 'Failed to load attendance records.' });
  }
});

app.post('/api/attendance/check-in', requireAuth, async (req: AuthRequest, res) => {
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
    const [member, attendance] = await Promise.all([
      getMemberById(Number(targetMemberId)),
      loadRows(COLLECTIONS.attendance),
    ]);
    if (!member) {
      res.status(404).json({ error: 'Member record not found.' });
      return;
    }
    const exceptionReason = adminAccessException(req, 'allow_expired');
    if (!hasActiveMembership(member, today) && !exceptionReason) {
      res.status(403).json({ error: 'Membership is expired or inactive. An admin must grant and document an access exception.' });
      return;
    }

    const existing = attendance.find(
      (a) =>
        Number(a.member_id) === Number(targetMemberId) &&
        (String(a.date) === today || !a.check_out_time)
    );
    if (existing) {
      res.status(409).json({
        error: `Attendance already marked for ${String(existing.date)} at ${existing.check_in_time}. Duplicate entries on the same day are not allowed.`,
      });
      return;
    }

    const checkInTime = nowTimeHHMM();
    const notes = exceptionReason ? `Admin access exception: ${exceptionReason}` : String(req.body?.notes || '').trim();
    const row = await insertAttendanceOnce({
      member_id: Number(targetMemberId),
      date: today,
      check_in_time: checkInTime,
      check_out_time: null,
      check_out_date: null,
      notes,
    });
    if (!row) {
      res.status(409).json({ error: 'Duplicate attendance entry for today is not permitted.' });
      return;
    }
    if (exceptionReason) {
      await recordAttendanceException(Number(targetMemberId), Number(row.id), req.user!.id, exceptionReason);
    }

    res.status(201).json({ id: row.id, date: today, check_in_time: checkInTime });
  } catch (err) {
    console.error('Check-in error:', err);
    res.status(500).json({ error: 'Failed to mark attendance check-in.' });
  }
});

app.post('/api/attendance/qr-check-in', requireAuth, requireRole('admin', 'trainer'), async (req: AuthRequest, res) => {
  try {
    const token = String(req.body?.qr_token || '').trim();
    if (!token) {
      res.status(400).json({ error: 'Scan a member QR code first.' });
      return;
    }
    const member = await findMemberByQrToken(token);
    if (!member) {
      res.status(404).json({ error: 'This QR code does not match a member.' });
      return;
    }
    if (req.user!.role === 'trainer' && Number(member.trainer_id) !== Number(req.user!.trainer_id ?? -1)) {
      res.status(403).json({ error: 'You can only check in members assigned to you.' });
      return;
    }
    const user = await getUserById(Number(member.user_id));
    const today = todayISO();
    const exceptionReason = adminAccessException(req, 'allow_expired');
    if (!hasActiveMembership(member, today) && !exceptionReason) {
      res.status(403).json({ error: 'Membership is expired or inactive. An admin must grant and document an access exception.' });
      return;
    }
    const attendance = await loadRows(COLLECTIONS.attendance);
    const existing = attendance.find(
      (a) =>
        Number(a.member_id) === Number(member.id) &&
        (String(a.date) === today || !a.check_out_time)
    );
    if (existing) {
      res.status(409).json({ error: `Attendance is already recorded for ${user?.full_name ?? 'this member'} at ${existing.check_in_time}.` });
      return;
    }

    const checkIn = nowTimeHHMM();
    const notes = exceptionReason ? `Admin access exception: ${exceptionReason}` : 'QR check-in';
    const row = await insertAttendanceOnce({
      member_id: Number(member.id),
      date: today,
      check_in_time: checkIn,
      check_out_time: null,
      check_out_date: null,
      notes,
    });
    if (!row) {
      res.status(409).json({ error: 'This member already has attendance recorded today.' });
      return;
    }
    if (exceptionReason) {
      await recordAttendanceException(Number(member.id), Number(row.id), req.user!.id, exceptionReason);
    }
    res.status(201).json({
      id: row.id,
      member_name: user?.full_name ?? null,
      member_code: member.member_code,
      date: today,
      check_in_time: checkIn,
      message: `Welcome, ${user?.full_name ?? 'member'}. Check-in successful.`,
    });
  } catch (err) {
    console.error('QR check-in error:', err);
    res.status(500).json({ error: 'Unable to complete QR check-in.' });
  }
});

app.post('/api/attendance/qr-check-out', requireAuth, requireRole('admin', 'trainer'), async (req: AuthRequest, res) => {
  try {
    const token = String(req.body?.qr_token || '').trim();
    const member = await findMemberByQrToken(token);
    if (!member) {
      res.status(404).json({ error: 'This QR code does not match a member.' });
      return;
    }
    if (req.user!.role === 'trainer' && Number(member.trainer_id) !== Number(req.user!.trainer_id ?? -1)) {
      res.status(403).json({ error: 'You can only check out members assigned to you.' });
      return;
    }
    const user = await getUserById(Number(member.user_id));
    const attendance = await loadRows(COLLECTIONS.attendance);
    const open = attendance
      .filter((a) => Number(a.member_id) === Number(member.id) && !a.check_out_time)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
    if (!open) {
      res.status(404).json({ error: 'No check-in was recorded for this member today.' });
      return;
    }
    const today = todayISO();
    const checkOut = nowTimeHHMM();
    const updated = await checkoutAttendanceOnce(open.id, { check_out_time: checkOut, check_out_date: today });
    if (!updated) {
      res.status(409).json({ error: `${user?.full_name ?? 'This member'} already checked out.` });
      return;
    }
    const duration = attendanceDurationMinutes(updated, checkOut, today);
    res.json({
      member_name: user?.full_name ?? null,
      member_code: member.member_code,
      date: today,
      check_out_time: checkOut,
      duration_minutes: duration,
      message: `${user?.full_name ?? 'Member'} checked out after ${duration} minutes.`,
    });
  } catch (err) {
    console.error('QR check-out error:', err);
    res.status(500).json({ error: 'Unable to complete QR check-out.' });
  }
});

app.post('/api/attendance/check-out', requireAuth, async (req: AuthRequest, res) => {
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
    const attendance = await loadRows(COLLECTIONS.attendance);
    const existing = attendance
      .filter((a) => Number(a.member_id) === Number(targetMemberId) && !a.check_out_time)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
    if (!existing) {
      res.status(404).json({ error: 'No active check-in found. Please check in first.' });
      return;
    }

    const checkOutTime = nowTimeHHMM();
    const updated = await checkoutAttendanceOnce(existing.id, {
      check_out_time: checkOutTime,
      check_out_date: today,
    });
    if (!updated) {
      res.status(400).json({ error: 'Check-out was already completed for this session.' });
      return;
    }
    res.json({
      date: today,
      check_out_time: checkOutTime,
      duration_minutes: attendanceDurationMinutes(updated, checkOutTime, today),
    });
  } catch (err) {
    console.error('Check-out error:', err);
    res.status(500).json({ error: 'Failed to record check-out.' });
  }
});

app.post('/api/attendance/scan', requireAuth, requireRole('admin', 'trainer'), async (req: AuthRequest, res) => {
  const memberCode = String(req.body?.member_code || '').trim().toUpperCase();
  const qrToken = String(req.body?.qr_token || '').trim();
  const action = String(req.body?.action || '');
  if ((!memberCode && !qrToken) || !['check-in', 'check-out'].includes(action)) {
    res.status(400).json({ error: 'Enter a Gym ID or scan a member QR code, then choose check-in or check-out.' });
    return;
  }

  try {
    const members = await loadRows(COLLECTIONS.members);
    const member = qrToken
      ? members.find((m) => String(m.qr_token || '') === qrToken)
      : members.find((m) => String(m.member_code || '').toUpperCase() === memberCode);
    if (!member) {
      res.status(404).json({ error: 'No member matches that Gym ID.' });
      return;
    }
    if (req.user!.role === 'trainer' && Number(member.trainer_id) !== Number(req.user!.trainer_id ?? -1)) {
      res.status(403).json({ error: 'You can only record attendance for assigned members.' });
      return;
    }
    const user = await getUserById(Number(member.user_id));
    const today = todayISO();
    const attendance = await loadRows(COLLECTIONS.attendance);

    if (action === 'check-in') {
      const exceptionReason = adminAccessException(req, 'allow_exception');
      if (!hasActiveMembership(member, today) && !exceptionReason) {
        res.status(403).json({ error: 'Membership is expired or inactive. An admin must grant and document an attendance exception.' });
        return;
      }
      const existing = attendance.find(
        (a) =>
          Number(a.member_id) === Number(member.id) &&
          (String(a.date) === today || !a.check_out_time)
      );
      if (existing) {
        res.status(409).json({ error: `An attendance session is already open or recorded today (${existing.check_in_time}).` });
        return;
      }
      const checkIn = nowTimeHHMM();
      const notes = exceptionReason ? `Admin access exception: ${exceptionReason}` : 'Gym ID check-in';
      const row = await insertAttendanceOnce({
        member_id: Number(member.id),
        date: today,
        check_in_time: checkIn,
        check_out_time: null,
        check_out_date: null,
        notes,
      });
      if (!row) {
        res.status(409).json({ error: 'An attendance session is already open or recorded today.' });
        return;
      }
      if (exceptionReason) {
        await recordAttendanceException(Number(member.id), Number(row.id), req.user!.id, exceptionReason);
      }
      res.status(201).json({
        member_name: user?.full_name ?? null,
        member_code: member.member_code,
        date: today,
        check_in_time: checkIn,
        message: `${user?.full_name ?? 'Member'} checked in successfully.`,
      });
      return;
    }

    const open = attendance
      .filter((a) => Number(a.member_id) === Number(member.id) && !a.check_out_time)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
    if (!open) {
      res.status(409).json({ error: 'No open check-in exists for this member.' });
      return;
    }
    const checkOut = nowTimeHHMM();
    const updated = await checkoutAttendanceOnce(open.id, { check_out_time: checkOut, check_out_date: today });
    if (!updated) {
      res.status(409).json({ error: 'This check-in was already completed by another scan.' });
      return;
    }
    const duration = attendanceDurationMinutes(updated, checkOut, today);
    res.json({
      member_name: user?.full_name ?? null,
      member_code: member.member_code,
      date: today,
      check_out_time: checkOut,
      duration_minutes: duration,
      message: `${user?.full_name ?? 'Member'} checked out after ${duration} minutes.`,
    });
  } catch (err) {
    console.error('Attendance scan error:', err);
    res.status(500).json({ error: 'Unable to record attendance.' });
  }
});

app.patch('/api/attendance/:id/correct', requireAuth, requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const attendanceId = Number(req.params.id);
    const checkOut = req.body?.check_out_time === '' || req.body?.check_out_time == null
      ? null
      : String(req.body.check_out_time);
    const checkOutDate = checkOut ? String(req.body?.check_out_date || '') : null;
    const reason = String(req.body?.reason || '').trim();
    const today = todayISO();
    if (
      (checkOut &&
        (!/^([01]\d|2[0-3]):[0-5]\d$/.test(checkOut) ||
          !validISODate(checkOutDate) ||
          String(checkOutDate) > today)) ||
      reason.length < 4
    ) {
      res.status(400).json({ error: 'Provide a valid checkout date/time and a correction reason of at least 4 characters.' });
      return;
    }

    const record = await getRow<DbRow>(COLLECTIONS.attendance, attendanceId);
    if (!record) {
      res.status(404).json({ error: 'Attendance record not found.' });
      return;
    }
    if (
      checkOut &&
      (String(checkOutDate) < String(record.date) ||
        (checkOutDate === String(record.date) &&
          timeToMinutes(checkOut) < timeToMinutes(String(record.check_in_time))))
    ) {
      res.status(400).json({ error: 'Checkout cannot be earlier than the check-in date and time.' });
      return;
    }

    await updateRow(COLLECTIONS.attendance, attendanceId, {
      check_out_time: checkOut,
      check_out_date: checkOutDate,
    });
    await recordAttendanceException(
      Number(record.member_id),
      attendanceId,
      req.user!.id,
      `Checkout ${record.check_out_time || 'blank'} → ${checkOut ? `${checkOutDate} ${checkOut}` : 'blank'}: ${reason}`,
      'attendance_correction'
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('Attendance correction error:', err);
    res.status(500).json({ error: 'Failed to correct attendance record.' });
  }
});

app.get('/api/attendance/exceptions', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const memberId = Number(req.query.memberId) || null;
    const [exceptions, members, users] = await Promise.all([
      loadRows(COLLECTIONS.attendanceExceptions),
      loadRows(COLLECTIONS.members),
      loadRows(COLLECTIONS.users),
    ]);
    const memberById = new Map(members.map((m) => [Number(m.id), m]));
    const userById = new Map(users.map((u) => [Number(u.id), u]));

    const items = exceptions
      .filter((x) => !memberId || Number(x.member_id) === memberId)
      .map((x) => {
        const member = memberById.get(Number(x.member_id));
        const user = member ? userById.get(Number(member.user_id)) : null;
        const admin = userById.get(Number(x.admin_id));
        return {
          ...x,
          member_code: member?.member_code ?? null,
          member_name: user?.full_name ?? null,
          admin_name: admin?.full_name ?? null,
        };
      })
      .sort((a: DbRow, b: DbRow) => Number(b.id) - Number(a.id))
      .slice(0, 200);
    res.json({ items });
  } catch (err) {
    console.error('List attendance exceptions error:', err);
    res.status(500).json({ error: 'Failed to load attendance exceptions.' });
  }
});

// -------------------- FITNESS PROGRESS TRACKING --------------------

app.get('/api/progress', requireAuth, async (req: AuthRequest, res) => {
  try {
    const memberFilter = req.query.memberId ? Number(req.query.memberId) : null;
    const [progress, members, users] = await Promise.all([
      loadRows(COLLECTIONS.progress),
      loadRows(COLLECTIONS.members),
      loadRows(COLLECTIONS.users),
    ]);
    const memberById = new Map(members.map((m) => [Number(m.id), m]));
    const userById = new Map(users.map((u) => [Number(u.id), u]));

    let rows = progress;
    if (req.user!.role === 'member') {
      rows = rows.filter((p) => Number(p.member_id) === Number(req.user!.member_id ?? -1));
    } else if (req.user!.role === 'trainer') {
      const assignedIds = members.filter((m) => Number(m.trainer_id) === Number(req.user!.trainer_id ?? -1)).map((m) => Number(m.id));
      rows = rows.filter((p) => assignedIds.includes(Number(p.member_id)));
      if (memberFilter) rows = rows.filter((p) => Number(p.member_id) === memberFilter);
    } else if (memberFilter) {
      rows = rows.filter((p) => Number(p.member_id) === memberFilter);
    }

    const items: DbRow[] = rows
      .map((p) => {
        const m = memberById.get(Number(p.member_id));
        const u = m ? userById.get(Number(m.user_id)) : null;
        return { ...p, member_name: u?.full_name, member_code: m?.member_code };
      })
      .sort((a: DbRow, b: DbRow) => String(a.recorded_date).localeCompare(String(b.recorded_date)) || Number(a.id) - Number(b.id));

    res.json({ items });
  } catch (err) {
    console.error('List progress error:', err);
    res.status(500).json({ error: 'Failed to load fitness progress records.' });
  }
});

app.post('/api/progress', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { member_id, recorded_date, weight_kg, height_cm, body_fat_pct, chest_cm, waist_cm, arm_cm, notes } = req.body ?? {};
    const targetMemberId = req.user!.role === 'member' ? req.user!.member_id : Number(member_id);
    if (!targetMemberId) {
      res.status(400).json({ error: 'Target member is required.' });
      return;
    }

    const member = await getMemberById(Number(targetMemberId));
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }
    if (req.user!.role === 'trainer' && Number(member.trainer_id) !== Number(req.user!.trainer_id)) {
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
    const id = await insertRow(COLLECTIONS.progress, {
      member_id: Number(member.id),
      recorded_date: dateVal,
      weight_kg: w,
      height_cm: h,
      bmi,
      body_fat_pct: body_fat_pct !== undefined && body_fat_pct !== '' ? Number(body_fat_pct) : null,
      chest_cm: chest_cm !== undefined && chest_cm !== '' ? Number(chest_cm) : null,
      waist_cm: waist_cm !== undefined && waist_cm !== '' ? Number(waist_cm) : null,
      arm_cm: arm_cm !== undefined && arm_cm !== '' ? Number(arm_cm) : null,
      notes: String(notes || '').trim(),
      created_at: sqlNow(),
    });

    res.status(201).json({ id, bmi });
  } catch (err) {
    console.error('Create progress error:', err);
    res.status(500).json({ error: 'Failed to save fitness progress.' });
  }
});

// -------------------- STEAM BATH APPOINTMENTS --------------------

const DEFAULT_STEAM_SETTINGS: DbRow = {
  id: 1,
  operating_days: '[1,2,3,4,5,6]',
  opens_at: '06:00',
  closes_at: '21:00',
  duration_minutes: 20,
  buffer_minutes: 10,
  capacity: 1,
  cancellation_cutoff_hours: 4,
  service_description: 'Private steam bath sessions. Please arrive five minutes before your appointment.',
};

async function getSteamSettings(): Promise<DbRow> {
  const settings = await getRow<DbRow>(COLLECTIONS.steamSettings, 1);
  return { ...DEFAULT_STEAM_SETTINGS, ...(settings ?? {}), id: 1 };
}

async function getSteamSlots(date: string, excludeAppointmentId?: number): Promise<DbRow[]> {
  const settings = await getSteamSettings();
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  let days: number[] = [];
  try {
    const parsed = JSON.parse(String(settings.operating_days));
    if (Array.isArray(parsed)) days = parsed.map(Number);
  } catch {
    days = [1, 2, 3, 4, 5, 6];
  }
  const open = timeToMinutes(String(settings.opens_at));
  const close = timeToMinutes(String(settings.closes_at));
  const duration = Number(settings.duration_minutes);
  const buffer = Number(settings.buffer_minutes);
  const capacity = Number(settings.capacity);
  if (!days.includes(day) || !Number.isFinite(open) || !Number.isFinite(close)) return [];

  const [blocks, appointments] = await Promise.all([
    loadRows(COLLECTIONS.steamBlocks),
    loadRows(COLLECTIONS.steamAppointments),
  ]);
  const dayBlocks = blocks.filter((b) => String(b.block_date) === date);
  const booked = appointments.filter(
    (a) =>
      String(a.confirmed_date) === date &&
      a.status === 'CONFIRMED' &&
      (!excludeAppointmentId || Number(a.id) !== Number(excludeAppointmentId))
  );

  const result: DbRow[] = [];
  for (let start = open; start + duration <= close; start += 15) {
    if (date === todayISO() && start <= timeToMinutes(nowTimeHHMM())) continue;
    const end = start + duration;
    const blocked = dayBlocks.some((b) => {
      if (!b.starts_at) return true;
      const blockStart = timeToMinutes(String(b.starts_at));
      const blockEnd = timeToMinutes(String(b.ends_at));
      return start < blockEnd && end > blockStart;
    });
    if (blocked) continue;

    let occupied = 0;
    for (const item of booked) {
      const other = timeToMinutes(String(item.confirmed_time));
      if (start < other + duration + buffer && end + buffer > other) occupied += 1;
    }
    if (occupied < capacity) {
      result.push({
        time: `${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`,
        available: capacity - occupied,
        capacity,
      });
    }
  }
  return result;
}

async function notifyUser(userId: number, title: string, message: string): Promise<void> {
  await createNotification(userId, title, message, 'general');
}

async function activeAdminIds(): Promise<number[]> {
  const users = await loadRows(COLLECTIONS.users);
  return users
    .filter((u) => u.role === 'admin' && Number(u.is_active) === 1)
    .map((u) => Number(u.id));
}

app.get('/api/steam-bath/settings', requireAuth, async (req: AuthRequest, res) => {
  if (req.user!.role === 'trainer') {
    res.status(403).json({ error: 'Steam bath appointments are available to members and admins.' });
    return;
  }
  try {
    res.json({ settings: await getSteamSettings() });
  } catch (err) {
    console.error('Steam bath settings error:', err);
    res.status(500).json({ error: 'Failed to load steam bath settings.' });
  }
});

app.patch('/api/steam-bath/settings', requireAuth, requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const {
      operating_days,
      opens_at,
      closes_at,
      duration_minutes,
      buffer_minutes,
      capacity,
      cancellation_cutoff_hours,
      service_description,
    } = req.body ?? {};
    const days = Array.isArray(operating_days) ? operating_days.map(Number) : [];
    const opening = String(opens_at || '');
    const closing = String(closes_at || '');
    const duration = Number(duration_minutes);
    const buffer = Number(buffer_minutes);
    const seats = Number(capacity);
    const cutoff = Number(cancellation_cutoff_hours);
    if (
      !days.length ||
      days.some((d) => !Number.isInteger(d) || d < 0 || d > 6) ||
      !Number.isInteger(duration) || duration < 5 || duration > 180 ||
      !Number.isInteger(buffer) || buffer < 0 || buffer > 120 ||
      !Number.isInteger(seats) || seats < 1 || seats > 100 ||
      !Number.isInteger(cutoff) || cutoff < 0 || cutoff > 168 ||
      !Number.isFinite(timeToMinutes(opening)) ||
      !Number.isFinite(timeToMinutes(closing)) ||
      timeToMinutes(opening) >= timeToMinutes(closing)
    ) {
      res.status(400).json({ error: 'Check operating days, hours, duration, buffer, capacity and cancellation cutoff.' });
      return;
    }

    await updateRow(COLLECTIONS.steamSettings, 1, {
      operating_days: JSON.stringify([...new Set(days)]),
      opens_at: opening,
      closes_at: closing,
      duration_minutes: duration,
      buffer_minutes: buffer,
      capacity: seats,
      cancellation_cutoff_hours: cutoff,
      service_description: String(service_description || '').trim().slice(0, 1000),
      updated_at: sqlNow(),
    });
    res.json({ settings: await getSteamSettings() });
  } catch (err) {
    console.error('Update steam bath settings error:', err);
    res.status(500).json({ error: 'Failed to update steam bath settings.' });
  }
});

app.get('/api/steam-bath/slots', requireAuth, async (req: AuthRequest, res) => {
  if (req.user!.role === 'trainer') {
    res.status(403).json({ error: 'Not permitted.' });
    return;
  }
  try {
    const date = String(req.query.date || '');
    if (!validISODate(date) || date < todayISO()) {
      res.status(400).json({ error: 'Choose a valid date from today onward.' });
      return;
    }
    const requestedExcludeId = Number(req.query.excludeId);
    const excludeId =
      req.user!.role === 'admin' && Number.isSafeInteger(requestedExcludeId) && requestedExcludeId > 0
        ? requestedExcludeId
        : undefined;
    res.json({ date, slots: await getSteamSlots(date, excludeId), settings: await getSteamSettings() });
  } catch (err) {
    console.error('Steam bath slots error:', err);
    res.status(500).json({ error: 'Failed to load steam bath slots.' });
  }
});

app.get('/api/steam-bath/blocks', requireAuth, requireRole('admin'), async (_req, res) => {
  try {
    const items = (await loadRows(COLLECTIONS.steamBlocks)).sort(
      (a: DbRow, b: DbRow) =>
        String(a.block_date).localeCompare(String(b.block_date)) ||
        String(a.starts_at || '').localeCompare(String(b.starts_at || ''))
    );
    res.json({ items });
  } catch (err) {
    console.error('List steam bath blocks error:', err);
    res.status(500).json({ error: 'Failed to load steam bath blocks.' });
  }
});

app.post('/api/steam-bath/blocks', requireAuth, requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const date = String(req.body?.date || '');
    const start = req.body?.starts_at ? String(req.body.starts_at) : null;
    const end = req.body?.ends_at ? String(req.body.ends_at) : null;
    if (
      !validISODate(date) ||
      (start &&
        (!Number.isFinite(timeToMinutes(start)) ||
          !Number.isFinite(timeToMinutes(end || '')) ||
          timeToMinutes(start) >= timeToMinutes(end || ''))) ||
      (!start && end)
    ) {
      res.status(400).json({ error: 'Provide a date and either a full-day block or a valid start and end time.' });
      return;
    }

    const [settings, appointments] = await Promise.all([
      getSteamSettings(),
      loadRows(COLLECTIONS.steamAppointments),
    ]);
    const duration = Number(settings.duration_minutes);
    const overlaps = appointments
      .filter((a) => String(a.confirmed_date) === date && a.status === 'CONFIRMED')
      .some((appointment) => {
        const appointmentStart = timeToMinutes(String(appointment.confirmed_time));
        const appointmentEnd = appointmentStart + duration;
        return !start || (timeToMinutes(start) < appointmentEnd && timeToMinutes(end!) > appointmentStart);
      });
    if (overlaps) {
      res.status(409).json({ error: 'This block overlaps a confirmed appointment. Reschedule or cancel it first.' });
      return;
    }

    const blockId = await insertRow(COLLECTIONS.steamBlocks, {
      block_date: date,
      starts_at: start,
      ends_at: end,
      reason: String(req.body?.reason || 'Unavailable').trim().slice(0, 300),
      created_by: req.user!.id,
    });
    res.status(201).json({ id: blockId });
  } catch (err) {
    console.error('Create steam bath block error:', err);
    res.status(500).json({ error: 'Failed to create steam bath block.' });
  }
});

app.delete('/api/steam-bath/blocks/:id', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    await deleteRow(COLLECTIONS.steamBlocks, Number(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete steam bath block error:', err);
    res.status(500).json({ error: 'Failed to delete steam bath block.' });
  }
});

app.get('/api/steam-bath/appointments', requireAuth, async (req: AuthRequest, res) => {
  if (req.user!.role === 'trainer') {
    res.status(403).json({ error: 'Not permitted.' });
    return;
  }
  try {
    const [appointments, members, users] = await Promise.all([
      loadRows(COLLECTIONS.steamAppointments),
      loadRows(COLLECTIONS.members),
      loadRows(COLLECTIONS.users),
    ]);
    const memberById = new Map(members.map((m) => [Number(m.id), m]));
    const userById = new Map(users.map((u) => [Number(u.id), u]));
    const items = appointments
      .filter((a) => req.user!.role === 'admin' || Number(a.member_id) === Number(req.user!.member_id ?? -1))
      .map((a) => {
        const member = memberById.get(Number(a.member_id));
        const user = member ? userById.get(Number(member.user_id)) : null;
        return {
          ...a,
          member_code: member?.member_code ?? null,
          member_name: user?.full_name ?? null,
          member_phone: user?.phone ?? null,
        };
      })
      .sort(
        (a: DbRow, b: DbRow) =>
          Number(a.status === 'PENDING') === Number(b.status === 'PENDING')
            ? String(b.created_at || '').localeCompare(String(a.created_at || ''))
            : a.status === 'PENDING'
              ? -1
              : 1
      );
    res.json({ items });
  } catch (err) {
    console.error('List steam bath appointments error:', err);
    res.status(500).json({ error: 'Failed to load steam bath appointments.' });
  }
});

app.post('/api/steam-bath/appointments', requireAuth, requireRole('member'), async (req: AuthRequest, res) => {
  try {
    const date = String(req.body?.requested_date || '');
    const time = String(req.body?.preferred_time || '');
    const memberId = Number(req.user!.member_id);
    if (!memberId || !validISODate(date) || date < todayISO()) {
      res.status(400).json({ error: 'Choose a currently available date and time slot.' });
      return;
    }
    const slots = await getSteamSlots(date);
    if (!slots.some((slot) => slot.time === time)) {
      res.status(409).json({ error: 'That time is no longer available. Please choose another slot.' });
      return;
    }
    const [member, adminIds] = await Promise.all([
      getMemberById(memberId),
      activeAdminIds(),
    ]);
    if (!member) {
      res.status(404).json({ error: 'Member profile not found.' });
      return;
    }
    const appointmentId = await insertRow(COLLECTIONS.steamAppointments, {
      member_id: memberId,
      requested_date: date,
      preferred_time: time,
      notes: String(req.body?.notes || '').trim().slice(0, 1000),
      status: 'PENDING',
      confirmed_date: null,
      confirmed_time: null,
      admin_remarks: '',
      reviewed_by: null,
      created_at: sqlNow(),
      updated_at: sqlNow(),
    });
    for (const adminId of adminIds) {
      await notifyUser(
        adminId,
        'New steam bath request',
        `${req.user!.full_name ?? 'A member'} (${member.member_code}) requested ${date} at ${time}.`
      );
    }
    await notifyUser(
      req.user!.id,
      'Steam bath request received',
      `Your request for ${date} at ${time} is pending admin approval.`
    );
    res.status(201).json({ id: appointmentId, status: 'PENDING' });
  } catch (err) {
    console.error('Create steam bath appointment error:', err);
    res.status(500).json({ error: 'Failed to request steam bath appointment.' });
  }
});

app.patch('/api/steam-bath/appointments/:id', requireAuth, requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const appointmentId = Number(req.params.id);
    const status = String(req.body?.status || '');
    const [appointment, members] = await Promise.all([
      getRow<DbRow>(COLLECTIONS.steamAppointments, appointmentId),
      loadRows(COLLECTIONS.members),
    ]);
    if (!appointment) {
      res.status(404).json({ error: 'Appointment not found.' });
      return;
    }
    if (!['CONFIRMED', 'REJECTED', 'CANCELLED', 'COMPLETED'].includes(status)) {
      res.status(400).json({ error: 'Choose a valid appointment action.' });
      return;
    }
    if (
      !['PENDING', 'CONFIRMED'].includes(String(appointment.status)) ||
      (status === 'REJECTED' && appointment.status !== 'PENDING') ||
      (status === 'COMPLETED' && appointment.status !== 'CONFIRMED')
    ) {
      res.status(409).json({ error: `An appointment in ${String(appointment.status).toLowerCase()} status cannot be changed to ${status.toLowerCase()}.` });
      return;
    }

    const member = members.find((m) => Number(m.id) === Number(appointment.member_id));
    const memberUser = member ? await getUserById(Number(member.user_id)) : null;
    const remarks = String(req.body?.admin_remarks || '').trim().slice(0, 1000);
    let confirmedDate = appointment.confirmed_date ? String(appointment.confirmed_date) : null;
    let confirmedTime = appointment.confirmed_time ? String(appointment.confirmed_time) : null;

    if (status === 'CONFIRMED') {
      confirmedDate = String(req.body?.confirmed_date || appointment.requested_date);
      confirmedTime = String(req.body?.confirmed_time || appointment.preferred_time);
      if (
        !validISODate(confirmedDate) ||
        confirmedDate < todayISO() ||
        !(await getSteamSlots(confirmedDate, appointmentId)).some((slot) => slot.time === confirmedTime)
      ) {
        res.status(409).json({ error: 'That time is no longer available. Select another available slot.' });
        return;
      }
    }

    await updateRow(COLLECTIONS.steamAppointments, appointmentId, {
      status,
      confirmed_date: confirmedDate,
      confirmed_time: confirmedTime,
      admin_remarks: remarks,
      reviewed_by: req.user!.id,
      updated_at: sqlNow(),
    });

    const settings = await getSteamSettings();
    const message =
      status === 'CONFIRMED'
        ? `Your ${settings.duration_minutes}-minute steam bath appointment is confirmed for ${confirmedDate} at ${confirmedTime}. Please arrive five minutes early.`
        : `Your steam bath appointment request is ${status.toLowerCase()}.${remarks ? ` Admin note: ${remarks}` : ''}`;
    if (memberUser) {
      await notifyUser(Number(memberUser.id), `Steam bath appointment ${status.toLowerCase()}`, message);
    }
    res.json({ ok: true, status, confirmed_date: confirmedDate, confirmed_time: confirmedTime });
  } catch (err) {
    console.error('Update steam bath appointment error:', err);
    res.status(500).json({ error: 'Failed to update steam bath appointment.' });
  }
});

app.post('/api/steam-bath/appointments/:id/cancel', requireAuth, requireRole('member'), async (req: AuthRequest, res) => {
  try {
    const appointmentId = Number(req.params.id);
    const memberId = Number(req.user!.member_id);
    const appointment = await getRow<DbRow>(COLLECTIONS.steamAppointments, appointmentId);
    if (!appointment || Number(appointment.member_id) !== memberId) {
      res.status(404).json({ error: 'Appointment not found.' });
      return;
    }
    if (!['PENDING', 'CONFIRMED'].includes(String(appointment.status))) {
      res.status(409).json({ error: 'This appointment can no longer be cancelled.' });
      return;
    }
    if (appointment.status === 'CONFIRMED' && appointment.confirmed_date && appointment.confirmed_time) {
      const appointmentAt = new Date(`${String(appointment.confirmed_date)}T${String(appointment.confirmed_time)}:00`).getTime();
      const settings = await getSteamSettings();
      if ((appointmentAt - Date.now()) / 3_600_000 < Number(settings.cancellation_cutoff_hours)) {
        res.status(409).json({ error: `Cancel at least ${settings.cancellation_cutoff_hours} hours before the appointment.` });
        return;
      }
    }
    await updateRow(COLLECTIONS.steamAppointments, appointmentId, {
      status: 'CANCELLED',
      updated_at: sqlNow(),
    });
    for (const adminId of await activeAdminIds()) {
      await notifyUser(
        adminId,
        'Steam bath appointment cancelled',
        `${req.user!.full_name ?? 'A member'} cancelled appointment #${appointmentId}.`
      );
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('Cancel steam bath appointment error:', err);
    res.status(500).json({ error: 'Failed to cancel steam bath appointment.' });
  }
});

// -------------------- NOTIFICATIONS --------------------

app.get('/api/notifications', requireAuth, async (req: AuthRequest, res) => {
  try {
    await syncMembershipStatusesAndNotify();
    const notifications = await loadRows(COLLECTIONS.notifications);
    const mine = notifications.filter((n) => Number(n.user_id) === Number(req.user!.id));
    const items = [...mine].sort(byIdDesc).slice(0, 50);
    const unreadCount = mine.filter((n) => !Number(n.is_read)).length;
    res.json({ items, unreadCount });
  } catch (err) {
    console.error('Notifications error:', err);
    res.status(500).json({ error: 'Failed to load notifications.' });
  }
});

app.patch('/api/notifications/read-all', requireAuth, async (req: AuthRequest, res) => {
  try {
    await patchWhere(COLLECTIONS.notifications, (n) => Number(n.user_id) === Number(req.user!.id), { is_read: 1 });
    res.json({ ok: true });
  } catch (err) {
    console.error('Read all notifications error:', err);
    res.status(500).json({ error: 'Failed to update notifications.' });
  }
});

app.patch('/api/notifications/:id/read', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const notification = await getRow<DbRow>(COLLECTIONS.notifications, id);
    if (notification && Number(notification.user_id) === Number(req.user!.id)) {
      await updateRow(COLLECTIONS.notifications, id, { is_read: 1 });
    }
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

// -------------------- SERVER, VITE & SERVERLESS SETUP --------------------

const isVercel = Boolean(process.env.VERCEL);

/** Resolves once Firestore schema, optional demo seed, and startup tasks are done. */
export const ready = initializeRuntime();

async function initializeRuntime() {
  const isProd = process.env.NODE_ENV === 'production';

  await initSchema();

  // Production never auto-creates the public demo accounts. Opt in explicitly
  // only when you intentionally want a fresh demo dataset in production.
  if (!isProd || process.env.ALLOW_DEMO_SEED === 'true') {
    await seedDatabaseIfEmpty();
  } else {
    console.log('Production: automatic demo-account seeding is disabled.');
  }

  await purgeExpiredSessions();
  await syncMembershipStatusesAndNotify();

  if (isProd && !isVercel) {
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

  // Long-lived timers only make sense for a persistent Node process.
  if (!isVercel) {
    const membershipReminder = setInterval(() => {
      syncMembershipStatusesAndNotify().catch((err) =>
        console.error('Scheduled membership reminders failed:', err)
      );
    }, 60 * 60 * 1000);
    membershipReminder.unref();

    const sessionCleanup = setInterval(() => {
      purgeExpiredSessions().catch((err) => console.error('Session cleanup error:', err));
    }, 60 * 60 * 1000);
    sessionCleanup.unref();
  }
}

function isDirectRun(): boolean {
  if (isVercel) return false;
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === fileURLToPath(import.meta.url);
}

async function listen() {
  await ready;
  const PORT = parsePositiveInt(process.env.PORT, 3000);
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`IronPeak Gym Management System listening on http://0.0.0.0:${PORT}`);
  });
}

if (isDirectRun()) {
  listen().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
