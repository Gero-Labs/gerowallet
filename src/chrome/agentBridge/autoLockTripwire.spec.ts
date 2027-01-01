/**
 * Assistant requests must never hold off auto-lock. Auto-lock (services/autoLock.ts) locks the
 * wallet once `lastActivityTimestamp` is older than the person's setting, and only a Gero page the
 * person uses may move that time (services/activityTracker.service.ts). This fails if any agent
 * bridge source starts to write it or to reach the code that does.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname);
const FORBIDDEN = [
  'lastActivityTimestamp',
  'activityTracker',
  'updateLastActivity',
  'recordActivity',
  "from '@/shared/utils/security'",
  "from '@/services/autoLock'",
];

function code(text: string): string {
  // Comments may name the rule; only code counts.
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

describe('agent bridge and auto-lock', () => {
  const sources = readdirSync(DIR).filter(name => name.endsWith('.ts') && !name.endsWith('.spec.ts') && name !== 'testKit.ts');

  it('reads the bridge sources', () => {
    expect(sources).toEqual(expect.arrayContaining(['bridge.ts', 'service.ts', 'link.ts', 'reads.ts']));
  });

  it.each(sources)('%s never touches the auto-lock activity time', (name) => {
    const text = code(readFileSync(join(DIR, name), 'utf8'));
    for (const needle of FORBIDDEN) expect(text, `${name} contains ${needle}`).not.toContain(needle);
  });
});
