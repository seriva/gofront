# JS Codegen Value Semantics — Design Plan

**Version:** v2.2.0  
**Status:** Completed (2026-12-11)  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user); moved from v2.1.0 to v2.2.0 on 2026-12-07. Origin PRs #253, #325, #326, #329, #340, #341, #343, #344, #349, #350, #351, #353. Run after [01-js-dynamic-types-plan.md](../v2.1.0/01-js-dynamic-types-plan.md) Phase 1 (both touch `src/backend/js/expressions.js`); Phase 7 Task 7.4 needs js-dynamic-types Phase 2 (`__ifeq` panics on uncomparable dynamic types). Phases 1, 5 and 6 also fix the matching `wasm` paths (one root per backend pair). Reviewed 2026-12-01 (`/bs-plan review`): F143–F145 moved to Excluded and F157 set to Go's panic by user decision.  
**Release note:** More valid Go behaves the same in JavaScript as in Go: local names that match an imported package or its members, `true`/`yield`/`int32` used as names in generic code, taking the address of loop variables, `range` over an array pointer, whole-array stores through pointers, `&T{…}` elided in literals of array, slice and map pointers, and generic byte-slice `append`/struct `copy` now match Go, and so does WebAssembly for package member names, array stores, `range` over array pointers and elided pointer literals. Browser functions stored in Go variables or slices are now called as in Go, and comparing two of them inside interfaces panics as it does in Go.

---

## Goal

Fix the remaining JS backend miscompiles of valid Go found in 2.0 reviews. Each root below is a decision the emitter makes by spelling or by local pattern instead of by the checker's binding or the store's Go semantics.

**Done means:**
- Every F-row and sibling row below prints Go's output on `js` and `both` (and `wasm` where listed) via `assertOutput` in the test files named per task.
- `.d.ts` browser-function rows (F70, F155–F157) pass under `runJs` host globals in `test/unit/types/browser-globals.test.js`.
- `node test/perf/zero-alloc.js` and `node test/perf/bundle-size.js` stay within ceilings.
- `docs/go-compatibility.md` states the `append` capacity difference on both targets (Excluded row) and that comparing browser functions in interfaces panics.
- `npm test`, `npm run check`, `npm run test:e2e` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `pkg-member-by-spelling`: a package qualifier is recognised by the string the JS emitter generated (`bundledPackages.has(base)`), and dequalified package members share one flat namespace with importer locals on both backends (`dequalifyBundledRefs`, `src/link/wasm.js:160`; JS `_importedBoxRead` emits the bare name) | F147 (+ L147c, L147d, wasm) | |
| **In scope: core** | Root `js-name-by-spelling`: typed-array choice by element name, value renaming skipped on type-parameter-typed reads, struct `toString` | F11 (+ 3 siblings), F77, F124 (+ value receiver) | |
| **In scope: core** | Root `js-boxing-by-name`: address-taken boxing keyed by name per function (`scanAddressTaken`, `src/lower/boxing.js:13`) | F150 (4 sibling repros) | |
| **In scope: core** | Root `array-identity`: a whole-array store or `range` over `*[N]T` replaces/copies the array instead of writing/reading the pointee in place (JS and `wasm`) | F107 (+ element store), F148 (+ `range &t.A`) | |
| **In scope: core** | Root `tp-slice-elem-ops`: generic `append`/`copy` over type-parameter slices ignore the element representation (typed array, struct/array clone) | F125 (+ `S ~[]E`), F126 (+ array elems, generic `append` of structs) | |
| **In scope: core** | Root `elided-ptr-nonstruct-lit`: elided `{…}` for `*T` with non-struct `T` lowered as struct-only (JS raw value, `wasm` ICE); fix once via a shared rule both emitters route to their existing `&T{…}` path | F67, F68 (+ map value, array elem, map key, named array) | |
| **In scope: core** | Root `map-incdec-wrap`: `m[k]++`/`--` skips strict numeric wrapping in `both` | F109 (+ `int8 --`) | |
| **In scope: target-specific (`js`)** | Root `browser-func-values`: a browser function stored in Go storage is adapted per expression by flow marks; adapt once on read with a cached adapter. Comparing two in interfaces panics as in Go | F70, F155, F156, F157 | |
| **Excluded: runtime / platform** | Root `append-growth`: `cap` after `append` differs from gc on JS (plain arrays have `cap == len`; `runtime.js:274`/`:281`, `__pushs` `:309`) and `wasm` (doubling, min 2; `emit-builtins.js:373`) | F143, F144, F145, aliasing after growth (`t := append(s, 5); u := append(s, 6)` → `t[4]` js `5`, Go `6`) | User decision 2026-12-01. The Go spec leaves growth unspecified and gc's own answer depends on escape analysis (F144: cap `4` when the slice stays on the stack, `3` when it escapes; F145 `1 4 2` vs `1 1 1`), so no table matches Go everywhere; JS parity would change every slice's representation (push fast path, zero-alloc and bundle budgets). Documented in `docs/go-compatibility.md` (Task 7.4). |
| **Excluded: deferred** | `chan`, goroutine-related semantics | — | No-runtime principle (roadmap) |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01): `.probes/harness.mjs` (`runProgram` on `js`/`both`/`wasm` + Go 1.26.11) and `.probes/specials.mjs` (`compileDir` + `runJs` with `.d.ts` host globals). F-IDs are `plans/follow-ups.md` line numbers at that commit. Review re-probes on `main` `5dd68224` (no `src/`/`test/` change since `51365840`) with Go 1.26.0 are marked **R:**; multi-package rows use `runProgram(src, { files: { "a/a.go": "package a\nvar X = 1\nfunc Get() int { return X }" } })`.

### Root `pkg-member-by-spelling`
Root: the JS emitter decides "package qualifier" by `this.bundledPackages.has(base)` on the generated base string (`src/backend/js/expressions.js:1523`, `:3439`), although the checker types a package qualifier as `namespace` (`_type.kind === "namespace"`, read by `_renameIdentNode`, `src/backend/js/index.js:545`). Independently, both backends emit an imported member under its bare Go name (JS `_importedBoxRead(expr, jsBindingName(field))`; wasm `dequalifyBundledRefs` turns `a.X` into `Ident X`, then `emitIdent` tries `resolveLocal(ident.name)` first, `src/backend/wasm/emit-exprs.js:1835`), so an importer local of that name captures it.
| Area | Finding (got → Go) | Evidence |
|---|---|---|
| local named like member (F147a) | `X := 10; X++; a.X++; fmt.Println(X, a.X)` → js/both/wasm `12 12`, Go `11 2` | b3 L147a; **R:** same on all three |
| local named like package (F147b) | `{ var a struct{X int}; a.X = 3 }; fmt.Println(a.X, a.Get())` → js/both `3 3`, Go/wasm `1 1` | b3 L147b; **R:** L147b |
| param named like package | `func f(a struct{X int}) int { return a.X }; f(struct{X int}{5}), a.X` → js/both `1 1`, Go/wasm `5 1` | **R:** L147c |
| local func named like member | `Get := func() int { return 7 }; Get(), a.Get()` → js/both/wasm `7 7`, Go `7 1` | **R:** L147d |
| control | `for a := 0; a < 1; a++ {…}; a.X` → `0 1` everywhere | **R:** L147e |

### Root `js-name-by-spelling`
| Area | Finding (got → Go) | Evidence |
|---|---|---|
| value renaming (F11) | `func f[T any](x T) T { true := x; return true }` → js/both `-9223372036854775808`, Go/wasm `42`; the declaration is renamed `true$` but the `__vclone($z_T, true)` read is not | b1 L11; **R:** JS output |
| F11 siblings | `yield := x; return yield` (generic) → js/both `Unexpected strict mode reserved word`; `var true T = x` and a parameter `true T` → js/both `-9223372036854775808`; Go/wasm `43`/`44`/`45` | **R:** y/g, y/h, y/k |
| F11 controls | non-generic `true := x` (`int`) and `true := x` with `[]int` → correct everywhere | **R:** y/f, y/s |
| typed arrays (F77) | `func F[int32 any](x int32) []int32 { return []int32{x} }`, `make([]int32, 1)`, `[1]int32{x}` with `T=string` → js/both `0 0 0`, Go/wasm `ok ok2 ok3` (`isTypedArraySlice` / `typedArrayConstructorForElem`, `type-info.js:707`) | b2 L77; **R:** f077 |
| `toString` method (F124) | `func (s *S) toString() string`; `p.toString()` → js/both `{}`, Go/wasm `nilS` (`_genStructKeyString` emits `toString()`, `src/backend/js/index.js:1092`/`:1096`) | b3 L124; **R:** f124 |
| `toString` value receiver | `func (s S) toString() string { return "custom" }` on `S{A int}` → js/both `\u0001{"A":3}`, Go/wasm `custom`; struct map keys and `%v` correct (control) | **R:** f124b |

### Root `js-boxing-by-name`
| Area | Finding | Evidence |
|---|---|---|
| main repro (F150) | fixed (`9 1`) | b3 L150; **R:** orig |
| range expr of outer boxed scalar | `v := 1; q := &v; …; for _, v := range ps[v:] { p := &v; … }` (`ps []P`) → js/both `slice bounds out of range [[object Object]:3]`, Go/wasm correct | b4 L150c; **R:** c2 (passes when the loop var is not address-taken: c3) |
| nested scalar range var | → js/both `5`, Go `6` | b4 L150d; **R:** f150d |
| nested-block scalar in struct range | → js/both `5`, Go `7` | b4 L150e; **R:** e |
| map range + inner block | → js/both `2`, Go `3` | b4 L150f; **R:** f |
| controls | closure-local `x := "s"` beside boxed `x`; boxed param `v` in another function; block `a := 2.5` boxed beside outer `a int` → correct everywhere | **R:** f150g, f150h, f150i |

### Root `array-identity`
| Area | Finding | Evidence |
|---|---|---|
| whole-array field store via pointer (F107) | `h.M = v` in `setH(&h, …)`; `hs := h.M[:]` → js/both/wasm `[0 0]`, Go `[3 4]` (`_isStableStore`, `src/backend/js/statements.js:1177`; wasm field store replaces the array ref); generic `g.M = v` with `g *G[E]` same | b2 L107; **R:** f107 lines 1–2 |
| element store in callee | `setE(s [][2]int, v) { s[0] = v }` with `es := e[0][:]` → js/both/wasm `[0 0]`, Go `[9 1]` | **R:** f107 line 4 |
| controls | `*p = v` with `p *[2]int`, local `b = [2]int{…}`, `*m[1] = …` → correct everywhere | **R:** f107 lines 3, 5, 6 |
| `range` over `*[N]T` (F148) | `for i, v := range p { p[2-i] = v*10 }` → js/both/wasm `[30 20 10]`, Go `[100 20 10]` | b3 L148; **R:** f148 line 1 |
| `range &t.A` | same body over `&t.A` → js/both/wasm `[30 20 10]`, Go `[100 20 10]` | **R:** f148 line 4 |
| controls | `range b` (array copy, `[30 20 10]`), `range c[:]`, index-only `range` over nil `*[3]int` (no panic), value `range` over nil pointer panics → correct everywhere | **R:** f148 |

### Root `tp-slice-elem-ops`
| Area | Finding | Evidence |
|---|---|---|
| `append` to nil `S ~[]byte` (F125) | `doAppendTp(nilB, "hi")` → js `[260 305]`, both/wasm/Go `[4 49]` (plain `Array` instead of `Uint8Array`); `v []byte` form → js `[256 2]`, Go `[0 2]` | b3 L125; **R:** f125 lines 1–2 |
| `append(s, e)` with `S ~[]E` | `E=int32` → js `[2147483648]`, Go `[-2147483648]`; `E=byte` → js `[256]`, Go `[0]` (`both` correct) | **R:** f125 lines 3–4 |
| `copy` on `S ~[]St` (F126) | js/both `[{99} {2}] [{99} {2}]`, Go/wasm `[{1} {2}] [{99} {2}]` | b3 L126; **R:** f126 line 1 |
| generic `copy` of `[][1]int` | `cp[E any](dst, src []E)` → js/both `[[7]] [[7]]`, Go/wasm `[[1]] [[7]]` | **R:** f126 line 2 |
| generic `append(dst, src...)` of structs | `ap[E any]` with `E=St` → js/both `[{5}] [{5}]`, Go/wasm `[{1}] [{5}]` | **R:** f126 line 3 |

### Root `elided-ptr-nonstruct-lit` (`_genImplicitCompositeLit`, `expressions.js:3375`; wasm `emit-exprs.js:648`)
| Area | Finding | Evidence |
|---|---|---|
| `[]*[2]int{{1, 2}}` (F67) | js/both `Cannot read properties of undefined (reading '1')`, Go `2` | b2 L67a; **R:** f67 |
| `[]*[]int{{1, 2}}` (F67) | js/both `0`, Go `2` | b2 L67b |
| wasm (F68) | both forms → `internal compiler error: Unknown struct in CompositeLit` | b2 L67a/b wasm |
| siblings | `map[string]*M{"a": {"k": 3}}` (`type M map[string]int`) → js/both `0`; `[1]*[1]string{{"s"}}`, map key `map[*[1]int]int{{5}: 1}`, `[]*N{{6, 7}}` (`type N [2]int`) → js/both `Cannot read properties of undefined`; all four → wasm `Unknown struct in CompositeLit`; Go `3`/`s`/`5`/`7` | **R:** v1, v3, v4, v5 |
| controls | `[]*P{{4}}` (struct pointee) and explicit `&[2]int{1, 2}`, `&[]int{…}`, `&M{…}` → correct everywhere | **R:** v2, u/explicit |

### Root `map-incdec-wrap`
| Area | Finding | Evidence |
|---|---|---|
| `mu8["a"]++` (F109) | both `256`, Go/wasm `0` | b2 L109; **R:** f109 |
| `mi8["a"]--` (`int8` at -128) | both `-129`, Go/wasm `127` | **R:** f109 line 2 |
| controls | `mi[1] += 1`, `s[0]++`, `t.X++` (all `uint8`) → `0` on both; plain `js` packages do not wrap (by design) | **R:** f109 lines 3–5 |

### Root `append-growth` (Excluded, see matrix)
| Area | Finding | Evidence |
|---|---|---|
| `make([]complex128, 3)` + 1 (F143) | js/both cap `4`, Go/wasm `6` | b3 L143; **R:** f143 |
| `[][2]int` 1 then +2 (F144) | Go `4` when `z` stays on the stack, `3` when it escapes (`G = z` or `fmt.Println(cap(z), z)`); js/both `3`, wasm `4` | b3 L144; **R:** f144, f144esc, f144p |
| `append([]T{}, *new(T))` (F145) | Go `1 4 2` for `T=[]int,int,string` non-escaping, `1 1 1` escaping; js/both `1 1 1`, wasm `2 2 2` | **R:** f145, f145esc |
| one-at-a-time growth | 2000 `append`s to `[]int`: Go caps `4 8 … 848 1280 1792 2560`, js `1 2 3 … 2000` (cap == len), wasm `2 4 … 2048` | **R:** grow |
| aliasing after growth | `s := []int{1,2,3}; s = append(s, 4); t := append(s, 5); u := append(s, 6)` → `t[4]` js/both `5`, Go/wasm `6` | **R:** alias |

### Root `browser-func-values`
| Area | Finding | Evidence |
|---|---|---|
| reassignment scan shadowed (F70) | `fn := console.log; fn = other; if false { other := console.warn }` then `fn(x, arr)` → `int [9 2]` (unboxed, aliased), Go semantics `main.MyInt [1 2]` | specials L70 |
| cross-package `var Fn = console.log` (F69) | no longer reproduces (`main.MyInt [1 2]`) — removed from ledger | specials L69 |
| assign to `.d.ts` method (F155) | `cons.log = f` → `Invalid left-hand side in assignment` (`cons.log?.bind(cons) = …`) | specials L155 |
| `.d.ts` array of variadic funcs (F156) | `f([]any{"a","b"}...)` → host receives `[{"__sp":["a","b"]}]`, want `["a","b"]` | specials L156 |
| compare stored variadic browser fn (F157) | `a == interface{}(onEv), a != I(onEv), any(onEv) == a` → `false true false`; Go panics `runtime error: comparing uncomparable type func(...interface {})` (user decision: follow Go) | specials L157; **R:** Go-func analogue `fcmp` → Go panic, js/both `true` (no panic), wasm panic without type name |

---

## Approach

### 1. Architecture & Design Decisions
- **Package members by binding.** The checker already types a package qualifier `namespace`; the JS selector path tests `expr.expr._type?.kind === "namespace"` instead of `bundledPackages.has(base)` (L147b, L147c). For the flat namespace, the JS backend extends its existing collision renaming (`_classBindings` / `_bindingName`, `src/backend/js/index.js:508–559`: locals that would hide a package-level class get a `$` suffix) to the top-level value names of bundled packages, so an importer local `X` or `Get` becomes `X$`/`Get$` (F147a, L147d). On `wasm`, `dequalifyBundledRefs` tags the Ident it creates (`_pkgMember`), and one local-lookup helper used by `emitIdent` and the Ident store/address paths returns no local for a tagged Ident, so it resolves to the global.
- **Names by binding.** Typed-array element choice uses the resolved element type (a type parameter is never `int32`, F77); every read of a renamed binding goes through the same renaming, including the `__vclone`/type-parameter read paths (F11 and siblings); struct classes emit their `__sk` key method under an internal name, not `toString` (F124; `__sk`/fmt callers updated).
- **Boxing by declaration.** The checker already keeps one binding object per declaration (`Scope._bind`, `{ kind, type, node, local }`, `src/typechecker/types.js:1294`); `checkExpr` on an `Ident` stores it as `ident._decl` (new). `scanAddressTaken` collects declarations, not names, and `_boxedVars` readers test `ident._decl`, falling back to the name for synthetic Idents that lowering creates without a binding (F150).
- **Arrays in place.** Whole-array assignment to an addressable array (field, element, `*p`) copies element-wise into the existing array on JS (`__copyInto`) and `wasm` (`array.copy`), so slices taken earlier observe the store (F107). `range` over `*[N]T` (any pointer operand, incl. `&t.A`) reads elements through the pointer each iteration (Go semantics: the pointer is evaluated once, elements are not copied) on both backends (F148).
- **Type-parameter slices.** Generic `append`/`copy` dispatch on the instantiated element type (`__tz` factory): byte/typed-array element kinds allocate typed arrays; struct/array elements clone, in `copy` and in `append(dst, src...)` alike (F125, F126).
- **Elided pointers.** One shared rule (`src/backend/shared/elided-ptr.js`): an elided composite literal whose checked `_type` is `*T` is emitted as `&T{…}` for every `T` kind; each emitter builds a transient `UnaryExpr &` view of the literal (not stored in the AST) and hands it to its existing explicit `&T{…}` path, which already works on every target (F67, F68). No in-place AST rewrite: cached ASTs must stay unmutated (`test/unit/compiler/ast-reusability.test.js`; `src/lower/` returns side tables).
- **Browser functions.** A host function read from Go-typed storage (variable, slice element, `range` value, interface) is adapted once through a `WeakMap`-cached `__hva` adapter keyed by the host function, so every read returns the same adapter and passing it back to JavaScript unwraps to the host function. The reassignment scan uses `_decl` identity (F70). Assignment to a `.d.ts` method member emits a plain property store (F155). Slices of host functions stay unwrapped in memory (aliasing preserved); adaptation happens on element read (F156). A host function (raw or adapted) in an interface has an uncomparable `func` dynamic type, so `==`/`!=`/`switch` panic with Go's text through js-dynamic-types' `__ifeq` (F157).

### 2. Invariants & Safety Bounds
- `wasm` output changes only for F68, F107, F148 and package-member resolution (F147a, L147d).
- No extra allocation for non-address-taken locals; the adapter cache allocates once per host function.
- Parse-cache and package-cache ASTs are never mutated (elided pointers, `_pkgMember` tags only on the `wasm` link copy).

### 3. Edge Cases & Error Handling
- `range` over a nil `*[N]T` with a value variable panics as in Go; with only the index it does not dereference.
- Slices of different typed-array kinds in one generic body (`S ~[]byte`, `T ~string | ~[]byte`).
- A bundled member name that is also a JS reserved or class-collision name gets one suffix, not two (`_bindingName` composes).

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01).

### Phase 1: Package members by binding (root `pkg-member-by-spelling`)
- [x] Task 1.1: JS selector recognises a package qualifier by its `namespace` type, not `bundledPackages.has(base)` (L147b, L147c)
  - Files: `src/backend/js/expressions.js` (`:1523`, `:3439`)
  - Test: `test/unit/compiler/packages.test.js` — L147b, L147c on js/both/wasm
  - Done when: `3` then `1 1`, and `5 1`, on every target
- [x] Task 1.2: JS renames importer locals that collide with a bundled package's top-level value names through `_classBindings`/`_bindingName` (F147a, L147d)
  - Files: `src/backend/js/index.js`
  - Test: same file — F147a, L147d on js/both; L147e as control
  - Done when: js/both print `11 2` and `7 1`
- [x] Task 1.3: `wasm` resolves dequalified members to the global: `dequalifyBundledRefs` tags `_pkgMember`; one local-lookup helper skips locals for tagged Idents (read, store, `&`)
  - Files: `src/link/wasm.js`, `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit-stmts.js`
  - Test: same file — F147a, L147d on wasm
  - Done when: wasm prints `11 2` and `7 1`

### Phase 2: Local names by binding (root `js-name-by-spelling`)
- [x] Task 2.1: Every read of a renamed binding uses the renamed name, including type-parameter-typed reads (F11, `yield`, `var true T`, param `true T`)
  - Files: `src/backend/js/index.js`, `src/backend/js/expressions.js`
  - Test: `test/unit/types/generics.test.js` — F11 and the three siblings; non-generic `true := x` as control
  - Done when: js/both print `42`, `43`, `44`, `45`
- [x] Task 2.2: Typed-array choice uses the resolved element type (F77)
  - Files: `src/backend/js/type-info.js`, `src/backend/js/expressions.js`
  - Test: same file — F77 (`[]int32{x}`, `make`, `[1]int32{x}`)
  - Done when: js/both print `ok ok2 ok3`
- [x] Task 2.3: Struct key method moves off `toString` (F124, value-receiver sibling)
  - Files: `src/backend/js/index.js`, `src/backend/js/runtime.js`
  - Test: `test/unit/language/named-type-methods.test.js` — F124, value-receiver `toString`
  - Done when: `nilS` and `custom` on js/both; struct map keys and `%v` unchanged
- [x] Task 2.4: Shadowing comma-ok `var` and multi-value interface `var` declarations (folded 2026-12-08, PR #375)
  - Files: `src/backend/js/index.js` (`_definesShadowedRead` handles `d._commaOk` specs; `_varSpecValues` destructures multi-value tuple returns before wrapping each non-empty interface element in `__ifv(...)`)
  - Test: `test/unit/language/declarations.test.js` — `a := 10; m := map[int]int{10: 42}; { var a, ok = m[a]; fmt.Println(a, ok) }` → `42 true`, and `a := 10; { var a, b I = pairS(a); fmt.Println(a.Val(), b.Val()) }` → `pairS(a)` field values on js/both/wasm
  - Done when: both programs match Go on js, both, and wasm with no TDZ `ReferenceError` or nil-pointer panic

### Phase 3: Boxing by declaration (root `js-boxing-by-name`)
- [x] Task 3.1: `ident._decl` = the checker's scope binding object; `scanAddressTaken` collects declarations (name fallback for Idents without `_decl`)
  - Files: `src/typechecker/expressions.js` (sets `_addressTaken`; add `_decl`), `src/typechecker/types.js` (`Scope` lookup returns the binding), `src/lower/boxing.js`
  - Test: `test/unit/language/pointers.test.js` — F150 sibling c and d
  - Done when: both print Go's output on js/both
- [x] Task 3.2: `_boxedVars` producers and readers in the JS emitter key on the declaration (F150 e, f and the original repro as control)
  - Files: `src/backend/js/index.js` (`_scanAddressTaken`, `:1576`), `src/backend/js/statements.js`, `src/backend/js/expressions.js` (also `templ.js`'s 3 reads and `src/lower/index.js:63` if they still pass names)
  - Test: same file — F150 e, f; controls f150g/h/i
  - Done when: all five F150 programs and the controls match Go

### Phase 4: Type-parameter slice element operations (root `tp-slice-elem-ops`)
- [x] Task 4.1: Generic `append` allocates by the instantiated element kind (typed arrays for byte/int kinds) (F125, `S ~[]E` siblings)
  - Files: `src/backend/js/runtime.js`, `src/backend/js/expressions.js`
  - Test: `test/unit/types/generics.test.js` — F125 (string and `[]byte` sources), `app1` with `E=int32`/`byte`, via `assertJsTargetsOutput`
  - Done when: js prints `[4 49]`, `[0 2]`, `[-2147483648]`, `[0]`
- [x] Task 4.2: Generic `copy` and `append(dst, src...)` clone struct/array elements via the element factory (F126, siblings)
  - Files: `src/backend/js/runtime.js`, `src/backend/js/expressions.js`
  - Test: same file — F126, `cp` over `[][1]int`, `ap` over `[]St`
  - Done when: js/both print `[{1} {2}] [{99} {2}]`, `[[1]] [[7]]`, `[{1}] [{5}]`

### Phase 5: Arrays in place and map inc/dec (roots `array-identity`, `map-incdec-wrap`; shared store emission in `statements.js`)
- [x] Task 5.1: Whole-array stores into addressable arrays (field, element) copy in place on JS and `wasm` (F107, generic and element siblings)
  - Files: `src/backend/js/statements.js`, `src/backend/wasm/emit-stmts.js`
  - Test: `test/unit/language/value-semantics.test.js` — f107 (all six lines), all targets
  - Done when: `[3 4] [5 6] [7 8] [9 1] [2 3] [4 4]` on js/both/wasm
- [x] Task 5.2: `range` over `*[N]T` iterates the pointee live on JS and `wasm` (F148, `range &t.A`)
  - Files: `src/backend/js/statements.js`, `src/backend/wasm/emit-stmts.js` (`emitRangeForStmt`, `:2385`)
  - Test: `test/unit/language/loops.test.js` — f148 (incl. nil-pointer lines), all targets
  - Done when: `[100 20 10]` for both pointer forms everywhere; `range b` stays `[30 20 10]`
- [x] Task 5.3: `m[k]++`/`--` apply strict wrapping in `both` (F109, `int8 --`); plain stores through nil pointer targets (`p[0] = fi()`, `both`-target `ps.A = fi()` / `ps.Arr = fa()`) evaluate RHS before nil-dereference panic; copying an anonymous struct embedding a qualified generic struct (`struct{ pkga.G[int]; F float64 }`) clones the embedded value (folded 2026-12-02)
  - Files: `src/backend/js/statements.js`, `src/backend/js/expressions.js` (`getTypeName` / `_anonCloneFields`)
  - Test: `test/unit/language/int64.test.js` — f109 on both; `test/unit/language/value-semantics.test.js` — nil pointer store order (`fi` runs before panic) and `paramG(a)` prints `99 1 1` on js/both
  - Done when: all match Go; controls unchanged

### Phase 6: Elided pointer literals (root `elided-ptr-nonstruct-lit`)
- [x] Task 6.1: Shared rule + JS: an elided `{…}` with `_type` `*T` goes through the explicit `&T{…}` path for every `T` (F67, siblings), and `_markStructKeys` unwraps pointer types so reserved JS field names in elided `*Struct` literals (`[]*JS{{eval: 10, undefined: 30}}`) are not mis-renamed (folded 2026-12-02, PR #370)
  - Files: `src/backend/shared/elided-ptr.js` (new), `src/backend/js/expressions.js` (`_genImplicitCompositeLit`; drop struct-only branch), `src/backend/js/index.js` (`_markStructKeys`)
  - Test: `test/unit/types/elided-literals.test.js` — both F67 forms + v1, v3, v4, v5 + `[]*JS{{eval: 10, undefined: 30}}` (`10 30`) on js/both; v2 as control
  - Done when: js/both print `2`, `2`, `3`, `s`, `5`, `7`, and `10 30`
- [x] Task 6.2: `wasm` composite-literal emission uses the same rule (F68)
  - Files: `src/backend/wasm/emit-exprs.js` (`:630–650`)
  - Test: same file — the same programs on wasm
  - Done when: same output on wasm, module validates, no `Unknown struct in CompositeLit`

### Phase 7: Browser function values (root `browser-func-values`)
- [x] Task 7.1: Reassignment scan for stored browser functions keys on `_decl` (F70)
  - Files: `src/typechecker/host-func.js`, `src/backend/js/expressions.js`
  - Test: `test/unit/types/browser-globals.test.js` — F70 both repros
  - Done when: `main.MyInt [1 2]`
- [x] Task 7.2: Cached `__hva` adapter on every read from Go-typed storage; slices of host functions stay unwrapped (F156)
  - Files: `src/backend/js/runtime.js`, `src/backend/js/expressions.js`
  - Test: same file — F156 (`["a","b"]`), the generic `run(hs, …)` form, and an aliasing check (a write through one slice is seen through its alias)
  - Done when: host receives `["a","b"]` in both forms; aliasing preserved
- [x] Task 7.3: Assignment to a `.d.ts` method member emits a plain store (F155)
  - Files: `src/backend/js/statements.js`
  - Test: same file — F155 prints `go 2`
  - Done when: no syntax error and the Go closure is called
- [x] Task 7.4: A host function in an interface compares as an uncomparable `func` (F157); document Excluded `append` growth and the panic. Needs js-dynamic-types Phase 2 merged
  - Files: `src/backend/js/runtime.js` (`__ifeq` func classification, only if js-dynamic-types does not already cover host functions), `docs/go-compatibility.md` (`cap()` row `:326`: JS `cap == len` after growth, `wasm` doubling, gc's escape-dependent caps; browser-function comparison)
  - Test: same file — F157 `a == interface{}(onEv)`, `a != I(onEv)`, `switch a { case I(onEv): }` each under `recover()` print `runtime error: comparing uncomparable type func(...interface {})`
  - Done when: all three panic with that text; docs state both differences
- [x] Task 7.5: Maps keyed by `.d.ts` namespace/interface object types preserve object identity instead of coercing keys to strings (folded 2026-12-08, PR #391)
  - Files: `src/backend/js/expressions.js`, `src/backend/js/runtime.js`
  - Test: `test/unit/types/browser-globals.test.js` — `m := map[Plain]string{plainObj: "v"}; fmt.Printf("%v\n", m)` prints `map[[object Plain]:v]` (and two distinct `dom.Element` keys stay distinct in `map[dom.Element]string`)
  - Done when: `.d.ts` object map keys do not coerce to strings or collide across distinct host objects
