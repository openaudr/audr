import { type Attribution, type AudrRecord, type RecordInput } from '@openaudr/audr';
import { makeRecord } from '@openaudr/audr/testing';

import { type CloudEvent, OpenMeterSink, type OpenMeterSinkOptions } from '../src/index.js';

export const API_URL = 'https://openmeter.example.test';
export const EVENTS_URL = `${API_URL}/api/v1/events`;
export const EVENT_TYPE = 'audr.record';
export const ACCOUNT_ID = 'customer-42';
export const API_KEY = 'test_key';

/** A valid record OpenMeter can route with the default `account_id` subject, with overrides. */
export function record(
  attribution: Partial<Attribution> = {},
  overrides: Partial<RecordInput> = {},
): AudrRecord {
  return makeRecord({
    attribution: {
      environment: 'test',
      account_id: ACCOUNT_ID,
      ...attribution,
    },
    ...overrides,
  });
}

/** `count` distinct routable records. */
export function records(count: number): AudrRecord[] {
  return Array.from({ length: count }, () => record());
}

export interface Call {
  readonly url: string;
  readonly init: RequestInit;
  readonly headers: Readonly<Record<string, string>>;
  /** The exact request body, as sent. */
  readonly text: string;
  readonly events: CloudEvent[];
}

/** A `fetch` that records every call and answers through `handler`. */
export function fakeFetch(handler: (call: Call, index: number) => Response | Promise<Response>): {
  fetch: typeof globalThis.fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  // The transport always passes a string URL and a string body.
  const fetch = (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const text = init.body as string;
    const call: Call = {
      url: input as string,
      init,
      headers: init.headers as Record<string, string>,
      text,
      events: JSON.parse(text) as CloudEvent[],
    };
    calls.push(call);
    return Promise.resolve(handler(call, calls.length - 1));
  };
  return { fetch, calls };
}

/** A `fetch` that never answers and rejects with the abort reason once its signal fires. */
export function hangingFetch(): typeof globalThis.fetch {
  return (_input: string | URL | Request, init: RequestInit = {}) =>
    new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        reject(init.signal?.reason as Error);
      });
    });
}

export function respond(
  status: number,
  body?: unknown,
  headers: Record<string, string> = {},
): Response {
  const text = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(text, { status, headers });
}

/** An OpenMeter `400` Problem Details response using `extensions.validationErrors`. */
export function validationExtensions(...fields: string[]): Response {
  return respond(
    400,
    {
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      detail: 'validation error',
      extensions: {
        validationErrors: fields.map((field) => ({ field, message: 'invalid' })),
      },
    },
    { 'Content-Type': 'application/problem+json' },
  );
}

/** An OpenMeter `400` Problem Details response using kin-openapi `Error at "/..."` paths. */
export function problemDetail(...paths: string[]): Response {
  const detail = paths.map((path) => `Error at "${path}": invalid value`).join('; ');
  return respond(
    400,
    {
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      detail,
    },
    { 'Content-Type': 'application/problem+json' },
  );
}

export function recordingLogger(): {
  warn(m: string): void;
  error(m: string): void;
  lines: string[];
} {
  const lines: string[] = [];
  return {
    lines,
    warn: (message) => lines.push(`warn: ${message}`),
    error: (message) => lines.push(`error: ${message}`),
  };
}

/** Let pending promise chains run until they block on I/O or a timer. */
export function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * A sink against `API_URL` that retries without waiting. A `retry` option adds to the
 * zero backoff, so a test that sets only `maxAttempts` still runs instantly.
 */
export function makeSink({ retry, ...options }: Partial<OpenMeterSinkOptions> = {}): OpenMeterSink {
  return new OpenMeterSink({
    apiUrl: API_URL,
    apiKey: API_KEY,
    logger: recordingLogger(),
    ...options,
    retry: { initialBackoffMs: 0, maxBackoffMs: 0, ...retry },
  });
}
