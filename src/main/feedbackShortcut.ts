import { arcIpc } from './arcIpc';
import { app, BrowserWindow, globalShortcut } from 'electron';

import { openBugReportForm, readBugReportFormUrl } from './feedback/bugReportLink';
import { FEEDBACK_ACCELERATOR } from './shared/shortcutAccelerators';
import { getDiagnosticSnapshot } from './feedback/diagnosticJournal';
import { submitSupportRequest, SUPPORT_POLICY_VERSION, type SupportRequest } from './feedback/supportSubmission';

let ipcRegistered = false;
let shortcutRegistered = false;
const diagnosticPreviews = new Map<number, Awaited<ReturnType<typeof getDiagnosticSnapshot>>>();

export function registerFeedbackShortcut(): void {
  unregisterFeedbackShortcut();

  if (
    !globalShortcut.register(FEEDBACK_ACCELERATOR, () => {
      BrowserWindow.getFocusedWindow()?.webContents.send('arc:support-open');
    })
  ) {
    shortcutRegistered = false;
    return;
  }

  shortcutRegistered = true;
}

export function unregisterFeedbackShortcut(): void {
  if (shortcutRegistered) {
    globalShortcut.unregister(FEEDBACK_ACCELERATOR);
    shortcutRegistered = false;
  }
}

export function registerFeedbackIpc(): void {
  if (ipcRegistered) return;
  ipcRegistered = true;

  arcIpc.handle('arc:bug-report-open', () => openBugReportForm());
  arcIpc.handle('arc:bug-report-get-url', () => readBugReportFormUrl());
  arcIpc.handle('arc:support-diagnostics', async (event) => {
    const snapshot = await getDiagnosticSnapshot(app.getPath('userData'));
    diagnosticPreviews.set(event.sender.id, snapshot);
    return snapshot;
  });
  arcIpc.handle('arc:support-submit', async (_event, input: Omit<SupportRequest, 'diagnostics'> & { includeDiagnostics: boolean }) => {
    if (!SUPPORT_POLICY_VERSION) return { ok: false, error: 'unavailable' };
    try {
      const diagnostics = input?.includeDiagnostics === true ? diagnosticPreviews.get(_event.sender.id) : null;
      if (input?.includeDiagnostics === true && !diagnostics) throw new Error('invalid_diagnostics');
      await submitSupportRequest({ ...input, diagnostics: diagnostics ?? null }, app.getVersion(), SUPPORT_POLICY_VERSION);
      diagnosticPreviews.delete(_event.sender.id);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'submission_failed' };
    }
  });
}

export function applyStoredFeedbackShortcut(): void {
  registerFeedbackShortcut();
}
