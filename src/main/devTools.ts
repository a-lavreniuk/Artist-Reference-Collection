import type { BrowserWindow } from 'electron';

/** Keep inspector shortcuts local to ARC. Windows reserves F12 for the debugger. */
export function bindDevToolsShortcuts(win: BrowserWindow): void {
  const contents = win.webContents;
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat) return;
    const key = input.key.toLowerCase();
    const modifier = input.control || (process.platform === 'darwin' && input.meta);
    if (key !== 'f12' && !(modifier && input.shift && (key === 'i' || input.code === 'KeyI'))) return;
    event.preventDefault();
    if (contents.isDevToolsOpened()) {
      contents.closeDevTools();
    } else {
      contents.openDevTools({ mode: 'detach' });
    }
  });
}
