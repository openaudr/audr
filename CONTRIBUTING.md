# Contributing to AUDR

AUDR is an open specification with reference packages that implement it. This document
describes how the repository is set up, where each kind of change belongs, and how a
change is proposed, reviewed, and accepted. Participation is governed by the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Reporting an issue

Use one of two channels:

- **[GitHub issues](https://github.com/openaudr/audr/issues)** — the default.
  Public discussion is preferred, because it records the reasoning behind a
  decision where the next implementer will find it.
- **<audr@chargebee.com>** — for matters that do not belong in a public tracker,
  such as those disclosing commercial pricing or volume data.

Do not report a suspected vulnerability through either channel. Follow
[SECURITY.md](SECURITY.md).

The most valuable report is a cost model that AUDR cannot express. State the
operation to be metered, the record that was attempted, and the constraint that
prevented it.

## Repository setup

Prerequisites: Python 3.11 or later, and [`uv`](https://docs.astral.sh/uv/) for the
Python packages; Node.js 22.18 or later, with `npm`, for the TypeScript packages.

```bash
git clone https://github.com/openaudr/audr.git
cd audr
make install     # tooling for the specification: jsonschema, PyYAML
make check       # schema, examples, conformance fixtures, cross-references, staleness, docs, tools
make python      # lint and test every Python package
make typescript  # lint, test and package-check every TypeScript package
make all         # check + python + typescript: everything CI runs
```

| Target | Does |
| --- | --- |
| `make spec` | Regenerate `spec/SPEC.md` from the schema, the outline and the prose |
| `make schema` | Meta-validate `spec/audr.schema.json` against JSON Schema Draft 2020-12 |
| `make examples` | Validate every specification example against the schema |
| `make conformance` | Run the shared conformance fixtures |
| `make lint` | Check that `$id` cross-references resolve |
| `make fresh` | Fail if any generated file is stale |
| `make links` | Check that every relative link in the repository resolves |
| `make versions` | Fail if a distribution version is written into any Markdown file |
| `make tools-test` | Run the tests for the scripts in `tools/` |
| `make core-python` | `make verify` in `adapters/core/python` |
| `make adapter-langfuse-python` | `make verify` in `adapters/langfuse/python` |
| `make adapter-litellm-python` | `make verify` in `adapters/litellm/python` |
| `make adapter-nemo-relay-python` | `make verify` in `adapters/nemo-relay/python` |
| `make sink-chargebee-python` | `make verify` in `sinks/chargebee/python` |
| `make core-typescript` | `make install verify` in `adapters/core/typescript` |
| `make adapter-merge-gateway-typescript` | `make install verify` in `adapters/merge-gateway/typescript` |
| `make adapter-openrouter-typescript` | `make install verify` in `adapters/openrouter/typescript` |
| `make adapter-vercel-ai-typescript` | `make install verify` in `adapters/vercel-ai/typescript` |
| `make adapter-mastra-typescript` | `make install verify` in `adapters/mastra/typescript` |
| `make sink-chargebee-typescript` | `make install verify` in `sinks/chargebee/typescript` |
| `make sink-lago-typescript` | `make install verify` in `sinks/lago/typescript` |
| `make sink-openmeter-typescript` | `make install verify` in `sinks/openmeter/typescript` |
| `make sink-stigg-typescript` | `make install verify` in `sinks/stigg/typescript` |

## Where a change belongs

| To change | Read |
| --- | --- |
| The specification, schema or conformance fixtures | The classes of change below |
| An existing package | That package's `AGENTS.md`, for example [`adapters/core/python/AGENTS.md`](adapters/core/python/AGENTS.md) |
| A new adapter | [`adapters/CONTRIBUTING.md`](adapters/CONTRIBUTING.md) |
| A new sink | [`sinks/CONTRIBUTING.md`](sinks/CONTRIBUTING.md) |
| A third-party entry in `IMPLEMENTATIONS.md` | [Listing an implementation](#listing-an-implementation) below |
| Any `README.md`, `CONTRIBUTING.md` or `AGENTS.md` | The Documentation section below |

## Classes of change

### Editorial changes

_Examples: correcting a typographical error, repairing a broken link, rewording
a sentence without altering its meaning, correcting an example, adding or updating
an entry in [`IMPLEMENTATIONS.md`](IMPLEMENTATIONS.md)._

Submit a pull request directly. No issue is required.

### Normative changes

_Examples: adding, removing, or renaming a field; changing a type, requirement
level, or constraint; adding a value to a closed enumeration; altering the
meaning of an existing requirement._

Open an issue describing the problem and wait for it to be accepted before
submitting a pull request. A normative change alters what conformant
implementations are required to do, so the problem is agreed before a solution
is evaluated. A pull request opened without an accepted issue may be closed
without review.

A draft pull request may accompany the issue to illustrate a proposal, but it
does not substitute for one.

## Listing an implementation

An adapter, sink or tool maintained outside this repository is listed in
[`IMPLEMENTATIONS.md`](IMPLEMENTATIONS.md). Open a pull request that adds one line to the
category it belongs to, in alphabetical order. No issue is required.

```markdown
- [Name](https://example.com/name) (by Organisation) — What it does, in one sentence. Targets specification 1.1.0.
```

An entry is accepted when:

- It reads or writes AUDR records and names the specification version it targets.
  Conformance is self-attested; the [conformance fixtures](conformance/README.md) are the
  means to check it.
- It links to a public repository or product page, and the pull request author is a
  maintainer of that repository or a member of the organisation that publishes it.
- The description states what the entry does. It carries no marketing claims and no
  comparison with other entries.

An entry whose link stops resolving is removed.

## Published versions

A published version of the specification is immutable. Its schema is served at a
permanent `$id` URL that implementations resolve at runtime, and records already
written declare that version.

No change is therefore made to the contents of a published version, however
trivial. A defect in a published version is corrected by publishing a new
version and recording what was wrong; it is never corrected by editing the
published artefacts in place.

## Packages

The reference implementations live under `adapters/<name>/<language>/` (things that
produce records) and `sinks/<name>/<language>/` (things that consume records).
[`adapters/README.md`](adapters/README.md) and [`sinks/README.md`](sinks/README.md) define
the two kinds; their `CONTRIBUTING.md` files describe how to build one.

### Naming

A package is named `audr-<kind>-<target>` (for example `audr-sink-chargebee`,
`audr-adapter-nemo-relay`), kind before target, so tooling, `CODEOWNERS`, and alphabetical
listings group every sink together and every adapter together. The import package is the
distribution name with hyphens replaced by underscores. The core is the one exception:
`audr`, not `audr-adapter-core`. On npm every package is published under the `@openaudr`
scope, for example `@openaudr/audr` and `@openaudr/audr-sink-chargebee`.

Every Python package is verified by `.github/workflows/python-verify.yml`, which tests
packages affected by the changed files. Changes to the core, specification, conformance
fixtures, or the workflow itself select every Python package. Each package is one filter
in its `changes` job, and the `Python verify` job reports the combined result.

Every TypeScript package is verified by `.github/workflows/typescript-verify.yml`, which
tests packages affected by the changed files. Changes to the core, specification,
conformance fixtures, or shared TypeScript tooling select every TypeScript package. Each
package is one filter in its `changes` job.

### Shared Python toolchain

Each package directory is a standalone project with its own lockfile, tests, and release
cadence — there is no repository-wide workspace. Every Python package uses the same
toolchain, and a new one matches it rather than adding another:

| Concern | Choice |
| --- | --- |
| Python | 3.11 or later |
| Layout and build | `src/` layout, Hatchling; version in `src/<import_package>/_version.py` |
| Environment | `uv`, with `uv.lock` committed |
| Formatter and linter | Ruff, `line-length = 100` |
| Types | mypy `strict`; `py.typed` ships in the wheel |
| Tests | pytest with `asyncio_mode = "auto"`; coverage gated at 90% |

Every package `Makefile` provides the same targets:

```bash
make install   # uv sync --locked --group dev
make lint      # ruff check, ruff format --check, mypy
make test      # pytest --cov
make build     # uv build
make verify    # everything that package's CI runs
```

Run `make verify` in the package before opening a pull request. Do not weaken or skip a
lint, type-check or coverage gate to make a change pass.

### Shared TypeScript toolchain

TypeScript packages are npm workspaces of the repository root. One root `package.json` and
`package-lock.json` install every TypeScript package and link the local core; each package
keeps its own manifest, tests, `Makefile` targets and release cadence. Every package shares
one toolchain:

| Concern | Choice |
| --- | --- |
| Runtime | Node.js 22.12 or later for users; 22.18 or later to develop (examples run with type stripping) |
| Module format | ESM only, `"type": "module"`; `exports` map with one entry per public subpath |
| Build | `tsc` to `dist/` with declarations; no bundler; version in `package.json` |
| Environment | `npm` workspaces, with one root `package-lock.json` committed; shared dev tooling is declared in the root `package.json` |
| Formatter and linter | Prettier, `printWidth` 100; ESLint with typescript-eslint `strictTypeChecked`, and `import-x/no-extraneous-dependencies`, which limits runtime imports to dependencies and peer dependencies; the shared settings live in the root `eslint.base.mjs` |
| Types | `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, set once in the root `tsconfig.base.json` |
| Tests | Vitest with v8 coverage gated at 90% |
| Package checks | `publint --strict` and `attw`, plus `tools/verify-npm-package.mjs`, which installs the packed package into an empty project and runs its `scripts/package-smoke.mjs` |

The `make install / lint / test / build / verify` targets mean the same as for Python.
`make install` runs `npm ci` at the repository root and builds the core, which the other
packages resolve through its `dist/`.

A package built on the core declares `@openaudr/audr` as a peer dependency and as a dev
dependency with the same range, which npm satisfies by linking the local workspace. A core
release outside that range must widen both ranges in the same pull request. Otherwise npm
installs the published core for that package, and `make install` fails rather than test it
against a core other than the local one. Before a dependent is published, the release
workflow also runs `node tools/verify-npm-package.mjs <package-dir> --core-floor`, which
installs it with the published core at the lowest version its range allows; a dependent
that needs a newer core raises the lower bound of both ranges.

### Releasing a package

Each package is versioned independently under [Semantic Versioning](https://semver.org/).
A release is recorded by its tag and by the matching section of the package's
`CHANGELOG.md`. GitHub Releases are reserved for the specification.

A release tag is the package directory followed by `/vX.Y.Z`, for example
`adapters/core/python/v1.2.0` or `adapters/core/typescript/v1.2.0`. The directory, not the
distribution name, identifies the package, because one distribution name can exist in
several registries.

| Language | Version declared in | Publish workflow | Registry and deployment environment |
| --- | --- | --- | --- |
| Python | `src/<package>/_version.py` | [`publish-python.yml`](.github/workflows/publish-python.yml) | PyPI, `pypi-<distribution>` |
| TypeScript | `package.json`; `src/version.ts` is generated from it | [`publish-typescript.yml`](.github/workflows/publish-typescript.yml) | npm, `npm-<name>`, where `<name>` omits the npm scope |

A TypeScript version is set with one command,
`npm version X.Y.Z --no-git-tag-version --workspace <package-dir>`, which updates
`package.json` and the root lockfile, and runs the package's `version` script to regenerate
`src/version.ts` through `tools/write-version.mjs`. Never edit `src/version.ts` by hand.

1. Open a release pull request that sets the version and renames the `[Unreleased]`
   section of `CHANGELOG.md` to `[X.Y.Z] - YYYY-MM-DD`. The version changes only in a
   release pull request, so `main` never declares an unpublished version.
2. Merge it once the package's verify workflow passes.
3. A maintainer tags the merge commit and pushes the tag:

   ```bash
   git tag <package-dir>/vX.Y.Z <merge-commit>
   git push origin <package-dir>/vX.Y.Z
   ```

4. The push starts the language's publish workflow, which confirms the tagged commit is on
   `main`, runs `python tools/check_release.py <package-dir> X.Y.Z`, re-runs the package's
   `make verify`, and builds the distribution. Publishing then waits for a maintainer to
   approve the deployment environment. A Python package is uploaded to PyPI through Trusted
   Publishing. A TypeScript package is published to npm with provenance, through Trusted
   Publishing when the package has a trusted publisher and otherwise with the `NPM_TOKEN`
   secret of its deployment environment. A prerelease such as `1.3.0-rc.1` is published
   under the `next` dist-tag rather than `latest`.

Release tags can be created, moved or deleted only by maintainers. A published version is
never re-uploaded; a defect is corrected by releasing a new version.

### Releasing the specification

The specification follows [Semantic Versioning](https://semver.org/) as applied to the set
of conformant records:

| Change | Version |
| --- | --- |
| Editorial: prose, examples, descriptions, with the set of conformant records unchanged | Patch |
| Additive: a record that uses the change is conformant only from this version on, such as a new optional field or enumeration value | Minor |
| Invalidating: a record conformant under the previous version is no longer conformant | Major |

`main` holds the working draft of the next version. The draft is marked by a `-dev`
suffix on the schema `$id`, for example
`https://openaudr.dev/spec/v1.1.0-dev/audr.schema.json`, while the `spec_version`
example names the version being prepared, `1.1.0`. A record never carries a `-dev`
version, and no SDK is released from a `-dev` schema. Every pull request that changes
the specification records its change under `[Unreleased]` in
[`spec/CHANGELOG.md`](spec/CHANGELOG.md).

1. Open a release pull request that removes the `-dev` suffix from `$id`, renames the
   `[Unreleased]` section of `spec/CHANGELOG.md` to `[X.Y.Z] - YYYY-MM-DD`, and
   regenerates `spec/SPEC.md` with `make spec` and the core SDK schema files, which
   embed the `$id`, with `make models` and `make schema` in the core packages. It
   changes nothing else.
2. Merge it once the specification verify workflow passes.
3. A maintainer confirms the merge commit is ready, tags it and pushes the tag:

   ```bash
   python tools/check_release.py spec X.Y.Z
   git tag spec/vX.Y.Z <merge-commit>
   git push origin spec/vX.Y.Z
   ```

4. The maintainer creates a GitHub Release for the tag with the changelog section as its
   notes, and publishes `audr.schema.json` and `SPEC.md` from the tagged commit at
   `https://openaudr.dev/spec/vX.Y.Z/`. The hosted files are byte-identical to the tagged
   files; the `$id` check in `make lint` depends on it.
5. Open a pull request that starts the next draft: `$id` to `vX.Y+1.0-dev`, the
   `spec_version` example to `X.Y+1.0`, and an empty `[Unreleased]` section. If the next
   release turns out to be a patch or a major, the release pull request corrects the
   number.
6. Release the core SDKs, which regenerate their schema from the published version, and
   then any adapter or sink that uses the new fields.

## Documentation

Use the ownership table below to place reference information; link to its canonical
description elsewhere.

| Document | Audience | Depth |
| --- | --- | --- |
| `README.md` | A reader who uses the software | Repository, tier, component, language package |
| `CONTRIBUTING.md` | A reader who wants a change accepted | Repository and tier only |
| `AGENTS.md` | Anyone working inside that tree — a coding agent or a maintainer | Repository, tier, language package |
| `IMPLEMENTATIONS.md` | A reader looking for an adapter, sink or tool maintained outside this repository | Repository |
| `docs/*.md` | A reader who uses the software and needs the full reference | Language package |

| Fact | Home |
| --- | --- |
| What an adapter is; what a sink is | `adapters/README.md`; `sinks/README.md` |
| The sink contract and delivery states | `adapters/core/README.md` |
| Package naming, repository setup, the shared toolchain, releasing a package | This document |
| Implementing a new adapter or sink | `adapters/CONTRIBUTING.md`; `sinks/CONTRIBUTING.md` |
| Third-party adapters, sinks and tools | `IMPLEMENTATIONS.md` |
| The criteria for listing a third-party implementation | This document |
| How to work inside one package | That package's `AGENTS.md` |
| Data-handling prohibitions | `SECURITY.md` |
| The example AUDR record | `README.md` |
| Reference detail a package's README is too long to carry | That package's `docs/` |

Rules that follow from the table:

- A `*/python/README.md` is the distribution's long description on PyPI, and a
  `*/typescript/README.md` is the package's page on npm. Each is self-contained,
  user-facing only, and links outward with absolute `https://github.com/openaudr/audr/...`
  URLs.
- No Markdown file states a distribution version. Use a PyPI or npm badge;
  `make versions` enforces this.
- Every code block in a `README.md` is either runnable exactly as shown, or visibly elided
  with `...` and a comment naming where the full form lives. No code block appears in two
  READMEs.
- Every relative link resolves; `make links` enforces this.

## Pull requests

- Address one concern per pull request.
- Describe the problem being solved, not only the change being made.
- Reference the issue the pull request resolves, where one exists.
- Where the change affects [`audr.schema.json`](spec/audr.schema.json),
  state which records become valid, or invalid, that were not before.

[`SPEC.md`](spec/SPEC.md) is a generated document: the field tables are
derived from the schema. Propose a change to a field's type, requirement level,
or description in [`audr.schema.json`](spec/audr.schema.json) rather than
in the rendered specification.

## Licensing

Contributions are accepted under the [Apache License 2.0](LICENSE), which covers
this repository. By submitting a contribution you certify that you have the
right to submit it under that licence.
