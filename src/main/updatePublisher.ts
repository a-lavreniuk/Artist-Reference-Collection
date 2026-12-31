import { readFileSync } from 'fs';
import path from 'path';

// electron-updater skips Windows signature verification when publisherName is absent.
export function hasWindowsPublisher(resources: string): boolean {
  try {
    const yaml = require('js-yaml') as { load: (text: string) => { publisherName?: unknown } };
    const { publisherName } = yaml.load(readFileSync(path.join(resources, 'app-update.yml'), 'utf8'));
    const names = Array.isArray(publisherName) ? publisherName : [publisherName];
    return names.length > 0 && names.every(name => typeof name === 'string' && name.trim().length > 0);
  } catch {
    return false;
  }
}
