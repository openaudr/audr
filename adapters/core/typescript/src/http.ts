/**
 * Delivery building blocks for HTTP sinks: the bounded retry policy, the response hints that
 * lengthen a backoff, a closeable `fetch` transport, and the value-free helpers every sink
 * needs to read a response and encode a record. A sink keeps only what is particular to its
 * destination: the event mapping, the credentials and the reading of a response body.
 *
 * Nothing here is Node-specific, so the module runs wherever `fetch` and `AbortSignal.any`
 * do.
 */
import { ConfigurationError } from './errors.js';
import { type Logger } from './results.js';

/** The largest delay `setTimeout` honours; anything longer fires immediately. */
export const MAX_DELAY_MS = 2_147_483_647;

const IMF_FIXDATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;
const DELAY_SECONDS = /^\d+$/;
const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

export interface RetryOptions {
  /** Attempts per request, the first included. Default 3. */
  readonly maxAttempts?: number | undefined;
  /** Ceiling of the first backoff, in milliseconds. Default 500. */
  readonly initialBackoffMs?: number | undefined;
  /** Cap on any single backoff, a server hint included, in milliseconds. Default 30000. */
  readonly maxBackoffMs?: number | undefined;
  /** Growth of the backoff ceiling per attempt. Default 2. */
  readonly multiplier?: number | undefined;
}

/** A bounded, full-jitter retry policy. A sink applies it inside `deliver()`. */
export class RetryPolicy {
  readonly maxAttempts: number;
  readonly initialBackoffMs: number;
  readonly maxBackoffMs: number;
  readonly multiplier: number;

  constructor(options: RetryOptions = {}) {
    this.maxAttempts = options.maxAttempts ?? 3;
    this.initialBackoffMs = options.initialBackoffMs ?? 500;
    this.maxBackoffMs = options.maxBackoffMs ?? 30_000;
    this.multiplier = options.multiplier ?? 2;
    if (!Number.isInteger(this.maxAttempts)) {
      throw new ConfigurationError('maxAttempts must be an integer');
    }
    if (this.maxAttempts < 1) throw new ConfigurationError('maxAttempts must be at least 1');
    finite(this.initialBackoffMs, 'initialBackoffMs', 0);
    finite(this.maxBackoffMs, 'maxBackoffMs', 0);
    finite(this.multiplier, 'multiplier', 1);
    if (this.maxBackoffMs > MAX_DELAY_MS) {
      throw new ConfigurationError(`maxBackoffMs must be at most ${MAX_DELAY_MS}`);
    }
  }

  /** A capped full-jitter delay, never shorter than `hintMs` and never longer than `maxBackoffMs`. */
  delayMs(attempt: number, hintMs?: number): number {
    const ceiling = Math.min(
      this.maxBackoffMs,
      this.initialBackoffMs * this.multiplier ** (attempt - 1),
    );
    const jittered = Math.random() * ceiling;
    return hintMs === undefined
      ? jittered
      : Math.min(this.maxBackoffMs, Math.max(jittered, hintMs));
  }
}

/**
 * Whether a status reports a condition that may pass on its own: `408`, `429` and every
 * `5xx`. A sink whose destination documents another retryable status checks it first.
 */
export function isTransient(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

export interface RetryHintOptions {
  /**
   * A header carrying the seconds until a rate-limit window resets, such as
   * `X-RateLimit-Reset`, honoured on a `429` only. Default: none. Name one only when the
   * destination documents it in seconds: some APIs send an epoch timestamp under the same
   * name.
   */
  readonly rateLimitResetHeader?: string | undefined;
  /** The current time, in epoch milliseconds. Default `Date.now()`. */
  readonly now?: number | undefined;
}

/**
 * The longest wait a response asks for, in milliseconds, or `undefined` without a valid hint.
 * `Retry-After` is honoured on every status; the rate-limit header, when named, on `429` only.
 */
export function retryHintMs(
  status: number,
  headers: Headers,
  { rateLimitResetHeader, now = Date.now() }: RetryHintOptions = {},
): number | undefined {
  const hints = [parseRetryAfterMs(headers.get('Retry-After'), now)];
  if (status === 429 && rateLimitResetHeader !== undefined) {
    hints.push(parseDelaySecondsMs(headers.get(rateLimitResetHeader)));
  }
  const valid = hints.filter((hint): hint is number => hint !== undefined);
  return valid.length === 0 ? undefined : Math.max(...valid);
}

/**
 * A `Retry-After` value in milliseconds from `now`, or `undefined` when it is neither of the
 * two forms RFC 9110 defines: a non-negative integer of seconds, or an IMF-fixdate.
 */
export function parseRetryAfterMs(
  value: string | null | undefined,
  now: number = Date.now(),
): number | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  if (DELAY_SECONDS.test(trimmed)) return parseDelaySecondsMs(trimmed);
  if (!IMF_FIXDATE.test(trimmed)) return undefined;
  const at = Date.parse(trimmed);
  // A date already past parses to zero, which the jittered floor then outweighs.
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

function parseDelaySecondsMs(value: string | null): number | undefined {
  if (value === null || !DELAY_SECONDS.test(value.trim())) return undefined;
  return Number.parseInt(value, 10) * 1000;
}

/** A request reached, or was cut short by, a closed transport. */
export class ClosedError extends Error {
  override readonly name: string = 'ClosedError';
}

/** A request reached, or was cut short by, an aborted caller signal. */
export class AbortedError extends Error {
  override readonly name: string = 'AbortedError';
}

export interface TransportOptions {
  /** Deadline for each request, in milliseconds. Default 10000. */
  readonly timeoutMs?: number | undefined;
  /** Replaces the global `fetch`, for example with one backed by an undici `Agent`. */
  readonly fetch?: typeof globalThis.fetch | undefined;
}

/** A terminally closeable `fetch` wrapper with a request deadline and caller cancellation. */
export class Transport {
  readonly #fetch: typeof globalThis.fetch;
  readonly #timeoutMs: number;
  readonly #shutdown = new AbortController();
  readonly #inFlight = new Set<Promise<unknown>>();

  constructor(options: TransportOptions = {}) {
    const timeoutMs = options.timeoutMs ?? 10_000;
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new ConfigurationError('timeoutMs must be a finite number greater than 0');
    }
    if (timeoutMs > MAX_DELAY_MS) {
      throw new ConfigurationError(`timeoutMs must be at most ${MAX_DELAY_MS}`);
    }
    this.#timeoutMs = timeoutMs;
    // Looked up per request, not captured, so the global can be replaced after construction.
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  get closed(): boolean {
    return this.#shutdown.signal.aborted;
  }

  /**
   * POST `body` to `url`. Rejects with `ClosedError` once the transport is closed and with
   * `AbortedError` once `signal` aborts; any other rejection is a network error or timeout.
   * Redirects are never followed.
   */
  async post(
    url: string,
    body: string,
    headers: Readonly<Record<string, string>>,
    signal?: AbortSignal,
  ): Promise<Response> {
    if (this.closed) throw new ClosedError();
    if (signal?.aborted) throw new AbortedError();
    const pending = this.#fetch(url, {
      method: 'POST',
      body,
      headers,
      // The configured endpoint is the only destination for a request carrying credentials.
      // Following a redirect would hand them to a host no check ever saw.
      redirect: 'manual',
      signal: AbortSignal.any([
        this.#shutdown.signal,
        AbortSignal.timeout(this.#timeoutMs),
        ...(signal ? [signal] : []),
      ]),
    });
    this.#inFlight.add(pending);
    try {
      return await pending;
    } catch (error) {
      if (this.#shutdown.signal.aborted) throw new ClosedError(undefined, { cause: error });
      if (signal?.aborted) throw new AbortedError(undefined, { cause: error });
      throw error;
    } finally {
      this.#inFlight.delete(pending);
    }
  }

  /** Wait `ms` milliseconds, or less if the transport closes or `signal` aborts first. */
  pause(ms: number, signal?: AbortSignal): Promise<void> {
    const interrupt = AbortSignal.any([this.#shutdown.signal, ...(signal ? [signal] : [])]);
    if (interrupt.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        interrupt.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      interrupt.addEventListener('abort', done, { once: true });
    });
  }

  /** Idempotent and terminal: aborts outstanding requests and waits for them to settle. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.#shutdown.abort();
    await Promise.allSettled([...this.#inFlight]);
  }
}

/** A response body parsed as JSON, or `undefined` when it is not JSON. */
export async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/** Release the connection behind a response whose body is not needed. */
export async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The verdict is already known; a body that cannot be cancelled changes nothing.
  }
}

/**
 * A name for an error that is safe to log or report: a network error's system code, such as
 * `ECONNREFUSED`, else its class name, else `Error`. Only identifier-shaped names are
 * returned, so a message can never ride along.
 */
export function diagnosticName(error: unknown): string {
  const cause =
    error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined;
  const candidates = [cause?.code, error instanceof Error ? error.name : undefined];
  const found = candidates.find((name) => typeof name === 'string' && SAFE_NAME.test(name));
  return typeof found === 'string' ? found : 'Error';
}

/** `logger` with its failures contained, or a logger that drops everything when absent. */
export function safeLogger(logger?: Logger): Logger {
  if (logger === undefined) return { warn: () => undefined, error: () => undefined };
  return {
    warn: (message) => {
      try {
        logger.warn(message);
      } catch {
        // Diagnostics are best-effort.
      }
    },
    error: (message) => {
      try {
        logger.error(message);
      } catch {
        // Diagnostics are best-effort.
      }
    },
  };
}

/** Whether `value` is an object created by a literal or `Object.create(null)`. */
export function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * JSON with object keys sorted, or `undefined` when `value` holds anything `JSON.stringify`
 * would silently coerce or drop, such as `NaN`, a function, a class instance, or an array
 * element that is `undefined` or a hole. Properties whose value is `undefined` are omitted.
 */
export function canonicalJson(value: unknown): string | undefined {
  const sorted = canonical(value);
  return sorted === UNENCODABLE ? undefined : JSON.stringify(sorted);
}

const UNENCODABLE = Symbol('unencodable');

function canonical(value: unknown): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : UNENCODABLE;
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value as unknown[]) {
      const encoded = canonical(item);
      if (encoded === UNENCODABLE) return UNENCODABLE;
      items.push(encoded);
    }
    return items;
  }
  if (isPlainObject(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      const encoded = canonical(value[key]);
      if (encoded === UNENCODABLE) return UNENCODABLE;
      sorted[key] = encoded;
    }
    return sorted;
  }
  return UNENCODABLE;
}

/** An RFC 6901 JSON pointer to `segments`; the empty path is the empty string. */
export function jsonPointer(segments: readonly string[]): string {
  return segments
    .map((segment) => `/${segment.replaceAll('~', '~0').replaceAll('/', '~1')}`)
    .join('');
}

function finite(value: unknown, name: string, minimum: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ConfigurationError(`${name} must be a finite number`);
  }
  if (value < minimum) throw new ConfigurationError(`${name} must be at least ${minimum}`);
}
