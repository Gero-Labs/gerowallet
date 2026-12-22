import { describe, expect, it } from 'vitest';
import { avatarKeyOf } from './gero-db';

describe('avatarKeyOf (repair of avatars stored as extension URLs)', () => {
  const url = (file: string) => `chrome-extension://bgpipimickeadkjlklgciifhnalhdjhe/assets/${file}`;

  it('maps each avatar SVG URL a restore stored back to its colour key', () => {
    for (const key of ['green', 'purple', 'pink', 'orange', 'yellow', 'blue', 'grey']) expect(avatarKeyOf(url(`${key}.svg`))).toBe(key);
    expect(avatarKeyOf(url('solana-wallet.svg'))).toBe('solana');
  });

  it('leaves every other icon alone: colour keys, images, other files and other values', () => {
    for (const icon of ['blue', '', 'data:image/png;base64,AAAA', '/9j/4AAQSkZJRg', 'https://example.com/blue.svg',
      url('cardano-blue.svg'), url('blue.png'), 'chrome-extension://not-an-id/assets/blue.svg', undefined, null, 7])
      expect(avatarKeyOf(icon)).toBeNull();
  });
});
