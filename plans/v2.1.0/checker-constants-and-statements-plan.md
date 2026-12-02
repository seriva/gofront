# Checker: Constants & Statement Rules — Design Plan

**Version:** v2.1.0  
**Status:** Completed (2026-12-02)  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user). Origin PRs #261, #262, #266, #273, #338, #339, #348. F99 was deferred by the user on PR #339 and is now scheduled by the user's 2026-12-01 "all follow-ups" decision. Independent of the other v2.1.0 plans (touches `src/typechecker/{constants,const-fold,statements,types}.js`, `src/backend/js/{expressions,runtime}.js`, `src/backend/wasm/emit-exprs.js`). `wasm-backend-fixes` Task 4.1 edits the wasm `make` check order in `emit-builtins.js`; Phase 3 here only touches the composite-literal path, so either can land first. Reviewed 2026-12-01 (`/bs-plan review`): exact untyped float division added to Phase 1 by user decision; F137 moved to its own Phase 3 with its wasm and JS `make` siblings.  
**Release note:** Constant expressions follow Go more closely: typed integer and complex constants work as array lengths, constants can use `len` of a package variable declared later, untyped float constants stay exact past `float64` range, and overflowing `float64`/`float32` constants are rejected. Like Go, a variable that is only assigned and never read, a `defer` of a builtin whose result is discarded, and `break` to an outer label of stacked labels are now compile errors, and a slice literal with a huge index compiles instead of crashing the compiler.

---

## Goal

Make constant evaluation and three statement rules follow the Go spec. Remove the JS internal compiler error on a huge constant literal index, and the silent wrong length on wasm.

**Done means:**
- Every row below matches Go. Valid programs print Go's output on `js`, `both` and `wasm` (`assertOutput`). Invalid ones fail with Go's substring (`assertErrorContains`) in `test/unit/language/constants.test.js`, `test/unit/types/array-length.test.js`, `test/unit/types/checks.test.js` and `test/unit/language/control-flow.test.js`. For F17 the substring is GoFront's existing `'x' declared and not used`; Go's wording is left to `diagnostic-text-2`.
- Huge literal lengths panic with `runtime error: makeslice: len out of range` on every target (`test/unit/compiler/strict-panics.test.js`, which already holds the `makeslice` panics).
- `example/` and `stdlib/` still type-check. The unused-variable rule is the risky one: run `npm run check` and `npm test` after Task 2.1.
- `npm test`, `npm run check` and `npm run test:e2e` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `const-eval`: one constant evaluator for typed/complex constants, exact untyped floats, overflow and package-order dependencies (`convertConst` `const-fold.js:398`; `floatConstFromText`/`foldFloats` `const-fold.js:110,291`; `_constConversionTarget` `constants.js:419`; `_earlyPackageVarType` `constants.js:374`; `_checkConstOverflow` `:441`; `_checkBuiltinComplex` `expressions.js:3479`) | F22, F38, F97, F98, F99 + siblings S1–S6 | |
| **In scope: core** | Root `stmt-rules`: `declared and not used` counts reads only (`Scope.lookup` `types.js:1378`); `defer` of a value-only builtin (`VALUE_ONLY_BUILTINS` `statements.js:78`); label scope of stacked labels (`newLabelEntry` `statements.js:64`) | F16, F17, F96 + siblings S7–S9 | |
| **In scope: core** | Root `lit-len`: one allocatable-length limit for literals and `make` on both backends (`_litIndexedShape`/`_genArrayLitElems` `backend/js/expressions.js:3218,3236`; `HELPER_MKLEN` `backend/js/runtime.js:246`; slice literal `i32.const count` `backend/wasm/emit-exprs.js:618`) | F137 + siblings S10, S11 | |
| **Excluded: deferred** | Diagnostic wording beyond the Go substring, incl. `declared and not used: x` vs `'x' declared and not used` | full `go vet` text | [diagnostic-text-2-plan.md](../v2.2.0/diagnostic-text-2-plan.md) (`unused-binding-text`, Task 4.2) |
| **Excluded: runtime** | `go f()` discarding a builtin result | `go len("ab")` | The parser rejects goroutines (`goroutines are not supported in GoFront`) |
| **Excluded: runtime** | Allocating ≥ 2^31−1 elements | `[]int{1<<40: 1}` runs in Go on 64-bit | A WasmGC array holds fewer elements; GoFront already panics on `make` past that limit on wasm (`emit-builtins.js` `unallocatable`), and the JS side adopts the same limit |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01) via `.probes/harness.mjs` (`runProgram` on `js`/`both`/`wasm` + `go run`, Go 1.26.11). F-IDs are `plans/follow-ups.md` line numbers at that commit. Review re-probe on `d750c56e` (2026-12-01, Go 1.26.0, `runProgram` on `js`/`both`/`wasm` + `go run`) confirmed every F-row and added siblings S1–S11. All repros below are complete `package main` programs; the shown fragment is the body.

### Root `const-eval`
| Area | Finding (GoFront → Go) | Evidence |
|---|---|---|
| typed complex constant (F22) | `const c complex128 = 3 + 4i; var a [int(real(c))]int` → `invalid array length … must be constant` → `3`. Root: `convertConst` (`const-fold.js:398`) has no `complex64`/`complex128` branch, so `_evalConstIdent` (`constants.js`) returns null for every typed complex constant | b1 L22; review c01 |
| S1 sibling of F22 | `const c complex64 = 3 + 4i; var a [int(imag(c))]int; const r = real(c); var b [int(r)]int` → same error → `4 3` | review c02 |
| typed int array length (F98) | `var b [MyInt(3)]int; var c [N]int` (`const N = MyInt(3)`) → `invalid array length MyInt(3) (constant 3 of type MyInt): must be constant` → `3 3`. Root: `_constConversionTarget` (`constants.js:419`) recognizes a named-type conversion only after `checkExpr` sets `_isTypeConversion`; `_foldArrayLen` (`resolve.js:637`) folds before that | b2 L98; review c10 |
| control | `const N uint8 = 3; var c [N]int; d := [N]string{}` → `3 3` on all targets (basic typed constants already fold) | review c11 |
| float64 overflow (F38) | `_ = float64(1e500)` accepted → `cannot convert 1e500 (untyped float constant 1e+500) to type float64`. Root: **not** a missing conversion check. `exactDecimalOfFloatText` returns null for \|exp\| > `MAX_DECIMAL_EXP` (400, `const-fold.js:29,89`), so `floatConstFromText` (`:113`) makes `1e500` a non-constant and no overflow check runs. Control: `float64(1e400)` and `float64(1e330)` are already rejected with Go's text | b1 L38; review c03, c39 |
| S2 sibling of F38 | `type F float64; _ = F(1e500)` accepted → `cannot convert … to type F` | review c05 |
| S3 sibling of F38 | `var f float64 = 1e500` accepted → `cannot use 1e500 (untyped float constant 1e+500) as float64 value in variable declaration (overflows)`; `const x float64 = 1e500` accepted → `… in constant declaration (overflows)` | review c06, c35 |
| S4 exact untyped division | `const big = 1e300; fmt.Println(big * big / 1e300)` prints `+Inf` → `1e+300`; `const huge = 1e500; fmt.Println(huge / 1e400)` prints `NaN` → `1e+100` (silent wrong output). Root: `foldExactDecimals` (`const-fold.js:281`) is exact only for `+ - *` and exponents ≤ 400; `/` and beyond-range values fall back to JS doubles | review c37, c41 |
| `len` of a later package var (F97) | `const C = len(later); var later = mk()` → `len(later) … is not constant` → `3` (`_earlyPackageVarType` reads explicit types and composite literals only) | b2 L97; review c07 |
| S5 sibling of F97 | `cap(later)` same error → `3`; `const C = len(later); var later = &arr; var arr [4]int` same error → `4` | review c08, c09 |
| complex over float32 (F99) | `complex(f, 1e40)` with `f MyF32` prints `(1+Infi)` → `1e40 (untyped float constant 1e+40) overflows float32` (`_checkBuiltinComplex` `expressions.js:3493` tags via `_tagFloat32Const` without `_checkConstOverflow`) | b2 L99; review c12 |
| S6 sibling of F99 | `var f float32 = 1; complex(1e40, f)` prints `(+Inf+1i)` → same error (first operand) | review c13 |
| controls | `float32(1e40)`, `var f float32 = 1e40`, `complex64(1e40)` are already rejected with Go's text | review c04, c36, c14 |

### Root `stmt-rules`
| Area | Finding | Evidence |
|---|---|---|
| assigned-only variable (F17) | `x := 1; x = 2` accepted → `declared and not used: x`; a type-switch binding that is only assigned → `v declared and not used`. Root: `Scope.lookup` (`types.js:1378`) adds to `_used` on every lookup, including assignment targets; `unusedLocals` (`:1399`) reads `_used` | b1 L17, L17b; review c17, c18 |
| S7 sibling of F17 | `x := 1; func() { x = 2 }()` accepted → `declared and not used: x` | review c21 |
| controls (must keep compiling) | Go accepts `x++`, `x += 2`, `var t T; t.a = 1`, `x = x + 1`, `*q = 3` with `q := &p`, `s = append(s, 1)` with a later read; GoFront accepts them today | review c19, c20, c22, c23 |
| `defer min(f2())` (F16) | accepted → `defer discards result of min(f2()) (value of type int)`. Root: the `DeferStmt` case (`statements.js:138`) rejects only conversions; `VALUE_ONLY_BUILTINS` (`:78`) is used only by `isUnusedExprStmt` | b1 L16; review c24 |
| S8 sibling of F16 | `defer append(s, 1)` accepted → `defer discards result of append(s, 1) (value of type []int)`; `defer new(int)` accepted, then fails at run time with `int is not defined` (js) and `internal compiler error: Unresolved identifier: int` (wasm) → `defer discards result of new(int) (value of type *int)` | review c26, c32 |
| controls | `defer copy(a, a)`, `defer print()`, `defer panic(nil)`, `defer func(){ recover() }()` run (`ok`); `min(1, 2)` as a statement is already rejected with Go's text; `defer int(1)` is already rejected (`defer requires a function call`) | review c27, c28, c33 |
| stacked labels (F96) | `A: B: switch x { case 1: break A; case 2: break B }` accepted, prints `1` → `invalid break label A`. Root: `newLabelEntry` (`statements.js:64`) walks through nested `LabeledStmt`s, so every stacked label is breakable | b2 L96; review c29 |
| S9 sibling of F96 | `A: B: for n < 3 { …; continue B; …; break A }` prints `2` → `invalid break label A`; `A: B: for { continue A }` → `invalid continue label A` (GoFront reports only `label B defined and not used`) | review c31, c30 |

### Root `lit-len`
| Area | Finding | Evidence |
|---|---|---|
| huge literal index on JS (F137) | `if false { _ = []int{1 << 40: 1} }` → js/both `internal compiler error: Invalid array length` (`RangeError` from `new Array(at.size)` in `_genArrayLitElems`, `backend/js/expressions.js:3219`, sized by `_litIndexedShape` `:3236` with no bound) → Go prints `ok`. Arrays already go through `_genSparseArrayLit` (`:3256`): `[...]int{1<<40: 1}` compiles on js | b3 L137; review c15, `arr.mjs` |
| S10 wasm silent wrong length | `s := []int{1<<40: 1}; fmt.Println(len(s))` prints `1` on wasm; `[]int{1<<32 + 2: 1}` prints `3`. Root: `emit-exprs.js:618` pushes `i32.const count` with a count past i32 range, which wraps. Go prints `1099511627777` / `4294967299` | review c16, c38 |
| S11 JS `make` limit | `n := 40; make([]int, 1<<n)` recovers `Invalid array length` (V8 text) on js/both → wasm `runtime error: makeslice: len out of range`. Root: `__mkn` (`HELPER_MKLEN`, `runtime.js:246`) checks only `n >= 0` | review c40 |
| control | `[]int{1 << 20: 1}` prints `1048577 1` on all targets | review c34 |

---

## Approach

### 1. Architecture & Design Decisions
- **Typed constants are constants.**
  - `convertConst` gains `complex64`/`complex128` (float32 rounding for `complex64`), so `real`/`imag`/`int(...)` of a typed complex constant fold (F22, S1).
  - `_constConversionTarget` resolves a named type in the scope (a `type` binding whose underlying type is basic) without waiting for `_isTypeConversion`, so `MyInt(3)` folds in `_foldArrayLen` (F98).
  - `_typedComplexConst` and `_noteComplexConstInit` keep their current outputs.
- **Exact untyped floats (user decision, review 2026-12-01).**
  - Untyped float constants keep an exact rational form `{ num, den }` (BigInt) instead of `{ n, e }` decimals, with `+ - * /` all exact. `v` stays the float64 rounding, or ±Infinity past float64 range.
  - A literal past 10^400 keeps its exact form instead of becoming a non-constant. A bit-length cap replaces `MAX_DECIMAL_EXP` so `1e100000` stays cheap: past the cap the value keeps `v = ±Infinity` with an `overflow-only` marker. It is still a constant, so conversions and assignments report it.
  - Typed float arithmetic is unchanged (float64/float32 rounding per operation).
  - This one change fixes F38 and S2–S4: once `1e500` is a constant, the existing `_checkConstOverflow` → `_floatConstUnfit` path reports it with Go's text.
- **float32 operands of `complex`.** `_checkBuiltinComplex` runs `_checkConstOverflow(FLOAT32-or-named, …)` on each untyped operand before `_tagFloat32Const`, for both positions (F99, S6).
- **Package order.**
  - `_earlyPackageVarType` checks a later package variable's initializer on demand to get its type. The existing `entry.busy` flag breaks cycles.
  - `len`/`cap` of an array (or pointer-to-array) typed result folds (F97, S5). The arg itself (`later`) contains no call, so `hasCallOrReceive` still passes.
- **Use = read.**
  - Assignment-target identifiers resolve through a non-marking lookup (`lookupObject`-style), so plain `=` targets and closure-captured `=` targets do not count as uses (F17, S7).
  - Go's own controls stay uses: `x++`, `x op= y`, a selector, index or `*` target's base (`t.a = 1`, `s[i] = 1`, `*p = 1`), `&x`, and any rvalue read.
  - Type-switch bindings follow the same rule per clause (`_takeTypeSwitchBindingUse`).
- **Discarded builtin results.** The `DeferStmt` check reuses `VALUE_ONLY_BUILTINS` (`statements.js:78`), shared with `isUnusedExprStmt` and not a new list, and reports `defer discards result of <call> (<operandKind>)` (F16, S8). `go` is unreachable: the parser rejects goroutines.
- **Labels.** `newLabelEntry` marks an entry breakable/loop only when `stmt.body` itself is the for/switch/select. An outer stacked label labels a `LabeledStmt`, so it is neither (F96, S9). `label … defined and not used` stays as is.
- **Allocatable length (`lit-len`).**
  - One limit, `MAX_ALLOC_LEN = 2^31 − 1`, matches the existing wasm `unallocatable` check in `emit-builtins.js`. It lives in `src/backend/shared/` and both backends import it.
  - JS: a slice literal whose length exceeds `SPARSE_ARRAY_MIN` and is mostly zeros goes through the existing `_genSparseArrayLit` path (extended to slices). A length ≥ the limit emits `__mkn(len)`, which now also throws `makeslice: len out of range` at ≥ the limit. `make` gets the same Go text instead of V8's `Invalid array length` (F137, S11).
  - wasm: a slice-literal count ≥ the limit emits `emitPanic("runtime error: makeslice: len out of range")` instead of a wrapped `i32.const` (S10).

### 2. Invariants & Safety Bounds
- `example/` and `stdlib/` must stay free of the new unused-variable error. Fix any genuine finding in the same task.
- Exact constant arithmetic must stay bounded: the bit-length cap keeps `1e100000`, `1<<10000`-style folds O(cap).
- `_const.v` keeps the float64-rounded Number, because the backends emit it. The exact form is checker-internal (`r`-style field).

### 3. Edge Cases & Error Handling
- `x = x + 1` reads `x` (used). `x, y := f(); x = 2; _ = y` reports `x`. `x++` and `x += 1` alone compile (Go agrees, review c19/c20).
- `_ = []int{1<<40: 1}` that is never executed compiles on every target. A reachable one panics with `makeslice: len out of range` on js and wasm. This deviates from Go on 64-bit, which allocates (see the `Excluded: runtime` row).
- `1e500 / 1e400` folds to `1e+100`. `float64(1e500)` and `var f float64 = 1e500` report overflow. `1e300 * 1e300` assigned to `float64` reports overflow (Go agrees).

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01). Phase 3 and Task 1.2's exact division were added by `/bs-plan review` (2026-12-01).

### Phase 1: Constant evaluation (root `const-eval`)
- [x] Task 1.1: Typed integer and typed complex constants as array lengths (F98, F22, S1)
  - Files: `src/typechecker/const-fold.js` (`convertConst`), `src/typechecker/constants.js` (`_constConversionTarget`)
  - Test: `test/unit/types/array-length.test.js` — F98 (`3 3`), F22 (`3`), S1 (`4 3`) on all targets; `uint8` control (`3 3`)
  - Done when: all four print Go's output on `both` and `wasm`
- [x] Task 1.2: Untyped float constants stay exact under `/` and past float64 range (F38, S2–S4)
  - Files: `src/typechecker/const-fold.js` (`floatConstFromText`, `exactDecimalOfFloatText`, `foldExactDecimals`, `foldFloats`, `negateFloat`)
  - Test: `test/unit/language/constants.test.js` — `float64(1e500)`, `F(1e500)`, `var f float64 = 1e500`, `const x float64 = 1e500` rejected with Go's substrings; `big*big/1e300` prints `1e+300` and `1e500/1e400` prints `1e+100` on all targets; `float64(1e400)` control still rejected
  - Done when: all match Go, and the existing `constants.test.js` cases still pass
- [x] Task 1.3: Overflow of untyped operands of `complex` (F99, S6)
  - Files: `src/typechecker/expressions.js` (`_checkBuiltinComplex`)
  - Test: `test/unit/language/constants.test.js` — `complex(f, 1e40)` with `f MyF32` and `complex(1e40, f)` with `f float32` rejected with `1e40 (untyped float constant 1e+40) overflows float32`
  - Done when: both rejected
- [x] Task 1.4: `len`/`cap` of a later package variable fold (F97, S5)
  - Files: `src/typechecker/constants.js` (`_earlyPackageVarType`)
  - Test: `test/unit/language/constants.test.js` — `len(later)` with `later = mk()` prints `3`, `cap(later)` prints `3`, `len(later)` with `later = &arr` prints `4`, on all targets
  - Done when: all three print Go's output

### Phase 2: Statement rules (root `stmt-rules`)
- [x] Task 2.1: `declared and not used` counts reads only, incl. type-switch bindings (F17, S7)
  - Files: `src/typechecker/types.js` (`Scope.lookup`/non-marking lookup), `src/typechecker/statements.js` (assignment targets, `_takeTypeSwitchBindingUse`), `src/typechecker/expressions.js`
  - Test: `test/unit/types/checks.test.js` — `x := 1; x = 2`, closure `x = 2`, and type-switch `v = 2` report `'x' declared and not used` / `'v' declared and not used`; controls compile: `x = x + 1`, `x++`, `x += 2`, `t.a = 1`, `*q = 3`, `s = append(s, 1)` then read
  - Done when: negatives fail with the substring and controls compile; `npm run check` (examples) and `npm test` (stdlib) pass
- [x] Task 2.2: `defer` of a value-only builtin is rejected (F16, S8)
  - Files: `src/typechecker/statements.js` (`DeferStmt` case, `VALUE_ONLY_BUILTINS`)
  - Test: `test/unit/language/control-flow.test.js` — `defer min(f2())`, `defer append(s, 1)`, `defer new(int)` rejected with `defer discards result of …`; control `defer copy(a, a); defer print(); defer panic(nil)` prints `ok`
  - Done when: Go's substrings `defer discards result of min(f2())`, `… of append(s, 1)`, `… of new(int)`
- [x] Task 2.3: Only the innermost stacked label names the statement (F96, S9)
  - Files: `src/typechecker/statements.js` (`newLabelEntry`)
  - Test: `test/unit/language/control-flow.test.js` — `A: B: switch … break A` and `A: B: for … break A` → `invalid break label A`; `A: B: for { continue A }` → `invalid continue label A`; control `A: for { break A }` compiles
  - Done when: all match Go's substrings

### Phase 3: Allocatable literal length (root `lit-len`)
- [x] Task 3.1: One allocatable-length limit; JS slice literals go sparse and `make`/literals panic past it (F137, S11)
  - Files: `src/backend/shared/alloc-limit.js` (new: `MAX_ALLOC_LEN`), `src/backend/js/expressions.js` (`_litIndexedShape`, `_genSparseArrayLit` for slices), `src/backend/js/runtime.js` (`HELPER_MKLEN` upper bound)
  - Test: `test/unit/compiler/strict-panics.test.js` — `if false { _ = []int{1<<40: 1} }` prints `ok` on js/both; executed `[]int{1<<40: 1}` recovers `runtime error: makeslice: len out of range` on js/both; `make([]int, 1<<n)`, `n = 40`, recovers the same text on js/both; `[]int{1<<20: 1}` control prints `1048577 1`
  - Done when: all match on `js` and `both`
- [x] Task 3.2: wasm slice literals past the limit panic instead of wrapping (S10)
  - Files: `src/backend/wasm/emit-exprs.js` (slice-literal branch)
  - Test: same file — executed `[]int{1<<40: 1}` and `[]int{1<<32 + 2: 1}` recover `runtime error: makeslice: len out of range` on wasm; unexecuted literal still prints `ok`
  - Done when: all match on `wasm`
