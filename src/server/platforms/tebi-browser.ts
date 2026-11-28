import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Page } from 'playwright-core';
import type { BookResult, Guest } from './types.js';

// Books a Tebi table through Tebi's own booking page in Chrome (Joel's decision, 23 Oct 2026).
// Tebi has no way to book without its reCAPTCHA, so Seated fills the guest page like a person would
// and lets the page run the captcha. Seated never fakes, reuses or hides from the captcha.
// The page's test ids were read from the live widget on 23 Oct 2026 (Tebi release 1.92).

const BOOKING_PAGE = 'https://live.tebi.co/ecom/reservations';
const STEP_MS = 10_000;
const ANSWER_MS = 30_000;
/** Adyen's answer to a card payment, 3-D Secure fingerprint included. */
const PAY_MS = 90_000;

/** Bar seats are not a table. Joel wants a seat at a table (23 Oct 2026). */
const NOT_A_TABLE = /\bbar\b|cocktail|counter|toog/i;
/** Money on a page whose option has no deposit is unexpected, so Seated stops. */
const MONEY = /€|aanbetaling|vooruitbeta|deposit|prepay|creditcard|credit card/i;
const WAITLIST = /wachtlijst|waitlist/i;

/** One seating option at one time, as Tebi's API describes it. */
export interface TebiOption {
  name: string;
  status: string; // Available | Waitlist | ...
  /** The deposit for the whole party, in cents. 0 when there is none. */
  depositCents: number;
  currency: string;
}

const euros = (cents: number) => `€${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

/**
 * Joins `reservation-options` (status and deposit per service) with `reservation-settings`
 * (the service names, which the page uses in its button test ids).
 */
export function readOptions(optionsBody: unknown, settingsBody: unknown, time: string): TebiOption[] {
  const names = new Map<string, string>();
  for (const s of (settingsBody as { services?: { id?: string; name?: string }[] })?.services ?? []) {
    if (s?.id && typeof s.name === 'string') names.set(s.id, s.name.trim());
  }
  const options = (optionsBody as { options?: Record<string, unknown>[] })?.options ?? [];
  return options
    .filter((o) => o.startTime === time && typeof o.serviceId === 'string' && names.has(o.serviceId))
    .map((o) => {
      const price = o.totalPrepaymentPrice as { minorUnits?: number; currencyCode?: string } | null | undefined;
      return {
        name: names.get(o.serviceId as string)!,
        status: String(o.status),
        depositCents: Number(price?.minorUnits ?? 0) || 0,
        currency: price?.currencyCode ?? 'EUR',
      };
    });
}

/**
 * True when this `reservation-options` URL answers exactly our date, time and party size.
 * The deposit covers the whole party, so a list for another party size could break the limit.
 */
export function isOurOptions(url: URL, date: string, time: string, partySize: number): boolean {
  const q = url.searchParams;
  return (
    url.pathname.endsWith('/reservation-options') &&
    q.get('date') === date &&
    q.get('startTime') === time &&
    q.get('groupSize') === String(partySize)
  );
}

/** Why Seated skips this option, or null when it may book it. */
function skipReason(o: TebiOption, maxDepositCents: number): string | null {
  if (o.status !== 'Available') return o.status.toLowerCase();
  if (NOT_A_TABLE.test(o.name)) return 'bar seat';
  if (o.depositCents > 0 && o.currency !== 'EUR') return `deposit in ${o.currency}`;
  if (o.depositCents > maxDepositCents) return `${euros(o.depositCents)} deposit, limit ${euros(maxDepositCents)}`;
  return null;
}

/** The first available table seat with a deposit within the limit, or null. */
export function chooseOption(options: TebiOption[], maxDepositCents: number): TebiOption | null {
  return options.find((o) => skipReason(o, maxDepositCents) === null) ?? null;
}

/** Why no option was chosen, for the push: "Restaurant (€20 deposit, limit €0), Bar (bar seat)". */
export function whyNone(options: TebiOption[], maxDepositCents: number): string {
  return options.map((o) => `${o.name} (${skipReason(o, maxDepositCents)})`).join(', ') || 'no options';
}

/** Why Seated must not submit this page, or null when it may. */
export function refusal(pageText: string, depositCents: number): string | null {
  if (WAITLIST.test(pageText)) return 'Tebi offers only the waitlist for this time';
  if (depositCents === 0 && MONEY.test(pageText)) return 'Tebi asks for money that its option list did not show';
  return null;
}

/** Tebi's phone field has a fixed +31 prefix, so it takes the nine digits after it. */
export function dutchPhone(phone: string): string | null {
  const m = phone.replace(/[\s()-]/g, '').match(/^(?:\+31|0031|0)(\d{9})$/);
  return m ? m[1]! : null;
}

/**
 * Reads Tebi's answer to the one create request. `status` is null when no answer came.
 * A clear refusal (4xx with reasons) means no booking exists. Anything unclear is `uncertain`.
 * With a deposit, Tebi holds the table until it is paid; `paymentUrl` is the page where you pay.
 */
export function readAnswer(status: number | null, body: string, paymentUrl: string | null = null): BookResult {
  if (status === null) return { ok: false, uncertain: true, error: 'No answer from Tebi after submitting' };
  let data: Record<string, unknown> | null = null;
  try {
    data = JSON.parse(body) as Record<string, unknown>;
  } catch {
    // Not JSON: handled by the status checks below.
  }
  if (status >= 200 && status < 300) {
    const reservation = data?.reservation as Record<string, unknown> | undefined;
    if (!reservation) return { ok: false, uncertain: true, error: 'Tebi accepted the request but sent no reservation' };
    const ref = reservation.id ?? reservation.reference ?? reservation.reservationNumber;
    const reference = ref ? String(ref) : 'Tebi';
    if (data?.paymentPageInput) {
      if (!paymentUrl) return { ok: false, uncertain: true, error: 'Tebi holds the table until the deposit is paid, but Seated found no payment link' };
      return { ok: true, reference, paymentUrl };
    }
    return { ok: true, reference, paymentUrl: null };
  }
  if (status >= 400 && status < 500) {
    const reasons = Array.isArray(data?.validation) ? (data.validation as { key?: string }[]).map((v) => v.key).filter(Boolean) : [];
    const why = reasons.length ? reasons.join(', ') : String(data?.message ?? body.slice(0, 120));
    return { ok: false, error: `Tebi refused the booking (${status}): ${why}` };
  }
  return { ok: false, uncertain: true, error: `Tebi answered ${status} after submitting` };
}

/** The amount on Adyen's pay button in cents ("Betaal € 40,00" is 4000), or null when it shows none. */
export function buttonCents(text: string): number | null {
  const m = text.match(/€\s?(\d[\d.,]*)/);
  if (!m) return null;
  const amount = m[1]!.replace(/[.,]$/, '');
  const digits = Number(amount.replace(/\D/g, ''));
  return /[.,]\d{2}$/.test(amount) ? digits : digits * 100;
}

/**
 * Reads one Adyen answer to a payment (`/payments` or `/paymentDetails`): paid, a reason to stop,
 * or null to keep waiting. A 3-D Secure fingerprint runs by itself; a challenge needs the card
 * holder, so Seated stops there and the push carries the payment link.
 */
export function adyenStep(body: unknown): { paid: true } | { stop: string } | null {
  const b = body as { resultCode?: string; refusalReason?: string; action?: { type?: string; subtype?: string } } | null;
  if (b?.action) {
    if (b.action.type === 'threeDS2' && b.action.subtype === 'fingerprint') return null;
    return { stop: 'the bank asks you to approve the payment (3-D Secure)' };
  }
  if (!b?.resultCode) return null;
  if (b.resultCode === 'Authorised') return { paid: true };
  if (b.resultCode === 'Refused') return { stop: `the bank refused the card${b.refusalReason ? ` (${b.refusalReason})` : ''}` };
  return { stop: `the payment ended as "${b.resultCode}"` };
}

interface Card {
  number: string;
  expiry: string;
  cvc: string;
}

/** Reads the card from 1Password at the moment of paying, so it never sits in a file, the database or a log. */
async function readCard(item: string): Promise<Card> {
  const read = async (field: string) => (await promisify(execFile)('op', ['read', `${item}/${field}`])).stdout.trim();
  return { number: await read('number'), expiry: await read('expiry'), cvc: await read('cvc') };
}

/**
 * Pays the deposit on Tebi's Adyen checkout (Joel, 28 Nov 2026: "completely headless and automatic",
 * with a virtual card of his). No tip; pays only when the button asks exactly the deposit.
 * Returns null when Adyen says Authorised, else why not.
 */
async function payDeposit(page: Page, depositCents: number, card: Card, holder: string): Promise<string | null> {
  const state: { outcome: { paid: true } | { stop: string } | null } = { outcome: null };
  page.on('response', async (res) => {
    if (state.outcome || res.request().method() !== 'POST' || !/checkoutshopper.*\/(payments|paymentDetails)/.test(res.url())) return;
    state.outcome = adyenStep(await res.json().catch(() => null));
  });

  const noTip = page.getByTestId('tipping-no-tip-btn');
  if (await noTip.waitFor({ timeout: 5_000 }).then(() => true, () => false)) await noTip.click();

  const field = (name: string) => page.frameLocator(`[data-cse="${name}"] iframe`).locator('input');
  const number = field('encryptedCardNumber');
  if (!(await number.waitFor({ timeout: 8_000 }).then(() => true, () => false))) {
    // Drop-in lists the methods first: open the card one.
    await page.locator('.adyen-checkout__payment-method--scheme, .adyen-checkout__payment-method--card').locator('.adyen-checkout__payment-method__header').first().click();
    await number.waitFor({ timeout: 15_000 });
  }
  await number.pressSequentially(card.number, { delay: 40 });
  await field('encryptedExpiryDate').pressSequentially(card.expiry.replace(/\D/g, ''), { delay: 40 });
  await field('encryptedSecurityCode').pressSequentially(card.cvc, { delay: 40 });
  const name = page.locator('input[name="holderName"]');
  if (await name.isVisible().catch(() => false)) await name.fill(holder);

  const pay = page.locator('.adyen-checkout__button--pay:visible').first();
  const cents = buttonCents(await pay.innerText());
  if (cents !== depositCents) {
    return `the pay button asks ${cents === null ? 'an unknown amount' : euros(cents)}, the deposit is ${euros(depositCents)}`;
  }
  await pay.click();
  const deadline = Date.now() + PAY_MS;
  while (!state.outcome && Date.now() < deadline) await page.waitForTimeout(250);
  if (!state.outcome) return 'no answer from the payment within 90 seconds. The link shows whether it went through';
  return 'paid' in state.outcome ? null : state.outcome.stop;
}

/** The month header on Tebi's date page, for example "oktober 2026". */
export function monthLabel(date: string): string {
  const [y, m] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, 15)).toLocaleDateString('nl-NL', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

type Answer = { status: number | null; body: string };

/** Books one table on Tebi's booking page. Never throws: every outcome is a BookResult. */
export async function bookInBrowser(
  uid: string,
  date: string,
  time: string,
  partySize: number,
  guest: Guest,
  {
    maxDepositCents = 0,
    dryRun,
    payCard = '',
  }: {
    maxDepositCents?: number;
    /** A screenshot path: walk every step, fill the guest page, then stop before submit. Nothing is sent. */
    dryRun?: string;
    /** 1Password item of the card that pays the deposit. Empty: leave the payment to the guest. */
    payCard?: string;
  } = {},
): Promise<BookResult> {
  const phone = dutchPhone(guest.phone);
  if (!phone) return { ok: false, error: 'Tebi auto-book needs a Dutch phone number (+31) in Settings' };

  let browser;
  try {
    const { chromium } = await import('playwright-core');
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch (e) {
    return { ok: false, error: `Could not start Chrome: ${(e as Error).message.split('\n')[0]}` };
  }
  let submitted = false;
  let step = 'open the booking page';
  try {
    const page = await (await browser.newContext({ locale: 'nl-NL', timezoneId: 'Europe/Amsterdam' })).newPage();
    page.setDefaultTimeout(STEP_MS);

    // Double-booking guard: exactly one write may reach Tebi's reservation API, and only after
    // Seated pressed submit. Every other write to it is blocked.
    let answer: Promise<Answer> | null = null;
    await page.route('**/api/reservations-guest/**', async (route) => {
      const method = route.request().method();
      if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return route.continue();
      if (!submitted || answer) return route.abort();
      answer = route
        .fetch({ timeout: ANSWER_MS })
        .then(async (res) => {
          const body = await res.text();
          await route.fulfill({ response: res, body }).catch(() => {});
          return { status: res.status(), body };
        })
        .catch(async () => {
          await route.abort().catch(() => {});
          return { status: null, body: '' };
        });
      await answer;
    });

    // The page's own reads tell which service each button is, and its deposit.
    let settingsBody: unknown = null;
    let optionsBody: unknown = null;
    page.on('response', async (res) => {
      const url = new URL(res.url());
      if (res.request().method() !== 'GET' || !res.ok()) return;
      if (url.pathname.endsWith('/reservation-settings')) settingsBody = await res.json().catch(() => null);
      if (isOurOptions(url, date, time, partySize)) optionsBody = await res.json().catch(() => null);
    });

    await page.goto(`${BOOKING_PAGE}/${uid}`, { waitUntil: 'networkidle', timeout: 30_000 });

    step = 'choose the party size';
    const party = page.getByTestId('widget-reserve-groupsize-selector');
    if (!(await party.innerText()).includes(`${partySize} `)) {
      await party.click();
      await page.getByTestId(`widget-reserve-groupsize-button-${partySize}`).click();
      const confirm = page.getByTestId('widget-reserve-groupsize-confirm-continue');
      if (await confirm.isVisible().catch(() => false)) await confirm.click();
    }

    step = 'choose the date';
    // Some restaurants show one combined "date and time" button instead of two (Café Parlotte, Oct 2026).
    const dateButton = page.getByTestId('widget-reserve-date-selector');
    await ((await dateButton.count()) ? dateButton : page.getByTestId('widget-reserve-datetime-selector')).click();
    const dialog = page.locator('[role=dialog]');
    for (let i = 0; i < 3 && !(await dialog.locator('h2', { hasText: monthLabel(date) }).count()); i++) {
      await page.getByTestId('widget-reserve-date-button-next-month').click();
    }
    const day = page.getByTestId(`widget-reserve-date-day-${Number(date.slice(8))}`);
    if ((await day.getAttribute('data-disabled')) === 'true') return { ok: false, error: 'Tebi shows this date as fully booked' };
    await day.click();

    step = 'choose the time';
    // After a date the time list sometimes opens by itself and sometimes not.
    const timeButton = page.getByTestId(`widget-reserve-time-button-${time}`);
    const listOpened = await timeButton.waitFor({ state: 'visible', timeout: 3_000 }).then(() => true, () => false);
    if (!listOpened) await page.getByTestId('widget-reserve-time-selector').click();
    if (!(await timeButton.count())) return { ok: false, error: `Tebi does not offer ${time} on this date` };
    await timeButton.click();

    step = 'choose the seating';
    const optionButtons = page.locator('button[data-testid^="widget-reserve-option-"]');
    await optionButtons.first().waitFor();
    const options = readOptions(optionsBody, settingsBody, time);
    const option = chooseOption(options, maxDepositCents);
    if (!option) return { ok: false, error: `No table Seated may book at ${time}: ${whyNone(options, maxDepositCents)}` };
    const buttonNames = await optionButtons.evaluateAll((bs) =>
      bs.map((b) => (b.getAttribute('data-testid') ?? '').replace('widget-reserve-option-', '').trim()),
    );
    const index = buttonNames.indexOf(option.name);
    if (index < 0) return { ok: false, error: `Tebi shows no button for "${option.name}"` };
    await optionButtons.nth(index).click();

    // Options with a description open a detail page first, with its own continue button.
    step = 'open the guest page';
    const firstName = page.locator('input[name=firstName]');
    const details = page.getByTestId('widget-reserve-details-button');
    await firstName.or(details).first().waitFor();
    let why = refusal(await page.innerText('body'), option.depositCents);
    if (why) return { ok: false, error: why };
    if (await details.isVisible().catch(() => false)) {
      await details.click();
      await firstName.waitFor();
      why = refusal(await page.innerText('body'), option.depositCents);
      if (why) return { ok: false, error: why };
    }
    step = 'fill in the guest details';
    await firstName.fill(guest.firstName);
    await page.locator('input[name=lastName]').fill(guest.lastName);
    await page.locator('input[name=email]').fill(guest.email);
    await page.locator('input[name=phone]').fill(phone);

    if (dryRun) {
      await page.screenshot({ path: dryRun, fullPage: true });
      return { ok: false, error: `Dry run: stopped before submit. Option "${option.name}", deposit ${euros(option.depositCents)}` };
    }
    step = 'submit';
    submitted = true;
    await page.locator('button[type=submit]').click();
    const deadline = Date.now() + ANSWER_MS + 5_000;
    while (!answer && Date.now() < deadline) await page.waitForTimeout(250);
    if (!answer) return { ok: false, uncertain: true, error: 'Seated pressed submit but saw no request to Tebi' };
    const { status, body } = await (answer as Promise<Answer>);
    // With a deposit, the page moves to the new reservation with a payment token. That page is the payment link.
    let paymentUrl: string | null = null;
    if (option.depositCents > 0 && status !== null && status < 300) {
      paymentUrl = await page.waitForURL(/[?&]token=/, { timeout: 15_000 }).then(() => page.url(), () => null);
    }
    const result = readAnswer(status, body, paymentUrl);
    if (!result.ok || !result.paymentUrl || !payCard) return result;

    // The table is held. A failure from here on leaves it held, and the push carries the payment link.
    try {
      // The reservation exists; the payment page makes its own calls to Tebi.
      await page.unroute('**/api/reservations-guest/**');
      const why = await payDeposit(page, option.depositCents, await readCard(payCard), `${guest.firstName} ${guest.lastName}`);
      return why ? { ...result, payError: `Seated could not pay: ${why}.` } : { ...result, paymentUrl: null };
    } catch (e) {
      return { ...result, payError: `Seated's payment stopped: ${(e as Error).message.split('\n')[0]}. The link shows whether it went through.` };
    }
  } catch (e) {
    const msg = (e as Error).message.split('\n')[0];
    // Before submit nothing was sent, so a failure there is a clear "not booked".
    return submitted
      ? { ok: false, uncertain: true, error: `Tebi page failed after submit: ${msg}` }
      : { ok: false, error: `Tebi page failed at "${step}": ${msg}` };
  } finally {
    await browser.close().catch(() => {});
  }
}
