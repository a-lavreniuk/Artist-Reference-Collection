import { copyFile, constants, lstat, readFile, rename, rm } from 'fs/promises';
import path from 'path';
import type { CardJsonV1 } from './types';
import { atomicWriteJsonFile, ensureLibraryDirectory } from './atomicWrite';

export const CARDS_DIR = 'cards';
export const CARD_JSON_FILENAME = 'card.json';
export const CARD_META_DIR = 'Meta';
export const CARD_FRAMES_DIR = 'frames';
const MAX_CARD_ID_LENGTH = 128;

/** id карточки — один сегмент пути: без разделителей и переходов вверх. */
export function isPlainCardId(cardId: string): boolean {
  if (typeof cardId !== 'string') return false;
  if (cardId.length === 0 || cardId.length > MAX_CARD_ID_LENGTH) return false;
  if (/[. ]$/.test(cardId) || /^(?:con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\.|$)/i.test(cardId)) return false;
  if (/[\\/\0:]/.test(cardId)) return false;
  return true;
}

export function cardDirRelative(cardId: string): string {
  return `${CARDS_DIR}/${cardId}`;
}

export function cardDirAbs(libraryRoot: string, cardId: string): string {
  if (!isPlainCardId(cardId)) {
    throw new Error('Некорректный идентификатор карточки');
  }
  const root = path.resolve(libraryRoot);
  const cardsRoot = path.resolve(root, CARDS_DIR);
  const dir = path.resolve(cardsRoot, cardId);
  const rel = path.relative(cardsRoot, dir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Некорректный идентификатор карточки');
  }
  return dir;
}

export function cardMetaDirRelative(cardId: string): string {
  return `${cardDirRelative(cardId)}/${CARD_META_DIR}`;
}

export function cardMetaDirAbs(libraryRoot: string, cardId: string): string {
  return path.join(cardDirAbs(libraryRoot, cardId), CARD_META_DIR);
}

export function cardJsonAbs(libraryRoot: string, cardId: string): string {
  return path.join(cardMetaDirAbs(libraryRoot, cardId), CARD_JSON_FILENAME);
}

function cardJsonAbsLegacy(libraryRoot: string, cardId: string): string {
  return path.join(cardDirAbs(libraryRoot, cardId), CARD_JSON_FILENAME);
}

export function originalRelPath(cardId: string, ext: string): string {
  const e = ext.startsWith('.') ? ext : `.${ext}`;
  return `${cardDirRelative(cardId)}/original${e}`;
}

export function thumbSRelPath(cardId: string): string {
  return `${cardMetaDirRelative(cardId)}/thumb_s.webp`;
}

export function thumbMRelPath(cardId: string): string {
  return `${cardMetaDirRelative(cardId)}/thumb_m.webp`;
}

export function thumbLRelPath(cardId: string): string {
  return `${cardMetaDirRelative(cardId)}/thumb_l.webp`;
}

export function thumbSAbs(libraryRoot: string, cardId: string): string {
  return path.join(cardMetaDirAbs(libraryRoot, cardId), 'thumb_s.webp');
}

export function thumbMAbs(libraryRoot: string, cardId: string): string {
  return path.join(cardMetaDirAbs(libraryRoot, cardId), 'thumb_m.webp');
}

export function thumbLAbs(libraryRoot: string, cardId: string): string {
  return path.join(cardMetaDirAbs(libraryRoot, cardId), 'thumb_l.webp');
}

export function framesDirAbs(libraryRoot: string, cardId: string): string {
  return path.join(cardMetaDirAbs(libraryRoot, cardId), CARD_FRAMES_DIR);
}

export function framesRelPath(cardId: string, fileName: string): string {
  return `${cardMetaDirRelative(cardId)}/${CARD_FRAMES_DIR}/${fileName}`;
}

export function cardTempAbs(libraryRoot: string, cardId: string, fileName: string): string {
  return path.join(cardMetaDirAbs(libraryRoot, cardId), fileName);
}

export async function ensureCardDir(libraryRoot: string, cardId: string): Promise<string> {
  const dir = cardDirAbs(libraryRoot, cardId);
  await ensureLibraryDirectory(libraryRoot, dir);
  return dir;
}

export async function ensureCardMetaDir(libraryRoot: string, cardId: string): Promise<string> {
  const dir = cardMetaDirAbs(libraryRoot, cardId);
  await ensureLibraryDirectory(libraryRoot, dir);
  return dir;
}

export async function copyOriginalToCard(
  libraryRoot: string,
  cardId: string,
  sourceAbs: string,
  ext: string
): Promise<{ originalAbs: string; originalRel: string }> {
  const dir = await ensureCardDir(libraryRoot, cardId);
  const e = ext.startsWith('.') ? ext : `.${ext}`;
  if (!/^\.[a-z0-9]+$/i.test(e)) throw Error('Invalid media extension');
  const originalAbs = path.join(dir, `original${e}`);
  await copyFile(sourceAbs, originalAbs, constants.COPYFILE_EXCL);
  const originalRel = originalRelPath(cardId, e);
  return { originalAbs, originalRel };
}

export async function moveOriginalToCard(
  libraryRoot: string,
  cardId: string,
  sourceAbs: string,
  ext: string
): Promise<{ originalAbs: string; originalRel: string }> {
  const dir = await ensureCardDir(libraryRoot, cardId);
  const e = ext.startsWith('.') ? ext : `.${ext}`;
  if (!/^\.[a-z0-9]+$/i.test(e)) throw Error('Invalid media extension');
  const originalAbs = path.join(dir, `original${e}`);
  await rename(sourceAbs, originalAbs);
  const originalRel = originalRelPath(cardId, e);
  return { originalAbs, originalRel };
}

export async function writeCardJson(libraryRoot: string, card: CardJsonV1): Promise<void> {
  if (card.automaticTagIds) {
    card.automaticTagIds = card.automaticTagIds.filter(id => card.tagIds.includes(id));
    if (!card.automaticTagIds.length) delete card.automaticTagIds;
  }
  await atomicWriteJsonFile(libraryRoot, cardJsonAbs(libraryRoot, card.id), card);
}

async function isCardDirectory(root: string, dir: string): Promise<boolean> {
  let current = root;
  for (const part of path.relative(root, dir).split(path.sep)) {
    current = path.join(current, part);
    try {
      const stat = await lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Invalid card directory');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }
  return true;
}

export async function readCardJson(libraryRoot: string, cardId: string): Promise<CardJsonV1 | null> {
  const tryRead = async (abs: string): Promise<CardJsonV1 | null> => {
    try {
      if (!await isCardDirectory(libraryRoot, path.dirname(abs)) || !(await lstat(abs)).isFile()) return null;
      const raw = await readFile(abs, 'utf8');
      return JSON.parse(raw) as CardJsonV1;
    } catch {
      return null;
    }
  };
  return (await tryRead(cardJsonAbs(libraryRoot, cardId))) ?? (await tryRead(cardJsonAbsLegacy(libraryRoot, cardId)));
}

export async function deleteCardFolder(libraryRoot: string, cardId: string): Promise<void> {
  const dir = cardDirAbs(libraryRoot, cardId);
  if (!await isCardDirectory(libraryRoot, dir)) return;
  await rm(dir, { recursive: true, force: true });
}

export function cardJsonExistsSync(libraryRoot: string, cardId: string): boolean {
  try {
    const fs = require('fs') as typeof import('fs');
    return fs.existsSync(cardJsonAbs(libraryRoot, cardId)) || fs.existsSync(cardJsonAbsLegacy(libraryRoot, cardId));
  } catch {
    return false;
  }
}
