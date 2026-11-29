import { assertSinkContract } from '@openaudr/audr/testing';
import { describe, expect, it, vi } from 'vitest';

import { OpenMeterSink } from '../src/index.js';
import {
  API_KEY,
  API_URL,
  fakeFetch,
  hangingFetch,
  makeSink,
  record,
  recordingLogger,
  records,
  respond,
  settle,
  validationExtensions,
} from './helpers.js';

const ok = (): Response => respond(204);

/** A response that fails when the sink reads its status, as a defect in the sink would. */
function brokenResponse(): Response {
  return Object.defineProperty(respond(204), 'status', {
    get: (): number => {
      throw new TypeError('unexpected');
    },
  });
}

describe('OpenMeterSink lifecycle', () => {
  it('satisfies the sink contract with routable records', async () => {
    const sink = makeSink({ fetch: fakeFetch(ok).fetch });

    await assertSinkContract(sink, { records: [record(), record(), record()] });
  });

  it('satisfies the sink contract with the default records, which have no account_id', async () => {
    await assertSinkContract(makeSink({ fetch: fakeFetch(ok).fetch }));
  });

  it('is terminal and idempotent once closed', async () => {
    const { fetch, calls } = fakeFetch(ok);
    const sink = makeSink({ fetch });
    await sink.deliver([record()]);

    await sink.close();
    await sink.close();

    expect(await sink.deliver([record()])).toEqual({ outcome: 'closed' });
    expect(calls).toHaveLength(1);
  });

  it('refuses a batch of unusable records once closed', async () => {
    const sink = makeSink({ fetch: fakeFetch(ok).fetch });
    await sink.close();

    expect(await sink.deliver([record({ account_id: undefined })])).toEqual({
      outcome: 'closed',
    });
  });

  it('reports closed, not a transport failure, when closed mid-request', async () => {
    const logger = recordingLogger();
    const sink = makeSink({ fetch: hangingFetch(), logger });
    const pending = sink.deliver([record()]);
    await settle();

    await sink.close();

    expect(await pending).toEqual({ outcome: 'closed' });
    expect(logger.lines).toEqual([
      'warn: audr-sink-openmeter: the sink is closed; batch not delivered',
    ]);
  });

  it('stops waiting for a retry when closed during backoff', async () => {
    const { fetch, calls } = fakeFetch(() => respond(503, undefined, { 'Retry-After': '60' }));
    const sink = makeSink({ fetch, retry: { maxBackoffMs: 60_000 } });
    const pending = sink.deliver([record()]);
    await settle();

    await sink.close();

    expect(await pending).toEqual({ outcome: 'closed' });
    expect(calls).toHaveLength(1);
  });

  it('keeps what an earlier chunk settled when closed during a later chunk', async () => {
    const batch = records(150);
    const answering = fakeFetch(ok).fetch;
    const hanging = hangingFetch();
    let count = 0;
    const sink = makeSink({
      fetch: (input, init) => (count++ === 0 ? answering(input, init) : hanging(input, init)),
    });
    const pending = sink.deliver(batch);
    await settle();

    await sink.close();

    expect(await pending).toEqual({
      outcome: 'accepted',
      rejected: [],
      unknown: batch.slice(100).map((entry) => entry.record_id),
    });
  });

  it('reports closed when the sink closes while a 400 body is being read', async () => {
    let fail!: (reason: Error) => void;
    const body = new ReadableStream({
      start(controller) {
        fail = (reason) => {
          controller.error(reason);
        };
      },
    });
    const sink = makeSink({ fetch: fakeFetch(() => new Response(body, { status: 400 })).fetch });
    const pending = sink.deliver([record()]);
    await settle();

    await sink.close();
    fail(new Error('aborted'));

    expect(await pending).toEqual({ outcome: 'closed' });
  });

  describe('caller abort', () => {
    it('stops promptly, names the records unknown and leaves the sink open', async () => {
      const batch = records(3);
      let hang = true;
      const hanging = hangingFetch();
      const sink = makeSink({
        fetch: (input, init) => (hang ? hanging(input, init) : Promise.resolve(ok())),
      });
      const abort = new AbortController();
      const pending = sink.deliver(batch, { signal: abort.signal });
      await settle();

      abort.abort();

      expect(await pending).toEqual({
        outcome: 'accepted',
        rejected: [],
        unknown: batch.map((entry) => entry.record_id),
      });
      hang = false;
      expect(await sink.deliver([record()])).toEqual({ outcome: 'accepted', rejected: [] });
    });

    it('sends nothing for an already-aborted signal and logs the abort', async () => {
      const batch = records(2);
      const logger = recordingLogger();
      const { fetch, calls } = fakeFetch(ok);

      const result = await makeSink({ fetch, logger }).deliver(batch, {
        signal: AbortSignal.abort(),
      });

      expect(calls).toHaveLength(0);
      expect(result).toEqual({
        outcome: 'accepted',
        rejected: [],
        unknown: batch.map((entry) => entry.record_id),
      });
      expect(logger.lines).toEqual([
        'warn: audr-sink-openmeter: delivery was aborted by the caller',
      ]);
    });

    it('stops waiting during retry backoff when aborted', async () => {
      const batch = records(2);
      const { fetch, calls } = fakeFetch(() => respond(503, undefined, { 'Retry-After': '60' }));
      const sink = makeSink({ fetch, retry: { maxBackoffMs: 60_000 } });
      const abort = new AbortController();
      const pending = sink.deliver(batch, { signal: abort.signal });
      await settle();

      abort.abort();

      expect(await pending).toEqual({
        outcome: 'accepted',
        rejected: [],
        unknown: batch.map((entry) => entry.record_id),
      });
      expect(calls).toHaveLength(1);
    });
  });

  describe('failures and diagnostics', () => {
    it('reports an unexpected error before sending as a permanent failure', async () => {
      const logger = recordingLogger();
      const sink = makeSink({ logger });

      const result = await sink.deliver(null as never);

      expect(result).toEqual({ outcome: 'permanent_failure', detail: 'internal_error' });
      expect(logger.lines).toEqual([
        'error: audr-sink-openmeter: delivery failed unexpectedly (TypeError)',
      ]);
    });

    it('keeps outcomes from a 400 salvage pass when the resend throws unexpectedly', async () => {
      const batch = records(3);
      const logger = recordingLogger();
      const { fetch } = fakeFetch((_call, index) =>
        index === 0 ? validationExtensions('0.subject') : brokenResponse(),
      );

      const result = await makeSink({ fetch, logger }).deliver(batch);

      expect(result).toEqual({
        outcome: 'accepted',
        rejected: [{ recordId: batch[0]!.record_id, detail: 'invalid_event:subject' }],
        unknown: [batch[1]!.record_id, batch[2]!.record_id],
      });
      expect(logger.lines).toContain(
        'error: audr-sink-openmeter: delivery failed unexpectedly (TypeError)',
      );
    });

    it('is not disturbed by a logger that throws', async () => {
      const logger = {
        warn: vi.fn(() => {
          throw new Error('warn failed');
        }),
        error: vi.fn(() => {
          throw new Error('error failed');
        }),
      };

      const authSink = makeSink({ fetch: fakeFetch(() => respond(401)).fetch, logger });
      const sizeSink = makeSink({ fetch: fakeFetch(() => respond(413)).fetch, logger });

      expect(await authSink.deliver([record()])).toEqual({
        outcome: 'permanent_failure',
        detail: 'auth',
      });
      expect(await sizeSink.deliver([record()])).toEqual({
        outcome: 'permanent_failure',
        detail: 'payload_too_large',
      });
      expect(logger.error).toHaveBeenCalledOnce();
      expect(logger.warn).toHaveBeenCalledOnce();
    });

    it('logs nothing without a logger', async () => {
      const spies = [vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')];
      const sink = new OpenMeterSink({
        apiUrl: API_URL,
        apiKey: API_KEY,
        fetch: fakeFetch(() => respond(401)).fetch,
      });

      await sink.deliver([record()]);
      await sink.close();

      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    });

    it('uses global fetch by default, which tests block', async () => {
      const sink = new OpenMeterSink({
        apiUrl: API_URL,
        apiKey: API_KEY,
        retry: { maxAttempts: 1 },
      });

      expect(await sink.deliver([record()])).toEqual({
        outcome: 'retryable_failure',
        detail: 'LiveNetworkBlocked',
      });
      expect(globalThis.fetch).toHaveBeenCalledOnce();
    });
  });
});
