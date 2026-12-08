-- Conexão da agência inteira: um script na conta de administrador (MCC) do Google Ads envia todas as contas dos clientes.
CREATE TABLE agency_integrations (
  agency_id  TEXT NOT NULL REFERENCES agencies(id),
  platform   TEXT NOT NULL,
  secret     TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used  TEXT,
  note       TEXT,
  PRIMARY KEY (agency_id, platform)
);
