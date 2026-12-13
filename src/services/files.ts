// Private evidence storage. File bytes live in the database (table file_blobs, never under public/), are named by a random id,
// and are only served through an authorised route that checks ownership or staff role.

import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';
import { get, run, tx } from '../db.ts';
import { nowISO } from '../dates.ts';
import { fileId, sha256 } from '../ids.ts';
import { PLAN } from '../plan.ts';

export type StoredFile = { id: number; public_id: string; member_id: number; storage_name: string; original_name: string; mime: string; size_bytes: number; created_at: string };

export type UploadError = 'too_big' | 'bad_type' | 'empty';

/** Detect the real file type from its first bytes. The browser-supplied type is not trusted. */
export function sniffType(buf: Buffer): 'image/jpeg' | 'image/png' | 'application/pdf' | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return null;
}

export function validateUpload(buf: Buffer | undefined): { ok: true; mime: string } | { ok: false; error: UploadError } {
  if (!buf || buf.length === 0) return { ok: false, error: 'empty' };
  if (buf.length > PLAN.maxUploadBytes) return { ok: false, error: 'too_big' };
  const mime = sniffType(buf);
  if (!mime) return { ok: false, error: 'bad_type' };
  return { ok: true, mime };
}

function cleanName(name: string): string {
  const base = path.basename(name || 'document').replace(/[^\w.\- ()]+/g, '_').slice(0, 80);
  return base || 'document';
}

/** Saves the file's bytes in the database (table file_blobs), never in a public folder. */
export function storeFile(memberId: number, buf: Buffer, originalName: string, mime: string, pid = fileId()): StoredFile {
  const id = tx(() => {
    const r = run('INSERT INTO files (public_id, member_id, storage_name, original_name, mime, size_bytes, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      pid, memberId, `db:${pid}`, cleanName(originalName), mime, buf.length, sha256(buf), nowISO());
    run('INSERT INTO file_blobs (file_id, data) VALUES (?, ?)', r.lastInsertRowid, buf);
    return r.lastInsertRowid;
  });
  return get<StoredFile>('SELECT * FROM files WHERE id = ?', id)!;
}

export function fileByPublicId(pid: string): StoredFile | undefined {
  return get<StoredFile>('SELECT * FROM files WHERE public_id = ?', pid);
}

export function readStoredFile(f: StoredFile): Buffer {
  const b = get<{ data: Uint8Array }>('SELECT data FROM file_blobs WHERE file_id = ?', f.id);
  if (b) return Buffer.from(b.data);
  return fs.readFileSync(path.join(config.uploadDir, path.basename(f.storage_name))); // files saved before version 002
}

/** Removes an older on-disk copy. Copies kept in the database are removed with their files row. */
export function deleteStoredFile(storageName: string): void {
  if (storageName.startsWith('db:')) return;
  try { fs.unlinkSync(path.join(config.uploadDir, path.basename(storageName))); } catch { /* already gone */ }
}
