-- Criativos do mercado (Biblioteca de Anúncios): anúncios de concorrentes e referências do nicho,
-- com a análise de engenharia reversa. E a fila de pedidos de relatório.
CREATE TABLE market_ads (
  client_id     TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  agency_id     TEXT NOT NULL REFERENCES agencies(id),
  source        TEXT NOT NULL CHECK (source IN ('meta','google')),
  ad_id         TEXT NOT NULL,
  competitor_id TEXT,
  page_name     TEXT,
  page_id       TEXT,
  body          TEXT,
  title         TEXT,
  link          TEXT,
  snapshot_url  TEXT,
  media_url     TEXT,
  media_type    TEXT,
  started       TEXT,
  last_seen     TEXT,
  days_running  INTEGER NOT NULL DEFAULT 0,
  active        INTEGER NOT NULL DEFAULT 0,
  platforms     TEXT,
  variations    INTEGER NOT NULL DEFAULT 1,
  goal          TEXT,
  score         REAL NOT NULL DEFAULT 0,
  hook          TEXT,
  analysis      TEXT,
  fetched_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (client_id, source, ad_id)
);
CREATE INDEX idx_market_score ON market_ads(client_id, score DESC);

CREATE TABLE market_jobs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id     TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  agency_id     TEXT NOT NULL REFERENCES agencies(id),
  competitor_id TEXT,
  status        TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','processando','pronto','erro')),
  requested_by  TEXT,
  requested_at  TEXT NOT NULL DEFAULT (datetime('now')),
  done_at       TEXT,
  note          TEXT
);
CREATE INDEX idx_market_jobs ON market_jobs(status, requested_at);
