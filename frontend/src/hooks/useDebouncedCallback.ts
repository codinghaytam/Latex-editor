import { useEffect, useMemo, useRef } from "react";

export interface DebouncedController {
  /** Schedule (or reschedule) the callback after the delay. */
  (): void;
  /** Same as calling the controller directly. */
  run: () => void;
  /** Drop any pending invocation. */
  cancel: () => void;
  /** Run a pending invocation immediately. Returns true if one was pending. */
  flush: () => boolean;
  /** True while an invocation is scheduled. */
  pending: () => boolean;
}

/**
 * Debounce `fn` by `delayMs`. The returned controller is stable across renders
 * and always invokes the latest `fn`; the delay is read at schedule time.
 */
export function useDebouncedCallback(fn: () => void, delayMs: number): DebouncedController {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const delayRef = useRef(delayMs);
  delayRef.current = delayMs;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const controller = useMemo(() => {
    const cancel = () => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
    const run = () => {
      cancel();
      timer.current = setTimeout(() => {
        timer.current = null;
        fnRef.current();
      }, delayRef.current);
    };
    const flush = () => {
      if (!timer.current) return false;
      cancel();
      fnRef.current();
      return true;
    };
    const pending = () => timer.current !== null;
    const c = (() => run()) as DebouncedController;
    c.run = run;
    c.cancel = cancel;
    c.flush = flush;
    c.pending = pending;
    return c;
  }, []);

  useEffect(() => controller.cancel, [controller]);

  return controller;
}
