import { describe, expect, it } from 'vitest';

import { classifyStatus, parseValidationErrors } from '../src/response.js';

describe('classifyStatus', () => {
  it.each([
    [204, 'accepted'],
    [200, 'unconfirmed'],
    [201, 'unconfirmed'],
    [202, 'unconfirmed'],
    [206, 'unconfirmed'],
    [301, 'permanent'],
    [302, 'permanent'],
    [400, 'invalid'],
    [401, 'credential'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [405, 'permanent'],
    [408, 'transient'],
    [413, 'too_large'],
    [422, 'permanent'],
    [429, 'transient'],
    [500, 'transient'],
    [502, 'transient'],
    [503, 'transient'],
    [504, 'transient'],
  ] as const)('classifies HTTP %d as %s', (status, expected) => {
    expect(classifyStatus(status)).toBe(expected);
  });
});

describe('parseValidationErrors', () => {
  it('parses RFC 7807 extensions.validationErrors with dot and pointer paths', () => {
    const body = {
      type: 'about:blank',
      status: 400,
      extensions: {
        validationErrors: [
          { field: '2.subject', message: 'secret value must not leak' },
          { field: '/0/time', message: 'invalid rfc3339' },
          { field: '0.id', message: 'duplicate index keeps first field' },
          { field: '1.data.tokens', message: 'nested data' },
          { field: '3.unknownField', message: 'maps to generic detail' },
        ],
      },
    };

    expect(parseValidationErrors(body, 4)).toEqual([
      { index: 0, detail: 'invalid_event:time' },
      { index: 1, detail: 'invalid_event:data' },
      { index: 2, detail: 'invalid_event:subject' },
      { index: 3, detail: 'invalid_event' },
    ]);
  });

  it('parses kin-openapi detail strings naming array indices', () => {
    const body = {
      type: 'about:blank',
      status: 400,
      detail:
        'Error at "/2/subject": must be string; Error at "/0/source": minLength; ' +
        'Error at "/0/id": ignored second; Error at "/1/custom": unknown',
    };

    expect(parseValidationErrors(body, 3)).toEqual([
      { index: 0, detail: 'invalid_event:source' },
      { index: 1, detail: 'invalid_event' },
      { index: 2, detail: 'invalid_event:subject' },
    ]);
  });

  it('returns undefined when any index is out of bounds or the body is ambiguous', () => {
    expect(parseValidationErrors(null, 2)).toBeUndefined();
    expect(parseValidationErrors('bad request', 2)).toBeUndefined();
    expect(parseValidationErrors({ detail: 'generic failure' }, 2)).toBeUndefined();
    expect(parseValidationErrors({ detail: 'Error at "/2/subject": oob' }, 2)).toBeUndefined();
    expect(parseValidationErrors({ extensions: { validationErrors: [] } }, 2)).toBeUndefined();
    expect(
      parseValidationErrors(
        { extensions: { validationErrors: [{ field: '2.subject', message: 'oob' }] } },
        2,
      ),
    ).toBeUndefined();
    expect(
      parseValidationErrors(
        { extensions: { validationErrors: [{ field: 'subject', message: 'no index' }] } },
        2,
      ),
    ).toBeUndefined();
    expect(
      parseValidationErrors({ extensions: { validationErrors: ['not-object'] } }, 2),
    ).toBeUndefined();
  });
});
