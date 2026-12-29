import type { IncomingMessage, ServerResponse } from 'node:http';
import type { NextFunction } from 'express';
import { app, ready } from '../server.ts';

/**
 * Vercel Node.js serverless entry point. The Express app handles all /api/*
 * routes; static frontend files are served directly from `dist` by Vercel.
 * `ready` ensures schema/seed/startup tasks finish before the first request.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await ready;
  await new Promise<void>((resolve, reject) => {
    (app as (req: IncomingMessage, res: ServerResponse, next: NextFunction) => void)(
      req,
      res,
      (err?: unknown) => (err ? reject(err) : resolve())
    );
  });
}
