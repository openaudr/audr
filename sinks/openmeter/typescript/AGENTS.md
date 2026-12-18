# AGENTS.md

Guidance for working in this package. Rules for every sink are in
[`sinks/AGENTS.md`](../../AGENTS.md). Setup, the shared TypeScript toolchain and the
contribution process are in the top-level [`CONTRIBUTING.md`](../../../CONTRIBUTING.md).
To integrate this sink into an application, see [`README.md`](README.md); this file covers
changes to the package itself.

## What this is

`sinks/openmeter/typescript` is the `@openaudr/audr-sink-openmeter` npm package: an HTTP
sink that delivers record batches from the
[`@openaudr/audr`](../../../adapters/core/typescript/) core SDK to OpenMeter's CloudEvents
ingest endpoint, `POST /api/v1/events`, for usage metering. It implements the sink contract
defined in [`adapters/core/README.md`](../../../adapters/core/README.md#the-sink-contract).

Update [`docs/reference.md`](docs/reference.md) when public behaviour changes.
Examples must stub `fetch` and run without credentials or network access.

## Rules

1. `apiKey` (`OPENMETER_API_KEY`) is required when `apiUrl` is unset, because the default
   endpoint is OpenMeter Cloud. With an `apiUrl`, it is optional: omit the `Authorization`
   header when no key is configured. Explicit
   options take precedence over `OPENMETER_API_KEY` and `OPENMETER_API_URL`. When set, the key
   is sent only as a bearer token in the `Authorization` header to the validated endpoint, and
   redirects are never followed. `http:` URLs are rejected unless `allowInsecureHttp: true` is
   set for a self-hosted OpenMeter instance.
2. `eventType` (default `'audr.record'`), `subjectField` (default `'account_id'`) and `source`
   (default `'audr'`, validated as an RFC 3986 URI-reference) are validated at construction.
   `subjectField` selects one attribution field (`account_id`, `subscription_id`, `user_id`,
   `feature_id` or `labels.<key>`); a record missing that value is rejected with
   `missing_subject` and never sent. Return a record carrying `corrects` as rejected with
   `unsupported_correction`: OpenMeter ingestion is append-only.
3. Each record becomes one CloudEvents 1.0 object (`specversion: '1.0'`) inside an
   `application/cloudevents-batch+json` array: `id` is `record_id`, `source` is the configured
   `source` (default `'audr'`), `type` is `eventType`, `subject` is the extracted attribution
   value, `time` is `timing.event_time` in UTC, and `data` is the flattened record. Serialize
   each request body once and resend identical bytes on retry.
4. Send one CloudEvent per record. Do not fan a record out to several events or invent
   event IDs. `preflight` collapses identical records and rejects differing ones that share
   a `record_id` (`duplicate_record_id`).
5. Flatten and forward every field of the record, including `attribution.labels` and `x_*`
   extensions, into `data`. Values are strings, finite numbers and booleans; arrays become
   canonical JSON under a `__json` suffix. The `__` separator is fixed, because OpenMeter
   meter JSONPaths refer to these names.
6. Record outcomes are never relabelled. A record that OpenMeter confirmed or refused, or
   that was rejected locally, keeps that outcome when a later request fails; the batch is
   answered `accepted`, the records of a request that failed permanently are `rejected` with
   the failure's detail, and the records without an outcome are `unknown`
   ([`src/tally.ts`](src/tally.ts)). Only `204` confirms a request; another `2xx` leaves its
   records `unknown`.
7. Act on a `400` only when `parseValidationErrors` extracts valid in-bounds event indices
   from OpenMeter's RFC 7807 Problem Details body, and bound the resends of one request.
   Never surface response body prose; build details from allowlisted CloudEvents field names.
   A change to the status-to-outcome mapping in `src/sink.ts` or `src/response.ts` must
   update the [Responses table](docs/reference.md#responses) in the same change.
8. `deliver()` and `close()` never throw. Diagnostics and error messages carry field names,
   JSON pointers, status codes and counts, never a record value, a response body, an event
   type or a credential.
9. `src/index.ts` is the only entry point and `tests/public-api.test.ts` pins its runtime
   exports. Keep the surface small.

## Toolchain

The shared toolchain is defined in the top-level
[`CONTRIBUTING.md`](../../../CONTRIBUTING.md#shared-typescript-toolchain). Specific to this
package:

- **Dependencies:** `@openaudr/audr` is a peer dependency. The dev dependency on the same
  range links the repository's core through the root npm workspace, and `make install` builds
  the core first. The sink calls OpenMeter with `fetch`; it does not depend on an OpenMeter
  SDK.
- **Version:** `package.json`. `src/version.ts` is generated from it by `npm version`;
  never edit it by hand. `tests/public-api.test.ts` keeps them equal.
- **Tests:** no test reaches the network. `tests/setup.ts` replaces the global `fetch` with
  one that fails and clears the `OPENMETER_*` variables; every test injects its own `fetch`.

```bash
make format        # prettier --write
make typecheck     # tsc --noEmit over src, tests and scripts
make isolation     # build, lint the package metadata, install beside @openaudr/audr and deliver a batch
make verify        # lint + test + examples + isolation
```
