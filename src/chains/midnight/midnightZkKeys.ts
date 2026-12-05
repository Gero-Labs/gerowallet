/**
 * The pinned key material for the ledger 9 built-in circuits the wallet can
 * prove on this device (see midnightDeviceProver.ts).
 *
 * Pins: every SHA-256 below is the value the OFFICIAL ledger source publishes
 * at `midnightntwrk/midnight-ledger` tag `ledger-9.1.0.1` (the ledger the
 * networks run). They are unchanged at tag `ledger-9.1.0.2`, which is
 * `@midnightntwrk/ledger-v9` 1.0.2, the version this wallet ships:
 *   - `ledger/static/dust/spend.{prover,verifier,bzkir}.sha256` (generation 10)
 *   - `zswap/static/{spend,output,sign}.{prover,verifier,bzkir}.sha256`
 *   - the `bls_midnight_2p{k}` entries of `base-crypto/src/data_provider.rs`
 * Ledger 9 moved the DUST spend circuit to generation 10. The Zswap circuits
 * are unchanged: `zswap/10/*` is byte for byte the generation 9 set, so those
 * pins and file names stay. The bytes are fetched from `srs.midnight.network`
 * (the ledger's own default parameter host, which the ledger itself treats as
 * untrusted and verifies against these hashes; `hostPath` below). It serves
 * the released generation 10; other buckets have served different `dust/10`
 * bytes, so never take keys from a host the script has not verified. Recheck
 * whenever the ledger package or a generation changes:
 * `node scripts/midnight-zk-keys.mjs --verify` (the bundled files, and every
 * pin against the host; `--host <url>` also checks a copy such as
 * `VITE_MIDNIGHT_ZK_KEYS_URL`).
 *
 * Where the bytes live:
 *   - `bundled`: shipped inside the extension package (`src/assets/midnight-zk`
 *     → `extension/midnight-zk/`). Only the DUST fee circuit, 3.75 MB, the one
 *     proof every public send needs.
 *   - `hosted`: the shielded (Zswap) set, about 29 MB, too large to ship to
 *     every user. Fetched on first use from `VITE_MIDNIGHT_ZK_KEYS_URL` (a
 *     Gero-hosted copy, never Midnight's dev bucket) and cached. Only the
 *     off-by-default shielded on-device flag reaches them.
 * Either way a file is used only after its size and hash match the pin.
 *
 * Dependency-free on purpose: imported by the background, the offscreen
 * prover worker and Node tests alike.
 */

/**
 * Whether this build has a host for the shielded (Zswap) key set
 * (`VITE_MIDNIGHT_ZK_KEYS_URL`). Without one nothing on this computer proves a
 * private transaction, Gero Prover included: only a proof server does.
 */
export function midnightShieldedKeysHosted(): boolean {
  // Dot access, so Vite inlines the build-time value (as the provers read it).
  return !!(import.meta.env as { VITE_MIDNIGHT_ZK_KEYS_URL?: string }).VITE_MIDNIGHT_ZK_KEYS_URL;
}

/**
 * Key generation of the hosted (Zswap) set, which names its download cache.
 * Unchanged by ledger 9 (see above).
 */
export const MIDNIGHT_ZK_KEY_VERSION = 9;

/** Key generation of the ledger 9 DUST spend circuit (`dust/10/…`). */
export const MIDNIGHT_DUST_KEY_GENERATION = 10;

/** The ledger's own parameter host: the reference copy `--verify` checks pins against. */
export const MIDNIGHT_ZK_KEY_HOST = 'https://srs.midnight.network';

export type MidnightZkKeySource = 'bundled' | 'hosted';

export interface MidnightZkFile {
  /** Flat file name, the same in the package and on Gero's key host. */
  readonly name: string;
  /** Path on `MIDNIGHT_ZK_KEY_HOST`. */
  readonly hostPath: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly source: MidnightZkKeySource;
}

export interface MidnightZkCircuit {
  /** The `keyLocation` the ledger hands its proving provider. */
  readonly keyLocation: string;
  /** Circuit size: the SRS it is proven against is `bls_midnight_2p{k}`. */
  readonly k: number;
  /** True for the Zswap circuits, which only the shielded flag allows. */
  readonly shielded: boolean;
  readonly prover: MidnightZkFile;
  readonly verifier: MidnightZkFile;
  readonly ir: MidnightZkFile;
}

const file = (name: string, hostPath: string, bytes: number, sha256: string, source: MidnightZkKeySource): MidnightZkFile => ({
  name, hostPath, bytes, sha256, source,
});

export const DUST_SPEND_CIRCUIT: MidnightZkCircuit = {
  keyLocation: 'midnight/dust/spend',
  k: 13,
  shielded: false,
  prover: file('dust-10-spend.prover', 'dust/10/spend.prover', 2_175_878, '3dff9f54add761350ad02621a425d67fe3d656c8145fef8ef147870489ffdc81', 'bundled'),
  verifier: file('dust-10-spend.verifier', 'dust/10/spend.verifier', 1_351, 'd15a1295780549f534287a39c938005e1faa3232be21861573bd0cdb148949cb', 'bundled'),
  ir: file('dust-10-spend.bzkir', 'dust/10/spend.bzkir', 2_584, 'd211cacb22391b9db60f945787d98c16d344cbb4790246132117084c080399c1', 'bundled'),
};

export const ZSWAP_SPEND_CIRCUIT: MidnightZkCircuit = {
  keyLocation: 'midnight/zswap/spend',
  k: 15,
  shielded: true,
  prover: file('zswap-9-spend.prover', 'zswap/10/spend.prover', 11_020_001, '19d234b5c68b7212ad6b0ec9334a95594748154128f3704eb576bcc843cc5c45', 'hosted'),
  verifier: file('zswap-9-spend.verifier', 'zswap/10/spend.verifier', 2_311, '544554effd7ae9fb9063be52a9ec2a986756301071fcd97bb4598fb45a335658', 'hosted'),
  ir: file('zswap-9-spend.bzkir', 'zswap/10/spend.bzkir', 1_294, '7cb5bbcf67cb212a3336fb439a77e8f32f0aa8a56185c8e1247d6cbfc7300205', 'hosted'),
};

export const ZSWAP_OUTPUT_CIRCUIT: MidnightZkCircuit = {
  keyLocation: 'midnight/zswap/output',
  k: 14,
  shielded: true,
  prover: file('zswap-9-output.prover', 'zswap/10/output.prover', 5_730_182, 'd992b04f13c3fd432f55fb8bfe6466d87bc181f1a2acf233ec228030bbdd4ed8', 'hosted'),
  verifier: file('zswap-9-output.verifier', 'zswap/10/output.verifier', 2_311, '72e8074856f2f5c504ade25a86a2b8902c64aeb9497c4c8e6b26dea842a0ab08', 'hosted'),
  ir: file('zswap-9-output.bzkir', 'zswap/10/output.bzkir', 494, '91dc8b401dd8385e8d29eaac018c70b578505f48c7952452ef319bc397fa1f1b', 'hosted'),
};

export const ZSWAP_SIGN_CIRCUIT: MidnightZkCircuit = {
  keyLocation: 'midnight/zswap/sign',
  k: 13,
  shielded: true,
  prover: file('zswap-9-sign.prover', 'zswap/10/sign.prover', 2_814_823, 'fe7268dd2bdd107f862f881ac3c5bc71a6df77ce80bfed51cf71514648e660e0', 'hosted'),
  verifier: file('zswap-9-sign.verifier', 'zswap/10/sign.verifier', 2_023, 'e39a727caa0de167e6dd6122a9e3b758fecf48f9093ab77c0309648de8ce07e1', 'hosted'),
  ir: file('zswap-9-sign.bzkir', 'zswap/10/sign.bzkir', 114, '37ea2094516e145a738126307cf92bd293f7cb524b1ccd49fa6f3225a9ec3a50', 'hosted'),
};

/**
 * Public parameters (SRS) per circuit size. Sizes are `192 * 2^k + 388`.
 * k = 1..12 are bundled for a DApp's small contract circuits proved in the
 * browser (midnightDappCircuitWorker.ts); the wallet's own circuits use only
 * 13..15, and makePinnedKeyMaterial refuses every other k. Each file's
 * powers of tau and its G2 tail are the first bytes of `bls_midnight_2p13`.
 */
export const MIDNIGHT_SRS_FILES: Readonly<Record<number, MidnightZkFile>> = {
  1:  file('bls_midnight_2p1', 'bls_midnight_2p1', 772, 'bbe04fe3c70d0c138447cb086b4baddc30cb8bb2a004114bc02e6f739516280e', 'bundled'),
  2:  file('bls_midnight_2p2', 'bls_midnight_2p2', 1_156, '80e15568fa1a0117db893239be7fa5e34a6bcc3a8c3bfa7709534b9cb88eb6c1', 'bundled'),
  3:  file('bls_midnight_2p3', 'bls_midnight_2p3', 1_924, '4be827a6472193df80d8f08b4b25a85baef436fdd1965d89b6af89f4ec4e99e2', 'bundled'),
  4:  file('bls_midnight_2p4', 'bls_midnight_2p4', 3_460, '232f401fad10c7ddf8828d2aa4c85c6506c5da09795998cecaeb9f75fc8f6ada', 'bundled'),
  5:  file('bls_midnight_2p5', 'bls_midnight_2p5', 6_532, '0a1c9229f315fc1868ff25f668fb83aec4d09f4f23a706b5197c692c619d72c6', 'bundled'),
  6:  file('bls_midnight_2p6', 'bls_midnight_2p6', 12_676, 'cf2ad6be7d0fedf5bec2aaa35f6be4aca33053d74268fdf5aa54fcb2891ea6df', 'bundled'),
  7:  file('bls_midnight_2p7', 'bls_midnight_2p7', 24_964, 'e82ae890c080188355f37feaffe91372584cd810615082d9143d4dec0453fd9d', 'bundled'),
  8:  file('bls_midnight_2p8', 'bls_midnight_2p8', 49_540, '909b707551eaaea79828e883cde6fc46ab15986c3b1d791bed462c9e2805c933', 'bundled'),
  9:  file('bls_midnight_2p9', 'bls_midnight_2p9', 98_692, 'b9009f1098bcefffec3c461ab3a5e3a17f7e5599f0f08c70fcdc55a89227bcbd', 'bundled'),
  10: file('bls_midnight_2p10', 'bls_midnight_2p10', 196_996, '46b2290933cbed4c378889e4ba971f1a92888331ffb09466acd4ff61a1e2cb42', 'bundled'),
  11: file('bls_midnight_2p11', 'bls_midnight_2p11', 393_604, '9901589d7956ff58be0d85569b2f455b77b58c3758026ffb5bbe4807000b96d1', 'bundled'),
  12: file('bls_midnight_2p12', 'bls_midnight_2p12', 786_820, 'ef08eb3fcf62df8f72c515cffa027e681808b530cb016eea104115545ef6d5c8', 'bundled'),
  13: file('bls_midnight_2p13', 'bls_midnight_2p13', 1_573_252, 'd3324910969c4cc54143b8045b649e5c3a4bd5fb7b8f85fe1b770f640ce1c803', 'bundled'),
  14: file('bls_midnight_2p14', 'bls_midnight_2p14', 3_146_116, 'fc253016885ec830e97808c9ec920bb5cab5c21af590380a6cb5eb0538e2b244', 'hosted'),
  15: file('bls_midnight_2p15', 'bls_midnight_2p15', 6_291_844, '724c7c3d779148bb113c7ee9c034b2f27db16e6bdf315fde90105a9bad00b1de', 'hosted'),
};

export const MIDNIGHT_ZK_CIRCUITS: readonly MidnightZkCircuit[] = [
  DUST_SPEND_CIRCUIT, ZSWAP_SPEND_CIRCUIT, ZSWAP_OUTPUT_CIRCUIT, ZSWAP_SIGN_CIRCUIT,
];

/** Where the bundled files are served from inside the extension. */
export const MIDNIGHT_ZK_BUNDLED_PATH = '/midnight-zk/';

/**
 * The circuits a proof request may use. The DUST fee circuit always; the
 * Zswap circuits only when the caller asked for shielded proving. Any other
 * `keyLocation` (a dapp's contract circuit, a future built-in) has no key here,
 * so its proof fails instead of being attempted with a guess.
 */
export function allowedMidnightZkCircuits(shielded: boolean): readonly MidnightZkCircuit[] {
  return MIDNIGHT_ZK_CIRCUITS.filter((circuit) => shielded || !circuit.shielded);
}

/** Every file a set of circuits needs, SRS included, without duplicates. */
export function midnightZkFilesFor(circuits: readonly MidnightZkCircuit[]): MidnightZkFile[] {
  const files = new Map<string, MidnightZkFile>();
  for (const circuit of circuits) {
    for (const f of [circuit.prover, circuit.verifier, circuit.ir, MIDNIGHT_SRS_FILES[circuit.k]]) {
      files.set(f.name, f);
    }
  }
  return [...files.values()];
}
