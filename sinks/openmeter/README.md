# OpenMeter

A [sink](../README.md) that delivers [AUDR](../../spec/SPEC.md) records as CloudEvents to
OpenMeter's events ingest endpoint, for real-time usage metering. OpenMeter routes on a
configured attribution field (default `attribution.account_id`) as the CloudEvent `subject`
and de-duplicates on `record_id` as the CloudEvent `id`; a record without that subject, or
one that corrects another record, is rejected by name rather than sent.

| Language | Distribution | Package guide |
| --- | --- | --- |
| [TypeScript](typescript/) | [![npm](https://img.shields.io/npm/v/@openaudr/audr-sink-openmeter?include_prereleases&label=%40openaudr%2Faudr-sink-openmeter)](https://www.npmjs.com/package/@openaudr/audr-sink-openmeter) | [`typescript/README.md`](typescript/README.md) — setup, usage, configuration, delivery; the full reference is [`typescript/docs/reference.md`](typescript/docs/reference.md) |

To contribute a change, see [`typescript/AGENTS.md`](typescript/AGENTS.md). To contribute a
new sink, see [`../CONTRIBUTING.md`](../CONTRIBUTING.md).
