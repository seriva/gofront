# Lowering Analyses, Code Synthesis & Reachability in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-checker-expressions-statements-and-generics-plan.md](../03-checker/02-checker-expressions-statements-and-generics-plan.md). Split from the original lowering-and-linking plan; ports all 20 files of `src/lower/` (8,960 JS LOC) into `internal/lower`. Prerequisite for [02-linking-caches-and-compiler-dag-plan.md](02-linking-caches-and-compiler-dag-plan.md). Starts only after the `03-checker/02` Task 4.4 stop-rule checkpoint has passed (or the user decided to continue). The `LowerResult` fields and names mirror the JS `src/lower/lower-result.js` from [01-side-tables-scaffolding-plan.md](../01-prep/01-side-tables-scaffolding-plan.md); this plan's analyses are diffed against JS by the `lower` parity stage in `04-lowering/02` Task 3.4. **Refine exact JS function/line checklists just-in-time after v2.3.0 merges.** **Model tier:** Qwen4 (once refined).  
**Release note:** Ports GoFront's lowering analyses, range-over-func defer ownership, `fmt`/`encoding/json`/`errors.As` code synthesis, and whole-program dead-code elimination into Go with immutable side-table outputs.  

---

## Goal

Build `internal/lower` using an exhaustive typed Go AST walker (replacing dynamic `Object.keys` JS walks) and an immutable `LowerResult` side-table so both JS and WASM backends consume exact analysis/synthesis results without mutating cached ASTs or relying on package-level mutable counters.

**Done means:**
- `go test -race -count=5 ./internal/lower/...` passes with deterministic reachability/DCE/synthesis outputs.
- All generated `fmt`, `encoding/json`, and `errors.As` Go snippets parse and check cleanly with `02-frontend/05–07` and `03-checker` packages.
- `node scripts/check-go-layers.js` and `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Typed AST walker, boxing, escape, ownership (incl. owned-local `append`), captures, bounds/BCE, assign order, function/defer/range-over-func lowering, globals, embedding, local types, `errors.As`, `goTypeName`, `gen-types`, `fmt` formatters (per-kind, blank `_` fields), `json` codecs, whole-program reachability & fixpoint DCE | `internal/lower/*.go` (porting all 20 files of `src/lower/`) | |
| **Excluded: deferred** | `internal/diag`, `internal/link`, `internal/compiler`, and daemon lowering parity gate | Handled in `04-lowering/02` (Task 3.4: `GOFRONT_PARITY_STAGE=lower` diffs lowered AST + `LowerResult` across the helper-routed suites) | Keeps lowering cleanly separated from caches and multi-package DAG; nearly every test imports `fmt`, so whole-suite lowering parity needs `04-lowering/02`'s stdlib loader |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Lowering size | 8,960 JS LOC across 20 files; largest: `src/lower/json-codecs.js` (1,927L), `src/lower/fmt-formatters.js` (1,092L), `src/lower/functions.js` (800L), `src/lower/reachability.js` (780L), `src/lower/bounds.js` (568L), `src/lower/gen-types.js` (498L), `src/lower/captures.js` (466L), `src/lower/local-types.js` (452L) | `wc -l src/lower/*.js` |
| Smaller modules | `globals.js` (353L), `assign-order.js` (282L), `ownership.js` (252L), `go-type-name.js` (246L), `index.js` (228L), `errors-as.js` (185L), `walk.js` (172L), `embedding.js` (167L), `escape.js` (164L), `range.js` (136L), `boxing.js` (130L), `escapes.js` (62L) | `wc -l src/lower/*.js` |
| v2.3.0 overlap | v2.3.0 modifies `fmt-formatters.js`, `json-codecs.js`, `functions.js`, `range.js`, `ownership.js`, `captures.js`, `escape.js`, `errors-as.js`; pin exact JS function ranges after v2.3.0 merges | Audit of `plans/v2.3.0/05–07` |

---

## Approach

### 1. Architecture & Design Decisions
- **Typed AST walker (`walk.go`):** Exhaustive Go type switch over `ast.Node`, zero reflection.
- **Immutable `LowerResult` (`lower.go`):** `BoxedVars`, `Ownership`, `Functions`, `Captures`, `Escapes`, `EmbeddedStubs`, `NeverAssignedGlobals`, `InitPathFunctions`, `CachedGlobalsByFunc`, `BoundsMarks`, `NilCheckMarks`, `DeferOwners` (for range-over-func `defer` ownership), `ElemAddrTaken`, and per-result `IterStateCounter`.
- **Canonical naming & synthesis:** One `GoTypeName` speller (`go_type_name.go`); per-kind `fmt` formatter registration handling blank `_` fields as zero values without selecting `x._`; `encoding/json` codecs; fixpoint unreferenced top-level decl sweep in `reachability.go`.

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

### Phase 1: AST walker & per-function analyses
- [ ] Task 1.1: Port typed `walk.go`, `boxing.go`, `escape.go`, and `escapes.go`
  - Files: `internal/lower/walk.go`, `internal/lower/boxing.go`, `internal/lower/escape.go`, `internal/lower/escapes.go`
  - Test: `internal/lower/analysis_test.go` (exhaustive AST walk, address-taken boxing, escaping params)
  - Done when: `go test ./internal/lower -run Analysis` passes with zero unhandled AST kinds
- [ ] Task 1.2: Port `ownership.go` and `captures.go`
  - Files: `internal/lower/ownership.go`, `internal/lower/captures.go`
  - Test: `internal/lower/ownership_captures_test.go` (owned-local `append`, `elementAddressTypes`, closure capture scopes)
  - Done when: `go test ./internal/lower -run 'Ownership|Captures'` passes
- [ ] Task 1.3: Port `bounds.go` and `assign_order.go`
  - Files: `internal/lower/bounds.go`, `internal/lower/assign_order.go`
  - Test: `internal/lower/bounds_assign_test.go` (mirrors `test/unit/compiler/assign-order.test.js`)
  - Done when: `go test ./internal/lower -run 'Bounds|Assign'` passes

### Phase 2: Structural lowering passes
- [ ] Task 2.1: Port `functions.go` (builtin values, forwarded tuples, defer normalization, named returns)
  - Files: `internal/lower/functions.go`
  - Test: `internal/lower/functions_test.go` (mirrors `test/unit/compiler/lower.test.js`)
  - Done when: `go test ./internal/lower -run Functions` passes
- [ ] Task 2.2: Port `range.go` (range-over-func lowering & `DeferOwners`)
  - Files: `internal/lower/range.go`
  - Test: `internal/lower/range_test.go` (single/nested range-over-func, enclosing func/closure/method)
  - Done when: `go test ./internal/lower -run Range` passes
- [ ] Task 2.3: Port `globals.go`, `embedding.go`, `local_types.go`, `errors_as.go`, and `lower.go`
  - Files: `internal/lower/globals.go`, `internal/lower/embedding.go`, `internal/lower/local_types.go`, `internal/lower/errors_as.go`, `internal/lower/lower.go`
  - Test: `internal/lower/structural_test.go` (never-assigned globals, init-path caches, embedded stubs, local types, `errors.As`)
  - Done when: `Lower()` populates complete `LowerResult` with zero package-level state

### Phase 3: Type naming & code synthesis (`fmt` & `json`)
- [ ] Task 3.1: Port `go_type_name.go` and `gen_types.go`
  - Files: `internal/lower/go_type_name.go`, `internal/lower/gen_types.go`
  - Test: `internal/lower/type_name_test.go` (mirrors `test/unit/stdlib/fmt-types.test.js`)
  - Done when: `go test ./internal/lower -run TypeName` passes
- [ ] Task 3.2: Port `fmt_formatters.go` (per-kind registration & blank fields)
  - Files: `internal/lower/fmt_formatters.go`
  - Test: `internal/lower/fmt_formatters_test.go` (mirrors `test/unit/builtins/fmt-verbs.test.js` generator cases)
  - Done when: generated formatter Go parses and checks cleanly
- [ ] Task 3.3: Port `json_codecs.go`
  - Files: `internal/lower/json_codecs.go`
  - Test: `internal/lower/json_codecs_test.go` (mirrors `test/unit/builtins/json-advanced.test.js` codec cases)
  - Done when: generated codec Go parses and checks cleanly

### Phase 4: Whole-program reachability & DCE
- [ ] Task 4.1: Port `reachability.go` (user + stdlib closure & fixpoint sweep)
  - Files: `internal/lower/reachability.go`
  - Test: `internal/lower/reachability_test.go` (receiver-qualified methods, interfaces, library/test-driver roots, fixpoint sweep)
  - Done when: `go test -count=5 ./internal/lower -run Reach` passes
- [ ] Task 4.2: Verify DCE edge cases (dot-imports, mangled types, blank funcs)
  - Files: `internal/lower/reachability_test.go`
  - Test: mirrors `test/unit/compiler/{dce-funcs,dce-methods,reachability-user}.test.js`
  - Done when: `go test -race -count=5 ./internal/lower/...` passes 100%
