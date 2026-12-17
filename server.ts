import './src/server/env.ts';
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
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

function asId(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : -1;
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

app.get('/api/dashboard/admin', requireAuth, requireRole('admin'), async (_req, res) => {
  try {
    await syncMembershipStatusesAndNotify();
    const today = todayISO();
    const in14Days = addDaysISO(today, 14);

    const [members, trainers, attendance, payments, plans, users] = await Promise.all([
      loadRows(COLLECTIONS.members),
      loadRows(COLLECTIONS.trainers),
      loadRows(COLLECTIONS.attendance),
      loadRows(COLLECTIONS.payments),
      loadRows(COLLECTIONS.plans),
      loadRows(COLLECTIONS.users),
    ]);

    const userById = new Map(users.map((u) => [Number(u.id), u]));
    const planById = new Map(plans.map((p) => [Number(p.id), p]));

    const counts = {
      totalMembers: members.length,
      activeMembers: members.filter((m) => m.membership_status === 'Active').length,
      expiredMembers: members.filter((m) => m.membership_status === 'Expired').length,
      pendingMembers: members.filter((m) => m.membership_status === 'Pending').length,
    };
    const todayAttendance = attendance.filter((a) => String(a.date) === today).length;

    const paymentStats = {
      totalRevenue: payments.filter((p) => p.status === 'Completed').reduce((s, p) => s + Number(p.amount || 0), 0),
      pendingAmount: payments.filter((p) => p.status === 'Pending').reduce((s, p) => s + Number(p.amount || 0), 0),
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

    const attendanceSeries = [];
    for (let i = 6; i >= 0; i--) {
      const d = addDaysISO(today, -i);
      attendanceSeries.push({ date: d, label: d.slice(5), count: attendance.filter((a) => String(a.date) === d).length });
    }

    const byMethod = new Map<string, { method: string; total: number; count: number }>();
    for (const py of payments.filter((p) => p.status === 'Completed')) {
      const method = String(py.payment_method);
      const cur = byMethod.get(method) || { method, total: 0, count: 0 };
      cur.total += Number(py.amount || 0);
      cur.count += 1;
      byMethod.set(method, cur);
    }

    res.json({
      kpis: {
        ...counts,
        totalTrainers: trainers.length,
        todayAttendance,
        totalRevenue: paymentStats.totalRevenue,
        pendingPaymentsAmount: paymentStats.pendingAmount,
        pendingPaymentsCount: paymentStats.pendingCount,
      },
      upcomingExpirations,
      recentRegistrations,
      recentPayments,
      attendanceSeries,
      revenueByMethod: Array.from(byMethod.values()),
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

    res.json({ member: memberPayload, payments: myPayments, workouts: myWorkouts, diets: myDiets, attendance: myAttendance, progress: myProgress, notifications: myNotifications });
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

    const [members, users, plans, trainers] = await Promise.all([
      loadRows(COLLECTIONS.members),
      loadRows(COLLECTIONS.users),
      loadRows(COLLECTIONS.plans),
      loadRows(COLLECTIONS.trainers),
    ]);
    const userById = new Map(users.map((u) => [Number(u.id), u]));
    const planById = new Map(plans.map((p) => [Number(p.id), p]));
    const trainerById = new Map(trainers.map((t) => [Number(t.id), t]));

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
      };
    });

    if (req.user!.role === 'trainer') {
      items = items.filter((m) => Number(m.trainer_id) === Number(req.user!.trainer_id ?? -1));
    } else if (req.query.trainerId) {
      items = items.filter((m) => Number(m.trainer_id) === Number(req.query.trainerId));
    }

    if (status && ['Active', 'Expired', 'Pending'].includes(status)) {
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
      if (planRow) {
        startDate = joinDate;
        endDate = addDaysISO(joinDate, Number(planRow.duration_days));
        status = 'Active';
      }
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
      created_at: sqlNow(),
    });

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
    const [members, sessions, tokens, payments, workouts, diets, attendance, progress, notifications] = await Promise.all([
      loadRows(COLLECTIONS.members), loadRows(COLLECTIONS.sessions), loadRows(COLLECTIONS.passwordResetTokens),
      loadRows(COLLECTIONS.payments), loadRows(COLLECTIONS.workouts), loadRows(COLLECTIONS.diets),
      loadRows(COLLECTIONS.attendance), loadRows(COLLECTIONS.progress), loadRows(COLLECTIONS.notifications),
    ]);
    const memberIds = members.filter((m) => Number(m.user_id) === userId).map((m) => Number(m.id));
    await Promise.all([
      deleteRows(COLLECTIONS.members, members.filter((m) => Number(m.user_id) === userId).map((m) => m.id)),
      deleteRows(COLLECTIONS.sessions, sessions.filter((s) => Number(s.user_id) === userId).map((s) => s.id)),
      deleteRows(COLLECTIONS.passwordResetTokens, tokens.filter((t) => Number(t.user_id) === userId).map((t) => t.id)),
      deleteRows(COLLECTIONS.notifications, notifications.filter((n) => Number(n.user_id) === userId).map((n) => n.id)),
      deleteRows(COLLECTIONS.payments, payments.filter((p) => memberIds.includes(Number(p.member_id))).map((p) => p.id)),
      deleteRows(COLLECTIONS.workouts, workouts.filter((w) => memberIds.includes(Number(w.member_id))).map((w) => w.id)),
      deleteRows(COLLECTIONS.diets, diets.filter((d) => memberIds.includes(Number(d.member_id))).map((d) => d.id)),
      deleteRows(COLLECTIONS.attendance, attendance.filter((a) => memberIds.includes(Number(a.member_id))).map((a) => a.id)),
      deleteRows(COLLECTIONS.progress, progress.filter((p) => memberIds.includes(Number(p.member_id))).map((p) => p.id)),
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

    const start = start_date || todayISO();
    const end = addDaysISO(start, Number(plan.duration_days));
    await updateRow(COLLECTIONS.members, memberId, { plan_id: Number(plan.id), membership_start_date: start, membership_end_date: end, membership_status: 'Active' });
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
    const { plan_id } = req.body ?? {};
    const member = await getMemberById(memberId);
    if (!member) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }
    const chosenPlanId = plan_id ? Number(plan_id) : Number(member.plan_id);
    const plan = await getPlanById(chosenPlanId);
    if (!plan) {
      res.status(400).json({ error: 'Please select a valid membership plan to renew.' });
      return;
    }

    const today = todayISO();
    const baseStart = member.membership_status === 'Active' && member.membership_end_date && String(member.membership_end_date) >= today ? String(member.membership_end_date) : today;
    const newStart = member.membership_status === 'Active' && member.membership_start_date ? String(member.membership_start_date) : today;
    const newEnd = addDaysISO(baseStart, Number(plan.duration_days));

    await updateRow(COLLECTIONS.members, memberId, { plan_id: Number(plan.id), membership_start_date: newStart, membership_end_date: newEnd, membership_status: 'Active' });
    await createNotification(Number(member.user_id), 'Membership Renewed', `Your ${plan.name} membership has been renewed and is valid through ${newEnd}.`, 'membership');
    res.json({ start_date: newStart, end_date: newEnd, status: 'Active' });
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
    const [members, workouts, diets, sessions, tokens, notifications, trainers] = await Promise.all([
      loadRows(COLLECTIONS.members), loadRows(COLLECTIONS.workouts), loadRows(COLLECTIONS.diets),
      loadRows(COLLECTIONS.sessions), loadRows(COLLECTIONS.passwordResetTokens),
      loadRows(COLLECTIONS.notifications), loadRows(COLLECTIONS.trainers),
    ]);
    await deleteRow(COLLECTIONS.users, userId);
    await Promise.all([
      deleteRows(COLLECTIONS.trainers, trainers.filter((t) => Number(t.user_id) === userId).map((t) => t.id)),
      deleteRows(COLLECTIONS.workouts, workouts.filter((w) => Number(w.trainer_id) === trainerId).map((w) => w.id)),
      deleteRows(COLLECTIONS.diets, diets.filter((d) => Number(d.trainer_id) === trainerId).map((d) => d.id)),
      deleteRows(COLLECTIONS.sessions, sessions.filter((s) => Number(s.user_id) === userId).map((s) => s.id)),
      deleteRows(COLLECTIONS.passwordResetTokens, tokens.filter((t) => Number(t.user_id) === userId).map((t) => t.id)),
      deleteRows(COLLECTIONS.notifications, notifications.filter((n) => Number(n.user_id) === userId).map((n) => n.id)),
      patchWhere(COLLECTIONS.members, (m) => Number(m.trainer_id) === trainerId, { trainer_id: null }),
    ]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete trainer error:', err);
    res.status(500).json({ error: 'Failed to delete trainer.' });
  }
});

// -------------------- MEMBERSHIP PLANS --------------------

app.get('/api/plans', requireAuth, async (_req, res) => {
  try {
    const [plans, members] = await Promise.all([loadRows(COLLECTIONS.plans), loadRows(COLLECTIONS.members)]);
    const items = plans
      .sort((a, b) => Number(a.duration_days) - Number(b.duration_days))
      .map((p) => ({
        ...p,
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
    const { name, duration_days, price, benefits } = req.body ?? {};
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
      benefits: String(benefits || '').trim(),
      is_active: 1,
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
    const { name, duration_days, price, benefits } = req.body ?? {};
    await updateRow(COLLECTIONS.plans, planId, {
      name: name ? String(name).trim() : existing.name,
      duration_days: duration_days ? Math.max(1, Number(duration_days)) : existing.duration_days,
      price: price !== undefined ? Math.max(0, Number(price)) : existing.price,
      benefits: benefits !== undefined ? String(benefits).trim() : existing.benefits,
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
      `Payment of $${cleanAmount.toFixed(2)} via ${payment_method} (${String(transaction_id).trim()}) is recorded and awaiting confirmation.`,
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
      const plan = await getPlanById(Number(payment.plan_id));
      if (plan) {
        const today = todayISO();
        const baseDate = member.membership_status === 'Active' && member.membership_end_date && String(member.membership_end_date) >= today ? String(member.membership_end_date) : today;
        const startDate = member.membership_status === 'Active' && member.membership_start_date ? String(member.membership_start_date) : today;
        const endDate = addDaysISO(baseDate, Number(plan.duration_days));
        await updateRow(COLLECTIONS.members, Number(member.id), { plan_id: Number(plan.id), membership_start_date: startDate, membership_end_date: endDate, membership_status: 'Active' });
      }
    }

    await createNotification(
      Number(member.user_id),
      'Payment Confirmed',
      `Your payment of $${Number(payment.amount).toFixed(2)} (Receipt ${payment.receipt_number}) has been confirmed.`,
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
        return { ...a, member_name: u?.full_name, member_code: m?.member_code, trainer_name: tu?.full_name };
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
    let todayRows = attendance.filter((a) => String(a.date) === today);
    if (req.user!.role === 'trainer') {
      const assignedIds = members.filter((m) => Number(m.trainer_id) === Number(req.user!.trainer_id ?? -1)).map((m) => Number(m.id));
      todayRows = todayRows.filter((a) => assignedIds.includes(Number(a.member_id)));
    } else if (req.user!.role === 'member') {
      todayRows = todayRows.filter((a) => Number(a.member_id) === Number(req.user!.member_id ?? -1));
    }

    res.json({ items, monthlySummary, todayCount: todayRows.length, month: monthFilter });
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
    const attendance = await loadRows(COLLECTIONS.attendance);
    const existing = attendance.find((a) => Number(a.member_id) === Number(targetMemberId) && String(a.date) === today);
    if (existing) {
      res.status(409).json({
        error: `Attendance already marked for today (${today}) at ${existing.check_in_time}. Duplicate entries on the same day are not allowed.`,
      });
      return;
    }

    const checkInTime = nowTimeHHMM();
    const notes = String(req.body?.notes || '').trim();
    const row = await insertAttendanceOnce({ member_id: Number(targetMemberId), date: today, check_in_time: checkInTime, check_out_time: null, notes });
    if (!row) {
      res.status(409).json({ error: 'Duplicate attendance entry for today is not permitted.' });
      return;
    }

    res.status(201).json({ id: row.id, date: today, check_in_time: checkInTime });
  } catch (err) {
    console.error('Check-in error:', err);
    res.status(500).json({ error: 'Failed to mark attendance check-in.' });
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
    const existing = attendance.find((a) => Number(a.member_id) === Number(targetMemberId) && String(a.date) === today);
    if (!existing) {
      res.status(404).json({ error: 'No active check-in found for today. Please check in first.' });
      return;
    }
    if (existing.check_out_time) {
      res.status(400).json({ error: `Already checked out today at ${existing.check_out_time}.` });
      return;
    }

    const checkOutTime = nowTimeHHMM();
    await updateRow(COLLECTIONS.attendance, existing.id, { check_out_time: checkOutTime });
    res.json({ date: today, check_out_time: checkOutTime });
  } catch (err) {
    console.error('Check-out error:', err);
    res.status(500).json({ error: 'Failed to record check-out.' });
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

// -------------------- SERVER & VITE SETUP --------------------

async function startServer() {
  const PORT = parsePositiveInt(process.env.PORT, 3000);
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

  const sessionCleanup = setInterval(() => {
    purgeExpiredSessions().catch((err) => console.error('Session cleanup error:', err));
  }, 60 * 60 * 1000);
  sessionCleanup.unref();
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
