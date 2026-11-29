CREATE TABLE items (
  id            INTEGER PRIMARY KEY,
  type          TEXT NOT NULL CHECK (type IN ('text','url','code','color','image','file')),
  title         TEXT,
  content       TEXT,
  html          TEXT,
  comment       TEXT,
  language      TEXT,
  content_hash  TEXT NOT NULL,
  source        TEXT NOT NULL DEFAULT 'clipboard'
                CHECK (source IN ('clipboard','drop','upload','manual')),
  is_pinned     INTEGER NOT NULL DEFAULT 0,
  pin_order     INTEGER,
  is_sensitive  INTEGER NOT NULL DEFAULT 0,
  use_count     INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  last_used_at  INTEGER NOT NULL,
  deleted_at    INTEGER
);

CREATE INDEX idx_items_recent ON items(is_pinned, last_used_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX idx_items_type ON items(type, last_used_at DESC) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX idx_items_hash ON items(content_hash) WHERE deleted_at IS NULL;

CREATE TABLE item_assets (
  id            INTEGER PRIMARY KEY,
  item_id       INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  position      INTEGER NOT NULL DEFAULT 0,
  storage       TEXT NOT NULL CHECK (storage IN ('managed','linked')),
  path          TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime          TEXT,
  size_bytes    INTEGER NOT NULL DEFAULT 0,
  sha256        TEXT,
  width         INTEGER,
  height        INTEGER,
  thumb_path    TEXT,
  caption       TEXT
);

CREATE INDEX idx_assets_item ON item_assets(item_id, position);
CREATE INDEX idx_assets_hash ON item_assets(sha256);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE VIRTUAL TABLE items_fts USING fts5(
  title, content, comment, filenames, tokenize = 'trigram'
);

CREATE TRIGGER trg_items_delete AFTER DELETE ON items BEGIN
  DELETE FROM items_fts WHERE rowid = old.id;
END;
