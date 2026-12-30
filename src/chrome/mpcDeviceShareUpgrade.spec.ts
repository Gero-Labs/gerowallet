import { describe, expect, it } from 'vitest';
import { isGpw2 } from '@/shared/utils/secretEnvelope';
import { encryptSecret } from '@/shared/utils/passwordSecret';
import { decryptDeviceShare, deviceShareNeedsUpgrade, encryptDeviceShare, type DeviceShareSecret } from '@/shared/utils/mpc/deviceShareCipher';
import { SECRET_FORMAT_FIXTURES as F } from '@/shared/utils/__fixtures__/secretFormats';
import { upgradeMpcDeviceShare, type DeviceShareRow, type DeviceShareStore } from './mpcDeviceShareUpgrade';

// The frozen legacy CryptoJS text blob stands in for an old device share: the
// device-share reader is the generic text reader for this format.
const PW = F.pw;
const LEGACY_PLAIN = 'JBSWY3DPEHPK3PXP';
const secret: DeviceShareSecret = { kind: 'password', password: PW };

class MemoryShares implements DeviceShareStore {
  rows = new Map<number, DeviceShareRow>();
  beforeCas?: () => void;
  async getWallet(id: number) {
    const row = this.rows.get(id);
    return row ? { ...row } : undefined;
  }
  async casDeviceShare(id: number, expected: string, next: string) {
    this.beforeCas?.();
    const row = this.rows.get(id);
    if (!row || row.mpcDeviceShare !== expected || row.mpcDeviceShareNext) return false;
    this.rows.set(id, { ...row, mpcDeviceShare: next });
    return true;
  }
}

const body = (envelope: string) => envelope.slice(envelope.indexOf(':') + 1);

describe('upgradeMpcDeviceShare', () => {
  it.each([
    ['an untagged legacy share', F.securityData.legacy],
    ['a pw.v1-tagged legacy share', `pw.v1:${F.securityData.legacy}`],
  ])('re-seals %s as gpw2 under the pw.v1 tag', async (_label, stored) => {
    const store = new MemoryShares();
    store.rows.set(1, { mpcDeviceShare: stored });
    expect(await upgradeMpcDeviceShare(1, secret, store)).toBe('upgraded');
    const next = store.rows.get(1)!.mpcDeviceShare!;
    expect(next.startsWith('pw.v1:gpw2.')).toBe(true);
    expect(await decryptDeviceShare(next, secret)).toBe(LEGACY_PLAIN);
  });

  it('a gpw1 share becomes gpw2', async () => {
    const store = new MemoryShares();
    store.rows.set(1, { mpcDeviceShare: `pw.v1:${encryptSecret('share', PW)}` });
    expect(await upgradeMpcDeviceShare(1, secret, store)).toBe('upgraded');
    expect(isGpw2(body(store.rows.get(1)!.mpcDeviceShare!))).toBe(true);
    expect(await decryptDeviceShare(store.rows.get(1)!.mpcDeviceShare!, secret)).toBe('share');
  });

  it('leaves a gpw2 share alone', async () => {
    const store = new MemoryShares();
    const current = `pw.v1:${F.securityData.gpw2}`;
    store.rows.set(1, { mpcDeviceShare: current });
    expect(await upgradeMpcDeviceShare(1, secret, store)).toBe('current');
    expect(store.rows.get(1)!.mpcDeviceShare).toBe(current);
  });

  it('never touches a share while a re-split has a next share staged', async () => {
    const store = new MemoryShares();
    store.rows.set(1, { mpcDeviceShare: F.securityData.legacy, mpcDeviceShareNext: 'pw.v1:staged' });
    expect(await upgradeMpcDeviceShare(1, secret, store)).toBe('skipped');
    expect(store.rows.get(1)!.mpcDeviceShare).toBe(F.securityData.legacy);
  });

  it('skips PassKey (PRF) device secrets', async () => {
    const store = new MemoryShares();
    store.rows.set(1, { mpcDeviceShare: 'prf.v1:00' });
    const prf: DeviceShareSecret = { kind: 'prf', prfOutput: new Uint8Array(32), credentialId: 'c', saltId: 's' };
    expect(await upgradeMpcDeviceShare(1, prf, store)).toBe('skipped');
  });

  it('a wrong password or a concurrent write leaves the share exactly as it was', async () => {
    const store = new MemoryShares();
    store.rows.set(1, { mpcDeviceShare: `pw.v1:${encryptSecret('share', PW)}` });
    const before = store.rows.get(1)!.mpcDeviceShare;
    expect(await upgradeMpcDeviceShare(1, { kind: 'password', password: 'wrong' }, store)).toBe('failed');
    expect(store.rows.get(1)!.mpcDeviceShare).toBe(before);

    store.beforeCas = () => { store.rows.set(1, { mpcDeviceShare: 'pw.v1:changed-meanwhile' }); };
    expect(await upgradeMpcDeviceShare(1, secret, store)).toBe('failed');
    expect(store.rows.get(1)!.mpcDeviceShare).toBe('pw.v1:changed-meanwhile');
  });
});

describe('device share format rules', () => {
  it('deviceShareNeedsUpgrade', () => {
    expect(deviceShareNeedsUpgrade(F.securityData.legacy)).toBe(true);
    expect(deviceShareNeedsUpgrade(`pw.v1:${F.securityData.legacy}`)).toBe(true);
    expect(deviceShareNeedsUpgrade(`pw.v1:${encryptSecret('x', PW)}`)).toBe(true);
    expect(deviceShareNeedsUpgrade(`pw.v1:${F.securityData.gpw2}`)).toBe(false);
    expect(deviceShareNeedsUpgrade('prf.v1:00')).toBe(false);
  });

  it('a new device share is always sealed as gpw2', async () => {
    const next = await encryptDeviceShare('new-share', secret);
    expect(isGpw2(body(next))).toBe(true);
    expect(await decryptDeviceShare(next, secret)).toBe('new-share');
  });
});
