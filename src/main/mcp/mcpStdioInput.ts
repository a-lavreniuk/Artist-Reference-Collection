import { Socket } from 'node:net';
import type { Readable } from 'node:stream';

/** Electron on Windows may supply an empty Readable even when fd 0 is a live pipe. */
export function mcpStdioInput(
  stdin: Readable & { fd?: number } = process.stdin,
  platform: NodeJS.Platform = process.platform
): Readable {
  if (platform !== 'win32' || stdin.fd != null) return stdin;
  return new Socket({ fd: 0, readable: true, writable: false });
}
