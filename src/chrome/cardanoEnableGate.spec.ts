import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CardanoEnableGate } from './cardanoEnableGate';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('CardanoEnableGate', () => {
  it('repeated enable() calls from one tab and site share one prompt', async () => {
    const gate = new CardanoEnableGate<string>();
    const prompt = deferred<string>();
    const open = vi.fn(() => prompt.promise);
    const answers = [1, 2, 3].map(() => gate.join(4, 'https://dapp.example', open));
    expect(open).toHaveBeenCalledTimes(1);
    prompt.resolve('refused');
    await expect(Promise.all(answers)).resolves.toEqual(['refused', 'refused', 'refused']);
  });

  it('a call after the prompt was answered opens a new one', async () => {
    const gate = new CardanoEnableGate<string>();
    const open = vi.fn(() => Promise.resolve('ok'));
    await gate.join(4, 'https://dapp.example', open);
    await gate.join(4, 'https://dapp.example', open);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('remembers a Decline per tab and site until the tab is forgotten', () => {
    const gate = new CardanoEnableGate<string>();
    gate.recordDecline(4, 'https://dapp.example');
    expect(gate.declined(4, 'https://dapp.example')).toBe(true);
    expect(gate.declined(4, 'https://other.example')).toBe(false);
    expect(gate.declined(5, 'https://dapp.example')).toBe(false);
    gate.forgetTab(4);
    expect(gate.declined(4, 'https://dapp.example')).toBe(false);
  });

  it('a request with no tab is never remembered as declined', () => {
    const gate = new CardanoEnableGate<string>();
    gate.recordDecline(undefined, 'https://dapp.example');
    expect(gate.declined(undefined, 'https://dapp.example')).toBe(false);
  });
});

describe('CIP-30 enable wiring', () => {
  const bg = readFileSync(join(__dirname, 'background.ts'), 'utf8');
  const start = bg.indexOf('app.add(METHOD.enable,');
  const body = bg.slice(start, bg.indexOf('\napp.add', start + 10));

  it('refuses before any prompt when the logged wallet is not a Cardano wallet', () => {
    const answer = body.slice(body.indexOf('const answerWithoutPrompt'));
    const chainCheck = answer.indexOf('if (!cardanoLogged())');
    expect(chainCheck).toBeGreaterThan(-1);
    expect(chainCheck).toBeLessThan(answer.indexOf('isWhitelisted('));
    const route = body.slice(body.indexOf('const routeEnable'));
    expect(route.indexOf('answerWithoutPrompt()')).toBeLessThan(route.indexOf('cardanoEnableGate.join('));
  });

  it('the logged-out path honours a Decline and shares one login prompt', () => {
    const coldStart = body.slice(body.indexOf('const coldStartEnable = () => {'));
    const declinedCheck = coldStart.indexOf('cardanoEnableGate.declined(tabId, origin)');
    expect(declinedCheck).toBeGreaterThan(-1);
    expect(declinedCheck).toBeLessThan(coldStart.indexOf('openSidebar('));
    expect(coldStart).toContain('cardanoEnableGate.join(tabId, origin, coldStart)');
    // After login the cold-start prompt checks the chain like any other call.
    expect(coldStart).toContain('answerWithoutPrompt() ?? prompt()');
  });

  it('a declined site gets no new prompt, and the tab is forgotten on close and reload', () => {
    expect(body).toContain('cardanoEnableGate.declined(tabId, origin)');
    expect(body).toContain('cardanoEnableGate.recordDecline(tabId, origin)');
    expect(bg.match(/cardanoEnableGate\.forgetTab\(/g)?.length).toBe(2);
  });
});
