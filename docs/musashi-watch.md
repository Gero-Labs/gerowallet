# Watch a Musashi payment in a development build

Use a new browser profile with no wallet keys. This path reads public test addresses. The wallet cannot submit, stake or borrow collateral on Musashi. The setting is excluded from production builds.

1. Start the isolated backend on `http://127.0.0.1:18081` and the matching sync gateway at `ws://127.0.0.1:18082/ws/sync`. Use the same Musashi reset for both. There is no public endpoint configured.
2. Set `VITE_MUSASHI_ENABLED=true` for the development build before running `npm run dev`. Load the unpacked extension. Choose **Create your first wallet**, enable **Testnet Networks**, select **Cardano** and **Musashi**, then use **Watch** with a public base address beginning with `addr_test1`.
3. Confirm the network label is **Musashi**. The extension subscribes with `CARDANO` and `MUSASHI`. A complete snapshot after a rollback can legitimately be empty. The wallet must remove the previous output and balance, and must accept a re-adopted hash exactly once.

Use **View all** to inspect the transaction history and UTxOs. This watch wallet cannot send funds. Use only test ADA on Musashi. The shared tax view and portfolio analytics are disabled for this network.

## Recorded cases

The fixtures use public IO w50 testnet transactions. The parent rollback messages were generated under test. Live balances may change after the sample block or a reset.

| Block | Payment | Expected result at that block |
| --- | --- | --- |
| [10991](https://kleioscan.com/api/musashi/blocks/10991) | [Pool registration](https://kleioscan.com/api/musashi/txs/3babbde0188ad769c03117f0ef41f616c4d197311659e6b4897ad179e54ffc82) | One output of 9,499,782,139 lovelace. The reader checks the original body hash before displaying the fields the SDK understands. |
| [14706](https://kleioscan.com/api/musashi/blocks/14706) | [Certified transfer](https://kleioscan.com/api/musashi/txs/f5c25638e27b8168c51b144179399db8ebbd16af65bf5d6f7ea65a4bf598a0a6) | One output of 10,000,000,000 lovelace at slot 308099. The announcement in block 14705 has no effect for this address. |
| [16080](https://kleioscan.com/api/musashi/blocks/16080) | [Two payments and change](https://kleioscan.com/api/musashi/txs/7591d0bf6ad2eea6ce8f9b41e7f0c2a3532806da7c485bc18d3e2ace0a041068) | Output 2 holds 5,497,422,713 lovelace after two payments of 2,000 test ADA and a 175,577 lovelace fee. A parent rollback and refreshed snapshot restore output 0 from 15909 with 9,497,598,290 lovelace. |

For an offline check, run `npx vitest run musashiPayment musashiChange musashiNetwork MusashiWatch MusashiDashboard`. The tests use captured frames and a temporary IndexedDB. Never interpret the registration view as a transaction to sign. It excludes the extra Dijkstra key and proof. Account rewards require separate indexer support.
