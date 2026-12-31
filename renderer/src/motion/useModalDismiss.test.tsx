import type { MouseEvent, PointerEvent } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { useModalDismiss } from './useModalDismiss';

afterEach(() => { vi.unstubAllGlobals(); });

function setup() {
  const close = vi.fn();
  const host = { getClientRects: () => [{}], contains: () => true } as unknown as HTMLDivElement;
  const layers = [host];
  vi.stubGlobal('document', { querySelectorAll: () => layers });
  const panel = {} as HTMLDivElement;
  let handlers!: ReturnType<typeof useModalDismiss>;
  function Probe() {
    handlers = useModalDismiss({ current: host }, close, false);
    return null;
  }
  renderToString(<Probe />);
  const pointer = (target: HTMLDivElement, pointerId = 1) =>
    ({ target, currentTarget: host, pointerId, button: 0, isPrimary: true }) as PointerEvent<HTMLDivElement>;
  const click = () => handlers.onClick({ target: host, currentTarget: host } as MouseEvent<HTMLDivElement>);
  return { handlers, close, click, layers, inside: pointer(panel), outside: pointer(host), other: pointer(host, 2) };
}

it('ignores a backdrop click synthesized after crossing the panel boundary in either direction', () => {
  const { handlers, close, click, inside, outside } = setup();
  for (const [down, up] of [[inside, outside], [outside, inside]]) {
    handlers.onPointerDownCapture(down);
    handlers.onPointerUpCapture(up);
    click();
  }
  expect(close).not.toHaveBeenCalled();
  handlers.onPointerDownCapture(outside);
  handlers.onPointerUpCapture(outside);
  click();
  click();
  expect(close).toHaveBeenCalledTimes(1);
});

it('ignores cancelled and mismatched pointers', () => {
  const { handlers, close, click, outside, other } = setup();
  handlers.onPointerDownCapture(outside);
  handlers.onPointerCancelCapture();
  handlers.onPointerUpCapture(outside);
  click();
  handlers.onPointerDownCapture(outside);
  handlers.onPointerUpCapture(other);
  click();
  expect(close).not.toHaveBeenCalled();
});

it('does not close the parent when its backdrop is exposed behind a nested modal', () => {
  const { handlers, close, click, outside, layers } = setup();
  layers.push({ ...layers[0] });
  handlers.onPointerDownCapture(outside);
  handlers.onPointerUpCapture(outside);
  click();
  expect(close).not.toHaveBeenCalled();
});
