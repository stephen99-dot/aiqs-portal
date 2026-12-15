const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

// Use persistent disk if available, otherwise fall back to local. AIQS_DATA_DIR
// overrides both — the test suite points it at a temporary folder so a run
// never touches a real database.
const DATA_DIR = process.env.AIQS_DATA_DIR || (fs.existsSync('/data') ? '/data' : path.join(__dirname, '..', 'data'));
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'aiqs.db');

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    full_name TEXT NOT NULL,
    company TEXT,
    phone TEXT,
    role TEXT DEFAULT 'client',
    plan TEXT DEFAULT 'starter',
    monthly_quota INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    project_type TEXT NOT NULL,
    description TEXT,
    location TEXT,
    status TEXT DEFAULT 'submitted',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    original_name TEXT NOT NULL,
    file_type TEXT,
    file_size INTEGER,
    upload_type TEXT DEFAULT 'drawing',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (project_id) REFERENCES projects(id)
  );

  CREATE TABLE IF NOT EXISTS magic_links (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    project_id TEXT,
    expires_at DATETIME NOT NULL,
    used INTEGER DEFAULT 0,
    used_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS project_data (
    project_id TEXT NOT NULL,
    data_type TEXT NOT NULL,
    data TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (project_id, data_type),
    FOREIGN KEY (project_id) REFERENCES projects(id)
  );

  CREATE TABLE IF NOT EXISTS usage_log (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT,
    model_used TEXT,
    tokens_in INTEGER DEFAULT 0,
    tokens_out INTEGER DEFAULT 0,
    cost_estimate REAL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS chat_projects (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    total_value REAL,
    currency TEXT DEFAULT 'GBP',
    boq_filename TEXT,
    findings_filename TEXT,
    summary TEXT,
    item_count INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id);
  CREATE INDEX IF NOT EXISTS idx_files_project ON files(project_id);
  CREATE INDEX IF NOT EXISTS idx_magic_links_token ON magic_links(token);
  CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_log(user_id);
  CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_log(created_at);
  CREATE INDEX IF NOT EXISTS idx_chat_projects_user ON chat_projects(user_id);

  CREATE TABLE IF NOT EXISTS client_rate_library (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    category TEXT NOT NULL,
    item_key TEXT NOT NULL,
    display_name TEXT,
    value REAL,
    unit TEXT,
    confidence REAL DEFAULT 0.75,
    original_value REAL,
    client_note TEXT,
    times_applied INTEGER DEFAULT 0,
    times_confirmed INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS rate_corrections_log (
    id TEXT PRIMARY KEY,
    rate_id TEXT,
    user_id TEXT NOT NULL,
    old_value REAL,
    new_value REAL,
    correction_source TEXT,
    raw_message TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS client_insights (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    category TEXT NOT NULL,
    insight TEXT NOT NULL,
    source_project TEXT,
    times_reinforced INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE INDEX IF NOT EXISTS idx_rate_library_user ON client_rate_library(user_id);
  CREATE INDEX IF NOT EXISTS idx_rate_library_active ON client_rate_library(user_id, is_active);
  CREATE INDEX IF NOT EXISTS idx_rate_corrections_user ON rate_corrections_log(user_id);
  CREATE INDEX IF NOT EXISTS idx_insights_user ON client_insights(user_id);
  CREATE INDEX IF NOT EXISTS idx_insights_category ON client_insights(category);

  CREATE TABLE IF NOT EXISTS variations (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    vo_number TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    additions REAL DEFAULT 0,
    omissions REAL DEFAULT 0,
    net_change REAL DEFAULT 0,
    currency TEXT DEFAULT 'GBP',
    status TEXT DEFAULT 'draft',
    approved_at DATETIME,
    rejected_at DATETIME,
    rejection_reason TEXT,
    original_boq_filename TEXT,
    revised_boq_filename TEXT,
    vo_doc_filename TEXT,
    raw_analysis TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (project_id) REFERENCES projects(id),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE INDEX IF NOT EXISTS idx_variations_project ON variations(project_id);
  CREATE INDEX IF NOT EXISTS idx_variations_user ON variations(user_id);

  CREATE TABLE IF NOT EXISTS user_messages (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    message TEXT NOT NULL,
    dismissed INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE INDEX IF NOT EXISTS idx_user_messages_user ON user_messages(user_id);

  -- Free-form system memories: seeded from onboarding, captured from chats, edited by user.
  -- Distinct from client_insights (regex-extracted). Each memory can carry an embedding
  -- for semantic retrieval.
  CREATE TABLE IF NOT EXISTS user_memories (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    content TEXT NOT NULL,
    category TEXT,
    source TEXT DEFAULT 'chat',
    confidence REAL DEFAULT 0.8,
    embedding BLOB,
    embedding_model TEXT,
    is_active INTEGER DEFAULT 1,
    use_count INTEGER DEFAULT 0,
    last_used_at DATETIME,
    source_session_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE INDEX IF NOT EXISTS idx_user_memories_user ON user_memories(user_id, is_active);
  CREATE INDEX IF NOT EXISTS idx_user_memories_category ON user_memories(user_id, category);

  -- FTS5 fallback index for keyword retrieval when embeddings aren't available
  CREATE VIRTUAL TABLE IF NOT EXISTS user_memories_fts USING fts5(
    content, category, user_id UNINDEXED, memory_id UNINDEXED,
    tokenize = 'porter unicode61'
  );

  -- Per-project intake answers captured when files are uploaded (scope, floor area, etc.)
  -- Injected into the system prompt for that session so the BOQ output is grounded.
  CREATE TABLE IF NOT EXISTS project_intake (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    session_id TEXT,
    scope TEXT,
    floor_area_m2 REAL,
    project_type TEXT,
    location TEXT,
    spec_level TEXT,
    budget_range TEXT,
    timeline TEXT,
    notes TEXT,
    extra_json TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE INDEX IF NOT EXISTS idx_project_intake_user ON project_intake(user_id);
  CREATE INDEX IF NOT EXISTS idx_project_intake_session ON project_intake(session_id);

  -- Drawings submitted via the in-portal "Submit Drawings" form (tied to a portal
  -- user, one BOQ credit each) and, since December 2026, the public
  -- theaiqs.co.uk form (enquiryRoutes.js: the '__website_enquiries__' system
  -- user, sender details in contact_*). pipedream_status now records the
  -- office email: pending / ok / emailed: … / failed: … (enquiryMail.js).
  CREATE TABLE IF NOT EXISTS drawing_submissions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    submission_id TEXT UNIQUE NOT NULL,
    project_type TEXT,
    site_address TEXT,
    message TEXT,
    file_count INTEGER DEFAULT 0,
    file_names TEXT,
    pipedream_status TEXT,
    credits_remaining_after INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE INDEX IF NOT EXISTS idx_drawing_submissions_user ON drawing_submissions(user_id);
  CREATE INDEX IF NOT EXISTS idx_drawing_submissions_created ON drawing_submissions(created_at);

  -- Files the QS sends back into the customer's portal: priced BOQs,
  -- marked-up drawings, findings reports, supplier quotes, etc.
  -- Versioned per (project_id, kind) so revisions are kept, not overwritten.
  CREATE TABLE IF NOT EXISTS project_deliverables (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    submission_id TEXT,
    kind TEXT NOT NULL,
    filename TEXT NOT NULL,
    original_name TEXT NOT NULL,
    file_size INTEGER,
    mime_type TEXT,
    version INTEGER DEFAULT 1,
    notes TEXT,
    uploaded_by TEXT,
    is_latest INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (project_id) REFERENCES projects(id)
  );

  CREATE INDEX IF NOT EXISTS idx_deliverables_project ON project_deliverables(project_id);
  CREATE INDEX IF NOT EXISTS idx_deliverables_latest ON project_deliverables(project_id, is_latest);

  -- Per-customer branding applied to every generated Client Copy / Findings
  -- doc, plus the on-screen preview. Logo is stored on disk and referenced
  -- by filename. Template values must match the keys in PORTAL_SPEC.md
  -- ("modern" | "professional" | "heritage" | "minimalist").
  -- Estimator add-on: lightweight quote generator (separate from the BOQ pipeline).
  -- Builder describes a job, gets a sectioned itemised quote, edits, exports PDF/XLSX.
  -- Gated behind users.has_estimator (added in the migrations array below).
  CREATE TABLE IF NOT EXISTS quotes (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    client_name TEXT,
    project_name TEXT,
    project_type TEXT,
    currency TEXT DEFAULT 'GBP',
    input_text TEXT,
    net_total REAL DEFAULT 0,
    ohp_pct REAL DEFAULT 0,
    ohp_amount REAL DEFAULT 0,
    contingency_pct REAL DEFAULT 0,
    contingency_amount REAL DEFAULT 0,
    vat_pct REAL DEFAULT 0,
    vat_amount REAL DEFAULT 0,
    grand_total REAL DEFAULT 0,
    target_margin_pct REAL DEFAULT 0,
    margin_pct REAL DEFAULT 0,
    status TEXT DEFAULT 'draft',
    notes TEXT,
    quote_number TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS quote_lines (
    id TEXT PRIMARY KEY,
    quote_id TEXT NOT NULL,
    section TEXT,
    item TEXT,
    description TEXT,
    unit TEXT,
    qty REAL DEFAULT 0,
    rate REAL DEFAULT 0,
    labour REAL DEFAULT 0,
    materials REAL DEFAULT 0,
    line_total REAL DEFAULT 0,
    est_rate INTEGER DEFAULT 0,
    sort_order INTEGER DEFAULT 0,
    FOREIGN KEY (quote_id) REFERENCES quotes(id)
  );

  CREATE INDEX IF NOT EXISTS idx_quotes_user ON quotes(user_id);
  CREATE INDEX IF NOT EXISTS idx_quotes_status ON quotes(user_id, status);
  CREATE INDEX IF NOT EXISTS idx_quote_lines_quote ON quote_lines(quote_id);

  -- Portal-wide settings an admin changes live, without a redeploy: who MAX is
  -- switched on for, the small-job pricing thresholds, the daily MAX allowance.
  -- One row per key; the code reading a key supplies its own default.
  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT,
    updated_by TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  -- Room surveys ("Scan a room"). A survey is one property visit; it holds the
  -- rooms walked, each with its photos, dimensions, openings, features,
  -- finishes, condition and the quantities derived from them. Everything is
  -- scoped to the builder (user_id on every row). See roomSurveyRoutes.js.
  CREATE TABLE IF NOT EXISTS room_surveys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    address TEXT,
    customer_name TEXT,
    customer_email TEXT,
    project_id TEXT,                       -- a drawings job, when the survey supports one
    notes TEXT,
    brief TEXT,                            -- what needs done, in the builder's words
    visualise INTEGER DEFAULT 0,           -- 1: show the customer the finished rooms (the Visualiser)
    estimate_id TEXT,                      -- quotes.id once the whole job is priced by MAX
    status TEXT DEFAULT 'open',            -- open | complete | archived
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );
  CREATE INDEX IF NOT EXISTS idx_room_surveys_user ON room_surveys(user_id, updated_at DESC);

  CREATE TABLE IF NOT EXISTS survey_rooms (
    id TEXT PRIMARY KEY,
    survey_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    room_type TEXT,
    floor_level TEXT,                      -- Ground, First, Basement, Loft…
    shape TEXT DEFAULT 'rectangular',      -- rectangular | l_shape | custom
    length_m REAL, width_m REAL, height_m REAL,
    notch_length_m REAL, notch_width_m REAL,   -- the corner cut out of an L-shaped room
    floor_area_override_m2 REAL,           -- custom shapes / LiDAR: the measured floor area
    dims_source TEXT DEFAULT 'unknown',    -- measured | stated | estimated | unknown
    walls TEXT,                            -- JSON [{ id, label, length_m, height_m }]
    openings TEXT,                         -- JSON [{ id, kind, width_m, height_m, count, wall, notes, source }]
    features TEXT,                         -- JSON [{ id, item, count, notes, source }]
    finishes TEXT,                         -- JSON { floor, walls, ceiling, woodwork: { type, condition }, source }
    hazards TEXT,                          -- JSON [string]
    condition_notes TEXT,
    work_wanted TEXT,
    assumptions TEXT,                      -- JSON [string]
    confidence TEXT,                       -- high | medium | low
    ai_summary TEXT,
    quantities TEXT,                       -- JSON, recomputed on every save (surveyGeometry.js)
    capture TEXT,                          -- raw RoomPlan JSON for a LiDAR-measured room
    notes TEXT,                            -- JSON [{ id, text, at, source }]
    estimate_id TEXT,                      -- quotes.id once priced
    status TEXT DEFAULT 'draft',           -- draft | surveyed | priced
    sort_order INTEGER DEFAULT 0,
    analysed_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (survey_id) REFERENCES room_surveys(id)
  );
  CREATE INDEX IF NOT EXISTS idx_survey_rooms_survey ON survey_rooms(survey_id, sort_order);
  CREATE INDEX IF NOT EXISTS idx_survey_rooms_user ON survey_rooms(user_id);

  CREATE TABLE IF NOT EXISTS survey_photos (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    survey_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    thumb_filename TEXT,
    mime TEXT,
    file_size INTEGER,
    width INTEGER, height INTEGER,
    kind TEXT DEFAULT 'general',           -- corner | wall | floor | ceiling | detail | general
    caption TEXT,
    ai_notes TEXT,                         -- what the AI saw in this photo
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (room_id) REFERENCES survey_rooms(id)
  );
  CREATE INDEX IF NOT EXISTS idx_survey_photos_room ON survey_photos(room_id, sort_order);

  -- Wave 2: Finance Hub. A light "job" the estimator owns end-to-end. Kept
  -- separate from the BOQ-pipeline projects table so the two systems don't
  -- couple. Jobs are the umbrella for budgets, cost actuals and (later)
  -- variations + invoices.
  CREATE TABLE IF NOT EXISTS estimator_jobs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    client_name TEXT,
    project_type TEXT,
    location TEXT,
    status TEXT DEFAULT 'planned',
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );
  CREATE INDEX IF NOT EXISTS idx_estimator_jobs_user ON estimator_jobs(user_id);
  CREATE INDEX IF NOT EXISTS idx_estimator_jobs_status ON estimator_jobs(user_id, status);

  -- Client records for the estimator. Quotes/invoices/jobs keep their
  -- client_name string columns for display, but also carry a client_id so
  -- everything about one customer rolls up on the Clients page. Records are
  -- find-or-created automatically whenever a job/quote/invoice names a client.
  CREATE TABLE IF NOT EXISTS estimator_clients (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    address TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );
  CREATE INDEX IF NOT EXISTS idx_estimator_clients_user ON estimator_clients(user_id);

  -- Monthly overheads snapshot. One row per user per YYYY-MM.
  CREATE TABLE IF NOT EXISTS overheads (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    month TEXT NOT NULL,
    line_items TEXT,
    total REAL DEFAULT 0,
    working_days REAL DEFAULT 20,
    working_hours_per_day REAL DEFAULT 8,
    break_even_day REAL DEFAULT 0,
    break_even_hour REAL DEFAULT 0,
    target_margin_pct REAL,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, month),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );
  CREATE INDEX IF NOT EXISTS idx_overheads_user ON overheads(user_id, month);

  -- Planned budget for a job (one row per job).
  CREATE TABLE IF NOT EXISTS job_budgets (
    job_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    planned_labour REAL DEFAULT 0,
    planned_materials REAL DEFAULT 0,
    planned_overheads REAL DEFAULT 0,
    planned_other REAL DEFAULT 0,
    planned_margin_pct REAL DEFAULT 0,
    planned_revenue REAL DEFAULT 0,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (job_id) REFERENCES estimator_jobs(id),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  -- Actual costs recorded against a job, line by line.
  CREATE TABLE IF NOT EXISTS job_costs (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    description TEXT,
    qty REAL DEFAULT 0,
    unit TEXT,
    unit_cost REAL DEFAULT 0,
    total REAL DEFAULT 0,
    vendor TEXT,
    occurred_on DATE,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (job_id) REFERENCES estimator_jobs(id),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );
  CREATE INDEX IF NOT EXISTS idx_job_costs_job ON job_costs(job_id);
  CREATE INDEX IF NOT EXISTS idx_job_costs_user_kind ON job_costs(user_id, kind);

  -- Wave 4: Variations / Change Orders. A priced change against an
  -- estimator_job, optionally sent to the client for e-approval via a random
  -- token. Once approved, locked=1 and the row becomes the audit record.
  -- Named with the estimator_ prefix to avoid colliding with the BOQ-pipeline
  -- variations table which has a different schema and is owned by the
  -- existing /variations route in routes.js.
  CREATE TABLE IF NOT EXISTS estimator_variations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    job_id TEXT NOT NULL,
    vo_number TEXT,
    title TEXT,
    reason TEXT,
    notes TEXT,
    currency TEXT DEFAULT 'GBP',
    net_total REAL DEFAULT 0,
    ohp_pct REAL DEFAULT 0,
    ohp_amount REAL DEFAULT 0,
    vat_pct REAL DEFAULT 0,
    vat_amount REAL DEFAULT 0,
    grand_total REAL DEFAULT 0,
    status TEXT DEFAULT 'draft',
    locked INTEGER DEFAULT 0,
    approval_token TEXT UNIQUE,
    sent_at DATETIME,
    approval_name TEXT,
    approval_email TEXT,
    approval_signature TEXT,
    approval_ip TEXT,
    approval_user_agent TEXT,
    approval_at DATETIME,
    decline_reason TEXT,
    decline_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (job_id) REFERENCES estimator_jobs(id)
  );
  CREATE INDEX IF NOT EXISTS idx_estimator_variations_user ON estimator_variations(user_id);
  CREATE INDEX IF NOT EXISTS idx_estimator_variations_job ON estimator_variations(job_id);
  CREATE INDEX IF NOT EXISTS idx_estimator_variations_token ON estimator_variations(approval_token);
  CREATE INDEX IF NOT EXISTS idx_estimator_variations_status ON estimator_variations(user_id, status);

  CREATE TABLE IF NOT EXISTS estimator_variation_lines (
    id TEXT PRIMARY KEY,
    variation_id TEXT NOT NULL,
    section TEXT,
    item TEXT,
    description TEXT,
    unit TEXT,
    qty REAL DEFAULT 0,
    rate REAL DEFAULT 0,
    labour REAL DEFAULT 0,
    materials REAL DEFAULT 0,
    line_total REAL DEFAULT 0,
    est_rate INTEGER DEFAULT 0,
    sort_order INTEGER DEFAULT 0,
    FOREIGN KEY (variation_id) REFERENCES estimator_variations(id)
  );
  CREATE INDEX IF NOT EXISTS idx_estimator_variation_lines_variation ON estimator_variation_lines(variation_id);

  -- Wave 3: Invoices & Payments. Always per-user; optionally linked to a job
  -- (recommended) and/or seeded from a quote. Paid invoices are immutable.
  CREATE TABLE IF NOT EXISTS invoices (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    job_id TEXT,
    quote_id TEXT,
    invoice_number TEXT,
    client_name TEXT,
    client_email TEXT,
    client_address TEXT,
    currency TEXT DEFAULT 'GBP',
    issue_date DATE,
    due_date DATE,
    payment_terms_days INTEGER DEFAULT 30,
    notes TEXT,
    net_total REAL DEFAULT 0,
    discount_amount REAL DEFAULT 0,
    vat_pct REAL DEFAULT 0,
    vat_amount REAL DEFAULT 0,
    grand_total REAL DEFAULT 0,
    status TEXT DEFAULT 'draft',
    paid_at DATETIME,
    paid_amount REAL DEFAULT 0,
    stripe_payment_link TEXT,
    stripe_payment_intent_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (job_id) REFERENCES estimator_jobs(id),
    FOREIGN KEY (quote_id) REFERENCES quotes(id)
  );
  CREATE INDEX IF NOT EXISTS idx_invoices_user ON invoices(user_id);
  CREATE INDEX IF NOT EXISTS idx_invoices_job ON invoices(job_id);
  CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(user_id, status);

  CREATE TABLE IF NOT EXISTS invoice_lines (
    id TEXT PRIMARY KEY,
    invoice_id TEXT NOT NULL,
    section TEXT,
    item TEXT,
    description TEXT,
    unit TEXT,
    qty REAL DEFAULT 0,
    rate REAL DEFAULT 0,
    line_total REAL DEFAULT 0,
    sort_order INTEGER DEFAULT 0,
    FOREIGN KEY (invoice_id) REFERENCES invoices(id)
  );
  CREATE INDEX IF NOT EXISTS idx_invoice_lines_invoice ON invoice_lines(invoice_id);

  CREATE TABLE IF NOT EXISTS payment_schedules (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    job_id TEXT NOT NULL,
    stage_label TEXT,
    amount REAL DEFAULT 0,
    percent_of_contract REAL,
    due_date DATE,
    due_trigger TEXT,
    status TEXT DEFAULT 'unpaid',
    invoice_id TEXT,
    paid_at DATETIME,
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (job_id) REFERENCES estimator_jobs(id),
    FOREIGN KEY (invoice_id) REFERENCES invoices(id)
  );
  CREATE INDEX IF NOT EXISTS idx_payment_schedules_job ON payment_schedules(job_id);
  CREATE INDEX IF NOT EXISTS idx_payment_schedules_user ON payment_schedules(user_id, status);

  -- Wave 5: Documents & Compliance library. The user picks a code-defined
  -- template (contract / T&Cs / scope of work / payment terms / RAMS), fills
  -- the schema, exports a branded PDF. fields holds the user's filled values
  -- as JSON; the template_id points at code that knows the schema + how to
  -- render. Optionally attached to a job for context.
  CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    job_id TEXT,
    template_id TEXT NOT NULL,
    title TEXT,
    fields TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (job_id) REFERENCES estimator_jobs(id)
  );
  CREATE INDEX IF NOT EXISTS idx_documents_user ON documents(user_id);
  CREATE INDEX IF NOT EXISTS idx_documents_job ON documents(job_id);

  -- AI Project Manager — per-user thresholds for the deterministic alerts engine.
  -- Pure config, no business data. One row per user; INSERT OR IGNORE on first
  -- read seeds defaults.
  CREATE TABLE IF NOT EXISTS pm_alert_thresholds (
    user_id TEXT PRIMARY KEY,
    variation_stale_days INTEGER DEFAULT 7,
    quote_stale_days INTEGER DEFAULT 14,
    budget_overrun_pct REAL DEFAULT 10,
    payment_due_horizon_days INTEGER DEFAULT 3,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  -- How-to videos a builder has ticked off (server/learn.js).
  CREATE TABLE IF NOT EXISTS video_views (
    user_id TEXT NOT NULL,
    video_key TEXT NOT NULL,
    watched_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, video_key)
  );

  CREATE TABLE IF NOT EXISTS user_branding (
    user_id          TEXT PRIMARY KEY,
    logo_filename    TEXT,
    logo_mime        TEXT,
    primary_colour   TEXT DEFAULT '#1B2A4A',
    accent_colour    TEXT DEFAULT '#F59E0B',
    company_name     TEXT,
    company_address  TEXT,
    footer_text      TEXT,
    template         TEXT DEFAULT 'modern',
    document_label   TEXT DEFAULT 'quote',   -- 'quote' | 'estimate' (see documentLabel.js)
    created_at       DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at       DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  -- ─── UK Materials Pricing module ──────────────────────────────────────────
  -- A shared (global) materials catalogue that plugs into the quote builder.
  -- One material has many price_entries across suppliers; that one-to-many is
  -- what powers the cheapest↔most-expensive comparison. Every price entry stores
  -- source_url + captured_at so any figure is auditable. A background job marks
  -- entries older than 30 days as stale (the stale column); reads also compute
  -- staleness live so the flag is never wrong even between job runs.
  CREATE TABLE IF NOT EXISTS materials (
    id TEXT PRIMARY KEY,
    canonical_name TEXT NOT NULL,
    category TEXT,
    default_unit TEXT,
    search_aliases TEXT,   -- comma/pipe-separated: "4x2,4 by 2,47x100,two by four"
    spec_notes TEXT,
    image_url TEXT,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS suppliers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    region TEXT,
    account_type TEXT DEFAULT 'retail',   -- 'retail' | 'trade'
    website TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS price_entries (
    id TEXT PRIMARY KEY,
    material_id TEXT NOT NULL,
    supplier_id TEXT NOT NULL,
    price REAL NOT NULL,
    unit TEXT,
    source_url TEXT,
    captured_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    captured_via TEXT DEFAULT 'manual',   -- 'manual' | 'csv' | 'scrape'
    in_stock INTEGER DEFAULT 1,
    stale INTEGER DEFAULT 0,
    notes TEXT,
    image_url TEXT,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (material_id) REFERENCES materials(id),
    FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
  );

  CREATE INDEX IF NOT EXISTS idx_materials_category ON materials(category);
  CREATE INDEX IF NOT EXISTS idx_price_entries_material ON price_entries(material_id);
  CREATE INDEX IF NOT EXISTS idx_price_entries_supplier ON price_entries(supplier_id);
  CREATE INDEX IF NOT EXISTS idx_price_entries_stale ON price_entries(stale);

  -- B4: photos on jobs — taken on site, shown as a strip on the job page,
  -- attachable to a variation ("here's the rot behind the plaster") or a
  -- quote so they print in the PDF. Files live in DATA_DIR/job-photos.
  CREATE TABLE IF NOT EXISTS job_photos (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    job_id TEXT NOT NULL,
    variation_id TEXT,
    quote_id TEXT,
    filename TEXT NOT NULL,
    mime TEXT,
    file_size INTEGER,
    caption TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (job_id) REFERENCES estimator_jobs(id)
  );
  CREATE INDEX IF NOT EXISTS idx_job_photos_job ON job_photos(job_id);
  CREATE INDEX IF NOT EXISTS idx_job_photos_variation ON job_photos(variation_id);
  CREATE INDEX IF NOT EXISTS idx_job_photos_quote ON job_photos(quote_id);

  -- A3/A4: per-user Office-in-a-Box settings — card fees, Tax & CIS, the
  -- accountant's email for exports. One row per user, INSERT OR IGNORE on
  -- first read seeds defaults (same pattern as pm_alert_thresholds).
  CREATE TABLE IF NOT EXISTS oib_settings (
    user_id TEXT PRIMARY KEY,
    card_fee_mode TEXT DEFAULT 'absorb',     -- 'absorb' | 'add' (to the payment)
    card_fee_pct REAL DEFAULT 1.5,
    card_fee_fixed REAL DEFAULT 0.20,
    vat_registered INTEGER DEFAULT 0,
    vat_number TEXT,
    cis_contractor INTEGER DEFAULT 0,        -- pays subcontractors under CIS
    cis_subcontractor INTEGER DEFAULT 0,     -- gets paid under CIS
    cis_default_rate REAL DEFAULT 20,        -- 20 = verified, 30 = unverified
    accountant_email TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  -- A2: every Office-in-a-Box email send (or attempt) is logged here.
  -- status: 'sent' | 'failed' | 'manual' (manual = SMTP not configured or no
  -- recipient — the builder shares the link by WhatsApp/text instead).
  CREATE TABLE IF NOT EXISTS mail_log (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    type TEXT,
    recipient TEXT,
    subject TEXT,
    status TEXT NOT NULL,
    error TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_mail_log_user ON mail_log(user_id, created_at);

  -- A MAX payment that failed (server/maxNotices.js): one row per failed Stripe
  -- invoice or Apple billing-retry spell. The customer is reminded up to three
  -- times until it is paid (resolution 'paid') or the plan ends ('ended').
  CREATE TABLE IF NOT EXISTS max_payment_issues (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    subscription_id TEXT,
    amount_text TEXT,
    pay_url TEXT,
    failed_at TEXT NOT NULL,
    reminders_sent INTEGER DEFAULT 0,
    last_reminder_at TEXT,
    resolved_at TEXT,
    resolution TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_max_payment_open ON max_payment_issues(resolved_at, user_id);

  -- "Come back on MAX" (server/maxWinback.js): one row per email address the
  -- one-off invitation went to ('sent') or was decided against ('skipped'),
  -- so nobody hears twice, however many Stripe customers they have.
  CREATE TABLE IF NOT EXISTS max_winback (
    email TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    reason TEXT,
    customer_ids TEXT,
    subscription_ids TEXT,
    at TEXT NOT NULL
  );

  -- Connect your email (server/emailConnection.js): a builder's own Gmail or
  -- Outlook mailbox, used instead of the shared SMTP account for the mail they
  -- send to their clients. One per builder. Tokens are sealed (AES-256-GCM).
  CREATE TABLE IF NOT EXISTS email_connections (
    user_id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,                  -- 'google' | 'microsoft'
    email TEXT NOT NULL,                     -- the mailbox mail is sent from
    refresh_token TEXT NOT NULL,
    access_token TEXT,
    token_expiry INTEGER,                    -- ms since epoch
    status TEXT NOT NULL DEFAULT 'active',   -- 'active' | 'needs_reconnect'
    last_error TEXT,
    last_sent_at DATETIME,
    connected_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  -- A1 (Office in a Box): questions a client asks from the public quote page.
  -- Read by the owner from the quote editor; read_at flips when viewed.
  CREATE TABLE IF NOT EXISTS quote_messages (
    id TEXT PRIMARY KEY,
    quote_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    sender_name TEXT,
    sender_email TEXT,
    message TEXT NOT NULL,
    read_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (quote_id) REFERENCES quotes(id),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );
  CREATE INDEX IF NOT EXISTS idx_quote_messages_quote ON quote_messages(quote_id);
  CREATE INDEX IF NOT EXISTS idx_quote_messages_user ON quote_messages(user_id, read_at);

  -- Stripe one-off payments (BOQ credit packs) that could NOT be matched to a
  -- portal user at webhook time — e.g. the buyer paid via a Payment Link using
  -- a different email than their account. We record the paid credits here so
  -- nothing is silently lost; they're auto-claimed when a matching user next
  -- logs in or registers, and an admin can reconcile them manually.
  CREATE TABLE IF NOT EXISTS pending_credits (
    id TEXT PRIMARY KEY,
    stripe_session_id TEXT UNIQUE,
    email TEXT,
    amount_total INTEGER,
    credits INTEGER NOT NULL DEFAULT 0,
    reason TEXT,                       -- 'user_not_found' | 'amount_unmatched'
    claimed_at DATETIME,
    claimed_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_pending_credits_email ON pending_credits(email);
  CREATE INDEX IF NOT EXISTS idx_pending_credits_claimed ON pending_credits(claimed_at);

  -- ── Wave 6: Intelligent Build Schedule (Stage 1) ──────────────────────────
  -- A build programme generated off the back of an estimate. One plan per job
  -- (a job can hold several — e.g. a baseline plus a re-plan). Tasks carry a
  -- dependency chain so dates re-flow when a duration or start changes; actual_*
  -- columns and snapshots are written from day one so baseline-vs-actual slip
  -- is recordable even before the Stage 2 conversational updates land.
  CREATE TABLE IF NOT EXISTS schedule_plans (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    job_id TEXT NOT NULL,
    quote_id TEXT,                              -- the quote it was generated from (nullable)
    title TEXT NOT NULL DEFAULT 'Build programme',
    start_date DATE,                            -- programme start (working-calendar anchor)
    working_days TEXT DEFAULT '[1,2,3,4,5]',    -- JSON weekday numbers (0=Sun..6=Sat) that are working days
    status TEXT DEFAULT 'draft',                -- draft | active | complete
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (job_id) REFERENCES estimator_jobs(id)
  );
  CREATE INDEX IF NOT EXISTS idx_schedule_plans_job ON schedule_plans(job_id);
  CREATE INDEX IF NOT EXISTS idx_schedule_plans_user ON schedule_plans(user_id);

  CREATE TABLE IF NOT EXISTS schedule_tasks (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL,
    phase TEXT,                                 -- groups tasks (Groundworks, Frame, …)
    name TEXT NOT NULL,
    sort_order INTEGER DEFAULT 0,
    duration_days INTEGER DEFAULT 1,            -- planned working days
    lag_days INTEGER DEFAULT 0,                  -- working days this task is pushed back beyond its deps (accumulated slip)
    depends_on TEXT DEFAULT '[]',               -- JSON array of schedule_tasks.id
    planned_start DATE,
    planned_end DATE,
    actual_start DATE,
    actual_end DATE,
    percent_complete INTEGER DEFAULT 0,
    status TEXT DEFAULT 'not_started',          -- not_started | in_progress | done | blocked
    source_line_ids TEXT DEFAULT '[]',          -- JSON array of quote_lines.id this task came from
    cost_amount REAL,                           -- explicit cost (e.g. from an approved change order); overrides the contract-value spread in the cash flow
    variation_id TEXT,                          -- links the task to the approved change order that created it
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (plan_id) REFERENCES schedule_plans(id)
  );
  CREATE INDEX IF NOT EXISTS idx_schedule_tasks_plan ON schedule_tasks(plan_id);

  -- A frozen copy of every task at a moment in time. The "Baseline" snapshot is
  -- taken at generation; later snapshots make slippage against the plan visible.
  CREATE TABLE IF NOT EXISTS schedule_snapshots (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL,
    label TEXT,
    taken_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    data TEXT,                                  -- JSON freeze of all tasks
    FOREIGN KEY (plan_id) REFERENCES schedule_plans(id)
  );
  CREATE INDEX IF NOT EXISTS idx_schedule_snapshots_plan ON schedule_snapshots(plan_id);

  -- Phase 3: on-site time & cost capture. Each row is a day's work logged
  -- against a task; it also spawns a job_costs (labour) row so Finance Hub's
  -- budget-vs-actual reflects site labour. job_cost_id links the two for cleanup.
  CREATE TABLE IF NOT EXISTS schedule_time_entries (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL,
    task_id TEXT,                               -- the task the work was against (nullable)
    user_id TEXT NOT NULL,
    entry_date DATE,                            -- the work day
    worker TEXT,                                -- who did it (free text)
    hours REAL DEFAULT 0,
    hourly_rate REAL DEFAULT 0,                 -- rate used to cost the labour
    labour_cost REAL DEFAULT 0,                 -- hours × hourly_rate, or entered directly
    percent_complete INTEGER,                   -- the task's reported % at this point (nullable)
    note TEXT,
    job_cost_id TEXT,                           -- the job_costs row this created
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (plan_id) REFERENCES schedule_plans(id)
  );
  CREATE INDEX IF NOT EXISTS idx_schedule_time_plan ON schedule_time_entries(plan_id);
  CREATE INDEX IF NOT EXISTS idx_schedule_time_task ON schedule_time_entries(task_id);
`);

// Migrations for existing databases
const migrations = [
  { column: 'role', table: 'users', sql: "ALTER TABLE users ADD COLUMN role TEXT DEFAULT 'client'" },
  { column: 'plan', table: 'users', sql: "ALTER TABLE users ADD COLUMN plan TEXT DEFAULT 'starter'" },
  { column: 'monthly_quota', table: 'users', sql: "ALTER TABLE users ADD COLUMN monthly_quota INTEGER DEFAULT 2" },
  { column: 'source', table: 'projects', sql: "ALTER TABLE projects ADD COLUMN source TEXT DEFAULT 'portal'" },
  { column: 'suspended', table: 'users', sql: "ALTER TABLE users ADD COLUMN suspended INTEGER DEFAULT 0" },
  { column: 'suspended_reason', table: 'users', sql: "ALTER TABLE users ADD COLUMN suspended_reason TEXT" },
  { column: 'total_value', table: 'projects', sql: "ALTER TABLE projects ADD COLUMN total_value REAL" },
  { column: 'currency', table: 'projects', sql: "ALTER TABLE projects ADD COLUMN currency TEXT DEFAULT 'GBP'" },
  { column: 'item_count', table: 'projects', sql: "ALTER TABLE projects ADD COLUMN item_count INTEGER DEFAULT 0" },
  { column: 'bonus_messages', table: 'users', sql: "ALTER TABLE users ADD COLUMN bonus_messages INTEGER DEFAULT 0" },
  { column: 'bonus_docs', table: 'users', sql: "ALTER TABLE users ADD COLUMN bonus_docs INTEGER DEFAULT 0" },
  { column: 'force_password_change', table: 'users', sql: "ALTER TABLE users ADD COLUMN force_password_change INTEGER DEFAULT 0" },
  { column: 'billing_cycle_start', table: 'users', sql: "ALTER TABLE users ADD COLUMN billing_cycle_start TEXT" },
  { column: 'stripe_subscription_id', table: 'users', sql: "ALTER TABLE users ADD COLUMN stripe_subscription_id TEXT" },
  { column: 'onboarding_completed_at', table: 'users', sql: "ALTER TABLE users ADD COLUMN onboarding_completed_at DATETIME" },
  { column: 'onboarding_skipped', table: 'users', sql: "ALTER TABLE users ADD COLUMN onboarding_skipped INTEGER DEFAULT 0" },
  { column: 'free_credits', table: 'users', sql: "ALTER TABLE users ADD COLUMN free_credits INTEGER DEFAULT 0" },
  // Spendable chatbot-message balance — a persistent top-up number (does not
  // reset monthly). Admin-set; decremented one per message sent. New accounts
  // start at 0. Mirrors the BOQ balance (free_credits + bonus_docs).
  { column: 'message_credits', table: 'users', sql: "ALTER TABLE users ADD COLUMN message_credits INTEGER DEFAULT 0" },
  { column: 'total_projects', table: 'users', sql: "ALTER TABLE users ADD COLUMN total_projects INTEGER DEFAULT 0" },
  // BOQ/Findings files on the project. Historically added lazily by chat.js on
  // first BOQ generation — but the deliverables upload and Builder Pack /
  // Client Copy routes need them even on a database where chat was never used.
  { column: 'boq_filename', table: 'projects', sql: 'ALTER TABLE projects ADD COLUMN boq_filename TEXT' },
  { column: 'findings_filename', table: 'projects', sql: 'ALTER TABLE projects ADD COLUMN findings_filename TEXT' },
  // Client records (estimator_clients) — link columns on the documents
  { column: 'client_id', table: 'estimator_jobs', sql: 'ALTER TABLE estimator_jobs ADD COLUMN client_id TEXT' },
  { column: 'client_id', table: 'quotes', sql: 'ALTER TABLE quotes ADD COLUMN client_id TEXT' },
  { column: 'client_id', table: 'invoices', sql: 'ALTER TABLE invoices ADD COLUMN client_id TEXT' },
  // Stripe Connect — each builder's own Stripe account; invoice payments
  // settle directly to their bank instead of the platform balance.
  { column: 'stripe_account_id', table: 'oib_settings', sql: 'ALTER TABLE oib_settings ADD COLUMN stripe_account_id TEXT' },
  { column: 'stripe_charges_enabled', table: 'oib_settings', sql: 'ALTER TABLE oib_settings ADD COLUMN stripe_charges_enabled INTEGER DEFAULT 0' },
  // Admin submissions inbox — actioned state + private notes
  { column: 'actioned_at', table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN actioned_at DATETIME" },
  { column: 'actioned_by', table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN actioned_by TEXT" },
  { column: 'admin_notes', table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN admin_notes TEXT" },
  { column: 'project_id',  table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN project_id TEXT" },
  // Builders' source files are uploaded to Google Drive (via Pipedream), not
  // stored locally — so we keep a per-submission Drive URL the admin can paste
  // once, and the inbox surfaces "Open in Drive" links.
  { column: 'drive_link',  table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN drive_link TEXT" },
  // ── Job tracking ──────────────────────────────────────────────────────────
  // The inbox used to be binary: a job was either untouched or "actioned".
  // That could not answer either question the office actually asks — where is
  // this job up to, and who is holding it — so a submission now carries a
  // stage, an owner, and a target date. See server/jobStages.js.
  //
  // stage and source are added WITHOUT a DEFAULT on purpose. SQLite fills every
  // existing row with the default at ALTER time, which would stamp 'new' over
  // jobs that were finished months ago and relabel every hand-added job as a
  // portal submission — and leave the backfill below nothing to correct,
  // because no row would be NULL. Left null, the backfill can tell "never set"
  // from "set", and every insert names both columns explicitly.
  { column: 'stage',       table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN stage TEXT" },
  { column: 'owner',       table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN owner TEXT" },
  // How the job reached us. Email/phone enquiries are logged by hand, so they
  // need to be distinguishable from portal submissions in the queue.
  { column: 'source',      table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN source TEXT" },
  // When the ENQUIRY arrived, which is not created_at for a job typed in by
  // hand days later. Every waiting-time figure is measured from this.
  { column: 'received_at', table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN received_at DATETIME" },
  { column: 'due_at',      table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN due_at DATETIME" },
  // When the job actually went out, and who sent it. actioned_at records when
  // somebody first PICKED IT UP, which is a different day for anything that
  // takes more than an afternoon — so neither it nor updated_at can answer
  // "how many did we get out on Tuesday". Without these the only record of a
  // delivery is the wording of a stage event, and counting work by parsing
  // display labels breaks the day a label is reworded.
  { column: 'delivered_at', table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN delivered_at DATETIME" },
  { column: 'delivered_by', table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN delivered_by TEXT" },
  // Estimator add-on capability flag
  { column: 'has_estimator', table: 'users', sql: "ALTER TABLE users ADD COLUMN has_estimator INTEGER DEFAULT 0" },
  // Office in a Box add-on: the Stripe subscription that pays for has_estimator.
  // Kept separate from stripe_subscription_id (the main BOQ plan) so a user can
  // hold both without the IDs colliding.
  { column: 'office_subscription_id', table: 'users', sql: "ALTER TABLE users ADD COLUMN office_subscription_id TEXT" },
  // Wave 2: optional link from a quote to an estimator_job (umbrella for budgets/actuals/variations)
  { column: 'job_id', table: 'quotes', sql: "ALTER TABLE quotes ADD COLUMN job_id TEXT" },
  // Materials Pricing: store the audit link of a chosen price entry against the BOQ line.
  { column: 'source_url', table: 'quote_lines', sql: "ALTER TABLE quote_lines ADD COLUMN source_url TEXT" },
  // Materials Pricing: product thumbnails (catalogue default + per-supplier listing image).
  { column: 'image_url', table: 'materials', sql: "ALTER TABLE materials ADD COLUMN image_url TEXT" },
  { column: 'image_url', table: 'price_entries', sql: "ALTER TABLE price_entries ADD COLUMN image_url TEXT" },
  // Phase 1: prompt-cache accounting + per-job model tier, all costing flows
  // through anthropicClient.js's PRICING map.
  { column: 'cache_creation_input_tokens', table: 'usage_log', sql: "ALTER TABLE usage_log ADD COLUMN cache_creation_input_tokens INTEGER DEFAULT 0" },
  { column: 'cache_read_input_tokens', table: 'usage_log', sql: "ALTER TABLE usage_log ADD COLUMN cache_read_input_tokens INTEGER DEFAULT 0" },
  { column: 'model_tier', table: 'usage_log', sql: "ALTER TABLE usage_log ADD COLUMN model_tier TEXT" },
  // Phase 5: per-user model-tier override ('standard' | 'frontier') — admin-set,
  // forces the agentic/Fable takeoff loop for that user's complex jobs.
  { column: 'model_tier', table: 'users', sql: "ALTER TABLE users ADD COLUMN model_tier TEXT DEFAULT 'standard'" },
  // A1: public quote acceptance — share token + signed acceptance audit trail
  // (mirrors estimator_variations). locked=1 once accepted; the row becomes
  // the audit record and line edits are rejected.
  { column: 'public_token', table: 'quotes', sql: "ALTER TABLE quotes ADD COLUMN public_token TEXT" },
  { column: 'sent_at', table: 'quotes', sql: "ALTER TABLE quotes ADD COLUMN sent_at DATETIME" },
  { column: 'locked', table: 'quotes', sql: "ALTER TABLE quotes ADD COLUMN locked INTEGER DEFAULT 0" },
  { column: 'accepted_at', table: 'quotes', sql: "ALTER TABLE quotes ADD COLUMN accepted_at DATETIME" },
  { column: 'acceptance_name', table: 'quotes', sql: "ALTER TABLE quotes ADD COLUMN acceptance_name TEXT" },
  { column: 'acceptance_email', table: 'quotes', sql: "ALTER TABLE quotes ADD COLUMN acceptance_email TEXT" },
  // Finished-room renders: an AI-edited copy of a survey photo (kind 'render'),
  // remembering which photo it came from and the instruction it was painted from.
  { column: 'render_of', table: 'survey_photos', sql: 'ALTER TABLE survey_photos ADD COLUMN render_of TEXT' },
  { column: 'render_prompt', table: 'survey_photos', sql: 'ALTER TABLE survey_photos ADD COLUMN render_prompt TEXT' },
  // A job (survey) carries its brief, whether the Visualiser was asked for,
  // and the estimate MAX made for the whole job.
  { column: 'brief', table: 'room_surveys', sql: 'ALTER TABLE room_surveys ADD COLUMN brief TEXT' },
  { column: 'visualise', table: 'room_surveys', sql: 'ALTER TABLE room_surveys ADD COLUMN visualise INTEGER DEFAULT 0' },
  { column: 'estimate_id', table: 'room_surveys', sql: 'ALTER TABLE room_surveys ADD COLUMN estimate_id TEXT' },
  // The MAX packages (maxPlans.js): which plan the account pays for, its
  // Stripe status and period, and the subscription it came from.
  { column: 'max_plan', table: 'users', sql: 'ALTER TABLE users ADD COLUMN max_plan TEXT' },
  { column: 'max_plan_status', table: 'users', sql: 'ALTER TABLE users ADD COLUMN max_plan_status TEXT' },
  { column: 'max_plan_interval', table: 'users', sql: 'ALTER TABLE users ADD COLUMN max_plan_interval TEXT' },
  { column: 'max_plan_renews_at', table: 'users', sql: 'ALTER TABLE users ADD COLUMN max_plan_renews_at TEXT' },
  { column: 'max_plan_cancels_at', table: 'users', sql: 'ALTER TABLE users ADD COLUMN max_plan_cancels_at TEXT' },
  { column: 'max_subscription_id', table: 'users', sql: 'ALTER TABLE users ADD COLUMN max_subscription_id TEXT' },
  { column: 'acceptance_signature', table: 'quotes', sql: "ALTER TABLE quotes ADD COLUMN acceptance_signature TEXT" },
  { column: 'acceptance_ip', table: 'quotes', sql: "ALTER TABLE quotes ADD COLUMN acceptance_ip TEXT" },
  { column: 'acceptance_user_agent', table: 'quotes', sql: "ALTER TABLE quotes ADD COLUMN acceptance_user_agent TEXT" },
  // A2: email delivery — quotes need a recipient; invoices get a public
  // /i/<token> view page (the shareable link, and where A3's Pay now lives).
  { column: 'client_email', table: 'quotes', sql: "ALTER TABLE quotes ADD COLUMN client_email TEXT" },
  // Client-copy sharing: the quote minted from a project's Builder Pack client
  // copy, so re-sharing refreshes the same quote (and keeps its /q/ link)
  // instead of minting a new one each time.
  { column: 'client_quote_id', table: 'projects', sql: "ALTER TABLE projects ADD COLUMN client_quote_id TEXT" },
  { column: 'public_token', table: 'invoices', sql: "ALTER TABLE invoices ADD COLUMN public_token TEXT" },
  // A3: automated payment reminders — on by default for new invoices, the
  // toggle is per invoice. reminder_stage: 0 none sent, 1 due-date, 2 = +7d,
  // 3 = +14d (paymentReminders.js sends the highest stage not yet sent).
  { column: 'reminders_enabled', table: 'invoices', sql: "ALTER TABLE invoices ADD COLUMN reminders_enabled INTEGER DEFAULT 1" },
  { column: 'reminder_stage', table: 'invoices', sql: "ALTER TABLE invoices ADD COLUMN reminder_stage INTEGER DEFAULT 0" },
  { column: 'reminder_last_at', table: 'invoices', sql: "ALTER TABLE invoices ADD COLUMN reminder_last_at DATETIME" },
  // A4 — UK compliance. CIS: deduction on the labour element only
  // (line-level is_labour flag); gross stays in grand_total, the deduction
  // and net payable are derived and shown on the PDF. Reverse charge: VAT
  // excluded from the total, customer accounts for it (wording per VAT
  // Notice 735 printed on the PDF, with the customer's VAT number).
  { column: 'cis_applies', table: 'invoices', sql: "ALTER TABLE invoices ADD COLUMN cis_applies INTEGER DEFAULT 0" },
  { column: 'cis_rate', table: 'invoices', sql: "ALTER TABLE invoices ADD COLUMN cis_rate REAL" },
  { column: 'cis_labour_total', table: 'invoices', sql: "ALTER TABLE invoices ADD COLUMN cis_labour_total REAL DEFAULT 0" },
  { column: 'cis_deduction', table: 'invoices', sql: "ALTER TABLE invoices ADD COLUMN cis_deduction REAL DEFAULT 0" },
  { column: 'reverse_charge', table: 'invoices', sql: "ALTER TABLE invoices ADD COLUMN reverse_charge INTEGER DEFAULT 0" },
  { column: 'client_vat_number', table: 'invoices', sql: "ALTER TABLE invoices ADD COLUMN client_vat_number TEXT" },
  { column: 'is_labour', table: 'invoice_lines', sql: "ALTER TABLE invoice_lines ADD COLUMN is_labour INTEGER DEFAULT 0" },
  // A4 — retention held on a job, released on a date (PM alert when due).
  { column: 'retention_pct', table: 'estimator_jobs', sql: "ALTER TABLE estimator_jobs ADD COLUMN retention_pct REAL DEFAULT 0" },
  { column: 'retention_release_date', table: 'estimator_jobs', sql: "ALTER TABLE estimator_jobs ADD COLUMN retention_release_date DATE" },
  // Restructure 2 — one-tap call/WhatsApp from the job page.
  { column: 'client_phone', table: 'estimator_jobs', sql: "ALTER TABLE estimator_jobs ADD COLUMN client_phone TEXT" },
  // B2 — first-run wizard: what they do, their day rates (JSON, feeds the
  // C1 quote drafting), and whether set-up has been done/skipped.
  { column: 'trade_type', table: 'oib_settings', sql: "ALTER TABLE oib_settings ADD COLUMN trade_type TEXT" },
  { column: 'day_rates', table: 'oib_settings', sql: "ALTER TABLE oib_settings ADD COLUMN day_rates TEXT" },
  { column: 'setup_completed_at', table: 'oib_settings', sql: "ALTER TABLE oib_settings ADD COLUMN setup_completed_at DATETIME" },
  // T&Cs acceptance audit trail — recorded on every job submission so the
  // disclaimer in the Terms (AI output must be verified) is provably agreed.
  { column: 'terms_accepted_at', table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN terms_accepted_at DATETIME" },
  { column: 'terms_version', table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN terms_version TEXT" },
  // Site address of the job — used as the submission card title on the board.
  { column: 'site_address', table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN site_address TEXT" },
  // Who sent a website enquiry (theaiqs.co.uk/send-drawings). Those jobs have
  // no portal account behind them — they belong to the '__website_enquiries__'
  // system user (enquiryRoutes.js) — so the sender's details live on the row.
  { column: 'contact_name', table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN contact_name TEXT" },
  { column: 'contact_email', table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN contact_email TEXT" },
  { column: 'contact_phone', table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN contact_phone TEXT" },
  { column: 'contact_company', table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN contact_company TEXT" },
  // A website enquiry sent from someone's referral link (?ref=CODE): linked
  // to the referrer when the office makes the sender's account (referrals.js).
  { column: 'referral_code', table: 'drawing_submissions', sql: "ALTER TABLE drawing_submissions ADD COLUMN referral_code TEXT" },
  { column: 'terms_accepted_at', table: 'projects', sql: "ALTER TABLE projects ADD COLUMN terms_accepted_at DATETIME" },
  { column: 'terms_version', table: 'projects', sql: "ALTER TABLE projects ADD COLUMN terms_version TEXT" },
  // Wave 6 Stage 2: accumulated slip (working days) used by the schedule
  // assistant to push a task and everything after it back when site work slips.
  { column: 'lag_days', table: 'schedule_tasks', sql: "ALTER TABLE schedule_tasks ADD COLUMN lag_days INTEGER DEFAULT 0" },
  // Phase 2: an approved change order can auto-add a costed task to the plan.
  { column: 'cost_amount', table: 'schedule_tasks', sql: "ALTER TABLE schedule_tasks ADD COLUMN cost_amount REAL" },
  { column: 'variation_id', table: 'schedule_tasks', sql: "ALTER TABLE schedule_tasks ADD COLUMN variation_id TEXT" },
  // Builder Pack working state — the in-progress edits (figures, margins,
  // colour scheme, included/excluded lines) the user makes on the Builder Pack
  // screen, stored as JSON so they survive leaving and re-opening the screen.
  { column: 'builder_pack_state', table: 'projects', sql: "ALTER TABLE projects ADD COLUMN builder_pack_state TEXT" },
  // BOQ verification gate (boqVerify.js): JSON record of whether the lines
  // read from the delivered bill reconcile to the total the bill prints. A
  // bill that fails is locked — the Builder Pack / Client Copy show "being
  // checked" instead of figures — until it is fixed or an admin overrides.
  { column: 'boq_verification', table: 'projects', sql: "ALTER TABLE projects ADD COLUMN boq_verification TEXT" },
  // Native Xero connection — OAuth2 tokens for the builder's own Xero org, so
  // invoices push straight in (alongside the CSV export). Access tokens live
  // 30 min; the refresh token rotates on every refresh (see xeroClient.js).
  { column: 'xero_access_token',  table: 'oib_settings', sql: "ALTER TABLE oib_settings ADD COLUMN xero_access_token TEXT" },
  { column: 'xero_refresh_token', table: 'oib_settings', sql: "ALTER TABLE oib_settings ADD COLUMN xero_refresh_token TEXT" },
  { column: 'xero_token_expiry',  table: 'oib_settings', sql: "ALTER TABLE oib_settings ADD COLUMN xero_token_expiry INTEGER" },
  { column: 'xero_tenant_id',     table: 'oib_settings', sql: "ALTER TABLE oib_settings ADD COLUMN xero_tenant_id TEXT" },
  { column: 'xero_tenant_name',   table: 'oib_settings', sql: "ALTER TABLE oib_settings ADD COLUMN xero_tenant_name TEXT" },
  { column: 'xero_connected_at',  table: 'oib_settings', sql: "ALTER TABLE oib_settings ADD COLUMN xero_connected_at DATETIME" },
  // Idempotency for the push: the Xero InvoiceID we created, so we never send
  // the same invoice twice.
  { column: 'xero_invoice_id',    table: 'invoices', sql: "ALTER TABLE invoices ADD COLUMN xero_invoice_id TEXT" },
  // Document wording — 'quote' (default) or 'estimate'. A quote and an estimate
  // are different promises, so the builder chooses the word their client-facing
  // documents use; it is resolved at render time (see documentLabel.js) so the
  // switch re-words documents that have already been sent.
  { column: 'document_label', table: 'user_branding', sql: "ALTER TABLE user_branding ADD COLUMN document_label TEXT DEFAULT 'quote'" },  // Country the user works in (see server/lib/countries.js). NULL = never asked:
  // priced as UK exactly as before, and the portal asks them on next visit.
  { column: 'country', table: 'users', sql: "ALTER TABLE users ADD COLUMN country TEXT" },
  { column: 'region', table: 'users', sql: "ALTER TABLE users ADD COLUMN region TEXT" },
  { column: 'country_name', table: 'users', sql: "ALTER TABLE users ADD COLUMN country_name TEXT" },
  // Set when onboarding is reset (admin or self) — sends the user back through
  // onboarding on their next dashboard visit. See onboardingReset.js.
  { column: 'onboarding_reset_at', table: 'users', sql: "ALTER TABLE users ADD COLUMN onboarding_reset_at DATETIME" },
  // MAX — per-account feature switches as JSON ({"max": true} gives a client
  // early access while the rollout is admins-only). See maxRollout.js.
  { column: 'feature_overrides', table: 'users', sql: "ALTER TABLE users ADD COLUMN feature_overrides TEXT" },
  // MAX small-job estimates are quotes. `source` says who wrote it ('max' or
  // null for a hand-built quote); `location` is the site address the rates
  // were adjusted for; `max_meta` is the JSON MAX attaches — assumptions,
  // exclusions, open questions, rate provenance and the threshold verdict.
  { column: 'source', table: 'quotes', sql: "ALTER TABLE quotes ADD COLUMN source TEXT" },
  { column: 'location', table: 'quotes', sql: "ALTER TABLE quotes ADD COLUMN location TEXT" },
  { column: 'max_meta', table: 'quotes', sql: "ALTER TABLE quotes ADD COLUMN max_meta TEXT" },
  // Which route a mail_log send took: 'google' / 'microsoft' (the builder's
  // connected mailbox) or 'shared' (the AI QS SMTP account). See mailer.js.
  { column: 'sent_via', table: 'mail_log', sql: "ALTER TABLE mail_log ADD COLUMN sent_via TEXT" },
  // In-app purchases on iPhone (appleIap.js): the UUID the app hands StoreKit
  // as appAccountToken, so every Apple transaction names the account that
  // bought it. Set the first time the app asks for the catalogue.
  { column: 'apple_account_token', table: 'users', sql: 'ALTER TABLE users ADD COLUMN apple_account_token TEXT' },
  // LiDAR rooms: walls the builder checked with a tape (JSON [{ label,
  // length_m, scanned_m }], applied over the scan by surveyGeometry), and the
  // whole-floor scan a room came from (rooms in one group share a frame, so
  // they can be laid out on one plan).
  { column: 'wall_fixes', table: 'survey_rooms', sql: 'ALTER TABLE survey_rooms ADD COLUMN wall_fixes TEXT' },
  { column: 'scan_group', table: 'survey_rooms', sql: 'ALTER TABLE survey_rooms ADD COLUMN scan_group TEXT' },
  // A room scanned on its own and joined onto a floor by hand (or at a shared
  // doorway): where its own plan sits on that floor, JSON { angle, x, y }
  // (surveyGeometry.placePt). Its scan_group is the floor it is on.
  { column: 'plan_place', table: 'survey_rooms', sql: 'ALTER TABLE survey_rooms ADD COLUMN plan_place TEXT' },
];

for (const { column, table, sql } of migrations) {
  try {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some(col => col.name === column)) {
      db.exec(sql);
      console.log(`Added ${column} column to ${table} table`);
    }
  } catch (err) {
    console.log(`Migration ${column}:`, err.message);
  }
}

// Indexes on migration-added columns must run after the loop — on an older
// database the column doesn't exist until the ALTER TABLE above has run.
try {
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_quotes_public_token ON quotes(public_token)');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_public_token ON invoices(public_token)');
} catch (err) {
  console.log('Public token indexes:', err.message);
}

// Per-job event trail for the submissions inbox. admin_notes is a single field
// that gets overwritten, so it can say what someone thinks NOW but never what
// happened, or when, or who did it. This table is append-only: every stage
// move, hand-over and note lands here and nothing is ever edited out of it.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS submission_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      submission_id TEXT NOT NULL,          -- drawing_submissions.id
      event_type TEXT NOT NULL,             -- created | stage | owner | note | due | drive | project
      detail TEXT,
      actor TEXT,                           -- email of whoever did it
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_submission_events_sub
      ON submission_events(submission_id, created_at);
  `);
} catch (err) {
  console.log('submission_events table:', err.message);
}

// Backfill the tracking columns for submissions that predate them. Each step
// only touches NULL values, so it is idempotent and never overwrites a stage
// or date somebody has since set by hand.
try {
  // Waiting time is measured from received_at. For existing rows the row was
  // written the moment the drawings landed, so created_at is the truth.
  db.exec('UPDATE drawing_submissions SET received_at = created_at WHERE received_at IS NULL');
  // pipedream_status 'manual' marked the hand-added jobs before there was a
  // source column; everything else came in through the portal form.
  db.exec(`
    UPDATE drawing_submissions
       SET source = CASE WHEN pipedream_status = 'manual' THEN 'manual' ELSE 'portal' END
     WHERE source IS NULL
  `);
  // Ticked = the work was finished and sent, which is the delivered stage.
  // Untouched rows start at the front of the pipeline.
  db.exec(`
    UPDATE drawing_submissions
       SET stage = CASE WHEN actioned_at IS NOT NULL THEN 'delivered' ELSE 'new' END
     WHERE stage IS NULL
  `);
  // Whoever ticked it is the closest thing to an owner we have on old rows.
  db.exec("UPDATE drawing_submissions SET owner = actioned_by WHERE owner IS NULL AND actioned_by IS NOT NULL");
  // The hand-set middle stages (checking / take-off / pricing / final check)
  // folded into one automatic "in progress" — see server/jobStages.js.
  db.exec("UPDATE drawing_submissions SET stage = 'in_progress' WHERE stage IN ('checking', 'takeoff', 'pricing', 'review')");
  // Delivery date for jobs already delivered before the column existed. The
  // stage event that moved it is the accurate answer where one exists; the
  // pick-up date is the fallback. Both are approximations of history, so the
  // day sheet only claims to be exact from here forward.
  db.exec(`
    UPDATE drawing_submissions
       SET delivered_at = COALESCE(
             (SELECT MAX(e.created_at) FROM submission_events e
               WHERE e.submission_id = drawing_submissions.id
                 AND e.event_type = 'stage'
                 AND e.detail LIKE '%Delivered'),
             actioned_at
           )
     WHERE delivered_at IS NULL AND stage = 'delivered'
  `);
  db.exec(`
    UPDATE drawing_submissions
       SET delivered_by = COALESCE(owner, actioned_by)
     WHERE delivered_by IS NULL AND delivered_at IS NOT NULL
  `);
} catch (err) {
  console.log('Job tracking backfill:', err.message);
}

// Authorized sign-in emails — extra email addresses (colleagues, team members)
// allowed to sign in to an existing account. They authenticate with their OWN
// email (password set via the invite link, or Google) but land in the owner's
// account with full access to it. Managed from the admin Users page.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS authorized_emails (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,                       -- the account they sign in to
      email TEXT UNIQUE NOT NULL,                  -- their own email, lowercase
      full_name TEXT,
      password_hash TEXT,                          -- null until set via invite link
      invite_token TEXT,                           -- pending set-password invite
      invite_expires_at TEXT,
      last_login_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_authorized_emails_user ON authorized_emails(user_id);
  `);
} catch (err) {
  console.log('authorized_emails table:', err.message);
}

// In-app purchases on iPhone (appleIap.js). Every Apple transaction the
// server has acted on, once: the BOQ credits it added (and took back on a
// refund) or the MAX subscription it belongs to. original_transaction_id ties
// a subscription's renewals together and to the account that first bought it.
// apple_notifications makes App Store Server Notifications idempotent.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS apple_transactions (
      transaction_id TEXT PRIMARY KEY,
      original_transaction_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      kind TEXT NOT NULL,                   -- credits | subscription
      credits INTEGER DEFAULT 0,            -- credits added (pack size x quantity)
      plan TEXT,                            -- max | max_visualiser
      interval TEXT,                        -- month | year
      environment TEXT,                     -- Production | Sandbox
      price_milli INTEGER,                  -- Apple's price in milliunits
      currency TEXT,
      purchase_date TEXT,
      expires_date TEXT,
      revoked_at TEXT,
      refunded_credits INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_apple_tx_original ON apple_transactions(original_transaction_id);
    CREATE INDEX IF NOT EXISTS idx_apple_tx_user ON apple_transactions(user_id);
    CREATE TABLE IF NOT EXISTS apple_notifications (
      notification_uuid TEXT PRIMARY KEY,
      type TEXT,
      subtype TEXT,
      transaction_id TEXT,
      outcome TEXT,
      received_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_apple_token ON users(apple_account_token)');
} catch (err) {
  console.log('apple purchase tables:', err.message);
}

// In-app purchases on Android (googlePlay.js). Every Google Play purchase
// the server has acted on, keyed by Google's purchase token: the BOQ credits
// it added (and took back on a refund) or the MAX subscription it is. A
// subscription keeps its token across renewals; a plan change gives a new
// token whose linked_purchase_token is the old one. google_notifications
// makes Real-time developer notifications idempotent.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS google_purchases (
      purchase_token TEXT PRIMARY KEY,
      order_id TEXT,
      user_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      kind TEXT NOT NULL,                   -- credits | subscription
      credits INTEGER DEFAULT 0,            -- credits added (pack size x quantity)
      plan TEXT,                            -- max | max_visualiser
      interval TEXT,                        -- month | year
      test INTEGER DEFAULT 0,               -- a licence-tester purchase (no money)
      linked_purchase_token TEXT,           -- the subscription this one replaced
      state TEXT,                           -- Google's last subscriptionState
      expires_at TEXT,
      revoked_at TEXT,
      refunded_credits INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_google_purchases_user ON google_purchases(user_id);
    CREATE INDEX IF NOT EXISTS idx_google_purchases_linked ON google_purchases(linked_purchase_token);
    CREATE TABLE IF NOT EXISTS google_notifications (
      message_id TEXT PRIMARY KEY,
      type TEXT,
      purchase_token TEXT,
      outcome TEXT,
      received_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
} catch (err) {
  console.log('google purchase tables:', err.message);
}

// Rename projects that got the auto-generated "<type> — <date>" title even
// though the customer supplied a site address on their submission. Customers
// know jobs by site, so the site address is the title. Only touches titles
// that still start with the project type followed by " — " (the generated
// shape), so admin-typed titles are left alone. Idempotent: once renamed the
// title no longer matches the pattern.
try {
  const renamed = db.prepare(`
    UPDATE projects SET title = (
      SELECT TRIM(s.site_address) FROM drawing_submissions s
      WHERE s.project_id = projects.id
        AND s.site_address IS NOT NULL AND TRIM(s.site_address) != ''
    )
    WHERE title LIKE project_type || ' — %'
      AND EXISTS (
        SELECT 1 FROM drawing_submissions s
        WHERE s.project_id = projects.id
          AND s.site_address IS NOT NULL AND TRIM(s.site_address) != ''
      )
  `).run();
  if (renamed.changes > 0) console.log(`Renamed ${renamed.changes} project(s) to their site address`);
} catch (err) {
  console.log('Site-address title backfill:', err.message);
}

// Contracts: the building contract a builder sends from an estimate for the
// client to sign online (contractTerms.js builds the wording, contractRoutes.js
// sends and signs it). contract_profiles holds the builder's business details
// the contract needs; contract_events is the audit trail (created, sent,
// viewed, signed, cancelled…) that goes on the signed PDF.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS contract_profiles (
      user_id TEXT PRIMARY KEY,
      data TEXT NOT NULL,                         -- JSON, see contractTerms.normaliseProfile
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS contracts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      quote_id TEXT NOT NULL,
      number TEXT,
      status TEXT NOT NULL DEFAULT 'draft',       -- draft | sent | signed | cancelled | void
      client_type TEXT,
      jurisdiction TEXT,
      terms TEXT,                                 -- JSON, contractTerms.normaliseTerms
      client TEXT,                                -- JSON {name, company, email, phone, address}
      document TEXT,                              -- JSON, frozen when sent
      doc_hash TEXT,                              -- SHA-256 of document
      public_token TEXT UNIQUE,
      sent_at DATETIME,
      viewed_at DATETIME,
      builder_sign_name TEXT,
      builder_signed_at DATETIME,
      client_sign_name TEXT,
      client_signature TEXT,
      client_sign_email TEXT,
      client_signed_at DATETIME,
      client_ip TEXT,
      client_user_agent TEXT,
      early_start INTEGER DEFAULT 0,             -- client asked to start inside the 14 days
      cancelled_at DATETIME,
      cancelled_by TEXT,                          -- client | builder
      cancel_note TEXT,
      job_id TEXT,
      aitp_job_id TEXT,                           -- set when AI Trades Pilot has imported it
      aitp_synced_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_contracts_user ON contracts(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_contracts_quote ON contracts(quote_id);
    CREATE TABLE IF NOT EXISTS contract_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id TEXT NOT NULL,
      event TEXT NOT NULL,
      actor TEXT,                                 -- builder | client | system | aitp
      detail TEXT,
      ip TEXT,
      user_agent TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_contract_events ON contract_events(contract_id, id);
  `);
  const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  // When this account last connected or synced with AI Trades Pilot, so the
  // contract screen can say whether a signed contract will go across.
  if (!userCols.includes('partner_seen_at')) db.exec('ALTER TABLE users ADD COLUMN partner_seen_at DATETIME');
  const contractCols = db.prepare('PRAGMA table_info(contracts)').all().map((c) => c.name);
  // A signature drawn with a finger or mouse: JSON strokes in a 1000×400 box
  // (contractRoutes.readDrawing). Typed signatures leave it empty.
  if (!contractCols.includes('client_signature_drawing')) db.exec('ALTER TABLE contracts ADD COLUMN client_signature_drawing TEXT');
  // The exact PDF made when the client signed, kept on the data disk, and its
  // SHA-256 — what is served as "the signed copy" from then on.
  if (!contractCols.includes('signed_pdf_file')) db.exec('ALTER TABLE contracts ADD COLUMN signed_pdf_file TEXT');
  if (!contractCols.includes('signed_pdf_hash')) db.exec('ALTER TABLE contracts ADD COLUMN signed_pdf_hash TEXT');
  if (!contractCols.includes('signed_pdf_stored_at')) db.exec('ALTER TABLE contracts ADD COLUMN signed_pdf_stored_at DATETIME');
} catch (err) {
  console.log('contract tables:', err.message);
}

module.exports = db;
