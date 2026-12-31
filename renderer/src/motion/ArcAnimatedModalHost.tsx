import { useCallback, type ReactNode } from 'react';
import { useModalDismiss } from './useModalDismiss';
import { useMountOverlayMotion } from './useMountOverlayMotion';

type Props = {
  onClose: () => void;
  /** When true, Escape and backdrop dismiss are ignored. */
  closeDisabled?: boolean;
  className?: string;
  hostClassName?: string;
  children: (api: { requestClose: () => void }) => ReactNode;
};

/** Animated `.arc-modal-host` with exit tween before unmount. */
export default function ArcAnimatedModalHost({
  onClose,
  closeDisabled = false,
  className = 'arc-modal-host arc-floating-modal-host',
  hostClassName = '',
  children
}: Props) {
  const { hostRef, requestClose: requestCloseBase, render, closing } = useMountOverlayMotion(onClose);

  const requestClose = useCallback(() => {
    if (closeDisabled) return;
    requestCloseBase();
  }, [closeDisabled, requestCloseBase]);

  const dismiss = useModalDismiss(hostRef, requestClose, closeDisabled || closing);

  if (!render) return null;

  const rootClass = `${className}${hostClassName ? ` ${hostClassName}` : ''}`.trim();

  return (
    <div
      ref={hostRef as React.RefObject<HTMLDivElement>}
      className={rootClass}
      aria-hidden="false"
      data-closing={closing ? 'true' : undefined}
      style={{ willChange: 'opacity, transform' }}
      {...dismiss}
    >
      {children({ requestClose })}
    </div>
  );
}
