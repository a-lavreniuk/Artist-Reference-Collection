import { useEffect, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useAutoImportSnapshot, useAutoImportSubscription } from '../../hooks/useAutoImportSnapshot';
import { ARC_CARDS_CHANGED_EVENT } from '../../services/db';
import { dismissAppNotification, showAppNotification } from '../../services/notificationService';

const REVIEW_NOTIFICATION_ID = 'arc-auto-import-review';
const SETTINGS_PATH = '/settings/auto-import';

export default function AutoImportHost({ children }: { children: ReactNode }) {
  useAutoImportSubscription();
  const snapshot = useAutoImportSnapshot();
  const { pathname } = useLocation();
  const pending = snapshot?.enabled
    ? snapshot.folders.reduce((sum, folder) => sum + (folder.enabled && folder.available ? folder.pending : 0), 0)
    : 0;
  const sourceCount = snapshot?.sourceRequests.reduce((sum, request) => sum + request.count, 0) ?? 0;
  const pausedForSpace = snapshot?.waitingForSpace ?? false;

  useEffect(() => window.arc?.onAutoImportCardsChanged?.(() => {
    window.dispatchEvent(new Event(ARC_CARDS_CHANGED_EVENT));
  }), []);

  useEffect(() => {
    if (pathname === SETTINGS_PATH || (!pending && !sourceCount && !pausedForSpace)) {
      dismissAppNotification(REVIEW_NOTIFICATION_ID);
      return;
    }
    const message = pausedForSpace
      ? 'Автоимпорт приостановлен. Освободите место в библиотеке'
      : pending ? `Автоимпорт: готово к добавлению — ${pending}` : `Автоимпорт: исходников для проверки — ${sourceCount}`;
    showAppNotification({
      id: REVIEW_NOTIFICATION_ID,
      message,
      variant: 'info',
      prefKey: 'notifyAutoImport',
      navigateTo: SETTINGS_PATH,
      autoDismissMs: 0,
      withSound: false
    });
  }, [pathname, pending, sourceCount, pausedForSpace]);

  return children;
}
