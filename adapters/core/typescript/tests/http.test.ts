import { describe, expect, it, vi, afterEach } from 'vitest';

import { ConfigurationError, type Logger } from '../src/index.js';
import {
  AbortedError,
  canonicalJson,
  ClosedError,
  diagnosticName,
  discardBody,
  isPlainObject,
  isTransient,
  jsonPointer,
  parseRetryAfterMs,
  readJson,
  RetryPolicy,
  type RetryOptions,
  retryHintMs,
  safeLogger,
  Transport,
} from '../src/http.js';
import { hangingFetch, respond, settle } from '../src/testing.js';

const URL = 'https://destination.example.test/events';

interface Call {
  readonly url: string;
  readonly init: RequestInit;
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
}

/** A `fetch` that records every call and answers through `handler`. */
function fakeFetch(handler: () => Response): { fetch: typeof globalThis.fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch = (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    calls.push({
      url: input as string,
      init,
      headers: init.headers as Record<string, string>,
      text: init.body as string,
    });
    return Promise.resolve(handler());
  };
  return { fetch, calls };
}

const NOW = Date.parse('2026-10-05T08:00:00Z');

describe('RetryPolicy', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('defaults to three attempts, a 500 ms first ceiling, doubling, capped at 30 s', () => {
    expect(new RetryPolicy()).toMatchObject({
      maxAttempts: 3,
      initialBackoffMs: 500,
      maxBackoffMs: 30_000,
      multiplier: 2,
    });
  });

  it.each([
    [{ maxAttempts: 1.5 }, 'maxAttempts must be an integer'],
    [{ maxAttempts: 0 }, 'maxAttempts must be at least 1'],
    [{ initialBackoffMs: -1 }, 'initialBackoffMs must be at least 0'],
    [{ initialBackoffMs: Number.NaN }, 'initialBackoffMs must be a finite number'],
    [{ maxBackoffMs: Number.POSITIVE_INFINITY }, 'maxBackoffMs must be a finite number'],
    [{ maxBackoffMs: -5 }, 'maxBackoffMs must be at least 0'],
    [{ maxBackoffMs: 2 ** 31 }, 'maxBackoffMs must be at most'],
    [{ multiplier: 0.5 }, 'multiplier must be at least 1'],
    [{ multiplier: '2' as unknown as number }, 'multiplier must be a finite number'],
  ] as [RetryOptions, string][])('rejects %j', (options, message) => {
    expect(() => new RetryPolicy(options)).toThrow(ConfigurationError);
    expect(() => new RetryPolicy(options)).toThrow(message);
  });

  it('draws a delay between zero and a ceiling that grows with each attempt', () => {
    const policy = new RetryPolicy({ initialBackoffMs: 100, multiplier: 2, maxBackoffMs: 10_000 });
    const random = vi.spyOn(Math, 'random');

    random.mockReturnValue(0);
    expect(policy.delayMs(3)).toBe(0);
    random.mockReturnValue(0.5);
    expect(policy.delayMs(1)).toBe(50);
    expect(policy.delayMs(3)).toBe(200);
    random.mockReturnValue(1);
    expect(policy.delayMs(4)).toBe(800);
  });

  it('never exceeds maxBackoffMs', () => {
    const policy = new RetryPolicy({ initialBackoffMs: 100, maxBackoffMs: 250 });
    vi.spyOn(Math, 'random').mockReturnValue(1);

    expect(policy.delayMs(10)).toBe(250);
  });

  it('waits at least as long as a hint, within the cap', () => {
    const policy = new RetryPolicy({ initialBackoffMs: 100, maxBackoffMs: 5000 });
    vi.spyOn(Math, 'random').mockReturnValue(0);

    expect(policy.delayMs(1, 2000)).toBe(2000);
    expect(policy.delayMs(1, 60_000)).toBe(5000);
    expect(policy.delayMs(1, 0)).toBe(0);
  });

  it('prefers a longer jittered delay to a shorter hint', () => {
    const policy = new RetryPolicy({ initialBackoffMs: 1000, maxBackoffMs: 5000 });
    vi.spyOn(Math, 'random').mockReturnValue(1);

    expect(policy.delayMs(1, 10)).toBe(1000);
  });
});

describe('isTransient', () => {
  it.each([408, 429, 500, 501, 502, 503, 504, 520, 599])('retries %i', (status) => {
    expect(isTransient(status)).toBe(true);
  });

  it.each([200, 301, 400, 401, 403, 404, 409, 413, 422, 499, 600])(
    'does not retry %i',
    (status) => {
      expect(isTransient(status)).toBe(false);
    },
  );
});

describe('parseRetryAfterMs', () => {
  it.each([
    ['2', 2000],
    ['0', 0],
    [' 7 ', 7000],
    ['Mon, 05 Oct 2026 08:00:30 GMT', 30_000],
    ['Mon, 05 Oct 2026 07:00:00 GMT', 0],
  ])('reads %j as %i ms', (value, expected) => {
    expect(parseRetryAfterMs(value, NOW)).toBe(expected);
  });

  it.each([
    null,
    '',
    '-1',
    '+3',
    '1.5',
    '1e3',
    'soon',
    '5 seconds',
    '2026-10-05T08:00:30Z',
    'Mon, 99 Oct 2026 08:00:30 GMT',
  ])('ignores %j', (value) => {
    expect(parseRetryAfterMs(value, NOW)).toBeUndefined();
  });
});

describe('retryHintMs', () => {
  const headers = (init: Record<string, string>): Headers => new Headers(init);
  const RESET = { rateLimitResetHeader: 'X-RateLimit-Reset', now: NOW };

  it('has no hint without a header', () => {
    expect(retryHintMs(503, headers({}), RESET)).toBeUndefined();
    expect(retryHintMs(429, headers({}), RESET)).toBeUndefined();
  });

  it('honours Retry-After on any retried status', () => {
    expect(retryHintMs(503, headers({ 'Retry-After': '4' }), RESET)).toBe(4000);
    expect(retryHintMs(429, headers({ 'Retry-After': '4' }), RESET)).toBe(4000);
  });

  it('honours X-RateLimit-Reset on a 429 only', () => {
    expect(retryHintMs(429, headers({ 'X-RateLimit-Reset': '9' }), RESET)).toBe(9000);
    expect(retryHintMs(503, headers({ 'X-RateLimit-Reset': '9' }), RESET)).toBeUndefined();
  });

  it('takes the largest valid hint when both headers are present', () => {
    expect(retryHintMs(429, headers({ 'Retry-After': '3', 'X-RateLimit-Reset': '8' }), RESET)).toBe(
      8000,
    );
    expect(
      retryHintMs(429, headers({ 'Retry-After': '12', 'X-RateLimit-Reset': '8' }), RESET),
    ).toBe(12_000);
  });

  it('ignores an invalid hint and keeps the valid one', () => {
    expect(
      retryHintMs(429, headers({ 'Retry-After': 'soon', 'X-RateLimit-Reset': '5' }), RESET),
    ).toBe(5000);
    expect(
      retryHintMs(429, headers({ 'Retry-After': '5', 'X-RateLimit-Reset': '-1' }), RESET),
    ).toBe(5000);
    expect(retryHintMs(429, headers({ 'X-RateLimit-Reset': '1.5' }), RESET)).toBeUndefined();
  });
});

describe('retryHintMs without a rate-limit header', () => {
  it('reads only Retry-After, so a destination that defines no reset header is not misread', () => {
    const headers = new Headers({ 'X-RateLimit-Reset': '9' });
    expect(retryHintMs(429, headers, { now: NOW })).toBeUndefined();
    expect(retryHintMs(429, new Headers({ 'Retry-After': '2' }))).toBe(2000);
  });

  it('measures an HTTP date from the current time by default', () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    expect(parseRetryAfterMs('Mon, 05 Oct 2026 08:00:10 GMT')).toBe(10_000);
    expect(parseRetryAfterMs(undefined)).toBeUndefined();
    vi.restoreAllMocks();
  });
});

describe('Transport', () => {
  it('posts the body with the headers, never following a redirect', async () => {
    const { fetch, calls } = fakeFetch(() =>
      respond(302, undefined, { Location: 'https://elsewhere.test' }),
    );
    const transport = new Transport({ fetch });

    const response = await transport.post(URL, '{"events":[]}', { Authorization: 'Bearer x' });

    expect(response.status).toBe(302);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(calls[0]?.headers).toEqual({ Authorization: 'Bearer x' });
    expect(calls[0]?.text).toBe('{"events":[]}');
  });

  it('lets an error from fetch through unchanged', async () => {
    const failure = new TypeError('fetch failed');
    const transport = new Transport({
      fetch: () => Promise.reject(failure),
    });

    await expect(transport.post(URL, '{}', {})).rejects.toBe(failure);
    expect(transport.closed).toBe(false);
  });

  it('aborts a request that outlives timeoutMs', async () => {
    const transport = new Transport({ fetch: hangingFetch(), timeoutMs: 10 });

    await expect(transport.post(URL, '{}', {})).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(transport.closed).toBe(false);
  });

  it('is terminal and idempotent once closed', async () => {
    const { fetch, calls } = fakeFetch(() => respond(200));
    const transport = new Transport({ fetch });

    await transport.close();
    await transport.close();

    expect(transport.closed).toBe(true);
    await expect(transport.post(URL, '{}', {})).rejects.toBeInstanceOf(ClosedError);
    expect(calls).toHaveLength(0);
  });

  it('reports a request cut short by close as closed, after waiting for it to settle', async () => {
    const transport = new Transport({ fetch: hangingFetch() });
    const pending = transport.post(URL, '{}', {});
    const outcome = expect(pending).rejects.toBeInstanceOf(ClosedError);
    await settle();

    await transport.close();

    await outcome;
  });

  it('reports a request cut short by the caller as aborted, without closing', async () => {
    const transport = new Transport({ fetch: hangingFetch() });
    const caller = new AbortController();
    const pending = transport.post(URL, '{}', {}, caller.signal);
    const outcome = expect(pending).rejects.toBeInstanceOf(AbortedError);
    await settle();

    caller.abort();

    await outcome;
    expect(transport.closed).toBe(false);
  });

  it('sends nothing for a signal that has already aborted', async () => {
    const { fetch, calls } = fakeFetch(() => respond(200));
    const transport = new Transport({ fetch });

    await expect(transport.post(URL, '{}', {}, AbortSignal.abort())).rejects.toBeInstanceOf(
      AbortedError,
    );
    expect(calls).toHaveLength(0);
  });

  it('prefers closed to aborted when both apply', async () => {
    const transport = new Transport({ fetch: hangingFetch() });
    const caller = new AbortController();
    const pending = transport.post(URL, '{}', {}, caller.signal);
    const outcome = expect(pending).rejects.toBeInstanceOf(ClosedError);
    await settle();

    caller.abort();
    await transport.close();

    await outcome;
  });

  it('ends a pause early when closed, and skips it once closed', async () => {
    const transport = new Transport({ fetch: hangingFetch() });
    const started = Date.now();
    const pause = transport.pause(60_000);

    await transport.close();
    await pause;
    await transport.pause(60_000);

    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('ends a pause early when the caller aborts, and skips it once aborted', async () => {
    const transport = new Transport({ fetch: hangingFetch() });
    const caller = new AbortController();
    const started = Date.now();
    const pause = transport.pause(60_000, caller.signal);

    caller.abort();
    await pause;
    await transport.pause(60_000, caller.signal);

    expect(Date.now() - started).toBeLessThan(1000);
    expect(transport.closed).toBe(false);
  });

  it('waits for the full pause when nothing interrupts it', async () => {
    const transport = new Transport({ fetch: hangingFetch() });
    const started = Date.now();

    await transport.pause(30);

    expect(Date.now() - started).toBeGreaterThanOrEqual(25);
  });

  it.each([0, -1, Number.NaN, Infinity, 2 ** 31, '10'])('rejects timeoutMs %j', (timeoutMs) => {
    expect(() => new Transport({ timeoutMs: timeoutMs as number })).toThrow(ConfigurationError);
  });
});

describe('Transport without a fetch option', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses the global fetch in place at request time, not at construction', async () => {
    const transport = new Transport();
    const { fetch, calls } = fakeFetch(() => respond(202));
    vi.stubGlobal('fetch', fetch);

    expect((await transport.post(URL, '{}', {})).status).toBe(202);
    expect(calls).toHaveLength(1);
  });
});

describe('readJson', () => {
  it('parses a JSON body', async () => {
    await expect(readJson(respond(200, { ok: true }))).resolves.toEqual({ ok: true });
  });

  it('answers undefined for a body that is not JSON', async () => {
    await expect(readJson(respond(200, 'not json'))).resolves.toBeUndefined();
    await expect(readJson(respond(204))).resolves.toBeUndefined();
  });
});

describe('discardBody', () => {
  it('cancels the body of a response', async () => {
    const cancel = vi.fn(() => Promise.resolve());
    await discardBody({ body: { cancel } } as unknown as Response);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('accepts a response without a body or one that cannot be cancelled', async () => {
    await expect(discardBody(respond(204))).resolves.toBeUndefined();
    const stuck = { body: { cancel: () => Promise.reject(new Error('locked')) } };
    await expect(discardBody(stuck as unknown as Response)).resolves.toBeUndefined();
  });
});

describe('diagnosticName', () => {
  it('prefers a network error system code', () => {
    const error = new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    expect(diagnosticName(error)).toBe('ECONNREFUSED');
  });

  it('falls back to the class name', () => {
    expect(diagnosticName(new RangeError('x'))).toBe('RangeError');
    expect(diagnosticName(new ClosedError())).toBe('ClosedError');
  });

  it('never reports a name that could carry a value', () => {
    const error = new Error('x');
    error.name = 'sub_42 rejected: card 4242';
    expect(diagnosticName(error)).toBe('Error');
    expect(diagnosticName(new Error('x', { cause: { code: 'a b' } }))).toBe('Error');
    expect(diagnosticName('a string')).toBe('Error');
    expect(diagnosticName(undefined)).toBe('Error');
  });
});

describe('safeLogger', () => {
  it('drops everything without a logger', () => {
    const logger = safeLogger();
    expect(() => {
      logger.warn('w');
      logger.error('e');
    }).not.toThrow();
  });

  it('passes messages through', () => {
    const lines: string[] = [];
    const logger = safeLogger({
      warn: (message) => lines.push(`warn: ${message}`),
      error: (message) => lines.push(`error: ${message}`),
    });
    logger.warn('w');
    logger.error('e');
    expect(lines).toEqual(['warn: w', 'error: e']);
  });

  it('contains a logger that throws', () => {
    const throwing: Logger = {
      warn: () => {
        throw new Error('warn');
      },
      error: () => {
        throw new Error('error');
      },
    };
    const logger = safeLogger(throwing);
    expect(() => {
      logger.warn('w');
      logger.error('e');
    }).not.toThrow();
  });
});

describe('isPlainObject', () => {
  it.each([{}, { a: 1 }, Object.create(null) as object])('accepts %j', (value) => {
    expect(isPlainObject(value)).toBe(true);
  });

  it.each([null, [], 'a', 1, new Date(0), new Map()])('refuses %j', (value) => {
    expect(isPlainObject(value)).toBe(false);
  });
});

describe('canonicalJson', () => {
  it('sorts object keys at every depth and drops undefined properties', () => {
    expect(canonicalJson([{ b: 1, a: { d: [true, null], c: 'x' }, z: undefined }])).toBe(
      '[{"a":{"c":"x","d":[true,null]},"b":1}]',
    );
  });

  it.each([
    [[Number.NaN]],
    [[Infinity]],
    [[{ a: Number.NEGATIVE_INFINITY }]],
    [[() => 1]],
    [[new Date(0)]],
    [[1n]],
    [{ a: [undefined] }],
    // eslint-disable-next-line no-sparse-arrays -- a hole JSON.stringify would write as null
    [[1, , 3]],
  ])('refuses %s', (value) => {
    expect(canonicalJson(value)).toBeUndefined();
  });
});

describe('jsonPointer', () => {
  it('escapes ~ and / in every segment', () => {
    expect(jsonPointer(['attribution', 'labels', 'a/b~c'])).toBe('/attribution/labels/a~1b~0c');
  });

  it('points at the whole document for an empty path', () => {
    expect(jsonPointer([])).toBe('');
  });
});
