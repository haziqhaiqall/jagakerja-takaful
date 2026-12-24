// Database migrations. Each runs once, in order, inside a transaction. Never edit an applied migration: add a new one.

export const MIGRATIONS: { version: string; sql: string }[] = [
  {
    version: '001_initial',
    sql: `
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('member','staff')),
  display_name TEXT NOT NULL,
  staff_title TEXT,
  lang TEXT NOT NULL DEFAULT 'en' CHECK (lang IN ('en','ms')),
  low_data INTEGER NOT NULL DEFAULT 0,
  easy_read INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                 -- sha256 of the cookie token
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  data TEXT NOT NULL DEFAULT '{}',
  csrf TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE enrolment_drafts (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE members (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  phone TEXT,
  state TEXT NOT NULL,
  work_type TEXT NOT NULL,
  relationship TEXT NOT NULL CHECK (relationship IN ('parent','guardian')),
  b40_declared INTEGER NOT NULL CHECK (b40_declared = 1),
  consent_at TEXT NOT NULL,
  enrolled_on TEXT NOT NULL,
  certificate_no TEXT UNIQUE,
  remind_upcoming INTEGER NOT NULL DEFAULT 1,
  remind_failed INTEGER NOT NULL DEFAULT 1,
  remind_coverage_end INTEGER NOT NULL DEFAULT 1,
  remind_claims INTEGER NOT NULL DEFAULT 1,
  remind_support INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE children (
  id INTEGER PRIMARY KEY,
  member_id INTEGER NOT NULL UNIQUE REFERENCES members(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  birth_date TEXT NOT NULL,
  age_at_enrolment INTEGER NOT NULL CHECK (age_at_enrolment BETWEEN 0 AND 12)
);

-- Provider-side records for the sandbox payment and payout service.
CREATE TABLE sandbox_transactions (
  id INTEGER PRIMARY KEY,
  provider_ref TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('collection','payout')),
  merchant_ref TEXT NOT NULL,
  amount_sen INTEGER NOT NULL CHECK (amount_sen > 0),
  status TEXT NOT NULL CHECK (status IN ('pending','succeeded','failed','cancelled')),
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE payment_intents (
  id INTEGER PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  amount_sen INTEGER NOT NULL CHECK (amount_sen > 0),
  status TEXT NOT NULL CHECK (status IN ('pending','succeeded','failed','cancelled')),
  provider TEXT NOT NULL,
  provider_ref TEXT UNIQUE,
  failure_reason TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE contributions (
  id INTEGER PRIMARY KEY,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  payment_intent_id INTEGER NOT NULL UNIQUE REFERENCES payment_intents(id) ON DELETE CASCADE,
  receipt_no TEXT NOT NULL UNIQUE,
  amount_sen INTEGER NOT NULL,
  tabarru_sen INTEGER NOT NULL,
  wakalah_sen INTEGER NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  chain_start TEXT NOT NULL,
  period_index INTEGER NOT NULL,
  paid_at TEXT NOT NULL,
  CHECK (tabarru_sen + wakalah_sen = amount_sen),
  UNIQUE (member_id, period_start)
);

CREATE TABLE fund_ledger (
  id INTEGER PRIMARY KEY,
  account TEXT NOT NULL CHECK (account IN ('tabarru_fund','operator_wakalah')),
  direction TEXT NOT NULL CHECK (direction IN ('credit','debit')),
  amount_sen INTEGER NOT NULL CHECK (amount_sen > 0),
  contribution_id INTEGER REFERENCES contributions(id) ON DELETE CASCADE,
  payout_id INTEGER REFERENCES payouts(id) ON DELETE CASCADE,
  memo TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (account, contribution_id),
  UNIQUE (account, payout_id)
);

CREATE TABLE files (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  storage_name TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE claims (
  id INTEGER PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  child_id INTEGER REFERENCES children(id),
  status TEXT NOT NULL CHECK (status IN ('draft','submitted','under_review','info_requested','approved','declined','paid','review_requested')),
  hospital_name TEXT,
  hospital_type TEXT CHECK (hospital_type IN ('government','private')),
  admission_date TEXT,
  discharge_date TEXT,
  admission_kind TEXT CHECK (admission_kind IN ('emergency','planned')),
  circumstances TEXT,
  work_impact TEXT,
  declaration_accepted_at TEXT,
  draft_version INTEGER NOT NULL DEFAULT 0,
  decline_reason TEXT,
  decline_message TEXT,
  submitted_at TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX claims_member ON claims(member_id);
CREATE INDEX claims_status ON claims(status);

CREATE TABLE claim_documents (
  id INTEGER PRIMARY KEY,
  claim_id INTEGER NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  upload_key TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('initial','info_response','review')),
  removed_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (claim_id, upload_key)
);

CREATE TABLE claim_events (
  id INTEGER PRIMARY KEY,
  claim_id INTEGER NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('member','staff','system')),
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_name TEXT,
  action TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  public_message TEXT,
  private_note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX claim_events_claim ON claim_events(claim_id);

CREATE TABLE benefits (
  id INTEGER PRIMARY KEY,
  claim_id INTEGER NOT NULL UNIQUE REFERENCES claims(id) ON DELETE CASCADE,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  admission_date TEXT NOT NULL,
  amount_sen INTEGER NOT NULL,
  approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_at TEXT NOT NULL
);

CREATE TABLE payouts (
  id INTEGER PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  claim_id INTEGER NOT NULL UNIQUE REFERENCES claims(id) ON DELETE CASCADE,
  benefit_id INTEGER NOT NULL UNIQUE REFERENCES benefits(id) ON DELETE CASCADE,
  amount_sen INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','succeeded','failed')),
  provider_ref TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE claim_reviews (
  id INTEGER PRIMARY KEY,
  claim_id INTEGER NOT NULL UNIQUE REFERENCES claims(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  original_decline_reason TEXT,
  original_decline_message TEXT,
  status TEXT NOT NULL CHECK (status IN ('open','upheld','overturned')),
  outcome_explanation TEXT,
  decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE TABLE tickets (
  id INTEGER PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('general','contribution','claim','account','assist_enrolment','assist_claim')),
  is_assistance INTEGER NOT NULL DEFAULT 0,
  subject TEXT NOT NULL,
  contact_preference TEXT,
  contact_phone TEXT,
  preferred_lang TEXT,
  status TEXT NOT NULL CHECK (status IN ('open','answered','closed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE ticket_messages (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author_type TEXT NOT NULL CHECK (author_type IN ('member','staff')),
  author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  params TEXT NOT NULL DEFAULT '{}',
  link TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX notifications_user ON notifications(user_id);

CREATE TABLE helper_slots (
  id INTEGER PRIMARY KEY,
  starts_at TEXT NOT NULL,
  duration_min INTEGER NOT NULL,
  helper_name TEXT NOT NULL,
  languages TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  cancelled_at TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE appointments (
  id INTEGER PRIMARY KEY,
  slot_id INTEGER NOT NULL REFERENCES helper_slots(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic TEXT NOT NULL CHECK (topic IN ('enrolment','claim','contribution','other')),
  contact_phone TEXT,
  note TEXT,
  status TEXT NOT NULL CHECK (status IN ('booked','cancelled')),
  created_at TEXT NOT NULL,
  cancelled_at TEXT,
  cancelled_by TEXT
);
CREATE UNIQUE INDEX appointments_one_per_slot ON appointments(slot_id) WHERE status = 'booked';

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);
`,
  },
  {
    // Uploaded documents are kept inside the database so that one saved copy of the database holds everything.
    version: '002_file_blobs_and_meta',
    sql: `
CREATE TABLE file_blobs (
  file_id INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
  data BLOB NOT NULL
);
CREATE TABLE app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`,
  },
  {
    // Member | Operator views and private practice workspaces (one SQLite file of fictional records each).
    version: '003_views_and_workspaces',
    sql: `
ALTER TABLE users ADD COLUMN start_view TEXT NOT NULL DEFAULT 'member' CHECK (start_view IN ('member','operator'));
ALTER TABLE users ADD COLUMN last_view TEXT CHECK (last_view IN ('member','operator','demo'));
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  owner_user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  guest_hash TEXT UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  last_used_at TEXT NOT NULL,
  CHECK ((owner_user_id IS NULL) <> (guest_hash IS NULL))
);
`,
  },
  {
    version: '004_qard',
    sql: `
CREATE TABLE qard (
  id INTEGER PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  amount_sen INTEGER NOT NULL CHECK (amount_sen > 0),
  purpose TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('requested','approved','declined','disbursed')),
  requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  requested_at TEXT NOT NULL,
  decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at TEXT,
  decision_note TEXT,
  disbursed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  disbursed_at TEXT
);
CREATE TABLE qard_repayments (
  id INTEGER PRIMARY KEY,
  qard_id INTEGER NOT NULL REFERENCES qard(id) ON DELETE CASCADE,
  amount_sen INTEGER NOT NULL CHECK (amount_sen > 0),
  repaid_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  repaid_at TEXT NOT NULL
);
`,
  },
  {
    version: '005_password_resets',
    sql: `
CREATE TABLE password_resets (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE TABLE mail_preview (
  id INTEGER PRIMARY KEY,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`,
  },
  {
    version: '006_escalation_and_assignment',
    sql: `
ALTER TABLE claims ADD COLUMN escalated_at TEXT;
ALTER TABLE claims ADD COLUMN escalated_by INTEGER REFERENCES users(id);
ALTER TABLE claims ADD COLUMN escalation_note TEXT;
ALTER TABLE tickets ADD COLUMN assigned_to INTEGER REFERENCES users(id);
`,
  },
];
