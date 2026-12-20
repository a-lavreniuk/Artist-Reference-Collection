import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { appendHistory, clearHistory, readHistory } from '../libraryHistory';

it('preserves simultaneous auto-import and manual history entries in submission order', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'arc-history-test-'));
  try {
    const messages = Array.from({ length: 20 }, (_, index) =>
      index % 2 ? `Добавлена карточка ${index}` : `Автоимпорт: добавлено ${index}`);
    await Promise.all(messages.map((message) => appendHistory(root, message)));
    expect((await readHistory(root)).map(({ message }) => message)).toEqual([...messages].reverse());

    await Promise.all([
      appendHistory(root, 'До очистки'),
      clearHistory(root),
      appendHistory(root, 'После очистки')
    ]);
    expect((await readHistory(root)).map(({ message }) => message)).toEqual(['После очистки']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
