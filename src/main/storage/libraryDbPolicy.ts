import type Database from 'better-sqlite3';
import { STORAGE_SCHEMA_VERSION } from './types';

/** Apply before enabling WAL or writing through any library connection. */
export function prepareLibraryWriter(db: Database.Database): void {
  db.pragma('trusted_schema = OFF');
  if (Number(db.pragma('user_version', { simple: true })) > STORAGE_SCHEMA_VERSION) {
    throw new Error('Для этой библиотеки нужна более новая версия ARC');
  }
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
}
