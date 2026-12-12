// Usage: npm run reminders
// Creates any reminders that are due today. Safe to run as often as you like: each reminder is
// stored with a unique key, so running it again never creates duplicates.
// The running server also does this automatically every 15 minutes.
import { processDueReminders } from '../src/services/notifications.ts';
import { closeDb } from '../src/db.ts';

const r = processDueReminders();
closeDb();
console.log(`Checked ${r.checked} member(s). New reminders created: ${r.created}.`);
