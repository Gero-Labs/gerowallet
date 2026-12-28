import { Mutex } from 'async-mutex';
import { WalletKit } from '@reown/walletkit';
import type { WalletKitTypes } from '@reown/walletkit';
import { Core } from '@walletconnect/core';
import { ANSWER_FAILED_CODE, ANSWER_TOO_LARGE, MAX_ANSWER_BYTES, answerBytes } from './answerSize';
import { ChromeStorageAdapter } from './chromeStorageAdapter';
import {
  isCardanoChain, isBitcoinChain,
  CARDANO_METHODS, CARDANO_EVENTS,
  BITCOIN_METHODS, BITCOIN_EVENTS,
  resolveCAIP2Chain, buildCAIP10Account,
} from './chainUtils';
import type { WCSession } from './types';
import { WC_ERROR, WcError, classifyPairFailure, type WcErrorCode } from './wcErrors';
import { assessProposal } from './proposalChains';

// Derived from WalletKit's own signatures rather than imported from
// @walletconnect/types, which is only a transitive dependency here. The package
// exports WalletKit as `declare const WalletKit: typeof Client`, so it is a
// value and not a type - hence InstanceType rather than using it directly.
type WalletKitInstance = InstanceType<typeof WalletKit>;
type WCSessionStruct = ReturnType<WalletKitInstance['getActiveSessions']>[string];
type WCNamespace = Parameters<WalletKitInstance['approveSession']>[0]['namespaces'][string];

const METADATA = {
  name: 'Gero Wallet',
  description: 'A Multi-chain Light Wallet Merging Web2 and Web3',
  url: 'https://gerowallet.io',
  icons: ['https://gerowallet.io/images/logo.svg'],
};

class WalletConnectService {
  private walletKit: WalletKitInstance | null = null;
  private initMutex = new Mutex();
  private _initialized = false;
  private _initError: WcErrorCode | null = null;

  // Callbacks set by background.ts to handle events
  public onSessionProposal: ((proposal: WalletKitTypes.SessionProposal) => void) | null = null;
  public onSessionRequest: ((request: WalletKitTypes.SessionRequest) => void) | null = null;
  public onSessionDelete: ((event: { id: number; topic: string }) => void) | null = null;

  get initialized(): boolean {
    return this._initialized;
  }

  async initialize(): Promise<void> {
    // Prevent double initialization
    if (this._initialized && this.walletKit) return;

    await this.initMutex.runExclusive(async () => {
      if (this._initialized && this.walletKit) return;

      try {
        const projectId = (import.meta.env['VITE_WALLETCONNECT_PROJECT_ID'] ?? '').trim();
        if (!projectId) {
          this._initError = WC_ERROR.NO_PROJECT_ID;
          console.warn('⚠️ WalletConnect: No project ID configured');
          return;
        }

        console.log('🔗 WalletConnect: Initializing...');

        // Imported statically on purpose. The background is bundled as a single
        // iife (vite.config.background.mts: format 'iife', manualChunks
        // undefined), so `await import()` cannot split a chunk here - Rollup
        // inlines the module and leaves a namespace `const` wherever it lands in
        // the emitted order. Both SDK namespaces landed ~24k lines BELOW this
        // function, which is the temporal-dead-zone shape scripts/check-bundle-tdz.mjs
        // exists to catch. Nothing was lazy about it: the module bodies already
        // ran at bundle evaluation. See scripts/bundle-tdz-baseline.json.
        const core = new Core({
          projectId,
          storage: new ChromeStorageAdapter(),
        });

        this.walletKit = await WalletKit.init({
          core,
          metadata: METADATA,
        });

        this.registerEventHandlers();
        this._initialized = true;
        this._initError = null;

        const sessions = this.walletKit.getActiveSessions();
        const count = Object.keys(sessions).length;
        console.log(`✅ WalletConnect: Initialized (${count} active session${count !== 1 ? 's' : ''})`);
      } catch (error) {
        console.error('❌ WalletConnect: Initialization failed:', error instanceof Error ? error.name : typeof error);
        this.walletKit = null;
        this._initialized = false;
        this._initError = WC_ERROR.INIT_FAILED;
      }
    });
  }

  private registerEventHandlers(): void {
    if (!this.walletKit) return;

    this.walletKit.on('session_proposal', (proposal) => {
      console.log('🔗 WalletConnect: Session proposal received:', proposal.params.proposer.metadata.name);
      this.onSessionProposal?.(proposal);
    });

    this.walletKit.on('session_request', (request) => {
      console.log('🔗 WalletConnect: Session request:', request.params.request.method);
      this.onSessionRequest?.(request);
    });

    this.walletKit.on('session_delete', (event) => {
      console.log('🔗 WalletConnect: Session deleted:', event.topic);
      this.onSessionDelete?.(event);
    });

    this.walletKit.on('proposal_expire', (event) => {
      console.log('🔗 WalletConnect: Proposal expired:', event.id);
    });

    this.walletKit.on('session_request_expire', (event) => {
      console.log('🔗 WalletConnect: Request expired:', event.id);
    });
  }

  // ---- Pairing ----

  async pair(uri: string): Promise<void> {
    if (!this.walletKit) throw new WcError(this._initError ?? WC_ERROR.INIT_FAILED);
    try {
      await this.walletKit.pair({ uri });
    } catch (error) {
      throw new WcError(classifyPairFailure(error));
    }
  }

  // ---- Session Management ----

  async approveSession(
    id: number,
    accounts: { cardano?: string[]; bitcoin?: string[] },
    chain: string,
    network: string,
    sessionProperties?: Record<string, string>,
  ): Promise<WCSessionStruct> {
    if (!this.walletKit) throw new Error('WalletConnect not initialized');

    const caip2 = resolveCAIP2Chain(chain, network);
    if (!caip2) throw new Error(`Unsupported chain: ${chain} ${network}`);

    // Typed as a record by id, but WalletKit returns an array: find the proposal by id.
    const proposal = Object.values(this.walletKit.getPendingSessionProposals()).find(p => p.id === id);
    if (!proposal) throw new Error('Unknown session proposal');
    const verdict = assessProposal(proposal, { chain, network });
    if (!verdict.canApprove) throw new Error(`Session proposal cannot be approved: ${verdict.reason}`);

    const namespaces: Record<string, WCNamespace> = {};

    if (accounts.cardano?.length && isCardanoChain(caip2)) {
      const namespace = caip2.split(':')[0]; // 'cip34'
      namespaces[namespace] = {
        chains: [caip2],
        methods: CARDANO_METHODS,
        events: CARDANO_EVENTS,
        accounts: accounts.cardano.map(addr => buildCAIP10Account(caip2, addr)),
      };
    }

    if (accounts.bitcoin?.length && isBitcoinChain(caip2)) {
      const namespace = caip2.split(':')[0]; // 'bip122'
      namespaces[namespace] = {
        chains: [caip2],
        methods: BITCOIN_METHODS,
        events: BITCOIN_EVENTS,
        accounts: accounts.bitcoin.map(addr => buildCAIP10Account(caip2, addr)),
      };
    }

    if (Object.keys(namespaces).length === 0) {
      throw new Error('No valid accounts for the requested chains');
    }

    const session = await this.walletKit.approveSession({ id, namespaces, ...(sessionProperties && { sessionProperties }) });
    console.log('✅ WalletConnect: Session approved:', session.topic);
    return session;
  }

  async rejectSession(id: number, reason?: string): Promise<void> {
    if (!this.walletKit) throw new Error('WalletConnect not initialized');
    await this.walletKit.rejectSession({
      id,
      reason: {
        code: 4001,
        message: reason || 'User rejected the session',
      },
    });
    console.log('🔗 WalletConnect: Session rejected');
  }

  async disconnectSession(topic: string): Promise<void> {
    if (!this.walletKit) throw new Error('WalletConnect not initialized');
    await this.walletKit.disconnectSession({
      topic,
      reason: { code: 6000, message: 'User disconnected' },
    });
    console.log('🔗 WalletConnect: Session disconnected:', topic);
  }

  /**
   * Logout. WalletKit keeps running for the next login: it cannot be stopped, and a second one
   * started beside it takes the same relay messages, so dApps' requests go unanswered.
   */
  async disconnectAllSessions(): Promise<void> {
    if (!this.walletKit) return;
    const sessions = this.walletKit.getActiveSessions();
    for (const topic of Object.keys(sessions)) {
      try {
        await this.disconnectSession(topic);
      } catch (e) {
        console.warn('⚠️ WalletConnect: Failed to disconnect session:', topic, e);
      }
    }
  }

  /** Tells the dApp of one session something that changed (a CAIP-25 session event). */
  async emitEvent(topic: string, chainId: string, name: string, data: unknown): Promise<void> {
    if (!this.walletKit) throw new Error('WalletConnect not initialized');
    await this.walletKit.emitSessionEvent({ topic, chainId, event: { name, data } });
  }

  // ---- Session Request Response ----

  /** Sends the answer, or an error in its place when the relay would refuse a message that large. */
  async respondSuccess(topic: string, id: number, result: unknown): Promise<void> {
    if (!this.walletKit) throw new Error('WalletConnect not initialized');
    if (answerBytes(result) > MAX_ANSWER_BYTES) {
      await this.respondError(topic, id, ANSWER_FAILED_CODE, ANSWER_TOO_LARGE);
      return;
    }
    await this.walletKit.respondSessionRequest({
      topic,
      response: { id, result, jsonrpc: '2.0' },
    });
  }

  /** Whether the dApp still waits for this request's answer: not expired, and not answered yet. */
  isRequestPending(topic: string, id: number): boolean {
    const expiresAt = this.requestExpiresAt(topic, id);
    return !!this.pendingRequest(topic, id) && (expiresAt === undefined || expiresAt > Date.now());
  }

  /** When the dApp stops waiting for this request, in milliseconds. Nothing when it named no time. */
  requestExpiresAt(topic: string, id: number): number | undefined {
    const expiry = this.pendingRequest(topic, id)?.params.request.expiryTimestamp;
    return expiry === undefined ? undefined : expiry * 1000;
  }

  private pendingRequest(topic: string, id: number) {
    return this.walletKit?.getPendingSessionRequests().find((request) => request.topic === topic && request.id === id);
  }

  async respondError(topic: string, id: number, code: number, message: string): Promise<void> {
    if (!this.walletKit) throw new Error('WalletConnect not initialized');
    await this.walletKit.respondSessionRequest({
      topic,
      response: {
        id,
        error: { code, message },
        jsonrpc: '2.0',
      },
    });
  }

  // ---- Query ----

  getActiveSessions(): WCSession[] {
    if (!this.walletKit) return [];
    const sessions = this.walletKit.getActiveSessions();
    return Object.values(sessions).map(s => ({
      topic: s.topic,
      peerMeta: s.peer?.metadata || { name: 'Unknown', url: '', icons: [], description: '' },
      chains: Object.values(s.namespaces || {}).flatMap(ns => ns.chains || []),
      methods: Object.values(s.namespaces || {}).flatMap(ns => ns.methods || []),
      events: Object.values(s.namespaces || {}).flatMap(ns => ns.events || []),
      expiry: s.expiry || 0,
      connectedAt: s.expiry ? (s.expiry - 604800) * 1000 : Date.now(), // 7-day sessions
    }));
  }

  getSessionForTopic(topic: string): WCSessionStruct | null {
    if (!this.walletKit) return null;
    const sessions = this.walletKit.getActiveSessions();
    return sessions[topic] || null;
  }

  // ---- Ping (keepalive) ----

  async pingAll(): Promise<void> {
    if (!this.walletKit) return;
    try {
      await this.walletKit.core.relayer.transportOpen();
    } catch {
      // Relay reconnection is automatic
    }
  }
}

// Singleton
export const walletConnectService = new WalletConnectService();
export default walletConnectService;
