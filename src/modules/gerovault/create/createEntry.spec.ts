import { describe, expect, it } from 'vitest';
import { restartsCreate, setupQuery } from './createEntry';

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
