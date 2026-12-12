import os from 'node:os';
import { createApp } from './app.ts';
import { config, isDemo } from './config.ts';
import { get } from './db.ts';
import { pruneSessions } from './auth.ts';
import { processDueReminders } from './services/notifications.ts';
import { resetDemo } from './seed.ts';

const app = createApp();

// First start in demo mode: create the demonstration data automatically.
if (isDemo() && !get("SELECT id FROM users WHERE email = 'officer@jagakerja.demo'")) {
  const r = await resetDemo();
  console.log(`Demo data created (${r.members} members, ${r.claims} claims).`);
}

function runScheduler(): void {
  try {
    const r = processDueReminders();
    if (r.created) console.log(`Reminders: ${r.created} new reminder(s) for ${r.checked} member(s).`);
    pruneSessions();
  } catch (e) {
    console.error('Reminder run failed', e);
  }
}
runScheduler();
setInterval(runScheduler, config.reminderIntervalMinutes * 60 * 1000).unref();

app.listen(config.port, config.host, () => {
  const lan = Object.values(os.networkInterfaces()).flat().find((n) => n && n.family === 'IPv4' && !n.internal)?.address;
  console.log('');
  console.log('JagaKerja Takaful is running.');
  console.log(`  On this computer:  http://localhost:${config.port}`);
  if (lan) console.log(`  On your phone (same Wi-Fi):  http://${lan}:${config.port}`);
  console.log(`  Staff sign-in:  http://localhost:${config.port}/staff/sign-in`);
  console.log('Press Ctrl+C to stop.');
});
