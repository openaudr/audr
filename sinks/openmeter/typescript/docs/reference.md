# Reference

Complete behaviour of `@openaudr/audr-sink-openmeter`. The
[README](https://github.com/openaudr/audr/blob/main/sinks/openmeter/typescript/README.md)
covers setup and usage.

## Options

`new OpenMeterSink(options?)` takes one options object.

| Option | Default | Purpose |
| --- | --- | --- |
| `apiKey` | `OPENMETER_API_KEY` | OpenMeter API key, sent as `Authorization: Bearer`; required when `apiUrl` is unset, optional for a self-hosted server that does not authenticate |
| `apiUrl` | `OPENMETER_API_URL`, then `https://openmeter.cloud` | OpenMeter origin, an origin with `/api/v1`, or the full events URL |
| `allowInsecureHttp` | `false` | Permits an `http` `apiUrl`, which sends requests (and `apiKey`, if set) unencrypted |
| `eventType` | `'audr.record'` | CloudEvent `type` sent on every record |
| `subjectField` | `'account_id'` | AUDR attribution field mapped to `subject`: `account_id`, `subscription_id`, `user_id`, `feature_id` or `labels.<key>` |
| `source` | `'audr'` | CloudEvent `source` URI-reference, validated at construction |
| `retry` | see [Retries](#retries) | Retry budget and backoff |
| `timeoutMs` | `10000` | Deadline for each HTTP request, in milliseconds |
| `fetch` | `globalThis.fetch` | Replaces `fetch`, for example with one backed by an undici `Agent` for connection-pool tuning |
| `logger` | none | Receives diagnostics; any object with `warn` and `error`, such as `console` |

Explicit options take precedence over environment variables. An invalid value throws
`ConfigurationError` from the constructor; its message names the option and never repeats
the value.

```ts
import { OpenMeterSink } from '@openaudr/audr-sink-openmeter';

const sink = new OpenMeterSink({
  apiKey: process.env.OPENMETER_API_KEY,
  apiUrl: 'https://openmeter.cloud',
  eventType: 'audr.record',
  subjectField: 'account_id',
  source: 'urn:example:agent-gateway',
  retry: { maxAttempts: 5, initialBackoffMs: 1_000 },
  timeoutMs: 20_000,
  logger: console,
});
```

### Endpoint

This sink targets OpenMeter's **v1** CloudEvents ingest API (`POST /api/v1/events`) for
OpenMeter Cloud v1 and self-hosted open-source OpenMeter servers. Kong Konnect Metering &
Billing **v3** (`POST /api/v3/openmeter/events`) is not currently supported.

`apiUrl` names one v1 endpoint in any of three forms. The path is checked, not guessed: any
other path is rejected.

| `apiUrl` | Endpoint |
| --- | --- |
| `https://openmeter.cloud` | `https://openmeter.cloud/api/v1/events` |
| `https://openmeter.internal:8888/api/v1` | `https://openmeter.internal:8888/api/v1/events` |
| `https://openmeter.internal:8888/api/v1/events` | unchanged |

A trailing slash is ignored. The URL must use `https`, unless `allowInsecureHttp` is set. It
must not carry userinfo, a query string, a fragment, a backslash, an internationalised host
name or an explicit default port. The API key is sent to the resulting endpoint only, and
the sink never follows a redirect.

When configured, `apiKey` is a non-empty string of printable ASCII characters without spaces,
sent only to the resulting endpoint as `Authorization: Bearer`. When omitted (and
`OPENMETER_API_KEY` is unset), no `Authorization` header is sent, supporting unauthenticated
self-hosted OpenMeter servers.

## CloudEvents mapping

Every record becomes one CloudEvents 1.0 object in the `application/cloudevents-batch+json`
array sent to `POST /api/v1/events`.

| CloudEvents field | Source |
| --- | --- |
| `specversion` | `'1.0'` |
| `id` | `record_id` |
| `source` | `source` option (default `'audr'`), validated as an RFC 3986 URI-reference at construction |
| `type` | `eventType` option (default `'audr.record'`) |
| `subject` | `attribution.<subjectField>` (or `attribution.labels[<key>]` for `labels.<key>`) |
| `time` | `timing.event_time`, converted to UTC RFC 3339 with millisecond precision |
| `data` | the flattened record, see [Flattening](#flattening) |

- OpenMeter defaults a missing `time` to ingest time. The sink always sends `time`, converted
  deterministically to UTC, so a retry reproduces the original event.
- One record becomes one CloudEvent. The sink does not fan a record out into multiple events.

## Flattening

`flattenRecord(record)` produces the `data` object of a CloudEvent.

- A nested object becomes one property per leaf, its path joined by `__`:
  `usage.llm.input_tokens` becomes `usage__llm__input_tokens`.
- Each `attribution.labels` entry becomes one property, `attribution__labels__<key>`, with
  the key verbatim.
- An array becomes one canonical JSON string under a terminal `json` segment. Canonical
  means sorted keys and no whitespace, so equal values produce equal strings.
- Every field is forwarded, including `x_*` extensions.
- Scalar values are strings, finite numbers and booleans. A leaf that cannot be encoded,
  such as `null` or `NaN`, rejects the record with `unencodable_field:<pointer>`, where the
  pointer is the record field's RFC 6901 JSON pointer.

The separator is `__` and cannot be changed, so OpenMeter meter JSONPaths keep working
across releases.

## Record rejections

A record is returned in `rejected` with one of these details. A record that cannot become a
valid CloudEvent is rejected locally and never sent; the other records of the batch are
unaffected.

| `detail` | Cause |
| --- | --- |
| `missing_subject` | The configured `subjectField` is absent or blank on the record |
| `invalid_subject` | The extracted subject has surrounding whitespace or control characters |
| `unsupported_correction` | The record carries `corrects`; OpenMeter ingestion is append-only |
| `invalid_timestamp` | `timing.event_time` is not a valid RFC 3339 instant with a 4-digit year |
| `invalid_field:/record_id` | `record_id` is empty, has surrounding whitespace or control characters |
| `unencodable_field:<pointer>` | The field at the JSON pointer cannot be encoded, see [Flattening](#flattening) |
| `unencodable_record` | The record lacks the structure the encoder reads |
| `duplicate_record_id` | Several records of the batch share a `record_id` and differ in content |
| `invalid_event` or `invalid_event:<field>` | OpenMeter refused the event in a `400` response, see [Validation responses](#validation-responses) |
| `auth`, `forbidden`, `not_found`, `payload_too_large`, `http_<status>` | OpenMeter refused the request that carried the record, after another record of the batch had reached an outcome, see [Batch results](#batch-results) |

Records that repeat an earlier record of the batch byte for byte share that record's event
and its outcome. Records that share a `record_id` but differ are all rejected, because when
deduplication is enabled OpenMeter de-duplicates on `(source, id)` and would silently discard
the later event.

## Responses

A batch is sent as sequential requests of at most 100 CloudEvents. Each HTTP response
becomes part of one `BatchResult`.

| Response | Effect | `detail` |
| --- | --- | --- |
| `204` | The request's events are accepted | |
| Any other `2xx` | The request's events are unknown, without a retry | |
| `400` | The events named in Problem Details are rejected and the others are resent, see [Validation responses](#validation-responses) | `http_400` when the body cannot be trusted or resends are exhausted |
| `401` | Permanent failure | `auth` |
| `403` | Permanent failure | `forbidden` |
| `404` | Permanent failure | `not_found` |
| `413` | Permanent failure | `payload_too_large` |
| `408`, `429`, `500`–`599` | Retryable failure, once `retry` is exhausted | `http_<status>` |
| Network error or timeout | Retryable failure, once `retry` is exhausted | the system error code or error class name |
| Any other status, redirects included | Permanent failure | `http_<status>` |

- A `204` confirms that OpenMeter queued the events for ingestion, not that a meter counted
  them.
- OpenMeter documents `204 No Content` for `POST /api/v1/events`. Another `2xx` neither
  confirms nor refuses the events, so they are reported `unknown`.
- A `404` means the request missed the events endpoint; check `apiUrl`.
- A `413` fails the request. Lower the client's `batchMaxSize` to send fewer records per
  request.
- Response bodies are never copied into results, logs or exceptions.

### Validation responses

OpenMeter validates a batch request as a unit and answers `400` with RFC 7807 Problem
Details whose `detail` names offending indices (`Error at "/1/subject": ...`).

The sink acts on a `400` only when every named index falls inside the request. Details are
rebuilt exclusively from allowlisted CloudEvents field names (`specversion`, `id`, `source`,
`type`, `subject`, `time`, `data`) as `invalid_event:<field>`, or `invalid_event` when no
allowlisted field is named. Raw response text is never surfaced.

Survivors are resent, up to three salvage passes per chunk. A fourth `400` stops the chunk
and reports the remaining events as `unknown` when another record was settled, or as a
permanent failure with `http_400` otherwise.

## Idempotency

OpenMeter deduplicates events on `(source, id)` when deduplication is enabled. Deduplication
is disabled by default on a self-hosted server; OpenMeter's quickstart configuration
explicitly enables it, with a 32-day expiration. Retries and redeliveries of `unknown` records
are duplicate-safe only when the server deduplicates.

- The sink serializes each request body once and resends those exact bytes on retry, so a
  retry always carries the same `id`, `source` and `time`.
- Keep `record_id` and the configured `source` (default `'audr'`) constant across replays.
- Restated records carrying `corrects` are rejected locally with `unsupported_correction`.

## Batch results

Requests of one batch are sent in order, and every record ends in exactly one state:
confirmed, rejected, or unknown. The sink answers one `BatchResult`:

| Situation | Result |
| --- | --- |
| Every request settled | `accepted`, naming every rejected record in `rejected` |
| Sending stopped, and some record was already confirmed or rejected | `accepted`. Records of a request that failed permanently are in `rejected` with the failure's detail; records without an outcome are in `unknown` |
| Sending stopped, and no record had an outcome | `failed`, retryable or permanent as in [Responses](#responses); `closed` when the sink was closed |
| OpenMeter answered a `2xx` other than `204` | `accepted`, with that request's records and those of later requests in `unknown` |
| The caller aborted through `DeliverOptions.signal` | `accepted` with the unresolved records in `unknown`, or `closed` when the sink was closed |
| An unexpected error occurred while sending | Records with an outcome keep it and the rest are `unknown`; `failed` with detail `internal_error` when no record had an outcome |

## Retries

| `retry` field | Default | Purpose |
| --- | --- | --- |
| `maxAttempts` | `3` | Attempts per request, including the first; an integer of at least 1 |
| `initialBackoffMs` | `500` | Ceiling of the delay before the first retry |
| `maxBackoffMs` | `30000` | Upper bound on any delay, a server hint included |
| `multiplier` | `2` | Exponential growth factor, at least 1 |

Delays use full-jitter exponential backoff. The sink raises a delay to the longest valid
hint the response carries, then caps it at `maxBackoffMs`. `Retry-After` (RFC 9110
delay-seconds or IMF-fixdate) is honoured on every retried status; `X-RateLimit-Reset`
(delay-seconds) is honoured on `429`. Retries happen inside `deliver()`.

## Cancellation and shutdown

`deliver(batch, { signal })` stops sending when the signal aborts, including during a
request or a backoff. The sink never retries a request that the caller aborted.

`close()` is idempotent and never throws. It aborts any request in flight, waits for it to
settle, and makes later deliveries answer `closed`.

## Diagnostics

The sink logs nothing unless `logger` is set. Messages are prefixed `audr-sink-openmeter:`
and carry status codes and event counts; they never contain a record value, a response body,
an event type or a credential. A logger that throws cannot disturb delivery.

| Level | When |
| --- | --- |
| `error` | The API key was rejected (`401`), not permitted to ingest events (`403`), or the events endpoint was not found (`404`) |
| `error` | An unexpected internal failure |
| `warn` | A request was refused as too large (`413`), rejected permanently, or ended on a transient status after its last attempt |
| `warn` | OpenMeter answered a `2xx` other than `204` |
| `warn` | OpenMeter refused events in a `400`, refused again after three resends, or returned an unmatched validation body |
| `warn` | A delivery was aborted by the caller, or the sink was closed |

`String(sink)` and `util.inspect(sink)` render the endpoint only.

## Runtime support

Node.js 22.12 or later. ESM only, with type declarations.
