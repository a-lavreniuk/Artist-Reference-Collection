import { useLayoutEffect, useRef } from 'react';
import { ArcAnimatedModalHost } from '../../motion';
import FloatingModalPanel from '../layout/FloatingModalPanel';
import { hydrateArcNavbarIcons } from '../layout/navbarIconHydrate';

type Props = {
  fileCount: number;
  onKeep: () => void;
  onTrashSources: () => void;
  sourcePath?: string;
  busy?: boolean;
  autoImport?: boolean;
};

export default function SourceFilesModal({ fileCount, onKeep, onTrashSources, sourcePath, busy, autoImport }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (hostRef.current) void hydrateArcNavbarIcons(hostRef.current);
  }, [fileCount]);

  return (
    <ArcAnimatedModalHost onClose={onKeep} closeDisabled={busy} hostClassName="arc-modal-host--nested">
      {({ requestClose }) => (
        <FloatingModalPanel
          ref={hostRef}
          panelId="source-files-modal"
          className="arc-modal"
          data-elevation="raised"
          data-input-size="s"
          data-btn-size="s"
          role="dialog"
          aria-modal="true"
          data-auto-import-sources={autoImport ? '' : undefined}
          aria-labelledby="arcSourceFilesTitle"
          onClick={(e) => e.stopPropagation()}
        >
          <header className="arc-modal__header arc-modal__header--title">
            <h3 className="arc-modal__title" id="arcSourceFilesTitle">
              Что делать с исходниками?
            </h3>
            <button type="button" className="arc-modal__close" aria-label="Закрыть" disabled={busy} onClick={requestClose}>
              <span className="tab-icon arc-icon-close" aria-hidden="true" />
            </button>
          </header>
          <div className="arc-modal__body">
            <div className="arc-modal__slot">
              <p className="arc-modal__slot-text">
                {autoImport
                  ? (fileCount === 1 ? 'Файл добавлен в ARC. Исходник остался на диске.'
                    : `Добавлено файлов: ${fileCount}. Исходники остались на диске.`)
                  : (fileCount === 1 ? 'Файл скопирован в библиотеку. Исходник остался на диске.'
                    : `${fileCount} файлов скопированы в библиотеку. Исходники остались на диске.`)}
              </p>
              {sourcePath && <p className="arc-modal__slot-text text-s hint arc-auto-import-path">{sourcePath}</p>}
            </div>
          </div>
          <footer className="arc-modal__footer arc-modal__footer--actions-3">
            <button type="button" className="btn btn-outline btn-ds btn-s" disabled={busy} onClick={requestClose}>
              <span className="btn-ds__value">Ничего не делать</span>
            </button>
            <div className="arc-modal__footer-right">
              <button type="button" className="btn btn-danger btn-ds btn-s" disabled={busy} onClick={onTrashSources}>
                <span className="btn-ds__value">Удалить исходники</span>
              </button>
            </div>
          </footer>
        </FloatingModalPanel>
      )}
    </ArcAnimatedModalHost>
  );
}
