-- Erros que os scripts do Google Ads relatam, para aparecer em Conexões
CREATE TABLE hook_errors (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id TEXT NOT NULL,
  platform  TEXT NOT NULL,
  msg       TEXT NOT NULL,
  at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_hook_errors ON hook_errors(client_id, at);
