# Type Model, Predicates, Identity & Promotion in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-tokens-and-ast-plan.md](01-tokens-and-ast-plan.md) and [10-go-workspace-and-daemon-plan.md](../01-prep/10-go-workspace-and-daemon-plan.md) (`internal/jscompat`). Prerequisite for [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md), [09-dts-parser-plan.md](09-dts-parser-plan.md), and Stage `03-checker` (`internal/checker`). Ports `src/typechecker/types.js` (`TypeCheckError`/`UnsupportedError`, built-in singletons, predicates, printing, `Identical`, `CopyType`, method & field promotion; `Scope`/`PackageScope` go to `03-checker/01`; host/registry tables go to `02-frontend/03`). Re-audited on `a14b8df1` (`src/typechecker/types.js` unchanged since `383e69e2`) and upgraded to the low-tier (`Qwen4`) task contract with exact Go signatures, dependency tables, pseudocode, JS→Go gotchas, and concrete test assertions. Includes the `.d.ts` and built-in namespace marks required by `02-frontend/03` & `02-frontend/09` (`Promise`, `Namespace` incl. `Scope`/`Dictionary`/`BuiltinPath`/`Simd`/`Nullable`, `Interface` incl. `Fields`/`UnionText`/`ElemType`/`IsTypedArray`/`IsOpen`/`Excluded`, `Union`/`UnionTerm`, `Basic.Alias`/`HostAny`, `Nullable` across `Basic`/`Func`/`Slice`/`Promise`/`Tuple`/`Namespace`, `Func.HostFunc`/`Dts`/`MinArgs`/`HasMinArgs`/`Ns`, `Builtin`, `DotImportMessage`, `AliasArg`). **Model tier:** Qwen4.  
**Release note:** None — internal groundwork for the Go compiler with no user-visible change (the v3.0.0 entry is written by `08-release/03`).  

---

## Goal

Build `internal/types` as pure data and pure functions mirroring `src/typechecker/types.js` (one Go struct per JS type `kind`, singletons, `TypeCheckError`/`UnsupportedError`, predicates, printing, `Identical`, and method/field promotion), with zero dependency on `internal/ast`.

**Done means:**
- `go test -race -count=5 ./internal/types/...` and `go vet . ./cmd/... ./internal/...` pass with deterministic output.
- Every JS type kind, singleton (`BYTE == UINT8`, `RUNE == INT32`, `ERROR`, `COMPARABLE`, `NIL`, `UNTYPED_*`, `DECLARED_ANY`/`TAINTED_ANY`), predicate, `TypeStr`/`DisplayTypeName`, `Identical`, and promotion helper matches JS `src/typechecker/types.js`.
- `internal/types` imports nothing from `internal/ast`, and `node scripts/check-go-layers.js` + `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Pure Go type model mirroring `src/typechecker/types.js` (`TypeCheckError`/`UnsupportedError`, singletons, predicates, printing, `DotImportMessage`, `Identical`, `CopyType`, method & field promotion, plus `.d.ts`/built-in namespace marks consumed by `internal/dts` and `internal/types/stdlib`) | `internal/types/{types,universe,errors,predicates,interop,interop_any,print_helpers,print,identity,identity_shape,methods,fields,fields_helpers}.go` | |
| **Excluded: runtime / platform** | Using `go/types` directly | GoFront has JS interop (`Promise`, `Namespace`, `HostFunc`, `Dts`, `HostAny`, `Nullable`, `Dictionary`, `Shared`, `SIMD`), custom error formatting, and JS-identical `typeStr` | Custom model guarantees exact parity across checker, `.d.ts`, and backends |
| **Excluded: deferred** | Host/registry tables (`BROWSER_GLOBALS` … `NATIVES` in `src/typechecker/types.js`) and `src/typechecker/stdlib/` | [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md) | Separated into `internal/types/stdlib` |
| **Excluded: deferred** | Scope objects, checker-owned mutable side tables, and checker-only type-object fields in `src/typechecker/{types,index,resolve}.js` | `Scope`, `PackageScope`; `declPackages`, `declFiles`, `bindTypeParamPeers`/`peersOf` WeakMaps; `compositeLitIndices`/`compositeLitMaxIndex` (read checker-written `_index` on AST nodes); checker-only type-object fields (`Named.{Methods,PkgName,Target}`, `Struct.PkgName`, `Interface.{PkgName,UnionScope}`, `Generic.{TypeParams,IsAlias,Methods,Target,PkgName}`, `Func.{PtrRecv,PkgID,Native,DeclID}`, `TypeParam.DeclaredAs`, `Namespace.DtsPackage`) | `03-checker/01` (`Scope`, universe registration, `Info` side-table, and checker-only fields added when porting `index.js`/`resolve.js` — none of `02-frontend/03–10` uses them; `internal/types` must not import `internal/ast`) |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `a14b8df1` (`src/typechecker/types.js` unchanged since tag `2.3.0` `383e69e2`; original probes on `ff333997`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Type kinds | JS types are objects keyed by `kind` (19 kinds): `basic`, `untyped`, `named`, `pointer`, `slice`, `array`, `map`, `struct`, `interface` (unions are `interface.unionConstraint`, plus `_unionText`, `_typeSetEmbeds`, `_comparable`, and web-table `fields`/`_elemType`/`_isTypedArray`/`_isOpen`/`_excluded`), `func` (`params`, `returns`, `variadic`, `async`), `tuple`, `typeParam` (`_blank`), `promise`, `simd` (`simd`, `elem`, `lanes`, `methods`), `shared` (`elem`, `shared`, `methods`), `namespace` (incl. `_scope`), `generic`, `builtin` (`{ kind: "builtin", name }`), and `aliasArg` (`{ kind: "aliasArg", type }`). No alias/union/package kind: aliases are resolved, a `basic` may carry an `alias` display name | `grep -rhoE 'kind: *"[a-z]…"' src/typechecker src/dts-parser.js`; `typeStr` cases (`src/typechecker/types.js`); `src/typechecker/stdlib/{index,shared,simd,web}.js` |
| Singletons | `BYTE = UINT8` and `RUNE = INT32` are the same objects (`src/typechecker/types.js`); `uintptr` is unexported (`const UINTPTR`); `DECLARED_ANY`/`TAINTED_ANY` are flagged `any` variants; `ERROR` is an `*Interface` singleton; `COMPARABLE` is a **`*Basic`** (`{ kind: "basic", name: "comparable" }`), not an interface; untyped nil is `NIL` (`basic`), not an untyped kind; `UNTYPED_RUNE` is `untyped` int with `rune: true` | `src/typechecker/types.js` (`INT` .. `COMPARABLE`) |
| `.d.ts` & built-in marks | `internal/dts` (`02-frontend/09`), `internal/types/stdlib` (`02-frontend/03`), checker, and JS backend read `Promise{Elem, Nullable}`, `Namespace{Name, Scope, Members, Types, Kinds, DtsType, Dictionary, Extends, Bases, ValueType, Pkg, BuiltinPath, Simd, Nullable}` (`_scope` set by `src/dts-parser.js` and compared by `identicalShape`), `Basic.{Alias, Nullable, HostAny}`, `Func.{HostFunc, Dts, MinArgs, HasMinArgs, Ns, Nullable}`, `Slice.Nullable`, `Tuple.Nullable`, and `Interface.{Fields, UnionText, ElemType, IsTypedArray, IsOpen, Excluded}` (`src/typechecker/stdlib/web.js`) | Probe of `parseDts`/`parseDeclarationPackage` over `stdlib/` & fixtures; `src/dts-parser.js`; `src/typechecker/stdlib/{shared,simd,web}.js` |
| Promotion & AST-free invariant | JS keeps `promotedMethods` in a `WeakMap` (`src/typechecker/types.js`) so `copyType` of a struct does not share promotions, and `embeddedFieldName` reads `f.astType?.name`. In Go (`internal/types` must not import `internal/ast` and avoids mutable global WeakMaps), `StructField` holds pre-extracted `EmbeddedName string` (set by the checker from AST) and `Struct` holds `PromotedMethods *jscompat.OrderedMap[string, PromotedMethod]` cleared to `nil` by `CopyType`. Similarly, `Named`/`Generic` use AST-free `DeclID any` + `GenericOf, Generic *Generic` so `Identical` implements `declOf(t)` without importing `internal/ast` | Read of `src/typechecker/types.js` (`declOf`, `copyType`, `promotedMethods`, `embeddedFieldName`) |
| Surface | `src/typechecker/types.js` exports **107** symbols (incl. `dotImportMessage` added by `05-hardening`); host/registry tables (`BROWSER_GLOBALS` … `NATIVES`) move to `internal/types/stdlib` (`02-frontend/03`) | `grep -nE '^export ' src/typechecker/types.js \| wc -l` → 107 |
| Errors | `TypeCheckError` message `Type error[ in <file>][ at line L:C]: <msg>[\n  <hint>][\n  L \| <line>\n     ^]` (`src/typechecker/types.js` `TypeCheckError`); `UnsupportedError` carries only a message (`UnsupportedError`) | Read of `src/typechecker/types.js` (`TypeCheckError`, `UnsupportedError`) |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. `internal/types`
`internal/types` imports nothing from `internal/ast` (only Go stdlib and `github.com/seriva/gofront/internal/jscompat` at layer 8). One Go struct per JS type `kind`, fields mirroring the JS object's properties as `src/typechecker/` and `src/dts-parser.js` build them; `Kind()` returns the JS string. **All 19 concrete types MUST implement `Type` with pointer receivers (`func (*T) Kind() string`, `func (*T) typeNode()`)** so every `Type` value is a comparable pointer safe as a Go map key (`printing map[Type]bool`, `seen map[Type]bool`, `pending map[typePair]bool`) — a value receiver on a struct with slice fields panics at runtime on map insert.

```go
package types

type Type interface {
	Kind() string // "basic", "untyped", "named", ...
	typeNode()
}

// 19 concrete types (all pointer receivers):
// Basic{Name, Alias string; Declared, Tainted, Nullable, HostAny bool}
// Untyped{Base string; Rune bool}
// Named{Name string; Underlying Type; TypeArgs []Type; SubstOf *Named; DeclID any; GenericOf, Generic *Generic}
// Pointer{Base Type}   Slice{Elem Type; Nullable bool}   Array{Elem Type; Size int; HasSize bool}   Map{Key, Value Type}
// Struct{Name string; TypeArgs []Type; Fields *jscompat.OrderedMap[string, Type]; Methods *jscompat.OrderedMap[string, *Func]; StructFields []StructField; Embeds []Type; FieldOwner *jscompat.OrderedMap[string, string]; PromotedMethods *jscompat.OrderedMap[string, PromotedMethod]}
//   StructField{Names []string; Type Type; Tag string; Embedded bool; EmbeddedName string}
//   PromotedMethod{Depth int; ViaPtr bool; Source, MType *Func; Ambiguous bool}
// Interface{Name string; Fields *jscompat.OrderedMap[string, Type]; Methods *jscompat.OrderedMap[string, *Func]; UnionConstraint *Union; UnionText string; TypeSetEmbeds []Type; Comparable, IsTypedArray, IsOpen bool; ElemType Type; Excluded *jscompat.OrderedSet[string]}
//   Union{Terms []UnionTerm}   UnionTerm{Approx bool; Resolved Type}
// Func{Params, Returns []Type; Variadic, Async, HostFunc, Dts, Nullable bool; MinArgs int; HasMinArgs bool; Ns *Namespace}
// Tuple{Types []Type; Nullable bool}   TypeParam{Name string; Constraint Type; Blank bool}
// Promise{Elem Type; Nullable bool}
// SIMD{SIMD string; Elem Type; Lanes int; Methods *jscompat.OrderedMap[string, *Func]}
// Shared{Elem Type; Shared string; Methods *jscompat.OrderedMap[string, *Func]}
// Builtin{Name string}   AliasArg{Type Type}   Generic{Name string; Underlying Type; DeclID any}
// Namespace{Name, Scope string; Members, Types *jscompat.OrderedMap[string, Type]; Kinds *jscompat.OrderedMap[string, string]; DtsType, Dictionary, Simd, Nullable bool; Extends []string; Bases []*Namespace; ValueType Type; Pkg, BuiltinPath string}

// Helper result structs for multi-field JS returns:
type SignalInfo struct { Kind string; Elem Type }
type FieldStep struct { Name string; Type Type; IsPtr bool }
type FieldDepthInfo struct { Depth, Count int }
type FieldEntry struct { Name string; Type Type }
type BasicTypeEntry struct { Name string; Type *Basic }

var (
	INT, INT8, INT16, INT32, INT64, UINT, UINT8, UINT16, UINT32, UINT64 *Basic
	FLOAT32, FLOAT64, COMPLEX64, COMPLEX128, STRING, BOOL, ANY, DECLARED_ANY, TAINTED_ANY, VOID, NIL, COMPARABLE *Basic
	BYTE = UINT8 // same pointer, as in JS
	RUNE = INT32 // same pointer, as in JS
	ERROR *Interface
	UNTYPED_INT, UNTYPED_FLOAT, UNTYPED_STRING, UNTYPED_BOOL, UNTYPED_RUNE, UNTYPED_COMPLEX *Untyped
)
// uintptr stays unexported. BASIC_TYPES ([]BasicTypeEntry), SIZED_INT_NAMES, SIZED_FLOAT_NAMES,
// CMP_OPS, LOG_OPS are ordered slices plus lookup helpers: BasicType(name string) (*Basic, bool),
// IsCmpOp(op string) bool, IsLogOp(op string) bool.

type TypeCheckError struct { File string; Line, Col int; Message, Hint, Source string }
func (e *TypeCheckError) Error() string // exact JS format (src/typechecker/types.js TypeCheckError); Col <= 0 defaults to 1
type UnsupportedError struct { Message string }
func (e *UnsupportedError) Error() string
```

Functions (Go names are the JS names exported, e.g. `typeStr` → `TypeStr`; JS option objects become positional parameters):
- Predicates (`predicates.go`): `IsNumeric`, `IsInteger`, `IsFloat`, `IsString`, `IsBool`, `Is64BitInt`, `Is64BitUnsigned`, `UnderlyingOf` (≤32 named hops), `IsComplex`, `IsPlainBoxUnderlying`, `IsComplex64`, `IsComplexOrNumeric`, `IsAny`, `IsNil`, `IsVoid`, `IsPointer` (1 named hop), `IsArray` (1 named hop), `IsUntyped`, `DefaultType`.
- Interop predicates (`interop.go`, `interop_any.go`): `TypedArrayConstructorForElem(elem Type) string` (`""` when none), `IsTypedArraySlice`, `SignalOf(t Type) (SignalInfo, bool)`, `CallsSignalGet`, `AnyKind(t Type) string` (`"dynamic"`, `"go"`, `"tainted"`, or `""`), `MentionsTypeParam(t Type, followUnderlying, skipNamedComposite bool) bool`.
- Printing & messages (`print_helpers.go`, `print.go`): `DotImportMessage`, `TypeStr` (per-call `printing map[Type]bool` threaded into `print_helpers.go` via `fmtType func(Type) string` callback — race-free under `-race`), `DisplayTypeName` (first match of `LOCAL_TYPE_SUFFIX` only), `DeclaredName`, `SuffixPackageName`, `LOCAL_TYPE_SUFFIX`. Struct field tags in `structParts` format via `jscompat.Stringify(f.Tag)`.
- Copy & method promotion (`methods.go`): `CopyType(t Type) Type`, `IsAmbiguousPromotion`, `PromotesMethod(s *Struct, name string) (promoted, known bool)` (tri-state matching JS `null | boolean`), `AmbiguousPromotions`, `EmbeddedFieldName`.
- Identity (`identity.go`, `identity_shape.go`): `Identical(a, b Type, ignoreTags bool) bool`. `identity.go` defines `typePair` + `identicalSeen{ignoreTags bool; pending map[typePair]bool; eq func(a, b Type) bool}` and structural helpers so `identity.go` compiles and tests standalone before `identity_shape.go` wires `identicalShape`/`identicalIn`/`Identical`.
- Field promotion & utilities (`fields.go`, `fields_helpers.go`): `IsPromotedStructField`, `PromotedFieldPath`, `FieldDepth`, `IsAmbiguousFieldSelector`, `IsMethodPromotedOverField`, `LiveStructFields`, `OwnStructFields`, `SelectsField`, `IsExported`, `CopyFieldOwner`, `BlankTypeParamName`, `IteratorYieldParams`.

### 2. Invariants & Safety Bounds
- Layer 8; `internal/types` never imports `internal/ast` (imports `internal/jscompat` at layer 8 for `OrderedMap`, `OrderedSet`, and `Stringify`).
- All 19 concrete `Type` structs use pointer receivers so `Type` is always a comparable map key.
- Nil `OrderedMap`/`OrderedSet` fields (`Struct.Fields`/`Methods`/`FieldOwner`/`PromotedMethods`, `Interface.Methods`/`Fields`/`Excluded`) are treated as empty everywhere (`jscompat.OrderedMap` and `jscompat.OrderedSet` read methods are nil-receiver-safe per `01-prep/10` Task 5).
- `Struct.StructFields != nil` (not `len(s.StructFields) > 0`) mirrors JS `Array.isArray(st._structFields)` / `t._structFields ?? ...` so empty `struct{}` (`[]StructField{}`) is distinguished from synthetic structs lacking a declared field list (`nil`).
- Go maps are lookup-only; field/method lists and tables keep JS insertion/source order (`01-prep/10` *Deterministic output*).
- Singleton package-level types are never mutated after `init`; `TypeStr` allocates its `printing` cycle map per call (zero shared mutable state under `-race`).

### 3. Edge Cases & Error Handling
- `UnderlyingOf` stops after 32 named hops so recursive aliases/defined types cannot loop infinitely.
- `Identical` tracks a seen pair set for recursive types; `Identical(nil, VOID, false)` is `true`; `Array.HasSize` distinguishes `[...]int` (`HasSize: false`) from `[0]int` (`Size: 0, HasSize: true`); `SIMD`/`Builtin`/`AliasArg` match only by pointer equality (`a == b`); unions and type-set embeds are never identical.
- `TypeStr`: `Array` with `HasSize: false` prints `[...]T`, `HasSize: true` prints `[N]T`; `*Func` always prints a return type (`void` when empty) without `...`, whereas interface-method `signatureStr` prints `...` for variadic and omits `void`; `SIMD`/`Builtin`/`AliasArg` print `"?"`.
- `TypeCheckError.Error()` handles omitted file (`File == ""`), omitted line (`Line <= 0`), `Col <= 0` defaulting to `1` (preventing negative `strings.Repeat` panic and matching JS `col || undefined` → `?? 1`), hint, caret alignment, and missing/out-of-range source line identically to JS.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/10` *Go package pattern*).

- [ ] Task 1: `Type` interface, all 19 concrete structs (pointer receivers), and helper structs (`internal/types/types.go`)
  - Files: `internal/types/types.go`, `internal/types/types_test.go`
  - Spec:
    - Package `types` (layer 8; imports `github.com/seriva/gofront/internal/jscompat` ONLY — NEVER import `internal/ast`).
    - JS anchors: `src/typechecker/types.js` (top comment + `typeStr` + `identicalShape` + `promotedMethods`), `src/dts-parser.js` (`newNamespace`, `funcType`, `parseDeclarationPackage`), `src/typechecker/stdlib/{shared,simd,web}.js`.
    - Dependency table:
      | JS type | Existing Go symbol/signature (`01-prep/10` Task 5) |
      |---|---|
      | `Map<string, V>` (insertion order) | `*jscompat.OrderedMap[string, V]` (`internal/jscompat/ordered.go`) |
      | `Set<string>` (insertion order) | `*jscompat.OrderedSet[string]` (`internal/jscompat/ordered.go`) |
    - Exact interface: `type Type interface { Kind() string; typeNode() }`.
    - Exact 19 concrete structs — EVERY one MUST implement `Kind() string` and `typeNode()` with **pointer receivers** (`func (*T) Kind() string`, `func (*T) typeNode()`):
      1. `Basic{Name, Alias string; Declared, Tainted, Nullable, HostAny bool}` (`"basic"`)
      2. `Untyped{Base string; Rune bool}` (`"untyped"`)
      3. `Named{Name string; Underlying Type; TypeArgs []Type; SubstOf *Named; DeclID any; GenericOf, Generic *Generic}` (`"named"`)
      4. `Pointer{Base Type}` (`"pointer"`)
      5. `Slice{Elem Type; Nullable bool}` (`"slice"`)
      6. `Array{Elem Type; Size int; HasSize bool}` (`"array"`)
      7. `Map{Key, Value Type}` (`"map"`)
      8. `Struct{Name string; TypeArgs []Type; Fields *jscompat.OrderedMap[string, Type]; Methods *jscompat.OrderedMap[string, *Func]; StructFields []StructField; Embeds []Type; FieldOwner *jscompat.OrderedMap[string, string]; PromotedMethods *jscompat.OrderedMap[string, PromotedMethod]}` (`"struct"`)
      9. `Interface{Name string; Fields *jscompat.OrderedMap[string, Type]; Methods *jscompat.OrderedMap[string, *Func]; UnionConstraint *Union; UnionText string; TypeSetEmbeds []Type; Comparable, IsTypedArray, IsOpen bool; ElemType Type; Excluded *jscompat.OrderedSet[string]}` (`"interface"`)
      10. `Func{Params, Returns []Type; Variadic, Async, HostFunc, Dts, Nullable bool; MinArgs int; HasMinArgs bool; Ns *Namespace}` (`"func"`)
      11. `Tuple{Types []Type; Nullable bool}` (`"tuple"`)
      12. `TypeParam{Name string; Constraint Type; Blank bool}` (`"typeParam"`)
      13. `Promise{Elem Type; Nullable bool}` (`"promise"`)
      14. `SIMD{SIMD string; Elem Type; Lanes int; Methods *jscompat.OrderedMap[string, *Func]}` (`"simd"`)
      15. `Shared{Elem Type; Shared string; Methods *jscompat.OrderedMap[string, *Func]}` (`"shared"`)
      16. `Namespace{Name, Scope string; Members, Types *jscompat.OrderedMap[string, Type]; Kinds *jscompat.OrderedMap[string, string]; DtsType, Dictionary, Simd, Nullable bool; Extends []string; Bases []*Namespace; ValueType Type; Pkg, BuiltinPath string}` (`"namespace"`)
      17. `Generic{Name string; Underlying Type; DeclID any}` (`"generic"`)
      18. `Builtin{Name string}` (`"builtin"`)
      19. `AliasArg{Type Type}` (`"aliasArg"`)
    - Exact helper structs: `StructField{Names []string; Type Type; Tag string; Embedded bool; EmbeddedName string}`, `PromotedMethod{Depth int; ViaPtr bool; Source, MType *Func; Ambiguous bool}`, `Union{Terms []UnionTerm}`, `UnionTerm{Approx bool; Resolved Type}`, `SignalInfo{Kind string; Elem Type}`, `FieldStep{Name string; Type Type; IsPtr bool}`, `FieldDepthInfo{Depth, Count int}`, `FieldEntry{Name string; Type Type}`, `BasicTypeEntry{Name string; Type *Basic}`.
    - Gotchas: value receivers on structs containing slice fields (`Struct`, `Func`, `Named`, `Tuple`, `Namespace`, `Interface`) panic when inserted into `map[Type]bool`; `Array.HasSize` distinguishes `[0]T` (`HasSize: true, Size: 0`) from `[...]T` (`HasSize: false`); `Func.HasMinArgs` distinguishes `minArgs: 0` from unset; `Named.DeclID`/`Generic.DeclID` must hold comparable values (pointer/int/string) when compared in `Identical`.
    - Non-goals: no singletons (Task 2), no functions/predicates (Tasks 4–13).
  - Test: `internal/types/types_test.go` — instantiate all 19 concrete types, verify each `Kind()` equals its exact JS discriminant string, insert ALL 19 into a `map[Type]bool` without panic, verify `Interface.Methods` and `Namespace.Members`/`Types` preserve insertion order via `jscompat.NewOrderedMap`.
  - Done when: `go test -v ./internal/types`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 2: Singletons and basic tables (`internal/types/universe.go`)
  - Files: `internal/types/universe.go`, `internal/types/universe_test.go`
  - Spec:
    - Package `types` (layer 8; imports `github.com/seriva/gofront/internal/jscompat`).
    - JS anchors: `src/typechecker/types.js` (`CMP_OPS`, `LOG_OPS`, `INT` .. `UNTYPED_COMPLEX`, `BASIC_TYPES`, `COMPARABLE`, `SIZED_INT_NAMES`, `SIZED_FLOAT_NAMES`).
    - Existing Go dependencies (Task 1): `Basic`, `Untyped`, `Interface`, `Func`, `BasicTypeEntry` (`internal/types/types.go`), `jscompat.NewOrderedMap`.
    - Exact exported vars:
      - `INT`, `INT8`, `INT16`, `INT32`, `INT64`, `UINT`, `UINT8`, `UINT16`, `UINT32`, `UINT64`, `FLOAT32`, `FLOAT64`, `COMPLEX64`, `COMPLEX128`, `STRING`, `BOOL`, `ANY`, `VOID`, `NIL`, `COMPARABLE` (`&Basic{Name: "..."}`); `DECLARED_ANY = &Basic{Name: "any", Declared: true}`; `TAINTED_ANY = &Basic{Name: "any", Tainted: true}`; `BYTE = UINT8` (identical pointer); `RUNE = INT32` (identical pointer); unexported `uintptrType = &Basic{Name: "uintptr"}`.
      - `ERROR = &Interface{Name: "error", Methods: ...}` initialized with `"Error" -> &Func{Params: nil, Returns: []Type{STRING}, Async: false}` in a `jscompat.NewOrderedMap[string, *Func]()`.
      - `UNTYPED_INT = &Untyped{Base: "int"}`, `UNTYPED_FLOAT = &Untyped{Base: "float64"}`, `UNTYPED_STRING = &Untyped{Base: "string"}`, `UNTYPED_BOOL = &Untyped{Base: "bool"}`, `UNTYPED_RUNE = &Untyped{Base: "int", Rune: true}`, `UNTYPED_COMPLEX = &Untyped{Base: "complex128"}`.
      - `BASIC_TYPES = []BasicTypeEntry{...}` (exact **20** entries in JS `BASIC_TYPES` order: `int`, `int8`, `int16`, `int32`, `int64`, `uint`, `uint8`, `uint16`, `uint32`, `uint64`, `uintptr`, `byte`, `rune`, `float32`, `float64`, `complex64`, `complex128`, `string`, `bool`, `any`).
      - `SIZED_INT_NAMES = []string{"int", "int8", "int16", "int32", "int64", "uint", "uint8", "uint16", "uint32", "uint64", "uintptr", "byte", "rune"}` (13), `SIZED_FLOAT_NAMES = []string{"float32", "float64"}` (2), `CMP_OPS = []string{"==", "!=", "<", ">", "<=", ">="}` (6), `LOG_OPS = []string{"&&", "||"}` (2).
    - Exact exported lookup helpers (backed by package-level read-only lookup maps built in `init()`):
      - `func BasicType(name string) (*Basic, bool)`
      - `func IsCmpOp(op string) bool`
      - `func IsLogOp(op string) bool`
    - Gotchas: `COMPARABLE` is `*Basic` (`Name: "comparable"`), NOT `*Interface`; `uintptrType` MUST stay unexported (accessible via `BasicType("uintptr")` and `BASIC_TYPES`); `BYTE == UINT8` and `RUNE == INT32` by pointer equality; singletons are read-only after `init()`.
    - Non-goals: no `BROWSER_GLOBALS`/`INTRINSICS`/`NATIVES` (those live in `internal/types/stdlib`, `02-frontend/03`).
  - Test: `internal/types/universe_test.go` — `BYTE == UINT8`, `RUNE == INT32`, `COMPARABLE.Kind() == "basic" && COMPARABLE.Name == "comparable"`, `DECLARED_ANY.Declared && !DECLARED_ANY.Tainted`, `TAINTED_ANY.Tainted && !TAINTED_ANY.Declared`, `UNTYPED_RUNE.Base == "int" && UNTYPED_RUNE.Rune`, `ERROR.Kind() == "interface"` with `"Error"` method returning `[STRING]`, `len(BASIC_TYPES) == 20`, `BasicType("uintptr")` returns `(&Basic{Name:"uintptr"}, true)` and `BasicType("byte") == UINT8`, `BasicType("missing") -> (nil, false)`, `IsCmpOp("==") -> true`, `IsCmpOp("+") -> false`, `IsLogOp("&&") -> true`, `IsLogOp("&") -> false`.
  - Done when: `go test -v ./internal/types`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 3: `TypeCheckError` and `UnsupportedError` (`internal/types/errors.go`)
  - Files: `internal/types/errors.go`, `internal/types/errors_test.go`
  - Spec:
    - Package `types` (layer 8; imports Go stdlib `fmt`, `strings` only).
    - JS anchors: `src/typechecker/types.js` (`TypeCheckError`, `UnsupportedError`).
    - Exact exported types & methods:
      - `type TypeCheckError struct { File string; Line, Col int; Message, Hint, Source string }`
      - `func (e *TypeCheckError) Error() string`
      - `type UnsupportedError struct { Message string }`
      - `func (e *UnsupportedError) Error() string { return e.Message }`
    - Exact `TypeCheckError.Error()` pseudocode (matches `src/typechecker/types.js` `TypeCheckError` byte-for-byte):
      ```go
      col := e.Col
      if col <= 0 { col = 1 }
      var loc string
      switch {
      case e.File != "" && e.Line > 0:
          loc = fmt.Sprintf(" in %s at line %d:%d", e.File, e.Line, col)
      case e.File != "":
          loc = fmt.Sprintf(" in %s", e.File)
      case e.Line > 0:
          loc = fmt.Sprintf(" at line %d:%d", e.Line, col)
      }
      hintText := ""
      if e.Hint != "" { hintText = "\n  " + e.Hint }
      lineContext := ""
      if e.Line > 0 && e.Source != "" {
          lines := strings.Split(e.Source, "\n")
          if e.Line <= len(lines) {
              prefix := fmt.Sprintf("  %d | ", e.Line)
              caretPad := strings.Repeat(" ", col-1)
              lineContext = fmt.Sprintf("\n%s%s\n%s%s^", prefix, lines[e.Line-1], strings.Repeat(" ", len(prefix)), caretPad)
          }
      }
      return fmt.Sprintf("Type error%s: %s%s%s", loc, e.Message, hintText, lineContext)
      ```
    - Gotchas: guard `e.Source != ""` (Go `strings.Split("", "\n")` returns `[""]`, whereas JS `if (lineNum && sourceCode)` skips context for `""`); guard `col <= 0` so `strings.Repeat(" ", col-1)` never panics with negative count; `UnsupportedError.Error()` returns ONLY `e.Message` (no prefix).
    - Non-goals: no error collection/diagnostics list (`internal/checker`).
  - Test: `internal/types/errors_test.go` — concrete `input -> expected` assertions:
    - `{Message: "bad"} -> "Type error: bad"`
    - `{File: "a.go", Message: "bad"} -> "Type error in a.go: bad"`
    - `{Line: 2, Col: 0, Message: "bad"} -> "Type error at line 2:1: bad"` (no panic on `Col: 0` or `Col: -3`)
    - `{File: "a.go", Line: 2, Col: 5, Message: "bad", Hint: "try x", Source: "l1\nvar x = 1"} -> "Type error in a.go at line 2:5: bad\n  try x\n  2 | var x = 1\n          ^"`
    - `{Line: 1, Col: 1, Message: "bad", Source: ""} -> "Type error at line 1:1: bad"` (empty source omits context)
    - `{Line: 99, Col: 1, Message: "bad", Source: "l1"} -> "Type error at line 99:1: bad"` (OOB line omits context)
    - `(&UnsupportedError{Message: "no chan"}).Error() -> "no chan"`.
  - Done when: `go test -v ./internal/types`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 4: Numeric/kind predicates, `UnderlyingOf`, and `DefaultType` (`internal/types/predicates.go`)
  - Files: `internal/types/predicates.go`, `internal/types/predicates_test.go`
  - Spec:
    - Package `types` (layer 8; zero external or stdlib imports).
    - JS anchors: `src/typechecker/types.js` (`makeBasicPredicate`, `isNumeric`, `isInteger`, `isFloat`, `isString`, `isBool`, `is64BitInt`, `is64BitUnsigned`, `underlyingOf`, `isComplex`, `isPlainBoxUnderlying`, `isComplex64`, `isComplexOrNumeric`, `isAny`, `isNil`, `isVoid`, `isPointer`, `isArray`, `isUntyped`, `defaultType`).
    - Existing Go dependencies (Tasks 1–2): `Type`, `*Basic`, `*Untyped`, `*Named`, `*Pointer`, `*Array`; `SIZED_INT_NAMES`, `SIZED_FLOAT_NAMES`, `INT`, `RUNE`, `FLOAT64`, `STRING`, `BOOL`, `COMPLEX128`, `ANY`.
    - Exact exported signatures:
      - `func UnderlyingOf(t Type) Type`: `for i := 0; i < 32; i++ { n, ok := t.(*Named); if !ok { break }; t = n.Underlying }; return t` (handles `nil` cleanly).
      - `func IsNumeric(t Type) bool`, `func IsInteger(t Type) bool`, `func IsFloat(t Type) bool`, `func IsString(t Type) bool`, `func IsBool(t Type) bool`: build via helper `basicSetPredicate(names []string) func(Type) bool` that unwraps `*Named` via `UnderlyingOf(t)` (cycle-safe!), then checks `*Untyped` (`set[u.Base]`) or `*Basic` (`set[b.Name]`).
      - `func Is64BitInt(t Type) bool`: unwraps `*Named` via `UnderlyingOf(t)`; checks `*Untyped` (`Base == "int64" || Base == "uint64"`) or `*Basic` (`Name == "int64" || Name == "uint64"`).
      - `func Is64BitUnsigned(t Type) bool`: unwraps `*Named` via `UnderlyingOf(t)`; checks `*Untyped` (`Base == "uint64"`) or `*Basic` (`Name == "uint64"`).
      - `func IsComplex(t Type) bool`: unwraps `*Named` via `UnderlyingOf(t)`; checks `*Basic` (`Name == "complex128" || Name == "complex64"`) or `*Untyped` (`Base == "complex128"`).
      - `func IsComplex64(t Type) bool`: unwraps `*Named` via `UnderlyingOf(t)`; checks `*Basic` (`Name == "complex64"`) or `*Untyped` (`Base == "complex64"`).
      - `func IsComplexOrNumeric(t Type) bool`: `IsNumeric(t) || IsComplex(t)`.
      - `func IsPlainBoxUnderlying(u Type) bool`: `_, isB := u.(*Basic); _, isP := u.(*Pointer); return isB || isP`.
      - `func IsAny(t Type) bool`: `b, ok := t.(*Basic); return ok && b.Name == "any"`.
      - `func IsNil(t Type) bool`: `b, ok := t.(*Basic); return ok && b.Name == "nil"`.
      - `func IsVoid(t Type) bool`: `b, ok := t.(*Basic); return ok && b.Name == "void"`.
      - `func IsPointer(t Type) bool`: **1 named hop only** (`if n, ok := t.(*Named); ok { t = n.Underlying }; _, ok := t.(*Pointer); return ok`).
      - `func IsArray(t Type) bool`: **1 named hop only** (`if n, ok := t.(*Named); ok { t = n.Underlying }; _, ok := t.(*Array); return ok`).
      - `func IsUntyped(t Type) bool`: `_, ok := t.(*Untyped); return ok`.
      - `func DefaultType(t Type) Type`: if `u, ok := t.(*Untyped); ok` switch `u.Base`: `"int"` → `RUNE` if `u.Rune` else `INT`, `"float64"` → `FLOAT64`, `"string"` → `STRING`, `"bool"` → `BOOL`, `"complex128"` → `COMPLEX128`, default → `ANY`; else return `t` unchanged.
    - Gotchas: `IsComplex`/`IsComplex64` do NOT handle AST `TypeName`/`Ident` (`internal/types` is AST-free); use `UnderlyingOf` so cyclic `*Named` never stack-overflows; `IsPointer`/`IsArray` follow at most 1 `*Named` hop (matching JS); every predicate returns `false` on `nil` without panic.
    - Non-goals: no interop/signal/anyKind/typeParam predicates (Tasks 5–6).
  - Test: `internal/types/predicates_test.go` — `nil` returns `false` on every predicate and `DefaultType(nil) == nil`; `UnderlyingOf` on 3-deep chain, 35-deep chain (stops at hop 32), and self-cyclic `*Named` (`a.Underlying = a`) terminates without panic; `IsNumeric`/`IsInteger`/`IsFloat`/`IsString`/`IsBool`/`Is64BitInt`/`Is64BitUnsigned`/`IsComplex`/`IsComplex64` on basics, untyped, named-over-basic, and cyclic `*Named`; `IsPointer`/`IsArray` on direct, 1-hop named (true), and 2-hop named (false); `DefaultType(UNTYPED_RUNE) == RUNE`, `DefaultType(UNTYPED_INT) == INT`, `DefaultType(&Untyped{Base: "other"}) == ANY`, `DefaultType(FLOAT32) == FLOAT32`.
  - Done when: `go test -v ./internal/types`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 5: TypedArray & Signal interop predicates (`internal/types/interop.go`)
  - Files: `internal/types/interop.go`, `internal/types/interop_test.go`
  - Spec:
    - Package `types` (layer 8; zero external or stdlib imports).
    - JS anchors: `src/typechecker/types.js` (`TYPED_ARRAY_CONSTRUCTORS`, `typedArrayConstructorForElem`, `isTypedArraySlice`, `SIGNAL_TYPES`, `signalOf`, `callsSignalGet`, `embedsSignalAt`).
    - Existing Go dependencies (Tasks 1 & 4): `Type`, `*Basic`, `*Named`, `*Pointer`, `*Slice`, `*Struct`, `SignalInfo`, `UnderlyingOf`.
    - Exact unexported tables & exported signatures:
      - Unexported `typedArrayConstructors = map[string]string{"float32": "Float32Array", "uint8": "Uint8Array", "byte": "Uint8Array", "int8": "Int8Array", "uint16": "Uint16Array", "int16": "Int16Array", "uint32": "Uint32Array", "int32": "Int32Array", "rune": "Int32Array"}` (9 entries; `float64` deliberately absent!).
      - `func TypedArrayConstructorForElem(elem Type) string`: returns `""` if `elem == nil`; if `*Basic` returns `typedArrayConstructors[b.Name]`; if `*Named`, calls `u := UnderlyingOf(elem)` and if `*Basic` returns `typedArrayConstructors[u.Name]`; else `""`.
      - `func IsTypedArraySlice(t Type) bool`: `s, ok := UnderlyingOf(t).(*Slice); return ok && TypedArrayConstructorForElem(s.Elem) != ""`.
      - Unexported `signalTypes = map[string]string{"Signal$$gom": "Signal", "Computed$$gom": "Computed"}`.
      - `func SignalOf(t Type) (SignalInfo, bool)`: unwrap 1 `*Pointer` (`if p, ok := t.(*Pointer); ok { t = p.Base }`); check `n, ok := t.(*Named)`; look up `kind, ok := signalTypes[n.Name]`; if `!ok` return `SignalInfo{}, false`; `var elem Type; if len(n.TypeArgs) > 0 { elem = n.TypeArgs[0] }`; return `SignalInfo{Kind: kind, Elem: elem}, true`.
      - `func CallsSignalGet(t Type) bool`: if `_, ok := SignalOf(t); ok { return true }`; unwrap 1 `*Pointer`; `st, ok := UnderlyingOf(t).(*Struct); if !ok { return false }`; `prom, ok := st.PromotedMethods.Get("Get")`; if `!ok || prom.Ambiguous || prom.MType == nil { return false }`; `m, ok := st.Methods.Get("Get"); if !ok || m != prom.MType { return false }`; return `embedsSignalAt(st, prom.Depth)`.
      - Unexported `embedsSignalAt(st *Struct, depth int) bool`: iterates `st.Embeds`; for each `e`, unwraps 1 `*Pointer`; if `depth == 1`, returns `true` if `_, ok := SignalOf(inner); ok`; else if `sub, ok := UnderlyingOf(inner).(*Struct); ok && embedsSignalAt(sub, depth-1)` returns `true`.
    - Gotchas: `st.PromotedMethods.Get("Get")` and `st.Methods.Get("Get")` are nil-safe (return zero, false on `nil` map); `CallsSignalGet` compares `*Func` pointer identity `m == prom.MType` so a struct's own `Get` method (different `*Func` pointer) returns `false`; guard `depth <= 0` in `embedsSignalAt` to return `false`.
    - Non-goals: no `AnyKind` or `MentionsTypeParam` (Task 6).
  - Test: `internal/types/interop_test.go` — `TypedArrayConstructorForElem(FLOAT32) -> "Float32Array"`, `FLOAT64 -> ""`, `BYTE -> "Uint8Array"`, `&Named{Name: "MyI", Underlying: INT32} -> "Int32Array"`, `nil -> ""`; `IsTypedArraySlice(&Slice{Elem: FLOAT32}) -> true`, `&Slice{Elem: FLOAT64} -> false`, `&Named{Underlying: &Slice{Elem: UINT8}} -> true`; `SignalOf` on `Signal$$gom[int]`, `*Computed$$gom[string]`, `Signal$$gom` with empty `TypeArgs` (`Elem: nil`), unrelated `*Named`; `CallsSignalGet` direct, embedded value depth 1, embedded pointer depth 2, shadowed by own `Get` (`m != prom.MType -> false`), ambiguous promotion (`Ambiguous: true -> false`), nil `PromotedMethods` (`false`).
  - Done when: `go test -v ./internal/types`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 6: `AnyKind` and `MentionsTypeParam` (`internal/types/interop_any.go`)
  - Files: `internal/types/interop_any.go`, `internal/types/interop_any_test.go`
  - Spec:
    - Package `types` (layer 8; zero external or stdlib imports).
    - JS anchors: `src/typechecker/types.js` (`anyKind`, `emptyInterfaceKind`, `mentionsTypeParam`).
    - Existing Go dependencies (Task 1): all concrete `Type` structs, nil-safe `OrderedMap.Len()` and `OrderedMap.Values()`.
    - Exact exported signatures:
      - `func AnyKind(t Type) string`: returns `"dynamic"`, `"go"`, `"tainted"`, or `""` (JS `null`).
        ```go
        named := false
        for depth := 0; t != nil && depth < 32; depth++ {
            switch v := t.(type) {
            case *Interface:
                return emptyInterfaceKind(v, named)
            case *Basic:
                if v.Name != "any" { return "" }
                if v.Tainted { return "tainted" }
                if v.Declared { return "go" }
                return "dynamic"
            case *Named:
                named = true
                t = v.Underlying
            default:
                return ""
            }
        }
        return ""
        ```
        where `emptyInterfaceKind(v *Interface, viaNamed bool) string`: if `!viaNamed && v.Name != ""` returns `""`; if `v.Methods.Len() == 0 && v.UnionConstraint == nil && len(v.TypeSetEmbeds) == 0 && !v.Comparable` returns `"go"`; else `""`.
      - `func MentionsTypeParam(t Type, followUnderlying, skipNamedComposite bool) bool`: allocates `seen := make(map[Type]bool)` and delegates to `mentionsTypeParamSeen`:
        - `t == nil || seen[t]` → `false`; `_, ok := t.(*TypeParam)` → `true`; `seen[t] = true`.
        - `*Pointer`: `m(v.Base)`; `*Slice`: `m(v.Elem)`; `*Array`: `m(v.Elem)`; `*Map`: `m(v.Key) || m(v.Value)`; `*Named`: any `v.TypeArgs` or `(followUnderlying && m(v.Underlying))`; `*Struct`: if `skipNamedComposite && v.Name != ""` → `false`, else any `v.TypeArgs`, else if `v.StructFields != nil` check each `f.Type` in `v.StructFields`, else check `v.Fields.Values()`; `*Func`: any `v.Params` or any `v.Returns`; `*Interface`: if `skipNamedComposite && v.Name != ""` → `false`, else check `v.Methods.Values()`; default → `false`.
    - Gotchas: `v.StructFields != nil` (NOT `len(v.StructFields) > 0`) MUST gate `StructFields` vs `Fields.Values()`, matching JS `t._structFields ? ... : any(t.fields?.values())` so an empty declared `struct{}` (`StructFields: []StructField{}`) does not fall through to `Fields`; `AnyKind` treats `HostAny` (`&Basic{Name: "any", HostAny: true}`) as `"dynamic"` (neither `Declared` nor `Tainted`, matching JS); Go slices are invariant, so `v.Methods.Values()` (`[]*Func`) does not assign to `[]Type` — loop over `v.Methods.Values()` directly (or use a generic helper `anyMentions[T Type](xs []T, ...)`).
    - Non-goals: no printing or identity helpers (Tasks 7–11).
  - Test: `internal/types/interop_any_test.go` — `AnyKind`: `ANY -> "dynamic"`, `&Basic{Name: "any", HostAny: true} -> "dynamic"`, `DECLARED_ANY -> "go"`, `TAINTED_ANY -> "tainted"`, unnamed empty `&Interface{} -> "go"`, named empty `&Interface{Name: "E"} -> ""`, `&Named{Name: "MyAny", Underlying: &Interface{Name: "MyAny"}} -> "go"` (`viaNamed == true`), `&Interface{Comparable: true} -> ""`, `&Interface{UnionConstraint: &Union{}} -> ""`, `&Interface{TypeSetEmbeds: []Type{&Interface{}}} -> ""`, cyclic `*Named -> ""`, `INT -> ""`, `nil -> ""`; `MentionsTypeParam`: direct `*TypeParam -> true`, nested in `*Pointer`/`*Slice`/`*Array`/`*Map`/`*Func`, cyclic `*Struct` containing `*Pointer` to itself terminates without panic, `followUnderlying` true vs false on `*Named`, `skipNamedComposite` true vs false on named `*Struct`/`*Interface`, empty `StructFields: []StructField{}` vs `StructFields: nil` fallback to `Fields`.
  - Done when: `go test -v ./internal/types`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 7: `TypeStr` part helpers (`internal/types/print_helpers.go`)
  - Files: `internal/types/print_helpers.go`, `internal/types/print_helpers_test.go`
  - Spec:
    - Package `types` (layer 8; imports Go stdlib `strings` and `github.com/seriva/gofront/internal/jscompat`).
    - JS anchors: `src/typechecker/types.js` (`literalTypeStr`, `structParts`, `interfaceParts`, `unionParts`, `signatureStr`).
    - Dependency table:
      | JS call | Existing Go symbol/signature |
      |---|---|
      | `JSON.stringify(f.tag)` | `jscompat.Stringify(s string) string` (`internal/jscompat/strings.go`, `01-prep/10` Task 7) |
      | `isVoid(r)` | `IsVoid(t Type) bool` (`internal/types/predicates.go`, Task 4) |
      | `[...t.fields]` / `[...t.methods]` | `OrderedMap.Entries()` (nil-receiver-safe, `internal/jscompat/ordered.go`) |
    - Exact unexported signatures (threaded `printing map[Type]bool` + `fmtType func(Type) string` so there is ZERO package-level mutable state and this file compiles & tests before `print.go` exists):
      - `func literalTypeStr(t Type, printing map[Type]bool, fmtType func(Type) string) string`: if `printing[t]` returns `t.Kind() + "{…}"` (Unicode ellipsis U+2026); `printing[t] = true; defer delete(printing, t)`; switches on `*Struct` (`structParts`) vs `*Interface` (`interfaceParts`), returning `t.Kind() + "{" + strings.Join(parts, "; ") + "}"`.
      - `func structParts(t *Struct, fmtType func(Type) string) []string`: if `t.StructFields != nil` iterate `t.StructFields`, else synthesize from `t.Fields.Entries()` (`Names: []string{e.Key}, Type: e.Value`). For each field: `tag := ""; if f.Tag != "" { tag = " " + jscompat.Stringify(f.Tag) }`; if `f.Embedded || len(f.Names) == 0` append `fmtType(f.Type) + tag`; else for each `name` in `f.Names` append `name + " " + fmtType(f.Type) + tag`.
      - `func interfaceParts(t *Interface, fmtType func(Type) string) []string`: method entries `e.Key + signatureStr(e.Value, fmtType)`, then `"comparable"` if `t.Comparable`, then `unionParts(t, fmtType)...`.
      - `func unionParts(t *Interface, fmtType func(Type) string) []string`: let `own := ""`; if `t.UnionConstraint != nil && len(t.UnionConstraint.Terms) > 0` and EVERY term has `term.Resolved != nil`, join `(if approx "~" else "") + fmtType(term.Resolved)` with `" | "`; else `own = t.UnionText`. Append `own` when `own != ""`, then recursively append `unionParts(emb, fmtType)` for each `*Interface` in `t.TypeSetEmbeds`.
      - `func signatureStr(f *Func, fmtType func(Type) string) string`: format `f.Params` (`"..." + fmtType(p)` on last param when `f.Variadic`); filter `f.Returns` excluding `IsVoid(r)`; `0` results → `""`, `1` → `" " + fmtType(r0)`, `>=2` → `" (" + join(", ") + ")"`; return `"(" + params + ")" + ret`.
    - Gotchas: MUST use `jscompat.Stringify(f.Tag)` (never `strconv.Quote` or `encoding/json.Marshal`, which differ on `<`/`>`/`&` and escapes); MUST use Unicode ellipsis `…` (`\u2026`) in `struct{…}`/`interface{…}`; `t.StructFields != nil` distinguishes empty `struct{}` from nil `StructFields`.
    - Non-goals: no `TypeStr` or `DisplayTypeName` yet (Task 8).
  - Test: `internal/types/print_helpers_test.go` — recursive `*Struct` and `*Interface` cycle produces `struct{…}`/`interface{…}`, tag quoting `json:"a<b"` via `jscompat.Stringify` keeps `<` unescaped, empty `StructFields: []StructField{}` → `struct{}` even if `Fields` is non-empty, `StructFields: nil` reads `Fields.Entries()`, `unionParts` resolved terms vs `UnionText` fallback + nested `TypeSetEmbeds`, `signatureStr` variadic `(...int)` and `void`-filtering (`() ` → `()`), concurrent goroutine calls under `go test -race`.
  - Done when: `go test -race -v ./internal/types` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 8: `DotImportMessage`, `TypeStr`, `DisplayTypeName`, `DeclaredName`, `SuffixPackageName`, and `LOCAL_TYPE_SUFFIX` (`internal/types/print.go`)
  - Files: `internal/types/print.go`, `internal/types/print_test.go`
  - Spec:
    - Package `types` (layer 8; imports Go stdlib `fmt`, `regexp`, `strings`).
    - JS anchors: `src/typechecker/types.js` (`dotImportMessage`, `typeStr`, `LOCAL_TYPE_SUFFIX`, `displayTypeName`, `declaredName`, `suffixPackageName`).
    - Existing Go dependencies (Tasks 1–2, 7): all 19 concrete `Type` structs, `VOID`, `literalTypeStr` (`internal/types/print_helpers.go`).
    - Exact exported symbols:
      - `var LOCAL_TYPE_SUFFIX = regexp.MustCompile("__L\\d+")` (plus unexported `var pkgCollisionSuffix = regexp.MustCompile("__\\d+$")`).
      - `func DotImportMessage(path string) string`: `return fmt.Sprintf("dot-import of '%s' is not supported", path)`.
      - `func TypeStr(t Type) string`: allocates `printing := make(map[Type]bool)` and calls `typeStrWith(t, printing)`.
        - Exact `typeStrWith` cases: `nil` → `"void"`; `*Basic`: if `Alias != ""` return `strings.TrimPrefix(Alias, "gofront/")`, else `Name`; `*Untyped`: `"untyped rune"` if `Rune` else `"untyped " + Base`; `*Slice`: `"[]" + rec(Elem)`; `*Shared`: `"shared." + Shared`; `*Array`: `fmt.Sprintf("[%d]%s", Size, rec(Elem))` if `HasSize` else `"[...]" + rec(Elem)`; `*Map`: `"map[" + rec(Key) + "]" + rec(Value)`; `*Struct`: if `len(TypeArgs) > 0` `(Name or "struct") + "[" + join(", ") + "]"`, else if `Name != ""` `Name`, else `literalTypeStr(t, printing, rec)`; `*Interface`: `Name` if `Name != ""` else `literalTypeStr(t, printing, rec)`; `*Namespace`: `Pkg + "." + Name` if `Pkg != ""`, else `Name` if `Name != ""`, else `"namespace{...}"`; `*Func`: `"func(" + join(Params) + ") " + retStr` where `len(Returns) > 1` → `"(" + join(Returns) + ")"`, `len(Returns) == 1` → `rec(Returns[0])`, `len(Returns) == 0` → `rec(VOID)`; `*Tuple`: `"(" + join(Types) + ")"`; `*Promise`: `"Promise<" + rec(Elem) + ">"` ; `*Named`: `name := DisplayTypeName(Name)`, with `"[" + join(TypeArgs) + "]"` when `len(TypeArgs) > 0`; `*Pointer`: `"*" + rec(Base)`; `*TypeParam`: `"_"` if `Blank` else `Name`; `*Generic`: `Name` if `Name != ""` else `"generic(" + rec(Underlying) + ")"`; default (`*SIMD`, `*Builtin`, `*AliasArg`) → `"?"`.
      - `func DisplayTypeName(name string) string`:
        ```go
        // Match JS non-global name.replace(/__L\d+/, ""): replace ONLY the first match!
        if loc := LOCAL_TYPE_SUFFIX.FindStringIndex(name); loc != nil {
            name = name[:loc[0]] + name[loc[1]:]
        }
        i := strings.Index(name, "$$")
        if i < 0 { return name }
        return SuffixPackageName(name[i+2:]) + "." + name[:i]
        ```
      - `func DeclaredName(name string) string`: `if i := strings.Index(name, "$$"); i > 0 { return name[:i] }; return name` (strictly `i > 0`, matching JS `at > 0`!).
      - `func SuffixPackageName(suffix string) string`: take last segment after `"$"` (`if i := strings.LastIndexByte(suffix, '$'); i >= 0 { suffix = suffix[i+1:] }`), then `return pkgCollisionSuffix.ReplaceAllString(suffix, "")`.
    - Gotchas: `DisplayTypeName` MUST NOT call `LOCAL_TYPE_SUFFIX.ReplaceAllString` (JS `/__L\d+/` has no `/g` flag, so `"A__L1__L2"` → `"A__L2"`); `*Func` prints `func(int) void` (NOT omitting `void`, NOT printing `...` for variadic — unlike `signatureStr` in interfaces!); `*SIMD`, `*Builtin`, `*AliasArg` ALL return `"?"`.
    - Non-goals: no `Identical` or promotion helpers (Tasks 9–13).
  - Test: `internal/types/print_test.go` — concrete `input -> expected` assertions for every kind: `nil -> "void"`, `&Basic{Name: "any", Alias: "gofront/dom.Node"} -> "dom.Node"`, `UNTYPED_RUNE -> "untyped rune"`, `UNTYPED_INT -> "untyped int"`, `&Array{Elem: INT, HasSize: false} -> "[...]int"`, `&Array{Elem: INT, Size: 0, HasSize: true} -> "[0]int"`, `&Func{Params: []Type{INT}} -> "func(int) void"`, `&Func{Params: []Type{INT}, Returns: []Type{INT, BOOL}} -> "func(int) (int, bool)"`, `&Namespace{Name: "Element", Pkg: "dom"} -> "dom.Element"`, `&Namespace{} -> "namespace{...}"`, `&TypeParam{Name: "_$0", Blank: true} -> "_"`, `&SIMD{} -> "?"`, `&Builtin{Name: "len"} -> "?"`, `&AliasArg{Type: INT} -> "?"`, `DisplayTypeName("List$$container$list") -> "list.List"`, `DisplayTypeName("T__L1__L2") -> "T__L2"`, `DisplayTypeName("Foo$$util__2") -> "util.Foo"`, `DeclaredName("helper$$util") -> "helper"`, `DeclaredName("$$bad") -> "$$bad"`, `DotImportMessage("fmt") -> "dot-import of 'fmt' is not supported"`.
  - Done when: `go test -v ./internal/types`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 9: `CopyType` and method promotion helpers (`internal/types/methods.go`)
  - Files: `internal/types/methods.go`, `internal/types/methods_test.go`
  - Spec:
    - Package `types` (layer 8; imports Go stdlib `strings` only).
    - JS anchors: `src/typechecker/types.js` (`copyType`, `isAmbiguousPromotion`, `promotesMethod`, `ambiguousPromotions`, `embeddedFieldName`).
    - Existing Go dependencies (Task 1): all 19 concrete `Type` structs, `StructField`, `PromotedMethod`, nil-safe `OrderedMap.{Get,Entries}`.
    - Exact exported signatures:
      - `func CopyType(t Type) Type`: returns `nil` when `t == nil`; type-switches over all 19 concrete pointer types returning a shallow copy `&cp` (`cp := *v`), with TWO special rules: (1) `*Named`: `if cp.SubstOf == nil { cp.SubstOf = v }` (preserving existing `SubstOf` chain); (2) `*Struct`: `cp.PromotedMethods = nil` (matching JS `WeakMap` non-sharing invariant so `type S Base` never shares promotions!).
      - `func IsAmbiguousPromotion(s *Struct, name string) bool`: `if s == nil { return false }; p, ok := s.PromotedMethods.Get(name); return ok && p.Ambiguous`.
      - `func PromotesMethod(s *Struct, name string) (promoted, known bool)`: tri-state matching JS `null | boolean` — `if s == nil || s.PromotedMethods == nil { return false, false }`; `p, ok := s.PromotedMethods.Get(name); return ok && p.MType != nil, true`.
      - `func AmbiguousPromotions(s *Struct) []string`: if `s == nil || s.PromotedMethods == nil { return nil }`; iterate `s.PromotedMethods.Entries()` in insertion order, append `e.Key` where `e.Value.Ambiguous`.
      - `func EmbeddedFieldName(f StructField) string`:
        ```go
        raw := f.EmbeddedName
        if raw == "" {
            t := f.Type
            if p, ok := t.(*Pointer); ok { t = p.Base }
            raw = typeNameOf(t) // returns Name for *Basic, *Named, *Struct, *Interface, *TypeParam, *Namespace, *Generic, *Builtin; else ""
        }
        if i := strings.LastIndexByte(raw, '.'); i >= 0 { raw = raw[i+1:] }
        if i := strings.Index(raw, "$$"); i >= 0 { raw = raw[:i] }
        return raw
        ```
    - Gotchas: `PromotesMethod` MUST distinguish `s.PromotedMethods == nil` (`(false, false)`) from non-nil empty `PromotedMethods` (`(false, true)`); `CopyType` MUST handle all 19 concrete types and MUST clear `PromotedMethods = nil` on `*Struct`; lands before Task 10 because `structFieldList` in `identity.go` calls `EmbeddedFieldName`.
    - Non-goals: no `Identical` or field-promotion helpers (Tasks 10–13).
  - Test: `internal/types/methods_test.go` — `CopyType(nil) -> nil`; `CopyType` on `*Named` sets `SubstOf = orig` and a second `CopyType` keeps `SubstOf == orig`; `CopyType` on `*Struct` clears `PromotedMethods` to `nil` without mutating original; `CopyType` returns a distinct pointer for all 19 concrete types; `PromotesMethod` on `nil` struct → `(false, false)`, `PromotedMethods == nil` → `(false, false)`, empty map → `(false, true)`, entry with `MType != nil` → `(true, true)`, ambiguous entry with `MType == nil` → `(false, true)`; `IsAmbiguousPromotion` & `AmbiguousPromotions` preserve insertion order; `EmbeddedFieldName` on `EmbeddedName: "pkg.Alias$$p" -> "Alias"`, `&Pointer{Base: &Named{Name: "Time$$time"}} -> "Time"`, `&Named{Name: "pkg.Base"} -> "Base"`, unnamed `&Struct{} -> ""`.
  - Done when: `go test -v ./internal/types`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 10: `Identical` structural helpers (`internal/types/identity.go`)
  - Files: `internal/types/identity.go`, `internal/types/identity_test.go`
  - Spec:
    - Package `types` (layer 8; imports Go stdlib `strings` only).
    - JS anchors: `src/typechecker/types.js` (`isAnyLike`, `funcResults`, `structFieldList`, `sameList`, `declOf`, `identicalNamed`, `sameTag`, `identicalStruct`, `identicalInterface`, `identicalFunc`).
    - Existing Go dependencies (Tasks 1, 4, 9): `Type`, `*Named`, `*Struct`, `*Interface`, `*Func`, `*Tuple`, `IsAny`, `IsVoid`, `EmbeddedFieldName`, nil-safe `OrderedMap.{Len,Get,Entries}`.
    - Exact unexported types & helpers (used by Task 11 `identity_shape.go` without any forward dependency):
      - `type typePair struct { a, b Type }`
      - `type identicalSeen struct { ignoreTags bool; pending map[typePair]bool; eq func(a, b Type) bool }`
      - `func isAnyLike(t Type) bool`: `if IsAny(t) { return true }`; `iface, ok := t.(*Interface); return ok && iface.Name == "" && iface.Methods.Len() == 0 && iface.UnionConstraint == nil && len(iface.TypeSetEmbeds) == 0 && !iface.Comparable`.
      - `func funcResults(t *Func) []Type`: for each `r` in `t.Returns`, if `tup, ok := r.(*Tuple); ok` append `tup.Types...`, else if `r != nil && !IsVoid(r)` append `r`.
      - `type structFieldInfo struct { name string; typ Type; tag string; embedded bool }`
      - `func structFieldList(t *Struct) []structFieldInfo`: if `t.StructFields != nil` expand each `StructField` (`Embedded` → 1 entry with `name: EmbeddedFieldName(f)`, else 1 entry per name in `f.Names`); else map `t.Fields.Entries()` to `{name: e.Key, typ: e.Value, tag: "", embedded: false}`.
      - `func sameList(xs, ys []Type, seen *identicalSeen) bool`: length equal and every `seen.eq(xs[i], ys[i])`.
      - `func declOf(t *Named) any`: returns `t.DeclID` if non-nil, else `t.GenericOf.DeclID` if `t.GenericOf != nil && t.GenericOf.DeclID != nil`, else `t.Generic.DeclID` if `t.Generic != nil && t.Generic.DeclID != nil`, else `nil`.
      - `func identicalNamed(a, b *Named, seen *identicalSeen) bool`:
        ```go
        sa, sb := a.SubstOf, b.SubstOf
        if sa == nil { sa = a }
        if sb == nil { sb = b }
        if sa == sb { return true }
        da, db := declOf(a), declOf(b)
        sameName := a.Name == b.Name
        if da != db {
            if !sameName || !strings.Contains(a.Name, "$$") { return false }
        } else if da == nil && !sameName {
            return false
        }
        return sameList(a.TypeArgs, b.TypeArgs, seen)
        ```
      - `func sameTag(x, y structFieldInfo, seen *identicalSeen) bool`: `return seen.ignoreTags || x.tag == y.tag`.
      - `func identicalStruct(a, b *Struct, seen *identicalSeen) bool`: compares `structFieldList(a)` vs `structFieldList(b)` element-by-element (`name`, `embedded`, `sameTag`, `seen.eq(x.typ, y.typ)`).
      - `func identicalInterface(a, b *Interface, seen *identicalSeen) bool`: returns `false` if either has `UnionConstraint != nil` or `len(TypeSetEmbeds) > 0`, or `a.Comparable != b.Comparable`, or `a.Methods.Len() != b.Methods.Len()`; then checks every entry in `a.Methods.Entries()` exists in `b.Methods.Get(name)` and satisfies `seen.eq(m, other)`.
      - `func identicalFunc(a, b *Func, seen *identicalSeen) bool`: `a.Variadic == b.Variadic && sameList(a.Params, b.Params, seen) && sameList(funcResults(a), funcResults(b), seen)`.
    - Gotchas: `t.StructFields != nil` gates `structFieldList` (NOT `len > 0`); `a.Methods`/`b.Methods` nil-safe via `OrderedMap`; `identicalFunc` flattens `*Tuple` returns and drops `VOID` via `funcResults`.
    - Non-goals: top-level `Identical`, `identicalShape`, and `identicalIn` land in Task 11.
  - Test: `internal/types/identity_test.go` (part 1, using a test `identicalSeen{eq: func(a, b Type) bool { return a == b }}`) — `identicalNamed` (`SubstOf` match, same `DeclID` + typeArgs, different `DeclID` with `$$` stdlib name vs without `$$`, nil `DeclID` same/different name), `identicalStruct` (tags enforced vs `ignoreTags: true`, embedded via `EmbeddedFieldName`, nil `StructFields` fallback), `identicalInterface` (method set order-independent, `Comparable`, `UnionConstraint`/`TypeSetEmbeds` always `false`, nil maps), `identicalFunc` (`VOID` ignored, `*Tuple` flattened, `Variadic`).
  - Done when: `go test -v ./internal/types`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 11: `Identical` top-level dispatch & shape comparison (`internal/types/identity_shape.go`)
  - Files: `internal/types/identity_shape.go`, `internal/types/identity_test.go`
  - Spec:
    - Package `types` (layer 8; zero external or stdlib imports).
    - JS anchors: `src/typechecker/types.js` (`identicalShape`, `identicalIn`, `identical`).
    - Existing Go dependencies (Tasks 1, 4, 10): all 19 concrete `Type` structs, `IsVoid`, `typePair`, `identicalSeen`, `isAnyLike`, `sameList`, `identicalNamed`, `identicalStruct`, `identicalInterface`, `identicalFunc`.
    - Exact exported & unexported signatures:
      - `func Identical(a, b Type, ignoreTags bool) bool`: builds `seen := &identicalSeen{ignoreTags: ignoreTags, pending: make(map[typePair]bool)}`; sets `seen.eq = func(x, y Type) bool { return identicalIn(x, y, seen) }`; returns `identicalIn(a, b, seen)`.
      - `func identicalIn(a, b Type, seen *identicalSeen) bool`:
        ```go
        if a == b { return true }
        if a == nil || b == nil { return (a == nil || IsVoid(a)) && (b == nil || IsVoid(b)) }
        if isAnyLike(a) || isAnyLike(b) { return isAnyLike(a) && isAnyLike(b) }
        if a.Kind() != b.Kind() { return false }
        pair := typePair{a, b}
        if seen.pending[pair] { return true }
        seen.pending[pair] = true
        defer delete(seen.pending, pair)
        return identicalShape(a, b, seen)
        ```
      - `func identicalShape(a, b Type, seen *identicalSeen) bool`: switches on `a`:
        - `*Basic`: `a.Name == b.Name`
        - `*Untyped`: `a.Base == b.Base && a.Rune == b.Rune`
        - `*Slice`: `identicalIn(a.Elem, b.Elem, seen)`
        - `*Array`: `a.HasSize == b.HasSize && (!a.HasSize || a.Size == b.Size) && identicalIn(a.Elem, b.Elem, seen)`
        - `*Map`: `identicalIn(a.Key, b.Key, seen) && identicalIn(a.Value, b.Value, seen)`
        - `*Pointer`: `identicalIn(a.Base, b.Base, seen)`
        - `*Tuple`: `sameList(a.Types, b.Types, seen)`
        - `*Promise`: `identicalIn(a.Elem, b.Elem, seen)`
        - `*Shared`: `a.Shared == b.Shared`
        - `*Func`: `identicalFunc(a, b, seen)`
        - `*Struct`: `identicalStruct(a, b, seen)`
        - `*Interface`: `identicalInterface(a, b, seen)`
        - `*Named`: `identicalNamed(a, b, seen)`
        - `*TypeParam`: `a.Name == b.Name`
        - `*Generic`: `a.Name == b.Name`
        - `*Namespace`: `a.Name == b.Name && a.Pkg == b.Pkg && a.Scope == b.Scope`
        - default (`*SIMD`, `*Builtin`, `*AliasArg`): `false` (pointer equality already handled by `a == b` in `identicalIn`!).
    - Gotchas: `Identical(nil, VOID, false) -> true`; `Identical(ANY, &Interface{}, false) -> true` (`isAnyLike`); `Array{HasSize: false}` vs `Array{HasSize: true, Size: 0}` → `false`; `Namespace.Scope` MUST be compared (matching `src/typechecker/types.js` `identicalShape`); `SIMD`/`Builtin`/`AliasArg` match ONLY by pointer identity.
    - Non-goals: no field promotion helpers (Tasks 12–13).
  - Test: extend `internal/types/identity_test.go` — `Identical(nil, VOID, false) -> true`, `Identical(nil, INT, false) -> false`, `Identical(ANY, DECLARED_ANY, false) -> true`, `Identical(ANY, &Interface{}, false) -> true`, `Array{HasSize: false}` vs `Array{HasSize: true, Size: 0} -> false`, `Namespace` differing only in `Scope` or `Pkg` → `false`, `UNTYPED_INT` vs `UNTYPED_RUNE -> false`, `SIMD`/`Builtin`/`AliasArg` same pointer `true` vs distinct identical structs `false`, mutually recursive structs (`type A struct { B *B }`) terminate and return `true`/`false` accurately, unions & `TypeSetEmbeds` return `false` for distinct objects.
  - Done when: `go test -v ./internal/types`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 12: Field promotion path & depth (`internal/types/fields.go`)
  - Files: `internal/types/fields.go`, `internal/types/fields_test.go`
  - Spec:
    - Package `types` (layer 8; imports Go stdlib `slices`).
    - JS anchors: `src/typechecker/types.js` (`declaresField`, `isPromotedStructField`, `embeddedStructOf`, `promotedFieldPath`, `promotedFieldDepth`, `fieldDepth`, `isAmbiguousFieldSelector`, `isMethodPromotedOverField`).
    - Existing Go dependencies (Tasks 1, 4, 9): `*Struct`, `*Pointer`, `StructField`, `FieldStep`, `FieldDepthInfo`, `UnderlyingOf`, `EmbeddedFieldName`, nil-safe `OrderedMap.{Get,Has}`.
    - Exact exported & unexported signatures:
      - `func declaresField(st *Struct, name string) bool`: returns `false` if `st == nil`; checks each `f` in `st.StructFields`: if `f.Embedded` check `EmbeddedFieldName(f) == name`, else check `slices.Contains(f.Names, name)`.
      - `func IsPromotedStructField(st *Struct, name string) bool`: `return st != nil && st.StructFields != nil && !declaresField(st, name)`.
      - `func embeddedStructOf(f StructField) (name string, typ Type, isPtr bool, st *Struct, ok bool)`: requires `f.Embedded`, non-empty `EmbeddedFieldName(f)`, `inner := UnderlyingOf(f.Type)`, unwraps 1 `*Pointer` (`isPtr`), `st, ok := UnderlyingOf(base).(*Struct)` with `st.StructFields != nil`.
      - `func PromotedFieldPath(exprType Type, name string) []FieldStep`: delegates to cycle-safe `promotedFieldPathSeen(exprType, name, make(map[*Struct]bool))` returning shallowest path (`nil` if directly declared, non-struct, or missing; unwraps `*Pointer` once via `UnderlyingOf`; backtracks `delete(seen, u)` so diamond embeds evaluate all paths):
        ```go
        func promotedFieldPathSeen(exprType Type, name string, seen map[*Struct]bool) []FieldStep {
            t := UnderlyingOf(exprType)
            if p, ok := t.(*Pointer); ok { t = UnderlyingOf(p.Base) }
            st, ok := t.(*Struct)
            if !ok || st.StructFields == nil || seen[st] || declaresField(st, name) { return nil }
            seen[st] = true
            defer delete(seen, st)
            var best []FieldStep
            for _, f := range st.StructFields {
                embName, embTyp, isPtr, sub, ok := embeddedStructOf(f)
                if !ok { continue }
                var cand []FieldStep
                if declaresField(sub, name) {
                    ft, _ := sub.Fields.Get(name)
                    cand = []FieldStep{{Name: embName, Type: embTyp, IsPtr: isPtr}, {Name: name, Type: ft, IsPtr: false}}
                } else if tail := promotedFieldPathSeen(sub, name, seen); tail != nil {
                    cand = append([]FieldStep{{Name: embName, Type: embTyp, IsPtr: isPtr}}, tail...)
                }
                if cand != nil && (best == nil || len(cand) < len(best)) { best = cand }
            }
            return best
        }
        ```
      - `func promotedFieldDepth(st *Struct, name string, path map[*Struct]bool) (FieldDepthInfo, bool)`: walks `st.Embeds` (NOT `StructFields`, matching JS!), unwraps 1 `*Pointer`, checks `sub != nil && sub.StructFields != nil`, uses a per-branch copy (or `path[st] = true` + `defer delete(path, st)`), and sums `count` across equal-depth ties:
        ```go
        func promotedFieldDepth(st *Struct, name string, path map[*Struct]bool) (FieldDepthInfo, bool) {
            if path[st] { return FieldDepthInfo{}, false }
            path[st] = true
            defer delete(path, st)
            var best FieldDepthInfo
            found := false
            for _, emb := range st.Embeds {
                inner := emb
                if p, ok := inner.(*Pointer); ok { inner = p.Base }
                sub, ok := UnderlyingOf(inner).(*Struct)
                if !ok || sub == nil || sub.StructFields == nil { continue }
                var subInfo FieldDepthInfo
                var hasSub bool
                if declaresField(sub, name) {
                    subInfo, hasSub = FieldDepthInfo{Depth: 0, Count: 1}, true
                } else {
                    subInfo, hasSub = promotedFieldDepth(sub, name, path)
                }
                if !hasSub { continue }
                if d := subInfo.Depth + 1; !found || d < best.Depth {
                    best, found = FieldDepthInfo{Depth: d, Count: subInfo.Count}, true
                } else if d == best.Depth {
                    best.Count += subInfo.Count
                }
            }
            return best, found
        }
        ```
      - `func FieldDepth(st *Struct, name string) (FieldDepthInfo, bool)`: if `st == nil` returns `FieldDepthInfo{}, false`; if `declaresField(st, name)` returns `FieldDepthInfo{Depth: 0, Count: 1}, true`; else `promotedFieldDepth(st, name, make(map[*Struct]bool))`.
      - `func IsAmbiguousFieldSelector(st *Struct, name string) bool`: `if st == nil || declaresField(st, name) { return false }`; check `prom, hasProm := st.PromotedMethods.Get(name)`; if `m, hasM := st.Methods.Get(name); hasM && m != nil && (!hasProm || prom.MType != m) { return false }` (declared method wins); `field, ok := promotedFieldDepth(st, name, make(map[*Struct]bool))`; if `!ok { return false }`; if `!hasProm || field.Depth < prom.Depth { return field.Count > 1 }`; return `field.Depth == prom.Depth || prom.Ambiguous`.
      - `func IsMethodPromotedOverField(st *Struct, name string) bool`: `if st == nil || declaresField(st, name) { return false }`; `prom, hasProm := st.PromotedMethods.Get(name)`; if `decl, hasDecl := st.Methods.Get(name); hasDecl && decl != nil && (!hasProm || decl != prom.MType) { _, ok := promotedFieldDepth(st, name, make(map[*Struct]bool)); return ok }`; if `!hasProm || prom.MType == nil || prom.Ambiguous { return false }`; if `m, ok := st.Methods.Get(name); !ok || m != prom.MType { return false }`; `field, ok := promotedFieldDepth(st, name, make(map[*Struct]bool))`; return `ok && prom.Depth < field.Depth`.
    - Gotchas: `PromotedFieldPath` walks `StructFields` while `promotedFieldDepth` walks `Embeds` (exact JS behavior); both MUST backtrack `delete(seen, st)` on return so diamond embedding (`S` embeds `A` and `B`, both embed `C`) counts `Count: 2` instead of hiding the second path; `st.StructFields != nil` is required in `IsPromotedStructField` and `embeddedStructOf`.
    - Non-goals: `LiveStructFields`/`OwnStructFields`/`SelectsField`/`IsExported`/etc. land in Task 13.
  - Test: `internal/types/fields_test.go` — `PromotedFieldPath` direct (`nil`), depth-1 value/pointer (`IsPtr: true`), depth-2 picking shallowest path, diamond embeds, cyclic embed terminates; `FieldDepth` direct `(0,1)` vs diamond depth-2 `(2,2)` vs missing `(0,false)`; `IsPromotedStructField` on `StructFields == nil` (`false`) vs `[]StructField{}` (`true`); `IsAmbiguousFieldSelector` (2 same-depth fields `true`, field+method tie at same depth `true`, own field/method shadows `false`); `IsMethodPromotedOverField` (own method hides promoted field `true`, depth-1 promoted method hides depth-2 field `true`, depth-1 field not hidden by depth-2 method `false`, ambiguous method `false`).
  - Done when: `go test -v ./internal/types`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 13: Struct field listing, export, owner & iterator helpers (`internal/types/fields_helpers.go`)
  - Files: `internal/types/fields_helpers.go`, `internal/types/fields_test.go`
  - Spec:
    - Package `types` (layer 8; imports Go stdlib `fmt`, `unicode`, `unicode/utf8`, and `github.com/seriva/gofront/internal/jscompat`).
    - JS anchors: `src/typechecker/types.js` (`liveStructFields`, `ownStructFields`, `selectsField`, `isExported`, `blankTypeParamName`, `copyFieldOwner`, `iteratorYieldParams`).
    - Existing Go dependencies (Tasks 1, 4, 12): `*Struct`, `*Pointer`, `*Func`, `FieldEntry`, `UnderlyingOf`, `IsBool`, `IsMethodPromotedOverField`, `IsPromotedStructField`, `jscompat.NewOrderedMap`.
    - Exact exported signatures:
      - `func LiveStructFields(st *Struct) []FieldEntry`: if `st == nil || st.Fields == nil { return []FieldEntry{} }`; collect `FieldEntry{Name: e.Key, Type: e.Value}` from `st.Fields.Entries()` where `!IsMethodPromotedOverField(st, e.Key)`.
      - `func OwnStructFields(st *Struct) []FieldEntry`: filter `LiveStructFields(st)` keeping `!IsPromotedStructField(st, e.Name)`.
      - `func SelectsField(t Type, name string) bool`: unwrap 1 `*Pointer`, `st, ok := UnderlyingOf(t).(*Struct); return ok && st.Fields.Has(name) && !IsMethodPromotedOverField(st, name)`.
      - `func IsExported(name string) bool`: `r, size := utf8.DecodeRuneInString(name); return size > 0 && unicode.IsUpper(r)` (matches JS `/^\p{Lu}/u`: `_` and `__Name` return `false`; `"Ä"` and `"Ω"` return `true`).
      - `func BlankTypeParamName(i int) string`: `return fmt.Sprintf("_$%d", i)`.
      - `func CopyFieldOwner(dst, from *Struct, name string)`: if `dst == nil || from == nil { return }`; `owner, ok := from.FieldOwner.Get(name); if !ok { return }`; `if dst.FieldOwner == nil { dst.FieldOwner = jscompat.NewOrderedMap[string, string]() }`; `dst.FieldOwner.Set(name, owner)`.
      - `func IteratorYieldParams(t Type) ([]Type, bool)`: `fn, ok := UnderlyingOf(t).(*Func); if !ok || len(fn.Params) != 1 { return nil, false }`; `yieldFn, ok := UnderlyingOf(fn.Params[0]).(*Func); if !ok || len(yieldFn.Returns) != 1 || !IsBool(yieldFn.Returns[0]) || len(yieldFn.Params) > 2 { return nil, false }`; return `yieldFn.Params, true` (for 0-param `func(yield func() bool)`, returns `(empty/nil, true)` vs non-iterator `(nil, false)`).
    - Gotchas: `LiveStructFields`/`OwnStructFields` keep `st.Fields` insertion order; `CopyFieldOwner` allocates `dst.FieldOwner` lazily only when `from.FieldOwner.Get(name)` succeeds; `IteratorYieldParams` follows `UnderlyingOf` on BOTH `t` and `fn.Params[0]` (named iterator / named yield func types!).
    - Non-goals: no `Scope`/`PackageScope`, `declPackages`/`declFiles`/`typeParamPeers`, or `compositeLitIndices` (all belong to `03-checker/01`).
  - Test: extend `internal/types/fields_test.go` — `LiveStructFields`/`OwnStructFields` order & filtering (hiding method-shadowed fields; `OwnStructFields` drops promoted fields); `SelectsField` on value/pointer/named struct/shadowed-by-method; `IsExported`: `"Foo" -> true`, `"Äbc" -> true`, `"Ω" -> true`, `"foo" -> false`, `"_" -> false`, `"__Name" -> false`, `"" -> false`; `BlankTypeParamName(0) -> "_$0"`, `BlankTypeParamName(2) -> "_$2"`; `CopyFieldOwner` lazy allocation & no-op on miss; `IteratorYieldParams`: `func(func() bool)` → `(len 0, true)`, `func(func(int) bool)` → `([INT], true)`, `func(func(string, int) bool)` → `([STRING, INT], true)`, `func(func(int, int, int) bool)` → `(nil, false)`, `func(func(int) int)` → `(nil, false)`, named wrapper over iterator → `(params, true)`.
  - Done when: `go test -race -count=5 -v ./internal/types`, `go vet . ./cmd/... ./internal/...`, `node scripts/check-go-layers.js`, and `npm run check` pass
