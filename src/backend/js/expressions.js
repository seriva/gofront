import { createHash } from "node:crypto";
import { decodeRawBytes } from "../../lexer/lexer.js";
import {
	closureMutates,
	comparesToNil,
	computeAnonStructStubs,
	declaresVar,
	elementTypeKey,
	fnMutates,
	nodeMutatesVar,
	rootIdentName,
	someChild,
} from "../../lower/index.js";
import { ownFlagName } from "../../lower/ownership.js";
import { forEachChild, hasCallOrReceive } from "../../lower/walk.js";
import { constIntValue } from "../../typechecker/const-fold.js";
import { printOperandForm } from "../../typechecker/print-operand.js";
import {
	anyKind,
	BROWSER_GLOBALS,
	compositeLitIndices,
	ERROR,
	embeddedFieldName,
	is64BitInt,
	is64BitUnsigned,
	isAny,
	isComplex,
	isComplex64,
	isTypedArraySlice,
	liveStructFields,
	ownStructFields,
	promotedMethods,
	mentionsTypeParam as sharedMentionsTypeParam,
	typedArrayConstructorForElem,
	typeStr,
} from "../../typechecker/types.js";
import { ARRAY_ALLOC_PANIC, MAX_ALLOC_LEN } from "../shared/alloc-limit.js";
import { derefOf } from "../shared/deref-operand.js";
import { elidedAddressOf } from "../shared/elided-address.js";
import { goTypeName } from "../shared/fmt-types.js";
import { namedBase, namedUnderlying } from "../shared/named-underlying.js";
import { jsBindingName, jsClassName, jsMemberName } from "./names.js";
import { jsNativeCall, NATIVE_HELPERS } from "./natives.js";

// True when evaluating `node` reads through the receiver `name` (`r.f`,
// `r[i]`, `*r`), which panics on a nil receiver anyway. Calling a method of
// `safe` on it is not a read: that method accepts a nil receiver. A func
// literal's body is not evaluated where it appears, so it is not searched.
function derefsReceiver(node, name, safe) {
	if (Array.isArray(node))
		return node.some((n) => derefsReceiver(n, name, safe));
	if (!node || typeof node !== "object" || node.kind === "FuncLit")
		return false;
	const isRecv = (e) => e?.kind === "Ident" && e.name === name;
	if (node.kind === "SelectorExpr" && isRecv(node.expr))
		return !safe.has(node.field);
	if (
		(node.kind === "IndexExpr" || node.kind === "SliceExpr") &&
		isRecv(node.expr)
	)
		return true;
	if (node.kind === "UnaryExpr" && node.op === "*" && isRecv(node.operand))
		return true;
	return someChild(node, (c) => derefsReceiver(c, name, safe));
}

// True when `stmts` (a method body) reads through the receiver `name` before
// anything could skip the read: only the statements that always run first
// count, up to the first branch, loop, return or rebinding of `name`. A
// method that does so panics on a nil receiver either way.
export function derefsReceiverFirst(stmts, name, safe, info = null) {
	return receiverPrefix(stmts, name, safe, info) === "deref";
}

// What one statement of a method body's unconditional prefix does with the
// receiver: "deref" reads through it, "stop" may skip the rest (a branch,
// loop, return, panic or rebinding of the name), "next" runs on.
const binds = (lhs, name) =>
	lhs.some((e) => e?.kind === "Ident" && e.name === name);
const branches = (reads, ...parts) => (parts.some(reads) ? "deref" : "stop");
const RECEIVER_STEP = {
	Block: (s, _reads, name, safe, info) =>
		receiverPrefix(s.stmts, name, safe, info),
	IfStmt: (s, reads) => branches(reads, s.init, s.cond),
	ForStmt: (s, reads) => branches(reads, s.init, s.cond),
	SwitchStmt: (s, reads) => branches(reads, s.init, s.tag),
	TypeSwitchStmt: (s, reads) => branches(reads, s.init, s.expr),
	ReturnStmt: (s, reads) => branches(reads, s.values),
	ExprStmt: (s, reads, _name, _safe, info) => {
		if (reads(s.expr)) return "deref";
		const panics =
			s.expr?.kind === "CallExpr" && info?.builtinNameOf(s.expr) === "panic";
		return panics ? "stop" : "next";
	},
	DefineStmt: (s, reads, name) => {
		if (reads(s.rhs) || reads(s.lhs.filter((e) => e?.kind !== "Ident")))
			return "deref";
		return binds(s.lhs, name) ? "stop" : "next";
	},
	IncDecStmt: (s, reads) => (reads(s.expr) ? "deref" : "next"),
	VarDecl: (s, reads, name) => {
		if (s.decls.some((d) => reads(d.value))) return "deref";
		const named = (d) => d.names.some((n) => (n?.name ?? n) === name);
		return s.decls.some(named) ? "stop" : "next";
	},
};
RECEIVER_STEP.AssignStmt = RECEIVER_STEP.DefineStmt;

// "deref" when the unconditional prefix of `stmts` reads through the
// receiver, "stop" when something may skip the rest, else "next".
function receiverPrefix(stmts, name, safe, info = null) {
	const reads = (n) => derefsReceiver(n, name, safe);
	for (const s of stmts ?? []) {
		const step = RECEIVER_STEP[s?.kind];
		const r = step ? step(s, reads, name, safe, info) : "stop";
		if (r !== "next") return r;
	}
	return "next";
}

/** @typedef {import('./index.js').CodeGen} CodeGen */

// True for a map, slice, array, func, unnamed struct or defined slice, array
// or map type that mentions a type parameter: one that generic code boxes into
// an interface is tagged by its instantiated type.
export function isGenericComposite(t) {
	return (
		(t?.kind === "map" ||
			t?.kind === "slice" ||
			t?.kind === "array" ||
			t?.kind === "func" ||
			(t?.kind === "struct" && !t.name) ||
			(t?.kind === "named" && COMPOSITE_KINDS.has(t.underlying?.kind)) ||
			(t?.kind === "pointer" && t.base?.kind !== "typeParam")) &&
		mentionsTypeParam(t)
	);
}

const COMPOSITE_KINDS = new Set(["slice", "array", "map"]);

// True when type `t` mentions a type parameter anywhere.
export const mentionsTypeParam = (t) =>
	sharedMentionsTypeParam(t, { skipNamedComposite: true });

// How an instance of a generic struct is identified at run time: the type
// arguments' printed form, kept after the zero-value factories in the
// instance's `__tz` array.  Null when an argument is a type parameter (the
// instantiation is not known inside erased generic code).
function instanceId(typeArgs, nameOf = typeStr) {
	if (!typeArgs?.length || typeArgs.some((t) => mentionsTypeParam(t)))
		return null;
	return typeArgs.map(nameOf).join(",");
}

// Array literals longer than this that leave most slots zero are emitted as
// the zero array plus assignments (_genSparseArrayLit).
const SPARSE_ARRAY_MIN = 32;

const STRICT_NUMERIC_TYPES = new Set([
	"float32",
	"int8",
	"int16",
	"int32",
	"rune",
	"uint8",
	"byte",
	"uint16",
	"uint32",
]);

// The strict types whose shift template checks the count against the width.
const NARROW_SHIFT_NAMES = new Set(
	[...STRICT_NUMERIC_TYPES].filter((n) => n !== "float32"),
);

// Unsigned types narrower than 64 bits: `-x` and `^x` wrap back into range.
const SMALL_UNSIGNED_WRAP = {
	uint8: "& 0xFF",
	byte: "& 0xFF",
	uint16: "& 0xFFFF",
	uint32: ">>> 0",
};

// Signed types narrower than 64 bits: `-x` wraps back into range.
const SIGNED_NEG_WRAP = {
	int8: "<< 24 >> 24",
	int16: "<< 16 >> 16",
	int32: "| 0",
	rune: "| 0",
};

// Number-backed wide integer types whose shifts and bitwise ops follow 64-bit semantics.
const WIDE_NUMBER_NAMES = new Set(["int", "uint", "uintptr"]);
const WIDE_BIT_OPS = new Set(["<<", ">>", "&", "|", "^", "&^"]);

const STRICT_OPS = new Set([
	"+",
	"-",
	"*",
	"/",
	"%",
	"&",
	"|",
	"^",
	"&^",
	"<<",
	">>",
]);

// gofront/simd receiver methods -> runtime helper; the receiver is passed first.
const SIMD_VECTOR_HELPERS = {
	Add: "__simd_add",
	Sub: "__simd_sub",
	Mul: "__simd_mul",
	Div: "__simd_div",
	Min: "__simd_min",
	Max: "__simd_max",
	MulAdd: "__simd_muladd",
	Neg: "__simd_neg",
	Abs: "__simd_abs",
	Sqrt: "__simd_sqrt",
	Floor: "__simd_floor",
	Ceil: "__simd_ceil",
	Trunc: "__simd_trunc",
	RoundToEven: "__simd_nearest",
	Dot3: "__simd_dot3",
	Dot4: "__simd_dot4",
	Sum: "__simd_sum",
	WithLane: "__simd_with_lane",
	Swizzle: "__simd_swizzle",
	Equal: "__simd_eq",
	NotEqual: "__simd_ne",
	Less: "__simd_lt",
	LessEqual: "__simd_le",
	Greater: "__simd_gt",
	GreaterEqual: "__simd_ge",
};

const SIMD_MASK_HELPERS = {
	And: "__simd_mask_and",
	Or: "__simd_mask_or",
	Xor: "__simd_mask_xor",
	AndNot: "__simd_mask_andnot",
	Not: "__simd_mask_not",
	Any: "__simd_mask_any",
	All: "__simd_mask_all",
	Bits: "__simd_mask_bits",
};

// Splits a generated JS lvalue at its outermost trailing access:
// `a.b[i]` → { obj: "a.b", key: "i" }, `a.b.c` → { obj: "a.b", prop: "c" }.
function splitLastAccess(js) {
	if (js.endsWith("]")) {
		let depth = 0;
		let quote = null;
		for (let i = js.length - 1; i >= 0; i--) {
			const ch = js[i];
			if (quote) {
				if (ch === quote && js[i - 1] !== "\\") quote = null;
				continue;
			}
			if (ch === '"' || ch === "'" || ch === "`") quote = ch;
			else if (ch === "]" || ch === ")") depth++;
			else if (ch === "[" || ch === "(") {
				depth--;
				if (depth === 0 && ch === "[" && i > 0)
					return { obj: js.slice(0, i), key: js.slice(i + 1, -1) };
			}
		}
		return null;
	}
	const m = /^(.*[^.])\.([A-Za-z_$][\w$]*)$/s.exec(js);
	if (!m) return null;
	// Only split when the dot is at nesting depth 0, e.g. not inside `f(a.b)`.
	let depth = 0;
	for (const ch of m[1]) {
		if (ch === "(" || ch === "[") depth++;
		else if (ch === ")" || ch === "]") depth--;
	}
	return depth === 0 ? { obj: m[1], prop: m[2] } : null;
}

// Namespace constants: pkg.Field → JS literal
const NS_CONSTANTS = {
	time: {
		Nanosecond: "1n",
		Microsecond: "1000n",
		Millisecond: "1000000n",
		Second: "1000000000n",
		Minute: "60000000000n",
		Hour: "3600000000000n",
		RFC3339: '"2006-01-02T15:04:05Z07:00"',
		RFC3339Nano: '"2006-01-02T15:04:05.999999999Z07:00"',
		DateOnly: '"2006-01-02"',
		TimeOnly: '"15:04:05"',
		DateTime: '"2006-01-02 15:04:05"',
		UTC: "null",
		Local: "null",
		January: "1",
		February: "2",
		March: "3",
		April: "4",
		May: "5",
		June: "6",
		July: "7",
		August: "8",
		September: "9",
		October: "10",
		November: "11",
		December: "12",
		Sunday: "0",
		Monday: "1",
		Tuesday: "2",
		Wednesday: "3",
		Thursday: "4",
		Friday: "5",
		Saturday: "6",
	},
};

// JavaScript precedence of the operators emitted for Go binary expressions.
const JS_OP_PREC = {
	"||": 1,
	"&&": 2,
	"|": 3,
	"^": 4,
	"&": 5,
	"==": 6,
	"!=": 6,
	"===": 6,
	"!==": 6,
	"<": 7,
	">": 7,
	"<=": 7,
	">=": 7,
	"<<": 8,
	">>": 8,
	">>>": 8,
	"+": 9,
	"-": 9,
	"*": 10,
	"/": 10,
	"%": 10,
};

function wrapForJsOp(code, childOp, parentOp, isRight) {
	if (!childOp) return code;
	const p = JS_OP_PREC[parentOp];
	const c = JS_OP_PREC[childOp];
	return (isRight ? c <= p : c < p) ? `(${code})` : code;
}

const STRICT_ATOM =
	/^(?:[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/;

function skipQuoted(code, i) {
	const quote = code[i++];
	while (i < code.length && code[i] !== quote) i += code[i] === "\\" ? 2 : 1;
	return i;
}

function wrapStrictOperand(code) {
	if (STRICT_ATOM.test(code)) return code;
	let depth = 0;
	for (let i = 0; i < code.length; i++) {
		const ch = code[i];
		if ("\"'`".includes(ch)) i = skipQuoted(code, i);
		else if ("([{".includes(ch)) depth++;
		else if (")]}".includes(ch)) depth--;
		else if (depth === 0 && !/[\w$.]/.test(ch)) return `(${code})`;
	}
	return code;
}

const WEB_PASCAL_ALIAS_TYPES = new Set([
	"WebGLRenderingContext",
	"WebGL2RenderingContext",
]);

const INT_TYPE_NAMES = new Set([
	"int",
	"uint",
	"int8",
	"int16",
	"int32",
	"int64",
	"uint8",
	"uint16",
	"uint32",
	"uint64",
	"uintptr",
	"byte",
	"rune",
]);

// Zero values with a shared factory in HELPER_GENERICS.
const SHARED_ZERO_FACTORIES = {
	null: "__zn",
	0: "__z0",
	'""': "__zs",
	false: "__zf",
	"0n": "__z64",
};

// Zero-value JS literals for basic Go types.
const ZERO_FOR_BASIC = {
	int: "0",
	uint: "0",
	int8: "0",
	int16: "0",
	int32: "0",
	int64: "0n",
	uint8: "0",
	uint16: "0",
	uint32: "0",
	uint64: "0n",
	uintptr: "0",
	float32: "0",
	float64: "0",
	byte: "0",
	rune: "0",
	complex64: "Object.freeze({ re: 0, im: 0 })",
	complex128: "Object.freeze({ re: 0, im: 0 })",
	string: '""',
	bool: "false",
};

// Set of all numeric type names (for type-assertion codegen).
const TYPEOF_NUMBER_NAMES = new Set([
	...[...INT_TYPE_NAMES].filter((n) => n !== "int64" && n !== "uint64"),
	"float32",
	"float64",
]);

// Builtin function codegen — keyed by builtin name, value is (self, expr) => string.
const BUILTIN_GEN = {
	append: (s, e) => s.genAppend(e),
	len: (s, e) => s._genBuiltinLen(e),
	cap: (s, e) => {
		if (s.info?.constLenOf(s._infoNode(e)) != null) return s._genConstLen(e);
		s.useHelper("slice");
		return `__cap(${s.genExpr(e.args[0])}${s._typeParamArrayLenArg(e.args[0])})`;
	},
	make: (s, e) => s.genMake(e),
	delete: (s, e) => {
		const [m, k] = e.args.map((a) => s.genExpr(a));
		s.useHelper("maprt");
		return `__mdel(${m}, ${k})`;
	},
	copy: (s, e) => {
		const dst = s.genExpr(e.args[0]);
		const src = s._genSliceSource(e.args[1]);
		// Array and struct elements are values: the copied elements must not
		// alias src.
		const t = s._typeOf(e.args[1]);
		const elem = (t?.kind === "named" ? t.underlying : t)?.elem ?? e._elemType;
		const factory =
			elem?.kind === "typeParam" ? s._typeParamZeroFactory(elem.name) : null;
		const clone = s._aggregateBase(elem) ? s._cloneJs(elem, "__e") : "__e";
		if (factory) s.useHelper("vclone");
		const whole = "(__cs.slice ? __cs.slice(0, n) : __cs.subarray(0, n))";
		const items = factory
			? `__vclonea(${factory}, ${whole})`
			: clone === "__e"
				? whole
				: `__cs.slice(0, n).map((__e) => ${clone})`;
		const store = s._copyIntoElements(elem, factory, items);
		return `((__cd, __cs) => { if (!__cd || !__cs) return 0; const n = Math.min(__cd.length, __cs.length); if (__cd.set) { __cd.set(__cs.length === n ? __cs : (__cs.subarray ? __cs.subarray(0, n) : __cs.slice(0, n))); } else { ${store} } return n; })(${dst}, ${src})`;
	},
	new: (s, e) => {
		const arg = e.args[0];
		const base = s._typeOf(e)?.kind === "pointer" ? s._typeOf(e).base : null;
		if (base?.kind === "named" && base.typeArgs?.length) {
			const inst = s._genericStructNew(base.name, base.typeArgs);
			if (inst) return inst;
		}
		// A type parameter is not the package type of the same name: its zero
		// comes from the instance.
		if (base?.kind === "typeParam") return s._newOfTypeParam(base, arg);
		const typeName = arg.name ?? s.getTypeName(arg);
		if (typeName && s.structNames.has(typeName)) {
			return `new ${jsClassName(typeName)}()`;
		}
		const t = s._typeOf(arg) ?? base;
		// `new([4]byte)`: the type argument is wrapped in a TypeExpr node.
		const typeNode = arg.kind === "TypeExpr" ? arg.type : arg;
		if (s._isStructType(t)) {
			const name = t.name ?? (t.kind === "named" ? t.name : null);
			if (name) return `new ${jsClassName(name)}()`;
			return s._markAnonStructPtr(t, s.zeroValueForExpr(typeNode));
		}
		const zero = s.zeroValueForExpr(typeNode);
		return `{ value: ${zero} }`;
	},
	// `print` writes without a trailing newline (Go semantics); the wasm glue
	// buffers the same way, so output parity holds across backends.
	print: (s, e) =>
		`((__s) => (typeof process !== "undefined" && process?.stdout?.write ? process.stdout.write(__s) : console.log(__s)))([${e.args.map((a) => s._printOperand(a)).join(", ")}].map(String).join(""))`,
	println: (s, e) =>
		`console.log(${e.args.map((a) => s._printOperand(a)).join(", ")})`,
	panic: (s, e) => {
		const arg = s.genExpr(e.args[0]);
		s.useHelper("panicRt");
		return `__gopanicv(${arg})`;
	},
	recover: (s) => {
		s.useHelper("panicRt");
		return `__recover(${s._recoverOkInScope ? "__recoverOk" : "false"})`;
	},
	error: (s, e) => {
		// `error(x)` of an error (or nil) is the conversion: x itself.
		if (!s._isStringExprType(s._typeOf(e.args[0]))) return s.genExpr(e.args[0]);
		s.useHelper("error");
		return `__error(${s.genExpr(e.args[0])})`;
	},
	min: (s, e) => genMinMax(s, e, "min", "<"),
	max: (s, e) => genMinMax(s, e, "max", ">"),
	clear: (s, e) => s._genBuiltinClear(e),
	complex: (s, e) =>
		`{ re: ${s.genExpr(e.args[0])}, im: ${s.genExpr(e.args[1])} }`,
	real: (s, e) => `(${s.genExpr(e.args[0])}).re`,
	imag: (s, e) => `(${s.genExpr(e.args[0])}).im`,
};

// Math.min/max coerce strings to NaN, so string operands fold with `<`/`>`.
// A type parameter may be a string or a number: pick the form at run time
// (Math.min/max keeps NaN propagation and -0 for floats).
function genMinMax(s, e, fn, cmp) {
	const is64 = s._is64BitInt(s._typeOf(e));
	const args = e.args.map((a) => {
		const js = s.genExpr(a);
		return is64 && s._typeOf(a)?.kind === "untyped" ? s._const64Js(a, js) : js;
	});
	const fold = (xs) => `${xs}.reduce((a, b) => (b ${cmp} a ? b : a))`;
	if (args.length === 1) return args[0];
	if (s._typeOf(e)?.kind === "typeParam")
		return `((...v) => (typeof v[0] === "string" || typeof v[0] === "bigint" ? ${fold("v")} : Math.${fn}(...v)))(${args.join(", ")})`;
	if (is64 || s._isStringExprType(s._typeOf(e)))
		return fold(`[${args.join(", ")}]`);
	return `Math.${fn}(${args.join(", ")})`;
}

// Expression kinds whose folded constant value (`_const`, attached by the
// checker — see typechecker/const-fold.js) is emitted as a literal.  Literals
// and constant names already emit their value.
const FOLDED_CONST_KINDS = new Set([
	"UnaryExpr",
	"BinaryExpr",
	"ParenExpr",
	"CallExpr",
	"TypeConversion",
]);

const JS_SAFE_INT = 2n ** 53n;

// `-1.0` already emits its exact value; keep it as written.
const isSignedLit = (e) =>
	e.kind === "UnaryExpr" &&
	(e.op === "-" || e.op === "+") &&
	e.operand?.kind === "BasicLit";

// Negative literals are parenthesised so they splice safely into operators.
const signed = (n, text) => (n < 0 || Object.is(n, -0) ? `(${text})` : text);

// JS literal per folded constant kind; null when JS cannot represent it.
const CONST_LITS = {
	STRING: (v) => JSON.stringify(v),
	BOOL: (v) => (v ? "true" : "false"),
	FLOAT: (v) =>
		Number.isFinite(v) ? signed(v, Object.is(v, -0) ? "-0" : String(v)) : null,
	INT: (v) => {
		const n = Number(v);
		return Number.isFinite(n) ? signed(n, BigInt(n).toString()) : null;
	},
};

// Method-name dispatch for genExpr — string values add no static call edges.
const EXPR_GEN_DELEGATE = {
	UnaryExpr: "_genUnaryOrImportedAddr",
	BinaryExpr: "_genBinaryExpr",
	CallExpr: "genCall",
	SelectorExpr: "_genSelectorExpr",
	IndexExpr: "_genIndexExpr",
	SliceExpr: "_genSliceExpr",
	CompositeLit: "genCompositeLit",
	FuncLit: "_genFuncLit",
	TypeConversion: "_genConversionExpr",
	TypeAssertExpr: "_genTypeAssertExpr",
	EmbedData: "_genEmbedData",
};

// Complex constant arithmetic on [re, im] pairs.
const COMPLEX_CONST_OPS = {
	"+": (a, b) => [a[0] + b[0], a[1] + b[1]],
	"-": (a, b) => [a[0] - b[0], a[1] - b[1]],
	"*": (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]],
	"/": (a, b) => {
		const d = b[0] * b[0] + b[1] * b[1];
		if (d === 0) return null;
		return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
	},
};

// The [re, im] value of an untyped complex constant expression built from
// literals and named constants, or null.
function complexConstParts(e, depth = 0, info = null, resolveNode = (n) => n) {
	if (!e || typeof e !== "object" || depth > 32) return null;
	if (e.kind === "ParenExpr")
		return complexConstParts(e.expr, depth + 1, info, resolveNode);
	// A named complex constant has no folded value: fold its initializer.
	const init = info?.complexInitOf(resolveNode(e));
	if (init) return complexConstParts(init, depth + 1, info, resolveNode);
	if (e.kind === "ImagLit") return [0, Number(e.value)];
	const val = info?.constOf(resolveNode(e));
	if (val && (val.k === "FLOAT" || val.k === "INT")) return [Number(val.v), 0];
	if (e.kind === "UnaryExpr")
		return complexConstNeg(e, depth, info, resolveNode);
	const op = e.kind === "BinaryExpr" ? COMPLEX_CONST_OPS[e.op] : null;
	const a = op && complexConstParts(e.left, depth + 1, info, resolveNode);
	const b = a && complexConstParts(e.right, depth + 1, info, resolveNode);
	return b ? op(a, b) : null;
}

function complexConstNeg(e, depth, info, resolveNode) {
	if (e.op !== "-" && e.op !== "+") return null;
	const c = complexConstParts(e.operand, depth + 1, info, resolveNode);
	return c && e.op === "-" ? [0 - c[0], 0 - c[1]] : c;
}

export const expressionGenMethods = {
	genExpr(expr) {
		// A key is encoded around the complex value, not inside it.
		const keying =
			(expr._mapKeyEnc && !this._nodeFlag("mapKeying", expr)) ||
			(expr._ifaceKey && !this._nodeFlag("ifaceKeying", expr));
		if (
			this.info?.isAsComplex(this._infoNode(expr)) &&
			!this._nodeFlag("complexWrapping", expr) &&
			!keying
		) {
			return this._withNodeFlag(
				"complexWrapping",
				expr,
				() => `{ re: ${this.genExpr(expr)}, im: 0 }`,
			);
		}
		if (expr._ifaceKeyDyn && !this._nodeFlag("ifaceKeying", expr)) {
			// A key typed by a type parameter: encode it for the instantiated type.
			const f = this._typeParamZeroFactory(expr._ifaceKeyParam);
			if (f) {
				return this._withNodeFlag("ifaceKeying", expr, () => {
					this.useHelper("ik");
					const box = expr._ifaceKeyDyn === "box" ? ", true" : "";
					return `__ikt(${f}, ${this.genExpr(expr)}${box})`;
				});
			}
		}
		if (expr._ifaceKey && !this._nodeFlag("ifaceKeying", expr)) {
			// A string literal that does not start with the `\x01` encoding
			// prefix is its own property key; any other value goes through `__ik`.
			const plain =
				!this._isNamedBoxKind(expr) &&
				expr.kind === "BasicLit" &&
				expr.litKind === "STRING" &&
				typeof expr.value === "string" &&
				expr.value.charCodeAt(0) !== 1;
			if (!plain) {
				return this._withNodeFlag("ifaceKeying", expr, () => {
					this.useHelper("ik");
					const tag = this._ifaceKeyTag(expr._ifaceKeyType);
					return `__ik(${this.genExpr(expr)}${tag ? `, ${JSON.stringify(tag)}` : ""})`;
				});
			}
		}
		if (expr._mapKeyEnc && !this._nodeFlag("mapKeying", expr)) {
			// Array, anonymous struct and pointer keys: see HELPER_STRUCT_KEY.
			return this._withNodeFlag("mapKeying", expr, () => {
				this.useHelper("structKey");
				if (expr._mapKeyEnc === "pk") return `__pk(${this.genExpr(expr)})`;
				const d = this._useKeyDesc(this._keyDesc(expr._mapKeyType));
				return `__sk(${this.genExpr(expr)}${d ? `, ${d}` : ""})`;
			});
		}
		// An anonymous struct entering an interface gets the methods its embeds
		// promote, on the value the interface holds (a typed nil included).
		if (
			expr._ifaceSrc &&
			!this._nodeFlag("anonmWrapping", expr) &&
			this._anonPromotedStubs(expr._ifaceSrc)
		) {
			return this._withNodeFlag("anonmWrapping", expr, () =>
				this._withAnonMethods(expr._ifaceSrc, this.genExpr(expr)),
			);
		}
		if (
			expr._ifaceSrc?.kind === "pointer" &&
			expr._ifaceSrc.base?.kind === "typeParam" &&
			!this._nodeFlag("pbsWrapping", expr)
		) {
			// `&v` of a type parameter's variable is a box; a struct behind it
			// is its own pointer, and the instantiated type tags `*T` for interfaces.
			return this._withNodeFlag("pbsWrapping", expr, () => {
				this.useHelper("ifaceBox");
				const f = this._typeParamZeroFactory(expr._ifaceSrc.base.name);
				return f
					? `__pbs(${this.genExpr(expr)}, ${f})`
					: `__pbs(${this.genExpr(expr)})`;
			});
		}
		if (
			expr._ifaceSrc?.kind === "typeParam" &&
			!this._nodeFlag("tpBoxing", expr) &&
			!expr._ifaceKeyDyn &&
			this._typeParamZeroFactory(expr._ifaceSrc.name)
		) {
			// A type parameter's value entering an interface is boxed and
			// tagged by the instantiated type (see `__ti`).
			return this._withNodeFlag("tpBoxing", expr, () => {
				const f = this._typeParamZeroFactory(expr._ifaceSrc.name);
				return `(${f}.b ?? ${f}.fb ?? ((__v) => __v))(${this.genExpr(expr)})`;
			});
		}
		if (this._isNamedIfaceBox(expr)) return this._genNamedIfaceBoxExpr(expr);
		const taggedFn = this._genIfaceTaggedFuncExpr(expr);
		if (taggedFn) return taggedFn;
		if (
			isGenericComposite(expr._ifaceSrc) &&
			!this._nodeFlag("gmapTagging", expr)
		) {
			const tag = this._dynTypeKeyExpr(expr._ifaceSrc);
			if (tag) {
				return this._withNodeFlag("gmapTagging", expr, () =>
					// An array is copied before it is tagged: a copy made after
					// `__ity` (`.map`) would drop the tag.
					this._ityCall(this.genValueExpr(expr), tag, expr._ifaceSrc),
				);
			}
		}
		{
			const tag = this._ityTag(expr);
			if (tag) {
				return this._withNodeFlag("ityTagging", expr, () =>
					// An array is copied before it is tagged: the copy is the value
					// the interface holds, and it must keep the tag.
					this._ityCall(
						this.genValueExpr(expr),
						JSON.stringify(tag),
						expr._ifaceSrc,
					),
				);
			}
		}
		if (
			expr._ifaceBox &&
			!this._nodeFlag("ifaceBoxing", expr) &&
			!this._isNamedBoxKind(expr)
		) {
			return this._withNodeFlag("ifaceBoxing", expr, () => {
				this.useHelper("ifaceBox");
				// `__ifv` copies an anonymous struct shallowly, so an addressable
				// one with array or struct fields is cloned field by field first.
				const own =
					this._isAnonAggregateStruct(this._typeOf(expr)) &&
					this._isAddressableExpr(expr);
				const boxed = this._ifaceBoxWrap(
					own
						? this._cloneJs(this._typeOf(expr), this.genExpr(expr))
						: this.genExpr(expr),
					expr._ifaceBox,
					expr._ifacePtrFields,
					own || expr.kind === "CompositeLit",
				);
				return this._typedNilWrap(boxed, expr);
			});
		}
		if (this._needsHostVariadicWrap(expr)) {
			// A variadic browser function held as a Go func value is called as
			// Go calls a variadic func: `{ __sp }` for `f(xs...)`.
			return this._withNodeFlag("hvaWrapping", expr, () => {
				this.useHelper("hva");
				const nFixed = Math.max(
					0,
					(this._typeOf(expr).params?.length ?? 1) - 1,
				);
				return `__hva(${this.genExpr(expr)}, ${nFixed})`;
			});
		}
		if (this._needsHostSliceWrap(expr)) {
			// A slice of variadic browser functions held as a Go slice of func
			// values: reading an element yields the cached adapter.
			return this._withNodeFlag("hvsWrapping", expr, () => {
				this.useHelper("hva");
				this.useHelper("hvs");
				const nFixed = Math.max(
					0,
					(this._typeOf(expr).elem.params?.length ?? 1) - 1,
				);
				return `__hvs(${this.genExpr(expr)}, ${nFixed})`;
			});
		}
		const f32 = this._genFloat32Const(expr);
		if (f32 !== null) return f32;
		const c64 = this._genComplex64Const(expr);
		if (c64 !== null) return c64;
		const folded = this._genFoldedConst(expr);
		if (folded !== null) return folded;
		switch (expr.kind) {
			case "BasicLit": {
				if (expr.litKind === "STRING") return JSON.stringify(expr.value);
				const cv = this.info?.constOf(this._infoNode(expr));
				const lit64 = cv ? this._gen64BitFoldedConst(expr, cv) : null;
				if (lit64 !== null) return lit64;
				if (
					(this._is64BitInt(this._typeOf(expr)) ||
						this.info?.is64Bit(this._infoNode(expr))) &&
					expr.litKind === "INT"
				)
					return `${expr.value}n`;
				if (cv?.k === "INT") this._warnConstPrecision(cv, expr);
				return expr.value; // int, float, bool, nil(null)
			}
			case "ImagLit":
				return `{ re: 0, im: ${expr.value} }`;
			case "Ident": {
				if (this._isBoxed(expr) && !this._nodeFlag("addressOf", expr))
					return this._boxedReadJs(expr);
				// A named untyped constant used as an int64 operand: its
				// declaration holds a Number, so emit the exact BigInt.
				const cv = this.info?.constOf(this._infoNode(expr));
				const lit64 =
					this.info?.is64Bit(this._infoNode(expr)) &&
					cv &&
					(this._typeOf(expr)?.kind === "untyped" ||
						this._is64BitInt(this._typeOf(expr)))
						? this._gen64BitFoldedConst(expr, cv)
						: null;
				return lit64 ?? expr.name;
			}
			case "AwaitExpr":
				return `await ${this.genExpr(expr.expr)}`;
			case "InstantiationExpr":
				return this._genInstantiationExpr(expr);
			case "RangeExpr":
				return this.genExpr(expr.expr);
			default: {
				const m = EXPR_GEN_DELEGATE[expr.kind];
				if (m) return this[m](expr);
				throw new Error(`CodeGen: unhandled expression kind '${expr.kind}'`);
			}
		}
	},

	// `//go:embed` initialiser (see `lowerEmbeds`). A string is a literal; a
	// []byte decodes a base64 constant into a fresh Uint8Array, and the constant
	// of a file is declared once however many variables embed it. An embed.FS
	// holds its sorted names and one such array per file.
	_genEmbedData(node) {
		if (node.as === "fs") {
			const names = node._files.map((f) => JSON.stringify(f.path));
			const datas = node._files.map((f) => this._genEmbedBytes(f.bytes));
			return `new ${jsClassName(this._typeOf(node).name)}([${names}], [${datas}])`;
		}
		const bytes = node._files[0]?.bytes ?? new Uint8Array(0);
		if (node.as === "string") return JSON.stringify(decodeRawBytes(bytes));
		return this._genEmbedBytes(bytes);
	},

	_genEmbedBytes(bytes) {
		this.useHelper("b64");
		const key = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
		const name = `__emb_${key}`;
		this._embedBlobs ??= new Set();
		if (!this._embedBlobs.has(name)) {
			this._embedBlobs.add(name);
			const b64 = Buffer.from(bytes).toString("base64").replace(/=+$/, "");
			this.line(`var ${name} = ${JSON.stringify(b64)};`);
		}
		return `__b64(${name})`;
	},

	_gen64BitFoldedConst(expr, val) {
		if (
			this._is64BitInt(this._typeOf(expr)) ||
			this.info?.is64Bit(this._infoNode(expr))
		) {
			const n = constIntValue(val);
			if (n !== null) return n < 0n ? `(${n}n)` : `${n}n`;
		}
		return null;
	},

	// `js` of an untyped operand in a 64-bit slot, as a BigInt: an integral
	// constant becomes its exact `<n>n` literal (also a named constant, whose
	// declaration holds a Number); an operand already generated as a BigInt
	// stays; anything else becomes `BigInt(js)` when `fallbackBigInt`.
	_const64Js(node, js, { fallbackBigInt = false } = {}) {
		const n = constIntValue(this.info?.constOf(this._infoNode(node)));
		if (n !== null) return n < 0n ? `(${n}n)` : `${n}n`;
		if (
			this.info?.is64Bit(this._infoNode(node)) ||
			this._is64BitInt(this._typeOf(node))
		)
			return js;
		return fallbackBigInt ? `BigInt(${js})` : js;
	},

	// An untyped constant converted to float32 (`var c float32 = 0.01`) is
	// emitted as its float32 value, or null when that changes nothing.
	_genFloat32Const(expr) {
		const val = this.info?.constOf(this._infoNode(expr));
		if (
			!this.info?.isF32Const(this._infoNode(expr)) ||
			!val ||
			(val.k !== "FLOAT" && val.k !== "INT")
		)
			return null;
		const n = Number(val.v);
		if (!Number.isFinite(n)) return null;
		const r = Math.fround(n);
		if (r === n) return null;
		return CONST_LITS.FLOAT(r);
	},

	// An untyped complex constant that takes type complex64
	// (`var c complex64 = 1 + 0.01i`) is emitted as its folded value with
	// float32 components, or null when it cannot be folded here.
	_genComplex64Const(expr) {
		if (!this.info?.isC64Const(this._infoNode(expr))) return null;
		const c = complexConstParts(expr, 0, this.info, (n) => this._infoNode(n));
		if (!c) return null;
		const re = CONST_LITS.FLOAT(Math.fround(c[0]));
		const im = CONST_LITS.FLOAT(Math.fround(c[1]));
		return re === null || im === null ? null : `{ re: ${re}, im: ${im} }`;
	},

	// The literal for a folded constant expression (`1 << 40` →
	// `1099511627776`), or null.  Integers outside ±2⁵³ emit the nearest
	// Number and a precision warning.
	_genFoldedConst(expr) {
		const val = this.info?.constOf(this._infoNode(expr));
		if (!val) return null;
		// Constant names emit themselves, but an integer use of one still warns
		// (an integer constant declared in this package warned at its declaration).
		if (expr.kind === "Ident" || expr.kind === "SelectorExpr") {
			const declared = expr.kind === "Ident" && val.k === "INT";
			if (this.info?.isIntConst(this._infoNode(expr)) && !declared)
				this._warnConstPrecision(val, expr);
			return null;
		}
		// A signed literal keeps its text unless that would round to -0
		// (`-1e-400`): constants have no negative zero.
		const keepLit = isSignedLit(expr) && !(val.k === "FLOAT" && val.v === 0);
		if (!FOLDED_CONST_KINDS.has(expr.kind) || keepLit) return null;
		const lit64 = this._gen64BitFoldedConst(expr, val);
		if (lit64 !== null) return lit64;
		if (val.k === "INT" || this.info?.isIntConst(this._infoNode(expr)))
			this._warnConstPrecision(val, expr);
		return CONST_LITS[val.k]?.(val.v) ?? null;
	},

	// Warns when an integer constant outside ±2⁵³ has no exact Number (once
	// per node per generate run: some forms generate the same node more than
	// once, and cached ASTs are generated again by later compiles).
	_warnConstPrecision(val, expr) {
		if (
			this._is64BitInt(this._typeOf(expr)) ||
			this.info?.is64Bit(this._infoNode(expr)) ||
			this.info?.isFloatConst(this._infoNode(expr))
		)
			return;
		const i = constIntValue(val);
		if (i === null || (i <= JS_SAFE_INT && i >= -JS_SAFE_INT)) return;
		if (BigInt(Number(i)) !== i && !this._precisionWarned.has(expr)) {
			this._precisionWarned.add(expr);
			this._warn(`constant ${i} exceeds JS Number precision`, expr);
		}
	},

	// `js` boxed as `box` (a checker _ifaceBoxMeta kind) for an interface.
	// `fresh` marks a value nothing else refers to (a composite literal), which
	// a struct box then takes over instead of copying.
	_ifaceBoxWrap(js, box, ptrFields, fresh = false) {
		this.useHelper("ifaceBox");
		const fn =
			{
				ptr: "__ifp",
				ptr_slice: "__ifps",
				ptr_map: "__ifpm",
				map: "__ifm",
				slice: "__ifs",
			}[box] ?? "__ifv";
		// Field paths name JS properties, which `jsMemberName` may suffix.
		const fields = ptrFields?.length
			? JSON.stringify(
					ptrFields.map((f) => f.split(".").map(jsMemberName).join(".")),
				)
			: "";
		if (fn === "__ifv" && fresh)
			return `${fn}(${js}, ${fields || "null"}, true)`;
		return `${fn}(${js}${fields ? `, ${fields}` : ""})`;
	},

	// JS class name for a pointer to a named struct, or null.
	_structPtrClass(t) {
		if (t?.kind !== "pointer") return null;
		const base = t.base;
		if (base?.kind !== "named" || this._underlyingOf(base)?.kind !== "struct")
			return null;
		const cls = this._dequalify(base.name).replace(/\[.*$/, "");
		return this.structNames.has(cls) ? jsClassName(cls) : null;
	},

	// A nil `*T` entering an interface is a typed nil: it keeps T's methods
	// (callable with a nil receiver) and differs from the nil interface.
	_typedNilWrap(js, expr) {
		if (expr._ifaceBox !== "ptr") return js;
		return this._structPtrNil(js, expr._ifaceSrc) ?? js;
	},

	// `js`, a pointer of type `t` to a named struct, as an interface holds it:
	// a nil one is the typed nil of its class, and of its instantiation when
	// the struct is generic (`*Wrap[int]` and `*Wrap[string]` differ); null
	// when `t` is no such pointer.
	_structPtrNil(js, t) {
		const cls = this._structPtrClass(t);
		if (!cls) return null;
		const tz = this._namedTypeArgFactories(t.base, true);
		if (tz.length === 0) return `__ifn(${js}, ${cls})`;
		this.useHelper("generics");
		this.useHelper("ifnz");
		return `__ifnz(${js}, ${cls}, [${tz.join(", ")}])`;
	},

	_isNamedBoxKind(expr) {
		return expr._ifaceBox === "named" || expr._ifaceBox === "named_ptr";
	},

	_isNamedIfaceBox(expr) {
		return (
			this._isNamedBoxKind(expr) &&
			!this._nodeFlag("ifaceBoxing", expr) &&
			!this._nodeFlag("noNamedBox", expr)
		);
	},

	_genIfaceTaggedFuncExpr(expr) {
		if (!expr._ifaceSrc || this._nodeFlag("tfnTagging", expr)) return null;
		const fnTag = this._taggedFuncTagExpr(expr._ifaceSrc);
		if (!fnTag) return null;
		// A value of a defined func type keeps that type in an interface.
		return this._withNodeFlag("tfnTagging", expr, () => {
			this.useHelper("ifaceBox");
			return `__tfn(${this.genExpr(expr)}, ${fnTag}, true)`;
		});
	},

	_genNamedIfaceBoxExpr(expr) {
		return this._withNodeFlag("ifaceBoxing", expr, () =>
			this._genNamedIfaceBox(
				this.genExpr(expr),
				expr._ifaceNamedType,
				expr._ifaceBox === "named_ptr",
			),
		);
	},

	_isStructType(t) {
		if (!t) return false;
		if (t.name && this.structNames.has(t.name)) return true;
		const base = t.kind === "named" ? namedUnderlying(t, this.checker) : t;
		if (base?.name && this.structNames.has(base.name)) return true;
		return base?.kind === "struct";
	},

	_isStructPointerType(t) {
		if (!t) return false;
		const pt = t.kind === "named" ? namedUnderlying(t, this.checker) : t;
		if (pt?.kind !== "pointer") return false;
		return this._isStructType(pt.base);
	},

	_isScalarPointerType(t) {
		if (!t) return false;
		const pt = t.kind === "named" ? namedUnderlying(t, this.checker) : t;
		if (pt?.kind !== "pointer") return false;
		return !this._isStructType(pt.base);
	},

	_genPointerEquality(expr) {
		if (expr.op !== "==" && expr.op !== "!=") return null;
		if (
			!this._isScalarPointerType(this._typeOf(expr.left)) &&
			!this._isScalarPointerType(this._typeOf(expr.right))
		) {
			return null;
		}
		this.useHelper("ptreq");
		const cmp = `__ptreq(${this.genExpr(expr.left)}, ${this.genExpr(expr.right)})`;
		return expr.op === "==" ? cmp : `!${cmp}`;
	},

	_isStructExpr(expr) {
		if (!expr) return false;
		if (expr.kind === "CompositeLit") {
			const typeName = expr.typeExpr ? this.getTypeName(expr.typeExpr) : null;
			if (typeName && this.structNames.has(typeName)) return true;
		}
		return this._isStructType(this._typeOf(expr));
	},

	// ── Go value semantics for structs and arrays ─────────────────

	_aggregateBase(t) {
		if (!t) return null;
		const b = t.kind === "named" ? namedUnderlying(t, this.checker) : t;
		return b?.kind === "struct" || b?.kind === "array" ? b : null;
	},

	// An anonymous struct type that promotes methods from its embedded fields
	// (`struct{ Num }`): the object is plain, so those methods are attached
	// where a selector reaches them or an interface boxes the value.
	_anonPromotedStubs(t) {
		const ptr = namedBase(t);
		const st = ptr?.kind === "pointer" ? namedBase(ptr.base) : null;
		const base = t?.kind === "pointer" ? t.base : t;
		const struct = base?.kind === "struct" ? base : st;
		if (struct?.kind !== "struct" || !struct._embeds?.length) return null;
		if (this._structClassName(struct) || !struct.methods?.size) return null;
		const stubs = computeAnonStructStubs(struct, this.checker);
		return stubs.length > 0 ? stubs : null;
	},

	_withAnonMethods(t, js, field = null) {
		const stubs = this._anonPromotedStubs(t);
		if (!stubs || (field && !stubs.some((s) => s.methodName === field)))
			return js;
		this.useHelper("anonm");
		const body = stubs.map((s) => this._embedStub(s)).join(", ");
		const po = stubs.filter((s) => s.ptrOnly).map((s) => s.methodName);
		return `__anonm(${js}, { ${body} }${po.length ? `, ${JSON.stringify(po)}` : ""})`;
	},

	_structClassName(t) {
		const name =
			typeof t?.name === "string" ? t.name.replace(/\[.*$/, "") : null;
		return name && this.structNames.has(name) ? name : null;
	},

	// Pseudo type object for an AST type node (used where no checker type is available).
	_typeFromNode(node) {
		if (!node) return null;
		if (node.kind === "TypeName" || node.kind === "SelectorExpr")
			return this._typeFromNameNode(node);
		if (node.kind === "GenericTypeName")
			return this._assertTypeOf(node) ?? this._typeFromNameNode(node);
		if (node.kind === "ArrayType")
			return { kind: "array", elem: this._typeFromNode(node.elem) };
		// A type-switch or assertion target keeps the checker's struct, whose
		// fields (promoted ones included) give the shape the struct's values have.
		if (node.kind === "StructType")
			return this._assertTypeOf(node) ?? this._typeFromStructNode(node);
		return null;
	},

	_typeFromNameNode(node) {
		// `pkg.S` of a bundled package names the class `S`.
		const name = this.getTypeName(node);
		if (name && this.structNames.has(name))
			return { kind: "named", name, underlying: { kind: "struct" } };
		if (node.kind !== "TypeName") return null;
		if (this._typeParamZeroFactory(node.name))
			return { kind: "typeParam", name: node.name };
		// A defined array or struct type (`type Vec [2]int`).
		const named = this.checker?.types.get(node.name);
		if (named?.kind === "struct") return named; // alias of an anonymous struct
		return named?.kind === "named" && this._aggregateBase(named) ? named : null;
	},

	// Mirrors the checker's struct type: an embedded field is named after its
	// type (`T` for `pkg.T` and `*pkg.T`) and the fields it promotes are keys
	// too, as in the struct's literals and zero values.
	_typeFromStructNode(node) {
		const fields = new Map();
		for (const f of node.fields) {
			if (f.embedded) {
				const en = embeddedFieldName({
					embeddedName: f.embeddedName,
					astType: f.type,
				});
				if (!en) continue;
				fields.set(en, this._typeFromNode(f.type));
				for (const k of this._promotedFieldKeys(f.type))
					if (k !== en && !fields.has(k)) fields.set(k, null);
				continue;
			}
			for (const n of f.names ?? []) fields.set(n, this._typeFromNode(f.type));
		}
		return {
			kind: "struct",
			fields,
			_embeds: node.fields.filter((f) => f.embedded),
		};
	},

	// The fields an embedded type node's struct has, promoted ones included.
	_promotedFieldKeys(node) {
		const inner = node?.kind === "PointerType" ? node.base : node;
		const named =
			this.checker?.types.get(this.getTypeName(inner)) ??
			this.checker?.types.get(inner?.name);
		const st = named?.kind === "named" ? namedBase(named, this.checker) : null;
		return st?.kind === "struct"
			? liveStructFields(st).map(([name]) => name)
			: [];
	},

	// A value of type-parameter type is copied at run time when its type
	// argument is a struct or array (decision: runtime check on the zero-value
	// factory, so one erased function body serves every instantiation).
	_typeParamClone(t, js) {
		if (t?.kind !== "typeParam") return null;
		const factory = this._typeParamZeroFactory(t.name);
		if (!factory) return null;
		this.useHelper("vclone");
		return `__vclone(${factory}, ${js})`;
	},

	_cloneJs(t, js) {
		const tp = this._typeParamClone(t, js);
		if (tp) return tp;
		const base = this._aggregateBase(t);
		if (!base) return js;
		if (base.kind === "struct") {
			if (this._structClassName(t) || this._structClassName(base))
				return `${js}.__clone()`;
			return this._cloneAnonStruct(base, js);
		}
		const elemClone = this._cloneJs(base.elem, "__e");
		return elemClone === "__e"
			? `${js}?.slice()`
			: `${js}?.map((__e) => ${elemClone})`;
	},

	// An anonymous struct type (no class) whose copy is made field by field.
	_isAnonAggregateStruct(t) {
		const base = this._aggregateBase(t);
		return (
			base?.kind === "struct" &&
			!this._structClassName(t) &&
			!this._structClassName(base) &&
			this._anonCloneFields(base).length > 0
		);
	},

	// Array and struct fields of an anonymous struct, embedded ones included.
	_anonCloneFields(base) {
		return this._anonOwnFields(base).filter(([, ft]) =>
			this._aggregateBase(ft),
		);
	},

	// The fields an anonymous struct object holds, in declaration order: an
	// embedded field once, under its type's name. The fields it promotes are
	// reached through that field and are not properties of the object.
	_anonOwnFields(base) {
		if (Array.isArray(base._structFields))
			return base._structFields.flatMap((f) =>
				f.embedded
					? [[embeddedFieldName(f), f.type]]
					: (f.names ?? []).map((n) => [n, f.type]),
			);
		return liveStructFields(base);
	},

	// Copy of an anonymous struct (no class). Array and struct fields are
	// cloned one by one, so the copy shares no storage with the original;
	// pointer, slice, map and other fields are copied as references.
	_cloneAnonStruct(base, js) {
		const fields = this._anonCloneFields(base);
		if (fields.length === 0) {
			this.useHelper("sclone");
			return `__sclone(${js})`;
		}
		// A copy keeps the source's own properties and deep-copies the
		// declared array and struct fields. A field an embedded struct promotes
		// is read through that field, so it is never deep-copied: the object
		// may not hold it at all.
		const props = fields.map(
			([name, ft]) =>
				`${jsMemberName(name)}: ${this._cloneJs(ft, `__v.${jsMemberName(name)}`)}`,
		);
		return `((__v) => ({ ...__v, ${props.join(", ")} }))(${js})`;
	},

	// The value `js` of struct type `srcType` converted to struct type
	// `base` (same underlying type, but each may hide different promoted
	// fields behind its own methods): a fresh plain object holding a copy of
	// the fields `base` declares, embedded ones included, which every such
	// type holds. A promoted field is read through its embedded field and is
	// never read off the source, which may not hold it or may hold a method
	// under its name; no struct value holds it (see
	// `_genPromotedFieldAccessors`).
	_structCopyAs(base, srcType, js) {
		// The source's own copy, or, when its type gives none, each field
		// copied by its type in `base`.
		const copy = this._cloneJs(srcType, js);
		const own = Array.isArray(base._structFields)
			? new Set(this._anonOwnFields(base).map(([name]) => name))
			: null;
		const props = [];
		for (const [name, ft] of liveStructFields(base)) {
			const key = jsMemberName(name);
			if (!own || own.has(name))
				props.push(
					`${key}: ${copy === js ? this._cloneJs(ft, `__v.${key}`) : `__v.${key}`}`,
				);
		}
		return `((__v) => ({ ${props.join(", ")} }))(${copy})`;
	},

	_isAddressableExpr(e) {
		switch (e?.kind) {
			case "Ident":
				return (
					e.name !== "_" &&
					(!this.info?.isTypeRef(this._infoNode(e)) ||
						this._typeOf(e)?.kind === "typeParam")
				);
			case "SelectorExpr":
				return (
					!this.info?.isMethodValue(this._infoNode(e)) &&
					!this.info?.isMethodExpr(this._infoNode(e))
				);
			case "IndexExpr":
				return true;
			case "UnaryExpr":
				return e.op === "*";
			case "TypeAssertExpr":
				return !e._commaOk;
			default:
				return false;
		}
	},

	// The type tag `expr` takes on entering an interface, or null.
	_ityTag(expr) {
		if (
			!expr._ifaceSrc ||
			this._nodeFlag("ityTagging", expr) ||
			this._isNamedBoxKind(expr)
		)
			return null;
		return this._dynTypeTag(expr._ifaceSrc);
	},

	// Emits `expr` as a Go value: struct/array operands that alias existing storage are copied.
	genValueExpr(expr) {
		const tagged =
			Boolean(this._ityTag(expr)) ||
			(isGenericComposite(expr._ifaceSrc) &&
				!this._nodeFlag("gmapTagging", expr) &&
				Boolean(this._dynTypeKeyExpr(expr._ifaceSrc)));
		const js = this.genExpr(expr);
		if (expr._ifaceBox || tagged) return js;
		if (
			!(
				this._aggregateBase(this._typeOf(expr)) ||
				this._typeParamClone(this._typeOf(expr), js)
			) ||
			!this._isAddressableExpr(expr)
		)
			return js;
		return this._cloneJs(this._typeOf(expr), js);
	},

	_rootIdentName(e) {
		return rootIdentName(e);
	},

	// A JS place `o.f` / `o[k]` split into its object and its last access.
	_splitLastAccess(js) {
		return splitLastAccess(js);
	},

	// True when `node` may modify (or take the address of) the value held by variable `name`.
	_nodeMutatesVar(node, name, addrOnly = false) {
		return nodeMutatesVar(node, name, addrOnly, this._typeInfo);
	},

	_fnMutates(name, addrOnly = false) {
		const ctx = this._fnCtx;
		if (fnMutates(ctx?.body, name, addrOnly, ctx?.mut, this._typeInfo))
			return true;
		// A captured variable whose address an enclosing function takes: a
		// whole-value store here must keep the variable's identity.
		if (!addrOnly || !ctx?.parent || ctx.ownParams?.has(name)) return false;
		if (declaresVar(ctx.body, name)) return false;
		const saved = this._fnCtx;
		this._fnCtx = ctx.parent;
		try {
			return this._fnMutates(name, addrOnly);
		} finally {
			this._fnCtx = saved;
		}
	},

	_withFnCtx(body, fn, ownParams = null) {
		const prev = this._fnCtx;
		// A function starts with no JS labels in scope (see
		// `_emitIterTargetDispatch`), outside any range-over-func body: a
		// closure in one returns from itself, not from the loop's function.
		const prevLabels = this._jsLabels;
		const prevInIter = this._inIteratorBody;
		this._jsLabels = [];
		this._inIteratorBody = false;
		this._fnCtx = {
			body,
			parent: prev,
			ownParams: ownParams ? new Set(ownParams) : null,
			mut: new Map(),
			owned: new Set(),
			borrowed: new Set(),
			// Parameters, receivers and named results, including the enclosing
			// functions' (closures): `x = x[lo:hi]` on them must not copy.
			params: new Set(prev?.params),
		};
		try {
			fn();
		} finally {
			this._fnCtx = prev;
			this._jsLabels = prevLabels;
			this._inIteratorBody = prevInIter;
		}
	},

	_markOwnership(name, owned) {
		if (!this._fnCtx || !name || name === "_") return;
		(owned ? this._fnCtx.owned : this._fnCtx.borrowed).add(name);
	},

	// Value for a newly declared local: addressable aggregates are copied (Go value semantics).
	_genDeclValue(name, rhsNode) {
		this._markOwnership(name, true);
		return this.genValueExpr(rhsNode);
	},

	// Copies aggregate params/receivers that the function body mutates.
	_emitParamCopies(params) {
		for (const p of params) {
			if (p.name) this._fnCtx?.params.add(p.name);
			if (p.variadic && p.name && p.name !== "_") {
				this.useHelper("va");
				// Only a function that tests the parameter against nil needs an
				// empty call to be nil; others keep an empty slice so stdlib
				// helpers and printing see `[]`.
				const nilTested = comparesToNil(this._fnCtx?.body, p.name);
				this.line(`${p.name} = __va(${p.name}${nilTested ? ", true" : ""});`);
			}
			if (!p.name || p.name === "_") continue;
			if (this._isBoxed(p)) {
				// Address-taken parameter: rebind it to a { value } box (or clone
				// directly when an erased type parameter is a struct). A variadic
				// parameter is a slice and is boxed as is.
				const t = p.variadic ? null : this._typeFromNode(p.type);
				const cloned = t ? this._cloneJs(t, p.name) : p.name;
				this.line(`${p.name} = ${this._boxInitJs(p, p.name, cloned)};`);
				continue;
			}
			if (p.variadic) continue;
			const t = this._typeFromNode(p.type);
			if (!t) continue;
			if (this._fnMutates(p.name)) {
				this.line(`${p.name} = ${this._cloneJs(t, p.name)};`);
				this._markOwnership(p.name, true);
			} else {
				this._markOwnership(p.name, false);
			}
		}
	},

	// An owned local can be returned without a copy unless something else may still write it.
	_genReturnValue(v) {
		const ctx = this._fnCtx;
		if (
			v.kind === "Ident" &&
			ctx?.owned.has(v.name) &&
			!ctx.borrowed.has(v.name) &&
			!this._fnMutates(v.name, true) &&
			!this._closureMutates(v.name)
		)
			return this.genExpr(v);
		return this.genValueExpr(v);
	},

	_closureMutates(name) {
		return closureMutates(
			this._fnCtx?.body,
			name,
			this._fnCtx?.mut,
			this._typeInfo,
		);
	},

	// A member of another local package, `name` in the bundle. A variable its
	// package declares boxed (`let X = { value: 1 }`) reads as its value, or as
	// the box itself under `&`.
	// `ns` is a qualifier naming a bundled GoFront package. Decided from the
	// checker's binding (a `namespace` type), never from the generated spelling,
	// so a local that shares the package's name is not a qualifier.
	_isBundledQualifier(ns) {
		return (
			ns?.kind === "Ident" &&
			this._typeOf(ns)?.kind === "namespace" &&
			!this._typeOf(ns)._dtsType &&
			this.bundledPackages.has(ns.name)
		);
	},

	// `w.X`, X a variable of a `wasm` package: the facade exposes it through a
	// live accessor object (`__gfw_vars.X`), so a read calls the module's getter
	// and a write (`=`, `+=`, `++`, `&w.X`) its setter, reaching the module
	// instead of the load-time snapshot binding.  A `gofront/shared` buffer keeps
	// its zero-copy view binding (already live, fixed-size).
	_isWasmFacadeVar(expr) {
		const ns = this._typeOf(expr.expr);
		if (expr.expr?.kind !== "Ident" || ns?.kind !== "namespace") return false;
		if (ns._dtsType || ns._target !== "wasm") return false;
		if (
			ns._kinds?.get(
				this.info?.stdNameOf(this._infoNode(expr)) ?? expr.field,
			) !== "var"
		)
			return false;
		return namedBase(this._typeOf(expr), this.checker)?.kind !== "shared";
	},

	_wasmFacadeVarExpr(expr) {
		return `__gfw_vars.${this.info?.stdNameOf(this._infoNode(expr)) ?? expr.field}`;
	},

	_importedBoxRead(expr, name) {
		if (
			!this.info?.isBoxedImport(this._infoNode(expr)) ||
			this._nodeFlag("addressOf", expr)
		)
			return name;
		return `${name}.value`;
	},

	// `&a.X` / `&X` (dot import) of another local package's variable: a pointer
	// over the live top-level binding, the same object for every `&` of it.
	_genImportedVarPointer(expr) {
		let node = expr.operand;
		while (node?.kind === "ParenExpr") node = node.expr;
		if (expr.op !== "&" || !this.info?.isImportedVar(this._infoNode(node)))
			return null;
		// A struct pointer is the struct object itself.
		if (this._isStructType(this._typeOf(node))) return null;
		// The declaring package boxes the variable: its box is the pointer.
		if (this.info?.isBoxedImport(this._infoNode(node)))
			return this._withNodeFlag("addressOf", node, () => this.genExpr(node));
		const ref = this.genExpr(node);
		this.useHelper("pkgvars");
		return `Object.defineProperties({ get value() { return ${ref}; }, set value(v) { ${ref} = v; } }, { __target: { value: __pkgvars }, __index: { value: ${JSON.stringify(ref)} } })`;
	},

	_genUnaryOrImportedAddr(expr) {
		return this._genImportedVarPointer(expr) ?? this._genUnaryExpr(expr);
	},

	_genUnaryExpr(expr) {
		const op = expr.op === "^" ? "~" : expr.op; // bitwise NOT
		// Address-of: &x
		if (op === "&") {
			let operand = expr.operand;
			while (operand?.kind === "ParenExpr") operand = operand.expr;
			// &(*p) is p itself, nil-checked: Go panics on a nil p.
			const deref = derefOf(operand);
			if (deref) {
				const js = this.genExpr(deref.operand);
				return deref._nonNil ? js : this._genNilChecked(js);
			}
			// The flag makes Ident codegen not append .value.
			if (operand.kind === "Ident")
				return this._withNodeFlag("addressOf", operand, () =>
					this._genAddressOfOperand(operand),
				);
			return this._genAddressOfOperand(operand);
		}
		// Dereference: *p
		if (op === "*") {
			if (this._isStructPointerType(this._typeOf(expr.operand))) {
				return expr._nonNil
					? this.genExpr(expr.operand)
					: this._genNilChecked(this.genExpr(expr.operand));
			}
			if (this._typeOf(expr.operand)?.base?.kind === "typeParam") {
				if (this._tagged(this._derefOpTargets, expr))
					return `${this.genExpr(expr.operand)}.value`;
				return `((__p) => (${this._typeParamIsStructJs(this._typeOf(expr.operand).base.name)} ? __p : __p.value))(${this.genExpr(expr.operand)})`;
			}
			return `${this.genExpr(expr.operand)}.value`;
		}
		// Unary minus/plus on complex
		if ((op === "-" || op === "+") && isComplex(this._typeOf(expr.operand))) {
			const inner = this.genExpr(expr.operand);
			if (op === "-") return `{ re: -${inner}.re, im: -${inner}.im }`;
			return inner;
		}
		const code = this.genExpr(expr.operand);
		if (
			this._is64BitInt(this._typeOf(expr)) ||
			this.info?.is64Bit(this._infoNode(expr))
		) {
			const operandCode = this._const64Js(expr.operand, code);
			if (op === "+") return operandCode;
			const wrap = this._is64BitUnsigned(this._typeOf(expr))
				? "BigInt.asUintN"
				: "BigInt.asIntN";
			if (op === "-" || op === "~") return `${wrap}(64, ${op}(${operandCode}))`;
		}
		if (op === "~") {
			const not = this._genUnaryBitNot(expr, code);
			if (not) return not;
		}
		const wrap = this.strict
			? SMALL_UNSIGNED_WRAP[this._typeName(this._typeOf(expr))]
			: null;
		if (wrap && (op === "-" || op === "~")) return `(${op}(${code}) ${wrap})`;
		// -MinInt wraps back to itself for signed narrow integers.
		const signedWrap =
			this.strict && op === "-"
				? SIGNED_NEG_WRAP[this._typeName(this._typeOf(expr))]
				: null;
		if (signedWrap) return `(-(${code}) ${signedWrap})`;
		const needsParens =
			this._emittedBinaryOp(expr.operand) !== null ||
			((op === "-" || op === "+") && /^[-+]/.test(code));
		return needsParens ? `${op}(${code})` : `${op}${code}`;
	},

	// `&operand` once the operand is neither a dereference nor imported.
	_genAddressOfOperand(operand) {
		if (operand.kind === "Ident") {
			// For boxed vars, &x returns the box itself
			if (this._isBoxed(operand)) {
				const js = this.genExpr(operand);
				// A struct type argument's variable is the struct itself: the
				// pointer to it is marked as `new(T)` marks it.
				const tp = this._typeOf(operand);
				if (tp?.kind !== "typeParam") return js;
				this.useHelper("ifaceBox");
				return `((__v) => (${this._typeParamIsStructJs(tp.name)} ? __ifp(__v) : __v))(${js})`;
			}
		}
		// `&T{…}` for a type parameter `T`: the pointer to an erased value has
		// the same shape `new(T)` gives (see `_newOfTypeParam`) — a struct
		// instantiation is its own marked pointer, anything else a `{ value }`
		// box around it.
		if (
			operand.kind === "CompositeLit" &&
			this._typeOf(operand)?.kind === "typeParam"
		) {
			const factory = this._typeParamZeroFactory(this._typeOf(operand).name);
			if (factory) {
				this.useHelper("ifaceBox");
				return `((__v) => (${this._typeParamIsStructJs(this._typeOf(operand).name)} ? __ifp(__v) : { value: __v }))(${this.genExpr(operand)})`;
			}
		}
		if (
			this._isStructType(this._typeOf(operand)) ||
			this._isStructExpr(operand)
		) {
			return this._markAnonStructPtr(
				this._typeOf(operand),
				this.genExpr(operand),
			);
		}
		if (operand.kind === "IndexExpr") {
			const obj = this.genExpr(operand.expr);
			const idx = this.genExpr(operand.index);
			// A plain copy, not `_derive`d: the element is read, not stored.
			const check = this._genStrictIndex({ ...operand }, "__o", "__i");
			// Erased generic element: a struct instantiation is its own
			// pointer, anything else gets the get/set wrapper.
			if (this._typeOf(operand)?.kind === "typeParam") {
				this.useHelper("ifaceBox");
				return `((__o, __i) => { ${check ? `${check}; ` : ""}if (${this._typeParamIsStructJs(this._typeOf(operand).name)}) return __ifp(__o[__i]); return Object.defineProperties({ get value() { return __o[__i]; }, set value(v) { __o[__i] = v; } }, { __target: { value: __o }, __index: { value: __i } }); })(${obj}, ${idx})`;
			}
			if (check)
				return `((__o, __i) => (${check}, Object.defineProperties({ get value() { return __o[__i]; }, set value(v) { __o[__i] = v; } }, { __target: { value: __o }, __index: { value: __i } })))(${obj}, ${idx})`;
			return `((__o, __i) => Object.defineProperties({ get value() { return __o[__i]; }, set value(v) { __o[__i] = v; } }, { __target: { value: __o }, __index: { value: __i } }))(${obj}, ${idx})`;
		}
		if (operand.kind === "SelectorExpr") {
			const obj = this.genExpr(operand.expr);
			const field = jsMemberName(operand.field);
			// A struct-typed type-parameter field is its own pointer (the same
			// split the IndexExpr case below makes): only the other instantiations
			// need the get/set wrapper around the field slot.
			const tp = this._typeOf(operand);
			if (tp?.kind === "typeParam" && this._typeParamZeroFactory(tp.name)) {
				this.useHelper("ifaceBox");
				return `((__o) => (${this._typeParamIsStructJs(tp.name)} ? __ifp(__o.${field}) : Object.defineProperties({ get value() { return __o.${field}; }, set value(v) { __o.${field} = v; } }, { __target: { value: __o }, __index: { value: "${field}" } })))(${obj})`;
			}
			return `((__o) => Object.defineProperties({ get value() { return __o.${field}; }, set value(v) { __o.${field} = v; } }, { __target: { value: __o }, __index: { value: "${field}" } }))(${obj})`;
		}
		// For non-boxed vars (primitives, etc.), wrap in { value: x }
		return `{ value: ${this.genExpr(operand)} }`;
	},

	_genUnaryBitNot(expr, code) {
		if (this._typeOf(expr)?.kind === "typeParam") {
			const factory = this._typeParamZeroFactory(this._typeOf(expr).name);
			if (!factory) return null;
			this.useHelper("generics");
			return `__tar(${factory}, "^", ${code}, -1)`;
		}
		const tName = this._typeName(this._typeOf(expr));
		if (tName === "int") return `(-(${code}) - 1)`;
		if (tName === "uint" || tName === "uintptr") {
			this.useHelper("bit64");
			return `__bit64("^", ${code}, -1, true)`;
		}
		return null;
	},

	_genSelectorExpr(expr) {
		// A variable of a `wasm` package crosses the facade through its live
		// accessor, so reads and writes reach the module (not the snapshot).
		if (this._isWasmFacadeVar(expr)) return this._wasmFacadeVarExpr(expr);
		// Go-source stdlib member: bundled under its mangled top-level name.
		const stdName = this.info?.stdNameOf(this._infoNode(expr));
		if (stdName) {
			// An untyped constant used as an int64 operand: its declaration
			// holds a Number, so emit the exact BigInt (as for an Ident).
			const cv = this.info?.constOf(this._infoNode(expr));
			const lit64 =
				this.info?.is64Bit(this._infoNode(expr)) &&
				this._typeOf(expr)?.kind === "untyped" &&
				cv
					? this._gen64BitFoldedConst(expr, cv)
					: null;
			return this._importedBoxRead(expr, lit64 ?? stdName);
		}
		if (this.info?.isMethodExpr(this._infoNode(expr)))
			return this._genMethodExprValue(expr);
		const namedValue = this._genNamedMethodValue(expr);
		if (namedValue !== undefined) return namedValue;
		if (expr.expr.kind === "Ident") {
			const nsConst = NS_CONSTANTS[expr.expr.name]?.[expr.field];
			if (nsConst !== undefined) {
				return nsConst;
			}
		}
		const rawBase = this.genExpr(expr.expr);
		const base = this._withAnonMethods(
			this._typeOf(expr.expr),
			rawBase,
			expr.field,
		);
		// Bundled GoFront package member; browser-global names carry the `$`
		// suffix of their declaration (see jsBindingName).
		if (this._isBundledQualifier(expr.expr))
			return this._importedBoxRead(expr, jsBindingName(expr.field));
		if (this._typeOf(expr.expr)?.kind === "pointer" && expr.field !== "value")
			return this._genPointerSelectorField(expr, base);
		const sel = `${base}${this._promotedPath(expr)}.${this._jsMemberName(expr)}`;
		if (this._isHostMethodValue(expr))
			return this._genHostMethodValue(sel, base);
		if (
			this.info?.isMethodValue(this._infoNode(expr)) &&
			!this._nodeFlag("callee", expr)
		) {
			// A value receiver is copied when the method value is evaluated.
			const t = this._typeOf(expr.expr);
			if (t?.kind === "typeParam") {
				const r = this._genTypeParamMethodRecv(t, expr.field, base);
				if (r) {
					this.useHelper("nilCall");
					const m = this._jsMemberName(expr);
					return `((__r) => __r.${m}.bind(__r))(__nilcall(${r}))`;
				}
			}
			if (!this._typeOf(expr)?._ptrRecv && this._aggregateBase(t))
				return `((__r) => __r.${this._jsMemberName(expr)}.bind(__r))(${this._withAnonMethods(t, this._cloneJs(t, rawBase), expr.field)})`;
			return `${sel}.bind(${base})`;
		}
		return sel;
	},

	// A variadic browser function stored where Go code may call it with
	// `f(xs...)` (`_goDest`: a Go func type, a Go interface or a type
	// parameter). Anywhere else JavaScript gets the function itself.
	_needsHostVariadicWrap(expr) {
		const t = this._typeOf(expr);
		return (
			this.info?.isGoDest(this._infoNode(expr)) === true &&
			!this._nodeFlag("hvaWrapping", expr) &&
			t?._hostFunc === true &&
			t.variadic === true
		);
	},

	// A slice or array of variadic browser functions stored where Go code reads
	// its elements as Go func values (`_goDest`).
	_needsHostSliceWrap(expr) {
		const t = this._typeOf(expr);
		return (
			this.info?.isGoDest(this._infoNode(expr)) === true &&
			!this._nodeFlag("hvsWrapping", expr) &&
			(t?.kind === "slice" || t?.kind === "array") &&
			t.elem?._hostFunc === true &&
			t.elem.variadic === true
		);
	},

	// `el.method`, `window.fn` or `MyNS.fn` read as a value: a function of a
	// `.d.ts` object or namespace (a callback-typed property is read as it is).
	_isHostMethodValue(expr) {
		const t = this._typeOf(expr);
		return (
			!this._nodeFlag("callee", expr) &&
			!this._nodeFlag("assignTarget", expr) &&
			t?._hostFunc === true &&
			!t._dts &&
			this._typeOf(expr.expr)?.kind === "namespace"
		);
	},

	// The method bound to its object, which is evaluated once. A member the
	// host lacks stays `undefined`, so `window.matchMedia != nil` still tests
	// for it.
	_genHostMethodValue(sel, base) {
		// A plain name is read twice harmlessly; a member chain may be a getter.
		if (/^[\w$]+$/.test(base)) return `${sel}?.bind(${base})`;
		const m = sel.slice(base.length);
		return `((__r) => __r${m}?.bind(__r))(${base})`;
	},

	// A promoted field (`o.A` with embedded `In`) lives on the embedded value
	// only, so reads and writes go through the embedded path (`.In`).
	// Returns "" for direct fields.
	_promotedPath(expr) {
		const path = this._promotedFields(expr);
		return path
			? path.map((sf) => `.${jsMemberName(embeddedFieldName(sf))}`).join("")
			: "";
	},

	// The embedded fields (outermost first) that the field selector `expr`
	// passes through to reach a promoted field, or null for a direct field,
	// a method or a package member.
	_promotedFields(expr) {
		if (
			this.info?.isMethodValue(this._infoNode(expr)) ||
			this.info?.isMethodExpr(this._infoNode(expr))
		)
			return null;
		let t = this._typeOf(expr.expr);
		// A defined pointer type (`type PO *Outer`) reaches the same fields.
		const ptr = namedBase(t);
		if (ptr?.kind === "pointer") t = ptr.base;
		return this._embedPath(t, expr.field, 0);
	},

	// The explicit form of the field selector `e`: a promoted field is read
	// through each embedded field on its path (`w.F` with `F` promoted from
	// an embedded `*Base` is `(*w.Base).F`), so code that walks a storage
	// path sees every pointer on it.  `e` itself for a direct field.
	_explicitSelector(e) {
		const path = this._promotedFields(e);
		if (!path) return e;
		const expr = path.reduce((x, sf) => this._embeddedOperand(x, sf), e.expr);
		// `_derive`, not a bare spread: the promoted selector keeps `e`'s type
		// through `_derivedFrom`.
		return this._derive(e, { expr });
	},

	// The embedded field `sf` of the struct `x` evaluates to (`x.In`), read
	// through the pointer when it is an embedded pointer (`*x.P`); `x` itself
	// is read through its pointer first.
	_embeddedOperand(x, sf) {
		const synth = {
			kind: "SelectorExpr",
			expr: this._derefOperand(x),
			field: embeddedFieldName(sf),
		};
		this._setLocalType(synth, sf.type);
		return this._derefOperand(synth);
	},

	_derefOperand(e) {
		const u = this._underlyingOf(this._typeOf(e));
		return u?.kind === "pointer"
			? this._setLocalType({ kind: "UnaryExpr", op: "*", operand: e }, u.base)
			: e;
	},

	_embeddedStructType(inner) {
		const ist = inner?.kind === "named" ? inner.underlying : inner;
		if (ist?.kind !== "struct") return null;
		if (
			inner.kind === "named" &&
			!this.structNames.has(inner._genericOf?.name ?? inner.name)
		)
			return null;
		return ist;
	},

	_embedPath(t, field, depth) {
		const st = t?.kind === "named" ? t.underlying : t;
		if (st?.kind !== "struct" || !st.fields?.has(field) || depth > 8)
			return null;
		const hasDirect = (s) =>
			(s._structFields ?? []).some((sf) =>
				sf.embedded
					? embeddedFieldName(sf) === field
					: sf.names?.includes(field),
			);
		if (hasDirect(st)) return null;
		let best = null;
		for (const sf of st._structFields ?? []) {
			if (!sf.embedded) continue;
			const inner = sf.type?.kind === "pointer" ? sf.type.base : sf.type;
			const ist = this._embeddedStructType(inner);
			if (!ist?.fields?.has(field)) continue;
			if (!embeddedFieldName(sf)) continue;
			if (hasDirect(ist)) return [sf];
			const sub = this._embedPath(inner, field, depth + 1);
			if (sub && (!best || 1 + sub.length < best.length)) best = [sf, ...sub];
		}
		return best;
	},

	// PascalCase aliases of Web API methods (gl.ClearColor) map to the real camelCase member.
	_jsMemberName(expr) {
		const f = expr.field;
		const t = this._typeOf(expr.expr);
		if (f === "constructor" && t?._dtsType) return f;
		if (
			t?.kind === "named" &&
			WEB_PASCAL_ALIAS_TYPES.has(t.name) &&
			/^[A-Z]/.test(f) &&
			/[a-z]/.test(f)
		) {
			const camel = f[0].toLowerCase() + f.slice(1);
			if (t.underlying?.methods?.has(camel)) return camel;
		}
		return jsMemberName(f);
	},

	// ── Named non-struct types with methods: raw values, static dispatch ──

	// Type-info / zero-value factories for an instantiated generic named type.
	_namedTypeArgFactories(type, withId = false) {
		if (type?.kind !== "named" || !type.typeArgs?.length) return [];
		const generic =
			type._genericOf ?? this.checker?.types.get(type.name)?._generic;
		if (!generic?.typeParams?.length) return [];
		const tz = this._typeArgFactories(
			generic.typeParams,
			type.typeArgs,
			this._genericTypeNeedsTypeInfo(this.checker?.types.get(type.name)) ||
				type.typeArgs.some((t) => mentionsTypeParam(t)),
		);
		if (withId) {
			const id = instanceId(type.typeArgs, (t) => this._dynTypeName(t));
			if (id !== null) tz.push(JSON.stringify(id));
			else {
				const runtimeId = this._runtimeInstanceId(type.typeArgs);
				if (runtimeId) tz.push(runtimeId);
			}
		}
		return tz;
	},

	// Boxes a raw named value (or *T) entering an interface so dynamic dispatch works.
	_genNamedIfaceBox(js, type, isPtr) {
		const info = this._namedBoxInfo(type);
		if (!info) return js;
		const tz = this._namedTypeArgFactories(type, true);
		const tzArg = tz.length > 0 ? `, [${tz.join(", ")}]` : "";
		return isPtr
			? `new ${info.cls}$Ptr(${js}${tzArg})`
			: `new ${info.cls}(${js}${tzArg})`;
	},

	// Static target of `x.M` on a named non-struct type: its class and the
	// receiver argument (the { value } box for pointer receivers).
	_namedMethodTarget(sel) {
		const recvType = this._typeOf(sel.expr);
		const viaPtr = recvType?.kind === "pointer";
		const info = this._namedBoxInfo(viaPtr ? recvType.base : recvType);
		const method = info?.methods.get(sel.field);
		if (!method) return null;
		let recv;
		if (method._ptrRecv) {
			recv = viaPtr ? this.genExpr(sel.expr) : this._genAddressOfExpr(sel.expr);
		} else {
			recv = viaPtr
				? `${this.genExpr(sel.expr)}.value`
				: this.genExpr(sel.expr);
		}
		return {
			cls: info.cls,
			recv,
			byValue: !method._ptrRecv,
			recvType: viaPtr ? recvType.base : recvType,
		};
	},

	_namedMethodExprTarget(expr) {
		const namedExpr = this._namedMethodExprInfo(expr);
		if (namedExpr) {
			const t =
				this._typeOf(expr.expr)?.kind === "named"
					? this._typeOf(expr.expr)
					: this.checker?.types.get(expr.expr?.name);
			return { cls: namedExpr.cls, type: t, deref: false };
		}
		const rt = this.info?.methodExprRecvOf(this._infoNode(expr));
		if (rt?.kind !== "pointer") return null;
		const info = this._namedBoxInfo(rt.base);
		const method = info?.methods.get(expr.field);
		if (!method) return null;
		return { cls: info.cls, type: rt.base, deref: !method._ptrRecv };
	},

	_genTypeParamMethodRecv(tp, field, recvJs) {
		const factory = this._typeParamZeroFactory(tp.name);
		if (!factory) return null;
		this.useHelper("generics");
		const member = jsMemberName(field);
		const boxed = `__tbox(${factory}, ${recvJs})`;
		// `P(&v).M()` with `P interface{ *T; M() }`: a pointer to a boxed
		// type-parameter variable is the box, so reach the value it holds.
		return this._hasPointerTypeSet(tp)
			? `((__r) => typeof __r?.${member} === "function" ? __r : __r?.value)(${boxed})`
			: boxed;
	},

	_genTypeParamMethodExpr(rt, field) {
		const r = this._genTypeParamMethodRecv(rt, field, "recv");
		if (!r) return null;
		this.useHelper("nilCall");
		return `((recv, ...args) => __nilcall(${r}).${jsMemberName(field)}(...args))`;
	},

	// `T.M` method expression as a function value.
	_genMethodExprValue(expr) {
		const named = this._namedMethodExprTarget(expr);
		if (named) {
			const tz = this._namedTypeArgFactories(named.type);
			const tzPrefix = tz.length > 0 ? `${tz.join(", ")}, ` : "";
			if (named.deref) {
				this.useHelper("nilCall");
				return `((recv, ...args) => ${named.cls}.$${expr.field}(${tzPrefix}__nilcall(recv).value, ...args))`;
			}
			return tz.length > 0
				? `((...__a) => ${named.cls}.$${expr.field}(${tzPrefix}...__a))`
				: `${named.cls}.$${expr.field}`;
		}
		const rt = this.info?.methodExprRecvOf(this._infoNode(expr));
		const protoCls = this._ptrMethodProtoClass(rt, expr.field);
		if (protoCls) {
			this.useHelper("nilCall");
			const recv =
				rt.base.methods.get(expr.field)?._ptrRecv === false
					? "__nilcall(recv)"
					: "recv";
			return `((recv, ...args) => ${protoCls}.prototype.${jsMemberName(expr.field)}.call(${recv}, ...args))`;
		}
		if (this._isInterfaceType(rt)) {
			this.useHelper("nilCall");
			return `((recv, ...args) => __nilcall(recv).${jsMemberName(expr.field)}(...args))`;
		}
		if (rt?.kind === "typeParam") {
			const tp = this._genTypeParamMethodExpr(rt, expr.field);
			if (tp) return tp;
		}
		// An anonymous struct receiver gets the methods its embeds promote.
		const recv = this._withAnonMethods(rt, "recv", expr.field);
		return `((recv, ...args) => ${recv}.${jsMemberName(expr.field)}(...args))`;
	},

	// `x.M` used as a value: binds the receiver now, as Go does.
	_genNamedMethodValue(expr) {
		if (
			!this.info?.isMethodValue(this._infoNode(expr)) ||
			this._nodeFlag("callee", expr)
		)
			return undefined;
		const target = this._namedMethodTarget(expr);
		if (!target) return undefined;
		// A value receiver (a named array) is copied when the value is evaluated.
		const recv = target.byValue
			? this._cloneJs(target.recvType, target.recv)
			: target.recv;
		const tz = this._namedTypeArgFactories(target.recvType);
		const tzPrefix = tz.length > 0 ? `${tz.join(", ")}, ` : "";
		return `((__r) => (...__a) => ${target.cls}.$${expr.field}(${tzPrefix}__r, ...__a))(${recv})`;
	},

	_genAddressOfExpr(operand) {
		const synth = { kind: "UnaryExpr", op: "&", operand };
		this._setLocalType(synth, {
			kind: "pointer",
			base: this._typeOf(operand),
		});
		return this._genUnaryOrImportedAddr(synth);
	},

	// `T.M` method expression on a named non-struct type.
	_namedMethodExprInfo(sel) {
		const t =
			this._typeOf(sel.expr)?.kind === "named"
				? this._typeOf(sel.expr)
				: this.checker?.types.get(sel.expr?.name);
		const info = this._namedBoxInfo(t);
		return info?.methods.has(sel.field) ? info : null;
	},

	_genNamedMethodCall(expr) {
		const sel = expr.func;
		if (this.info?.isMethodExpr(this._infoNode(sel))) {
			const info = this._namedMethodExprInfo(sel);
			if (!info) return undefined;
			const t =
				this._typeOf(sel.expr)?.kind === "named"
					? this._typeOf(sel.expr)
					: this.checker?.types.get(sel.expr?.name);
			const tz = this._namedTypeArgFactories(t);
			const args = this._genCallArgs(expr);
			const allArgs = [...tz, ...(args ? [args] : [])].join(", ");
			return `${info.cls}.$${sel.field}(${allArgs})`;
		}
		const target = this._namedMethodTarget(sel);
		if (!target) return undefined;
		const tz = this._namedTypeArgFactories(target.recvType);
		const args = this._genCallArgs(expr);
		const allArgs = [...tz, target.recv, ...(args ? [args] : [])].join(", ");
		return `${target.cls}.$${sel.field}(${allArgs})`;
	},

	// `F[int]` as a value is a function that passes F its zero-value factories.
	_genInstantiationExpr(expr) {
		const fn = this.genExpr(expr.expr);
		const generic = this.info?.genericFnTypeOf(this._infoNode(expr));
		if (!generic || this._nodeFlag("callee", expr)) return fn;
		const { typeParams } = generic;
		const zeros = this._typeArgFactories(
			typeParams,
			this._typeArgsOf(expr),
			this._genericFnNeedsTypeInfo(generic),
		);
		return `((...a) => ${fn}(${zeros.join(", ")}, ...a))`;
	},

	_genCallArgs(expr) {
		if (this._isMultiForward(expr)) return `...${this.genExpr(expr.args[0])}`;
		return this._genCallArgList(expr).join(", ");
	},

	_genCallArgList(expr) {
		return expr.args.map((a, i) =>
			a._spread
				? this._genSpreadArg(expr, a)
				: a._boxTypeParam
					? this._genTypeParamBox(a)
					: this._callerCopiesArg(expr, i)
						? this.genValueExpr(a)
						: this.genExpr(a),
		);
	},

	// A type parameter operand of a Print-family fmt call (see
	// src/lower/fmt-formatters.js): a JS value does not know its Go type, so
	// the type argument boxes it as converting it to an `any` does.
	_genTypeParamBox(a) {
		// Boxed below: skip the boxing of a value entering an interface.
		const js = this._withNodeFlag("tpBoxing", a, () => this.genExpr(a));
		const tpf = this._typeParamZeroFactory(this._typeOf(a).name);
		return tpf ? `(${tpf}.b ?? ${tpf}.fb ?? ((__v) => __v))(${js})` : js;
	},

	// A direct call of a `//gofront:native` function: host code from the
	// registry, or null (declined, natives off, spread arguments) to call the
	// Go body.
	_genNativeCall(expr) {
		const native = this.info?.nativeOf(this._infoNode(expr));
		if (!this.natives || !native) return null;
		if (this._isMultiForward(expr) || expr.args.some((a) => a._spread))
			return null;
		const typeArgs =
			this._typeArgsOf(expr) ?? this._typeArgsOf(expr.func) ?? [];
		const js = jsNativeCall(native, this._genCallArgList(expr), typeArgs);
		const helpers = js !== null ? NATIVE_HELPERS.get(native) : undefined;
		if (helpers !== undefined)
			for (const h of [].concat(helpers)) this.useHelper(h);
		return js;
	},

	// `f(xs...)`: a Go-compiled variadic callee receives the slice itself in a
	// marker (its prologue unwraps it); other callees get a JS spread, where a
	// nil slice spreads to no operands as it does in Go.
	_genSpreadArg(call, arg) {
		const js = this.genExpr(arg);
		if (
			!this.info?.stdNameOf(this._infoNode(call.func)) &&
			this._calleeIsGoVariadic(call)
		)
			return `{ __sp: ${js} }`;
		return `...(${js} ?? [])`;
	},

	_calleeIsGoVariadic(call) {
		const f = call.func;
		if (this._typeOf(f)?._hostFunc === true) return false;
		if (f.kind === "Ident") {
			if (this.variadicFns?.has(f.name)) return true;
			// A local func value (closure or parameter) compiled from Go source.
			const imported =
				this.checker?._externalNames?.has(f.name) ||
				BROWSER_GLOBALS.has(f.name) ||
				[...(this.jsImports?.values() ?? [])].some((names) =>
					names.includes(f.name),
				);
			return (
				!imported &&
				this._typeOf(f)?.kind === "func" &&
				!!this._typeOf(f).variadic
			);
		}
		if (f.kind !== "SelectorExpr" || this.info?.isMethodExpr(this._infoNode(f)))
			return false;
		const recv = this._resolveRecvName(this._typeOf(f.expr));
		return !!recv && !!this.variadicFns?.has(`${recv}.${f.field}`);
	},

	// The kind of the underlying type of `t`; a type parameter stands for its
	// core type (`S ~[]E`).
	_refKind(t) {
		return (
			t?.kind === "named"
				? t.underlying
				: t?.kind === "typeParam"
					? this.checker?._coreType(t)
					: t
		)?.kind;
	},

	// Whether `e` reads (a part of) an array or struct whose storage a
	// whole-value store reached another way writes into in place (the
	// storage `_isStableStore` keeps): a value behind a pointer, a slice
	// element of a type some code points into (`_elemTypeShared`), or a
	// variable that other code may reach (`_rootMayBeShared`, a variable
	// some closure or the enclosing function writes into in place, or a
	// variable of another package).  A parameter or receiver the callee does
	// not copy would see such a store made during the call, or after it by
	// whatever keeps the value, so the caller passes a copy.
	_readsSharedStorage(e) {
		while (e) {
			if (e.kind === "ParenExpr") e = e.expr;
			else if (e.kind === "SelectorExpr") {
				if (this._typeOf(e.expr)?.kind === "namespace") return true;
				// A promoted field reached through an embedded pointer.
				e = this._explicitSelector(e);
				if (this._refKind(this._typeOf(e.expr)) === "pointer") return true;
				e = e.expr;
			} else if (e.kind === "IndexExpr") {
				if (e._mapValueType) return false;
				const k = this._refKind(this._typeOf(e.expr));
				if (k === "pointer") return true;
				if (k === "slice" && this._elemTypeShared(this._typeOf(e))) return true;
				e = e.expr;
			} else if (e.kind === "UnaryExpr") return e.op === "*";
			else if (e.kind === "Ident")
				// A field or element store (`x.A = …`, `arr[0] = …`) writes
				// into the variable's storage in place, including from a closure
				// the call runs or from an enclosing function's body: a
				// parameter aliasing it would see the store.
				return this._rootMayBeShared(e) || this._fnChainMutates(e.name);
			else return false;
		}
		return false;
	},

	// `x.M(…)` (or `p.M(…)`, receiving `*p`) with value receiver M on
	// storage that a store may write in place (`_readsSharedStorage`): M
	// gets a copy of `x`, made before the arguments are evaluated, as Go
	// does.  The copy stands where the receiver is read, which JS evaluates
	// before the arguments, so an `await` among them stays in the enclosing
	// function.
	_genSharedRecvCall(expr) {
		const sel = expr.func;
		if (
			sel?.kind !== "SelectorExpr" ||
			this.info?.isMethodExpr(this._infoNode(sel)) ||
			this._typeOf(sel)?._ptrRecv !== false ||
			sel.expr._recvCopy
		)
			return null;
		const operand = this._valueRecvOperand(sel.expr, sel.field);
		if (
			!operand ||
			!this._aggregateBase(this._typeOf(operand)) ||
			(!this._readsSharedStorage(operand) &&
				!this._calleeWritesSliceElemOf(expr, operand))
		)
			return null;
		// A synthetic operand whose JS is the copy itself.
		const copy = this._cloneJs(this._typeOf(operand), this.genExpr(operand));
		const recv = this._setLocalType(
			{ kind: "Ident", name: `(${copy})`, _recvCopy: true },
			this._typeOf(operand),
		);
		return this.genCall(
			this._derive(expr, { func: this._derive(sel, { expr: recv }) }),
		);
	},

	// The receiver that value method `name` selected on `x` gets: `*x` for a
	// pointer `x`, and the embedded value that declares the method when
	// `x`'s struct promotes it (`x.In`, `*x.P`).  Null when the declaring
	// method has a pointer receiver (reached through an embedded pointer).
	_valueRecvOperand(x, name) {
		let operand = this._derefOperand(x);
		for (let depth = 0; depth < 16; depth++) {
			const st = this._underlyingOf(this._typeOf(operand));
			const source =
				st?.kind === "struct"
					? promotedMethods.get(st)?.get(name)?.source
					: null;
			if (!source) return operand;
			const declares = (sf) => {
				const u = this._underlyingOf(sf.type);
				const ist = this._underlyingOf(
					u?.kind === "pointer" ? u.base : sf.type,
				);
				return (
					ist?.methods?.get(name) === source ||
					promotedMethods.get(ist)?.get(name)?.source === source
				);
			};
			const f = (st._structFields ?? []).find(
				(sf) => sf.embedded && declares(sf),
			);
			if (!f) return source._ptrRecv ? null : operand;
			if (source._ptrRecv) return null;
			operand = this._embeddedOperand(operand, f);
		}
		return operand;
	},

	// A callee copies its mutated array and struct parameters on entry, except
	// when the parameter is a type parameter (generics are erased in JS) or
	// part of a variadic rest array.  For those the caller passes aggregate
	// (array and struct) arguments as copies.
	_callerCopiesArg(expr, i) {
		const argT = this._typeOf(expr.args[i]);
		if (!this._aggregateBase(argT) && !this._typeParamClone(argT, ""))
			return false;
		if (this._calleeIsBrowserApi(expr)) return false;
		let ft = this._typeOf(expr.func) ?? this._typeOf(expr.func?.expr);
		if (ft?.kind === "generic") ft = ft.underlying;
		// A dynamic call (a method of an `any` value) calls JavaScript.
		if (ft?.kind !== "func") return false;
		if (this._readsSharedStorage(expr.args[i])) return true;
		if (this._calleeWritesSliceElem(expr, i)) return true;
		const params = ft.params ?? [];
		if (ft.variadic && i >= params.length - 1) return true;
		return params[i]?.kind === "typeParam";
	},

	// `fw(xs[0], xs)` (or `xs[0].show(xs)`) where the callee writes into a
	// slice element of the argument's element type (`xs[0].A = 9`, `xs[0] = …`,
	// `xs[0].Set(9)`, or through a helper/closure): the element's storage is
	// shared with the slice the callee holds — its entry copy of the slice is
	// shallow, as Go's slices are — and the argument would alias it, so the
	// caller passes a copy.
	_calleeWritesSliceElem(expr, i) {
		return this._calleeWritesSliceElemOf(expr, expr.args[i]);
	},

	_calleeWritesSliceElemOf(expr, operand) {
		const key = this._sliceElemKeyOf(operand);
		if (!key) return false;
		const bodies = this._calleeBodiesOf(expr);
		// The callee is unknown — a parameter, a call-bound local, an interface
		// or field callee, a dispatch on a type parameter: it may write the
		// element's storage, so the caller passes a copy.
		if (bodies === null) return true;
		// A bundled package's member body is declared in another package: the
		// calls inside it name that package's scope, not this one's.
		const foreign = this._isImportedCallee(expr);
		const visited = new Set();
		return bodies.some((body) =>
			this._bodyWritesSliceElem(body, key, visited, foreign),
		);
	},

	// Element type key if `e` addresses a slice element (directly or through
	// parentheses, field selectors, or array indexing), else null.
	_sliceElemKeyOf(e) {
		for (; e; ) {
			if (e.kind === "ParenExpr" || e.kind === "SelectorExpr") e = e.expr;
			else if (e.kind === "IndexExpr") {
				if (!e._mapValueType && this._refKind(this._typeOf(e.expr)) === "slice")
					return elementTypeKey(this._typeOf(e));
				e = e.expr;
			} else break;
		}
		return null;
	},

	// Candidate bodies of the callee of `expr`: a FuncLit IIFE, local closure
	// bindings (all assignments in scope, so reassignments are covered), a
	// method value or method expression on a concrete type, else a top-level
	// function, method, package-level `var` FuncLit or package-level method
	// value by name (`Type.Name`).  Null when the callee is unknown — a
	// parameter, a call-bound local, an interface or field callee, a dispatch
	// on a type parameter, or an import whose body this package does not hold:
	// it may write the element's storage, so the caller decides as if it did.
	// An empty array means a callee with no body to write through.
	_calleeBodiesOf(expr) {
		let f = expr.func;
		while (f?.kind === "ParenExpr") f = f.expr;
		if (!f) return [];
		if (f.kind === "FuncLit") return f.body ? [f.body] : [];
		if (f.kind === "Ident") {
			const locals = this._localFuncLitBodies(f.name);
			if (locals.length > 0) return locals;
			const top = this._fnBodies?.get(f.name);
			return top ? [top] : null;
		}
		if (f.kind !== "SelectorExpr") return null;
		// A method expression (`T.fw`, `(*T).fw`) names the method on its
		// receiver type directly.
		const b = this.info?.isMethodExpr(this._infoNode(f))
			? this._methodBodyOn(
					this.info?.methodExprRecvOf(this._infoNode(f)),
					f.field,
				)
			: this._methodBodyOn(this._typeOf(f.expr), f.field);
		if (b) return [b];
		// A bundled local package's member: its body is declared where the
		// package is, and this package walks it as an imported body.  A
		// standard-library or `.d.ts` member has no GoFront body to walk; the
		// existing policy treats its calls as writing nothing.
		if (this._typeOf(f.expr)?.kind === "namespace") {
			if (this._isBundledQualifier(f.expr)) {
				const body = this._importedMemberBody(this._typeOf(f.expr), f.field);
				return body ? [body] : null;
			}
			return [];
		}
		return null;
	},

	// The body of method `name` on receiver type `recvType`: `Type.Name` when
	// `recvType` declares the method, else the body of the embedded type that
	// declares it when `recvType`'s struct promotes the method (at any depth,
	// through embedded pointers).  Null when nothing is declared on a concrete
	// type: an interface, a type parameter or an unknown receiver dispatches
	// when the value runs, so nothing is decided.
	_methodBodyOn(recvType, name) {
		const recv = this._resolveRecvName(recvType);
		const direct = recv ? this._fnBodies?.get(`${recv}.${name}`) : null;
		if (direct) return direct;
		for (const st of this._promotionSources(recvType)) {
			const source = promotedMethods.get(st)?.get(name)?.source;
			const decl = source?._methodDecl;
			const body = decl
				? (this._fnBodies?.get(`${decl.recvType.name}.${name}`) ?? null)
				: null;
			if (body) return body;
		}
		return null;
	},

	// The struct objects whose promotion record can name a method selected on
	// `recvType`: its own underlying struct (derefed through pointers), and —
	// for a generic instance — its generic declaration's base underlying,
	// whose record survives: an instance's own record can be empty because its
	// methods map holds substituted copies of the promoted methods, which the
	// checker's pass reads as the struct declaring them itself.
	_promotionSources(recvType) {
		const out = [];
		let u = this._underlyingOf(recvType);
		if (u?.kind === "pointer") u = this._underlyingOf(u.base);
		if (u?.kind === "struct") out.push(u);
		const declName = recvType?._genericOf?.declNode?.name;
		const gen = declName ? this.checker?.types?.get(declName) : null;
		if (gen && gen !== recvType) {
			const base = this._underlyingOf(gen);
			if (base?.kind === "struct" && !out.includes(base)) out.push(base);
		}
		return out;
	},

	// True when `name` is written into in place by the current function's body
	// or by an enclosing function's body: at a call site inside a nested
	// closure the store may live in an outer function, so the walk continues
	// up the `_fnCtx` chain (as `_fnMutates` does for `addrOnly`), stopping
	// where `name` is shadowed by the current function's own declaration or
	// parameter.
	_fnChainMutates(name) {
		if (this._fnMutates(name)) return true;
		const ctx = this._fnCtx;
		if (!ctx?.parent || ctx.ownParams?.has(name) || declaresVar(ctx.body, name))
			return false;
		const saved = this._fnCtx;
		this._fnCtx = ctx.parent;
		try {
			return this._fnChainMutates(name);
		} finally {
			this._fnCtx = saved;
		}
	},

	// Bodies of the FuncLit, method value or method expression bound to `name`
	// by `:=`, `=` or a local `var` in the current function's body (or outer
	// unshadowed functions).  `resolving` tracks names mid-resolution up the
	// right-hand-side chain so cycles do not loop.
	_localFuncLitBodies(name, resolving = new Set()) {
		const ctx = this._fnCtx;
		if (!ctx) return [];
		const found = this._funcLitBodiesBoundIn(ctx.body, name, resolving);
		// A call site in a nested closure can call a closure its enclosing
		// function binds: walk up the chain like `_fnMutates` does for
		// `addrOnly`, stopping where `name` is shadowed here.
		if (!ctx.parent || ctx.ownParams?.has(name) || declaresVar(ctx.body, name))
			return found;
		const saved = this._fnCtx;
		this._fnCtx = ctx.parent;
		try {
			return [...found, ...this._localFuncLitBodies(name, resolving)];
		} finally {
			this._fnCtx = saved;
		}
	},

	_nodeBoundBodies(node, name, resolving) {
		if (node.kind === "DefineStmt" || node.kind === "AssignStmt") {
			const k = node.lhs?.findIndex(
				(l) => l.kind === "Ident" && l.name === name,
			);
			return k >= 0
				? this._boundRhsBodies(node.rhs?.[k], new Set([...resolving, name]))
				: [];
		}
		if (node.kind !== "VarDecl") return [];
		const out = [];
		for (const entry of node.decls ?? []) {
			const k = entry.names?.indexOf(name) ?? -1;
			if (k >= 0) {
				out.push(
					...this._boundRhsBodies(
						entry.value?.[k],
						new Set([...resolving, name]),
					),
				);
			}
		}
		return out;
	},

	_funcLitBodiesBoundIn(body, name, resolving = new Set()) {
		const found = [];
		const visit = (node) => {
			if (!node || typeof node !== "object") return;
			if (Array.isArray(node)) {
				for (const n of node) visit(n);
				return;
			}
			found.push(...this._nodeBoundBodies(node, name, resolving));
			forEachChild(node, visit);
		};
		visit(body);
		return found;
	},

	// Bodies a `:=`, `=` or `var` right-hand side `rhs` binds: a FuncLit, a
	// method value or method expression on a concrete type, or — when the side
	// names another function-typed binding (`mv2 := mv`, `var h = mv`) — that
	// binding's bodies, following the chain through enclosing functions like a
	// callee name does; a name with no local binding falls back to a
	// package-level function, method or collected `var` (`m := pf`).
	_boundRhsBodies(rhs, resolving) {
		while (rhs?.kind === "ParenExpr") rhs = rhs.expr;
		if (!rhs) return [];
		if (rhs.kind === "FuncLit") return rhs.body ? [rhs.body] : [];
		const mv = this._methodValueBody(rhs);
		if (mv) return [mv];
		if (rhs.kind === "Ident" && !resolving.has(rhs.name)) {
			const locals = this._localFuncLitBodies(rhs.name, resolving);
			if (locals.length > 0) return locals;
			const top = this._fnBodies?.get(rhs.name);
			return top ? [top] : [];
		}
		return [];
	},

	_callWritesSliceElem(node, key, visited, foreign) {
		const sel = node.func;
		if (
			sel?.kind === "SelectorExpr" &&
			!this.info?.isMethodExpr(this._infoNode(sel)) &&
			this._typeOf(sel)?._ptrRecv === true &&
			this._lhsWritesSliceElem([sel.expr], key)
		)
			return true;
		// Inside an imported body the callee names that package's scope, which
		// this package does not hold; only what is decided without it counts.
		if (foreign) return this._foreignCallWrites(node.func, key, visited);
		const bodies = this._calleeBodiesOf(node);
		if (bodies === null) return true;
		const nestedForeign = this._isImportedCallee(node);
		return bodies.some((body) =>
			this._bodyWritesSliceElem(body, key, visited, nestedForeign),
		);
	},

	// True when any assignment, `++`/`--`, pointer-receiver method call on a
	// slice element, or transitive call in `body` writes into a slice element
	// whose type prints as `key` (a type built from a type parameter matches
	// any key, as `_elemTypeShared` does).
	_bodyWritesSliceElem(body, key, visited = new Set(), foreign = false) {
		if (!body || visited.has(body)) return false;
		visited.add(body);
		let hit = false;
		const visit = (node) => {
			if (hit || !node || typeof node !== "object") return;
			if (Array.isArray(node)) {
				for (const n of node) visit(n);
				return;
			}
			if (
				(node.kind === "AssignStmt" || node.kind === "IncDecStmt") &&
				this._lhsWritesSliceElem(
					node.kind === "AssignStmt" ? node.lhs : [node.expr],
					key,
				)
			) {
				hit = true;
				return;
			}
			if (
				node.kind === "CallExpr" &&
				this._callWritesSliceElem(node, key, visited, foreign)
			) {
				hit = true;
				return;
			}
			forEachChild(node, visit);
		};
		visit(body);
		return hit;
	},

	// True when one of the `lhs` paths goes through a slice element of a type
	// printing as `key` (`xs[0]`, `xs[0].A`, `xs[0].B.C`).
	_lhsWritesSliceElem(lhs, key) {
		return lhs?.some((l) => {
			const k = this._sliceElemKeyOf(l);
			return Boolean(k && (k === "*" || key === "*" || k === key));
		});
	},

	// The body of a bundled package's exported member `field`, which this
	// package imports: a plain function carries its declaration on the type
	// (`_decl`), a generic function on its wrapper (`declNode`).  Null when the
	// member is not a function or its body is not here.
	_importedMemberBody(ns, field) {
		const m = ns.members?.[field];
		if (!m) return null;
		const decl = m.kind === "generic" ? m.declNode : m._decl;
		return decl?.body ?? null;
	},

	// True when `expr`'s callee is a member of a bundled local package, so its
	// body is declared in another package and the calls inside it name that
	// package's scope, not this one's.
	_isImportedCallee(expr) {
		let f = expr.func;
		while (f?.kind === "ParenExpr") f = f.expr;
		return f?.kind === "SelectorExpr" && this._isBundledQualifier(f.expr);
	},

	// A call inside an imported package's body.  Its callee names that package's
	// scope, which this package does not hold, so only what is decided without
	// it counts: a Go-source stdlib or `.d.ts` member writes nothing (the
	// existing policy), a bundled package this package also imports is resolved
	// and walked the same way, and anything else — a local name, a method on
	// that package's types, a package it imports that this one does not — may
	// write.
	_foreignCallWrites(func, key, visited) {
		let f = func;
		while (f?.kind === "ParenExpr") f = f.expr;
		if (f?.kind !== "SelectorExpr") return true;
		if (this.info?.stdNameOf(this._infoNode(f))) return false;
		const ns = this._typeOf(f.expr);
		if (ns?.kind === "namespace" && this._isBundledQualifier(f.expr)) {
			const body = this._importedMemberBody(ns, f.field);
			if (!body) return true;
			return this._bodyWritesSliceElem(body, key, visited, true);
		}
		return true;
	},

	// A call of a browser API the `gofront/*` declarations type: a global
	// (`alert`), or a method of a value of a declared interface or class
	// (`console.log`, `el.classList.add`). Its callee is JavaScript, so it has no
	// rest array or type parameter to protect from the caller's aggregates.
	_calleeIsBrowserApi(call) {
		const f = call.func;
		// A stored one (`fn := console.log; fn(x)`) is still JavaScript.
		if (this._typeOf(f)?._hostFunc === true) return true;
		if (f.kind === "Ident")
			return BROWSER_GLOBALS.has(f.name) && !this.variadicFns?.has(f.name);
		if (f.kind !== "SelectorExpr" || this.info?.isMethodExpr(this._infoNode(f)))
			return false;
		return this._typeOf(f.expr)?._dtsType === true;
	},

	_genPointerSelectorField(expr, base) {
		if (this._isStructPointerType(this._typeOf(expr.expr))) {
			// Strict mode: a field of a nil struct pointer panics as in Go.
			const recv =
				this.strict &&
				!this.info?.isMethodValue(this._infoNode(expr)) &&
				!expr._nonNil
					? this._genNilChecked(base)
					: base;
			const sel = `${recv}${this._promotedPath(expr)}.${jsMemberName(expr.field)}`;
			if (
				this.info?.isMethodValue(this._infoNode(expr)) &&
				!this._nodeFlag("callee", expr)
			) {
				// `p.M` with a value receiver binds a copy of `*p` now.
				if (this.info?.isDerefRecv(this._infoNode(expr))) {
					const copy = this._withAnonMethods(
						this._typeOf(expr.expr).base,
						this._cloneJs(
							this._typeOf(expr.expr).base,
							this.strict ? this._genNilChecked(base) : base,
						),
						expr.field,
					);
					return `((__r) => __r.${jsMemberName(expr.field)}.bind(__r))(${copy})`;
				}
				// A pointer receiver may be nil: bind through the prototype so
				// `s.M` on a nil pointer does not read `.M` off null.
				const protoCls = this._ptrMethodProtoClass(
					this._typeOf(expr.expr),
					expr.field,
					expr,
				);
				if (protoCls)
					return `${protoCls}.prototype.${jsMemberName(expr.field)}.bind(${base})`;
				return `${sel}.bind(${base})`;
			}
			return sel;
		}
		const sel = `${base}.value.${jsMemberName(expr.field)}`;
		if (
			this.info?.isMethodValue(this._infoNode(expr)) &&
			!this._nodeFlag("callee", expr)
		)
			return `${sel}.bind(${base}.value)`;
		return sel;
	},

	_genIndexExpr(expr) {
		const exprType = this._typeOf(expr.expr);
		const wrapField = this._namedWrapperField(exprType, expr.expr);
		const base = wrapField
			? `${this.genExpr(expr.expr)}.${wrapField}`
			: this.genExpr(expr.expr);
		let idx = this.genExpr(expr.index);
		if (expr._mapValueType) {
			if (!this._tagged(this._lvalues, expr))
				return this._genMapIndexExpr(expr, base, idx);
			// Every assignment site emits the store as a `__mset` call
			// (statements.js); this plain form is only a fallback.
			return `${base}[${idx}]`;
		}
		idx = this._asIndexNumber(idx, this._typeOf(expr.index));
		const checked = this._genStrictIndex(expr, base, idx);
		if (checked) return checked;
		if (this._isStringExprType(exprType) && !this._tagged(this._lvalues, expr))
			return `${base}.charCodeAt(${idx})`;
		return `${base}[${idx}]`;
	},

	// `p` for a field access `p.F`, panicking with Go's message when nil.
	_genNilChecked(base) {
		this.useHelper("nilCall");
		return `__nilcall(${base})`;
	},

	// Strict mode: `xs[i]` on a slice, array or string with Go's bounds check
	// (null when no check applies).  Reads of slices and arrays use `__at`;
	// lvalues and string reads use `base[__ix(base, i)]`, binding `base` to
	// `__lv` first when evaluating it twice could repeat a call.
	_genStrictIndex(expr, base, idx) {
		if (!this.strict || expr._inBounds) return null;
		const t = this._typeOf(expr.expr);
		const u = t?.kind === "named" ? t.underlying : t;
		const isStr = this._isStringExprType(t);
		if (!isStr && u?.kind !== "slice" && u?.kind !== "array") return null;
		this.useHelper("bounds");
		if (!this._tagged(this._lvalues, expr) && !isStr)
			return `__at(${base}, ${idx})`;
		const once = this._hasCallExpr(expr.expr);
		const obj = once ? `(__lv = ${base})` : base;
		const at = `__ix(${once ? "__lv" : base}, ${idx})`;
		return this._tagged(this._lvalues, expr)
			? `${obj}[${at}]`
			: `${obj}.charCodeAt(${at})`;
	},

	_genMapIndexExpr(expr, base, idx) {
		const zero = this.zeroValueForType(expr._mapValueType);
		if (this._hasCallExpr(expr.expr) || this._hasCallExpr(expr.index))
			return `((__m, __k) => __m?.[__k] ?? ${zero})(${base}, ${idx})`;
		return `(${base}?.[${idx}] ?? ${zero})`;
	},

	_isStringExprType(exprType) {
		const t = exprType?.kind === "named" ? exprType.underlying : exprType;
		return (
			(t?.kind === "basic" && t.name === "string") ||
			(t?.kind === "untyped" && t.base === "string")
		);
	},

	_genSliceExpr(expr) {
		const base = this.genExpr(expr.expr);
		const lo = expr.low
			? this._asIndexNumber(this.genExpr(expr.low), this._typeOf(expr.low))
			: "0";
		const hi = expr.high
			? this._asIndexNumber(this.genExpr(expr.high), this._typeOf(expr.high))
			: "undefined";
		if (this._isStringExprType(this._typeOf(expr.expr))) {
			// `both` packages panic on bad bounds; `js` packages keep `slice`.
			if (this.strict) {
				this.useHelper("sslice");
				return `__sslice(${base}, ${lo}${expr.high ? `, ${hi}` : ""})`;
			}
			return expr.high ? `${base}.slice(${lo}, ${hi})` : `${base}.slice(${lo})`;
		}
		// `b[:]`, `b[0:]` and `a[:]` have the operand's length and capacity:
		// the result is the operand itself.  Other bounds make a view sharing
		// the backing store (`__slice`, which checks the bounds against cap).
		const zeroLow =
			!expr.low ||
			Number(this.info?.constOf(this._infoNode(expr.low))?.v) === 0;
		if (zeroLow && !expr.high && !expr.max) return base;
		this.useHelper("slice");
		// `x = x[lo:hi]` (see `_markSelfReslice`) copies a plain array when
		// the result stays within `len(x)`; typed arrays always share.
		if (
			this._tagged(this._selfReslices, expr) &&
			!isTypedArraySlice(this._typeOf(expr.expr))
		)
			return `__reslice(${base}, ${lo}, ${hi})`;
		const max = expr.max
			? `, ${this._asIndexNumber(this.genExpr(expr.max), this._typeOf(expr.max))}`
			: "";
		// An array (or array pointer) is a JS array like a slice: the flag
		// makes a failed bounds check word its limit as a length.
		if (this._isArrayOperand(this._typeOf(expr.expr)))
			return `__slice(${base}, ${lo}, ${hi}${max || ", undefined"}, 1)`;
		return `__slice(${base}, ${lo}, ${hi}${max})`;
	},

	_isArrayOperand(t) {
		let u = this._underlyingOf(t);
		if (u?.kind === "pointer") u = this._underlyingOf(u.base);
		return u?.kind === "array";
	},

	_genFuncLit(expr) {
		const params = this._paramNames(expr.params).join(", ");
		const asyncPrefix = expr.async ? "async " : "";
		const saved = this.out;
		const prevBoxed = this._boxedVars;
		const prevBoxedTp = this._boxedTypeParams;
		this._boxedVars = new Set(prevBoxed); // inherit parent's boxed vars (closures)
		this._boxedTypeParams = new Map(prevBoxedTp);
		// The enclosing function's scan already walked this body and added
		// everything it found to the inherited sets; only a literal no scan
		// covered — one outside any function, a package-level var's for
		// instance — needs its own walk.
		if (!this._coveredLitBodies.has(expr.body))
			this._scanAddressTaken(expr.body);
		this.out = [];
		this._withFnCtx(
			expr.body,
			() =>
				this.indented(() => {
					this._emitParamCopies(expr.params);
					this._withNamedReturns(expr, () =>
						this._withOwnFlags(expr, () => this._genBody(expr.body, expr)),
					);
				}),
			expr.params.map((p) => p.name),
		);
		const body = this.out.join("\n");
		this.out = saved;
		this._boxedVars = prevBoxed;
		this._boxedTypeParams = prevBoxedTp;
		return `${asyncPrefix}function(${params}) {\n${body}\n${"  ".repeat(this.indent)}}`;
	},

	_genTypeAssertExpr(expr) {
		const src = this.genExpr(expr.expr);
		// The operand appears in both the check and the result; hoist calls so
		// they run once.
		const hoist = this._hasCallExpr(expr.expr);
		const val = hoist ? "__v" : src;
		const check = this._typeCheckExpr(expr.type, val);
		const wrap = (body) => (hoist ? `((__v) => ${body})(${src})` : body);
		// Named non-struct values sit in interfaces as boxes; the asserted value is raw.
		const out = this._assertedValueJs(expr.type, val);
		if (!expr._commaOk) {
			// plain assertion: panic if check fails (matches Go behavior)
			if (check === "true") return src; // can't check at runtime — pass through
			this.useHelper("ifaceBox");
			return wrap(
				`(${check} ? ${out} : (() => { throw ${this._typeAssertFailJs(expr, val)}; })())`,
			);
		}
		// comma-ok: emit [value-or-zero, runtimeTypeCheck]; an asserted struct,
		// array or type-parameter value is a copy of the boxed value.
		const zero = this.zeroValueForTypeNode(expr.type);
		const valT = this._typeFromNode(expr.type);
		const okOut = this._copyValueJs(valT, out);
		return wrap(`(${check} ? [${okOut}, true] : [${zero}, false])`);
	},

	// The error a failed `x.(T)` throws: Go's `interface conversion: ...` text
	// naming the static interface type, the dynamic type and the target.
	_typeAssertFailJs(expr, val) {
		const target = this._typeOf(expr);
		const u = this._underlyingOf(target);
		const methods =
			u?.kind === "interface" ? [...(u.methods?.keys() ?? [])] : [];
		const tName = this._assertTypeName(target) ?? goTypeName(expr.type);
		const src = this._assertTypeName(this._typeOf(expr.expr)) ?? "interface {}";
		return `__tafail(${JSON.stringify(src)}, ${val}, ${JSON.stringify(tName)}, ${methods.length ? JSON.stringify(methods.sort()) : "null"})`;
	},

	// Go's spelling of the static type in a failed assertion message; null for
	// `any` (`interface {}`).
	_assertTypeName(t) {
		if (!t || isAny(t)) return null;
		return t.name === "error" ? "error" : goTypeName(t);
	},

	// `csv.ParseError` names the class of the bundled Go-source package type.
	// Declaration-package (`.d.ts`) namespaces are host interfaces, never Go
	// structs, even when a Go struct in the build shares the unqualified name.
	_qualifiedStructName(name) {
		if (!name.includes(".") || this.structNames.has(name)) return name;
		const t = this.checker?.types.get(name);
		if (!t || t.kind === "namespace" || t._dtsType) return name;
		const cls = t.name;
		return cls && this.structNames.has(cls) ? cls : name;
	},

	_simdCheckExpr(name, val) {
		// The type's kind, never its name: a local package may declare its own
		// F32x4, whose values are not vectors.
		const t = this.checker?.types.get(name);
		const u = t?.kind === "named" ? t.underlying : t;
		if (u?.kind !== "simd") return null;
		if (u.simd === "Mask32x4")
			return `(Array.isArray(${val}) && ${val}.length === 4 && typeof ${val}[0] === "boolean")`;
		return `(Array.isArray(${val}) && ${val}.length === 4 && typeof ${val}[0] === "number")`;
	},

	_typeNameCheckExpr(typeName, val) {
		// A type parameter: the instantiated type's test travels with its factory.
		const factory = this._typeParamZeroFactory(typeName);
		if (factory) return `(${factory}?.is?.(${val}) ?? true)`;
		const name = this._qualifiedStructName(typeName);
		// int64 and uint64 share the BigInt: a value out of int64's range can
		// only be a uint64.
		if (name === "int64")
			return `(typeof ${val} === "bigint" && ${val} >= -9223372036854775808n && ${val} <= 9223372036854775807n)`;
		if (name === "uint64")
			return `(typeof ${val} === "bigint" && ${val} >= 0n)`;
		// Integer types share the JS number with the floats: only a whole
		// number is one, so a fraction or -0 in an `any` falls through to float64.
		if (INT_TYPE_NAMES.has(name))
			return `(Number.isSafeInteger(${val}) && !Object.is(${val}, -0))`;
		if (TYPEOF_NUMBER_NAMES.has(name)) return `typeof ${val} === "number"`;
		if (name === "complex128" || name === "complex64") {
			this.useHelper("ifaceBox");
			// complex128 is the untagged shape; complex64 carries its tag.
			return `__isty(${val}, ${name === "complex64" ? '"complex64"' : '""'}, "complex")`;
		}
		if (name === "string") return `typeof ${val} === "string"`;
		if (name === "bool") return `typeof ${val} === "boolean"`;
		if (name === "nil") return `${val} === null`;
		if (name === "any") return `(${val} != null)`;
		const simd = this._simdCheckExpr(name, val);
		if (simd) return simd;
		if (name === "error") {
			this.useHelper("ifaceBox");
			return `(typeof ${val} === "object" && ${this._ifaceMethodCheck(val, ["Error"])})`;
		}
		if (this.structNames.has(name))
			return `(${val} instanceof ${jsClassName(name)} && ${val}.__p !== true)`;
		const named = this.checker?.types.get(name);
		const namedInfo = this._namedBoxInfo(named);
		if (namedInfo) return `(${val} instanceof ${namedInfo.cls})`;
		// User-declared interfaces (and aliases to any/interfaces): check the
		// dynamic value is non-nil and has every method.
		const under = this._underlyingOf(named);
		if (isAny(under)) return `(${val} != null)`;
		if (under?.kind === "interface" && name !== "error")
			return this._ifaceMethodCheck(
				val,
				[...(under.methods?.keys() ?? [])],
				this._unwrapIsMulti(under.methods?.get("Unwrap")),
			);
		const fnTag = this._taggedFuncTagExpr(named);
		if (fnTag) {
			this.useHelper("ifaceBox");
			return `__isty(${val}, ${fnTag}, "namedfunc")`;
		}
		if (named?.kind === "func") {
			this.useHelper("ifaceBox");
			return `__isty(${val}, ${JSON.stringify(this._dynTypeName(named))}, "func")`;
		}
		if (this._isNamedComposite(named)) {
			this.useHelper("ifaceBox");
			return `__isty(${val}, ${JSON.stringify(name)}, "named")`;
		}
		// An alias of an anonymous struct: match its dynamic type tag (`__t`),
		// just like an explicit `struct{...}` assertion, so `*AS` is not `AS`.
		if (named?.kind === "struct") {
			this.useHelper("ifaceBox");
			return `__isty(${val}, ${JSON.stringify(this._dynTypeName(named))}, "struct", null, 0)`;
		}
		return "true"; // unknown type — can't check at runtime
	},

	_ifaceLiteralCheckExpr(typeNode, val) {
		const own = this._ifaceMethodCheck(
			val,
			(typeNode.methods ?? []).map((m) => m.name),
			this._unwrapIsMulti(
				(typeNode.methods ?? []).find((m) => m.name === "Unwrap"),
			),
		);
		if (!typeNode.embeds?.length) return own;
		const checks = [
			own,
			...typeNode.embeds.map((e) => this._typeCheckExpr(e, val)),
		].filter((c) => c !== "true");
		return `(${checks.join(" && ")})`;
	},

	// Anonymous interfaces and pointers to named non-struct types; null otherwise.
	_namedOrIfaceCheckExpr(typeNode, val) {
		if (typeNode.kind === "InterfaceType")
			return this._ifaceLiteralCheckExpr(typeNode, val);
		if (typeNode.kind === "PointerType" && typeNode.base?.kind === "TypeName") {
			const info = this._namedBoxInfo(
				this.checker?.types.get(typeNode.base.name),
			);
			if (info) return `(${val} instanceof ${info.cls}$Ptr)`;
		}
		return null;
	},

	// `Unwrap() []error` (errors.Join) and `Unwrap() error` share a name: the
	// JS function of a multi-error `Unwrap` is tagged `__multi`.  `method` is
	// a func type or an interface method AST; null when there is no `Unwrap`.
	_unwrapIsMulti(method) {
		if (!method) return null;
		const ret = method.returnType ?? method.returns?.[0];
		const u = ret?.kind === "named" ? ret.underlying : ret;
		return u?.kind === "slice" || u?.kind === "SliceType";
	},

	_ifaceMethodCheck(val, methodNames, multiUnwrap = null) {
		const checkScalar = this.target === "both" || this.target === "wasm";
		this.useHelper("ifaceBox");
		// `__hasm` reads the members under a guard: an opaque cross-origin
		// window throws on any property read and has none.
		const pairs = methodNames.map((m) => [m, jsMemberName(m)]);
		const mu = methodNames.includes("Unwrap") ? multiUnwrap : null;
		return `__hasm(${val}, ${JSON.stringify(pairs)}, ${mu}, ${checkScalar})`;
	},

	// The value an assertion to `typeNode` yields: raw, unboxed from the
	// interface's box for a named non-struct type (known only at run time
	// for a type parameter).
	_assertedValueJs(typeNode, val) {
		if (this._isNamedBoxTypeNode(typeNode)) return `${val}.__gfUnbox()`;
		// The box of a complex64 carries its type tag: the value leaves it.
		if (typeNode?.kind === "TypeName" && typeNode.name === "complex64")
			return `((__c) => ({ re: __c.re, im: __c.im }))(${val})`;
		if (
			this._isStructPtrTypeNode(typeNode) ||
			(typeNode?.kind === "PointerType" && this._assertTypeOf(typeNode))
		) {
			this.useHelper("ifaceBox");
			return `__unnil(${val})`;
		}
		if (
			this._assertTypeOf(typeNode)?.kind === "slice" ||
			this._isNamedSliceTypeNode(typeNode) ||
			this._isFuncAssertTypeNode(typeNode)
		) {
			// A nil slice or func in an interface is a tagged sentinel.
			this.useHelper("ifaceBox");
			return `__unnil(${val})`;
		}
		const factory =
			typeNode?.kind === "TypeName"
				? this._typeParamZeroFactory(typeNode.name)
				: null;
		if (factory) {
			this.useHelper("ifaceBox");
			return `(${factory}?.u ? ${val}.__gfUnbox() : ${factory}?.k === "iface" ? ${val} : __unnil(${val}))`;
		}
		return val;
	},

	// A type node denoting a func type (unnamed, defined, alias, or generic).
	_isFuncAssertTypeNode(typeNode) {
		if (
			typeNode?.kind === "FuncType" ||
			this._underlyingOf(this._assertTypeOf(typeNode))?.kind === "func"
		)
			return true;
		if (typeNode?.kind !== "TypeName") return false;
		const named = this.checker?.types.get(
			this._qualifiedStructName(typeNode.name),
		);
		return this._underlyingOf(named)?.kind === "func";
	},

	// A type name that denotes a defined slice type (`type S []int`).
	_isNamedSliceTypeNode(typeNode) {
		if (typeNode?.kind !== "TypeName") return false;
		const named = this.checker?.types.get(typeNode.name);
		return (
			this._isNamedComposite(named) &&
			this._underlyingOf(named)?.kind === "slice"
		);
	},

	_isStructPtrTypeNode(typeNode) {
		const base = typeNode?.kind === "PointerType" ? typeNode.base : null;
		const name =
			base?.kind === "TypeName"
				? base.name
				: base?.kind === "GenericTypeName"
					? this._dequalify(base.name)
					: null;
		return (
			name !== null && this.structNames.has(this._qualifiedStructName(name))
		);
	},

	_isNamedBoxTypeNode(typeNode) {
		const base = typeNode?.kind === "PointerType" ? typeNode.base : typeNode;
		if (base?.kind === "TypeName" || base?.kind === "GenericTypeName")
			return Boolean(this._namedBoxInfo(this.checker?.types.get(base.name)));
		return false;
	},

	// Converting a struct to a defined struct type (its own type included)
	// builds a copy in the target's class (so its methods exist); null when
	// not applicable.
	// An instance of a generic target keeps its own type arguments, not the
	// source's.
	_genStructClassConversion(targetName, srcType, inner, targetType) {
		if (!targetName || targetName.includes("[")) return null;
		const target = this.checker?.types.get(targetName);
		if (target?.kind !== "named" || target.underlying?.kind !== "struct")
			return null;
		const srcU = srcType?.kind === "named" ? srcType.underlying : srcType;
		if (srcU?.kind !== "struct") return null;
		const cls = this._dequalify(targetName);
		const clone = this._structCopyAs(target.underlying, srcType, inner);
		const typed = targetType?.typeArgs?.length
			? this._genericStructNew(targetName, targetType.typeArgs)
			: null;
		if (typed) {
			this.useHelper("generics");
			return `((s, o) => Object.assign(o, s, { [__tz]: o[__tz] }))(${clone}, ${typed})`;
		}
		return `Object.assign(new ${jsClassName(cls)}(), ${clone})`;
	},

	// Conversion to an anonymous struct type: the result is a plain object
	// holding a copy of the source's fields, never the source instance itself.
	_genAnonStructConversion(targetType, srcType, inner) {
		const base = targetType?.kind === "named" ? null : targetType;
		if (base?.kind !== "struct" || this._structClassName(base)) return null;
		if (!(base.fields instanceof Map)) return null;
		return this._structCopyAs(base, srcType, inner);
	},

	_resolvedConversionTargetNode(base, srcExpr) {
		switch (base?.kind) {
			case "basic":
				return { kind: "TypeName", name: base.name };
			case "interface":
				return base.name === "error"
					? { kind: "TypeName", name: "error" }
					: null;
			case "array":
				return { kind: "ArrayType", size: base.size, elem: base.elem };
			case "map":
				return this._isNilLiteral(srcExpr) ? { kind: "MapType" } : null;
			case "slice": {
				// A string operand, or a type parameter with a string term,
				// is encoded into a new slice.
				const elem = this._underlyingOf(base.elem)?.name;
				const fromText =
					(this._isStringExprType(this._typeOf(srcExpr)) ||
						this._convSourceKinds(srcExpr)?.has("string")) &&
					["byte", "uint8", "rune", "int32", "int"].includes(elem);
				return this._isNilLiteral(srcExpr) || fromText
					? { kind: "SliceType", elem: base.elem }
					: null;
			}
			default:
				return null;
		}
	},

	_genTypeConversionCall(expr) {
		const targetType = this.info?.conversionTargetTypeOf(this._infoNode(expr));
		const srcExpr = expr.args[0];
		const arg = this.genExpr(srcExpr);
		const anonConv = this._genAnonStructConversion(
			targetType,
			this._typeOf(srcExpr),
			arg,
		);
		if (anonConv) return anonConv;
		const viaParam = this._genTypeParamConversion(
			targetType?.name,
			arg,
			targetType,
			srcExpr,
		);
		if (targetType?.kind === "typeParam" && viaParam) return viaParam;
		const structConv = this._genStructClassConversion(
			targetType?.kind === "named" ? targetType.name : undefined,
			this._typeOf(srcExpr),
			arg,
			targetType,
		);
		if (structConv) return structConv;
		const tagged = this._genTaggedFuncConv(targetType, arg);
		if (tagged) return tagged;
		const base =
			targetType?.kind === "named" ? targetType.underlying : targetType;
		const ptrConv = this._genSliceToArrayPointer(targetType, srcExpr, arg);
		if (ptrConv) return ptrConv;
		const targetNode = this._resolvedConversionTargetNode(base, srcExpr);
		return targetNode
			? this._genTypeConversion(
					this._setLocalType(
						{ targetType: targetNode, expr: srcExpr },
						this._typeOf(expr),
					),
					arg,
				)
			: arg;
	},

	// `json.Marshal(v)` / `enc.Encode(v)` call the generated codec entry
	// (see src/lower/json-codecs.js); a stream method takes its receiver first.
	_jsonEntryCall(expr) {
		const sel = expr.func;
		const func = this._setLocalType(
			{ kind: "Ident", name: sel._genEntry },
			this._typeOf(sel),
		);
		const args = sel._jsonStream ? [sel.expr, ...expr.args] : expr.args;
		return this._derive(expr, { func, args });
	},

	// `min(f())`, `append(f())`: the builtin was checked against one operand
	// node per result of f (`expr._fwdArgs`); an arrow function takes f's
	// results as those operands.
	_genForwardedBuiltin(expr) {
		this._fwdBuiltinCounter = (this._fwdBuiltinCounter ?? 0) + 1;
		const fwdArgs = this.info?.fwdArgsOf(this._infoNode(expr));
		const args = fwdArgs.map((o, i) =>
			this._derive(o, {
				kind: "Ident",
				name: `__fwdbi$${this._fwdBuiltinCounter}$${i}`,
			}),
		);
		const derived = this._derive(expr, { args });
		this._localMultiForward.set(derived, false);
		const body = this.genCall(derived);
		const names = args.map((a) => a.name).join(", ");
		return `((${names}) => (${body}))(...${this.genExpr(expr.args[0])})`;
	},

	genCall(expr) {
		if (expr.func._genEntry) return this.genCall(this._jsonEntryCall(expr));
		if (this.info?.isTypeConversion(this._infoNode(expr)))
			return this._genTypeConversionCall(expr);
		const sharedRecv = this._genSharedRecvCall(expr);
		if (sharedRecv !== null) return sharedRecv;

		const native = this._genNativeCall(expr);
		if (native !== null) return native;

		const funcExpr =
			expr.func.kind === "InstantiationExpr" ? expr.func.expr : expr.func;
		if (funcExpr.kind === "Ident") {
			const builtin = this._genBuiltinIdent(
				this.info?.builtinNameOf(this._infoNode(expr)),
				expr,
			);
			if (builtin !== undefined) return builtin;
		}

		const viaBox = this._genTypeParamMethodCall(expr);
		if (viaBox !== null) return viaBox;

		if (expr.func.kind === "SelectorExpr") {
			const result = this._genSelectorCall(expr);
			if (result !== undefined) return result;
		}

		const converted = this._convertedPointerMethodCall(expr);
		if (converted) return converted;

		const nilSafe = this._nilSafeMethodClass(expr.func);
		if (nilSafe) {
			// The method tests its receiver for nil: call it through the
			// prototype so a nil `this` reaches it instead of a TypeError.
			const recv = this.genExpr(expr.func.expr);
			const rest = this._genCallArgs(expr);
			const m = jsMemberName(expr.func.field);
			const viaProto = (r) =>
				`${nilSafe}.prototype.${m}.call(${rest ? `${r}, ${rest}` : r})`;
			// A non-nil variable keeps the direct (faster) call.
			if (/^[\w$]+$/.test(recv))
				return `(${recv} != null ? ${recv}.${m}(${rest}) : ${viaProto(recv)})`;
			return viaProto(recv);
		}

		const rawFn = this._withNodeFlag("callee", expr.func, () =>
			this.genExpr(expr.func),
		);
		const fn = expr.func.kind === "FuncLit" ? `(${rawFn})` : rawFn;
		const args = this._genCallArgs(expr);
		const zeros = this._genericCallZeros(expr);
		if (!zeros) return `${fn}(${args})`;
		return `${fn}(${args ? `${zeros}, ${args}` : zeros})`;
	},

	// `x.M(...)` on a type-parameter value: a raw value of a named non-struct
	// type argument is boxed (by the type's factory) to reach its methods.
	_genTypeParamMethodCall(expr) {
		if (!this._isTypeParamMethodCall(expr)) return null;
		const r = this._genTypeParamMethodRecv(
			this._typeOf(expr.func.expr),
			expr.func.field,
			this.genExpr(expr.func.expr),
		);
		if (!r) return null;
		const recv = this.strict ? this._genNilChecked(r) : r;
		const args = this._genCallArgs(expr);
		return `${recv}.${jsMemberName(expr.func.field)}(${args})`;
	},

	// Whether type parameter `tp` is constrained to a single `*T` type-set term.
	_hasPointerTypeSet(tp) {
		const c = tp.constraint;
		const iface = c?.kind === "named" ? c.underlying : c;
		const terms = iface?.unionConstraint?.terms;
		return (
			terms?.length === 1 &&
			(terms[0].resolved?.kind === "pointer" ||
				terms[0].type?.kind === "PointerType")
		);
	},

	// `(*S)(p).M()` where `p` points at another struct type: the JS object keeps
	// its own class, so call S's prototype method on it.
	_convertedPointerMethodCall(expr) {
		const sel = expr.func;
		if (
			sel?.kind !== "SelectorExpr" ||
			this.info?.isMethodExpr(this._infoNode(sel))
		)
			return null;
		let recv = sel.expr;
		while (recv?.kind === "ParenExpr") recv = recv.expr;
		if (this.info?.isTypeConversion(this._infoNode(recv)) !== true) return null;
		const target = this.info?.conversionTargetTypeOf(this._infoNode(recv));
		const from = this._typeOf(recv.args?.[0]);
		if (target?.kind !== "pointer" || target.base?.kind !== "named")
			return null;
		if (from?.kind !== "pointer" || from.base === target.base) return null;
		if (target.base.underlying?.kind !== "struct") return null;
		const cls = jsClassName(target.base.name);
		if (!target.base.methods?.has(sel.field)) return null;
		const rest = this._genCallArgs(expr);
		const obj = this.genExpr(recv.args[0]);
		return `${cls}.prototype.${jsMemberName(sel.field)}.call(${rest ? `${obj}, ${rest}` : obj})`;
	},

	// The class whose prototype holds pointer-receiver method `field`, for a
	// pointer to a struct type that declares it directly (not promoted), so a
	// method value or expression can reach it with a nil receiver; else null.
	_ptrMethodProtoClass(ptr, field, sel) {
		if (ptr?.kind !== "pointer" || ptr.base?.kind !== "named") return null;
		if (ptr.base.underlying?.kind !== "struct") return null;
		if (sel && this._promotedPath(sel)) return null;
		if (!ptr.base.methods?.has(field)) return null;
		return jsClassName(ptr.base.name);
	},

	// The class of a pointer-receiver struct method that accepts a nil receiver
	// when `func` selects it on a pointer of exactly that struct, else null.
	_nilSafeMethodClass(func) {
		if (
			func?.kind !== "SelectorExpr" ||
			this.info?.isMethodExpr(this._infoNode(func))
		)
			return null;
		const t = this._typeOf(func.expr);
		if (t?.kind !== "pointer" || t.base?.kind !== "named") return null;
		// An instance of a generic struct (`Gen[int]`) shares its class.
		const cls = t.base.typeArgs?.length
			? this._structClassName(t.base)
			: t.base.name;
		if (!cls) return null;
		if (
			t.base.underlying?.kind === "struct" &&
			!this._promotedPath(func) &&
			this.nilSafeMethods?.has(`${cls}.${func.field}`)
		)
			return jsClassName(cls);
		// A Go-source stdlib type (`Buffer$$bytes`) is declared outside this
		// package: its method decl tells whether it tests the receiver for nil.
		const decl = cls.includes("$$")
			? t.base.methods?.get(func.field)?._methodDecl
			: null;
		return decl?.recvPointer && comparesToNil(decl.body, decl.recvName)
			? jsClassName(cls)
			: null;
	},

	// The leading zero-value factories of a call to a generic function
	// (`F(x)` with inferred, `F[int](x)` with explicit type arguments), or null.
	_genericCallZeros(expr) {
		const site = this.info?.genericFnTypeOf(this._infoNode(expr))
			? expr
			: expr.func.kind === "InstantiationExpr" &&
					this.info?.genericFnTypeOf(this._infoNode(expr.func))
				? expr.func
				: null;
		if (!site) return null;
		const generic = this.info?.genericFnTypeOf(this._infoNode(site));
		const { typeParams } = generic;
		return this._typeArgFactories(
			typeParams,
			this._typeArgsOf(site),
			this._genericFnNeedsTypeInfo(generic),
		).join(", ");
	},

	_isErrorInterfaceType(t) {
		return t?.kind === "named" && t?.underlying?.kind === "interface";
	},

	_isErrorType(t) {
		return (
			t && (t === ERROR || t?.name === "error" || this._isErrorInterfaceType(t))
		);
	},

	_isErrorMethodCall(expr) {
		if (
			expr.func.field !== "Error" ||
			this.info?.isMethodExpr(this._infoNode(expr.func))
		)
			return false;
		return this._isErrorType(this._typeOf(expr.func.expr));
	},

	_resolveRecvName(recvType) {
		return recvType?.name ?? recvType?.base?.name;
	},

	// A built-in receiver calls by the type's kind, never by its name: a user
	// package may declare a type of the same name over a different kind.
	_genReceiverTypeCall(recvType, expr) {
		const base = recvType?.kind === "pointer" ? recvType.base : recvType;
		const u = base?.kind === "named" ? base.underlying : base;
		if (u?.kind === "shared" && expr.func.field === "Subarray") {
			const args = expr.args.map((a) => this.genExpr(a)).join(", ");
			return `${this.genExpr(expr.func.expr)}.subarray(${args})`;
		}
		if (u?.kind === "simd") {
			return this._genSimdReceiverCall(expr, u.simd === "Mask32x4");
		}
		return undefined;
	},

	_genSimdReceiverCall(expr, isMask = false) {
		this.useHelper("simd");
		const method = expr.func.field;
		const recv = this.genExpr(expr.func.expr);
		const args = expr.args.map((a) => this.genExpr(a));
		if (method === "Lane") return `${recv}[${args[0]}]`;
		if (method === "Splat" && !isMask) return `__simd_splat(${args[0]})`;
		const helper = (isMask ? SIMD_MASK_HELPERS : SIMD_VECTOR_HELPERS)[method];
		return helper ? `${helper}(${[recv, ...args].join(", ")})` : undefined;
	},

	_genSelectorCall(expr) {
		if (this._isErrorMethodCall(expr)) {
			const recv = this.genExpr(expr.func.expr);
			if (!this.strict) return `${recv}.Error()`;
			this.useHelper("nilCall");
			return `__nilcall(${recv}).Error()`;
		}
		if (expr.func.expr.kind === "Ident") {
			const fn = expr.func.field;
			const result = this._genStdlibCall(fn, expr);
			if (result !== undefined) {
				if (this._is64BitInt(this._typeOf(expr))) {
					return `((__r) => typeof __r === "number" ? BigInt(__r) : __r)(${result})`;
				}
				if (
					this._typeOf(expr)?.kind === "tuple" &&
					this._typeOf(expr).types.some((t) => this._is64BitInt(t))
				) {
					const casts = this._typeOf(expr).types.map((t, i) =>
						this._is64BitInt(t)
							? `typeof __r[${i}] === "number" ? BigInt(__r[${i}]) : __r[${i}]`
							: `__r[${i}]`,
					);
					return `((__r) => [${casts.join(", ")}])(${result})`;
				}
				return result;
			}
		}
		const recvType = this._typeOf(expr.func.expr);
		const typed = this._genReceiverTypeCall(recvType, expr);
		if (typed !== undefined) {
			if (this._is64BitInt(this._typeOf(expr))) {
				return `((__r) => typeof __r === "number" ? BigInt(__r) : __r)(${typed})`;
			}
			if (
				this._typeOf(expr)?.kind === "tuple" &&
				this._typeOf(expr).types.some((t) => this._is64BitInt(t))
			) {
				const casts = this._typeOf(expr).types.map((t, i) =>
					this._is64BitInt(t)
						? `typeof __r[${i}] === "number" ? BigInt(__r[${i}]) : __r[${i}]`
						: `__r[${i}]`,
				);
				return `((__r) => [${casts.join(", ")}])(${typed})`;
			}
			return typed;
		}
		const namedCall = this._genNamedMethodCall(expr);
		if (namedCall !== undefined) return namedCall;
		return this._genStrictInterfaceCall(expr, recvType);
	},

	_genStrictInterfaceCall(expr, recvType) {
		if (
			!this.strict ||
			this.info?.isMethodExpr(this._infoNode(expr.func)) ||
			!this._isInterfaceType(recvType)
		)
			return undefined;
		// Go panics with a nil-dereference runtime error; JS would throw a
		// TypeError with a different message.
		this.useHelper("nilCall");
		const recv = this.genExpr(expr.func.expr);
		const args = this._genCallArgs(expr);
		return `__nilcall(${recv}).${jsMemberName(expr.func.field)}(${args})`;
	},

	// `len`/`cap` of an array or array pointer is a constant, but an operand
	// containing a call or receive is still evaluated (and a nil pointer is
	// not dereferenced).
	_genConstLen(expr) {
		const arg = expr.args[0];
		const len = this.info?.constLenOf(this._infoNode(expr));
		if (arg && hasCallOrReceive(arg, this._typeInfo))
			return `(${this.genExpr(arg)}, ${len})`;
		return String(len);
	},

	_isInterfaceType(t) {
		if (!t) return false;
		if (t.kind === "interface") return true;
		return t.kind === "named" && t.underlying?.kind === "interface";
	},

	_typeParamArrayLenArg(arg) {
		const t = this._typeOf(arg);
		const f =
			t?.kind === "typeParam" ? this._typeParamZeroFactory(t.name) : null;
		return f ? `, ${f}?.al` : "";
	},

	// The JS expression for one print/println operand.  Numbers, bools, strings
	// and operands with no static form (type parameters) print as today;
	// references, slices, interfaces and complex numbers print their Go shape
	// through __printv.  The checker rejects struct and array operands, so the
	// remaining forms are all printable.
	_printOperand(arg) {
		const form = printOperandForm(this._typeOf(arg), this.checker);
		if (
			form === null ||
			form === "number" ||
			form === "bool" ||
			form === "string" ||
			form === "illegal"
		) {
			return this.genExpr(arg);
		}
		this.useHelper("printv");
		if (form === "slice" || form === "dynamic") this.useHelper("slice");
		return `__printv(${this.genExpr(arg)}, ${JSON.stringify(form)})`;
	},

	_genBuiltinLen(expr) {
		if (this.info?.constLenOf(this._infoNode(expr)) != null)
			return this._genConstLen(expr);
		const arg = expr.args[0];
		const t = this._typeOf(arg);
		const wrapField = this._namedWrapperField(t, arg);
		if (wrapField) return `${this.genExpr(arg)}.${wrapField}.length`;
		const js = this.genExpr(arg);
		if (this._underlyingOf(t)?.kind === "map") {
			// The size counter when the map has one, an `Object.keys` walk
			// for a map JS code created: both exact, the first O(1).
			this.useHelper("maprt");
			return `__mlen(${js})`;
		}
		this.useHelper("len");
		return `__len(${js}${this._typeParamArrayLenArg(arg)})`;
	},

	_genBuiltinClear(expr) {
		const arg = expr.args[0];
		const t = this._typeOf(arg);
		const js = this.genExpr(arg);
		if (t?.kind === "typeParam") {
			const f = this._typeParamZeroFactory(t.name);
			this.useHelper("generics");
			return `__clear(${js}, ${f}?.ez)`;
		}
		if (
			t?.kind === "map" ||
			(t?.kind === "named" && t.underlying?.kind === "map")
		) {
			// The same helper a generic `clear` uses: it empties the map and
			// resets its size counter, so `len` stays exact.
			this.useHelper("generics");
			return `__clear(${js}, null)`;
		}
		// A slice: every element goes back to its zero value (the length stays).
		const st = t?.kind === "named" ? t.underlying : t;
		const zero = this.zeroValueForType(st?.elem);
		if (this._needsFreshZero(st?.elem))
			return `((__s) => { if (__s) for (let __i = 0; __i < __s.length; __i++) __s[__i] = ${zero}; })(${js})`;
		return `(${js})?.fill(${zero})`;
	},

	_genBuiltinIdent(name, expr) {
		if (
			this.info?.fwdArgsOf(this._infoNode(expr)) &&
			this._isMultiForward(expr)
		)
			return this._genForwardedBuiltin(expr);
		const gen = BUILTIN_GEN[name];
		return gen ? gen(this, expr) : undefined;
	},

	// The source operand of `append(b, x...)` / `copy(b, x)`: a string
	// contributes its UTF-8 bytes.
	_genSliceSource(node) {
		const js = this.genExpr(node);
		if (this._typeOf(node)?.kind === "typeParam") {
			this.useHelper("u8enc");
			return `((__v) => typeof __v === "string" ? __u8enc(__v) : __v)(${js})`;
		}
		if (!this._isStringExprType(this._typeOf(node))) return js;
		this.useHelper("u8enc");
		return `__u8enc(${js})`;
	},

	genAppend(expr) {
		const retType = this._typeOf(expr);
		const wrapField = this._namedWrapperField(retType, expr.args[0]);
		if (wrapField) {
			// Named slice wrapper: append(g, x) → new G(__append(g._items, x))
			const sliceJS = `${this.genExpr(expr.args[0])}.${wrapField}`;
			const elems = expr.args
				.slice(1)
				.map((a) =>
					a._spread
						? `...(${this._genSliceSource(a)} ?? [])`
						: this.genValueExpr(a),
				);
			if (elems.length === 0) return this.genExpr(expr.args[0]);
			this.useHelper("append");
			return `new ${jsClassName(retType.name)}(__append(${sliceJS}, ${elems.join(", ")}))`;
		}
		const slice = this.genExpr(expr.args[0]);
		// Spread elements of array type are values: append copies them.
		const st = this._typeOf(expr) ?? this._typeOf(expr.args[0]);
		const elemT =
			(st?.kind === "named" ? st.underlying : st)?.elem ?? expr._elemType;
		const elemFactory =
			elemT?.kind === "typeParam"
				? this._typeParamZeroFactory(elemT.name)
				: null;
		if (elemFactory) this.useHelper("vclone");
		const spreadOf = (a) => {
			if (this._aggregateBase(elemT))
				return `...(${this.genExpr(a)} ?? []).map((__e) => ${this._cloneJs(elemT, "__e")})`;
			if (elemFactory)
				return `...__vclonea(${elemFactory}, ${this._genSliceSource(a)})`;
			return `...(${this._genSliceSource(a)} ?? [])`;
		};
		const is64Elem = this._is64BitInt(elemT);
		const elems = expr.args.slice(1).map((a) => {
			if (a._spread) return spreadOf(a);
			const val = this.genValueExpr(a);
			return is64Elem && this._typeOf(a)?.kind === "untyped"
				? this._const64Js(a, val)
				: val;
		});
		if (elems.length === 0) return slice;
		this.useHelper("append");
		const sliceType = this._typeOf(expr) ?? this._typeOf(expr.args[0]);
		const typedCtor = isTypedArraySlice(sliceType)
			? typedArrayConstructorForElem(
					(sliceType.kind === "named" ? sliceType.underlying : sliceType).elem,
				)
			: // A type-parameter slice: the core type's element, else the one the
				// instantiation chooses (`__tnz`).
				sliceType?.kind === "typeParam"
				? typedArrayConstructorForElem(elemT)
				: null;
		if (typedCtor) {
			const single = expr.args.length === 2 && expr.args[1]._spread;
			// One source slice or string: append it as it is, not spread.
			if (single)
				return `__appendv((${slice}) ?? __tn(${typedCtor}), ${this._genSliceSource(expr.args[1])} ?? [])`;
			return `__append((${slice}) ?? __tn(${typedCtor}), ${elems.join(", ")})`;
		}
		// A local slice the compiler proved nothing else holds grows in place on
		// append (the ownership flag, see src/lower/ownership.js); __apo copies
		// as __apw whenever the flag is false or the array is not a plain Array.
		// Elements some code holds an address into keep the __appendc writer,
		// which writes into the held element instead of replacing it, and type
		// parameters keep the __appendc factories that pick the element kind at
		// run time; neither fits __apo's plain-array push.
		if (
			expr._ownFlag &&
			!this._elemTypeShared(elemT) &&
			elemT?.kind !== "typeParam"
		) {
			this.useHelper("apo");
			return `__apo(${slice}, ${ownFlagName(expr._ownFlag)}, ${elems.join(", ")})`;
		}
		const call = this._appendCallStart(
			elemT,
			elemFactory ?? `() => (${this.zeroValueForType(elemT)})`,
		);
		if (elemFactory) {
			this.useHelper("generics");
			return `${call}(${slice}) ?? __tnz(${elemFactory}), ${elems.join(", ")})`;
		}
		return `${call}${slice}, ${elems.join(", ")})`;
	},

	// The statement of `copy` that stores the copied elements `items` (src's
	// first `n`, already copies) into `__cd`.  Elements that a pointer or
	// slice may hold (`_elemTypeShared`) are written into, as other
	// whole-element stores are; a type parameter `factory` decides at run
	// time.
	_copyIntoElements(elem, factory, items) {
		if (!this._elemTypeShared(elem) || (!factory && !this._aggregateBase(elem)))
			return `__cd.splice(0, n, ...${items});`;
		this.useHelper("copyInto");
		if (factory) {
			this.useHelper("storeAt");
			return `const __ci = ${items}; for (let __i = 0; __i < n; __i++) __storeAt(${factory}, __cd, __i, __ci[__i]);`;
		}
		const zero = this.zeroValueForType(elem);
		return `const __ci = ${items}; for (let __i = 0; __i < n; __i++) __copyInto(() => (${zero}), __cd[__i], __ci[__i]);`;
	},

	// The start of the append helper call, up to its slice operand, for
	// elements of type `elemT`.  Where a whole-element store writes into the
	// element (`_elemTypeShared`), or the element is a struct or array whose
	// JS objects a grow would otherwise share (`_aggregateBase`), or a type
	// parameter whose instantiation may be one (`__vclone` decides at run
	// time), the old elements of a slice that append grows are copied, as Go
	// copies them into the new backing array, and the appended elements are
	// written into the existing element storage in the spare capacity, so a
	// held element address stays valid.  `z` is the element's zero-value
	// factory (a type parameter's, else a literal one).
	_appendCallStart(elemT, z) {
		const clone = this._cloneJs(elemT, "__e");
		const needed =
			this._elemTypeShared(elemT) ||
			this._aggregateBase(elemT) ||
			elemT?.kind === "typeParam";
		if (!needed || clone === "__e") return "__append(";
		this.useHelper("appendc");
		// The element writer (spare capacity) is only needed where a whole-
		// element store writes into the element; elsewhere appended elements
		// move into the spare capacity, as `__append` does.
		const w = this._elemTypeShared(elemT) ? z : null;
		if (w !== null) this.useHelper("storeAt");
		return `__appendc((__e) => ${clone}, ${w}, `;
	},

	// A `make` length or capacity expression wrapped in its negative-value
	// check (a literal needs none).
	_guardMakeSize(code, guard) {
		if (/^\d+$/.test(code) && Number(code) < MAX_ALLOC_LEN) return code;
		this.useHelper("mklen");
		return `${guard}(${code})`;
	},

	genMake(expr) {
		// make([]T, n) or make([]T, n, cap) → new Array(n).fill(zero)
		// make(map[K]V) → {}
		const typeArg = expr.args[0];
		const typeNode = typeArg.kind === "TypeExpr" ? typeArg.type : typeArg;
		// A defined type (`type S []int`) makes like its underlying type.
		const madeType =
			this.info?.coreTypeOf(this._infoNode(typeArg)) ??
			(this._typeOf(typeArg)?.kind === "named"
				? this._typeOf(typeArg).underlying
				: this._typeOf(typeArg));
		const resolvedKind = madeType?.kind;
		if (typeNode.kind === "SliceType" || resolvedKind === "slice") {
			let n = expr.args[1] ? this.genExpr(expr.args[1]) : "0";
			if (expr.args[1]) n = this._asIndexNumber(n, this._typeOf(expr.args[1]));
			// A negative length or capacity panics with Go's message.
			n = this._guardMakeSize(n, "__mkn");
			const elemNode = typeNode.kind === "SliceType" ? typeNode.elem : null;
			const elemResolved = madeType?.kind === "slice" ? madeType.elem : null;
			const typedCtor = this._typedCtorForElem(elemResolved, elemNode);
			// make([]T, n, cap) allocates cap elements and returns a view of
			// the first n (`__mkslice`), so append within cap shares them.
			let capArg = expr.args[2] ? this.genExpr(expr.args[2]) : null;
			if (capArg && expr.args[2])
				capArg = this._asIndexNumber(capArg, this._typeOf(expr.args[2]));
			if (capArg) {
				this.useHelper("slice");
				capArg = this._guardMakeSize(capArg, "__mkc");
			}
			const withCap = (alloc) =>
				capArg ? `__mkslice(${n}, ${alloc(capArg)})` : alloc(n);
			if (typedCtor) {
				return withCap((k) => `new ${typedCtor}(${k})`);
			}
			// A type-parameter element: the instantiation's factory says whether
			// its slices are typed arrays (see `__zt`).
			const elemFactory =
				elemResolved?.kind === "typeParam"
					? this._typeParamZeroFactory(elemResolved.name)
					: null;
			if (elemFactory) {
				this.useHelper("generics");
				return withCap((k) => `__mkt(${elemFactory}, ${k})`);
			}
			// Use the proper zero value for the element type (e.g. new Point() not 0)
			let zero = "null";
			if (elemResolved) {
				zero = this.zeroValueForType(elemResolved);
			} else if (elemNode) {
				zero = this.zeroValueForTypeNode(elemNode);
			}
			// If zero value is a constructor call, use a factory function so each element is distinct
			if (this._needsFreshZero(elemResolved, elemNode)) {
				return withCap((k) => `Array.from({length: ${k}}, () => (${zero}))`);
			}
			return withCap((k) => `new Array(${k}).fill(${zero})`);
		}
		// map or fallback.  A Go map is a null-prototype object with a size
		// counter under a symbol (see `__mnew`), so decoded keys like
		// "__proto__" stay ordinary keys.
		if (resolvedKind === "map" || typeNode.kind === "MapType") {
			this.useHelper("maprt");
			return "__mnew()";
		}
		return "{}";
	},

	_isSliceOrArrayType(t) {
		return t?.kind === "SliceType" || t?.kind === "ArrayType";
	},

	_isMapTypeNode(t) {
		return t?.kind === "MapType";
	},

	// Whether a map literal key stays a plain string property name (see
	// `_genMapLitKey`).
	_mapLitPlainKey(key) {
		return (
			key.litKind === "STRING" &&
			!(key._ifaceKey && key.value?.charCodeAt(0) === 1)
		);
	},

	// The one place a map literal key becomes a JS property name: a plain
	// string literal stays as is, any other key is computed so that the key
	// encoding of `genExpr` (`__ik`, struct keys) applies.
	_genMapLitKey(key) {
		return this._mapLitPlainKey(key)
			? JSON.stringify(key.value)
			: `[${this.genExpr(key)}]`;
	},

	// A map literal: a null-prototype object whose only string-keyed own
	// properties are its keys, with the size counter under a symbol. Constant
	// string keys other than "__proto__" keep the object-literal form, with the
	// counter defined non-enumerable like `__mnew` does; any other key (computed,
	// encoded or "__proto__") goes through __mlit.
	_genMapLit(expr) {
		this.useHelper("maprt");
		const elems = expr.elems;
		const plain =
			elems.every(
				(e) => e.kind === "KeyValueExpr" && this._mapLitPlainKey(e.key),
			) && !elems.some((e) => e.key?.value === "__proto__");
		if (plain)
			return `Object.defineProperties({ __proto__: null, ${this._genMapLitEntries(elems)} }, { [__msz]: { value: ${elems.length}, writable: true } })`;
		const pairs = elems
			.map((e) =>
				e.kind === "KeyValueExpr"
					? `${this.genExpr(e.key)}, ${this.genValueExpr(e.value)}`
					: `undefined, ${this.genValueExpr(e)}`,
			)
			.join(", ");
		return `__mlit([${pairs}])`;
	},

	_genMapLitEntries(elems) {
		return elems
			.map((e) =>
				e.kind === "KeyValueExpr"
					? `${this._genMapLitKey(e.key)}: ${this.genValueExpr(e.value)}`
					: this.genValueExpr(e),
			)
			.join(", ");
	},

	// A literal whose (possibly elided, named or type-parameter) type is a map type.
	_isMapLit(expr) {
		let t = this._typeOf(expr);
		if (t?.kind === "typeParam")
			t =
				this.info?.coreTypeOf(this._infoNode(expr)) ??
				this.checker?._coreType(t);
		for (let i = 0; t?.kind === "named" && i < 32; i++) t = t.underlying;
		return t?.kind === "map";
	},

	_genFallbackCompositeLit(expr) {
		const tpLit = this._genTypeParamStructLit(expr);
		if (tpLit !== null) return tpLit;
		if (this._isMapLit(expr)) return this._genMapLit(expr);
		const at = this._litIndexedShape(expr);
		if (at) {
			const sparse = this._genSparseArrayLit(expr);
			if (sparse) return sparse;
			// A named array or slice type without methods (`type V [3]int; V{1}`,
			// `type S []string; S{2: "x"}`).  The backing is a typed array when the
			// element's slices are one, which a type parameter's instantiation
			// decides at run time (see `_sliceLitJs`).
			const elems = this._genArrayLitElems(at, expr);
			return this._sliceLitJs(at.elem, elems);
		}
		if (expr.elems.length > 0 && expr.elems[0]?.kind === "KeyValueExpr") {
			const fields = expr.elems
				.map(
					(e) =>
						`${e.key.name ?? this.genExpr(e.key)}: ${this.genExpr(e.value)}`,
				)
				.join(", ");
			return `{ ${fields} }`;
		}
		return `[${expr.elems.map((e) => this.genExpr(e)).join(", ")}]`;
	},

	_fillPositionalStructElems(fields, expr, values, isGeneric = false) {
		let maxIdx = -1;
		const pendingBlanks = [];
		for (let i = 0; i < expr.elems.length; i++) {
			const e = expr.elems[i];
			const val = this.genValueExpr(e.kind === "KeyValueExpr" ? e.value : e);
			if (e._blankField) {
				// Blank fields share one `_` slot in `fields` and hold zero:
				// defer side effects onto the next non-blank field so source
				// order is preserved even with non-adjacent blank fields.
				pendingBlanks.push(val);
				continue;
			}
			const name =
				e._positionalField ??
				(e.kind === "KeyValueExpr"
					? (e.key.name ?? this.genExpr(e.key))
					: null);
			const idx = name ? fields.findIndex((f) => f.name === name) : i;
			if (idx >= 0 && idx < fields.length) {
				values[idx] =
					pendingBlanks.length > 0
						? `(${pendingBlanks.join(", ")}, ${val})`
						: val;
				pendingBlanks.length = 0;
				if (idx > maxIdx) maxIdx = idx;
			}
		}
		if (pendingBlanks.length > 0) {
			const blankIdx = fields.findIndex((f) => f.name === "_");
			// Generic struct fields may have type-parameter zero values computed
			// by the constructor when the argument is `undefined`, so route all
			// trailing blanks through `trailingBlanks` rather than `fields[blankIdx].zero`.
			if (!isGeneric && blankIdx >= 0 && (maxIdx < 0 || blankIdx > maxIdx)) {
				values[blankIdx] =
					`(${pendingBlanks.join(", ")}, ${fields[blankIdx].zero})`;
				maxIdx = blankIdx;
			} else {
				return { maxIdx, trailingBlanks: pendingBlanks };
			}
		}
		return { maxIdx, trailingBlanks: [] };
	},

	_fillKeyedStructElems(fields, expr, values) {
		let maxIdx = -1;
		const blankFilled = new Set();
		for (const e of expr.elems) {
			if (e.kind !== "KeyValueExpr") continue;
			// An embedded field's value is the only copy of the fields it
			// promotes (see `_genPromotedFieldAccessors`).
			const k = e.key.name ?? this.genExpr(e.key);
			const idx = fields.findIndex((f) => f.name === k);
			if (idx >= 0) {
				const val = this.genValueExpr(e.value);
				if (e._blankField) {
					// A blank field holds its zero value: evaluate the element for its
					// side effects and discard its value. Several elements can land on
					// one blank field, so each is evaluated in order.
					values[idx] = blankFilled.has(idx)
						? `(${values[idx]}, (${val}, ${fields[idx].zero}))`
						: `(${val}, ${fields[idx].zero})`;
					blankFilled.add(idx);
				} else {
					values[idx] = val;
				}
				if (idx > maxIdx) maxIdx = idx;
			}
		}
		return maxIdx;
	},

	_genPositionalStructLit(typeName, expr) {
		const tpLit = this._genTypeParamStructLit(expr);
		if (tpLit !== null) return tpLit;
		const fields = this.getStructFields(typeName);
		const generic = this._genGenericStructLit(fields, expr);
		if (generic) return generic;
		if (!fields || fields.length === 0 || expr.elems.length === 0) {
			return `new ${jsClassName(typeName)}()`;
		}
		const values = fields.map((f) => f.zero);
		const hasPositional = expr.elems.some(
			(e) => e._positionalField || e.kind !== "KeyValueExpr",
		);
		let maxExplicitIdx;
		let trailingBlanks = [];
		if (hasPositional) {
			({ maxIdx: maxExplicitIdx, trailingBlanks } =
				this._fillPositionalStructElems(fields, expr, values));
		} else {
			maxExplicitIdx = this._fillKeyedStructElems(fields, expr, values);
		}
		if (trailingBlanks.length > 0) {
			const args = [
				...values.slice(0, fields.length),
				`(${trailingBlanks.join(", ")})`,
			];
			return `new ${jsClassName(typeName)}(${args.join(", ")})`;
		}
		const inst =
			maxExplicitIdx < 0
				? `new ${jsClassName(typeName)}()`
				: `new ${jsClassName(typeName)}(${values.slice(0, maxExplicitIdx + 1).join(", ")})`;
		return inst;
	},

	// `Box[int]{…}`: every field is passed (unset ones as undefined, so the
	// constructor starts them at their zero value) followed by the factories.
	_genGenericStructLit(fields, expr) {
		const t = this._typeOf(expr);
		if (t?.kind !== "named" || !t.typeArgs?.length) return null;
		const values = fields.map(() => undefined);
		let trailingBlanks = [];
		if (expr.elems.length > 0) {
			const hasPositional = expr.elems.some(
				(e) => e._positionalField || e.kind !== "KeyValueExpr",
			);
			if (hasPositional)
				({ trailingBlanks } = this._fillPositionalStructElems(
					fields,
					expr,
					values,
					true,
				));
			else this._fillKeyedStructElems(fields, expr, values);
		}
		return this._genericStructNew(t.name, t.typeArgs, values, trailingBlanks);
	},

	// The array type of a literal (through named types and a type
	// parameter's core type), or null.
	_litArrayType(expr) {
		let t = this.info?.coreTypeOf(this._infoNode(expr)) ?? this._typeOf(expr);
		while (t?.kind === "named") t = t.underlying;
		return t?.kind === "array" && typeof t.size === "number" ? t : null;
	},

	// Elements of a literal of array type `at` (or `{ size, elem }` for a
	// slice), placed at their (keyed) indices, with every other slot the
	// element zero value: `[3]int{1}` is `[1, 0, 0]` and `[5]int{2: 7}` is
	// `[0, 0, 7, 0, 0]`, as in Go.  Keys out of ascending order would
	// evaluate the elements out of source order, so the values are then
	// computed first and spread into place.
	_genArrayLitElems(at, expr) {
		const values = new Array(at.size).fill(null);
		const indices = compositeLitIndices(expr.elems);
		const src = expr.elems.map((e) =>
			this.genValueExpr(e.kind === "KeyValueExpr" ? e.value : e),
		);
		const ascending = indices.every((v, i) => i === 0 || v > indices[i - 1]);
		indices.forEach((idx, i) => {
			values[idx] = ascending ? src[i] : `v$[${i}]`;
		});
		for (let i = 0; i < values.length; i++)
			values[i] ??= this.zeroValueForType(at.elem);
		if (ascending) return values.join(", ");
		return `...((v$) => [${values.join(", ")}])([${src.join(", ")}])`;
	},

	// `{ size, elem }` for a slice or array literal (through named types).
	_litIndexedShape(expr) {
		const at = this._litArrayType(expr);
		if (at) return at;
		let t = this.info?.coreTypeOf(this._infoNode(expr)) ?? this._typeOf(expr);
		while (t?.kind === "named") t = t.underlying;
		if (t?.kind !== "slice") return null;
		// A loop, not a spread: huge literals would overflow the call stack.
		let max = -1;
		for (const i of compositeLitIndices(expr.elems)) if (i > max) max = i;
		const size = max + 1;
		return { size, elem: t.elem };
	},

	// A large array or slice literal that leaves most slots zero
	// (`[100000]byte{}`, `[65536]int{1: 2}`, `[]int{1<<20: 1}`) starts from the
	// zero array, as `var a [N]T` does, and assigns only the given elements
	// instead of spelling out every slot.  A slice literal too long to
	// allocate panics as `make` does, and an array literal that long panics
	// with the text Go stops with when it cannot allocate one.  Small or
	// mostly-filled literals stay inline (null).
	_genSparseArrayLit(expr) {
		const at = this._litIndexedShape(expr);
		if (!at || at.size <= SPARSE_ARRAY_MIN) return null;
		if (at.size >= MAX_ALLOC_LEN) {
			if (this._litArrayType(expr))
				return `(() => { throw new Error(${JSON.stringify(ARRAY_ALLOC_PANIC)}); })()`;
			this.useHelper("mklen");
			return `__mkn(${at.size})`;
		}
		if (expr.elems.length * 2 >= at.size) return null;
		const zero = this._litArrayType(expr)
			? this.zeroValueForType({ kind: "array", ...at })
			: this._sliceZeroJs(at.elem, at.size);
		if (expr.elems.length === 0) return zero;
		const indices = compositeLitIndices(expr.elems);
		const sets = expr.elems.map((e, i) => {
			const v = this.genValueExpr(e.kind === "KeyValueExpr" ? e.value : e);
			return `a$[${indices[i]}] = (${v})`;
		});
		return `((a$) => (${sets.join(", ")}, a$))(${zero})`;
	},

	_genLitElems(expr) {
		const at = this._litIndexedShape(expr);
		if (at) return this._genArrayLitElems(at, expr);
		return expr.elems
			.map((e) => this.genValueExpr(e.kind === "KeyValueExpr" ? e.value : e))
			.join(", ");
	},

	_genSliceOrArrayLit(t, expr) {
		const sparse = this._genSparseArrayLit(expr);
		if (sparse) return sparse;
		const elems = this._genLitElems(expr);
		const elemNode =
			t.kind === "SliceType" || t.kind === "ArrayType" ? t.elem : null;
		const elemResolved =
			this._typeOf(expr)?.kind === "slice" ||
			this._typeOf(expr)?.kind === "array"
				? this._typeOf(expr).elem
				: null;
		const typedCtor = this._typedCtorForElem(elemResolved, elemNode);
		if (typedCtor) {
			return `new ${typedCtor}([${elems}])`;
		}
		if (
			this._typeOf(expr)?.kind === "slice" ||
			this._typeOf(expr)?.kind === "array"
		)
			return this._sliceLitJs(this._typeOf(expr).elem, elems);
		return `[${elems}]`;
	},

	// A vector literal, by its type's kind: a local package named simd may
	// declare its own F32x4, whose literal is an ordinary struct.
	_genSimdLit(expr) {
		const t = this._typeOf(expr) ?? this._typeOf(expr.typeExpr);
		const u = t?.kind === "named" ? t.underlying : t;
		if (u?.kind !== "simd") return null;
		if (u.simd === "Mask32x4")
			return "Object.freeze([false, false, false, false])";
		this.useHelper("simd");
		const a = expr.elems[0] ? this.genExpr(expr.elems[0]) : "0";
		const b = expr.elems[1] ? this.genExpr(expr.elems[1]) : "0";
		const c = expr.elems[2] ? this.genExpr(expr.elems[2]) : "0";
		const d = expr.elems[3] ? this.genExpr(expr.elems[3]) : "0";
		return `__simd_f32x4(${a}, ${b}, ${c}, ${d})`;
	},

	genCompositeLit(expr) {
		const t = expr.typeExpr;
		if (t === null) {
			const addr = elidedAddressOf(
				expr,
				this.checker,
				(n, p) => this._derive(n, p),
				this._typeInfo,
			);
			return addr ? this.genExpr(addr) : this._genImplicitCompositeLit(expr);
		}
		const typeName = this.getTypeName(t);
		const simdLit = this._genSimdLit(expr);
		if (simdLit !== null) return simdLit;
		const aliasLit = this._genAliasLit(t, typeName, expr);
		if (aliasLit !== null) return aliasLit;
		const tpLit = this._genTypeParamLit(expr);
		if (tpLit !== null) return tpLit;
		if (typeName && this.structNames.has(typeName))
			return this._genPositionalStructLit(typeName, expr);
		if (typeName && this.namedWrapperNames.has(typeName))
			return this._genNamedWrapperLit(typeName, expr);
		if (expr.elems.some((e) => e._positionalField)) {
			if (typeName) return this._genPositionalStructLit(typeName, expr);
		}
		if (this._isSliceOrArrayType(t)) return this._genSliceOrArrayLit(t, expr);
		if (this._isMapTypeNode(t)) return this._genMapLit(expr);
		return this._genFallbackCompositeLit(expr);
	},

	// Literals whose type expression is not the class to construct: a generic
	// alias `A[X]{…}`, an anonymous `struct{…}{…}`, or `P{…}` for
	// `type P = struct{…}`. Null for every other literal.
	// `T{…}` for a type parameter `T` whose core type is a struct: the erased
	// value is the instantiation's own object, so the literal is the zero value
	// of the instantiation (its factory, `$z_T`) with the written fields set;
	// the omitted ones are already zero.  Null for every other literal.
	// A composite literal of a type parameter whose core type is a struct
	// (`T{…}` for `T ~struct{…}`).  Its keyed elements' keys name the
	// instantiation's fields, so renaming must leave them alone (see
	// `_markStructKeys`): a key that matches a class binding or a JS
	// reserved name would otherwise be renamed and miss the field.
	_isTypeParamStructLit(expr) {
		if (this._typeOf(expr)?.kind !== "typeParam") return false;
		let core = this.info?.coreTypeOf(this._infoNode(expr));
		while (core?.kind === "named") core = core.underlying;
		return core?.kind === "struct";
	},

	_genTypeParamLit(expr) {
		const stLit = this._genTypeParamStructLit(expr);
		if (stLit !== null) return stLit;
		if (this._typeOf(expr)?.kind === "typeParam" && this._isMapLit(expr))
			return this._genMapLit(expr);
		return null;
	},

	_genTypeParamStructLit(expr) {
		if (!this._isTypeParamStructLit(expr)) return null;
		const factory = this._typeParamZeroFactory(this._typeOf(expr).name);
		if (!factory) return null;
		const props = [];
		const pendingBlanks = [];
		for (const e of expr.elems) {
			const val = this.genValueExpr(e.kind === "KeyValueExpr" ? e.value : e);
			if (e._blankField) {
				pendingBlanks.push(val);
				continue;
			}
			const name =
				e._positionalField ??
				(e.kind === "KeyValueExpr" ? (e.key.name ?? null) : null);
			if (!name) return null;
			const v =
				pendingBlanks.length > 0
					? `(${pendingBlanks.join(", ")}, ${val})`
					: val;
			pendingBlanks.length = 0;
			props.push(`${jsMemberName(name)}: ${v}`);
		}
		if (props.length === 0 && pendingBlanks.length === 0) return `${factory}()`;
		if (props.length === 0)
			return `(${pendingBlanks.join(", ")}, ${factory}())`;
		const obj = `{ ${props.join(", ")} }`;
		return pendingBlanks.length > 0
			? `Object.assign(${factory}(), ${obj}, (${pendingBlanks.join(", ")}, null))`
			: `Object.assign(${factory}(), ${obj})`;
	},

	_genAliasLit(t, typeName, expr) {
		if (t.kind === "GenericTypeName" || t.kind === "InstantiationExpr")
			return this._genGenericAliasLit(typeName, expr);
		const anon =
			t.kind === "StructType" ||
			((t.kind === "TypeName" || t.kind === "Ident") &&
				this.checker?.types.get(t.name)?.kind === "struct");
		return anon ? this._genAnonStructLit(expr) : null;
	},

	// `A[X]{…}` for a generic alias `type A[P any] = T`: the literal has the
	// aliased type (expr._type), so dispatch on that instead of on `A`.
	_genGenericAliasLit(typeName, expr) {
		if (!this.checker?.types.get(typeName)?._generic?.isAlias) return null;
		const rt = this._typeOf(expr);
		const base = rt?.kind === "named" ? rt.underlying : rt;
		if (rt?.kind === "named" && this.structNames.has(rt.name))
			return this._genPositionalStructLit(rt.name, expr);
		if (base?.kind === "map") return this._genMapLit(expr);
		if (base?.kind === "struct") return this._genAnonStructLit(expr);
		return this._genImplicitCompositeLit(expr);
	},

	// A literal of an anonymous struct type: a plain object with every field,
	// the omitted ones set to their zero value.
	_genAnonStructLit(expr) {
		const lt = this._typeOf(expr);
		const st = lt?.kind === "named" ? lt.underlying : lt;
		if (st?.kind !== "struct" || !(st.fields instanceof Map))
			return this._genFallbackCompositeLit(expr);
		const ownFields = ownStructFields(st);
		const values = new Map();
		const pendingBlanks = [];
		for (const e of expr.elems) {
			const val = this.genValueExpr(e.kind === "KeyValueExpr" ? e.value : e);
			if (e._blankField) {
				pendingBlanks.push(val);
				continue;
			}
			const name =
				e._positionalField ?? (e.kind === "KeyValueExpr" ? e.key.name : null);
			if (!name) continue;
			values.set(
				name,
				pendingBlanks.length > 0
					? `(${pendingBlanks.join(", ")}, ${val})`
					: val,
			);
			pendingBlanks.length = 0;
		}
		// Place `_` last when trailing blanks remain so they run after all
		// earlier fields while leaving `_` at its zero value.
		const blankEntry = ownFields.find(([name]) => name === "_");
		const ordered =
			pendingBlanks.length > 0 && blankEntry
				? [...ownFields.filter(([name]) => name !== "_"), blankEntry]
				: ownFields;
		const fields = ordered.map(([name, ft]) => {
			if (name === "_") {
				const z = this.zeroValueForType(ft);
				const v =
					pendingBlanks.length > 0 ? `(${pendingBlanks.join(", ")}, ${z})` : z;
				return `${jsMemberName(name)}: ${v}`;
			}
			return `${jsMemberName(name)}: ${values.get(name) ?? this.zeroValueForType(ft)}`;
		});
		return `{ ${fields.join(", ")} }`;
	},

	_genImplicitCompositeLit(expr) {
		// An elided `&T` (`[]*T{{1}}`) is built as `&T{1}` (elidedAddressOf).
		const lit = this._typeOf(expr);
		const tpLit = this._genTypeParamLit(expr);
		if (tpLit !== null) return tpLit;
		const typeName = lit?.name ?? lit?.underlying?.name;
		if (typeName && this.structNames.has(typeName)) {
			return this._genPositionalStructLit(typeName, expr);
		}
		// An elided anonymous struct (`[]struct{ A [2]int }{{}}`) has every field.
		const litBase = lit?.kind === "named" ? lit.underlying : lit;
		if (litBase?.kind === "struct") return this._genAnonStructLit(expr);
		if (this._isMapLit(expr)) return this._genMapLit(expr);
		const hasPositional = expr.elems.some((e) => e._positionalField);
		const hasKeyed = expr.elems.some((e) => e.kind === "KeyValueExpr");
		// `{2: 5}` inside `[2][3]int{…}` is an array, not an object.
		const indexed = this._litIndexedShape(expr) !== null;
		if (hasPositional || (hasKeyed && !indexed)) {
			const fields = expr.elems
				.map((e) => {
					if (e._positionalField)
						return `${e._positionalField}: ${this.genValueExpr(e)}`;
					return `${e.key.name ?? this.genExpr(e.key)}: ${this.genValueExpr(e.value)}`;
				})
				.join(", ");
			return `{ ${fields} }`;
		}
		const sparse = this._genSparseArrayLit(expr);
		if (sparse) return sparse;
		const elems = this._genLitElems(expr);
		const litShape = this._litSliceType(expr) ?? this._litArrayType(expr);
		return litShape ? this._sliceLitJs(litShape.elem, elems) : `[${elems}]`;
	},

	_genNamedWrapperLit(typeName, expr) {
		const namedType = this.checker?.types.get(typeName);
		const u = namedType?.underlying;
		if (u?.kind === "map") {
			return this._genMapLit(expr);
		}
		// Default: slice or array
		const sparse = this._genSparseArrayLit(expr);
		if (sparse) return sparse;
		const elems = this._genLitElems(expr);
		const litShape = this._litSliceType(expr) ?? this._litArrayType(expr);
		return litShape ? this._sliceLitJs(litShape.elem, elems) : `[${elems}]`;
	},

	// The slice type of a literal (through named types and a type
	// parameter's core type), or null.
	_litSliceType(expr) {
		let t = this.info?.coreTypeOf(this._infoNode(expr)) ?? this._typeOf(expr);
		while (t?.kind === "named") t = t.underlying;
		return t?.kind === "slice" ? t : null;
	},

	// A slice or array literal's backing from its elements: a typed array when
	// slices of `elem` are one, which for a type parameter the instantiation
	// decides (see `__tlit`), as `make` and `append` do.
	_sliceLitJs(elem, elemsJs) {
		const ctor = typedArrayConstructorForElem(elem);
		if (ctor) return `new ${ctor}([${elemsJs}])`;
		const f =
			elem?.kind === "typeParam" ? this._typeParamZeroFactory(elem.name) : null;
		if (!f) return `[${elemsJs}]`;
		this.useHelper("generics");
		return `__tlit(${f}, [${elemsJs}])`;
	},

	// `n` zero elements of a slice of `elem`.
	_sliceZeroJs(elem, n) {
		const f =
			elem?.kind === "typeParam" ? this._typeParamZeroFactory(elem.name) : null;
		if (!f) return this.zeroValueForType({ kind: "array", size: n, elem });
		this.useHelper("generics");
		return `__mkt(${f}, ${n})`;
	},

	// ── Helpers ───────────────────────────────────────────────────

	_genComplexOperand(expr) {
		if (
			isComplex(this._typeOf(expr)) ||
			this.info?.isAsComplex(this._infoNode(expr))
		)
			return this.genExpr(expr);
		return `{ re: ${this.genExpr(expr)}, im: 0 }`;
	},

	getTypeName(typeNode) {
		if (!typeNode) return null;
		const resolved = this.info?.resolvedNameOf(this._infoNode(typeNode));
		if (resolved) return resolved;
		const stdName = this.info?.stdNameOf(this._infoNode(typeNode));
		if (stdName) return stdName;
		if (typeNode.kind === "TypeName")
			return this._aliasTarget(this._dequalify(typeNode.name));
		if (typeNode.kind === "GenericTypeName") return typeNode.name;
		if (typeNode.kind === "Ident") return this._aliasTarget(typeNode.name);
		if (typeNode.kind === "InstantiationExpr")
			return this.getTypeName(typeNode.expr);
		if (typeNode.kind === "SelectorExpr") {
			const base = this.getTypeName(typeNode.expr);
			if (this.bundledPackages.has(base)) {
				// `p.A` for `type A = Base` in p: no class is emitted for A.
				const t = this.checker?.types.get(`${base}.${typeNode.field}`);
				return t?.kind === "named" && t.name ? t.name : typeNode.field;
			}
			return `${base}.${typeNode.field}`;
		}
		return null;
	},

	// `type A = Base`: no class is emitted for A, so it names Base's.
	_aliasTarget(name) {
		const t = this.checker?.types.get(name);
		return t?.kind === "named" &&
			t.name &&
			t.name !== name &&
			!name.includes(".")
			? t.name
			: name;
	},

	// Bundled GoFront packages are inlined, so `pkg.T` names the class `T`.
	_dequalify(name) {
		const dot = name.indexOf(".");
		if (dot < 0) return name;
		return this.bundledPackages.has(name.slice(0, dot))
			? name.slice(dot + 1)
			: name;
	},

	isIntType(t) {
		if (!t) return false;
		if (t.kind === "untyped") return t.base === "int";
		const base = t.kind === "named" ? t.underlying : t;
		return base?.kind === "basic" && INT_TYPE_NAMES.has(base.name);
	},

	// Returns true if the AST node contains a function call (side-effect risk).
	_hasCallExpr(node, seen = new Set()) {
		if (!node || typeof node !== "object") return false;
		if (seen.has(node)) return false;
		seen.add(node);
		if (node.kind === "CallExpr") return true;
		for (const [k, v] of Object.entries(node)) {
			if (k.startsWith("_") || k === "scope") continue;
			if (v && typeof v === "object" && this._hasCallExpr(v, seen)) return true;
		}
		return false;
	},

	// ── Generic zero values (see HELPER_GENERICS) ─────────────────

	// JS condition: type parameter `name` was instantiated with a struct (its
	// zero value is a mutable struct object, which is its own pointer when
	// erased; maps are empty or frozen, and complex numbers are frozen).
	_boxedTypeParamCond(ref) {
		const tpName = this._boxedTypeParams?.get(
			this._declOf(ref) ?? ref?.name ?? ref,
		);
		if (!tpName || !this._typeParamZeroFactory(tpName)) return null;
		return this._typeParamIsStructJs(tpName);
	},

	_boxInitJs(ref, valJs, structValJs = valJs) {
		const cond = this._boxedTypeParamCond(ref);
		return cond
			? `(${cond} ? ${structValJs} : { value: ${valJs} })`
			: `{ value: ${valJs} }`;
	},

	_boxedReadJs(ref) {
		const name = ref.name ?? ref;
		const cond = this._boxedTypeParamCond(ref);
		return cond ? `(${cond} ? ${name} : ${name}.value)` : `${name}.value`;
	},

	_typeParamIsStructJs(name) {
		const f = this._typeParamZeroFactory(name);
		return f
			? `(${f}.k !== "complex64" && ${f}.k !== "complex128" && ((__z) => __z !== null && typeof __z === "object" && !Array.isArray(__z) && !ArrayBuffer.isView(__z) && !Object.isFrozen(__z) && (Object.getPrototypeOf(__z) !== null && Object.getPrototypeOf(Object.getPrototypeOf(__z)) !== null || Object.keys(__z).length > 0))(${f}()))`
			: "false";
	},

	// JS condition: type parameter `name` was instantiated with an array (its
	// zero value is a mutable array or typed array; a slice's zero is null,
	// and SIMD vectors are frozen arrays).  A pointer to it is a `{ value }`
	// box around the array.
	_typeParamIsArrayJs(name) {
		const f = this._typeParamZeroFactory(name);
		return f
			? `((__z) => (Array.isArray(__z) && !Object.isFrozen(__z)) || ArrayBuffer.isView(__z))(${f}())`
			: "false";
	},

	// The zero-value factory bound to type parameter `name` in the code being
	// emitted (`$z_T`), or null outside a generic body.
	_typeParamZeroFactory(name) {
		return this._typeParamZeros?.get(name) ?? null;
	},

	// The typed-array constructor for a slice or array element: from its
	// resolved type, else from the spelling of its type node.  A spelling that
	// a type parameter in scope binds (`func F[int32 any]`) names no basic type.
	_typedCtorForElem(resolved, node) {
		const byType = typedArrayConstructorForElem(resolved);
		if (byType || resolved || !node?.name) return byType;
		if (this._typeParamZeroFactory(node.name)) return null;
		const named = this.checker?.types?.get(node.name);
		return typedArrayConstructorForElem(
			named ?? { kind: "basic", name: node.name },
		);
	},

	// Runs `fn` with type parameters `names` bound to the factories `$z_<name>`.
	_withoutNatives(fn) {
		const saved = this.natives;
		this.natives = false;
		try {
			return fn();
		} finally {
			this.natives = saved;
		}
	},

	_withTypeParamZeros(names, fn) {
		const prev = this._typeParamZeros;
		this._typeParamZeros = names
			? new Map(names.map((n) => [n, `$z_${n}`]))
			: null;
		try {
			return fn();
		} finally {
			this._typeParamZeros = prev;
		}
	},

	// A factory `() => zero` for type `t`: what a generic callee receives for
	// one of its type parameters.
	zeroFactoryFor(t) {
		if (t?.kind === "typeParam") {
			const bound = this._typeParamZeroFactory(t.name);
			if (bound) return bound;
		}
		this.useHelper("generics");
		if (this._is64BitUnsigned(t)) return "__zu64";
		if (isComplex(t)) return "__zc";
		// A pointer and an interface value say so, as map keys differ by it.
		const u = this._underlyingOf(t);
		if (u?.kind === "pointer") return "__zp";
		if (isAny(u) || u?.kind === "interface") return "__zi";
		// A type whose slices are typed arrays says which (see `__tnz`).
		const typedCtor = typedArrayConstructorForElem(t);
		if (typedCtor) return `__zt.${typedCtor}`;
		const zero = this.zeroValueForType(t);
		return Object.hasOwn(SHARED_ZERO_FACTORIES, zero)
			? SHARED_ZERO_FACTORIES[zero]
			: `() => (${zero})`;
	},

	// One factory per type parameter of generic function or type `generic`.
	// `withInfo`: the callee needs the instantiated types (see type-info.js).
	_typeArgFactories(typeParams, typeArgs, withInfo = false) {
		return typeParams.map((_, i) =>
			withInfo
				? this._typeInfoFactory(typeArgs?.[i])
				: this.zeroFactoryFor(typeArgs?.[i]),
		);
	},

	// `new Box(args…, [factories])` for an instance of generic struct `name`
	// with `typeArgs`; fields without an argument start at their zero value.
	// Null when `name` is not a generic struct.
	// `new(T)` for a type parameter: erased, a struct instantiation is its own
	// pointer.
	_newOfTypeParam(base, arg) {
		const zero = this.zeroValueForExpr(
			arg.kind === "TypeExpr" ? arg.type : arg,
		);
		this.useHelper("ifaceBox");
		return `((__v) => (${this._typeParamIsStructJs(base.name)} ? __ifp(__v) : { value: __v }))(${zero})`;
	},

	// A pointer to an anonymous struct is the plain object its value is too:
	// the \`__p\` mark tells it from a value, so \`==\` compares it by address
	// wherever it is held (see \`__ifsc\`). \`js\` is the pointer, \`t\` the
	// struct type.
	_markAnonStructPtr(t, js) {
		const base = t?.kind === "named" ? namedUnderlying(t, this.checker) : t;
		if (
			base?.kind !== "struct" ||
			this._structClassName(t) ||
			this._structClassName(base)
		)
			return js;
		this.useHelper("ifaceBox");
		return `__ifp(${js})`;
	},

	_genericStructNew(name, typeArgs, args = [], trailingBlanks = []) {
		const generic = this.checker?.types.get(name);
		const st = generic?.underlying;
		const cls = this._dequalify(name);
		if (!generic?._generic || generic._generic.isAlias) return null;
		if (st?.kind !== "struct") return null;
		if (!this.structNames.has(cls)) return null;
		const tps = generic._generic.typeParams;
		// One argument per constructor parameter (`_collectStructFields`).
		const vals = Array.from(
			{ length: liveStructFields(st).length },
			(_, i) => args[i] ?? "undefined",
		);
		const tz = this._typeArgFactories(
			tps,
			typeArgs,
			this._genericTypeNeedsTypeInfo(generic) ||
				typeArgs?.some((t) => mentionsTypeParam(t)),
		);
		const id = instanceId(typeArgs, (t) => this._dynTypeName(t));
		if (id !== null) tz.push(JSON.stringify(id));
		else {
			const runtimeId = this._runtimeInstanceId(typeArgs);
			if (runtimeId) tz.push(runtimeId);
		}
		const tzArg = `[${tz.join(", ")}]`;
		vals.push(
			trailingBlanks.length > 0
				? `(${trailingBlanks.join(", ")}, ${tzArg})`
				: tzArg,
		);
		return `new ${jsClassName(cls)}(${vals.join(", ")})`;
	},

	// Returns the JS zero-value literal for a basic type name, or null if not a basic type.
	_zeroForBasicName(name) {
		return Object.hasOwn(ZERO_FOR_BASIC, name) ? ZERO_FOR_BASIC[name] : null;
	},

	_zeroForNamedType(name) {
		const named = this.checker?.types.get(name);
		// A vector's zero by its type's kind, never its name: a local package
		// may declare its own F32x4 struct.
		const u = named?.kind === "named" ? named.underlying : named;
		if (u?.kind === "simd") {
			return u.simd === "Mask32x4"
				? "Object.freeze([false, false, false, false])"
				: "Object.freeze([0, 0, 0, 0])";
		}
		// An alias of an instantiated generic struct (`type IntPair = Pair[int]`)
		// needs the instantiation's zero-value factories.
		const inst = named?.typeArgs?.length
			? this._genericStructNew(named.name, named.typeArgs)
			: null;
		if (inst) return inst;
		// A transparent alias resolves to its target type directly.
		if (named && named.kind !== "named") return this.zeroValueForType(named);
		const u2 = named?.kind === "named" ? named.underlying : null;
		if (
			u2 &&
			u2.kind !== "struct" &&
			u2.kind !== "interface" &&
			u2.kind !== "named"
		)
			return this.zeroValueForType(u2);
		if (named?.kind === "named" && u2?.kind === "struct") {
			const clsName = named.name ?? this._dequalify(name);
			if (this.structNames.has(clsName)) return `new ${jsClassName(clsName)}()`;
		}
		name = this._dequalify(name);
		if (this.structNames.has(name)) return `new ${jsClassName(name)}()`;
		return "null";
	},

	zeroValueForTypeNode(typeNode) {
		if (!typeNode) return "null";
		switch (typeNode.kind) {
			case "Ident":
			case "TypeName": {
				const factory = this._typeParamZeroFactory(typeNode.name);
				if (factory) return `${factory}()`;
				const basic = this._zeroForBasicName(typeNode.name);
				if (basic !== null) return basic;
				return this._zeroForNamedType(typeNode.name);
			}
			case "SliceType":
				return "null";
			case "ArrayType": {
				const n = Number(typeNode.size?.value ?? 0) || 0;
				// A type parameter the instantiation's factory decides at run time
				// (see `__mkt`).
				const elemName =
					typeNode.elem?.kind === "Ident" || typeNode.elem?.kind === "TypeName"
						? typeNode.elem.name
						: null;
				const f = elemName ? this._typeParamZeroFactory(elemName) : null;
				if (f) return this._typeParamArrayZero(f, n);
				const ctor = this._typedCtorForElem(null, typeNode.elem);
				return this._arrayZero(
					n,
					ctor,
					this.zeroValueForTypeNode(typeNode.elem),
					this._needsFreshZero(null, typeNode.elem),
				);
			}
			case "MapType":
				return this._nilMapZero();
			case "PointerType":
				return "null";
			case "StructType": {
				const parts = [];
				for (const f of typeNode.fields) {
					if (f.embedded) {
						const en = embeddedFieldName({
							embeddedName: f.embeddedName,
							astType: f.type,
						});
						if (en)
							parts.push(
								`${jsMemberName(en)}: ${this.zeroValueForTypeNode(f.type)}`,
							);
						continue;
					}
					for (const n of f.names ?? []) {
						parts.push(
							`${jsMemberName(n)}: ${this.zeroValueForTypeNode(f.type)}`,
						);
					}
				}
				return `{ ${parts.join(", ")} }`;
			}
			case "GenericTypeName":
			case "InstantiationExpr": {
				const inst = this._genericStructNew(
					this.getTypeName(typeNode),
					this._typeArgsOf(typeNode),
				);
				if (inst) return inst;
				// A generic alias zeroes as the type it stands for.
				const asserted = this._assertTypeOf(typeNode);
				return asserted ? this.zeroValueForType(asserted) : "null";
			}
			default:
				return "null";
		}
	},

	// A nil map: a fresh tagged `{}` in js packages (`m == nil` holds while it
	// stays empty); in strict mode the frozen `__nilmap`, which panics on write.
	_nilMapZero() {
		this.useHelper(this.strict ? "nilMap" : "nm");
		return this.strict ? "__nilmap" : "__nm()";
	},

	// Whether the zero value of a type is a mutable object that every element
	// of a slice or array needs its own copy of. Decided from the Go type (or,
	// when only the AST type node is known, from the node), never from the
	// emitted JS text. Immutable zeros (numbers, strings, nil, the frozen
	// complex zero, the frozen strict-mode nil map) may be shared.
	_needsFreshZero(t, node) {
		if (t) {
			switch (t.kind) {
				case "basic":
					return false;
				case "slice":
				case "pointer":
				case "func":
				case "interface":
				case "chan":
					return false;
				case "map":
					return !this.strict;
				case "named":
					return !(
						t.underlying?.kind === "basic" ||
						t.underlying?.kind === "slice" ||
						t.underlying?.kind === "pointer" ||
						t.underlying?.kind === "func" ||
						t.underlying?.kind === "interface" ||
						t.underlying?.kind === "chan" ||
						(t.underlying?.kind === "map" && this.strict)
					);
				default:
					return true;
			}
		}
		if (!node) return false;
		switch (node.kind) {
			case "SliceType":
			case "PointerType":
			case "FuncType":
			case "InterfaceType":
			case "ChanType":
				return false;
			case "MapType":
				return !this.strict;
			case "Ident":
			case "TypeName":
				return this._zeroForBasicName(node.name) === null;
			default:
				return true;
		}
	},

	_arrayZero(n, ctor, elemZero, elemFresh) {
		if (ctor) return `new ${ctor}(${n})`;
		if (n === 0) return "[]";
		if (elemFresh) return `Array.from({ length: ${n} }, () => (${elemZero}))`;
		return `new Array(${n}).fill(${elemZero})`;
	},

	// `__mkt(f, n)`: n zero elements of the type the factory `f` makes — a
	// typed array when its slices are one, else n fresh zero values.
	_typeParamArrayZero(f, n) {
		this.useHelper("generics");
		return `__mkt(${f}, ${n})`;
	},

	// zeroValueForType operates on typechecker type objects (not AST type nodes).
	zeroValueForType(t) {
		if (!t) return "null";
		switch (t.kind) {
			case "basic":
				return this._zeroForBasicName(t.name) ?? "null";
			case "slice":
				return "null";
			case "array": {
				const n = Number(t.size ?? 0) || 0;
				// A type-parameter element: the instantiation's factory says whether
				// its slices are typed arrays (see `__mkt`).
				const f =
					t.elem?.kind === "typeParam"
						? this._typeParamZeroFactory(t.elem.name)
						: null;
				if (f) return this._typeParamArrayZero(f, n);
				return this._arrayZero(
					n,
					typedArrayConstructorForElem(t.elem),
					this.zeroValueForType(t.elem),
					this._needsFreshZero(t.elem),
				);
			}
			case "map":
				return this._nilMapZero();
			case "struct": {
				const fields = ownStructFields(t)
					.map(
						([name, ft]) =>
							`${jsMemberName(name)}: ${this.zeroValueForType(ft)}`,
					)
					.join(", ");
				return `{ ${fields} }`;
			}
			case "named":
				return (
					this._genericStructNew(t.name, t.typeArgs) ??
					this._zeroForNamedType(t.name)
				);
			case "typeParam": {
				const factory = this._typeParamZeroFactory(t.name);
				return factory ? `${factory}()` : "null";
			}
			default:
				return "null";
		}
	},

	// Emit a JS boolean expression that checks whether `val` matches type node `t`.
	_typeCheckExpr(typeNode, val) {
		if (!typeNode) return "true";
		if (typeNode.kind === "TypeName")
			return this._typeNameCheckExpr(typeNode.name, val);
		const generic = this._genericInstanceCheck(typeNode, val);
		if (generic) return generic;
		const dynamic = this._dynTypeCheck(typeNode, val);
		if (dynamic) return dynamic;
		const extended = this._namedOrIfaceCheckExpr(typeNode, val);
		if (extended) return extended;
		if (
			typeNode.kind === "PointerType" &&
			typeNode.base?.kind === "TypeName" &&
			this.structNames.has(this._qualifiedStructName(typeNode.base.name))
		) {
			const name = this._qualifiedStructName(typeNode.base.name);
			return `(${val} instanceof ${jsClassName(name)} && ${val}.__v !== true)`;
		}
		return "true";
	},

	// `Stack[int]` / `*Stack[int]`: the class test plus the instantiation
	// recorded on the instance (an instance without one matches any).
	_genericInstanceCheck(typeNode, val) {
		const isPtr = typeNode.kind === "PointerType";
		const base = isPtr ? typeNode.base : typeNode;
		if (base?.kind !== "GenericTypeName") return null;
		const baseTypeArgs = this._typeArgsOf(base);
		if (!baseTypeArgs) return null;
		// A generic alias is the type it stands for, not a class of its own.
		if (this.checker?.types.get(base.name)?._generic?.isAlias) return null;
		const cls =
			this.info?.resolvedNameOf(this._infoNode(base)) ??
			this._dequalify(base.name);
		const isStruct = this.structNames.has(cls);
		const namedInfo = !isStruct
			? this._namedBoxInfo(this.checker?.types.get(base.name))
			: null;
		if (!isStruct && !namedInfo) return null;
		const generic = this.checker?.types.get(base.name)?._generic;
		const id = instanceId(baseTypeArgs, (t) => this._dynTypeName(t));
		let check = isStruct
			? isPtr
				? `${val} instanceof ${jsClassName(cls)} && ${val}.__v !== true`
				: `${val} instanceof ${jsClassName(cls)} && ${val}.__p !== true`
			: `${val} instanceof ${isPtr ? `${namedInfo.cls}$Ptr` : namedInfo.cls}`;
		const want =
			id !== null ? JSON.stringify(id) : this._runtimeInstanceId(baseTypeArgs);
		if (want && generic) {
			this.useHelper("generics");
			const at = generic.typeParams.length;
			check += ` && (${val}[__tz]?.[${at}] ?? ${want}) === ${want}`;
		}
		return `(${check})`;
	},

	zeroValueForExpr(expr) {
		return this.zeroValueForTypeNode(expr);
	},

	_genSimdEquality(expr) {
		if (expr.op !== "==" && expr.op !== "!=") return null;
		if (!this._isSimdValueType(this._typeOf(expr.left))) return null;
		this.useHelper("simd");
		const cmp = `__simd_equal(${this.genExpr(expr.left)}, ${this.genExpr(expr.right)})`;
		return expr.op === "==" ? cmp : `!${cmp}`;
	},

	_isSimdValueType(t) {
		const base = t?.kind === "named" ? t.underlying : t;
		return base?.kind === "simd";
	},

	// Returns true if the type is a struct or array (uses value comparison with __equal).
	_isStructOrArrayType(t) {
		if (!t) return false;
		const base = t.kind === "named" ? t.underlying : t;
		return base?.kind === "struct" || base?.kind === "array";
	},

	_genComplexBinary(expr) {
		const l = this._genComplexOperand(expr.left);
		const r = this._genComplexOperand(expr.right);
		switch (expr.op) {
			case "+":
			case "-":
			case "*":
			case "/":
				return this._genComplexArith(
					expr.op,
					l,
					r,
					isComplex64(this._typeOf(expr)),
				);
			case "==":
				return this._genComplexEquality("===", "&&", l, r);
			case "!=":
				return this._genComplexEquality("!==", "||", l, r);
		}
	},

	// `l == r` / `l != r` on complex operands: each component reads both
	// operands, so an operand that calls a function is bound once first.
	_genComplexEquality(cmp, join, l, r) {
		const pure = (js) => !js.includes("(");
		if (pure(l) && pure(r))
			return `(${l}.re ${cmp} ${r}.re ${join} ${l}.im ${cmp} ${r}.im)`;
		return `((__a, __b) => __a.re ${cmp} __b.re ${join} __a.im ${cmp} __b.im)(${l}, ${r})`;
	},

	// `l op r` for complex operands.  A complex64 result has float32
	// components, as in Go (where the arithmetic runs in float64 and the
	// result is narrowed).
	_genComplexArith(op, l, r, is64) {
		let re;
		let im;
		let call = null;
		if (op === "+" || op === "-") {
			re = `${l}.re ${op} ${r}.re`;
			im = `${l}.im ${op} ${r}.im`;
		} else {
			const helper = op === "*" ? "cmul" : "cdiv";
			this.useHelper(helper);
			call = `__${helper}(${l}, ${r})`;
		}
		if (!is64) return call ?? `{ re: ${re}, im: ${im} }`;
		if (call)
			return `((__z) => ({ re: Math.fround(__z.re), im: Math.fround(__z.im) }))(${call})`;
		return `{ re: Math.fround(${re}), im: Math.fround(${im}) }`;
	},

	_genBinaryExpr(expr) {
		// An interface operand decides the comparison, also next to a complex
		// one: it is not complex arithmetic.
		if (this._isIfaceEquality(expr)) return this._genIfaceEquality(expr);

		if (
			isComplex(this._typeOf(expr)) ||
			isComplex(this._typeOf(expr.left)) ||
			isComplex(this._typeOf(expr.right))
		)
			return this._genComplexBinary(expr);

		const simdEq = this._genSimdEquality(expr);
		if (simdEq !== null) return simdEq;

		const nilMap = this._genNilMapCompare(expr);
		if (nilMap) return nilMap;

		const anyNil = this._genAnyNilCompare(expr);
		if (anyNil) return anyNil;

		const tpEq = this._genTypeParamEquality(expr);
		if (tpEq) return tpEq;

		if (this._isStructEquality(expr)) {
			const cmp = this._genValueEqual(
				this._typeOf(expr.left),
				this.genExpr(expr.left),
				this.genExpr(expr.right),
			);
			return expr.op === "==" ? cmp : `!${cmp}`;
		}

		const ptrCmp = this._genPointerEquality(expr);
		if (ptrCmp !== null) return ptrCmp;

		if (this._is64BitInt(this._typeOf(expr)))
			return this._gen64BitBinaryExpr(expr);

		if (
			(this.strict ||
				this._isFloat32(this._typeOf(expr)) ||
				this._isWideNumberBitOp(expr.op, this._typeOf(expr))) &&
			this._needsStrictOp(expr.op, this._typeOf(expr))
		) {
			const l = this.genExpr(expr.left);
			const r = this.genExpr(expr.right);
			return this._genStrictBinary(
				expr.op,
				l,
				r,
				this._typeOf(expr),
				this._typeOf(expr.right),
				this._hasCallExpr(expr.left) || this._hasCallExpr(expr.right),
			);
		}

		return this._genStandardBinaryExpr(expr);
	},

	_gen64BitBinaryExpr(expr) {
		let l = this.genExpr(expr.left);
		let r = this.genExpr(expr.right);
		// An untyped operand is a literal (`3` -> `3n`) or a named constant,
		// which holds a Number.
		const opts = { fallbackBigInt: true };
		if (this._typeOf(expr.left)?.kind === "untyped")
			l = this._const64Js(expr.left, l, opts);
		else if (!this._is64BitInt(this._typeOf(expr.left))) l = `BigInt(${l})`;
		if (this._typeOf(expr.right)?.kind === "untyped")
			r = this._const64Js(expr.right, r, opts);
		else if (!this._is64BitInt(this._typeOf(expr.right))) r = `BigInt(${r})`;
		return this._gen64BitBinary(expr.op, l, r, this._typeOf(expr));
	},

	_tconvBinaryOperands(expr, l, r) {
		// A shift's operand never takes the type of its count.
		if (expr.op === "<<" || expr.op === ">>") return [l, r];
		if (
			this._typeOf(expr.left)?.kind === "typeParam" &&
			this._typeOf(expr.right)?.kind === "untyped"
		) {
			const factory = this._typeParamZeroFactory(this._typeOf(expr.left).name);
			if (factory) {
				this.useHelper("generics");
				r = `__tconv(${factory}, ${r})`;
			}
		} else if (
			this._typeOf(expr.right)?.kind === "typeParam" &&
			this._typeOf(expr.left)?.kind === "untyped"
		) {
			const factory = this._typeParamZeroFactory(this._typeOf(expr.right).name);
			if (factory) {
				this.useHelper("generics");
				l = `__tconv(${factory}, ${l})`;
			}
		}
		return [l, r];
	},

	_coerceUntyped64(expr, l, r, isLeft64, isRight64) {
		if (expr.op === "<<" || expr.op === ">>") return [l, r];
		if (isLeft64 && this._typeOf(expr.right)?.kind === "untyped") {
			return [l, this._const64Js(expr.right, r)];
		} else if (isRight64 && this._typeOf(expr.left)?.kind === "untyped") {
			return [this._const64Js(expr.left, l), r];
		}
		return [l, r];
	},

	_coerceMixed64(expr, l, r, isLeft64, isRight64) {
		const isShift = expr.op === "<<" || expr.op === ">>";
		if (isLeft64 && !isRight64 && !isShift) r = `BigInt(${r})`;
		else if (isRight64 && !isLeft64 && !isShift) l = `BigInt(${l})`;
		if (isShift) r = this._looseShiftCount(r, this._typeOf(expr.right));
		return [l, r];
	},

	_wrapBinaryResult(expr, res, isLeft64, isRight64) {
		const isCmp =
			expr.op === "==" ||
			expr.op === "!=" ||
			expr.op === "<" ||
			expr.op === "<=" ||
			expr.op === ">" ||
			expr.op === ">=";
		return (isLeft64 || isRight64) && !isCmp ? `Number(${res})` : res;
	},

	_genStandardBinaryExpr(expr) {
		const jsOp = this._emittedBinaryOp(expr) ?? "/";
		const operand = (child, isRight) =>
			wrapForJsOp(
				this.genExpr(child),
				this._emittedBinaryOp(child),
				jsOp,
				isRight,
			);
		let [l, r] = this._tconvBinaryOperands(
			expr,
			operand(expr.left, false),
			operand(expr.right, true),
		);
		const isLeft64 = this._is64BitInt(this._typeOf(expr.left));
		const isRight64 = this._is64BitInt(this._typeOf(expr.right));
		[l, r] = this._coerceUntyped64(expr, l, r, isLeft64, isRight64);
		[l, r] = this._coerceMixed64(expr, l, r, isLeft64, isRight64);

		if (expr.op === "&^") {
			const rCode = this.genExpr(expr.right);
			const rP =
				this._emittedBinaryOp(expr.right) !== null ? `(${rCode})` : rCode;
			return this._wrapBinaryResult(expr, `${l} & ~${rP}`, isLeft64, isRight64);
		}
		if (this._isIntDivision(expr)) return `Math.trunc(${l} / ${r})`;
		return this._wrapBinaryResult(
			expr,
			`${l} ${jsOp} ${r}`,
			isLeft64,
			isRight64,
		);
	},

	// `m == nil` / `m != nil` on a map: true for a nil map (null, the strict
	// sentinel, or an untouched js-package zero map), false for `map[K]V{}`.
	_nilMapOperand(expr) {
		if (expr.op !== "==" && expr.op !== "!=") return null;
		const other = this._isNilLiteral(expr.right)
			? expr.left
			: this._isNilLiteral(expr.left)
				? expr.right
				: null;
		if (!other) return null;
		const t =
			this._typeOf(other)?.kind === "named"
				? this._typeOf(other).underlying
				: this._typeOf(other);
		return t?.kind === "map" ||
			this.info?.coreTypeOf(this._infoNode(other))?.kind === "map" ||
			this.info?.isNilableUnion(this._infoNode(other))
			? other
			: null;
	},

	_genNilMapCompare(expr) {
		const operand = this._nilMapOperand(expr);
		if (!operand) return null;
		this.useHelper(this.strict ? "nilMap" : "nm");
		const cmp = `__isnm(${this.genExpr(operand)})`;
		return expr.op === "==" ? cmp : `!${cmp}`;
	},

	// `a == b` on type-parameter operands: __geq compares structs and arrays by value.
	_genTypeParamEquality(expr) {
		if (expr.op !== "==" && expr.op !== "!=") return null;
		const t = this._typeOf(expr.left);
		if (
			t?.kind !== "typeParam" ||
			this._typeOf(expr.right)?.kind !== "typeParam"
		)
			return null;
		const factory = this._typeParamZeroFactory(t.name);
		if (!factory) return null;
		this.useHelper("equal");
		this.useHelper("geq");
		const cmp = `__geq(${factory}, ${this.genExpr(expr.left)}, ${this.genExpr(expr.right)})`;
		return expr.op === "==" ? cmp : `!${cmp}`;
	},

	// `l == r` on operands of struct or array type `t`. One that may hold a
	// float, complex or interface value is compared with itself through a
	// copy (pointers in it stay shared): a NaN in it is unequal to itself, and
	// an uncomparable value in an interface field panics.
	_genValueEqual(t, l, r) {
		this.useHelper("equal");
		if (!this._mayBeSelfUnequal(t)) return `__equal(${l}, ${r})`;
		return `__equal(${l}, ${r}, (__x) => ${this._cloneJs(t, "__x")})`;
	},

	_mayBeSelfUnequal(t, depth = 0) {
		if (!t || depth > 8) return false;
		// A type argument may be a float, a complex or an interface type.
		if (t.kind === "typeParam" || this._isIfaceType(t)) return true;
		const u = this._underlyingOf(t) ?? t;
		switch (u.kind) {
			case "basic":
				return /^(untyped )?(float|complex)/.test(u.name);
			case "interface":
				return true;
			case "array":
				return this._mayBeSelfUnequal(u.elem, depth + 1);
			case "struct":
				return [...(u.fields?.values() ?? [])].some((f) =>
					this._mayBeSelfUnequal(f, depth + 1),
				);
			default:
				return false;
		}
	},

	_isStructEquality(expr) {
		return (
			(expr.op === "==" || expr.op === "!=") &&
			this._isStructOrArrayType(this._typeOf(expr.left))
		);
	},

	_isIfaceType(t) {
		return isAny(t) || this._isInterfaceType(t);
	},

	// Interface comparisons go through __ifeq so boxed named values compare by
	// dynamic type and value, as in Go (`err == ErrNotFound`).
	_isIfaceEquality(expr) {
		if (expr.op !== "==" && expr.op !== "!=") return false;
		if (this._isNilLiteral(expr.left) || this._isNilLiteral(expr.right))
			return false;
		return (
			this._isIfaceType(this._typeOf(expr.left)) ||
			this._isIfaceType(this._typeOf(expr.right))
		);
	},

	_genIfaceEquality(expr) {
		this.useHelper("ifeq");
		// A JS-dynamic operand holds a JavaScript value: functions compare by
		// identity there.
		const dyn =
			anyKind(this._typeOf(expr.left)) === "dynamic" ||
			anyKind(this._typeOf(expr.right)) === "dynamic"
				? ", true"
				: "";
		const cmp = `__ifeq(${this._genIfaceOperand(expr.left)}, ${this._genIfaceOperand(expr.right)}${dyn})`;
		return expr.op === "==" ? cmp : `!${cmp}`;
	},

	// Convert an already-evaluated pointer expression `js` of static pointer
	// type `t` into its interface representation (for `__ifeq`).
	_boxPtrForIface(js, t) {
		if (t.base?.kind === "typeParam") {
			const f = this._typeParamZeroFactory(t.base.name);
			this.useHelper("ifaceBox");
			return f ? `__pbs(${js}, ${f})` : `__pbs(${js})`;
		}
		if (this._namedBoxInfo(t.base))
			return this._genNamedIfaceBox(js, t.base, true);
		const nilBox = this._structPtrNil(`__ifp(${js})`, t);
		if (nilBox) {
			this.useHelper("ifaceBox");
			return nilBox;
		}
		const tag = this._dynTypeTag(t);
		if (tag) {
			this.useHelper("ifaceBox");
			const inner =
				this._underlyingOf(t.base)?.kind === "struct" ? `__ifp(${js})` : js;
			return `__ity(${inner}, ${JSON.stringify(tag)}, true)`;
		}
		const dyn = mentionsTypeParam(t) ? this._dynTypeKeyExpr(t) : null;
		if (!dyn) return js;
		this.useHelper("ifaceBox");
		return `__ity(${js}, ${dyn}, true)`;
	},

	// Convert an already-evaluated JS expression `js` of static type `t` into
	// its interface representation (for `__ifeq` in `==` and `switch`).
	_boxForIface(js, t) {
		if (!t || this._isIfaceType(t)) return js;
		if (t.kind === "pointer") return this._boxPtrForIface(js, t);
		if (t.kind === "typeParam") {
			const f = this._typeParamZeroFactory(t.name);
			return f ? `(${f}.b ?? ${f}.fb ?? ((__v) => __v))(${js})` : js;
		}
		if (this._namedBoxInfo(t)) return this._genNamedIfaceBox(js, t, false);
		const tag = t.kind === "basic" ? this._dynTypeTag(t) : null;
		return tag ? this._ityCall(js, JSON.stringify(tag), t) : js;
	},

	// `js`, one element of a multi-value call whose static type is `t`, as the
	// interface variable it initialises holds it.
	_boxTupleElemForIface(js, t) {
		if (!t || this._isIfaceType(t)) return js;
		const boxed = this._boxForIface(js, t);
		if (boxed !== js) return boxed;
		const meta = this.checker?._ifaceBoxMeta(t);
		return meta ? this._ifaceBoxWrap(js, meta.box, meta.ptrFields) : js;
	},

	_isPreboxedIfaceOperand(e) {
		const src = e._ifaceSrc;
		if (!src) return false;
		if (this._ityTag(e) || src.kind === "typeParam") return true;
		if (src.kind === "pointer" && src.base?.kind === "typeParam") return true;
		return isGenericComposite(src) && Boolean(this._dynTypeKeyExpr(src));
	},

	// A concrete operand compared with an interface is converted to an interface first.
	_genIfaceOperand(e) {
		if (
			e._ifaceBox ||
			this._isIfaceType(this._typeOf(e)) ||
			this._isPreboxedIfaceOperand(e)
		)
			return this.genExpr(e);
		return this._boxForIface(this.genExpr(e), this._typeOf(e));
	},

	_isIntDivision(expr) {
		return (
			expr.op === "/" &&
			((this.isIntType(this._typeOf(expr.left)) &&
				this.isIntType(this._typeOf(expr.right))) ||
				// `x / 2.0` types as int when x is an integer.
				this.isIntType(this._typeOf(expr)))
		);
	},

	// The `any` operand of `x == nil` / `x != nil` (JS documents a nil slice
	// stored in an `any` as equal to nil, though it keeps a type tag), or null.
	_anyNilOperand(expr) {
		if (expr.op !== "==" && expr.op !== "!=") return null;
		const operand = this._isNilLiteral(expr.right)
			? expr.left
			: this._isNilLiteral(expr.left)
				? expr.right
				: null;
		return operand && this._isIfaceType(this._typeOf(operand)) ? operand : null;
	},

	_genAnyNilCompare(expr) {
		const operand = this._anyNilOperand(expr);
		if (!operand) return null;
		const test = `((__a) => __a == null || (Array.isArray(__a) && __a.__nils === true))(${this.genExpr(operand)})`;
		return expr.op === "==" ? test : `!${test}`;
	},

	_isNilLiteral(expr) {
		return expr.kind === "BasicLit" && expr.litKind === "NIL";
	},

	// Top-level JS operator a BinaryExpr compiles to, or null when the output is atomic.
	_emittedBinaryOp(expr) {
		if (expr?.kind !== "BinaryExpr") return null;
		if (
			isComplex(this._typeOf(expr)) ||
			isComplex(this._typeOf(expr.left)) ||
			isComplex(this._typeOf(expr.right))
		)
			return null;
		if (this._isStructEquality(expr) || this._isIntDivision(expr)) return null;
		if (this._nilMapOperand(expr)) return null;
		if (this._anyNilOperand(expr)) return null;
		if (this._isIfaceEquality(expr)) return null;
		if (expr.op === "&^") return "&";
		if (expr.op === "==" || expr.op === "!=") {
			if (this._isNilLiteral(expr.left) || this._isNilLiteral(expr.right))
				return expr.op;
			return expr.op === "==" ? "===" : "!==";
		}
		return expr.op;
	},

	// `T(x)` with T a type parameter: converts by the instantiated type. A
	// slice `x` converted to a T whose type set holds arrays or array
	// pointers copies or shares its elements by the type argument's length.
	_genTypeParamConversion(name, inner, target, srcExpr) {
		const factory = name ? this._typeParamZeroFactory(name) : null;
		if (!factory) return null;
		const viaArray = this._genTypeParamSliceToArray(
			factory,
			inner,
			target,
			srcExpr,
		);
		if (viaArray) return viaArray;
		this.useHelper("generics");
		return `__tconv(${factory}, ${inner})`;
	},

	// `__ts2a(f, s, clone, sourceFactory)` for `P(s)` with a slice `s` and a
	// P whose type set holds an array or a pointer to one; null otherwise.
	_genTypeParamSliceToArray(factory, inner, target, srcExpr) {
		if (target?.kind !== "typeParam" || !this._isSliceSource(srcExpr))
			return null;
		const arrays = (this.checker?._constraintTerms(target, new Set()) ?? [])
			.map((u) => {
				const t = this._underlyingOf(u);
				return t?.kind === "pointer" ? this._underlyingOf(t.base) : t;
			})
			.filter((t) => t?.kind === "array");
		if (!arrays.length) return null;
		this.useHelper("ts2a");
		const clone = this._cloneJs(arrays[0].elem, "__e");
		const src = this._typeOf(srcExpr);
		const srcFactory =
			src?.kind === "typeParam" ? this._typeParamZeroFactory(src.name) : null;
		const args = [factory, inner];
		if (clone !== "__e" || srcFactory)
			args.push(clone === "__e" ? "null" : `(__e) => ${clone}`);
		if (srcFactory) args.push(srcFactory);
		return `__ts2a(${args.join(", ")})`;
	},

	_genTaggedFuncConv(t, arg) {
		const fnTag = this._taggedFuncTagExpr(t);
		if (!fnTag) return null;
		this.useHelper("ifaceBox");
		return `__tfn(${arg}, ${fnTag})`;
	},

	// A conversion expression: `(*[N]T)(s)` aliases a slice, any other
	// conversion goes through `_genTypeConversion`.
	_genConversionExpr(expr) {
		const inner = this.genExpr(expr.expr);
		return (
			this._genSliceToArrayPointer(this._typeOf(expr), expr.expr, inner) ??
			this._genTypeConversion(expr, inner)
		);
	},

	_genTypeConversion(expr, preInner = null) {
		const inner = preInner ?? this.genExpr(expr.expr);
		const t = expr.targetType;
		const viaParam = this._genTypeParamConversion(
			t?.name,
			inner,
			this._typeOf(expr),
			expr.expr,
		);
		if (viaParam) return viaParam;
		if (t?.name === "complex128" || t?.name === "complex64") {
			return isComplex(this._typeOf(expr.expr))
				? inner
				: `{ re: ${inner}, im: 0 }`;
		}
		if (t?.kind === "StructType")
			return (
				this._genAnonStructConversion(
					this._typeOf(expr),
					this._typeOf(expr.expr),
					inner,
				) ?? this._cloneJs(this._typeOf(expr), inner)
			);
		if (t?.kind === "ArrayType")
			return this._genArrayTypeConversion(expr, inner, t);
		if (t?.kind === "SliceType")
			return this._genSliceTypeConversion(expr, inner, t);
		// `map[K]V(nil)` is a nil map value, which stays distinct from the nil
		// interface once boxed in an `any`.
		if (t?.kind === "MapType" && this._isNilLiteral(expr.expr))
			return this._nilMapZero();
		const target = t?.name;
		const structConv = this._genStructClassConversion(
			target,
			this._typeOf(expr.expr),
			inner,
			this._typeOf(expr),
		);
		if (structConv) return structConv;
		if (target === "error") {
			// A boxed named value that implements error is already an error.
			if (this._isNamedBoxKind(expr.expr)) return inner;
			if (!this._isStringExprType(this._typeOf(expr.expr))) return inner;
			this.useHelper("error");
			return `__error(${inner})`;
		}
		if (target && this.namedWrapperNames.has(target)) {
			const named = this.checker?.types.get(target);
			const u = named?.underlying;
			return u?.kind === "basic"
				? this._genPrimitiveConversion(expr, inner, u.name)
				: inner;
		}
		return (
			this._genTaggedFuncConv(this._typeOf(expr), inner) ??
			this._genPrimitiveConversion(expr, inner, target)
		);
	},

	// `(*[N]T)(s)`: a pointer box over the first N elements of `s`, with Go's
	// nil and length checks.  A pointer-to-pointer conversion is a no-op.
	_genSliceToArrayPointer(target, srcExpr, arg) {
		const ptr = this._underlyingOf(target);
		const arr = ptr?.kind === "pointer" ? this._underlyingOf(ptr.base) : null;
		if (arr?.kind !== "array" || !this._isSliceSource(srcExpr)) return null;
		this.useHelper("s2ap");
		return `__s2ap(${arg}, ${Number(arr.size?.value ?? arr.size)})`;
	},

	_isSliceSource(srcExpr) {
		if (this._underlyingOf(this._typeOf(srcExpr))?.kind === "slice")
			return true;
		const kinds = this._convSourceKinds(srcExpr);
		return (
			!!kinds &&
			[...kinds].some((k) => k === "bytes" || k === "runes" || k === "slice")
		);
	},

	_genArrayTypeConversion(expr, inner, t) {
		const srcResolved =
			this._typeOf(expr.expr)?.kind === "named"
				? this._typeOf(expr.expr).underlying
				: this._typeOf(expr.expr);
		// A slice (or a type parameter with a slice term, which may also have
		// array terms of the target's length) is copied by its first `size`
		// elements (a shorter slice panics); struct and array elements are
		// deep copies, so the result shares no storage with the source.
		const kinds = this._convSourceKinds(expr.expr);
		const fromParamSlice =
			kinds &&
			[...kinds].some((k) => k === "bytes" || k === "runes" || k === "slice");
		if (srcResolved?.kind === "slice" || fromParamSlice) {
			const size = t.size?.value !== undefined ? Number(t.size.value) : t.size;
			const target =
				this._aggregateBase(this._typeOf(expr)) ?? this._typeFromNode(t);
			const elemClone = this._cloneJs(target?.elem, "__e");
			this.useHelper("s2a");
			const head = `__s2a(${inner}, ${size})`;
			return elemClone === "__e" ? head : `${head}.map((__e) => ${elemClone})`;
		}
		// Array-to-array conversion yields a new array value.
		return this._cloneJs(this._typeOf(expr.expr), inner);
	},

	_genSliceTypeConversion(expr, inner, t) {
		// `[]T(nil)` is the nil slice, not a copy of anything.
		if (this._isNilLiteral(expr.expr)) return "null";
		const elemType =
			t.elem?.kind === "TypeName"
				? (this.checker?.types.get(t.elem.name) ?? t.elem)
				: t.elem;
		const elem = this._underlyingOf(elemType)?.name;
		const typedCtor = this._typedCtorForElem(null, t.elem);
		// A slice-to-slice conversion (including from a type parameter whose
		// terms are all slices) shares the backing array and keeps a nil slice
		// nil; only a string or dynamic source builds a new slice.
		const kinds = this._convSourceKinds(expr.expr);
		if (
			this._underlyingOf(this._typeOf(expr.expr))?.kind === "slice" ||
			(kinds && !kinds.has("string"))
		)
			return inner;
		if (kinds || this._isStringExprType(this._typeOf(expr.expr))) {
			const enc = (s) => this._sliceFromStringJs(elem, typedCtor, s);
			// A type parameter with string and slice terms: decided by the
			// type argument at run time.
			return kinds?.size > 1
				? `((__s) => typeof __s === "string" ? ${enc("__s")} : __s)(${inner})`
				: enc(inner);
		}
		if (elem === "byte" || elem === "uint8") {
			if (isAny(this._typeOf(expr.expr)) || !this._typeOf(expr.expr)) {
				this.useHelper("u8enc");
				return `(typeof ${inner} === "string" ? __u8enc(${inner}) : new Uint8Array(${inner}))`;
			}
			return `new Uint8Array(${inner})`;
		}
		if (typedCtor) return `new ${typedCtor}(${inner})`;
		return `Array.from(${inner})`;
	},

	// `[]E(s)` of the string `s`: its UTF-8 bytes, or its code points.
	_sliceFromStringJs(elem, typedCtor, s) {
		if (elem === "byte" || elem === "uint8") {
			this.useHelper("u8enc");
			return `__u8enc(${s})`;
		}
		if (typedCtor) return `${typedCtor}.from(${s}, __c => __c.codePointAt(0))`;
		if (elem === "rune" || elem === "int32" || elem === "int")
			return `Array.from(${s}, __c => __c.codePointAt(0))`;
		return `Array.from(${s})`;
	},

	// What a conversion operand of type-parameter type can hold at run time,
	// one entry per kind of term in its type set (`string`, `bytes`, `runes`,
	// `slice`, `int`, `other`); null for any other operand.
	_convSourceKinds(node) {
		const terms = this.info?.convTermsOf(this._infoNode(node));
		if (!terms) return null;
		const kinds = new Set();
		for (const u of terms) {
			if (u?.kind === "slice") {
				const e = this._underlyingOf(u.elem)?.name;
				kinds.add(
					e === "byte" || e === "uint8"
						? "bytes"
						: e === "rune" || e === "int32"
							? "runes"
							: "slice",
				);
			} else if (u?.kind === "basic" && u.name === "string")
				kinds.add("string");
			else if (u?.kind === "basic" && this.isIntType(u)) kinds.add("int");
			else kinds.add("other");
		}
		return kinds;
	},

	// `string(s)` with `s` of a type parameter: the conversion of each kind
	// of term, chosen by the type argument at run time when there are several
	// (a nil slice is the empty string).
	_genTypeParamStringConversion(kinds, inner) {
		const convs = [
			["string", (v) => `typeof ${v} === "string"`, (v) => v],
			[
				"int",
				(v) => `typeof ${v} === "number" || typeof ${v} === "bigint"`,
				(v) => {
					this.useHelper("runestr");
					return `__rstr(Number(${v}))`;
				},
			],
			[
				"bytes",
				(v) => `${v} instanceof Uint8Array`,
				(v) => {
					this.useHelper("u8dec");
					return `__u8dec(${v})`;
				},
			],
			[
				"runes",
				null,
				(v) => {
					this.useHelper("runestr");
					return `Array.from(${v} ?? [], c => __rstr(c)).join("")`;
				},
			],
		].filter(([k]) => kinds.has(k));
		if (convs.length !== kinds.size) return `String(${inner})`;
		if (convs.length === 1) return convs[0][2](inner);
		const last = convs.pop();
		const tests = convs.map(
			([, test, conv]) => `${test("__s")} ? ${conv("__s")} : `,
		);
		return `((__s) => ${tests.join("")}${last[2]("__s")})(${inner})`;
	},

	_genStringConversion(srcType, inner, kinds = null) {
		if (kinds) return this._genTypeParamStringConversion(kinds, inner);
		const base = srcType?.kind === "named" ? srcType.underlying : srcType;
		if (base?.kind === "typeParam") {
			this.useHelper("generics");
			return `__tstr(${inner})`;
		}
		if (base && this.isIntType(base)) {
			this.useHelper("runestr");
			return `__rstr(${inner})`;
		}
		if (base?.kind === "slice") {
			const elem = this._underlyingOf(base.elem)?.name;
			if (elem === "byte" || elem === "uint8") {
				this.useHelper("u8dec");
				return `__u8dec(${inner})`;
			}
			if (elem === "rune" || elem === "int" || elem === "int32") {
				this.useHelper("runestr");
				return `Array.from(${inner} ?? [], c => __rstr(c)).join("")`;
			}
		}
		return `String(${inner})`;
	},

	_genPrimitiveConversion(expr, inner, target) {
		const srcType = this._typeOf(expr.expr);
		const isSrc64 = this._is64BitInt(srcType);
		switch (target) {
			case "string":
				return this._genStringConversion(
					srcType,
					isSrc64 ? `Number(${inner})` : inner,
					this._convSourceKinds(expr.expr),
				);
			case "int64": {
				this.useHelper("to64");
				return `__to_i64(${inner})`;
			}
			case "uint64": {
				this.useHelper("to64");
				return `__to_u64(${inner})`;
			}
			case "int":
			case "uint":
			case "uintptr":
				return isSrc64 ? `Number(${inner})` : `Math.trunc(Number(${inner}))`;
			case "int8":
				return isSrc64
					? `Number(BigInt.asIntN(8, ${inner}))`
					: `(Number(${inner}) << 24 >> 24)`;
			case "int16":
				return isSrc64
					? `Number(BigInt.asIntN(16, ${inner}))`
					: `(Number(${inner}) << 16 >> 16)`;
			case "int32":
			case "rune":
				return isSrc64
					? `Number(BigInt.asIntN(32, ${inner}))`
					: `(Number(${inner}) | 0)`;
			case "uint8":
			case "byte":
				return isSrc64
					? `Number(BigInt.asUintN(8, ${inner}))`
					: `(Number(${inner}) & 0xFF)`;
			case "uint16":
				return isSrc64
					? `Number(BigInt.asUintN(16, ${inner}))`
					: `(Number(${inner}) & 0xFFFF)`;
			case "uint32":
				return isSrc64
					? `Number(BigInt.asUintN(32, ${inner}))`
					: `(Number(${inner}) >>> 0)`;
			case "float32":
				return `Math.fround(Number(${inner}))`;
			case "float64":
				return `Number(${inner})`;
			case "bool":
				return `Boolean(${inner})`;
			default:
				return inner;
		}
	},

	_typeName(t) {
		if (!t) return null;
		if (t.kind === "untyped") return t.base;
		if (t.kind === "named") return this._typeName(t.underlying);
		if (t.kind === "basic") return t.name;
		return null;
	},

	_isStrictAtomicOp(_op, typeName) {
		return STRICT_NUMERIC_TYPES.has(typeName);
	},

	_is64BitInt(t) {
		return is64BitInt(t);
	},

	// Whether a value of type `t` can be a BigInt at run time: a 64-bit
	// integer, or a type parameter whose type set holds one (`~int | ~int64`).
	_mayBeBigInt(t) {
		if (t?.kind !== "typeParam") return is64BitInt(t);
		const terms = this.checker?._constraintTerms(t, new Set());
		return terms?.some(is64BitInt) === true;
	},

	// `code` as a JS number for an index, slice bound or `make` size.
	_asIndexNumber(code, t) {
		return this._mayBeBigInt(t) ? `Number(${code})` : code;
	},

	// float32 arithmetic rounds through Math.fround and arithmetic on a type
	// parameter wraps for the instantiated type (`__tar`) in every package kind.
	_isFloat32(t) {
		return (
			this._typeName(t) === "float32" ||
			(t?.kind === "typeParam" && this._typeParamZeroFactory(t.name) != null)
		);
	},

	_is64BitUnsigned(t) {
		return is64BitUnsigned(t);
	},

	_gen64BitBinary(op, l, r, type) {
		const unsigned = this._is64BitUnsigned(type);
		const wrap = unsigned ? "BigInt.asUintN" : "BigInt.asIntN";
		const divZero =
			'(() => { throw new Error("runtime error: integer divide by zero"); })()';
		if (op === "/" || op === "%") {
			// The divisor is read twice (zero check, division): bind both
			// operands once, left first, unless they are plain names or literals.
			const simple = /^[A-Za-z_$][\w$.]*$|^-?\d+n$/;
			if ((simple.test(l) && simple.test(r)) || /\b(await|yield)\b/.test(l + r))
				return `((${r}) === 0n ? ${divZero} : ${wrap}(64, (${l}) ${op} (${r})))`;
			return `((__a, __b) => __b === 0n ? ${divZero} : ${wrap}(64, __a ${op} __b))(${l}, ${r})`;
		}
		if (op === "<<" || op === ">>") {
			this.useHelper("shift");
			return op === "<<"
				? `__shl64(${l}, ${r}, ${unsigned})`
				: `__shr64(${l}, ${r}, ${unsigned})`;
		}
		if (op === "&^") return `${wrap}(64, (${l}) & ~(${r}))`;
		return `${wrap}(64, (${l}) ${op} (${r}))`;
	},

	// `uint` / `uintptr`: 64-bit unsigned values held as JS numbers.
	_isUintWord(type) {
		const name = this._typeName(type);
		return name === "uint" || name === "uintptr";
	},

	// Number-backed `int`, `uint` and `uintptr` shifts and bitwise operators
	// use 64-bit helpers on every target (`js` included).
	_isWideNumberBitOp(op, type) {
		return WIDE_BIT_OPS.has(op) && WIDE_NUMBER_NAMES.has(this._typeName(type));
	},

	_needsStrictOp(op, type) {
		if (type?.kind === "typeParam")
			return (
				STRICT_OPS.has(op) && this._typeParamZeroFactory(type.name) != null
			);
		if (this._is64BitInt(type))
			return STRICT_OPS.has(op) || op === "<<" || op === ">>" || op === "&^";
		if (!STRICT_OPS.has(op)) return false;
		if (this._isStrictAtomicOp(op, this._typeName(type))) return true;
		if (op === "-" && this._isUintWord(type)) return true;
		if (this._isWideNumberBitOp(op, type)) return true;
		return this.isIntType(type) && (op === "/" || op === "%");
	},

	// Emits `lhs = strict(lhs op rhs)` for any lvalue shape; returns false when not applicable.
	// Indexed / nested targets are split into object + key temps so sub-expressions run once.
	_genStrictCompound(
		lhsNode,
		op,
		rhsJs,
		srcLine = null,
		lhsJs = null,
		countType = null,
		rhsNode = null,
	) {
		const type = this._typeOf(lhsNode);
		if (!this._needsStrictOp(op, type)) return false;
		// A call on the right runs once, after the target's operands and before
		// the read of the target: only the right operand is bound, and the
		// template reads the target once the call has returned.
		const bind =
			this._hasCallExpr(rhsNode) && this._strictNeedsBinding(op, type);
		const compute = (target) =>
			bind
				? `((__b) => ${this._genStrictBinary(op, target, "__b", type, countType)})(${rhsJs})`
				: this._genStrictBinary(op, target, rhsJs, type, countType);
		if (
			lhsNode.kind === "IndexExpr" &&
			(lhsNode._mapValueType ||
				this._underlyingOf(this._typeOf(lhsNode.expr))?.kind === "map")
		)
			return false;
		const l = lhsJs ?? this._genAssignLhsExpr(lhsNode);
		if (/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(l)) {
			this.line(`${l} = ${compute(l)};`, srcLine);
			return true;
		}
		const split = splitLastAccess(l);
		if (!split) return false;
		this._tmpCounter = (this._tmpCounter ?? 0) + 1;
		const o = `__o${this._tmpCounter}`;
		if (split.key != null) {
			const k = `__k${this._tmpCounter}`;
			const target = `${o}[${k}]`;
			this.line(
				`{ const ${o} = ${split.obj}, ${k} = ${split.key}; ${target} = ${compute(target)}; }`,
				srcLine,
			);
		} else {
			const target = `${o}.${split.prop}`;
			this.line(
				`{ const ${o} = ${split.obj}; ${target} = ${compute(target)}; }`,
				srcLine,
			);
		}
		return true;
	},

	// A non-constant shift count as a JS number: a 64-bit count, or a type
	// parameter whose type set holds one, arrives as BigInt.
	_shiftCountNumber(r, countType) {
		return this._mayBeBigInt(countType) ? `Number(${r})` : r;
	},

	// A non-constant signed shift count (a signed integer, or a type parameter
	// whose type set holds one) is checked for a negative value (Go panics).
	// `r` is already a JS number (`_shiftCountNumber`).
	_guardShiftCount(r, countType) {
		if (!countType || countType.kind === "untyped") return r;
		const terms =
			countType.kind === "typeParam"
				? this.checker?._constraintTerms(countType, new Set())
				: [countType];
		if (!terms?.some((t) => this._isSignedName(this._typeName(t)))) return r;
		this.useHelper("shift");
		return `__shc(${r})`;
	},

	_isSignedName(name) {
		return !!name && !name.startsWith("u");
	},

	// The count of a shift emitted as the plain JS operator (`<<`, `<<=`): a
	// number, and checked for a negative value when it is a type parameter.
	_looseShiftCount(r, countType) {
		const n = this._shiftCountNumber(r, countType);
		return countType?.kind === "typeParam"
			? this._guardShiftCount(n, countType)
			: n;
	},

	// `/`, `%`, `<<` and `>>` on a narrow integer paste an operand into the
	// zero check or width check as well as the operation, and a shift skips
	// its left operand when the count is out of range.  The other forms
	// (`__shl64`, `Math.fround`, `__tar`, the BigInt path) use each operand once.
	_strictNeedsBinding(op, type) {
		if (op !== "/" && op !== "%" && op !== "<<" && op !== ">>") return false;
		if (type?.kind === "typeParam" || this._is64BitInt(type)) return false;
		const name = this._typeName(type);
		if (name === "float32") return false;
		if (op === "<<" || op === ">>") return NARROW_SHIFT_NAMES.has(name);
		return this.isIntType(type);
	},

	// `bind`: an operand contains a call, so both are evaluated once, left
	// first, as arguments of an arrow function that holds the template.
	_genStrictBinary(op, l, r, type, countType = null, bind = false) {
		if (bind && this._strictNeedsBinding(op, type)) {
			const body = this._genStrictBinary(op, "__a", "__b", type, countType);
			return `((__a, __b) => ${body})(${l}, ${r})`;
		}
		if (type?.kind === "typeParam") {
			this.useHelper("generics");
			return `__tar(${this._typeParamZeroFactory(type.name)}, "${op}", ${l}, ${r})`;
		}
		if (this._is64BitInt(type)) {
			return this._gen64BitBinary(op, l, r, type);
		}
		const tName = this._typeName(type);
		const isShift = op === "<<" || op === ">>";
		if (isShift) r = this._shiftCountNumber(r, countType);
		const rc = isShift ? this._guardShiftCount(r, countType) : r;
		const lw = wrapStrictOperand(l);
		const rw = wrapStrictOperand(r);
		if (tName === "float32") {
			return `Math.fround(${lw} ${op} ${rw})`;
		}
		const divZero =
			'(() => { throw new Error("runtime error: integer divide by zero"); })()';
		if (tName === "int32" || tName === "rune" || tName === "uint32") {
			const signed = tName !== "uint32";
			const cast = signed ? "| 0" : ">>> 0";
			if (op === "*")
				return signed
					? `Math.imul(${l}, ${r})`
					: `(Math.imul(${l}, ${r}) >>> 0)`;
			if (op === "/")
				return `((${r}) === 0 ? ${divZero} : (Math.trunc((${l}) / (${r})) ${cast}))`;
			if (op === "%")
				return `((${r}) === 0 ? ${divZero} : (((${l}) % (${r})) ${cast}))`;
			if (op === "<<" || op === ">>") {
				const ovf = signed && op === ">>" ? `((${l}) < 0 ? -1 : 0)` : "0";
				const jsOp = !signed && op === ">>" ? ">>>" : op;
				return `(((${rc}) >= 32 ? ${ovf} : ((${l}) ${jsOp} (${r}))) ${cast})`;
			}
			if (op === "&^") return `(((${l}) & ~(${r})) ${cast})`;
			return `((${lw} ${op} ${rw}) ${cast})`;
		}
		if (tName === "int8" || tName === "int16") {
			const bits = tName === "int8" ? 8 : 16;
			const sh = 32 - bits;
			if (op === "/")
				return `((${r}) === 0 ? ${divZero} : ((Math.trunc((${l}) / (${r})) << ${sh}) >> ${sh}))`;
			if (op === "%")
				return `((${r}) === 0 ? ${divZero} : (((((${l}) % (${r})) << ${sh}) >> ${sh})))`;
			if (op === "<<" || op === ">>") {
				return `((${rc}) >= ${bits} ? (${op === ">>" ? `((${l}) < 0 ? -1 : 0)` : "0"}) : (((${l}) ${op} (${r})) << ${sh} >> ${sh}))`;
			}
			if (op === "&^") return `((((${l}) & ~(${r})) << ${sh}) >> ${sh})`;
			return `(((${lw} ${op} ${rw}) << ${sh}) >> ${sh})`;
		}
		if (tName === "uint8" || tName === "byte" || tName === "uint16") {
			const bits = tName === "uint16" ? 16 : 8;
			const mask = bits === 16 ? "0xFFFF" : "0xFF";
			if (op === "/")
				return `((${r}) === 0 ? ${divZero} : (Math.trunc((${l}) / (${r})) & ${mask}))`;
			if (op === "%")
				return `((${r}) === 0 ? ${divZero} : (((${l}) % (${r})) & ${mask}))`;
			if (op === "<<" || op === ">>") {
				const jsOp = op === ">>" ? ">>>" : "<<";
				return `((${rc}) >= ${bits} ? 0 : (((${l}) ${jsOp} (${r})) & ${mask}))`;
			}
			if (op === "&^") return `(((${l}) & ~(${r})) & ${mask})`;
			return `((${lw} ${op} ${rw}) & ${mask})`;
		}
		return this._genWideStrictBinary(op, l, r, type, divZero);
	},

	_genWideStrictBinary(op, l, r, type, divZero) {
		if (op === "-" && this._isUintWord(type))
			return `((__d) => __d < 0 ? __d + 2 ** 64 : __d)((${l}) - (${r}))`;
		if (op === "<<" || op === ">>") {
			// 64-bit semantics: operand first, then count (Go order); a negative
			// count panics and the result wraps to 64 bits.
			this.useHelper("shift");
			const unsigned = this._typeName(type).startsWith("u");
			if (op === "<<") return `__shl64(${l}, ${r}, ${unsigned})`;
			return `__shr64(${l}, ${r}, ${unsigned})`;
		}
		if (this._isWideNumberBitOp(op, type)) {
			this.useHelper("bit64");
			const unsigned = this._typeName(type).startsWith("u");
			return `__bit64("${op}", ${l}, ${r}, ${unsigned})`;
		}
		if (this.isIntType(type)) {
			if (op === "/")
				return `((${r}) === 0 ? ${divZero} : Math.trunc((${l}) / (${r})))`;
			if (op === "%") return `((${r}) === 0 ? ${divZero} : ((${l}) % (${r})))`;
		}
		if (op === "&^") return `((${l}) & ~(${r}))`;
		return `(${wrapStrictOperand(l)} ${op} ${wrapStrictOperand(r)})`;
	},
};
