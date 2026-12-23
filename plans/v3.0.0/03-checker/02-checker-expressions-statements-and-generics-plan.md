# Checker: Expressions, Statements, Generics, Templ & Parity Gate in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-checker-constants-scopes-and-operators-plan.md](01-checker-constants-scopes-and-operators-plan.md). Split from the original typechecker plan; completes `internal/checker` (~6,300 JS LOC on `ff333997`: `src/typechecker/{expressions,statements,host-func,termination,clone-ast}.js` minus the ~200-line type-helper closure `03-checker/01` ports, plus the body-checking half of `src/typechecker/index.js` and v2.3.0's `print-operand` module). Fills `03-checker/01`'s `exprChecker` seam. Prerequisite for [01-lowering-analyses-and-synthesis-plan.md](../04-lowering/01-lowering-analyses-and-synthesis-plan.md). **Refine exact JS function/line checklists just-in-time after v2.3.0 merges.** **Model tier:** Qwen4 (once refined).  
**Release note:** Completes GoFront's Go type checker across expressions, built-ins, `.d.ts` interop, statements/switches, generics inference, `.templ`/`gom.Signal`, and passes differential parity against the JS checker and real Go.  

---

## Goal

Finish `internal/checker` on top of `03-checker/01`, expose the `"check"` RPC in `internal/daemon`, and prove 100% verdict/message parity across all 26 `test/unit/types/*.test.js` suites, `test/unit/fixtures/conformance/{accept,reject}`, `npm run fuzz:check`, and `npm run conformance:go` (with any intentional exact-constant diffs recorded in `test/unit/go-divergences.json`).

**Done means:**
- `go test -race -count=5 ./internal/checker/...` passes.
- `GOFRONT_COMPILER=both GOFRONT_PARITY_STAGE=check node test/unit/run.js types/ language/ builtins/ stdlib/` passes (including `test/unit/types/go-checker-parity.test.js` and all conformance fixtures, except entries in `test/unit/go-divergences.json` backed by real Go): verdict, ordered diagnostics, and serialized `Info` match. The `check` stage is required because these suites compile through `compile()`/`compileWasm()`, which reach Go `compileFiles` only from `05-js-backend/02`; plain `both` would fail every test with `MethodNotFound`.
- **Stop-rule checkpoint passed** (Task 4.4): the Go front end is at least 3× faster than the JS one, or the user has decided how to proceed (roadmap *Why & success measure*).
- `GOFRONT_COMPILER=go npm run fuzz:check && GOFRONT_COMPILER=go npm run conformance:go` pass with zero new disagreements vs `test/fuzz/check-baseline.txt` and `test/fuzz/conformance-go-baseline.txt`.
- Every `stdlib/` package (68 `.go` files) and every `example/` package type-checks cleanly via the Go checker daemon.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Expressions, composites, unified `checkConstIndex`, built-ins, `.d.ts` host-func interop, statements, switches/`fallthrough`, bare `return` shadowing, termination, `//go:embed` checking, generics/inference/constraint satisfaction, `clone_ast`, `.templ` & `gom.Signal`, daemon `"check"` RPC & parity gate | `internal/checker/{expressions,composites,builtins,print_operand,host_func,statements,switches,termination,decls,embed,generics,inference,clone_ast,templ,signals}.go`, `internal/daemon/handlers.go`, `test/unit/types/go-checker-parity.test.js` | |
| **Excluded: deferred** | Lowering, DCE, codegen, and package DAG compilation | Handled in Stages `04-lowering`–`07-wasm-backend` | Checker emits immutable `Info` only |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `src/typechecker/expressions.js` (4,029L), `src/typechecker/statements.js` (1,333L), `src/typechecker/host-func.js` (218L), `src/typechecker/termination.js` (91L), `src/typechecker/clone-ast.js` (15L), minus the helper closure `03-checker/01` ports (`_deepUnderlying`, `_coreType`, `_typeSetTerms`, `_assignableQuietly`, …; see `03-checker/01` *forward dependency* gap); `src/typechecker/index.js` lines 989–1042 (`_checkEmbedDirectives`…`_embedKind`) and 2303–3032 (templ/css, `_checkIntrinsic`/`_checkNative`, `checkFuncDecl`, `checkMethodDecl`, `checkVarDecl` and helpers) on `ff333997`, 784L; v2.3.0 `print-operand` module (`printOperandForm`, imported by the checker and both backends) | `wc -l src/typechecker/*.js` |
| Conformance & fuzz | 26 files under `test/unit/types/`; `test/fuzz/checkfuzz.js` (`check-baseline.txt`) and `test/fuzz/conformance-go.js` (`conformance-go-baseline.txt`) compare against real Go (`test/fuzz/gocheck`) | `find test/unit/types test/fuzz` |
| v2.3.0 overlap | v2.3.0 modifies `expressions.js` and `statements.js`; pin exact JS function ranges after v2.3.0 merges | Audit of `plans/v2.3.0/05–07` |

---

## Approach

### 1. Architecture & Design Decisions
- **Unified `checkConstIndex(expr, length, what)`:** Single helper shared by index, slice (arrays, pointers to arrays, constant strings, slices), 3-index string slice, and `make`.
- **Generic bodies & inference:** Bodies checked at definition time; type-argument unification + `TypeSet.Satisfies` constraint checks; `clone_ast.go` never mutates cached `ParseCache` ASTs.
- **`.templ` & reactive signals:** Records `gom.Signal[T]` / `gom.Computed[T]` bindings inside `Info.Signals`.

### 2. Invariants & Safety Bounds
- Diagnostics emitted in JS source order, never from Go map iteration (`01-prep/04` *Deterministic output*).
- Columns count UTF-16 code units (`01-prep/04` *Source positions*).
- `internal/checker` sits at Layer 5; zero AST mutation.

### 3. Edge Cases & Error Handling
- `fallthrough` placement (final clause, non-last, nested block), duplicate type-switch cases (`byte`/`uint8`, `nil`), shadowed result params at bare `return` (incl. `if`/`for`/`switch` init).
- Map literals missing keys, blank composite-literal fields marked in `Info.BlankFields`, `errors.As` target check, `(*error)(x)`.
- `import .` of built-in namespaces, unused imports, cross-package unexported members.

---

## Implementation Tasks

### Phase 1: Expressions, built-ins & `.d.ts` host functions
- [ ] Task 1.1: Port expression checking (literals, composites, selectors, calls, assertions) and install it as `03-checker/01`'s `exprChecker`
  - Files: `internal/checker/expressions.go`, `internal/checker/composites.go`, `internal/checker/seam.go`
  - Test: `internal/checker/expressions_test.go` (map literal missing key, blank fields, keyed literals, elided literals, method values/expressions, `errors.As` target check)
  - Done when: all expression kinds emit typed `Info.Types` entries
- [ ] Task 1.2: Port unified `checkConstIndex` and all built-in functions
  - Files: `internal/checker/builtins.go`, `internal/checker/print_operand.go` (`printOperandForm`, exported for both backends)
  - Test: `internal/checker/builtins_test.go` (`len`, `cap`, `make`, `new`, `append`, `copy`, `delete`, `clear`, `min`, `max`, `complex`, `real`, `imag`, `panic`, `recover`, `print`, `println`, index/slice/make bounds & overflow)
  - Done when: negative/OOB/overflow/3-index-string/swapped-`make` cases all fail through `checkConstIndex`
- [ ] Task 1.3: Port `.d.ts` host-func, optional args, unions & dynamic JS interop
  - Files: `internal/checker/host_func.go`
  - Test: `internal/checker/host_func_test.go` (mirrors `test/unit/types/dts-*.test.js`, `browser-globals.test.js`, `typedarrays.test.js`)
  - Done when: `go test ./internal/checker -run HostFunc` passes

### Phase 2: Statements, switches, returns & termination
- [ ] Task 2.1: Port assignments, `:=`, `inc/dec`, `if`, `for`, and `range`
  - Files: `internal/checker/statements.go`
  - Test: `internal/checker/statements_test.go` (multi-assign, addressability, comma-ok, int `range`, range-over-func, unused vars/imports)
  - Done when: `go test ./internal/checker -run Stmt` passes
- [ ] Task 2.2: Port expression/`type` switches, `fallthrough`, `defer`, labels & bare `return`
  - Files: `internal/checker/switches.go`
  - Test: `internal/checker/switches_test.go` (mirrors `test/unit/types/switch-cases.test.js`)
  - Done when: `go test ./internal/checker -run Switch` passes
- [ ] Task 2.3: Port `termination.go`, func/method/var decl checking, and `//go:embed` checker validation, and wire them into `03-checker/01`'s `checkAll` passes
  - Files: `internal/checker/termination.go`, `internal/checker/decls.go`, `internal/checker/embed.go`
  - Test: `internal/checker/termination_embed_test.go` (mirrors `test/unit/types/embed-check.test.js`)
  - Done when: `go test ./internal/checker` passes all statement/embed tests

### Phase 3: Generics, inference & `.templ`/signals
- [ ] Task 3.1: Port generic declarations, body checking & `clone_ast.go`
  - Files: `internal/checker/generics.go`, `internal/checker/clone_ast.go`
  - Test: `internal/checker/generics_test.go` (invalid generic bodies rejected at definition, cached ASTs never mutated)
  - Done when: `go test -race ./internal/checker -run Generics` passes
- [ ] Task 3.2: Port type-argument inference & `TypeSet.Satisfies` constraint checking
  - Files: `internal/checker/inference.go`
  - Test: `internal/checker/inference_test.go` (mirrors `test/unit/types/generics.test.js` and `inference.test.js`)
  - Done when: `go test ./internal/checker -run Infer` passes
- [ ] Task 3.3: Type-check `.templ`/`css` declarations and `gom.Signal`/`Computed` detection
  - Files: `internal/checker/templ.go`, `internal/checker/signals.go`
  - Test: `internal/checker/templ_signals_test.go` (mirrors `test/unit/compiler/templ-reactive-detect.test.js`; checks all `example/` `.templ` files)
  - Done when: `go test -race ./internal/checker` passes

### Phase 4: Differential checker parity & fuzz gate
- [ ] Task 4.1: Expose `"check"` RPC in `internal/daemon` & add `test/unit/types/go-checker-parity.test.js`
  - Files: `internal/daemon/handlers.go`, `internal/daemon/check_load.go` (minimal uncached package walk: `internal/resolver` resolves imports, packages — user, embedded Go-source stdlib, `.d.ts` declaration packages — are parsed and checked in dependency order; it lives in the daemon (layer 1) because `internal/checker` (layer 5) may not import `internal/resolver` (layer 2); `04-lowering/02`'s cached DAG replaces it and deletes this file), `test/unit/types/go-checker-parity.test.js`. Almost every test program imports `fmt`, so without this walk the `check` stage and the Task 4.4 checkpoint cannot run before `04-lowering/02`
  - Test: `node test/unit/run.js types/go-checker-parity.test.js`
  - Done when: `-count=5` gives byte-identical JSON diagnostics for single/multi-file checks
- [ ] Task 4.2: Run all 26 `test/unit/types/*.test.js`, the other helper-routed suites, and the conformance corpus under the `check` parity stage
  - Files: `test/unit/types/go-checker-parity.test.js`, `internal/daemon/handlers.go` (`check` accepts the same `{ files | dir | source, options }` params as the compile methods and returns `{ diagnostics, info }` per package, `info` in the `01-prep/01–03` `side-tables-json` format)
  - Test: `GOFRONT_COMPILER=both GOFRONT_PARITY_STAGE=check node test/unit/run.js types/ language/ builtins/ stdlib/`
  - Done when: 100% pass rate (verdict, ordered diagnostics, `Info`) except `test/unit/go-divergences.json` entries backed by real Go; the *Known divergences* of `03-checker/01` are entries with stage `"checker"`
- [ ] Task 4.3: Verify `fuzz:check` and `conformance:go` baselines against Go checker
  - Files: `test/fuzz/gofront-run.js` (add optional `GOFRONT_COMPILER=go` switch)
  - Test: `GOFRONT_COMPILER=go npm run fuzz:check && GOFRONT_COMPILER=go npm run conformance:go`
  - Done when: zero new disagreements vs `test/fuzz/check-baseline.txt` and `test/fuzz/conformance-go-baseline.txt`
- [ ] Task 4.4: Stop-rule checkpoint — front-end speed, Go vs JS
  - Files: `test/perf/frontend-speed.js` (new), `internal/daemon/handlers.go` (`check` result gains `elapsedMs`, measured inside Go from request decode to result, like `08-release/01`'s `devBuild`)
  - Test: for `stdlib/` and every `example/` package (each with the stdlib packages it imports): cold = fresh process per run (JS: `node` running lexer + parser + checker in-process, timed with `performance.now()` around those stages only; Go: fresh `gofront --daemon`, first `check` call, `elapsedMs`), warm = 5th call in the same process; median of 5 cold runs per package and in total; also report wall time including process start for both
  - Done when: the report is in the PR body, and either total cold Go daemon `elapsedMs` ≤ JS / 3, OR (when daemon ratio lands between 2× and 3×) total cold wall time including process start (fresh `gofront` process vs `node src/index.js --check` on the same corpus) is ≤ JS / 3 (tie-breaker, since Go eliminates Node's ~40–60 ms process startup). Below 3× on both, work stops and the user decides — continue, re-scope, or abandon — with the decision and numbers recorded in the roadmap *Why & success measure* paragraph before `04-lowering/01` starts
