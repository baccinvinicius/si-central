-- Carga do histórico completo, do mais recente para o mais antigo, dentro do limite diário do D1
CREATE TABLE backfill (
  client_id  TEXT NOT NULL,
  platform   TEXT NOT NULL,
  oldest     TEXT,
  inicio     TEXT,
  done       INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (client_id, platform)
);
CREATE TABLE write_budget (
  day   TEXT PRIMARY KEY,
  units INTEGER NOT NULL DEFAULT 0
);
-- Hoje a cota já está quase no fim: o histórico começa depois da virada (21h de Brasília)
INSERT INTO write_budget (day, units) VALUES ('2026-12-08', 45000);
