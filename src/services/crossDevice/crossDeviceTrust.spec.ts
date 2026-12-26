import { describe, it, expect } from 'vitest';
import {
  defaultRemoteSigningSettings,
  isDeviceTrusted,
  requiresRemoteForSend,
  hasTrustedDevice,
  hasPairedSigner,
  pairedSigners,
  soleSignerDeviceId,
  setEnabled,
  setPolicy,
  trustDevice,
  untrustDevice,
  pairingFingerprint,
  noteDeviceCapabilities,
  signersNotShowingAgentRequests,
  signersShowAgentRequests,
  type RemoteSigningSettings,
} from './crossDeviceTrust';
import { AGENT_REQUEST_CAP } from './protocol';

const DEV = { deviceId: 'aa11', pubKey: 'beef', label: 'iPhone', platform: 'ios' };

function withDevice(): RemoteSigningSettings {
  return trustDevice(defaultRemoteSigningSettings(), DEV, 1000);
}

describe('crossDeviceTrust defaults', () => {
  it('defaults to disabled, ask, no trusted devices', () => {
    const s = defaultRemoteSigningSettings();
    expect(s.enabled).toBe(false);
    expect(s.policy).toBe('ask');
    expect(s.trustedDevices).toEqual({});
    expect(hasTrustedDevice(s)).toBe(false);
  });
});

describe('isDeviceTrusted (fail-closed pinning)', () => {
  it('untrusted when not pinned', () => {
    expect(isDeviceTrusted(defaultRemoteSigningSettings(), 'aa11', 'beef')).toBe(false);
  });

  it('trusted when pinned and pubKey matches', () => {
    expect(isDeviceTrusted(withDevice(), 'aa11', 'beef')).toBe(true);
  });

  it('NOT trusted when pinned deviceId presents a different pubKey (fail closed)', () => {
    expect(isDeviceTrusted(withDevice(), 'aa11', 'dead')).toBe(false);
  });

  it('untrusted for an unknown deviceId even if some device is pinned', () => {
    expect(isDeviceTrusted(withDevice(), 'bb22', 'beef')).toBe(false);
  });
});

describe('policy', () => {
  it('requiresRemoteForSend only when enabled AND require_remote', () => {
    let s = defaultRemoteSigningSettings();
    expect(requiresRemoteForSend(s)).toBe(false);
    s = setPolicy(s, 'require_remote');
    expect(requiresRemoteForSend(s)).toBe(false); // still disabled
    s = setEnabled(s, true);
    expect(requiresRemoteForSend(s)).toBe(true);
    s = setPolicy(s, 'ask');
    expect(requiresRemoteForSend(s)).toBe(false);
  });
});

describe('reducers are pure and correct', () => {
  it('trustDevice pins with the observed pubKey + timestamp, does not mutate input', () => {
    const base = defaultRemoteSigningSettings();
    const next = trustDevice(base, DEV, 4242);
    expect(base.trustedDevices).toEqual({}); // unchanged
    expect(next.trustedDevices['aa11']).toEqual({
      deviceId: 'aa11', pubKey: 'beef', label: 'iPhone', platform: 'ios', trustedAt: 4242, verified: false,
    });
    expect(hasTrustedDevice(next)).toBe(true);
  });

  it('re-trusting the same deviceId re-pins the new pubKey', () => {
    const s = trustDevice(withDevice(), { ...DEV, pubKey: 'f00d' }, 2000);
    expect(s.trustedDevices['aa11'].pubKey).toBe('f00d');
    expect(isDeviceTrusted(s, 'aa11', 'f00d')).toBe(true);
    expect(isDeviceTrusted(s, 'aa11', 'beef')).toBe(false);
  });

  it('untrustDevice removes and is idempotent, does not mutate input', () => {
    const trusted = withDevice();
    const removed = untrustDevice(trusted, 'aa11');
    expect(trusted.trustedDevices['aa11']).toBeDefined(); // unchanged
    expect(removed.trustedDevices['aa11']).toBeUndefined();
    expect(untrustDevice(removed, 'aa11')).toBe(removed); // idempotent, same ref
  });
});

describe('trustDevice captures signing-capability', () => {
  it('persists hasSigningKey when supplied', () => {
    const s = trustDevice(defaultRemoteSigningSettings(), { ...DEV, hasSigningKey: true }, 1000);
    expect(s.trustedDevices['aa11'].hasSigningKey).toBe(true);
  });

  it('leaves hasSigningKey undefined for a legacy-style pin (no flag supplied)', () => {
    const s = trustDevice(defaultRemoteSigningSettings(), DEV, 1000);
    expect(s.trustedDevices['aa11'].hasSigningKey).toBeUndefined();
  });
});

describe('persistent signer selection (offline-capable, for the wake path)', () => {
  const signer = { deviceId: 'aa11', pubKey: 'beef', label: 'iPhone', platform: 'ios', hasSigningKey: true };
  const signer2 = { deviceId: 'bb22', pubKey: 'f00d', label: 'iPad', platform: 'ios', hasSigningKey: true };
  const nonSigner = { deviceId: 'cc33', pubKey: 'cafe', label: 'Watchtower', platform: 'extension', hasSigningKey: false };

  it('hasPairedSigner is false with no devices', () => {
    expect(hasPairedSigner(defaultRemoteSigningSettings())).toBe(false);
  });

  it('hasPairedSigner is true for a pinned signing-capable device (even if offline)', () => {
    const s = trustDevice(defaultRemoteSigningSettings(), signer, 1000);
    expect(hasPairedSigner(s)).toBe(true);
  });

  it('treats a legacy pin (hasSigningKey undefined) as capable', () => {
    const s = trustDevice(defaultRemoteSigningSettings(), DEV, 1000); // no hasSigningKey
    expect(hasPairedSigner(s)).toBe(true);
    expect(pairedSigners(s)).toHaveLength(1);
  });

  it('excludes a device explicitly flagged hasSigningKey:false', () => {
    const s = trustDevice(defaultRemoteSigningSettings(), nonSigner, 1000);
    expect(hasPairedSigner(s)).toBe(false);
    expect(soleSignerDeviceId(s)).toBeNull();
  });

  it('soleSignerDeviceId returns the single pinned signer, online or not', () => {
    const s = trustDevice(defaultRemoteSigningSettings(), signer, 1000);
    expect(soleSignerDeviceId(s)).toBe('aa11');
  });

  it('soleSignerDeviceId is null with >1 signer (broadcast; picker is later)', () => {
    let s = trustDevice(defaultRemoteSigningSettings(), signer, 1000);
    s = trustDevice(s, signer2, 1001);
    expect(soleSignerDeviceId(s)).toBeNull();
    expect(hasPairedSigner(s)).toBe(true);
  });

  it('a lone signer alongside a non-signer still resolves to the signer', () => {
    let s = trustDevice(defaultRemoteSigningSettings(), signer, 1000);
    s = trustDevice(s, nonSigner, 1001);
    expect(soleSignerDeviceId(s)).toBe('aa11');
  });
});

describe('pairingFingerprint', () => {
  it('is deterministic and formatted as three 4-hex groups', () => {
    const fp = pairingFingerprint('beef');
    expect(fp).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(pairingFingerprint('beef')).toBe(fp);
  });

  it('differs for different public keys', () => {
    expect(pairingFingerprint('beef')).not.toBe(pairingFingerprint('dead'));
  });
});

describe('what a pinned device says it can show (the marked request)', () => {
  const live = (over: Record<string, unknown> = {}) => ({ deviceId: DEV.deviceId, pubKey: DEV.pubKey, ...over });

  it('a pin starts without it, and no signer means no', () => {
    expect(signersShowAgentRequests(defaultRemoteSigningSettings())).toBe(false);
    expect(withDevice().trustedDevices[DEV.deviceId].showsAgentRequests).toBeUndefined();
    expect(signersShowAgentRequests(withDevice())).toBe(false);
  });

  it('a snapshot naming the capability sets it on the pinned device, without mutating the input', () => {
    const before = withDevice();
    const after = noteDeviceCapabilities(before, [live({ caps: [AGENT_REQUEST_CAP] })]);
    expect(after.trustedDevices[DEV.deviceId].showsAgentRequests).toBe(true);
    expect(before.trustedDevices[DEV.deviceId].showsAgentRequests).toBeUndefined();
    expect(signersShowAgentRequests(after)).toBe(true);
  });

  it('a later snapshot without it takes it back', () => {
    const on = noteDeviceCapabilities(withDevice(), [live({ caps: [AGENT_REQUEST_CAP] })]);
    for (const caps of [undefined, [], ['other'], 'agent-request', null]) {
      const off = noteDeviceCapabilities(on, [live({ caps })]);
      expect(off.trustedDevices[DEV.deviceId].showsAgentRequests).toBe(false);
      expect(signersShowAgentRequests(off)).toBe(false);
    }
  });

  it('names the paired signers that have not said so, so the owner can be told which device it is', () => {
    const OLD = { deviceId: 'bb22', pubKey: 'cafe', label: 'Old Pixel', platform: 'android' };
    const two = trustDevice(withDevice(), OLD, 1001);
    expect(signersNotShowingAgentRequests(two).map(d => d.label)).toEqual(['iPhone', 'Old Pixel']);
    // One of the two says so: the other is the one that holds it back.
    const one = noteDeviceCapabilities(two, [live({ caps: [AGENT_REQUEST_CAP] })]);
    expect(signersNotShowingAgentRequests(one).map(d => d.label)).toEqual(['Old Pixel']);
    expect(signersShowAgentRequests(one)).toBe(false);
    const both = noteDeviceCapabilities(one, [{ ...OLD, caps: [AGENT_REQUEST_CAP] }]);
    expect(signersNotShowingAgentRequests(both)).toEqual([]);
    expect(signersShowAgentRequests(both)).toBe(true);
    // A device that holds no signing key is asked for nothing, so it holds nothing back.
    const prover = { ...both, trustedDevices: { ...both.trustedDevices, cc33: { deviceId: 'cc33', pubKey: 'f00d', label: 'Desktop', platform: 'web', trustedAt: 1002, hasSigningKey: false } } };
    expect(signersNotShowingAgentRequests(prover)).toEqual([]);
    expect(signersNotShowingAgentRequests(defaultRemoteSigningSettings())).toEqual([]);
  });

  it('a device absent from the snapshot (a locked phone) keeps what it last said', () => {
    const on = noteDeviceCapabilities(withDevice(), [live({ caps: [AGENT_REQUEST_CAP] })]);
    expect(noteDeviceCapabilities(on, [])).toBe(on);
    expect(noteDeviceCapabilities(on, [{ deviceId: 'other', pubKey: 'cafe', caps: [] }])).toBe(on);
  });

  it('a device under the pinned id with another key says nothing about the pin', () => {
    const pinned = withDevice();
    expect(noteDeviceCapabilities(pinned, [live({ pubKey: 'f00d', caps: [AGENT_REQUEST_CAP] })])).toBe(pinned);
    const on = noteDeviceCapabilities(pinned, [live({ caps: [AGENT_REQUEST_CAP] })]);
    expect(noteDeviceCapabilities(on, [live({ pubKey: 'f00d' })])).toBe(on);
  });

  it('answers the same object when nothing changed, so the caller stores nothing', () => {
    const on = noteDeviceCapabilities(withDevice(), [live({ caps: [AGENT_REQUEST_CAP] })]);
    expect(noteDeviceCapabilities(on, [live({ caps: [AGENT_REQUEST_CAP] })])).toBe(on);
    const off = withDevice();
    expect(noteDeviceCapabilities(off, [live()])).toBe(off);
  });

  it('every paired signer must say so; a device that cannot sign does not count', () => {
    const phone2 = { deviceId: 'bb22', pubKey: 'cafe', label: 'Pixel', platform: 'android' };
    const viewer = { deviceId: 'cc33', pubKey: 'd00d', label: 'Tablet', platform: 'android', hasSigningKey: false };
    let s = trustDevice(trustDevice(trustDevice(defaultRemoteSigningSettings(), DEV, 1), phone2, 2), viewer, 3);
    s = noteDeviceCapabilities(s, [live({ caps: [AGENT_REQUEST_CAP] })]);
    expect(signersShowAgentRequests(s)).toBe(false);
    s = noteDeviceCapabilities(s, [{ deviceId: 'bb22', pubKey: 'cafe', caps: [AGENT_REQUEST_CAP] }]);
    expect(signersShowAgentRequests(s)).toBe(true);
  });

  it('pinning a device again forgets what the old pin said', () => {
    const on = noteDeviceCapabilities(withDevice(), [live({ caps: [AGENT_REQUEST_CAP] })]);
    const repinned = trustDevice(on, { ...DEV, pubKey: 'f00d' }, 2000);
    expect(repinned.trustedDevices[DEV.deviceId].showsAgentRequests).toBeUndefined();
  });
});
