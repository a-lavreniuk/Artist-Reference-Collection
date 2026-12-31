import { useEffect, useRef } from 'react';
import type { gsap } from 'gsap';
import { ensureGsapSetup } from './gsapSetup';

export function useGsapContext(scope?: React.RefObject<Element | null>): gsap.Context {
  const ctxRef = useRef<gsap.Context | null>(null);

  useEffect(() => {
    const gsap = ensureGsapSetup();
    const scopeEl = scope?.current ?? undefined;
    ctxRef.current = gsap.context(() => undefined, scopeEl);
    return () => {
      ctxRef.current?.revert();
      ctxRef.current = null;
    };
  }, [scope]);

  return ctxRef.current!;
}
