import { beforeEach } from 'vitest';
import { config } from '@vue/test-utils';
import { useDefaultMidnightChainsForTests } from './helpers/midnightChains';

// VTU1 rendered the default slot of explicitly stubbed components. Preserve
// that observable content while migrating each test to VTU2's global options.
// This does not stub production stores, messages, forms, validation or signing.
config.global.renderStubDefaultSlot = true;

// happy-dom does not provide layout observers used by real Vuetify components.
// Browser suites remain responsible for measured layout and observer behavior.
if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// The browser API is nullable; happy-dom omits the global entirely. Menu layout
// is covered in the browser, while unit tests still exercise the real controls.
if (!('visualViewport' in globalThis)) {
  Object.defineProperty(globalThis, 'visualViewport', { value: null, configurable: true });
}

// Which ledger a Midnight chain runs is read from the chain (midnightChainLedger.ts)
// and fails closed until read. Specs start from a known answer instead of a fetch.
beforeEach(() => { useDefaultMidnightChainsForTests(); });

// happy-dom says a test tool drives it (`navigator.webdriver`), and the usage counters then mark every
// event as a test run's (usageSwitch.ts `usageTraffic`). Unit tests model a person's browser, so a spec
// pins the event a person sends; a spec about test runs sets the flag itself. Nothing is sent from here
// either way: this is not a production build.
beforeEach(() => {
  if (typeof navigator !== 'undefined') Object.defineProperty(navigator, 'webdriver', { configurable: true, get: () => false });
});
