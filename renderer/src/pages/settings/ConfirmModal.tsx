import { useLayoutEffect, useRef } from 'react';
import { ArcAnimatedModalHost } from '../../motion';
import FloatingModalPanel from '../../components/layout/FloatingModalPanel';
import { hydrateArcNavbarIcons } from '../../components/layout/navbarIconHydrate';

type Props = {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  secondaryLabel?: string;
  confirmVariant?: 'primary' | 'danger';
  onConfirm: () => void;
  onCancel: () => void;
  onSecondary?: () => void;
};

export default function ConfirmModal({
  title,
  message,
  confirmLabel,
  cancelLabel = 'Отмена',
  secondaryLabel,
  confirmVariant = 'primary',
  onConfirm,
  onCancel,
  onSecondary
}: Props) {
  const hostRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    if (hostRef.current) void hydrateArcNavbarIcons(hostRef.current);
  }, [title, message]);

  const confirmClass = confirmVariant === 'danger' ? 'btn btn-danger btn-ds btn-s' : 'btn btn-brand btn-ds btn-s';

  return (
    <ArcAnimatedModalHost onClose={onCancel}>
      {({ requestClose }) => (
        <FloatingModalPanel
          ref={hostRef}
          panelId="settings-confirm-modal"
          className="arc-modal"
          data-elevation="raised"
          data-input-size="m"
          data-btn-size="s"
          role="dialog"
          aria-modal="true"
          aria-labelledby="arcConfirmTitle"
          onClick={(e) => e.stopPropagation()}
        >
          <header className="arc-modal__header arc-modal__header--title">
            <h3 className="arc-modal__title" id="arcConfirmTitle">
              {title}
            </h3>
            <button type="button" className="arc-modal__close" aria-label="Закрыть" onClick={requestClose}>
              <span className="tab-icon arc-icon-close" aria-hidden="true" />
            </button>
          </header>
          <div className="arc-modal__body">
            <div className="arc-modal__slot">
              <p className="arc-modal__slot-text">{message}</p>
            </div>
          </div>
          <footer className="arc-modal__footer arc-modal__footer--actions-2">
            <button type="button" className="btn btn-outline btn-ds btn-s" onClick={requestClose}>
              <span className="btn-ds__value">{cancelLabel}</span>
            </button>
            {secondaryLabel && onSecondary ? (
              <button type="button" className="btn btn-secondary btn-ds btn-s" onClick={onSecondary}>
                <span className="btn-ds__value">{secondaryLabel}</span>
              </button>
            ) : null}
            <button type="button" data-modal-default={confirmVariant === 'primary' && !(secondaryLabel && onSecondary) ? '' : undefined} className={confirmClass} onClick={onConfirm}>
              <span className="btn-ds__value">{confirmLabel}</span>
            </button>
          </footer>
        </FloatingModalPanel>
      )}
    </ArcAnimatedModalHost>
  );
}
