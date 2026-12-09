// Copy link (issue 1995): copying again gives the same one-time link while it is open, so a hardware
// wallet is not asked to attest again and one person never has two live links. Each place on screen
// keeps its own link: two cosigners never share one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shallowRef } from 'vue';
import type { SetupViewModel } from './inviteClient';
import { stillOpenLink, useCopyLink } from './useCopyLink';

type LinkRow = SetupViewModel['links'][number];

const NOW = 1_000_000;
const setupWith = (links: LinkRow[]) => ({ links } as unknown as SetupViewModel);
const row = (joinTokenHash: string, over: Partial<LinkRow> = {}): LinkRow => ({ joinTokenHash, kind: 'link', state: 'open', expiresAt: NOW + 60_000, ...over });
const answer = (joinTokenHash: string) => ({ url: `https://gerowallet.io/vault-invite#${joinTokenHash}`, expiresAt: NOW + 60_000, joinTokenHash });

describe('Copy link', () => {
  const writeText = vi.fn(async (_text: string) => undefined);
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  });
  afterEach(() => {
    vi.useRealTimers();
    writeText.mockClear();
  });

  it('copies the same link again while the setup lists it open, and makes no new one', async () => {
    const setup = shallowRef<SetupViewModel | null>(setupWith([]));
    const makeLink = vi.fn(async () => answer('aa'));
    const { copy, copied } = useCopyLink({ setup, makeLink });
    await copy();
    setup.value = setupWith([row('aa')]);
    await copy();
    expect(makeLink).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenNthCalledWith(2, answer('aa').url);
    expect(copied.value).toBe(NOW + 60_000);
  });

  it('makes a new link once the last one was used, withdrawn or expired, or is no longer listed', async () => {
    for (const listed of [[row('aa', { state: 'used' })], [row('aa', { state: 'withdrawn' })], [row('aa', { state: 'expired' })], []]) {
      const setup = shallowRef<SetupViewModel | null>(setupWith([]));
      const makeLink = vi.fn().mockResolvedValueOnce(answer('aa')).mockResolvedValueOnce(answer('bb'));
      const { copy } = useCopyLink({ setup, makeLink });
      await copy();
      setup.value = setupWith(listed);
      await copy();
      expect(makeLink).toHaveBeenCalledTimes(2);
      expect(writeText).toHaveBeenLastCalledWith(answer('bb').url);
    }
  });

  it('after the clipboard refused, copies the same link on the next press', async () => {
    const setup = shallowRef<SetupViewModel | null>(setupWith([row('aa')]));
    const makeLink = vi.fn(async () => answer('aa'));
    const { copy, copied } = useCopyLink({ setup, makeLink });
    writeText.mockRejectedValueOnce(new Error('denied'));
    await expect(copy()).rejects.toThrow('denied');
    expect(copied.value).toBeNull();
    await copy();
    expect(makeLink).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenLastCalledWith(answer('aa').url);
    expect(copied.value).toBe(NOW + 60_000);
  });

  it('never hands one cosigner card\'s link to another', async () => {
    const setup = shallowRef<SetupViewModel | null>(setupWith([row('aa'), row('bb')]));
    const makeLink = vi.fn().mockResolvedValueOnce(answer('aa')).mockResolvedValueOnce(answer('bb'));
    const first = useCopyLink({ setup, makeLink });
    const second = useCopyLink({ setup, makeLink });
    await first.copy();
    await second.copy();
    expect(writeText.mock.calls.map(c => c[0])).toEqual([answer('aa').url, answer('bb').url]);
  });

  it('reads a link past its own expiry as gone, whatever the setup still says', () => {
    const last = { ...answer('aa'), expiresAt: NOW };
    expect(stillOpenLink(last, setupWith([row('aa')]), NOW)).toBeNull();
    expect(stillOpenLink(answer('aa'), setupWith([row('aa', { kind: 'qr' })]), NOW)).toBeNull();
    expect(stillOpenLink(answer('aa'), setupWith([row('aa')]), NOW)).not.toBeNull();
  });
});
