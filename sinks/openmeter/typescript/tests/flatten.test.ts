import { describe, expect, it } from 'vitest';

import { InvalidEventError } from '../src/event.js';
import { flatten, flattenRecord } from '../src/flatten.js';
import { record } from './helpers.js';

describe('flattenRecord', () => {
  it('flattens nested objects, labels and x_* extensions using __', () => {
    const rec = record(
      { labels: { region: 'eu', tier: 'pro' } },
      {
        usage: { llm: { input_tokens: 1200, output_tokens: 340, x_cached_hit: 5 } },
      },
    );

    const flat = flattenRecord(rec);

    expect(flat.record_id).toBe(rec.record_id);
    expect(flat.usage__llm__input_tokens).toBe(1200);
    expect(flat.usage__llm__output_tokens).toBe(340);
    expect(flat.usage__llm__x_cached_hit).toBe(5);
    expect(flat.attribution__labels__region).toBe('eu');
    expect(flat.attribution__labels__tier).toBe('pro');
    expect(flat.resource__provider).toBe('anthropic');
  });

  it('preserves strings, finite numbers, booleans and omits undefined', () => {
    expect(flatten({ a: 'x', b: 0, c: true, d: false, e: undefined })).toEqual({
      a: 'x',
      b: 0,
      c: true,
      d: false,
    });
  });

  it('encodes arrays as canonical sorted-key JSON under __json', () => {
    const flat = flatten({
      items: [
        { z: 1, a: [true, null, 'ok'], undef: undefined },
        { b: 2, a: 1 },
      ],
    });

    expect(flat).toEqual({
      items__json: '[{"a":[true,null,"ok"],"z":1},{"a":1,"b":2}]',
    });
  });

  it('rejects non-plain roots and unencodable leaves with JSON pointers and no values', () => {
    expect(() => flatten(null)).toThrow(new InvalidEventError('unencodable_record'));
    expect(() => flatten([])).toThrow(new InvalidEventError('unencodable_record'));
    expect(() => flatten({ a: { b: null } })).toThrow(
      new InvalidEventError('unencodable_field:/a/b'),
    );
    expect(() => flatten({ a: Number.POSITIVE_INFINITY })).toThrow(
      new InvalidEventError('unencodable_field:/a'),
    );
    expect(() => flatten({ a: [1, Number.NaN] })).toThrow(
      new InvalidEventError('unencodable_field:/a'),
    );
    expect(() => flatten({ a: [new Date()] })).toThrow(
      new InvalidEventError('unencodable_field:/a'),
    );
    expect(() => flatten({ a: new Map() })).toThrow(new InvalidEventError('unencodable_field:/a'));
  });
});
