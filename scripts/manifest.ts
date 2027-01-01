import fs from 'fs-extra'
import { isDev, log, r } from './utils';
import type PkgType from '../package.json';
import type { Manifest } from 'webextension-polyfill';
import dotenv from 'dotenv';
import { ownershipBuildEnv } from './ownership-build.mjs';
import { DEFAULT_LOCALE, writeLocales } from './store-listing.mjs';
import path from 'node:path'

dotenv.config({
  path: path.resolve(process.cwd(), `.env.${process.env['NODE_ENV']}`)
})

const ownership = ownershipBuildEnv(process.env);

interface ManifestWithOAuth2 extends Manifest.WebExtensionManifest {
  oauth2?: {
    client_id: string;
    scopes: string[];
  };
  key?: string;
  side_panel?: {
    default_path: string;
  };
  declarative_net_request?: {
    rule_resources: { id: string; enabled: boolean; path: string }[];
  };
}

//@ts-ignore
const key = process.env.MANIFEST_KEY;
//@ts-ignore
const client_id = process.env.GOOGLE_CLIENT_ID;
//@ts-ignore
const isBeta: boolean = process.env.VITE_IS_BETA === 'true';

// ── Content Security Policy (organized by category) ──────────────────────────

function buildCSP(dev: boolean): string {
  const connectSrc = [
    // Gero backend
    ...(dev
      ? ['https://dev.gerowallet.io']
      : ['https://*.gerowallet.io', 'wss://api.gerowallet.io']),
    'wss://market.gerowallet.io',
    // Bitcoin APIs
    'https://blockstream.info',
    'https://mempool.space',
    'https://api.hiro.so',
    // Kraken (price feed)
    'wss://ws.kraken.com',
    'https://api.kraken.com',
    // Koios (SPO pool data)
    'https://api.koios.rest',
    'https://preprod.koios.rest',
    'https://preview.koios.rest',
    // Third-party APIs
    'https://api.coingecko.com',
    'https://analytics-snekfun.splash.trade',
    'https://www.googleapis.com',
    'https://api.handle.me/',
    // Bring cashback: bringweb3.io is moving to bring.network; both are allowed
    // until the old domain is retired.
    'https://media.bringweb3.io/',
    'https://api.bringweb3.io/',
    'https://media.bring.network/',
    'https://api.bring.network/',
    'https://api.cardanoshield.com/api/',
    // Strike Finance (perpetuals)
    'https://api.strikefinance.org',
    'https://api-v2.strikefinance.org',
    'wss://*.strikefinance.org',
    'https://*.gerowallet.io',
    'wss://*.gerowallet.io',
    // Live support chat (self-hosted Chatwoot): public Client API over https and
    // the ActionCable realtime stream over wss. Listed explicitly — the wildcards
    // above already cover the default host, but VITE_SUPPORT_CHAT_URL is
    // overridable per environment and the intent should be visible here.
    'https://support.gerowallet.io',
    'wss://support.gerowallet.io',
    // Midnight mainnet/preprod/preview: the SDK's UnshieldedWallet/DustWallet/
    // ShieldedWallet sync goes through gero-sync's indexer relay
    // (sync.gerowallet.io, covered by *.gerowallet.io above). Gero's indexer
    // and node are private, and the extension no longer talks to the
    // Foundation (*.midnight.network) or Blockfrost Midnight endpoints. The
    // retired Stagenet's direct hosts (shielded.tools) are gone with it.
    // Arkhia zkPaaS (hosted Midnight proof server) — extension-page health
    // checks + BG proving fetches. Wildcard covers the starter tier plus any
    // other plan subdomain a user's project lands on; .network is Arkhia's
    // staging domain (both appear in the zkPaaS guide's endpoint listings).
    'https://*.arkhia.io',
    'https://*.arkhia.network',
    // Gero Copilot agent (direct-to-Fluxpoint dev fallback)
    'https://api-v3.fluxpointstudios.com',
    // WalletConnect v2 / Reown WalletKit — relay (wss, REQUIRED for pairing),
    // plus telemetry (pulse), verify, and registry APIs. Wildcards cover the
    // .org and .com domains the SDK reaches across versions.
    'https://*.walletconnect.org',
    'wss://*.walletconnect.org',
    'https://*.walletconnect.com',
    'wss://*.walletconnect.com',
    'https://*.reown.com',
    // CIP-45 peerjs signaling (CF primary + public-cloud fallback).
    'https://peerjs.dev.ecosyseng.cf-deployments.org',
    'wss://peerjs.dev.ecosyseng.cf-deployments.org',
    'https://0.peerjs.com',
    'wss://0.peerjs.com',
    // Dev-only
    ...(dev
      ? [
          'https://guardarian.com/',
          'http://localhost:*',
          'http://127.0.0.1:18081', // Isolated Musashi watch backend
          'ws://localhost:*',
          'ws://127.0.0.1:*',
          'ws://*.gerowallet.io',
          'https://fastly.jsdelivr.net/npm/@sec-ant/zxing-wasm@2.1.5/dist/reader/zxing_reader.wasm',
        ]
      // Local Midnight proof servers, by the ledger the chain runs: ledger 9
      // (mainnet, preprod, Preview) on 6301, ledger 8 on 6300. Loopback only; the wallet refuses a
      // "local" prover anywhere else (PRIV-01).
      // ws://127.0.0.1 also carries the AI assistant connector: the worker dials the local Gero
      // bridge at a pairing's port (src/chrome/agentBridge/link.ts).
      : ['ws://127.0.0.1:*', 'http://localhost:6300', 'http://127.0.0.1:6300', 'http://localhost:6301', 'http://127.0.0.1:6301']),
    // SPO Node Monitor (Cloudflare Tunnel)
    'https://*.trycloudflare.com',
    // Submit API (Settings → Advanced): a user can send Cardano transactions to an
    // arbitrary submit endpoint, including a plain-http node on their LAN. CSP is
    // static (fixed at install) and also governs the MV3 service worker, so only
    // scheme sources can cover a user-chosen host. src/chrome/submitRouter.ts
    // sends only to the saved, validated endpoint. Bitcoin Payjoin (BIP-78/77,
    // src/chains/bitcoin/payjoin/) reaches the https endpoint a payment link names,
    // read by parsePayjoinEndpoint (https, public host only), and the OHTTP relays
    // in payjoinConfig.ts. connect-src is not remote code (remote-code-guard is
    // unaffected).
    'https:',
    'http:',
  ];

  const scriptSrc = dev
    ? ["'self'", "'wasm-unsafe-eval'", 'http://localhost:*']
    : ["'self'", "'wasm-unsafe-eval'"];

  // Fonts are self-hosted (@fontsource, bundled by vite), so production needs
  // nothing but 'self'. Dev keeps localhost because the vite dev server serves
  // the woff2 files from its own origin.
  const fontSrc = dev
    ? ["'self'", 'http://localhost:*']
    : ["'self'"];

  const styleSrc = ['*', "'unsafe-inline'", "'self'", 'blob:'];

  const imgSrc = [
    "'self'",
    ...(dev ? ['http:'] : []),
    'https:',
    'data:',
    // Live support chat (self-hosted Chatwoot): inline attachment images load from
    // the support origin and its ActiveStorage-backed object storage. Listed
    // explicitly — 'https:' above already covers both — so the intent is visible
    // here, matching the connect-src entry for the same feature.
    'https://support.gerowallet.io',
    'https://storage.googleapis.com',
  ];

  const frameSrc = [
    ...(dev ? ['http://localhost:*'] : ['https://api.gerowallet.io/', 'https://guardarian.com/']),
    'https://*.moonpay.com/',
    // Gero Card registration (Zione) and the Zoho form it submits to inside the frame.
    'https://zione.com/',
    'https://forms.zohopublic.eu/',
    'https://*.bringweb3.io/',
    'https://*.bring.network/',
  ];

  const mediaSrc = [
    ...(dev ? ['https://*.gerowallet.io', 'http://localhost:*'] : ['https://*.gerowallet.io']),
    'data:',
  ];

  return [
    `default-src 'self'`,
    `script-src ${scriptSrc.join(' ')}`,
    `font-src ${fontSrc.join(' ')}`,
    `connect-src ${connectSrc.join(' ')}`,
    `style-src ${styleSrc.join(' ')}`,
    `img-src ${imgSrc.join(' ')}`,
    `frame-src ${frameSrc.join(' ')}`,
    `media-src ${mediaSrc.join(' ')}`,
    `object-src 'self'`,
    // No extension page submits a native form or needs a <base>: anything
    // injected into a page must not be able to post a form off-extension or
    // re-point relative URLs.
    `form-action 'none'`,
    `base-uri 'none'`,
  ].join('; ');
}

function getManifest(pkg: typeof PkgType) {
  // update this file to update this manifest.json
  // can also be conditional based on your need
  const manifest: ManifestWithOAuth2 = {
    manifest_version: 3,
    // Isolation affects every extension page. Opt in only for builds that
    // have been tested with cross-origin embeds and sign-in popups.
    ...(ownership.VITE_OWNERSHIP_ENABLED === 'true' && ownership.VITE_OWNERSHIP_PARALLEL === '1' ? {
      cross_origin_embedder_policy: { value: 'require-corp' as const },
      cross_origin_opener_policy: { value: 'same-origin' as const },
    } : {}),
    // Name and summary come from _locales (scripts/store-listing.mjs), so the
    // store listing can be translated.
    name: isBeta ? '__MSG_extNameBeta__' : '__MSG_extName__',
    version: pkg.version,
    description: '__MSG_extDescription__',
    default_locale: DEFAULT_LOCALE,
    // Include key only when set — Chrome rejects an empty key.
    ...(key ? { key } : {}),
    // options_ui: {
    //   page: './dist/options/index.html',
    //   open_in_tab: true,
    // },
    icons: {
      16: 'public/logo16.png',
      48: 'public/logo48.png',
      128: 'public/logo128.png',
    },
    action: {
      default_icon: {
        16: "public/logo16.png",
        48: "public/logo48.png",
        128: "public/logo128.png"
      },
      default_title: isBeta ? '__MSG_extNameBeta__' : '__MSG_extName__'
    },
    // Omit oauth2 unless GOOGLE_CLIENT_ID is set — Chrome rejects an empty client_id.
    ...(client_id
      ? {
        oauth2: {
          client_id,
          scopes: [
            "openid",
            "profile",
            "email"
          ]
        }
      }
      : {}),
    background: {
      service_worker: './background/index.js',
      // Note: We build with format: 'iife', not ES modules, so don't use type: 'module'
      // This was causing "Failed to resolve module specifier" errors
    },
    permissions: [
      'tabs',
      'activeTab',
      'clipboardRead',
      'storage',
      'favicon',
      'alarms',
      'cookies',
      'unlimitedStorage',
      'webNavigation',
      // Required by @bringweb3/chrome-extension-kit >=1.8.0: bringInitBackground()
      // throws unless storage/tabs/webNavigation/webRequest are all granted. The SDK
      // uses webRequest.onBeforeRedirect (observational only) to follow affiliate
      // redirect chains. Without it cashback silently fails to initialize.
      'webRequest',
      'notifications',
      'identity',
      'sidePanel',
      'declarativeNetRequest',
      // The on-device Midnight prover runs in a Worker inside an offscreen
      // document (src/chains/midnight/midnightDeviceProver.ts).
      'offscreen',
      // Whether the owner is at the computer (chrome.idle.queryState), for the AI assistant
      // connector's setting "Ask me on": Auto asks on the phone when the computer is idle or
      // locked (src/chrome/agentBridge/service.ts). Chrome's permission list gives `idle` no
      // install warning (checked 2026-12-24), so an update that adds it does not disable the
      // extension. Check the list again before adding any other permission here.
      'idle',
    ],
    // Only the separate Midnight proof server can request native messaging.
    optional_permissions: ['nativeMessaging'],
    // The MoonPay frame-header rule is a SESSION rule scoped to frames this
    // extension initiates (src/chrome/moonpayFrameRule.ts), not a static ruleset:
    // a static rule can't name the runtime extension id, and without that
    // condition it stripped MoonPay's anti-framing headers for every site.
    host_permissions: ['*://*/*'],
    web_accessible_resources: [
      {
        resources: ["public/logo.png", "public/logo128.png", "content/inject.js", "public/2.6.0.png"],
        matches: ["<all_urls>"]
      }
    ],
    content_scripts: [
      {
        matches: [
          '<all_urls>',
        ],
        // Don't inject the wallet-standard/dApp provider into Trezor's own Suite:
        // Trezor Connect 10 drives a suite.trezor.io connect-popup tab, and
        // injecting window.cardano there disrupts its handshake.
        exclude_matches: [
          'https://suite.trezor.io/*',
        ],
        js: [ 'content/content.js' ],
        run_at: "document_start",
        all_frames: true
      },
    ],
    side_panel: {
      default_path: 'sidepanel/index.html',
    },
    // Trezor Connect 10 (src/shared/utils/trezor.ts): when Suite desktop is not
    // running, Connect opens Suite Web and Suite Web answers through
    // runtime.sendMessage. Only that origin; declaring the key also stops other
    // extensions from messaging this one, and nothing here relies on that.
    // (Suite desktop is reached over ws://127.0.0.1, already in connect-src.)
    externally_connectable: {
      matches: ['https://suite.trezor.io/*'],
    },
    content_security_policy: {
      extension_pages: buildCSP(isDev),
    },
  }

  if (!isDev && process.env['MANIFEST_KEY']) {
    manifest['key'] = process.env['MANIFEST_KEY']
  }

  if (isBeta) {
    manifest.permissions = manifest.permissions!.filter((p) => p !== 'notifications')
  }

  // FIXME: not work in MV3
  if (isDev && false) {
    // for content script, as browsers will cache them for each reload,
    // we use a background script to always inject the latest version
    // see src/background/contentScriptHMR.ts
    delete manifest.content_scripts
    manifest.permissions?.push('webNavigation')
  }

  return manifest
}

export async function writeManifest() {
  await fs.writeJSON(r('extension/manifest.json'), getManifest(await fs.readJSON(r('package.json')) as typeof PkgType), { spaces: 2 })
  await writeLocales(r('extension'))
  log('PRE', 'write manifest.json and _locales')
}

writeManifest()
