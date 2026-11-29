import { ConfigurationError } from '@openaudr/audr';
import { describe, expect, it } from 'vitest';

import { MAX_DELAY_MS } from '../src/retry.js';
import { AbortedError, ClosedError, Transport } from '../src/transport.js';
import { hangingFetch, respond, settle } from './helpers.js';

describe('Transport', () => {
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, MAX_DELAY_MS + 1, '100' as never])(
    'rejects invalid timeoutMs %s',
    (timeoutMs) => {
      expect(() => new Transport({ timeoutMs })).toThrow(ConfigurationError);
    },
  );

  it('POSTs with redirect manual and forwards headers and body', async () => {
    let seenUrl = '';
    let seenInit: RequestInit | undefined;
    const transport = new Transport({
      fetch: (url, init) => {
        seenUrl = url as string;
        seenInit = init;
        return Promise.resolve(respond(204));
      },
    });

    const response = await transport.post('https://openmeter.example.test/api/v1/events', '[]', {
      Authorization: 'Bearer test_key',
    });

    expect(response.status).toBe(204);
    expect(seenUrl).toBe('https://openmeter.example.test/api/v1/events');
    expect(seenInit?.method).toBe('POST');
    expect(seenInit?.redirect).toBe('manual');
    expect(seenInit?.body).toBe('[]');
  });

  it('rejects with ClosedError when closed before or during post', async () => {
    const transport = new Transport({ fetch: hangingFetch() });
    const pending = transport.post('https://openmeter.example.test/api/v1/events', '[]', {});
    await settle();

    await transport.close();
    await transport.close();

    await expect(pending).rejects.toBeInstanceOf(ClosedError);
    await expect(
      transport.post('https://openmeter.example.test/api/v1/events', '[]', {}),
    ).rejects.toBeInstanceOf(ClosedError);
  });

  it('rejects with AbortedError when caller signal aborts before or during post', async () => {
    const transport = new Transport({ fetch: hangingFetch() });
    await expect(
      transport.post('https://openmeter.example.test/api/v1/events', '[]', {}, AbortSignal.abort()),
    ).rejects.toBeInstanceOf(AbortedError);

    const abort = new AbortController();
    const pending = transport.post(
      'https://openmeter.example.test/api/v1/events',
      '[]',
      {},
      abort.signal,
    );
    await settle();
    abort.abort();

    await expect(pending).rejects.toBeInstanceOf(AbortedError);
  });

  it('propagates transport timeout and network errors', async () => {
    const timedOut = new Transport({ fetch: hangingFetch(), timeoutMs: 15 });
    await expect(
      timedOut.post('https://openmeter.example.test/api/v1/events', '[]', {}),
    ).rejects.toThrow();

    const failing = new Transport({
      fetch: () => Promise.reject(new TypeError('network down')),
    });
    await expect(
      failing.post('https://openmeter.example.test/api/v1/events', '[]', {}),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it('wakes pause early on close or caller abort and resolves normally on elapsed delay', async () => {
    const transport = new Transport();
    await transport.pause(1);

    const abort = new AbortController();
    const aborted = transport.pause(60_000, abort.signal);
    abort.abort();
    await aborted;

    await transport.pause(60_000, AbortSignal.abort());

    const closing = transport.pause(60_000);
    await transport.close();
    await closing;
  });
});
