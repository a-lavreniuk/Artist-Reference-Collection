import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { bindDevToolsShortcuts } from '../devTools';

describe('ARC inspector shortcuts', () => {
  it('only toggles the receiving window on the initial key press', () => {
    const contents = Object.assign(new EventEmitter(), {
      isDevToolsOpened: vi.fn(() => false),
      openDevTools: vi.fn(),
      closeDevTools: vi.fn()
    });
    bindDevToolsShortcuts({ webContents: contents } as unknown as Electron.BrowserWindow);
    const event = { preventDefault: vi.fn() };
    const send = (input: Partial<Electron.Input>) => {
      contents.emit('before-input-event', event, { type: 'keyDown', key: 'F12', ...input });
    };
    send({ key: 'i', control: true });
    send({ isAutoRepeat: true });
    send({ type: 'keyUp' });
    expect(event.preventDefault).not.toHaveBeenCalled();
    send({});
    expect(contents.openDevTools).toHaveBeenCalledOnce();
    contents.isDevToolsOpened.mockReturnValue(true);
    send({ key: 'Ш', code: 'KeyI', control: true, shift: true });
    expect(contents.closeDevTools).toHaveBeenCalledOnce();
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
  });
});
