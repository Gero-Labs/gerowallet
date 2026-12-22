/**
 * Store Messaging Service
 *
 * Handles real-time store synchronization between background and browser contexts
 * using Chrome runtime port connections instead of chrome.storage
 */

import { getContextType } from '@/utils/storageSync';
import { debugLog } from '@/utils/debug';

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

/** The worker's answer to a subscription. */
type StoreSubscribedMessage = {
  type: 'STORE_SUBSCRIBED';
  storeName: string;
};

/**
 * Part of the worker's startup snapshot: bulk fields the page reads from the store cache (IndexedDB)
 * instead of the port, each with the fingerprint of the cached copy the worker holds (storeMessagingBg.ts).
 */
type StoreRefsMessage = {
  type: 'STORE_REFS';
  storeName: string;
  refs: Record<string, string>;
};

/** Ask the worker for fields the page could not read from the store cache. */
type StoreFetchMessage = {
  type: 'STORE_FETCH';
  storeName: string;
  fields: string[];
};

type Message = StoreUpdateMessage | StoreUpdateChunkMessage | StoreSubscribeMessage | StoreSubscribedMessage | StoreRefsMessage | StoreFetchMessage;

/**
 * How long a page waits, after subscribing, for anything at all on its port. The worker answers every
 * subscription at once. Its port listeners are added after the worker bundle's first top-level await,
 * so a page that connects while the worker is still starting can get a port that never reaches them:
 * it is not closed, and nothing ever arrives on it. Without this the page then never received another
 * store update until it was reloaded (seen on preprod: a vault screen that stopped following blocks).
 */
export const SUBSCRIBE_ACK_MS = 4000;

type ChunkBuffer = {
  storeName: string;
  totalChunks: number;
  received: number;
  parts: string[];
};

type StoreSubscriber = (updates: Record<string, unknown>) => void;
type StoreRefsHandler = (refs: Record<string, string>) => void;

export class StoreMessagingService {
  private port: chrome.runtime.Port | null = null;
  private subscribers = new Map<string, Set<StoreSubscriber>>();
  private refsHandlers = new Map<string, StoreRefsHandler>();
  private subscribedStores = new Set<string>(); // Track which stores we're subscribed to
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 5;
  private reconnectDelay = 1000; // Start with 1 second
  private reconnectTimeouts = new Set<NodeJS.Timeout>(); // Track reconnect timeouts
  private chunkBuffers = new Map<string, ChunkBuffer>();
  private destroyed = false;
  /** Ports something arrived on: the worker's handler has them. */
  private heard = new WeakSet<chrome.runtime.Port>();
  private ackTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    // Auto-initialize on construction - don't await to avoid blocking
    this.initialize().catch(error => {
      console.error('Failed to initialize store messaging:', error);
    });
  }

  /**
   * Initialize the messaging connection
   */
  private async initialize() {
    const context = getContextType();

    // Skip initialization for PassKey authentication popup (minimal context)
    // PassKey popup doesn't need store sync - it just authenticates and closes
    if (typeof window !== 'undefined' && window.location.hash.includes('/passkey-auth')) {
      debugLog(`⏭️ Skipping StoreMessaging initialization for PassKey auth popup`);
      return;
    }

    // Only browser contexts need to connect to background
    if (context === 'browser') {
      // Don't block on connection - let it happen in background
      this.connect().catch(error => {
        console.error('Failed to connect store messaging:', error);
      });
    }
  }

  /**
   * Establish connection to background script
   */
  private async connect(): Promise<void> {
    if (this.destroyed) return;
    // If already connected, return immediately
    if (this.port?.name) {
      debugLog('📡 Already connected, skipping connection');
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      try {

        // Create port with a specific name for store updates
        const port = chrome.runtime.connect({ name: 'store-sync' });
        this.port = port;

        // Handle incoming messages
        port.onMessage.addListener((message: Message) => {
          this.heard.add(port);
          if (this.port === port && !this.destroyed) this.handleMessage(message);
        });

        // Handle disconnection
        port.onDisconnect.addListener(() => {
          if (this.port !== port || this.destroyed) return;
          debugLog('📡 Store messaging disconnected');
          this.port = null;
          // Drop any partial chunks — sender will resend fresh on reconnect.
          this.chunkBuffers.clear();

          // Attempt to reconnect with exponential backoff
          this.scheduleReconnect();
        });

        // Reset reconnect attempts on successful connection
        this.reconnectAttempts = 0;
        this.reconnectDelay = 1000;

        // Re-subscribe to stores after successful connection
        if (this.subscribedStores.size > 0) {
          // Re-subscribe in next tick to avoid blocking
          const resubscribeTimeoutId = setTimeout(() => {
            this.reconnectTimeouts.delete(resubscribeTimeoutId);
            this.subscribedStores.forEach(storeName => {
              this.sendMessage({
                type: 'STORE_SUBSCRIBE',
                storeName
              });
            });
            debugLog(`📡 Re-subscribed to ${this.subscribedStores.size} stores`);
          }, 100);
          this.reconnectTimeouts.add(resubscribeTimeoutId);
        }

        resolve();
      } catch (error) {
        console.error('❌ Failed to connect store messaging:', error);
        this.scheduleReconnect();
        // Don't reject, just resolve to avoid blocking
        resolve();
      }
    });
  }

  /**
   * Schedule a reconnection attempt with exponential backoff
   */
  private scheduleReconnect() {
    if (this.destroyed) return;
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.error('❌ Max reconnection attempts reached for store messaging');
      return;
    }

    this.reconnectAttempts++;
    const delay = Math.min(this.reconnectDelay * Math.pow(2, this.reconnectAttempts - 1), 30000); // Max 30 seconds

    debugLog(`📡 Scheduling reconnect attempt ${this.reconnectAttempts} in ${delay}ms`);

    const timeoutId = setTimeout(() => {
      this.reconnectTimeouts.delete(timeoutId);
      this.connect().catch(error => {
        console.error('❌ Reconnection failed:', error);
      });
    }, delay);
    this.reconnectTimeouts.add(timeoutId);
  }

  /**
   * Handle incoming messages
   */
  private handleMessage(message: Message) {
    switch (message.type) {
      case 'STORE_UPDATE':
        this.notifySubscribers(message.storeName, message.updates);
        break;
      case 'STORE_UPDATE_CHUNK':
        this.handleChunk(message);
        break;
      case 'STORE_REFS':
        try {
          this.refsHandlers.get(message.storeName)?.(message.refs);
        } catch (error) {
          console.error(`Error in store refs handler for ${message.storeName}:`, error);
        }
        break;
    }
  }

  /**
   * Reassemble a chunked store update. Chrome runtime port messages are
   * delivered in order on a single channel, so we just append by index.
   */
  private handleChunk(message: StoreUpdateChunkMessage) {
    let buffer = this.chunkBuffers.get(message.updateId);
    if (!buffer) {
      buffer = {
        storeName: message.storeName,
        totalChunks: message.totalChunks,
        received: 0,
        parts: new Array(message.totalChunks),
      };
      this.chunkBuffers.set(message.updateId, buffer);
    }

    if (buffer.parts[message.chunkIndex] === undefined) {
      buffer.parts[message.chunkIndex] = message.data;
      buffer.received += 1;
    }

    if (buffer.received < buffer.totalChunks) return;

    this.chunkBuffers.delete(message.updateId);
    try {
      const updates = JSON.parse(buffer.parts.join(''));
      this.notifySubscribers(buffer.storeName, updates);
    } catch (error) {
      console.error(`Failed to reassemble chunked update for ${buffer.storeName}:`, error);
    }
  }


  /**
   * Notify all subscribers of a store update
   */
  private notifySubscribers(storeName: string, updates: Record<string, unknown>) {
    const storeSubscribers = this.subscribers.get(storeName);
    if (storeSubscribers) {
      storeSubscribers.forEach(callback => {
        try {
          callback(updates);
        } catch (error) {
          console.error(`Error in store subscriber for ${storeName}:`, error);
        }
      });
    }
  }

  /**
   * `onRefs` is for the store that owns the bulk fields: it is handed the fields a snapshot names
   * instead of sending (STORE_REFS) and reads them from its own cache. One per store.
   * `refresh` asks the worker for a new snapshot even if the page is already subscribed.
   * Use it only to reconcile a lost response. A disconnected port resubscribes on reconnect.
   */
  public subscribe(storeName: string, callback: StoreSubscriber, options: { onRefs?: StoreRefsHandler; refresh?: boolean } = {}): () => void {
    const { onRefs } = options;
    if (onRefs) this.refsHandlers.set(storeName, onRefs);
    // Add to local subscribers
    if (!this.subscribers.has(storeName)) {
      this.subscribers.set(storeName, new Set());
    }
    this.subscribers.get(storeName)!.add(callback);

    // By default, once per store and port. Each STORE_SUBSCRIBE makes the worker send its whole startup
    // snapshot again, so a second subscriber in the same page (card.ts used to add one to
    // walletStore) cost every page a second full copy of the store. A later subscriber hears
    // the updates from here on; the current state is in the store it mirrors.
    const alreadySubscribed = this.subscribedStores.has(storeName);
    // Track subscribed stores for reconnection
    this.subscribedStores.add(storeName);

    if (!alreadySubscribed || options.refresh) {
      // Notify background that we're interested in this store (non-blocking)
      const subscribeTimeoutId = setTimeout(() => {
        this.reconnectTimeouts.delete(subscribeTimeoutId);
        this.sendMessage({
          type: 'STORE_SUBSCRIBE',
          storeName
        });
      }, 0);
      this.reconnectTimeouts.add(subscribeTimeoutId);
    }

    // Return unsubscribe function
    return () => {
      if (onRefs && this.refsHandlers.get(storeName) === onRefs) this.refsHandlers.delete(storeName);
      const storeSubscribers = this.subscribers.get(storeName);
      if (storeSubscribers) {
        storeSubscribers.delete(callback);
        if (storeSubscribers.size === 0) {
          this.subscribers.delete(storeName);
          this.subscribedStores.delete(storeName);
        }
      }
    };
  }

  /** Ask the worker for the current value of `fields`; the answer arrives as an ordinary update. */
  public fetchFields(storeName: string, fields: string[]): void {
    if (fields.length > 0) this.sendMessage({ type: 'STORE_FETCH', storeName, fields });
  }

  /**
   * Send message through port
   */
  private sendMessage(message: Message) {
    if (this.port) {
      try {
        this.port.postMessage(message);
        if (message.type === 'STORE_SUBSCRIBE') this.expectAnswer(this.port);
      } catch (error) {
        console.error('Failed to send message through port:', error);
        // Attempt to reconnect
        this.port = null;
        this.scheduleReconnect();
      }
    }
  }

  /**
   * After a subscription: if nothing arrives on `port` within `SUBSCRIBE_ACK_MS`, the port never
   * reached the worker's handler. It is dropped and the page connects again.
   */
  private expectAnswer(port: chrome.runtime.Port): void {
    if (this.heard.has(port) || this.ackTimer) return;
    this.ackTimer = setTimeout(() => {
      this.ackTimer = null;
      if (this.destroyed || this.port !== port || this.heard.has(port)) return;
      debugLog('📡 Store messaging port never answered; connecting again');
      this.port = null;
      this.chunkBuffers.clear();
      try {
        port.disconnect();
      } catch {
        // Already gone.
      }
      this.scheduleReconnect();
    }, SUBSCRIBE_ACK_MS);
  }

  /**
   * Manually trigger reconnection (useful for error recovery)
   */
  public reconnect() {
    this.reconnectTimeouts.forEach(timeoutId => clearTimeout(timeoutId));
    this.reconnectTimeouts.clear();
    const previous = this.port;
    this.port = null;
    previous?.disconnect();
    this.chunkBuffers.clear();
    this.destroyed = false;
    this.reconnectAttempts = 0;
    return this.connect();
  }

  /**
   * Clean up all connections and timeouts to prevent memory leaks
   */
  public destroy(): void {
    this.destroyed = true;
    debugLog('🧹 Destroying store messaging service');

    // Clear all reconnect timeouts
    this.reconnectTimeouts.forEach(timeoutId => clearTimeout(timeoutId));
    this.reconnectTimeouts.clear();
    if (this.ackTimer) clearTimeout(this.ackTimer);
    this.ackTimer = null;

    // Disconnect port if connected
    if (this.port) {
      try {
        this.port.disconnect();
      } catch (error) {
        console.warn('Error disconnecting port:', error);
      }
      this.port = null;
    }

    // Clear all subscribers
    this.subscribers.clear();
    this.refsHandlers.clear();
    this.subscribedStores.clear();
    this.chunkBuffers.clear();

    // Reset connection state
    this.reconnectAttempts = 0;
  }
}

// Export singleton instance
export const storeMessaging = new StoreMessagingService();
export default storeMessaging;
