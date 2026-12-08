import { describe, expect, it } from 'vitest';
import {
  BUILD_HASH_PATTERN,
  isAnonymousPlayer,
  isCoreEventType,
  isCustomEventType,
  isoWeek,
  SLUG_PATTERN,
} from './index.js';

describe('contract helpers', () => {
  it('tells anonymous players from Discord users', () => {
    expect(isAnonymousPlayer('anon_01JF3K9Q8Z7X6W5V4T3S2R1Q0P')).toBe(true);
    expect(isAnonymousPlayer('80351110224678912')).toBe(false);
  });

  it('classifies event types', () => {
    expect(isCoreEventType('game_completed')).toBe(true);
    expect(isCoreEventType('x.sun_extinguished')).toBe(false);
    expect(isCustomEventType('x.sun_extinguished')).toBe(true);
    expect(isCustomEventType('x.')).toBe(false);
    expect(isCustomEventType('sun_extinguished')).toBe(false);
    expect(isCustomEventType('x.Sun')).toBe(false);
  });

  it('validates slugs and build hashes', () => {
    expect(SLUG_PATTERN.test('put-out-the-sun')).toBe(true);
    expect(SLUG_PATTERN.test('-bad')).toBe(false);
    expect(SLUG_PATTERN.test('../etc')).toBe(false);
    expect(BUILD_HASH_PATTERN.test('abc1234')).toBe(true);
    expect(BUILD_HASH_PATTERN.test('abc')).toBe(false);
  });

  it('computes ISO weeks', () => {
    expect(isoWeek(new Date('2026-12-08T12:00:00Z'))).toBe('2026-50');
    expect(isoWeek(new Date('2027-01-01T12:00:00Z'))).toBe('2026-53');
    expect(isoWeek(new Date('2026-01-01T12:00:00Z'))).toBe('2026-01');
  });
});
