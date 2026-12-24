// The Back button closes what is open on top of a page before it leaves the page,
// and never throws away what was typed in it.
//
// While something is open there is one extra history entry on top of the page's own,
// with the same address. Back takes that entry off, which is the signal; closing in
// any other way takes it off again, so Back afterwards goes where it always did.

interface Guard {
  /** Of the history entry it stands on. The guards are in the order of the entries. */
  key: string;
  /** Back was pressed. True to stay open: the entry is put back. */
  onBack: () => boolean;
  /** It is a picker over a form: Back closes it first, also when the form under it only
   *  starts to watch while it is open. */
  over: boolean;
  armed: boolean;
  released: boolean;
}

type GuardBack = (onBack: () => boolean, options?: { over?: boolean }) => () => Promise<void>;

function watch(win: Window): GuardBack {
  const guards: Guard[] = [];
  let count = 0;

  // `history.back()` finishes later, and an entry pushed meanwhile would be the one
  // it takes off. So every change to the history waits for the one before it.
  let queue: Promise<void> = Promise.resolve();
  // One that fails (Safari refuses many entries in a short time) doesn't stop those after it.
  const next = (step: () => void | Promise<void>) => (queue = queue.then(step).catch((err: unknown) => console.error('The Back button could not be held or let go', err)));

  /** Set while our own `history.back()` is on its way. */
  let landing: (() => void) | null = null;

  /** Add a guard whose entry goes on top, or take one away with the entry on top. The
   *  guards above it move up or down one entry. */
  const insert = (guard: Guard) => {
    let at = guards.length;
    while (!guard.over && guards[at - 1]?.over) at -= 1;
    const keys = [...guards.slice(at).map((g) => g.key), guard.key];
    guards.splice(at, 0, guard);
    keys.forEach((key, i) => { guards[at + i].key = key; });
    return keys.at(-1)!;
  };
  const remove = (guard: Guard) => {
    const at = guards.indexOf(guard);
    const keys = guards.slice(at).map((g) => g.key);
    guards.splice(at, 1);
    guards.slice(at).forEach((g, i) => { g.key = keys[i]; });
    return keys.at(-1)!;
  };

  const currentKey = () => (win.history.state as { finchGuard?: string } | null)?.finchGuard;
  // No address: Next.js keeps its own state for this page beside ours.
  const push = (key: string) => win.history.pushState({ ...win.history.state, finchGuard: key }, '');

  const goBack = () => new Promise<void>((resolve) => {
    const landed = () => {
      clearTimeout(timer);
      landing = null;
      resolve();
    };
    // Should the browser never answer, nothing may wait for it forever.
    const timer = setTimeout(landed, 500);
    landing = landed;
    win.history.back();
  });

  win.addEventListener('popstate', () => {
    if (landing) return landing();
    const top = guards.at(-1);
    if (top && currentKey() !== top.key) {
      if (top.onBack()) push(top.key);
    } else if (!top && currentKey() !== undefined) {
      // An entry left behind by something that closed because the page went on.
      void next(goBack);
    }
  });

  return (onBack, { over = false } = {}) => {
    const guard: Guard = { key: `${Date.now().toString(36)}-${++count}`, onBack, over, armed: false, released: false };
    void next(() => {
      if (guard.released) return;
      guard.armed = true;
      push(insert(guard));
    });
    return () => {
      if (guard.released) return queue;
      guard.released = true;
      return next(() => {
        if (!guard.armed) return;
        // Otherwise Back took it off already, or the page went on to another address.
        if (currentKey() === remove(guard)) return goBack();
      });
    };
  };
}

const watched = new WeakMap<Window, GuardBack>();

/** Watch the Back button until released. Releasing resolves once the history stands
 *  at the page's own entry again, so that a link can be followed from there. */
export const guardBack: GuardBack = (onBack, options) => {
  let guard = watched.get(window);
  if (!guard) watched.set(window, guard = watch(window));
  return guard(onBack, options);
};
