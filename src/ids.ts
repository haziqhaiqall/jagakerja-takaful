import crypto from 'node:crypto';

// Crockford-style alphabet without easily confused characters (no 0/O, 1/I/L).
const ALPHA = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

export function code(len: number): string {
  const bytes = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += ALPHA[bytes[i] % ALPHA.length];
  return s;
}

export const claimRef = () => `JK-CL-${code(6)}`;
export const ticketRef = () => `JK-T-${code(6)}`;
export const intentRef = () => `PAY-${code(10)}`;
export const payoutRef = () => `OUT-${code(10)}`;
export const providerRef = (kind: 'collection' | 'payout') => `SBX-${kind === 'collection' ? 'C' : 'P'}-${code(12)}`;
export const fileId = () => crypto.randomBytes(16).toString('hex');
export const token = () => crypto.randomBytes(32).toString('base64url');
export const sha256 = (s: string | Buffer) => crypto.createHash('sha256').update(s).digest('hex');
