import { describe, expect, it } from 'vitest';

import {
  createEvent,
  DEFAULT_SOURCE,
  extractSubject,
  formatTimestamp,
  InvalidEventError,
  isEventType,
  isSource,
  isSubjectField,
  pointer,
} from '../src/event.js';

describe('createEvent', () => {
  const valid = {
    id: '01J8ZQ8Y2K3M4N5P6Q7R8S9T0V',
    source: 'my-harness',
    type: 'audr.record',
    subject: 'acct_42',
    eventTime: '2026-09-08T12:00:00.000Z',
    data: { usage__llm__input_tokens: 1200, flag: true, provider: 'anthropic' },
  };

  it('builds a frozen CloudEvents 1.0 object', () => {
    const event = createEvent(valid);

    expect(event).toEqual({
      specversion: '1.0',
      id: valid.id,
      source: 'my-harness',
      type: 'audr.record',
      subject: 'acct_42',
      time: '2026-09-08T12:00:00.000Z',
      data: valid.data,
    });
    expect(Object.isFrozen(event)).toBe(true);
    expect(Object.isFrozen(event.data)).toBe(true);
  });

  it('normalises offset timestamps to deterministic UTC', () => {
    const event = createEvent({ ...valid, eventTime: '2026-09-08T14:00:00.123+02:00' });
    expect(event.time).toBe('2026-09-08T12:00:00.123Z');
  });

  it('rejects missing or invalid envelope attributes with value-free codes', () => {
    expect(() => createEvent({ ...valid, type: '' })).toThrow(
      new InvalidEventError('invalid_event_type'),
    );
    expect(() => createEvent({ ...valid, source: 'has space' })).toThrow(
      new InvalidEventError('invalid_source'),
    );
    expect(() => createEvent({ ...valid, subject: undefined })).toThrow(
      new InvalidEventError('missing_subject'),
    );
    expect(() => createEvent({ ...valid, subject: '   ' })).toThrow(
      new InvalidEventError('missing_subject'),
    );
    expect(() => createEvent({ ...valid, subject: ' padded ' })).toThrow(
      new InvalidEventError('invalid_subject'),
    );
    expect(() => createEvent({ ...valid, subject: 'bad\nline' })).toThrow(
      new InvalidEventError('invalid_subject'),
    );
    expect(() => createEvent({ ...valid, id: '' })).toThrow(
      new InvalidEventError('invalid_field:/record_id'),
    );
    expect(() => createEvent({ ...valid, id: ' id ' })).toThrow(
      new InvalidEventError('invalid_field:/record_id'),
    );
    expect(() => createEvent({ ...valid, eventTime: 'not-a-time' })).toThrow(
      new InvalidEventError('invalid_timestamp'),
    );
    expect(() => createEvent({ ...valid, data: null as never })).toThrow(
      new InvalidEventError('unencodable_field:/data'),
    );
    expect(() => createEvent({ ...valid, data: { '': 'bad' } })).toThrow(
      new InvalidEventError('unencodable_field:/data/'),
    );
    expect(() => createEvent({ ...valid, data: { x: Number.NaN } })).toThrow(
      new InvalidEventError('unencodable_field:/data/x'),
    );
  });
});

describe('validators and extractors', () => {
  it('validates eventType', () => {
    expect(isEventType('audr.record')).toBe(true);
    expect(isEventType('ai.tokens')).toBe(true);
    expect(isEventType('a'.repeat(256))).toBe(true);
    expect(isEventType('')).toBe(false);
    expect(isEventType(' audr.record')).toBe(false);
    expect(isEventType('audr\trecord')).toBe(false);
    expect(isEventType(123)).toBe(false);
  });

  it('accepts 256-character subjects per the AUDR label value limit', () => {
    const subject = 'a'.repeat(256);
    const event = createEvent({
      id: '01J8ZQ8Y2K3M4N5P6Q7R8S9T0V',
      source: 'audr',
      type: 'audr.record',
      subject,
      eventTime: '2026-09-08T12:00:00.000Z',
      data: {},
    });
    expect(event.subject).toBe(subject);
  });

  it('validates source URI-reference against RFC 3986 and Go net/url.Parse rules', () => {
    expect(DEFAULT_SOURCE).toBe('audr');
    expect(isSource('audr')).toBe(true);
    expect(isSource('@audr/openrouter')).toBe(true);
    expect(isSource('urn:openaudr:gateway')).toBe(true);
    expect(isSource('https://api.example.test/agents')).toBe(true);
    expect(isSource('/services/billing')).toBe(true);
    expect(isSource('./a:b')).toBe(true);
    expect(isSource('a%20b')).toBe(true);
    expect(isSource('http://[::1]:8080/v1')).toBe(true);
    expect(isSource('//example.test/path')).toBe(true);
    expect(isSource('a'.repeat(256))).toBe(true);
    expect(isSource('')).toBe(false);
    expect(isSource('my service')).toBe(false);
    expect(isSource('bad\x00source')).toBe(false);
    expect(isSource(':missing-scheme')).toBe(false);
    expect(isSource('://missing-scheme')).toBe(false);
    expect(isSource('1abc:foo')).toBe(false);
    expect(isSource('a_b:c')).toBe(false);
    expect(isSource('100%')).toBe(false);
    expect(isSource('foo%2')).toBe(false);
    expect(isSource('foo%ZZ')).toBe(false);
    expect(isSource('http://[::1')).toBe(false);
    expect(isSource('http://example.test:abc')).toBe(false);
    expect(isSource('custom://example.test%20/path')).toBe(false);
    expect(isSource('a#b#c')).toBe(false);
    expect(isSource('a\\b')).toBe(false);
  });

  it('validates subjectField and extracts values safely', () => {
    expect(isSubjectField('account_id')).toBe(true);
    expect(isSubjectField('subscription_id')).toBe(true);
    expect(isSubjectField('user_id')).toBe(true);
    expect(isSubjectField('feature_id')).toBe(true);
    expect(isSubjectField('labels.tenant_id')).toBe(true);
    expect(isSubjectField('labels.')).toBe(false);
    expect(isSubjectField('labels. padded')).toBe(false);
    expect(isSubjectField('labels.bad\nkey')).toBe(false);
    expect(isSubjectField('environment')).toBe(false);
    expect(isSubjectField(null)).toBe(false);

    const attribution = {
      environment: 'production' as const,
      account_id: 'acct_1',
      subscription_id: 'sub_1',
      user_id: 'usr_1',
      feature_id: 'feat_1',
      labels: { tenant_id: 't_1' },
    };

    expect(extractSubject(attribution, 'account_id')).toBe('acct_1');
    expect(extractSubject(attribution, 'subscription_id')).toBe('sub_1');
    expect(extractSubject(attribution, 'user_id')).toBe('usr_1');
    expect(extractSubject(attribution, 'feature_id')).toBe('feat_1');
    expect(extractSubject(attribution, 'labels.tenant_id')).toBe('t_1');
    expect(extractSubject(attribution, 'labels.missing')).toBeUndefined();
    expect(extractSubject(attribution, 'labels.toString')).toBeUndefined();
    expect(extractSubject({ environment: 'test' }, 'labels.tenant_id')).toBeUndefined();
    expect(extractSubject(undefined, 'account_id')).toBeUndefined();
  });

  it('rejects out-of-range years in formatTimestamp', () => {
    expect(() => formatTimestamp('+010000-01-01T00:00:00.000Z')).toThrow(
      new InvalidEventError('invalid_timestamp'),
    );
    expect(() => formatTimestamp('-000001-01-01T00:00:00.000Z')).toThrow(
      new InvalidEventError('invalid_timestamp'),
    );
  });

  it('escapes RFC 6901 JSON pointers', () => {
    expect(pointer(['attribution', 'labels', 'a/b~c'])).toBe('/attribution/labels/a~1b~0c');
  });
});
