// A platform is one booking system (Formitable, Tebi, ...). Everything that is
// specific to one platform lives in its file under platforms/ and nowhere else.

export interface Restaurant {
  id: string;
  name: string;
  platform: string;
  platformUid: string | null;
  website: string | null;
  city: string | null;
  address: string | null;
  /** On the hard-to-book list: 1 hard, 2 very hard, 3 nearly impossible. */
  hot?: number | null;
  hotWhy?: string | null;
}

export interface Slot {
  date: string; // "YYYY-MM-DD", restaurant-local
  time: string; // "HH:mm", restaurant-local
  /** A guest can book this slot right now. */
  open: boolean;
  /** Seated may book this slot for the user. Stricter than `open`. */
  autoBookable: boolean;
}

/**
 * What a booking system's calendar says about one day, for one party size.
 * - open: at least one table.
 * - full: the restaurant takes bookings that day, but nothing is free (a waitlist counts as full).
 * - closed: no online bookings that day.
 * - none: no table, and the system does not say whether it is closed or full (Tebi, Formitable).
 */
export type DayState = 'open' | 'full' | 'closed' | 'none';

export interface Guest {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
}

export type BookResult =
  /** payError: Seated tried to pay the deposit and could not; the table is still held. */
  | { ok: true; reference: string; paymentUrl: string | null; payError?: string }
  /** uncertain: the request may have reached the platform; a booking may exist. Never retry. */
  | { ok: false; error: string; uncertain?: boolean };

export interface Platform {
  id: string;
  label: string;
  /** All slots for one restaurant on one local date. Throws on network or API errors. */
  getSlots(restaurant: Restaurant, date: string, partySize: number): Promise<Slot[]>;
  /**
   * Optional cheap pre-check: of these dates, which could have a table? Usually one request per
   * month instead of one per day. Dates left out are treated as "no tables". Throws on errors.
   */
  openDates?(restaurant: Restaurant, dates: string[], partySize: number): Promise<Set<string>>;
  /**
   * Optional: the state of each day, from the platform's cheapest calendar call. Used by the public map.
   * Days left out of the answer are unknown (past, beyond what the platform shows, or not read). Throws on errors.
   */
  calendar?(restaurant: Restaurant, dates: string[], partySize: number): Promise<Map<string, DayState>>;
  /** A link that opens the platform's booking page, pre-filled where possible. */
  bookingUrl(restaurant: Restaurant, date: string, time: string, partySize: number): string;
  /** Books a slot for the guest. Only platforms that allow it implement this. */
  book?(restaurant: Restaurant, date: string, time: string, partySize: number, guest: Guest): Promise<BookResult>;
}
