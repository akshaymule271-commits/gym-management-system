import { app, ready } from '../server.ts';

/**
 * Vercel Node.js serverless entry point. The Express app handles all /api/*
 * routes; static frontend files are served directly from `dist` by Vercel.
 * `ready` ensures schema/seed/startup tasks finish before the first request.
 */
export default async function handler(req, res) {
  await ready;
  await new Promise((resolve, reject) => {
    app(req, res, (err) => (err ? reject(err) : resolve()));
  });
}
