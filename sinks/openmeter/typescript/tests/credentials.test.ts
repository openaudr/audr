import { ConfigurationError } from '@openaudr/audr';
import { describe, expect, it } from 'vitest';

import { DEFAULT_API_URL, parseApiUrl, resolveCredentials } from '../src/credentials.js';

describe('resolveCredentials', () => {
  it('defaults apiUrl to OpenMeter Cloud and formats a Bearer header', () => {
    const creds = resolveCredentials({ apiKey: 'test_key' }, {});

    expect(creds).toEqual({
      endpoint: `${DEFAULT_API_URL}/api/v1/events`,
      authorization: 'Bearer test_key',
    });
    expect(Object.isFrozen(creds)).toBe(true);
  });

  it('reads OPENMETER_API_KEY and OPENMETER_API_URL from the environment', () => {
    const creds = resolveCredentials(
      {},
      { OPENMETER_API_KEY: 'env_key', OPENMETER_API_URL: 'https://openmeter.internal:8888' },
    );

    expect(creds).toEqual({
      endpoint: 'https://openmeter.internal:8888/api/v1/events',
      authorization: 'Bearer env_key',
    });
  });

  it('prefers explicit options over environment variables', () => {
    const creds = resolveCredentials(
      { apiKey: 'opt_key', apiUrl: 'https://custom.openmeter.test' },
      { OPENMETER_API_KEY: 'env_key', OPENMETER_API_URL: 'https://env.openmeter.test' },
    );

    expect(creds).toEqual({
      endpoint: 'https://custom.openmeter.test/api/v1/events',
      authorization: 'Bearer opt_key',
    });
  });

  it('omits authorization for a configured apiUrl without an API key', () => {
    const creds = resolveCredentials({ apiUrl: 'https://openmeter.internal:8888' }, {});

    expect(creds).toEqual({
      endpoint: 'https://openmeter.internal:8888/api/v1/events',
      authorization: undefined,
    });
    expect(Object.isFrozen(creds)).toBe(true);
    expect(
      resolveCredentials({}, { OPENMETER_API_URL: 'https://openmeter.internal:8888' })
        .authorization,
    ).toBeUndefined();
  });

  it('requires an API key for the default OpenMeter Cloud endpoint', () => {
    expect(() => resolveCredentials({}, {})).toThrow(ConfigurationError);
    expect(() => resolveCredentials({}, {})).toThrow(/apiKey is required for OpenMeter Cloud/);
  });

  it('throws when apiKey is explicitly empty or invalid', () => {
    expect(() => resolveCredentials({ apiKey: '' }, {})).toThrow(ConfigurationError);
    expect(() => resolveCredentials({}, { OPENMETER_API_KEY: '' })).toThrow(ConfigurationError);
    expect(() => resolveCredentials({ apiKey: 'key with space' }, {})).toThrow(ConfigurationError);
    expect(() => resolveCredentials({ apiKey: 'key\r\ninjected' }, {})).toThrow(ConfigurationError);
    expect(() => resolveCredentials({ apiKey: 'non-ascii-é' }, {})).toThrow(ConfigurationError);
  });

  it('validates allowInsecureHttp as a boolean', () => {
    expect(() =>
      resolveCredentials({ apiKey: 'k', allowInsecureHttp: 'yes' as never }, {}),
    ).toThrow(ConfigurationError);

    const creds = resolveCredentials(
      { apiKey: 'k', apiUrl: 'http://localhost:8888', allowInsecureHttp: true },
      {},
    );
    expect(creds.endpoint).toBe('http://localhost:8888/api/v1/events');
  });
});

describe('parseApiUrl', () => {
  it.each([
    ['https://openmeter.cloud', 'https://openmeter.cloud/api/v1/events'],
    ['https://openmeter.cloud/', 'https://openmeter.cloud/api/v1/events'],
    ['https://openmeter.cloud/api/v1', 'https://openmeter.cloud/api/v1/events'],
    ['https://openmeter.cloud/api/v1/', 'https://openmeter.cloud/api/v1/events'],
    ['https://openmeter.cloud/api/v1/events', 'https://openmeter.cloud/api/v1/events'],
    ['https://openmeter.cloud/api/v1/events/', 'https://openmeter.cloud/api/v1/events'],
    ['https://openmeter.internal:8443/api/v1', 'https://openmeter.internal:8443/api/v1/events'],
    ['https://127.0.0.1:8888', 'https://127.0.0.1:8888/api/v1/events'],
  ])('normalises %s to %s', (input, expected) => {
    expect(parseApiUrl(input)).toBe(expected);
  });

  it('permits http only when allowInsecureHttp is true', () => {
    expect(() => parseApiUrl('http://localhost:8888')).toThrow(ConfigurationError);
    expect(parseApiUrl('http://localhost:8888', true)).toBe('http://localhost:8888/api/v1/events');
    expect(parseApiUrl('http://localhost:8888/api/v1/events', true)).toBe(
      'http://localhost:8888/api/v1/events',
    );
  });

  it.each([
    ['non-string', 42],
    ['relative path', '/api/v1/events'],
    ['ftp scheme', 'ftp://openmeter.cloud'],
    ['userinfo', 'https://user:pass@openmeter.cloud'],
    ['query string', 'https://openmeter.cloud?foo=1'],
    ['empty query', 'https://openmeter.cloud?'],
    ['fragment', 'https://openmeter.cloud#frag'],
    ['empty fragment', 'https://openmeter.cloud#'],
    ['explicit default port', 'https://openmeter.cloud:443'],
    ['backslash in authority', 'https://openmeter.cloud\\@evil.test'],
    ['unrelated path', 'https://openmeter.cloud/api/v2/events'],
    ['subpath under events', 'https://openmeter.cloud/api/v1/events/extra'],
  ])('rejects %s', (_label, bad) => {
    expect(() => parseApiUrl(bad)).toThrow(ConfigurationError);
  });
});
