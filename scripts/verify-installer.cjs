const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { load } = require('js-yaml');
const { version } = require('../package.json');

async function verify(dir) {
  const meta = load(fs.readFileSync(path.join(dir, 'latest.yml'), 'utf8'));
  const name = 'ARC Setup ' + version + '.exe';
  const installer = path.join(dir, name);
  assert.equal(meta.version, version);
  assert.equal(meta.files.length, 1);
  const [file] = meta.files;
  for (const url of [meta.path, file.url]) assert.ok([name, name.replaceAll(' ', '-')].includes(url), 'Unexpected installer URL');
  assert.equal(file.size, fs.statSync(installer).size);
  assert.ok(fs.statSync(installer + '.blockmap').size > 0);
  const hash = createHash('sha512');
  for await (const chunk of fs.createReadStream(installer)) hash.update(chunk);
  const digest = hash.digest('base64');
  assert.equal(file.sha512, digest);
  assert.equal(meta.sha512, digest);
  console.log('Verified installer name, size and SHA-512 for ARC ' + version);
}
verify(process.argv[2] || 'dist-electron').catch(error => { console.error(error); process.exitCode = 1; });
