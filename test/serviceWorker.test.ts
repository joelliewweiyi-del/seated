// The push service worker opens the push's url on a tap. A url with another scheme (javascript:, data:) must never
// open: only https pages, or the map on its own origin.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const src = readFileSync(new URL('../src/map/public/sw.js', import.meta.url), 'utf8');

function tap(url: unknown, origin = 'https://seated.food'): string {
  const handlers: Record<string, (e: unknown) => void> = {};
  let opened = '';
  const self = {
    location: { origin },
    clients: { openWindow: (u: string) => { opened = u; return Promise.resolve(); } },
    registration: { showNotification: () => Promise.resolve() },
    addEventListener: (t: string, h: (e: unknown) => void) => { handlers[t] = h; },
  };
  new Function('self', src)(self);
  handlers.notificationclick!({ notification: { close() {}, data: { url } }, waitUntil() {} });
  return opened;
}

describe('sw.js', () => {
  it('has no fetch listener and no Cache API', () => {
    expect(src).not.toMatch(/['"]fetch['"]|caches\./);
  });
  it('opens https booking links and map links', () => {
    expect(tap('https://widget.formitable.com/side/en/x/book')).toBe('https://widget.formitable.com/side/en/x/book');
    expect(tap('/?r=klepel')).toBe('https://seated.food/?r=klepel');
  });
  it('never opens another scheme', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'http://evil.example/', 'file:///etc/passwd', 42, null, undefined])
      expect(tap(bad)).toMatch(/^https:\/\/seated\.food\/$/);
  });
});
