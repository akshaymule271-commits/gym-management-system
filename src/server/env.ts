import fs from 'node:fs';
import path from 'node:path';
import { config } from 'dotenv';

/**
 * Loads the environment file for the current run mode.
 *
 * - `NODE_ENV=production` loads `.env.production` (then `.env` as fallback).
 * - Anything else loads `.env.development` (then `.env` as fallback).
 *
 * dotenv never overrides variables that are already set, so environment
 * files are loaded in priority order. Both files are gitignored; commit only
 * the `.env.*.example` templates.
 */
const mode = process.env.NODE_ENV === 'production' ? 'production' : 'development';
const root = process.cwd();

for (const file of [`.env.${mode}`, '.env']) {
  const fullPath = path.join(root, file);
  if (fs.existsSync(fullPath)) {
    config({ path: fullPath });
  }
}

export const APP_ENV = mode;
