/**
 * The worker's side of the anonymous usage counters: install cohort, `installed` / `updated`, and the
 * once-per-period active pings (spec sections 3 and 9).
 *
 * A worker start alone is not activity, and the worker cannot read Do Not Track or Global Privacy
 * Control: nothing is sent until a wallet page reports that it was opened and what the browser's
 * privacy signals say (`pageOpened`). Bookkeeping lives in the extension-origin private store, never
 * in `chrome.storage.local`. Every entry point runs in one serial queue, so concurrent page reports
 * never send a ping twice.
 */
import { getPrivate, setPrivate } from '@/utils/privateStore';
import { debugLog } from '@/utils/debug';
import {
  COHORT, errorCodeOf, FUNNEL_TYPES, toUsageWire, USAGE_BROWSERS, USAGE_CHAINS, USAGE_LOCALES, USAGE_NETWORKS, USAGE_SURFACES,
  USAGE_SYSTEMS, USAGE_TRAFFIC,
  type UsageBrowser, type UsageChain, type UsageContext, type UsageEventInput, type UsageLocale, type UsageNetwork, type UsageSystem,
  type UsageTraffic, type UsageWireEvent,
} from './usageCatalogue';
import { duePings, isoWeekLabel, type UsagePeriods } from './usageWeeks';
import { usageAllowed, usageEndpoint } from './usageSwitch';
import { usageBrowser, usageSystem } from './usageEnvironment';
import type { PageSurface } from './usagePageContext';

export const USAGE_STATE_KEY = 'usage:state';

type PendingEvent = { type: 'installed' } | { type: 'updated' };

export interface UsageState {
  /**
   * The ISO week the install's `installed` event was sent in, which is the week the backend counts
   * the install in. `pre` when no counted install stands behind this one: it predates the counters,
   * or its `installed` could not be sent. Until the first page opens it holds the week of
   * `onInstalled`, which nothing is sent with.
   */
  cohort: string;
  onboarded?: true;
  /** The once-ever steps already counted (`ONCE_STEPS`), by type. */
  once?: string[];
  /** The onboarding steps already counted for this install, by type: each counts once, whatever its subject. */
  steps?: string[];
  last?: UsagePeriods;
  pending?: PendingEvent[];
  privacySignal?: boolean;
  /** The last page report's chain, network class and language: the context of an error the worker counts. */
  context?: { chain: UsageChain; network: UsageNetwork; locale: UsageLocale; browser?: UsageBrowser; os?: UsageSystem; traffic?: UsageTraffic };
}

/** What a wallet page says when it opens. Every field is checked again here. */
export interface PageOpenedReport {
  surface: PageSurface;
  chain: UsageChain;
  network: UsageNetwork;
  locale: UsageLocale;
  browser: UsageBrowser;
  os: UsageSystem;
  privacySignal: boolean;
  /** Present for a test run only: the page read it off the browser, which the worker cannot. */
  traffic?: UsageTraffic;
}

const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (list as readonly string[]).includes(value);

/** The report, or null when any field is outside the catalogue. */
export function readPageReport(raw: unknown): PageOpenedReport | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r['surface'] === 'worker' || !oneOf(USAGE_SURFACES, r['surface'])) return null;
  if (!oneOf(USAGE_CHAINS, r['chain']) || !oneOf(USAGE_NETWORKS, r['network']) || !oneOf(USAGE_LOCALES, r['locale'])) return null;
  if (!oneOf(USAGE_BROWSERS, r['browser']) || !oneOf(USAGE_SYSTEMS, r['os'])) return null;
  if (typeof r['privacySignal'] !== 'boolean') return null;
  // A mark the worker does not know refuses the whole report: taken without it, a test run would count as a person.
  const traffic = r['traffic'];
  if (traffic !== undefined && !oneOf(USAGE_TRAFFIC, traffic)) return null;
  return {
    surface: r['surface'] as PageSurface, chain: r['chain'], network: r['network'], locale: r['locale'],
    browser: r['browser'], os: r['os'], privacySignal: r['privacySignal'],
    ...(oneOf(USAGE_TRAFFIC, traffic) ? { traffic } : {}),
  };
}

async function readState(): Promise<UsageState | undefined> {
  const state = await getPrivate<UsageState>(USAGE_STATE_KEY);
  return state && typeof state === 'object' && typeof state.cohort === 'string' && COHORT.test(state.cohort) ? state : undefined;
}

/** One request, never awaited by a caller's flow, never retried; a failure is only logged. */
function send(events: UsageWireEvent[]): void {
  const url = usageEndpoint('/api/usage/events');
  if (!url || !events.length) return;
  try {
    void Promise.resolve(fetch(url, {
      method: 'POST', credentials: 'omit',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events }),
    })).catch(() => { debugLog('usage counters: worker events not delivered'); });
  } catch { debugLog('usage counters: worker events not sent'); }
}

let queue: Promise<void> = Promise.resolve();

/** Runs `task` after every earlier entry point finished. Never rejects. */
function serial(task: () => Promise<void>): Promise<void> {
  const run = queue.then(task).catch(() => { debugLog('usage counters: worker step failed'); });
  queue = run;
  return run;
}

function withPending(pending: PendingEvent[] | undefined, type: PendingEvent['type']): PendingEvent[] {
  const list = (pending ?? []).filter((p) => p.type !== type);
  return [...list, { type }];
}

async function noteInstallNow(reason: string, previousVersion?: string): Promise<void> {
  if (reason === 'install') {
    const state = await readState();
    // The week stored here only marks the install as new (not `pre`) until its first page opens:
    // `pageOpenedNow` replaces it with the week `installed` is sent in. No event carries this one.
    await setPrivate(USAGE_STATE_KEY, {
      ...state, cohort: isoWeekLabel(new Date()), pending: withPending(state?.pending, 'installed'),
    } satisfies UsageState);
    return;
  }
  if (reason !== 'update') return;
  const state: UsageState = (await readState()) ?? { cohort: 'pre', pending: [] };
  // A reload at the same version (an unpacked build, `chrome.runtime.reload`) is not an update.
  const sameVersion = previousVersion !== undefined && previousVersion === chrome.runtime.getManifest().version;
  await setPrivate(USAGE_STATE_KEY, {
    ...state, pending: sameVersion ? state.pending ?? [] : withPending(state.pending, 'updated'),
  } satisfies UsageState);
}

async function pageOpenedNow(raw: unknown): Promise<void> {
  const report = readPageReport(raw);
  if (!report) return;
  const state: UsageState = (await readState()) ?? { cohort: 'pre' };
  const now = new Date();
  const { pings, next } = duePings(state.last ?? {}, now);
  const allowed = await usageAllowed({ privacySignal: report.privacySignal });
  // The cohort is settled where `installed` is settled. The backend counts an install in the week
  // its `installed` event arrives and an active ping in the week named by its cohort, so the two
  // must be the same week, and that is the week of THIS page open, not of `onInstalled` (an install
  // made on a Sunday and first opened on the Monday would otherwise be active in one week and an
  // install in the next, and a small week would show more returning installs than installs). When
  // `installed` cannot be sent it never will be, so no cohort may count this install as returning:
  // it becomes `pre`.
  const installing = (state.pending ?? []).some((p) => p.type === 'installed');
  // An install a test run reports is in no product figure, so no product cohort may stand behind it: the
  // counts a person later sends from this profile name `pre`, like an install that could not be sent.
  const cohort = !installing ? state.cohort : allowed && !report.traffic ? isoWeekLabel(now) : 'pre';
  // Pending events and `last` move on whether or not anything is sent: turning the switch on later,
  // or a page without the signal, never backfills what happened while counting was off.
  await setPrivate(USAGE_STATE_KEY, {
    ...state, cohort, privacySignal: report.privacySignal, pending: [], last: next,
    context: {
      chain: report.chain, network: report.network, locale: report.locale, browser: report.browser, os: report.os,
      ...(report.traffic ? { traffic: report.traffic } : {}),
    },
  } satisfies UsageState);
  if (!allowed) return;
  const ctx: UsageContext = {
    surface: 'worker', chain: report.chain, network: report.network, locale: report.locale,
    version: chrome.runtime.getManifest().version, browser: report.browser, os: report.os,
    ...(report.traffic ? { traffic: report.traffic } : {}),
  };
  const events: UsageEventInput[] = [...(state.pending ?? []), ...pings.map((type) => ({ type }))];
  send(events.flatMap((event) => toUsageWire(event, ctx, cohort) ?? []));
}

/**
 * Once-ever funnel steps: counted the first time only, before or after the first ready wallet. A new
 * wallet's recovery phrase is backed up after the wallet is made (onboarding defers it), so
 * `phrase_backed_up` is one of them; as a plain step it would never be counted.
 */
const ONCE_STEPS: ReadonlySet<string> = new Set(['first_receive_view', 'first_send_done', 'phrase_backed_up']);
const FUNNEL_SET: ReadonlySet<string> = new Set(FUNNEL_TYPES);

/** The funnel step as `{ type, subject? }`, or null when it is not one. Its subject is checked by `toUsageWire`. */
function readFunnelStep(raw: unknown): UsageEventInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r['type'] !== 'string' || !FUNNEL_SET.has(r['type'])) return null;
  return (r['subject'] === undefined ? { type: r['type'] } : { type: r['type'], subject: r['subject'] }) as UsageEventInput;
}

async function funnelNow(rawEvent: unknown, rawReport: unknown): Promise<void> {
  const report = readPageReport(rawReport);
  const event = readFunnelStep(rawEvent);
  if (!report || !event) return;
  const ctx: UsageContext = { ...report, version: chrome.runtime.getManifest().version };
  const wire = toUsageWire(event, ctx);
  if (!wire) return;
  // No state: the worker never saw this install's onInstalled, so it predates the counters.
  const state = await readState();
  if (!state) return;
  if (ONCE_STEPS.has(event.type)) {
    const once = state.once ?? [];
    if (once.includes(event.type)) return;
    // Marked whether or not it is sent: a later switch-on never counts a "first" that was not.
    await setPrivate(USAGE_STATE_KEY, { ...state, once: [...once, event.type] } satisfies UsageState);
  } else {
    if (state.onboarded) return;
    // Each step counts once per install, by type: onboarding opened again before a wallet exists
    // (the page's own memory is gone by then), or a second network or device picked on the way
    // back, is the same install at the same step. A step total is then a number of installs, and
    // a step against the starts is a rate. Marked whether or not it is sent, as the firsts are.
    const steps = state.steps ?? [];
    if (steps.includes(event.type)) return;
    await setPrivate(USAGE_STATE_KEY, {
      ...state, steps: [...steps, event.type],
      // The funnel closes at the first ready wallet, sent or not: a later wallet is never a funnel step.
      ...(event.type === 'wallet_ready' ? { onboarded: true as const } : {}),
    } satisfies UsageState);
  }
  // Funnel counts new installs only (spec section 9); no cohort on the event.
  if (state.cohort === 'pre') return;
  if (!(await usageAllowed({ privacySignal: report.privacySignal }))) return;
  send([wire]);
}

/**
 * A failure the worker itself sees (spec section 6): the closed-list code only, never a message. It
 * takes the last page report's context and privacy signal; before any page reported, nothing is sent.
 */
async function errorNow(code: unknown): Promise<void> {
  const state = await readState();
  const context = state?.context;
  if (!state || state.privacySignal !== false || !context) return;
  if (!oneOf(USAGE_CHAINS, context.chain) || !oneOf(USAGE_NETWORKS, context.network) || !oneOf(USAGE_LOCALES, context.locale)) return;
  if (!(await usageAllowed({ privacySignal: state.privacySignal }))) return;
  // A context stored before the browser and system were reported has neither: the worker's own reading stands in.
  const wire = toUsageWire({ type: 'error', subject: errorCodeOf(code) }, {
    surface: 'worker', chain: context.chain, network: context.network, locale: context.locale,
    version: chrome.runtime.getManifest().version,
    browser: oneOf(USAGE_BROWSERS, context.browser) ? context.browser : usageBrowser(),
    os: oneOf(USAGE_SYSTEMS, context.os) ? context.os : usageSystem(),
    ...(oneOf(USAGE_TRAFFIC, context.traffic) ? { traffic: context.traffic } : {}),
  });
  if (wire) send([wire]);
}

/** At most one worker error event per code in this window, so a looping dApp or a flapping socket sends one, not hundreds. */
export const ERROR_THROTTLE_MS = 60_000;
/** Code -> when it was last let through. Worker memory only; keys are catalogue codes, so it stays small. */
const errorLastSent = new Map<string, number>();

function errorThrottled(code: string): boolean {
  const now = Date.now();
  const last = errorLastSent.get(code);
  if (last !== undefined && now - last < ERROR_THROTTLE_MS) return true;
  errorLastSent.set(code, now);
  return false;
}

export const usageWorker = {
  /** `chrome.runtime.onInstalled`: an install queues `installed` (its cohort is settled when that is sent); an update queues `updated`. */
  noteInstall(reason: string, previousVersion?: string): Promise<void> {
    return serial(() => noteInstallNow(reason, previousVersion));
  },
  /**
   * A wallet page opened: sends what is pending and the active pings due, if counting is allowed. The
   * open that settles `installed` settles the install's cohort too: this week, or `pre` when it cannot be sent.
   */
  pageOpened(report: unknown): Promise<void> {
    return serial(() => pageOpenedNow(report));
  },
  /** A page reached an onboarding funnel step; sent once per install for a new install still onboarding, or as a first-ever step. */
  funnel(event: unknown, report: unknown): Promise<void> {
    return serial(() => funnelNow(event, report));
  },
  /**
   * A known failure seen in the worker, by catalogue code (anything else is `other`). Never rejects.
   * Each code goes on at most once per `ERROR_THROTTLE_MS`, decided here before the store is read.
   */
  error(code: string): Promise<void> {
    const subject = errorCodeOf(code);
    if (errorThrottled(subject)) return Promise.resolve();
    return serial(() => errorNow(subject));
  },
};
