# JS Side Tables — Part 1: Snapshot, Freeze Guard & Serializer Scaffolding — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Split from the original monolithic JS side-tables plan (user decision 2026-12-20: do the side-table refactor in JS before the Go port). Runs after v2.3.0 ([05-hardening-plan.md](../../v2.3.0/05-hardening-plan.md), [06-hardening-2-plan.md](../../v2.3.0/06-hardening-2-plan.md), [07-runtime-speed-size-plan.md](../../v2.3.0/07-runtime-speed-size-plan.md)) and may run in parallel with [04-go-workspace-and-daemon-plan.md](04-go-workspace-and-daemon-plan.md) and [05-dual-compiler-harness-and-ci-plan.md](05-dual-compiler-harness-and-ci-plan.md) (only shared file is `test/unit/helpers.js`, see *Invariants*). Prerequisite for [02-js-checker-side-tables-plan.md](02-js-checker-side-tables-plan.md) and [03-js-lowering-and-backend-side-tables-plan.md](03-js-lowering-and-backend-side-tables-plan.md). **Model tier:** Frontier.  
**Release note:** Internal test-harness and compiler scaffolding with no change in behaviour or output.  

---

## Goal

Stand up the safety gates and empty side-table containers before migrating any AST annotations:
1. Byte-identical output snapshot harness (`GOFRONT_OUTPUT_SNAPSHOT=record|verify`) covering every helper-routed unit compile and every `example/` build.
2. Opt-in AST deep-freeze guard (`GOFRONT_FREEZE_AST=1`, off by default until `01-prep/03` finishes the migration).
3. Empty `Info` (`src/typechecker/info.js`) and `LowerResult` (`src/lower/lower-result.js`) classes threaded through `src/compiler.js` to downstream stages.
4. `keepSideTables` option plus deterministic parity serializer (`test/unit/side-tables-json.js`) matching the JSON format produced by Go in `03-checker/02` and `04-lowering/02`.

**Done means:**
- `GOFRONT_OUTPUT_SNAPSHOT=record npm test` then `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` passes with zero hash diffs.
- `test/unit/compiler/output-snapshot.test.js`, `test/unit/compiler/freeze-ast.test.js`, and `test/unit/compiler/side-tables-json.test.js` pass.
- `compileFiles`/`compileDir` accept `{ keepSideTables: true }` and return each package's `Info`/`LowerResult` shells without changing any compiler output.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Snapshot harness, opt-in AST freeze guard, empty `Info`/`LowerResult` shells threaded through `src/compiler.js`, `keepSideTables`, deterministic parity serializer | `test/unit/helpers.js`, `scripts/build-examples.js`, `src/compiler.js`, `src/typechecker/info.js`, `src/lower/lower-result.js`, `test/unit/side-tables-json.js`, `test/unit/compiler/{output-snapshot,freeze-ast,side-tables-json}.test.js` | |
| **Excluded: deferred** | Moving checker `._x` writes/reads to `Info` | [02-js-checker-side-tables-plan.md](02-js-checker-side-tables-plan.md) | Keeps scaffolding PR small and independently verifiable |
| **Excluded: deferred** | Moving lowering/backend/link writes to `LowerResult`/maps and enabling `GOFRONT_FREEZE_AST=1` in CI | [03-js-lowering-and-backend-side-tables-plan.md](03-js-lowering-and-backend-side-tables-plan.md) | Lands after checker migration is green |
| **Excluded: deferred** | Any behaviour or output change | — | Byte-identical refactor only |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| No output gate exists | No script records or compares compiler output across a refactor; v2.3.0 plans checked byte-identity by hand per example | `ls scripts/`; `grep -l byte-identical scripts test/perf` |
| Shared `helpers.js` | `test/unit/helpers.js` is also edited by `01-prep/05` (`GOFRONT_COMPILER` dispatch); different functions, cleanly rebaseable | Read of `test/unit/helpers.js` |

---

## Approach

### 1. Architecture & Design Decisions
- **Output snapshot (`GOFRONT_OUTPUT_SNAPSHOT=record|verify`):** `test/unit/helpers.js` hashes (SHA-256) the JS, WASM, WAT and source map of every helper-routed compile, keyed by `testFile` + `testName` + call ordinal, into `node_modules/.cache/gofront/output-snapshot.json`; `verify` fails the test on any hash change. `scripts/build-examples.js` does the same for `example/` builds.
- **Freeze guard (`GOFRONT_FREEZE_AST=1`, test-only):** `src/compiler.js` deep-freezes each parsed program before checking and each lowered program before emission when the env var is set. Non-enumerable templ keys and token instances are frozen too. Off by default (cost), turned on in CI by `01-prep/03`.
- **Empty `Info` / `LowerResult` shells:** `src/typechecker/info.js` and `src/lower/lower-result.js` export `Info` and `LowerResult` backed by `Map`s (not `WeakMap` — per-compile lifetime, cheaper V8 lookups) with camelCase accessor names matching `03-checker/01` and `04-lowering/01`.
- **Parity serialization (`test/unit/side-tables-json.js`):** walks the AST (parsed for `Info`, lowered for `LowerResult`) in pre-order and keys each entry by `<file>#<preorder ordinal>:<node kind>`, so nodes created by lowering (which may share positions) still get stable keys. Types print with `typeStr`, constants with their exact text. `03-checker/02` and `04-lowering/02` produce the same JSON from Go.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify`).
- `GOFRONT_FREEZE_AST` unset adds zero freezing overhead.
- `test/unit/helpers.js` changes stay isolated to snapshot hooks so rebasing against `01-prep/05` is conflict-free.

### 3. Edge Cases & Error Handling
- Missing snapshot file under `GOFRONT_OUTPUT_SNAPSHOT=verify` fails clearly with instructions to run `record` first.
- Deep-freeze cycles (if any AST parent/shared pointer exists) are guarded by a `WeakSet` of visited objects.

---

## Implementation Tasks

### Phase 1: Output snapshot, freeze guard, empty side tables & serializer
- [ ] Task 1.1: Add `GOFRONT_OUTPUT_SNAPSHOT=record|verify` to `test/unit/helpers.js` and `scripts/build-examples.js`; record the baseline
  - Files: `test/unit/helpers.js`, `scripts/build-examples.js`
  - Test: `test/unit/compiler/output-snapshot.test.js` (a changed byte fails `verify` naming the test and artifact; unchanged passes)
  - Done when: `GOFRONT_OUTPUT_SNAPSHOT=record npm test` then `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` passes
- [ ] Task 1.2: Add `GOFRONT_FREEZE_AST` (off by default) and the `Info`/`LowerResult` classes with no fields yet, threaded through `src/compiler.js` to the backends
  - Files: `src/compiler.js`, `src/typechecker/info.js`, `src/lower/lower-result.js`
  - Test: `test/unit/compiler/freeze-ast.test.js` (a write onto a frozen parsed node throws under the flag; the flag off adds no freezing)
  - Done when: `npm test` passes and snapshot verifies
- [ ] Task 1.3: Add `keepSideTables` and `test/unit/side-tables-json.js`
  - Files: `src/compiler.js`, `test/unit/side-tables-json.js`
  - Test: `test/unit/compiler/side-tables-json.test.js` (serializer is stable across 5 runs and keys rewritten nodes uniquely)
  - Done when: `node test/unit/run.js compiler/side-tables-json.test.js` passes
