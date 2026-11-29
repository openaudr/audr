import { describe, expect, it } from 'vitest';

import {
  fakeFetch,
  makeSink,
  problemDetail,
  record,
  recordingLogger,
  records,
  respond,
  validationExtensions,
} from './helpers.js';

const ok = (): Response => respond(204);

describe('OpenMeterSink responses', () => {
  it('treats 2xx other than 204 as unconfirmed and reports events unknown without retry', async () => {
    const batch = records(2);
    const logger = recordingLogger();
    const { fetch, calls } = fakeFetch(() => respond(200));

    const result = await makeSink({ fetch, logger }).deliver(batch);

    expect(calls).toHaveLength(1);
    expect(result).toEqual({
      outcome: 'accepted',
      rejected: [],
      unknown: batch.map((r) => r.record_id),
    });
    expect(logger.lines).toEqual([
      'warn: audr-sink-openmeter: OpenMeter answered without confirming the events; they are unknown (status=200)',
    ]);
  });

  it.each([
    [401, 'auth', 'error:'],
    [403, 'forbidden', 'error:'],
    [404, 'not_found', 'error:'],
    [413, 'payload_too_large', 'warn:'],
    [302, 'http_302', 'warn:'],
    [422, 'http_422', 'warn:'],
  ] as const)(
    'reports HTTP %d as permanent failure with detail %s',
    async (status, detail, level) => {
      const logger = recordingLogger();
      const { fetch, calls } = fakeFetch(() => respond(status));

      const result = await makeSink({ fetch, logger }).deliver([record()]);

      expect(calls).toHaveLength(1);
      expect(result).toEqual({ outcome: 'permanent_failure', detail });
      expect(logger.lines[0]?.startsWith(level)).toBe(true);
    },
  );

  it('rejects events named in 400 Problem Details extensions and resends survivors', async () => {
    const batch = records(3);
    const { fetch, calls } = fakeFetch((_call, index) =>
      index === 0 ? validationExtensions('1.subject') : ok(),
    );

    const result = await makeSink({ fetch }).deliver(batch);

    expect(calls).toHaveLength(2);
    expect(calls[1]?.events.map((e) => e.id)).toEqual([batch[0]?.record_id, batch[2]?.record_id]);
    expect(result).toEqual({
      outcome: 'accepted',
      rejected: [{ recordId: batch[1]!.record_id, detail: 'invalid_event:subject' }],
    });
  });

  it('rejects events named in 400 kin-openapi detail string and resends survivors', async () => {
    const batch = records(3);
    const { fetch, calls } = fakeFetch((_call, index) =>
      index === 0 ? problemDetail('/0/time', '/2/data/tokens') : ok(),
    );

    const result = await makeSink({ fetch }).deliver(batch);

    expect(calls).toHaveLength(2);
    expect(calls[1]?.events.map((e) => e.id)).toEqual([batch[1]?.record_id]);
    expect(result).toEqual({
      outcome: 'accepted',
      rejected: [
        { recordId: batch[0]!.record_id, detail: 'invalid_event:time' },
        { recordId: batch[2]!.record_id, detail: 'invalid_event:data' },
      ],
    });
  });

  it('fails permanently when a 400 body cannot be matched to the request', async () => {
    const batch = records(2);
    const { fetch, calls } = fakeFetch(() => respond(400, { detail: 'malformed json' }));

    const result = await makeSink({ fetch }).deliver(batch);

    expect(calls).toHaveLength(1);
    expect(result).toEqual({ outcome: 'permanent_failure', detail: 'http_400' });
  });

  it('bounds 400 salvage passes to three resends and reports survivors unknown', async () => {
    const batch = records(5);
    const { fetch, calls } = fakeFetch(() => validationExtensions('0.subject'));

    const result = await makeSink({ fetch }).deliver(batch);

    expect(calls).toHaveLength(4);
    expect(result).toEqual({
      outcome: 'accepted',
      rejected: [
        { recordId: batch[0]!.record_id, detail: 'invalid_event:subject' },
        { recordId: batch[1]!.record_id, detail: 'invalid_event:subject' },
        { recordId: batch[2]!.record_id, detail: 'invalid_event:subject' },
      ],
      unknown: [batch[3]!.record_id, batch[4]!.record_id],
    });
  });

  it('preserves settled chunks when a later chunk fails permanently or transiently', async () => {
    const batch = records(250);
    const { fetch: fetchPerm } = fakeFetch((_call, index) => (index === 0 ? ok() : respond(413)));

    const perm = await makeSink({ fetch: fetchPerm }).deliver(batch);
    expect(perm).toEqual({
      outcome: 'accepted',
      rejected: batch.slice(100, 200).map((r) => ({
        recordId: r.record_id,
        detail: 'payload_too_large',
      })),
      unknown: batch.slice(200).map((r) => r.record_id),
    });

    const { fetch: fetchRetry } = fakeFetch((_call, index) => (index === 0 ? ok() : respond(503)));
    const retryable = await makeSink({ fetch: fetchRetry, retry: { maxAttempts: 1 } }).deliver(
      batch,
    );
    expect(retryable).toEqual({
      outcome: 'accepted',
      rejected: [],
      unknown: batch.slice(100).map((r) => r.record_id),
    });
  });
});
