-- Anúncios dos clientes (Meta, Google) e série diária da conta.

ALTER TABLE clients ADD COLUMN cost_ceiling REAL;

CREATE TABLE ads (
  client_id       TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  agency_id       TEXT NOT NULL REFERENCES agencies(id),
  platform        TEXT NOT NULL CHECK (platform IN ('meta','google')),
  external_id     TEXT NOT NULL,
  name            TEXT NOT NULL,
  campaign        TEXT,
  status          TEXT,
  created_time    TEXT,
  spend           REAL NOT NULL DEFAULT 0,
  impressions     INTEGER NOT NULL DEFAULT 0,
  clicks          INTEGER NOT NULL DEFAULT 0,
  results         REAL,
  result_type     TEXT,
  cost_per_result REAL,
  creative_id     TEXT,
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (client_id, platform, external_id)
);
CREATE INDEX idx_ads_agency ON ads(agency_id, client_id, platform);

CREATE TABLE ad_daily (
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  agency_id   TEXT NOT NULL REFERENCES agencies(id),
  platform    TEXT NOT NULL CHECK (platform IN ('meta','google')),
  date        TEXT NOT NULL,
  spend       REAL NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  clicks      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (client_id, platform, date)
);

CREATE TABLE sync_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id  TEXT NOT NULL,
  agency_id  TEXT NOT NULL,
  platform   TEXT NOT NULL,
  ads_count  INTEGER NOT NULL,
  at         TEXT NOT NULL DEFAULT (datetime('now'))
);
