import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { Socket } from 'node:net';
import { mcpStdioInput } from '../mcpStdioInput';

vi.mock('node:net', () => ({ Socket: vi.fn(function () { return new PassThrough(); }) }));

describe('MCP stdio input', () => {
  it('uses the client pipe when Electron gives Windows a placeholder stream', async () => {
    const placeholder = new PassThrough();
    placeholder.end();
    const input = mcpStdioInput(placeholder, 'win32');
    expect(Socket).toHaveBeenCalledWith({ fd: 0, readable: true, writable: false });
    const pipe = vi.mocked(Socket).mock.results[0].value as PassThrough;
    pipe.end('{"method":"initialize"}\n');
    let received = '';
    for await (const chunk of input) received += chunk;
    expect(JSON.parse(received).method).toBe('initialize');
  });

  it('preserves working stdin including a real descriptor zero', () => {
    const input = Object.assign(new PassThrough(), { fd: 0 });
    expect(mcpStdioInput(input, 'win32')).toBe(input);
    const stream = new PassThrough();
    expect(mcpStdioInput(stream, 'darwin')).toBe(stream);
    expect(mcpStdioInput(stream, 'linux')).toBe(stream);
  });
});
