/**
 * Build-time patch for the Bring cashback SDK (@bringweb3/chrome-extension-kit).
 *
 * The SDK runs inside our content script on every page and inside our service
 * worker, so its trust decisions are ours. Version 1.11.0 makes three that a web
 * page can abuse:
 *
 *   1. The wallet address goes to whatever element has the id
 *      `bringweb3-iframe-<extension id>` (a page can create one), posted with
 *      targetOrigin "*".
 *   2. The content script acts on window messages tagged `from: 'bringweb3'`
 *      from any Bring origin (or one Bring's server lists), whatever frame sent
 *      them, so a page that frames a genuine Bring page can drive the bridge:
 *      prompt a login, flip the user's popup opt-out, open tabs.
 *   3. The worker opens any URL a message names (OPEN_CASHBACK_PAGE) and
 *      navigates the tab to any redirect URL (ACTIVATE).
 *
 * The patch posts the address only to Bring's own iframe, and only with that
 * iframe's https *.bringweb3.io or *.bring.network origin as targetOrigin. It
 * acts only on window messages from an https *.bringweb3.io or *.bring.network
 * origin: Bring's iframe, or another wallet's Bring popup announcing an
 * activation. OPEN_CASHBACK_PAGE opens only Gero's own cashback page (deep
 * links included) or one of Bring's own https pages, and a redirect must be
 * http(s).
 *
 * The SDK attaches its stored wallet address to every request it makes to
 * Bring's API. While the user has cashback turned off ("Shop & Earn popups"),
 * the stored address reads as absent, so it no longer leaves the device. The
 * worker also stops handing the address over then
 * (src/chrome/bringAddressSharing.ts).
 *
 * Since 1.10 the SDK also checks message origins itself, against Bring's own
 * iframe and an `originAllowlist` its server sends (`/domains`). The patch keeps
 * its fixed checks on top: what Bring's server lists never widens who may drive
 * the bridge, and a genuine Bring page framed elsewhere still cannot activate
 * for us. The SDK's onboarding (a welcome tab on install) runs only when
 * `onboarding` is passed to bringInitBackground / bringInitContentScript, and
 * Gero passes neither.
 *
 * The SDK is minified, so every edit is a pattern over its 1.11.0 output. A
 * pattern that does not match exactly once FAILS THE BUILD: an upgrade cannot
 * silently drop a patch. The invariants pin the opt-out storage format that
 * src/chrome/bringAddressSharing.ts reads, for the same reason. The `vite` dev
 * server pre-bundles dependencies with esbuild, which skips this hook; the
 * extension bundles (content, background) are always Rollup builds.
 */

export const BRING_SDK_MODULE = /[\\/]@bringweb3[\\/]chrome-extension-kit[\\/]dist[\\/]index\.m?js$/;

// Injected verbatim (via toString) at the top of the SDK module. Keep them
// self-contained: they may only reference each other and globals.
export function __geroIsBringOrigin(origin) {
  if (typeof origin !== 'string') return false;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.origin !== origin) return false;
    // Bring is moving from bringweb3.io to bring.network: both are Bring's own.
    const host = url.hostname;
    return host === 'bringweb3.io' || host.endsWith('.bringweb3.io')
      || host === 'bring.network' || host.endsWith('.bring.network');
  } catch {
    return false;
  }
}

export function __geroBringFrameOrigin(frame) {
  if (!frame || typeof frame.src !== 'string') return null;
  try {
    const origin = new URL(frame.src).origin;
    return __geroIsBringOrigin(origin) ? origin : null;
  } catch {
    return null;
  }
}

/**
 * The window message the content-script bridge may act on, or null.
 *
 * Anything from Bring's own iframe, at a Bring origin, passes as is. From any
 * other frame, even a genuine Bring page someone framed, only another wallet's
 * activation passes (the SDK's cross-extension rule: our popup goes quiet on
 * that site), and without its redirect or navigation follow-ups. An activation
 * naming this extension would make the worker treat it as ours: redirect the tab
 * and arm browser-wide follow-ups. Only our own iframe may do that.
 */
export function __geroBringEvent(event, frame) {
  if (!event || !__geroIsBringOrigin(event.origin)) return null;
  if (frame && event.source === frame.contentWindow) return event;
  const data = event.data;
  if (!data || typeof data !== 'object' || data.action !== 'ACTIVATE') return null;
  if (typeof data.extensionId !== 'string' || data.extensionId === chrome.runtime.id) return null;
  return { data: { ...data, redirectUrl: undefined, followups: undefined }, origin: event.origin, source: event.source };
}

/**
 * The page OPEN_CASHBACK_PAGE may open: a deep link into Gero's own cashback page
 * (same extension, same page and query, a route under it), or one of Bring's own
 * https pages. Anything else opens the configured cashback page. The query before
 * the hash is held to the configured one because some pages read it (`?mode=`,
 * `?tabId=`).
 */
export function __geroCashbackPage(url, configured) {
  if (typeof url !== 'string' || !url) return configured;
  try {
    const root = chrome.runtime.getURL('/');
    const page = new URL(url, root);
    if (typeof configured === 'string' && configured) {
      const own = new URL(configured, root);
      const sameRoute = page.hash === own.hash || page.hash.startsWith(`${own.hash}/`) || page.hash.startsWith(`${own.hash}?`);
      // protocol + host, not origin: a chrome-extension: URL's origin can read "null".
      const samePage = page.protocol === own.protocol && page.host === own.host && page.pathname === own.pathname
        && page.search === own.search;
      if (samePage && sameRoute) return page.href;
    }
    if (page.protocol === 'https:' && __geroIsBringOrigin(page.origin)) return page.href;
  } catch {
    // fall back to the configured page
  }
  return configured;
}

export function __geroIsWebUrl(url) {
  if (typeof url !== 'string') return false;
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

const HELPERS = [__geroIsBringOrigin, __geroBringFrameOrigin, __geroBringEvent, __geroCashbackPage, __geroIsWebUrl];

const ID = '([\\w$]+)';

// getTurnOff's read: `let e=await d.get("optOut"),t=_(e);`. Its fourth group is
// the SDK's own "opted out now" predicate (`N` in 1.11.0), reused by a patch below.
const OPT_OUT_READ = new RegExp(`let ${ID}=await ${ID}\\.get\\("optOut"\\),${ID}=${ID}\\(\\1\\);`);

/** Pins the opt-out format src/chrome/bringAddressSharing.ts mirrors. Matched, never changed. */
export const BRING_SDK_INVARIANTS = [
  { name: 'storage key prefix is "bring_"', pattern: new RegExp(`${ID}="bring_"`) },
  { name: 'opt-out is stored as [start, start + duration]', pattern: new RegExp(`\\.set\\("optOut",\\[${ID},\\1\\+${ID}\\]\\)`) },
  { name: 'setTurnOff(true) opts out for MAX_SAFE_INTEGER ms', pattern: /\?Number\.MAX_SAFE_INTEGER:-1/ },
  {
    name: 'a window is a [number, number] pair with start <= end',
    pattern: new RegExp(`${ID}=e=>\\{if\\(!e\\|\\|!Array\\.isArray\\(e\\)\\|\\|e\\.length!==2\\)return!1;let\\[t,n\\]=e;return typeof t=="number"&&typeof n=="number"&&t<=n\\}`),
  },
  {
    name: 'opted out while now is inside the window',
    pattern: new RegExp(`${ID}=\\(e,t\\)=>\\{if\\(!${ID}\\(e\\)\\)return!0;let\\[n,${ID}\\]=e;return t=t\\?\\?Date\\.now\\(\\),t<n\\|\\|t>\\3\\}`),
  },
  { name: 'getTurnOff reads the "optOut" window', pattern: OPT_OUT_READ },
  {
    name: 'an empty WALLET_ADDRESS_UPDATE removes the stored address',
    pattern: new RegExp(`case"WALLET_ADDRESS_UPDATE":\\{let\\{walletAddress:${ID}\\}=${ID};return [^;]{0,200}?\\1\\?${ID}\\.get\\("lastCheckedWalletAddress"\\)[\\s\\S]{0,200}?\\3\\.set\\("walletAddress",\\1\\)[\\s\\S]{0,300}?:\\3\\.remove\\("walletAddress"\\)\\.then`),
  },
];

// The content-script window listener. Its third argument is the module-level
// variable holding the iframe the SDK injected (`Y` in 1.11.0).
const MESSAGE_LISTENER = new RegExp(`window\\.addEventListener\\("message",${ID}=>${ID}\\(\\{event:\\1,iframeEl:${ID},promptLogin:${ID},originAllowlist:${ID},onClose:${ID}\\}\\)\\)`);

// The SDK's storage getter (`ue` in 1.11.0): cache first, then chrome.storage.local.
export const STORAGE_GETTER = new RegExp(`${ID}=async\\(e,t=!0\\)=>\\{if\\(t\\)\\{let n=${ID}\\.get\\(e\\);if\\(n!==null\\)return n\\}return new Promise`);

/**
 * @typedef {{ frameVar: string, optedOut: string }} PatchContext
 * @type {Array<{ name: string, pattern: RegExp, replace: (ctx: PatchContext) => (...m: string[]) => string }>}
 */
export const BRING_SDK_PATCHES = [
  {
    name: 'wallet address goes only to Bring\'s own iframe, at its Bring origin',
    pattern: new RegExp(
      `${ID}\\|\\|\\(\\1=document\\.querySelector\\(\`#\\$\\{${ID}\\}-\\$\\{chrome\\.runtime\\.id\\}\`\\)\\);let ${ID}=await ${ID}\\(\\);\\1\\?\\.contentWindow\\?\\.postMessage\\(\\{action:"WALLET_ADDRESS_UPDATE",walletAddress:\\3\\},"\\*"\\)`,
    ),
    replace: ({ frameVar }) => (_m, el, _idPrefix, address, getAddress) =>
      `${el}=${frameVar};let ${address}=await ${getAddress}();let __geroTo=__geroBringFrameOrigin(${el});__geroTo&&${el}.contentWindow?.postMessage({action:"WALLET_ADDRESS_UPDATE",walletAddress:${address}},__geroTo)`,
  },
  {
    name: 'stored wallet address reads as absent while cashback is turned off',
    pattern: STORAGE_GETTER,
    replace: ({ optedOut }) => (_m, get, cache) =>
      `${get}=async(e,t=!0)=>{if(e==="walletAddress"&&${optedOut}(await ${get}("optOut",t)))return;if(t){let n=${cache}.get(e);if(n!==null)return n}return new Promise`,
  },
  {
    name: 'content-script bridge acts only on messages from Bring\'s iframe (and other wallets\' activations, defused)',
    pattern: MESSAGE_LISTENER,
    replace: () => (_m, ev, handler, frameVar, promptLogin, allowlist, onClose) =>
      `window.addEventListener("message",${ev}=>{let __geroEv=__geroBringEvent(${ev},${frameVar});__geroEv&&${handler}({event:__geroEv,iframeEl:${frameVar},promptLogin:${promptLogin},originAllowlist:${allowlist},onClose:${onClose}})})`,
  },
  {
    name: 'portal listener acts only on Bring-origin messages',
    pattern: new RegExp(`window\\.addEventListener\\("message",${ID}=>\\{if\\(!\\1\\.data\\|\\|\\1\\.data\\.from!=="bringweb3"\\|\\|!\\["PORTAL_ACTIVATE","GET_USER_ID",\\.\\.\\.${ID}\\]\\.includes\\(\\1\\.data\\.action\\)\\)return;`),
    replace: () => (_m, ev, country) =>
      `window.addEventListener("message",${ev}=>{if(!__geroIsBringOrigin(${ev}.origin)||!${ev}.data||${ev}.data.from!=="bringweb3"||!["PORTAL_ACTIVATE","GET_USER_ID",...${country}].includes(${ev}.data.action))return;`,
  },
  {
    name: 'OPEN_CASHBACK_PAGE opens only Gero\'s cashback page or one of Bring\'s own pages',
    pattern: new RegExp(`case"OPEN_CASHBACK_PAGE":let\\{url:${ID}\\}=${ID};return ${ID}\\(\\1\\|\\|${ID}\\)`),
    replace: () => (_m, url, msg, open, configured) =>
      `case"OPEN_CASHBACK_PAGE":let{url:${url}}=${msg};return ${open}(__geroCashbackPage(${url},${configured}))`,
  },
  {
    name: 'activation redirects only to http(s) URLs',
    pattern: new RegExp(`${ID}&&${ID}&&await ${ID}\\(\\2\\)&&chrome\\.tabs\\.update\\(\\1,\\{url:\\2\\}\\)`),
    replace: () => (_m, tab, url, allowed) =>
      `${tab}&&${url}&&__geroIsWebUrl(${url})&&await ${allowed}(${url})&&chrome.tabs.update(${tab},{url:${url}})`,
  },
];

function countMatches(code, pattern) {
  return [...code.matchAll(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`))].length;
}

/** `text` as a literal inside a RegExp: every metacharacter escaped, backslash included. */
function regExpLiteral(text) {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
}

/**
 * Patch one Bring SDK dist file. Throws, naming every failed pattern, unless
 * every invariant and every patch matches exactly once.
 */
export function patchBringSdk(code, id = '@bringweb3/chrome-extension-kit') {
  const problems = [];
  for (const { name, pattern } of [...BRING_SDK_INVARIANTS, ...BRING_SDK_PATCHES]) {
    const n = countMatches(code, pattern);
    if (n !== 1) problems.push(`${name}: expected 1 match, found ${n}`);
  }
  const frameVar = MESSAGE_LISTENER.exec(code)?.[3];
  const optedOut = OPT_OUT_READ.exec(code)?.[4];
  if (frameVar && !new RegExp(`var ${regExpLiteral(frameVar)}=null`).test(code)) {
    problems.push(`iframe variable ${frameVar} is not a module-level "var ${frameVar}=null"`);
  }
  if (problems.length || !frameVar || !optedOut) {
    throw new Error(
      `[bring-sdk-patch] ${id} does not match the reviewed Bring SDK 1.11.0 build. `
      + 'Re-review the SDK and update scripts/bring-sdk-patch.mjs (and src/chrome/bringAddressSharing.ts) before upgrading.\n  '
      + problems.join('\n  '),
    );
  }
  let out = code;
  for (const { pattern, replace } of BRING_SDK_PATCHES) out = out.replace(pattern, replace({ frameVar, optedOut }));
  return `${HELPERS.map(fn => fn.toString()).join('\n')}\n${out}`;
}

/** Vite/Rollup plugin: applies {@link patchBringSdk} to the SDK in every build that bundles it. */
export const bringSdkPatch = {
  name: 'bring-sdk-patch',
  enforce: 'pre',
  transform(code, id) {
    if (id.startsWith('\0') || id.includes('?')) return null;
    if (!BRING_SDK_MODULE.test(id)) return null;
    return { code: patchBringSdk(code, id), map: null };
  },
};
