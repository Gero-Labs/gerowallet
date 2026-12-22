import { describe, expect, it } from 'vitest';
import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { HDKey } from '@scure/bip32';
import vectors from './__fixtures__/bip352-vectors.json';
import {
  bytesToHex, decodeSilentPaymentAddress, deriveSilentPaymentKeys, encodeSilentPaymentAddress, hexToBytes, K_MAX,
  labelTweak, publicKeyOf, silentPaymentOutputs, silentPaymentSpendKey, verifyFoundOutput,
} from './silentPayments';

/*
 * The official BIP-352 vectors (bitcoin/bips master, bip-0352/send_and_receive_test_vectors.json,
 * copied unchanged into __fixtures__/bip352-vectors.json). Which inputs count is decided here by
 * a port of the reference's key extraction; the wallet itself only spends its own eligible inputs.
 */

interface VectorVin {
  txid: string;
  vout: number;
  scriptSig: string;
  txinwitness: string;
  prevout: { scriptPubKey: { hex: string } };
  private_key?: string;
}

const Point = secp256k1.ProjectivePoint;
const NUMS = '50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0';

function witnessStack(hex: string): Uint8Array[] {
  if (!hex) return [];
  const b = hexToBytes(hex);
  let pos = 0;
  const size = () => {
    const first = b[pos++];
    const n = first < 0xfd ? 0 : first === 0xfd ? 2 : first === 0xfe ? 4 : 8;
    if (n === 0) return first;
    let v = 0;
    for (let i = 0; i < n; i++) v += b[pos++] * 2 ** (8 * i);
    return v;
  };
  const count = size();
  const stack: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    const len = size();
    stack.push(b.slice(pos, pos + len));
    pos += len;
  }
  return stack;
}

const compressedPoint = (bytes: Uint8Array | undefined) => {
  if (!bytes || bytes.length !== 33 || (bytes[0] !== 2 && bytes[0] !== 3)) return null;
  try { return Point.fromHex(bytes); } catch { return null; }
};

/** The reference's get_pubkey_from_input; `taproot` says whether the key is x-only. */
function inputKey(vin: VectorVin): { taproot: boolean } | null {
  const spk = hexToBytes(vin.prevout.scriptPubKey.hex);
  const scriptSig = hexToBytes(vin.scriptSig);
  const witness = witnessStack(vin.txinwitness);
  const p2wpkh = (s: Uint8Array) => s.length === 22 && s[0] === 0 && s[1] === 0x14;
  if (spk.length === 25 && spk[0] === 0x76 && spk[1] === 0xa9 && spk[2] === 0x14 && spk[23] === 0x88 && spk[24] === 0xac) {
    const hash = bytesToHex(spk.slice(3, 23));
    for (let i = scriptSig.length; i >= 33; i--) {
      const candidate = scriptSig.slice(i - 33, i);
      if (bytesToHex(ripemd160(sha256(candidate))) === hash && compressedPoint(candidate)) return { taproot: false };
    }
  }
  if (spk.length === 23 && spk[0] === 0xa9 && spk[1] === 0x14 && spk[22] === 0x87 && scriptSig.length > 0) {
    if (p2wpkh(scriptSig.slice(1)) && compressedPoint(witness[witness.length - 1])) return { taproot: false };
  }
  if (p2wpkh(spk) && compressedPoint(witness[witness.length - 1])) return { taproot: false };
  if (spk.length === 34 && spk[0] === 0x51 && spk[1] === 0x20 && witness.length > 0) {
    const stack = [...witness];
    const last = stack[stack.length - 1];
    if (stack.length > 1 && last.length > 0 && last[0] === 0x50) stack.pop();
    if (stack.length > 1 && bytesToHex(stack[stack.length - 1].slice(1, 33)) === NUMS) return null;
    try {
      Point.fromHex(new Uint8Array([2, ...spk.slice(2)]));
      return { taproot: true };
    } catch {
      return null;
    }
  }
  return null;
}

describe('BIP-352 sending vectors', () => {
  for (const c of vectors) {
    c.sending.forEach((s, n) => {
      it(`${c.comment} #${n}`, () => {
        const vins = s.given.vin as VectorVin[];
        const inputs = vins.flatMap((v) => {
          const key = inputKey(v);
          return key ? [{ privateKey: hexToBytes(v.private_key!), taproot: key.taproot }] : [];
        });
        const recipients = s.given.recipients.flatMap((r: { address: string; scan_pub_key: string; spend_pub_key: string; count?: number }) => {
          const decoded = decodeSilentPaymentAddress(r.address, 'Mainnet');
          expect(decoded).not.toBeNull();
          expect(bytesToHex(decoded!.scan)).toBe(r.scan_pub_key);
          expect(bytesToHex(decoded!.spend)).toBe(r.spend_pub_key);
          return Array.from({ length: r.count ?? 1 }, () => decoded!);
        });
        let outputs: string[] = [];
        try {
          outputs = silentPaymentOutputs(inputs, vins.map((v) => ({ txid: v.txid, vout: v.vout })), recipients).map(bytesToHex);
        } catch {
          outputs = []; // no eligible input, a zero sum, or over K_MAX: the sender makes no output
        }
        const options = (s.expected.outputs as string[][]).map((o) => [...o].sort().join());
        expect(options).toContain([...new Set(outputs)].sort().join());
      });
    });
  }
});

describe('BIP-352 receiving vectors', () => {
  for (const c of vectors) {
    c.receiving.forEach((r, n) => {
      it(`${c.comment} #${n}`, () => {
        const scan = hexToBytes(r.given.key_material.scan_priv_key);
        const spend = hexToBytes(r.given.key_material.spend_priv_key);
        const B_spend = Point.fromHex(publicKeyOf(spend));
        const addresses = [encodeSilentPaymentAddress(publicKeyOf(scan), publicKeyOf(spend), 'Mainnet')];
        for (const m of r.given.labels as number[]) {
          const labelled = B_spend.add(Point.BASE.multiply(BigInt(`0x${bytesToHex(labelTweak(scan, m))}`)));
          addresses.push(encodeSilentPaymentAddress(publicKeyOf(scan), labelled.toRawBytes(true), 'Mainnet'));
        }
        expect(addresses).toEqual(r.expected.addresses);
        // What gero-sync reports for each found output is checked and spendable here
        for (const o of (r.expected.outputs ?? []) as { pub_key: string; priv_key_tweak: string }[]) {
          const tweak = hexToBytes(o.priv_key_tweak);
          expect(verifyFoundOutput(publicKeyOf(spend), tweak, hexToBytes(o.pub_key))).toBe(true);
          const key = silentPaymentSpendKey(spend, tweak);
          const msg = sha256(new TextEncoder().encode('message'));
          expect(schnorr.verify(schnorr.sign(msg, key), msg, hexToBytes(o.pub_key))).toBe(true);
          // A tweak for another output is refused
          expect(verifyFoundOutput(publicKeyOf(spend), tweak, hexToBytes('11'.repeat(32)))).toBe(false);
        }
      });
    });
  }
});

describe('silent payment addresses', () => {
  const sp = 'sp1qqgste7k9hx0qftg6qmwlkqtwuy6cycyavzmzj85c6qdfhjdpdjtdgqjuexzk6murw56suy3e0rd2cgqvycxttddwsvgxe2usfpxumr70xc9pkqwv';

  it('decodes on its own network only', () => {
    expect(decodeSilentPaymentAddress(sp, 'Mainnet')).not.toBeNull();
    expect(decodeSilentPaymentAddress(sp, 'Testnet')).toBeNull();
    const { scan, spend } = decodeSilentPaymentAddress(sp, 'Mainnet')!;
    const tsp = encodeSilentPaymentAddress(scan, spend, 'Testnet');
    expect(tsp.startsWith('tsp1')).toBe(true);
    expect(decodeSilentPaymentAddress(tsp, 'Testnet')).not.toBeNull();
  });

  it('refuses a bad checksum, an ordinary address and an invalid key', () => {
    expect(decodeSilentPaymentAddress(`${sp.slice(0, -1)}q`, 'Mainnet')).toBeNull();
    expect(decodeSilentPaymentAddress('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', 'Mainnet')).toBeNull();
    // x = 2^256 - 1 is above the field prime: not a point
    const notAPoint = Uint8Array.from([2, ...new Uint8Array(32).fill(0xff)]);
    const bad = encodeSilentPaymentAddress(notAPoint, notAPoint, 'Mainnet');
    expect(decodeSilentPaymentAddress(bad, 'Mainnet')).toBeNull();
  });

  it('derives BIP-352 paths: scan 1h/0 and spend 0h/0 under 352h/coin/account', () => {
    const root = HDKey.fromMasterSeed(new Uint8Array(32).fill(7));
    const keys = deriveSilentPaymentKeys(root, 'Testnet', 2);
    expect(bytesToHex(keys.scan)).toBe(bytesToHex(root.derive("m/352'/1'/2'/1'/0").privateKey!));
    expect(bytesToHex(keys.spend)).toBe(bytesToHex(root.derive("m/352'/1'/2'/0'/0").privateKey!));
    expect(bytesToHex(deriveSilentPaymentKeys(root, 'Mainnet', 0).scan)).toBe(bytesToHex(root.derive("m/352'/0'/0'/1'/0").privateKey!));
  });

  it('refuses more than K_MAX outputs to one scan key', () => {
    const { scan, spend } = decodeSilentPaymentAddress(sp, 'Mainnet')!;
    const input = [{ privateKey: new Uint8Array(32).fill(1), taproot: false }];
    const outpoint = [{ txid: 'aa'.repeat(32), vout: 0 }];
    expect(() => silentPaymentOutputs(input, outpoint, Array.from({ length: K_MAX + 1 }, () => ({ scan, spend })))).toThrow();
  });
});
