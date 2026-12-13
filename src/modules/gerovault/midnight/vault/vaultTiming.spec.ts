// The times of a pending change or recovery, with the node's 30-second margin on both sides of
// every chain time (#1747, MIDNIGHT_VAULT_TIMING).
import { describe, expect, it } from 'vitest';
import { MIDNIGHT_VAULT_TIMING } from '../contracts';
import { changeTiming, cooldownActive, recoveryTiming } from './vaultTiming';

const M = MIDNIGHT_VAULT_TIMING.NODE_TIME_MARGIN;
const T = 1_800_000_000;

describe('changeTiming', () => {
  it('keeps the chain time and puts the margin on both sides of it', () => {
    const timing = changeTiming(T, T - 1000);
    expect(M).toBe(30);
    expect(timing).toMatchObject({ executableAfter: T, earliestApplyAt: T - 30, applyFrom: T + 30, phase: 'waiting', secondsUntilApply: 1030 });
  });

  it.each([
    [T - 31, 'waiting'],
    [T - 30, 'opening'],
    [T, 'opening'],
    [T + 29, 'opening'],
    [T + 30, 'due'],
    [T + 86_400, 'due'],
  ] as const)('at %i is %s', (now, phase) => {
    expect(changeTiming(T, now).phase).toBe(phase);
  });

  it('counts down to the sure apply and stops at 0', () => {
    expect(changeTiming(T, T).secondsUntilApply).toBe(30);
    expect(changeTiming(T, T + 100).secondsUntilApply).toBe(0);
  });

  it('refuses a time that is not unix seconds', () => {
    expect(() => changeTiming(-1, T)).toThrow(TypeError);
    expect(() => changeTiming(T, 1.5)).toThrow(TypeError);
    expect(() => changeTiming(Number.NaN, T)).toThrow(TypeError);
  });
});

describe('recoveryTiming', () => {
  const EXEC = T;
  const EXP = T + 600;

  it('derives the four times from the chain pair', () => {
    expect(recoveryTiming(EXEC, EXP, T - 100)).toMatchObject({
      executableAfter: EXEC,
      expiresAfter: EXP,
      earliestApplyAt: EXEC - 30,
      applyFrom: EXEC + 30,
      applyUntil: EXP - 30,
      expiredAt: EXP + 30,
      secondsUntilEarliestApply: 70,
      secondsUntilExpired: 730,
    });
  });

  it.each([
    [EXEC - 31, 'waiting'],
    [EXEC - 30, 'opening'],
    [EXEC + 29, 'opening'],
    [EXEC + 30, 'applicable'],
    [EXP - 31, 'applicable'],
    [EXP - 30, 'closing'],
    [EXP, 'closing'],
    [EXP + 29, 'closing'],
    [EXP + 30, 'expired'],
  ] as const)('at %i is %s', (now, phase) => {
    expect(recoveryTiming(EXEC, EXP, now).phase).toBe(phase);
  });

  it('goes from opening to closing when the window is too short for a sure apply', () => {
    const short = (now: number) => recoveryTiming(T, T + 40, now).phase;
    expect(short(T - 31)).toBe('waiting');
    expect(short(T - 30)).toBe('opening');
    expect(short(T + 10)).toBe('closing');
    expect(short(T + 69)).toBe('closing');
    expect(short(T + 70)).toBe('expired');
  });

  it('stops the countdowns at 0', () => {
    const late = recoveryTiming(EXEC, EXP, EXP + 1000);
    expect(late.secondsUntilEarliestApply).toBe(0);
    expect(late.secondsUntilExpired).toBe(0);
  });

  it('refuses a time that is not unix seconds', () => {
    expect(() => recoveryTiming(EXEC, '1' as unknown as number, T)).toThrow(TypeError);
  });
});

describe('cooldownActive', () => {
  it('holds until 30 s after the chain time, and never for 0', () => {
    expect(cooldownActive(0, T)).toBe(false);
    expect(cooldownActive(T, T + 29)).toBe(true);
    expect(cooldownActive(T, T + 30)).toBe(false);
  });
});
