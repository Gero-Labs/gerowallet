/**
 * Where an assistant's payment request asks for the owner's approval: on this computer, on their
 * paired phone, or on both (the approval route; docs/superpowers/specs/2026-12-23-agent-approval-route-design.md).
 * Pure. `proposals.ts` asks it when a request is stored and each time the worker looks at one again.
 */
import { AGENT_ROUTE_AUTO_PUSH_MS } from './config';

/**
 * The owner's setting "Ask me on", one for the wallet:
 *   - `auto`: on the computer while they are using it, on the phone when it is idle or locked, and
 *     on the phone as well once a request has waited `AGENT_ROUTE_AUTO_PUSH_MS` unanswered here;
 *   - `computer`: always in Gero on the computer;
 *   - `phone`: always straight to the phone, and Gero's window does not open;
 *   - `both`: on the computer and on the phone, and the first answer counts.
 */
export const ASK_MODES = ['auto', 'computer', 'phone', 'both'] as const;
export type AskMode = (typeof ASK_MODES)[number];
/** One device, as the owner may name it for a single request. */
export type AskDevice = 'computer' | 'phone';
/** Whether the owner is at the computer, as the browser tells it (`chrome.idle`). */
export type Presence = 'active' | 'idle' | 'locked';
/** Where a request asks. */
export type Route = 'computer' | 'phone' | 'both';

export const isAskMode = (value: unknown): value is AskMode => typeof value === 'string' && (ASK_MODES as readonly string[]).includes(value);

/** The mode while the owner has not chosen: the computer with no signing phone, Auto once one is paired. */
export function defaultAskMode(phonePaired: boolean): AskMode {
  return phonePaired ? 'auto' : 'computer';
}

export interface RouteInput {
  setting: AskMode;
  /** What the owner said for this one request; it wins over the setting. */
  askOn?: AskDevice;
  /** A signing phone is paired, shows a request in full, and can sign for the wallet. */
  phoneUsable: boolean;
  /** The wallet can approve on the computer and its signing policy does not leave only the phone. */
  computerUsable: boolean;
  presence: Presence;
  /** How long the request has waited since it was stored. */
  waitedMs: number;
}

/**
 * Where a request asks now. With only one device that can be used, that device, whatever was
 * chosen or said; with neither, the computer, where the page says why nothing can approve.
 */
export function route(input: RouteInput): Route {
  if (!input.phoneUsable) return 'computer';
  if (!input.computerUsable) return 'phone';
  if (input.askOn) return input.askOn;
  if (input.setting === 'computer' || input.setting === 'phone' || input.setting === 'both') return input.setting;
  if (input.presence !== 'active') return 'phone';
  return input.waitedMs >= AGENT_ROUTE_AUTO_PUSH_MS ? 'both' : 'computer';
}

/** The mode in force: the chosen one while both devices can be used, else the one device that can. */
export function modeInForce(mode: AskMode, usable: { phone: boolean; computer: boolean }): AskMode {
  if (!usable.phone) return 'computer';
  if (!usable.computer) return 'phone';
  return mode;
}
