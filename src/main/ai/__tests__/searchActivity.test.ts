import { describe, expect, it } from 'vitest';
import { beginSearchActivity, waitForSearchActivity } from '../searchActivity';

describe('search priority during background analysis', () => {
  it('resumes analysis only after every search is finished', async () => {
    const first = beginSearchActivity(), second = beginSearchActivity();
    let ready = false;
    const waiting = waitForSearchActivity().then(() => { ready = true; });
    first();
    first();
    await Promise.resolve();
    expect(ready).toBe(false);
    second();
    await waiting;
    expect(ready).toBe(true);
  });
});
