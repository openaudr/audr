# @openaudr/audr-sink-openmeter

[![npm](https://img.shields.io/npm/v/@openaudr/audr-sink-openmeter?include_prereleases)](https://www.npmjs.com/package/@openaudr/audr-sink-openmeter)
[![Node versions](https://img.shields.io/node/v/@openaudr/audr-sink-openmeter)](https://www.npmjs.com/package/@openaudr/audr-sink-openmeter)

The **OpenMeter sink** for [AUDR](https://openaudr.dev) delivers record batches from an
[`@openaudr/audr`](https://www.npmjs.com/package/@openaudr/audr) `Client` to
[OpenMeter's](https://openmeter.io/) CloudEvents ingest endpoint (`POST /api/v1/events`), for
usage metering. Each record becomes one [CloudEvents](https://cloudevents.io/) 1.0 object with
`id` set to `record_id`, `subject` drawn from a configured attribution field, and `data`
holding the flattened record. ESM with full type declarations; no runtime dependencies beyond
`@openaudr/audr`.

> **Status: alpha.** Until 1.0.0, a minor release may change the public API.
>
> **API scope:** This sink targets OpenMeter's **v1** CloudEvents ingest API
> (`POST /api/v1/events`) for OpenMeter Cloud v1 and self-hosted open-source OpenMeter servers.
> Kong Konnect Metering & Billing **v3** (`POST /api/v3/openmeter/events`) is not currently
> supported.

## Setup

```bash
npm install @openaudr/audr @openaudr/audr-sink-openmeter
```

Requires Node.js 22.12 or later, and an OpenMeter Cloud API key or a self-hosted OpenMeter
instance.

## Usage

```ts
import { Client, createRecord } from '@openaudr/audr';
import { OpenMeterSink } from '@openaudr/audr-sink-openmeter';

const record = createRecord({
  resource: {
    provider: 'anthropic',
    type: 'model',
    name: 'claude-sonnet-5',
    operation: 'generation',
    modality: 'text',
  },
  usage: { llm: { input_tokens: 1200, output_tokens: 340, requests: 1 } },
  run: { run_id: '01J8ZQ8Y2K3M4N5P6Q7R8S9T0V', span_id: 'turn-3', run_type: 'agent_run' },
  attribution: {
    environment: 'production',
    account_id: 'acct_42', // CloudEvent subject by default
    subscription_id: 'sub_42',
    feature_id: 'support-chat',
  },
});

const sink = new OpenMeterSink({ eventType: 'audr.record' }); // reads OPENMETER_API_KEY
const client = new Client(sink, {
  emitter: { component: 'harness', name: 'my-harness', version: '1.4.0' },
});
const result = client.record(record);
if (!result.queued) console.warn('record rejected', result.issues);

await client.shutdown(); // drains the queue, then closes the sink
```

The `Client` stamps its `emitter` onto every record that arrives without one. Record
construction is documented in the
[core SDK README](https://github.com/openaudr/audr/blob/main/adapters/core/typescript/README.md).
A runnable version against a stand-in endpoint is
[`examples/deliver.ts`](https://github.com/openaudr/audr/blob/main/sinks/openmeter/typescript/examples/deliver.ts).

> [!IMPORTANT]
> OpenMeter aggregates meters by `subject`, which defaults to `attribution.account_id`. A
> record without the configured attribution field is never sent: `deliver()` returns it
> rejected with detail `missing_subject`. A record that corrects another (`corrects`) is
> never sent either: it is rejected with detail `unsupported_correction`, because OpenMeter
> ingestion is append-only.

## Configuration

| Option | Environment | Default | Meaning |
| --- | --- | --- | --- |
| `apiKey` | `OPENMETER_API_KEY` | none | Optional OpenMeter API key, sent as `Authorization: Bearer`. Required for OpenMeter Cloud; omit for an unauthenticated self-hosted server. |
| `apiUrl` | `OPENMETER_API_URL` | `https://openmeter.cloud` | Origin, origin with `/api/v1`, or full `/api/v1/events` URL. |
| `allowInsecureHttp` | none | `false` | Permit an `http:` `apiUrl` for a self-hosted instance on a trusted network. |
| `eventType` | none | `'audr.record'` | CloudEvent `type` sent on every record. |
| `subjectField` | none | `'account_id'` | Attribution field mapped to `subject`: `account_id`, `subscription_id`, `user_id`, `feature_id` or `labels.<key>`. |
| `source` | none | `'audr'` | CloudEvent `source` URI-reference, validated at construction. |
| `retry`, `timeoutMs`, `fetch`, `logger` | none | see the reference | Retry budget, request deadline, `fetch` replacement and diagnostics. |

Explicit options take precedence over the environment. Credentials belong to the sink and
never appear in logs, errors, `String(sink)` or `util.inspect(sink)`. An invalid configuration
throws `ConfigurationError` from the constructor.

## Delivery

| CloudEvents field | AUDR source |
| --- | --- |
| `specversion` | `'1.0'` |
| `id` | `record_id` (idempotency key) |
| `source` | `source` option (default `'audr'`) |
| `type` | `eventType` option (default `'audr.record'`) |
| `subject` | configured `subjectField` (default `attribution.account_id`) |
| `time` | `timing.event_time`, converted to UTC |
| `data` | every field of the record, flattened, such as `usage__llm__input_tokens` |

Every field is flattened into `data` with a fixed `__` separator so OpenMeter meters can
reference counters and group-by dimensions at stable top-level paths. Each label becomes
`attribution__labels__<key>`, and arrays become canonical JSON under a `__json` suffix.
`flattenRecord(record)` returns the `data` object a record becomes before it is sent.

### Meters

Define OpenMeter meters against your configured `eventType` (default `audr.record`) and
JSONPaths over `data`. For example, a `SUM` meter with `valueProperty: '$.usage__llm__input_tokens'`
and `groupBy: { model: '$.resource__name', provider: '$.resource__provider' }` aggregates
input tokens per subject by model and provider, while a second meter on the same event type
aggregates `$.usage__llm__output_tokens`.

### Results

A batch is sent as sequential `application/cloudevents-batch+json` array requests of at most
100 events, and the responses combine into one `BatchResult`. OpenMeter answers `204 No Content`
on success and `400 Bad Request` with RFC 7807 Problem Details when validation fails. The sink
checks CloudEvents rules locally before sending; if OpenMeter still returns `400` and names
the offending events, the sink rejects those and resends the remainder. The
[reference](https://github.com/openaudr/audr/blob/main/sinks/openmeter/typescript/docs/reference.md#responses)
maps each response status to an outcome.

Transient failures (`408`, `429`, `5xx`, transport errors) are retried inside `deliver()`, a
bounded number of times, with the identical serialized request body. A retry therefore carries
the same `id`, `source` and `time`. Duplicate-free retries rely on OpenMeter's event
deduplication on `(source, id)`, which is **disabled by default** in OpenMeter and must be
explicitly enabled on the server.

This sink forwards **every field of the record**, including `attribution.labels` and any
`x_*` extension, to OpenMeter verbatim. `attribution.labels` MUST NOT contain PII and
`resource.key_name` is a label, never key material; the
[security policy](https://github.com/openaudr/audr/blob/main/SECURITY.md) holds the full
rules. Enforce them where the record is built, the last point at which they can be enforced.

## Self-hosted OpenMeter

Set `apiUrl` to the origin of your instance, for example `https://openmeter.internal:8888`.
The open-source OpenMeter server does not require API-key authentication on ingest, so you may
omit `apiKey` (no `Authorization` header is sent). The sink requires HTTPS by default. An
instance on a trusted network serving plain HTTP is reachable only with
`allowInsecureHttp: true`, which sends requests (and `apiKey`, if configured) unencrypted. The
sink rejects URLs with userinfo, a query string, a fragment or an unrelated path, and it never
follows a redirect.

## Shutdown

`client.shutdown()` drains the queue and closes the sink. `sink.close()` is idempotent and
aborts any request in flight, and later deliveries answer `closed`. A batch that closing
interrupts answers `closed`; when earlier requests of that batch had already settled records,
it answers `accepted` and lists the remaining records as `unknown`. Delivering an unknown
record again is safe **only when OpenMeter event deduplication is enabled** on the server:
OpenMeter turns deduplication on `(source, id)` **off by default**, so redelivering an unknown
record without enabling deduplication can double-count usage.

## Documentation

- [Reference](https://github.com/openaudr/audr/blob/main/sinks/openmeter/typescript/docs/reference.md): options, CloudEvents mapping, responses, validation handling, idempotency, retries, diagnostics
- [Examples](https://github.com/openaudr/audr/tree/main/sinks/openmeter/typescript/examples): runnable against a stand-in endpoint, without network access
- [Changelog](https://github.com/openaudr/audr/blob/main/sinks/openmeter/typescript/CHANGELOG.md)
- [AUDR specification](https://openaudr.dev), which defines every record field
- [OpenMeter](https://github.com/openmeterio/openmeter) and [CloudEvents](https://cloudevents.io/), the destination and envelope format

## License

Apache-2.0. Contributions follow [`CONTRIBUTING.md`](https://github.com/openaudr/audr/blob/main/CONTRIBUTING.md).
