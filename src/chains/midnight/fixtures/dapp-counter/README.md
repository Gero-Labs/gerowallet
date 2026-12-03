# dapp-counter fixture

One circuit (`increment`) of a minimal counter contract, compiled for tests of
the DApp in-browser proving path.

- Compiler: `compact compile` 0.37.0 (60d8bf030 2026-12-01), run WITHOUT `--skip-zk`.
- Source: `counter.compact` (a `Counter` ledger field and one exported circuit).
- Files: `increment.bzkir` (IR), `increment.prover`, `increment.verifier` (from `keys/`).
- IR header: `midnight:ir-source[v3-generic]:`, so compactc 0.37 emits ZKIR **v3**.
  The bundled DUST IR (`src/assets/midnight-zk/dust-10-spend.bzkir`) is
  `ir-source[v2]`. Each WASM loader refuses the other generation's IR
  (`Zkir.deserialize` on the wrong package throws a header-tag error), so pick
  the package with `zkirVersionOf()` (`midnightZkirVersion.ts`).
- `Zkir.deserialize(increment.bzkir).getK()` with zkir-v3 is 6.

## zkir-v3 API versus zkir-v2

`@midnightntwrk/zkir-v3@3.2.1` and `@midnight-ntwrk/zkir-v2` ship `.d.ts` files
that differ by a trailing newline only: `provingProvider`, `prove`, `check`,
`ProvingProvider`, `KeyMaterialProvider`, `ProvingKeyMaterial`, `jsonIrToBinary`
and `Zkir.{fromJson,deserialize,getK,serialize}` have the same signatures.
Only the package name and the IR generation each accepts differ.
