# Lowering Analyses, Code Synthesis & Reachability in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-checker-expressions-statements-and-generics-plan.md](../03-checker/02-checker-expressions-statements-and-generics-plan.md). Split from the original lowering-and-linking plan; ports all 20 files of `src/lower/` (`10,102` JS LOC on `383e69e2`) into `internal/lower`. Prerequisite for [02-linking-caches-and-compiler-dag-plan.md](02-linking-caches-and-compiler-dag-plan.md). Starts only after the `03-checker/02` Task 13 stop-rule checkpoint has passed (or the user decided to continue). The `LowerResult` fields and names mirror the JS `src/lower/lower-result.js` from [01-side-tables-scaffolding-plan.md](../01-prep/01-side-tables-scaffolding-plan.md) and [03-js-lowering-and-backend-side-tables-plan.md](../01-prep/03-js-lowering-and-backend-side-tables-plan.md); this plan's analyses are diffed against JS by the `lower` parity stage in `04-lowering/02` Task 9. **Not executable until refined:** v2.3.0 is released (`383e69e2`); after `01-prep/03` lands, refine via `/bs-plan` to pin exact JS function/line checklists and split into `≤100 JS LOC/task (≤150 Go prod LOC)` tasks (sequential `≤15`-task plans if >15 tasks) before executing on `Qwen4 A3B`. **Model tier:** Qwen4 (once refined).  
**Release note:** None — internal port with no user-visible change until the Go compiler ships in v3.0.0 ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Build `internal/lower` using an exhaustive typed Go AST walker (replacing dynamic `Object.keys` JS walks) and an immutable `LowerResult` side-table so both JS and WASM backends consume exact analysis/synthesis results without mutating cached ASTs or relying on package-level mutable counters.

**Done means:**
- `go test -race -count=5 ./internal/lower/...` passes with deterministic reachability/DCE/synthesis outputs.
- All generated `fmt`, `encoding/json`, and `errors.As` Go snippets parse and check cleanly with `02-frontend/05a–07b` and `03-checker` packages.
- `node scripts/check-go-layers.js` and `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Typed AST walker, boxing, escape, ownership (incl. `collectReferencedNames`, `closureRefers`, `markSliceOwnership`, `ownFlagName`), captures, bounds/BCE, assign order, function/defer/range-over-func lowering (`DeferOwners`/`DEFER_CELL_NAME` in `functions.go`), globals, embedding, local types, `errors.As` (`implements(ERROR)`), `goTypeName`, `gen-types`, `fmt` formatters (program-wide kind set + `RegisterFloat`/`RegisterComplex`, `describeInt`, `JSON_ANY_TYPES`, blank `_` fields), `json` codecs (`decodesIntoAny`), whole-program Go AST reachability (`RegisterFloat`/`RegisterComplex`, `extraFmtHooks`, `_reachCrossTargetFmtKinds`) | `internal/lower/*.go` (porting all 20 files of `src/lower/`) | |
| **Excluded: deferred** | Fixpoint unreferenced top-level JS declaration sweep (`sweepDeadDeclarations` in `src/backend/js/dead-decls.js`) | `05-js-backend/01` (`dead_decls.go`), invoked via `04-lowering/02`'s `Emitter` hook | Operates on emitted JS bundles/tokens, not Go ASTs |
| **Excluded: deferred** | `internal/diag`, `internal/link`, `internal/compiler`, and daemon lowering parity gate | Handled in `04-lowering/02` (Task 9: `GOFRONT_PARITY_STAGE=lower` diffs lowered AST + `LowerResult` across the helper-routed suites) | Keeps lowering cleanly separated from caches and multi-package DAG; nearly every test imports `fmt`, so whole-suite lowering parity needs `04-lowering/02`'s stdlib loader |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; after `05-hardening`, `06-hardening-2`, and `07-runtime-speed-size` merged).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Lowering size | **10,102** JS LOC across 20 files (+1,142L vs `ff333997`); largest: `src/lower/json-codecs.js` (2,083L, +156L), `src/lower/fmt-formatters.js` (1,379L, +287L), `src/lower/ownership.js` (928L, +676L), `src/lower/functions.js` (867L, +67L), `src/lower/reachability.js` (813L, +33L), `src/lower/bounds.js` (568L), `src/lower/gen-types.js` (506L, +8L), `src/lower/local-types.js` (452L) | `wc -l src/lower/*.js` |
| Smaller modules | `captures.js` (356L, -110L: `collectReferencedNames` moved to `ownership.js`), `globals.js` (353L), `assign-order.js` (282L), `go-type-name.js` (246L), `index.js` (241L, +13L), `errors-as.js` (197L, +12L), `walk.js` (172L), `embedding.js` (167L), `escape.js` (164L), `range.js` (136L), `boxing.js` (130L), `escapes.js` (62L) | `wc -l src/lower/*.js` |
| Intra-package import order | `escape.js` imports `captures.js`/`ownership.js`; `captures.js` imports `functions.js`/`range.js`; `functions.js` imports `range.js`; `errors-as.js` imports `gen-types.js`. Also `DEFER_CELL_NAME`/`markDeferOwnersForDecl`/`hasDefer(body, owner)` live in `src/lower/functions.js:17-101` (not `range.js`), and the fixpoint JS declaration sweep lives in `src/backend/js/dead-decls.js` (not `reachability.js`) | `grep 'from "\./' src/lower/*.js`; read of `src/lower/functions.js:17-101`, `src/link/stdlib.js:629` |
| v2.3.0 additions (`05`–`07`) | `ownership.js`: `collectReferencedNames`, `closureRefers`, `markSliceOwnership` (`_ownFlag`/`_ownClear`/`_ownSet`), `ownFlagName`. `fmt-formatters.js`: `describeInt`/`WIDE_INT_KINDS`, program-wide kind set + `RegisterFloat`/`RegisterComplex` returning `fmtKinds`, `JSON_ANY_TYPES` via `options.decodesAny`, `qualifierFor`, blank `_` `zeroExpr`. `json-codecs.js`: `decodesIntoAny` setting `options.decodesAny`. `reachability.js`: `RegisterFloat`/`RegisterComplex` → `"fmtrt"`, `FMT_KIND_HOOKS`, `extraFmtHooks`, `_reachCrossTargetFmtKinds()`. `errors-as.js`: `classifyTarget` `implements(ERROR)`. `gen-types.js`: `TemplDecl`/`CssDecl` in `declaredNames`, `t._modPath` in `TypeSpeller`. Pin exact JS line checklists after `01-prep/03` lands | `git diff --stat ff333997..383e69e2 -- src/lower/` |

---

## Approach

### 1. Architecture & Design Decisions
- **Typed AST walker (`walk.go`):** Exhaustive Go type switch over `ast.Node`, zero reflection.
- **Immutable `LowerResult` (`lower.go`):** `BoxedVars`, `Ownership`, `SliceOwnership` (`OwnFlag`, `OwnSet`, `OwnClear` from `ownership.js`), `Functions`, `Captures`, `Escapes`, `EmbeddedStubs`, `NeverAssignedGlobals`, `InitPathFunctions`, `CachedGlobalsByFunc`, `BoundsMarks`, `NilCheckMarks`, `DeferOwners` (for range-over-func `defer` ownership, produced by `functions.go`), `ElemAddrTaken`, and per-result `IterStateCounter`, mirroring `01-prep/03`'s full 24-name `src/lower/lower-result.js` 1:1.
- **Canonical naming & synthesis:** One `GoTypeName` speller (`go_type_name.go`); per-kind `fmt` formatter registration (`fmtKinds` + `describeInt` + `JSON_ANY_TYPES` via `decodesAny`) handling blank `_` fields as zero values without selecting `x._`; `encoding/json` codecs (setting `decodesAny`); Go AST reachability closure in `reachability.go` (incl. `RegisterFloat`/`RegisterComplex` and `_reachCrossTargetFmtKinds()`). The fixpoint unreferenced top-level JS declaration sweep lives in `05-js-backend/01` `dead_decls.go`.

### 2. Invariants & Safety Bounds
- `internal/lower` sits at Layer 4.
- Reachability/DCE sets and generated helper lists iterate in the order the JS code produces them, never Go maps (`01-prep/04` *Deterministic output*): JS `Map`/`Set` iteration becomes `jscompat.OrderedMap`/`OrderedSet`, not a sorted slice, unless the JS code sorts (`01-prep/04` *JS semantics the Go port must reproduce*).
- Synthesized `fmt`/`json`/`errors.As` Go source and any number or string literal in it is produced with `jscompat.FormatNumber`/`Stringify` where the JS used `String(n)`/`JSON.stringify`, so the generated source (and everything compiled from it) is byte-identical.
- Zero package-level mutable counters; all state lives on per-compile structs.

### 3. Edge Cases & Error Handling
- Range-over-func `defer` maps `DeferOwners` to the nearest real enclosing function (closure, method, or generic func).
- Blank `_` struct fields in `fmt` emit zero values without field lookup.
- Owned-local `append` clears ownership on `range`, aliasing, or read-only closure capture.

---

## Implementation Tasks

Tasks below are ordered in the exact acyclic topological order of `src/lower/` (pre-refinement — see **Related** for re-splitting after `01-prep/03` lands).

- [ ] Task 1: Port leaf modules `walk.go`, `range.go`, `boxing.go`, `embedding.go`, and `escapes.go`
  - Files: `internal/lower/walk.go`, `internal/lower/range.go`, `internal/lower/boxing.go`, `internal/lower/embedding.go`, `internal/lower/escapes.go`
  - Test: `internal/lower/analysis_test.go` (exhaustive AST walk, range-over-func helpers, address-taken boxing, embedded stubs)
  - Done when: `go test ./internal/lower -run 'Analysis|Range'` passes with zero unhandled AST kinds
- [ ] Task 2: Port `bounds.go`, `assign_order.go`, `globals.go`, and `local_types.go`
  - Files: `internal/lower/bounds.go`, `internal/lower/assign_order.go`, `internal/lower/globals.go`, `internal/lower/local_types.go`
  - Test: `internal/lower/bounds_assign_test.go` (mirrors `test/unit/compiler/assign-order.test.js`; never-assigned globals, init-path caches, local types)
  - Done when: `go test ./internal/lower -run 'Bounds|Assign|Globals'` passes
- [ ] Task 3: Port `functions.go` (builtin values, forwarded tuples, defer normalization, named returns, `DEFER_CELL_NAME`, `markDeferOwnersForDecl`, `hasDefer(body, owner)`)
  - Files: `internal/lower/functions.go`
  - Test: `internal/lower/functions_test.go` (mirrors `test/unit/compiler/lower.test.js`; single/nested range-over-func `DeferOwners` enclosing func/closure/method)
  - Done when: `go test ./internal/lower -run Functions` passes
- [ ] Task 4: Port `ownership.go` (`collectReferencedNames`, `closureRefers`, `markSliceOwnership`, `ownFlagName`, `_ownFlag`/`_ownClear`/`_ownSet`)
  - Files: `internal/lower/ownership.go`
  - Test: `internal/lower/ownership_test.go` (owned-local `append`, `elementAddressTypes`, clearing on `range`/alias/read-only capture)
  - Done when: `go test ./internal/lower -run Ownership` passes
- [ ] Task 5: Port `captures.go` (incl. `DEFER_CELL_NAME` capture) and `escape.go`
  - Files: `internal/lower/captures.go`, `internal/lower/escape.go`
  - Test: `internal/lower/captures_escape_test.go` (closure capture scopes, escaping params, yield defer cell capture)
  - Done when: `go test ./internal/lower -run 'Captures|Escape'` passes
- [ ] Task 6: Port `lower.go` (`LowerResult`, `Lower`, `PrepareLoweredPrograms`)
  - Files: `internal/lower/lower.go`
  - Test: `internal/lower/structural_test.go`
  - Done when: `Lower()` populates complete `LowerResult` mirroring `01-prep/03` with zero package-level state
- [ ] Task 7: Port `go_type_name.go` and `gen_types.go` (incl. `TemplDecl`/`CssDecl` in `declaredNames` and `t._modPath` in `TypeSpeller`)
  - Files: `internal/lower/go_type_name.go`, `internal/lower/gen_types.go`
  - Test: `internal/lower/type_name_test.go` (mirrors `test/unit/stdlib/fmt-types.test.js`)
  - Done when: `go test ./internal/lower -run TypeName` passes
- [ ] Task 8: Port `errors_as.go` (incl. `classifyTarget` `implements(ERROR)`) and `fmt_formatters.go` (`describeInt`/`WIDE_INT_KINDS`, program-wide kind set + `RegisterFloat`/`RegisterComplex` + `fmtKinds`, `JSON_ANY_TYPES` via `decodesAny`, `qualifierFor`, blank `_` fields)
  - Files: `internal/lower/errors_as.go`, `internal/lower/fmt_formatters.go`
  - Test: `internal/lower/fmt_formatters_test.go` (mirrors `test/unit/builtins/fmt-verbs.test.js` generator cases and `errors.As` target checks)
  - Done when: generated `errors.As` and formatter Go parse and check cleanly
- [ ] Task 9: Port `json_codecs.go` (incl. `decodesIntoAny` setting `decodesAny` for `fmt_formatters.go`)
  - Files: `internal/lower/json_codecs.go`
  - Test: `internal/lower/json_codecs_test.go` (mirrors `test/unit/builtins/json-advanced.test.js` codec cases)
  - Done when: generated codec Go parses and checks cleanly
- [ ] Task 10: Port `reachability.go` (user + stdlib closure, `RegisterFloat`/`RegisterComplex` → `"fmtrt"`, `FMT_KIND_HOOKS`, `extraFmtHooks`, `_reachCrossTargetFmtKinds`)
  - Files: `internal/lower/reachability.go`
  - Test: `internal/lower/reachability_test.go` (receiver-qualified methods, interfaces, library/test-driver roots, cross-target fmt hooks)
  - Done when: `go test -count=5 ./internal/lower -run Reach` passes
- [ ] Task 11: Verify DCE edge cases & full `internal/lower` `-race` parity (dot-imports, mangled types, blank funcs)
  - Files: `internal/lower/reachability_test.go`
  - Test: mirrors `test/unit/compiler/{dce-funcs,dce-methods,reachability-user}.test.js`
  - Done when: `go test -race -count=5 ./internal/lower/...` passes 100%
