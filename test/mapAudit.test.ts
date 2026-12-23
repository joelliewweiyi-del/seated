import { afterEach, describe, expect, it, vi } from 'vitest';
import { auditSnapshot, auditWebsites, detectEmbeddedPlatforms, hasDinnerSlot, platformDrift, type AuditData } from '../scripts/map-audit';

const TEBI = `460378_${'ab12'.repeat(16)}`;
const UUID = 'a2c5fe1f-bc67-4774-b0ce-02a307a70723';

describe('hasDinnerSlot', () => {
  it('counts a time from 17:00 as dinner', () => {
    expect(hasDinnerSlot(['12:00', '17:00'])).toBe(true);
    expect(hasDinnerSlot(['09:30', '14:45', '16:59'])).toBe(false);
    expect(hasDinnerSlot([])).toBe(false);
  });
});

describe('detectEmbeddedPlatforms', () => {
  it.each([
    ['Tebi booking link', `<a href="https://live.tebi.co/ecom/reservations/${TEBI}">Book</a>`, { platform: 'tebi', uid: TEBI }],
    ['Tebi widget token', `<script src="https://live.tebi.co/ecom/widget-manager.js" data-widget-token="${TEBI}"></script>`, { platform: 'tebi', uid: TEBI }],
    ['Tebi script without a token (La Vallade)', '<link rel="preload" href="https://live.tebi.co/ecom/widget-manager.js" as="script"/>', { platform: 'tebi' }],
    ['Frank link', `<a href="https://widget.workspace.meetfrank.app/${UUID}/open?lang=en">`, { platform: 'frank', uid: UUID }],
    ['Frank container', `<script src="https://widget-embed.workspace.meetfrank.app/v1/embed.js"></script><div data-restaurant-id="${UUID}">`, { platform: 'frank', uid: UUID }],
    ['Frank container inside JSON (Salmuera)', String.raw`"html":"<script src=\"https:\/\/widget-embed.workspace.meetfrank.app\/v1\/embed.js\"><\/script><div data-restaurant-id=\"${UUID}\">"`, { platform: 'frank', uid: UUID }],
    ['Zenchef widget', '<div class="zc-widget-config" data-restaurant="388085"></div>', { platform: 'zenchef', uid: '388085' }],
    ['Zenchef link', '<a href="https://bookings.zenchef.com/results?pid=1001&amp;rid=382832">', { platform: 'zenchef', uid: '382832' }],
    ['Formitable widget', '<div class="ft-widget" data-restaurant="40ceac5c"></div><script src="https://cdn.formitable.com/sdk/v1/ft.sdk.min.js">', { platform: 'formitable', uid: '40ceac5c' }],
    ['Formitable attribute', '<div ft-restaurant="40ceac5c"></div><script src="https://cdn.formitable.com/sdk/v1/ft.sdk.min.js">', { platform: 'formitable', uid: '40ceac5c' }],
    ['SevenRooms', '<a href="https://www.sevenrooms.com/reservations/badcuyp">', { platform: 'sevenrooms', uid: 'badcuyp' }],
    ['TableCheck shop', '<a href="https://www.tablecheck.com/en/shops/okura-nl-cielbleu/reserve">', { platform: 'tablecheck', uid: 'okura-nl-cielbleu' }],
    ['TableCheck short link', '<a href="https://www.tablecheck.com/en/okura-nl-cielbleu/reserve">', { platform: 'tablecheck', uid: 'okura-nl-cielbleu' }],
    ['Guestplan', `<script>_gstpln.accessKey = "${'a1'.repeat(20)}";</script>`, { platform: 'guestplan', uid: 'a1'.repeat(20) }],
  ])('%s', (_name, html, expected) => {
    expect(detectEmbeddedPlatforms(html)).toEqual([expected]);
  });

  it('finds every system on a page, and nothing that only looks like one', () => {
    const both = `<a href="https://live.tebi.co/ecom/reservations/${TEBI}"></a><a href="https://www.sevenrooms.com/reservations/x">`;
    expect(detectEmbeddedPlatforms(both).map((e) => e.platform)).toEqual(['tebi', 'sevenrooms']);
    // A gift card shop, a uuid of something else, another widget's venueId, and a map's data-restaurant.
    const none = `<a href="https://live.tebi.co/ecom/giftcards/${TEBI}"></a><div data-restaurant-id="${UUID}"></div><script>venueId = "abc"</script><i data-restaurant="40ceac5c">`;
    expect(detectEmbeddedPlatforms(none)).toEqual([]);
  });
});

describe('auditSnapshot', () => {
  // 22 Dec 2026 is a Tuesday.
  const spot = (over: Partial<AuditData['restaurants'][number]> = {}) => ({ id: 'a', name: 'A', platform: 'Tebi', readable: true, d: 'of', t: { '2026-12-22': ['12:00', '19:00'] }, ...over });
  const audit = (over: Parameters<typeof spot>[0], hours: Record<string, { open: string[] }> = {}, optOut: string[] = []) =>
    auditSnapshot({ start: '2026-12-22', restaurants: [spot(over)] }, hours, optOut).map((i) => [i.severity, i.kind]);

  it('finds nothing wrong with a dinner place that opens on its listed days', () => {
    expect(audit({}, { a: { open: ['Tu', 'We'] } })).toEqual([]);
  });

  it('daytime_only: free times on any day, none from 17:00', () => {
    expect(audit({ t: { '2026-12-22': ['09:30'], '2026-12-23': ['14:45'] } })).toEqual([['error', 'daytime_only']]);
    expect(audit({ t: { '2026-12-22': ['09:30'], '2026-12-23': ['18:00'] } })).toEqual([]);
    expect(audit({ t: {} })).toEqual([]); // sold out or not read: no evidence
  });

  it('hours_mismatch: a free table on a weekday that is not listed, with how often', () => {
    const issues = auditSnapshot({ start: '2026-12-22', restaurants: [spot({ d: 'ofccccccc' })] }, { a: { open: ['We'] } }, []);
    expect(issues.map((i) => [i.severity, i.kind])).toEqual([['warn', 'hours_mismatch']]);
    expect(issues[0]!.detail).toContain('1 of 2 Tu (first 2026-12-22)');
    expect(audit({ d: 'fo' }, { a: { open: ['We'] } })).toEqual([]); // full on Tuesday is no free table
    expect(audit({}, {})).toEqual([]); // no hours known
  });

  it('all_unknown: only for a restaurant whose calendar Seated reads', () => {
    expect(audit({ d: '???', t: {} })).toEqual([['error', 'all_unknown']]);
    expect(audit({ d: '??l', t: {} })).toEqual([]);
    expect(audit({ d: '???', t: {}, readable: false, platform: 'walk-in' })).toEqual([]);
  });

  it('optout_leak: anything opted out, and Esra even when the list misses it', () => {
    expect(audit({}, {}, ['a'])).toEqual([['error', 'optout_leak']]);
    expect(audit({ id: 'esra', name: 'Esra' })).toEqual([['error', 'optout_leak']]);
    expect(audit({ id: 'x', name: 'ESRA' })).toEqual([['error', 'optout_leak']]);
  });
});

describe('platformDrift', () => {
  it('is an error when the site only embeds another system, a warning when it embeds both', () => {
    expect(platformDrift({ id: 'showw', platform: 'Zenchef' }, [{ platform: 'frank', uid: UUID }])).toMatchObject({ severity: 'error', kind: 'platform_drift' });
    expect(platformDrift({ id: 'showw', platform: 'Zenchef' }, [{ platform: 'zenchef' }, { platform: 'frank' }])).toMatchObject({ severity: 'warn' });
    expect(platformDrift({ id: 'showw', platform: 'Frank' }, [{ platform: 'frank', uid: UUID }])).toBeNull();
    expect(platformDrift({ id: 'showw', platform: 'Frank' }, [])).toBeNull();
  });

  it("ignores bon-burger's dead Zenchef embed, but not a new system there or Zenchef elsewhere", () => {
    const dead = [{ platform: 'zenchef', uid: '381294' }];
    expect(platformDrift({ id: 'bon-burger', platform: 'walk-in' }, dead)).toBeNull();
    expect(platformDrift({ id: 'bon-burger', platform: 'walk-in' }, [...dead, { platform: 'tebi' }])).toMatchObject({ severity: 'error' });
    expect(platformDrift({ id: 'elsewhere', platform: 'walk-in' }, dead)).toMatchObject({ severity: 'error' });
  });

  it('skips only the known non-booking leftover, not another system on the same site', () => {
    expect(platformDrift({ id: 'vin-fou', platform: 'walk-in' }, [{ platform: 'tebi' }])).toBeNull();
    expect(platformDrift({ id: 'kims-so-korean-food', platform: 'other' }, [{ platform: 'formitable' }])).toBeNull();
    expect(platformDrift({ id: 'vin-fou', platform: 'walk-in' }, [{ platform: 'frank' }])).toMatchObject({ severity: 'error' });
    expect(platformDrift({ id: 'vis-aan-de-schelde', platform: 'Guestplan' }, [{ platform: 'guestplan' }, { platform: 'formitable' }])).toBeNull();
    expect(platformDrift({ id: 'vis-aan-de-schelde', platform: 'Guestplan' }, [{ platform: 'guestplan' }, { platform: 'tebi' }])).toMatchObject({ severity: 'warn' });
  });
});

describe('auditWebsites', () => {
  afterEach(() => vi.unstubAllGlobals());
  const site = (id: string, name = id) => ({ id, name, platform: 'Tebi', site: `https://${id}.example/` });

  it("never requests Esra's site, by id or by name, and reads every other site once (hard rule 2)", async () => {
    const fetched: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => (fetched.push(url), new Response('<p>Welcome</p>')));
    const out = await auditWebsites([site('esra'), site('x', 'ESRA'), site('a'), site('b'), { ...site('c'), site: null }]);
    expect(fetched.sort()).toEqual(['https://a.example/', 'https://b.example/']);
    expect(out).toEqual({ issues: [], read: 2, noWidget: ['a', 'b'] });
  });

  it('a site that fails is a warning, never "no widget", and the others are still read', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.includes('down')) throw new Error('timeout');
      if (url.includes('blocked')) return new Response('', { status: 403 });
      return new Response(`<a href="https://widget.workspace.meetfrank.app/${UUID}/open">`);
    });
    const { issues, read, noWidget } = await auditWebsites([site('down'), site('blocked'), site('moved'), { ...site('bad'), site: 'not a url down' }]);
    expect(issues.map((i) => [i.id, i.severity, i.kind]).sort()).toEqual([
      ['bad', 'warn', 'site_unread'],
      ['blocked', 'warn', 'site_unread'],
      ['down', 'warn', 'site_unread'],
      ['moved', 'error', 'platform_drift'],
    ]);
    expect([read, noWidget]).toEqual([1, []]);
  });
});
