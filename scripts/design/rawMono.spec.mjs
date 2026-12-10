import { describe, it, expect } from 'vitest';
import { countRawMono } from './rawMono.mjs';

describe('countRawMono', () => {
  it('counts rgba white and black in any spacing', () => {
    expect(countRawMono('a { color: rgba(255,255,255,.5); b: rgba( 0 , 0 , 0 , 0.2 ) }')).toBe(2);
  });
  it('does not count tinted rgba', () => {
    expect(countRawMono('a { color: rgba(255, 200, 255, .5); b: rgba(0, 0, 8, 1) }')).toBe(0);
  });
  it('counts neutral hex in every length, within spread 8', () => {
    expect(countRawMono('#fff #FFFF #000000 #1a1a1a #f5f5f5 #ffffff80 #808080')).toBe(7);
    expect(countRawMono('#ffffff #101010')).toBe(2);
  });
  it('does not count chromatic hex', () => {
    expect(countRawMono('#ff0000 #123 #0c1a3e #ffffffa')).toBe(0);
  });
  it('counts white/black keywords used as colors only', () => {
    expect(countRawMono('a { color: white; border: 1px solid black; }')).toBe(2);
    expect(countRawMono('class="text-black" .white-space { x: whitespace }')).toBe(0);
  });
  it('counts Vuetify props', () => {
    const s = '<v-card theme="dark" color="white" bg-color="black" base-color="white" color="primary" />';
    expect(countRawMono(s)).toBe(4);
  });
  it('exempts lines ending with the theme-invariant marker', () => {
    expect(countRawMono('a { color: white; } /* theme-invariant */')).toBe(0);
    expect(countRawMono('<qr color="black" /> <!-- theme-invariant -->')).toBe(0);
    expect(countRawMono('a { color: #000; } // theme-invariant')).toBe(0);
    expect(countRawMono('a { color: #000; } /* theme-invariant */\nb { color: #000; }')).toBe(1);
  });
  it('does not exempt a marker that is not at the end of the line', () => {
    expect(countRawMono('a { color: #000; } /* theme-invariant */ b { }')).toBe(1);
  });
});
