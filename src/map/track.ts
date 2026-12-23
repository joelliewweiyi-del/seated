// Anonymous funnel counts through Vercel Web Analytics (`window.va`, loaded by index.html on seated.food only): no
// cookies, no ids, never what someone typed. Elsewhere (local, tests) there is no `va` and nothing is sent.

export type TrackEvent = 'land' | 'welcome_skip' | 'welcome_done' | 'search' | 'card_open' | 'book_tap' | 'call_tap' | 'time_set' | 'party_set' | 'alert_add' | 'alert_remove' | 'plan_create' | 'plan_vote' | 'tonight_tap' | 'friend_invite_open' | 'friend_added' | 'friend_removed' | 'friend_link_copied' | 'friends_lens' | 'place_been' | 'place_tip' | 'down_toggled';
type Value = string | number | boolean | null | undefined;

/** Vercel Pro takes at most 2 properties per event; a longer string is cut. */
const MAX_PROPS = 2;
const MAX_TEXT = 80;

export function track(name: TrackEvent, data?: Record<string, Value>): void {
  try {
    const va = typeof window === 'undefined' ? undefined : (window as { va?: (kind: 'event', e: object) => void }).va;
    if (typeof va !== 'function') return;
    const clean: Record<string, string | number | boolean> = {};
    for (const [k, v] of Object.entries(data ?? {})) {
      if (Object.keys(clean).length >= MAX_PROPS) break;
      if (v === null || v === undefined || v === '') continue;
      if (typeof v === 'string') clean[k] = v.slice(0, MAX_TEXT);
      else if (typeof v === 'number' || typeof v === 'boolean') clean[k] = v;
    }
    va('event', Object.keys(clean).length ? { name, data: clean } : { name });
  } catch {
    // Counting never breaks the map.
  }
}
