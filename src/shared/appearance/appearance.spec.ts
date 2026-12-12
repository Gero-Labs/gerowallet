import { describe, expect, it } from 'vitest';
import {
  APPEARANCE_MIRROR_KEY,
  applyTheme,
  currentTheme,
  parseAppearance,
  readAppearanceMirror,
  resolveAppearance,
  writeAppearanceMirror,
} from './appearance';

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k: string) => data.get(k) ?? null,
    key: (i: number) => Array.from(data.keys())[i] ?? null,
    removeItem: (k: string) => void data.delete(k),
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

function throwingStorage(): Storage {
  const fail = (): never => {
    throw new Error('blocked');
  };
  return {
    length: 0,
    clear: fail,
    getItem: fail,
    key: fail,
    removeItem: fail,
    setItem: fail,
  };
}

describe('parseAppearance', () => {
  it('accepts the three modes', () => {
    expect(parseAppearance('light')).toBe('light');
    expect(parseAppearance('system')).toBe('system');
    expect(parseAppearance('dark')).toBe('dark');
  });

  it('falls back to dark for anything else', () => {
    for (const v of ['Light', '', null, 42, '{"x":1}', undefined]) {
      expect(parseAppearance(v)).toBe('dark');
    }
  });
});

describe('resolveAppearance', () => {
  it('follows the system only in system mode', () => {
    expect(resolveAppearance('system', true)).toBe('light');
    expect(resolveAppearance('system', false)).toBe('dark');
    expect(resolveAppearance('light', false)).toBe('light');
    expect(resolveAppearance('dark', true)).toBe('dark');
  });
});

describe('appearance mirror', () => {
  it('reads dark when storage throws or holds garbage', () => {
    expect(readAppearanceMirror(throwingStorage())).toBe('dark');
    expect(readAppearanceMirror(memoryStorage({ [APPEARANCE_MIRROR_KEY]: 'garbage' }))).toBe('dark');
  });

  it('reads a stored mode', () => {
    expect(readAppearanceMirror(memoryStorage({ [APPEARANCE_MIRROR_KEY]: 'light' }))).toBe('light');
  });

  it('round-trips a write', () => {
    const s = memoryStorage();
    writeAppearanceMirror('light', s);
    expect(readAppearanceMirror(s)).toBe('light');
  });

  it('swallows write errors', () => {
    expect(() => writeAppearanceMirror('light', throwingStorage())).not.toThrow();
  });
});

describe('applyTheme / currentTheme', () => {
  it('sets and reads data-theme', () => {
    const el = document.createElement('html');
    applyTheme('light', el);
    expect(el.dataset['theme']).toBe('light');
    expect(currentTheme(el)).toBe('light');
  });

  it('defaults to dark without an attribute', () => {
    expect(currentTheme(document.createElement('html'))).toBe('dark');
  });
});
