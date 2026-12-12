import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.ts';

// Cache-busting version for static files: a short hash of the file, re-read when the file changes.
const cache = new Map<string, { mtimeMs: number; v: string }>();

export function assetVersion(rel: string): string {
  const file = path.join(ROOT, 'public', rel);
  try {
    const { mtimeMs } = fs.statSync(file);
    const hit = cache.get(rel);
    if (hit && hit.mtimeMs === mtimeMs) return hit.v;
    const v = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 10);
    cache.set(rel, { mtimeMs, v });
    return v;
  } catch {
    return '1';
  }
}
