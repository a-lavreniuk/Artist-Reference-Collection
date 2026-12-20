import { useLayoutEffect } from 'react';
import { useOverlayMotion } from '../../motion';
import { Loader } from '../loader';
import { hydrateArcNavbarIcons } from '../layout/navbarIconHydrate';

export type ImportQueueProgress = {
  current: number;
  total: number;
  etaMs: number | null;
  cancelling?: boolean;
};

type Props = {
  progress: ImportQueueProgress;
  onCancel: () => void;
  status?: string;
  onResume?: () => void;
  onPause?: () => void;
  paused?: boolean;
  busy?: boolean;
  hostClassName?: string;
};

/**
 * Toast прогресса ручного импорта.
 * Макет: ARC-2 Loader [712:4031] — спиннер + «Добавлено N из M карточек…» + btn-brand S «Отменить».
 */
export default function ImportQueueToast({ progress, onCancel, status: customStatus, onResume, onPause, paused, busy, hostClassName = '' }: Props) {
  const alertRef = useOverlayMotion<HTMLDivElement>(true, {
    preset: 'fade-slide-up'
  });

  const status = progress.cancelling
    ? 'Отмена после текущего файла…'
    : customStatus ?? `Добавлено ${progress.current} из ${progress.total} карточек…`;
  useLayoutEffect(() => {
    if (paused && alertRef.current) void hydrateArcNavbarIcons(alertRef.current);
  }, [paused, alertRef]);

  return (
    <div className={`demo-alert-host arc-import-queue-toast-host ${hostClassName}`} aria-live="polite" aria-atomic="true">
      <div
        ref={alertRef}
        className="arc-import-queue-toast arc-ui-kit-scope"
        role="status"
        data-btn-size="s"
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={progress.current}
        aria-label={status}
      >
        {paused
          ? <span className="arc-auto-import-toast-icon arc-icon-pause" data-arc-icon-size="m" aria-hidden="true" />
          : <Loader decorative size="inline" className="arc-import-queue-toast__loader" />}
        <p className="arc-import-queue-toast__message">{status}</p>
        {(onResume || onPause) && <button type="button" className="btn btn-outline btn-ds arc-auto-import-toast-outline"
          disabled={busy || progress.cancelling} onClick={onResume ?? onPause}>
          <span className="btn-ds__value">{onResume ? 'Продолжить' : 'Пауза'}</span>
        </button>}
        <button
          type="button"
          className="btn btn-brand btn-ds arc-import-queue-toast__cancel"
          disabled={busy || progress.cancelling}
          onClick={onCancel}
        >
          <span className="btn-ds__value">Отменить</span>
        </button>
      </div>
    </div>
  );
}
