# Hardening: Valid Go Compiles, Gated Fuzzing & Honest Docs — Design Plan

**Version:** v2.3.0  
**Status:** Completed (2026-12-20)  
**Base branch:** main  
**Related:** Source: hardening audit 2026-12-18 on `main` `8aafe14b`, every gap re-probed on `ff59567c` after the quality-speed-size merge (re-probed every open `plans/follow-ups.md` entry and its siblings, the non-excluded `test/fuzz/check-baseline.txt` rows, every "fails"/"invalid module" claim in `docs/`, CI and packaging). Predecessors: [04-quality-speed-size-plan.md](04-quality-speed-size-plan.md) (Completed; it set `engines` to `^20.19.0 || >=22.13.0`), [03-size-and-speed-plan.md](03-size-and-speed-plan.md) (logged the `simd`/`shared` follow-ups), [02-follow-ups-2026-12-11-plan.md](02-follow-ups-2026-12-11-plan.md) (logged the boundary `any` and argument-copy follow-ups). Follow-ups scheduled here by user decision 2026-12-18 (all five clusters; the `bench` entry dropped as no longer reproducing), plus the `WASM fmt` entry logged by quality-speed-size (`9d35eb9c`), scheduled 2026-12-18 as Phase 10. All scheduled and dropped entries were removed from `plans/follow-ups.md` on scheduling. Plan review 2026-12-18 (user decisions): Node floor `>=22.13` for compiling and JS output with WASM gated at Node 25 (the backend's exnref opcodes do not load on 22/24), and `import . "gofront/simd"`/`"gofront/shared"` reports the stdlib dot-import diagnostic instead of binding members.  
**Release note:** Valid Go programs that crashed the compiler or produced broken WebAssembly now build and run: package-level `simd` values, pointers to `shared` buffers, `print`/`println` of any value, struct comparisons between named and unnamed types, values of type `any` passed between JavaScript and WebAssembly, and JSON decoded into `any` (including `UseNumber`), which now prints with `fmt` on every target. `gofront/simd` and `gofront/shared` now follow Go's import rules (aliases work, and a package of your own may be called `simd`); GoFront needs Node.js 22.13 or newer, and building WebAssembly packages needs Node.js 25 or newer, which the compiler now says up front instead of failing with an internal error.  

---

## Goal

Every defect the 2026-12-18 audit reproduced is a valid Go program that GoFront rejects, crashes on, or miscompiles, or an invalid one it accepts — plus the gates that would have caught them: the three Go-oracle fuzzers have never run in CI (Go is not installed there, so their Go-backed unit tests silently register nothing, and the checker baseline has already drifted by 6 stale rows), `engines` still advertises end-of-life Node 20 while CI only runs end-of-life Node 25, the WASM runtime gate says Node 22 although any `wasm` package using `defer`/`panic`/`recover` fails `gofront build` with an internal compiler error on Node 22 and 24, and two docs pages describe failures that no longer happen. This plan fixes each defect at its root mechanism (sibling paths included) and adds the gates so the next drift is caught by CI instead of an audit.

No new language or library features: every change makes an existing construct behave as Go specifies, reports a Go-invalid program at its source position, or adds a gate.

**Done means:**
- Every repro and sibling row in Verified Gaps prints Go's output on the targets listed (`assertOutput`/`assertProgramOutput`/`compileHybridProject` in the test file each task names) or yields the specified diagnostic via `assertErrorContains`; no row produces `internal compiler error`, `internal error in the generated Go`, an invalid module or a run-time `TypeError`.
- `test/fuzz/check-baseline.txt` loses the 21 rows this plan fixes or proves stale (`W1` ×4, `builtin-complex-operands` ×14, `R12`, `R8`, `error resolves as builtin under *error`); `node test/fuzz/checkfuzz.js --self-test` passes, and the nightly `.github/workflows/fuzz.yml` run of `npm run fuzz:check` passes against it.
- CI (`.github/workflows/ci.yml`) runs `npm ci`, the unit and E2E suites and `npm run test:pack` on Node 26.x with Go installed (`GOFRONT_REQUIRE_GO=1`, so a missing toolchain fails instead of hiding tests), and a `node-floor` job runs `npm run test:pack` on Node 22.13 (its `js` program runs, its `wasm` program is refused with the Node 25 message); `test/unit/cli/toolchain.test.js` pins the floor job to the `engines.node` minimum and the full-suite job to `MIN_WASM_NODE_MAJOR` or newer, and `test/unit/cli/test-runner.test.js` shows the one WASM runtime check rejects `v24.11.0` with the Node 25 message and runs before `validateWasm` judges a module (so a `defer`-using `wasm` build on Node 22/24 reports the requirement, not `internal compiler error`).
- `docs/go-compatibility.md` "What's not implemented" rows are fixture-checked by `test/unit/language/parity-matrix.test.js` (the stale interface-method-value row is gone), `docs/hybrid-wasm.md` no longer claims the working `simd` forms produce invalid modules, and the `any` boundary and `print`/`println` rules are documented as they now behave.
- `npm test`, `npm run test:e2e` and `npm run check` pass at every phase head; `node test/perf/zero-alloc.js` and `node test/perf/bundle-size.js` stay within their ceilings.

---

## Scope Rule & Boundary Matrix

A change is in scope when it makes a construct Go accepts compile and behave as Go specifies on every target GoFront documents it for, makes a construct Go rejects fail with a positioned diagnostic, or turns an existing check that does not run into one that does — by fixing the shared mechanism named below, not the single repro.

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `builtin-namespace-by-name`: `gofront/simd` and `gofront/shared` are bound by each file's import through the same file-scope rule as every other stdlib package (alias or default name; dot import → the stdlib `dot-import of '<path>' is not supported` diagnostic, user decision 2026-12-18; no import → undefined), their types resolve through that binding, and both backends dispatch on the binding, not the identifier's spelling | `globals.definePackage("simd"…)` (`src/typechecker/stdlib/simd.js:129`), `globals.definePackage("shared"…)` (`src/typechecker/stdlib/shared.js:48`), `_noteBuiltinImport` (`src/typechecker/index.js:1075`) vs `bindStdlibImport` (`src/link/stdlib.js:621`), `STDLIB_METHOD_MAP[ns]` in `_genStdlibCall` (`src/backend/js/stdlib/index.js:70`), `_emitPackageCall` `switch (pkgName)` (`src/backend/wasm/emit-builtins.js:1000`), `litType?.name === "simd.F32x4"` / `lit.typeExpr.expr?.name === "simd"` (`src/backend/wasm/emit-exprs.js:597,601`) | |
| **In scope: core** | Root `wasm-runtime-floor`: one Node-version rule for WASM (the version whose V8 loads the backend's output, exnref included) is checked before the compiler validates a module and before the test runner runs one; `engines`, CI and docs follow it | `MIN_WASM_NODE_MAJOR = 22` / `checkWasmRuntime` (`src/cli/test-runner.js:19-27`), `validateWasm` (`src/compiler.js:189`), `try_table`/`exnref` emission (`src/backend/wasm/emit.js:497-544`) | |
| **Excluded: deferred** | Dot imports of stdlib packages | `import . "strings"` → `dot-import of 'strings' is not supported` (`src/link/stdlib.js:624`) | Existing positioned diagnostic for every Go-source stdlib package; `gofront/simd`/`gofront/shared` join that rule (user decision 2026-12-18) |
| **Excluded: deferred** | WASM output for Node 22/24 (legacy exception handling instead of exnref) | `try_table`/`exnref` in `src/backend/wasm/emit.js` | Backend redesign; user decision 2026-12-18 gates WASM at Node 25 instead |
| **In scope: core** | Root `global-zero-const-duplicate`: one constant-expression zero builder for every Wasm value type, used by package globals and struct fields alike | inline chain in `_collectPackageGlobals` (`src/backend/wasm/globals.js:258`) vs `_zeroFieldConst` (`:108`) | |
| **In scope: core** | Root `shared-not-replaceable-ref`: `shared` buffer types are replaceable refs, so `&local` boxes them like slices | `isReplaceableRef` (`src/backend/wasm/types.js:808`) | |
| **In scope: core** | Root `trampoline-name-filter`: every user top-level function gets a value trampoline; compiler-internal functions are excluded by flag, not by name | `fn.name !== "main" && !fn.name.startsWith("_")` (`src/backend/wasm/index.js:520`) | |
| **In scope: core** | Root `struct-eq-operand-type`: `==`/`!=`/`switch` between struct values of different Wasm struct types (named vs unnamed, identical fields) convert the right operand as assignment does | `emitExpr(right, wType)` (`src/backend/wasm/emit-exprs.js:2373`), `_emitStructEq` (`:2463`) | |
| **In scope: core** | Root `print-operand-forms`: one rule classifies each `print`/`println` operand; reference, slice, interface and complex operands print Go's shapes on both backends, and struct/array operands are rejected as in Go | `printOperandKind` (`src/backend/wasm/types.js:1061`), `_emitBuiltinPrint` (`src/backend/wasm/emit-builtins.js:680`), `println: (s, e) =>` (`src/backend/js/expressions.js:480`) | |
| **In scope: core** | Root `boundary-any-raw`: a value of type `any` crossing the `wasm` facade in either direction is converted to the other side's representation for every kind (scalars, wasm-only and `both` structs, pointers, slices, maps, nil sentinels) | `anyin` returns non-objects raw (`src/backend/wasm/boundary.js:3218`), `anyout(v) { return v; }` (`:3165`), `collectAnyBoxes` `both`-only (`:956`) | |
| **In scope: core** | Root `checker-builtin-operand-rules`: `real`/`imag` accept untyped numeric constants, `min`/`max` reject the `comparable` pseudo-term, `(*error)(x)` resolves `error` as a type, and `errors.As` checks its target at the call | `_checkBuiltinRealImag` (`src/typechecker/expressions.js:3678`), `_orderedOperandOk` (`:1534`), `_checkDeref` (`:491`), `NOT_POINTER` (`src/lower/errors-as.js:20`) | |
| **In scope: core** | Root `unknown-callee-slice-elem-copy`: when the body of a callee cannot be resolved, the slice-element alias analysis assumes it may write (direct package-qualified callees and callees reached transitively through a function-typed parameter or a call-returned value) | `_calleeBodiesOf` (`src/backend/js/expressions.js:2284`), `_callWritesSliceElem` (`:2448`) | |
| **In scope: core** | Root `json-any-undescribed`: the values the JSON decoder boxes into `any` (`map[string]any`, `[]any`, `json.Number`) are described to `fmt` wherever a program can decode into `any`, as a user package's own boxed types are | `Dec.Any` (`stdlib/internal/jsonrt/dec.go:864`), `candidateTypes` (`src/lower/fmt-formatters.js:682`), `importedPrograms` (`:973`) | |
| **In scope: core** | Root `ungated-oracles-and-toolchain`: CI installs Go and fails when the Go-backed tests cannot run, a nightly workflow runs the three fuzzers, CI tests the lowest and newest supported Node with a locked install, and the published tarball is smoke-tested | `.github/workflows/ci.yml`, `HAS_GO` (`test/unit/cli/checkfuzz.test.js:19`, `test/unit/cli/conformance-go.test.js:32`), `package.json` `engines` | |
| **In scope: core** | Root `limitation-docs-untested`: every "not implemented" row of `docs/go-compatibility.md` carries a fixture annotation that `parity-matrix.test.js` runs, like `docs/language-support.md` | `startMarker` (`test/unit/language/parity-matrix.test.js:24`) | |
| **Excluded: deferred** | Diagnostic message wording parity with `go/types` | `test/fuzz/conformance-go-baseline.txt`: 49 non-excluded rows (`any-operand-kind` 17, `type-as-value-text` 16, `label-text` 5, …) | Wording, not behaviour; cannot be re-measured without Go locally. The nightly job (Phase 1) makes the baseline current first; a wording plan can then work from a fresh run |
| **Excluded: deferred** | AST side-table redesign, splitting the 3k–5k-line mixin files | 278 distinct `node._x` tags; `backend/js/expressions.js` 5.7k lines | No defect: a write-only-tag scan found none, and the redesign stays deferred by the quality-speed-size plan and the 2026-12-02 user decision |
| **Excluded: not a defect** | Constant-folding errors, `.d.ts` recovery, compiler `catch` blocks | `const x = 1 / 0`, `1 << -1`, `[c - 11]int`; `src/dts-parser.js:864` | Probed: all report positioned diagnostics or warn (Verified Gaps controls) |
| **Excluded: dropped** | `bench` follow-up (JS dev-rebuild over the 35 ms gate) | `node test/perf/dev-rebuild.js --only gom` | No longer reproduces (24.2 ms; `simple` 25.3 ms); dropped by user decision 2026-12-18 |
| **Excluded: runtime / platform** | `print`/`println` showing real addresses | `0xc000012345` in Go | GoFront has no raw memory; references print the documented `%p` ids instead |

---

## Verified Gaps & Baseline Audit

All probes ran on `main` `8aafe14b` and were re-run unchanged on `ff59567c` (every gap still fails, every control still passes) with `node .probes/run.mjs <file> <targets>` (calls `runProgram` from `test/unit/helpers.js` per target) or `node .probes/proj.mjs <dir>` (`compileHybridProject`, `main.go` a `js` package). Go is not installed on the audit machine; expected outputs follow the Go spec, and the `W1`/checker rows reuse the exact programs `node test/fuzz/checkfuzz.js --show <key>` prints.

### Root `builtin-namespace-by-name` (follow-ups: Imports, JS backend `simd` hijack, Packages `F32x4`)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Checker | Aliased import rejected | `import s "gofront/simd"; sp := s.Splat; println(sp(2).Sum())` → `Undefined: 's'` (js, both, wasm), want `8` |
| Checker | Aliased `shared` import rejected | `import sh "gofront/shared"; var b = sh.NewFloat32(4)` (wasm) → `Undefined: 'sh'`, want `4` |
| Checker | Dot import reported at the use, not the import | `import . "gofront/simd"; println(Splat(2).Sum())` → `Undefined: 'Splat'` at the call; want `dot-import of 'gofront/simd' is not supported` at the import, as `import . "strings"` gives today (probed, review 2026-12-18; user decision) |
| Checker | No import accepted (Go: `undefined: simd`) | `func main() { println(simd.Splat(2).Sum()) }` with no import → `8` on js and wasm |
| JS backend | User package `./simd` hijacked | `./simd` `func Splat(x int) int`; `println(simd.Splat(2))` → `2,2,2,2`, want `2` |
| JS backend | Local named like the package hijacked | `simd := T{}; println(simd.Splat(3))` (`func (T) Splat(n int) int { return n+1 }`) → js `3,3,3,3`, wasm `4`; `shared := T{}; shared.NewFloat32(3)` → js `0,0,0`, wasm `4` |
| Checker | User package cannot declare `F32x4` | `./simd` `type F32x4 struct{X int}; func (v F32x4) Add(y int) int` → `cannot define new methods on non-local type simd.F32x4`, want it to compile |
| Mechanism | Both namespaces defined once in the universe under fixed names; the import only records a name binding; JS dispatch keys `STDLIB_METHOD_MAP` on `expr.func.expr.name`; WASM `_emitPackageCall` switches on `func.expr?.name` (`"shared"`/`"simd"`) and the composite-literal check compares `litType?.name === "simd.F32x4"` and `lit.typeExpr.expr?.name === "simd"`; `resolve.js` `case "shared"/"simd"` dispatches on the type kind. The namespace objects already carry `_builtin: true` (`simd.js:138`, `shared.js:55`), which `isBuiltinPackageFunc` (`src/lower/functions.js:557`) tests — the one binding-based check | `src/typechecker/stdlib/simd.js:129`, `src/typechecker/stdlib/shared.js:48`, `src/typechecker/index.js:1075`, `src/backend/js/stdlib/index.js:70`, `src/backend/js/expressions.js:3300`, `src/backend/wasm/emit-exprs.js:597,601`, `src/backend/wasm/emit-builtins.js:1000-1018`, `src/typechecker/resolve.js:2396` |

### WASM invalid modules (follow-ups: WASM simd, WASM shared; fuzz `W1`)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `global-zero-const-duplicate` | Package-level `simd` value ICEs | `var g = simd.NewF32x4(1,2,3,4)`; `var g simd.F32x4`; `var g simd.Mask32x4`; `var g = simd.Splat(3)` → `internal compiler error: WASM instruction 'v128.const' missing required operand 'bytes' or 'values'` (wasm); js prints `10` |
| `global-zero-const-duplicate` | Controls | `var g struct{ V simd.F32x4 }`, `var g [2]simd.F32x4` → `ok` (they take `_zeroStructConst`/`_zeroArrayConst`, which call `_zeroFieldConst`) |
| `global-zero-const-duplicate` mechanism | `_collectPackageGlobals` seeds `initInsts = [{ op: \`${wType}.const\`, value: 0 }]` and special-cases only i64/f32/f64/refs, so `v128` falls through to `v128.const` with `value`; `_zeroFieldConst` already emits `bytes` | `src/backend/wasm/globals.js:258`, `:108` |
| `shared-not-replaceable-ref` | `&` of a `shared` local → invalid module, every element kind | `var b = shared.NewFloat32(4)`; `lb := b; p := &lb; println(len(*p))` → `local.tee[0] expected type (ref null 18), found … (ref null 26)`; `NewInt32` with `*p = d` → `local.set[0] expected type`; `NewUint8` with `p.Subarray(1,3)` → `local.tee[0]`; want `4`, `2`, `2` |
| `shared-not-replaceable-ref` | Controls | `&s` string, `&a` any, `&e` error, `&v` simd vector, `&f` func locals → correct; `p := &b` on the package var → documented diagnostic |
| `trampoline-name-filter` | `main` or any `_`-prefixed function as a value ICEs | `g := main; _ = g` → `internal compiler error: Unresolved identifier: main` (wasm); `func _h() int { return 7 }; f := _h; println(f())` → `Unresolved identifier: _h` (wasm), js `7` |
| `trampoline-name-filter` | Controls | `f := foo`, recursive `f := foo` inside `foo` → correct on wasm |
| `trampoline-name-filter` mechanism | `addFuncTrampolines` skips `fn.name === "main"` and every name starting with `_` (meant for compiler-internal helpers); `emitIdent` then finds no `_tramp$<name>` | `src/backend/wasm/index.js:513-520`, `src/backend/wasm/emit-exprs.js:1898` |
| `struct-eq-operand-type` | `==`/`switch` between named and unnamed struct with identical fields → invalid module once another struct type shifts the indices | `checkfuzz --show binary:==:P,struct` program → `local.set[0] expected type (ref null 0), found local.get of type (ref null 22)`; minimal: `type PS struct{ S []int }; type P struct{ X int }`, `var a P; var b struct{ X int }; println(a == b)` and `switch a { case b: }` (wasm); baseline rows `binary:==:{P,struct,struct,P}` and `switch:tag:{P,struct,struct,P}` |
| `struct-eq-operand-type` | Controls (same program) | `a = b`, `P(b)`, `g(b)`, `return b` as `P`, `[]P{b}`, `any(P(b))` → correct (assignment converts via `_markStructCopy`); without `PS` the two types share an index and `==` passes |
| `struct-eq-operand-type` mechanism | `_emitBinaryExpr` emits `right` with the left operand's Wasm type and `_emitStructEq` stores both operands in temps of the left struct's type; no conversion of the right operand | `src/backend/wasm/emit-exprs.js:2373`, `:2463` |

### Root `print-operand-forms` (follow-up: WASM defer — wider than logged)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| WASM | `print`/`println` of any interface operand → invalid module (not `defer`-specific) | `var a any = "x"; println(a)`, `var e error; println(e)`, `var s interface{ M() }; println(s)`, `print(a)`, `defer func() { println(recover()) }()` → `call[0] expected type i32, found local.get of type anyref`; `println(r != nil)` control passes |
| WASM | Pointer, slice, map, complex operands crash at run time | `println(&struct{}{})`, `println([]int{1})`, `println(map[int]int{})`, `println(complex(1, 2))` → `TypeError: Cannot convert object to primitive value` |
| JS | Same operands print JS text | `[object Object]` for pointer, map, complex; slice `1`; nil `error` `null` |
| Checker | Struct operand accepted (Go rejects it) | `var p P; println(p)` → js `[object Object]`, wasm `TypeError` |
| Controls | Basic operands | `println(1.5, 2, "s", true, float32(0.25), uint64(1<<63), int8(-3))` → `1.5 2 s true 0.25 9223372036854775808 -3` on js and wasm (GoFront's number style, not Go's `+1.500000e+000`; kept) |
| Mechanism | `printOperandKind` returns `toWasmType(arg._type)` and `getLogImportIndex` has imports for numbers/bool/string only; JS `println` is `console.log(args)` with no per-type formatting; `fmt_ptr_id` (JS `src/backend/js/index.js:243`, WASM `src/backend/wasm/natives.js`) already numbers references for `%p` | `src/backend/wasm/types.js:1061`, `src/backend/wasm/emit-builtins.js:680`, `src/backend/js/expressions.js:480` |

### Root `boundary-any-raw` (follow-ups: WASM boundary ×2 — wider than logged)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| JS→WASM | Every kind except `string` and `nil` loses its type | `w` (`wasm`) `func Kind(a any) string` type-switching `int`/`float64`/`string`/`bool`/`Q`/`*Q`/`[]int`/`nil`; `w.Kind(5), w.Kind(2.5), w.Kind("x"), w.Kind(true), w.Kind(nil)` → `other other string other nil`, want `int float64 string bool nil`; `w.Kind(w.MkQ()), w.Kind([]int{1})` → `other other`, want `Q []int`; logged repro `func FromI(a any) int { return a.(int) }`; `w.FromI(5)` → `interface conversion: interface {} is interface {}, not int` |
| WASM→JS | Numbers in `any` arrive as nil | `func Out(i int) any` returning `7`, `"s"`, `2.5`; `fmt.Println(a, b, c, ok)` with `_, ok := a.(int)` → `<nil> s <nil> false`, want `7 s 2.5 true` |
| Assertion text | A raw-crossed struct names the static type | `func FromPtr(a any) int { return a.(*sh.P).X }`; `w.FromPtr(sh.P{5})` → `interface {} is interface {}, not *sh.P`, want `interface {} is sh.P, not *sh.P` |
| Controls | Assertion text inside wasm is right | `var a any = 5; _ = a.(string)` → `interface {} is int, not string`; `any(Q{1}).(*Q)` → `is main.Q, not *main.Q`; `error(E{}).(*E)` → `error is main.E, not *main.E` (js, wasm) — so the text defect is the raw crossing, not `__ta_fail` |
| Mechanism | Facade `anyin` returns `v` unchanged when `typeof v !== "object"`; `anyout` is the identity when no `both` struct is convertible; `collectAnyBoxes` adds box helpers only for `pkgTarget === "both"` structs | `src/backend/wasm/boundary.js:3218`, `:3165`, `:956`; docs claim "`string`, `any` | Passed through" (`docs/hybrid-wasm.md:217`) |

### Root `checker-builtin-operand-rules` (follow-up: errors; fuzz baseline)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `real`/`imag` | Untyped numeric constants rejected (Go accepts) | `imag(1)`, `real(1.5)`, `const c = imag(3)`, `var f float64 = real(2.5)` → `cannot use untyped int as complex in imag()`; baseline `builtins:{imag,real}:{1,1.5,1e40,1e400,rune}` (9 rows); control `imag(1i), real(2i)` → `1 0` |
| `real`/`imag` mechanism | `_checkBuiltinRealImag` requires `isComplex(zt)` before the untyped branch | `src/typechecker/expressions.js:3678` |
| `min`/`max` | `comparable` type parameter accepted (Go: cannot be ordered) | `func f[T comparable](a T) T { return min(a, a) }` and `max` → compile and print `1`; `any` correctly rejected; baseline `builtins:min:Tcomparable` (`R12`) |
| `min`/`max` mechanism | `_typeSetTerms` gives `comparable` the single term `{kind:"basic",name:"comparable"}`; `_orderedOperandOk` accepts any basic name outside `bool|nil|void|complex*` (trace: `tp T terms [{"kind":"basic","name":"comparable"}] => true`) | `src/typechecker/expressions.js:1534`, `:549` |
| `min`/`max` controls | Other checks reject the pseudo-term | `a < a`, `len(a)`, `clear(a)`, `a+a`, `-a`, `float64(a)`, `1 << a`, `string(a)` with `T comparable` → rejected |
| Conversion | `(*error)(x)` rejected with a broken message | `var p *error; (*error)(p)`, `(*error)(nil)` → `cannot dereference non-pointer type ?`; baseline `conv:ptr:error,error`; controls `(*int)`, `(*string)`, `(*any)`, `([]error)(s)` → correct |
| Conversion mechanism | `*error` as a conversion callee checks `error` as a value operand of `*` (`_checkDeref` on the builtin) instead of as the predeclared type `_unshadowedPredeclaredType` recognises | `src/typechecker/expressions.js:491`, `:2960` |
| `errors.As` | Non-error pointee crashes in generated Go | `var t *P; errors.As(e, &t)` (`type P struct{X int}`), `var t int`, `var t []error` → `internal error in the generated Go; please report … impossible type assertion: err.(*P)`; controls `var t E` (value `Error`), `*E2` (pointer `Error`), `any` → `false`/`false`/`true` |
| `errors.As` mechanism | `errors-as.js` rejects a non-pointer target (`NOT_POINTER`) but not a pointee that neither implements `error` nor is an interface; the generated `err.(*P)` fails the checker in `src/link/stdlib.js:769` | `src/lower/errors-as.js:20` |
| `errors.As` control | Type-parameter target compiles through the shared generic function | `func g[T any](e error) bool { var t T; return errors.As(e, &t) }`; `g[error](…), g[int](…)` → `true false` (js; Go panics for `int` at run time) — review 2026-12-18 |
| Baseline drift | 6 rows no longer occur | `builtins:complex:{MI,MI2,int,int8,uint}` → GoFront now rejects (`expected floating-point`); `names:type:shadow-type-var` → `string (local variable) is not a type`; a Go-enabled `checkfuzz` run fails on these stale rows today |

### Root `unknown-callee-slice-elem-copy` (follow-up: JS backend)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Forwarder through a func-typed parameter | `func call(f func(S, []S), s S, xs []S) { f(s, xs) }`; `call(fw, xs[0], xs)` with `fw` writing `xs[0].A = 9` then printing `s` → js `{9}`, want `{1}` (wasm `{1}`); generated `call(fw, xs[0], xs)` has no `__clone` |
| Call-returned method value | `mv := do(); mv(xs[0], xs)` (`do` returns `t.fw`) → js `{9}`, want `{1}` |
| Package-qualified direct callee | `mypkg.Fw(xs[0], xs)` (other package) → `{9}`, want `{1}` |
| Controls | Direct `w.Do(…)` (interface), `h.f(…)` (field), `fs[0](…)` (slice) → generated `xs[0].__clone()`; forwarders `viaIface(w, s, xs)` and `viaField(h, s, xs)` → `{1}` |
| Mechanism | `_calleeBodiesOf` returns `[]` for an `Ident` naming a parameter or a call-bound local and for a package selector; `_calleeWritesSliceElemOf` and `_callWritesSliceElem` read `[]` as "writes nothing" | `src/backend/js/expressions.js:2284`, `:2448` |

### Root `ungated-oracles-and-toolchain`

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| CI | No Go toolchain, so the Go-backed tests never register | `test/unit/cli/checkfuzz.test.js:19` and `test/unit/cli/conformance-go.test.js:32` wrap their Go tests in `if (HAS_GO)`; `.github/workflows/ci.yml` installs only Node, Playwright and Sentrux; local run `node test/unit/run.js cli/checkfuzz.test.js cli/conformance-go.test.js cli/difffuzz.test.js` → `37 passed`, Go tests absent from the count |
| CI | Baselines the Go-backed tests judge are unverified | once Go runs, `checkfuzz.test.js` "the committed baseline matches a sample of the grid" (`--sample 400 --seed 7`) and `conformance-go.test.js` "the committed baseline matches the corpus" judge `check-baseline.txt` and `conformance-go-baseline.txt`; the latter was last written in `dda372c4` (2026-11-24) and 4 reject fixtures were added or changed since (`git log --diff-filter=AM -- test/unit/fixtures/conformance/reject`) — review 2026-12-18 |
| CI | Fuzzers never run | no workflow runs `npm run fuzz`, `fuzz:check` or `conformance:go`; `npm test` runs `test/unit/run.js` + `scripts/run-test-tail.js` only; the 6-row baseline drift above went unnoticed |
| Toolchain | Engines floor vs CI | `package.json` `"node": "^20.19.0 || >=22.13.0"`; CI test, publish and pages jobs pin `25.x` (`ci.yml:30,85,107`); Node 20 is end-of-life since 2026-04-30 and Node 25 since 2026-06-01 (Node 26 is the active LTS); `README.md:110` "Requires Node.js 20.19+ or 22.13+ (WasmGC requires Node ≥ 22 or a modern browser)", `docs/hybrid-wasm.md:8-10` "WasmGC needs Node ≥ 22 …", "GoFront needs Node.js 20.19+ or 22.13+" |
| CI | Unlocked install | every job runs `npm install`, not `npm ci` (`package-lock.json` is committed) |

### Root `wasm-runtime-floor` (review 2026-12-18)

Probes ran the official `node` npm binaries (`npx -p node@<v> node .probes/run.mjs <file> js,wasm`, and `node src/index.js build <dir>` on a `//gofront:target wasm` package).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Build | Any `wasm` program using `defer`/`panic`/`recover` fails to build on Node 22 and 24 with an internal compiler error | `func f() (r int) { defer func() { if recover() != nil { r = 2 } }(); panic("x") }` → Node 22.13.0, 24.0.0, 24.11.0: `internal compiler error: the generated WebAssembly is invalid: … invalid value type 'exn', enable with --experimental-wasm-exnref` (both `runProgram` and `gofront build`); Node 25.0.0, 25.2.0, 26.15.1: `2` |
| Controls | Programs without exception handling, JS output | `x := []int{1,2}; println(len(x))` on wasm → `2` on Node 22.13; the `defer` program on js → `2` on every version |
| Mechanism | The backend emits exnref exception handling (`try_table`, `exnref` blocks), which V8 enables by default only from Node 25 (V8 14.x; Node 24 ships V8 13.6); `checkWasmRuntime` checks `MIN_WASM_NODE_MAJOR = 22` ("WasmGC + exception handling … ship enabled by default from Node 22") and runs only in the test runner; `validateWasm` turns the host engine's rejection into `InternalCompilerError` | `src/backend/wasm/emit.js:497-544`, `src/cli/test-runner.js:16-27,444`, `src/compiler.js:189-200` |
| Packaging | Tarball never exercised | control: `npm pack --ignore-scripts` → `src` 116 files + every tracked `stdlib/` file; installed into a fresh dir, `npx gofront main.go` (fmt + strings) and a `//gofront:target wasm` program build and run — no defect today, but nothing gates it |

### Root `limitation-docs-untested`

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `docs/go-compatibility.md:29` | Stale "not implemented" row: interface method values | Probe: `f := s.M` (pointer receiver, later mutation visible), `apply(s.M)`, embedded interface, `err.Error`, generic `pick[X S]`, struct field `H{f: s.M}`, nil interface `_ = nilS.M` panics → identical Go output on js, both, wasm; already covered by `test/unit/wasm/interfaces.test.js:1284`, `test/unit/wasm/traps.test.js:346` |
| `docs/hybrid-wasm.md:319` (the `simd` *Value semantics* bullet) | Stale: "`any(v) == any(v)`, `v == a`, `&v` … produce an invalid WebAssembly module" | All three print `true`/`true`/`4` on js and wasm |
| Mechanism | `parity-matrix.test.js` fixture-checks only the tables between `### Core language` and `### Standard library shims` of `docs/language-support.md`; `go-compatibility.md` tables carry no annotations | `test/unit/language/parity-matrix.test.js:24` |
| Controls | Other "not implemented" rows hold | `goto L` → `goto is not supported; restructure with labeled break/continue`; `go func(){}()` → `goroutines are not supported`; `import "reflect"` → `package 'reflect' is not available`; `time.Sleep` in `wasm` → `'time.Sleep' is only available in js packages` |

### Root `json-any-undescribed` (follow-up: WASM fmt, logged by quality-speed-size `9d35eb9c` — wider than logged)

Probes ran with `runProgram` on `both` (the JS side) and `wasm`; `natives: false` gives the same results.

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| WASM | Decoded `[]any`/`map[string]any` print as `<nil>`, with or without a `null` element | `var b any; json.Unmarshal([]byte("[1,true,null]"), &b); fmt.Println(b)` → `<nil>`, want `[1 true <nil>]` (js correct); `[1,true]` → `<nil>` too (the logged entry's "prints fine" holds only when the program boxes a `[]any` itself); `{"k":[1,null]}` → `<nil>`, want `map[k:[1 <nil>]]` |
| WASM | Nested containers under a typed target | `var b map[string]any` decoding `{"k":[1,2]}` → `map[k:<nil>]`; `var b []any` decoding `[{"k":1}]` → `[<nil>]`; struct field `V any` decoding `[1]` → `<nil>`; want `map[k:[1 2]]`, `[map[k:1]]`, `[1]` |
| WASM | `%T` and `%v` both lose the value | `fmt.Sprintf("%T", b)` → empty string, want `[]interface {}`; `fmt.Sprintf("%v", b)` → `<nil>` |
| JS and WASM | `json.Number` under `UseNumber` | `d.UseNumber(); var b any; d.Decode(&b)` on `[1.5]` → js `[[object Object]]`, wasm `<nil>`, want `[1.5]` |
| Controls | Same values, described by the program | `var x any = []any{}` (or `map[string]any{}`, `json.Number("0")`) anywhere in `main` → every row above prints Go's output on js and wasm; `b.([]any)` before printing → correct; decoded scalars `3`, `"s"` → correct; non-JSON `[]any{1, true, nil}`, `map[string]any{"k": nil}`, `struct{ A any }{}`, `[]error{nil}`, `[]*int{nil}` in `any` → correct |
| Mechanism | `fmtrt.Register` is a process-wide registry, but each package's generated lookup (`gff_<pkg>_value`) lists only types its own programs and its local imports box (`candidateTypes` reads `collectProgramTypes(this.programs)` and `importedPrograms`, which skips the Go-source stdlib); `internal/jsonrt` `Dec.Any` is the only stdlib code that boxes `map[string]any`, `[]any` and `Number` into `any`, and nothing registers them. On JS, decoded scalars and plain arrays carry host tags, so only `json.Number` (a named string boxed as an object) shows | `stdlib/internal/jsonrt/dec.go:864`, `src/lower/fmt-formatters.js:682`, `:973` |
| Other stdlib producers | None | `grep` of `stdlib/` for `[]any{`, `map[string]any{`, `make([]any`, `make(map[string]any` and `Number(` constructions → only `stdlib/internal/jsonrt/dec.go:871,879,898` |

### Probed and not a defect (controls)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Constant errors | Positioned diagnostics | `const x = 1 / 0`, `1.0 / 0`, `1 << -1`, `x := 1 / 0`, `a[5]` on `[2]int`, `[c - 11]int` → `Type error in main.go at line …` |
| `.d.ts` recovery | Warns | `src/dts-parser.js:864` logs `[dts-parser] skipping malformed declaration` |
| Side tables | No write-only tags | 278 distinct `._x =` tags; none written without a read (`grep` scan) |
| Node APIs | Nothing newer than the floor | scan of `src/` and `scripts/` for 20+-only APIs (`Object.groupBy`, Set methods, `Promise.withResolvers`, iterator helpers, …) → none |

---

## Approach

### 1. Architecture & Design Decisions

- **Phase order.** Gates first (Phase 1), so every later PR's CI runs the Go-backed tests and the nightly job watches the baseline the fix phases edit. Checker binding (Phase 2) precedes the WASM phases that touch `simd`/`shared` emission (Phase 3), so Phase 3's tests are written against the final binding. The two `any`-boundary phases share one box table and run back to back.
- **`builtin-namespace-by-name`.** Backends first (Task 2.1), so they already dispatch on the binding while the universe still defines the names, and the checker change (Task 2.2) is testable on js and wasm. `_builtinPath: "gofront/simd"` / `"gofront/shared"` replaces the existing `_builtin: true` flag on the two namespace objects (`isBuiltinPackageFunc` in `src/lower/functions.js` switches to it). Both backends and the checker's special cases test `ns._builtinPath`, never `ns.name` or the identifier's text: JS `_genStdlibCall` looks up `STDLIB_METHOD_MAP` by `expr.func.expr._type?._builtinPath`; WASM `_emitPackageCall` switches on the callee namespace's `_builtinPath` and the composite-literal test (`emit-exprs.js:597,601`) on the literal type's underlying `simd` kind. Then the universe keeps no `simd`/`shared` names: `_noteBuiltinImport` defines the namespace in the importing file's scope under the import's binding (`spec.alias ?? last element`; `_` defines nothing) through the same file-scope rule `bindStdlibImport` uses (`checker._fileScope(file).definePackage(name, { ...ns, name })`), and `.` reports `bindStdlibImport`'s `dot-import of '<path>' is not supported` at the import (one shared helper, user decision 2026-12-18). Type names (`F32x4`, `Mask32x4`, the `shared` buffer types) are members of that namespace, so a user package named `simd` declares its own `F32x4` freely. Go-source stdlib, generated Go, test fixtures and examples that use these namespaces import them explicitly (migrated in Task 2.2).
- **WASM validity.** `zeroConst(wType, goType, mod)` (extracted from `_zeroFieldConst`) is the only constant zero builder; `_collectPackageGlobals` calls it. `isReplaceableRef` adds `sharedInfo(t)`. `addFuncTrampolines` keys on the existing internal markers (`fn._isRuntimeHelper`, `INTERNAL_FUNC_FLAGS`, `fn.intrinsic`) instead of the name. `_emitBinaryExpr` (and the switch-tag path) emits the right struct operand through the same struct-copy conversion assignment uses when its Wasm struct type differs from the left's.
- **`print`/`println` (user decision 2026-12-18: Go's shapes with `%p`-style ids).** One classifier `printOperandForm(goType, checker)` in `src/typechecker/print-operand.js` (the checker and both backends import it; backends already import `src/typechecker/`) returns `number | bool | string | complex | ref | slice | iface | illegal`. The checker reports `illegal` (struct, array) at the operand as Go does. Output per form, identical on both backends: `ref` (pointer, map, func) → `0x<id>` from `fmt_ptr_id`, nil `0x0`; `slice` → `[<len>/<cap>]0x<id>`, nil `[0/0]0x0`; `iface` → `(0x<type id>,0x<value id>)`, nil `(0x0,0x0)`; `complex` → `(<re><sign><im>i)` with each part in GoFront's existing `println` number style (`(1+2i)`), because GoFront's `println` already prints floats as `1.5`, not Go's `+1.500000e+000`, and the two must agree. Numbers, bools and strings keep today's output. WASM prints non-basic forms through one runtime helper `__print_text(any) string` and the existing string log import; JS through one helper `__printv`.
- **`any` boundary.** One table of crossing kinds, keyed by the JS-side dynamic-type rule GoFront already documents for JS `any` (`docs/go-compatibility.md` *Sized numbers in an `any`*): integer-valued `number` → `int`, other `number` → `float64`, `boolean` → `bool`, `bigint` → `int64`, `string` → `string`, `null`/`undefined` → nil; struct values and pointers of `wasm` and `both` packages, slices and maps of crossable element types and their nil sentinels → their wasm box forms. `anyin` (JS→WASM) and `anyout` (WASM→JS) both read the table, so the two directions cannot disagree. Wasm exports `__anyin_<kind>`/`__anyout_<kind>` are emitted only for kinds the surface needs (`needs.hasAny` scan).
- **Checker rules.** `real`/`imag`: an untyped numeric constant operand converts to untyped complex first (result untyped float, folded when constant). `_orderedOperandOk`: the `comparable` pseudo-term is not ordered (excluded by name next to `bool|nil|void|complex`; `_typeSetTerms` keeps its representation, which the other predicates already reject). `(*T)(x)` callee: a `StarExpr` whose operand `_unshadowedPredeclaredType` names (`error`, `any`, basic types) resolves as the pointer type. `errors.As`: `errors-as.js` checks the pointee with the checker's `implements(pointee, ERROR)` (`src/typechecker/assignability.js:2095`) or an interface test and reports `NOT_POINTER` at the call.
- **JSON values in `any`.** When a reachable program decodes into a target that can hold `any` (reaching `jsonrt.Dec.Any`), the generated fmt lookup of the decoding package also lists `map[string]any`, `[]any` and `json.Number`, and the registration runs once per program (`fmtrt.Register` is keyed, so several decoding packages register it once). Registering from the decoding package covers a value printed in another package, because the registry is global. Programs that never decode into `any` get no extra lookup cases (bundle size unchanged).
- **Argument copies.** `_calleeBodiesOf` returns `null` (unknown) instead of `[]` when the callee is a parameter, a call-bound local, or an imported package's function whose body this package does not hold; `_calleeWritesSliceElemOf` and `_callWritesSliceElem` treat `null` as "may write". A call with no slice-element operand of the key is unaffected, so the extra copies are limited to aggregate slice-element arguments passed to unresolvable callees.
- **Node policy (user decision 2026-12-18).** `engines.node` `>=22.13.0` covers compiling and JS output. WASM needs the Node whose V8 enables exnref by default: `MIN_WASM_NODE_MAJOR = 25` and `checkWasmRuntime` move from `src/cli/test-runner.js` to `src/compiler.js` (the test runner imports them), and `validateWasm` calls the check first, so a build on Node 22/24 fails with `building wasm packages requires Node 25+ …` plus the existing `--js-only` hint as a `CompileError`, not an `InternalCompilerError`. One rule, one message, both callers. The check refuses every `wasm` build below 25, not only exception-handling ones (the emitter decides `try_table` per function; a partial rule would make the floor depend on program text).
- **Gates.** `ci.yml` test job on `26.x` (was the end-of-life `25.x`; publish and pages jobs too), `npm ci` in every job, `actions/setup-go` with `go-version-file: test/fuzz/gocheck/go.mod`, `GOFRONT_REQUIRE_GO=1`, then the existing check/test steps plus `npm run test:pack`. A separate `node-floor` job on `22.13` (no matrix, so the Dependabot format-and-push steps stay in one job) runs `npm ci` and `npm run test:pack`; `scripts/pack-smoke.js` runs its `wasm` program when `process.version` meets `MIN_WASM_NODE_MAJOR` and otherwise asserts the build fails with the Node 25 message. New `.github/workflows/fuzz.yml` (`schedule` nightly, `workflow_dispatch`, and `pull_request` filtered to `paths: [.github/workflows/fuzz.yml, test/fuzz/**]` — `workflow_dispatch` only runs workflows on the default branch, so the PR that adds the file and later PRs that edit a baseline get a run): `npm run fuzz:check`, `npm run conformance:go`, `npm run fuzz -- --mode <m> --batches <n>` for `order`, `stores`, `arith`. `requireGo()` in `test/unit/helpers.js`: with `GOFRONT_REQUIRE_GO=1` and no `go`, registers one failing test naming the missing toolchain.
- **Baselines without local Go.** Go is not installed on the development machine, so `check-baseline.txt` and `conformance-go-baseline.txt` edits are made from the CI output of the Go-backed tests (`baseline entry no longer occurs, remove it: …`, `new miss, not in the baseline: …`) in the same task that causes them; a phase whose CI reports baseline lines it did not expect fixes them before merge.
- **Docs fixtures.** `parity-matrix.test.js` reads a list of `{ doc, startMarker, endMarker }` sources; `docs/go-compatibility.md` "What's not implemented" table rows gain `<!-- fixture: diagnostic: … => … -->` / `<!-- no-fixture: … -->` annotations (a stale row would then fail its diagnostic fixture).

### 2. Invariants & Safety Bounds

- Generated output for programs that use none of the fixed constructs is byte-identical (each Phase 2–8 PR body records `for e in example/*/; do node src/index.js build "$e" -o "/tmp/hd/$(basename $e)"; done; sha256sum /tmp/hd/*/app.*` on base and head; `example/hybrid` uses `simd`/`shared` — any hash change there must be explained by a fixed row).
- `node test/perf/zero-alloc.js` and `node test/perf/bundle-size.js` stay within their ceilings; Phase 8's extra copies only occur at unresolvable callees.
- No runtime dependency is added; `__print_text`, `__printv` and the `any` box helpers are emitted only when used.
- `checkfuzz --self-test` passes at every phase head; every phase that fixes a baselined row deletes that row in the same task.
- Breaking changes: Node floor 22.13 and WASM builds on Node 25+ only (Phase 1), `simd`/`shared` without an import and `println` of a struct now fail to compile (Phases 2, 4) — each with a `**Breaking:**` changelog entry stating the remedy.

### 3. Edge Cases & Error Handling

- A file that imports `gofront/simd` twice under two aliases binds both names to the same namespace object; `import _ "gofront/simd"` binds nothing (Go: blank import); `import . "gofront/simd"` reports the stdlib dot-import diagnostic at the import.
- A user package `./simd` declaring `type F32x4 struct{ X int }`: its composite literal `simd.F32x4{X: 1}` on wasm is an ordinary struct literal (today's `litType?.name === "simd.F32x4"` test would emit a vector).
- `errors.As` with a type-parameter target (`var t T; errors.As(e, &t)`) keeps compiling through the shared generic function: the pointee is unknown until instantiation (Go panics at run time for a non-error `T`).
- A `wasm` build on Node below 25 fails even for a program that would load there (no `defer`); `gofront build --js-only` remains the documented way to build on Node 22/24.
- A user package named `shared` in a file that also imports `gofront/shared` is an import-name clash, reported by the existing `_checkImportNameClashes`.
- `println` of a typed nil pointer in an interface prints `(0x<type id>,0x0)` — non-nil interface, nil value — matching Go's shape; `println(nil)` stays a compile error (`use of untyped nil in argument to built-in println`, probed).
- `any` crossing: a `number` that is integer-valued but outside `int`'s safe range (`2**53+1`) crosses as `float64`, matching the JS-side `%T` rule; a JS object that is no GoFront value (a DOM node) keeps crossing as today (an externref); only the kinds in the table change.
- `real`/`imag` of an untyped constant that is not representable (`imag("x")`) keeps the existing error.
- Nightly fuzz failure opens no issue automatically; the workflow fails and keeps its shrunk repros as an artifact.

---

## Implementation Tasks

### Phase 1: CI and toolchain gates
- [x] Task 1.1: Node 22.13 floor, WASM on Node 25+, LTS CI and locked installs
  - Files: `src/compiler.js`, `src/cli/test-runner.js`, `package.json`, `.github/workflows/ci.yml`, `README.md`, `docs/hybrid-wasm.md`, `test/unit/compiler/plan-paths.test.js`
  - Test: `test/unit/cli/test-runner.test.js`: `checkWasmRuntime("v24.11.0")` and `("v22.13.0")` throw `requires Node 25+` with the `--js-only` hint, `v25.0.0` passes, and `validateWasm` runs the check before validating (a version-injected call on a valid module throws a `CompileError`, not `InternalCompilerError`); new `test/unit/cli/toolchain.test.js`: `engines.node` accepts `22.13.0` and rejects `22.12.0` and `20.19.0`, the `test` job's Node major is at least `MIN_WASM_NODE_MAJOR`, and every job's install step is `npm ci`
  - Done when: `engines.node` is `>=22.13.0`; test, publish and pages jobs run on `26.x`; README (`:110`) and `docs/hybrid-wasm.md` (`:8-10` runtime note, `:396-397` test-runner note) say Node 22.13 for JS and Node 25 (or a browser with WasmGC and exnref exception handling) for WASM; `CHANGELOG.md` has one `**Breaking:**` entry (Node 20 users stay on 2.2; WASM builds on Node 22/24 now stop with the Node 25 message — upgrade Node or build with `--js-only`); the `toolchain.test.js` `EXEMPT` entry is removed
- [x] Task 1.2: Go-backed tests run in CI and fail when Go is missing
  - Files: `.github/workflows/ci.yml`, `test/unit/helpers.js`, `test/unit/cli/checkfuzz.test.js`, `test/unit/cli/conformance-go.test.js`, `test/fuzz/check-baseline.txt`, `test/fuzz/conformance-go-baseline.txt`
  - Test: `test/unit/cli/toolchain.test.js`: `GOFRONT_REQUIRE_GO=1 PATH=<no go> node test/unit/run.js cli/checkfuzz.test.js` exits 1 with `Go toolchain required`; without the variable it passes as today; `node test/fuzz/checkfuzz.js --self-test` passes
  - Done when: CI installs Go from `test/fuzz/gocheck/go.mod` with `GOFRONT_REQUIRE_GO=1`, both files use `requireGo()` instead of a bare `if (HAS_GO)`, the 6 stale `check-baseline.txt` rows (`builtins:complex:{MI,MI2,int,int8,uint}`, `names:type:shadow-type-var`) are deleted in this commit, and the PR's CI run of the Go-backed tests passes (any other baseline line that run reports is corrected from its output, per *Baselines without local Go*)
- [x] Task 1.3: Nightly fuzz workflow
  - Files: `.github/workflows/fuzz.yml`
  - Test: `test/unit/cli/toolchain.test.js` asserts `fuzz.yml` has `schedule`, `workflow_dispatch` and a `pull_request` trigger limited to `.github/workflows/fuzz.yml` and `test/fuzz/**`, installs Go from `test/fuzz/gocheck/go.mod`, and runs `fuzz:check`, `conformance:go` and `fuzz` for `order`, `stores` and `arith`
  - Done when: the workflow's `pull_request` run on this PR passes (link in the PR body); on failure it uploads the shrunk repros as an artifact
- [x] Task 1.4: Published-tarball smoke test and the Node floor job
  - Files: `scripts/pack-smoke.js`, `package.json` (`test:pack`), `.github/workflows/ci.yml`, `test/unit/compiler/plan-paths.test.js`
  - Test: `npm run test:pack` packs with `--ignore-scripts`, installs the tarball into a temp dir, builds and runs one `js` program (`fmt`, `strings`) and one `wasm` program using `defer`/`recover` and asserts their output — below `MIN_WASM_NODE_MAJOR` it asserts the `wasm` build fails with the Node 25 message instead; `toolchain.test.js`: the `node-floor` job's `node-version` equals the `engines.node` minimum and runs `npm ci` and `npm run test:pack`; probes in the PR body: with `stdlib/` removed from `files` the script fails, and `npx -p node@22.13.0 node scripts/pack-smoke.js` passes
  - Done when: the `test` job runs `npm run test:pack` after the unit tests, the `node-floor` job (Node 22.13) runs it too, and the `pack-smoke.js` `EXEMPT` entry is removed

### Phase 2: `gofront/simd` and `gofront/shared` bound by import
- [x] Task 2.1: Backends dispatch on the binding
  - Files: `src/typechecker/stdlib/simd.js`, `src/typechecker/stdlib/shared.js`, `src/lower/functions.js`, `src/backend/js/stdlib/index.js`, `src/backend/js/expressions.js`, `src/backend/wasm/emit-builtins.js`
  - Test: `test/unit/compiler/packages.test.js`: local `./simd` `Splat(2)` → `2` on js and wasm; `simd := T{}` / `shared := T{}` locals with `Splat`/`NewFloat32` methods → `4` on js, both and wasm
  - Done when: `_builtinPath` replaces `_builtin: true`, and no backend call dispatch tests a namespace's identifier text (`_genStdlibCall`, `_emitPackageCall`); output for every other program is byte-identical
- [x] Task 2.2: Bind the built-in namespaces in the importing file's scope
  - Files: `src/typechecker/stdlib/simd.js`, `src/typechecker/stdlib/shared.js`, `src/typechecker/index.js`, `src/link/stdlib.js` (shared dot-import diagnostic), `test/unit/fixtures/conformance/reject/assign_package_members.go`, `test/fuzz/conformance-go-baseline.txt`
  - Test: `test/unit/wasm/simd.test.js`, `test/unit/wasm/shared.test.js` table rows: `import s "gofront/simd"` (`s.Splat`, value `sp := s.Splat`) → `8`, `import sh "gofront/shared"` → `4` on js and wasm; `import . "gofront/simd"` → `assertErrorContains(errors, "dot-import of 'gofront/simd' is not supported")`; no import → `assertErrorContains(errors, "simd")` naming the undefined package; Go-source stdlib and generated Go still compile (`npm test`)
  - Done when: the four Verified Gaps checker rows give the results above, the universe defines neither name, every test source, fixture and example that used `simd.`/`shared.` without an import imports it (the conformance fixture's `assign_package_members:13…18` baseline keys follow its shifted lines), and `CHANGELOG.md` has a `**Breaking:**` entry (`simd.`/`shared.` without an import no longer compiles: add the import)
- [x] Task 2.3: Built-in types resolve through the binding
  - Files: `src/typechecker/resolve.js`, `src/typechecker/stdlib/simd.js`, `src/typechecker/expressions.js`, `src/backend/wasm/emit-exprs.js`
  - Test: `test/unit/compiler/packages.test.js`: a local `./simd` declaring `type F32x4 struct{ X int }` with `Add` compiles and prints `3` on js and wasm, and its literal `simd.F32x4{X: 1}` stays a struct on wasm; `s.F32x4{…}` through an alias still builds a vector
  - Done when: no `cannot define new methods on non-local type simd.F32x4`, and the WASM composite-literal test reads the literal type, not `simd.F32x4`/`"simd"` text

### Phase 3: WASM module validity
- [x] Task 3.1: One constant zero builder for package globals
  - Files: `src/backend/wasm/globals.js`
  - Test: `test/unit/wasm/simd.test.js`: `var g simd.F32x4`, `var g simd.Mask32x4`, `var g = simd.NewF32x4(1,2,3,4)` (`g.Sum()` → `10`), `var g = simd.Splat(3)` on wasm and js; controls `struct{ V simd.F32x4 }`, `[2]simd.F32x4`
  - Done when: `_collectPackageGlobals` builds every zero through `zeroConst`
- [x] Task 3.2: `shared` buffers are replaceable refs
  - Files: `src/backend/wasm/types.js`
  - Test: `test/unit/wasm/shared.test.js`: `lb := b; p := &lb` with `len(*p)` (`Float32`), `*p = d` (`Int32`), `p.Subarray(1, 3)` (`Uint8`) → `4`, `2`, `2`
  - Done when: the modules validate (`assertValidWasm`)
- [x] Task 3.3: Value trampolines for every user function
  - Files: `src/backend/wasm/index.js`
  - Test: `test/unit/wasm/closures.test.js`: `g := main` inside `main` compiles; `func _h() int { return 7 }; f := _h; println(f())` → `7` on wasm and js
  - Done when: `addFuncTrampolines` filters by internal-function flag only
- [x] Task 3.4: Struct equality across struct types
  - Files: `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit-stmts.js`, `test/fuzz/check-baseline.txt`
  - Test: `test/unit/wasm/structs.test.js`: with `type PS struct{ S []int }` declared first, `a == b`, `b != a`, `switch a { case b: }`, `switch b { case a: }` for `var a P; var b struct{ X int }` → Go's output on wasm and js
  - Done when: the 4 `W1` rows are deleted and `checkfuzz --self-test` passes

### Phase 4: `print`/`println` of every operand
- [x] Task 4.1: One operand classifier; struct and array operands rejected
  - Files: `src/typechecker/print-operand.js`, `src/typechecker/expressions.js`, `.sentrux/rules.toml` (add the file to the `typechecker` layer), `test/unit/compiler/plan-paths.test.js`
  - Test: `test/unit/builtins/core.test.js`: `println(p)` for a struct `P` and `println([2]int{})` → `assertErrorContains(errors, "println")` at the operand; numbers, bools, strings unchanged
  - Done when: `printOperandForm` covers every Go type kind and the checker uses it, `CHANGELOG.md` has a `**Breaking:**` entry (`println` of a struct or array no longer compiles, as in Go: print its fields or use `fmt.Println`), and the `print-operand.js` `EXEMPT` entry is removed
- [x] Task 4.2: JavaScript output per form
  - Files: `src/backend/js/expressions.js`, `src/backend/js/runtime.js`
  - Test: `test/unit/builtins/core.test.js` (js and both): pointer → `/^0x[0-9a-f]+$/`, the same pointer twice → the same id; slice → `[1/1]0x…`; nil slice `[0/0]0x0`; map; func; `complex(1, 2)` → `(1+2i)`; `var e error; println(e)` → `(0x0,0x0)`; `var a any = "x"` → `(0x…,0x…)`; `print` without separators
  - Done when: no operand prints `[object Object]`, `null` or a bare JS value
- [x] Task 4.3: WebAssembly output per form; docs
  - Files: `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/types.js`, `src/backend/wasm/index.js`, `docs/language-support.md`, `docs/go-compatibility.md`
  - Test: `test/unit/wasm/scalars.test.js` and `test/unit/wasm/defer_recover.test.js`: the Task 4.2 rows on wasm produce the same text; `defer func() { println(recover()) }(); panic("boom")` prints an interface shape instead of an invalid module
  - Done when: `_emitBuiltinPrint` never emits an `anyref`/struct operand into a number log import, and the docs describe the printed shapes (ids, not addresses)

### Phase 5: `any` across the WASM boundary — scalars, both directions
- [x] Task 5.1: One crossing-kind table; JS→WASM scalars
  - Files: `src/backend/wasm/boundary.js`
  - Test: `test/unit/wasm/boundary.test.js` (hybrid project): `w.Kind(5)`, `w.Kind(2.5)`, `w.Kind(true)`, `w.Kind(int64(…))`, `w.Kind("x")`, `w.Kind(nil)` → `int float64 bool int64 string nil`; `w.FromI(5)` → `5`
  - Done when: `anyin` boxes every scalar kind through the table
- [x] Task 5.2: WASM→JS scalars
  - Files: `src/backend/wasm/boundary.js`
  - Test: `test/unit/wasm/boundary.test.js`: `w.Out(0)`, `w.Out(1)`, `w.Out(2)` → `7 s 2.5`, `_, ok := a.(int)` → `true`; round trip `w.Echo(x any) any` keeps `int`, `float64`, `bool`, `string`
  - Done when: `anyout` unboxes every scalar kind through the same table

### Phase 6: `any` across the WASM boundary — structs, pointers, slices and maps
- [x] Task 6.1: `wasm`-package structs and pointers cross in `any`
  - Files: `src/backend/wasm/boundary.js`
  - Test: `test/unit/wasm/boundary.test.js`: `w.Kind(w.MkQ())` → `Q`, `w.Kind(&q)` → `*Q`, typed nil `*Q` → `*Q`; `w.FromPtr(sh.P{5})` recovered text `interface {} is sh.P, not *sh.P`
  - Done when: `collectAnyBoxes` covers `wasm` and `both` structs alike
- [x] Task 6.2: Slices and maps (and their nil sentinels) cross in `any`
  - Files: `src/backend/wasm/boundary.js`
  - Test: `test/unit/wasm/boundary.test.js`: `w.Kind([]int{1})` → `[]int`; `var m map[string]int; w.FromM(m)` (`_, ok := a.(map[string]int)`) → `true`; a returned `[]string` in `any` reads back with `len` and elements
  - Done when: the Verified Gaps boundary rows all print Go's output
- [x] Task 6.3: Boundary docs
  - Files: `docs/hybrid-wasm.md`
  - Test: `test/unit/language/parity-matrix.test.js` unaffected; the `string`, `any` row (`docs/hybrid-wasm.md:217`) states the crossing table, including the integer-valued-number rule
  - Done when: the docs match Tasks 5.1–6.2

### Phase 7: Checker and `errors.As` diagnostics
- [x] Task 7.1: `real`/`imag` accept untyped numeric constants
  - Files: `src/typechecker/expressions.js`, `test/fuzz/check-baseline.txt`
  - Test: `test/unit/types/complex.test.js`: `imag(1)` → `0`, `real(1.5)` → `1.5`, `const c = imag(3)` folds, `var f float64 = real(2.5)`; `imag("x")` still rejected
  - Done when: the 9 `builtins:{real,imag}:…` rows are deleted
- [x] Task 7.2: `min`/`max` reject `comparable`
  - Files: `src/typechecker/expressions.js`, `test/fuzz/check-baseline.txt`
  - Test: `test/unit/builtins/minmax-operands.test.js`: `min(a, a)` and `max(a, a)` with `T comparable` → `assertErrorContains(errors, "cannot be ordered")`; `T cmp.Ordered` and `~int | ~string` still compile
  - Done when: the `R12` row is deleted
- [x] Task 7.3: `(*error)(x)` and other predeclared pointer conversions
  - Files: `src/typechecker/expressions.js`, `test/fuzz/check-baseline.txt`
  - Test: `test/unit/types/pointers.test.js`: `(*error)(p)`, `(*error)(nil) == nil` → `true`; controls `(*int)`, `(*any)`; a shadowed `error` local keeps the deref error
  - Done when: the `conv:ptr:error,error` row is deleted and `cannot dereference non-pointer type ?` is unreachable from these forms
- [x] Task 7.4: `errors.As` target checked at the call
  - Files: `src/lower/errors-as.js`
  - Test: `test/unit/stdlib/errors.test.js`: `*P` (no `Error`), `*int`, `*[]error` targets → `assertErrorContains(errors, "errors.As: second argument must be a non-nil pointer")` at the call; `E`, `*E2`, `any`, a named interface and a type-parameter target (`var t T` in a generic function) still compile and run
  - Done when: no target type reaches `internal error in the generated Go`

### Phase 8: JavaScript argument copies through unresolvable callees
- [x] Task 8.1: Unknown callee bodies count as writing
  - Files: `src/backend/js/expressions.js`
  - Test: `test/unit/language/value-semantics.test.js` (`assertOutput`, js and both): forwarder `call(fw, xs[0], xs)` and call-returned method value `mv := do(); mv(xs[0], xs)` → `{1}`; controls (interface, field, slice-element callees and forwarders) unchanged
  - Done when: `_calleeBodiesOf` distinguishes unknown (`null`) from no callee bodies and both slice-element walks treat unknown as "may write"
- [x] Task 8.2: Package-qualified callees
  - Files: `src/backend/js/expressions.js`
  - Test: `test/unit/compiler/packages-cross.test.js`: `mypkg.Fw(xs[0], xs)` with `Fw` writing `xs[0].A` → `{1}`; a cross-package callee that writes nothing gets no `__clone` (generated-text assertion)
  - Done when: package selectors resolve to the imported package's bodies when known and to unknown otherwise; `node test/perf/zero-alloc.js` passes

### Phase 9: Docs bound to fixtures
- [x] Task 9.1: Fixture annotations for "What's not implemented"
  - Files: `test/unit/language/parity-matrix.test.js`, `docs/go-compatibility.md`
  - Test: `parity-matrix.test.js` runs the `go-compatibility.md` table: `goto`, goroutines, `reflect`/`unsafe`, `time.Sleep` in `wasm` rows as `diagnostic:` fixtures; an unannotated row fails the file
  - Done when: the interface-method-value row (`:29`) is deleted (its behaviour is covered by `test/unit/wasm/interfaces.test.js`) and every remaining row is annotated
- [x] Task 9.2: Remove the stale `simd` limitation
  - Files: `docs/hybrid-wasm.md`, `test/unit/wasm/simd.test.js`
  - Test: `test/unit/wasm/simd.test.js`: `any(v) == any(v)`, `v == a` (`var a any = v`), `p := &v; p.Add(v); p.Sum()` → `true`, `true`, `4` on js and wasm
  - Done when: the `simd` *Value semantics* bullet (`docs/hybrid-wasm.md:319`) no longer lists these forms as producing invalid modules

### Phase 10: JSON decoded into `any` prints on every target
Scheduled from the `WASM fmt` follow-up (quality-speed-size review, `9d35eb9c`), re-probed and widened 2026-12-18.
- [x] Task 10.1: Describe the decoder's containers to `fmt`
  - Files: `src/lower/fmt-formatters.js`, `src/lower/json-codecs.js`
  - Test: `test/unit/wasm/fmt-any.test.js` (`assertOutput`, both and wasm): `json.Unmarshal` into `any` of `[1,true,null]`, `[1,true]`, `{"k":[1,null]}`; into `map[string]any` (`{"k":[1,2]}`), `[]any` (`[{"k":1}]`) and a struct field `V any`; `fmt.Sprintf("%T %v", b, b)` → `[]interface {} [1]`; decoding in package `a` and printing the returned `any` in `main`; a program with no `any` decode emits no extra lookup case (generated-text assertion)
  - Done when: every `<nil>`/empty row of the `json-any-undescribed` gaps prints Go's output on wasm and js
- [x] Task 10.2: `json.Number` in decoded values; docs and ledger
  - Files: `src/lower/fmt-formatters.js`, `docs/go-compatibility.md`
  - Test: `test/unit/builtins/json.test.js` (both and wasm): `UseNumber` decode of `[1.5]` and `{"n":2}` into `any` → `[1.5]`, `map[n:2]`; `%T` of the element → `json.Number`
  - Done when: no row prints `[object Object]`, the `fmt` of a value in an `any` row (`docs/go-compatibility.md:336`) says values `encoding/json` decodes into `any` print as in Go
