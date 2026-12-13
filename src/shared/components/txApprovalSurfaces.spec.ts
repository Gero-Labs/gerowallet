import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NodeTypes, parse, type ElementNode, type TemplateChildNode } from '@vue/compiler-dom';

/**
 * Tripwire: both dApp signTx approval surfaces (side panel and popup fallback)
 * render the shared approval summary, and both gate Sign on the network
 * acknowledgement. The popup used to show only the first recipient, net amount
 * and fee, hiding certificates, withdrawals, minting, collateral and votes.
 */
const read = (rel: string) => readFileSync(join(__dirname, '..', '..', rel), 'utf8');

// A template as the compiler parses it, for checks of what an element holds.
const elementsIn = (node: { children: TemplateChildNode[] }): ElementNode[] =>
  node.children.filter((child): child is ElementNode => child.type === NodeTypes.ELEMENT);
const elementsUnder = (node: { children: TemplateChildNode[] }): ElementNode[] =>
  elementsIn(node).flatMap((child) => [child, ...elementsUnder(child)]);
const classOf = (node: ElementNode): string => {
  const attr = node.props.find((prop) => prop.type === NodeTypes.ATTRIBUTE && prop.name === 'class');
  return attr?.type === NodeTypes.ATTRIBUTE ? attr.value?.content ?? '' : '';
};
/** The expression of a directive on the element: 'if' for v-if, 'on' for an event handler. */
const directive = (node: ElementNode, name: string): string | undefined => {
  const found = node.props.find((prop) => prop.type === NodeTypes.DIRECTIVE && prop.name === name);
  return found?.type === NodeTypes.DIRECTIVE && found.exp?.type === NodeTypes.SIMPLE_EXPRESSION ? found.exp.content : undefined;
};

describe('signTx approval surfaces share one summary', () => {
  for (const file of ['sidepanel/components/DAppOverlay.vue', 'popup/modules/views/SignTx.vue']) {
    it(`${file} builds the shared summary and renders every effect`, () => {
      const src = read(file);
      expect(src).toContain('buildTxApprovalSummary(');
      expect(src).toContain('<TxApprovalIntents');
      expect(src).toContain('<TransactionDetailsCard');
    });
  }

  // A dApp transaction that spends the user's own Gero listing or creates one is signable once
  // approved, so both surfaces must give the summary the wallet's stored listings and the network's
  // listing scripts (their only protection is the preview), and never behind the UI feature flag:
  // the signing guard applies whatever the flag says, so the preview must too.
  for (const file of ['sidepanel/components/DAppOverlay.vue', 'popup/modules/views/SignTx.vue']) {
    it(`${file} gives the summary the wallet's own listings and the listing scripts, whatever the flag says`, () => {
      const src = read(file);
      const at = src.indexOf('approvalMarketContext(');
      expect(at).toBeGreaterThan(-1);
      const call = src.slice(at, at + 400);
      expect(call).toContain('listedListings');
      expect(call).toContain('networks.resolveNftMarketDeployments(');
      expect(call).not.toContain('isNftMarketEnabled');
      expect(src).toMatch(/market: approvalMarketContext\(/);
    });
  }

  // A listing a dApp creates that pays someone else (owner or seller not the wallet, terms unreadable,
  // royalties or share off), or a spent listing whose NFT does not come back, blocks Sign on both
  // surfaces until the user acknowledges it, and the acknowledgement starts over for each request.
  for (const [file, gate] of [
    ['sidepanel/components/DAppOverlay.vue', /approvalSummary\.value\?\.requiresMarketAck && !marketAck\.value/],
    ['popup/modules/views/SignTx.vue', /approvalSummary\.value\.requiresMarketAck && !marketAck\.value/],
  ] as const) {
    it(`${file} gates Sign on the market acknowledgement`, () => {
      const src = read(file);
      expect(src).toMatch(gate);
      expect(src).toContain('v-model:market-ack="marketAck"');
      expect(src).toContain('const marketAck = ref(false)');
    });
  }

  // The flow diagram is display only: it comes after every warning and acknowledgement, counts the
  // same proven UTxOs as the summary, and nothing that gates Sign reads it.
  for (const [file, lastWarning] of [
    ['sidepanel/components/DAppOverlay.vue', 'ttlDisplay.expired'],
    ['popup/modules/views/SignTx.vue', '<TxApprovalIntents'],
  ] as const) {
    it(`${file} draws the flow diagram after its warnings, from the proven UTxOs, outside the Sign gate`, () => {
      const src = read(file);
      const template = src.slice(0, src.indexOf('<script'));
      const at = template.indexOf('<TxApprovalFlow');
      expect(at).toBeGreaterThan(-1);
      expect(template.indexOf('<TxApprovalIntents')).toBeLessThan(at);
      expect(template.indexOf('signTx.decodeFailedTitle')).toBeLessThan(at);
      expect(template.indexOf(lastWarning)).toBeLessThan(at);
      expect(template.slice(at, template.indexOf('/>', at))).toContain(':own-utxos="provenOwnUtxos"');
      const gate = src.slice(src.indexOf(file.includes('popup') ? 'const signBlocked' : 'const signTxBlocked'));
      expect(gate.slice(0, gate.indexOf(');'))).not.toMatch(/flow/i);
    });
  }

  // Layout of the popup: everything between the header and the password is ONE scroll area, and no
  // part of it may shrink. Its cards are flex items with hidden overflow, so a shrinking one is cut
  // (recipient, fee and total gone, nothing to scroll) as soon as the parts no longer fit, which the
  // flow diagram made the normal case. happy-dom lays nothing out, so this cannot measure the
  // result: it holds the rule and the order in place, and the screen is checked in a real browser.
  it('the popup scrolls its summary as one area, never shrinks a part of it, and keeps the controls outside it', () => {
    const src = read('popup/modules/views/SignTx.vue');
    const template = src.slice(0, src.indexOf('<script'));
    const body = template.match(/<v-card-text[^>]*? class="([^"]*)" style="([^"]*)"[^>]*>/);
    expect(body?.[1].split(' ')).toContain('sign-tx-body');
    expect(body?.[2]).toContain('overflow-y: auto');
    // It takes keyboard focus itself: it has focusable children, so the browser does not make it focusable.
    expect(body?.[0]).toContain('tabindex="0"');
    // `none`, not only no shrinking: an alert's own `flex: 1 1` leaves the decode-failed warning the leftover space.
    expect(src.slice(src.lastIndexOf('<style'))).toMatch(/\.sign-tx-body > :deep\(\*\) \{\s*flex: none;\s*\}/);

    const start = template.indexOf(body?.[0] ?? '<v-card-text');
    const end = template.indexOf('</v-card-text>');
    const at = (part: string) => template.indexOf(part);
    for (const part of ['<DappAddress', '<TransactionDetailsCard', '<TransactionCard', '<TransactionRisk', '<TxApprovalIntents', '<TxApprovalFlow']) {
      expect(at(part), part).toBeGreaterThan(start);
      expect(at(part), part).toBeLessThan(end);
    }
    // The effects, the warnings and their acknowledgements come straight after the details (as in the
    // side panel), before the cards and the gauge, which no longer shrink and would push them out of view.
    for (const warning of ['<TxApprovalIntents', 'signTx.decodeFailedTitle']) {
      expect(at(warning), warning).toBeGreaterThan(at('<TransactionDetailsCard'));
      expect(at(warning), warning).toBeLessThan(at('<TransactionCard'));
    }
    // Cardano Shield's verdict is on the first screen: in the details card's header, as in the side
    // panel. The gauge comes after the warnings and the cards, so it starts out of view.
    const detailsCard = template.slice(at('<TransactionDetailsCard'), template.indexOf('/>', at('<TransactionDetailsCard')));
    expect(detailsCard).toMatch(/:risk-badge="txRiskBadge"/);
    expect(detailsCard).toMatch(/:risk-loading="/);
    expect(at('<TransactionDetailsCard')).toBeLessThan(at('<TransactionRisk'));
    for (const warning of ['<TxApprovalIntents', 'signTx.decodeFailedTitle']) {
      expect(at(warning), warning).toBeLessThan(at('<TransactionRisk'));
    }
    // The diagram is the last part of the summary, so it can never stand in front of the rest of it.
    // The last occurrence of each part: there are two TransactionCards.
    for (const part of ['<DappAddress', '<TransactionDetailsCard', '<TransactionCard', '<TransactionRisk']) {
      expect(template.lastIndexOf(part), part).toBeLessThan(at('<TxApprovalFlow'));
    }
    // After it only the cue, which sticks to the bottom of the scroll area: it has to be the last
    // child for that, and inside the area it never moves the controls below.
    // Read from the template as the compiler parses it: a comment is a node of its own there, so
    // none has to be cut out of the source text first.
    const scrollArea = elementsUnder(parse(template)).find((node) => node.tag === 'v-card-text' && classOf(node).split(' ').includes('sign-tx-body'));
    const parts = elementsIn(scrollArea!);
    const cue = parts[parts.length - 1];
    expect(parts[parts.length - 2]?.tag).toBe('TxApprovalFlow');
    expect(cue.tag).toBe('div');
    expect(classOf(cue)).toBe('sign-tx-cue');
    expect(elementsUnder(cue).map((node) => node.tag).filter((tag) => /^(?:Transaction|TxApproval|DappAddress|v-alert|v-checkbox)/.test(tag))).toEqual([]);
    expect(src.slice(src.lastIndexOf('<style'))).toMatch(/\.sign-tx-cue \{[^}]*position: sticky;[^}]*bottom: 0;/);
    // While Sign is held the cue brings the unticked box into view: the only way a hardware or
    // PassKey wallet, or a click on the disabled button, learns why.
    const held = elementsIn(cue).find((node) => directive(node, 'if') === 'signBlocked');
    expect(held && directive(held, 'on')).toBe('showPendingAcknowledgement()');
    // The password, the device notes and Decline / Sign are below the scroll area, so they never move.
    for (const control of ['<v-card-actions', '<PassKeyPasswordField', '<PassKeyAuthButton', '@click="decline"', '@click="sign"']) {
      expect(at(control), control).toBeGreaterThan(end);
    }
  });

  it('the side panel forgets the market acknowledgement with every other per-request one', () => {
    const src = read('sidepanel/components/DAppOverlay.vue');
    expect(src).toMatch(/foreignValueAck\.value = false;\s*marketAck\.value = false;/);
  });

  // The Sign button is disabled while any gate holds, but Enter in the password field and the PassKey,
  // Ledger, Trezor and Keystone entry points are not the button: each tx signer checks the same gate
  // itself, before it awaits anything.
  // signNormal and signPrf also sign a CIP-103 batch, so they check the gate of the request on
  // screen (currentSignBlocked: the batch's or the single transaction's). Hardware signers sign a
  // single transaction only and refuse anything else first.
  it('every side-panel tx signer checks signTxBlocked before anything is awaited', () => {
    const src = read('sidepanel/components/DAppOverlay.vue');
    const head = (name: string) => {
      const at = src.indexOf(`async function ${name}() {`);
      expect(at, name).toBeGreaterThan(-1);
      return src.slice(at, src.indexOf('await ', at));
    };
    for (const name of ['signNormal', 'signPrf']) {
      expect(head(name), name).toMatch(/if \(currentSignBlocked\.value\) return;\s*return approval\.run/);
    }
    expect(src).toMatch(/const currentSignBlocked = computed\(\(\) =>\s*currentRequest\.value\?\.method === 'signTxs' \? signTxsBlocked\.value : signTxBlocked\.value\);/);
    for (const name of ['signLedger', 'signTrezor', 'signKeystone']) {
      expect(head(name), name).toMatch(/if \(signTxBlocked\.value \|\| currentRequest\.value\?\.method !== 'signTx'\) return;\s*return approval\.run/);
    }
  });

  it('the popup holds Sign for a transaction it sent but could not summarise, until acknowledged', () => {
    const src = read('popup/modules/views/SignTx.vue');
    expect(src).toMatch(/txDecodeFailed = computed\(\(\) => !!request\.value\?\.data\?\.tx && !approvalSummary\.value\)/);
    expect(src).toMatch(/txDecodeFailed\.value && !decodeFailedAck\.value/);
  });

  it('the approval context takes its market part as required (no empty default that fails open)', () => {
    const src = read('shared/utils/txApprovalSummary.ts');
    expect(src).toMatch(/extras: \{[^}]*market: ApprovalMarketContext \}\s*,?\s*\): ApprovalContext/);
    expect(src).not.toMatch(/market\?: ApprovalMarketContext/);
    expect(src).not.toMatch(/extras\.market\?\./);
  });

  it('the popup blocks Sign (button, PassKey and Enter) until a network mismatch is acknowledged', () => {
    const src = read('popup/modules/views/SignTx.vue');
    const start = src.indexOf('const sign = () => approval.run(async () => {');
    expect(start).toBeGreaterThan(-1);
    const sign = src.slice(start);
    // Blocked: nothing is signed, and the acknowledgement still missing is brought into view (it may
    // be scrolled out of sight, and Enter would otherwise do nothing with no reason shown).
    const gate = sign.search(/if \(signBlocked\.value\) \{\s*showPendingAcknowledgement\(\);\s*return;\s*\}/);
    expect(gate).toBeGreaterThan(-1);
    expect(sign.indexOf('approval.run(')).toBeGreaterThan(-1);
    // The gate must still run before any awaited authorization/signing work,
    // even when single-flight protection wraps the handler.
    expect(gate).toBeLessThan(sign.indexOf('await '));
    expect((src.match(/signBlocked/g) ?? []).length).toBeGreaterThanOrEqual(4);
  });

  it('the side panel gates Sign on the same summary-driven mismatch flag', () => {
    const src = read('sidepanel/components/DAppOverlay.vue');
    expect(src).toMatch(/s\.bodyNetworkMismatch \|\| s\.outputNetworkMismatch/);
  });

  // A deposit refunded to someone else, or the wallet's collateral returned to a
  // foreign address, blocks Sign on both surfaces until acknowledged, and both
  // give the summary the wallet's UTxOs so "You pay" counts the wallet's inputs.
  for (const [file, gate] of [
    ['sidepanel/components/DAppOverlay.vue', /approvalSummary\.value\?\.requiresForeignValueAck && !foreignValueAck\.value/],
    ['popup/modules/views/SignTx.vue', /approvalSummary\.value\.requiresForeignValueAck && !foreignValueAck\.value/],
  ] as const) {
    it(`${file} gates Sign on the foreign-value acknowledgement and passes its UTxOs`, () => {
      const src = read(file);
      expect(src).toMatch(gate);
      expect(src).toContain('v-model:foreign-value-ack="foreignValueAck"');
      expect(src).toMatch(/return \[\.\.\.utxos\.value, \.\.\.\(collateral \? \[collateral\] : \[\]\)\]/);
    });

    // The UTxO list comes from gero-sync: what the summary counts is checked against
    // the transactions that created those UTxOs, and a misstated input holds Sign.
    it(`${file} counts proven UTxOs and gates Sign on a misstated input`, () => {
      const src = read(file);
      expect(src).toContain('useProvenApprovalUtxos(');
      expect(src).toContain('ownUtxos: provenOwnUtxos.value');
      expect(src).toMatch(/inputsMisreported\.value && !inputsMisreportedAck\.value/);
      expect(src).toContain('v-model:inputs-misreported-ack="inputsMisreportedAck"');
      expect(src).toContain(':inputs-misreported="inputsMisreported"');
    });
  }
});
