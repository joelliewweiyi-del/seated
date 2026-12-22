// "Alert me" on a full day (v1.2.0, Pilot): the browser's Web Push subscription goes to Seated's API (add_alert in
// supabase/schema.sql) and the radar pushes when a census read finds the day free (src/server/alerts.ts). No account:
// a random device token in localStorage. A browser that cannot take a push gets a sheet that says how, never a dead button.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { MapRestaurant, Status } from './data';
import { track } from './track';
import './alerts.css';

const BASE = ((import.meta.env.VITE_SEATED_API as string | undefined) || '/map-api/rpc').replace(/\/$/, '');
const KEY = (import.meta.env.VITE_SEATED_API_KEY as string | undefined) ?? '';
/** Demo-only key pair (its private half was never kept): the local demo server takes subscriptions and never pushes. */
const DEMO_VAPID = 'BLhpa2MkD2_ZEJyUy7DzzIF94WKb2gM0-ckLdca-hbAktm5jw_3IpStmk3Ld19nLNiKByHCkEiTGD-r2OC9Qvf8';
const VAPID = (import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined) || (import.meta.env.VITE_SEATED_API ? '' : DEMO_VAPID);

const DEVICE_KEY = 'seated.map.alertDevice';
const SET_KEY = 'seated.map.alerts';
/** The days that can still turn free: full, no tables online, not bookable yet. Never closed or unknown. */
const ALERTABLE = new Set<Status>(['full', 'none', 'later']);

export const alertable = (r: MapRestaurant, status: Status) => r.readable && ALERTABLE.has(status);

type Env = 'push' | 'ios-install' | 'in-app' | 'none';

export function pushEnv(): Env {
  if (typeof navigator === 'undefined') return 'none';
  const ua = navigator.userAgent;
  if (/FBAN|FBAV|Instagram|WhatsApp|Line\/|TikTok|Snapchat|musical_ly/i.test(ua)) return 'in-app';
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const standalone = (navigator as { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone)').matches;
  const push = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && !!VAPID;
  if (ios && !standalone) return 'ios-install';
  return push ? 'push' : 'none';
}

function device(): string {
  let d = localStorage.getItem(DEVICE_KEY);
  if (!d || !/^[A-Za-z0-9_-]{16,64}$/.test(d)) {
    const b = crypto.getRandomValues(new Uint8Array(18));
    d = btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    localStorage.setItem(DEVICE_KEY, d);
  }
  return d;
}

class AlertError extends Error {
  constructor(message: string, readonly fix: string) {
    super(message);
  }
}

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/${fn}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(KEY ? { apikey: KEY } : {}) }, body: JSON.stringify(args) });
  } catch {
    throw new AlertError('Seated could not reach its server.', 'Check your connection and tap again.');
  }
  const body = (await res.json().catch(() => null)) as { message?: string; hint?: string } | null;
  if (!res.ok) throw new AlertError(body?.message ?? `Seated's server answered ${res.status}.`, body?.hint ?? 'Try again in a minute.');
  return body as T;
}

// The alerts this device has set, as "id|date|party", kept in localStorage and checked with the server once a load.
const slot = (id: string, date: string, party: number) => `${id}|${date}|${party}`;
let mine = new Set<string>(JSON.parse(localStorage.getItem(SET_KEY) ?? '[]') as string[]);
const listeners = new Set<() => void>();
function setMine(next: Set<string>) {
  mine = next;
  localStorage.setItem(SET_KEY, JSON.stringify([...next]));
  for (const l of listeners) l();
}
let synced = false;
function sync() {
  if (synced || !localStorage.getItem(DEVICE_KEY)) return;
  synced = true;
  rpc<Array<{ restaurantId: string; date: string; party: number }>>('my_alerts', { p_device: device() })
    .then((rows) => setMine(new Set(rows.map((a) => slot(a.restaurantId, a.date, a.party)))))
    .catch(() => (synced = false)); // the local copy stands until the server answers
}
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
const useMine = () => useSyncExternalStore(subscribe, () => mine);

function keyBytes(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function pushSubscription(): Promise<PushSubscriptionJSON> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new AlertError('Notifications are off for seated.food.', "Allow them in your browser's site settings, then tap Alert me again.");
  }
  try {
    await navigator.serviceWorker.register('./sw.js');
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID) }));
    return sub.toJSON();
  } catch {
    throw new AlertError('This browser would not set up push alerts.', 'Try again, or use Chrome, Firefox or Safari on its own (not inside another app).');
  }
}

export function AlertButton({ r, date, party, mini }: { r: MapRestaurant; date: string; party: 2 | 4; mini?: boolean }) {
  const set = useMine();
  const on = set.has(slot(r.id, date, party));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<AlertError | null>(null);
  const [sheet, setSheet] = useState<Env | null>(null);
  const env = pushEnv();
  useEffect(() => setErr(null), [r.id, date, party]);
  useEffect(sync, []);
  if (env === 'none') return null;

  async function tap() {
    if (env !== 'push') return setSheet(env);
    setBusy(true);
    setErr(null);
    try {
      if (on) {
        await rpc('remove_alert', { p_device: device(), p_restaurant: r.id, p_date: date, p_party: party });
        const next = new Set(mine);
        next.delete(slot(r.id, date, party));
        setMine(next);
        track('alert_remove', { platform: r.platform });
      } else {
        const sub = await pushSubscription();
        if (!sub.endpoint || !sub.keys?.p256dh || !sub.keys.auth) throw new AlertError('This browser gave no push address.', 'Tap Alert me again.');
        await rpc('add_alert', { p_device: device(), p_restaurant: r.id, p_date: date, p_party: party, p_endpoint: sub.endpoint, p_p256dh: sub.keys.p256dh, p_auth: sub.keys.auth });
        setMine(new Set(mine).add(slot(r.id, date, party)));
        track('alert_add', { platform: r.platform, party });
      }
    } catch (e) {
      setErr(e instanceof AlertError ? e : new AlertError('The alert was not set.', 'Tap Alert me again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button className={`btn alert-btn${mini ? ' book' : ''}${on ? ' on' : ' primary'}`} aria-pressed={on} disabled={busy} onClick={tap}>
        <span>{busy ? 'One moment…' : on ? 'Alert set ✓' : 'Alert me'}</span>
        <small>{on ? 'tap to remove' : 'we check about every 15 minutes'}</small>
      </button>
      {err && (
        <p className="alert-error" role="alert">
          {err.message} {err.fix}
        </p>
      )}
      {sheet && <AlertSheet kind={sheet} onClose={() => setSheet(null)} />}
    </>
  );
}

export function AlertSheet({ kind, onClose }: { kind: Env; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [onClose]);
  // On body: the card's glass (backdrop-filter) would hold a fixed sheet inside the card.
  return createPortal(
    <div className="scrim alert-scrim" onClick={onClose}>
      <div ref={ref} tabIndex={-1} className="px dialog alert-sheet" role="dialog" aria-modal="true" aria-labelledby="alert-title" onClick={(e) => e.stopPropagation()}>
        {kind === 'in-app' ? (
          <>
            <h2 id="alert-title">Open in Safari or Chrome</h2>
            <p>This app's own browser cannot take alerts. Open seated.food in Safari or Chrome, then tap Alert me there.</p>
            <ol className="alert-steps">
              <li>
                Tap <b>···</b> or the share button at the top or bottom.
              </li>
              <li>
                Pick <b>Open in browser</b> (or Open in Safari).
              </li>
            </ol>
          </>
        ) : (
          <>
            <h2 id="alert-title">Add Seated to your Home Screen</h2>
            <p>On an iPhone, alerts work only from the Home Screen. Two steps, then tap Alert me again there.</p>
            <ol className="alert-steps">
              <li>
                Tap <b>Share</b> <span aria-hidden="true">⬆︎</span> at the bottom of Safari.
              </li>
              <li>
                Pick <b>Add to Home Screen</b>, then open Seated from there.
              </li>
            </ol>
          </>
        )}
        <p className="alert-note">We check about every 15 minutes, and push when a table for this day turns up.</p>
        <button className="btn" onClick={onClose}>
          Got it
        </button>
      </div>
    </div>,
    document.body,
  );
}
