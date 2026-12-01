/**
 * Injectable time. Tests drive cache expiry, rate-limit refill and reconnect
 * backoff with a stub clock/scheduler so no test ever waits on a real timer.
 */

export interface Clock {
  /** Unix epoch milliseconds. */
  now(): number;
}

export interface Sleeper {
  sleep(ms: number): Promise<void>;
}

export interface Scheduler {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
};

export const systemSleeper: Sleeper = {
  sleep: (ms: number) =>
    new Promise<void>((resolve) => {
      globalThis.setTimeout(resolve, ms);
    }),
};

export const systemScheduler: Scheduler = {
  setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle: unknown) => globalThis.clearTimeout(handle as never),
};
