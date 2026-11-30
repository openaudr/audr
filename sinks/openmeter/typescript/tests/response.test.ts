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
  it('parses kin-openapi detail strings naming array indices', () => {
    const body = {
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      detail:
        'request body has an error: doesn\'t match schema: Error at "/2/subject": property "subject" is missing; ' +
        'Error at "/0/source": minLength; Error at "/0/id": ignored second; Error at "/1/custom": unknown',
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
    expect(
      parseValidationErrors(
        {
          type: 'about:blank',
          title: 'Bad Request',
          status: 400,
          detail: 'invalid content type: application/cloudevents-batch+json;charset=UTF-8',
        },
        2,
      ),
    ).toBeUndefined();
  });
});
