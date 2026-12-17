import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { COLLECTIONS } from './firebase.ts';
import { deleteRow, getRow, insertRow, loadRows, sqlNow } from './store.ts';

export type UserRole = 'admin' | 'trainer' | 'member';

export interface AuthUser {
  id: number;
  email: string;
  username: string;
  role: UserRole;
  full_name: string;
  phone: string;
  avatar_url: string;
  is_active: number;
  trainer_id: number | null;
  member_id: number | null;
}

export interface AuthRequest extends Request {
  user?: AuthUser;
  sessionTokenHash?: string;
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function createSession(userId: number): Promise<string> {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  await insertRow(COLLECTIONS.sessions, {
    user_id: userId,
    token_hash: tokenHash,
    expires_at: expiresAt,
    created_at: sqlNow(),
  });
  return rawToken;
}

export async function deleteSession(tokenHash: string): Promise<void> {
  const sessions = await loadRows(COLLECTIONS.sessions);
  const match = sessions.find((s) => String(s.token_hash) === tokenHash);
  if (match) await deleteRow(COLLECTIONS.sessions, match.id);
}

export async function getAuthUserById(userId: number): Promise<AuthUser | null> {
  const user = await getRow<Record<string, any>>(COLLECTIONS.users, userId);
  if (!user || !user.is_active) return null;

  const [trainers, members] = await Promise.all([
    loadRows(COLLECTIONS.trainers),
    loadRows(COLLECTIONS.members),
  ]);
  const trainer = trainers.find((t) => Number(t.user_id) === Number(user.id));
  const member = members.find((m) => Number(m.user_id) === Number(user.id));

  return {
    id: Number(user.id),
    email: String(user.email || ''),
    username: String(user.username || ''),
    role: user.role as UserRole,
    full_name: String(user.full_name || ''),
    phone: String(user.phone || ''),
    avatar_url: String(user.avatar_url || ''),
    is_active: Number(user.is_active) ? 1 : 0,
    trainer_id: trainer ? Number(trainer.id) : null,
    member_id: member ? Number(member.id) : null,
  };
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }
    const rawToken = header.slice('Bearer '.length).trim();
    if (!rawToken) {
      res.status(401).json({ error: 'Invalid authentication token.' });
      return;
    }
    const tokenHash = hashToken(rawToken);
    const sessions = await loadRows(COLLECTIONS.sessions);
    const sessionRow = sessions.find((s) => String(s.token_hash) === tokenHash);

    if (!sessionRow) {
      res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
      return;
    }

    if (new Date(String(sessionRow.expires_at)).getTime() < Date.now()) {
      await deleteRow(COLLECTIONS.sessions, sessionRow.id);
      res.status(401).json({ error: 'Session expired. Please sign in again.' });
      return;
    }

    const user = await getAuthUserById(Number(sessionRow.user_id));
    if (!user) {
      res.status(401).json({ error: 'User account not found or inactive.' });
      return;
    }

    req.user = user;
    req.sessionTokenHash = tokenHash;
    next();
  } catch (err) {
    console.error('Auth middleware error:', err);
    res.status(500).json({ error: 'Authentication check failed.' });
  }
}

export function requireRole(...roles: UserRole[]) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: 'You do not have permission to perform this action.' });
      return;
    }
    next();
  };
}
