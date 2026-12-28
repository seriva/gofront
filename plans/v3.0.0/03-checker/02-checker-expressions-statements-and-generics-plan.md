# Checker: Expressions, Statements, Generics, Templ & Parity Gate in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-checker-constants-scopes-and-operators-plan.md](01-checker-constants-scopes-and-operators-plan.md). Split from the original typechecker plan; completes `internal/checker` (~6,440 JS LOC on `383e69e2`: `src/typechecker/{expressions,statements,host-func,termination,print-operand}.js` minus the 274-line helper closure `03-checker/01` ports, plus `_checkPrintArgs` from `constants.js` and the body-checking half of `src/typechecker/index.js`; `clone-ast.js` lives in `03-checker/01`). Fills `03-checker/01`'s `exprChecker` seam (`checkExpr` and `checkTopDecl`). Prerequisite for [01-lowering-analyses-and-synthesis-plan.md](../04-lowering/01-lowering-analyses-and-synthesis-plan.md). **Not executable until refined:** after `01-prep/08` lands (v2.3.0 `05-hardening`, `06-hardening-2`, and `07-runtime-speed-size` are all merged at `383e69e2`; `07-runtime-speed-size` touched only `init-order.js` and `types.js` in `03-checker/01`, leaving `03-checker/02`'s files unchanged), refine via `/bs-plan` to pin exact JS function/line checklists and split into `≤100 JS LOC/task (≤150 Go prod LOC)` tasks (sequential `≤15`-task plans if >15 tasks) before executing on `Qwen4 A3B`. *(Mixed-tier caveat: Tasks 10–13 integration/`check_load.go`/RPC/`fuzz:check`/`frontend-speed.js` should be tagged `Frontier` at refinement.)* **Model tier:** Qwen4 (once refined).  
**Release note:** None — internal port with no user-visible change until the Go compiler ships in v3.0.0 ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Finish `internal/checker` on top of `03-checker/01`, expose the `"check"` RPC in `internal/daemon`, and prove 100% verdict/message/`Info` parity across every helper-routed `test/unit/{types,language,builtins,stdlib}/` suite, the full `test/unit/fixtures/conformance/{accept,reject}` corpus (both single-file and directory cases), and `npm run fuzz:check` in checker-only mode (with any intentional exact-constant/array-length diffs recorded in `test/unit/go-divergences.json`).

**Done means:**
- `go test -race -count=5 ./internal/checker/... ./internal/daemon/...` and `go vet . ./cmd/... ./internal/...` pass.
- `GOFRONT_COMPILER=both GOFRONT_PARITY_STAGE=check node test/unit/run.js types/ language/ builtins/ stdlib/` passes (every helper-routed test plus `test/unit/types/go-checker-parity.test.js`, which explicitly runs all `test/unit/fixtures/conformance/{accept,reject}` cases and all `stdlib/`/`example/` packages through Go `"check"` vs JS, except entries in `test/unit/go-divergences.json` backed by real Go): verdict, ordered diagnostics, and serialized `Info` match. The `check` stage is required because `compile()`/`compileWasm()` reach Go `compileFiles` only from `05-js-backend/02`; plain `both` would fail with `MethodNotFound`.
- **Stop-rule checkpoint passed** (Task 13): the Go front end is at least 3× faster than the JS one, or the user has decided how to proceed (roadmap *Why & success measure*).
- `GOFRONT_COMPILER=go GOFRONT_PARITY_STAGE=check npm run fuzz:check` passes with zero new disagreements vs `test/fuzz/check-baseline.txt` (excluding the 2 WASM-backend-only `conv:ptr:*:wasm-reject` entries that do not run in checker-only mode).
- Every `stdlib/` package (68 `.go` files) and every `example/` package type-checks cleanly via the Go checker daemon, and `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Expressions, composites, unified `checkConstIndex`, built-ins (incl. `_checkPrintArgs` from `constants.js:752-776`) & `print-operand.js` (`printOperandForm`), `.d.ts` host-func interop, statements, switches/`fallthrough`, bare `return` shadowing, termination, `checkTopDecl` + func/method/var/const decl body checking, `_checkEmbedSpec`/`_embedKind`, generics/inference/constraint satisfaction, `.templ` body checking & `gom.Signal`, daemon `"check"` RPC (incl. Layer-1 `resolver.Checker` adapter & temporary package walk) & parity gate | `internal/checker/{expressions,composites,builtins,print_operand,host_func,statements,switches,termination,decls,embed,generics,inference,templ,signals}.go`, `internal/daemon/{handlers,check_load}.go`, `test/unit/types/go-checker-parity.test.js`, `test/fuzz/{gofront-run,checkfuzz}.js`, `test/perf/frontend-speed.js` | |
| **Excluded: deferred** | Lowering, DCE, codegen, and package DAG compilation | Handled in Stages `04-lowering`–`07-wasm-backend` | Checker emits immutable `Info` only |
| **Excluded: deferred** | White-box JS tests importing `src/compiler.js` or `src/typechecker/` directly (12 of 26 files under `test/unit/types/`) | `browser-globals`, `dts-namespaces`, `embedding`, `errors`, `generics`, `identity`, `array-length`, `embed-check`, `conformance` (`compileFiles`), … | Covered per `01-prep/11` by native Go `*_test.go` + `go-checker-parity.test.js` (which runs the full conformance corpus directly) |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; original probes 2026-12-20 on `ff333997`, re-audited 2026-12-25 and 2026-12-26).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `src/typechecker/expressions.js` (4,189L), `src/typechecker/statements.js` (1,418L), `src/typechecker/host-func.js` (218L), `src/typechecker/termination.js` (91L), `src/typechecker/print-operand.js` (113L; exported `printOperandForm` for both backends), `_checkPrintArgs` from `src/typechecker/constants.js:752-776` (25L), minus the 21-method (274L) helper closure `03-checker/01` ports; plus `src/typechecker/index.js` lines 1008–1048 (`_checkEmbedSpec`, `_embedKind`), 2366–2530 (`checkTopDecl`, `_checkTemplDecl`…`_markTemplNodesUsed`), and 2612–3135 (`checkFuncDecl`, `checkMethodDecl`, `checkVarDecl`, `checkConstDecl` and helpers, minus `_injectTypeParams` 2730–2748 and `_reportLocalTypeRedeclared` 3016–3023), ~660L → ~6,440 JS LOC total. (`clone-ast.js` 15L and `_checkEmbedDirectives`/`_collectCssDecl`/`_collectTemplDecl`/`_checkIntrinsic`/`_checkNative` live in `03-checker/01`) | `wc -l src/typechecker/*.js` and method-call-graph probe on `383e69e2` |
| Execution readiness | ~6,440 JS LOC in 13 tasks exceeds the Qwen4 A3B per-task budget (`≤100 JS LOC/task`, `≤150 Go prod LOC`; e.g. Task 1 spans ~2,500+ JS LOC of `expressions.js`). Re-split via `/bs-plan` into sequential `≤15`-task plans after `01-prep/08` lands | `wc -l src/typechecker/{expressions,statements,index}.js` |
| Direct `src/` importers in `test/unit/types/` | 12 of 26 files under `test/unit/types/` import `src/compiler.js` (`array-length`, `conformance`, `embed-check`) or `src/typechecker/*` directly (`browser-globals`, `checks`, `dts-dictionary`, `dts-namespaces`, `embedding`, `errors`, `generics`, `identity`, `typedarrays`). Notably, `test/unit/types/conformance.test.js:29` imports `compileFiles` directly from `src/compiler.js` (bypassing `helpers.js` for single-file cases), so `GOFRONT_COMPILER=both` alone would miss single-file conformance cases unless `go-checker-parity.test.js` runs `test/unit/fixtures/conformance/{accept,reject}` directly | Probe of `from "...src/..."` across `test/unit/types/*.test.js` and read of `test/unit/types/conformance.test.js:29-105` |
| `fuzz:check` vs `conformance:go` | `test/fuzz/conformance-go.js` runs ONLY `go/types` (`test/fuzz/gocheck`) against `// ERROR` markers in `test/unit/fixtures/conformance/reject`; it never calls GoFront (`GOFRONT_COMPILER=go npm run conformance:go` would be a no-op). `test/fuzz/checkfuzz.js` calls `compileProgram(goPath, target)` (`test/fuzz/gofront-run.js`) for `"js"` and `"wasm"`; of the 12 entries in `test/fuzz/check-baseline.txt`, 10 are checker verdicts (4 `conv:value:error,*`, 6 `names:addr:*:wasm-reject`) and 2 (`conv:ptr:P,struct:wasm-reject`, `conv:ptr:struct,P:wasm-reject`) are rejected only by the WASM backend. Because `compareBaseline` fails on missing baseline entries, checker-only `fuzz:check` (before `07-wasm-backend`) must ignore those 2 backend-only entries | Read of `test/fuzz/{conformance-go,checkfuzz,gofront-run}.js`, `test/fuzz/check-baseline.txt`, and `TypeChecker` (`target="wasm"`) probe on `383e69e2` |
| Stop-rule CLI syntax | The JS CLI checks directories via `node src/index.js check <dir>` (not `node src/index.js --check`, which is legacy single-file syntax); `cmd/gofront` has only `--daemon`/`--version`/`--help` until `06-cli-core/01`. The Task 13 cold wall-time tie-breaker therefore spawns a fresh `cmd/gofront --daemon` with one `check` request + EOF vs a fresh `node` process running the same corpus check | Read of `src/index.js:97-105` and `01-prep/10` `cmd/gofront` dispatch table |
| Upstream overlap | v2.3.0 `05-hardening`, `06-hardening-2`, and `07-runtime-speed-size` are all merged (`383e69e2`); `07-runtime-speed-size` touched only `init-order.js` and `types.js` (`03-checker/01`), leaving `03-checker/02`'s files unchanged. Pin exact JS function/line checklists after `01-prep/08` lands | `git diff --stat e675f845..383e69e2 -- src/typechecker/` |

---

## Approach

### 1. Architecture & Design Decisions
- **Unified `checkConstIndex(expr, length, what)`:** Single helper shared by index, slice (arrays, pointers to arrays, constant strings, slices), 3-index string slice, and `make`.
- **Generic bodies & inference:** Bodies checked at definition time; type-argument unification + `TypeSet.Satisfies` constraint checks; reuses `03-checker/01`'s `clone_ast.go` and never mutates cached `ParseCache` ASTs.
- **`.templ` & reactive signals:** Records `gom.Signal[T]` / `gom.Computed[T]` bindings inside `Info.Signals`.
- **Layer-1 `resolver.Checker` adapter (`internal/daemon/check_load.go`):** Adapts `*checker.Checker` (Layer 5) to `resolver.Checker` (Layer 2) by translating `dts.DeclarationPackage` ↔ `checker.DeclarationPackage` and `resolver.ImportedPkg` ↔ `checker.ImportedPkg`, keeping `internal/checker` free of Layer-2 imports.

### 2. Invariants & Safety Bounds
- Diagnostics emitted in JS source order, never from Go map iteration (`01-prep/10` *Deterministic output*).
- Columns count UTF-16 code units (`01-prep/10` *Source positions*).
- `internal/checker` sits at Layer 5; zero AST mutation.

### 3. Edge Cases & Error Handling
- `fallthrough` placement (final clause, non-last, nested block), duplicate type-switch cases (`byte`/`uint8`, `nil`), shadowed result params at bare `return` (incl. `if`/`for`/`switch` init).
- Map literals missing keys, blank composite-literal fields marked in `Info.BlankFields`, `errors.As` target check, `(*error)(x)`.
- `import .` of built-in namespaces, unused imports, cross-package unexported members.

---

## Implementation Tasks

Tasks below are file-level and pre-refinement: each exceeds the Qwen4 A3B budget and must be split via `/bs-plan` into `≤100 JS LOC/task (≤150 Go prod LOC)` tasks (sequential `≤15`-task plans if >15 tasks) after `01-prep/08` lands.

- [ ] Task 1: Port expression checking (literals, composites, selectors, calls, assertions) and install `checkExpr` on `03-checker/01`'s `exprChecker` seam
  - Files: `internal/checker/expressions.go`, `internal/checker/composites.go`, `internal/checker/seam.go`
  - Test: `internal/checker/expressions_test.go` (map literal missing key, blank fields, keyed literals, elided literals, method values/expressions, `errors.As` target check)
  - Done when: all expression kinds emit typed `Info.Types` entries
- [ ] Task 2: Port unified `checkConstIndex`, all built-in functions (incl. `_checkPrintArgs` from `constants.js:752-776`), and `print_operand.go`
  - Files: `internal/checker/builtins.go`, `internal/checker/print_operand.go` (`printOperandForm`, exported for both backends)
  - Test: `internal/checker/builtins_test.go` (`len`, `cap`, `make`, `new`, `append`, `copy`, `delete`, `clear`, `min`, `max`, `complex`, `real`, `imag`, `panic`, `recover`, `print`, `println`, index/slice/make bounds & overflow)
  - Done when: negative/OOB/overflow/3-index-string/swapped-`make` cases all fail through `checkConstIndex` and `print`/`println` operands classify via `printOperandForm`
- [ ] Task 3: Port `.d.ts` host-func, optional args, unions & dynamic JS interop
  - Files: `internal/checker/host_func.go`
  - Test: `internal/checker/host_func_test.go` (mirrors `test/unit/types/dts-*.test.js`, `browser-globals.test.js`, `typedarrays.test.js`)
  - Done when: `go test ./internal/checker -run HostFunc` passes
- [ ] Task 4: Port assignments, `:=`, `inc/dec`, `if`, `for`, and `range`
  - Files: `internal/checker/statements.go`
  - Test: `internal/checker/statements_test.go` (multi-assign, addressability, comma-ok, int `range`, range-over-func, unused vars/imports)
  - Done when: `go test ./internal/checker -run Stmt` passes
- [ ] Task 5: Port expression/`type` switches, `fallthrough`, `defer`, labels & bare `return`
  - Files: `internal/checker/switches.go`
  - Test: `internal/checker/switches_test.go` (mirrors `test/unit/types/switch-cases.test.js`)
  - Done when: `go test ./internal/checker -run Switch` passes
- [ ] Task 6: Port `termination.go`, `checkTopDecl` + func/method/var/const decl body checking, and `_checkEmbedSpec`/`_embedKind`, and wire `checkTopDecl` onto `03-checker/01`'s `exprChecker` seam
  - Files: `internal/checker/termination.go`, `internal/checker/decls.go`, `internal/checker/embed.go`, `internal/checker/seam.go`
  - Test: `internal/checker/termination_embed_test.go` (mirrors `test/unit/types/embed-check.test.js`)
  - Done when: `go test ./internal/checker` passes all statement/decl/embed tests
- [ ] Task 7: Port generic declarations & body checking (reusing `03-checker/01`'s `clone_ast.go`)
  - Files: `internal/checker/generics.go`
  - Test: `internal/checker/generics_test.go` (invalid generic bodies rejected at definition, cached ASTs never mutated)
  - Done when: `go test -race ./internal/checker -run Generics` passes
- [ ] Task 8: Port type-argument inference & `TypeSet.Satisfies` constraint checking
  - Files: `internal/checker/inference.go`
  - Test: `internal/checker/inference_test.go` (mirrors `test/unit/types/generics.test.js` and `inference.test.js`)
  - Done when: `go test ./internal/checker -run Infer` passes
- [ ] Task 9: Type-check `.templ` bodies and `gom.Signal`/`Computed` detection
  - Files: `internal/checker/templ.go`, `internal/checker/signals.go`
  - Test: `internal/checker/templ_signals_test.go` (mirrors `test/unit/compiler/templ-reactive-detect.test.js`; checks all `example/` `.templ` files)
  - Done when: `go test -race ./internal/checker` passes
- [ ] Task 10: Expose `"check"` RPC in `internal/daemon` & add `test/unit/types/go-checker-parity.test.js`
  - Files: `internal/daemon/handlers.go`, `internal/daemon/check_load.go` (minimal uncached package walk + Layer-1 `resolver.Checker` adapter around `*checker.Checker`: `internal/resolver` resolves imports, packages — user, embedded Go-source stdlib, `.d.ts` declaration packages — are parsed and checked in dependency order; lives in `internal/daemon` (Layer 1) because `internal/checker` (Layer 5) may not import Layer-2 `internal/resolver`/`internal/dts`; `04-lowering/02`'s cached DAG replaces and deletes this file), `test/unit/types/go-checker-parity.test.js`, `test/unit/compiler/plan-paths.test.js` (remove the `go-checker-parity.test.js` `EXEMPT` entry). Almost every test program imports `fmt`, so without this walk the `check` stage and the Task 13 checkpoint cannot run before `04-lowering/02`
  - Test: `node test/unit/run.js types/go-checker-parity.test.js`
  - Done when: `-count=5` gives byte-identical JSON diagnostics for single/multi-file checks and all `stdlib/`/`example/` packages check cleanly
- [ ] Task 11: Run all helper-routed suites and the full conformance corpus under the `check` parity stage
  - Files: `test/unit/types/go-checker-parity.test.js` (adds explicit parity sweep over every case in `test/unit/fixtures/conformance/{accept,reject}` across `js`/`both`/`wasm`, since `test/unit/types/conformance.test.js` imports `compileFiles` directly from `src/compiler.js` for single-file cases), `internal/daemon/handlers.go` (`check` accepts the same `{ files | dir | source, options }` params as the compile methods and returns `{ diagnostics, info }` per package, `info` in the `01-prep/01–08` `side-tables-json` format)
  - Test: `GOFRONT_COMPILER=both GOFRONT_PARITY_STAGE=check node test/unit/run.js types/ language/ builtins/ stdlib/`
  - Done when: 100% pass rate (verdict, ordered diagnostics, `Info`) across helper-routed suites and the entire conformance corpus except `test/unit/go-divergences.json` entries backed by real Go; the *Known divergences* of `03-checker/01` are entries with stage `"checker"`
- [ ] Task 12: Verify `fuzz:check` baseline against the Go checker in checker-only mode
  - Files: `test/fuzz/gofront-run.js` (support `GOFRONT_COMPILER=go` + `GOFRONT_PARITY_STAGE=check` via the daemon `"check"` RPC), `test/fuzz/checkfuzz.js` (in checker-only mode, ignore the 2 WASM-backend-only `conv:ptr:*:wasm-reject` baseline entries while enforcing all 10 checker baseline entries and zero new disagreements)
  - Test: `GOFRONT_COMPILER=go GOFRONT_PARITY_STAGE=check npm run fuzz:check`
  - Done when: zero new disagreements vs `test/fuzz/check-baseline.txt` (all 10 checker baseline entries match; 0 new disagreements)
- [ ] Task 13: Stop-rule checkpoint — front-end speed, Go vs JS
  - Files: `test/perf/frontend-speed.js` (new), `internal/daemon/handlers.go` (`check` result gains `elapsedMs`, measured inside Go from request decode to result, like `08-release/01`'s `devBuild`), `test/unit/compiler/plan-paths.test.js` (remove the `frontend-speed.js` `EXEMPT` entry)
  - Test: for `stdlib/` and every `example/` package (each with the stdlib packages it imports): cold = fresh process per run (JS: `node` running lexer + parser + checker in-process, timed with `performance.now()` around those stages only; Go: fresh `cmd/gofront --daemon`, first `check` call, `elapsedMs`), warm = 5th call in the same process; median of 5 cold runs per package and in total; also report cold wall time including process start for both (fresh `cmd/gofront --daemon` fed one `check` request + EOF vs fresh `node src/index.js check <dir>` / same JS corpus script)
  - Done when: the report is in the PR body, and either total cold Go daemon `elapsedMs` ≤ JS / 3, OR (when daemon ratio lands between 2× and 3×) total cold wall time including process start is ≤ JS / 3 (tie-breaker, since Go eliminates Node's ~40–60 ms process startup). Below 3× on both, work stops and the user decides — continue, re-scope, or abandon — with the decision and numbers recorded in the roadmap *Why & success measure* paragraph before `04-lowering/01` starts
