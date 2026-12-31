import { showAppNotification } from './notificationService';

export async function credentialAction(target: 'extension' | 'mcp', action: 'copy' | 'rotate') {
  try {
    if (await window.arc?.credentialAction(target, action)) return true;
  } catch {
    // Never surface storage errors or clipboard contents to the renderer.
  }
  showAppNotification({
    message: 'Не удалось получить доступ к секрету. Проверьте системное хранилище и перезапустите ARC.',
    variant: 'danger'
  });
  return false;
}
