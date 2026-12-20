# Follow-ups 2026-12-11 — Design Plan

**Version:** v2.3.0  
**Status:** Completed (2026-12-15)  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-11 (`/bs-plan follow-ups`, user kept only the entries confirmed not droppable; 30 of 46 entries scheduled, 16 dropped). Successor to [06-js-codegen-semantics-plan.md](../v2.2.0/06-js-codegen-semantics-plan.md) (Completed 2026-12-11). Runs after the 2.2.0 release.  
**Release note:** More valid Go compiles and runs correctly across both JavaScript and WebAssembly, including embedded and by-value structs, generic struct literals, typed-array wrapping, argument aliasing, templ handlers, and cross-package `encoding/json` decoding into `any`. The type checker now also rejects the same duplicate declarations Go rejects and accepts valid type-parameter and `.d.ts` uses that were previously misdiagnosed.

---

## Goal

Close the open follow-up ledger after the v2.2.0 cycle: re-probe every entry, keep the ones that still reproduce as real product defects, and fix them grouped by root cause. Each root is a decision the frontend or a backend makes by spelling, a local pattern, or a missing check instead of by the checker's binding or Go's semantics.

**Done means:**
- Every gap row below prints Go's output on `js` and `both` (and `wasm` where listed) via `assertOutput`/`runProgram` in the test files named per task, or yields the specified diagnostic via `assertErrorContains`.
- Negative cases use `assertErrorContains(errors, "<substring>")`, never `assert(errors.length > 0)`.
- `docs/go-compatibility.md` records the `encoding/json` cross-package `any` support (Phase 12) and any behaviour that moves to a documented boundary.
- `npm test`, `npm run check`, `npm run test:e2e` pass; `node test/perf/zero-alloc.js` and `node test/perf/bundle-size.js` stay within ceilings.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `checker-dup-names`: a name repeated within one short var declaration, range header, func-type or interface-method parameter list, type-parameter list, or package block is not checked (shadowing in a new scope stays valid) | A1 (6 forms) | |
| **In scope: core** | Root `checker-tp-core-ops`: operations a type parameter's core type allows (`switch` against `nil` for a nilable map/slice/func, indexing or slicing a `*[N]T`) are rejected because the check tests the parameter, not the core type | A27, A38 | |
| **In scope: core** | Root `checker-field-value`: `_isTransparentPointerField`, `_typeParamOperand`, and `_fieldTypeBadAccess` in `src/typechecker/resolve.js` treat a struct field or method named `value` accessed through a pointer as a pointer-box read | A42 | |
| **In scope: core** | Root `checker-dts-binding`: `.d.ts` `types.get(name) === type` binds a name to its type even when a value of the same name exists | A4 | |
| **In scope: core** | Root `wasm-boundary-any`: a `both` struct type key is not registered when converted through `any`, so `interface conversion` fails | A8 | |
| **In scope: core** | Root `wasm-boundary-null`: the null-parameter zero builder fills aggregate arrays with `array.new_default` instead of per-element nulls | A11 (2 forms) | |
| **In scope: core** | Root `wasm-embed-value`: copying a `both` struct that embeds another struct by value (parameter, map value, outer `wasm` struct) emits a local of the embedded type where the outer type is expected | A7 (by-value param reproduces; map-value and Deep forms are controls) | |
| **In scope: core** | Root `wasm-embed-path`: `_resolveFieldPath` resolves an embedded field down a deeper path instead of the shallowest, has no depth bound, and mistypes stores through an embedded pointer | A45 (3 forms) | |
| **In scope: core** | Root `held-elem-address`: `append`/`copy` move elements without writing through addresses held by earlier elements | A30 (`js`+`wasm`), A37 (`wasm`) | |
| **In scope: core** | Root `wasm-nil-ptr-init`: a package-level nil struct pointer is not `== nil` | A36 | |
| **In scope: core** | Root `wasm-facade-constructor`: a field named `constructor` emits a class accessor, which JS rejects (`Class constructor may not be an accessor`) | A46 | |
| **In scope: core** | Root `wasm-monomorph-name`: monomorphised generic field/method names disagree between definition and call site | A34 (2 forms) | |
| **In scope: core** | Root `wasm-generic-new`: a field of `new(Gen[T])` is checked as if accessed from another package (`cannot refer to unexported field`) | A5 | |
| **In scope: core** | Root `wasm-funclit-defer`: `normalizeDefers` in `src/lower/functions.js` only visits declarations with `.body` and skips package-level `VarDecl` initializers, leaving a `defer` inside a package-level function literal unnormalized and unlifted (`liftedFn` undefined when `emitFuncLit` reads `_globalFuncIndex`) | A13 | |
| **In scope: core** | Root `js-tp-elem-rep`: typed-array element-kind and wrap decisions miss defined-int, `[N]T`, literal, and map-element paths | A21, A22, A25, A28 (map form) | |
| **In scope: core** | Root `js-json-generic-slice`: `json.Marshal` of a slice made by `make([]E, n)` inside a generic function with a constrained type parameter marshals to an empty string | A24 | |
| **In scope: core** | Root `js-append-growth`: `__append` growth reuses old element objects instead of copying | A20 | |
| **In scope: core** | Root `js-arg-copy`: aggregate argument copy decisions miss closure-write and field-write callees | A35, A40 | |
| **In scope: core** | Root `js-class-binding`: a local named like an imported struct type shadows the class binding | A16 | |
| **In scope: core** | Root `js-tp-struct-lit`: a struct literal of a type-parameter type builds a plain object or `new T()` instead of the instantiation's struct class | A26 (2 forms) | |
| **In scope: core** | Root `js-tp-field-addr`: dereferencing `&g.V` of a struct-typed type-parameter field returns the accessor object | A32 | |
| **In scope: core** | Root `js-fmt-proto`: `isMethodOnly` treats `Object.prototype` members as methods | A17 | |
| **In scope: core** | Root `js-templ-box`: a templ parameter or `for` variable whose address is taken in a handler is not boxed | A19 | |
| **In scope: core** | Root `json-cross-pkg-any`: a package's dynamic `any` decoder only knows its own types, so `json.Unmarshal` inside another package's `func(b []byte, v any)` cannot reach the caller's type | A2 | |
| **Excluded: documented boundary** | Evaluation-order exotic stores: tuple store with a nil array pointer, `for key, m[key] = range` reading the index late, tuple store reassigning a nil pointer, closure-written aggregate argument and range-assignment order | follow-ups entries 31, 39, 41, 43 | `docs/go-compatibility.md` "Semantic differences → Evaluation order": do not depend on the order of a variable read against a call. These are exotic variants of that documented difference, not separate bugs. |
| **Excluded: unreachable** | WASM encoder IR hardening: prototype keys in lookup tables, module-level `?? 0` defaults, block type index 0 | follow-ups entries 9, 10, 12 | Only reachable by hand-written IR; the real emitters never produce these operands. Zero product value. |
| **Excluded: test-only** | `compileWasm` helper drops `options.filename`; `_attachNonGenericMethod` under `freezePackageCache(true)` | follow-ups entries 3, 14 | Test-infrastructure only; no product code path. |
| **Excluded: non-reproducing / ambiguous** | Pointer conversion between structs with different hidden fields; generic reads skip the rename; call operands in nil-pointer stores; method value through an embedded pointer is not a copy | follow-ups entries 6, 15, 29, 44 | 6/15/29 no longer reproduce on `main` `50e34336`; 44's repro compresses beyond faithful reconstruction (rebuild prints `9/3` on both targets, matching neither logged got nor want). |
| **Excluded: borderline (dropped by user decision)** | `%T` of a type-parameter scalar; address of a field through a nil call result; empty variadic call non-nil through another variable | follow-ups entries 23, 33, 18 | Not confirmed non-droppable in the re-probe (user decision 2026-12-11); entry 18 additionally needs a representation design choice before it can be fixed. |
| **Excluded: runtime / platform** | `chan`, goroutine-related semantics | — | No-runtime principle (roadmap) |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `50e34336` (2026-12-11) against the in-tree compiler. Batch harnesses under `.probes/` (`fu-run1`–`fu-run6`, `fu-multi`, `fu-special`; throwaway, git-excluded) drive `runProgram`/`compileDir` on `js`/`both`/`wasm`. Observed outputs are recorded inline; the repro snippets and got/want are the durable evidence. F/A-IDs are `plans/follow-ups.md` line entries at this commit. Controls are passing sibling paths through the same mechanism.

**Repro source.** Each row's repro and got/want are the ledger entry text from `git show 50e34336:plans/follow-ups.md` (the ledger is cleared by this scheduling pass, so that commit is the durable copy). Concrete probe outputs from the 2026-12-11 re-probe are kept where they were recorded.

### Root `checker-dup-names`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| short-var dup (A1a) | `func main() { x, x := 1, 2; _ = x }` → accepted, want `x redeclared in this block` | ledger A1; probe: compiles |
| range-header dup (A1b) | `for i, i := range []int{1} {}` → accepted, and the generated JS throws `Identifier 'i' has already been declared` at module load, want `i redeclared in this block`. Control: `x := 1; for x := range xs {}` is valid shadowing and must stay accepted | ledger A1; review probe 2026-12-12: accepted, JS SyntaxError |
| func-type param dup (A1c) | `var f func(x int, x int)` → accepted, want `x redeclared in this block` | ledger A1; probe: compiles |
| interface-method param dup (A1d) | `type I interface { m(x int, x int) }` → accepted, want `x redeclared in this block` | ledger A1; probe: compiles |
| type-param dup (A1e) | `func f[P, P any]() {}` alone is accepted; instantiating it (`f[int]()`) → `Duplicate parameter name not allowed in this context` (parser-level message), want `P redeclared in this block` from the checker. Sibling: `type G[P, P any] struct{ v P }` → accepted, want `P redeclared in this block` | ledger A1; review probe 2026-12-12 & 2026-12-13: both func and type decls accepted |
| package-level dup (A1f) | `var T = 1; type T int` → accepted, want `T redeclared in this block`. Siblings: `func F() {}; var F = 1` and `const T = 1; type T int` → both accepted, want `redeclared in this block`. Controls: `func f(x int, x int)`, `func f() (x int, x int)`, `func (x S) m(x int)`, `func f(x int) (x int)` already report `x redeclared in this block`; `var f func(_ int, _ int)` stays accepted | ledger A1; review probe 2026-12-13: all three package-level collisions accepted; controls verified |

### Root `checker-tp-core-ops`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| switch on tp nilable vs nil (A27) | `func f[M ~map[string]int](m M) { switch m { case nil: } }` → `M is not comparable`, want it to compile (a map is not comparable, but may be compared with `nil`, as `m == nil` already does). Siblings: `func f[S ~[]int](s S) { switch s { case nil: } }` → `S is not comparable`; `func f[F ~func()](fn F) { switch fn { case nil: } }` → `F is not comparable`. Control: `m == nil` compiles | ledger A27; review probe 2026-12-13: map, slice, and func type-parameter switches against `nil` all rejected |
| index/slice tp ptr-array (A38) | `func f[P ~*[2]S](p P) { p[0] = S{1} }` → `Cannot index type P`, want it to compile (core type `*[2]S` is indexable). Sibling: `func f[P ~*[2]int](p P) []int { return p[:] }` → `Cannot slice type P`, want it to compile | ledger A38; review probe 2026-12-13: `Cannot index type P` and `Cannot slice type P` |

### Root `checker-field-value`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| field or method named `value` through a pointer (A42) | `type attr struct{ name, value string }; func show(s string) {}; func (a *attr) M() { show(a.value) }` → `cannot use a.value (value of type attr) as string value in argument to show`, want it to compile. Sibling: `func (a *attr) value() string; a.value()` → `Cannot call non-function type attr`. Root: `_isTransparentPointerField` (`field !== "value"`), `_typeParamOperand`, and `_fieldTypeBadAccess` in `src/typechecker/resolve.js` treat `p.value` as a pointer-box read | ledger A42; review probe 2026-12-13: both field and method forms fail |

### Root `checker-dts-binding`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| `.d.ts` type+value (A4) | `compileDts("type N = string; declare const N: string;", "...func main(){ println(N) }")` → `N (type) is not an expression`, want it to compile (the value binds); `types.get(name) === type` in `src/typechecker/index.js` wins when both resolve to the same shared basic type object | ledger A4; probe: `N (type) is not an expression` |

### Root `wasm-boundary-any`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| `any`→concrete (A8) | `sh` (`both`) `type P struct{X int}`; `w` (`wasm`) `func FromAny(a any) int { return a.(sh.P).X }`; `w.FromAny(sh.P{3})` → `interface conversion: interface {} is interface {}, not sh.P`, want `3` (no embedding involved) | ledger A8; probe: that error |

### Root `wasm-boundary-null`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| null param, struct-array field (A11a) | `type P struct{X int}; type Box struct{ ps [2]P }; func F(b Box) int { b.ps[1].X = 4; return b.ps[1].X }`, `mod.F(null)` → `nil pointer dereference`, want `4` | ledger A11; probe: nil-pointer dereference |
| null param, nested array field (A11b) | `[2][3]int` field with `g[1][2] = 7`, `mod.F(null)` → `nil pointer dereference`, want `7` | ledger A11; probe: nil-pointer dereference |
| control (A11c) | the ledger's control `mod.F({})` → `type incompatibility when transforming from/to JS` (the logged control does not hold; recorded as a boundary gap, not a pass) | probe: that error |

### Root `wasm-embed-value`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| by-value param (A7a) | `sh` (`both`): `type P struct{X int}; type Pair struct{P; B string}`; `w` (`wasm`): `func F(p sh.Pair) sh.Pair { p.X++; return p }`; `w.F(sh.Pair{sh.P{1}, "a"})` → `internal compiler error: the generated WebAssembly is invalid … local.tee[0] expected type (ref null 0), found … (ref null 1)`, want `2` | ledger A7; probe: that ICE |
| map-value copy and outer `wasm` struct (A7b) | `p := m["k"]; p.X++` on a map value of type `sh.Pair`, and `type Deep struct{ sh.Pair; Z int }; func Mk() Deep` — no longer reproduce on `main`: both compile and print the correct values in both the wasm-package and wasm-main shapes | ledger A7; review probe 2026-12-12: `ok` and `2 2`. Keep as Task 4.1 controls; the ICE reproduces only through the by-value parameter form |
| control (A7c) | passing by pointer → prints `1 2` (passes) | probe: `1 2` |

### Root `wasm-embed-path`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| shallowest embed path (A45a) | `type Deep struct{ Mid; *Base2 }` where `Mid` embeds `Inner{F}` and `Base2` has `F`: `d.F` reads `Mid.Inner.F` → got `{7}`, want `{1}` (`_resolveFieldPath` in `src/backend/wasm/emit.js` picks a deeper path) | ledger A45; probe: wrong field selected |
| cyclic embed (A45b) | `type A struct{*B}; type B struct{*A; *C}` with a field resolved through the cycle (`a.X`) → `Maximum call stack size exceeded`, want it to compile (no depth bound in `_resolveFieldPath`; the overflow only fires when a field path is resolved, not on the declaration alone) | ledger A45; review probe 2026-12-12: overflow with field access, clean without it |
| embedded-pointer store (A45c) | `type C struct{ N int }; type E struct{ *C }`: `ce.N++` followed by `ce.C = &C{N: 3}` through an embedded pointer → `internal compiler error … local.set[0] expected type (ref null 17), found local.get of type (ref null 18)`, want it to compile and store | ledger A45; review probe 2026-12-13: that ICE on `wasm`, compiles on `js` |

### Root `held-elem-address`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| append held address (A30) | `a := []S{{1},{2},{3}}; p := &a[1]; a = append(a[:1], a[2:]...); fmt.Println(*p)` → prints `{2}` on all targets, want `{3}`. Element addresses of `[]int` are rejected by the wasm checker and `js` already prints `{3}` for them, so the repro needs struct elements | ledger A30; review probe 2026-12-12: `{2}` on `js`, `both` and `wasm` with `[]S` |
| copy held address (A37) | `d := []S{{1},{2}}; dp := &d[0]; copy(d, xs); fmt.Println(*dp)` → wasm got `{1}`, want `{4}` (`copy` replaces destination elements). `js` already prints `{4}` | ledger A37 (logged `{0}` for a different initial value); review probe 2026-12-12: wasm `{1}`, js `{4}` |

### Root `wasm-nil-ptr-init`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| package-level nil ptr (A36) | `var np *N; func main() { fmt.Println(np == nil) }` → wasm got `false`, want `true`, so a store through it does not panic. Sibling: `type P *N; var np P; fmt.Println(np == nil)` → wasm got `false`, want `true`. Control: `var ap *[2]int; fmt.Println(ap == nil)` → `true`. Root: `src/backend/wasm/globals.js:279` checks `rawType?.kind !== "pointer"` instead of `!_isPointerGoType(rawType, mod)`, missing AST `PointerType` and defined pointer types | ledger A36; review probe 2026-12-13: `false` for `*N` and `type P *N`, `true` for `*[2]int` |

### Root `wasm-facade-constructor`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| field `constructor` (A46) | `type C struct{ constructor int }; func main() { c := C{constructor: 4}; fmt.Println(c.constructor) }` on `wasm` → `Class constructor may not be an accessor`, want `4` (`js`/`both` fine) | ledger A46 |

### Root `wasm-monomorph-name`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| monomorph name mismatch (A34) | `setV(g, G[[2]int]{…})` with `g := &G[G[[2]int]]{}` → `internal compiler error: … cannot use g (variable of type *G$G$arr_2_int) as *G$G$arr__2__int value in argument to setV$G$arr_2_int`, want it to compile and run | ledger A34; probe: that ICE |

### Root `wasm-generic-new`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| `new` of generic (A5) | `type Gen[T any] struct{ v T }; d := new(Gen[string]); fmt.Printf("%q\n", d.v)` on `wasm` → `internal compiler error: Type error … d.v undefined (cannot refer to unexported field v)` from `monoChecker.checkAll(progs)` in `src/backend/wasm/monomorph.js`, want `""` (`js`/`both` print it) | ledger A5; review probe 2026-12-13: ICE from `monoChecker` |

### Root `wasm-funclit-defer`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| defer in package-level func lit (A13) | `//gofront:target wasm` package with `var f = func() int { defer g(); return 1 }` → `internal compiler error: Cannot read properties of undefined (reading '_globalFuncIndex')` (`normalizeDefers` in `src/lower/functions.js:93` only visits decls with `.body` and skips `VarDecl` initializers, so the `defer` is never wrapped/lifted and `emitFuncLit` sees `liftedFn === undefined`), want a compiled package (`js`/`both` work) | ledger A13; review probe 2026-12-13: confirmed root in `src/lower/functions.js:93` |

### Root `js-tp-elem-rep`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| defined-int element (A21) | `type MyI int32; var d []MyI; d = append(d, 2147483647); d[0]++; fmt.Println(d)` → js got `[2147483648]`, want `[-2147483648]` (`typedArrayConstructorForElem` ignores defined types) | ledger A21; probe: no wrap |
| `[N]E` zero in generic code (A22) | `func zarr[E any]() [2]E { var x [2]E; return x }; y := zarr[int16](); y[0]--; y[0] -= 32767; y[0]--` → js got `[-32769 0]`, want `[32767 0]` (`make([][2]E, n)` likewise) | ledger A22; probe: wrong zero |
| array literals (A25) | `type A3 [3]uint8; func (a A3) M() {}; a := A3{255}; a[0]++` → js got `[256 0 0]`, want `[0 0 0]`; `aa := [][2]uint8{{255, 0}}; aa[0][0]++` → got `[[256 0]]`, want `[[0 0]]`; `func fromArr[E any](a E) []E { x := [1]E{a}; return x[:] }; fromArr[uint8](255)` then `[0]++` → got `[256]`, want `[0]` | ledger A25; probe: wrong elements |
| map-element wrap (A28, map form) | `mm[0]["k"]++` on a type-parameter `E ~uint8` at 255 → js got `256`, want `0` (the pointer `*p[0]++` and anonymous-struct `st[0].X++` forms were fixed by js-codegen-semantics; the map form still misses) | ledger A28; probe: `256` |
| control | plain `[]int32` append+increment → `[-2147483648]`; plain `[]uint8{255}[0]++` → `[0]`; scalar `uint8 255++` → `256` (matches docs) | probe: controls |

### Root `js-json-generic-slice`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| generic slice marshal (A24) | `func ops[E ~int8\|~int16](n int) { u := make([]E, 3); b, _ := json.Marshal(u); fmt.Println(string(b)) }; ops[int16](4)` → js/both got an empty string, want `[0,0,0]`. Control: passing the slice as an argument works | ledger A24 |

### Root `js-append-growth`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| append growth share (A20) | `s := []St{{1},{2}}; u := append(s[:1:1], St{5}); s[0].A = 7; fmt.Println(u)` → js/both got `[{7} {5}]`, want `[{1} {5}]`; `slices.Insert` when it grows likewise | ledger A20; probe: `[{7} {5}]` |

### Root `js-arg-copy`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| array param closure alias (A35) | `arr := [2]S{{1},{2}}; f := func(a [2]S) { arr[0] = S{9}; fmt.Println(a[0]) }; f(arr)` → js/both got `{9}`, want `{1}` | ledger A35; probe: alias leak |
| slice-elem field write (A40) | `func fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }; fw(xs[0], xs)` → js/both got `{9}`, want `{1}`; same family: `x := S{1}; f := keep(x); x.A = 9; f()` → got `{9}`, want `{1}` | ledger A40; probe: field write leaks |

### Root `js-class-binding`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| local named like import (A16) | `a.go`: `type T struct{ V int }; var X = 1`; main `T := 3; var v a.T; v.V = 2; fmt.Println(T, v.V, a.X)` → js got `T is not a constructor`, want `3 2 1` (`_collectClassBindings` only collects the current package's class names) | ledger A16; probe: `T is not a constructor` |

### Root `js-tp-struct-lit`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| keyed struct lit of tp (A26a) | `type P struct{A int}; func (p P) Get() int { return p.A * 10 }; func st[T ~struct{A int}](a int) T { return T{A: a} }; fmt.Println(st[P](4).Get())` → js/both got `Get is not a function`, want `40` | ledger A26 |
| positional struct lit of tp (A26b) | positional `T{a}` → `T is not defined`, want `40` (`_genFallbackCompositeLit`/`_genPositionalStructLit` build a plain object or `new T()`) | ledger A26 |

### Root `js-tp-field-addr`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| `&g.V` (A32) | `type G[E any] struct{ V E }; func rd[E any](v E) E { g := G[E]{V: v}; p := &g.V; return *p }` with `rd(S{13})` → js got `{-9223372036854775808}`, want `{13}` (the dereference returns the accessor object) | ledger A32 |

### Root `js-fmt-proto`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| proto-named method in an interface (A17) | `type E struct{A int}; func (E) toString() string { return "c" }; type I interface{ toString() string }; var i I = E{}; fmt.Println(i)` → js got `<nil>`, want `{0}` (`isMethodOnly` tests `m in { Error: 1, String: 1 }`, true for inherited `toString`/`valueOf`/`constructor`) | ledger A17 |

### Root `js-templ-box`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| templ address-taken param (A19) | `templ Hello(x int)` with `onclick={func() { p := &x; *p++ }}` → got `let p = x; p.value++`, want `x` boxed as `{ value }` (`genTemplDecl` never scans for address-taken variables; templ `for` variables likewise) | ledger A19 |

### Root `json-cross-pkg-any`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| decode through another package's `any` parameter (A2) | `pkg.Decode(b []byte, v any)` calls `json.Unmarshal(b, v)`; `type P struct{ X int }` in `main`; `` pkg.Decode([]byte(`{"X":3}`), &p) `` → got `json: Unmarshal(nil)`, want `<nil> 3`. A package's dynamic decoder (`genDecAny`) only knows its own types, and `registerOnly` packages have no decoder registration like `RegisterEncoder` | ledger A2; probe: `json: Unmarshal(nil) 0` |

### Non-reproducing / ambiguous (dropped, recorded for the audit trail)
| Area | Finding | Evidence |
|---|---|---|
| A6, A15, A29 | no longer reproduce on `main` `50e34336` | probe: correct output |
| A44 | repro compresses beyond faithful reconstruction; rebuild prints `9/3` on both targets, matching neither logged got nor want | probe: `9/3` |

A33 is not in this table: it is dropped by user decision with A18 and A23 (Boundary Matrix, "borderline" row).

---

## Approach

### 1. Architecture & Design Decisions
Each root names one decision site. The fix replaces the spelling/local-pattern decision with the checker's binding or Go's store semantics, once, and both backends route to the shared rule where the mechanism is shared (`held-elem-address`, `js-tp-elem-rep`). Checker roots live in `src/typechecker/`; WASM roots in `src/backend/wasm/` (plus `src/lower/functions.js` for package-level `VarDecl` defer normalization); JS roots in `src/backend/js/` and `src/lower/`; the JSON root in `src/lower/json-codecs.js`, `src/lower/reachability.js`, and `stdlib/internal/jsonrt/dec.go`. No new runtime dependencies; no change to `src/index.js`.

### 2. Invariants & Safety Bounds
- Strict numeric wrapping and WASM boundary rules for `both`/`wasm` packages are preserved; fixes must not loosen them.
- Zero-alloc and bundle-size ceilings hold; typed-array and boxing changes must not add per-call allocations.
- Negative diagnostics use `assertErrorContains`; existing passing controls stay passing.

### 3. Edge Cases & Error Handling
- Where the entry's logged control does not hold (A11c), the control is recorded as a boundary gap rather than a pass, and the fix targets the real behaviour.
- Excluded rows stay excluded; their repros are not implemented.

---

## Implementation Tasks

[Phased sequential tasks; check them off (`- [x]`) as they land. Scheduled from review follow-ups on 2026-12-11; later phases append with the next number, existing phases are never renumbered.]

### Phase 1: Checker duplicate declarations (`checker-dup-names`)
- [x] Task 1.1: Reject duplicate short variables, range headers, function parameters, and interface methods.
  - Files: `src/typechecker/statements.js`, `src/typechecker/index.js`
  - Test: `test/unit/types/checks.test.js` (failing first)
  - Done when: `x, x := 1, 2`, `for i, i := range []int{1} {}`, `var f func(x int, x int)` and `type I interface { m(x int, x int) }` each yield `redeclared in this block` via `assertErrorContains`; control `x := 1; for x := range xs {}` (shadowing in a new scope) still compiles.
- [x] Task 1.2: Reject duplicate type parameters (funcs and types) and package-level `var`/`const`/`func`/`type` name collisions.
  - Files: `src/typechecker/index.js`, `src/typechecker/types.js`
  - Test: `test/unit/types/generics.test.js` (failing first)
  - Done when: `func f[P, P any]() {}`, `type G[P, P any] struct{ v P }`, and package-level `var T = 1; type T int`, `func F() {}; var F = 1`, and `const T = 1; type T int` each yield `redeclared in this block`.

### Phase 2: Checker type-parameter & name resolution (`checker-tp-core-ops`, `checker-field-value`, `checker-dts-binding`)
- [x] Task 2.1: Allow `switch` with `case nil` on a type parameter whose core type is a nilable non-comparable type (map, slice, or func).
  - Files: `src/typechecker/assignability.js`, `src/typechecker/operators.js`
  - Test: `test/unit/types/switch-cases.test.js` (failing first)
  - Done when: `func f[M ~map[string]int](m M) { switch m { case nil: } }`, `func f[S ~[]int](s S) { switch s { case nil: } }`, and `func f[F ~func()](fn F) { switch fn { case nil: } }` type-check; a non-nil `case` value on those types is still rejected as not comparable.
- [x] Task 2.2: Allow indexing and slicing a type parameter whose core type is a pointer to array.
  - Files: `src/typechecker/operators.js`, `src/typechecker/types.js`
  - Test: `test/unit/types/generics.test.js` (failing first)
  - Done when: `func f[P ~*[2]S](p P) { p[0] = S{1} }` and `func f[P ~*[2]int](p P) []int { return p[:] }` type-check and operate on the pointee.
- [x] Task 2.3: Stop treating a struct field or method named `value` accessed through a pointer as a pointer-box read.
  - Files: `src/typechecker/resolve.js`
  - Test: `test/unit/language/structs.test.js` (failing first)
  - Done when: `type attr struct{ name, value string }; func (a *attr) M() { show(a.value) }` type-checks with `a.value` as `string`, and `func (a *attr) value() string; a.value()` type-checks and runs.
- [x] Task 2.4: Bind a `.d.ts` name to its value when a value of the same name exists.
  - Files: `src/typechecker/index.js`
  - Test: `test/unit/types/dts-optional.test.js` (failing first)
  - Done when: a `.d.ts` name used as both type and value resolves the value, not `N (type) is not an expression`.

### Phase 3: WASM boundary values (`wasm-boundary-any`, `wasm-boundary-null`)
- [x] Task 3.1: Register the `both` struct type key when converted through `any`.
  - Files: `src/backend/wasm/boundary.js`
  - Test: `test/unit/wasm/boundary.test.js` (failing first)
  - Done when: `w.FromAny(sh.P{3})` with `func FromAny(a any) int { return a.(sh.P).X }` prints `3`.
- [x] Task 3.2: Fill aggregate null parameters with per-element nulls, not `array.new_default`.
  - Files: `src/backend/wasm/boundary.js`, `src/backend/wasm/emit-builtins.js`
  - Test: `test/unit/wasm/boundary.test.js` (failing first)
  - Done when: `mod.F(null)` prints `4` for the `[2]P` field form and `7` for the `[2][3]int` form; the A11c `mod.F({})` control is recorded with its actual result.

### Phase 4: WASM embedded & by-value structs (`wasm-embed-value`, `wasm-embed-path`)
- [x] Task 4.1: Copy `both` structs that embed a struct by value with the outer type.
  - Files: `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit.js`
  - Test: `test/unit/wasm/structs.test.js` (failing first)
  - Done when: `w.F(sh.Pair{sh.P{1}, "a"})` prints `2` (the `local.tee` ICE is gone), and the map-value form `p := m["k"]; p.X++` and `type Deep struct{ sh.Pair; Z int }; func Mk() Deep` still print their correct values — they no longer ICE on `main`, so they are controls, not failing tests.
- [x] Task 4.2: Resolve an embedded field down the shallowest path, with a depth bound, and type stores through an embedded pointer.
  - Files: `src/backend/wasm/emit.js`, `src/backend/wasm/emit-stmts.js`
  - Test: `test/unit/types/embedding.test.js` (failing first)
  - Done when: the A45a `d.F` repro prints `{1}`; the A45b cyclic embed with a field resolved through the cycle (e.g. `a.X`) compiles without `Maximum call stack size exceeded`; the A45c `ce.N++` then `ce.C = &C{N: 3}` store compiles and runs. If A45c turns out to have a separate root, split it into its own task.

### Phase 5: Held element addresses (`held-elem-address`)
- [x] Task 5.1: Make `append` write elements in place on `js` so held addresses stay valid (`copy` on `js` already prints the correct value).
  - Files: `src/backend/js/runtime.js`, `src/backend/js/expressions.js`
  - Test: `test/unit/language/slices.test.js` (failing first)
  - Done when: `a := []S{{1},{2},{3}}; p := &a[1]; a = append(a[:1], a[2:]...); fmt.Println(*p)` prints `{3}` on `js` (struct elements: `[]int` element addresses are rejected by the wasm checker and `js` already prints `{3}` for them).
- [x] Task 5.2: Make `append`/`copy` write through held element addresses on `wasm`.
  - Files: `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/emit-exprs.js`
  - Test: `test/unit/wasm/pointers.test.js` (failing first)
  - Done when: the A30 `append` repro with struct elements prints `{3 …}` and `d := []S{{1},{2}}; dp := &d[0]; copy(d, xs); fmt.Println(*dp)` prints `{4}` on `wasm` (both currently print the stale element).

### Phase 6: WASM nil init & class facade (`wasm-nil-ptr-init`, `wasm-facade-constructor`)
- [x] Task 6.1: Make a package-level nil struct pointer (including defined pointer types) compare `== nil`.
  - Files: `src/backend/wasm/globals.js`
  - Test: `test/unit/wasm/pointers.test.js` (failing first)
  - Done when: `var np *N; func main() { fmt.Println(np == nil) }` and `type P *N; var np P; func main() { fmt.Println(np == nil) }` print `true` on `wasm`, a store through `np` panics with a nil-pointer dereference, and control `var ap *[2]int` stays `true`.
- [x] Task 6.2: Emit a struct field named `constructor` without a class accessor collision.
  - Files: `src/backend/wasm/boundary.js`
  - Test: `test/unit/wasm/structs.test.js` (failing first)
  - Done when: `c := C{constructor: 4}; fmt.Println(c.constructor)` prints `4` on `wasm` without `Class constructor may not be an accessor`.

### Phase 7: WASM generics, monomorphisation & emitter state (`wasm-monomorph-name`, `wasm-generic-new`, `wasm-funclit-defer`)
- [x] Task 7.1: Make monomorphised generic field/method names agree between definition and call site.
  - Files: `src/backend/wasm/monomorph.js`, `src/backend/wasm/emit-exprs.js`
  - Test: `test/unit/wasm/generics.test.js` (failing first)
  - Done when: the A34 repro compiles and prints Go's output. Faithful reconstruction (the ledger entry compresses it): `type G[T any] struct{ V T }; func setV[T any](g *G[T], v T) { g.V = v }; g := &G[G[[2]int]]{}; setV(g, G[[2]int]{V: [2]int{1,2}})` — currently ICEs with `cannot use g (variable of type *G$G$arr_2_int) as *G$G$arr__2__int value in argument to setV$G$arr_2_int`.
- [x] Task 7.2: Let same-package code read the fields of `new(Gen[T])` on `wasm`.
  - Files: `src/backend/wasm/monomorph.js`
  - Test: `test/unit/wasm/generics.test.js` (failing first)
  - Done when: `d := new(Gen[string]); fmt.Printf("%q\n", d.v)` prints `""` on `wasm`.
- [x] Task 7.3: Normalize and lift `defer` statements inside package-level `VarDecl` function literals.
  - Files: `src/lower/functions.js`, `src/backend/wasm/index.js`
  - Test: `test/unit/wasm/defer_recover.test.js` (failing first)
  - Done when: the A13 repro (`var f = func() int { defer g(); return 1 }`) compiles and runs without the `_globalFuncIndex` ICE.

### Phase 8: JS typed-array element representation (`js-tp-elem-rep`, `js-json-generic-slice`, `js-append-growth`)
- [x] Task 8.1: Choose typed-array element kinds and wraps for defined-int, `[N]E`, literal, and map-element paths (A28's pointer and anonymous-struct forms were fixed by js-codegen-semantics; this covers the remaining map-element decision in the same site).
  - Files: `src/typechecker/types.js`, `src/backend/js/expressions.js`, `src/backend/js/type-info.js`
  - Test: `test/unit/types/typedarrays.test.js` (failing first)
  - Done when: A21, A22, A25 and the A28 map form (`mm[0]["k"]++` through a type-parameter `E ~uint8` at 255 wraps to `0`) wrap and zero-initialise as Go; controls stay passing.
- [x] Task 8.2: Marshal a slice made by `make([]E, n)` in a generic function with a constrained type parameter.
  - Files: `src/lower/json-codecs.js`, `src/backend/js/expressions.js`
  - Test: `test/unit/builtins/json.test.js` (failing first)
  - Done when: `ops[int16](4)` (`u := make([]E, 3); b, _ := json.Marshal(u)`) prints `[0,0,0]` on `js`/`both`, not an empty string; the pass-as-argument control still prints `[0,0,0]`.
- [x] Task 8.3: Copy elements when `__append` grows a slice of structs or arrays.
  - Files: `src/backend/js/expressions.js`, `src/backend/js/runtime.js`
  - Test: `test/unit/language/slices.test.js` (failing first)
  - Done when: `u := append(s[:1:1], St{5}); s[0].A = 7; fmt.Println(u)` prints `[{1} {5}]`, and `slices.Insert` growth likewise keeps the old elements independent.

### Phase 9: JS argument copy & alias decisions (`js-arg-copy`)
- [x] Task 9.1: Copy an array argument by value when the callee's closure writes the caller's variable.
  - Files: `src/backend/js/index.js`, `src/backend/js/expressions.js`
  - Test: `test/unit/language/value-semantics.test.js` (failing first)
  - Done when: the A35 repro prints `{1}`.
- [x] Task 9.2: Copy a slice element passed as an argument for a field-write callee.
  - Files: `src/backend/js/expressions.js`
  - Test: `test/unit/language/pointers.test.js` (failing first)
  - Done when: `fw(xs[0], xs)` prints `{1}`, and the `keep(x)` then `x.A = 9` form prints `{1}`.

### Phase 10: JS generics codegen (`js-class-binding`, `js-tp-struct-lit`, `js-tp-field-addr`)
- [x] Task 10.1: Keep a local named like an imported struct type from shadowing the class binding.
  - Files: `src/backend/js/index.js`
  - Test: `test/unit/compiler/local-type-shadow.test.js` (failing first)
  - Done when: the A16 repro prints `3 2 1` on `js`.
- [x] Task 10.2: Emit a struct literal of a type-parameter type with the instantiated type.
  - Files: `src/backend/js/expressions.js`
  - Test: `test/unit/types/generics.test.js` (failing first)
  - Done when: `st[P](4).Get()` prints `40` for both the keyed `T{A: a}` and positional `T{a}` forms on `js`/`both`.
- [x] Task 10.3: Take the address of a struct-typed type-parameter field without an accessor call.
  - Files: `src/backend/js/expressions.js`
  - Test: `test/unit/language/pointers.test.js` (failing first)
  - Done when: `rd(S{13})` (`p := &g.V; return *p`) prints `{13}`.

### Phase 11: JS `fmt` & templ (`js-fmt-proto`, `js-templ-box`)
- [x] Task 11.1: Treat only own properties as methods in `isMethodOnly`.
  - Files: `src/lower/fmt-formatters.js`
  - Test: `test/unit/builtins/fmt-verbs.test.js` (failing first)
  - Done when: `var i I = E{}; fmt.Println(i)` with `I` declaring `toString() string` prints `{0}`, not `<nil>`; same for `valueOf` and `constructor` method names.
- [x] Task 11.2: Box a templ parameter or `for` variable whose address is taken in a handler.
  - Files: `src/backend/js/templ.js`, `src/lower/boxing.js`
  - Test: `test/unit/compiler/templ.test.js` (failing first)
  - Done when: `templ Hello(x int)` with `onclick={func() { p := &x; *p++ }}` emits `x` as a `{ value }` box (not `let p = x; p.value++`), and the same holds for a templ `for` variable.

### Phase 12: `encoding/json` cross-package `any` (`json-cross-pkg-any`)
- [x] Task 12.1: Let `json.Unmarshal` inside another package's `func(b []byte, v any)` decode into the caller's types.
  - Files: `src/lower/json-codecs.js`, `src/lower/reachability.js`, `stdlib/internal/jsonrt/dec.go`
  - Test: `test/unit/builtins/json.test.js` (failing first)
  - Done when: `` pkg.Decode([]byte(`{"X":3}`), &p) `` with `type P struct{ X int }` in `main` prints `<nil> 3` on `js`/`both`.
- [x] Task 12.2: Document the cross-package `any` support and the remaining boundary.
  - Files: `docs/go-compatibility.md`
  - Test: `test/unit/builtins/json.test.js` (negative cases)
  - Done when: `docs/go-compatibility.md` states what cross-package `any` decode now supports.

---

## Review follow-ups (2026-12-11)

Scheduled from `plans/follow-ups.md` re-probed on `main` `50e34336`. 30 of 46 entries scheduled above; the 16 dropped entries (Excluded rows) are removed from `plans/follow-ups.md` by the same scheduling pass. Phases 1–12 map to the roots in the Boundary Matrix.

Reviewed 2026-12-12 (`/bs-plan review`, `main` `663f63e9`): 24 of the 25 spot-checked repros reproduce exactly; A7's map-value and outer-`wasm`-struct forms no longer ICE (kept as Task 4.1 controls), A1e's logged wrong diagnostic does not appear (declaration is accepted; the call site gives a parser message), A30/A37 need struct elements (`[]int` element addresses fail the wasm checker), A34's faithful reconstruction is recorded in Task 7.1, A45b needs a field resolved through the cycle, and Task 8.4 folded into Task 8.1 (same decision site, same files).

Reviewed 2026-12-13 (`/bs-plan review`, `main` `ae4c1c61`): corrected root cause and `Files:` for Task 7.3 (`normalizeDefers` in `src/lower/functions.js:93` skips `VarDecl` initializers, leaving `liftedFn` undefined), fixed `Files:` for Tasks 4.2 (`emit.js` + `emit-stmts.js`), 5.1 (+`expressions.js`), 6.1 (`globals.js` only; confirmed `rawType?.kind !== "pointer"` at line 279), 6.2 (`boundary.js` only), 7.2 (`monomorph.js` only), 8.1 (+`type-info.js`), 8.3 (+`expressions.js`), and 12.1 (+`reachability.js` + `stdlib/internal/jsonrt/dec.go`); fixed A45c repro typo (`ce.C = &C{N: 3}`); added probed failing siblings for `checker-dup-names` (`type G[P, P any]`, `func`/`var`, `const`/`type`), `checker-tp-core-ops` (slice/func `switch` vs `nil`, `p[:]` on `*[2]int`), `checker-field-value` (`(*attr).value()` method via `_isTransparentPointerField`), and `wasm-nil-ptr-init` (`type P *N; var np P`); tightened the Release note to two plain sentences.
