import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('@/db/wallet-db', () => ({ getDb: db.open }));

import { loadRemoteSigningSettings, readRemoteSigningSettings } from './crossDeviceSettings';

const table = (row: unknown) => ({ table: () => ({ where: () => ({ first: async () => row }) }) });

// A caller that decides whether something may sign on this computer must tell "the owner set no
// rule" from "the rule is not known". `loadRemoteSigningSettings` answers the disabled defaults
// for both, which reads as leave to sign after a failed read.
describe('reading a wallet\'s remote signing settings', () => {
  beforeEach(() => {
    db.open.mockReset();
    // The read reports a failure on the console; that is expected here.
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('answers nothing when the read fails, where the tolerant loader answers the defaults', async () => {
    db.open.mockRejectedValue(new Error('config unavailable'));
    expect(await readRemoteSigningSettings(7)).toBeNull();
    expect(await loadRemoteSigningSettings(7)).toMatchObject({ enabled: false, policy: 'ask' });
  });

  it('answers the defaults for a wallet that has no settings yet: that read succeeded', async () => {
    db.open.mockResolvedValue(table(undefined));
    expect(await readRemoteSigningSettings(7)).toMatchObject({ enabled: false, policy: 'ask', trustedDevices: {} });
  });

  it('answers the stored rule', async () => {
    db.open.mockResolvedValue(table({ value: { enabled: true, policy: 'require_remote', trustedDevices: {} } }));
    expect(await readRemoteSigningSettings(7)).toMatchObject({ enabled: true, policy: 'require_remote' });
    expect(await loadRemoteSigningSettings(7)).toMatchObject({ enabled: true, policy: 'require_remote' });
  });
});
