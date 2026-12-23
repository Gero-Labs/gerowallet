import type { ActivityEntry } from '@/chrome/agentBridge/activity';
import { AGENT_ACTIVITY_MAX_AGE_MS, AGENT_ACTIVITY_MAX_ENTRIES } from '@/chrome/agentBridge/config';
import { csvCell } from '@/shared/utils/csvCell';
import type { AgentAccessStatus } from './agentAccessClient';

export type Assistant = AgentAccessStatus['pairings'][number] & { label: string };
export type LogItem = ActivityEntry & { appId: string };
export const periods = ['24H', '7D', '30D', '90D'] as const;
export type Period = (typeof periods)[number];
const DAY = 86_400_000;
export const retention = { count: AGENT_ACTIVITY_MAX_ENTRIES, days: AGENT_ACTIVITY_MAX_AGE_MS / DAY };
export const periodMs = { '24H': DAY, '7D': 7 * DAY, '30D': 30 * DAY, '90D': AGENT_ACTIVITY_MAX_AGE_MS };
const blocked = new Set([
  'LOCKED',
  'NOT_ENABLED',
  'NOT_PAIRED',
  'NO_WALLET',
  'WALLET_NOT_ALLOWED',
  'CHAIN_NOT_SUPPORTED',
  'NETWORK_NOT_ALLOWED',
  'SCOPE_DENIED',
  'RATE_LIMITED',
  'UNLOCK_PENDING',
  'UNLOCK_COOLDOWN',
  // Proposals: held back by a flag, the wallet's kind, the owner's limits or their answer.
  'NOT_AVAILABLE',
  'WALLET_NOT_SUPPORTED',
  'OWNER_LIMIT',
  'PROPOSAL_PENDING',
  'PROPOSAL_COOLDOWN',
]);
export type Result = 'success' | 'blocked' | 'error';
export function resultOf(outcome: string): Result {
  return outcome === 'ok' ? 'success' : blocked.has(outcome) ? 'blocked' : 'error';
}

// Join only the current pairings. Removed pairings cannot reappear from an older log.
export function activity(ids: string[], logs: Record<string, ActivityEntry[]>, now: number): LogItem[] {
  return ids
    .flatMap(appId =>
      (logs[appId] ?? [])
        .filter(e => e.at <= now && e.at > now - AGENT_ACTIVITY_MAX_AGE_MS)
        .map(({ at, method, outcome }) => ({ appId, at, method, outcome }))
    )
    .sort((a, b) => b.at - a.at);
}

export interface Filters {
  app: string;
  period: Period;
  result?: Result | '';
  tool?: string;
  search?: string;
}
export function filterCalls(log: LogItem[], now: number, filters: Filters) {
  const start = now - periodMs[filters.period];
  const query = filters.search?.trim().toLowerCase();
  return log.filter(
    e =>
      e.at > start &&
      e.at <= now &&
      (!filters.app || filters.app === e.appId) &&
      (!filters.result || filters.result === resultOf(e.outcome)) &&
      (!filters.tool || filters.tool === e.method) &&
      (!query || [e.method, e.outcome, e.appId].some(value => value.toLowerCase().includes(query)))
  );
}

export function summarize(log: LogItem[], period: Period, now: number) {
  const count = period === '24H' ? 24 : period === '7D' ? 28 : 30;
  const span = periodMs[period] / count;
  const start = now - periodMs[period];
  const bins = Array.from({ length: count }, (_, i) => ({ at: start + (i + 1) * span, calls: 0 }));
  const totals = { success: 0, blocked: 0, error: 0 };
  const tools = new Map<string, number>();
  for (const e of log) {
    if (e.at <= start || e.at > now) continue;
    bins[Math.ceil((e.at - start) / span) - 1].calls++;
    totals[resultOf(e.outcome)]++;
    tools.set(e.method, (tools.get(e.method) ?? 0) + 1);
  }
  const calls = totals.success + totals.blocked + totals.error;
  return {
    calls,
    success: calls ? totals.success / calls : null,
    blocked: totals.blocked,
    errors: totals.error,
    bins,
    span,
    tools: [...tools].sort((a, b) => b[1] - a[1]),
  };
}

export function activityCsv(log: LogItem[]) {
  return [
    'Time (UTC),Pairing ID,Tool,Outcome',
    ...log.map(e => [new Date(e.at).toISOString(), e.appId, e.method, e.outcome].map(csvCell).join(',')),
  ].join('\r\n');
}
