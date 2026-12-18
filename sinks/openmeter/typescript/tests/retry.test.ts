import { ConfigurationError } from '@openaudr/audr';
import { describe, expect, it, vi } from 'vitest';

import {
  isTransient,
  MAX_DELAY_MS,
  parseRetryAfterMs,
  retryHintMs,
  RetryPolicy,
} from '../src/retry.js';

describe('RetryPolicy', () => {
  it('applies documented defaults', () => {
    const policy = new RetryPolicy();

    expect(policy.maxAttempts).toBe(3);
    expect(policy.initialBackoffMs).toBe(500);
    expect(policy.maxBackoffMs).toBe(30_000);
    expect(policy.multiplier).toBe(2);
  });

  it.each([
    [{ maxAttempts: 0 }],
    [{ maxAttempts: 1.5 }],
    [{ initialBackoffMs: -1 }],
    [{ initialBackoffMs: Number.NaN }],
    [{ maxBackoffMs: -1 }],
    [{ maxBackoffMs: MAX_DELAY_MS + 1 }],
    [{ multiplier: 0.5 }],
    [{ multiplier: Number.POSITIVE_INFINITY }],
  ])('rejects invalid options %j', (opts) => {
    expect(() => new RetryPolicy(opts)).toThrow(ConfigurationError);
  });

  it('applies full jitter bounded by maxBackoffMs and raises to server hint', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const policy = new RetryPolicy({
      initialBackoffMs: 100,
      maxBackoffMs: 5_000,
      multiplier: 2,
    });

    expect(policy.delayMs(1)).toBe(50);
    expect(policy.delayMs(2)).toBe(100);
    expect(policy.delayMs(1, 2_000)).toBe(2_000);
    expect(policy.delayMs(1, 20_000)).toBe(5_000);
    vi.restoreAllMocks();
  });
});

describe('isTransient and retry hints', () => {
  it('classifies 408, 429 and 5xx as transient only', () => {
    for (const status of [408, 429, 500, 502, 503, 504, 599]) {
      expect(isTransient(status)).toBe(true);
    }
    for (const status of [200, 204, 302, 400, 401, 403, 404, 409, 413, 422]) {
      expect(isTransient(status)).toBe(false);
    }
  });

  it('parses Retry-After delay-seconds and IMF-fixdate', () => {
    const now = Date.UTC(2026, 9, 10, 12, 0, 0);
    expect(parseRetryAfterMs('12', now)).toBe(12_000);
    expect(parseRetryAfterMs(' 0 ', now)).toBe(0);
    expect(parseRetryAfterMs('Sat, 10 Oct 2026 12:00:30 GMT', now)).toBe(30_000);
    expect(parseRetryAfterMs('Sat, 10 Oct 2026 11:59:00 GMT', now)).toBe(0);
    expect(parseRetryAfterMs('2026-10-10T12:00:30Z', now)).toBeUndefined();
    expect(parseRetryAfterMs('Sat, 99 Oct 2026 12:00:30 GMT', now)).toBeUndefined();
    expect(parseRetryAfterMs('-5', now)).toBeUndefined();
    expect(parseRetryAfterMs(null, now)).toBeUndefined();
  });

  it('honours X-RateLimit-Reset on 429 and takes the longest hint', () => {
    const headers = new Headers({ 'Retry-After': '3', 'X-RateLimit-Reset': '10' });
    expect(retryHintMs(429, headers)).toBe(10_000);
    expect(retryHintMs(503, headers)).toBe(3_000);
    expect(retryHintMs(429, new Headers({ 'X-RateLimit-Reset': 'bad' }))).toBeUndefined();
  });
});
