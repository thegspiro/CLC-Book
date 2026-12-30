/** Tells whether the window that wrote a draft is still there, and who is busy with it. */

export type Release = () => void;

export interface Locks {
  /** For as long as this window works on it. The browser lets go when the window is gone. */
  hold: (id: string) => Promise<Release>;
  /** The same for someone else's, or null if that window is still there after `wait` ms. */
  claim: (id: string, wait: number) => Promise<Release | null>;
}

const nameOf = (id: string) => `clc.draft.${id}`;

function webLocks(locks: LockManager): Locks {
  const request = (id: string, options: LockOptions) =>
    new Promise<Release | null>((resolve, reject) => {
      const asked = locks.request(nameOf(id), options, (lock) => {
        if (lock === null) {
          resolve(null);
          return;
        }
        return new Promise<void>((release) => {
          resolve(release);
        });
      });
      asked.catch(reject);
    });
  return {
    hold: async (id) => (await request(id, {})) ?? (() => undefined),
    claim: (id, wait) =>
      wait === 0
        ? request(id, { ifAvailable: true })
        : request(id, { signal: AbortSignal.timeout(wait) }).catch(() => null),
  };
}

const BEAT_MS = 10_000;
/** Timers of a hidden window run once a minute at most. */
const GONE_AFTER_MS = 150_000;

/** For a browser without locks: a window says that it is there again and again. */
export function beats(): Locks {
  const isThere = (name: string) =>
    Date.now() - Number(localStorage.getItem(name) ?? 0) < GONE_AFTER_MS;
  /** What windows have left that ended without a word. */
  const clear = () => {
    for (const name of Object.keys(localStorage))
      if (name.startsWith(nameOf("")) && !isThere(name)) localStorage.removeItem(name);
  };
  // eslint-disable-next-line @typescript-eslint/require-await -- so that it never throws at once
  const hold = async (id: string): Promise<Release> => {
    const beat = (): void => {
      localStorage.setItem(nameOf(id), String(Date.now()));
    };
    const end = () => {
      localStorage.removeItem(nameOf(id));
    };
    clear();
    beat();
    const timer = setInterval(beat, BEAT_MS);
    window.addEventListener("pagehide", end);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pagehide", end);
      end();
    };
  };
  return {
    hold,
    claim: async (id, wait) => {
      const until = Date.now() + wait;
      while (isThere(nameOf(id))) {
        if (Date.now() >= until) return null;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return hold(id);
    },
  };
}

/** Some browsers now and then never answer. */
const PATIENCE_MS = 5_000;

/** The answer, or this instead if none comes. What comes later is given to `late`. */
function inTime<T>(asked: Promise<T>, ms: number, instead: T, late: (answer: T) => void) {
  return new Promise<T>((resolve) => {
    let isLate = false;
    const timer = setTimeout(() => {
      isLate = true;
      resolve(instead);
    }, ms);
    void asked.then((answer) => {
      clearTimeout(timer);
      if (isLate) late(answer);
      else resolve(answer);
    });
  });
}

export function browserLocks(): Locks {
  // Only missing where passkeys are missing too, such as at an address without https.
  const manager = (navigator as { locks?: LockManager }).locks;
  const locks = manager === undefined ? beats() : webLocks(manager);
  const none: Release = () => undefined;
  // Where neither works, an unsent text may be offered twice, which is better than not at all.
  return {
    hold: (id) => {
      const asked = locks.hold(id).catch(() => none);
      // One that comes late is still held until it is let go of.
      const letGo = () => {
        void asked.then((release) => {
          release();
        });
      };
      return inTime(asked, PATIENCE_MS, letGo, () => undefined);
    },
    // Without an answer another window may well have it.
    claim: (id, wait) =>
      inTime(
        locks.claim(id, wait).catch(() => none),
        wait + PATIENCE_MS,
        null,
        (release) => release?.(),
      ),
  };
}
