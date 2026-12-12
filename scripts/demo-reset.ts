// Usage: npm run demo:reset
// Removes demonstration data only (accounts ending @jagakerja.demo and demo helper slots) and creates it again,
// with dates relative to today. Accounts created with other email addresses are left untouched.
import { resetDemo, DEMO_MEMBER_PASSWORD, DEMO_STAFF_PASSWORD } from '../src/seed.ts';
import { closeDb } from '../src/db.ts';
import { todayMY } from '../src/dates.ts';
import path from 'node:path';

const r = await resetDemo();
closeDb();
console.log(`Demo data reset for ${todayMY()} (Malaysia date).`);
console.log(`  ${r.members} demo member accounts, ${r.claims} demo claims.`);
console.log(`  Member password: ${DEMO_MEMBER_PASSWORD}   Staff password: ${DEMO_STAFF_PASSWORD}`);
console.log(`  Sample documents and the dates to type: the sample-documents folder (${path.basename(r.sampleFile)}, DATES-TO-ENTER.txt).`);
console.log('If the app is running, refresh the browser. Demo sign-ins are listed in DEMO.md.');
