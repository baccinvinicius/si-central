-- Análises por dimensão: palavras-chave, termos de pesquisa, títulos e descrições,
-- idade, gênero, dispositivo, horário, posicionamento e região. Agregadas por semana.
CREATE TABLE dims (
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  agency_id   TEXT NOT NULL REFERENCES agencies(id),
  platform    TEXT NOT NULL CHECK (platform IN ('meta','google')),
  dim         TEXT NOT NULL,
  key         TEXT NOT NULL,
  label       TEXT NOT NULL,
  extra       TEXT,
  period      TEXT NOT NULL,
  spend       REAL NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  clicks      INTEGER NOT NULL DEFAULT 0,
  conversions REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (client_id, platform, dim, key, period)
);
CREATE INDEX idx_dims_range ON dims(client_id, platform, dim, period);
