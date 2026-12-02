// Backend-independent evaluation of Go constant expressions.
//
// A constant value is `{ k, v, t, i }`:
//   k — "INT" | "FLOAT" | "STRING" | "BOOL" | "COMPLEX"
//   v — BigInt (INT), Number (FLOAT), string or boolean; `{ re, im }` of two
//       Numbers for an untyped COMPLEX (typed complex constants are not folded)
//   t — basic type name of a typed constant ("int8", "float64", …); absent
//       for untyped constants, which are exact (BigInt) and may exceed every
//       Go type until they are converted or assigned
//   i — for an untyped integral FLOAT, its exact BigInt value, so that
//       `1e18 + 1` stays exact when it later becomes an integer
//   r — for an untyped decimal FLOAT, its exact value `{ n, e }` = n * 10^-e
//       (BigInt n), so `0.2 + 0.1` is exactly 0.3 before it rounds to float64
//
// The checker evaluates constant expressions with these helpers and attaches
// the result to the AST node (`_const`); both backends emit that value.
// `foldConstExpr` folds an AST directly (the WASM backend uses it for
// package-level constants).

const INT = "INT";
const FLOAT = "FLOAT";
const STRING = "STRING";
const BOOL = "BOOL";
const COMPLEX = "COMPLEX";

// Shift counts beyond this are left to the runtime (Go allows larger shifts
// of untyped constants, but no program needs a 4096-bit intermediate).
const MAX_SHIFT = 4096n;
// Exact decimal exponents and digit counts beyond this fall back to doubles.
const MAX_DECIMAL_EXP = 5000;
const MAX_DECIMAL_LIMIT = 10n ** BigInt(MAX_DECIMAL_EXP);
// Digits kept for a non-terminating quotient beyond float64 range.
const QUOTIENT_DIGITS = 60;

// Value ranges of the integer types.
export const INT_RANGES = {
	int8: [-(2n ** 7n), 2n ** 7n - 1n],
	int16: [-(2n ** 15n), 2n ** 15n - 1n],
	int32: [-(2n ** 31n), 2n ** 31n - 1n],
	rune: [-(2n ** 31n), 2n ** 31n - 1n],
	int64: [-(2n ** 63n), 2n ** 63n - 1n],
	int: [-(2n ** 63n), 2n ** 63n - 1n],
	uint8: [0n, 2n ** 8n - 1n],
	byte: [0n, 2n ** 8n - 1n],
	uint16: [0n, 2n ** 16n - 1n],
	uint32: [0n, 2n ** 32n - 1n],
	uint64: [0n, 2n ** 64n - 1n],
	uint: [0n, 2n ** 64n - 1n],
	uintptr: [0n, 2n ** 64n - 1n],
};

const FLOAT_TYPES = new Set(["float32", "float64"]);

export const intConst = (v) => ({ k: INT, v });

export const complexConst = (re, im) => ({ k: COMPLEX, v: { re, im } });

// An untyped float constant of the Number `n` (integral values stay exact).
export function floatConstOf(n) {
	return Number.isInteger(n)
		? { k: FLOAT, v: n, i: BigInt(n) }
		: { k: FLOAT, v: n };
}

// Real part of an untyped numeric constant as an untyped float, or null when
// `val` is complex with an imaginary part (it is then not a real number).
export function realOfConst(val) {
	if (val?.k !== COMPLEX) return val;
	return val.v.im === 0 ? floatConstOf(val.v.re) : null;
}

// Exact integer value of a decimal float literal (`1e18`, `2.50e1`), or null.
function exactIntOfFloatText(text) {
	const m = /^(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text);
	if (!m) return null;
	const frac = m[2] ?? "";
	const digits = `${m[1]}${frac}` || "0";
	const exp = Number(m[3] ?? 0) - frac.length;
	if (exp > MAX_DECIMAL_EXP) return null;
	if (exp >= 0) return BigInt(digits) * 10n ** BigInt(exp);
	const cut = digits.length + exp;
	if (!/^0*$/.test(digits.slice(Math.max(cut, 0)))) return null;
	return cut > 0 ? BigInt(digits.slice(0, cut)) : 0n;
}

// Exact decimal value `{ n, e }` (n * 10^-e) of a decimal float literal, or null.
function exactDecimalOfFloatText(text) {
	const m = /^(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text);
	if (!m) return null;
	const frac = m[2] ?? "";
	const digits = `${m[1]}${frac}` || "0";
	const e = frac.length - Number(m[3] ?? 0);
	// Too large to expand: kept compact (never used for arithmetic), so the
	// literal still overflows a float type and prints as Go does.
	if (Math.abs(e) > MAX_DECIMAL_EXP) return { n: BigInt(digits), e };
	return e >= 0
		? { n: BigInt(digits), e }
		: { n: BigInt(digits) * 10n ** BigInt(-e), e: 0 };
}

// Exact decimal value of an untyped INT or FLOAT constant, or null.
function exactDecimal(val) {
	if (val.t) return null;
	if (val.r) return Math.abs(val.r.e) > MAX_DECIMAL_EXP ? null : val.r;
	const i = constIntValue(val);
	return i === null ? null : { n: i, e: 0 };
}

function decimalToFloat({ n, e }) {
	return Number(`${n}e-${e}`);
}

// A literal beyond float64 (`1e400`) keeps `v = Infinity` and its exact form,
// so a conversion to a float type can report the overflow.
function floatConstFromText(s) {
	const n = Number(s);
	const i = exactIntOfFloatText(s);
	const r = exactDecimalOfFloatText(s);
	const out = i === null ? { k: FLOAT, v: n } : { k: FLOAT, v: n, i };
	return r === null ? out : { ...out, r };
}

export function constFromLit(lit) {
	switch (lit.litKind) {
		case INT: {
			const s = String(lit.value).replaceAll("_", "");
			const clean = /^0[0-7]+$/.test(s) ? `0o${s.slice(1)}` : s;
			return { k: INT, v: BigInt(clean) };
		}
		case FLOAT:
			return floatConstFromText(String(lit.value).replaceAll("_", ""));
		case STRING:
			return { k: STRING, v: String(lit.value ?? "") };
		case BOOL:
			return { k: BOOL, v: lit.value === "true" || lit.value === true };
		default:
			return null;
	}
}

export function constToLit(val) {
	switch (val.k) {
		case INT:
			return { kind: "BasicLit", litKind: INT, value: val.v.toString() };
		case FLOAT:
			return {
				kind: "BasicLit",
				litKind: FLOAT,
				value: Object.is(val.v, -0) ? "-0" : String(val.v),
			};
		case STRING:
			return { kind: "BasicLit", litKind: STRING, value: val.v };
		default:
			return {
				kind: "BasicLit",
				litKind: BOOL,
				value: val.v ? "true" : "false",
			};
	}
}

// Exact integer value of an INT or integral FLOAT, else null.
export function constIntValue(val) {
	if (val?.k === INT) return val.v;
	if (val?.k === COMPLEX)
		return val.v.im === 0 && Number.isInteger(val.v.re)
			? BigInt(val.v.re)
			: null;
	if (val?.k !== FLOAT) return null;
	if (val.i !== undefined) return val.i;
	// An exact decimal decides integrality itself: a tiny value rounds to 0.
	if (val.r && !val.t && Math.abs(val.r.e) <= MAX_DECIMAL_EXP) {
		const { n, e } = val.r;
		if (e <= 0) return n * 10n ** BigInt(-e);
		return n % 10n ** BigInt(e) === 0n ? n / 10n ** BigInt(e) : null;
	}
	return Number.isInteger(val.v) ? BigInt(val.v) : null;
}

function asFloat(val) {
	return val.k === INT ? Number(val.v) : val.v;
}

// An integer result typed `t` that does not fit is an overflow.
function typedInt(v, t) {
	const range = t ? INT_RANGES[t] : null;
	if (range && (v < range[0] || v > range[1]))
		return { k: INT, v, t, overflow: true };
	return t ? { k: INT, v, t } : { k: INT, v };
}

function typedFloat(v, t) {
	if (!Number.isFinite(v)) return null;
	const r = t === "float32" ? Math.fround(v) : v;
	return t ? { k: FLOAT, v: r, t } : { k: FLOAT, v: r };
}

function negateFloat(x) {
	// An untyped value beyond float64 keeps its exact form (`-1e400`).
	if (!x.t && !Number.isFinite(x.v) && x.r)
		return {
			...x,
			v: -x.v,
			i: x.i === undefined ? undefined : -x.i,
			r: { n: -x.r.n, e: x.r.e },
		};
	const r = typedFloat(-x.v, x.t);
	if (r && x.i !== undefined) r.i = -x.i;
	if (r && x.r && !x.t) r.r = { n: -x.r.n, e: x.r.e };
	return r;
}

export function foldUnary(op, x) {
	if (x.k === COMPLEX) {
		if (op === "+") return x;
		// Constants have no negative zero: `-(2 + 0i)` is `-2 + 0i`.
		return op === "-" ? complexConst(0 - x.v.re, 0 - x.v.im) : null;
	}
	if (op === "+" && (x.k === INT || x.k === FLOAT)) return x;
	if (op === "!" && x.k === BOOL) return { ...x, v: !x.v };
	if (op === "-" && x.k === INT) return typedInt(-x.v, x.t);
	if (op === "-" && x.k === FLOAT) {
		return negateFloat(x);
	}
	if (op === "^" && x.k === INT) {
		// Unsigned: flip the bits of the type's width; otherwise -x-1.
		const range = x.t ? INT_RANGES[x.t] : null;
		if (range && range[0] === 0n) return { k: INT, v: range[1] ^ x.v, t: x.t };
		return typedInt(~x.v, x.t);
	}
	return null;
}

function compare(op, a, b) {
	switch (op) {
		case "==":
			return a === b;
		case "!=":
			return a !== b;
		case "<":
			return a < b;
		case "<=":
			return a <= b;
		case ">":
			return a > b;
		case ">=":
			return a >= b;
		default:
			return null;
	}
}

function foldInts(op, a, b, t) {
	switch (op) {
		case "+":
			return typedInt(a + b, t);
		case "-":
			return typedInt(a - b, t);
		case "*":
			return typedInt(a * b, t);
		case "/":
			if (b === 0n) throw new Error("invalid operation: division by zero");
			return typedInt(a / b, t);
		case "%":
			if (b === 0n) throw new Error("invalid operation: division by zero");
			return typedInt(a % b, t);
		case "&":
			return typedInt(a & b, t);
		case "|":
			return typedInt(a | b, t);
		case "^":
			return typedInt(a ^ b, t);
		case "&^":
			return typedInt(a & ~b, t);
		default: {
			const r = compare(op, a, b);
			return r === null ? null : { k: BOOL, v: r };
		}
	}
}

// `x op y` on exact decimals for + - *.
function combineDecimals(op, x, y) {
	if (op === "*") return { n: x.n * y.n, e: x.e + y.e };
	const e = Math.max(x.e, y.e);
	const xn = x.n * 10n ** BigInt(e - x.e);
	const yn = y.n * 10n ** BigInt(e - y.e);
	return { n: op === "+" ? xn + yn : xn - yn, e };
}

const absBig = (n) => (n < 0n ? -n : n);

// `x / y` of exact decimals: exact when the quotient terminates.  A quotient
// that does not terminate keeps QUOTIENT_DIGITS digits when `wide` (an operand
// or the result is beyond float64 range); otherwise null, and doubles divide.
function divideDecimals(x, y, wide) {
	if (y.n === 0n) return null;
	const digits = absBig(x.n).toString().length;
	const extra = Math.max(
		0,
		QUOTIENT_DIGITS + absBig(y.n).toString().length - digits,
	);
	if (extra > MAX_DECIMAL_EXP) return null;
	const scaled = x.n * 10n ** BigInt(extra);
	const n = scaled / y.n;
	const exact = n * y.n === scaled;
	return exact || wide ? { n, e: x.e - y.e + extra } : null;
}

// Whether a decimal `{ n, e }` lies beyond what a float64 holds.
const beyondFloat64 = ({ n, e }) => {
	const mag = absBig(n).toString().length - e;
	return mag > 308 || mag < -323;
};

// The float constant of an exact decimal: trailing zeros of an integral value
// are dropped (`i` keeps its exact value), and a value beyond float64 keeps
// `v = Infinity` and its exact form.
function decimalConst(r) {
	let { n, e } = r;
	while (e > 0 && n % 10n === 0n) {
		n /= 10n;
		e--;
	}
	const out = { k: FLOAT, v: decimalToFloat({ n, e }), r: { n, e } };
	if (e <= 0) out.i = n * 10n ** BigInt(-e);
	return out;
}

// `x op y` of exact decimals for a comparison (`1e500 > 1e400`), else null.
function compareDecimals(op, x, y) {
	const e = Math.max(x.e, y.e);
	const xn = x.n * 10n ** BigInt(e - x.e);
	const yn = y.n * 10n ** BigInt(e - y.e);
	const r = compare(op, xn, yn);
	return r === null ? null : { k: BOOL, v: r };
}

// Untyped decimal + - * / in exact arithmetic, rounded to float64 once at the
// end; comparisons are exact too.
function foldExactDecimals(op, a, b) {
	const x = exactDecimal(a);
	const y = exactDecimal(b);
	if (!x || !y) return null;
	if (op !== "+" && op !== "-" && op !== "*" && op !== "/")
		return compareDecimals(op, x, y);
	const wide = beyondFloat64(x) || beyondFloat64(y);
	const r = op === "/" ? divideDecimals(x, y, wide) : combineDecimals(op, x, y);
	if (!r || Math.abs(r.e) > MAX_DECIMAL_EXP || absBig(r.n) >= MAX_DECIMAL_LIMIT)
		return null;
	return decimalConst(r);
}

function foldFloats(op, a, b, t) {
	// Untyped integral operands stay exact for + - * (`1e18 + 1`).
	const ai = t ? null : constIntValue(a);
	const bi = t ? null : constIntValue(b);
	if (ai !== null && bi !== null && (op === "+" || op === "-" || op === "*")) {
		const i = op === "+" ? ai + bi : op === "-" ? ai - bi : ai * bi;
		return { k: FLOAT, v: Number(i), i };
	}
	const exact = t ? null : foldExactDecimals(op, a, b);
	if (exact) return exact;
	// An untyped operand converts to the typed one's type first.
	const round = t === "float32" ? Math.fround : (v) => v;
	const x = round(asFloat(a));
	const y = round(asFloat(b));
	switch (op) {
		case "+":
			return typedFloat(x + y, t);
		case "-":
			return typedFloat(x - y, t);
		case "*":
			return typedFloat(x * y, t);
		case "/":
			if (y === 0) throw new Error("invalid operation: division by zero");
			return typedFloat(x / y, t);
		default: {
			const r = compare(op, x, y);
			return r === null ? null : { k: BOOL, v: r };
		}
	}
}

function foldShift(op, a, b) {
	const n = constIntValue(b);
	const x = constIntValue(a);
	if (n === null || x === null) return null;
	if (n < 0n) throw new Error("invalid shift count: negative shift count");
	if (n > MAX_SHIFT) return null;
	return typedInt(op === "<<" ? x << n : x >> n, a.t);
}

function foldBools(op, a, b) {
	if (op === "&&") return { k: BOOL, v: a.v && b.v };
	if (op === "||") return { k: BOOL, v: a.v || b.v };
	const r = op === "==" || op === "!=" ? compare(op, a.v, b.v) : null;
	return r === null ? null : { k: BOOL, v: r };
}

function foldStrings(op, a, b) {
	if (op === "+") return { k: STRING, v: a.v + b.v, t: a.t ?? b.t };
	const r = compare(op, a.v, b.v);
	return r === null ? null : { k: BOOL, v: r };
}

// `x op y` of complex components for + - * /, as `[re, im]` (null for any
// other operator).
function complexArith(op, x, y) {
	switch (op) {
		case "+":
			return [x.re + y.re, x.im + y.im];
		case "-":
			return [x.re - y.re, x.im - y.im];
		case "*":
			return [x.re * y.re - x.im * y.im, x.re * y.im + x.im * y.re];
		default: {
			if (op !== "/") return null;
			const d = y.re * y.re + y.im * y.im;
			if (d === 0) throw new Error("invalid operation: division by zero");
			return [(x.re * y.re + x.im * y.im) / d, (x.im * y.re - x.re * y.im) / d];
		}
	}
}

// `a op b` for untyped complex constants (an INT or FLOAT operand is its
// real part): + - * / == !=.
function foldComplex(op, a, b) {
	if (a.t || b.t) return null;
	const x = a.k === COMPLEX ? a.v : { re: asFloat(a), im: 0 };
	const y = b.k === COMPLEX ? b.v : { re: asFloat(b), im: 0 };
	if (op === "==" || op === "!=") {
		const same = x.re === y.re && x.im === y.im;
		return { k: BOOL, v: op === "==" ? same : !same };
	}
	const r = complexArith(op, x, y);
	return r && !r.some(Number.isNaN) ? complexConst(r[0], r[1]) : null;
}

export function foldBinary(op, a, b) {
	if (op === "<<" || op === ">>") return foldShift(op, a, b);
	if (a.k === COMPLEX || b.k === COMPLEX) {
		const numeric = (x) => x.k === INT || x.k === FLOAT || x.k === COMPLEX;
		return numeric(a) && numeric(b) ? foldComplex(op, a, b) : null;
	}
	if (a.k === BOOL && b.k === BOOL) return foldBools(op, a, b);
	if (a.k === STRING && b.k === STRING) return foldStrings(op, a, b);
	const t = a.t ?? b.t;
	const numeric = (x) => x.k === INT || x.k === FLOAT;
	if (!numeric(a) || !numeric(b)) return null;
	if (FLOAT_TYPES.has(t) || (!t && (a.k === FLOAT || b.k === FLOAT)))
		return foldFloats(op, a, b, t);
	const ai = constIntValue(a);
	const bi = constIntValue(b);
	if (ai === null || bi === null) return foldFloats(op, a, b, t);
	return foldInts(op, ai, bi, t);
}

// Converts `val` to the typed complex constant `name`, or null.
function convertToComplex(val, name) {
	if (val.k === COMPLEX && val.t && val.t !== name) return null;
	const real = val.k === INT || val.k === FLOAT;
	if (val.k !== COMPLEX && !real) return null;
	const c = real ? { re: Number(val.v), im: 0 } : val.v;
	const round = name === "complex64" ? Math.fround : (x) => x;
	const re = round(c.re);
	const im = round(c.im);
	if (!Number.isFinite(re) || !Number.isFinite(im)) return null;
	return { k: COMPLEX, v: { re, im }, t: name };
}

// Converts `val` to the basic type `name`.  Returns the typed value, a value
// with `overflow: true` when an integer does not fit, or null when the
// conversion is not a constant one this folder handles.
export function convertConst(val, name) {
	if (INT_RANGES[name]) {
		const i = constIntValue(val);
		return i === null ? null : typedInt(i, name);
	}
	if (FLOAT_TYPES.has(name)) {
		if (val.k !== INT && val.k !== FLOAT) return null;
		return typedFloat(asFloat(val), name);
	}
	if (name === "complex64" || name === "complex128")
		return convertToComplex(val, name);
	if (name === "string") {
		if (val.k === STRING) return { k: STRING, v: val.v, t: name };
		const i = constIntValue(val);
		if (val.k !== INT || i === null) return null;
		const valid = i >= 0n && i <= 0x10ffffn && !(i >= 0xd800n && i <= 0xdfffn);
		return {
			k: STRING,
			v: valid ? String.fromCodePoint(Number(i)) : "�",
			t: name,
		};
	}
	if (name === "bool" && val.k === BOOL) return { k: BOOL, v: val.v, t: name };
	return null;
}

// min/max over constants of one kind.
export function foldMinMax(isMin, vals) {
	let best = vals[0];
	for (const x of vals.slice(1)) {
		const less = foldBinary("<", x, best);
		if (!less) return null;
		if (less.v === isMin) best = x;
	}
	return best;
}

function foldExpr(expr, resolve) {
	switch (expr?.kind) {
		case "BasicLit":
			return constFromLit(expr);
		case "Ident": {
			const lit = resolve(expr.name);
			return lit ? constFromLit(lit) : null;
		}
		case "ParenExpr":
			return foldExpr(expr.expr, resolve);
		case "UnaryExpr": {
			const x = foldExpr(expr.operand, resolve);
			return x ? foldUnary(expr.op, x) : null;
		}
		case "BinaryExpr": {
			const a = foldExpr(expr.left, resolve);
			const b = a ? foldExpr(expr.right, resolve) : null;
			return a && b ? foldBinary(expr.op, a, b) : null;
		}
		case "CallExpr": {
			if (expr.func?.kind !== "Ident" || expr.func.name !== "len") return null;
			if (expr.args?.length !== 1) return null;
			const s = foldExpr(expr.args[0], resolve);
			if (s?.k !== STRING) return null;
			// Gofront strings across JS and WASM runtime use UTF-16 code units (s.length).
			return { k: INT, v: BigInt(s.v.length) };
		}
		default:
			return null;
	}
}

// Folds `expr` into a BasicLit, or returns null when it needs the runtime.
// `resolve(name)` yields the BasicLit of an already-folded constant, if any.
// Throws on a constant division by zero or a negative shift count.
export function foldConstExpr(expr, resolve) {
	const val = foldExpr(expr, resolve);
	return val && !val.overflow ? constToLit(val) : null;
}
