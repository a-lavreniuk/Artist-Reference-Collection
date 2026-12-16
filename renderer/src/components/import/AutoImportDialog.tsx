import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArcAnimatedModalHost } from '../../motion';
import FloatingModalPanel from '../layout/FloatingModalPanel';
import { hydrateArcNavbarIcons } from '../layout/navbarIconHydrate';

export default function AutoImportDialog({
  id, title, onClose, busy, children, actions
}: {
  id: string;
  title: string;
  onClose: () => void;
  busy?: boolean;
  children: ReactNode;
  actions: (close: () => void) => ReactNode;
}) {
  const titleId = useId();
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (panel.current) void hydrateArcNavbarIcons(panel.current);
  }, []);
  function close() {
    if (!busy) onClose();
  }
  return createPortal(
    <ArcAnimatedModalHost onClose={close} closeDisabled={busy} hostClassName="arc-modal-host--nested">
      {({ requestClose }) => (
        <FloatingModalPanel ref={panel} panelId={id} className="arc-modal arc-auto-import-modal"
          defaultWidth={480} role="dialog" aria-modal="true" aria-labelledby={titleId}
          data-auto-import-dialog={id}
          data-elevation="raised" data-input-size="s" data-btn-size="s">
          <header className="arc-modal__header arc-modal__header--title">
            <h3 className="arc-modal__title" id={titleId}>{title}</h3>
            <button type="button" className="arc-modal__close" aria-label="Закрыть" onClick={requestClose} disabled={busy}>
              <span className="tab-icon arc-icon-close" aria-hidden="true" />
            </button>
          </header>
          <div className="arc-modal__body">
            <div className="arc-modal__slot arc-auto-import-modal-content">{children}</div>
          </div>
          <footer className="arc-modal__footer arc-modal__footer--actions-3">{actions(requestClose)}</footer>
        </FloatingModalPanel>
      )}
    </ArcAnimatedModalHost>,
    document.body
  );
}
