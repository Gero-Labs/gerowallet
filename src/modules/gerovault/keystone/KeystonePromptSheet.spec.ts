// The Keystone sheet (GV-108): one request at a time, its QR code first and the camera after Next;
// what the camera reads answers that request only; closing the sheet refuses it; and while a vault
// transaction waits, the sheet lists what the device shows (tokens by policy id and asset name, the
// TTL and validity start) and says it does not show the key. A request needs a mounted sheet: without
// one it is refused at once, and the last sheet going away refuses the one up. A scanner that stops
// (another QR code, no camera) says so and starts again on Scan again, the request still up.
import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createVuetify } from 'vuetify';
import KeystonePromptSheet from './KeystonePromptSheet.vue';
import { askKeystone, cancelKeystone, keystonePrompt, type KeystonePrompt } from './keystonePrompt';
import type { DevicePreview } from '@/modules/gerovault/ledger/devicePreview';

const vuetify = createVuetify();
const REQUEST = { type: 'cardano-sign-request', cbor: 'a0' };
const AnimatedQRScannerStub = { name: 'AnimatedQRScanner', props: ['urTypes'], emits: ['scan', 'error', 'videoLoaded'], template: '<div>{{ urTypes.join(",") }}</div>' };

function render() {
  return mount(KeystonePromptSheet, {
    global: {
      plugins: [vuetify],
      mocks: { $t: (key: string) => key },
      stubs: {
        BaseDialog: { props: ['isOpen'], emits: ['close'], template: '<div v-if="isOpen"><button data-test="dialog-close" @click="$emit(\'close\')" /><slot /></div>' },
        AnimatedQRCode: { props: ['type', 'cbor'], template: '<div data-test="qr">{{ type }}:{{ cbor }}</div>' },
        AnimatedQRScanner: AnimatedQRScannerStub,
        QrViewfinder: { template: '<div><slot /></div>' },
        GButton: { emits: ['click'], template: '<button @click="$emit(\'click\')"><slot /></button>' },
      },
    },
  });
}

const by = (w: ReturnType<typeof render>, id: string) => w.find(`[data-test="${id}"]`);

afterEach(() => cancelKeystone());
enableAutoUnmount(afterEach);

const PREVIEW: DevicePreview = {
  outputs: [{ address: 'addr_test1payee', ada: '2', tokens: [], change: false }, { address: 'addr_test1vault', ada: '7', tokens: [], change: true }],
  fee: '0.2',
  certificates: [],
  withdrawals: [],
  votes: [],
  more: false,
  paths: [],
  validFrom: false,
};

describe('the Keystone sheet', () => {
  it('shows the QR code, then the camera, and answers the request with what it read', async () => {
    const w = render();
    const answer = askKeystone({ step: 'sign', sign: PREVIEW, request: REQUEST, answerTypes: ['cardano-signature'] });
    await flushPromises();
    expect(by(w, 'keystone-prompt-request').text()).toBe('cardano-sign-request:a0');
    expect(by(w, 'keystone-prompt-no-paths').exists()).toBe(true);
    expect(by(w, 'ledger-prompt-change').exists()).toBe(true);
    await by(w, 'keystone-prompt-next').trigger('click');
    expect(by(w, 'keystone-prompt-request').exists()).toBe(false);
    expect(by(w, 'keystone-prompt-scanner').text()).toBe('cardano-signature');
    const scanned = { type: 'cardano-signature', cbor: new Uint8Array([1]) };
    w.findComponent(AnimatedQRScannerStub).vm.$emit('scan', scanned);
    await expect(answer).resolves.toBe(scanned);
    await flushPromises();
    expect(keystonePrompt.current).toBeNull();
    expect(by(w, 'keystone-prompt').exists()).toBe(false);
  });

  it('refuses the request when closed, and starts the next one on its QR code', async () => {
    const w = render();
    const first = askKeystone({ step: 'export', request: REQUEST, answerTypes: ['crypto-multi-accounts'] });
    await flushPromises();
    await by(w, 'keystone-prompt-next').trigger('click');
    await by(w, 'dialog-close').trigger('click');
    await expect(first).rejects.toMatchObject({ code: 'KEYSTONE_CANCELLED' });
    const second = askKeystone({ step: 'attest', kind: 'invite', path: "m/1854'/1815'/0'/0/1", digest: 'ab'.repeat(32), request: REQUEST, answerTypes: ['cardano-signature'] });
    await flushPromises();
    expect(by(w, 'keystone-prompt-request').exists()).toBe(true);
    expect(by(w, 'keystone-prompt-path').text()).toBe("m/1854'/1815'/0'/0/1");
    expect(by(w, 'keystone-prompt-digest').text()).toBe('abab '.repeat(16).trim());
    await by(w, 'keystone-prompt-back').trigger('click');
    await expect(second).rejects.toMatchObject({ code: 'KEYSTONE_CANCELLED' });
  });

  it('never lets an older request\'s answer or a second request settle the wrong one', async () => {
    render();
    const first = askKeystone({ step: 'export', request: REQUEST, answerTypes: ['crypto-multi-accounts'] }) as Promise<unknown>;
    const id = (keystonePrompt.current as KeystonePrompt & { id: number }).id;
    const second = askKeystone({ step: 'export', request: REQUEST, answerTypes: ['crypto-multi-accounts'] });
    await expect(first).rejects.toMatchObject({ code: 'KEYSTONE_CANCELLED' });
    cancelKeystone(id);
    expect(keystonePrompt.current).not.toBeNull();
    cancelKeystone();
    await expect(second).rejects.toMatchObject({ code: 'KEYSTONE_CANCELLED' });
  });

  it('refuses a request at once while no sheet is mounted, and the one up when the last sheet goes', async () => {
    await expect(askKeystone({ step: 'export', request: REQUEST, answerTypes: ['crypto-multi-accounts'] })).rejects.toMatchObject({ code: 'KEYSTONE_UNREACHABLE' });
    expect(keystonePrompt.current).toBeNull();
    const a = render();
    const b = render();
    const up = askKeystone({ step: 'export', request: REQUEST, answerTypes: ['crypto-multi-accounts'] });
    a.unmount();
    expect(keystonePrompt.current).not.toBeNull();
    b.unmount();
    await expect(up).rejects.toMatchObject({ code: 'KEYSTONE_UNREACHABLE' });
    expect(keystonePrompt.current).toBeNull();
  });

  it('says why the scanner stopped and starts it again on Scan again, the request still up', async () => {
    const w = render();
    const answer = askKeystone({ step: 'sign', sign: PREVIEW, request: REQUEST, answerTypes: ['cardano-signature'] });
    await flushPromises();
    await by(w, 'keystone-prompt-next').trigger('click');
    expect(by(w, 'keystone-prompt-rescan').exists()).toBe(false);
    // Another UR type, read in full: the scanner stops.
    w.findComponent(AnimatedQRScannerStub).vm.$emit('error', 'UNEXPECTED_QRCODE');
    await flushPromises();
    expect(by(w, 'keystone-prompt-stage').text()).toBe('gerovault.keystone.error.wrongQr');
    const stopped = w.findComponent(AnimatedQRScannerStub).vm;
    await by(w, 'keystone-prompt-rescan').trigger('click');
    expect(by(w, 'keystone-prompt-stage').text()).toBe('gerovault.keystone.scan.read');
    expect(w.findComponent(AnimatedQRScannerStub).vm).not.toBe(stopped);
    // No camera.
    w.findComponent(AnimatedQRScannerStub).vm.$emit('videoLoaded', false, 'NO_WEBCAM_ACCESS');
    await flushPromises();
    expect(by(w, 'keystone-prompt-stage').text()).toBe('gerovault.keystone.scan.noCamera');
    w.findComponent(AnimatedQRScannerStub).vm.$emit('videoLoaded', true);
    await flushPromises();
    expect(by(w, 'keystone-prompt-stage').text()).toBe('gerovault.keystone.scan.read');
    const scanned = { type: 'cardano-signature', cbor: new Uint8Array([2]) };
    w.findComponent(AnimatedQRScannerStub).vm.$emit('scan', scanned);
    await expect(answer).resolves.toBe(scanned);
  });

  it('names tokens and validity as the Keystone does, and says what else it shows in its own words', async () => {
    const w = render();
    const policy = 'cd'.repeat(28);
    void askKeystone({
      step: 'sign',
      sign: {
        ...PREVIEW,
        outputs: [{ address: 'addr_test1payee', ada: '2', tokens: [{ fingerprint: 'asset1xyz', id: `${policy}#4142`, quantity: '42' }], change: false }],
        more: true,
        validFrom: true,
        ttl: '2500',
        validityStart: '1000',
      },
      request: REQUEST,
      answerTypes: ['cardano-signature'],
    }).catch(() => undefined);
    await flushPromises();
    expect(by(w, 'ledger-prompt-token').text()).toContain(`${policy}#4142`);
    expect(by(w, 'ledger-prompt-token').text()).not.toContain('asset1xyz');
    expect(by(w, 'keystone-prompt-ttl').text()).toBe('2500');
    expect(by(w, 'keystone-prompt-validity-start').text()).toBe('1000');
    expect(by(w, 'keystone-prompt-more').text()).toBe('gerovault.keystone.sign.more');
  });
});
