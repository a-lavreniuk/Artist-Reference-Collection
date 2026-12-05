export async function openBugReportForm(): Promise<void> {
  window.dispatchEvent(new Event('arc:open-support'));
}
