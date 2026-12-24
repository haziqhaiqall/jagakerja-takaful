# Presenting JagaKerja Takaful

## Before you start (2 minutes)

1. In the `jagakerja` folder, run `npm run demo:reset` and then `npm start`. The reset puts every demo account back to its starting state and moves the dates to today.
2. Open **http://localhost:3000**. To use a phone on the same Wi-Fi, use the second address the window prints.
3. **Use two separate browser windows that do not share sign-ins:**
   - **Window A (member):** your normal browser.
   - **Window B (staff):** a private / incognito window, or a different browser.

   Two tabs in the same window share one sign-in, so signing in as staff in one tab signs the member out in the other.

**Passwords**

- Members: `JagaDemo2026`
- Staff: `JagaStaff2026`

**Sample document:** `sample-documents/sample-discharge-note.pdf`.

- It is fictional and marked "SAMPLE ONLY".
- You can also download it from the link on the claim page, under the upload box.
- Never upload real identity documents, bank details or medical records.

---

## The 3-minute route (two windows)

| Time | Window | Do this | Say this |
|---|---|---|---|
| 0:00 | A | Home page. Point at the headline and the yellow shield. Click **See what is covered** and scroll to the RM5.10 / RM0.90 strip. | "RM6 a month. RM5.10 goes to a shared fund, 90 sen runs the plan." |
| 0:30 | A | **Sign in** as `siti@jagakerja.demo`. | The dashboard answers: covered today? next RM6 due? my claim? |
| 0:45 | A | Click the yellow **My child is in hospital** box.<br>Admission date: **6 days ago**. Discharge date: **3 days ago** (exact dates are in `DATES-TO-ENTER.txt`).<br>Click **Save and start my claim**. | "3 nights, so it meets the 2-night rule." |
| 1:05 | A | Fill in:<br>• Hospital name: **Hospital Seri Mutiara**<br>• Type: **Government hospital**<br>• **Unplanned**<br>• One line on what happened and one line on work missed.<br>Watch the "Saved" indicator and the checklist update. | "It saves as you type, in case the signal drops in the ward." |
| 1:25 | A | **Choose a file** (or **Take a photo** on a phone) → pick `sample-discharge-note.pdf` → **Upload this file**.<br>Tick the declaration → **Check my claim** → **Submit claim**. | Point at the reference number and "what happens next". |
| 1:45 | B | Go to `/staff/sign-in` and sign in as `officer@jagakerja.demo`.<br>Open the newest claim in the queue → **Start review**. Show the document and the nights check. | "Members can never open these pages." |
| 2:15 | B | Tick the four assessment checks → **Approve claim**.<br>Then, with **Payout succeeds** selected, click **Record simulated payout of RM250**. | "Paid only after the provider confirms. No real money moves." |
| 2:35 | A | Refresh **Claims** → open the claim. | The timeline highlights the new steps: Under review → Approved → Paid. |
| 2:50 | A | Optional: **BM** in the header switches everything to Bahasa Melayu. | |

### Shortest click route: "My child is in hospital"

1. Sign in as Siti.
2. Readiness checklist:
   1. Click **My child is in hospital**.
   2. Enter the dates.
   3. Click **Save and start my claim**.
   4. Fill in the fields until the checklist shows *Everything needed is here*.
3. Document upload: upload the sample PDF, tick the declaration, then **Check my claim** → **Submit claim**.
4. Staff review (window B, officer):
   1. Open the claim.
   2. **Start review** → tick the four checks → **Approve claim** → **Record simulated payout**.
5. Claim timeline (window A): **Claims** → the claim → *Paid* is highlighted.

---

## Other things you can show

**Joining from scratch (about 2 minutes)**

1. Click **Check my eligibility** and answer *yes* to everything.
2. Child's birth date: 12 years 11 months ago is accepted; 13 years ago is refused, with a reason and a "Change" link.
3. Create an account with an address ending in `@jagakerja.demo` (for example `aisyah@jagakerja.demo`), so `npm run demo:reset` cleans it up afterwards.
4. Fill in the parent and child details → **Agree and continue to payment** → **Continue to payment (RM6.00)**.
5. On the sandbox page:
   1. Try **Simulate a failed payment** first.
   2. Then retry and **Approve payment**.
6. The certificate number and sample certificate appear.

Point out that refreshing the page never pays twice.

**Information-request loop (Kumar)**

1. Sign in as `kumar@jagakerja.demo` and open claim **JK-CL-KUMAR1**. The officer's message asks for a clearer discharge note.
2. Upload `sample-discharge-note-kavin-full.pdf`. It is also linked under the upload box.
3. Write a short reply, then click **Send reply**.
4. In window B, the claim is back in the queue as *Submitted*.

**Review request (Farah, Bahasa Melayu)**

1. Sign in as `farah@jagakerja.demo`. Her pages are in BM.
2. Open **JK-CL-FARAH1** (declined).
3. Explain why, optionally add a document, then click **Mohon semakan semula** (Request review).
4. The officer must **Start review** before approving or declining again.

**The 12-month limit (Mei Ling)**

- Sign in as `meiling@jagakerja.demo`.
- The **Protection calendar** shows when her next benefit becomes available and a month with no cover.

**Help**

- **Help** → search the questions (try "nights").
- Send a message.
- Book a time with a helper.
- In window B, sign in as `support@jagakerja.demo` to reply. The member sees the reply under **Help**.

**Comfort settings**

- **Help me understand** (top of each page): simpler wording plus a **Read aloud** button.
- **Low-data mode** (footer): hides illustrations.

**Finance**

- Staff → **Finance**: every RM6 is split into RM5.10 tabarruʿ and RM0.90 wakalah, alongside the simulated payouts.

---

## If something goes wrong

| Problem | Fix |
|---|---|
| Dates in `DATES-TO-ENTER.txt` are old, or claims already exist | Stop the app (Ctrl+C), run `npm run demo:reset`, then `npm start` again. |
| Staff sign-in signed the member out | Use a private window or another browser for staff (see "Before you start"). |
| Phone cannot open the site | The phone must be on the same Wi-Fi. Use the second address printed by `npm start`. Windows may ask to allow Node.js through the firewall. |
| "Not saved: we could not reach the server" | The app is not running or the connection dropped. Your typing stays on the page; press **Try again** once it is back. |
