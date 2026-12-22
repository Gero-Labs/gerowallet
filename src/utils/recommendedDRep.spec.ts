import { describe, expect, it } from 'vitest';
import { Network } from '@/models/types';
import { parseDRepId } from '@/shared/utils/drepId';
import { RECOMMENDED_DREP_MAINNET, recommendedDRepId } from '@/utils/recommendedDRep';

describe('recommendedDRepId', () => {
  it('names one DRep on mainnet, as a well-formed CIP-129 key-hash id', () => {
    expect(recommendedDRepId(Network.MAINNET)).toBe(RECOMMENDED_DREP_MAINNET);
    expect(parseDRepId(RECOMMENDED_DREP_MAINNET)).toMatchObject({ form: 'cip129', credentialType: 'keyHash' });
  });

  it('names none anywhere else, so no other network shows a suggestion', () => {
    for (const network of [Network.PREPROD, Network.PREVIEW, 'Testnet', '', null, undefined]) {
      expect(recommendedDRepId(network)).toBeNull();
    }
  });
});
