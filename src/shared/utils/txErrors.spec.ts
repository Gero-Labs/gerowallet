import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import i18n from '@/plugins/i18n';
import { buildFailureText, extractNexusErrorMessage, friendlyDappTxError, friendlyTxError, isCollateralError, isInsufficientAdaError, isMissingInputError, signRefusalText, shortfallLovelaceFromMessage } from './txErrors';
import {
  MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE,
  TREZOR_GOVERNANCE_REFUSAL_MESSAGE,
  TX_SUBMIT_UNCONFIRMED_MESSAGE,
  SUBMIT_API_ENDPOINT_PREFIX,
  SUBMIT_API_HASH_MISMATCH_MESSAGE,
  SUBMIT_API_INVALID_MESSAGE,
  SUBMIT_API_STORAGE_MESSAGE,
  VAULT_SIGN_REFUSAL_MESSAGE,
} from '@/chrome/config';
import { InputLimitError } from '@/api/nexusInputSelection';
import { NFT_MARKET_SIGN_REFUSAL_MESSAGE } from '@/chrome/config';

describe('isCollateralError', () => {
  it('matches a genuine missing-collateral error', () => {
    expect(isCollateralError(
      'Wallet needs a pure-ADA UTxO of at least 5.0 ADA for Plutus collateral. '
      + 'Consolidate or split a UTxO so one entry has no native tokens.',
    )).toBe(true);
  });

  it('matches the collateralReturn-too-small error', () => {
    expect(isCollateralError(
      'Collateral UTxO too small to leave a valid collateralReturn.',
    )).toBe(true);
  });

  // Regression: Nexus's insufficient-ADA message names the bucket it counted
  // ("non-collateral UTxOs"), which the bare 'collateral' substring match used to
  // hijack — the user was told to create an ADA-only UTxO when they simply needed
  // more ADA. Observed in production 2026-08-04.
  it('does NOT claim an insufficient-ADA error is a collateral error', () => {
    const msg = 'Insufficient ADA for DUST registration. Required: ~3.353340 ADA '
      + '(script output + fee), available in non-collateral UTxOs: 2.100000 ADA';
    expect(isInsufficientAdaError(msg)).toBe(true);
    expect(isCollateralError(msg)).toBe(false);
  });

  it('does not claim a shared-pool outage is the user wallet\'s problem', () => {
    expect(isCollateralError('Collateral pool empty')).toBe(false);
  });
});

describe('extractNexusErrorMessage', () => {
  /** What parseHttpError hands the DUST dialog for a node rejection (trimmed sample, 2026-09-15). */
  const ogmiosRejection = JSON.stringify({
    data: {
      timestamp: '2026-09-15T14:21:27.761127944',
      status: 400,
      error: 'Transaction Submission Failed',
      message: 'Ogmios rejected transaction (400 BAD_REQUEST): ' + JSON.stringify({
        jsonrpc: '2.0',
        method: 'submitTransaction',
        error: {
          code: 3120,
          message: 'Some output values in the transaction are too large. Once serialized, values must be '
            + 'below a certain threshold. That threshold sits around 4 KB during the Mary era, and was then '
            + 'made configurable as a protocol parameter in later era.',
          data: { excessivelyLargeOutputs: [{ address: 'addr1q98q…', value: { ada: { lovelace: 35418749 } } }] },
        },
        id: null,
      }),
      path: '/api/transactions/submit',
    },
    headers: { 'content-type': 'application/json' },
    status: 400,
  });

  it('unwraps an Ogmios rejection down to the node\'s first sentence', () => {
    expect(extractNexusErrorMessage(ogmiosRejection))
      .toBe('Some output values in the transaction are too large.');
  });

  it('keeps a multi-sentence Nexus build message intact', () => {
    const message = 'Insufficient ADA for DUST registration. Required: ~3.353340 ADA '
      + '(script output + fee), available in non-collateral UTxOs: 2.100000 ADA';
    expect(extractNexusErrorMessage(JSON.stringify({ data: { message }, status: 400 }))).toBe(message);
  });

  it('returns a plain-text body and non-JSON input unchanged', () => {
    expect(extractNexusErrorMessage(JSON.stringify({ data: 'Collateral pool empty', status: 503 })))
      .toBe('Collateral pool empty');
    expect(extractNexusErrorMessage('Request timeout - please try again')).toBe('Request timeout - please try again');
  });

  it('still lets the collateral classifier see a wrapped collateral error', () => {
    const wrapped = JSON.stringify({ data: { message: 'Wallet needs a pure-ADA UTxO of at least 5.0 ADA for Plutus collateral.' } });
    expect(isCollateralError(extractNexusErrorMessage(wrapped))).toBe(true);
  });
});

describe('friendlyTxError on submit failures', () => {
  // Regression: the background used to hand the UI the CIP-30 boilerplate
  // "Inputs do not conform to this spec or are otherwise invalid." for an HTTP 502,
  // so a backend outage read as a malformed transaction (ticket, 2026-09-21).
  it('localizes the unconfirmed-submission marker without claiming the tx failed', () => {
    const localized = friendlyTxError(new Error(`${TX_SUBMIT_UNCONFIRMED_MESSAGE} (HTTP 502). It may still have reached the network.`));
    expect(localized).not.toContain(TX_SUBMIT_UNCONFIRMED_MESSAGE);
    expect(localized.toLowerCase()).toContain('could not confirm');
    expect(localized.toLowerCase()).not.toContain('was not sent');
  });

  // A dApp's market transaction is signable only under the approval it was previewed with; once
  // that runs out the worker refuses with a fixed English string, which has to read as a sentence
  // the user can act on, in their own language.
  it('localizes the market signing refusal for a dApp approval, where an approval ran out', () => {
    const localized = friendlyDappTxError(new Error(NFT_MARKET_SIGN_REFUSAL_MESSAGE));
    expect(localized).toBe('This took too long. Start it again.');
    expect(localized).not.toContain('Gero cannot sign');
    expect(friendlyTxError(new Error(NFT_MARKET_SIGN_REFUSAL_MESSAGE), { marketApproval: true })).toBe(localized);
  });

  // A plain Gero Send (or any other flow of the wallet's own) to a listing-script address meets the
  // same refusal. Nothing there took too long: the transaction is simply not one to sign from there.
  it('says so honestly for every other caller: the transaction can only be signed from the market screens', () => {
    const localized = friendlyTxError(new Error(NFT_MARKET_SIGN_REFUSAL_MESSAGE));
    expect(localized).toBe('This transaction touches an NFT listing, so it can only be signed from the market screens.');
    expect(localized).not.toMatch(/took too long|start it again/i);
    expect(localized).not.toContain('Gero cannot sign');
    expect(friendlyTxError(NFT_MARKET_SIGN_REFUSAL_MESSAGE)).toBe(localized);
  });

  it('keeps the market copy for the dApp approval screens only: the side panel and the popup both ask for it', () => {
    const read = (file: string) => readFileSync(join(__dirname, file), 'utf8');
    const overlay = read('../../sidepanel/components/DAppOverlay.vue');
    expect(overlay).toContain('friendlyDappTxError(');
    expect(overlay.replace(/friendlyDappTxError/g, '')).not.toMatch(/friendlyTxError\(/);
    // The popup shows device errors as they are, so it reads the refusals alone.
    const popup = read('../../popup/modules/views/SignTx.vue');
    expect(popup).toContain('signRefusalText(message, { marketApproval: true })');
    expect(popup).not.toMatch(/friendlyTxError\(|friendlyDappTxError\(/);
  });

  it('signRefusalText words the market refusal for its caller and leaves any other message alone', () => {
    expect(signRefusalText(NFT_MARKET_SIGN_REFUSAL_MESSAGE, { marketApproval: true })).toBe('This took too long. Start it again.');
    expect(signRefusalText(NFT_MARKET_SIGN_REFUSAL_MESSAGE)).toBe('This transaction touches an NFT listing, so it can only be signed from the market screens.');
    expect(signRefusalText('Device rejected synthetic test request', { marketApproval: true })).toBeUndefined();
  });

  it('leads a plain-text node rejection with what happened, and keeps the node\'s reason after it', () => {
    const raw = 'Wallet could not send the tx. Ogmios rejected tx: The withdrawal amount does not match the reward balance.';
    expect(friendlyTxError(new Error(raw)))
      .toBe('The network didn\'t accept this transaction. Nothing was sent. Reason: The withdrawal amount does not match the reward balance.');
  });

  it('cuts an Ogmios protocol essay to its first sentence', () => {
    const essay = 'Ogmios rejected tx: Invalid transaction; It looks like the given transaction wasn\'t well-formed. '
      + 'Note that I try to decode the transaction in multiple possible eras and it was malformed in ALL eras. '
      + 'Yet, I can\'t pinpoint the exact issue for I do not know in which era / format you intended the transaction to be. '
      + 'The \'data\' field, therefore, contains errors for each era.';
    expect(friendlyTxError(new Error(essay)))
      .toBe('The network didn\'t accept this transaction. Nothing was sent. Reason: Invalid transaction; It looks like the given transaction wasn\'t well-formed.');
  });

  it('keeps the node\'s numbers out of the reason', () => {
    const raw = 'Wallet could not send the tx. Ogmios rejected tx: The transaction fee is too small. | data={"minimumRequiredFee":{"ada":{"lovelace":180000}},"providedFee":{"ada":{"lovelace":170000}}}';
    const shown = friendlyTxError(new Error(raw));
    expect(shown).toBe('The network didn\'t accept this transaction. Nothing was sent. Reason: The transaction fee is too small.');
    expect(shown).not.toContain('data=');
    expect(shown).not.toContain('{');
  });

  it('leaves an error that is not a node rejection as it was', () => {
    expect(friendlyTxError(new Error('Wrong spending password'))).toBe('Wrong spending password');
  });
});

// A mempool refusal reaches the wallet as Ogmios's pointer ("A justification is given as
// 'data.error'") with the node's own reason only in the data. Shown as it came, the user read a
// sentence about a field instead of a reason (preprod, 2026-12-22: a confirmed transaction sent again).
describe('friendlyTxError on a mempool refusal whose reason is in the data', () => {
  const POINTER = 'The transaction couldn\'t be added to the mempool. A justification is given as \'data.error\'.';
  const refused = (data: string) => new Error(`Wallet could not send the tx. Ogmios rejected tx: ${POINTER} | data=${data}`);

  it('says the funds are not available when every input is spent, as for any other missing input', () => {
    const raw = refused('{"error":"All inputs are spent. Transaction has probably already been included"}');
    expect(friendlyTxError(raw)).toBe(i18n.t('errors.inputsUnavailable'));
    expect(friendlyTxError(raw)).not.toContain('data.error');
  });

  it('gives the node\'s own reason for any other mempool refusal, not the pointer to it', () => {
    const shown = friendlyTxError(refused('{"error":"The mempool refused the transaction for a synthetic reason"}'));
    expect(shown).toBe('The network didn\'t accept this transaction. Nothing was sent. Reason: The mempool refused the transaction for a synthetic reason');
    expect(shown).not.toContain('data');
  });

  it('keeps the node\'s sentence when the data carries no reason it can read', () => {
    const plain = 'The network didn\'t accept this transaction. Nothing was sent. Reason: ' + POINTER;
    expect(friendlyTxError(refused('{"error":{"nested":true}}'))).toBe(plain);
    expect(friendlyTxError(refused('not json'))).toBe(plain);
    expect(friendlyTxError(new Error(`Ogmios rejected tx: ${POINTER}`))).toBe(plain);
  });

  it('cuts a long reason to its first sentence and shows no markup from it', () => {
    const long = 'First sentence of the reason. ' + 'More detail that goes on. '.repeat(20);
    expect(friendlyTxError(refused(JSON.stringify({ error: long }))))
      .toBe('The network didn\'t accept this transaction. Nothing was sent. Reason: First sentence of the reason.');
  });
});

describe('friendlyTxError on a transaction outside its validity interval', () => {
  // The node's words, as a user's delegation got them on mainnet on 2026-12-21: built from a
  // tip that was a week old, so its bound had passed before it was signed.
  const ESSAY = 'The transaction is outside of its validity interval. It was either submitted too early or too late. '
    + 'A transaction that has a lower validity bound can only be accepted by the ledger (and make it to the mempool) '
    + 'if the ledger\'s current slot is greater than the specified bound. The upper bound works similarly, as a time to live. '
    + 'The field \'data.currentSlot\' contains the current slot as known of the ledger (this may be different from the current '
    + 'network slot if the ledger is still catching up). The field \'data.validityInterval\' is a reminder of the validity '
    + 'interval provided with the transaction.';
  const EXPIRED = 'The network didn\'t accept this transaction because it expired before it arrived. Nothing was sent. Try again.';
  const NOT_YET = 'The network didn\'t accept this transaction because it isn\'t valid yet. Nothing was sent. Try again in a few minutes.';
  const refused = (data: string) => new Error(`Wallet could not send the tx. Ogmios rejected tx: ${ESSAY} | data=${data}`);

  it('says it expired, that nothing was sent, and what to do, with none of the node\'s text', () => {
    const shown = friendlyTxError(refused('{"validityInterval":{"invalidAfter":205711209},"currentSlot":206315340}'));
    expect(shown).toBe(EXPIRED);
    for (const jargon of ['validity interval', 'Ogmios', 'ledger', 'slot', 'data']) expect(shown).not.toContain(jargon);
  });

  it('says "not valid yet" only when the lower bound is still ahead of the node', () => {
    expect(friendlyTxError(refused('{"validityInterval":{"invalidBefore":206320000,"invalidAfter":206330000},"currentSlot":206315340}'))).toBe(NOT_YET);
    // Both bounds set, and the upper one passed: expired.
    expect(friendlyTxError(refused('{"validityInterval":{"invalidBefore":205700000,"invalidAfter":205711209},"currentSlot":206315340}'))).toBe(EXPIRED);
  });

  it('reads it as expired when the node\'s numbers did not come with it', () => {
    expect(friendlyTxError(new Error(`Ogmios rejected tx: ${ESSAY}`))).toBe(EXPIRED);
    expect(friendlyTxError(new Error('Ogmios rejected tx: OutsideValidityIntervalUTxO'))).toBe(EXPIRED);
  });

  it('finds it inside the JSON a proxy wrapped the refusal in', () => {
    const wrapped = JSON.stringify({
      status: 400,
      data: {
        message: 'Ogmios rejected transaction (400 BAD_REQUEST): ' + JSON.stringify({
          error: { code: 3118, message: ESSAY, data: { validityInterval: { invalidBefore: 206320000 }, currentSlot: 206315340 } },
        }),
      },
    });
    expect(friendlyTxError(new Error(wrapped))).toBe(NOT_YET);
  });

  it('says the same on a dApp approval screen and behind a submit endpoint', () => {
    const error = refused('{"validityInterval":{"invalidAfter":205711209},"currentSlot":206315340}');
    expect(friendlyDappTxError(error)).toBe(EXPIRED);
    expect(friendlyTxError(new Error(SUBMIT_API_ENDPOINT_PREFIX + error.message))).toBe(`Your submit endpoint: ${EXPIRED}`);
  });
});

describe('friendlyTxError on a signing refusal', () => {
  it('localizes the background\'s refusal of a transaction marked to fail', () => {
    expect(friendlyTxError(new Error(MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE))).toBe(i18n.t('errors.markedToFailRefused'));
  });

  it('localizes the Trezor refusal of a body it cannot carry', () => {
    expect(friendlyTxError(new Error(TREZOR_GOVERNANCE_REFUSAL_MESSAGE))).toBe(i18n.t('errors.trezorGovernanceRefused'));
  });

  it('localizes the vault refusal, on the dApp approval screens and anywhere else', () => {
    const text = i18n.t('errors.vaultSignRefused');
    expect(text).toContain('vault');
    expect(friendlyTxError(new Error(VAULT_SIGN_REFUSAL_MESSAGE))).toBe(text);
    expect(friendlyDappTxError(new Error(VAULT_SIGN_REFUSAL_MESSAGE))).toBe(text);
    // The popup (SignTx.vue) reads the refusals alone.
    expect(signRefusalText(VAULT_SIGN_REFUSAL_MESSAGE, { marketApproval: true })).toBe(text);
  });
});

describe('friendlyTxError on Nexus input limits', () => {
  it('explains a wallet too fragmented for one transaction, with both counts', () => {
    const localized = friendlyTxError(new InputLimitError(439, 200));
    expect(localized).toContain('439');
    expect(localized).toContain('200');
    expect(localized.toLowerCase()).toContain('consolidate');
  });

  it('shows the reason behind a Nexus validation rejection, not the bare envelope', () => {
    const localized = friendlyTxError(new Error('Validation failed: utxos: Maximum 200 UTXOs allowed per request'));
    expect(localized).toContain('Maximum 200 UTXOs allowed per request');
    expect(localized).not.toBe('Validation failed');
  });
});

describe('shortfallLovelaceFromMessage', () => {
  it('reads outputs plus fee minus inputs from an insufficient-input rejection', () => {
    expect(shortfallLovelaceFromMessage('Insufficient input in transaction. {ada in inputs: 1000000, ada in outputs: 5000000, fee 170000}'))
      .toBe(BigInt(4_170_000));
  });

  it('reads required minus available from a change min-UTxO rejection', () => {
    expect(shortfallLovelaceFromMessage('Insufficient ADA to cover minimum UTXO for change output. Available: 800000 lovelace, required: 1200000 lovelace'))
      .toBe(BigInt(400_000));
  });

  // Nexus's transfer builder, when the inputs it was offered hold less than the outputs:
  // the case a wallet spread over more UTxOs than one request carries runs into.
  it('reads required minus available from a transfer build short of ADA', () => {
    expect(shortfallLovelaceFromMessage('Insufficient ADA. Required: 15000.170000 ADA (15000170000 lovelace), available: 9112.400000 ADA (9112400000 lovelace)'))
      .toBe(BigInt(5_887_770_000));
  });

  it('returns undefined for anything else', () => {
    expect(shortfallLovelaceFromMessage('Validation failed')).toBeUndefined();
    expect(shortfallLovelaceFromMessage('')).toBeUndefined();
  });
});

describe('friendlyTxError: Submit API', () => {
  it('localizes the invalid-setting message', () => {
    expect(friendlyTxError(new Error(SUBMIT_API_INVALID_MESSAGE))).toBe('Your Submit API setting is invalid. Fix it in Settings > Advanced.');
  });

  it('localizes the hash-mismatch message', () => {
    expect(friendlyTxError(new Error(SUBMIT_API_HASH_MISMATCH_MESSAGE)))
      .toBe('Your submit endpoint returned a different transaction ID. Check your transaction history before sending again.');
  });

  it('localizes the storage-unavailable message through its own key', () => {
    // The English copy equals the constant, so the lookup itself is what proves the mapping.
    const translate = vi.spyOn(i18n, 't');
    try {
      expect(friendlyTxError(new Error(SUBMIT_API_STORAGE_MESSAGE)))
        .toBe("Could not read this wallet's Submit API setting. Nothing was sent.");
      expect(translate).toHaveBeenCalledWith('settings.submitApi.errors.storageUnavailable');
    } finally {
      translate.mockRestore();
    }
  });

  it('keeps the endpoint prefix and localizes the reason behind it', () => {
    const raw = `${SUBMIT_API_ENDPOINT_PREFIX}${TX_SUBMIT_UNCONFIRMED_MESSAGE} (HTTP 503). It may still have reached the network.`;
    const localized = friendlyTxError(new Error(raw));
    expect(localized.startsWith('Your submit endpoint: ')).toBe(true);
    expect(localized.toLowerCase()).toContain('could not confirm');
  });

  it('keeps a node rejection reason behind the prefix', () => {
    const raw = `${SUBMIT_API_ENDPOINT_PREFIX}Wallet could not send the tx. Ogmios rejected tx: The withdrawal amount does not match the reward balance.`;
    expect(friendlyTxError(new Error(raw))).toContain('Your submit endpoint: ');
    expect(friendlyTxError(new Error(raw))).toContain('withdrawal amount does not match');
    // Inside that sentence the reason stands alone: one lead, not two.
    expect(friendlyTxError(new Error(raw))).toBe('Your submit endpoint: The withdrawal amount does not match the reward balance.');
  });
});

describe('friendlyTxError on the request rate limit', () => {
  // gero-backend's Nexus proxy answers 429 `{"error":"rate_limit_exceeded","message":"Too many
  // requests — slow down"}`; a sweep on a large wallet hit it (2026-11-02) and the dialog showed
  // the raw text, em dash mangled. The status may come on the enriched error, the words in the
  // message, or both.
  it('localizes a 429 whichever way it arrives', () => {
    const expected = i18n.t('errors.rateLimited');
    const enriched = Object.assign(new Error('Too many requests — slow down'), {
      response: { status: 429, data: { error: 'rate_limit_exceeded', message: 'Too many requests — slow down' } },
    });
    expect(friendlyTxError(enriched)).toBe(expected);
    expect(friendlyTxError(Object.assign(new Error('Request failed with status code 429'), { response: { status: 429 } }))).toBe(expected);
    expect(friendlyTxError(new Error('Too many requests — slow down'))).toBe(expected);
    expect(friendlyTxError(new Error(JSON.stringify({ data: { error: 'rate_limit_exceeded', message: 'slow down' }, status: 429 })))).toBe(expected);
  });

  it('never shows the server text', () => {
    const localized = friendlyTxError(new Error('Too many requests — slow down'));
    expect(localized).not.toContain('slow down');
    expect(localized).not.toBe('errors.rateLimited');
  });
});

// A send the network refuses because it does not know an input: spent already, or (after "Spend
// anyway" on unconfirmed funds, issue 1515) never on chain. The node's own text is not shown.
describe('friendlyTxError on an input the network does not know', () => {
  it.each([
    'Wallet could not send the tx. Ogmios rejected tx: (BadInputsUTxO (fromList [TxIn ...]))',
    'The transaction contains unknown UTxO references as inputs',
  ])('says the funds are not available, for %s', (raw) => {
    const localized = friendlyTxError(new Error(raw));
    expect(localized).toBe(i18n.t('errors.inputsUnavailable'));
    expect(localized).not.toBe('errors.inputsUnavailable');
    expect(localized).not.toContain('BadInputs');
  });

  it('is not mistaken for too little ADA when the node names the imbalance beside it', () => {
    const raw = 'Ogmios rejected tx: BadInputsUTxO, ValueNotConservedUTxO';
    expect(isInsufficientAdaError(raw)).toBe(true);
    expect(friendlyTxError(new Error(raw))).toBe(i18n.t('errors.inputsUnavailable'));
  });
});

describe('isMissingInputError', () => {
  it.each([
    'BadInputsUTxO',
    'Ogmios rejected tx: (BadInputsUTxO (fromList [TxIn ...]))',
    'The transaction contains unknown UTxO references as inputs',
    // The node's mempool check when none of the inputs is in its UTxO set (Conway).
    'Ogmios rejected tx: The transaction couldn\'t be added to the mempool. A justification is given as \'data.error\'. | data={"error":"All inputs are spent. Transaction has probably already been included"}',
  ])('recognises %s', (message) => {
    expect(isMissingInputError(message)).toBe(true);
  });

  it('does not mistake other refusals for it', () => {
    expect(isMissingInputError('ValueNotConservedUTxO')).toBe(false);
    expect(isMissingInputError('OutsideValidityIntervalUTxO')).toBe(false);
  });
});

describe('buildFailureText', () => {
  it('uses the wallet\'s own words alone when it has them', () => {
    expect(buildFailureText(new Error('UTxO Balance Insufficient')))
      .toBe('Not enough ADA to complete this transaction once network fees and the minimum per-output are covered. Add a little more ADA and try again.');
  });

  it('keeps the plain lead and the reason for anything it has no words for', () => {
    expect(buildFailureText(new Error('Epoch parameters not available')))
      .toBe('Failed to build transaction: Epoch parameters not available');
  });

  it('never shows an empty reason', () => {
    expect(buildFailureText(undefined)).toBe('Failed to build transaction: An unknown error occurred');
    expect(buildFailureText(new Error(''))).toBe('Failed to build transaction: An unknown error occurred');
  });
});
