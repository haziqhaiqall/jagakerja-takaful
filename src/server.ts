import os from 'node:os';
import { createApp } from './app.ts';
import { config, isDemo } from './config.ts';
import { get } from './db.ts';
import { pruneSessions } from './auth.ts';
import { processDueReminders } from './services/notifications.ts';
import { DEMO_SET, demoSeededOn, resetDemo } from './seed.ts';
import { todayMY } from './dates.ts';
import { restoreSavedCopy, saveNow, startSaving } from './persist.ts';
import { deleteExpiredGuests } from './services/workspaces.ts';

// Online saving (DATABASE_URL): bring back the last saved copy before anything opens the database.
const restored = await restoreSavedCopy();
if (restored !== 'disabled') console.log(restored === 'restored' ? 'Saved data restored from the online database.' : 'Online database is empty: starting fresh.');

const app = createApp();

// Demo accounts are recreated once a day so their dates stay current. Accounts people create themselves are kept.
async function refreshDemoIfStale(): Promise<void> {
  if (!isDemo()) return;
  if (get("SELECT id FROM users WHERE email = 'officer@jagakerja.demo'") && demoSeededOn() === `${todayMY()}/${DEMO_SET}`) return;
  const r = await resetDemo();
  console.log(`Demo data created for ${todayMY()} (${r.members} members, ${r.claims} claims).`);
  await saveNow();
}
await refreshDemoIfStale();
startSaving();

function runScheduler(): void {
  try {
    const r = processDueReminders();
    if (r.created) console.log(`Reminders: ${r.created} new reminder(s) for ${r.checked} member(s).`);
    pruneSessions();
    refreshDemoIfStale().catch((e) => console.error('Demo refresh failed', e));
    deleteExpiredGuests().then((n) => { if (n) console.log(`Removed ${n} expired guest demo(s).`); }).catch((e) => console.error('Guest clean-up failed', e));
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
