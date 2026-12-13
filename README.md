# JagaKerja Takaful

A working demonstration website for a simple family income-protection takaful plan for self-employed Malaysian parents.

- **Price:** RM6 a month (RM72 a year).
- **Benefit:** RM250 when the named child (12 or younger at joining) stays 2 nights or more in a Malaysian government hospital.

It includes:

- the public site, joining and the first payment;
- the member dashboard;
- claims, the "My child is in hospital" journey and help in English and Bahasa Melayu;
- a staff workspace for claims, finance, support and community assistance.

**This is a demonstration.**

- Payments, payouts and certificates are simulated, and no money moves.
- The plan is not offered by, partnered with or endorsed by any real operator or regulator.
- All people, hospitals and documents in the demo data are fictional.

For the presenter's click-by-click script, see [DEMO.md](DEMO.md).

---

## 1. Run it

You need **Node.js 22.18 or newer**. It was tested on Node 26. Nothing else needs installing: the database is built into Node.

```powershell
npm install
```

```powershell
npm start
```

Open **http://localhost:3000**. The window also prints a second address for a phone on the same Wi-Fi.

The first start creates the demo accounts and claims automatically.

| Command | What it does |
|---|---|
| `npm start` | Runs the website on port 3000. |
| `npm run dev` | Same, but restarts when you change a `.ts` file. |
| `npm run demo:reset` | Puts all demo accounts and claims back to their starting state. Dates move to today. Run this **on the day you present**. |
| `npm test` | 33 automatic tests: plan rules and complete journeys over HTTP. |
| `npm run build` | Type check, then starts the app briefly and checks key pages and files load. |
| `npm run reminders` | Creates due contribution reminders once. The running server also does this every 15 minutes. |

**Settings** (optional environment variables):

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Web port. |
| `APP_ENV` | `demo` | Set to `production` to turn off demo accounts, sample-file downloads and the reset command. |
| `JK_DB` | `storage/jagakerja.db` | Database file. |
| `JK_UPLOADS` | `storage/uploads` | Only for documents uploaded by older versions. New uploads are stored inside the database. |
| `DATABASE_URL` | not set | A Postgres connection string (for example a free Neon database). When set, the whole database, including uploaded documents, is saved there every few seconds and restored on start-up. |
| `JK_SECURE_COOKIES` | off | Set to `1` when served over HTTPS. |

### Put it online (Render, free plan)

The repository contains `render.yaml`, so Render can set everything up:

1. Push this folder to a GitHub repository.
2. On render.com, sign up with GitHub, then choose **New → Blueprint**.
3. Pick the repository and click **Apply**.

After a few minutes the site is live at an address like `https://jagakerja-takaful.onrender.com`.

On the free plan:

- The site sleeps after about 15 minutes without visitors. The next visit takes about a minute to wake it.
- Render's free disk is wiped on every restart, so set `DATABASE_URL` (Render → the service → **Environment**) to a free Neon Postgres connection string. With it, accounts, claims and uploaded documents survive restarts.
- Without `DATABASE_URL`, every restart starts from empty demo data.
- The demo accounts (`@jagakerja.demo`) are recreated once a day so their dates stay current. Accounts people create with other emails are kept.
- Everyone with the link can use the demo sign-ins below, including staff. Visitors must only upload the fictional sample note.

## 2. Demo sign-ins

| Who | Email | Password | What they show |
|---|---|---|---|
| Siti (member) | `siti@jagakerja.demo` | `JagaDemo2026` | Covered, no claims yet. Use her for a new hospital claim. |
| Kumar (member) | `kumar@jagakerja.demo` | `JagaDemo2026` | The officer asked for more information. His next RM6 is due in 4 days. |
| Farah (member, BM) | `farah@jagakerja.demo` | `JagaDemo2026` | Declined claim, so she can request a review. She also has an open assistance request. |
| Mei Ling (member) | `meiling@jagakerja.demo` | `JagaDemo2026` | Benefit paid 10 months ago, so the 12-month limit applies. Her calendar shows a gap in cover. |
| Aminah (signed up only) | `new.parent@jagakerja.demo` | `JagaDemo2026` | Has an account but has not joined. Shows "finish joining". |
| Nurul Huda (claims officer) | `officer@jagakerja.demo` | `JagaStaff2026` | Staff workspace at `/staff/sign-in`. |
| Daniel Wong (support) | `support@jagakerja.demo` | `JagaStaff2026` | Support inbox and community assistance. |

Sample accounts exist only while `APP_ENV` is not `production`.

**Sample upload:** `sample-documents/sample-discharge-note.pdf` is a clearly fictional discharge note.

- It is also downloadable from a link on the claim page.
- `sample-documents/DATES-TO-ENTER.txt` lists the exact dates to type.
- `npm run demo:reset` remakes both so the dates always fit.

## 3. What is in it

**Public site**

- Home, Plan details, How to claim, Help (FAQ with search), Sign in.
- English and Bahasa Melayu on every page.

**Joining**

- The steps are: eligibility → account → parent → child → check and agree → first RM6 payment.
- The child's age is calculated from the birth date. 12 years 11 months qualifies; 13 does not.
- Every "no" answer explains why and links back to change it.

**Sandbox payments**

- Approve, fail or cancel.
- A retry never creates a second payment. Refreshing the return page never pays twice.
- Cover starts only after the server checks the payment with the (simulated) provider. Landing on a "success" page alone does not activate cover.

**Member dashboard**

It answers three questions: *Am I covered today?*, *When is my next RM6 due?* and *What is happening with my claim?*

**My child is in hospital**

- A gentle first step: cover check, night counting and what to ask the ward for.
- Then the claim form, with:
  - autosave and a visible save state;
  - a live readiness checklist;
  - camera or file upload with preview, rotate and resize.
- The member then checks the claim and submits it.

**Claim states**

- The states are draft, submitted, under review, more information needed, approved, declined, review requested and paid.
- Each claim has a vertical timeline. New events are highlighted once.

**Protection calendar**

Shows the months covered, gaps and the 12-month benefit window.

**Other member pages**

- Notifications in the app: the bell and list. No email, SMS or push is sent or claimed.
- Contributions list with simulated receipts (PDF).
- Sample certificate (PDF, marked SAMPLE).
- "Where my RM6 goes", the RM5.10 / RM0.90 strip with the tabarruʿ/wakalah explanation.

**Help**

- Questions and messages (support tickets).
- Request for community assistance.
- Booking a time with a helper; a double booking is blocked.

**Comfort settings**

- "Help me understand" (easy-read wording plus read-aloud using the device's own voice).
- Low-data mode (hides illustrations).
- Reduced motion is respected.

**Staff workspace**

- Claims queue with filters.
- Claim detail with the evidence.
- Start review, approve, decline, ask for more information.
- Record simulated payout. A failure can be retried; a claim is never paid twice.
- Private notes and an audit trail.
- Finance totals split into tabarruʿ and wakalah.
- Support inbox, community assistance and helper time slots.
- Members can never open staff pages (403).

## 4. How it is built

- **Server:** Node.js + Express 5, written in TypeScript. Node runs the `.ts` files directly; `tsc` is used only to type-check.
- **Pages:** rendered on the server as plain HTML with escaping by default, so everything works without JavaScript. `public/js/app.js` adds autosave, upload preview, live FAQ search, read-aloud and small touches on top.
- **Data:** SQLite through Node's built-in `node:sqlite`.
  - Money is stored in sen (integers).
  - Duplicate payments, payouts, benefits and bookings are blocked by unique database constraints, not just by the page.
  - Staff actions must name the status they expect, so two officers pressing "Approve" at once only approves once.
- **Security:**
  - Sessions are random tokens stored hashed.
  - Every form has a CSRF token and passwords are hashed with scrypt.
  - The Content Security Policy blocks inline scripts.
  - Uploads are checked by their real content (JPEG, PNG or PDF only, 8 MB maximum).
  - Uploads are stored inside the database (never in the public folder) and served only to their owner and staff, with `no-store`.
  - There is no offline cache (no service worker), so medical files and identity details are never cached for offline use.
- **Font:** Source Sans 3, self-hosted from `public/fonts`.
- **Illustrations:** original SVGs drawn for this project.

```
src/
  server.ts, app.ts         start-up, sessions, security headers, sign-in
  plan.ts, dates.ts         the plan rules (age, split, renewal, nights, 12-month limit) and Malaysia dates
  services/                 payments (sandbox), coverage, claims, files, notifications, support, appointments, finance, PDFs
  routes/                   enrol, member, claims, help, staff
  views/                    layout, shared UI pieces, public pages
  i18n.ts                   every English and Bahasa Melayu text
  seed.ts                   demo accounts, claims and the sample discharge notes
public/                     CSS, JavaScript, fonts, illustrations
tests/                      plan.test.ts (rules) and flows.test.ts (full journeys)
sample-documents/           fictional discharge notes and DATES-TO-ENTER.txt
screenshots/                five reference screenshots
```

## 5. Assumptions

These are decisions made where the brief left room. Each is applied the same way everywhere.

1. **Dates are Malaysia dates (UTC+8).** Ages, cover days and hospital nights use the calendar date in Malaysia, not the server's time zone.
2. **Nights** = discharge date minus admission date. Monday in, Wednesday out = 2 nights, which qualifies. Monday to Tuesday = 1 night, which does not.
3. **Child age** is the age on the joining date, calculated from the birth date. The child stays covered after turning 13 as long as RM6 is paid. Only joining has the age limit.
4. **Cover periods** run from the first payment date, month by month. A period starting on the 31st ends on the last day of shorter months.
   - Paying on time continues the same chain.
   - You can pay at most one month ahead.
   - **There is no grace period:** a missed month leaves a gap. Paying later starts a new chain from the payment date.
   - A hospital stay that *starts* in a gap cannot be claimed.
5. **The 12-month limit is rolling.** It is counted from the admission date of the last approved claim. The next stay can start on the same date one year later, but not the day before.
   - The check works both ways, so an older stay submitted late cannot get round it.
   - Only approved or paid claims count. A declined claim does not use up the benefit.
6. **B40 status is self-declared.**
   - The site asks "yes / no / not sure" and does not use or invent any income threshold.
   - "No" or "not sure" stops joining with a plain explanation.
   - "Not sure" points to a community helper who can talk it through.
7. **Self-employed** is also self-declared, by choosing a type of work. Nothing is verified against external systems.
8. **Government hospital** is selected by the member and checked by the officer against the document. There is no hospital list or hospital integration.
9. **The work-interruption declaration** is a short free-text answer plus a tick box. Officers read it; it is not scored automatically.
10. **One household = one parent or legal guardian + one named child.** A second child needs a second household (not built).
11. **Payments, payouts, receipts and certificates are simulated.**
    - The sandbox behaves like a payment provider: redirect, result, then the server checks the result itself.
    - Payouts are recorded by staff, with the result shown as simulated.
12. **Notifications are in-app only.** No email, SMS or push channel exists, so none is offered and no delivery status is shown. Reminders appear in the bell and on the dashboard.
13. **Read-aloud** uses the browser's built-in speech voices. If the device has none, the button explains this instead.
14. **No poster or brand assets were supplied.** The name, shield mark, colours and illustrations were made for this demo. No real insurer's logo, photo, slogan or contact details are used, and there are no phone numbers, branches or chat links.
15. `JK_FAKE_TODAY` (used only by tests) is ignored when `APP_ENV=production`.

## 6. Checks

- `npm test`: 33/33 passing.
  - Age limits, 29 February birthdays and month-end renewals.
  - Night counting and the rolling-limit edges.
  - Every payment result, with no duplicates.
  - Upload type and size checks.
  - Autosave CSRF.
  - Members blocked from other members' claims, files and receipts, and from staff pages.
  - Two officers approving and paying out at the same time.
  - The information-request and review-request loops.
  - Reminder de-duplication.
  - Every member page in both languages with no `undefined` or `NaN`.
- `npm run build`: type check and start-up check passing.
- Tested by hand in a browser at 360 px (phone) and 1280–1440 px (laptop): every journey in [DEMO.md](DEMO.md), plus keyboard use, autosave failure and recovery, and camera-size photo upload.
