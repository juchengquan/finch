import type { KeyboardEvent } from 'react';

/** For `onKeyDown`: holding Enter down presses a button over and over. */
export const noRepeat = (e: KeyboardEvent) => { if (e.repeat) e.preventDefault(); };
