import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Tripwire over background.ts: every request entry point that can lead to a
 * Cardano signature runs its preflights before the approval UI opens.
 *
 * - signTx: the entry refusal (dappSignRefusal): a transaction marked to fail,
 *   then the CIP-113 refusal (refusalForProgrammableInputs). Ledger and Keystone
 *   sign in the page, so the entry check is the only one the prompt gets.
 * - signData: the payload refusal (signDataRefusal: not plain hex, or a reserved subject), so no dApp
 *   or peer gets one of Gero's own proofs signed.
 */

const source = readFileSync(join(__dirname, 'background.ts'), 'utf8');

/** Body of `app.add(<name>, …)` up to the next registration. */
function handler(name: string): string {
  const start = source.indexOf(`\napp.add(${name},`);
  expect(start, name).toBeGreaterThan(0);
  const next = source.indexOf('\napp.add', start + 10);
  return source.slice(start, next < 0 ? undefined : next);
}

/** A `case '<name>': {` block inside a switch, up to the next case. */
function caseBlock(scope: string, name: string): string {
  const start = scope.indexOf(`case '${name}': {`);
  expect(start, name).toBeGreaterThan(0);
  const next = scope.indexOf('\n      case ', start + 10);
  return scope.slice(start, next < 0 ? undefined : next);
}

const cip45 = (() => {
  const start = source.indexOf('app.addToOptions(MessageTypes.CIP45_INVOKE');
  return source.slice(start, source.indexOf('\napp.', start + 10));
})();
const walletConnect = (() => {
  const start = source.indexOf('wcService.onSessionRequest = async');
  return source.slice(start, source.indexOf('// ---- Bitcoin methods ----', start));
})();

/** `check` appears in `block`, before the call that opens the approval. */
function checksBefore(block: string, check: string, route: string) {
  const at = block.indexOf(check);
  expect(at, `${check} missing`).toBeGreaterThan(0);
  expect(at, `${check} after ${route}`).toBeLessThan(block.indexOf(route));
}

describe('signTx entry points run the entry refusal first', () => {
  it('CIP-30 signTx', () => checksBefore(handler('METHOD.signTx'), 'dappSignRefusal(request.data?.tx)', 'routeDappSignPrompt('));
  // CIP-103 (issue 1108): every transaction of the batch, and the software-wallet gate, before the prompt.
  it('CIP-103 signTxs', () => {
    const block = handler('METHOD.signTxs');
    checksBefore(block, 'isWhitelisted(', 'routeDappSignPrompt(');
    checksBefore(block, 'parseSignTxsRequest(', 'routeDappSignPrompt(');
    checksBefore(block, 'decodeBatch(', 'routeDappSignPrompt(');
    checksBefore(block, 'CIP103_HARDWARE_REFUSAL_MESSAGE', 'routeDappSignPrompt(');
    checksBefore(block, 'dappSignRefusal(', 'routeDappSignPrompt(');
    checksBefore(block, 'openDappMarketPass(', 'routeDappSignPrompt(');
  });
  it('SIGN_TXS re-runs the entry refusal on every transaction before signing', () => {
    const start = source.indexOf('app.addToOptions(MessageTypes.SIGN_TXS');
    checksBefore(source.slice(start, source.indexOf('\napp.', start + 10)), 'dappSignRefusal(batch[i].cbor)', 'walletBg.signTx(');
  });
  it('the signTxs popup gets the validated payload, not the raw request data', () => {
    const router = source.slice(source.indexOf('function routeDappSignPrompt('), source.indexOf('\napp.add(METHOD.signTx,'));
    expect(router).toContain("...(panelMethod === 'signTxs' ? { data: payload } : {}),");
  });
  it('WalletConnect cardano_signTx', () => checksBefore(caseBlock(walletConnect, 'cardano_signTx'), 'dappSignRefusal(wcTx)', 'routeWcSigningRequest('));
  it('CIP-45 signTx', () => {
    const block = caseBlock(cip45, 'signTx');
    checksBefore(block, 'dappSignRefusal(params.tx)', 'routeCip45SigningRequest(');
    expect(block).toContain('fail(APIError.Refused.code, signRefusal)');
  });
  it('the cross-device relay', () => {
    const start = source.indexOf('app.addToOptions(MessageTypes.REQUEST_CROSS_DEVICE_SIGNATURE');
    checksBefore(source.slice(start, source.indexOf('\napp.', start + 10)), 'dappSignRefusal(unsignedCbor)', 'signing.requestSignature(');
  });

  // The flag is read from the CBOR, ahead of the CIP-113 checks, and the reply names which refusal it is.
  it('refuses a transaction marked to fail before anything else, by its own message', () => {
    const body = source.slice(source.indexOf('function dappSignRefusal('), source.indexOf('\n}\n', source.indexOf('function dappSignRefusal(')));
    checksBefore(body, 'if (isMarkedToFailCbor(txCbor)) return MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE;', 'refusalForProgrammableInputs(txCbor)');
  });
});

describe('signData entry points refuse a non-hex payload and Gero\'s reserved subjects first', () => {
  it('CIP-30 signData', () => checksBefore(handler('METHOD.signData'), 'signDataRefusal(request.data?.payload)', 'sendToMiniGero('));
  it('WalletConnect cardano_signData', () => checksBefore(caseBlock(walletConnect, 'cardano_signData'), 'signDataRefusal(wcParams.payload)', 'routeWcSigningRequest('));
  it('CIP-45 signData', () => checksBefore(caseBlock(cip45, 'signData'), 'signDataRefusal(params.payload)', 'routeCip45SigningRequest('));
});

describe('CIP-45 approvals mark the website as named by the peer', () => {
  const route = source.slice(source.indexOf('async function routeCip45SigningRequest('), source.indexOf('app.addToOptions(MessageTypes.CIP45_INVOKE'));

  it('in the request, before either surface gets it, and in the popup address', () => {
    checksBefore(route, 'peerNamedSite: true', 'sendToMiniGero(');
    checksBefore(route, "peerNamed: '1'", 'focusOrCreatePopup(');
  });
});
