import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { db } from './db.ts';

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

export function createSession(userId: number): string {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare(`INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)`).run(
    userId,
    tokenHash,
    expiresAt
  );
  return rawToken;
}

export function deleteSession(tokenHash: string): void {
  db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
}

export function getAuthUserById(userId: number): AuthUser | null {
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.username, u.role, u.full_name, u.phone, u.avatar_url, u.is_active,
              t.id as trainer_id, m.id as member_id
       FROM users u
       LEFT JOIN trainers t ON t.user_id = u.id
       LEFT JOIN members m ON m.user_id = u.id
       WHERE u.id = ? AND u.is_active = 1`
    )
    .get(userId) as AuthUser | undefined;
  return row ?? null;
}

export function requireAuth(req: AuthRequest, res: Response, next: NextFunction): void {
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
  const sessionRow = db
    .prepare(`SELECT user_id, expires_at FROM sessions WHERE token_hash = ?`)
    .get(tokenHash) as { user_id: number; expires_at: string } | undefined;

  if (!sessionRow) {
    res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    return;
  }

  if (new Date(sessionRow.expires_at).getTime() < Date.now()) {
    db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
    res.status(401).json({ error: 'Session expired. Please sign in again.' });
    return;
  }

  const user = getAuthUserById(sessionRow.user_id);
  if (!user) {
    res.status(401).json({ error: 'User account not found or inactive.' });
    return;
  }

  req.user = user;
  req.sessionTokenHash = tokenHash;
  next();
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
