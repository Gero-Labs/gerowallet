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
  it('counts rgb/rgba with commas or spaces and slash alpha', () => {
    expect(countRawMono('a: rgb(255,255,255); b: rgb(0 0 0); c: rgb(255 255 255 / .5); d: rgba(0 0 0 / 20%)')).toBe(4);
    expect(countRawMono('a: rgb(255, 0, 255); b: rgb(1 2 3)')).toBe(0);
  });
  it('counts hsl/hsla with zero saturation at 0% or 100% lightness', () => {
    expect(countRawMono('a: hsl(0 0% 100%); b: hsla(0, 0%, 0%, .5); c: hsl(200deg 0% 100%)')).toBe(3);
    expect(countRawMono('a: hsl(0 50% 100%); b: hsl(0 0% 50%)')).toBe(0);
  });
  it('accepts single quotes and text-color / icon-color / fill / stroke attributes', () => {
    const s = "<v-icon color='white' /> <v-chip text-color=\"black\" icon-color='white' /> <path fill=\"white\" stroke='black' />";
    expect(countRawMono(s)).toBe(5);
  });
  it('counts bound props only with a quoted literal', () => {
    expect(countRawMono(`<v-icon :color="'white'" :bg-color='"black"' />`)).toBe(2);
    expect(countRawMono('<v-icon :color="white" :fill="black" />')).toBe(0);
  });
  it('counts fill/stroke CSS properties', () => {
    expect(countRawMono('svg { fill: white; stroke: black; }')).toBe(2);
  });
  it('does not count a bound theme variable', () => {
    expect(countRawMono('<v-card :theme="dark" />')).toBe(0);
    expect(countRawMono(`<v-card theme="dark" :theme="'dark'" />`)).toBe(2);
  });
});
