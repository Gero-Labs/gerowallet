/**
 * The background worker must add its wake-up listeners in its FIRST evaluation.
 *
 * Chrome delivers a push (and a notification click, a subscription change, a
 * page's `chrome.runtime.connect()` or `sendMessage()`) to a stopped MV3 worker by starting it and
 * dispatching the event once the script's first evaluation is over. A listener
 * added later never sees that event: Chrome logs "Event handler of 'push' event
 * must be added on the initial evaluation of worker script" and the push is
 * lost; a port reaches no handler and stays open; a request fails with
 * "Receiving end does not exist".
 *
 * The background is one iife, and rollup-plugin-tla turns it into an ASYNC
 * function so the wasm modules can `await __vite__initWasm(...)` at top level.
 * The first evaluation therefore ends at the first top-level `await`, and every
 * module Rollup places after it runs in a later turn. `installNotifyListeners()`
 * sat ~5 MB after that await, so every push that woke the worker was dropped,
 * although its source line was top level and synchronous. The `onConnect`
 * listeners (store-sync, the dApp panel, the Midnight prover, approval popups)
 * were all late in the same way.
 *
 * `chrome.runtime.onInstalled` is dispatched the same way, once: the install and
 * update listeners sat after that await too, so the update notification, the
 * install language and the usage counters' install never ran.
 *
 * The listeners now live in `src/chrome/workerEventGate.ts`, imported first by
 * `background.ts`. This fails a build where any `addEventListener('<event>')`
 * for these events, or any `….onConnect.addListener(…)`,
 * `….runtime.onMessage.addListener(…)` or `….runtime.onInstalled.addListener(…)`,
 * is not reached before that first await: inside a function, or after it. Other
 * code registers with `addWorkerConnectHandler()` / `addWorkerMessageListener()` /
 * `addWorkerInstalledHandler()`.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAst } from 'vite';

/** Events Chrome only delivers to a woken worker when their listener was added in the first evaluation. */
export const FIRST_EVALUATION_EVENTS = ['push', 'notificationclick', 'pushsubscriptionchange'];

/** The key for `chrome.runtime.onConnect.addListener(…)` (any `….onConnect.addListener(…)`). */
export const ON_CONNECT = 'runtime.onConnect';

/** The key for `chrome.runtime.onMessage.addListener(…)` (a port's `onMessage` is not it). */
export const ON_MESSAGE = 'runtime.onMessage';

/** The key for `chrome.runtime.onInstalled.addListener(…)`. */
export const ON_INSTALLED = 'runtime.onInstalled';

/** Everything that must be registered in the first evaluation. */
export const FIRST_EVALUATION_LISTENERS = [...FIRST_EVALUATION_EVENTS, ON_CONNECT, ON_MESSAGE, ON_INSTALLED];

/** The shipped background entry, relative to the repository root. */
export const BACKGROUND_BUNDLE = 'extension/background/index.js';

const isFunction = (node) => node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression';

/**
 * The function a call runs immediately and synchronously: `(function(){…})()`,
 * `!function(){…}()` (terser inlines a single-use function that way),
 * `(()=>{…})()` and `(function(){…}).call(this)`. Async ones are left out: their
 * body stops at its own first await.
 */
function immediatelyInvoked(node) {
  if (node.type !== 'CallExpression') return undefined;
  let callee = node.callee;
  if (callee?.type === 'MemberExpression' && !callee.computed && (callee.property?.name === 'call' || callee.property?.name === 'apply')) callee = callee.object;
  return callee && (callee.type === 'FunctionExpression' || callee.type === 'ArrowFunctionExpression') && !callee.async ? callee : undefined;
}

/** Child nodes in source order. */
function children(node) {
  const out = [];
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) if (item && typeof item.type === 'string') out.push(item);
    } else if (value && typeof value.type === 'string') {
      out.push(value);
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

const memberName = (node) => (node?.type === 'MemberExpression' ? (node.computed ? node.property?.value : node.property?.name) : undefined);

/**
 * The event name when `node` is `<anything>.addEventListener('<event>', …)`,
 * ON_CONNECT when it is `<anything>.onConnect.addListener(…)`, ON_MESSAGE when it
 * is `<anything>.runtime.onMessage.addListener(…)`, ON_INSTALLED when it is
 * `<anything>.runtime.onInstalled.addListener(…)`, else undefined.
 */
function listenerEvent(node) {
  if (node.type !== 'CallExpression') return undefined;
  const callee = node.callee;
  const name = memberName(callee);
  if (name === 'addListener' && memberName(callee.object) === 'onConnect') return ON_CONNECT;
  if (name === 'addListener' && memberName(callee.object) === 'onMessage' && memberName(callee.object.object) === 'runtime') return ON_MESSAGE;
  if (name === 'addListener' && memberName(callee.object) === 'onInstalled' && memberName(callee.object.object) === 'runtime') return ON_INSTALLED;
  if (name !== 'addEventListener') return undefined;
  const first = node.arguments?.[0];
  return first?.type === 'Literal' && typeof first.value === 'string' ? first.value : undefined;
}

/**
 * The function the bundle's code runs in: the async top-level function when
 * rollup-plugin-tla made one, else the largest top-level function (a plain
 * iife), else none (code at program level).
 */
function entryFunction(program) {
  const topLevel = [];
  const stack = [program];
  while (stack.length) {
    const node = stack.pop();
    if (isFunction(node)) { topLevel.push(node); continue; }
    stack.push(...children(node));
  }
  const size = (fn) => fn.end - fn.start;
  const largest = (list) => list.reduce((a, b) => (size(b) > size(a) ? b : a), list[0]);
  const asyncFns = topLevel.filter((fn) => fn.async);
  if (asyncFns.length) return largest(asyncFns);
  return topLevel.length ? largest(topLevel) : undefined;
}

/**
 * Late listeners of dependencies, allowed by name. Allowed when `marker`, a string
 * of that library, is inside the same function as the call (never the whole
 * bundle). Keep this list short and say why each entry is acceptable.
 */
export const KNOWN_LATE_LISTENERS = [
  {
    // @trezor/connect-webextension: adds its listener in `connect()`, during a Trezor
    // operation the worker itself started, and removes it in `disconnect()`.
    name: '@trezor/connect-webextension',
    event: ON_CONNECT,
    marker: 'connect-webextension/messageChannel/extensionPort',
  },
  {
    // Bring SDK (bringInitBackground): its own `from: 'bringweb3'` messages. Not ours to
    // move; a Bring message that wakes the worker is still lost (cashback prompts only).
    // The worker gate never holds or answers these (isWorkerRequest).
    name: '@bringweb3/chrome-extension-kit',
    event: ON_MESSAGE,
    marker: '[bg-msg]',
  },
  // Bring SDK >= 1.10 onboarding (a welcome tab on first install, campaign capture).
  // Added only when bringInitBackground gets `onboarding: { on: true }`, which Gero
  // never passes, so neither listener exists at run time.
  {
    name: '@bringweb3/chrome-extension-kit (onboarding, off)',
    event: ON_MESSAGE,
    marker: '[onboarding-bg]',
  },
  {
    name: '@bringweb3/chrome-extension-kit (onboarding, off)',
    event: ON_INSTALLED,
    marker: '[onboarding] First install',
  },
];

const describe = (event) => {
  if (event === ON_CONNECT) return 'chrome.runtime.onConnect.addListener()';
  if (event === ON_MESSAGE) return 'chrome.runtime.onMessage.addListener()';
  if (event === ON_INSTALLED) return 'chrome.runtime.onInstalled.addListener()';
  return `addEventListener('${event}')`;
};

/**
 * Where each listener for FIRST_EVALUATION_LISTENERS is added, and whether that is
 * inside the first evaluation. `problems` is empty when the bundle is safe.
 */
export function analyseWorkerListeners(code, events = FIRST_EVALUATION_LISTENERS) {
  const program = parseAst(code);
  const entry = entryFunction(program);
  const wanted = new Set(events);

  // depth: 0 = program level, 1 = the entry function's own body, 2+ = any other function.
  // A synchronous iife runs in its caller's turn, so its body keeps the caller's depth.
  const calls = [];
  const inline = new Set();
  let firstAwait = Infinity;
  // fn: the innermost enclosing function, to look up KNOWN_LATE_LISTENERS markers.
  const stack = [{ node: program, depth: 0, fn: null }];
  while (stack.length) {
    const { node, depth, fn } = stack.pop();
    let childDepth = depth;
    const childFn = isFunction(node) ? node : fn;
    if (isFunction(node) && !inline.has(node)) childDepth = node === entry ? 1 : Math.max(depth, 1) + 1;
    const invoked = immediatelyInvoked(node);
    if (invoked && invoked !== entry) inline.add(invoked);
    if (childDepth <= 1) {
      if (node.type === 'AwaitExpression' || (node.type === 'ForOfStatement' && node.await)) {
        firstAwait = Math.min(firstAwait, node.start);
      }
    }
    const event = listenerEvent(node);
    if (event && wanted.has(event)) calls.push({ event, start: node.start, depth, fn });
    const kids = children(node);
    for (let i = kids.length - 1; i >= 0; i--) stack.push({ node: kids[i], depth: childDepth, fn: childFn });
  }

  // Only a listener inside a function of its own (depth 2+): at depth 0/1 the enclosing
  // function is the whole bundle, which contains every marker.
  const knownLate = (call) => {
    if (call.depth < 2 || !call.fn) return undefined;
    const body = code.slice(call.fn.start, call.fn.end);
    return KNOWN_LATE_LISTENERS.find((k) => k.event === call.event && body.includes(k.marker));
  };

  const problems = [];
  const allowed = [];
  const early = Object.fromEntries(events.map((e) => [e, 0]));
  for (const call of calls) {
    const known = (call.depth >= 2 || call.start > firstAwait) ? knownLate(call) : undefined;
    if (known) {
      allowed.push({ ...call, fn: undefined, allowedAs: known.name });
    } else if (call.depth >= 2) {
      problems.push(`${describe(call.event)} at offset ${call.start} is inside a function: it is added after the worker's first evaluation, so an event that wakes the worker never reaches it.`);
    } else if (call.start > firstAwait) {
      problems.push(`${describe(call.event)} at offset ${call.start} comes after the first top-level await (offset ${firstAwait}): it is added after the worker's first evaluation.`);
    } else {
      early[call.event] += 1;
    }
  }
  for (const event of events) {
    if (!early[event]) problems.push(`No ${describe(event)} in the worker's first evaluation (see src/chrome/workerEventGate.ts).`);
  }
  return { problems, allowed, firstAwait: Number.isFinite(firstAwait) ? firstAwait : null, calls: calls.map((c) => ({ ...c, fn: undefined })) };
}

/** Vite plugin for the background build: fails a build whose worker adds these listeners late. */
export const workerListenersFirstEvaluation = {
  name: 'gero-worker-listeners-first-evaluation',
  apply: 'build',
  writeBundle(_options, bundle) {
    const chunk = Object.values(bundle).find((file) => file.type === 'chunk' && file.isEntry);
    if (!chunk) return;
    const { problems } = analyseWorkerListeners(chunk.code);
    if (problems.length) this.error(`Worker listener guard failed (scripts/worker-listener-guard.mjs):\n- ${problems.join('\n- ')}`);
  },
};

function isMain() {
  try {
    return fileURLToPath(import.meta.url) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isMain()) {
  const file = process.argv[2] ?? BACKGROUND_BUNDLE;
  const { problems, allowed, firstAwait, calls } = analyseWorkerListeners(readFileSync(file, 'utf8'));
  if (problems.length) {
    console.error(`worker-listener-guard: FAILED for ${file}`);
    for (const p of problems) console.error(`- ${p}`);
    process.exit(1);
  }
  const late = allowed.length ? `; allowed late: ${allowed.map((a) => a.allowedAs).join(', ')}` : '';
  console.log(`worker-listener-guard: OK, ${calls.length - allowed.length} listener(s) added before the first top-level await (offset ${firstAwait ?? 'none'}) in ${file}${late}`);
}
