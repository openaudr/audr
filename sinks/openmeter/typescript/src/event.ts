/**
 * The OpenMeter CloudEvents 1.0 envelope and its validation rules. OpenMeter ingests
 * CloudEvents over `POST /api/v1/events`, de-duplicates on `(source, id)`, aggregates meters
 * by `subject` and `type`, and evaluates meter value/group-by JSONPaths against `data`.
 */
import { type Attribution } from '@openaudr/audr';

/** A scalar value carried inside a CloudEvent's flattened `data` object. */
export type DataValue = string | number | boolean;

/**
 * Which AUDR attribution field populates the CloudEvent `subject`.
 *
 * Defaults to `'account_id'`. Prefix a custom label key with `'labels.'` (for example
 * `'labels.tenant_id'`) to read from `attribution.labels`.
 */
export type SubjectField =
  'account_id' | 'subscription_id' | 'user_id' | 'feature_id' | `labels.${string}`;

/** One CloudEvents 1.0 event sent to OpenMeter's `POST /api/v1/events` endpoint. */
export interface CloudEvent {
  readonly specversion: '1.0';
  readonly id: string;
  readonly source: string;
  readonly type: string;
  readonly subject: string;
  /** An RFC 3339 UTC instant with millisecond precision, such as `2026-10-29T12:00:00.000Z`. */
  readonly time: string;
  readonly data: Readonly<Record<string, DataValue>>;
}

export interface EventFields {
  readonly id: string;
  readonly source: string;
  readonly type: string;
  readonly subject: string | undefined;
  /** An RFC 3339 instant. */
  readonly eventTime: string;
  readonly data: Readonly<Record<string, DataValue>>;
}

export const CLOUDEVENTS_SPEC_VERSION = '1.0' as const;
export const DEFAULT_EVENT_TYPE = 'audr.record';
export const DEFAULT_SUBJECT_FIELD: SubjectField = 'account_id';
export const DEFAULT_SOURCE = 'audr';
export const MAX_ATTRIBUTE_LENGTH = 255;

const DIRECT_SUBJECT_FIELDS = new Set<string>([
  'account_id',
  'subscription_id',
  'user_id',
  'feature_id',
]);
const LABELS_PREFIX = 'labels.';
// RFC 3986 URI-reference allowed characters (unreserved, gen-delims, sub-delims, pct-encoded).
const URI_REFERENCE_CHARS = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/;
const INVALID_PERCENT_ENCODING = /%(?![0-9A-Fa-f]{2})/;
const URI_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*$/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * A record cannot become a valid CloudEvent. The message is the rejection detail: a stable code,
 * followed by a JSON pointer where a field is at fault, and never a field value.
 */
export class InvalidEventError extends Error {
  override readonly name: string = 'InvalidEventError';
}

/** Build an immutable CloudEvent from `fields`, throwing `InvalidEventError` on a rule it breaks. */
export function createEvent(fields: EventFields): CloudEvent {
  const { id, source, type, subject } = fields;
  if (!isEventType(type)) throw new InvalidEventError('invalid_event_type');
  if (!isSource(source)) throw new InvalidEventError('invalid_source');
  if (subject === undefined || (typeof subject === 'string' && subject.trim() === '')) {
    throw new InvalidEventError('missing_subject');
  }
  if (!isSubject(subject)) throw new InvalidEventError('invalid_subject');
  if (!isId(id)) throw new InvalidEventError('invalid_field:/record_id');
  const time = formatTimestamp(fields.eventTime);
  validateData(fields.data);
  return Object.freeze({
    specversion: CLOUDEVENTS_SPEC_VERSION,
    id,
    source,
    type,
    subject,
    time,
    data: Object.freeze({ ...fields.data }),
  });
}

/**
 * Whether `type` is a valid CloudEvent `type`. OpenMeter meters match `type` exactly, so a
 * stray space silently stops metering.
 */
export function isEventType(type: unknown): type is string {
  return (
    typeof type === 'string' &&
    type !== '' &&
    type === type.trim() &&
    type.length <= MAX_ATTRIBUTE_LENGTH &&
    !hasControlChar(type)
  );
}

/**
 * Whether `source` is a valid CloudEvent `source` URI-reference (RFC 3986) that OpenMeter's
 * Go `net/url.Parse` accepts: non-empty, at most 255 characters, valid URI-reference characters
 * and percent-escapes, valid scheme or colon-free first relative segment, and a valid URL
 * authority when present.
 */
export function isSource(source: unknown): source is string {
  if (typeof source !== 'string' || source === '' || source.length > MAX_ATTRIBUTE_LENGTH) {
    return false;
  }
  if (!URI_REFERENCE_CHARS.test(source) || INVALID_PERCENT_ENCODING.test(source)) return false;
  const hash = source.indexOf('#');
  if (hash !== -1 && source.includes('#', hash + 1)) return false;

  const firstDelim = source.search(/[/?#]/);
  const head = firstDelim === -1 ? source : source.slice(0, firstDelim);
  const colon = head.indexOf(':');
  if (colon !== -1 && !URI_SCHEME.test(head.slice(0, colon))) return false;

  try {
    const parsed = new URL(source, 'https://example.invalid');
    // Go's net/url.Parse rejects percent-escapes in non-IPv6 host names even on custom schemes.
    if (parsed.hostname.includes('%')) return false;
  } catch {
    return false;
  }
  return true;
}

/** Whether `field` names a supported AUDR attribution field or `labels.<key>`. */
export function isSubjectField(field: unknown): field is SubjectField {
  if (typeof field !== 'string') return false;
  if (DIRECT_SUBJECT_FIELDS.has(field)) return true;
  if (!field.startsWith(LABELS_PREFIX)) return false;
  const labelKey = field.slice(LABELS_PREFIX.length);
  return labelKey !== '' && labelKey === labelKey.trim() && !hasControlChar(labelKey);
}

function isLabelField(field: SubjectField): field is `labels.${string}` {
  return field.startsWith(LABELS_PREFIX);
}

/** Extract the configured subject value from a record's `attribution` block. */
export function extractSubject(
  attribution: Attribution | undefined,
  field: SubjectField,
): string | undefined {
  if (attribution === undefined) return undefined;
  if (isLabelField(field)) {
    const labels = attribution.labels;
    if (labels === undefined) return undefined;
    const key = field.slice(LABELS_PREFIX.length);
    return Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : undefined;
  }
  switch (field) {
    case 'account_id':
      return attribution.account_id;
    case 'subscription_id':
      return attribution.subscription_id;
    case 'user_id':
      return attribution.user_id;
    case 'feature_id':
      return attribution.feature_id;
    default: {
      const unhandled: never = field;
      throw new Error(`unhandled subjectField ${String(unhandled)}`);
    }
  }
}

/**
 * Convert an RFC 3339 instant to deterministic UTC ISO-8601 form. OpenMeter defaults a missing
 * `time` to ingest time, so the sink always sends the record's timestamp and resends identical
 * bytes on retry.
 */
export function formatTimestamp(eventTime: string): string {
  const milliseconds = typeof eventTime === 'string' ? Date.parse(eventTime) : Number.NaN;
  if (!Number.isInteger(milliseconds)) throw new InvalidEventError('invalid_timestamp');
  const iso = new Date(milliseconds).toISOString();
  if (!/^\d{4}-/.test(iso)) throw new InvalidEventError('invalid_timestamp');
  return iso;
}

function isSubject(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value === value.trim() &&
    value.length <= MAX_ATTRIBUTE_LENGTH &&
    !hasControlChar(value)
  );
}

function isId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value === value.trim() &&
    value.length <= MAX_ATTRIBUTE_LENGTH &&
    !hasControlChar(value)
  );
}

function validateData(data: unknown): void {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new InvalidEventError('unencodable_field:/data');
  }
  for (const [name, value] of Object.entries(data)) {
    const encodable =
      name !== '' &&
      (typeof value === 'string' ||
        typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value)));
    if (!encodable) throw new InvalidEventError(`unencodable_field:${pointer(['data', name])}`);
  }
}

/** A JSON pointer (RFC 6901) for `segments`. */
export function pointer(segments: readonly string[]): string {
  return segments
    .map((segment) => `/${segment.replaceAll('~', '~0').replaceAll('/', '~1')}`)
    .join('');
}
