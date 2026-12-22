# Watch a Musashi payment in a development build

Use a new browser profile with no wallet keys. This path reads public test addresses. The wallet cannot submit, stake or borrow collateral on Musashi. The setting is excluded from production builds.

1. Start the isolated backend on `http://127.0.0.1:18081` and the matching sync gateway at `ws://127.0.0.1:18082/ws/sync`. Use the same Musashi reset for both. There is no public endpoint configured.
2. Set `VITE_MUSASHI_ENABLED=true` for the development build before running `npm run dev`. Load the unpacked extension. Choose **Create your first wallet**, enable **Testnet Networks**, select **Cardano** and **Musashi**, then use **Watch** with a public base address beginning with `addr_test1`.
3. Confirm the network label is **Musashi**. The extension subscribes with `CARDANO` and `MUSASHI`. A complete snapshot after a rollback can legitimately be empty. The wallet must remove the previous output and balance, and must accept a re-adopted hash exactly once.

Use **View all** to inspect the transaction history and UTxOs. This watch wallet cannot send funds. Use only test ADA on Musashi. The shared tax view and portfolio analytics are disabled for this network.

## December 18 reset

Use a new profile for each reset. The w51a network reuses w50's magic 164. Confirm [the genesis pin and block zero](https://github.com/Gero-Labs/gero-infra/tree/infra/leios-test-namespace/cardano/leios-test/musashi-w51a) in the test environment before opening the wallet. Keep historical caches separate.

[The new capture](../src/services/__fixtures__/musashi-w51-child-spend.json) contains two public transactions from the IO relay. Each child was cross-checked against Kleio and the bytes embedded in its parent. The [watch test](../src/services/musashiChildSpend.spec.ts) supplies local snapshots containing only outputs from these two transactions. These amounts describe the fixture, not the whole address.

- At [4,978](https://kleioscan.com/api/musashi/blocks/4978), parent output 1 and child output 0 pay the same address. The wallet holds 54,409,205 lovelace across two outputs.
- At [4,980](https://kleioscan.com/api/musashi/blocks/4980), the new child spends the old child output. The earlier parent change stays. The three remaining outputs contain 47,909,205 lovelace.
- Rollback to 4,979 and a refreshed UTxO snapshot restore the first child output with 10,000 BLUB and 4,846,926 MNGO. Duplicate delivery and replay must preserve one history entry per hash. A parent's bytes cannot prove a child's output.

The test supplies each decoded child separately to exercise wallet storage and output checks. Live nested delivery depends on the [Store writer and API](https://github.com/bloxbean/yaci-store/pull/1493) and downstream integration.

## Historical w50 cases

The fixtures use public IO w50 testnet transactions. The parent rollback messages were generated under test. Live balances may change after the sample block or a reset.

| Block | Payment | Expected result at that block |
| --- | --- | --- |
| 10991 | [Pool registration](../src/services/__fixtures__/musashi-10991.json) | One output of 9,499,782,139 lovelace. The reader checks the original body hash before displaying the fields the SDK understands. |
| 14706 | [Certified transfer](../src/services/__fixtures__/musashi-14706.json) | One output of 10,000,000,000 lovelace at slot 308099. The announcement in block 14705 has no effect for this address. |
| 16080 | [Two payments and change](../src/services/__fixtures__/musashi-16080.json) | Output 2 holds 5,497,422,713 lovelace after two payments of 2,000 test ADA and a 175,577 lovelace fee. A parent rollback and refreshed snapshot restore output 0 from 15909 with 9,497,598,290 lovelace. |

For an offline check, run `npx vitest run musashi provenInputs nexusUtxo`. The tests use captured frames and a temporary IndexedDB. Never interpret the registration view as a transaction to sign. It excludes the extra Dijkstra key and proof. Account rewards require separate indexer support.
