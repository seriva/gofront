// TypeChecker constant evaluation — installed as a mixin on TypeChecker.prototype.
//
// Every constant expression gets its exact value from the shared folder
// (src/typechecker/const-fold.js) and carries it on the AST node as `_const`, so
// both backends emit the same value.  Typed constant overflow and constant
// division by zero are reported here.

import {
	complexConst,
	constFromLit,
	constIntValue,
	constToLit,
	convertConst,
	floatConstOf,
	foldBinary,
	foldMinMax,
	foldUnary,
	INT_RANGES,
	intConst,
	realOfConst,
} from "./const-fold.js";
import { constValueText, exprText } from "./operand-text.js";
import { printOperandForm } from "./print-operand.js";
import {
	compositeLitMaxIndex,
	defaultType,
	identical,
	isAmbiguousFieldSelector,
	isAny,
	isComplex,
	isComplex64,
	isNumeric,
	isUntyped,
	typeStr,
	UNTYPED_COMPLEX,
	UNTYPED_FLOAT,
	VOID,
} from "./types.js";

// True when evaluating `node` runs a call or a channel receive (conversions
// excluded): such an operand makes `len` of an array a non-constant.
function hasCallOrReceive(node, info = null) {
	if (!node || typeof node !== "object") return false;
	if (Array.isArray(node)) return node.some((c) => hasCallOrReceive(c, info));
	if (node.kind === "CallExpr" && !info?.isTypeConversion(node)) return true;
	if (node.kind === "UnaryExpr" && node.op === "<-") return true;
	return Object.keys(node).some(
		(key) => key.charCodeAt(0) !== 95 && hasCallOrReceive(node[key], info),
	);
}

// Basic type names usable as conversion functions (`int32(x)`).
const BASIC_CONVERSIONS = new Set([
	...Object.keys(INT_RANGES),
	"float32",
	"float64",
	"complex64",
	"complex128",
	"string",
	"bool",
]);

// Node kinds that can be constant expressions.
const CONST_KINDS = new Set([
	"BasicLit",
	"ImagLit",
	"Ident",
	"ParenExpr",
	"UnaryExpr",
	"BinaryExpr",
	"CallExpr",
	"TypeConversion",
	"SelectorExpr",
]);

// Describes a constant that is not integer-valued (`float64 constant`), or
// null for an integer, an untyped float with an integer value, or a rune.
function nonIntegerConstKind(v) {
	if (v.k === "INT") return null;
	if (v.k === "FLOAT") {
		if (v.t) return `${v.t} constant`;
		return constIntValue(v) === null ? "untyped float constant" : null;
	}
	// An untyped integral complex constant is its real part (`[1 + 0i]int`).
	if (v.k === "COMPLEX") {
		if (v.t) return `${v.t} constant`;
		return constIntValue(v) === null ? "untyped complex constant" : null;
	}
	return `${v.k.toLowerCase()} constant`;
}

// An unshadowed universe `true` / `false` that no checkExpr has turned into a
// literal yet (package-level array lengths), or null for any other name.
function universeBool(name) {
	return name === "true" || name === "false"
		? { k: "BOOL", v: name === "true" }
		: null;
}

// The identifier `nil` with no declaration of that name in scope.
function isUnshadowedNil(e, scope) {
	return (
		e?.kind === "Ident" &&
		e.name === "nil" &&
		!scope.lookupScope("nil") &&
		!scope.lookupConstExpr("nil")
	);
}

// `real` and `imag` of a typed complex constant: a constant of the matching
// float type (`complex64` gives `float32`).
function foldTypedPart(name, v) {
	if (v.k !== "COMPLEX" || !v.t) return null;
	const part = name === "real" ? v.v.re : v.v.im;
	return convertConst(
		floatConstOf(part),
		v.t === "complex64" ? "float32" : "float64",
	);
}

// `real`, `imag` and `complex` of untyped constants (a typed operand only
// folds through `real` and `imag`): the folded value, null, or undefined for
// any other builtin.
function foldComplexBuiltin(name, vals) {
	if ((name === "real" || name === "imag") && vals.length === 1 && vals[0].t)
		return foldTypedPart(name, vals[0]);
	const untyped = vals.every((v) => !v.t && v.k !== "STRING" && v.k !== "BOOL");
	if (name === "complex" && vals.length === 2) {
		if (!untyped || vals.some((v) => v.k === "COMPLEX")) return null;
		return complexConst(Number(vals[0].v), Number(vals[1].v));
	}
	if ((name === "real" || name === "imag") && vals.length === 1) {
		if (!untyped) return null;
		const c =
			vals[0].k === "COMPLEX" ? vals[0].v : { re: Number(vals[0].v), im: 0 };
		return floatConstOf(name === "real" ? c.re : c.im);
	}
	return undefined;
}

const NEGATIVE_SHIFT_ERROR = "invalid shift count: negative shift count";

/** @type {ThisType<import('./index.js').TypeChecker>} */
export const constantCheckMethods = {
	// The value of a constant expression, or null when `expr` is not one (or
	// is an overflowing or erroneous one).
	_constValue(expr, scope = null) {
		const raw = this._constRaw(expr, scope ?? this.globals);
		return raw && !raw.overflow && !raw.error ? raw : null;
	},

	// What makes `expr` a constant that cannot be an array length, index or
	// size (`untyped bool constant`, `untyped nil`), or null when it is an
	// integer constant or not a constant at all.
	_nonIntegerConst(expr, scope = null) {
		let e = expr;
		while (e?.kind === "ParenExpr") e = e.expr;
		if (e?.kind === "BasicLit" && e.litKind === "NIL") return "untyped nil";
		if (isUnshadowedNil(e, scope ?? this.globals)) return "untyped nil";
		let v = null;
		try {
			v = this._constValue(expr, scope);
		} catch {
			// not a constant the evaluator understands
		}
		return v ? nonIntegerConstKind(v) : null;
	},

	// Integer value of an integer (or untyped integral float) constant as a
	// Number, or null.
	_constIntValue(expr, scope = null) {
		const v = this._constValue(expr, scope);
		if (!v || ((v.k === "FLOAT" || v.k === "COMPLEX") && v.t)) return null;
		const i = constIntValue(v);
		return i === null ? null : Number(i);
	},

	// A named untyped complex constant has no folded value (`_const`): its
	// initializer goes on the identifier as `_complexInit`, so the backends
	// can fold it where it takes type complex64.
	// A named `complex64` constant is tagged `_c64Const` as well, so a use
	// takes float32 components as in Go.
	_noteComplexConstInit(expr, scope) {
		if (expr.kind !== "Ident") return;
		const t = this.info.typeOf(expr);
		const typed64 = !isUntyped(t) && isComplex64(t);
		if (!typed64 && !(isUntyped(t) && isComplex(t))) return;
		const owner = scope.lookupScope(expr.name);
		if (!owner?.isConst(expr.name)) return;
		const init = owner.lookupConstExpr(expr.name);
		if (!init) return;
		expr._complexInit = init;
		this.info.setComplexInit(expr, init);
		if (typed64) {
			expr._c64Const = true;
			this.info.setC64Const(expr, true);
		}
	},

	// Records the constant `e` (a `switch` case or a map key) in `seen` and
	// returns true when an equal constant of the same type was recorded
	// before. Constants compare by value after conversion to `targetType`, so
	// `1` and `0x1` collide for an `int` and `1` and `1.0` for a `float64`; for
	// an interface target the constant keeps its own (default) type, so `1`
	// and `1.0` differ. Expressions that are not constants never collide.
	_isDuplicateConst(seen, e, targetType, includeBool) {
		const v = this.info.constOf(e);
		if (!v || (v.k === "BOOL" && !includeBool)) return false;
		const type = this._constIdentityType(e, targetType);
		// Go does not compare complex constants.
		if (!type || isComplex(this._deepUnderlying(type) ?? type)) return false;
		const whole = constIntValue(v);
		const key = whole !== null ? `i${whole}` : this._constKey(v, type);
		let bucket = seen.find((b) => identical(b.type, type));
		if (!bucket) {
			bucket = { type, keys: new Set() };
			seen.push(bucket);
		}
		if (bucket.keys.has(key)) return true;
		bucket.keys.add(key);
		return false;
	},

	// Key of a non-integral constant after conversion to `type`: a float32
	// constant is rounded to float32 precision first.
	_constKey(v, type) {
		const u = this._deepUnderlying(type) ?? type;
		if (v.k !== "FLOAT" || u?.name !== "float32") return `${v.k}${String(v.v)}`;
		const r = Math.fround(v.v);
		return Number.isInteger(r) ? `i${BigInt(r)}` : `FLOAT${r}`;
	},

	_constIdentityType(e, targetType) {
		const target = targetType ? this.resolveType(targetType) : null;
		if (target?._tainted || target?.kind === "typeParam") return null;
		if (
			target &&
			!isAny(target) &&
			this._deepUnderlying(target)?.kind !== "interface"
		)
			return target;
		const t = this.info.typeOf(e);
		const own = t ? this.resolveType(t) : null;
		if (!own || own._tainted) return null;
		return isUntyped(own) ? defaultType(own) : own;
	},

	// Raw evaluation result, memoized on checked nodes: a value, a value with
	// `overflow`, `{ error }`, or null.
	_constRaw(expr, scope) {
		if (!expr || typeof expr !== "object" || !CONST_KINDS.has(expr.kind))
			return null;
		if (expr._constRaw !== undefined) return expr._constRaw;
		if (expr._constBusy) return null; // cyclic constant
		expr._constBusy = true;
		let raw;
		try {
			raw = this._evalConst(expr, scope);
		} catch (err) {
			raw = { error: err.message };
		} finally {
			expr._constBusy = false;
		}
		// Conversions are only resolved once the node has been checked.
		if (this.info.typeOf(expr) !== undefined) expr._constRaw = raw;
		return raw;
	},

	// Called by checkExpr after typing `expr`: attaches `_const` and reports
	// overflow / division by zero once per node.
	_noteConst(expr, scope) {
		if (!CONST_KINDS.has(expr.kind)) return;
		this._noteComplexConstInit(expr, scope ?? this.globals);
		const raw = this._constRaw(expr, scope);
		const val = raw && !raw.overflow && !raw.error ? raw : null;
		// A complex value stays off `_const`, which the backends emit as a real
		// number: `_realizeComplexConst` copies an untyped one's real part
		// there once the constant converts to a real type.  A typed one
		// (`complex128(1)`) never becomes real, so it is only described.
		const complex = val?.k === "COMPLEX";
		const constVal = complex ? null : val;
		const cconstVal = complex && !val.t ? val : null;
		expr._const = constVal;
		expr._cconst = cconstVal;
		this.info.setConst(expr, constVal);
		this.info.setCconst(expr, cconstVal);
		const typedComplex =
			complex && val.t
				? val
				: val
					? null
					: this._typedComplexConst(expr, scope);
		expr._typedComplexConst = typedComplex;
		this.info.setTypedComplexConst(expr, typedComplex);
		if (!raw || expr._constReported) return;
		if (raw.error) {
			expr._constReported = true;
			// checkShiftCount already reports a negative count at its operand.
			if (raw.error === NEGATIVE_SHIFT_ERROR) return;
			this.err(raw.error, expr);
		} else if (raw.overflow) {
			expr._constReported = true;
			this.err(`constant ${raw.v} overflows ${raw.typeName ?? raw.t}`, expr);
		}
	},

	// The value of a typed complex constant's name (`const c complex128 = 1 +
	// 2i`), which is not folded and stays off `_const`; diagnostics read it to
	// print `c (constant (1 + 2i) of type complex128)`. Null for any other node.
	_typedComplexConst(expr, scope) {
		if (expr.kind !== "Ident") return null;
		const owner = (scope ?? this.globals).lookupScope(expr.name);
		if (!owner?.isConst(expr.name)) return null;
		const declared = owner.get(expr.name);
		const u = declared && this.resolveType(this._deepUnderlying(declared));
		if (u?.kind !== "basic" || !/^complex/.test(u.name)) return null;
		const init = owner.lookupConstExpr(expr.name);
		const v = init ? this._constValue(init, owner) : null;
		if (!v || (v.k !== "COMPLEX" && v.k !== "INT" && v.k !== "FLOAT"))
			return null;
		const c = v.k === "COMPLEX" ? v.v : { re: Number(v.v), im: 0 };
		return { k: "COMPLEX", v: c, t: u.name };
	},

	_evalConst(expr, scope) {
		switch (expr.kind) {
			case "BasicLit":
				return constFromLit(expr);
			case "ImagLit":
				return complexConst(0, Number(String(expr.value).replaceAll("_", "")));
			case "ParenExpr":
				return this._constValue(expr.expr, scope);
			case "UnaryExpr": {
				const x = this._constValue(expr.operand, scope);
				return x ? foldUnary(expr.op, x) : null;
			}
			case "BinaryExpr": {
				const a = this._constValue(expr.left, scope);
				const b = a ? this._constValue(expr.right, scope) : null;
				return a && b ? foldBinary(expr.op, a, b) : null;
			}
			case "Ident":
				return this._evalConstIdent(expr, scope);
			case "SelectorExpr":
				return this._evalConstSelector(expr, scope);
			case "TypeConversion": {
				const v = this._constValue(expr.expr, scope);
				const target = v ? this.resolveTypeNode(expr.targetType, scope) : null;
				return target ? this._convertConstTo(v, target) : null;
			}
			default:
				return this._evalConstCall(expr, scope);
		}
	},

	_evalConstIdent(expr, scope) {
		const owner = scope.lookupScope(expr.name);
		// A constant declared after the type that uses it (`type B [k]int`) has
		// no symbol yet, but its initializer is registered.
		if (!owner) {
			const early = scope.lookupConstExpr(expr.name);
			return early ? this._constValue(early, scope) : universeBool(expr.name);
		}
		if (!owner.isConst(expr.name)) return null;
		const init = owner.lookupConstExpr(expr.name);
		const v = init
			? this._constValue(init, owner)
			: (this._importedConsts?.get(expr.name) ?? null);
		if (!v) return null;
		const declared = owner.get(expr.name);
		if (!declared || declared.kind === "untyped" || declared.kind === "any")
			return v;
		const typed = this._convertConstTo(v, declared);
		return typed?.overflow ? null : typed;
	},

	// `pkg.K` of an imported GoFront package.
	_evalConstSelector(expr, scope) {
		if (expr.expr?.kind !== "Ident") return null;
		const ns = scope.lookup(expr.expr.name);
		if (ns?.kind !== "namespace") return null;
		return ns._gofront ? (ns._consts?.get(expr.field) ?? null) : null;
	},

	// Conversions, `len` of a constant string, and `min`/`max` of constants.
	_evalConstCall(expr, scope) {
		const target = this._constConversionTarget(expr, scope);
		if (target) {
			const v = this._constValue(expr.args[0], scope);
			return v ? this._convertConstTo(v, target) : null;
		}
		const fn = expr.func;
		// Only asks what the name is: folding is not a use of an import or a
		// local that merely shares it.
		if (fn?.kind !== "Ident" || scope.lookupObject(fn.name)?.kind !== "builtin")
			return null;
		const arrayLen = this._constArrayLen(fn.name, expr.args, scope);
		if (arrayLen !== null) return intConst(BigInt(arrayLen));
		const vals = (expr.args ?? []).map((a) => this._constValue(a, scope));
		if (vals.length === 0 || vals.some((v) => !v)) return null;
		const complexVal = foldComplexBuiltin(fn.name, vals);
		if (complexVal !== undefined) return complexVal;
		if (fn.name === "min" || fn.name === "max")
			return foldMinMax(fn.name === "min", vals);
		// GoFront strings use UTF-16 code units on both backends.
		const isLen = fn.name === "len" && vals[0].k === "STRING";
		return isLen ? intConst(BigInt(vals[0].v.length)) : null;
	},

	// A package variable that is not typed yet: declared later than the
	// constant or array length that names it (an untyped package variable is
	// `any` until its initializer is typed).
	_isUntypedPackageVar(name, scope) {
		if (!this._pkgVarSpecs?.has(name)) return false;
		// Not defined at all while types are resolved (`[len(later)]T`).
		const owner = scope.lookupScope(name);
		if (!owner) return true;
		return owner === this.globals && isAny(this.globals.lookup(name));
	},

	// Whether `node` names a package variable that is not typed yet.
	_mentionsUntypedPackageVar(node, scope) {
		if (!node || typeof node !== "object") return false;
		if (Array.isArray(node))
			return node.some((n) => this._mentionsUntypedPackageVar(n, scope));
		if (node.kind === "Ident")
			return this._isUntypedPackageVar(node.name, scope);
		return Object.keys(node).some(
			(key) =>
				key.charCodeAt(0) !== 95 &&
				this._mentionsUntypedPackageVar(node[key], scope),
		);
	},

	// The type of a package variable that is not typed yet: its declared type,
	// or the type of its initializer when `_earlyExprType` knows it.
	_earlyPackageVarType(ident, scope) {
		if (!this._isUntypedPackageVar(ident.name, scope)) return null;
		const entry = this._pkgVarSpecs.get(ident.name);
		if (entry.busy) return null;
		const { spec, index } = entry;
		entry.busy = true;
		try {
			if (spec.type) return this.resolveTypeNode(spec.type, this.globals);
			return this._earlyExprType(spec.value?.[index], this.globals);
		} finally {
			entry.busy = false;
		}
	},

	// The type of `expr` before package variables declared later are typed,
	// for the forms whose type follows from their operands' alone: names,
	// composite literals, conversions, `new(T)`, calls of declared functions,
	// func literals, `&x`, `*x`, `x[i]` and `x.f`.  Null for anything
	// else.
	_earlyExprType(expr, scope) {
		let e = expr;
		while (e?.kind === "ParenExpr") e = e.expr;
		switch (e?.kind) {
			case "Ident": {
				const known = scope.lookup(e.name);
				return known && !isAny(known)
					? known
					: this._earlyPackageVarType(e, scope);
			}
			case "CompositeLit": {
				if (!e.typeExpr) return null;
				const t = this.resolveTypeNode(e.typeExpr, scope);
				// `[...]T{...}`: the length is the literal's highest index + 1.
				return t?.kind === "array" && t.size === null && e.elems
					? { ...t, size: compositeLitMaxIndex(e.elems) + 1 }
					: t;
			}
			case "TypeConversion":
				return this.resolveTypeNode(e.targetType, scope);
			case "FuncLit":
				return this._resolveFuncTypeNode(e, scope);
			case "UnaryExpr":
				return this._earlyUnaryType(e, scope);
			case "IndexExpr":
				return this._earlyIndexType(e, scope);
			case "SelectorExpr": {
				// A struct's field map holds its promoted fields too.
				const base = this._earlyPointee(this._earlyExprType(e.expr, scope));
				if (base?.kind !== "struct" || isAmbiguousFieldSelector(base, e.field))
					return null;
				return base.fields?.get(e.field) ?? null;
			}
			case "CallExpr":
				return this._earlyCallType(e, scope);
			default:
				return null;
		}
	},

	// The underlying type of `t`, or of what it points to when it is a pointer.
	_earlyPointee(t) {
		let u = t ? this._deepUnderlying(this.resolveType(t)) : null;
		if (u?.kind === "pointer")
			u = this._deepUnderlying(this.resolveType(u.base));
		return u ?? null;
	},

	// `&x` and `*x` for `_earlyExprType`.
	_earlyUnaryType(e, scope) {
		if (e.op !== "&" && e.op !== "*") return null;
		const t = this._earlyExprType(e.operand, scope);
		if (!t) return null;
		if (e.op === "&") return { kind: "pointer", base: t };
		const u = this._deepUnderlying(this.resolveType(t));
		return u?.kind === "pointer" ? this.resolveType(u.base) : null;
	},

	// `x[i]` of an array, a pointer to one, or a slice for `_earlyExprType`.
	_earlyIndexType(e, scope) {
		const u = this._earlyPointee(this._earlyExprType(e.expr, scope));
		return u?.kind === "array" || u?.kind === "slice" ? u.elem : null;
	},

	// The type of `new(T)` or of a call of a declared package function with
	// one result, or null.
	_earlyCallType(call, scope) {
		if (call.func?.kind !== "Ident") return null;
		const name = call.func.name;
		const owner = scope.lookupScope(name);
		if (name === "new" && (!owner || owner === this.universe)) {
			const arg = call.args?.length === 1 ? call.args[0] : null;
			const t =
				arg?.kind === "TypeExpr" ? this.resolveTypeNode(arg.type, scope) : null;
			return t ? { kind: "pointer", base: t } : null;
		}
		const fn = this.globals.lookup(name);
		if (owner !== this.globals || fn?.kind !== "func" || owner.isConst(name))
			return null;
		return fn.returns?.length === 1 && fn.returns[0] !== VOID
			? fn.returns[0]
			: null;
	},

	// `len(a)` and `cap(a)` of an array (or pointer to an array) are constants
	// unless `a` contains a function call or channel receive; `a` itself is not
	// evaluated.  Returns the length, or null.
	_constArrayLen(name, args, scope) {
		if ((name !== "len" && name !== "cap") || args?.length !== 1) return null;
		const arg = args[0];
		// `a` may name a package variable that is declared later.
		let t = this._mentionsUntypedPackageVar(arg, scope)
			? this._earlyExprType(arg, scope)
			: null;
		if (!t) {
			if (this.info.typeOf(arg) === undefined) this.checkExpr(arg, scope);
			t = this.info.typeOf(arg);
		}
		if (hasCallOrReceive(arg, this.info)) return null;
		t = this._earlyPointee(t);
		return t?.kind === "array" && Number.isInteger(t.size) ? t.size : null;
	},

	// Target type of a conversion call (`MyInt(x)`, `int32(x)`), or null.
	_constConversionTarget(expr, scope) {
		if (expr.args?.length !== 1) return null;
		if (this.info.isTypeConversion(expr))
			return this.info.conversionTargetTypeOf(expr) ?? null;
		const fn = expr.func;
		if (fn?.kind !== "Ident") return null;
		// A type declared in scope (`MyInt(3)`) is named before checkExpr has
		// marked the call as a conversion, e.g. in an array length.
		if (scope.bindsType(fn.name))
			return scope.lookupScope(fn.name).get(fn.name) ?? null;
		if (!BASIC_CONVERSIONS.has(fn.name)) return null;
		const owner = scope.lookupScope(fn.name);
		return !owner || owner === this.universe
			? { kind: "basic", name: fn.name }
			: null;
	},

	// Converts a constant to Go type `t` (basic or named over a basic type).
	_convertConstTo(v, t) {
		const u = this.resolveType(this._deepUnderlying(t));
		if (u?.kind !== "basic") return null;
		const r = convertConst(v, u.name);
		return r?.overflow ? { ...r, typeName: typeStr(t) } : r;
	},

	// `var x int8 = 200`: an untyped integer constant must fit the target.  An
	// interface target takes the constant's default type (`var v any = 1 << 64`).
	// A null `ctx` reports an operand converted to the other operand's type.
	_checkConstOverflow(target, source, node, ctx) {
		if (
			source?.kind !== "untyped" ||
			!(this.info.constOf(node) || this.info.cconstOf(node))
		)
			return false;
		const base = this.resolveType(this._deepUnderlying(target));
		if (base?.kind === "interface" || isAny(base)) target = defaultType(source);
		if (this.info.cconstOf(node) && this._complexConstUnfit(target, node, ctx))
			return true;
		if (this._floatConstUnfit(target, source, node, ctx)) return true;
		if (!this.info.constOf(node)) return false;
		const i = constIntValue(this.info.constOf(node));
		const range = this._intRange(target);
		if (i === null && range)
			return this._reportTruncatedConst(target, node, ctx);
		if (!range) {
			this._markFloatTarget(target, node);
			return false;
		}
		if (i >= range[0] && i <= range[1]) {
			node._intConst = true; // the JS backend's precision warning reads this
			this.info.setIntConst(node, true);
			return false;
		}
		this._reportIntOverflow(target, node, ctx, i);
		return true;
	},

	// Whether the untyped constant value `v` is representable in the basic
	// numeric type `u`: in range for an integer, finite after rounding for a
	// float, finite components for a complex.
	_constFitsType(v, u) {
		if (v.k === "STRING" || v.k === "BOOL") return true;
		const range = INT_RANGES[u.name];
		if (range) {
			const i = constIntValue(v);
			return i !== null && i >= range[0] && i <= range[1];
		}
		const c = v.k === "COMPLEX" ? v.v : { re: Number(v.v), im: 0 };
		if (!isComplex(u) && c.im !== 0) return false;
		const f32 = u.name === "float32" || u.name === "complex64";
		const fit = (x) => Number.isFinite(f32 ? Math.fround(x) : x);
		return fit(c.re) && fit(c.im);
	},

	// A float or complex target the untyped constant `node` does not fit
	// (`var f float32 = 1e40`): reported, true.
	_floatConstUnfit(target, source, node, ctx) {
		const u = this.resolveType(this._deepUnderlying(target));
		if (u?.kind !== "basic" || !/^(float|complex)/.test(u.name)) return false;
		const v = this.info.cconstOf(node) ?? this.info.constOf(node);
		if (!v || this._constFitsType(v, u)) return false;
		const shown = this._untypedConstText(source, node);
		this.err(
			ctx
				? `cannot use ${shown} as ${typeStr(target)} value in ${ctx} (overflows)`
				: `${shown} overflows ${typeStr(target)}`,
			node,
		);
		return true;
	},

	// A float or complex target holds the constant as a Number: Go rounds the
	// same way, so the JS backend has nothing to warn about.
	_markFloatTarget(target, node) {
		if (!node.kind) return;
		const u = this.resolveType(this._deepUnderlying(target));
		if (u?.kind === "basic" && /^(float|complex)/.test(u.name)) {
			node._floatConst = true;
			this.info.setFloatConst(node, true);
		}
	},

	// The integer constant `i` of `node` does not fit the integer type `target`.
	_reportIntOverflow(target, node, ctx, i) {
		const isInt = this.info.constOf(node).k === "INT";
		const text = isInt ? String(i) : String(this.info.constOf(node).v);
		const what = `untyped ${isInt ? "int" : "float"} constant`;
		const shown =
			node.kind === "BasicLit"
				? `${node.raw ?? node.value} (${what})`
				: `${exprText(node)} (${what} ${text})`;
		this.err(
			ctx
				? `cannot use ${shown} as ${typeStr(target)} value in ${ctx} (overflows)`
				: `${shown} overflows ${typeStr(target)}`,
			node,
		);
	},

	// Rewrites the untyped complex constant `node` into the literal of its
	// real part `re` (an untyped float constant), so every backend path that
	// reads the node (names, operators, calls) sees a real number.
	_realizeComplexNode(node, re) {
		const lit = constToLit(re);
		node.kind = "BasicLit";
		node.litKind = lit.litKind;
		node.value = lit.value;
		// The realized literal is synthesized: the old node's source text no
		// longer describes it, so diagnostics fall back to its value.
		node.raw = undefined;
		this.info.setType(node, UNTYPED_FLOAT);
		node._const = re;
		node._cconst = null;
		this.info.setConst(node, re);
		this.info.setCconst(node, null);
		node._complexInit = undefined;
		this.info.setComplexInit(node, null);
		node._c64Const = undefined;
		this.info.setC64Const(node, false);
	},

	// An untyped complex constant meets a real numeric type: it must have no
	// imaginary part (and no fraction for an integer type), else it is
	// reported (`overflows` for a float, `truncated` for an integer). When it
	// fits, its real part becomes the node's `_const`, which the backends emit.
	// `conv` selects the conversion message. Returns true after reporting.
	_complexConstUnfit(target, node, ctx, conv = false) {
		const u = this.resolveType(this._deepUnderlying(target));
		if (u?.kind !== "basic" || !isNumeric(u) || isComplex(u)) return false;
		const c = this.info.cconstOf(node);
		const re = realOfConst(c);
		const integer = this._intRange(target) !== null;
		if (re && !(integer && constIntValue(c) === null)) {
			this._realizeComplexNode(node, re);
			return false;
		}
		const shown = this._untypedConstText(UNTYPED_COMPLEX, node);
		const to = typeStr(target);
		const how = integer ? "truncated" : "overflows";
		const msg = conv
			? `cannot convert ${shown} to type ${to}`
			: ctx
				? `cannot use ${shown} as ${to} value in ${ctx} (${how})`
				: `${shown} ${integer ? "truncated to" : "overflows"} ${to}`;
		this.err(msg, node);
		return true;
	},

	// `var i int = 1.5`: an untyped float constant with a fractional part
	// cannot become an integer.
	_reportTruncatedConst(target, node, ctx) {
		const c = this.info.constOf(node);
		if (c.k !== "FLOAT" || c.t) return false;
		const text = constValueText(c);
		const shown =
			node.kind === "BasicLit"
				? `${node.raw ?? node.value} (untyped float constant)`
				: `${text} (untyped float constant ${text})`;
		this.err(
			ctx
				? `cannot use ${shown} as ${typeStr(target)} value in ${ctx} (truncated)`
				: `${shown} truncated to ${typeStr(target)}`,
			node,
		);
		return true;
	},

	// `float32(1e40)`: an untyped constant must fit the float or complex type
	// it converts to (a complex constant meeting a real type is
	// `_complexConstUnfit`'s).
	_checkConstConversion(srcType, targetType, node) {
		if (
			srcType?.kind !== "untyped" ||
			!(this.info.constOf(node) || this.info.cconstOf(node))
		)
			return;
		if (this._isInterfaceType(targetType)) {
			this._checkConstDefault(srcType, node, "conversion");
			return;
		}
		const u = this.resolveType(this._deepUnderlying(targetType));
		if (u?.kind !== "basic" || !/^(float|complex)/.test(u.name)) return;
		if (this.info.cconstOf(node) && !isComplex(u)) return;
		if (
			this._constFitsType(
				this.info.cconstOf(node) ?? this.info.constOf(node),
				u,
			)
		)
			return;
		this.err(
			`cannot convert ${this._untypedConstText(srcType, node)} to type ${typeStr(targetType)}`,
			node,
		);
	},

	// `x := 1 << 63`, `println(1 << 64)`: the constant takes its default type.
	_checkConstDefault(source, node, ctx) {
		// `x := 1.0 << s` gives the shifted operand a non-integer default type.
		if (source?.kind === "untyped")
			this._checkShiftContext(defaultType(source), node);
		return this._checkConstOverflow(defaultType(source), source, node, ctx);
	},

	// print/println arguments take their default type, and Go rejects a struct
	// or array operand at the operand itself.
	_checkPrintArgs(name, expr, argTypes) {
		for (let i = 0; i < expr.args.length; i++) {
			if (
				this._rejectUntypedNil(
					argTypes[i],
					expr.args[i],
					`argument to built-in ${name}`,
				)
			)
				continue;
			this._checkConstDefault(
				argTypes[i],
				expr.args[i],
				`argument to built-in ${name}`,
			);
			const form = printOperandForm(argTypes[i], this);
			if (form === "illegal") {
				this.err(
					`argument to built-in ${name}: cannot print value of type ${typeStr(argTypes[i])}; print its fields or use fmt.Println`,
					expr.args[i],
				);
			}
		}
		return VOID;
	},

	// `x + 300` with `x int8`: the untyped operand is converted to the other
	// operand's type.
	_checkConstOperands(op, lt, rt, expr) {
		if (op === "<<" || op === ">>" || op === "&&" || op === "||") return;
		// An interface operand holds the constant's default type, but only an
		// equality is defined on it (`any + 1 << 64` is the operator's error).
		const eq = op === "==" || op === "!=";
		const fits = (t) => eq || !this._isInterfaceType(t);
		if (rt?.kind === "untyped" && lt?.kind !== "untyped" && fits(lt))
			this._checkConstOverflow(lt, rt, expr.right, null);
		else if (lt?.kind === "untyped" && rt?.kind !== "untyped" && fits(rt))
			this._checkConstOverflow(rt, lt, expr.left, null);
	},

	_intRange(t) {
		const u = this.resolveType(this._deepUnderlying(t));
		return u?.kind === "basic" ? (INT_RANGES[u.name] ?? null) : null;
	},
};
