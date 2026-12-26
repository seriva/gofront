# Type Model, Predicates, Identity & Promotion in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-tokens-and-ast-plan.md](01-tokens-and-ast-plan.md). Prerequisite for [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md), [07a-dts-parser-plan.md](07a-dts-parser-plan.md), and Stage `03-checker` (`internal/checker`). Ports `src/typechecker/types.js` lines 1–52, 426–1472 (`Scope`/`PackageScope` at 1473–1697 go to `03-checker/01`; host/registry tables at 53–425 go to `02-frontend/03`). Re-audited 2026-12-26 on `383e69e2` (+15L shift after line 375 from `07-runtime-speed-size` adding 13 `NATIVES`). Includes the `.d.ts` and built-in namespace marks required by `02-frontend/03` & `02-frontend/07a` (`Promise`, `Namespace` incl. `Scope`/`Dictionary`/`BuiltinPath`/`Simd`/`Nullable`, `Interface` incl. `Fields`/`UnionText`/`ElemType`/`IsTypedArray`/`IsOpen`/`Excluded`, `Union`/`UnionTerm`, `Basic.Alias`/`HostAny`, `Nullable` across `Basic`/`Func`/`Slice`/`Promise`/`Tuple`/`Namespace`, `Func.HostFunc`/`Dts`/`MinArgs`/`Ns`, `Builtin`, `DotImportMessage`, `AliasArg`). **Model tier:** Qwen4.  
**Release note:** None — internal groundwork for the Go compiler with no user-visible change (the v3.0.0 entry is written by `08-release/03`).  

---

## Goal

Build `internal/types` as pure data and pure functions mirroring `src/typechecker/types.js` (one Go struct per JS type `kind`, singletons, `TypeCheckError`/`UnsupportedError`, predicates, printing, `Identical`, and method/field promotion), with zero dependency on `internal/ast`.

**Done means:**
- `go test -race -count=5 ./internal/types/...` passes with deterministic output.
- Every JS type kind, singleton (`BYTE == UINT8`, `RUNE == INT32`, `ERROR`, `COMPARABLE`, `NIL`, `UNTYPED_*`, `DECLARED_ANY`/`TAINTED_ANY`), predicate, `TypeStr`/`DisplayTypeName`, `Identical`, and promotion helper matches JS `src/typechecker/types.js`.
- `internal/types` imports nothing from `internal/ast`, and `node scripts/check-go-layers.js` + `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Pure Go type model mirroring `src/typechecker/types.js` (lines 1–52, 426–1472): one struct per JS `kind`, singletons, errors, predicates, printing, `DotImportMessage`, `Identical`, `CopyType`, method & field promotion, plus `.d.ts`/built-in namespace marks consumed by `internal/dts` and `internal/types/stdlib` | `internal/types/{types,universe,errors,predicates,interop,interop_any,print_helpers,print,identity,identity_shape,methods,fields,fields_helpers}.go` | |
| **Excluded: runtime / platform** | Using `go/types` directly | GoFront has JS interop (`Promise`, `Namespace`, `HostFunc`, `Dts`, `HostAny`, `Nullable`, `Dictionary`, `Shared`, `SIMD`), custom error formatting, and JS-identical `typeStr` | Custom model guarantees exact parity across checker, `.d.ts`, and backends |
| **Excluded: deferred** | Host/registry tables (`src/typechecker/types.js:53-425`) and `src/typechecker/stdlib/` | [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md) | Separated into `internal/types/stdlib` |
| **Excluded: deferred** | Scope objects and checker-owned mutable side tables in `types.js` | `Scope`, `PackageScope` (`src/typechecker/types.js:1473-1697`); `declPackages`, `declFiles`, `bindTypeParamPeers`/`peersOf` WeakMaps (`:1374-1405`); `compositeLitIndices`/`compositeLitMaxIndex` (`:591-612`, read checker-written `_index` on AST nodes) | `03-checker/01` (`Scope`, universe registration, `Info` side-table); `internal/types` must not import `internal/ast` |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; original probes on `ff333997`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Type kinds | JS types are objects keyed by `kind`: `basic`, `untyped`, `named`, `pointer`, `slice`, `array`, `map`, `struct`, `interface` (unions are `interface.unionConstraint`, plus `_unionText`, `_typeSetEmbeds`, `_comparable`, and web-table `fields`/`_elemType`/`_isTypedArray`/`_isOpen`/`_excluded`), `func` (`params`, `returns`, `variadic`, `async`), `tuple`, `typeParam` (`_blank`), `promise`, `simd` (`simd`, `elem`, `lanes`, `methods`), `shared` (`elem`, `shared`, `methods`), `namespace` (incl. `_scope`), `generic`, `builtin` (`{ kind: "builtin", name }`), and `aliasArg` (`{ kind: "aliasArg", type }`). No alias/union/package kind: aliases are resolved, a `basic` may carry an `alias` display name | `grep -rhoE 'kind: *"[a-z]…"' src/typechecker src/dts-parser.js`; `typeStr` cases (`src/typechecker/types.js:902-955`); `src/typechecker/stdlib/{index,shared,simd,web}.js` |
| Singletons | `BYTE = UINT8` and `RUNE = INT32` are the same objects (`src/typechecker/types.js:439,444`); `uintptr` is unexported (`:443`); `DECLARED_ANY`/`TAINTED_ANY` are flagged `any` variants; `ERROR` is an `*Interface` singleton (`:456`); `COMPARABLE` is a **`*Basic`** (`{ kind: "basic", name: "comparable" }` at `:502`), not an interface; untyped nil is `NIL` (`basic`), not an untyped kind; `UNTYPED_RUNE` is `untyped` int with `rune: true` | `src/typechecker/types.js:432-503` |
| `.d.ts` & built-in marks | `internal/dts` (`02-frontend/07a`), `internal/types/stdlib` (`02-frontend/03`), checker, and JS backend read `Promise{Elem, Nullable}`, `Namespace{Name, Scope, Members, Types, Kinds, DtsType, Dictionary, Extends, Bases, ValueType, Pkg, BuiltinPath, Simd, Nullable}` (`_scope` set at `src/dts-parser.js:688` and compared by `identicalShape` at `types.js:1124`), `Basic.{Alias, Nullable, HostAny}`, `Func.{HostFunc, Dts, MinArgs, HasMinArgs, Ns, Nullable}`, `Slice.Nullable`, `Tuple.Nullable`, and `Interface.{Fields, UnionText, ElemType, IsTypedArray, IsOpen, Excluded}` (`web.js:125-189,341-361`) | Probe of `parseDts`/`parseDeclarationPackage` over `stdlib/` & fixtures; `src/dts-parser.js:688,1098-1152`; `src/typechecker/stdlib/{shared,simd,web}.js` |
| Promotion & AST-free invariant | JS keeps `promotedMethods` in a `WeakMap` (`types.js:1176`) so `copyType` of a struct does not share promotions, and `embeddedFieldName` reads `f.astType?.name` (`:1206`). In Go (`internal/types` must not import `internal/ast` and avoids mutable global WeakMaps), `StructField` holds pre-extracted `EmbeddedName string` (set by the checker from AST) and `Struct` holds `PromotedMethods *jscompat.OrderedMap[string, PromotedMethod]` cleared to `nil` by `CopyType`. Similarly, `Named`/`Generic` use AST-free `DeclID any` + `GenericOf, Generic *Generic` so `Identical` implements `declOf(t)` (`types.js:1022-1046`) without importing `internal/ast` | Read of `src/typechecker/types.js:1022-1046,1153-1225` |
| Surface | `types.js` exports **107** symbols (incl. `dotImportMessage` at `:898`, added by `05-hardening`); host/registry tables (`BROWSER_GLOBALS` … `NATIVES`, `:53-425`) move to `internal/types/stdlib` (`02-frontend/03`) | `grep -nE '^export ' src/typechecker/types.js \| wc -l` → 107 |
| Errors | `TypeCheckError` message `Type error[ in <file>][ at line L:C]: <msg>[\n  <hint>][\n  L \| <line>\n     ^]` (`src/typechecker/types.js:15-44`); `UnsupportedError` carries only a message (`:46-52`) | Read of `src/typechecker/types.js:15-52` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. `internal/types`
`internal/types` imports nothing from `internal/ast`. One Go struct per JS type `kind`, fields mirroring the JS object's properties as `src/typechecker/` and `src/dts-parser.js` build them; `Kind()` returns the JS string.
```go
package types

type Type interface {
	Kind() string // "basic", "untyped", "named", ...
	typeNode()
}

// Basic{Name, Alias string; Declared, Tainted, Nullable, HostAny bool}
// Untyped{Base string; Rune bool}
// Named{Name string; Underlying Type; TypeArgs []Type; SubstOf *Named; DeclID any; GenericOf, Generic *Generic}
// Pointer{Base Type}   Slice{Elem Type; Nullable bool}   Array{Elem Type; Size int; HasSize bool}   Map{Key, Value Type}
// Struct{Name string; TypeArgs []Type; Fields *jscompat.OrderedMap[string, Type]; Methods *jscompat.OrderedMap[string, *Func]; StructFields []StructField; Embeds []Type; FieldOwner *jscompat.OrderedMap[string, string]; PromotedMethods *jscompat.OrderedMap[string, PromotedMethod]}
//   StructField{Names []string; Type Type; Tag string; Embedded bool; EmbeddedName string}
//   PromotedMethod{Depth int; ViaPtr bool; Source, MType *Func; Ambiguous bool}
// Interface{Name string; Fields *jscompat.OrderedMap[string, Type]; Methods *jscompat.OrderedMap[string, *Func] (source order); UnionConstraint *Union; UnionText string; TypeSetEmbeds []Type; Comparable, IsTypedArray, IsOpen bool; ElemType Type; Excluded *jscompat.OrderedSet[string]}
//   Union{Terms []UnionTerm}   UnionTerm{Approx bool; Resolved Type}
// Func{Params, Returns []Type; Variadic, Async, HostFunc, Dts, Nullable bool; MinArgs int; HasMinArgs bool; Ns *Namespace}
// Tuple{Types []Type; Nullable bool}   TypeParam{Name string; Constraint Type; Blank bool}
// Promise{Elem Type; Nullable bool}
// SIMD{SIMD string; Elem Type; Lanes int; Methods *jscompat.OrderedMap[string, *Func]}
// Shared{Elem Type; Shared string; Methods *jscompat.OrderedMap[string, *Func]}
// Builtin{Name string}   AliasArg{Type Type}   Generic{Name string; Underlying Type; DeclID any}
// Namespace{Name, Scope string; Members, Types *jscompat.OrderedMap[string, Type]; Kinds *jscompat.OrderedMap[string, string]; DtsType, Dictionary, Simd, Nullable bool; Extends []string; Bases []*Namespace; ValueType Type; Pkg, BuiltinPath string}

var (
	INT, INT8, INT16, INT32, INT64, UINT, UINT8, UINT16, UINT32, UINT64 *Basic
	FLOAT32, FLOAT64, COMPLEX64, COMPLEX128, STRING, BOOL, ANY, DECLARED_ANY, TAINTED_ANY, VOID, NIL, COMPARABLE *Basic
	BYTE = UINT8 // same pointer, as in JS
	RUNE = INT32 // same pointer, as in JS
	ERROR *Interface
	UNTYPED_INT, UNTYPED_FLOAT, UNTYPED_STRING, UNTYPED_BOOL, UNTYPED_RUNE, UNTYPED_COMPLEX *Untyped
)
// uintptr stays unexported. BASIC_TYPES, SIZED_INT_NAMES, SIZED_FLOAT_NAMES,
// CMP_OPS, LOG_OPS are ordered slices plus lookup helpers.

type TypeCheckError struct { File string; Line, Col int; Message, Hint, Source string }
func (e *TypeCheckError) Error() string // the exact JS message format (src/typechecker/types.js:15-44)
type UnsupportedError struct { Message string }
func (e *UnsupportedError) Error() string
```
Functions (Go names are the JS names exported, e.g. `typeStr` → `TypeStr`; signatures follow the JS parameters, JS option objects become parameters):
- Predicates (`src/typechecker/types.js:534-820`): `IsNumeric`, `IsInteger`, `IsFloat`, `IsString`, `IsBool`, `Is64BitInt`, `Is64BitUnsigned`, `UnderlyingOf` (≤32 named hops), `TypedArrayConstructorForElem`, `IsTypedArraySlice`, `IsComplex`, `IsPlainBoxUnderlying`, `IsComplex64`, `IsComplexOrNumeric`, `IsAny`, `SignalOf`, `CallsSignalGet`, `AnyKind`, `MentionsTypeParam`, `IsNil`, `IsVoid`, `IsPointer`, `IsArray`, `IsUntyped`, `DefaultType`.
- Printing & messages (`:826-955`, `:1414-1442`): `DotImportMessage`, `TypeStr` (using a per-call `printing map[Type]bool` instead of JS's module-global `const printing = new Set()` at `:826`, keeping it race-free under `go test -race`), `DisplayTypeName`, `DeclaredName`, `SuffixPackageName`, `LOCAL_TYPE_SUFFIX`.
- Identity & copy (`:957-1175`): `Identical(a, b Type, ignoreTags bool) bool`, `CopyType(t Type) Type` (pure shallow clone clearing `PromotedMethods = nil` on copied `*Struct`, matching JS's `WeakMap` non-sharing invariant; callers assign any extra fields on the returned copy).
- Promotion (`:1176-1373`, `:1395-1413`, `:1453-1472`): `IsAmbiguousPromotion`, `PromotesMethod(s *Struct, name string) (promoted, known bool)` (tri-state matching JS `null | boolean` at `:1192-1196`), `AmbiguousPromotions` (reading `Struct.PromotedMethods`), `EmbeddedFieldName` (reads `StructField.EmbeddedName` then `Type`, never AST), `IsPromotedStructField`, `PromotedFieldPath`, `FieldDepth`, `IsAmbiguousFieldSelector`, `IsMethodPromotedOverField`, `LiveStructFields`, `OwnStructFields`, `SelectsField`, `IsExported`, `CopyFieldOwner` (sets the owner while the struct is still being built, before it is shared), `BlankTypeParamName`, `IteratorYieldParams`.

### 2. Invariants & Safety Bounds
- Layer 8; `internal/types` never imports `internal/ast` (may import `internal/jscompat` at layer 8 for ordered maps).
- Go maps are lookup-only; field/method lists and tables keep JS insertion/source order (`01-prep/04` *Deterministic output*).
- Singleton package-level types are never mutated after `init`; `TypeStr` allocates its `printing` cycle map per call (zero shared mutable state under `-race`).

### 3. Edge Cases & Error Handling
- `UnderlyingOf` stops after 32 named hops so recursive aliases/defined types cannot loop infinitely.
- `Identical` tracks a seen pair set for recursive types; unions and type-set embeds are never identical.
- `TypeCheckError.Error()` handles omitted file, omitted line, hint, caret alignment, and missing source line identically to JS.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/04` *Go package pattern*).

- [ ] Task 1: `Type` interface and one struct per JS kind (19 kinds incl. `Namespace` with `Scope`, `Interface` with `Fields`/`UnionText`/`ElemType`/`IsTypedArray`/`IsOpen`/`Excluded`, `Union`/`UnionTerm`, `Named`/`Generic` with `DeclID`, `AliasArg`, `Builtin`, `SIMD`, `Shared`, plus `.d.ts`/built-in marks `Nullable`, `Dts`, `Dictionary`, `BuiltinPath`, `Simd`, `Blank`, and `Struct.PromotedMethods`)
  - Files: `internal/types/types.go`
  - Test: `internal/types/types_test.go` (`Kind()` string of every struct; `Interface` methods keep insertion order; `Namespace` ordered members/types)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 2: singletons and basic tables (`BASIC_TYPES`, `SIZED_*_NAMES`, `COMPARABLE` as `*Basic`, `CMP_OPS`, `LOG_OPS`, `ERROR` as `*Interface`)
  - Files: `internal/types/universe.go`
  - Test: `internal/types/universe_test.go` (`BYTE == UINT8`, `RUNE == INT32` by pointer; `COMPARABLE.Kind() == "basic"`; `DECLARED_ANY`/`TAINTED_ANY` flags; `UNTYPED_RUNE` base `int` + `Rune`; table order)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 3: `TypeCheckError` and `UnsupportedError`
  - Files: `internal/types/errors.go`
  - Test: `internal/types/errors_test.go` (exact `Error()` text for file/no file, line/no line, hint, context line with caret, missing source line)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 4: numeric/kind predicates, `UnderlyingOf`, `DefaultType` (`src/typechecker/types.js:522-570,634-673,782-820`)
  - Files: `internal/types/predicates.go`
  - Test: `internal/types/predicates_test.go` (each predicate on basic, untyped, named-over-basic, pointer; `UnderlyingOf` stops after 32 hops)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 5: TypedArray & Signal interop predicates (`TYPED_ARRAY_CONSTRUCTORS`, `TypedArrayConstructorForElem`, `IsTypedArraySlice`, `SIGNAL_TYPES`, `SignalOf`, `CallsSignalGet`; `:573-589,614-633,674-718`, ~85 JS LOC)
  - Files: `internal/types/interop.go`
  - Test: `internal/types/interop_test.go` (`[]float32` → `Float32Array`, `[]float64` stays plain, named element through a defined type, `SignalOf`/`CallsSignalGet`)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 6: `AnyKind` and `MentionsTypeParam` (`:719-781`, ~63 JS LOC)
  - Files: `internal/types/interop_any.go`
  - Test: `internal/types/interop_any_test.go` (`AnyKind` results across `any`/defined empty interfaces/`HostAny`, `MentionsTypeParam` nested types)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 7: `TypeStr` part helpers with per-call `printing map[Type]bool` (`literalTypeStr`, `structParts`, `interfaceParts`, `unionParts`, `signatureStr`; `:826-897`, ~72 JS LOC)
  - Files: `internal/types/print_helpers.go`
  - Test: `internal/types/print_helpers_test.go` (recursive struct/interface cycle guard, concurrent `-race` safety)
  - Done when: `go test -race -v ./internal/types` passes
- [ ] Task 8: `DotImportMessage`, `TypeStr`, `DisplayTypeName`, `DeclaredName`, `SuffixPackageName`, `LOCAL_TYPE_SUFFIX` (`:898-955,1414-1442`, ~87 JS LOC)
  - Files: `internal/types/print.go`
  - Test: `internal/types/print_test.go` (every kind incl. `untyped rune`, `basic.Alias`, `gofront/` prefix stripping, `Name__L<n>` locals, blank `TypeParam` `"_"`, `DotImportMessage`; expected strings taken from running JS `typeStr` on the same types)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 9: `Identical` structural helpers (`isAnyLike`, `funcResults`, `structFieldList`, `declOf` via `DeclID`, `identicalNamed`, `sameTag`, `identicalStruct`, `identicalInterface`, `identicalFunc`; `src/typechecker/types.js:957-1083`, ~120 JS LOC)
  - Files: `internal/types/identity.go`
  - Test: `internal/types/identity_test.go` (named vs structural using `DeclID`, anonymous structs/interfaces, `ignoreTags`, func params/returns/variadic)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 10: `Identical` top-level dispatch & shape comparison (`identicalShape` incl. `Namespace.Scope`, `identicalIn`, `Identical`, seen-pair cycle tracking, `ignoreTags`, unions/type-set embeds never identical; `src/typechecker/types.js:1084-1152,1163-1175`, ~85 JS LOC)
  - Files: `internal/types/identity_shape.go`
  - Test: `internal/types/identity_test.go` (`Namespace.Scope`, recursive types via the seen map, untyped `Rune` flag, unions/type-set embeds never identical)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 11: `CopyType(t Type) Type`, method promotion (`IsAmbiguousPromotion`, `PromotesMethod(s, name) (promoted, known bool)`, `AmbiguousPromotions`, `EmbeddedFieldName`; `:1153-1215`)
  - Files: `internal/types/methods.go`
  - Test: `internal/types/methods_test.go` (multi-level and pointer embedding, ambiguous same-depth promotion, tri-state `PromotesMethod` unknown vs false vs true, alias-named embedded field via `EmbeddedName`, `CopyType` clears `PromotedMethods` on copied struct)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 12: field promotion path & depth (`declaresField`, `IsPromotedStructField`, `embeddedStructOf`, `PromotedFieldPath`, `promotedFieldDepth`, `FieldDepth`, `IsAmbiguousFieldSelector`, `IsMethodPromotedOverField`; `src/typechecker/types.js:1217-1336`, ~120 JS LOC)
  - Files: `internal/types/fields.go`
  - Test: `internal/types/fields_test.go` (`PromotedFieldPath`, `FieldDepth`, ambiguous field selectors, field shadowing a promoted method)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 13: struct field listing, export & utility helpers (`LiveStructFields`, `OwnStructFields`, `SelectsField`, `IsExported`, `BlankTypeParamName`, `CopyFieldOwner`, `IteratorYieldParams`; `src/typechecker/types.js:1337-1373,1395-1398,1406-1413,1453-1472`, ~75 JS LOC)
  - Files: `internal/types/fields_helpers.go`
  - Test: `internal/types/fields_test.go` (`LiveStructFields`/`OwnStructFields`, `SelectsField`, `IsExported`, `BlankTypeParamName`, `CopyFieldOwner`, iterator signatures `func(yield func(K, V) bool)`)
  - Done when: `go test -race -count=5 -v ./internal/types` and `node scripts/check-go-layers.js` pass
