import { describe, expect, it } from 'vitest';
import { restartsCreate, setupQuery, successorQuery } from './createEntry';

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);

describe('restartsCreate', () => {
  const draft = { setupId: undefined, saved: false, walletId: 1 };

  it('keeps a draft nobody was invited to when "Create vault" is pressed again', () => {
    expect(restartsCreate(draft, { setupId: undefined, walletId: 1 })).toBe(false);
  });

  it('starts fresh after the vault was saved, whatever the entry', () => {
    expect(restartsCreate({ ...draft, saved: true }, { setupId: undefined, walletId: 1 })).toBe(true);
    expect(restartsCreate({ setupId: A, saved: true, walletId: 1 }, { setupId: A, walletId: 1 })).toBe(true);
  });

  it('starts fresh on "Create vault" once the setup was handed off to Vaults', () => {
    expect(restartsCreate({ ...draft, setupId: A }, { setupId: undefined, walletId: 1 })).toBe(true);
  });

  it('keeps the page for "Continue setup" of the setup it shows, and rebuilds it for another', () => {
    expect(restartsCreate({ ...draft, setupId: A }, { setupId: A, walletId: 1 })).toBe(false);
    expect(restartsCreate({ ...draft, setupId: A }, { setupId: B, walletId: 1 })).toBe(true);
    expect(restartsCreate(draft, { setupId: A, walletId: 1 })).toBe(true);
  });

  it('starts fresh under another wallet', () => {
    expect(restartsCreate(draft, { setupId: undefined, walletId: 2 })).toBe(true);
  });

  it('never shows a draft with another change of owners’ terms (GV-110)', () => {
    const one = `${'c'.repeat(64)}||krk.0.2`;
    expect(restartsCreate(draft, { setupId: undefined, walletId: 1, successor: one })).toBe(true);
    expect(restartsCreate({ ...draft, successor: one }, { setupId: undefined, walletId: 1, successor: one })).toBe(false);
    expect(restartsCreate({ ...draft, successor: one }, { setupId: undefined, walletId: 1 })).toBe(true);
    expect(restartsCreate({ ...draft, successor: one }, { setupId: undefined, walletId: 1, successor: `${'c'.repeat(64)}||kkk.1.2` })).toBe(true);
  });
});

describe('successorQuery', () => {
  const vault = 'c'.repeat(64);
  it('keys a change of owners by its vault, the wallet holding it and the change', () => {
    expect(successorQuery({ successor: vault, change: 'krk.0.2' })).toBe(`${vault}||krk.0.2`);
    expect(successorQuery({ successor: vault, change: 'rkk.0.2', from: '12' })).toBe(`${vault}|12|rkk.0.2`);
  });
  it('is nothing for a malformed vault id or wallet id, or no change', () => {
    expect(successorQuery({})).toBeUndefined();
    expect(successorQuery({ successor: vault })).toBeUndefined();
    expect(successorQuery({ successor: 'C'.repeat(64), change: 'krk.0.2' })).toBeUndefined();
    expect(successorQuery({ successor: vault, change: 'krk.0.2', from: '0' })).toBeUndefined();
    expect(successorQuery({ successor: vault, change: 'krk.0.2', from: 'x' })).toBeUndefined();
  });
});

describe('setupQuery', () => {
  it('accepts only a 32-hex setup id', () => {
    expect(setupQuery(A)).toBe(A);
    expect(setupQuery('A'.repeat(32))).toBeUndefined();
    expect(setupQuery('a'.repeat(31))).toBeUndefined();
    expect(setupQuery([A])).toBeUndefined();
    expect(setupQuery(undefined)).toBeUndefined();
  });
});
