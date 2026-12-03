import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const notesPath = path.join(root, 'release-notes.json');
const rawDate = process.env.BUILD_DATE?.trim();
const buildDate = rawDate ? rawDate.slice(0, 10) : new Date().toISOString().slice(0, 10);

const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;
const notes = JSON.parse(await readFile(notesPath, 'utf8'));

if (!notes[version] || !Array.isArray(notes[version].changes) || notes[version].changes.length === 0 || notes[version].changes.some((change) => typeof change !== 'string' || !change.trim())) {
  throw new Error(`Добавьте описание изменений для версии ${version} в release-notes.json до сборки.`);
}
notes[version].buildDate = buildDate;

await writeFile(notesPath, `${JSON.stringify(notes, null, 2)}\n`, 'utf8');
console.log(`release-notes.json: ${version} → buildDate ${buildDate}`);
