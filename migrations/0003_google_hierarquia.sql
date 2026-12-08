-- Integrações por cliente (chave de assinatura do script do Google Ads),
-- estrutura campanha > conjunto/grupo > anúncio e métricas por dia em cada nível.

CREATE TABLE integrations (
  client_id  TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  agency_id  TEXT NOT NULL REFERENCES agencies(id),
  platform   TEXT NOT NULL CHECK (platform IN ('meta','google')),
  secret     TEXT NOT NULL,
  account    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used  TEXT,
  PRIMARY KEY (client_id, platform)
);

CREATE TABLE entities (
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  agency_id   TEXT NOT NULL REFERENCES agencies(id),
  platform    TEXT NOT NULL CHECK (platform IN ('meta','google')),
  level       TEXT NOT NULL CHECK (level IN ('campaign','adset','ad')),
  external_id TEXT NOT NULL,
  parent_id   TEXT,
  name        TEXT NOT NULL,
  status      TEXT,
  kind        TEXT,
  url         TEXT,
  thumb       TEXT,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (client_id, platform, level, external_id)
);
CREATE INDEX idx_entities_parent ON entities(client_id, platform, level, parent_id);

CREATE TABLE stats_daily (
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  agency_id   TEXT NOT NULL REFERENCES agencies(id),
  platform    TEXT NOT NULL CHECK (platform IN ('meta','google')),
  level       TEXT NOT NULL CHECK (level IN ('campaign','adset','ad')),
  external_id TEXT NOT NULL,
  date        TEXT NOT NULL,
  spend       REAL NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  clicks      INTEGER NOT NULL DEFAULT 0,
  conversions REAL NOT NULL DEFAULT 0,
  conv_value  REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (client_id, platform, level, external_id, date)
);
CREATE INDEX idx_stats_range ON stats_daily(client_id, platform, level, date);
