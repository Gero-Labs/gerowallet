import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  anchorIdentity,
  currentDRepProfile,
  drepCertificateKind,
  isRegisteredDRep,
  signedFeeLovelace,
} from '@/modules/governance/views/becomeDRep.state';

describe('isRegisteredDRep', () => {
  it('is true for a live registration', () => {
    expect(isRegisteredDRep({ registered: true })).toBe(true);
  });

  it('is FALSE for a retired DRep, so it can register again', () => {
    // The regression: a retired DRep still has a row. Keying off the row's mere
    // existence stranded the user on the retire panel with no way back.
    expect(isRegisteredDRep({ registered: false })).toBe(false);
  });

  it('is false when there is no row at all', () => {
    expect(isRegisteredDRep(null)).toBe(false);
    expect(isRegisteredDRep(undefined)).toBe(false);
  });

  it('treats an unprojected field as registered, never as a chance to re-register', () => {
    // Only an explicit false is retirement. A missing field must not send an
    // already-registered DRep back through registration: that locks a second
    // deposit on a certificate the chain will reject.
    expect(isRegisteredDRep({})).toBe(true);
    expect(isRegisteredDRep({ registered: null })).toBe(true);
    expect(isRegisteredDRep({ registered: undefined })).toBe(true);
  });
});

describe('anchorIdentity', () => {
  const HASH = '3cb47c310b41dfa8d88904a26f0501b3804ffcb6732555a6f5b69f13a53b03ef';

  it('is stable for the same url and hash', () => {
    expect(anchorIdentity('https://example.org/a.jsonld', HASH)).toBe(
      anchorIdentity('https://example.org/a.jsonld', HASH)
    );
  });

  it('changes when the URL changes, even though the document did not', () => {
    expect(anchorIdentity('https://example.org/a.jsonld', HASH)).not.toBe(
      anchorIdentity('https://example.org/b.jsonld', HASH)
    );
  });

  it('changes when the document hash changes, even at the same URL', () => {
    expect(anchorIdentity('https://example.org/a.jsonld', HASH)).not.toBe(
      anchorIdentity('https://example.org/a.jsonld', HASH.replace(/^3/, '4'))
    );
  });

  it('ignores surrounding whitespace and hash casing', () => {
    expect(anchorIdentity('  https://example.org/a.jsonld  ', HASH.toUpperCase())).toBe(
      anchorIdentity('https://example.org/a.jsonld', HASH)
    );
  });

  it('never collides with the empty "nothing built yet" marker', () => {
    expect(anchorIdentity('', '')).not.toBe('');
  });
});

describe('build invalidation (the reported scenario)', () => {
  // Models exactly what the view does: a built transaction is only usable while
  // the anchor it was built for still matches the form. Written as the reported
  // sequence so the regression is legible.
  const HASH = '3cb47c310b41dfa8d88904a26f0501b3804ffcb6732555a6f5b69f13a53b03ef';

  function flow() {
    return {
      url: '',
      hash: HASH,
      builtFor: '',
      build(): void {
        this.builtFor = anchorIdentity(this.url, this.hash);
      },
      get stale(): boolean {
        return this.builtFor !== anchorIdentity(this.url, this.hash);
      },
    };
  }

  it('a fresh build is not stale', () => {
    const state = flow();
    state.url = 'https://example.org/a.jsonld';
    state.build();
    expect(state.stale).toBe(false);
  });

  it('editing ONLY the URL after building invalidates the transaction', () => {
    const state = flow();
    state.url = 'https://example.org/a.jsonld';
    state.build();
    state.url = 'https://example.org/b.jsonld';
    expect(state.stale).toBe(true);
  });

  it('editing the profile after building invalidates the transaction', () => {
    const state = flow();
    state.url = 'https://example.org/a.jsonld';
    state.build();
    state.hash = HASH.replace(/^3/, '4');
    expect(state.stale).toBe(true);
  });

  it('nothing built yet is stale', () => {
    const state = flow();
    state.url = 'https://example.org/a.jsonld';
    expect(state.stale).toBe(true);
  });

  it('rebuilding after the edit clears the staleness', () => {
    const state = flow();
    state.url = 'https://example.org/a.jsonld';
    state.build();
    state.url = 'https://example.org/b.jsonld';
    state.build();
    expect(state.stale).toBe(false);
  });
});

describe('signedFeeLovelace', () => {
  it("shows the fee in the transaction being signed, not the build service's estimate", () => {
    // Nexus returns estimated_fee next to tx_cbor. A compromised build could report
    // 0.17 ADA while the bytes pay 4.9; the review step must show what is signed.
    const tx = { body: { fee: 4_900_000n } } as unknown as Parameters<typeof signedFeeLovelace>[0];
    expect(signedFeeLovelace(tx)).toBe('4900000');
  });

  it('is what the review step shows: the view never reads the reported estimate', () => {
    const view = readFileSync(join(__dirname, 'BecomeDRep.vue'), 'utf8');
    expect(view).toContain('estimatedFee.value = signedFeeLovelace(txData.value)');
    expect(view).not.toContain('estimated_fee');
  });
});

describe('currentDRepProfile', () => {
  const SHA = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const row = (body: unknown) => ({ registered: true, metadata: { meta_json: { body } } });

  it('reads the fields the form holds, as bare strings or JSON-LD values', () => {
    const current = currentDRepProfile(row({
      givenName: ' GeroWallet ',
      objectives: { '@value': 'Fund what builds Cardano.' },
      motivations: 'We are builders.',
      qualifications: 'We ship a wallet.',
      paymentAddress: 'addr1qxy',
      image: { '@type': 'ImageObject', contentUrl: 'https://gerowallet.io/logo.png', sha256: SHA.toUpperCase() },
      references: [
        { '@type': 'Link', label: 'Website', uri: 'https://gerowallet.io' },
        { '@type': 'Identity', label: 'X', uri: 'https://x.com/GeroWallet' },
        { '@type': 'Other', label: 'Forum', uri: 'https://forum.cardano.org/u/gero' },
      ],
    }));
    expect(current).toEqual({
      profile: {
        givenName: 'GeroWallet',
        objectives: 'Fund what builds Cardano.',
        motivations: 'We are builders.',
        qualifications: 'We ship a wallet.',
        paymentAddress: 'addr1qxy',
        image: { contentUrl: 'https://gerowallet.io/logo.png', sha256: SHA },
        references: [
          { type: 'Link', label: 'Website', uri: 'https://gerowallet.io' },
          { type: 'Identity', label: 'X', uri: 'https://x.com/GeroWallet' },
          { type: 'Other', label: 'Forum', uri: 'https://forum.cardano.org/u/gero' },
        ],
      },
      notCarried: [],
    });
  });

  it('is null when the row carries no document, so the form can say it starts empty', () => {
    for (const record of [null, undefined, 'x', {}, { registered: true }, { metadata: null }, { metadata: { meta_json: null } },
      row(null), row([]), row({}), row({ givenName: '  ' })]) {
      expect(currentDRepProfile(record)).toBeNull();
    }
  });

  it('names every part of the document the form has no field for', () => {
    const current = currentDRepProfile(row({ givenName: 'A', doNotList: true, dRepName: 'legacy' }));
    expect(current?.notCarried).toEqual(['doNotList', 'dRepName']);
    // Even when nothing else is readable: publishing would still remove it.
    expect(currentDRepProfile(row({ doNotList: true }))?.notCarried).toEqual(['doNotList']);
  });

  it('carries a picture as a link with its fingerprint, and names any other form of it', () => {
    const image = (value: unknown) => currentDRepProfile(row({ givenName: 'A', image: value }));
    expect(image({ contentUrl: 'ipfs://bafyimage', sha256: SHA })?.profile.image).toEqual({ contentUrl: 'ipfs://bafyimage', sha256: SHA });
    // A link whose fingerprint is missing or malformed is carried without one: the form then asks for the file.
    expect(image({ contentUrl: 'https://a.example/p.png', sha256: 'nothex' })?.profile.image).toEqual({ contentUrl: 'https://a.example/p.png' });
    expect(image('https://a.example/p.png')?.profile.image).toEqual({ contentUrl: 'https://a.example/p.png' });
    for (const inline of [{ contentUrl: 'data:image/png;base64,AAAA' }, { contentUrl: 'javascript:alert(1)', sha256: SHA }, 42]) {
      const current = image(inline);
      expect(current?.profile.image).toBeNull();
      expect(current?.notCarried).toEqual(['image']);
    }
  });

  it('drops a reference it cannot publish again, and says references were left behind', () => {
    const current = currentDRepProfile(row({
      givenName: 'A',
      references: [
        { '@type': 'Link', label: 'Website', uri: 'https://gerowallet.io' },
        { '@type': 'GovernanceMetadata', label: 'Old', uri: 'https://a.example' },
        { '@type': 'Link', label: '', uri: 'https://b.example' },
        'not a row',
      ],
    }));
    expect(current?.profile.references).toEqual([{ type: 'Link', label: 'Website', uri: 'https://gerowallet.io' }]);
    expect(current?.notCarried).toEqual(['references']);
    expect(currentDRepProfile(row({ givenName: 'A', references: 'https://gerowallet.io' }))?.notCarried).toEqual(['references']);
  });

  it('takes at most ten references, as the form holds', () => {
    const references = Array.from({ length: 12 }, (_, i) => ({ '@type': 'Link', label: `L${i}`, uri: `https://a.example/${i}` }));
    const current = currentDRepProfile(row({ givenName: 'A', references }));
    expect(current?.profile.references).toHaveLength(10);
    expect(current?.notCarried).toEqual(['references']);
  });

  it('bounds what it takes from a row it did not write', () => {
    const body: Record<string, unknown> = { givenName: 'x'.repeat(20_000) };
    for (let i = 0; i < 20; i++) body[`unknown${i}${'y'.repeat(100)}`] = 1;
    const current = currentDRepProfile(row(body));
    expect(current?.profile.givenName).toHaveLength(5000);
    expect(current?.notCarried).toHaveLength(6);
    expect(current?.notCarried.every((key) => key.length <= 40)).toBe(true);
  });

  it('never takes a non-text value for a text field', () => {
    const current = currentDRepProfile(row({ givenName: { '@value': 7 }, objectives: ['a'], motivations: 'ok', paymentAddress: { address: 'addr1' } }));
    expect(current?.profile).toMatchObject({ givenName: '', objectives: '', motivations: 'ok', paymentAddress: '' });
  });
});

describe('drepCertificateKind', () => {
  const tx = (...types: string[]) => ({ body: { certificates: types.map((__typename) => ({ __typename })) } });

  it('tells a registration or retirement from a profile update', () => {
    expect(drepCertificateKind(tx('RegisterDelegateRepresentativeCertificate'))).toBe('registration');
    expect(drepCertificateKind(tx('UnregisterDelegateRepresentativeCertificate'))).toBe('registration');
    expect(drepCertificateKind(tx('UpdateDelegateRepresentativeCertificate'))).toBe('update');
  });

  it('is a registration when both ride in one transaction: whether the DRep exists is what is pending', () => {
    expect(drepCertificateKind(tx('UpdateDelegateRepresentativeCertificate', 'UnregisterDelegateRepresentativeCertificate'))).toBe('registration');
  });

  it('is null for any other transaction', () => {
    expect(drepCertificateKind(tx('VoteDelegationCertificate'))).toBeNull();
    expect(drepCertificateKind(tx())).toBeNull();
    expect(drepCertificateKind({})).toBeNull();
    expect(drepCertificateKind({ body: { certificates: null } })).toBeNull();
  });

  it('spells the certificate types as the SDK does', async () => {
    const { Cardano } = await import('@cardano-sdk/core');
    expect(drepCertificateKind(tx(Cardano.CertificateType.RegisterDelegateRepresentative))).toBe('registration');
    expect(drepCertificateKind(tx(Cardano.CertificateType.UnregisterDelegateRepresentative))).toBe('registration');
    expect(drepCertificateKind(tx(Cardano.CertificateType.UpdateDelegateRepresentative))).toBe('update');
  });
});
