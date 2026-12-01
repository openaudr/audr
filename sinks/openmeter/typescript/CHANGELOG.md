# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-01

### Added

- Initial package, `@openaudr/audr-sink-openmeter`: `OpenMeterSink`, an implementation of
  the `@openaudr/audr` core `Sink` interface that delivers each batch as a CloudEvents 1.0
  array (`application/cloudevents-batch+json`) to OpenMeter's `POST /api/v1/events`
  endpoint; and `flattenRecord`, the record-to-`data` mapping it uses, which joins nested
  names with `__` (for example `usage__llm__input_tokens`).
- Maps `record_id` to CloudEvent `id`, a configured `subjectField` (default `account_id`,
  or `subscription_id`, `user_id`, `feature_id`, `labels.<key>`) to `subject`, a configured
  `eventType` (default `audr.record`) to `type`, a validated `source` URI-reference (default
  `audr`) to `source`, UTC `timing.event_time` to `time`, and the flattened record to `data`.
- Rejects unusable records locally (`missing_subject`, `invalid_subject`,
  `invalid_timestamp`, `unencodable_field`, `unsupported_correction`,
  `duplicate_record_id`), parses RFC 7807 Problem Details `400` responses to reject named
  events and resend survivors, retries transient failures (`408`, `429`, `5xx`, transport
  errors) with identical serialized bytes honouring `Retry-After` and `X-RateLimit-Reset`,
  and reports mixed batches as `accepted` with `rejected` and `unknown` records.
- Sends `User-Agent: audr-sink-openmeter/<version> (typescript)` and keeps `Authorization`
  credentials out of logs, errors and string representations.
- `docs/reference.md` documents every option, the CloudEvents mapping, response outcomes,
  idempotency, retries and log messages.
- `examples/deliver.ts`, a runnable delivery against a stand-in endpoint; CI runs it.
