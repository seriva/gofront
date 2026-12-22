# Checker: Constants, Scopes, Resolution & Operators in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [07-dts-parser-and-resolver-plan.md](../02-frontend/07-dts-parser-and-resolver-plan.md) and needs [01-side-tables-scaffolding-plan.md](../01-prep/01-side-tables-scaffolding-plan.md) landed: the Go `Info` below mirrors the JS `src/typechecker/info.js` that `01-prep/01–03` introduces, field for field and accessor for accessor. Split from the original typechecker plan; consumes `internal/types` (`02-frontend/02`) and `internal/types/stdlib` (`02-frontend/03`). Ports ~9,700 JS LOC (measured on `ff333997`): `src/typechecker/{const-fold,constants,resolve,init-order,assignability,operators,operand-text}.js`, the registration half of `src/typechecker/index.js`, and the ~200-line closure of type helpers that `expressions.js`/`statements.js` define but these files call. Prerequisite for [02-checker-expressions-statements-and-generics-plan.md](02-checker-expressions-statements-and-generics-plan.md), which fills this plan's `exprChecker` seam and owns the rest of `index.js`. **Not executable until refined:** after v2.3.0 merges, pin exact JS function/line checklists *and* re-split each phase below into Step 4.2-sized phases (≤5 tasks, ~150–400 Go prod LOC each) ordered bottom-up over the method call graph (see *Execution readiness* gap). **Model tier:** Qwen4 (once refined).  
**Release note:** Ports the core of GoFront's Go type checker — exact `go/constant` + `math/big` constant folding, scopes, package initialization order, type resolution, assignability, and operator rules — into Go with immutable side tables.  

---

## Goal

Build the foundational half of `internal/checker` on top of `02-frontend/02`'s `internal/types`: exact arbitrary-precision untyped constant arithmetic (`go/constant` + `math/big`), Go-worded operand formatting, the single operator operand-kind table, package `init` order, lexical/package scopes, the immutable `Info` side-table that replaces every `node._x` annotation downstream stages read, declaration registration, `resolveTypeNode` (with recursive cycle detection), constant evaluation, and assignability/conversions. Expression checking is reached only through the `exprChecker` seam, which `03-checker/02` implements.

Wherever exact `go/constant` arithmetic differs from the JS checker's BigInt/float rounding, the Go test pins Go 1.26's result and the difference is listed under *Known divergences* below; `03-checker/02` Task 4.2 turns each into a `test/unit/go-divergences.json` entry once the `check` RPC lets the harness diff the checker stage. Nothing else may differ.

**Done means:**
- `go test -race -count=5 ./internal/checker/...` passes with deterministic diagnostics order, with `exprChecker` served by the test fake in `internal/checker/fake_exprs_test.go` (no `03-checker/02` code needed to compile or test).
- Constant boundary cases match Go 1.26 at the folding API (`internal/checker/const_fold_test.go`): conversion of `1<<64`, `1<<63`, `1e20` to `float64` gives `1.8446744073709552e+19`, `9.223372036854776e+18`, `1e+20`; `1<<70` is not representable as `int` with Go's `1 << 70 (untyped int constant 1180591620717411303424) overflows int` text. Each JS-vs-Go difference found is listed under *Known divergences*.
- Every declaration edge case in *Verified Gaps* (recursive types, `main`/`init` rules, blank `_` funcs/methods, field-method clash, `*I` embed, uninstantiated generics, `...` placement, array lengths, import shadowing, init cycles) has a Go test asserting Go 1.26's wording (`internal/checker/{register,constants,init_order}_test.go`).
- `internal/checker/info_test.go` asserts the `Info` contract covers every annotation in the *Info contract* gap row.
- `node scripts/check-go-layers.js` and `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Exact constant folding & representability, `iota`, constant evaluation, Go-worded operand text, operator operand-kind table, `init` order, scopes, `Info` side-table (every downstream-read annotation), decl registration passes, `resolveTypeNode`, recursive type detection, assignability/conversions, the type helpers these call, and the `exprChecker` seam | `internal/checker/{const_fold,operand_text,operators,init_order,scope,info,seam,checker,register,helpers,resolve,constants,assignability}.go`; `index.js` registration passes (`constructor`…`_offerStructEmbed`, `collectType`…`_attachMethod`: lines 1–988 and 1043–2302 on `ff333997`) | |
| **In scope: cross-plan API** | Exported Go entry points for JS modules that other stages import from these files | `OrderPackageInits` (JS/WASM backends), `FoldConstExpr` (WASM globals), `ConstIntValue` (`lower/bounds`, JS backend), `ResolveJSONFields` (`lower/json-codecs`), `Checker` (WASM `monomorph`, `link/wasm`) | |
| **Excluded: runtime / platform** | Replacing our checker with `go/types` directly | GoFront models `async`/`await`, `.templ`, `gofront/shared`, `gofront/simd`, and `.d.ts` interop | Reuse only `go/constant` and `math/big` |
| **Excluded: deferred** | Expressions (`checkExpr` behind the seam), builtins incl. `checkConstIndex` (`s[1<<70]`), `print`/`println` operand forms (v2.3.0 `print-operand` module), `.d.ts` host funcs, statements, switches, termination, func/method/var decl body checking, `//go:embed` checking, `.templ`/`css`, generics inference, signals, and the full checker parity gate | `index.js` lines 989–1042 (`_checkEmbedDirectives`…`_embedKind`) and 2303–3032 (`_checkTemplDecl`…end: templ/css, `_checkIntrinsic`/`_checkNative`, `checkFuncDecl`, `checkMethodDecl`, `checkVarDecl` and helpers) → `03-checker/02` | They call `checkExpr`/`checkBlock`/`_isTerminating`; keeps each checker plan one side of the seam |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20). Reviewed 2026-12-20; probes run with `node src/index.js <file> --check` and `/usr/local/go/bin/go vet` (go1.26.0) on throwaway packages.

### Coverage & sizing

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `const-fold.js` 684L, `constants.js` 784L, `resolve.js` 2,853L, `init-order.js` 428L, `assignability.js` 2,160L, `operators.js` 144L, `operand-text.js` 215L, `index.js` registration half 2,248L (of 3,032L) + ~200L helper closure ≈ 9,700L. The old "~7,700 JS LOC" undercounted (the eight whole files sum to 10,300L) | `wc -l src/typechecker/*.js` |
| `index.js` ownership | Lines 989–1042 (embed) and 2303–3032 (templ/css, intrinsic/native, `checkFuncDecl`/`checkMethodDecl`/`checkVarDecl`) call `checkExpr` (2325, 2386, 2929, 2956, 2983), `checkBlock` (2689), `_isTerminating` (2703), `_checkCaseValue` (2388), `_checkForStmt` (2401), `_checkAssignCommaOkMap` (2959), `_isConstExpr` (2994): all `03-checker/02` code → owned by `03-checker/02` | `grep -n 'this\.(checkExpr\|checkBlock\|…)(' src/typechecker/index.js` |
| Execution readiness | 9,700 JS LOC in 4 phases is ~10× the Step 4.2 phase budget. `resolve.js`, `constants.js`, `assignability.js` and `index.js` are mixins of one `TypeChecker` class and call each other (resolve→constants `_constValue`/`_constIntValue`/`_nonIntegerConst`/`_earlyExprType`; constants→resolve `resolveTypeNode`/`resolveType`/`_resolveFuncTypeNode`; resolve→assignability `implements`/`_resolvedTypeParamConstraint`; constants→assignability `_checkShiftContext`/`_isInterfaceType`/`_rejectUntypedNil`/`_untypedConstText`; assignability→resolve 5 methods). A per-file task split cannot compile task by task; the refinement must order tasks over the method call graph (one strongly connected component per task) | `this.<m>(` cross-reference of method definitions per file |
| v2.3.0 overlap | v2.3.0 Plans 05–07 (still open) modify `index.js`, `resolve.js`, `constants.js`, `const-fold.js`, `assignability.js`, and add the `print-operand` module (owned by `03-checker/02`). Pin JS line ranges after they merge | grep of `src/typechecker/` paths in `plans/v2.3.0/0[5-7]*.md` |

### Root: forward dependency on `03-checker/02` code

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `checkExpr` from `03-checker/01` files | `resolve.js:786,894` (array size `[N]T`), `resolve.js:985` (`_notATypeSelector`), `constants.js:538` (`_constArrayLen`: `[len(a)]T`) call `checkExpr`, defined in `expressions.js` (`03-checker/02`). Go needs the symbol at compile time → one seam `exprChecker` | `grep -n 'checkExpr(' src/typechecker/{resolve,constants}.js` |
| Helpers from `03-checker/01` files | `assignability.js`, `resolve.js`, `constants.js` call `_deepUnderlying`, `_coreType`, `_constraintTerms`, `_typeSetTerms`, `_typeParamAllows`, `_awaitedType`, `_convertError`, `_isWasmPackage`, `_namesNamespaceType`, `_positioned`, `_typeArgScope`, `_errScalarInteriorAddress`, `_promotedScalarInteriorType` (`expressions.js`) and `_assignableQuietly` (`statements.js`); their closure adds `_interfaceTerms`, `_namedConstraintTerms`, `_convertText`, `_convOperandKind`, `_untypedConstText`, `_scanScalarInteriorLevel`, `_checkScalarInteriorEmbed`. None calls further `03-checker/02` code → move into `03-checker/01` (`helpers.go`) | definition-site grep + call scan of each helper body |
| Intra-plan order | `operand-text.js` (only imports `const-fold.js`) is imported by `constants.js` and `assignability.js`; `operators.js` is imported only by `assignability.js` (`_operatorDefined`, `operandKindOf`). The old plan ported both last (Tasks 3.2/3.3), after their callers | `grep import src/typechecker/*.js` |

### Root: `Info` must replace every downstream-read AST annotation

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Info contract | The JS checker writes 152 distinct `._x =` properties; 79 are read in `src/lower`, `src/backend`, `src/link`: `_addressTaken _asComplex _assertType _boundLocal _boxedImport _builtinName _col _commaOk _commaOkMap _comparable _complexIncDec _complexInit _const _constInt _constLen _convTerms _conversionTargetType _coreType _currentFile _currentSource _decl _declNode _decls _derefRecv _elemType _embedKind _embedType _externalNames _floatConst _fwdArgs _fwdIface _generic _genericFnType _goDest _hasDefer _ifaceBox _ifaceKey _ifaceKeyDyn _ifaceKeyParam _ifaceKeyType _ifaceNamedType _ifacePtrFields _ifaceSrc _implicitDeref _importBound _importedVar _intConst _isIterator _isMethodExpr _isMethodValue _isNamespace _isTypeConversion _isTypeRef _line _loopDepth _mapKeyEnc _mapKeyType _mapValueType _methodDecl _methodExprRecv _multiForward _namesDeclType _namesTypeParam _native _nilableUnion _pkgName _positionalField _ptrRecv _rangeBox _redecl _resolvedName _shadowsGlobal _stdName _target _type _typeArgs _typeSetEmbeds _types _yieldParams`. `02-frontend/01` bans `._*` fields on the Go AST, but the old plan's `Info` named only 8 fields (no constant values, conversions, comma-ok, method values, …). Some names live on type objects or the checker, not AST nodes, and stay in `internal/types` | `grep -ohE '\.(_[a-zA-Z]+)\s*=[^=]' src/typechecker/*.js \| sort -u`, then `grep -rqE "\.$a\b" src/lower src/backend src/compiler.js src/link` per name |

### Root: declaration rules (JS behaviour after v2.3.0 06-hardening-2)

On `ff333997` the JS checker accepts most of these; v2.3.0 06-hardening-2 (rows R10, `blank-ident-names`, Tasks 2.1/2.2) schedules each fix. Go ports the post-v2.3.0 rule with Go 1.26's wording.

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Recursive types | `type T struct{ t T }`, `type A [2]A`, mutual `A`/`B`, generic `type L[T any] struct{ next L[T] }`: JS `OK`; Go `invalid recursive type: T refers to itself` / `invalid recursive type A`. Control: `*L`, `[]L`, `map[int]L`, `func(L) L` fields → OK on both | probes `rec_struct`, `rec_array`, `rec_mutual`, `rec_generic`, `rec_ptr_ok`; v2.3.0 06 Task 2.2 |
| `main`/`init` | `func main() int`: JS `OK`; Go `func main must have no arguments and no return values`. `var f = init` / `init()`: JS `OK`; Go `undefined: init` | probes `main_sig`, `init_ref`, `init_call`; v2.3.0 06 Task 2.1 |
| Blank `_` funcs/methods | Two `func _()` / `func (T) _()`: JS `_ redeclared in this block`; Go accepts | probe `blank_funcs`; `src/typechecker/index.js:2101-2103`; v2.3.0 06 `blank-ident-names` |
| Struct rules | Field and method `X`: JS `OK`; Go `field and method with the same name X`. `struct{ *I }`: JS `OK`; Go `embedded field type cannot be a pointer to an interface` | probes `field_method`, `embed_ptr_iface`; v2.3.0 06 R10 |
| Uninstantiated generic | `var x L` with `type L[T any]`: JS `OK`; Go `cannot use generic type L[T any] without instantiation` | probe `uninst_generic`; v2.3.0 06 R10 |
| `...` placement | `func g(a ...int, b int)`, func literal, func type: JS `OK`; Go `can only use ... with final parameter` (all three) | probes `variadic_decl`, `variadic_lit`, `variadic_type`; v2.3.0 06 Task 2.1 |
| Controls (pass today) | `[-1]int` → `invalid array length -1 (untyped int constant -1)` (Go: `… (untyped int constant)`); `[1.5]int` → `invalid array length 1.5 (untyped float constant): must be integer` (Go: `array length 1.5 (untyped float constant) must be integer`); `var fmt = 1` after `import "fmt"` → `fmt already declared through import of package fmt ("fmt")` (matches Go, but JS has no line:col); `var a = b; var b = a` → `initialization cycle for a: a refers to b refers to a` (Go `initialization cycle for a`) | probes `neg_arr`, `frac_arr`, `shadow_import`, `init_cycle` |

### Known divergences (constant folding)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Float conversions | None at the checker: `float64(1<<64)`, `float64(1<<63)`, `float64(1e20)`, `float32(1<<100)`, `0.1+0.2 == 0.3` print the same on JS as on Go 1.26. (The v2.3.0 06 bug for these is in WASM emission, not folding) | probe `p1` (`node <out>.js` vs `go run`) |
| `s[1<<70]`, `[1<<70]int` | JS `OK` on `ff333997`; Go `1 << 70 (untyped int constant 1180591620717411303424) overflows int` / `invalid array length 1 << 70 (…)`. Index form → `03-checker/02` `checkConstIndex` (v2.3.0 06 R12); array-length form → this plan's `resolve.go`; representability → `const_fold.go` | probes `p2`, `p3` |
| Shift/precision bounds | JS `MAX_SHIFT = 4096n` leaves larger shifts to the runtime; `MAX_RAT_BITS = 4096` approximates huge floats as `{m, e}`. `go/constant` has neither limit; measure in Task 1.1 and list each difference here | `src/typechecker/const-fold.js:29-35` |

---

## Approach

### 1. Architecture & Design Decisions
- **Leaf modules first:** `const_fold.go`, `operand_text.go`, `operators.go`, and `init_order.go` depend only on `internal/types`/`internal/ast` and each other (`operand-text.js` → `const-fold.js`; `operators.js`, `init-order.js` → `types.js`), so they land as pure functions before any `Checker` code.
- **Exact constant arithmetic (`const_fold.go`):** Thin wrapper around `go/constant.Value` + `math/big` for untyped bool/rune/int/float/complex/string constants, exact shifts, `iota`, and representability. Exposes `FoldConstExpr` and `ConstIntValue` for `04-lowering/01`, `05-js-backend/01`, and `07-wasm-backend/01`. Backends that need JS's float64 view read `constant.Float64Val`, never a second representation.
- **`exprChecker` seam (`seam.go`):** `type exprChecker interface { checkExpr(e ast.Expr, s *Scope) types.Type }`, held as `Checker.exprs`. `03-checker/01` code calls only `c.exprs.checkExpr` (array sizes, `_constArrayLen`, `_notATypeSelector`). `03-checker/01` tests install `fake_exprs_test.go`, which types constant-foldable expressions and identifiers and fails the test on anything else; `03-checker/02` Task 1.1 installs the real implementation. No other `03-checker/02` symbol is referenced.
- **Helpers move here (`helpers.go`):** the ~200-line helper closure listed in the forward-dependency gap is ported in this plan; `03-checker/02` reuses it.
- **Immutable `Info` side-table (`info.go`):** `Types` holds `TypeAndValue{Type, Value constant.Value, Mode}` (replaces `_type`, `_const`, `_cconst`, `_intConst`, `_floatConst`, `_constInt`, `_isTypeRef`, `_isTypeConversion`, …), plus `Defs`, `Uses`, `Selections`, `Instances`, `BlankFields`, `Signals`, `Embeds`, and further fields as the mapping requires. A doc-comment table in `info.go` maps each of the 79 downstream-read annotations to its `Info` field or to `internal/types` (type-object annotations); zero mutation of cached `ast.Node`s. Since `01-prep/01–03` the JS checker already has this shape: `src/typechecker/info.js` is the source of truth for field and accessor names (Go uses the same names, exported), and `info_test.go` checks its table against the one in `info.js` so the two cannot drift. `03-checker/02`'s `check` stage then diffs the serialized `Info` of both compilers (`01-prep/05` `GOFRONT_PARITY_STAGE=check`). Maps are keyed by AST node pointer and only looked up, never iterated for output.
- **One shared rule per mechanism:** Recursive-type cycle walk in `resolve.go`; uninstantiated-generic rejection in `resolveTypeNode`; variadic `...` placement shared by `FuncDecl`/`FuncLit`/`FuncType` (they all reach `_resolveFuncTypeNode`); the single operator operand-kind table in `operators.go` (`operandKindOf`/`operatorDefined`), consumed by assignability's `_operatorDefined` and through it by every operator check in `03-checker/02`; Go-worded formatting in `operand_text.go`.

### 2. Invariants & Safety Bounds
- Diagnostics are emitted in JS source order, never by iterating Go `Info` maps (`01-prep/04` *Deterministic output*).
- Columns count UTF-16 code units (`01-prep/04` *Source positions*).
- `internal/checker` sits at Layer 5; Layers 3 (`backend/*`) and 4 (`lower`) may import it.
- Cached ASTs stay deeply read-only (`go test -race`).
- Every task commit compiles: no `03-checker/01` file references a `03-checker/02` symbol except through `exprChecker`.

### 3. Edge Cases & Error Handling
- Recursive types (`struct{ t T }`, `[2]A`, mutual `A`/`B`, generic `struct{ next L[T] }`) rejected via the resolving-set walk; pointer/slice/map/func/interface break cycles.
- `main`/`init` signatures and `init` value/call references rejected with Go's wording; blank `_` funcs/methods are never registered and never collide.
- Field-and-method same name, embedded `*I`, and package-level names shadowing imports rejected cleanly.
- Array lengths: negative, non-integer, and non-representable (`1<<70`) constants rejected with Go's wording; a non-constant length reaching the seam reports `array length … must be constant`.

---

## Implementation Tasks

Phases below are file-level and pre-refinement: each exceeds the Step 4.2 budget and must be split (bottom-up over the method call graph) when the plan is refined after v2.3.0.

### Phase 1: Leaf modules — constant folding, operand text, operator table, init order (~1,470 JS L)
- [ ] Task 1.1: Wrap `go/constant` & `math/big` for GoFront constant values
  - Files: `internal/checker/const_fold.go`
  - Test: `internal/checker/const_fold_test.go` (untyped int/float/complex/rune/bool/string, shifts incl. past 4096 bits, divisions, `float64` conversion of `1<<64`/`1<<63`/`1e20`, `1<<70` not representable as `int`)
  - Done when: matches Go 1.26 exact semantics; each JS difference listed under *Known divergences*
- [ ] Task 1.2: Port `operand_text.go` (Go-worded operand & constant text)
  - Files: `internal/checker/operand_text.go`
  - Test: `internal/checker/operand_text_test.go` (`exprText`, `operandKind`, `constValueText`: `x (variable of type X)`, untyped constant text, full struct/interface types)
  - Done when: output matches `src/typechecker/operand-text.js` on the same inputs
- [ ] Task 1.3: Port `operators.go` (unary/binary/comparison/shift operand-kind table)
  - Files: `internal/checker/operators.go`
  - Test: `internal/checker/operators_test.go` (every operator × operand kind in `OPERAND_KINDS`/`UNARY_OPERAND_KINDS`)
  - Done when: `operandKindOf`/`operatorDefined` agree with `src/typechecker/operators.js` for every operator and kind
- [ ] Task 1.4: Port package `init` order & dependency cycle detection
  - Files: `internal/checker/init_order.go`
  - Test: `internal/checker/init_order_test.go` (mirrors `test/unit/language/init-order.test.js`; `var a = b; var b = a` cycle)
  - Done when: `OrderPackageInits`/`orderVarSpecsForTyping` give the order of `src/typechecker/init-order.js`

### Phase 2: Checker skeleton — scopes, `Info`, seam, diagnostics & helpers (~1,000 JS L)
- [ ] Task 2.1: Implement `Scope`, universe bindings, file-scoped imports, `Info`, and the `exprChecker` seam
  - Files: `internal/checker/scope.go`, `internal/checker/info.go`, `internal/checker/seam.go`
  - Test: `internal/checker/scope_test.go` (file-scoped imports, predeclared shadowing), `internal/checker/info_test.go` (the 79-annotation mapping table is complete and equals the table in `src/typechecker/info.js` from `01-prep/01–03`), `internal/checker/fake_exprs_test.go`
  - Done when: `go test ./internal/checker -run 'Scope|Info'` passes
- [ ] Task 2.2: Port the `Checker` core from `index.js` lines 159–885 (constructor, `_setupGlobals`, import/namespace/foreign-type binding, declaration packages, exported-symbol getters, `recordBlocker`, `err`/`warn`, `_setCurrentFile`, `_atFile`)
  - Files: `internal/checker/checker.go`
  - Test: `internal/checker/checker_test.go` (universe and import bindings per file, diagnostics in source order with UTF-16 columns, `-count=5` stable)
  - Done when: `go test -race -count=5 ./internal/checker -run Checker` passes
- [ ] Task 2.3: Port the type-helper closure from `expressions.js`/`statements.js`
  - Files: `internal/checker/helpers.go`
  - Test: `internal/checker/helpers_test.go` (`_coreType`, `_typeSetTerms`, `_deepUnderlying`, `_assignableQuietly` on basic, named, interface and type-parameter inputs)
  - Done when: results match the JS helpers on the same inputs

### Phase 3: Type resolution & constant evaluation (~3,640 JS L + the methods they call in other files)
- [ ] Task 3.1: Port `resolveTypeNode`, recursive cycle walk & struct/interface/func-type rules, with the methods it calls in other files
  - Files: `internal/checker/resolve.go`, `internal/checker/constants.go` (only `_constValue`, `_constIntValue`, `_nonIntegerConst`, `_earlyExprType` and their closure), `internal/checker/assignability.go` (only `implements`, `_resolvedTypeParamConstraint` and their closure), `internal/checker/register.go` (only `_definedEmptyInterface`, `_underlyingOver`, `_registerEmbedder`, `_promoteEmbeddedInto` and their closure)
  - Test: `internal/checker/resolve_test.go` (type expressions against hand-built scopes: arrays, slices, maps, funcs, structs, interfaces, generics; `*I` embed; `...` placement in a func type; resolving-set cycle detection on placeholder types)
  - Done when: `go test ./internal/checker -run Resolve` passes with Go 1.26's wording
- [ ] Task 3.2: Port the rest of constant evaluation, `iota`, array-length & complex constant rules
  - Files: `internal/checker/constants.go`, `internal/checker/assignability.go` (only `_checkShiftContext`, `_isInterfaceType`, `_rejectUntypedNil`, `_untypedConstText` and their closure)
  - Test: `internal/checker/constants_test.go` (mirrors `test/unit/language/constants.test.js`, `test/unit/types/complex.test.js`, `test/unit/types/array-length.test.js`; `[-1]int`, `[1.5]int`, `[1<<70]int`)
  - Done when: `go test ./internal/checker -run Const` passes

### Phase 4: Registration passes & assignability (~3,700 JS L)
- [ ] Task 4.1: Port the `index.js` registration passes (`checkAll` driver through `_reportInitCycles`, `_collectTypesPass`…`_offerStructEmbed`, `collectType`…`_attachMethod`); body-checking passes call nothing yet (`03-checker/02` wires them)
  - Files: `internal/checker/register.go`, `internal/checker/checker.go`
  - Test: `internal/checker/register_test.go` (recursive structs/arrays/mutual/generic with pointer/slice/map/func controls, `main`/`init` signatures and `init` value/call, blank `_` funcs/methods, duplicate decls, import-name shadowing, field-method clash, uninstantiated generic in var/param/field/conversion, `...` placement in decl and literal, `var a = b; var b = a`, method promotion)
  - Done when: every declaration row in *Verified Gaps* reports Go 1.26's wording, and the controls pass
- [ ] Task 4.2: Port the rest of `assignability.go` (assignability, interface satisfaction, `any`, conversions, operator checks over the Phase 1 table)
  - Files: `internal/checker/assignability.go`
  - Test: `internal/checker/assignability_test.go` (mirrors `test/unit/types/identity.test.js`, `test/unit/types/any-assertion.test.js`, and the operand-kind cases of `test/unit/types/numeric-operands.test.js`; `cannot use x (… of type X) as Y value in <context>`)
  - Done when: `go test -race -count=5 ./internal/checker` passes
