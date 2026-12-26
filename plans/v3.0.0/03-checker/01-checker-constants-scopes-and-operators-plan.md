# Checker: Constants, Scopes, Resolution & Operators in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [07-dts-parser-and-resolver-plan.md](../02-frontend/07-dts-parser-and-resolver-plan.md) and needs [02-js-checker-side-tables-plan.md](../01-prep/02-js-checker-side-tables-plan.md) landed: the Go `Info` below mirrors the JS `src/typechecker/info.js` that `01-prep/01–02` introduces, field for field and accessor for accessor. Split from the original typechecker plan; consumes `internal/types` (`02-frontend/02`) and `internal/types/stdlib` (`02-frontend/03`). Ports ~10,450 JS LOC (measured on `e675f845`): `src/typechecker/{const-fold,constants,resolve,init-order,assignability,operators,operand-text,clone-ast}.js` (minus `_checkPrintArgs` in `constants.js`, which moves with `print-operand.js` to `03-checker/02`), the registration half of `src/typechecker/index.js` (incl. `_checkEmbedDirectives`, `_collectCssDecl`, `_collectTemplDecl`, `_checkIntrinsic`, `_checkNative`, `_injectTypeParams`, `_reportLocalTypeRedeclared`), the `types.js` scope/peer/composite-literal helpers deferred by `02-frontend/02`, and the 274-line helper closure that `expressions.js`/`statements.js` define but these files call. Prerequisite for [02-checker-expressions-statements-and-generics-plan.md](02-checker-expressions-statements-and-generics-plan.md), which fills this plan's `exprChecker` seam and owns the rest of `index.js`. **Not executable until refined:** after `01-prep/02` lands (v2.3.0 `05-hardening` and `06-hardening-2` are already merged; `07-runtime-speed-size` does not touch `src/typechecker/`), pin exact JS function/line checklists *and* re-split the tasks below into Step 4.2-sized tasks (~50–150 net prod LOC each; split into sequential plans if >15 tasks) ordered bottom-up over the method call graph (see *Execution readiness* gap). **Model tier:** Qwen4 (once refined).  
**Release note:** None — internal port with no user-visible change until the Go compiler ships in v3.0.0 ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Build the foundational half of `internal/checker` on top of `02-frontend/02`'s `internal/types`: exact arbitrary-precision untyped constant arithmetic (`go/constant` + `math/big`), Go-worded operand formatting, the single operator operand-kind table, package `init` order, lexical/package scopes and `types.js`-deferred peer/composite-literal helpers, the immutable `Info` side-table that replaces every downstream-read AST annotation, declaration registration, `resolveTypeNode` (with recursive cycle detection), constant evaluation, and assignability/conversions. Expression checking and top-level declaration body checking are reached only through the `exprChecker` seam, which `03-checker/02` implements.

Wherever exact `go/constant` arithmetic or array-length representability (`[1<<70]int`) differs from the JS checker, the Go test pins Go 1.26's result and the difference is listed under *Known divergences* below; `03-checker/02` Task 11 turns each into a `test/unit/go-divergences.json` entry once the `check` RPC lets the harness diff the checker stage. Nothing else may differ.

**Done means:**
- `go test -race -count=5 ./internal/checker/...` and `go vet . ./cmd/... ./internal/...` pass with deterministic diagnostics order, with `exprChecker` served by the test fake in `internal/checker/fake_exprs_test.go` (no `03-checker/02` code needed to compile or test).
- Constant boundary cases match Go 1.26 at the folding API (`internal/checker/const_fold_test.go`): conversion of `1<<64`, `1<<63`, `1e20` to `float64` gives `1.8446744073709552e+19`, `9.223372036854776e+18`, `1e+20`; `1<<70` is not representable as `int` with Go's `1 << 70 (untyped int constant 1180591620717411303424) overflows int` text and `[1<<70]int` reports `invalid array length 1 << 70 (untyped int constant 1180591620717411303424)`. Each JS-vs-Go difference found is listed under *Known divergences*.
- Every declaration edge case in *Verified Gaps* (recursive types, `main`/`init` rules, blank `_` funcs/methods, field-method clash, `*I` embed, uninstantiated generics, `...` placement, array lengths, import shadowing, init cycles) has a Go test asserting Go 1.26's wording (`internal/checker/{register,constants,init_order}_test.go`).
- `internal/checker/info_test.go` asserts the `Info` contract covers every downstream-read AST annotation in `src/typechecker/info.js` (the 80-name inventory in *Info contract* minus type-object properties).
- `node scripts/check-go-layers.js` and `npm run check` pass (including verifying `internal/checker` at Layer 5 never imports Layer 2 `internal/dts` or `internal/resolver`).

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Exact constant folding & representability, `iota`, constant evaluation, Go-worded operand text, operator operand-kind table, `init` order, `Scope`/`PackageScope` + `types.js`-deferred peer/decl-owner/composite-literal helpers, `Info` side-table (every downstream-read AST annotation), `clone_ast` (struct-type copy for `_expandGenericStructDefs`), decl registration passes, `resolveTypeNode`, recursive type detection, assignability/conversions, the 274L type-helper closure from `expressions.js`/`statements.js`, Layer-5 `DeclarationPackage`/`ImportedPkg` types, and the `exprChecker` seam | `internal/checker/{const_fold,operand_text,operators,init_order,scope,info,seam,clone_ast,checker,register,helpers,resolve,constants,assignability}.go`; `src/typechecker/types.js` deferred symbols (`Scope`, `PackageScope`, `declPackages`, `declFiles`, `bindTypeParamPeers`/`peersOf`, `compositeLitIndices`/`compositeLitMaxIndex`); `index.js` registration half (lines 1–1005, 1049–2365, plus `_collectCssDecl`/`_collectTemplDecl`/`_checkIntrinsic`/`_checkNative` 2531–2611, `_injectTypeParams` 2730–2748, `_reportLocalTypeRedeclared` 3016–3023 on `e675f845`) | |
| **In scope: cross-plan API** | Exported Go entry points for JS modules that other stages import from these files | `OrderPackageInits` (JS/WASM backends), `FoldConstExpr`, `ConstIntValue`, `ConstFromLit`, `ConstToLit` (`lower/bounds`, JS/WASM backends), `CompositeLitIndices`, `CompositeLitMaxIndex` (JS/WASM backends), `ResolveJSONFields` (`lower/json-codecs`), `Checker` (WASM `monomorph`, `link/wasm`) | |
| **Excluded: runtime / platform** | Replacing our checker with `go/types` directly | GoFront models `async`/`await`, `.templ`, `gofront/shared`, `gofront/simd`, and `.d.ts` interop | Reuse only `go/constant` and `math/big` |
| **Excluded: deferred** | Expressions (`checkExpr` behind the seam), builtins incl. `checkConstIndex` (`s[1<<70]`), `_checkPrintArgs` (`constants.js:752-776`) & `print-operand.js` (`printOperandForm`), `.d.ts` host funcs, statements, switches, termination, `checkTopDecl` (behind the seam) + func/method/var/const body checking, `_checkEmbedSpec`/`_embedKind`, `.templ` body checking, generics inference, signals, and the full checker parity gate | `index.js` lines 1008–1048 (`_checkEmbedSpec`, `_embedKind`), 2366–2530 (`checkTopDecl`, `_checkTemplDecl`…`_markTemplNodesUsed`), 2612–3135 (`checkFuncDecl`, `checkMethodDecl`, `checkVarDecl`, `checkConstDecl` and helpers, minus `_injectTypeParams` 2730–2748 and `_reportLocalTypeRedeclared` 3016–3023) → `03-checker/02` | They call `checkExpr`/`checkBlock`/`_isTerminating`/`printOperandForm`; keeps each checker plan one side of the seam |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `e675f845` (2026-12-24; original probes 2026-12-20 on `ff333997`, re-audited 2026-12-25 after v2.3.0 `05-hardening` and `06-hardening-2` merged). Probes run with `compileFiles` (`src/compiler.js`) and `/usr/local/go/bin/go vet` (go1.26.0) on throwaway packages.

### Coverage & sizing

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `const-fold.js` 685L, `constants.js` 796L (minus `_checkPrintArgs` 25L → `03-checker/02`), `resolve.js` 2,992L, `init-order.js` 428L, `assignability.js` 2,160L, `operators.js` 144L, `operand-text.js` 217L, `clone-ast.js` 15L, `index.js` registration half ~2,380L (of 3,135L), `types.js` deferred `Scope`/`PackageScope`/helpers ~250L, plus 274L helper closure ≈ 10,450L | `wc -l src/typechecker/*.js` on `e675f845` |
| `index.js` ownership | Lines 1008–1048 (`_checkEmbedSpec`/`_embedKind`), 2366–2530 (`checkTopDecl`, `_checkTemplDecl`…`_markTemplNodesUsed`), and 2612–3135 (`checkFuncDecl`, `checkMethodDecl`, `checkVarDecl`, `checkConstDecl` and helpers, minus `_injectTypeParams` 2730–2748 and `_reportLocalTypeRedeclared` 3016–3023) call `checkExpr` (2414, 2475, 3032, 3059, 3086), `checkBlock` (2792), `_isTerminating` (2806), `scanStores`/`goFuncType`/`commaOkOperand` (`host-func.js`) → owned by `03-checker/02`. Conversely, `_checkEmbedDirectives` (995–1005), `_collectCssDecl` (2531–2555), `_collectTemplDecl` (2556–2578), `_checkIntrinsic` (2579–2594), `_checkNative` (2595–2611), `_injectTypeParams` (2730–2748), and `_reportLocalTypeRedeclared` (3016–3023) are called by `03-checker/01` registration passes and call no `03-checker/02` code → owned by `03-checker/01` | Node method-call-graph probe across `src/typechecker/*.js` on `e675f845` |
| Execution readiness | ~10,450 JS LOC in 11 tasks exceeds the Step 4.2 per-task budget (~50–150 net prod LOC). `resolve.js`, `constants.js`, `assignability.js` and `index.js` are mixins of one `TypeChecker` class and call each other (`resolve→constants`: 4 methods `_constValue`/`_constIntValue`/`_nonIntegerConst`/`_earlyExprType`; `constants→resolve`: 3 methods `resolveTypeNode`/`resolveType`/`_resolveFuncTypeNode`; `resolve→assignability`: 2 methods `implements`/`_resolvedTypeParamConstraint`; `constants→assignability`: 4 methods `_checkShiftContext`/`_isInterfaceType`/`_rejectUntypedNil`/`_untypedConstText`; `assignability→resolve`: 2 methods `resolveType`/`resolveTypeNode`; `assignability→constants`: 4 methods `_checkConstOverflow`/`_constFitsType`/`_constValue`/`_realizeComplexNode`; `resolve→index`: 11 methods incl. `_injectTypeParams`). A per-file task split cannot compile task by task; the refinement must order tasks over the method call graph (one strongly connected component per task) | Cross-file `this.<m>(` probe across `src/typechecker/{resolve,constants,assignability,index}.js` on `e675f845` |
| Upstream overlap | v2.3.0 `05-hardening` and `06-hardening-2` are already merged; `07-runtime-speed-size` does not touch `src/typechecker/`. `01-prep/02` (moving AST writes into `src/typechecker/info.js`) WILL refactor `src/typechecker/*.js` before this plan runs → pin exact JS function/line checklists after `01-prep/02` lands | `grep -rn typechecker plans/v2.3.0/07-runtime-speed-size-plan.md` → 0 hits; read of `plans/v3.0.0/01-prep/02-js-checker-side-tables-plan.md` |

### Root: forward dependencies on `03-checker/02` & Layer-2 packages

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `checkExpr` & `checkTopDecl` from `03-checker/01` files | `resolve.js:791,899` (array size `[N]T`), `resolve.js:990` (`_notATypeSelector`), `constants.js:539` (`_constArrayLen`: `[len(a)]T`) call `checkExpr` (`expressions.js`); `index.js:1625,1631,1646,1675` (`_checkTopDeclsPass`, `checkBody`) call `checkTopDecl` (`03-checker/02`). Go needs both symbols at compile time → one seam `exprChecker` with `checkExpr` and `checkTopDecl` | `grep -n 'checkExpr(\|checkTopDecl(' src/typechecker/{resolve,constants,index}.js` on `e675f845` |
| Helpers from `expressions.js`/`statements.js` | `assignability.js`, `resolve.js`, `constants.js`, `index.js` call 14 seed methods (`_deepUnderlying`, `_coreType`, `_constraintTerms`, `_typeSetTerms`, `_typeParamAllows`, `_awaitedType`, `_convertError`, `_isWasmPackage`, `_namesNamespaceType`, `_positioned`, `_typeArgScope`, `_errScalarInteriorAddress`, `_promotedScalarInteriorType`, `_assignableQuietly`); their transitive closure adds 7 methods (`_interfaceTerms`, `_namedConstraintTerms`, `_convertText`, `_convOperandKind`, `_scanScalarInteriorLevel`, `_checkScalarInteriorEmbed`, `_isScalarStorageType` — 21 methods, 274L total; `_untypedConstText` is already in `assignability.js:314`). None calls further `03-checker/02` code → move into `03-checker/01` (`helpers.go`). `index.js:195` (`constructor`) also calls `newLabelScope()` (`statements.js:48`, 5L) → define `labelScope`/`newLabelScope()` in `checker.go` | Transitive call-closure probe on `src/typechecker/{expressions,statements}.js` (`e675f845`) |
| `clone-ast.js` & `print-operand.js` | `index.js:1410` (`_expandGenericStructDefs`) calls `cloneStructTypeNode` (`src/typechecker/clone-ast.js`, 15L) → `clone_ast.go` must live in `03-checker/01` (with `Info` keyed by AST node pointer, generic/base `TypeDecl`s still need distinct `*ast.StructType` pointers). `constants.js:23,767` imports `printOperandForm` (`src/typechecker/print-operand.js`, 113L) solely inside `_checkPrintArgs` (lines 752–776), whose only caller is `expressions.js:213-214` (`print`/`println`) → moving `_checkPrintArgs` to `03-checker/02` `builtins.go` removes the dependency cleanly | `grep -n 'cloneStructTypeNode\|printOperandForm\|_checkPrintArgs' src/typechecker/*.js` |
| `types.js` deferred helpers | `02-frontend/02` explicitly deferred `Scope`, `PackageScope` (`types.js:1458-1682`), `declPackages`/`declFiles` (`:1359-1364`), `bindTypeParamPeers`/`peersOf` (`:1369-1384`), and `compositeLitIndices`/`compositeLitMaxIndex` (`:576-596`, imported by `src/backend/{js/expressions,wasm/emit-exprs}.js`) to `03-checker/01` | Read of `02-frontend/02` *Excluded: deferred* and `src/typechecker/types.js` |
| `resolver.Checker` Layer-5 vs Layer-2 boundary | `02-frontend/07` defines `resolver.Checker` in `internal/resolver` (Layer 2) referencing `*dts.DeclarationPackage` (`internal/dts`, Layer 2) and `resolver.ImportedPkg`. Because `internal/checker` is Layer 5 (`01-prep/04` `scripts/check-go-layers.js`), it cannot import `internal/dts` or `internal/resolver`. Fix: `internal/checker` defines its own Layer-5 `DeclarationPackage` (built solely from `string`, `[]string`, `*jscompat.OrderedMap`, `types.Type` — all Layer 8) and `ImportedPkg`; `internal/daemon` (Layer 1) / `internal/compiler` (Layer 2) adapts `resolver.Checker` to `*checker.Checker` | Read of `01-prep/04` `LAYERS` table and `02-frontend/07` `resolver.Checker` |
| Intra-plan order | `operand-text.js` (only imports `const-fold.js`) is imported by `constants.js` and `assignability.js`; `operators.js` is imported only by `assignability.js` (`_operatorDefined`, `operandKindOf`). Leaf modules (`const_fold`, `operand_text`, `operators`, `init_order`) therefore land first | `grep import src/typechecker/*.js` |

### Root: `Info` must replace every downstream-read AST annotation

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Info contract | On `e675f845`, `src/typechecker/*.js` has `161` raw `._x =` names, of which `64` are `this._x` `TypeChecker` instance fields (`_currentFile`, `_currentSource`, `_loopDepth`, `_externalNames`, …) and `99` are non-`this` writes (`80` read in `src/lower`, `src/backend`, `src/link`, `src/compiler.js`; `19` checker-internal, matching `01-prep/02`): `_addressTaken _asComplex _assertType _blankField _boundLocal _boxedImport _builtinName _c64Const _col _commaOk _commaOkMap _comparable _complexIncDec _complexInit _const _constInt _constLen _convTerms _conversionTargetType _coreType _decl _declNode _decls _derefRecv _elemType _embedKind _embedType _f32Const _floatConst _fwdArgs _fwdIface _generic _genericFnType _goDest _hasDefer _ifaceBox _ifaceKey _ifaceKeyDyn _ifaceKeyParam _ifaceKeyType _ifaceNamedType _ifacePtrFields _ifaceSrc _implicitDeref _importBound _importedVar _intConst _is64Bit _isIterator _isMethodExpr _isMethodValue _isNamespace _isTypeConversion _isTypeRef _line _mapKeyEnc _mapKeyType _mapValueType _methodDecl _methodExprRecv _multiForward _namesDeclType _namesTypeParam _native _nilableUnion _pkgName _positionalField _ptrRecv _rangeBox _redecl _resolvedName _shadowsGlobal _stdName _target _type _typeArgs _typeSetEmbeds _typedComplexConst _types _yieldParams`. `02-frontend/01` bans `._*` fields on the Go AST (`_line`/`_col` become `token.Pos`; type-object fields stay in `internal/types`). `01-prep/02` moves the rest into `src/typechecker/info.js`, which Go's `Info` mirrors 1:1 | Node non-`this` write-inventory probe across `src/typechecker/*.js` on `e675f845` (matches `01-prep/02`) |

### Root: declaration rules (verified on `e675f845`, post-v2.3.0 `06-hardening-2`)

All declaration rules below are already enforced by the JS checker on `e675f845` (after `06-hardening-2` merged); Go ports these rules directly with Go 1.26's wording (only `[1<<70]int` still diverges — see *Known divergences*).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Recursive types | `type T struct{ t T }`, `type A [2]A`, mutual `A`/`B`, generic `type L[T any] struct{ next L[T] }`: JS and Go both reject with `invalid recursive type: T refers to itself` / `invalid recursive type A`. Control: `*L`, `[]L`, `map[int]L`, `func(L) L` fields → OK on both | Probes `rec_struct`, `rec_array`, `rec_mutual`, `rec_generic`, `rec_ptr_ok` on `e675f845` |
| `main`/`init` | `func main() int` → `func main must have no arguments and no return values`; `var f = init` / `init()` → `undefined: init` on both JS and Go | Probes `main_sig`, `init_ref`, `init_call` on `e675f845` |
| Blank `_` funcs/methods | Two `func _()` / `func (T) _()` → OK on both JS and Go | Probe `blank_funcs` on `e675f845` |
| Struct rules | Field and method `X` → `field and method with the same name X`; `struct{ *I }` → `embedded field type cannot be a pointer to an interface` on both JS and Go | Probes `field_method`, `embed_ptr_iface` on `e675f845` |
| Uninstantiated generic | `var x L` with `type L[T any]` → `cannot use generic type L[T any] without instantiation` on both JS and Go | Probe `uninst_generic` on `e675f845` |
| `...` placement | `func g(a ...int, b int)`, func literal, func type → `can only use ... with final parameter` on all three in both JS and Go | Probes `variadic_decl`, `variadic_lit`, `variadic_type` on `e675f845` |
| Array lengths, import shadowing, init cycles | `[-1]int` → `invalid array length -1 (untyped int constant -1)`; `[1.5]int` → `invalid array length 1.5 (untyped float constant): must be integer`; `var fmt = 1` after `import "fmt"` → `fmt already declared through import of package fmt ("fmt")` (JS has no line:col); `var a = b; var b = a` → `initialization cycle for a: a refers to b refers to a` | Probes `neg_arr`, `frac_arr`, `shadow_import`, `init_cycle` on `e675f845` |

### Known divergences (constant folding & array-length overflow)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Float conversions | None at the checker: `float64(1<<64)`, `float64(1<<63)`, `float64(1e20)`, `float32(1<<100)`, `0.1+0.2 == 0.3` print the same on JS as on Go 1.26 | Probe `p1` (`node <out>.js` vs `go run`) |
| `[1<<70]int` vs `s[1<<70]` | On `e675f845`, JS rejects `s[1<<70]` (`1 << 70 (untyped int constant 1180591620717411303424) overflows int`, via `checkConstIndex` → `03-checker/02`), but STILL accepts `var a [1<<70]int` (`JS: OK`), while Go 1.26 rejects it (`invalid array length 1 << 70 (untyped int constant 1180591620717411303424)`). Go's `resolve.go` enforces Go 1.26's overflow check (record in `go-divergences.json` if a JS test exercises it) | Probes `huge_arr`, `huge_idx` on `e675f845` + `go vet` (go1.26.0) |
| Shift/precision bounds | JS `MAX_SHIFT = 4096n` leaves shifts >4096 bits to runtime, whereas `go/constant.Shift` accepts arbitrary `uint` shifts. For huge untyped floats, both JS (`MAX_RAT_BITS = 4096` → approximate `{m, e}`) and Go (`go/constant` `maxExp = 4 << 10` = 4096 → `prec = 512`-bit `big.Float`) switch to approximate float representation past 4096 bits, so only extreme float precision/rounding past 4096 bits can differ; measure in Task 1 and list each difference here | `src/typechecker/const-fold.js:32-35`; `/usr/local/go/src/go/constant/value.go:69,351,1285` |

---

## Approach

### 1. Architecture & Design Decisions
- **Leaf modules first:** `const_fold.go`, `operand_text.go`, `operators.go`, and `init_order.go` depend only on `internal/types`/`internal/ast` and each other (`operand-text.js` → `const-fold.js`; `operators.js`, `init-order.js` → `types.js`), so they land as pure functions before any `Checker` code.
- **Exact constant arithmetic (`const_fold.go`):** Thin wrapper around `go/constant.Value` + `math/big` for untyped bool/rune/int/float/complex/string constants, exact shifts, `iota`, and representability. Exposes `FoldConstExpr`, `ConstIntValue`, `ConstFromLit`, and `ConstToLit` for `04-lowering/01`, `05-js-backend/01`, and `07-wasm-backend/01–02`. Backends that need JS's float64 view read `constant.Float64Val`, never a second representation.
- **`exprChecker` seam (`seam.go`):** `type exprChecker interface { checkExpr(e ast.Expr, s *Scope) types.Type; checkTopDecl(d ast.Decl, s *Scope) }`, held as `Checker.exprs`. `03-checker/01` code calls `c.exprs.checkExpr` (array sizes, `_constArrayLen`, `_notATypeSelector`) and `c.exprs.checkTopDecl` (`_checkTopDeclsPass`, `checkBody`). `03-checker/01` tests install `fake_exprs_test.go`, which types constant-foldable expressions and identifiers, treats `checkTopDecl` as a no-op, and fails on unexpected expression kinds; `03-checker/02` Task 1 installs the real `checkExpr` and Task 6 wires `checkTopDecl`. No other `03-checker/02` symbol is referenced.
- **Helpers & `clone_ast.go` move here (`helpers.go`, `clone_ast.go`):** The 21-method (274L) helper closure from `expressions.js`/`statements.js` and `cloneStructTypeNode` (`clone-ast.js`, 15L, needed by `_expandGenericStructDefs` so expanded structs have distinct AST node pointers in `Info`) are ported in this plan; `03-checker/02` reuses them. Conversely, `_checkPrintArgs` (`constants.js:752-776`) moves to `03-checker/02` `builtins.go` alongside `print_operand.go`.
- **Layer-5 declaration package bridge (`checker.go`):** `internal/checker` defines `DeclarationPackage` (`Name`, `Types`, `Values`, `Keys` as `*jscompat.OrderedMap`, `Requires`) and `ImportedPkg` (`Name`, `Path`) using only Layer-8 packages (`internal/types`, `internal/jscompat`), so `internal/checker` (Layer 5) never imports `internal/dts` or `internal/resolver` (Layer 2). `03-checker/02` (`internal/daemon/check_load.go`, Layer 1) and `04-lowering/02` (`internal/compiler`, Layer 2) wrap `*checker.Checker` in a thin adapter satisfying `resolver.Checker`.
- **Immutable `Info` side-table (`info.go`):** `Types` holds `TypeAndValue{Type, Value constant.Value, Mode}` (replaces `_type`, `_const`, `_cconst`, `_intConst`, `_floatConst`, `_constInt`, `_isTypeRef`, `_isTypeConversion`, …), plus `Defs`, `Uses`, `Selections`, `Instances`, `BlankFields`, `Signals`, `Embeds`, and further fields as the mapping requires. A doc-comment table in `info.go` maps each downstream-read AST annotation from the 80-name inventory (excluding `_line`/`_col` and type-object annotations) to its `Info` field; zero mutation of cached `ast.Node`s. Since `01-prep/01–02` the JS checker already has this shape: `src/typechecker/info.js` is the source of truth for field and accessor names (Go uses the same names, exported), and `info_test.go` checks its table against the one in `info.js` so the two cannot drift. `03-checker/02`'s `check` stage then diffs the serialized `Info` of both compilers (`01-prep/05` `GOFRONT_PARITY_STAGE=check`). Maps are keyed by AST node pointer and only looked up, never iterated for output.
- **One shared rule per mechanism:** Recursive-type cycle walk in `resolve.go`; uninstantiated-generic rejection in `resolveTypeNode`; variadic `...` placement shared by `FuncDecl`/`FuncLit`/`FuncType` (they all reach `_resolveFuncTypeNode`); the single operator operand-kind table in `operators.go` (`operandKindOf`/`operatorDefined`), consumed by assignability's `_operatorDefined` and through it by every operator check in `03-checker/02`; Go-worded formatting in `operand_text.go`.

### 2. Invariants & Safety Bounds
- Diagnostics are emitted in JS source order, never by iterating Go `Info` maps (`01-prep/04` *Deterministic output*).
- Columns count UTF-16 code units (`01-prep/04` *Source positions*).
- `internal/checker` sits at Layer 5 (never imports Layer 2 `internal/dts`/`internal/resolver`); Layers 3 (`backend/*`) and 4 (`lower`) may import it.
- Cached ASTs stay deeply read-only (`go test -race`).
- Every task commit compiles and passes `go vet . ./cmd/... ./internal/...`: no `03-checker/01` file references a `03-checker/02` symbol except through `exprChecker`.

### 3. Edge Cases & Error Handling
- Recursive types (`struct{ t T }`, `[2]A`, mutual `A`/`B`, generic `struct{ next L[T] }`) rejected via the resolving-set walk; pointer/slice/map/func/interface break cycles.
- `main`/`init` signatures and `init` value/call references rejected with Go's wording; blank `_` funcs/methods are never registered and never collide.
- Field-and-method same name, embedded `*I`, and package-level names shadowing imports rejected cleanly.
- Array lengths: negative, non-integer, and non-representable (`1<<70`) constants rejected with Go's wording; a non-constant length reaching the seam reports `array length … must be constant`.

---

## Implementation Tasks

Tasks below are file-level and pre-refinement: each exceeds the Step 4.2 budget and must be split (bottom-up over the method call graph) when the plan is refined after `01-prep/02` lands.

- [ ] Task 1: Wrap `go/constant` & `math/big` for GoFront constant values
  - Files: `internal/checker/const_fold.go`
  - Test: `internal/checker/const_fold_test.go` (untyped int/float/complex/rune/bool/string, shifts incl. past 4096 bits, divisions, `float64` conversion of `1<<64`/`1<<63`/`1e20`, `1<<70` not representable as `int`, `ConstFromLit`/`ConstToLit`/`FoldConstExpr`/`ConstIntValue`)
  - Done when: matches Go 1.26 exact semantics; each JS difference listed under *Known divergences*
- [ ] Task 2: Port `operand_text.go` (Go-worded operand & constant text)
  - Files: `internal/checker/operand_text.go`
  - Test: `internal/checker/operand_text_test.go` (`exprText`, `operandKind`, `constValueText`: `x (variable of type X)`, untyped constant text, full struct/interface types)
  - Done when: output matches `src/typechecker/operand-text.js` on the same inputs
- [ ] Task 3: Port `operators.go` (unary/binary/comparison/shift operand-kind table)
  - Files: `internal/checker/operators.go`
  - Test: `internal/checker/operators_test.go` (every operator × operand kind in `OPERAND_KINDS`/`UNARY_OPERAND_KINDS`)
  - Done when: `operandKindOf`/`operatorDefined` agree with `src/typechecker/operators.js` for every operator and kind
- [ ] Task 4: Port package `init` order & dependency cycle detection
  - Files: `internal/checker/init_order.go`
  - Test: `internal/checker/init_order_test.go` (mirrors `test/unit/language/init-order.test.js`; `var a = b; var b = a` cycle)
  - Done when: `OrderPackageInits`/`orderVarSpecsForTyping` give the order of `src/typechecker/init-order.js`
- [ ] Task 5: Implement `Scope`, `PackageScope`, `types.js`-deferred peer/decl-owner/composite-literal helpers (`declPackages`, `declFiles`, `bindTypeParamPeers`/`peersOf`, `CompositeLitIndices`/`CompositeLitMaxIndex`), `Info`, `clone_ast.go`, and the `exprChecker` seam
  - Files: `internal/checker/scope.go`, `internal/checker/info.go`, `internal/checker/seam.go`, `internal/checker/clone_ast.go`
  - Test: `internal/checker/scope_test.go` (file-scoped imports, predeclared shadowing, `CompositeLitIndices`/`CompositeLitMaxIndex`), `internal/checker/info_test.go` (the mapping table covers all downstream-read AST annotations and equals the table in `src/typechecker/info.js` from `01-prep/01–02`), `internal/checker/fake_exprs_test.go`
  - Done when: `go test ./internal/checker -run 'Scope|Info'` passes
- [ ] Task 6: Port the `Checker` core from `index.js` lines 160–881 (constructor incl. `labelScope`/`newLabelScope`, `_setupGlobals`, import/namespace/foreign-type binding, Layer-5 `DeclarationPackage`/`ImportedPkg` types and declaration-package helpers, exported-symbol getters, `recordBlocker`, `err`/`warn`, `_setCurrentFile`, `_atFile`)
  - Files: `internal/checker/checker.go`
  - Test: `internal/checker/checker_test.go` (universe and import bindings per file, diagnostics in source order with UTF-16 columns, `-count=5` stable)
  - Done when: `go test -race -count=5 ./internal/checker -run Checker` passes
- [ ] Task 7: Port the 21-method (274L) type-helper closure from `expressions.js`/`statements.js`
  - Files: `internal/checker/helpers.go`
  - Test: `internal/checker/helpers_test.go` (`_coreType`, `_typeSetTerms`, `_deepUnderlying`, `_isScalarStorageType`, `_assignableQuietly` on basic, named, interface and type-parameter inputs)
  - Done when: results match the JS helpers on the same inputs
- [ ] Task 8: Port `resolveTypeNode`, recursive cycle walk & struct/interface/func-type rules, with the methods it calls in other files
  - Files: `internal/checker/resolve.go`, `internal/checker/constants.go` (only `_constValue`, `_constIntValue`, `_nonIntegerConst`, `_earlyExprType` and their closure), `internal/checker/assignability.go` (only `implements`, `_resolvedTypeParamConstraint` and their closure), `internal/checker/register.go` (only `_definedEmptyInterface`, `_underlyingOver`, `_registerEmbedder`, `_promoteEmbeddedInto`, `_injectTypeParams` and their closure)
  - Test: `internal/checker/resolve_test.go` (type expressions against hand-built scopes: arrays, slices, maps, funcs, structs, interfaces, generics; `*I` embed; `...` placement in a func type; resolving-set cycle detection on placeholder types)
  - Done when: `go test ./internal/checker -run Resolve` passes with Go 1.26's wording
- [ ] Task 9: Port the rest of constant evaluation (excluding `_checkPrintArgs` → `03-checker/02`), `iota`, array-length & complex constant rules
  - Files: `internal/checker/constants.go`, `internal/checker/assignability.go` (only `_checkShiftContext`, `_isInterfaceType`, `_rejectUntypedNil`, `_untypedConstText` and their closure)
  - Test: `internal/checker/constants_test.go` (mirrors `test/unit/language/constants.test.js`, `test/unit/types/complex.test.js`, `test/unit/types/array-length.test.js`; `[-1]int`, `[1.5]int`, `[1<<70]int`)
  - Done when: `go test ./internal/checker -run Const` passes
- [ ] Task 10: Port the `index.js` registration passes (`checkAll` driver through `_reportInitCycles`, `_checkEmbedDirectives`, `_collectTypesPass`…`_offerStructEmbed`, `collectType`…`_attachMethod`, `_collectCssDecl`, `_collectTemplDecl`, `_checkIntrinsic`, `_checkNative`, `_reportLocalTypeRedeclared`); `checkTopDecl` calls go through `exprChecker` (no-op until `03-checker/02` wires them)
  - Files: `internal/checker/register.go`, `internal/checker/checker.go`
  - Test: `internal/checker/register_test.go` (recursive structs/arrays/mutual/generic with pointer/slice/map/func controls, `main`/`init` signatures and `init` value/call, blank `_` funcs/methods, duplicate decls, import-name shadowing, field-method clash, uninstantiated generic in var/param/field/conversion, `...` placement in decl and literal, `var a = b; var b = a`, method promotion, `//go:embed` directive placement)
  - Done when: every declaration row in *Verified Gaps* reports Go 1.26's wording, and the controls pass
- [ ] Task 11: Port the rest of `assignability.go` (assignability, interface satisfaction, `any`, conversions, operator checks over the Task 3 table)
  - Files: `internal/checker/assignability.go`
  - Test: `internal/checker/assignability_test.go` (mirrors `test/unit/types/identity.test.js`, `test/unit/types/any-assertion.test.js`, and the operand-kind cases of `test/unit/types/numeric-operands.test.js`; `cannot use x (… of type X) as Y value in <context>`)
  - Done when: `go test -race -count=5 ./internal/checker`, `go vet . ./cmd/... ./internal/...`, `node scripts/check-go-layers.js`, and `npm run check` pass
