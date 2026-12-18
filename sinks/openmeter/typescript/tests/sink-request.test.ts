import { ConfigurationError } from '@openaudr/audr';
import { describe, expect, it } from 'vitest';

import { OpenMeterSink, VERSION } from '../src/index.js';
import {
  ACCOUNT_ID,
  API_KEY,
  API_URL,
  EVENTS_URL,
  fakeFetch,
  makeSink,
  record,
  records,
  respond,
} from './helpers.js';

const ok = (): Response => respond(204);

describe('OpenMeterSink requests', () => {
  it('encodes an AUDR record into a CloudEvents 1.0 batch request with exact headers', async () => {
    const { fetch, calls } = fakeFetch(ok);
    const rec = record(
      {
        account_id: 'acct_99',
        subscription_id: 'sub_99',
        feature_id: 'chat',
        labels: { region: 'us' },
      },
      {
        timing: { event_time: '2026-09-08T14:00:00.500+02:00' },
        usage: { llm: { input_tokens: 1200, output_tokens: 300, requests: 1 } },
      },
    );

    const result = await makeSink({ fetch }).deliver([rec]);

    expect(result).toEqual({ outcome: 'accepted', rejected: [] });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(EVENTS_URL);
    expect(call?.headers).toEqual({
      Accept: 'application/json',
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/cloudevents-batch+json',
      'User-Agent': `audr-sink-openmeter/${VERSION} (typescript)`,
    });
    expect(call?.events).toHaveLength(1);
    const [event] = call?.events ?? [];
    expect(event).toMatchObject({
      specversion: '1.0',
      id: rec.record_id,
      source: 'audr',
      type: 'audr.record',
      subject: 'acct_99',
      time: '2026-09-08T12:00:00.500Z',
    });
    expect(event?.data.usage__llm__input_tokens).toBe(1200);
    expect(event?.data.usage__llm__output_tokens).toBe(300);
    expect(event?.data.attribution__subscription_id).toBe('sub_99');
    expect(event?.data.attribution__labels__region).toBe('us');
  });

  it('sends bare application/cloudevents-batch+json Content-Type without parameters', async () => {
    const { fetch, calls } = fakeFetch(ok);

    await makeSink({ fetch }).deliver([record()]);

    expect(calls[0]?.headers['Content-Type']).toBe('application/cloudevents-batch+json');
  });

  it('maps subject from any configured attribution field including labels.<key>', async () => {
    const rec = record({
      account_id: 'acct_1',
      subscription_id: 'sub_1',
      user_id: 'usr_1',
      feature_id: 'feat_1',
      labels: { tenant_id: 'tenant_1' },
    });

    for (const [subjectField, expected] of [
      ['account_id', 'acct_1'],
      ['subscription_id', 'sub_1'],
      ['user_id', 'usr_1'],
      ['feature_id', 'feat_1'],
      ['labels.tenant_id', 'tenant_1'],
    ] as const) {
      const { fetch, calls } = fakeFetch(ok);
      await makeSink({ fetch, subjectField }).deliver([rec]);
      expect(calls[0]?.events[0]?.subject).toBe(expected);
    }
  });

  it('omits the Authorization header when apiKey is not configured', async () => {
    const { fetch, calls } = fakeFetch(ok);
    const sink = new OpenMeterSink({
      apiUrl: 'http://localhost:8888',
      allowInsecureHttp: true,
      fetch,
    });

    const result = await sink.deliver([record()]);

    expect(result).toEqual({ outcome: 'accepted', rejected: [] });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers).toEqual({
      Accept: 'application/json',
      'Content-Type': 'application/cloudevents-batch+json',
      'User-Agent': `audr-sink-openmeter/${VERSION} (typescript)`,
    });
    expect('Authorization' in (calls[0]?.headers ?? {})).toBe(false);
  });

  it('applies configured eventType and source, defaulting source to audr regardless of emitter.name', async () => {
    const { fetch: fetch1, calls: calls1 } = fakeFetch(ok);
    await makeSink({
      fetch: fetch1,
      eventType: 'ai.usage',
      source: 'urn:example:router',
    }).deliver([record()]);
    expect(calls1[0]?.events[0]?.type).toBe('ai.usage');
    expect(calls1[0]?.events[0]?.source).toBe('urn:example:router');

    const { fetch: fetch2, calls: calls2 } = fakeFetch(ok);
    const withEmitter = record(
      {},
      { emitter: { component: 'harness', name: 'my-service', version: '1.0.0' } },
    );
    await makeSink({ fetch: fetch2 }).deliver([withEmitter]);
    expect(calls2[0]?.events[0]?.source).toBe('audr');
  });

  it('splits large batches into sequential chunks of at most 100 CloudEvents', async () => {
    const batch = records(250);
    const { fetch, calls } = fakeFetch(ok);

    const result = await makeSink({ fetch }).deliver(batch);

    expect(result).toEqual({ outcome: 'accepted', rejected: [] });
    expect(calls.map((c) => c.events.length)).toEqual([100, 100, 50]);
    expect(calls.flatMap((c) => c.events.map((e) => e.id))).toEqual(batch.map((r) => r.record_id));
  });

  it('sends no HTTP request for an empty batch or a batch with only rejected records', async () => {
    const { fetch, calls } = fakeFetch(ok);
    const sink = makeSink({ fetch });

    expect(await sink.deliver([])).toEqual({ outcome: 'accepted', rejected: [] });

    const missing = record({ account_id: undefined });
    expect(await sink.deliver([missing])).toEqual({
      outcome: 'accepted',
      rejected: [{ recordId: missing.record_id, detail: 'missing_subject' }],
    });
    expect(calls).toHaveLength(0);
  });

  it('validates eventType, subjectField and source at construction', () => {
    const base = { apiUrl: API_URL, apiKey: API_KEY };
    expect(() => new OpenMeterSink({ ...base, eventType: '' })).toThrow(ConfigurationError);
    expect(() => new OpenMeterSink({ ...base, eventType: ' padded ' })).toThrow(ConfigurationError);
    expect(() => new OpenMeterSink({ ...base, subjectField: 'invalid' as never })).toThrow(
      ConfigurationError,
    );
    expect(() => new OpenMeterSink({ ...base, subjectField: 'labels.' })).toThrow(
      ConfigurationError,
    );
    expect(() => new OpenMeterSink({ ...base, source: '' })).toThrow(ConfigurationError);
    expect(() => new OpenMeterSink({ ...base, source: 'has space' })).toThrow(ConfigurationError);
    expect(() => new OpenMeterSink({ ...base, source: ':missing-scheme' })).toThrow(
      ConfigurationError,
    );
    expect(() => new OpenMeterSink({ ...base, source: '1abc:foo' })).toThrow(ConfigurationError);
    expect(() => new OpenMeterSink({ ...base, source: 'foo%ZZ' })).toThrow(ConfigurationError);
    expect(() => new OpenMeterSink({ ...base, source: 'http://[::1' })).toThrow(ConfigurationError);
    expect(() => new OpenMeterSink({ ...base, source: 'http://example.test:abc' })).toThrow(
      ConfigurationError,
    );
    expect(() => new OpenMeterSink({ ...base, source: 'custom://example.test%20/v1' })).toThrow(
      ConfigurationError,
    );
    expect(new OpenMeterSink(base).toString()).toBe(`OpenMeterSink(endpoint=${EVENTS_URL})`);
    expect(ACCOUNT_ID).toBe('customer-42');
  });
});
