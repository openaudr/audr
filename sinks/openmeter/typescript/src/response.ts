/**
 * Interpretation of OpenMeter's responses: which class an HTTP status belongs to, and which
 * events a `400` Problem Details body names. OpenMeter validates a CloudEvents batch request
 * as a unit and answers `400` with RFC 7807 Problem Details (`extensions.validationErrors` or
 * an OpenAPI `detail` naming `Error at "/<index>/<field>"`). Nothing from a response body is
 * ever surfaced: details are rebuilt from allowlisted CloudEvents field names.
 */
import { isTransient } from './retry.js';

export type StatusClass =
  | 'accepted'
  | 'unconfirmed'
  | 'invalid'
  | 'credential'
  | 'forbidden'
  | 'not_found'
  | 'too_large'
  | 'transient'
  | 'permanent';

/**
 * Classify an HTTP status. OpenMeter documents `204 No Content` as success for
 * `POST /api/v1/events`. Another `2xx` neither confirms nor refuses the events.
 */
export function classifyStatus(status: number): StatusClass {
  if (status === 204) return 'accepted';
  if (status >= 200 && status < 300) return 'unconfirmed';
  if (status === 400) return 'invalid';
  if (status === 401) return 'credential';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 413) return 'too_large';
  return isTransient(status) ? 'transient' : 'permanent';
}

export interface InvalidEvent {
  /** The event's position in the request array. */
  readonly index: number;
  /** A value-free detail built from allowlisted CloudEvents field names. */
  readonly detail: string;
}

const FIELDS = new Set(['specversion', 'id', 'source', 'type', 'subject', 'time', 'data']);
// `0.subject`, `/0/subject`, `0.data.foo`, `/1`
const VALIDATION_FIELD = /^\/?(0|[1-9]\d*)(?:[./]([A-Za-z]+))?(?:[./].*)?$/;
// kin-openapi Problem Details detail string: `Error at "/1/subject"` or `Error at "/0"`
const DETAIL_PATH = /Error at "\/(0|[1-9]\d*)(?:\/([A-Za-z]+))?(?:\/[^"]*)?"/g;

/**
 * Read a `400` RFC 7807 Problem Details body into the events it refuses, or `undefined` when
 * it cannot be trusted.
 *
 * A body is trusted only when every named index falls inside the request (`0 <= index < eventCount`).
 * Anything ambiguous returns `undefined` so the sink never drops an event on a guess. An event
 * named more than once keeps the first field named.
 */
export function parseValidationErrors(
  body: unknown,
  eventCount: number,
): readonly InvalidEvent[] | undefined {
  if (!isObject(body)) return undefined;

  const fromExtensions = parseExtensions(body.extensions, eventCount);
  if (fromExtensions !== undefined) return fromExtensions;

  if (typeof body.detail === 'string') {
    return parseDetail(body.detail, eventCount);
  }
  return undefined;
}

function parseExtensions(
  extensions: unknown,
  eventCount: number,
): readonly InvalidEvent[] | undefined {
  if (!isObject(extensions) || !Array.isArray(extensions.validationErrors)) return undefined;
  const entries = extensions.validationErrors as unknown[];
  if (entries.length === 0) return undefined;

  const invalid = new Map<number, string>();
  for (const entry of entries) {
    if (!isObject(entry) || typeof entry.field !== 'string') return undefined;
    const match = VALIDATION_FIELD.exec(entry.field);
    if (match === null) return undefined;
    const index = Number(match[1]);
    if (index >= eventCount) return undefined;
    const field = match[2];
    if (!invalid.has(index)) {
      invalid.set(index, buildDetail(field));
    }
  }
  return toSorted(invalid);
}

function parseDetail(detail: string, eventCount: number): readonly InvalidEvent[] | undefined {
  const invalid = new Map<number, string>();
  for (const [, position = '', field] of detail.matchAll(DETAIL_PATH)) {
    const index = Number(position);
    if (index >= eventCount) return undefined;
    if (!invalid.has(index)) {
      invalid.set(index, buildDetail(field));
    }
  }
  return invalid.size === 0 ? undefined : toSorted(invalid);
}

function buildDetail(field: string | undefined): string {
  return field !== undefined && FIELDS.has(field) ? `invalid_event:${field}` : 'invalid_event';
}

function toSorted(invalid: Map<number, string>): readonly InvalidEvent[] {
  return [...invalid]
    .map(([index, detail]) => ({ index, detail }))
    .sort((a, b) => a.index - b.index);
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
