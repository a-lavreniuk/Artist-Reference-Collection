let active = 0;
let waiters: Array<() => void> = [];

export function beginSearchActivity(): () => void {
  active++;
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    active--;
    if (active === 0) {
      const callbacks = waiters;
      waiters = [];
      callbacks.forEach(callback => callback());
    }
  };
}

export async function waitForSearchActivity(): Promise<void> {
  while (active > 0) await new Promise<void>(resolve => waiters.push(resolve));
}
