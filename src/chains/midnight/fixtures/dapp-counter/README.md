# dapp-counter fixture

One circuit (`increment`) of a minimal counter contract, compiled for tests of
the DApp in-browser proving path.

- Compiler: `compact compile` 0.37.0 (60d8bf030 2026-12-01), run WITHOUT `--skip-zk`.
- Source: `counter.compact` (a `Counter` ledger field and one exported circuit).
- Files: `increment.bzkir` (IR), `increment.prover`, `increment.verifier` (from `keys/`),
  `increment.preimage` (a proof preimage, below).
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

## increment.preimage

The 115-byte serialized proof preimage ledger-v9 (1.0.2) handed to a
`ProvingProvider` (to `check`, then `prove`, the same bytes) for one real call
of `increment`. Used by the `MIDNIGHT_PROVE=1` tests in
`midnightDappCircuitWorker.spec.ts`, which check and prove it through
`handleDappRequest` with the real zkir-v3 loader and the bundled k=6
parameters. The binding input the ledger passed with it is the `BINDING`
constant there.

**It contains no wallet secrets.** No wallet, seed or key was involved: the
circuit has no witnesses and no inputs, the contract address is a random
`sampleContractAddress()`, the coin public key given to the runtime was all
zeros (and is not part of the preimage), and the communication commitment
randomness is fresh. It holds that random address, the public transcript of
`round.increment(1)` and the key location `increment`.

How it was made (scratch project outside the repo, nothing of it committed):

1. `compact compile counter.compact out` (0.37.0): the IR and keys are
   byte-identical to the files here.
2. In a scratch project with `@midnight-ntwrk/compact-runtime@0.22.0` (the
   version the generated `index.js` checks), `@midnightntwrk/ledger-v9@1.0.2`
   and `@midnightntwrk/zkir-v3@3.2.1`: `new Contract({}).initialState(...)`,
   then `circuits.increment(createCircuitContext({ circuitId: 'increment',
   contractAddress: sampleContractAddress(), ... }))`, and its
   `callProofDataTrace[0]`.
3. The contract state crosses from compact-runtime's onchain runtime to
   ledger-v9 by `StateValue.decode(state.encode())`; then ledger-v9's
   `PreTranscript` over that `QueryContext` and the call's public transcript,
   `partitionTranscripts`, a `ContractCallPrototype` (key location
   `increment`, a `ContractOperation` with `increment.verifier`),
   `Intent.new(...).addCall(...)`, `Transaction.fromParts('undeployed', ...)`.
4. `tx.prove(provider, CostModel.initialCostModel())` with a provider that
   records the preimage and binding input and forwards to the real zkir-v3
   provider (the ledger needs `lookupKey` to answer with the fixture's keys).
   The proven transaction serialized to 4220 bytes.

Not covered: the proof is not verified by the ledger. That needs the contract
deployed in a `LedgerState` (`wellFormed` with `verifyContractProofs`), which
these tests do not build; they show that zkir-v3 satisfies the circuit
(`check`) and produces a proof, and that a corrupted preimage fails.
