import { describe, expect, it } from 'vitest';

import { preflight, type PreflightConfig } from '../src/preflight.js';
import { record } from './helpers.js';

const config: PreflightConfig = {
  eventType: 'audr.record',
  subjectField: 'account_id',
  source: undefined,
};

describe('preflight', () => {
  it('encodes routable records in order', () => {
    const first = record({ account_id: 'a1' });
    const second = record({ account_id: 'a2' });

    const out = preflight([first, second], config);

    expect(out.rejected).toEqual([]);
    expect(out.events.map((e) => [e.id, e.subject])).toEqual([
      [first.record_id, 'a1'],
      [second.record_id, 'a2'],
    ]);
  });

  it('rejects records missing the configured subject without blocking other records', () => {
    const bad = record({ account_id: undefined });
    const good = record({ account_id: 'ok-acct' });

    const out = preflight([bad, good], config);

    expect(out.events.map((e) => e.id)).toEqual([good.record_id]);
    expect(out.rejected).toEqual([{ recordId: bad.record_id, detail: 'missing_subject' }]);
  });

  it('rejects restated records carrying corrects', () => {
    const restatement = record({}, { corrects: '01J8ZQ8Y2K3M4N5P6Q7R8S9T00' });

    const out = preflight([restatement], config);

    expect(out.events).toEqual([]);
    expect(out.rejected).toEqual([
      { recordId: restatement.record_id, detail: 'unsupported_correction' },
    ]);
  });

  it('collapses identical duplicate records into one CloudEvent', () => {
    const one = record();

    const out = preflight([one, { ...one }], config);

    expect(out.events).toHaveLength(1);
    expect(out.events[0]?.id).toBe(one.record_id);
    expect(out.rejected).toEqual([]);
  });

  it('rejects differing records that share a record_id', () => {
    const first = record({ account_id: 'acct-1' });
    const conflicting = record({ account_id: 'acct-2' }, { record_id: first.record_id });
    const third = record({ account_id: 'acct-1' }, { record_id: first.record_id });

    const out = preflight([first, conflicting, third], config);

    expect(out.events).toEqual([]);
    expect(out.rejected).toEqual([{ recordId: first.record_id, detail: 'duplicate_record_id' }]);
  });

  it('reports malformed records as unencodable_record', () => {
    const malformed = { record_id: 'broken-id' } as never;

    const out = preflight([malformed], config);

    expect(out.events).toEqual([]);
    expect(out.rejected).toEqual([{ recordId: 'broken-id', detail: 'unencodable_record' }]);
  });
});
