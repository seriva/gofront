# WebAssembly Backend Fixes — Design Plan

**Version:** v2.1.0  
**Status:** Completed (2026-12-06)  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user). Origin PRs #258, #294, #329, #335, #338, #340, #341, #342, #343, #344, #348, pre-release-fixes Phase 4. The `wasm` halves of F68, F107, F145, F148 are fixed together with JS in [06-js-codegen-semantics-plan.md](../v2.2.0/06-js-codegen-semantics-plan.md); F113 (function-local generic func types) is in [06-checker-generics-and-scopes-plan.md](06-checker-generics-and-scopes-plan.md) Phase 5, which adds local generic types and needs Task 1.2 here. JS halves of F115/S-wb11/S-wb12 belong to [01-js-dynamic-types-plan.md](01-js-dynamic-types-plan.md) Phase 1 (`dynTypeKey`); the JS `make` limit text (F53 on js) belongs to [03-checker-constants-and-statements-plan.md](03-checker-constants-and-statements-plan.md) Phase 3 (`lit-len`).  
**Release note:** More valid Go builds and runs correctly in WebAssembly packages: generic code that uses local types or same-named packages, closures in functions with named results or range-over-func loops, shadowed variables, recursive types, pointers to func variables, and methods with value receivers called through embedded fields, which no longer modify the original. Panic messages for floating-point values, `make` and `string(int64)` conversions now match Go.

---

## Goal

Fix the `wasm`-only internal compiler errors, invalid modules and wrong results that remain after 2.0. JS already prints Go's output for every row below except F53, F115's second form and S-wb11/S-wb12, whose JS halves the plans named under **Related** own. F54 and its siblings are `wasm`-export host text with no JS counterpart.

**Done means:**
- Every F-row and S-wb sibling prints Go's output on `wasm` with a valid module, via the test named in its task. Rows JS already passes are asserted on `both` and `wasm` (`assertOutput`/`assertProgramOutput`); F53, F115 form 2, S-wb11 and S-wb12 use `assertWasmProgramOutput`; F54 rows use `uncaughtPanicText` (`test/unit/wasm/defer_recover.test.js`).
- No `internal compiler error` for any F-row or sibling.
- `docs/hybrid-wasm.md` (Pointers) no longer says a func-typed local cannot be address-taken; it keeps the rule for func-typed fields, elements and package variables.
- `npm test`, `npm run check`, `npm run test:e2e` pass; `node test/perf/bundle-size.js` within ceilings.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `wasm-monomorph-scope`: specialization naming and AST substitution ignore lexical scope and package identity (`substituteTypesInAst` `src/backend/wasm/monomorph.js:323` substitutes `T(x)` `:452`, `(*T)(x)` `:433`, bare-Ident composite/`make`/`new` by spelling, ignoring the checker's `_namesTypeParam`; specializations over function-local types are lifted to package level; instance names; `linkWasmUnits` `src/link/wasm.js:53`) | F74, F91, F122, F140, S-wb1, S-wb2 | |
| **In scope: core** | Root `wasm-capture-by-name`: closure capture and local binding by name without the declaring scope (`collectReferencedNames` counts composite-literal type names as refs against a flat by-name outer set, `src/lower/captures.js:60`; `handleIteratorRange` binds the **root** function's named results for a range-over-func `return` even inside a nested func literal, `captures.js:238`; `emitVarDecl` allocates the new slot before evaluating the initializer, `src/backend/wasm/emit-stmts.js:84`) | F80, F95, F149, S-wb3–S-wb5 | |
| **In scope: core** | Root `wasm-receiver-copies`: value receivers are passed by reference and only the direct-call site copies them (`emit-builtins.js:1165`); `_emitEmbeddedMethodCall` (`emit-builtins.js:1250`) never copies (arrays **and** structs) and the interface dispatcher has no `*Arr` → value-method entry; a method value on a type-parameter receiver is re-checked after substitution and gets `_derefRecv` (`typechecker/expressions.js:1170`, `method-expr.js:117`); assertion type keys (`goTypeKey`/`instanceArgsKey`, `src/backend/wasm/types.js:388`) | F115, F118, F123b, S-wb6–S-wb12 | |
| **In scope: core** | Root `wasm-runtime-text`: runtime panic and conversion text diverges from Go (`str_from_f64` host import is JS `String(f)`, `boundary.js:2029`, and float32/complex64 parts are promoted first, `emit-builtins.js:1845,1891`; `makeslice` checks a cap that is unallocatable before asking whether len is, `emit-builtins.js:296-311`; `string(i64)` wraps to i32 before `str_from_code_point`, `emit-exprs.js:3289`) | F53, F54, F128, S-wb13–S-wb17 | |
| **In scope: core** | Root `wasm-type-layout`: `toWasmType` short-circuits only registered named structs and recurses into every other named type's `underlying` with no in-progress guard (`types.js:129-138`); blank `_` fields name their boundary getter/setter exports by field name (`boundary.js:1105`); `_checkWasmIfaceProvider` (`src/typechecker/assignability.js:1395`) quotes raw `$$pkg` names instead of `displayTypeName` | F14, F92, F102, S-wb18–S-wb20 | |
| **In scope: core** | Root `wasm-ptr-store`: plain stores through a pointer target nil-check/dereference it before evaluating the right-hand side (`_emitDerefAssign` scalar `emit-stmts.js:1179` and array `:1160` branches, plus index- and field-through-pointer targets); a func-typed variable has no box, so the checker rejects `&f` on every local (`_errFuncAddress`, `typechecker/expressions.js:767`) | F72, F103, S-wb21–S-wb28 | |
| **In scope: target-specific (`wasm`, `both` WASM side)** | Emitter, monomorph, linker, `wasm` host imports, plus the checker's `wasm`/`both` address rule for func locals | all rows | |
| **Excluded: other plan** | JS halves of F115 form 2, S-wb11, S-wb12 | `GF[func(...byte) (rune, T)]`, `Box[interface{ M(T) }]` on js/both | Owned by js-dynamic-types Phase 1 (`dynTypeKey`, `mentionsTypeParam`); asserted wasm-only here so phases do not depend on its order |
| **Excluded: other plan** | JS `make` panic text (`Invalid array length`) and allocations ≥ 2^31−1 | F53 on js/both; `make([]int, 1<<32)` | checker-constants-and-statements Phase 3 (`lit-len`) and its `Excluded: runtime` row; F53 tests use `1<<60`, where Go itself panics |
| **Excluded: ledger** | JS store through a nil pointer skips the right-hand side (`p[0] = fi()` js/both; `ps.A = fi()` both) | `plans/follow-ups.md` | User decision 2026-12-01: recorded as a follow-up; this plan is `wasm`-only |
| **Excluded: runtime** | `&` of func-typed fields, elements and package variables | `&s.f`, `&fs[0]`, `&pkgF` | Scalar-interior rule (`_errScalarInteriorAddress`, `docs/hybrid-wasm.md` Pointers): only struct and array values have a stable address in WebAssembly, the same as for `int` fields and package variables |
| **Excluded: deferred** | WASM module-level state and mega-function decomposition | `v128Conv`, `compileWasmModule` | Internal refactor in v2.2.0 [04-compiler-architecture-hardening-plan.md](../v2.2.0/04-compiler-architecture-hardening-plan.md) |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01) via `.probes/harness.mjs` (`runProgram` on `js`/`both`/`wasm` + Go 1.26.11). F-IDs are `plans/follow-ups.md` line numbers at that commit. **Review re-probe** on `main` `5dd68224` (2026-12-01, no `src/` change since `51365840`) with the same harness, `compileHybridProject` for multi-package rows and `compileWasm`+`runWasm` for uncaught panic text; it re-confirmed every F-row and added the S-wb siblings (`/usr/local/go/bin/go run` for Go output). Rows marked *control* pass on every target.

### Root `wasm-monomorph-scope`
| Area | Finding (wasm → Go) | Evidence |
|---|---|---|
| local type as type arg (F74) | `q := id(Q{v})` inside `g[T]` → ICE `Unknown type 'Q'`; Go `5` | b2 L74; review |
| S-wb1 local type of a **non-generic** function as type arg | `func g() { type Q struct{ X int }; q := id(Q{5}); fmt.Println(q.X) }` → ICE `Unknown type 'Q'`; Go/js `5` | review `f74b` |
| shadowed `T(x)` (F122) | `{ T := func(x int) int {…}; res += T(5) }` in `f[T N]` → ICE (`invalid operation: res += S(5) (mismatched types int and S)` with `type S int`); Go `16`. Root: `CallExpr` branch `monomorph.js:452` checks `typeSubstMap.has(name)` only | b3 L122; review |
| S-wb2 shadowed `(*T)(x)` | `func f[T any](t T) int { { T := new(func(int) int); *T = func(x int) int { return x + 1 }; return (*T)(5) } }` → ICE `cannot convert 5 (untyped int constant) to type *int`; Go/js `6`. Same root (`pointerTypeOfParams`, `monomorph.js:433`) | review `s122_ptr` |
| *controls* | `{ type T struct{ X int }; T{3} }`, `{ type T []int; make(T, 4); new(T) }`, `{ type T int; T(7) }`, `{ T := fn; g := T; g(4) }` inside `f[T any]` → Go output on wasm | review `s122_*` |
| same-named packages (F140) | `bl "./b/lib"` and `"./a/lib"` both declaring `I`, `Pick[T]` → ICE `cannot use I(1) … as lib.I value in argument to Pick$I$$lib____2`; js `2 4`. Fails in **both** import orders once both instances are used | b3 L140; review `F140`, `F140rev` |
| *control* | same layout with `type S struct{…}` and generic `B[T]`/`Wrap[T]` → `1 2` on wasm | review `F140_struct` |
| imported generic alias vs local generic of same name (F91) | `util.IntPair` with local `type Pair[T any]` → ICE `cannot use p (variable of type util.Pair) as int.Pair value`; js `0 0` | b2 L91; review |
| *controls* | `util.Pair[int]` without the alias, or the alias without a local `Pair` → `0 0` on wasm | review `F91_noalias`, `F91_noclash` |

### Root `wasm-capture-by-name`
| Area | Finding | Evidence |
|---|---|---|
| type name in closure (F80) | `Q := func() int { return Q{2}.X }()` → ICE `Captured variable 'Q' not found in locals`; Go `2`. Root: `collectReferencedNames` (`captures.js:83`) walks a struct `CompositeLit`'s type `Ident` as a ref, and `Q` is in the flat outer set (`collectDeclaredNames`) | b2 L80; review |
| *controls* | `var Q = func() int { return Q{5}.X }()`; package type `Q` used in a closure with a later local `Q := 5` (`var v Q`, `[]Q{{1}}`); local type in closure | review `f80`, `c1` |
| named result + range-over-func in a closure (F95) | `func find() (idx int) { f := func() bool { for w := range nums { return w == 1 } … } }` → ICE `Captured variable 'idx' not found`; Go `1`. Root: `handleIteratorRange` (`captures.js:238`) adds `fnDecl.returnType._namedReturns` (the **root** function's results) to the yield closure's captures although its `return` belongs to the enclosing func literal | b2 L95; review |
| *controls* | range-over-func `return` at root level with named result; a closure that itself reads `idx` (`return w + idx`); a closure that assigns `idx` → `1 1 6 9` on wasm | review `f95` b/c/d |
| `var y = y + 1` shadowing (F149) | wasm `1\n10`, Go `11\n10`; type-switch clause `var y = y * 2` (outer `y`) → `0`, Go `20`. Root: `emitVarDecl` calls `allocLocal` (`emit-stmts.js:84`) before `emitExpr` of the initializer; `_emitDefineSingle` evaluates first | b3 L149; review |
| S-wb3 multi-name `var` | `{ var y, z = y + 2, y }` → wasm `2 2`, Go `12 10` | review `f149` |
| S-wb4 typed `var` in `if` block | `if true { var y int = y - 1 }` → wasm `-1`, Go `9` | review `f149` |
| S-wb5 `var` in a func literal | `func() { var y = y * 3 }()` (outer `y` captured) → wasm `0`, Go `30` | review `f149` |
| *controls* | `{ y := y + 5 }`, `for i := …{ var i = i + 100 }` → Go output on wasm | review `f149` |

### Root `wasm-receiver-copies`
| Area | Finding | Evidence |
|---|---|---|
| assertion on `GF[interface{ M(T) }]` (F115) | `v.(GF[interface{ M(int) }])` → wasm `false`, Go/js `true` | b3 L115; review |
| S-wb11 `GF[func(...byte) (rune, T)]` built generically | `mk[any]().(GF[func(...uint8) (int32, interface{})])` → wasm **and js/both** `false`, Go `true` (F115 form 2; the non-generic form is a *control*, `true` everywhere) | review `f115c` |
| S-wb12 `Box[interface{ M(T) }]` (generic struct, iface-literal arg) | `mk1[int]().(Box[interface{ M(int) }])` → wasm and js/both `false`, Go `true`. *Controls* on wasm: `Box[func(T)]`, `Box[[]T]`, `Box[map[string]T]`, `GF[struct{ X T }]` | review `f115d` |
| promoted array value receiver (F118) | `a.Mut()` via `A1{Arr}` → wasm `99 99`, Go `99 7` | b3 L118a; review |
| `&arr` in interface (F118) | `var i interface{ Mut() int } = &arr; i.Mut()` → wasm panic `interface conversion: nil or unmatched type for method call` (`emit.js:1509`); Go `99 0` | b3 L118b; review |
| S-wb6 array via embedded `*Arr` | `A2{&arr}.Mut()` → wasm `99 99`, Go `99 7` | review `s118_ptrembed` |
| S-wb7 array promoted two levels | `A3{A1{Arr}}.Mut()` → wasm `99 99`, Go `99 7` | review `s118_deep` |
| S-wb8 `&a1` (promoted array method) in interface | `var i interface{ Mut() int } = &a1` → wasm `99 99`, Go `99 7` | review `s118_ifaceptrpromo` |
| S-wb9 **struct** value receiver promoted | `type In struct{ n int }; func (i In) Mut() int { i.n = 99; … }`: `Out{In}.Mut()`, `Deep{Out}.Mut()`, `OutP{&in}.Mut()` → wasm `99 99` each, Go/js `99 7`. Same missing copy in `_emitEmbeddedMethodCall` | review `s118_struct` |
| *controls* | direct `arr.Mut()`, `p.Mut()`, `(*Arr).Mut(&arr)`, `Arr.Mut(arr)`, method values `a.Mut`/`p.Mut`, `defer p.Mut()`, `A1` value in interface, `&o2`/`&in2` (struct) in interface → Go output on wasm | review `f118c`, `s118_*` |
| method value on type param (F123b) | `mv := t.Val` with `T=*S`, then mutate → wasm `7`, Go/js `99`. Root: the specialized body is re-checked with `T=*S`, so the checker sets `_derefRecv` (`typechecker/expressions.js:1170`; it skips type-param bases) and `methodValueLit` (`method-expr.js:117`) binds a copy of `*t` | b3 L123b; review |
| S-wb10 `T interface{ *S; Val() int }` | same mutation → wasm `7`, Go/js `99` | review `f123` |
| *controls* | `T` instantiated with an interface (`Valer`) or with value `S` (`7`, as Go) | review `f123` |

### Root `wasm-runtime-text`
| Area | Finding | Evidence |
|---|---|---|
| `make([]int, n, n)` (F53) | Go reports `len out of range` when len and cap are both unallocatable; wasm reports `cap`. With `n = 1<<60` Go prints `makeslice: len out of range`; with the ledger's `n = 1<<32` Go on 64-bit **allocates** (prints `<nil>`), so tests use `1<<60`. Root: `unallocatable(lenTmp, "len")` runs only without a cap argument (`emit-builtins.js:305`) | b1 L53; review `f53`, Go `g53` |
| S-wb16 `make([]int, n, n+1)`, `n = 1<<60` | wasm `cap out of range`, Go `len out of range` | review `f53` |
| *controls* (Go context-dependent) | `make([]int, 1<<60, 3)` → Go `cap` when the slice does not escape and `len` when it does; wasm `cap` (existing `len-big` row, `test/unit/compiler/strict-panics.test.js:711`). `make([]int, 0, 1<<60)` → `cap` everywhere; `make([]int, 1<<60)` → `len` everywhere | review Go `g53` |
| uncaught `panic(float32(0.1))` (F54) | wasm export throws `0.10000000149011612`; Go `panic: 0.1` | b2 L54; review `p54` |
| S-wb13 defined float32 | `panic(F32(0.1))` → `main.F32(0.10000000149011612)`; Go `main.F32(0.1)` | review `p54` |
| S-wb14 complex64 | `panic(complex64(complex(0.1, 0.2)))` → `(0.10000000149011612+0.20000000298023224i)`; Go `(0.1+0.2i)`; `C64(…)` same with `main.C64(` | review `p54` |
| S-wb15 float64 exponent form | `panic(1e20)` → `100000000000000000000`, Go `1e+20`; `1234567.0` → `1234567`, Go `1.234567e+06`; `1e-5` → `0.00001`, Go `1e-05`; `complex(1e20, 1e-7)` → `(100000000000000000000+1e-7i)`, Go `(1e+20+1e-07i)`. Root: `str_from_f64` is JS `String(f)`, not `strconv.FormatFloat(f, 'g', -1, bits)`; its only callers are the three panic-text sites | review `p54b`, `p54c` |
| *controls* | `panic(1.5)`, `panic(123456.0)`, `float64(1e21)`, recovered `F32(0.1)` printed by `fmt` | review |
| `string(x)` for `int64` `0x100000041` (F128) | wasm `"A"`; Go/js `"�"` | b3 L128b; review |
| S-wb17 `string(int)`, `string(uint64)` | same value → wasm `"A"`, Go `"�"`. *Controls*: `string(rune(x))` `"A"`, `string(uint32(0xffffffff))` `"�"`, `string(int64(-1))` `"�"` | review `f128` |

### Root `wasm-type-layout`
| Area | Finding | Evidence |
|---|---|---|
| `type Q *Q` (F14) | ICE `Maximum call stack size exceeded`; Go `true`. Stack: `toWasmType` `types.js:138` → `:242` (pointer base) → `:129` loop | b1 L14; review stack trace |
| S-wb18 other pointer forms | package-level `type P *P`, local `type Q **Q`, `type Q *[]Q` → same ICE; Go `true` | review `s14_*` |
| S-wb19 non-pointer recursion | `type L []L`, `type R []*R`, `type M map[string]M`, `type Fn func() Fn` → same ICE (`types.js:289` slice path); Go `0`/`true` | review `s14_L`, `s14_M`, `s14_Fn` |
| *control* | `type N struct{ next *N; s []N; m map[int]N }` → `true` on wasm | review `ctl` |
| two blank fields (F102) | `*p = T{M: …}` → invalid module `Duplicate export name '__get_T__'`; Go `[7 8]` (getter exports, `boundary.js:1105`; setters `__set_T__` collide the same way) | b2 L102; review |
| S-wb20 any use, scalar blanks | no pointer needed: `var t T; t.M[0] = 7` → same invalid module; `type U struct{ _ int; _ string; N int }` → `Duplicate export name '__get_U__'`. *Control*: one blank field | review `s102_*` |

### Root `wasm-ptr-store`
| Area | Finding | Evidence |
|---|---|---|
| `*p = f()` with nil `*[2]int` (F103) | wasm panics before `f` prints; Go prints `f` then panics (`_emitArrayStoreInto` `emit-stmts.js:893` runs `emitDst`, which nil-checks, before `emitExpr(r)`) | b2 L103; review |
| S-wb21 `*pi = fi()` (nil `*int`) | wasm no `fi`; Go `fi` then panic (`_emitNilGuard` before `emitExpr(r)`, `emit-stmts.js:1179`) | review `s103` |
| S-wb22 `p[0] = fi()` (nil `*[2]int`) | wasm no `fi`; Go `fi` then panic | review `s103` |
| S-wb23 `ps.A = fi()` (nil `*S`) | wasm no `fi`; Go `fi` then panic | review `s103` |
| S-wb24 `ps.Arr = fa()` (array field) | wasm no `fa`; Go `fa` then panic | review `s103` |
| *controls* | `*ps = fs()` (struct deref), `*pi += fi()`, `p[0] += fi()`, `ps.A += fi()`, `*pi++` → Go output on wasm | review `s103` |
| `&f` of a local func variable (F72) | `type F func() int; var f F; p := &f` in a `wasm` (or `both`) package → `cannot take the address of a variable of func type F in a wasm package`; Go `3`. Locals of every other type may be address-taken (`docs/hybrid-wasm.md:86`), and `new(F)` already boxes. Excluded earlier by user decision (wasm-codegen-fixes), now scheduled by the 2026-12-01 "all follow-ups" decision | specials L72; review |
| S-wb25 func parameter | `func param(f F) int { p := &f; … }` → same error; Go `5` | review `s72_param` |
| S-wb26 closure-captured func local | `c := func() { p := &h; *p = … }` → same error; Go `7` | review `s72_closure` |
| S-wb27 unnamed func type | `var g func() int; q := &g` → same error; Go `6` | review `s72_unnamed` |
| S-wb28 pointer-receiver method on a named func type | `func (f *F) Set(v int); var f F; f.Set(11)` → same error; Go `11` | review `s72_ptrrecv` |
| *controls* | `new(F)` → `9`; `&pkgF` → scalar-interior error (kept, `Excluded: runtime`) | review `s72_new`, `s72_pkgvar` |

---

## Approach

### 1. Architecture & Design Decisions
- **Scoped monomorphisation.** `substituteTypesInAst` substitutes only identifiers whose binding is the type parameter (the checker's `_namesTypeParam`, already kept by `cloneAst`), never a shadowing value, in every by-name branch: `T(x)` (F122), `(*T)(x)` (S-wb2), bare-Ident composite literals and `make`/`new` type args. A specialization whose type args mention a function-local type is emitted inside that function's scope (nested specialization keyed by the enclosing function) instead of lifted to package level, for generic and non-generic enclosing functions alike (F74, S-wb1). Instance names use the package's unique import key (the collision-free `$$pkg` id from `multi-package-fixes`), not the package name, and imported aliases resolve to the declaring package's generic before name lookup (F91, F140).
- **Scoped capture.** Closure free-variable analysis walks with a scope chain and treats type names and composite-literal types as non-variables (F80). A range-over-func `return` binds the result slots of its **innermost** enclosing function (the func literal's own, synthesized like the root's `__retVal$<i>` when it has no named results), not the root function's (F95). `emitVarDecl` evaluates every initializer first (the same parallel-values helper `emitDefineStmt` uses) and only then allocates the new slots (F149, S-wb3–S-wb5).
- **Receiver copies.** `_emitEmbeddedMethodCall` copies a value receiver (`_emitCopyIfValue` on the reached embedded struct or array) before the call, at every promotion depth and through embedded pointers (F118, S-wb6, S-wb7, S-wb9). The interface dispatcher maps `*Arr` (and pointers to structs whose promoted value method is on an array) to the value method with a copy (F118, S-wb8). Monomorphisation marks method-value selectors whose receiver had type-parameter type, and `methodValueLit` binds the receiver as is for them (no `*t` copy), matching Go (F123b, S-wb10). Type keys for assertion targets canonicalise `byte`/`rune`/`any` and substitute type parameters inside func and interface-literal type args before keying (F115, S-wb11, S-wb12; wasm only).
- **Runtime text.** `str_from_f64` becomes Go's `strconv.FormatFloat(f, 'g', -1, bits)` (shortest digits, exponent form when `exp < -4 || exp >= 6`, two-digit exponent: `1e+20`, `123456`, `1.234567e+06`, `1e-05`; `+Inf`/`-Inf`/`NaN` as today) with a `bits` argument; float32 values and complex64 parts are passed as 32-bit (shortest float32 digits) instead of promoted (F54, S-wb13–S-wb15). `makeslice`: when the cap bound is unallocatable, report `len out of range` if len is negative or unallocatable too, else `cap`; `cap < len` with an allocatable cap stays `cap` (Go's non-escaping order, existing `len-big` row) (F53, S-wb16). `string(i64)` maps values outside `[0, 0x10FFFF]` to U+FFFD before narrowing, for every 64-bit integer source (F128, S-wb17).
- **Layout.** `toWasmType` keeps an in-progress set of named types; a named type met again while its underlying type is being mapped is a back-edge and maps to the shared nullable `anyref` slot (or a WasmGC recursion group), for pointer, slice, map and func cycles (F14, S-wb18, S-wb19). Blank fields get positional internal names (`_0`, `_1`) and no exported getters/setters (F102, S-wb20).
- **Pointer-target stores.** Every plain store through a pointer target evaluates the pointer operand, then the right-hand side, then nil-checks and stores, as Go does (F103, S-wb21–S-wb24); compound `op=` already does. An address-taken local of func type (including parameters, closure-captured locals, unnamed func types and implicit `&f` for pointer-receiver methods) is boxed like `new(F)` (a one-field struct holding the funcref), and `_errFuncAddress` is removed. Lowering already boxes such locals (`scanAddressTaken`, `src/lower/boxing.js:13`, treats only structs as reference types) and stores/loads through a func pointer already work (`isReplaceableRef`, as `new(F)` shows), so the checker rule is the gate; the emitter changes only where a probe with the rule removed still fails (e.g. implicit `&f` for a pointer-receiver call); the scalar-interior error stays for func-typed fields, elements and package variables (F72, S-wb25–S-wb28). `docs/hybrid-wasm.md` Pointers is updated in the same task.

### 2. Invariants & Safety Bounds
- Every emitted module passes `WebAssembly.validate` (existing ICE gate stays).
- JS backend output unchanged by this plan (only the checker's `wasm`/`both` func-address rule and `wasm` host imports change).
- `str_from_f64` has no callers besides panic text; any new caller must want Go `'g'` text.

### 3. Edge Cases & Error Handling
- Two specializations of one local type from different enclosing calls share the function-scoped instance.
- `panic(float32(NaN))`, `panic(float32(math.Inf(-1)))`, `panic(float32(1e-7))` (Go `1e-07`), `panic(float32(3.4e38))` (Go `3.4e+38`).
- A func literal with its own named result containing a range-over-func `return`, nested in a root with a different named result: each `return` writes its own function's slot.
- A boxed func local passed to a pointer-receiver method and then called directly (`f.Set(1); f()`) reads the box.

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01).

### Phase 1: Scoped monomorphisation and instance naming (root `wasm-monomorph-scope`)
- [x] Task 1.1: `substituteTypesInAst` substitutes by binding (`_namesTypeParam`), not spelling, in every by-name branch (F122, S-wb2)
  - Files: `src/backend/wasm/monomorph.js`
  - Test: `test/unit/wasm/generics.test.js` — F122 (`16`), S-wb2 (`6`); local-type and value-shadow controls from Verified Gaps
  - Done when: both print Go's output on `both` and `wasm`, controls unchanged
- [x] Task 1.2: Specializations over function-local types stay in the enclosing function scope (F74, S-wb1)
  - Files: `src/backend/wasm/monomorph.js`, `src/lower/local-types.js`
  - Test: same file — F74 (generic enclosing), S-wb1 (non-generic enclosing)
  - Done when: both print `5` on `wasm`
- [x] Task 1.3: Instance names and alias resolution use the package's unique key (F91, F140)
  - Files: `src/backend/wasm/monomorph.js`, `src/link/wasm.js`
  - Test: `test/unit/compiler/pkg-collisions.test.js` — F140 (both import orders, both instances used), F91; `allTargets` on js/both/wasm
  - Done when: all targets print `2 4` / `0 0`, no ICE

### Phase 2: Scoped closure capture and local binding (root `wasm-capture-by-name`)
- [x] Task 2.1: Free-variable analysis with a scope chain; type names are not captures (F80)
  - Files: `src/lower/captures.js`
  - Test: `test/unit/wasm/closures.test.js` — F80; the `var Q` and later-local-`Q` controls
  - Done when: `2` on `both` and `wasm`
- [x] Task 2.2: Range-over-func `return` binds the innermost enclosing function's result slots (F95)
  - Files: `src/lower/captures.js`, `src/lower/range.js`
  - Test: `test/unit/wasm/range_func.test.js` — F95, the three controls (`1 1 6 9`), and a func literal with its own named result inside a root with a different named result
  - Done when: Go's output on `both` and `wasm`
- [x] Task 2.3: `emitVarDecl` evaluates initializers before binding the new slots (F149, S-wb3–S-wb5)
  - Files: `src/backend/wasm/emit-stmts.js`
  - Test: `test/unit/language/declarations.test.js` — F149 block and type-switch forms, S-wb3, S-wb4, S-wb5, all targets
  - Done when: `11 10 20 12 10 9 30` (one per line as in the probe)

### Phase 3: Receiver copies and canonical assertion keys (root `wasm-receiver-copies`)
- [x] Task 3.1: Promoted value-receiver calls copy the receiver (arrays and structs); `*Arr` dispatches the value method (F118, S-wb6–S-wb9)
  - Files: `src/backend/wasm/emit-builtins.js` (`_emitEmbeddedMethodCall`), `src/backend/wasm/emit.js` (interface dispatcher)
  - Test: `test/unit/wasm/structs.test.js` — F118 both repros, S-wb6, S-wb7, S-wb8, S-wb9 (three struct forms); direct/method-value controls
  - Done when: every row prints Go's `99 7` / `99 0` on `both` and `wasm`
- [x] Task 3.2: Method values on type-parameter receivers bind the receiver as is (F123b, S-wb10)
  - Files: `src/backend/wasm/monomorph.js` (mark the selector), `src/backend/wasm/method-expr.js` (`methodValueLit`)
  - Test: `test/unit/wasm/generics.test.js` — F123b, S-wb10; interface-instantiated and value-`S` controls (`99`, `7`)
  - Done when: Go's output on `both` and `wasm`
- [x] Task 3.3: Assertion type keys canonicalise aliases, struct tags, defined pointer types, slice element pointers, and substituted type params in func and interface-literal args (F115, S-wb11, S-wb12; plus 2026-12-02 follow-ups: `[]T` vs `[]*N`/`[]*int`, defined pointer `SP` vs `*S` in `any`, struct tags in `G[struct{ X int \`json:"..."\` }]`, and `struct{ byte }` vs `struct{ uint8 }`)
  - Files: `src/backend/wasm/types.js`, `src/backend/wasm/monomorph.js`
  - Test: `test/unit/wasm/iface-assert.test.js` — F115 form 1 with `assertProgramOutput`; S-wb11, S-wb12 and the 4 folded assertion-key repros with `assertWasmProgramOutput`; `f115d` controls
  - Done when: wasm matches Go for all rows

### Phase 4: Runtime conversions and generic maps (root `wasm-runtime-text`)
- ~~Task 4.1~~ *(Dropped 2026-12-02: cosmetic `makeslice` len-vs-cap panic wording)*
- ~~Task 4.2~~ *(Dropped 2026-12-02: cosmetic float/complex `'g'` panic wording)*
- [x] Task 4.3: `string(i64)` maps out-of-range values to U+FFFD before narrowing (F128, S-wb17)
  - Files: `src/backend/wasm/emit-exprs.js` (`:3289`)
  - Test: `test/unit/wasm/scalars.test.js` — F128 (`int64`), S-wb17 (`int`, `uint64`) and the controls, `assertProgramOutput`
  - Done when: `"�"` for every 64-bit source, controls unchanged

- [x] Task 4.4: Generic struct-keyed and array-keyed maps on `wasm` hash by value (`put[K comparable]` with `map[S]int`, `Cache[[2]int, string]`) (folded 2026-12-02, PR #359 follow-up)
  - Files: `src/backend/wasm/emit-maps.js`, `src/backend/wasm/monomorph.js`
  - Test: `test/unit/wasm/maps.test.js` — `put(ms, S{1}, 1); put(ms, S{1}, 2)` (`1 2 1`), `Cache[[2]int, string]`
  - Done when: both match Go on `wasm` without map-boundary error

### Phase 5: Recursive types, blank fields, and boundary error names (root `wasm-type-layout`)
- [x] Task 5.1: `toWasmType` terminates on recursive named types of every kind (F14, S-wb18, S-wb19)
  - Files: `src/backend/wasm/types.js`
  - Test: `test/unit/wasm/pointers.test.js` — F14, S-wb18 (package-level `*P`, `**Q`, `*[]Q`), S-wb19 (`[]L`, `[]*R`, `map[string]M`, `func() Fn`), struct control
  - Done when: Go's output on `both` and `wasm`, valid module
- [x] Task 5.2: Blank struct fields get internal names and no exported getters/setters (F102, S-wb20)
  - Files: `src/backend/wasm/boundary.js`, `src/backend/wasm/types.js`
  - Test: `test/unit/wasm/structs.test.js` — F102, S-wb20 (no pointer; scalar blanks); one-blank control
  - Done when: `[7 8]` / `[7 0]` / `3`, valid module
- [x] Task 5.3: WASM boundary interface errors strip internal `$$pkg` suffixes via `displayTypeName` (F92, moved back from dropped `diagnostic-text-2` 2026-12-02)
  - Files: `src/typechecker/assignability.js` (`_checkWasmIfaceProvider`, `:1384-1398`)
  - Test: `test/unit/wasm/boundary.test.js` — colliding package type/interface names report `'Shape'` (both source and interface names) with no `$$` suffix
  - Done when: `_checkWasmIfaceProvider` formats `src.name` and `target.name` through `displayTypeName` and no `$$` leaks into the boundary diagnostic

### Phase 6: Pointer-target stores and func-variable boxes (root `wasm-ptr-store`)
- [x] Task 6.1: Plain stores through pointer targets evaluate the right-hand side before the nil check (F103, S-wb21–S-wb24)
  - Files: `src/backend/wasm/emit-stmts.js` (`_emitDerefAssign`, `_emitArrayStoreInto`, index/field-through-pointer stores)
  - Test: `test/unit/wasm/traps.test.js` — F103 and S-wb21–S-wb24 with `assertWasmProgramOutput` (JS half is a ledger entry), compound `op=` controls
  - Done when: each prints the callee's line, then the recovered panic
- [x] Task 6.2: Box address-taken func locals; drop `_errFuncAddress` (F72, S-wb25–S-wb28)
  - Files: `src/typechecker/expressions.js` (`_errFuncAddress` and its callers), `src/backend/wasm/emit-builtins.js` (only if the pointer-receiver call on a boxed func local still fails once the rule is gone), `docs/hybrid-wasm.md` (Pointers: func locals may be address-taken; fields, elements, package variables may not)
  - Test: `test/unit/wasm/pointers.test.js` — F72 (`3`), S-wb25 (`5`), S-wb26 (`7`), S-wb27 (`6`), S-wb28 (`11`) on `both` and `wasm`; `&s.f`, `&fs[0]` and `&pkgF` keep the scalar-interior error (`assertErrorContains`)
  - Done when: all hold and the docs sentence matches the new rule
