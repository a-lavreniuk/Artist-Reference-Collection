/* Exercises electron-updater against a disposable loopback HTTP server; never runs installers. */
const { app } = require('electron');
const { NsisUpdater } = require('electron-updater');
const { ElectronHttpExecutor } = require('electron-updater/out/electronHttpExecutor');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');

app.whenReady().then(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'arc-update-test-'));
  const payload = Buffer.from('local test installer, never executable');
  const hash = crypto.createHash('sha512').update(payload).digest('base64');
  let mode = 'ok';
  const server = http.createServer((req, res) => {
    if (mode === 'unavailable') { res.writeHead(503); res.end(); return; }
    if (req.url.startsWith('/latest.yml')) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ version: '2.0.0', files: [{ url: 'ARC-Setup-2.0.0.exe', sha512: hash, size: payload.length }], path: 'ARC-Setup-2.0.0.exe', sha512: hash, releaseDate: '2026-01-01T00:00:00Z' }));
    } else if (req.url.startsWith('/ARC-Setup-2.0.0.exe')) {
      res.writeHead(200, { 'Content-Length': payload.length, 'Content-Type': 'application/octet-stream' });
      if (mode === 'truncated') { res.write(payload.subarray(0, 5)); res.destroy(); }
      else res.end(mode === 'corrupt' ? Buffer.alloc(payload.length, 42) : payload);
    } else { res.writeHead(404); res.end(); }
  });
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const url = `http://127.0.0.1:${server.address().port}/`;
    for (mode of ['ok', 'corrupt', 'truncated', 'unavailable']) {
      const dir = path.join(root, mode);
      await fs.mkdir(dir, { recursive: true });
      const config = path.join(dir, 'app-update.yml');
      await fs.writeFile(config, `provider: generic\nurl: ${url}\nupdaterCacheDirName: arc-updater-test\n`);
      const adapter = { version: '1.0.0', name: 'ARC test', isPackaged: true, appUpdateConfigPath: config, userDataPath: dir, baseCachePath: dir, whenReady: async () => {}, relaunch() { throw Error('relaunch forbidden'); }, quit() { throw Error('quit forbidden'); }, onQuit() {} };
      const updater = new NsisUpdater(null, adapter);
      updater.httpExecutor = new ElectronHttpExecutor(() => { throw Error('Proxy authentication is not supported in this test'); });
      updater.setFeedURL({ provider: 'generic', url });
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
      updater.disableDifferentialDownload = true;
      updater.logger = null;
      updater.on('error', () => {});
      if (mode === 'unavailable') {
        let failed = false;
        try { await updater.checkForUpdates(); } catch { failed = true; }
        if (!failed) throw Error('Unavailable server was accepted');
        process.stdout.write('unavailable: rejected\n');
        continue;
      }
      const info = await updater.checkForUpdates();
      if (!info || info.updateInfo.version !== '2.0.0') throw Error(`Manifest failed: ${mode}`);
      let success = false;
      try { await updater.downloadUpdate(); success = true; } catch { /* expected for invalid transfers */ }
      if (success !== (mode === 'ok')) throw Error(`Unexpected download result: ${mode}`);
      process.stdout.write(`${mode}: ${success ? 'verified' : 'rejected'}\n`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
  app.exit(0);
}).catch((error) => { console.error(error); app.exit(1); });
