/**
 * Background Script Store Messaging Handler
 *
 * Manages store synchronization from the background script side
 */

import { getContextType } from '@/utils/storageSync';
import { debugLog } from '@/utils/debug';
import { isOwnExtensionPageSender, ownExtension } from '@/chrome/senderTrust';
import { addWorkerConnectHandler } from '@/chrome/workerEventGate';

type Replacer = (key: string, value: unknown) => unknown;

type StoreUpdateMessage = {
  type: 'STORE_UPDATE';
  storeName: string;
  updates: Record<string, unknown>;
  timestamp: number;
};

type StoreUpdateChunkMessage = {
  type: 'STORE_UPDATE_CHUNK';
  storeName: string;
  updateId: string;
  chunkIndex: number;
  totalChunks: number;
  data: string;
  timestamp: number;
};

type StoreSubscribeMessage = {
  type: 'STORE_SUBSCRIBE';
  storeName: string;
};

/** Sent after a snapshot's values: the bulk fields the page reads from the store cache instead. */
type StoreRefsMessage = {
  type: 'STORE_REFS';
  storeName: string;
  refs: Record<string, string>;
  timestamp: number;
};

/** A page that could not read a referenced field from the store cache asks for its value. */
type StoreFetchMessage = {
  type: 'STORE_FETCH';
  storeName: string;
  fields: unknown;
};

type Message = StoreUpdateMessage | StoreUpdateChunkMessage | StoreSubscribeMessage | StoreRefsMessage | StoreFetchMessage;

/**
 * A store's startup snapshot. `updates` are sent as values. `refs` names bulk fields whose copy in the
 * store cache (IndexedDB, StorePersister) is exactly the worker's current value, each with that
 * copy's fingerprint: the page reads those from the cache it hydrates from anyway, rather than having
 * the worker serialize them and every page parse them a second time.
 */
export interface StoreSnapshot {
  updates: Record<string, unknown>;
  refs: Record<string, string>;
  /** JSON members already encoded for content comparison, with their quoted keys. */
  encoded?: readonly string[];
}

/** The most fields one STORE_FETCH may name. */
const MAX_FETCH_FIELDS = 64;

// Chrome runtime port has a 64 MiB per-message *byte* cap. We size against
// `string.length` (UTF-16 code units), so chunks may expand up to ~3 bytes per
// code unit when serialized to UTF-8 (CJK / non-ASCII metadata). Chunk at
// 8 MiB code units (≤ 24 MiB bytes worst case) and split anything above
// 16 MiB code units (≤ 48 MiB bytes worst case) — both safely under 64 MiB.
const CHUNK_SIZE_CODE_UNITS = 8 * 1024 * 1024;
const SIZE_THRESHOLD_CODE_UNITS = 16 * 1024 * 1024;

class BackgroundStoreMessaging {
  private connectedPorts = new Set<chrome.runtime.Port>();
  private storeSubscriptions = new Map<string, Set<chrome.runtime.Port>>();
  private updateSeq = 0;
  private snapshots = new Map<string, {
    read: () => StoreSnapshot;
    ready: Promise<unknown>;
    fetch?: (fields: readonly string[]) => Record<string, unknown>;
    replacer?: Replacer;
  }>();

  /** Register a live snapshot; subscribers must not depend on an earlier broadcast. */
  public registerSnapshot(
    storeName: string, read: () => Record<string, unknown>, ready: Promise<unknown>, replacer?: Replacer,
  ): void {
    this.registerBulkSnapshot(storeName, () => ({ updates: read(), refs: {} }), ready, undefined, replacer);
  }

  /**
   * Register a live snapshot whose bulk fields may go by reference (StoreSnapshot). `fetch` answers a
   * page that could not read a referenced field from the cache: the current values of the fields it
   * names, and nothing for a field the store does not hand out that way.
   */
  public registerBulkSnapshot(
    storeName: string,
    read: () => StoreSnapshot,
    ready: Promise<unknown>,
    fetch?: (fields: readonly string[]) => Record<string, unknown>,
    replacer?: Replacer,
  ): void {
    this.snapshots.set(storeName, { read, ready, fetch, replacer });
    this.storeSubscriptions.get(storeName)?.forEach(port => this.sendSnapshot(storeName, port));
  }

  constructor() {
    this.initialize();
  }

  /**
   * Initialize the background messaging handler
   */
  private initialize() {
    const context = getContextType();

    // Only run in background context
    if (context !== 'background') {
      // This is expected when stores import this module - it safely no-ops in browser context
      debugLog('ℹ️ BackgroundStoreMessaging skipping init in', context, 'context (expected)');
      return;
    }

    // Listen for incoming connections. Through the worker's gate: a page that connects while
    // the worker starts is held there, its STORE_SUBSCRIBE included, until this handler exists.
    addWorkerConnectHandler((port) => {
      if (port.name === 'store-sync' && isOwnExtensionPageSender(port.sender, ownExtension())) {
        this.handleNewConnection(port);
      }
    });

    debugLog('🎯 Background store messaging initialized in', context, 'context');
  }

  /**
   * Handle a new port connection
   */
  private handleNewConnection(port: chrome.runtime.Port) {
    // Add to connected ports
    this.connectedPorts.add(port);

    // Handle messages from this port
    port.onMessage.addListener((message: Message) => {
      this.handleMessage(message, port);
    });

    // Handle disconnection
    port.onDisconnect.addListener(() => {
      this.connectedPorts.delete(port);

      // Remove from all subscriptions
      this.storeSubscriptions.forEach((ports) => {
        ports.delete(port);
      });
    });
  }

  /**
   * Handle incoming messages from connected ports
   */
  private handleMessage(message: Message, port: chrome.runtime.Port) {
    switch (message.type) {
      case 'STORE_SUBSCRIBE':
        this.handleSubscription(message.storeName, port);
        break;
      case 'STORE_FETCH':
        this.handleFetch(message.storeName, message.fields, port);
        break;
    }
  }

  /**
   * Handle store subscription request
   */
  private handleSubscription(storeName: string, port: chrome.runtime.Port) {
    if (!this.storeSubscriptions.has(storeName)) {
      this.storeSubscriptions.set(storeName, new Set());
    }
    this.storeSubscriptions.get(storeName)!.add(port);
    // Answered at once: a page that hears nothing on its port knows the port never reached this
    // handler (storeMessaging.service.ts, SUBSCRIBE_ACK_MS).
    try {
      port.postMessage({ type: 'STORE_SUBSCRIBED', storeName });
    } catch {
      // The page is gone; its disconnect cleans up.
    }
    this.sendSnapshot(storeName, port);
  }

  private sendSnapshot(storeName: string, port: chrome.runtime.Port): void {
    const snapshot = this.snapshots.get(storeName);
    if (snapshot) {
      void snapshot.ready.then(() => {
        if (!this.connectedPorts.has(port)) return;
        // Read after readiness, immediately before sending. A state change during
        // hydration is therefore included, rather than overwritten by an old copy.
        const { updates, refs, encoded } = snapshot.read();
        const timestamp = Date.now();
        for (const message of this.buildMessages(storeName, updates, timestamp, snapshot.replacer, encoded)) {
          port.postMessage(message);
        }
        // After the values, on the same port: an update the page hears later is newer than both.
        if (Object.keys(refs).length > 0) {
          port.postMessage({ type: 'STORE_REFS', storeName, refs: { ...refs }, timestamp } satisfies StoreRefsMessage);
        }
      }).catch(() => console.warn(`Failed to send ${storeName} startup snapshot`));
    }
  }

  /** The current values of fields a page could not read from the store cache, to that page only. */
  private handleFetch(storeName: string, fields: unknown, port: chrome.runtime.Port): void {
    const snapshot = this.snapshots.get(storeName);
    if (!snapshot?.fetch || !this.storeSubscriptions.get(storeName)?.has(port)) return;
    if (!Array.isArray(fields) || fields.length === 0 || fields.length > MAX_FETCH_FIELDS) return;
    if (!fields.every((field): field is string => typeof field === 'string')) return;
    const fetch = snapshot.fetch;
    void snapshot.ready.then(() => {
      if (!this.connectedPorts.has(port)) return;
      const values = fetch(fields);
      if (Object.keys(values).length === 0) return;
      for (const message of this.buildMessages(storeName, values, Date.now(), snapshot.replacer)) {
        port.postMessage(message);
      }
    }).catch(() => console.warn(`Failed to answer a ${storeName} fetch`));
  }

  /** Live updates reach every connected page, including one still subscribing. */
  public broadcastUpdate(
    storeName: string,
    updates: Record<string, unknown>,
    replacer?: Replacer,
    encoded?: readonly string[],
  ) {
    if (!this.hasConnections()) return;
    const messages = this.buildMessages(storeName, updates, Date.now(), replacer, encoded);
    this.connectedPorts.forEach(port => {
      for (const msg of messages) {
        try {
          port.postMessage(msg);
        } catch (error) {
          console.error('Failed to send update to port:', error);
          this.storeSubscriptions.forEach(ports => ports.delete(port));
          this.connectedPorts.delete(port);
          break;
        }
      }
    });
  }

  /**
   * Build either a single STORE_UPDATE or a sequence of STORE_UPDATE_CHUNK
   * messages depending on serialized size.
   */
  private buildMessages(
    storeName: string,
    updates: Record<string, unknown>,
    timestamp: number,
    replacer?: Replacer,
    encoded?: readonly string[],
  ): Message[] {
    let serialized: string;
    try {
      if (encoded?.length) {
        // Bulk members already crossed the JSON boundary to get their fingerprint.
        // Append the small fields to the same object without parsing the large ones.
        const rest = Object.keys(updates).length ? JSON.stringify(updates, replacer) : '{}';
        const members = encoded.join(',');
        serialized = rest === '{}' ? '{' + members + '}' : rest.slice(0, -1) + ',' + members + '}';
      } else {
        serialized = JSON.stringify(updates, replacer);
      }
    } catch (error) {
      console.error('Failed to serialize store update:', error);
      return [];
    }

    if (serialized.length <= SIZE_THRESHOLD_CODE_UNITS) {
      // Match the chunked path's JSON boundary for Vue 3 proxies too. Passing
      // the original object leaks reactive state to the transport and may fail
      // structured cloning; every subscriber must receive a detached snapshot.
      return [{ type: 'STORE_UPDATE', storeName, updates: JSON.parse(serialized), timestamp }];
    }

    const updateId = `${timestamp}-${++this.updateSeq}`;
    const totalChunks = Math.ceil(serialized.length / CHUNK_SIZE_CODE_UNITS);
    const chunks: StoreUpdateChunkMessage[] = [];
    for (let i = 0; i < totalChunks; i++) {
      chunks.push({
        type: 'STORE_UPDATE_CHUNK',
        storeName,
        updateId,
        chunkIndex: i,
        totalChunks,
        data: serialized.slice(i * CHUNK_SIZE_CODE_UNITS, (i + 1) * CHUNK_SIZE_CODE_UNITS),
        timestamp,
      });
    }
    debugLog(`📦 Chunking store update ${storeName} (${serialized.length} code units → ${totalChunks} chunks)`);
    return chunks;
  }

  /**
   * Get number of connected ports
   */
  public getConnectionCount(): number {
    return this.connectedPorts.size;
  }

  /**
   * Check if any ports are connected
   */
  public hasConnections(): boolean {
    return this.connectedPorts.size > 0;
  }
}

// Export singleton instance
export const backgroundStoreMessaging = new BackgroundStoreMessaging();
export default backgroundStoreMessaging;
