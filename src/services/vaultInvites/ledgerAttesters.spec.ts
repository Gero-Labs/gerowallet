// The worker's ports to the pages that reach a Ledger (GV-105): taken from this extension's pages
// only, named by the worker, and every request answered once: a signature of the right shape, the
// device's own refusal, or "unreachable" when the page goes away or takes too long.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LEDGER_ATTEST_PORT, LedgerVaultError } from '@/modules/gerovault/ledger/ledgerVaultRules';
import { createLedgerAttesterRegistry, type AttesterPort } from './ledgerAttesters';

const OWN = { id: 'gero', root: 'chrome-extension://gero/' };
const subject = { kind: 'inviteAccept' as const, digest: 'ab'.repeat(32), network: 'preprod' as const };
const signed = { signatureHex: '11'.repeat(64), signingPublicKeyHex: '22'.repeat(32), addressFieldHex: '33'.repeat(28) };

function fakePort(sender: Partial<chrome.runtime.MessageSender> = { id: 'gero', url: 'chrome-extension://gero/options.html' }) {
  const onMessage: ((m: unknown) => void)[] = [];
  const onDisconnect: (() => void)[] = [];
  const posted: unknown[] = [];
  const port: AttesterPort = {
    name: LEDGER_ATTEST_PORT,
    sender: sender as chrome.runtime.MessageSender,
    postMessage: m => { posted.push(m); },
    disconnect: vi.fn(),
    onMessage: { addListener: l => { onMessage.push(l); } },
    onDisconnect: { addListener: l => { onDisconnect.push(l); } },
  };
  return {
    port,
    posted,
    reply: (m: unknown) => onMessage.forEach(l => l(m)),
    close: () => onDisconnect.forEach(l => l()),
  };
}

function registry(timeoutMs?: number) {
  let n = 0;
  return createLedgerAttesterRegistry({ own: () => OWN, random: size => new Uint8Array(size).fill(++n), ...(timeoutMs ? { timeoutMs } : {}) });
}

const idOf = (posted: unknown[]) => (posted[0] as { attesterId: string }).attesterId;

afterEach(() => vi.useRealTimers());

describe('taking a port', () => {
  it('names an extension page\'s port and leaves other ports alone', () => {
    const r = registry();
    const page = fakePort();
    expect(r.accept(page.port)).toBe(true);
    expect(page.posted[0]).toEqual({ type: 'hello', attesterId: '01'.repeat(16) });
    expect(r.get(idOf(page.posted))?.live()).toBe(true);
    expect(r.accept({ ...fakePort().port, name: 'other' })).toBe(false);
  });

  it('refuses a content script or another extension, and an id it never gave', () => {
    const r = registry();
    const content = fakePort({ id: 'gero', url: 'https://example.com/', tab: { id: 3 } as chrome.tabs.Tab });
    expect(r.accept(content.port)).toBe(true);
    expect(content.port.disconnect).toHaveBeenCalled();
    expect(content.posted).toEqual([]);
    const foreign = fakePort({ id: 'other', url: 'chrome-extension://other/x.html' });
    r.accept(foreign.port);
    expect(foreign.posted).toEqual([]);
    expect(r.get('ff'.repeat(16))).toBeNull();
    expect(r.get('not hex')).toBeNull();
  });
});

describe('asking for a signature', () => {
  it('sends the index, kind, digest and network and takes the signature back', async () => {
    const r = registry();
    const page = fakePort();
    r.accept(page.port);
    const pending = r.get(idOf(page.posted))!.attest(4, subject);
    expect(page.posted[1]).toEqual({ type: 'attest', reqId: 1, index: 4, kind: 'inviteAccept', digest: subject.digest, network: 'preprod' });
    page.reply({ type: 'busy', reqId: 1 });
    page.reply({ type: 'result', reqId: 1, ok: true, signed });
    await expect(pending).resolves.toEqual(signed);
  });

  it('names the DRep key as signer only when asked to', async () => {
    const r = registry();
    const page = fakePort();
    r.accept(page.port);
    const drepSubject = { ...subject, kind: 'drepKey' as const };
    const pending = r.get(idOf(page.posted))!.attest(4, drepSubject, 'drep');
    expect(page.posted[1]).toEqual({ type: 'attest', reqId: 1, index: 4, kind: 'drepKey', digest: subject.digest, network: subject.network, signer: 'drep' });
    page.reply({ type: 'result', reqId: 1, ok: true, signed });
    await expect(pending).resolves.toEqual(signed);
  });

  it('passes the device\'s refusal on, and reads a malformed answer as a bad signature', async () => {
    const r = registry();
    const page = fakePort();
    r.accept(page.port);
    const attester = r.get(idOf(page.posted))!;
    const refused = attester.attest(0, subject);
    page.reply({ type: 'result', reqId: 1, ok: false, code: 'LEDGER_REJECTED' });
    await expect(refused).rejects.toMatchObject({ code: 'LEDGER_REJECTED' });
    const malformed = attester.attest(0, subject);
    page.reply({ type: 'result', reqId: 2, ok: true, signed: { ...signed, signatureHex: 'x' } });
    await expect(malformed).rejects.toMatchObject({ code: 'LEDGER_BAD_SIGNATURE' });
    const unknown = attester.attest(0, subject);
    page.reply({ type: 'result', reqId: 3, ok: false, code: 'SOMETHING_ELSE' });
    await expect(unknown).rejects.toMatchObject({ code: 'LEDGER_UNREACHABLE' });
  });

  it('takes a Keystone expired-transaction witness, and its own codes (GV-108)', async () => {
    const r = registry();
    const page = fakePort();
    r.accept(page.port);
    const attester = r.get(idOf(page.posted))!;
    const keystone = { method: 'expiredTx', vkeyHex: 'AA'.repeat(32), signatureHex: 'bb'.repeat(64) };
    const ok = attester.attest(0, subject);
    page.reply({ type: 'result', reqId: 1, ok: true, signed: keystone });
    await expect(ok).resolves.toEqual({ method: 'expiredTx', vkeyHex: 'aa'.repeat(32), signatureHex: 'bb'.repeat(64) });
    const malformed = attester.attest(0, subject);
    page.reply({ type: 'result', reqId: 2, ok: true, signed: { ...keystone, vkeyHex: 'aa' } });
    await expect(malformed).rejects.toMatchObject({ code: 'KEYSTONE_BAD_SIGNATURE' });
    const cancelled = attester.attest(0, subject);
    page.reply({ type: 'result', reqId: 3, ok: false, code: 'KEYSTONE_CANCELLED' });
    await expect(cancelled).rejects.toMatchObject({ code: 'KEYSTONE_CANCELLED' });
  });

  it('takes a Trezor page\'s own failure codes (GV-107), and its CIP-8 answer in the Ledger\'s form', async () => {
    const r = registry();
    const page = fakePort();
    r.accept(page.port);
    const attester = r.get(idOf(page.posted))!;
    const rejected = attester.attest(0, subject);
    page.reply({ type: 'result', reqId: 1, ok: false, code: 'TREZOR_REJECTED' });
    await expect(rejected).rejects.toMatchObject({ name: 'TrezorVaultError', code: 'TREZOR_REJECTED' });
    const outdated = attester.attest(0, subject);
    page.reply({ type: 'result', reqId: 2, ok: false, code: 'TREZOR_FIRMWARE_OUTDATED' });
    await expect(outdated).rejects.toMatchObject({ code: 'TREZOR_FIRMWARE_OUTDATED' });
    const ok = attester.attest(0, subject);
    page.reply({ type: 'result', reqId: 3, ok: true, signed });
    await expect(ok).resolves.toEqual(signed);
  });

  it('fails what is pending when the page goes away, and forgets the page', async () => {
    const r = registry();
    const page = fakePort();
    r.accept(page.port);
    const id = idOf(page.posted);
    const attester = r.get(id)!;
    const pending = attester.attest(1, subject);
    page.close();
    await expect(pending).rejects.toBeInstanceOf(LedgerVaultError);
    expect(attester.live()).toBe(false);
    expect(r.get(id)).toBeNull();
    await expect(attester.attest(1, subject)).rejects.toMatchObject({ code: 'LEDGER_UNREACHABLE' });
  });

  it('gives up after the timeout', async () => {
    vi.useFakeTimers();
    const r = registry(1000);
    const page = fakePort();
    r.accept(page.port);
    const pending = r.get(idOf(page.posted))!.attest(1, subject);
    const outcome = expect(pending).rejects.toMatchObject({ code: 'LEDGER_UNREACHABLE' });
    await vi.advanceTimersByTimeAsync(1001);
    await outcome;
  });
});
