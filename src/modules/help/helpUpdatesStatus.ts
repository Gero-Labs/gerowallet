import type { HelpSource } from '@/api/help.api';

/**
 * The warning shown above the Updates list. Empty when every visible source is up to date.
 * One stale source is named with its check date; anything else is summarised.
 */
export function staleStatusFor(visible: HelpSource[], format: {
  name: (source: string) => string;
  date: (value?: string | null) => string;
  /** `others` is given when other visible sources are fresh: the message then has a form for one and for several. */
  text: (key: 'staleOne' | 'unavailableOne' | 'staleSome' | 'staleOneOthersFresh' | 'unavailableOneOthersFresh', params?: Record<string, unknown>, others?: number) => string;
}): string {
  const behind = visible.filter(item => item.status !== 'fresh');
  if (!behind.length) return '';
  if (behind.length > 1) return format.text('staleSome');
  const [only] = behind;
  const others = visible.length - 1;
  // One message for the whole status, never two sentences joined here: each language spaces and orders them itself.
  const say = (key: 'staleOne' | 'unavailableOne', params: Record<string, unknown>): string => (
    others > 0 ? format.text(`${key}OthersFresh`, params, others) : format.text(key, params));
  if (only.status === 'unavailable') return say('unavailableOne', { source: format.name(only.source) });
  const checked = only.mode === 'manual' ? only.lastReviewedAt ?? only.lastSuccessfulSyncAt : only.lastSuccessfulSyncAt ?? only.lastReviewedAt;
  // Without a date the specific sentence would be wrong, so fall back to the summary.
  if (!checked || !Number.isFinite(Date.parse(checked))) return format.text('staleSome');
  return say('staleOne', { source: format.name(only.source), date: format.date(checked) });
}
