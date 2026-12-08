-- Estrutura inicial da Central SI Digital
-- Multi-agencia desde o inicio: todo registro pertence a uma agencia (agency_id).

CREATE TABLE agencies (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE users (
  id          TEXT PRIMARY KEY,
  agency_id   TEXT NOT NULL REFERENCES agencies(id),
  email       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name        TEXT,
  role        TEXT NOT NULL CHECK (role IN ('admin_geral','admin_agencia','equipe','cliente')),
  client_id   TEXT,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  last_login  TEXT
);

CREATE TABLE clients (
  id              TEXT PRIMARY KEY,
  agency_id       TEXT NOT NULL REFERENCES agencies(id),
  name            TEXT NOT NULL,
  legal_name      TEXT,
  cnpj            TEXT,
  segment         TEXT,
  city            TEXT,
  state           TEXT,
  service_area    TEXT,
  website         TEXT,
  instagram       TEXT,
  gmb_url         TEXT,
  contact_name    TEXT,
  contact_phone   TEXT,
  contact_email   TEXT,
  meta_ad_account TEXT,
  google_ads_id   TEXT,
  services        TEXT,
  monthly_fee     REAL,
  avg_ticket      REAL,
  audience        TEXT,
  pains           TEXT,
  objections      TEXT,
  differentials   TEXT,
  proofs          TEXT,
  restrictions    TEXT,
  notes           TEXT,
  status          TEXT NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo','pausado','encerrado')),
  start_date      TEXT,
  end_date        TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_clients_agency ON clients(agency_id, status);

CREATE TABLE competitors (
  id            TEXT PRIMARY KEY,
  agency_id     TEXT NOT NULL REFERENCES agencies(id),
  client_id     TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'direto' CHECK (kind IN ('direto','referencia')),
  website       TEXT,
  instagram     TEXT,
  facebook_page TEXT,
  domain        TEXT,
  notes         TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_competitors_client ON competitors(client_id);

CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  agency_id   TEXT,
  user_email  TEXT,
  action      TEXT NOT NULL,
  entity      TEXT,
  entity_id   TEXT,
  detail      TEXT,
  ip          TEXT,
  country     TEXT,
  at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_audit_agency ON audit_log(agency_id, at);

INSERT INTO agencies (id, name) VALUES ('si-digital', 'SI Digital');
