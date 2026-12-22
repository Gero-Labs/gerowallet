// A DRep profile update (`update_drep_cert`) on a Ledger. The wallet does not map certificates for
// the device itself: `signLedgerTransaction` hands the body to the SDK's `toLedgerTx`, with the DRep
// key hash of the wallet's own account. This pins what that mapping gives the device for the update
// "Become a DRep > Update profile" builds, so a change of SDK cannot quietly drop it.
import { describe, expect, it } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16, Hash32ByteBase16 } from '@cardano-sdk/crypto';
import { LedgerKeyAgent, toLedgerTx } from '@cardano-sdk/hardware-ledger';
import { util } from '@cardano-sdk/key-management';
import { CertificateType, CredentialParamsType, TransactionSigningMode } from '@cardano-foundation/ledgerjs-hw-app-cardano';

const DREP_HASH = 'ab'.repeat(28);
const ANCHOR = { url: 'https://example.org/drep.jsonld', dataHash: Hash32ByteBase16('cd'.repeat(32)) };
const ACCOUNT = 1;

const bodyWith = (dRepCredential: Cardano.Credential): Cardano.TxBody => ({
  inputs: [],
  outputs: [],
  fee: 171_000n,
  certificates: [{ __typename: Cardano.CertificateType.UpdateDelegateRepresentative, dRepCredential, anchor: ANCHOR }],
});
const context = {
  accountIndex: ACCOUNT,
  chainId: Cardano.ChainIds.Preprod,
  collateralReturnFormat: undefined,
  dRepKeyHashHex: DREP_HASH as never,
  knownAddresses: [],
  outputsFormat: [],
  txInKeyPathMap: {},
};

describe('Ledger: a DRep profile update', () => {
  it('reaches the device as DREP_UPDATE, signed by the DRep key of the wallet’s own account, with both halves of the anchor', async () => {
    const tx = await toLedgerTx(bodyWith({ type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16(DREP_HASH) }), context);
    expect(tx.certificates).toEqual([{
      type: CertificateType.DREP_UPDATE,
      params: {
        dRepCredential: {
          type: CredentialParamsType.KEY_PATH,
          keyPath: util.accountKeyDerivationPathToBip32Path(ACCOUNT, util.DREP_KEY_DERIVATION_PATH),
        },
        anchor: { url: ANCHOR.url, hashHex: ANCHOR.dataHash },
      },
    }]);
    // No deposit field exists on the device's update certificate: none can be shown or taken.
    expect(tx.certificates?.[0].params).not.toHaveProperty('deposit');
    expect(LedgerKeyAgent.getSigningMode(tx)).toBe(TransactionSigningMode.ORDINARY_TRANSACTION);
  });

  it('is refused before the device for a DRep that is not this account’s', async () => {
    await expect(toLedgerTx(bodyWith({ type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16('12'.repeat(28)) }), context))
      .rejects.toThrow(/drep credential/i);
  });
});
