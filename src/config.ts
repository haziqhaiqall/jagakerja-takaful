import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const env = process.env;

export const config = {
  port: Number(env.PORT || 3000),
  host: env.HOST || '0.0.0.0',
  /** "demo" enables the sample accounts and the reset command. Use "production" to turn them off. */
  appEnv: (env.APP_ENV || 'demo') as 'demo' | 'production' | 'test',
  dbPath: env.JK_DB || path.join(ROOT, 'storage', 'jagakerja.db'),
  uploadDir: env.JK_UPLOADS || path.join(ROOT, 'storage', 'uploads'),
  secureCookies: env.JK_SECURE_COOKIES === '1',
  sessionDays: 14,
  reminderIntervalMinutes: Number(env.JK_REMINDER_MINUTES || 15),
  demoEmailDomain: 'jagakerja.demo',
  /** No email provider is connected. JK_MAIL_PREVIEW=1 shows reset emails on a local-only preview page instead. */
  mailPreview: env.JK_MAIL_PREVIEW === '1' && env.APP_ENV !== 'production',
};

export const isDemo = () => config.appEnv !== 'production';
