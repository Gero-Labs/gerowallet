import { removePrivate, setPrivate } from '@/utils/privateStore';
import { OWNERSHIP_TIMEOUT_MS, type NativeEnvelope } from './protocol';
import { openNativeFrame } from './nativeFrame';
import { localChallenge } from './challenge';
import { PAIRING_KEY as KEY, confirmPairing, isPairingId, readPairing, type Pairing } from './nativePairing';

/** `pairing` names the stored pairing this status was read from. Consent to a
 * native proof is consent for that pairing only. */
export type NativeStatus = { paired: boolean; available: boolean; cuda: boolean; device?: string; pairing?: string };
type Method = 'status' | 'cpu' | 'cuda';
type Packet = { type: string; data: string; nonce?: string };
const HOST = 'io.gerowallet.ownership';
const unavailable = () => new Error('nativeUnavailable');
const failed = () => new Error('nativeFailed');
const changed = () => new Error('nativeChanged');
// The pairing changed after the sealed key may have reached the helper.
const uncertain = () => new Error('nativeUncertain');
// The dashboard relay refused before the sealed key reached the helper.
const unsent = () => new Error('nativeUnsent');
const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
function decode(value: string, size?: number) {
  if (typeof value !== 'string' || value.length > 4096 || value.length % 2 || !/^[0-9a-f]+$/.test(value)
    || (size !== undefined && value.length !== size * 2)) throw failed();
  return Uint8Array.from(value.match(/../g)!, pair => parseInt(pair, 16));
}

type Connection = { port: chrome.runtime.Port; relay?: boolean; close: () => void };
type HostRequest = NativeEnvelope | { type: 'hello'; v: 1; method: 'status'; nonce: string };

function exchange({ port, relay }: Connection, signal: AbortSignal, message: HostRequest, timeout: number) {
  return new Promise<Packet>((resolve, reject) => {
    if (signal.aborted) return reject(failed());
    const finish = (packet?: Packet, error = unavailable()) => {
      clearTimeout(timer);
      if (ping) clearInterval(ping);
      port.onMessage.removeListener(received);
      port.onDisconnect.removeListener(disconnected);
      signal.removeEventListener('abort', abort);
      if (packet) resolve(packet);
      else reject(error);
    };
    const abort = () => finish();
    const disconnected = () => { void chrome.runtime.lastError; finish(); };
    const received = (value: Packet & { packet?: Packet; unsent?: boolean }) => {
      if (relay && value?.type !== 'native-response') return;
      if (relay && !value.packet && value.unsent === true) return finish(undefined, unsent());
      finish(relay ? value.packet : value);
    };
    // A native port owned by a dashboard frame does not keep the MV3 worker
    // alive. Send traffic only during a bounded exchange on its private port.
    const ping = relay ? setInterval(() => {
      try { port.postMessage({ type: 'native-ping' }); } catch { abort(); }
    }, 10_000) : undefined;
    const timer = setTimeout(() => finish(undefined, new Error('timeout')), timeout);
    signal.addEventListener('abort', abort, { once: true });
    port.onMessage.addListener(received);
    port.onDisconnect.addListener(disconnected);
    try { port.postMessage(relay ? { type: 'native-exchange', packet: message } : message); } catch { finish(); }
  });
}

async function requirePermission() {
  try {
    if (await chrome.permissions.contains({ permissions: ['nativeMessaging'] })) return;
  } catch { /* Optional permission or API unavailable. */ }
  throw unavailable();
}

// Chrome may leave connectNative unbound in contexts created before the grant.
// Choose a transport once, before hello. Never retry or switch after key transfer.
async function openConnection(method: Method, signal: AbortSignal, relayPort?: chrome.runtime.Port): Promise<Connection> {
  await requirePermission();
  if (signal.aborted) throw unavailable();
  if (typeof chrome.runtime.connectNative === 'function') {
    const port = chrome.runtime.connectNative(HOST);
    return { port, close: () => port.disconnect() };
  }
  if (method === 'status') return openNativeFrame(signal);
  if (!relayPort) throw unavailable();
  // The authenticated one-shot dashboard port closes with its final result.
  return { port: relayPort, relay: true, close: () => {} };
}

// Authenticate the native host before sending any wallet data. Fresh ephemeral
// ECDH keys also keep recorded traffic private if a pairing key leaks later.
async function connect(key: CryptoKey, method: Method, signal: AbortSignal, relayPort?: chrome.runtime.Port,
  confirm: () => Promise<unknown> = async () => {}) {
  const ec = { name: 'ECDH', namedCurve: 'P-256' };
  const pair = await crypto.subtle.generateKey(ec, false, ['deriveBits']);
  const client = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  let connection: Connection | undefined;
  try {
    const transport = await openConnection(method, signal, relayPort);
    connection = transport;
    const ready = await exchange(transport, signal, { type: 'hello', v: 1, method, nonce: hex(client) }, method === 'status' ? 20_000 : 120_000);
    if (ready.type !== 'ready') throw unavailable();
    const server = decode(ready.nonce!, 65);
    const pub = await crypto.subtle.importKey('raw', server, ec, false, []);
    const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, pair.privateKey, 256));
    const salt = new Uint8Array(162);
    salt.set(client);
    salt.set(server, 65);
    salt.set(secret, 130);
    secret.fill(0);
    const derive = (step: string, usage: KeyUsage) => crypto.subtle.deriveKey({
      name: 'HKDF', hash: 'SHA-256', salt,
      info: new TextEncoder().encode(`GeroOwnership-v1/${chrome.runtime.id}/${method}/${step}`),
    }, key, { name: 'AES-GCM', length: 256 }, false, [usage]);
    const keys = await Promise.all([derive('ready', 'decrypt'), derive('prove', 'encrypt'), derive('result', 'decrypt')])
      .finally(() => salt.fill(0));
    const open = async (packet: Packet, index: 0 | 2) => {
      const raw = decode(packet.data);
      const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(0, 12) }, keys[index], raw.subarray(12));
      return JSON.parse(new TextDecoder().decode(clear));
    };
    const status = await open(ready, 0);
    if (typeof status.available !== 'boolean' || typeof status.cuda !== 'boolean') throw unavailable();
    const info: NativeStatus = { paired: true, available: status.available, cuda: status.cuda,
      device: typeof status.device === 'string' ? status.device.slice(0, 100) : undefined };
    // False until the sealed key is handed to the transport, and again when the
    // relay confirms it never reached the helper. Only then is "not sent" true.
    let sent = false;
    return { info, close: transport.close, get sent() { return sent; }, async prove(body: Uint8Array<ArrayBuffer>) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, keys[1], body).finally(() => body.fill(0));
      await requirePermission();
      // Last await before the sealed key is posted: the pairing may have been
      // forgotten or replaced in another tab while the helper was answering.
      await confirm();
      if (signal.aborted) throw unavailable();
      sent = true;
      const result = await exchange(transport, signal, { type: 'prove', data: hex(iv) + hex(new Uint8Array(encrypted)) }, OWNERSHIP_TIMEOUT_MS)
        .catch((error) => {
          if (!(error instanceof Error) || error.message !== 'nativeUnsent') throw error;
          sent = false;
          throw unavailable();
        });
      if (result.type !== 'result') throw failed();
      const answer = await open(result, 2);
      if (answer.method !== method || (method === 'cuda' && !(Number.isSafeInteger(answer.gpuCalls) && answer.gpuCalls > 0))) throw failed();
      decode(answer.proof, 292);
      return answer.proof as string;
    } };
  } catch (error) {
    connection?.close();
    if (error instanceof Error && error.message === 'timeout') throw error;
    throw unavailable();
  }
}

async function probe(key: CryptoKey, signal: AbortSignal) {
  const session = await connect(key, 'status', signal);
  try { return session.info; } finally { session.close(); }
}

export async function getNativeStatus(signal = new AbortController().signal): Promise<NativeStatus> {
  const pairing = await readPairing();
  if (pairing) {
    try { return { ...await probe(pairing.key, signal), pairing: pairing.id }; } catch { /* helper absent, outdated or unpaired */ }
  }
  return { paired: !!pairing, available: false, cuda: false };
}

export async function pairNative(code: Uint8Array, signal = new AbortController().signal): Promise<NativeStatus> {
  try {
    if (code.byteLength !== 32) throw unavailable();
    const raw = Uint8Array.from(code);
    const key = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']).finally(() => raw.fill(0));
    code.fill(0);
    const info = await probe(key, signal);
    if (signal.aborted) throw unavailable();
    const id = hex(crypto.getRandomValues(new Uint8Array(16)));
    await setPrivate(KEY, { id, key } satisfies Pairing);
    return { ...info, pairing: id };
  } finally { code.fill(0); }
}

export const forgetNative = () => removePrivate(KEY);

/** `pairing` is the id of the pairing the user consented to for this request.
 * It is checked before the helper is contacted and again right before the
 * sealed key is posted; a forgotten or replaced pairing refuses with nativeChanged.
 * nativeChanged also says the key was not sent, so it is used only when that is
 * known. A failure after the key may have reached the helper, with the pairing
 * changed in the meantime, is nativeUncertain. */
export async function nativeProof(method: 'cpu' | 'cuda', input: {
  account: number; credential: string; root: Uint8Array; signal: AbortSignal; relayPort?: chrome.runtime.Port; pairing: string;
}) {
  const { pairing } = input;
  try {
    if (!isPairingId(pairing)) throw changed();
    const key = await confirmPairing(pairing);
    if (input.signal.aborted) throw unavailable();
    const session = await connect(key, method, input.signal, input.relayPort, () => confirmPairing(pairing));
    const body = new Uint8Array(186);
    try {
      if (!session.info.available || (method === 'cuda' && !session.info.cuda) || input.signal.aborted) throw unavailable();
      const challenge = localChallenge();
      new DataView(body.buffer).setUint32(0, input.account, true);
      body.set(decode(input.credential, 28), 4);
      body.set(decode(challenge, 58), 32);
      body.set(input.root, 90);
      input.root.fill(0);
      const proof = await session.prove(body).catch(async (error) => {
        const code = error instanceof Error ? error.message : '';
        const kept = await confirmPairing(pairing).then(() => true, () => false);
        if (!session.sent) {
          // Refused before the sealed key left. The relay does not say why: name a pairing change.
          if (code === 'nativeChanged' || !kept) throw changed();
        } else if (!kept) throw uncertain();
        if (['nativeUnavailable', 'timeout'].includes(code)) throw error;
        throw failed();
      });
      return { challenge, proof };
    } finally {
      body.fill(0);
      session.close();
    }
  } finally {
    input.root.fill(0);
  }
}
