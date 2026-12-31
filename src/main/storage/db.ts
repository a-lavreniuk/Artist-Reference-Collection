import { prepareLibraryWriter } from './libraryDbPolicy';
import Database from 'better-sqlite3';
import { existsSync, mkdirSync } from 'fs';
import path from 'path';
import { INDEX_DB_FILENAME, libraryMetaFileAbs } from '../libraryFilenames';
import { customFieldsJsonToSearchText } from '../shared/detailCardTemplate';
import { ensureLibrarySettingsSchema } from './librarySettings';
import { ensureCardsFtsSchema } from './cardFts';
import { ensureCardEmbeddingsSchema } from './cardEmbeddings';
import { ensureShuffleSqlFunctions } from './shuffleOrder';
import { STORAGE_SCHEMA_VERSION } from './types';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('image', 'video')),
  added_at TEXT NOT NULL,
  date_modified TEXT,
  format TEXT,
  width INTEGER,
  height INTEGER,
  file_size INTEGER,
  dominant_color TEXT,
  phash_json TEXT,
  original_rel TEXT NOT NULL,
  thumb_s_rel TEXT NOT NULL,
  thumb_m_rel TEXT NOT NULL,
  thumb_l_rel TEXT NOT NULL,
  description TEXT,
  rating INTEGER NOT NULL DEFAULT 0,
  is_deleted INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  color_hex TEXT NOT NULL,
  weight TEXT NOT NULL DEFAULT 'neutral',
  sort_index INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY NOT NULL,
  category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  usage_count INTEGER NOT NULL DEFAULT 0,
  description TEXT,
  tooltip_image TEXT
);

CREATE TABLE IF NOT EXISTS collections (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  sort_index INTEGER NOT NULL DEFAULT 0,
  description TEXT,
  parent_id TEXT
);

CREATE TABLE IF NOT EXISTS card_tags (
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL,
  PRIMARY KEY (card_id, tag_id)
);

CREATE TABLE IF NOT EXISTS card_collections (
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  PRIMARY KEY (card_id, collection_id)
);

CREATE TABLE IF NOT EXISTS saved_filters (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS library_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skipped_duplicate_pairs (
  min_id TEXT NOT NULL,
  max_id TEXT NOT NULL,
  PRIMARY KEY (min_id, max_id)
);

CREATE INDEX IF NOT EXISTS idx_cards_type_added ON cards(type, added_at DESC);
CREATE INDEX IF NOT EXISTS idx_cards_deleted_added ON cards(is_deleted, added_at DESC);
CREATE INDEX IF NOT EXISTS idx_card_tags_tag ON card_tags(tag_id);
CREATE INDEX IF NOT EXISTS idx_card_tags_card ON card_tags(card_id);
CREATE INDEX IF NOT EXISTS idx_card_collections_col ON card_collections(collection_id);
CREATE INDEX IF NOT EXISTS idx_tags_category ON tags(category_id);
`;

let activeDb: Database.Database | null = null;
let activeRoot: string | null = null;

function tableHasColumn(db: Database.Database, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some((r) => r.name === column);
}

/** Drop FK from card_tags.tag_id → tags so shared catalog ids work. */
function ensureCardTagsSoftFk(db: Database.Database): void {
  const fks = db.prepare(`PRAGMA foreign_key_list(card_tags)`).all() as Array<{ table: string }>;
  if (!fks.some((fk) => fk.table === 'tags')) return;
  const automatic = tableHasColumn(db, 'card_tags', 'automatic') ? 'automatic' : '0';
  db.exec(`
    CREATE TABLE card_tags_soft (
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      tag_id TEXT NOT NULL,
      automatic INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (card_id, tag_id)
    );
    INSERT INTO card_tags_soft SELECT card_id, tag_id, ${automatic} FROM card_tags;
    DROP TABLE card_tags;
    ALTER TABLE card_tags_soft RENAME TO card_tags;
    CREATE INDEX IF NOT EXISTS idx_card_tags_tag ON card_tags(tag_id);
    CREATE INDEX IF NOT EXISTS idx_card_tags_card ON card_tags(card_id);
  `);
}

function migrateLibraryDbSchema(db: Database.Database): void {
  // Всегда проверяем колонки: user_version мог быть поднят до 3 без ALTER (частичная миграция).
  if (!tableHasColumn(db, 'cards', 'is_deleted')) {
    db.exec('ALTER TABLE cards ADD COLUMN is_deleted INTEGER NOT NULL DEFAULT 0');
  }
  if (!tableHasColumn(db, 'cards', 'deleted_at')) {
    db.exec('ALTER TABLE cards ADD COLUMN deleted_at TEXT');
  }
  if (!tableHasColumn(db, 'cards', 'name')) {
    db.exec('ALTER TABLE cards ADD COLUMN name TEXT');
  }
  if (!tableHasColumn(db, 'cards', 'link_url')) {
    db.exec('ALTER TABLE cards ADD COLUMN link_url TEXT');
  }
  if (!tableHasColumn(db, 'cards', 'duration_ms')) {
    db.exec('ALTER TABLE cards ADD COLUMN duration_ms INTEGER');
  }
  if (!tableHasColumn(db, 'cards', 'ai_caption')) {
    db.exec('ALTER TABLE cards ADD COLUMN ai_caption TEXT');
  }
  if (!tableHasColumn(db, 'cards', 'ai_caption_at')) {
    db.exec('ALTER TABLE cards ADD COLUMN ai_caption_at TEXT');
  }
  if (!tableHasColumn(db, 'cards', 'palette_json')) {
    db.exec('ALTER TABLE cards ADD COLUMN palette_json TEXT');
  }
  if (!tableHasColumn(db, 'cards', 'rating')) {
    db.exec('ALTER TABLE cards ADD COLUMN rating INTEGER NOT NULL DEFAULT 0');
  }
  if (!tableHasColumn(db, 'cards', 'custom_fields_json')) {
    db.exec('ALTER TABLE cards ADD COLUMN custom_fields_json TEXT');
  }
  if (!tableHasColumn(db, 'cards', 'custom_fields_text')) {
    db.exec("ALTER TABLE cards ADD COLUMN custom_fields_text TEXT NOT NULL DEFAULT ''");
    const rows = db.prepare('SELECT id, custom_fields_json FROM cards').all() as Array<{
      id: string;
      custom_fields_json: string | null;
    }>;
    const upd = db.prepare('UPDATE cards SET custom_fields_text = ? WHERE id = ?');
    for (const row of rows) {
      const text = customFieldsJsonToSearchText(row.custom_fields_json);
      if (text) upd.run(text, row.id);
    }
  }
  if (!tableHasColumn(db, 'cards', 'annotations_json')) {
    db.exec('ALTER TABLE cards ADD COLUMN annotations_json TEXT');
  }
  if (!tableHasColumn(db, 'cards', 'annotations_text')) {
    db.exec('ALTER TABLE cards ADD COLUMN annotations_text TEXT');
  }
  if (!tableHasColumn(db, 'categories', 'description')) {
    db.exec('ALTER TABLE categories ADD COLUMN description TEXT');
  }
  let addedCollectionSortIndex = false;
  if (!tableHasColumn(db, 'collections', 'sort_index')) {
    db.exec('ALTER TABLE collections ADD COLUMN sort_index INTEGER NOT NULL DEFAULT 0');
    addedCollectionSortIndex = true;
  }
  if (!tableHasColumn(db, 'collections', 'description')) {
    db.exec('ALTER TABLE collections ADD COLUMN description TEXT');
  }
  if (!tableHasColumn(db, 'collections', 'parent_id')) {
    db.exec('ALTER TABLE collections ADD COLUMN parent_id TEXT');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_collections_parent ON collections(parent_id)');
  if (addedCollectionSortIndex) {
    const rows = db.prepare('SELECT id FROM collections ORDER BY created_at ASC, name ASC').all() as Array<{
      id: string;
    }>;
    const upd = db.prepare('UPDATE collections SET sort_index = ? WHERE id = ?');
    rows.forEach((row, index) => upd.run(index, row.id));
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_cards_deleted_added ON cards(is_deleted, added_at DESC)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_cards_rating ON cards(rating)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_collections_sort ON collections(sort_index)');

  // Shared catalog: card_tags.tag_id is a soft ref (no FK to local tags).
  ensureCardTagsSoftFk(db);
  if (!tableHasColumn(db, 'card_tags', 'automatic')) {
    db.exec('ALTER TABLE card_tags ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0');
  }

  ensureCardsFtsSchema(db);
  ensureCardEmbeddingsSchema(db);
  ensureLibrarySettingsSchema(db);

  // .gif classified as video per product spec
  db.prepare("UPDATE cards SET type = 'video' WHERE LOWER(COALESCE(format, '')) = 'gif' AND type = 'image'").run();

  const userVersion = db.pragma('user_version', { simple: true }) as number;
  if (userVersion < STORAGE_SCHEMA_VERSION) {
    db.pragma(`user_version = ${STORAGE_SCHEMA_VERSION}`);
  }
}

export { INDEX_DB_FILENAME };

export function indexDbPath(libraryRoot: string): string {
  return libraryMetaFileAbs(libraryRoot, INDEX_DB_FILENAME);
}

function flatIndexDbPath(libraryRoot: string): string {
  return path.join(path.resolve(libraryRoot), INDEX_DB_FILENAME);
}

export function openLibraryDb(libraryRoot: string): Database.Database {
  const root = path.resolve(libraryRoot);
  if (activeDb && activeRoot === root) return activeDb;
  closeLibraryDb();
  const dbPath = indexDbPath(root);
  mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  try {
    prepareLibraryWriter(db);
    // SQLite cannot change FK enforcement inside the migration transaction.
    db.pragma('foreign_keys = OFF');
    db.transaction(() => {
      db.exec(SCHEMA_SQL);
      migrateLibraryDbSchema(db);
    })();
    db.pragma('foreign_keys = ON');
    ensureShuffleSqlFunctions(db);
  } catch (error) {
    db.close();
    throw error;
  }
  activeDb = db;
  activeRoot = root;
  return db;
}

/**
 * Отдельное соединение без смены global `activeDb`.
 * Для чтения счётчиков по нескольким библиотекам (list-libraries).
 */
export function withLibraryDbReadonly<T>(libraryRoot: string, fn: (db: Database.Database) => T): T | null {
  const root = path.resolve(libraryRoot);
  if (activeDb && activeRoot === root) {
    return fn(activeDb);
  }
  const dbPath = indexDbPath(root);
  try {
    if (!existsSync(dbPath) && !existsSync(flatIndexDbPath(root))) return null;
  } catch {
    return null;
  }
  let db: Database.Database;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
  } catch {
    try {
      db = new Database(flatIndexDbPath(root), { readonly: true, fileMustExist: true });
    } catch {
      return null;
    }
  }
  try {
    db.pragma('trusted_schema = OFF');
    db.pragma('foreign_keys = ON');
    return fn(db);
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

export function getActiveLibraryRoot(): string | null {
  return activeRoot;
}

/** Сохраняет активное соединение, если `fn` открывает другую библиотеку через `openLibraryDb`. */
export async function withPreservedActiveDb<T>(fn: () => Promise<T>): Promise<T> {
  const previous = activeRoot;
  try {
    return await fn();
  } finally {
    if (previous) {
      try {
        openLibraryDb(previous);
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Отдельное соединение без смены global `activeDb`.
 * Для записи skip/служебных таблиц в неактивную библиотеку контейнера.
 */
export function withLibraryDb<T>(libraryRoot: string, fn: (db: Database.Database) => T): T | null {
  const root = path.resolve(libraryRoot);
  if (activeDb && activeRoot === root) {
    return fn(activeDb);
  }
  const dbPath = indexDbPath(root);
  try {
    if (!existsSync(dbPath) && !existsSync(flatIndexDbPath(root))) return null;
  } catch {
    return null;
  }
  let db: Database.Database;
  try {
    db = new Database(dbPath, { fileMustExist: true });
  } catch {
    try {
      db = new Database(flatIndexDbPath(root), { fileMustExist: true });
    } catch {
      return null;
    }
  }
  try {
    prepareLibraryWriter(db);
    return fn(db);
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

export function getLibraryDb(): Database.Database | null {
  return activeDb;
}

export function closeLibraryDb(): void {
  if (activeDb) {
    try {
      activeDb.close();
    } catch {
      /* ignore */
    }
    activeDb = null;
    activeRoot = null;
  }
}

export function libraryUsesNewStorage(libraryRoot: string): boolean {
  try {
    const fs = require('fs') as typeof import('fs');
    const root = path.resolve(libraryRoot);
    return fs.existsSync(indexDbPath(root)) || fs.existsSync(flatIndexDbPath(root));
  } catch {
    return false;
  }
}
