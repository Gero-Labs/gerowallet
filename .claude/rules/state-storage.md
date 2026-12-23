---
paths:
  - "src/stores/**"
  - "src/utils/storePersistence*.ts"
  - "src/utils/storageRedaction*.ts"
  - "src/services/storeMessaging*.ts"
  - "src/utils/privateStore*.ts"
---

# Store snapshots and persistence

- Browser contexts subscribe via `storeMessaging.subscribe(STORE_NAME, handler)`. Each `STORE_SUBSCRIBE` makes the worker send that store's whole startup snapshot, so a page sends it once per store (later subscribers in the same page hear updates only); code that only needs to react to a field watches the page's own store, never a second subscription (`card.ts` did, and doubled every dashboard open)
- **Pages get walletStore's bulk fields from the store cache, not the port.** Its snapshot (`registerBulkSnapshot`) sends the small fields as values and names each bulk field whose `gero-store-cache` copy is exactly the worker's value (`StorePersister.bulkRefs()`, `STORE_REFS`); the page takes those from the cache it hydrates from (`adoptBulkRefs`) and asks for any it cannot read at that fingerprint, or within `BULK_REFS_WAIT_MS` (`STORE_FETCH`). A snapshot that names another wallet than the page shows empties that wallet's data on the page first (`emptyWalletData`), since its bulk fields arrive later. A bulk field set again with the same JSON is not broadcast again (`lastBroadcast`, seeded from what the worker restored) and is not rewritten (`adoptIfCached`). Bulk setters must replace the value, never change it in place: identity is how the persister knows its cached copy is current. A worker that starts again with the same Cardano wallet keeps the restored data through login (`keepsRestoredWallet` → `resumeRestoredWallet`) instead of `clearForWalletSwitch`, so a loader that finds nothing must empty its fields itself (`loadCachedUtxos` → `clearUtxoHoldings`); other chains are still emptied, because their history lives only in the store and their sync cursor can be ahead of what the store last wrote
## Store Broadcasting Pattern
```typescript
function broadcastFromBackground(updates: Partial<StoreType>) {
  if (context === 'background') {
    const serialized = JSON.parse(JSON.stringify(updates, (key, value) => {
      if (typeof value === 'bigint') return value.toString();
      if (value instanceof Map) return Object.fromEntries(value);
      if (value instanceof Set) return Array.from(value);
      return value;
    }));
    // walletStore also drops a bulk field whose JSON equals its last broadcast (see State Management).
    backgroundStoreMessaging.broadcastUpdate(STORE_NAME, serialized);
    // Persists only the touched fields, from in-memory state (NOT chrome.storage.local.get()).
    // Small fields go to chrome.storage.local[STORE_NAME]; `bulkFields` go to IndexedDB.
    persister.markDirty(Object.keys(updates));
  }
}
```
