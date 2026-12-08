-- Criativos: agrupamento do mesmo criativo usado em vários anúncios, texto e data de criação.
ALTER TABLE entities ADD COLUMN creative_key TEXT;
ALTER TABLE entities ADD COLUMN body TEXT;
ALTER TABLE entities ADD COLUMN created_time TEXT;
CREATE INDEX idx_entities_creative ON entities(client_id, platform, creative_key);
