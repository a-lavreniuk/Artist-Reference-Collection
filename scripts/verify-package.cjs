const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const asar = require('@electron/asar');
const { FuseV1Options, getCurrentFuseWire } = require('@electron/fuses');
const { mainFiles } = require('./package-main.cjs');

async function verify(bundle) {
  const mac = bundle.endsWith('.app');
  const exe = mac ? bundle : path.join(bundle, 'ARC.exe');
  const resources = path.join(bundle, mac ? 'Contents/Resources' : 'resources');
  const wire = await getCurrentFuseWire(exe);
  assert.equal(wire.version, '1');
  for (const [name, enabled] of Object.entries({
    RunAsNode: false, EnableNodeOptionsEnvironmentVariable: false, EnableNodeCliInspectArguments: false,
    EnableEmbeddedAsarIntegrityValidation: true, OnlyLoadAppFromAsar: true
  })) assert.equal(wire[FuseV1Options[name]], enabled ? 49 : 48, name);

  const archive = path.join(resources, 'app.asar');
  const files = asar.listPackage(archive).map(file => file.replaceAll('\\', '/').replace(/^\//, ''));
  const expected = [...mainFiles(), 'preload/index.js'];
  for (const file of expected) {
    assert.ok(files.includes(file), 'Missing ' + file);
    assert.ok(asar.extractFile(archive, path.normalize(file)).equals(fs.readFileSync(file)), 'Unexpected content in ' + file);
  }
  assert.ok(files.includes('renderer/dist/index.html'));
  const extras = files.filter(file => /^(main|preload)\/.+\.js$/.test(file) && !expected.includes(file));
  assert.deepEqual(extras, []);
  const blocked = /(?:^|\/)(?:\.env(?:\..*)?|__tests__)$|\.(?:test\.js|spec\.js|map|pfx|p12|key|pem|sqlite3?|db|gguf)$/i;
  assert.deepEqual(files.filter(file => blocked.test(file)), []);
  for (const file of fs.readdirSync(resources, { recursive: true })) {
    if (!file.includes('app.asar.unpacked')) assert.ok(!blocked.test(file.replaceAll('\\', '/')), file);
  }
  console.log('Verified Electron fuses and ' + files.length + ' archive entries in ' + bundle);
}

const bundles = process.argv.slice(2);
if (!bundles.length) throw Error('Expected win-unpacked or ARC.app path');
Promise.all(bundles.map(verify)).catch(error => { console.error(error); process.exitCode = 1; });
