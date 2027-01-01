import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Source tripwire for the send dialog's error handling. The errors themselves
// (readable copy per server error code) are unit-tested in
// src/api/midnightApiError.spec.ts, and a retry issuing a new build request in
// src/services/midnight-tx.ledger.spec.ts.
const source = readFileSync(join(__dirname, 'MidnightSendDialog.vue'), 'utf8');

describe('Midnight send dialog errors', () => {
  it('shows the error\'s readable message for both public and private sends', () => {
    expect(source).toContain('errorMessage.value = e instanceof Error ? e.message : String(e);');
    expect(source.match(/showSendError\(e\);/g)?.length).toBe(2);
  });

  it('after LEDGER_MISMATCH the one CTA says try again, for password and PassKey wallets', () => {
    expect(source).toContain("ledgerMismatch.value = midnightApiErrorKind(e) === 'ledgerMismatch';");
    expect(source).toContain("const sendCtaText = computed(() => (ledgerMismatch.value ? t('common.tryAgain') : t('midnight.signAndSend')));");
    expect(source).toContain(':submit-text="sendCtaText"');
    expect(source).toContain(":passkey-text=\"ledgerMismatch ? t('common.tryAgain') : ''\"");
    // Password wallets: the slide control's error state, whose label says to slide again.
    expect(source).toMatch(/const sendSlideState = computed<GSlideConfirmState>\(\(\) => \{\s+if \(sending\.value \|\| checkingLocalProver\.value\) return 'pending';\s+return ledgerMismatch\.value \? 'error' : 'idle';\s+\}\);/);
    expect(source).toMatch(/<GSlideConfirm\s+v-else-if="currentStep === 2 && !isPrfWallet"[\s\S]*?:state="sendSlideState"[\s\S]*?:error-label="t\('slideConfirm\.tryAgain'\)"[\s\S]*?@confirm="submitWithPassword\(\)"\s*\/>/);
    expect(source).not.toContain('canRetryLedgerMismatch');
  });

  it('Continue is the design system\'s primary GButton; Sign and send is the slide control', () => {
    expect(source).toMatch(/<GButton\s+v-if="currentStep === 1"\s+tier="primary"/);
    // The arrow inherits the button's colour; no inline override.
    expect(source).toContain('<v-icon size="small" class="ml-1">mdi-arrow-right</v-icon>');
    // The final tap is a slide (or Enter on it), on the same handler, under the same test id.
    expect(source).toMatch(/<GSlideConfirm\s+v-else-if="currentStep === 2 && !isPrfWallet"[\s\S]*?:label="t\('slideConfirm\.signAndSend'\)"[\s\S]*?data-test="midnight-send-submit"[\s\S]*?@confirm="submitWithPassword\(\)"\s*\/>/);
    expect(source).not.toMatch(/<GButton[^>]*data-test="midnight-send-submit"/);
  });

  it('a paused network or an unsupported ledger is an amber note, not an error, and disables the CTA', () => {
    // After the network upgrade gate's own note (midnightWriteGate.ts), when that is on.
    expect(source).toMatch(/<GNote v-(?:else-)?if="sendBlock" id="midnight-send-blocked" icon="mdi-pause-circle-outline" role="status"/);
    expect(source).not.toContain('midnight-dust-note');
    expect(source).toContain(':loading="sending || checkingLocalProver || !!sendBlock"');
    // The slide control: disabled by the block, held (pending) while sending or checking the prover.
    expect(source).toMatch(/<GSlideConfirm\s+v-else-if="currentStep === 2 && !isPrfWallet"[\s\S]*?:disabled="!!sendBlock"[\s\S]*?\/>/);
    expect(source).toMatch(/<p v-if="errorMessage" role="alert" class="error--text t-caption/);
  });

  it('the note and Try again do not outlive the dialog, the wallet or the network they were for', () => {
    // The dialog stays mounted while closed and keeps its step, so a note left
    // set would greet the next open, even for another wallet, with a disabled CTA.
    expect(source).toMatch(/function clearSendOutcome\(\) \{\s+recoverDustFee\.value = false;\s+sendBlock\.value = null;\s+sendBlockText\.value = '';\s+ledgerMismatch\.value = false;\s+\}/);
    const body = (name: string) => source.match(new RegExp(`function ${name}\\(\\) \\{[\\s\\S]*?\\n\\}`))?.[0] ?? '';
    for (const name of ['onDialogClose', 'resetForm', 'prevStep']) expect(body(name)).toContain('clearSendOutcome();');
    // The approval invalidates on a change of wallet, chain, network, lock,
    // form fields or open state; its callback forgets the outcome too.
    const invalidation = source.match(/const approval = useApprovalFreshness\([\s\S]*?\n\);/)?.[0] ?? '';
    expect(invalidation).toContain('loggedWallet.value?.id, loggedWallet.value?.chain, loggedWallet.value?.network');
    expect(invalidation).toContain('() => props.isOpen');
    expect(invalidation).toContain('clearSendOutcome();');
  });
});
