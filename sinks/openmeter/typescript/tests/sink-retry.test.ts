import { describe, expect, it, vi } from 'vitest';

import { fakeFetch, makeSink, record, recordingLogger, respond } from './helpers.js';

describe('OpenMeterSink retries', () => {
  it.each([408, 429, 500, 502, 503, 504])(
    'retries HTTP %d with identical serialized bytes and succeeds when OpenMeter recovers',
    async (status) => {
      const { fetch, calls } = fakeFetch((_call, index) =>
        index < 2 ? respond(status) : respond(204),
      );

      const result = await makeSink({ fetch, retry: { maxAttempts: 3 } }).deliver([record()]);

      expect(result).toEqual({ outcome: 'accepted', rejected: [] });
      expect(calls).toHaveLength(3);
      expect(calls[1]?.text).toBe(calls[0]?.text);
      expect(calls[2]?.text).toBe(calls[0]?.text);
    },
  );

  it('reports retryable_failure once maxAttempts is exhausted on 429 or 5xx', async () => {
    const logger = recordingLogger();
    const { fetch, calls } = fakeFetch(() => respond(429, undefined, { 'Retry-After': '0' }));

    const result = await makeSink({ fetch, logger, retry: { maxAttempts: 2 } }).deliver([record()]);

    expect(calls).toHaveLength(2);
    expect(result).toEqual({ outcome: 'retryable_failure', detail: 'http_429' });
    expect(logger.lines).toEqual([
      'warn: audr-sink-openmeter: the request failed after 2 attempt(s) (status=429)',
    ]);
  });

  it('honours Retry-After and X-RateLimit-Reset on 429 capped at maxBackoffMs', async () => {
    vi.useFakeTimers();
    try {
      const { fetch, calls } = fakeFetch((_call, index) =>
        index === 0
          ? respond(429, undefined, { 'Retry-After': '1', 'X-RateLimit-Reset': '5' })
          : respond(204),
      );
      const sink = makeSink({
        fetch,
        retry: { maxAttempts: 2, initialBackoffMs: 0, maxBackoffMs: 2_000 },
      });

      const pending = sink.deliver([record()]);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);

      expect(await pending).toEqual({ outcome: 'accepted', rejected: [] });
      expect(calls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries network errors and surfaces the system error code on exhaustion', async () => {
    let attempts = 0;
    const sink = makeSink({
      retry: { maxAttempts: 2 },
      fetch: () => {
        attempts += 1;
        return Promise.reject(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }));
      },
    });

    const result = await sink.deliver([record()]);

    expect(attempts).toBe(2);
    expect(result).toEqual({ outcome: 'retryable_failure', detail: 'ECONNREFUSED' });
  });
});
