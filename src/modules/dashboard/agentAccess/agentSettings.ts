/**
 * What the two settings dialogs of the AI assistant connector share (`AgentSettingsDialog.vue`):
 * limits as the owner types them, and the choices of "Ask me on". Pure, so the rules are tested
 * without a page. The worker checks every value again; nothing here is a gate.
 */
import type { ProposalLimits, RouteView } from '@/chrome/agentBridge/proposals';
import { ASK_MODES, type AskMode } from '@/chrome/agentBridge/route';
import type { GSegmentedOption } from '@/shared/components/GSegmented/GSegmented.vue';
import { baseUnitsToDecimalString, decimalToBaseUnits } from '@/shared/utils/amount';

/** The coin's smallest unit is a millionth of it. The connector's payments serve Cardano wallets only. */
export const COIN_DECIMALS = 6;

/** The three limit fields as text. */
export interface LimitsDraft {
  perPayment: string;
  perDay: string;
  /** One address per line. */
  recipients: string;
}

type Translate = (key: string, values?: Record<string, unknown>) => string;

/** Stored limits as the fields show them; none as empty fields. */
export function limitsDraft(limits: ProposalLimits | null | undefined): LimitsDraft {
  return {
    perPayment: limits?.perPayment ? baseUnitsToDecimalString(limits.perPayment, COIN_DECIMALS) : '',
    perDay: limits?.perDay ? baseUnitsToDecimalString(limits.perDay, COIN_DECIMALS) : '',
    recipients: (limits?.recipients ?? []).join('\n'),
  };
}

/** A typed amount in the coin's smallest unit; null for an empty field; undefined when it is no amount. */
export function amountUnits(typed: string): string | null | undefined {
  const text = typed.trim();
  if (!text) return null;
  const value = /^\d{1,11}(?:[.,]\d{1,6})?$/.test(text) ? decimalToBaseUnits(text.replace(',', '.'), COIN_DECIMALS) : BigInt(0);
  return value > BigInt(0) ? value.toString() : undefined;
}

/** A typed purchase limit: the same reading as any amount. */
export const purchaseUnits = amountUnits;

const recipientLines = (text: string): string[] => text.split('\n').map(line => line.trim()).filter(Boolean);

/** The limits the fields say, or null when a field holds something that is no amount or no address line. */
export function limitsOf(draft: LimitsDraft): ProposalLimits | null {
  const perPayment = amountUnits(draft.perPayment);
  const perDay = amountUnits(draft.perDay);
  const recipients = recipientLines(draft.recipients);
  if (perPayment === undefined || perDay === undefined || recipients.some(line => /\s/.test(line) || line.length > 128)) return null;
  return { perPayment, perDay, recipients };
}

/** Whether two sets of limits hold the same. No limits at all and "no limit" in every field are the same. */
export function sameLimits(a: ProposalLimits | null | undefined, b: ProposalLimits | null | undefined): boolean {
  const left = limitsDraft(a);
  const right = limitsDraft(b);
  return left.perPayment === right.perPayment && left.perDay === right.perDay && left.recipients === right.recipients;
}

/** One app's own "Ask me on": a mode, or `same` for the setting every app uses that has none. */
export type AskChoice = AskMode | 'same';

/**
 * The choices of "Ask me on". A mode that needs a device which cannot be asked is not offered.
 * With `own` (one app's setting) "Same as all apps" comes first, and can always be chosen.
 */
export function askOptions(route: RouteView, t: Translate, own = false): GSegmentedOption<AskChoice>[] {
  const computer = route.computer === 'ok';
  const phone = route.phone === 'ok';
  const offered: Record<AskMode, boolean> = { auto: computer && phone, computer, phone, both: computer && phone };
  const modes = ASK_MODES.map((mode): GSegmentedOption<AskChoice> => ({
    value: mode, label: t(`agentWallet.route.${mode}`), disabled: !offered[mode], dataTest: `ask-on-${mode}`,
  }));
  return own ? [{ value: 'same', label: t('agentWallet.settings.same'), disabled: false, dataTest: 'ask-on-same' }, ...modes] : modes;
}

/**
 * Why a device cannot be asked: this computer's reason first, since it is the one the owner is at.
 * Empty while both can. A phone that cannot show the request is named when the worker tells which
 * paired devices it is (`names` makes one phrase of them, in the page's language): the newest
 * phone may be fine while an older pairing holds it back.
 */
export function askReason(route: RouteView, t: Translate, names: (items: string[]) => string = items => items.join(', ')): string {
  if (route.computer === 'policy') return t('crossDevice.settings.policyRequireHint');
  if (route.computer === 'policy_unknown') return t('agentWallet.proposals.policyUnknown');
  if (route.computer === 'wallet') return t('agentWallet.proposals.needsPhone');
  if (route.phone === 'none') return t('agentWallet.route.noPhone');
  if (route.phone === 'old') return route.lacking?.length ? t('agentWallet.route.oldPhones', { devices: names(route.lacking) }) : t('agentWallet.route.oldPhone');
  return '';
}
