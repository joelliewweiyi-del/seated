// Tonight, in one tap (v1.2.0): today, free tables only, nearest first from where you are. The first quick search under
// the box, and what a /tonight link (?tonight=1) opens with.

/** The label of the Tonight chip, first in the quick searches. */
export const TONIGHT = 'Tonight';

/** The day Tonight shows: the first day of the data, which is today in Amsterdam. */
export function tonightDay(data: { start: string }): string {
  return data.start;
}

/** The filters Tonight sets: Free only and Near me on, the rest (Stars, Bib, Saved) as they were. */
export function tonightFilters<F extends { open: boolean; near: boolean }>(f: F): F {
  return { ...f, open: true, near: true };
}

