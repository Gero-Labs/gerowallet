// A transaction body for the Keystone specs: one input and as many 1 ADA outputs as it takes to
// reach `minBytes` (at least one). Different sizes give different bodies.
import { Cardano, Serialization } from '@cardano-sdk/core';
import { payeeAddress } from '@/modules/gerovault/spend/__fixtures__/testVault';

export function simpleBody(minBytes = 0): string {
  const outputs: Cardano.TxOut[] = [];
  let cbor = '';
  do {
    outputs.push({ address: Cardano.PaymentAddress(payeeAddress()), value: { coins: 1_000_000n } });
    cbor = Serialization.TransactionBody.fromCore({
      inputs: [{ txId: Cardano.TransactionId('11'.repeat(32)), index: 0 }],
      outputs,
      fee: 200_000n,
    }).toCbor();
  } while (cbor.length / 2 < minBytes);
  return cbor;
}
