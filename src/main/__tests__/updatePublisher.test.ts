import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { hasWindowsPublisher } from '../updatePublisher';

it('requires a nonempty publisher for every Windows update identity', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'arc-update-policy-'));
  try {
    expect(hasWindowsPublisher(root)).toBe(false);
    for (const [yaml, expected] of [
      ['provider: github', false], ['publisherName: []', false], ['publisherName: [ARC, null]', false],
      ['publisherName: [', false], ['publisherName: "  "', false], ['publisherName: ARC', true],
      ['publisherName: [ARC, ARC2]', true]
    ] as const) {
      writeFileSync(path.join(root, 'app-update.yml'), yaml);
      expect(hasWindowsPublisher(root)).toBe(expected);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
