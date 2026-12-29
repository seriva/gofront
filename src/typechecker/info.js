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
// Every downstream-read checker AST annotation (72: the 70 original names plus
// `_cconst` and `_index`) and every structural (non-`_`) AST rewrite (12 sites,
// 11 accessors) maps to a family map and an accessor pair.  Reads go through
// the accessors, never the raw maps.  Only the `types` family exists today
// (`typeOf`/`setType`); the remaining families and accessors land in
// 01-prep/04–08 Task 1, and every `Map` field participates in the remapping
// helpers below automatically.
//
// | AST annotation          | family        | accessor                        |
// | ----------------------- | ------------- | ------------------------------- |
// | `_type`                 | `types`       | `typeOf` / `setType`            |
// | `_const`                | `types`       | `constOf` / `setConst`          |
// | `_decl`                 | `defs`        | `defOf` / `setDef`              |
// | `_decls`                | `defs`        | `defListOf` / `setDefList`      |
// | `_resolvedName`         | `uses`        | `resolvedNameOf` / `setResolvedName` |
// | `_stdName`              | `uses`        | `stdNameOf` / `setStdName`      |
// | `_importedVar`          | `uses`        | `importedVarOf` / `setImportedVar` |
// | `_importBound`          | `uses`        | `importBoundOf` / `setImportBound` |
// | `_boxedImport`          | `uses`        | `boxedImportOf` / `setBoxedImport` |
// | `_boundLocal`           | `uses`        | `boundLocalOf` / `setBoundLocal` |
// | `_isNamespace`          | `uses`        | `isNamespaceOf` / `setIsNamespace` |
// | `_namesDeclType`        | `uses`        | `namesDeclTypeOf` / `setNamesDeclType` |
// | `_namesTypeParam`       | `uses`        | `namesTypeParamOf` / `setNamesTypeParam` |
// | `_shadowsGlobal`        | `uses`        | `shadowsGlobalOf` / `setShadowsGlobal` |
// | `_blankField`           | `blankFields` | `blankFieldOf` / `setBlankField` |
// | `_embedKind`            | `embeds`      | `embedKindOf` / `setEmbedKind`  |
// | `_embedType`            | `embeds`      | `embedTypeOf` / `setEmbedType`  |
// | `_cconst`               | `consts`      | `cconstOf` / `setCconst`        |
// | `_intConst`             | `consts`      | `intConstOf` / `setIntConst`    |
// | `_floatConst`           | `consts`      | `floatConstOf` / `setFloatConst` |
// | `_constInt`             | `consts`      | `constIntOf` / `setConstInt`    |
// | `_constLen`             | `consts`      | `constLenOf` / `setConstLen`    |
// | `_c64Const`             | `consts`      | `c64ConstOf` / `setC64Const`    |
// | `_f32Const`             | `consts`      | `f32ConstOf` / `setF32Const`    |
// | `_typedComplexConst`    | `consts`      | `typedComplexConstOf` / `setTypedComplexConst` |
// | `_complexInit`          | `consts`      | `complexInitOf` / `setComplexInit` |
// | `_complexIncDec`        | `consts`      | `complexIncDecOf` / `setComplexIncDec` |
// | `_asComplex`            | `consts`      | `asComplexOf` / `setAsComplex`  |
// | `_is64Bit`              | `consts`      | `is64BitOf` / `setIs64Bit`      |
// | `_goDest`               | `consts`      | `goDestOf` / `setGoDest`        |
// | `_typeArgs`             | `typeExprs`   | `typeArgsOf` / `setTypeArgs`    |
// | `_genericFnType`        | `typeExprs`   | `genericFnTypeOf` / `setGenericFnType` |
// | `_coreType`             | `typeExprs`   | `coreTypeOf` / `setCoreType`    |
// | `_isTypeRef`            | `typeExprs`   | `isTypeRefOf` / `setIsTypeRef`  |
// | `_isTypeConversion`     | `typeExprs`   | `isTypeConversionOf` / `setIsTypeConversion` |
// | `_conversionTargetType` | `typeExprs`   | `conversionTargetTypeOf` / `setConversionTargetType` |
// | `_convTerms`            | `typeExprs`   | `convTermsOf` / `setConvTerms`  |
// | `_assertType`           | `typeExprs`   | `assertTypeOf` / `setAssertType` |
// | `_nilableUnion`         | `typeExprs`   | `nilableUnionOf` / `setNilableUnion` |
// | `_types`                | `typeExprs`   | `typesOf` / `setTypes`          |
// | `_builtinName`          | `calls`       | `builtinNameOf` / `setBuiltinName` |
// | `_isMethodValue`        | `calls`       | `isMethodValueOf` / `setIsMethodValue` |
// | `_isMethodExpr`         | `calls`       | `isMethodExprOf` / `setIsMethodExpr` |
// | `_methodExprRecv`       | `calls`       | `methodExprRecvOf` / `setMethodExprRecv` |
// | `_derefRecv`            | `calls`       | `derefRecvOf` / `setDerefRecv`  |
// | `_multiForward`         | `calls`       | `multiForwardOf` / `setMultiForward` |
// | `_fwdArgs`              | `calls`       | `fwdArgsOf` / `setFwdArgs`      |
// | `_fwdIface`             | `calls`       | `fwdIfaceOf` / `setFwdIface`    |
// | `_native`               | `calls`       | `nativeOf` / `setNative`        |
// | `_hasDefer`             | `calls`       | `hasDeferOf` / `setHasDefer`    |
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
// - `types`: `TypeAndValue` records — the node's type (`_type`) and its
//   constant value (`_const`), as Go's `Info.Types` does.
// - `defs`: what a name declares (`_decl`, `_decls`).
// - `uses`: what an identifier resolves to (`_resolvedName`, …).
// - `selections`: reserved for the Go port's selector resolutions.
// - `instances`: reserved for the Go port's generic instances.
// - `blankFields`: blank composite-literal fields (`_blankField`).
// - `signals`: reserved for `gom.Signal[T]`/`gom.Computed[T]` bindings.
// - `embeds`: struct embed metadata (`_embedKind`, `_embedType`).
//
// The rest are GoFront families the Go port carries as further `Info` fields:
//
// - `consts`: constant-form annotations (`_cconst`, `_intConst`, …).
// - `typeExprs`: type-expression, conversion and generic annotations.
// - `calls`: call, method, builtin and forwarding annotations.
// - `ifaceBoxes`: interface boxing and dynamic type-key annotations.
// - `stmts`: statement, composite, map and range annotations.
// - `structural`: the structural AST rewrites above.
//
// Every family is a `Map` keyed by AST node.  The remapping helpers below walk
// every `Map` field generically (`Object.entries(this)` for `v instanceof
// Map`), so a family map added in 01-prep/04–08 participates in cloning,
// merging, copying and in-place remapping without touching this file's
// helpers.

export class Info {
	constructor() {
		this.types = new Map();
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
			for (const [k, v] of map) copy[name].set(seen?.get(k) ?? k, v);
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
			for (const [k, v] of entries) dst.set(seen?.get(k) ?? k, v);
		}
	}

	copyNode(from, to) {
		if (!from || !to || from === to) return;
		for (const [, map] of this._mapEntries())
			if (map.has(from)) map.set(to, map.get(from));
	}

	remapInPlace(seen) {
		if (!seen) return;
		for (const [, map] of this._mapEntries())
			for (const [orig, copy] of seen)
				if (orig !== copy && map.has(orig)) map.set(copy, map.get(orig));
	}
}
