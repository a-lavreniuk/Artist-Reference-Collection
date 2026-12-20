import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArcAnimatedModalHost } from '../../motion';
import FloatingModalPanel from '../layout/FloatingModalPanel';
import { hydrateArcNavbarIcons } from '../layout/navbarIconHydrate';

export default function AutoImportDialog({
  id, title, onClose, busy, children, actions, tabs, activeTab, onTabChange, blockClose
}: {
  id: string;
  title: string;
  onClose: () => void;
  busy?: boolean;
  blockClose?: boolean;
  tabs?: Array<{ id: string; label: string }>;
  activeTab?: string;
  onTabChange?: (id: string) => void;
  children: ReactNode;
  actions: (close: () => void) => ReactNode;
}) {
  const titleId = useId();
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (panel.current) void hydrateArcNavbarIcons(panel.current);
  }, [activeTab]);
  function close() {
    if (!busy && !blockClose) onClose();
  }
  return createPortal(
    <ArcAnimatedModalHost onClose={close} closeDisabled={busy || blockClose} hostClassName="arc-modal-host--nested">
      {({ requestClose }) => (
        <FloatingModalPanel ref={panel} panelId={id} className="arc-modal arc-auto-import-modal"
          defaultWidth={480} role="dialog" aria-modal="true" aria-label={tabs ? title : undefined} aria-labelledby={tabs ? undefined : titleId}
          data-auto-import-dialog={id}
          data-elevation="raised" data-input-size="m" data-btn-size="s">
          <header className={`arc-modal__header arc-modal__header--${tabs ? 'tabs' : 'title'}`}>
            {tabs ? (
              <div className="arc-modal__header-tabs tabs" role="tablist" aria-label={title}>
                {tabs.map((tab) => <button key={tab.id} type="button" role="tab"
                  className={`tab-button${activeTab === tab.id ? ' is-active' : ''}`}
                  aria-selected={activeTab === tab.id} aria-controls={`${titleId}-panel`}
                  id={`${titleId}-${tab.id}`} onClick={() => onTabChange?.(tab.id)}>{tab.label}</button>)}
              </div>
            ) : <h3 className="arc-modal__title" id={titleId}>{title}</h3>}
            <button type="button" className="arc-modal__close" aria-label="Закрыть" onClick={requestClose} disabled={busy}>
              <span className="tab-icon arc-icon-close" aria-hidden="true" />
            </button>
          </header>
          <div className="arc-modal__body">
            <div className={`arc-modal__slot arc-auto-import-modal-content${tabs ? ' arc-auto-import-tab-content' : ''}`}
              role={tabs ? 'tabpanel' : undefined} id={tabs ? `${titleId}-panel` : undefined}
              aria-labelledby={tabs ? `${titleId}-${activeTab}` : undefined}>{children}</div>
          </div>
          <footer className="arc-modal__footer arc-modal__footer--actions-2">{actions(requestClose)}</footer>
        </FloatingModalPanel>
      )}
    </ArcAnimatedModalHost>,
    document.body
  );
}
