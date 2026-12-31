import { useEffect, useRef, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import { isContextMenuOpen } from '../shortcuts/shortcutGuards';

function topModal(): Element | null {
  const hosts = Array.from(document.querySelectorAll('[data-arc-dismiss-layer]'));
  const layer = (host: Element) => Number.parseInt(getComputedStyle(host).zIndex, 10) || 0;
  return hosts.reduce<Element | null>((top, host) => {
    if (!host.getClientRects().length) return top;
    return !top || top.contains(host) || layer(host) >= layer(top) ? host : top;
  }, null);
}

// Opt in per action and per text field. Search, multiline fields, menus and
// focused controls keep their own keyboard behavior.
function confirmModal(host: HTMLElement, event: KeyboardEvent) {
  const target = event.target;
  if (target instanceof HTMLElement && host.contains(target)) {
    if (target.isContentEditable || target.closest('button, a, textarea, select, [role="combobox"], [role="listbox"], [role="button"], [aria-expanded="true"]')) return;
    if (target instanceof HTMLInputElement && !target.hasAttribute('data-modal-submit')) return;
  } else if (target instanceof HTMLElement && target !== document.body && target !== document.documentElement) {
    // Don't activate the control that opened the dialog a second time.
    if (target.closest('[role="menu"], [role="listbox"], [role="status"]')) return;
    if (!target.closest('[data-arc-dismiss-layer]') && target.closest('[role="dialog"], [contenteditable], input, textarea, select')) return;
    event.preventDefault();
  }
  const actions = Array.from(host.querySelectorAll<HTMLButtonElement>('button[data-modal-default]'))
    .filter(button => button.closest('[data-arc-dismiss-layer]') === host && button.getClientRects().length);
  if (actions.length !== 1) return;
  const [action] = actions;
  if (action.matches(':disabled, [aria-disabled="true"]')) return;
  event.preventDefault();
  action.click();
}

export function useModalDismiss(hostRef: RefObject<HTMLElement | null>, close: () => void, disabled: boolean) {
  const pointer = useRef<number | null>(null);
  const completed = useRef(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' && event.key !== 'Enter') return;
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (disabled || !hostRef.current || isContextMenuOpen() || topModal() !== hostRef.current) return;
      if (event.key === 'Enter') return confirmModal(hostRef.current, event);
      event.preventDefault();
      close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close, disabled, hostRef]);

  // Chromium can send click to the common ancestor of two different targets.
  // Capture both ends even when the panel stops propagation during a drag.
  return {
    'data-arc-dismiss-layer': '',
    onPointerDownCapture(event: PointerEvent<HTMLDivElement>) {
      completed.current = false;
      pointer.current = !disabled && event.isPrimary && event.button === 0 && event.target === event.currentTarget
        ? event.pointerId : null;
    },
    onPointerUpCapture(event: PointerEvent<HTMLDivElement>) {
      completed.current = pointer.current === event.pointerId && event.target === event.currentTarget;
      pointer.current = null;
    },
    onPointerCancelCapture() {
      pointer.current = null;
      completed.current = false;
    },
    onClick(event: MouseEvent<HTMLDivElement>) {
      const dismiss = completed.current && event.target === event.currentTarget;
      completed.current = false;
      if (dismiss && !disabled && hostRef.current && topModal() === hostRef.current) close();
    }
  };
}
