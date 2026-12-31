import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Report locations only. Never copy credential values into CI output.
const paths = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const patterns = [
  /(?:^|[^a-zA-Z0-9])(?:gh[pousr]_|github_pat_|glpat-|sk-|hf_|AIza|xox[baprs]-|AKIA|GOCSPX-)[\w-]{15,}/,
  /-----BEGIN [\w ]*PRIVATE KEY-----/,
  /(?:token|secret|api[_-]?key|password|authorization|accessKey)["']?\s*[:=]\s*["'][\w+/.=-]{16,}["']/i,
  /Bearer [a-z0-9._-]{16,}|https?:\/\/[^/\s:]+:[^/\s@]+@/i
];
let findings = 0;
for (const file of paths.split('\0').filter(Boolean)) {
  if (/(?:^|\/)(?:\.env(?:\..*)?|debug-[^/]+\.log)$|\.(?:pem|pfx|p12|key|db|sqlite3?)(?:-wal|-shm)?$/i.test(file) && !file.endsWith('.example')) {
    console.error('Unexpected tracked file:', file);
    findings++;
  }
  const bytes = readFileSync(file);
  if (bytes.includes(0)) continue;
  const lines = bytes.toString('utf8').split('\n');
  for (const [index, line] of lines.entries()) {
    if (patterns.some((pattern) => pattern.test(line))) {
      console.error('Possible secret at %s:%d', file, index + 1);
      findings++;
    }
  }
}
if (findings) process.exitCode = 1;
else console.log('Tracked files passed the credential checks.');
