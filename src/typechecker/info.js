// src/typechecker/info.js
// Side-table container for the type checker's results (v3.0.0 side-table
// migration).  Every checker AST annotation and structural rewrite lives here
// in per-family `Map`s keyed by AST node, behind Go-shaped camelCase
// accessors; parsed ASTs stay immutable.  The Go port (03-checker/01) mirrors
// this file field-for-field and accessor-for-accessor, so the accessor names
// below are the contract.
//
// ## Mapping table
//
// Every downstream-read checker AST annotation (72 live names: the 70
// original names minus the dead `_types`, plus `_cconst`, `_index` and the
// `declKey`-written `_recvDecl`) and every structural (non-`_`) AST rewrite
// (12 sites, 11 accessors) maps to a family map and an accessor pair.  Reads
// go through the accessors, never the raw maps.  The `types` family, the 23
// Family 1–3 const/generic/type-ref maps (01-prep/04 Task 1) and the 23
// Family 4–6 resolution/call/forwarding maps (01-prep/05 Task 1) exist today;
// the remaining families and accessors land in 01-prep/06–08, and every `Map`
// field participates in the remapping helpers below automatically.
//
// | AST annotation          | family        | accessor                        |
// | ----------------------- | ------------- | ------------------------------- |
// | `_type`                 | `types`       | `typeOf` / `setType`            |
// | `_const`                | `consts`      | `constOf` / `setConst`          |
// | `_decl`                 | `decls`       | `declOf` / `setDecl`            |
// | `_recvDecl`             | `recvDecls`   | `recvDeclOf` / `setRecvDecl`    |
// | `_decls`                | `declLists`   | `declsOf` / `setDecls`          |
// | `_resolvedName`         | `resolvedNames` | `resolvedNameOf` / `setResolvedName` |
// | `_stdName`              | `stdNames`    | `stdNameOf` / `setStdName`      |
// | `_importedVar`          | `importedVars` | `isImportedVar` / `setImportedVar` |
// | `_importBound`          | `importBounds` | `isImportBound` / `setImportBound` |
// | `_boxedImport`          | `boxedImports` | `isBoxedImport` / `setBoxedImport` |
// | `_boundLocal`           | `boundLocals` | `isBoundLocal` / `setBoundLocal` |
// | `_isNamespace`          | `namespaces`  | `isNamespace` / `setNamespace`  |
// | `_namesDeclType`        | `namesDeclTypes` | `namesDeclType` / `setNamesDeclType` |
// | `_namesTypeParam`       | `namesTypeParams` | `namesTypeParam` / `setNamesTypeParam` |
// | `_shadowsGlobal`        | `shadowsGlobals` | `shadowsGlobal` / `setShadowsGlobal` |
// | `_blankField`           | `blankFields` | `blankFieldOf` / `setBlankField` |
// | `_embedKind`            | `embeds`      | `embedKindOf` / `setEmbedKind`  |
// | `_embedType`            | `embeds`      | `embedTypeOf` / `setEmbedType`  |
// | `_cconst`               | `cconsts`     | `cconstOf` / `setCconst`        |
// | `_intConst`             | `intConsts`   | `isIntConst` / `setIntConst`    |
// | `_floatConst`           | `floatConsts` | `isFloatConst` / `setFloatConst` |
// | `_constInt`             | `constInts`   | `constIntOf` / `setConstInt`    |
// | `_constLen`             | `constLens`   | `constLenOf` / `setConstLen`    |
// | `_c64Const`             | `c64Consts`   | `isC64Const` / `setC64Const`    |
// | `_f32Const`             | `f32Consts`   | `isF32Const` / `setF32Const`    |
// | `_typedComplexConst`    | `typedComplexConsts` | `typedComplexConstOf` / `setTypedComplexConst` |
// | `_complexInit`          | `complexInits` | `complexInitOf` / `setComplexInit` |
// | `_complexIncDec`        | `complexIncDecs` | `complexIncDecOf` / `setComplexIncDec` |
// | `_asComplex`            | `asComplexes` | `isAsComplex` / `setAsComplex`  |
// | `_is64Bit`              | `is64Bits`    | `is64Bit` / `set64Bit`          |
// | `_goDest`               | `goDests`     | `isGoDest` / `setGoDest`        |
// | `_typeArgs`             | `typeArgs`    | `typeArgsOf` / `setTypeArgs`    |
// | `_genericFnType`        | `genericFnTypes` | `genericFnTypeOf` / `setGenericFnType` |
// | `_coreType`             | `coreTypes`   | `coreTypeOf` / `setCoreType`    |
// | `_isTypeRef`            | `typeRefs`    | `isTypeRef` / `setTypeRef`      |
// | `_isTypeConversion`     | `typeConversions` | `isTypeConversion` / `setTypeConversion` |
// | `_conversionTargetType` | `conversionTargetTypes` | `conversionTargetTypeOf` / `setConversionTargetType` |
// | `_convTerms`            | `convTerms`   | `convTermsOf` / `setConvTerms`  |
// | `_assertType`           | `assertTypes` | `assertTypeOf` / `setAssertType` |
// | `_nilableUnion`         | `nilableUnions` | `isNilableUnion` / `setNilableUnion` |
// | `_builtinName`          | `builtinNames` | `builtinNameOf` / `setBuiltinName` |
// | `_isMethodValue`        | `methodValues` | `isMethodValue` / `setMethodValue` |
// | `_isMethodExpr`         | `methodExprs` | `isMethodExpr` / `setMethodExpr` |
// | `_methodExprRecv`       | `methodExprRecvs` | `methodExprRecvOf` / `setMethodExprRecv` |
// | `_derefRecv`            | `derefRecvs`  | `isDerefRecv` / `setDerefRecv`  |
// | `_multiForward`         | `multiForwards` | `isMultiForward` / `setMultiForward` |
// | `_fwdArgs`              | `fwdArgs`     | `fwdArgsOf` / `setFwdArgs`      |
// | `_fwdIface`             | `fwdIfaces`   | `fwdIfaceOf` / `setFwdIface`    |
// | `_native`               | `natives`     | `nativeOf` / `setNative`        |
// | `_hasDefer`             | `hasDefers`   | `hasDeferOf` / `setHasDefer`    |
// | `_ifaceBox`             | `ifaceBoxes`  | `ifaceBoxOf` / `setIfaceBox`    |
// | `_ifaceSrc`             | `ifaceBoxes`  | `ifaceSrcOf` / `setIfaceSrc`    |
// | `_ifaceNamedType`       | `ifaceBoxes`  | `ifaceNamedTypeOf` / `setIfaceNamedType` |
// | `_ifacePtrFields`       | `ifaceBoxes`  | `ifacePtrFieldsOf` / `setIfacePtrFields` |
// | `_ifaceKey`             | `ifaceBoxes`  | `ifaceKeyOf` / `setIfaceKey`    |
// | `_ifaceKeyDyn`          | `ifaceBoxes`  | `ifaceKeyDynOf` / `setIfaceKeyDyn` |
// | `_ifaceKeyParam`        | `ifaceBoxes`  | `ifaceKeyParamOf` / `setIfaceKeyParam` |
// | `_ifaceKeyType`         | `ifaceBoxes`  | `ifaceKeyTypeOf` / `setIfaceKeyType` |
// | `_commaOk`              | `stmts`       | `commaOkOf` / `setCommaOk`      |
// | `_commaOkMap`           | `stmts`       | `commaOkMapOf` / `setCommaOkMap` |
// | `_redecl`               | `stmts`       | `redeclOf` / `setRedecl`        |
// | `_addressTaken`         | `stmts`       | `addressTakenOf` / `setAddressTaken` |
// | `_implicitDeref`        | `stmts`       | `implicitDerefOf` / `setImplicitDeref` |
// | `_positionalField`      | `stmts`       | `positionalFieldOf` / `setPositionalField` |
// | `_index`                | `stmts`       | `indexOf` / `setIndex`          |
// | `_elemType`             | `stmts`       | `elemTypeOf` / `setElemType`    |
// | `_mapKeyEnc`            | `stmts`       | `mapKeyEncOf` / `setMapKeyEnc`  |
// | `_mapKeyType`           | `stmts`       | `mapKeyTypeOf` / `setMapKeyType` |
// | `_mapValueType`         | `stmts`       | `mapValueTypeOf` / `setMapValueType` |
// | `_rangeBox`             | `stmts`       | `rangeBoxOf` / `setRangeBox`    |
// | `_isIterator`           | `stmts`       | `isIteratorOf` / `setIsIterator` |
// | `_yieldParams`          | `stmts`       | `yieldParamsOf` / `setYieldParams` |
//
// The 12 structural (non-`_`) AST rewrites record what the rewrite did, so
// the parsed AST stays untouched (01-prep/07–08, sites 1–12 of those plans):
//
// | Rewrite site                                  | family       | accessor                     |
// | --------------------------------------------- | ------------ | ---------------------------- |
// | realized complex literal (`constants.js`)     | `structural` | `realizedLitOf` / `setRealizedLit` |
// | `true`/`false`/`nil` Ident → BasicLit         | `structural` | `realizedLitOf` / `setRealizedLit` |
// | unary `-0` op `+` rewrite                     | `structural` | `normalizedOpOf` / `setNormalizedOp` |
// | IndexExpr → InstantiationExpr (type ref and   | `structural` | `instantiationArgsOf` / `setInstantiationArgs` |
// | generic value, 2 sites)                       |              |                              |
// | CallExpr → TypeConversion                     | `structural` | `callAsConversionOf` / `setCallAsConversion` |
// | parenthesized call func unwrap                | `structural` | `unwrappedFuncOf` / `setUnwrappedFunc` |
// | renamed composite-literal field key           | `structural` | `resolvedFieldKeyOf` / `setResolvedFieldKey` |
// | in-place implicit struct conversion           | `structural` | `implicitStructConvOf` / `setImplicitStructConv` |
// | invalid `//gofront:target` → null             | `structural` | `programTargetOf` / `setProgramTarget` |
// | expanded generic struct decl type             | `structural` | `expandedStructOf` / `setExpandedStruct` |
// | alias method receiver / pointer receiver      | `structural` | `resolvedRecvOf` / `setResolvedRecv` |
// | folded array length                           | `structural` | `arraySizeOf` / `setArraySize` |
//
// ## Families
//
// The first eight mirror the Go checker's `Info` field-for-field (03-checker/01):
//
// - `types`: `TypeAndValue` records — the node's type (`_type`), as Go's
//   `Info.Types` does (the constant value `_const` gets its own `consts` map).
// - `defs`: what a name declares (`_decl`, `_decls`, `_recvDecl`) — the
//   per-annotation maps `decls`, `declLists`, `recvDecls` (01-prep/05 Task 1).
// - `uses`: what an identifier resolves to (`_resolvedName`, …) — the
//   per-annotation maps `resolvedNames`, `stdNames`, `importedVars`,
//   `importBounds`, `boxedImports`, `boundLocals`, `namespaces`,
//   `namesDeclTypes`, `namesTypeParams`, `shadowsGlobals` (01-prep/05 Task 1).
// - `selections`: reserved for the Go port's selector resolutions.
// - `instances`: reserved for the Go port's generic instances.
// - `blankFields`: blank composite-literal fields (`_blankField`).
// - `signals`: reserved for `gom.Signal[T]`/`gom.Computed[T]` bindings.
// - `embeds`: struct embed metadata (`_embedKind`, `_embedType`).
//
// The rest are GoFront families the Go port carries as further `Info` fields:
//
// - Family 1–3 (01-prep/04 Task 1): one map per annotation — `consts`
//   (`_const`), `cconsts`, `intConsts`, `floatConsts`, `constInts`,
//   `constLens`, `c64Consts`, `f32Consts`, `is64Bits`, `goDests`,
//   `typedComplexConsts`, `complexInits`, `complexIncDecs`, `asComplexes`,
//   `typeArgs`, `genericFnTypes`, `coreTypes`, `typeRefs`, `typeConversions`,
//   `conversionTargetTypes`, `convTerms`, `assertTypes`, `nilableUnions`.
// - Family 5–6 (01-prep/05 Task 1): one map per annotation — `builtinNames`
//   (`_builtinName`), `methodValues` (`_isMethodValue`), `methodExprs`
//   (`_isMethodExpr`), `methodExprRecvs` (`_methodExprRecv`), `derefRecvs`
//   (`_derefRecv`), `multiForwards` (`_multiForward`), `fwdArgs` (`_fwdArgs`),
//   `fwdIfaces` (`_fwdIface`), `natives` (`_native`), `hasDefers` (`_hasDefer`).
// - `ifaceBoxes`: interface boxing and dynamic type-key annotations (01-prep/06).
// - `stmts`: statement, composite, map and range annotations (01-prep/06).
// - `structural`: the structural AST rewrites above (01-prep/07–08).
//
// Every family is a `Map` keyed by AST node.  The remapping helpers below walk
// every `Map` field generically (`Object.entries(this)` for `v instanceof
// Map`), so a family map added in 01-prep/04–08 participates in cloning,
// merging, copying and in-place remapping without touching this file's
// helpers.

export class Info {
	constructor() {
		this.types = new Map();
		// Family 1A: const & scalar annotations (01-prep/04 Task 1).
		this.consts = new Map();
		this.cconsts = new Map();
		this.intConsts = new Map();
		this.floatConsts = new Map();
		this.constInts = new Map();
		this.constLens = new Map();
		// Family 1B: numeric-width annotations.
		this.c64Consts = new Map();
		this.f32Consts = new Map();
		this.is64Bits = new Map();
		this.goDests = new Map();
		// Family 1C: complex annotations.
		this.typedComplexConsts = new Map();
		this.complexInits = new Map();
		this.complexIncDecs = new Map();
		this.asComplexes = new Map();
		// Family 2: generic & core-type annotations.
		this.typeArgs = new Map();
		this.genericFnTypes = new Map();
		this.coreTypes = new Map();
		// Family 3: type-ref, conversion & assertion annotations.
		this.typeRefs = new Map();
		this.typeConversions = new Map();
		this.conversionTargetTypes = new Map();
		this.convTerms = new Map();
		this.assertTypes = new Map();
		this.nilableUnions = new Map();
		// Family 4A: decl & import resolution (01-prep/05 Task 1).
		this.decls = new Map();
		this.declLists = new Map();
		this.recvDecls = new Map();
		this.resolvedNames = new Map();
		this.stdNames = new Map();
		this.importedVars = new Map();
		this.importBounds = new Map();
		// Family 4B: scope & ident resolution.
		this.boxedImports = new Map();
		this.boundLocals = new Map();
		this.namespaces = new Map();
		this.namesDeclTypes = new Map();
		this.namesTypeParams = new Map();
		this.shadowsGlobals = new Map();
		// Family 5: call, method & builtin annotations.
		this.builtinNames = new Map();
		this.methodValues = new Map();
		this.methodExprs = new Map();
		this.methodExprRecvs = new Map();
		this.derefRecvs = new Map();
		// Family 6: forwarding, native & defer annotations.
		this.multiForwards = new Map();
		this.fwdArgs = new Map();
		this.fwdIfaces = new Map();
		this.natives = new Map();
		this.hasDefers = new Map();
	}

	// ── Internal access ─────────────────────────────────────────
	//
	// The one place family maps are enumerated: every own `Map` field, in
	// declaration order.  Family maps added later participate automatically.

	*_mapEntries() {
		for (const [name, value] of Object.entries(this))
			if (value instanceof Map) yield [name, value];
	}

	// ── types: TypeAndValue ─────────────────────────────────────

	typeOf(node) {
		return node ? this.types.get(node) : undefined;
	}

	setType(node, t) {
		if (!node) return;
		this.types.set(node, t);
	}

	// ── Family 1A: const & scalar ───────────────────────────────
	//
	// Value annotations round-trip every value except `null` and `undefined`
	// (writes of those delete the entry; `0` survives).  Boolean flags read
	// `false` when unset and their setters delete on falsy writes.

	constOf(node) {
		return node ? this.consts.get(node) : undefined;
	}

	setConst(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.consts.delete(node);
		else this.consts.set(node, v);
	}

	cconstOf(node) {
		return node ? this.cconsts.get(node) : undefined;
	}

	setCconst(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.cconsts.delete(node);
		else this.cconsts.set(node, v);
	}

	isIntConst(node) {
		return Boolean(node && this.intConsts.get(node));
	}

	setIntConst(node, v) {
		if (!node) return;
		if (!v) this.intConsts.delete(node);
		else this.intConsts.set(node, true);
	}

	isFloatConst(node) {
		return Boolean(node && this.floatConsts.get(node));
	}

	setFloatConst(node, v) {
		if (!node) return;
		if (!v) this.floatConsts.delete(node);
		else this.floatConsts.set(node, true);
	}

	constIntOf(node) {
		return node ? this.constInts.get(node) : undefined;
	}

	setConstInt(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.constInts.delete(node);
		else this.constInts.set(node, v);
	}

	constLenOf(node) {
		return node ? this.constLens.get(node) : undefined;
	}

	setConstLen(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.constLens.delete(node);
		else this.constLens.set(node, v);
	}

	// ── Family 1B: numeric width ────────────────────────────────

	isC64Const(node) {
		return Boolean(node && this.c64Consts.get(node));
	}

	setC64Const(node, v) {
		if (!node) return;
		if (!v) this.c64Consts.delete(node);
		else this.c64Consts.set(node, true);
	}

	isF32Const(node) {
		return Boolean(node && this.f32Consts.get(node));
	}

	setF32Const(node, v) {
		if (!node) return;
		if (!v) this.f32Consts.delete(node);
		else this.f32Consts.set(node, true);
	}

	is64Bit(node) {
		return Boolean(node && this.is64Bits.get(node));
	}

	set64Bit(node, v) {
		if (!node) return;
		if (!v) this.is64Bits.delete(node);
		else this.is64Bits.set(node, true);
	}

	isGoDest(node) {
		return Boolean(node && this.goDests.get(node));
	}

	setGoDest(node, v) {
		if (!node) return;
		if (!v) this.goDests.delete(node);
		else this.goDests.set(node, true);
	}

	// ── Family 1C: complex ──────────────────────────────────────

	typedComplexConstOf(node) {
		return node ? this.typedComplexConsts.get(node) : undefined;
	}

	setTypedComplexConst(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.typedComplexConsts.delete(node);
		else this.typedComplexConsts.set(node, v);
	}

	complexInitOf(node) {
		return node ? this.complexInits.get(node) : undefined;
	}

	setComplexInit(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.complexInits.delete(node);
		else this.complexInits.set(node, v);
	}

	complexIncDecOf(node) {
		return node ? this.complexIncDecs.get(node) : undefined;
	}

	setComplexIncDec(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.complexIncDecs.delete(node);
		else this.complexIncDecs.set(node, v);
	}

	isAsComplex(node) {
		return Boolean(node && this.asComplexes.get(node));
	}

	setAsComplex(node, v) {
		if (!node) return;
		if (!v) this.asComplexes.delete(node);
		else this.asComplexes.set(node, true);
	}

	// ── Family 2: generic & core type ───────────────────────────

	typeArgsOf(node) {
		return node ? this.typeArgs.get(node) : undefined;
	}

	setTypeArgs(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.typeArgs.delete(node);
		else this.typeArgs.set(node, v);
	}

	genericFnTypeOf(node) {
		return node ? this.genericFnTypes.get(node) : undefined;
	}

	setGenericFnType(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.genericFnTypes.delete(node);
		else this.genericFnTypes.set(node, v);
	}

	coreTypeOf(node) {
		return node ? this.coreTypes.get(node) : undefined;
	}

	setCoreType(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.coreTypes.delete(node);
		else this.coreTypes.set(node, v);
	}

	// ── Family 3: type-ref, conversion & assertion ──────────────

	isTypeRef(node) {
		return Boolean(node && this.typeRefs.get(node));
	}

	setTypeRef(node, v) {
		if (!node) return;
		if (!v) this.typeRefs.delete(node);
		else this.typeRefs.set(node, true);
	}

	isTypeConversion(node) {
		return Boolean(node && this.typeConversions.get(node));
	}

	setTypeConversion(node, v) {
		if (!node) return;
		if (!v) this.typeConversions.delete(node);
		else this.typeConversions.set(node, true);
	}

	conversionTargetTypeOf(node) {
		return node ? this.conversionTargetTypes.get(node) : undefined;
	}

	setConversionTargetType(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.conversionTargetTypes.delete(node);
		else this.conversionTargetTypes.set(node, v);
	}

	convTermsOf(node) {
		return node ? this.convTerms.get(node) : undefined;
	}

	setConvTerms(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.convTerms.delete(node);
		else this.convTerms.set(node, v);
	}

	assertTypeOf(node) {
		return node ? this.assertTypes.get(node) : undefined;
	}

	setAssertType(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.assertTypes.delete(node);
		else this.assertTypes.set(node, v);
	}

	isNilableUnion(node) {
		return Boolean(node && this.nilableUnions.get(node));
	}

	setNilableUnion(node, v) {
		if (!node) return;
		if (!v) this.nilableUnions.delete(node);
		else this.nilableUnions.set(node, true);
	}

	// ── Family 4A: decl & import resolution ─────────────────────
	//
	// `decl` and `recvDecl` hold numeric binding IDs, so their setters delete
	// only on `null`/`undefined` and preserve `0`.  The resolution names are
	// strings; the two import flags read `false` when unset.

	declOf(node) {
		return node ? this.decls.get(node) : undefined;
	}

	setDecl(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.decls.delete(node);
		else this.decls.set(node, v);
	}

	declsOf(node) {
		return node ? this.declLists.get(node) : undefined;
	}

	setDecls(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.declLists.delete(node);
		else this.declLists.set(node, v);
	}

	recvDeclOf(node) {
		return node ? this.recvDecls.get(node) : undefined;
	}

	setRecvDecl(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.recvDecls.delete(node);
		else this.recvDecls.set(node, v);
	}

	resolvedNameOf(node) {
		return node ? this.resolvedNames.get(node) : undefined;
	}

	setResolvedName(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.resolvedNames.delete(node);
		else this.resolvedNames.set(node, v);
	}

	stdNameOf(node) {
		return node ? this.stdNames.get(node) : undefined;
	}

	setStdName(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.stdNames.delete(node);
		else this.stdNames.set(node, v);
	}

	isImportedVar(node) {
		return Boolean(node && this.importedVars.get(node));
	}

	setImportedVar(node, v) {
		if (!node) return;
		if (!v) this.importedVars.delete(node);
		else this.importedVars.set(node, true);
	}

	isImportBound(node) {
		return Boolean(node && this.importBounds.get(node));
	}

	setImportBound(node, v) {
		if (!node) return;
		if (!v) this.importBounds.delete(node);
		else this.importBounds.set(node, true);
	}

	// ── Family 4B: scope & ident resolution ─────────────────────
	//
	// All six are boolean flags: they read `false` when unset and their
	// setters delete on falsy writes.

	isBoxedImport(node) {
		return Boolean(node && this.boxedImports.get(node));
	}

	setBoxedImport(node, v) {
		if (!node) return;
		if (!v) this.boxedImports.delete(node);
		else this.boxedImports.set(node, true);
	}

	isBoundLocal(node) {
		return Boolean(node && this.boundLocals.get(node));
	}

	setBoundLocal(node, v) {
		if (!node) return;
		if (!v) this.boundLocals.delete(node);
		else this.boundLocals.set(node, true);
	}

	isNamespace(node) {
		return Boolean(node && this.namespaces.get(node));
	}

	setNamespace(node, v) {
		if (!node) return;
		if (!v) this.namespaces.delete(node);
		else this.namespaces.set(node, true);
	}

	namesDeclType(node) {
		return Boolean(node && this.namesDeclTypes.get(node));
	}

	setNamesDeclType(node, v) {
		if (!node) return;
		if (!v) this.namesDeclTypes.delete(node);
		else this.namesDeclTypes.set(node, true);
	}

	namesTypeParam(node) {
		return Boolean(node && this.namesTypeParams.get(node));
	}

	setNamesTypeParam(node, v) {
		if (!node) return;
		if (!v) this.namesTypeParams.delete(node);
		else this.namesTypeParams.set(node, true);
	}

	shadowsGlobal(node) {
		return Boolean(node && this.shadowsGlobals.get(node));
	}

	setShadowsGlobal(node, v) {
		if (!node) return;
		if (!v) this.shadowsGlobals.delete(node);
		else this.shadowsGlobals.set(node, true);
	}

	// ── Family 5: call, method & builtin ────────────────────────
	//
	// `builtinName` and `methodExprRecv` are values; the three method/deref
	// flags read `false` when unset.

	builtinNameOf(node) {
		return node ? this.builtinNames.get(node) : undefined;
	}

	setBuiltinName(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.builtinNames.delete(node);
		else this.builtinNames.set(node, v);
	}

	isMethodValue(node) {
		return Boolean(node && this.methodValues.get(node));
	}

	setMethodValue(node, v) {
		if (!node) return;
		if (!v) this.methodValues.delete(node);
		else this.methodValues.set(node, true);
	}

	isMethodExpr(node) {
		return Boolean(node && this.methodExprs.get(node));
	}

	setMethodExpr(node, v) {
		if (!node) return;
		if (!v) this.methodExprs.delete(node);
		else this.methodExprs.set(node, true);
	}

	methodExprRecvOf(node) {
		return node ? this.methodExprRecvs.get(node) : undefined;
	}

	setMethodExprRecv(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.methodExprRecvs.delete(node);
		else this.methodExprRecvs.set(node, v);
	}

	isDerefRecv(node) {
		return Boolean(node && this.derefRecvs.get(node));
	}

	setDerefRecv(node, v) {
		if (!node) return;
		if (!v) this.derefRecvs.delete(node);
		else this.derefRecvs.set(node, true);
	}

	// ── Family 6: forwarding, native & defer ────────────────────
	//
	// `multiForward` is a flag; `fwdArgs`, `fwdIface` and `native` are values.
	// `hasDefer` keeps the tri-state `true` / `false` / `undefined`: its setter
	// deletes on `null`/`undefined` and stores `Boolean(v)`, so an explicit
	// `false` stays distinct from unset — matching `hasDefer`'s `!= null`
	// short-circuit.

	isMultiForward(node) {
		return Boolean(node && this.multiForwards.get(node));
	}

	setMultiForward(node, v) {
		if (!node) return;
		if (!v) this.multiForwards.delete(node);
		else this.multiForwards.set(node, true);
	}

	fwdArgsOf(node) {
		return node ? this.fwdArgs.get(node) : undefined;
	}

	setFwdArgs(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.fwdArgs.delete(node);
		else this.fwdArgs.set(node, v);
	}

	fwdIfaceOf(node) {
		return node ? this.fwdIfaces.get(node) : undefined;
	}

	setFwdIface(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.fwdIfaces.delete(node);
		else this.fwdIfaces.set(node, v);
	}

	nativeOf(node) {
		return node ? this.natives.get(node) : undefined;
	}

	setNative(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.natives.delete(node);
		else this.natives.set(node, v);
	}

	hasDeferOf(node) {
		return node ? this.hasDefers.get(node) : undefined;
	}

	setHasDefer(node, v) {
		if (!node) return;
		if (v === null || v === undefined) this.hasDefers.delete(node);
		else this.hasDefers.set(node, Boolean(v));
	}

	// ── Non-mutating remapping helpers ──────────────────────────
	//
	// Cloning and linking seams (keepSideTables, linkWasmUnits, lazy stdlib
	// bodies, monomorphisation) hand out cloned AST nodes; these helpers keep
	// cached `PackageCache` `Info` instances immutable while the remapped
	// tables answer the clones.

	cloneWithRemap(seen = null) {
		const copy = new Info();
		for (const [name, map] of this._mapEntries()) {
			if (!(copy[name] instanceof Map)) copy[name] = new Map();
			// A value that holds AST (`_complexInit`, `_complexIncDec`) is
			// structurally cloned at the seam and registered in `seen`; a value
			// kept by reference would leave the clone pointing at an original
			// whose children the remapped tables no longer key.  Plain values
			// (constants, flags, numbers) never enter `seen`, so they stay.
			for (const [k, v] of map)
				copy[name].set(seen?.get(k) ?? k, seen?.get(v) ?? v);
		}
		return copy;
	}

	mergeFrom(other, seen = null) {
		if (!other) return;
		for (const [name, src] of other._mapEntries()) {
			if (!(this[name] instanceof Map)) this[name] = new Map();
			const dst = this[name];
			// Snapshot when source and destination are the same Map (self-merge
			// or a shared family map) so iteration cannot infinite-loop.
			const entries = src === dst ? [...src] : src;
			// Values that hold AST resolve through `seen` to their structural
			// clone (see `cloneWithRemap`); plain values stay by reference.
			for (const [k, v] of entries)
				dst.set(seen?.get(k) ?? k, seen?.get(v) ?? v);
		}
	}

	copyNode(from, to) {
		if (!from || !to || from === to) return;
		for (const [, map] of this._mapEntries())
			if (map.has(from)) map.set(to, map.get(from));
	}

	deleteNode(node) {
		if (!node) return;
		for (const [, map] of this._mapEntries()) map.delete(node);
	}

	moveNode(from, to) {
		if (!from || !to || from === to) return;
		this.copyNode(from, to);
		this.deleteNode(from);
	}

	// Registers structural clones of every annotation value that holds AST in
	// `seen`, so the remap helpers (`mergeFrom` / `cloneWithRemap` /
	// `remapInPlace`) answer the copies instead of originals the remapped
	// tables do not key.  Two annotations hold AST: a named complex constant's
	// initializer (usually already cloned by the AST walk, which reuses its
	// clone from `seen`) and the synthetic `x += 1` of a complex `x++`, which
	// the AST walk never reaches.  Plain values (constants, flags, numbers,
	// type objects) are shared by design and stay by reference.
	cloneAstValues(cloneAst, seen) {
		if (!seen) return;
		for (const name of ["complexInits", "complexIncDecs"]) {
			const map = this[name];
			if (!(map instanceof Map)) continue;
			for (const v of map.values()) {
				if (v && typeof v === "object" && !seen.has(v)) cloneAst(v, {}, seen);
			}
		}
	}

	remapInPlace(seen) {
		if (!seen) return;
		for (const [, map] of this._mapEntries())
			for (const [orig, copy] of seen)
				if (orig !== copy && map.has(orig))
					map.set(copy, seen.get(map.get(orig)) ?? map.get(orig));
	}
}
