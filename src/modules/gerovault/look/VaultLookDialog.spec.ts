// The Customize dialog, mounted: what it writes through the vault store's patch. The file checks
// and the encoder are lookImage.spec.ts's; here they are stood in for, so a "chosen file" is one
// the image module accepted or refused. Template text renders as keys.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import { vaultFixture } from '@/modules/gerovault/detail/__fixtures__/vaultFixtures';
import { bannerImage, picture } from './__fixtures__/webp';
import type { VaultLook } from './lookRules';

const image = vi.hoisted(() => ({ load: vi.fn(), encode: vi.fn() }));
vi.mock('./lookImage', async importOriginal => ({
  ...(await importOriginal<typeof import('./lookImage')>()),
  loadLookSource: image.load,
  encodeLookImage: image.encode,
}));

import { LookImageError } from './lookImage';
import VaultLookDialog from './VaultLookDialog.vue';

enableAutoUnmount(afterEach);

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);

let base: VaultRecord;
beforeAll(async () => {
  base = (await vaultFixture()).record;
});

beforeEach(() => {
  image.load.mockReset();
  image.encode.mockReset();
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:stored');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

function mountDialog(look?: VaultLook, update?: VaultStore['update']) {
  const record: VaultRecord = { ...base, ...(look ? { look } : {}) };
  const save = vi.fn(update ?? (async (_w: number, _v: string, patch: { look?: VaultLook | null }) => {
    const { look: _old, ...rest } = record;
    return (patch.look ? { ...rest, look: patch.look } : rest) as VaultRecord;
  }));
  const wrapper = mount(VaultLookDialog, {
    props: { isOpen: true, record, walletId: 7, store: { update: save } as unknown as VaultStore },
    global: {
      plugins: [createTestVuetify()],
      stubs: { LookCropCanvas: { name: 'LookCropCanvas', props: ['image', 'crop', 'width', 'height'], template: '<canvas data-test="crop-canvas" />' } },
      config: { globalProperties: mockGlobalProperties({ $t }) },
    },
    attachTo: document.body,
  });
  return { wrapper, record, save };
}

const byTest = <T extends HTMLElement = HTMLElement>(test: string): T => {
  const found = document.body.querySelector<T>(`[data-test="${test}"]`);
  if (!found) throw new Error(`no ${test}`);
  return found;
};
async function click(test: string): Promise<void> {
  byTest(test).click();
  await flushPromises();
}
async function typeDescription(value: string): Promise<void> {
  const area = byTest<HTMLTextAreaElement>('vault-look-description');
  area.value = value;
  area.dispatchEvent(new Event('input'));
  await flushPromises();
}
/** A decoded picture, as `loadLookSource` answers one. */
const source = (width: number, height: number) => ({ bitmap: { width, height }, width, height, close: vi.fn() });
async function chooseFile(test: string): Promise<void> {
  const input = byTest<HTMLInputElement>(test);
  Object.defineProperty(input, 'files', { value: [new Blob(['x'])], configurable: true });
  input.dispatchEvent(new Event('change'));
  await flushPromises();
}
const saveDisabled = (): boolean => byTest<HTMLButtonElement>('vault-look-save').disabled;

describe('the Customize dialog', () => {
  it('opens on the stored look, with nothing to save until something changes', () => {
    mountDialog({ banner: { preset: 'ember' }, description: 'House fund' });
    expect(byTest<HTMLTextAreaElement>('vault-look-description').value).toBe('House fund');
    expect(byTest('vault-look-banner-ember').getAttribute('aria-pressed')).toBe('true');
    expect(byTest('vault-look-banner-graphite').getAttribute('aria-pressed')).toBe('false');
    expect(byTest('vault-look-count').textContent).toContain('"count":10,"max":160');
    expect(byTest('vault-look-preview').querySelector('[data-test="vault-banner"]')?.getAttribute('data-banner')).toBe('ember');
    expect(saveDisabled()).toBe(true);
  });

  it('saves a preset and a cleaned description through the vault store’s patch', async () => {
    const { wrapper, record, save } = mountDialog();
    // Never customized: the default look in the preview, and nothing to reset.
    expect(byTest('vault-look-preview').querySelector('[data-test="vault-avatar"]')?.getAttribute('data-avatar')).toBe('shield');
    expect(byTest<HTMLButtonElement>('vault-look-reset').disabled).toBe(true);
    await click('vault-look-banner-aurora');
    await typeDescription('  Payroll on the 1st,\nvendors‮ weekly.  ');
    expect(byTest('vault-look-preview').querySelector('[data-test="vault-banner"]')?.getAttribute('data-banner')).toBe('aurora');
    expect(byTest('vault-look-preview').querySelector('[data-test="vault-avatar"]')?.getAttribute('data-avatar')).toBe('initials');
    await click('vault-look-save');
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(7, record.vaultId, { look: { banner: { preset: 'aurora' }, description: 'Payroll on the 1st, vendors weekly.' } });
    expect(wrapper.emitted('saved')?.[0]?.[0]).toMatchObject({ look: { banner: { preset: 'aurora' } } });
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('encodes a chosen picture as the user framed it, and stores what the encoder answers', async () => {
    const chosen = source(800, 400);
    image.load.mockResolvedValue(chosen);
    image.encode.mockResolvedValue(picture(2048));
    const { record, save } = mountDialog();
    await chooseFile('vault-look-picture-file');
    expect(image.load).toHaveBeenCalledTimes(1);
    expect(byTest('vault-look-cropbox').querySelector('[data-test="crop-canvas"]')).not.toBeNull();
    await click('vault-look-save');
    // Not encoded before Save; then the centred square of the source at zoom 1.
    expect(image.encode).toHaveBeenCalledTimes(1);
    expect(image.encode).toHaveBeenCalledWith(chosen.bitmap, { sx: 200, sy: 0, sw: 400, sh: 400 }, 'picture');
    expect(save).toHaveBeenCalledWith(7, record.vaultId, { look: { banner: { preset: 'graphite' }, picture: picture(2048) } });
  });

  it('encodes an uploaded banner, and selects "Your image"', async () => {
    const chosen = source(1200, 800);
    image.load.mockResolvedValue(chosen);
    image.encode.mockResolvedValue(bannerImage(4096));
    const { record, save } = mountDialog({ banner: { preset: 'lagoon' } });
    await chooseFile('vault-look-banner-file');
    expect(byTest('vault-look-banner-image').getAttribute('aria-pressed')).toBe('true');
    expect(byTest('vault-look-banner-lagoon').getAttribute('aria-pressed')).toBe('false');
    await click('vault-look-save');
    expect(image.encode).toHaveBeenCalledWith(chosen.bitmap, { sx: 0, sy: 200, sw: 1200, sh: 400 }, 'banner');
    expect(save).toHaveBeenCalledWith(7, record.vaultId, { look: { banner: { image: bannerImage(4096) } } });
  });

  it('says why a file was refused, in the hint’s place, and saves nothing of it', async () => {
    image.load.mockRejectedValue(new LookImageError('UNSUPPORTED', 'not an image'));
    const { save } = mountDialog();
    const hint = byTest('vault-look-picture-hint');
    expect(hint.textContent?.trim()).toBe('gerovault.look.picture.note');
    await chooseFile('vault-look-picture-file');
    expect(hint.textContent?.trim()).toBe('gerovault.look.error.UNSUPPORTED');
    expect(hint.getAttribute('role')).toBe('alert');
    expect(saveDisabled()).toBe(true);
    expect(image.encode).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps the stored images as they are when only the description changes', async () => {
    const look: VaultLook = { banner: { image: bannerImage() }, picture: picture() };
    const { record, save } = mountDialog(look);
    expect(byTest('vault-look-banner-image').getAttribute('aria-pressed')).toBe('true');
    await typeDescription('Grants round 4');
    await click('vault-look-save');
    expect(image.encode).not.toHaveBeenCalled();
    const patch = save.mock.calls[0][2] as { look: VaultLook };
    expect(save.mock.calls[0].slice(0, 2)).toEqual([7, record.vaultId]);
    // The very bytes that were stored, not a re-encoding of them.
    expect(patch.look.picture?.bytes).toBe(look.picture?.bytes);
    expect(patch.look.banner).toEqual({ image: bannerImage() });
    expect(patch.look.description).toBe('Grants round 4');
  });

  it('drops the picture with "Use initials"', async () => {
    const { record, save } = mountDialog({ banner: { preset: 'slate' }, picture: picture() });
    await click('vault-look-use-initials');
    expect(byTest('vault-look-preview').querySelector('[data-test="vault-avatar"]')?.getAttribute('data-avatar')).toBe('initials');
    await click('vault-look-save');
    expect(save).toHaveBeenCalledWith(7, record.vaultId, { look: { banner: { preset: 'slate' } } });
  });

  it('resets to the default look: the patch removes it', async () => {
    const { record, save } = mountDialog({ banner: { preset: 'ember' }, picture: picture(), description: 'House fund' });
    await click('vault-look-reset');
    expect(byTest<HTMLTextAreaElement>('vault-look-description').value).toBe('');
    expect(byTest('vault-look-banner-graphite').getAttribute('aria-pressed')).toBe('true');
    expect(byTest('vault-look-preview').querySelector('[data-test="vault-avatar"]')?.getAttribute('data-avatar')).toBe('shield');
    await click('vault-look-save');
    expect(save).toHaveBeenCalledWith(7, record.vaultId, { look: null });
  });

  it('stays open and says so when the save fails', async () => {
    const { wrapper } = mountDialog(undefined, async () => { throw new Error('refused'); });
    await click('vault-look-banner-ember');
    expect(byTest('vault-look-error').textContent).toBe('');
    await click('vault-look-save');
    expect(byTest('vault-look-error').textContent).toBe('gerovault.look.failed');
    expect(wrapper.emitted('saved')).toBeUndefined();
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(saveDisabled()).toBe(false);
  });

  it('writes nothing on Cancel', async () => {
    const { wrapper, save } = mountDialog();
    await click('vault-look-banner-ember');
    await click('vault-look-cancel');
    expect(save).not.toHaveBeenCalled();
    expect(wrapper.emitted('close')).toHaveLength(1);
  });
});
