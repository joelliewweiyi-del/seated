// Public table-drop alerts (v1.2.0, Pilot): a visitor on seated.food taps "Alert me" on a full day, and the browser's
// Web Push subscription lands in Supabase (seated.alerts, supabase/schema.sql). After each census pass the radar reads
// the alerts with its own secret and pushes those whose day the census just read as free. It makes no request to a
// restaurant for this: it reads only the census's own day states. A pushed alert, and a subscription the push service
// says is gone (404, 410), is deleted; any other failure keeps the alert for the next pass.
import { readFileSync } from 'node:fs';
import { sendNotification } from 'web-push';
import type { Store } from './db.js';
import type { Platform } from './platforms/types.js';
import { localDate } from './time.js';

export interface PublicAlert {
  id: string;
  restaurantId: string;
  date: string;
  party: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  createdAt: string;
}

export interface Vapid {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface PushMessage {
  title: string;
  body: string;
  url: string;
}

/** Sends one push. Throws on failure; a push service's refusal carries its HTTP `statusCode`. */
export type SendPush = (sub: { endpoint: string; keys: { p256dh: string; auth: string } }, msg: PushMessage, vapid: Vapid) => Promise<void>;

/** One call to Seated's public API (PostgREST RPC). Throws when it does not answer 200. */
export type ApiCall = (fn: string, args: Record<string, unknown>) => Promise<unknown>;

export interface DispatchResult {
  fired: number;
  gone: number;
  failed: number;
}

const webPushSend: SendPush = async (sub, msg, vapid) => {
  await sendNotification(sub, JSON.stringify(msg), {
    vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
    TTL: 6 * 3600,
    urgency: 'high',
  });
};

function dayWords(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

export async function dispatchPublicAlerts(opts: {
  store: Store;
  platforms: Record<string, Platform>;
  api: ApiCall;
  secret: string | undefined;
  vapid: Vapid | null;
  sendPush?: SendPush;
  log?: (line: string) => void;
  now?: Date;
}): Promise<DispatchResult> {
  const result: DispatchResult = { fired: 0, gone: 0, failed: 0 };
  const { store, platforms, api, secret, vapid } = opts;
  if (!secret || !vapid?.publicKey || !vapid.privateKey || !vapid.subject) return result;
  const send = opts.sendPush ?? webPushSend;
  const today = localDate(opts.now ?? new Date());
  const alerts = (await api('radar_alerts', { p_secret: secret })) as PublicAlert[];
  if (!Array.isArray(alerts)) throw new Error('radar_alerts answered without a list. Fix: run `npx tsx scripts/api-schema.ts`.');
  const done: string[] = [];
  for (const a of alerts) {
    const row = store.dayStates(a.party, today, a.restaurantId).find((d) => d.date === a.date);
    // Only a read made after the alert was set counts: a day that was free before then is no news.
    if (!row || row.state !== 'open' || !(Date.parse(row.readAt) > Date.parse(a.createdAt))) continue;
    const r = store.getRestaurant(a.restaurantId);
    if (!r) continue;
    const times = row.times?.length ? row.times : null;
    const platform = platforms[r.platform];
    const url = platform && r.platformUid
      ? platform.bookingUrl(r, a.date, times?.[0] ?? '19:00', a.party)
      : `https://seated.food/?r=${encodeURIComponent(r.id)}&date=${a.date}`;
    const msg: PushMessage = {
      title: `Table open: ${r.name}`,
      body: `${dayWords(a.date)}${times ? ` (${times.slice(0, 4).join(', ')})` : ''}, for ${a.party}. Tap to book`,
      url,
    };
    try {
      await send({ endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } }, msg, vapid);
      result.fired++;
      done.push(a.id);
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        result.gone++;
        done.push(a.id);
      } else {
        result.failed++;
        opts.log?.(`[alerts] push for ${a.restaurantId} ${a.date} failed (${status ?? (err instanceof Error ? err.message : err)}); kept for the next pass.`);
      }
    }
  }
  if (done.length) await api('radar_alert_done', { p_secret: secret, p_ids: done });
  if (result.fired || result.gone || result.failed) {
    opts.log?.(`[alerts] ${result.fired} pushed, ${result.gone} subscriptions gone, ${result.failed} kept to retry`);
  }
  return result;
}

/**
 * The hook main.ts runs after each census pass. Reads SEATED_ALERTS_SECRET, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and
 * VAPID_SUBJECT (default mailto:hello@seated.food) from the environment; without them it does nothing. Never logs them.
 */
export function publicAlertsHook(store: Store, platforms: Record<string, Platform>, off: boolean): () => Promise<void> {
  return async () => {
    const secret = process.env.SEATED_ALERTS_SECRET;
    const publicKey = process.env.VAPID_PUBLIC_KEY;
    const privateKey = process.env.VAPID_PRIVATE_KEY;
    if (off || !secret || !publicKey || !privateKey) return;
    const { url, key } = JSON.parse(readFileSync(new URL('../../deploy/map/api.json', import.meta.url), 'utf8')) as { url: string; key: string };
    const api: ApiCall = async (fn, args) => {
      const res = await fetch(`${url}/${fn}`, {
        method: 'POST',
        headers: { apikey: key, 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(30_000),
      });
      const body = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) throw new Error(`${fn} answered ${res.status}${body?.message ? `: ${body.message}` : ''}. Fix: a wrong secret means SEATED_ALERTS_SECRET differs from the one scripts/api-schema.ts stored; run it again with the same secret.`);
      return body;
    };
    await dispatchPublicAlerts({
      store,
      platforms,
      api,
      secret,
      vapid: { publicKey, privateKey, subject: process.env.VAPID_SUBJECT || 'mailto:hello@seated.food' },
      log: (l) => console.log(l),
    });
  };
}
