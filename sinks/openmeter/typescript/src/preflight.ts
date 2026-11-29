/**
 * Local processing of a batch before anything is sent: each record becomes one CloudEvent or
 * a rejection that names its cause. Every record is judged on its own, so one unusable record
 * never keeps the rest from being delivered; OpenMeter refuses a batch request whole when any
 * event breaks the CloudEvents schema, so those rules are applied here first.
 */
import { type AudrRecord, type RejectedRecord } from '@openaudr/audr';

import {
  type CloudEvent,
  createEvent,
  extractSubject,
  InvalidEventError,
  resolveSource,
  type SubjectField,
} from './event.js';
import { flattenRecord } from './flatten.js';

export interface PreflightConfig {
  readonly eventType: string;
  readonly subjectField: SubjectField;
  readonly source: string | undefined;
}

export interface Preflight {
  /** One CloudEvent per distinct `record_id`, in batch order. */
  readonly events: readonly CloudEvent[];
  /** One entry per rejected `record_id`. */
  readonly rejected: readonly RejectedRecord[];
}

/**
 * Encode `batch`.
 *
 * A record that repeats an earlier one byte for byte shares that record's event, so one
 * outcome answers both. Records that share a `record_id` but differ in content are all
 * rejected: OpenMeter de-duplicates on `(source, id)` and discards later events with the same
 * key, so sending either would silently drop the other.
 */
export function preflight(batch: readonly AudrRecord[], config: PreflightConfig): Preflight {
  const events = new Map<string, { readonly event: CloudEvent; readonly body: string }>();
  const rejected = new Map<string, string>();
  const reject = (id: string, detail: string): void => {
    events.delete(id);
    if (!rejected.has(id)) rejected.set(id, detail);
  };

  for (const record of batch) {
    const id = record.record_id;
    let event: CloudEvent;
    try {
      event = encode(record, config);
    } catch (error) {
      // Any other error means the record lacks the structure the encoder reads.
      reject(id, error instanceof InvalidEventError ? error.message : 'unencodable_record');
      continue;
    }
    if (rejected.has(id)) continue;
    const body = JSON.stringify(event);
    const earlier = events.get(id);
    if (earlier === undefined) events.set(id, { event, body });
    else if (earlier.body !== body) reject(id, 'duplicate_record_id');
  }

  return {
    events: [...events.values()].map(({ event }) => event),
    rejected: [...rejected].map(([recordId, detail]) => ({ recordId, detail })),
  };
}

function encode(record: AudrRecord, config: PreflightConfig): CloudEvent {
  // OpenMeter ingestion is append-only: an event cannot be replaced or voided once accepted,
  // so a restatement has no home.
  if (record.corrects !== undefined) throw new InvalidEventError('unsupported_correction');
  return createEvent({
    id: record.record_id,
    source: resolveSource(record.emitter?.name, config.source),
    type: config.eventType,
    subject: extractSubject(record.attribution, config.subjectField),
    eventTime: record.timing.event_time,
    data: flattenRecord(record),
  });
}
