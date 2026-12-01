# Checker: Scopes, Method Sets & Generics — Design Plan

**Version:** v2.1.0  
**Status:** Draft  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user). Origin PRs #253, #258, #259, #264, #289, #290, #297, #299, #318, #329, #338, #339, #340, #342, #343, #348, #349. Phase 5 reverses the 2.0.0 rule that rejected function-local generic types (pre-release-fixes Task 1.2): Go 1.26 accepts them (probe below). Also unblocks F113, listed in [wasm-backend-fixes-plan.md](wasm-backend-fixes-plan.md) Related.  
**Release note:** The compiler now follows Go's scope rules for names that shadow types, imports and packages, enforces every kind of type-parameter constraint, and accepts more valid Go: methods promoted through structs declared inside functions and through anonymous structs, renamed receiver type parameters, constraint methods inside generic methods, instantiated generic aliases as conversions, and generic types declared inside functions. Code that used a variable or constant as if it were the type it shadows, or declared a package-level name that an import in the package already uses, is now a compile error, as in Go.

---

## Goal

Close the checker gaps where GoFront accepts invalid Go or rejects valid Go around names, scopes, method sets and generics. Each root is one decision made in one shared helper (checker, pre-checker rename, parser or embed-stub lowering); fix it there so every caller agrees.

**Done means:**
- Every invalid-Go row (incl. the review-audit siblings) fails with Go's diagnostic substring (`assertErrorContains`) in its task's `Test:` file; every valid-Go row prints Go's output on `js`, `both`, `wasm` via `assertOutput` (`targets: ["js", "both", "wasm"]`).
- One fixture per root under `test/unit/fixtures/conformance/{reject,accept}/` (run by `test/unit/types/conformance.test.js`), with `npm run conformance:go` reporting 0 new baseline lines.
- `npm test`, `npm run check` (examples type-check), `npm run test:e2e` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `type-name-scope`: a type-position name resolves through the scope chain; a nearer value binding makes it "not a type" (`resolveTypeNode`, `src/typechecker/resolve.js:288`; pre-checker rename mirror `isTypeRef`, `src/lower/local-types.js:428`; package-level array-length folding `_foldArrayLen` `resolve.js:637` / `_constConversionTarget` `constants.js:419`) | F12, F81, F93, F101, S-name1–S-name3, R-name1–R-name7 | |
| **In scope: core** | Root `package-file-scope`: a package-level declaration vs a file-scoped import name (any file, any import spelling); predeclared `error` as a method-expression base | F58, F62, F121, R-pfs1–R-pfs4 | |
| **In scope: core** | Root `method-sets-identity`: promoted methods for every struct type (local named and anonymous, checker + both backends; Phase 3), embedded interface literals and defined pointer identity (Phase 6) | F13, F50, F52, F119, R-ms1–R-ms7 | |
| **In scope: core** | Root `constraint-satisfaction`: one type-set based `satisfies` for every constraint kind and every type argument kind (incl. type parameters, and a type parameter used as a constraint); a type-parameter comparison operand assignable to the other operand; receiver type parameters bind with their constraints | F18, F75, F82, F138, F139, F141, F142, R-con1–R-con8 | |
| **In scope: core** | Root `generic-expr-forms`: instantiated generic aliases as expressions; type-parameter conversions on every target; function-local generic types | F15, F104, L113-local-generics (new), R-gx1–R-gx4 | |
| **Excluded: deferred** | Dot-import of a stdlib package colliding with a package-level name (`import . "strings"; func ToUpper`) | `dot-import of 'strings' is not supported` today | Stdlib dot-imports are rejected before the collision rule applies; user-package dot imports keep pre-release-fixes P3 rules |
| **Excluded: runtime / platform** | `chan` types in constraints or parameters | `func f(s chan int)` | No goroutines/channels (no-runtime principle); parser keeps its clear error |
| **Excluded: deferred** | Diagnostic wording for these errors beyond the Go substring | `in call to G, T (type U) does not satisfy I (missing method M)` full text | Owned by [diagnostic-text-2-plan.md](diagnostic-text-2-plan.md) |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01) via `.probes/harness.mjs` (`runProgram` on `js`/`both`/`wasm` + `go run`, Go 1.26.11). "accepted" = all three GoFront targets compile. F-IDs are `plans/follow-ups.md` line numbers at that commit; S-rows are new sibling probes.

### Root `type-name-scope`
Root: `resolveTypeNode` `TypeName` consults the scope only for `typeParam`/`aliasArg` bindings, then falls through to `BASIC_TYPES` and package types, so a nearer variable, constant or function of the same name never shadows the type.

| Area | Finding (GoFront → Go) | Evidence |
|---|---|---|
| type switch case (F12) | `int := 1; switch any(1).(type) { case int: }` accepted → `int (local variable) is not a type` | b1 L12 |
| var decl (F81) | `int32 := 1; var x int32 = 2` prints `2 1` → `int32 (local variable) is not a type` | b2 L81 |
| switch-init shadow, lowering (F93) | `func a() { type P int; … }; func b() { type P int; var v any = 1; switch P := 5; v.(type) { case P: _ = P } }` prints `1` → `P (local variable) is not a type`. Root: `renameLocalTypes` runs in `compiler.js` (`mangleLocalTypes`, `:1035`) **before** the checker, and `isTypeRef` (`local-types.js:428`) consults `values` only for `Ident`, so `case P` (a `TypeName`) is renamed to the other function's local type and the checker never sees `P`. Without `func a`: `Unknown type 'P'` (wrong text, same root as Task 1.1) | b2 L93; review re-probe `rvcgs/c/f93exact`, `b/f93x`, `b/f93y` (`if P := 5; … { var x P }` same) |
| package-level func `int` in array length (F101) | `func int(x float64) float64; type A [int(5)]float64` accepted → `array length int(5) (value of type float64) must be constant` | b2 L101 |
| constant shadows type (S-name1) | `const int32 = 1; var x int32` accepted → `int32 (constant) is not a type` | sib S-name1 |
| local var shadows named type (S-name2) | `T := 1; var x T` accepted → `T (local variable) is not a type` | sib S-name2 |
| `string := "a"; []string{}` (S-name3) | accepted → `string (local variable) is not a type` | sib S-name3 |
| control | type param spelled `int` (F57) now prints `2.5` | b1 L57 |

### Root `package-file-scope`
| Area | Finding | Evidence |
|---|---|---|
| decl vs file import (F58) | `b.go: func strings()`, `a.go: import "strings"` compiles and prints `A` → `strings already declared through import of package strings` | b1 L58 |
| type named like import (F62) | `import "gofront/fetch"; type fetch int; func g(r fetch.Response)` → `'fetch' imported and not used`. **Ledger expectation corrected in review**: the ledger wanted `0 errors`, but Go rejects this shape (`import "strings"; type strings int` → `strings already declared through import of package strings ("strings")`, scratch `go build`, Go 1.26.11). F62 is the same-file form of F58: same root, same fix, and `_useQualifiedTypeName` (`resolve.js:550`) needs no change | b2 L62; review `rvcgs/mf.mjs` f62, scratch `go build` |
| type param as constraint (F82) | `type Box[T T] struct{}` accepted → `cannot use a type parameter as constraint`. Moved in review to root `constraint-satisfaction` (Task 4.1): it is a constraint-kind decision, not file scope | b2 L82 |
| `error.Error(err)` (F121) | `invalid use of error (built-in) in selector expression` (`expressions.js:1235`, before `_checkMethodExprSelector` `:1100`) → `boom` | b3 L121 |

### Root `method-sets-identity`
Root (review): `_promoteEmbeddedMethods` (`src/typechecker/index.js:1357`) runs `_promoteEmbeddedInto` only over `this.types` (package-level named types and generic instances); local named and anonymous struct types never get promoted methods, so selectors (`_fieldTypeStruct`, `resolve.js:1949`) and `implements` (`assignability.js:2005`, reads `.methods`) both miss them. Backends: JS gives promoted methods only to named classes (`computeEmbeddedStubs`, `src/lower/embedding.js:90`, used by `backend/js/index.js:1297` and `lower/index.js:127`); an anonymous struct is a plain object. Feasibility probe `rvcgs/promo.mjs` (checker patched to promote on lookup): F13 then prints `12` on js/both/wasm; F119 then fails `s.Inc is not a function` (js/both) and wasm ICE `Unknown field 'Inc' on struct '__anon_struct_…'` (`backend/wasm/emit-exprs.js:804`), so anonymous structs need backend work (user decision in review: in scope, Tasks 3.2/3.3).

| Area | Finding | Evidence |
|---|---|---|
| local struct embedding package struct (F13) | `type Sub struct{ Base }` in `main`; `s.Get()` → `No field 'Get' on Sub` → `12` | b1 L13 |
| anonymous struct embedding (F119) | `var s struct{ Num }; s.Inc()` → `No field 'Inc' on struct{Num}` on js/both/wasm → `1` | b3 L119, b4 L119b |
| interface embedding `interface{}` (F50) | `type E interface { interface{} }; x.(E)` → `cannot use type E outside a type constraint` (`resolve.js:494`) → `1`. Root (review): the **parser**: `parseInterfaceType` (`src/parser/types.js:368`) turns every non-`IDENT` element into a one-term `UnionConstraint`, so an embedded interface literal becomes a type-set term (AST probe `rvcgs/ast.mjs`). Named `Empty`/`any` embeds pass (controls) | b1 L50 |
| distinct defined pointers (F52) | `type P1 *int; type P2 P1; var b P2 = a` accepted → `cannot use a (variable of pointer type P1) as P2 value`. Root (review): `assertAssignable`'s pointer branch (`assignability.js:1137`) compares only the base types, never whether both pointers are distinct defined types | b1 L52 |

### Root `constraint-satisfaction`
Root: `_checkConstraint` (`resolve.js:1739`) handles only `comparable`, `UnionConstraint` and interface constraints; a plain type constraint (`[T X]`, `[U []T]`) is never checked, and a type-parameter argument is not checked against the callee's type set (`_checkTypeArgConstraints`, `expressions.js:2386`). Receiver type parameters are bound by name from the type declaration, without their constraint (`b.V.Foo` fails) and without renaming (`Box[U]`).

| Area | Finding | Evidence |
|---|---|---|
| exact-type constraint on type (F138) | `type S[T any, U []T]; var x S[int, []string]` accepted → `[]string does not satisfy []int` | b3 L138 |
| non-interface constraint on func (F141) | `func Show[T X](v T); Show(Y(1))` accepted → `T (type Y) does not satisfy X` | b3 L141 |
| type-param arg vs type set (F142) | `IdA[T ~int]` called from `IdB[T ~string]` accepted → `T (type T) does not satisfy ~int` | b3 L142 |
| tp `==` mismatched type (F18) | `func f[T comparable](a T, b error) bool { return a == b }` accepted on js/both; wasm ICE `mismatched types int and error` → `mismatched types T and error`. Root (review): not constraint satisfaction but `_matchTypeParamOperands` (`assignability.js:213`): a comparison whose other operand is any interface returns true at `:227` without asking whether the type parameter is assignable to it (`_typeParamAssignable`, which already rejects `var e error = a`) | b1 L18; review `rvcgs/d/*` |
| constraint methods in generic method (F139) | `func (b Box[T]) M() { b.V.Foo() }` with `T I` → `b.V.Foo undefined` → `foo` | b3 L139 |
| renamed receiver tp (F75) | `func (b Box[U]) M() U` → `Unknown type 'U'` → `3` | b2 L75 |
| controls | `G(u)` with `U any` vs `T I`; `Box[U]` with `U ~string` vs `T ~int` — both rejected as in Go | sib S-con1, S-con2 |

### Root `generic-expr-forms`
| Area | Finding | Evidence |
|---|---|---|
| alias instantiation conversion (F15) | `Alias[int](b)` → `Alias (type) is not an expression` → `{5}` | b1 L15 |
| nested instantiation type arg (F146) | moved 2026-12-01 to [parser-type-syntax-plan.md](parser-type-syntax-plan.md) Task 1.1 (same expr→type conversion as its bracket-list classifier; user decision in `/bs-plan review`) | b3 L146 |
| tp slice → `*[2]int` (F104) | `(*[2]int)(s)` with `S ~[]int` → js `2`; both/wasm `cannot convert []int (in S) to type *[2]int` → Go `2`. On `wasm`/`both`, `(*[N]T)(s)` is a documented restriction; the type-parameter form must give that same restriction error, not a bogus conversion error | b2 L104 |
| function-local generic type (new) | `func main() { type Box[T any] struct{ V T }; fmt.Println(Box[int]{3}) }` → all targets `function-local type cannot have type parameters` (`src/typechecker/index.js:1466`) → Go 1.26 `{3}` (also with `go 1.25` in `go.mod`) | b4 L113b, scratch `go run` |
| local generic func type shadowing (F113) | blocked by the row above (now rejected at the declaration); after Phase 5 must print `false true false` on every target | b3 L113 |
| local generics with the rejection removed (review) | Probe `rvcgs/lg.mjs` (`_rejectLocalGeneric` → false): JS class emission already works (`type L[T any] []T` prints `2` on all targets; `x.(Box[string])` prints `s true` on js/both; F113 prints `false true false` on js/both). Still failing: `fmt.Println(Box[int]{3})` and `%v`/`%+v` print `<nil>` on js/both/wasm (no `fmt` formatter for a local generic instance; non-generic local `Box{3}` prints `{3}`); `%T` prints nothing on js; capture of an outer type param (`func g[T any]() { type L[U any] struct{ t T; u U } }`) → checker `Unknown type 'T'`; wasm struct instances and F113 → invalid module (`struct.new[0] expected type …`) | review `rvcgs/b/l113*`, `b/f113` |

---

### Review audit (2026-12-01): sibling paths
Re-probed on `main` `5dd68224` (no `src/` change since `51365840`) via `.probes/rvcgs/h.mjs` (`runProgram` js/both/wasm + `go run`, Go 1.26.11). Every F/S row above still reproduces. New failing siblings, by root:

| Area | Finding (GoFront → Go) | Evidence |
|---|---|---|
| R-name1 parameter | `func f(T int) { var x T }` with package `type T` → prints `0` → `T (parameter) is not a type` | `rvcgs/a/sn4_param` |
| R-name2 result | `func f() (T int) { var x T }` → `0` → `T (result variable) is not a type` | `c/m_result` |
| R-name3 package var | `var int = 3; var x int` → `0` → `int (package-level variable) is not a type` | `a/sn7_pkgvar` |
| R-name4 composite literal | `T := 1; T{A: 1}` → `{1} 1` → `T (local variable) is not a type` | `a/sn8_composite` |
| R-name5 func signature | `T := 1; var f func(T)` → accepted → same | `a/sn6_sig` |
| R-name6 type arg / `make` | `int := 2; id[int](3)` and `make([]int, 1)` accepted → `int (local variable) is not a type` | `c/m_typearg`, `c/m_newmake` |
| R-name7 wording | local `const T = 1; var x T` and package `func T(){}; var x T` → `Unknown type 'T'` → `T (constant) is not a type` / `T (function) is not a type` | `c/m_pkgconst_named`, `c/m_pkgfunc` |
| control | `T := func(x int) int {…}; T(2)` prints `2` (value call, not a type use) | `a/sn5_conv` |
| R-pfs1 same file | `import "strings"; func strings()` (one file) → `func() string has no field or method 'ToUpper'` → `strings already declared through import of package strings` | `rvcgs/mf.mjs` f58_same |
| R-pfs2 type / var | `b.go: type strings int` / `var strings = 1` vs `a.go: import "strings"` → bogus selector error in `a.go` → Go's `already declared through import` at `b.go` | `mf.mjs` f58_type, f58_var; scratch `go build` |
| R-pfs3 alias | `import s "strings"; func s()` → selector error → `s already declared through import of package strings` | `mf2.mjs` alias |
| R-pfs4 method value | `f := error.Error` → `invalid use of error (built-in)` → `x` | `b/f121b_val` |
| control | a local `strings := 1` in another file of the package compiles | `mf.mjs` f58_unusedfile |
| R-ms1 `struct{ *Base }` | `s.Get()` → `No field 'Get' on struct{*Base}` → `7` | `b/f13c_ptr` |
| R-ms2 interface | `var g G = struct{ Base }{…}` → `struct{Base} does not implement G` → `4` | `b/f13d_iface` |
| R-ms3 two local levels | `type Mid struct{ Base }; type Top struct{ Mid }` (both local) → `No field 'Get' on Top` → `9` | `b/f13e_local2` |
| R-ms4 method value | `f := s.Get` on `struct{ Num }` → `No field 'Get'` → `5` | `b/f119b_methodval` |
| R-ms5 iface literal with methods | `type F interface { interface{ M() } }; var f F = X{}` → `cannot use type F outside a type constraint` → `m` | `e/f50d_methods` |
| R-ms6 iface literal in union | `interface{ interface{ M() } \| int }` accepted → `cannot use interface{M()} in union (interface{M()} contains methods)` | `e/f50e_union_ok` |
| R-ms7 pointer arg | `type P2 P1; func g(p P2); g(a)` with `a P1` accepted → `cannot use a (variable of pointer type P1) as P2 value in argument to g` | `b/f52b_assign` |
| controls | package-level `type Sub struct{ Base }` prints `12`; `interface{ Empty }`, `interface{ any }` print `1`; `var b *int = a` (`a P1`) prints `true` | `b/f13b_pkg`, `b/f50b_named`, `b/f50c_any`, `b/f52c_ctrl` |
| R-con1 `switch` case | `switch a { case b: }` (`T comparable`, `b error`) accepted on js, wasm ICE → `invalid case b in switch on a (mismatched types error and T)` (`_checkCaseComparison`, `statements.js:908`, goes through `binaryResultType`) | `b/f18c_switch` |
| R-con2 other interface | `a == b` with `b fmt.Stringer` accepted, wasm ICE → `mismatched types T and fmt.Stringer` | `d/f18i_iface_tp` |
| R-con3 explicit instantiation | `func G[T any, U []T]`; `G[int, []string](nil)` accepted → `[]string does not satisfy []int` | `b/f138b_func` |
| R-con4 generic type, plain constraint | `type B[T X] struct{}; var b B[Y]` accepted → `Y does not satisfy X` | `b/f141b_type` |
| R-con5 func type-param constraint | `func F[T any, U T]()` accepted → `cannot use a type parameter as constraint` | `b/f82b_func` |
| R-con6 pointer receiver rename | `func (b *Box[U]) M() U` → `Unknown type 'U'` → `3` | `b/f75b_ptr` |
| R-con7 two renamed params | `func (p Pair[A, B]) Swap() Pair[B, A]` (`K comparable`) → `Unknown type 'B'` → `B does not satisfy comparable` (renamed params keep their constraints) | `b/f75c_two` |
| R-con8 constraint method, ptr recv | `func (b *Box[T]) M() { b.V.Foo() }` → `b.V.Foo undefined` → `foo` | `b/f139b_ptr` |
| controls | `a != b` with `b int` rejected with Go's text; `a == b` with `b any` prints `true`; `var e error = a` rejected; `IdA[T ~int\|~int8]` from `IdB[T ~int]` prints `3`; `A[T]` with `T ~string` vs `~int` rejected; `A(v)` with `S` method constraint rejected | `b/f18b_neq`, `d/f18e_any_ok`, `c/f18d_assign`, `b/f142c_ctrl_ok`, `b/f142b_type`, `b/f142d_methods` |
| R-gx1 alias method expr | `Alias[int].Get(B[int]{6})` → `Alias (type) is not an expression` → `6` | `b/f15d_method` |
| R-gx2 local generic `fmt` | see the "rejection removed" row: `<nil>` for `%v` of a local generic struct on all targets | `b/l113f_print_v` |
| R-gx3 local generic capture | outer type param in a local generic type → `Unknown type 'T'` | `b/l113c_capture` |
| R-gx4 local generic `%T` | `%T` of `Box[string]` prints nothing on js → `main.Box[string]` | `b/l113d_method_any` |
| controls | `x.(Alias[int])` and `Alias[int]{5}` print Go's output; `[2]int(s)` with `S ~[]int` prints `[1 2]`; non-generic `(*[2]int)(s)` gives the documented `wasm` restriction | `b/f15b_typearg`, `b/f15c_lit`, `b/f104b_arr`, `b/f104c_nongen` |

---

## Approach

### 1. Architecture & Design Decisions
- **Scope-first type names.** `resolveTypeNode` (`TypeName`) asks `scope.lookupObject(name)` first. Scope bindings already carry a kind (`Scope._bind`, `src/typechecker/types.js:1294`: `var`/`const`/`func`/`builtin`/`pkg`/`type`). If the nearest binding is a value (`var` not holding an `aliasArg`, `const`, `func`), report Go's `X (<kind>) is not a type`, with `<kind>` one of `local variable`, `parameter`, `result variable`, `package-level variable`, `constant`, `function`. `var` has no sub-kind today, so `Scope.define`/`defineLocal` callers pass one (params `index.js:1881,2115,2151`, results `_injectNamedReturns`, package vars `index.js:245,775`). Every type position (composite-literal type, type args, `make`, func signatures) goes through `resolveTypeNode`, so one check covers R-name1–R-name7.
- **Pre-checker local-type renaming.** `renameLocalTypes` runs before the checker (`compiler.js:1035`), so it cannot use checker bindings. `isTypeRef` (`local-types.js:428`) applies the same `values` shadowing to `TypeName` as to `Ident`; a nested local `TypeDecl` removes its name from `values` for the rest of its block. The checker then sees the unrenamed `P` and reports it via the rule above. Package-level array lengths fold after package `func`/`var` names are bound.
- **File scope.** `addDefinitions` (`src/typechecker/index.js:219`) records every file's import names (default name or alias) and rejects a package-level `func`/`type`/`var`/`const` of the same name in any file of the package, reported at the declaration (`X already declared through import of package P`). This covers F58, F62 (Go rejects it; ledger expectation corrected) and R-pfs1–R-pfs3. The built-in selector check (`expressions.js:1232`) lets `error` through when the selector names a method of `error` (method expression and method value).
- **Method sets.** One promotion entry point: every struct type the checker resolves (local `TypeDecl`, `StructType` literal, package-level ones in `_promoteEmbeddedMethods`) gets `_promoteEmbeddedInto` with inner embeds promoted first, so selectors and `implements` agree. Backends (JS and `wasm`) reach a promoted method of an anonymous struct through its embed path (`s.Num.Inc()`, `&s.Num` for pointer methods, method values bound to the embedded value). An anonymous struct value converted to an interface carries its promoted methods: JS reuses `computeEmbeddedStubs` keyed by struct type instead of type name, and `wasm` reuses the same lowering stubs (`lower/index.js:127`). Interface elements: a single non-`~` interface-literal term is an embed (`parseInterfaceType`); an interface with methods inside a multi-term union is rejected (Go's text). Assignability between pointer types: two distinct defined pointer types are not assignable; one defined and one literal with identical underlying types still is.
- **Constraints.** New `typeSet(constraint)` returns `{ methods, terms | all, comparable }`; `satisfies(typeArg, constraint)` checks every constraint kind, and for a type-parameter argument checks `typeSet(arg.constraint) ⊆ typeSet(constraint)`. A constraint that resolves to a type parameter has no type set and is rejected at the declaration (F82, R-con5). `_checkConstraint`, `_checkTypeArgConstraint` (`resolve.js:1066`) and `_checkTypeArgConstraints` call it. Method receivers bind their own spelled type-parameter names to the declared type's parameters positionally, with the declared constraints, through one helper used by both binding sites (`_buildCollectFuncScope` `index.js:1670`, `_injectGenericReceiverTypeParams` `index.js:2196`). Comparisons: `_matchTypeParamOperands` (`assignability.js:227`) accepts an interface operand only when the type parameter is assignable to it (`_typeParamAssignable`), so `==`, `!=` and `switch` cases are rejected in the checker before monomorphisation.
- **Generic expressions.** Instantiation expressions are accepted wherever a conversion, method expression or type argument is, including aliases (nested instantiations as type arguments: parser-type-syntax Task 1.1). Function-local generic types are allowed: `_rejectLocalGeneric` (`index.js:1463`) goes away, and a local generic declaration resolves its type parameters in a scope whose parent is the enclosing function scope, so outer type parameters are visible. JS class emission already handles them (review probe); `fmt` formatters and `%T` names are generated for local generic instances (`src/lower/fmt-formatters.js`). `wasm` monomorphises them inside the enclosing function. That shares the function-scoped instance mechanism of wasm-backend-fixes Phase 1 Task 1.2, so that task lands first.

### 2. Invariants & Safety Bounds
- `example/` and `stdlib/` still type-check (run by `npm run check`).
- No new acceptance of invalid Go: every relaxation (F13, F15, F50, F75, F119, F121, F139, local generics) has a Go-run control.

### 3. Edge Cases & Error Handling
- A local variable shadowing a type inside a generic body that also uses the type parameter of the same spelling.
- Generic alias arguments are bound with `Scope.define` (kind `var`, type `{ kind: "aliasArg" }`, `expressions.js:3018`, `resolve.js:1258`): they are types, never "not a type".
- `x := 1; { type x int; var y x }`: the inner local type shadows the value again, both in the checker and in `isTypeRef`'s `values`.
- A value named like a type used as a call (`T := func(int) int {…}; T(2)`) stays a call, not a conversion (control `sn5_conv`).
- Anonymous-struct promotion: an ambiguous promotion at the same depth stays an error, and `%T`/`==`/map keys of the anonymous struct keep its structural identity (no synthesized named type leaks into `%T`).
- `parseInterfaceType` is also changed by parser-type-syntax (`src/parser/types.js`); whichever plan lands second rebases.
- Dot-imported names vs package-level declarations (keep pre-release-fixes P3 identity rules).
- Local generic types capturing outer type parameters (`func g[T any]() { type L[U any] struct{ t T; u U } }`).

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01); tightened by `/bs-plan review` (2026-12-01). Every task also adds one fixture per fixed row under `test/unit/fixtures/conformance/{reject,accept}/` (Done means 2). Valid-Go `Test:` rows run on `js`, `both`, `wasm`.

### Phase 1: Type names resolve through scope (root `type-name-scope`)
- [ ] Task 1.1: `resolveTypeNode` reports a nearer value binding as Go's `X (<kind>) is not a type`; `var` bindings record their sub-kind (param/result/local/package) (F12, F81, S-name1–S-name3, R-name1–R-name7)
  - Files: `src/typechecker/resolve.js`, `src/typechecker/types.js` (`Scope`), `src/typechecker/index.js` (param/result/package-var binders)
  - Test: `test/unit/types/shadowing.test.js`: the 15 rejected programs with Go's substrings (`local variable`, `parameter`, `result variable`, `package-level variable`, `constant`, `function`); controls F57 (`2.5`) and `sn5_conv` (`2`)
  - Done when: all rejected with Go's text; controls print; `npm run check` (examples) passes
- [ ] Task 1.2: `isTypeRef` applies `values` shadowing to `TypeName`; a nested local `TypeDecl` re-shadows (F93)
  - Files: `src/lower/local-types.js`
  - Test: same file: F93 exact (with `func a`), the `if P := 5; … { var x P }` form, and `x := 1; { type x int; var y x }` still compiles
  - Done when: F93 forms report `P (local variable) is not a type`
- [ ] Task 1.3: Package-level array lengths fold with package names bound (F101)
  - Files: `src/typechecker/resolve.js`, `src/typechecker/constants.js`
  - Test: `test/unit/types/array-length.test.js`: F101
  - Done when: rejected with `must be constant`

### Phase 2: Package and file scope (root `package-file-scope`)
- [ ] Task 2.1: Reject a package-level declaration whose name is an import name of any file in the package (F58, F62, R-pfs1–R-pfs3)
  - Files: `src/typechecker/index.js`
  - Test: `test/unit/compiler/imports.test.js`: F58 (two files), F62, same-file `func`, cross-file `type`/`var`, alias import; control: a local `strings := 1` in another file compiles
  - Done when: each reports `<name> already declared through import of package` at the declaration (F62 included: the ledger's `0 errors` was wrong, Go rejects it)
- [ ] Task 2.2: `error` as a method-expression / method-value base (F121, R-pfs4)
  - Files: `src/typechecker/expressions.js`
  - Test: `test/unit/types/generics.test.js`: `error.Error(err)` prints `boom`, `f := error.Error` prints `x`; `len.X` still `invalid use of len (built-in)`
  - Done when: both match Go on all targets

### Phase 3: Promoted methods for every struct type (root `method-sets-identity`)
- [ ] Task 3.1: Checker promotes methods for every struct type (local named, anonymous, nested local), shared by selectors and `implements` (F13, R-ms3; checker half of F119, R-ms1, R-ms2, R-ms4)
  - Files: `src/typechecker/index.js` (`_promoteEmbeddedMethods` / `_promoteEmbeddedInto`), `src/typechecker/resolve.js` (struct resolution)
  - Test: `test/unit/types/embedding.test.js`: F13 (`12`), R-ms3 (`9`) on all targets; ambiguous same-depth promotion on a local struct still rejected
  - Done when: F13/R-ms3 run on js/both/wasm; anonymous-struct programs pass the checker (their backend tests land in 3.2/3.3)
- [ ] Task 3.2: JS: promoted methods of anonymous structs: selector and method value through the embed path, and interface boxing with the promoted methods (F119, R-ms1, R-ms2, R-ms4)
  - Files: `src/backend/js/expressions.js` (`_promotedPath`/`_embedPath`), `src/lower/embedding.js` (`computeEmbeddedStubs` by struct type), `src/backend/js/index.js`
  - Test: same file: F119 (`1`), R-ms1 (`7`), R-ms2 (`4`), R-ms4 (`5`) on `js`/`both`; `%T` of the anonymous struct unchanged
  - Done when: all print Go's output on js/both
- [ ] Task 3.3: `wasm`: the same anonymous-struct promotion (F119, R-ms1, R-ms2, R-ms4)
  - Files: `src/backend/wasm/emit-exprs.js`, `src/lower/index.js` (stubs)
  - Test: same file: the Task 3.2 programs on `wasm`
  - Done when: valid module and Go's output on wasm (no `Unknown field` ICE)

### Phase 4: One constraint-satisfaction rule (root `constraint-satisfaction`)
- [ ] Task 4.1: `typeSet` + `satisfies` for every constraint kind; a type parameter as constraint rejected (F138, F141, F82, R-con3, R-con4, R-con5)
  - Files: `src/typechecker/resolve.js`
  - Test: `test/unit/types/generics.test.js`: F138, F141, R-con3, R-con4 (`does not satisfy`), F82, R-con5 (`cannot use a type parameter as constraint`); S-con1/S-con2 controls still rejected
  - Done when: Go's substrings on every target
- [ ] Task 4.2: Type-parameter arguments checked by type-set inclusion; a type-parameter comparison operand must be assignable to the interface operand (F142, F18, R-con1, R-con2)
  - Files: `src/typechecker/expressions.js` (`_checkTypeArgConstraints`), `src/typechecker/assignability.js` (`_matchTypeParamOperands`)
  - Test: same file: F142, F18, R-con1 (`invalid case b in switch on a`), R-con2 (no wasm ICE); controls `b any` (`true`), `b int` rejected, `f142c_ctrl_ok` (`3`)
  - Done when: rejected with Go's text on every target
- [ ] Task 4.3: One helper binds receiver type parameters by their spelled names, positionally, with the declared constraints, at both sites (F75, F139, R-con6, R-con7, R-con8)
  - Files: `src/typechecker/index.js` (`_buildCollectFuncScope`, `_injectGenericReceiverTypeParams`), `src/typechecker/resolve.js`
  - Test: same file: F75 (`3`), R-con6 (`3`), F139 and R-con8 (`foo`) on all targets; R-con7 rejected with `B does not satisfy comparable`
  - Done when: all match Go

### Phase 5: Generic expression forms and local generic types (root `generic-expr-forms`)
- [ ] Task 5.1: Instantiated aliases as conversion, method-expression and type-argument expressions (F15, R-gx1)
  - Files: `src/typechecker/expressions.js`, `src/typechecker/resolve.js`
  - Test: `test/unit/types/generics.test.js`: F15 (`{5}`), R-gx1 (`6`) on all targets; controls `x.(Alias[int])`, `Alias[int]{5}`
  - Done when: both run
- [ ] Task 5.2: Type-parameter slice → array-pointer conversion: accepted on js, the documented `wasm`/`both` restriction error otherwise (F104)
  - Files: `src/typechecker/expressions.js` (`_checkConversionValidity`)
  - Test: `test/unit/types/pointers.test.js`: F104 js `2`; both/wasm report `cannot convert a slice to an array pointer in a wasm package`
  - Done when: matches the non-generic behaviour on each target
- [ ] Task 5.3: Allow function-local generic types in the checker (outer type params visible) with `fmt`/`%T` support; docs (R-gx2, R-gx3, R-gx4)
  - Files: `src/typechecker/index.js` (`_rejectLocalGeneric`, `collectType` scope), `src/lower/fmt-formatters.js`, `docs/go-compatibility.md`
  - Test: `test/unit/language/local-types.test.js`: struct (`{3}`, `%v`/`%+v`), slice (`2`), alias, `x.(Box[string])` + `%T` (`main.Box[string]`), capture of an outer type param (`{a 1}`), F113 on js/both (`false true false`); the former rejection test (`test/unit/types/generics.test.js:5859`) inverted
  - Docs: `docs/go-compatibility.md` "Scope of local types" says local types may be generic and see the enclosing function's type parameters; "Names used as values" gains the rule that a value shadowing a type makes it "not a type" (Phase 1) and that a package-level name may not reuse an import name (Phase 2). The released 2.0.0 `CHANGELOG.md` entry stays as history; the `## [Unreleased]` entry (Release note) records the reversal
  - Done when: js/both print Go's output
- [ ] Task 5.4: `wasm` local generic types via function-scoped monomorphisation (F113)
  - Files: `src/backend/wasm/monomorph.js`, `src/lower/local-types.js`
  - Test: same file: all Task 5.3 programs plus F113 on `wasm`
  - Done when: `false true false` and Task 5.3 outputs on wasm, valid module

### Phase 6: Interface elements and pointer identity (root `method-sets-identity`, independent of Phases 3–5)
> Split from Phase 3 in review (file-count limit); separate mechanisms from promotion. Appended rather than inserted so the "Phase 5" references in other v2.1.0 plans stay valid.
- [ ] Task 6.1: A single non-`~` interface-literal element is an embed, not a union term; an interface with methods inside a multi-term union is rejected (F50, R-ms5, R-ms6)
  - Files: `src/parser/types.js` (`parseInterfaceType`, `:368`), `src/typechecker/resolve.js` (`_mergeInterfaceEmbed` for an `InterfaceType` embed; union-term check)
  - Test: `test/unit/types/identity.test.js`: F50 (`1`), R-ms5 (`m`) on all targets; R-ms6 rejected with `contains methods`; controls `interface{ Empty }`, `interface{ any }`, `interface{ ~int | string }` unchanged
  - Done when: all match Go
- [ ] Task 6.2: Distinct defined pointer types are not assignable (F52, R-ms7)
  - Files: `src/typechecker/assignability.js` (`assertAssignable` pointer branch `:1137`)
  - Test: same file: F52 and R-ms7 rejected with `cannot use a (variable of pointer type P1) as P2 value`; control `var b *int = a` prints `true`
  - Done when: both rejected with Go's text on every target
