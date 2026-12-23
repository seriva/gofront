// Backend-independent evaluation of Go constant expressions.
//
// A constant value is `{ k, v, t, r, w }`:
//   k — "INT" | "FLOAT" | "STRING" | "BOOL" | "COMPLEX"
//   v — BigInt (INT), Number (FLOAT), string or boolean; `{ re, im }` of two
//       Numbers for a COMPLEX
//   t — basic type name of a typed constant ("int8", "float64", …); absent
//       for untyped constants, which are exact (BigInt) and may exceed every
//       Go type until they are converted or assigned
//   r — for an untyped FLOAT, its exact value as a reduced fraction
//       `{ num, den }` (BigInt, den > 0), so `0.2 + 0.1` is exactly 0.3 and
//       `1e500 / 1e400` exactly 1e100; `v` is its float64 rounding (±Infinity
//       past float64 range).  Absent when `v` itself is the exact value.
//   w — for an untyped FLOAT whose fraction would pass MAX_RAT_BITS
//       (`1e100000`, `1e-6000`): an approximate `{ m, e }` = m * 10^e
//       (1 <= |m| < 10) with `v` = ±Infinity or 0.  It is still a constant, so
//       a conversion or assignment reports that it overflows (or truncates).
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
// An untyped float whose numerator or denominator needs more bits than this
// keeps only an approximate `w` form (Go's go/constant uses the same limit).
const MAX_RAT_BITS = 4096;
// log2(10): bits per decimal digit.
const BITS_PER_DIGIT = Math.log2(10);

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

// An untyped float constant of the Number `n` (its exact value is `n`).
export function floatConstOf(n) {
	return { k: FLOAT, v: n };
}

// Real part of an untyped numeric constant as an untyped float, or null when
// `val` is complex with an imaginary part (it is then not a real number).
export function realOfConst(val) {
	if (val?.k !== COMPLEX) return val;
	return val.v.im === 0 ? floatConstOf(val.v.re) : null;
}

const absBig = (n) => (n < 0n ? -n : n);

const bitLen = (n) => (n === 0n ? 0 : absBig(n).toString(2).length);

function gcd(a, b) {
	let x = absBig(a);
	let y = absBig(b);
	while (y !== 0n) [x, y] = [y, x % y];
	return x;
}

// `num / den` rounded to the nearest float64 (ties to even).
function ratToFloat(num, den) {
	if (num === 0n) return 0;
	const a = absBig(num);
	// Scale so the quotient has 55 bits: 53 for the mantissa, a rounding bit
	// and a sticky bit that records any remainder.
	let s = 55 - (bitLen(a) - bitLen(den));
	let q;
	let rem;
	for (;;) {
		const top = s >= 0 ? a << BigInt(s) : a;
		const bottom = s >= 0 ? den : den << BigInt(-s);
		q = top / bottom;
		rem = top % bottom;
		if (q >= 1n << 54n) break;
		s++;
	}
	if (rem !== 0n) q |= 1n;
	// Number(q) rounds the 55 bits to 53; the power-of-two scaling is exact
	// unless the result leaves the normal range.
	let x = Number(q);
	for (; s > 1000; s -= 1000) x *= 2 ** -1000;
	for (; s < -1000; s += 1000) x *= 2 ** 1000;
	x *= 2 ** -s;
	// Constants have no negative zero: a negative value that underflows is +0.
	return num < 0n && x !== 0 ? -x : x;
}

// The exact fraction of a finite float64.
function ratOfDouble(x) {
	let den = 1n;
	while (!Number.isInteger(x)) {
		x *= 2;
		den <<= 1n;
	}
	return { num: BigInt(x), den };
}

// `{ m, e }` (m * 10^e, 1 <= |m| < 10) of `m * 10^e` for any finite m, or
// null for zero.
function normWide(m, e) {
	if (m === 0 || !Number.isFinite(m)) return null;
	const d = Math.floor(Math.log10(Math.abs(m)));
	let mm = m / 10 ** d;
	let ee = e + d;
	if (Math.abs(mm) >= 10) {
		mm /= 10;
		ee++;
	} else if (Math.abs(mm) < 1) {
		mm *= 10;
		ee--;
	}
	return { m: mm, e: ee };
}

// The approximate `{ m, e }` form of `num / den` (num !== 0).
function ratToWide(num, den) {
	const a = absBig(num);
	const k = 20 - (a.toString().length - den.toString().length);
	const q = (k >= 0 ? a * 10n ** BigInt(k) : a / 10n ** BigInt(-k)) / den;
	const digits = q.toString();
	const m = Number(`${digits[0]}.${digits.slice(1, 18)}`);
	return { m: num < 0n ? -m : m, e: digits.length - 1 - k };
}

// `num / den` with a positive denominator, reduced to lowest terms.
function reduceRat(num, den) {
	if (den < 0n) {
		num = -num;
		den = -den;
	}
	const g = gcd(num, den);
	return g > 1n ? { num: num / g, den: den / g } : { num, den };
}

const fitsRat = (r) =>
	bitLen(r.num) <= MAX_RAT_BITS && bitLen(r.den) <= MAX_RAT_BITS;

// The float constant of the approximate value `m * 10^e`.  While that
// decimal fits MAX_RAT_BITS it is its exact fraction, as the literal
// `m e e` would be, so a result back in (or near) float64 range compares and
// converts exactly (`1e5000 * 1e-4700 == 1e300`); past it, `w` keeps the
// magnitude and `v` is ±Infinity or 0.
function wideConst(w) {
	if (!w) return { k: FLOAT, v: 0 };
	const [whole, frac = ""] = String(Math.abs(w.m)).split(".");
	const exp = w.e - frac.length;
	if (Math.abs(exp) * BITS_PER_DIGIT <= MAX_RAT_BITS + 64) {
		const digits = BigInt(whole + frac) * (w.m < 0 ? -1n : 1n);
		const r =
			exp >= 0
				? reduceRat(digits * 10n ** BigInt(exp), 1n)
				: reduceRat(digits, 10n ** BigInt(-exp));
		if (fitsRat(r)) return { k: FLOAT, v: ratToFloat(r.num, r.den), r };
	}
	const v = Number(`${w.m}e${w.e}`);
	// Constants have no negative zero.
	return { k: FLOAT, v: v === 0 ? 0 : v, w };
}

// The float constant of the exact fraction `num / den` (den !== 0).  A
// fraction past MAX_RAT_BITS keeps only its approximate magnitude.
function ratConst(num, den) {
	const r = reduceRat(num, den);
	if (!fitsRat(r)) return wideConst(ratToWide(r.num, r.den));
	return { k: FLOAT, v: ratToFloat(r.num, r.den), r };
}

// The float constant of a decimal float literal (`1e400`, `0.1`).
function floatConstFromText(text) {
	const m = /^(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text);
	if (!m) return { k: FLOAT, v: Number(text) };
	const frac = m[2] ?? "";
	const all = `${m[1]}${frac}`.replace(/^0+/, "");
	const digits = all.replace(/0+$/, "");
	if (digits === "") return { k: FLOAT, v: 0 };
	// The value is digits * 10^exp.
	const exp = Number(m[3] ?? 0) - frac.length + all.length - digits.length;
	const lead = digits.length + exp;
	const bits = Math.max(Math.abs(lead), digits.length) * BITS_PER_DIGIT;
	if (bits > MAX_RAT_BITS + 64)
		return wideConst({
			m: Number(`${digits[0]}.${digits.slice(1, 18)}`),
			e: lead - 1,
		});
	const n = BigInt(digits);
	return exp >= 0
		? ratConst(n * 10n ** BigInt(exp), 1n)
		: ratConst(n, 10n ** BigInt(-exp));
}

export function constFromLit(lit) {
	switch (lit.litKind) {
		case INT: {
			// The lexer gives INT literals canonical text (`017` → `0o17`),
			// which BigInt reads as Go does.
			const s = String(lit.value).replaceAll("_", "");
			return { k: INT, v: BigInt(s) };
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
	// The exact fraction decides, so a tiny `1e-400` is not 0.
	if (val.r) return val.r.den === 1n ? val.r.num : null;
	if (val.w) return null;
	return Number.isInteger(val.v) ? BigInt(val.v) : null;
}

// Whether the INT or FLOAT constant `val` is exactly zero (`1e-400` is not,
// although its float64 is).
export function isZeroConst(val) {
	if (val?.k === INT) return val.v === 0n;
	if (val?.k !== FLOAT || val.w) return false;
	return val.r ? val.r.num === 0n : val.v === 0;
}

// The smallest positive normal float64: below it a float64 keeps fewer than
// 53 significant bits.
const MIN_NORMAL = 2 ** -1022;

// Whether the float64 `v` of a float constant misstates its value enough to
// print it another way: past float64 range, or underflowed to a subnormal or
// to 0.
export function floatConstOutOfRange(val) {
	if (val.w || !Number.isFinite(val.v)) return true;
	return !!val.r && val.r.num !== 0n && Math.abs(val.v) < MIN_NORMAL;
}

// Go's `%.6g` text of the untyped float `m * 10^e` (`3.33333e+399`).
function gText(m, e) {
	if (m === 0) return "0";
	const [mant, exp] = Math.abs(m).toExponential(5).split("e");
	const ex = e + Number(exp);
	const digits = mant.replace(/\.?0+$/, "");
	const sign = m < 0 ? "-" : "";
	if (ex >= -4 && ex < 6) return `${sign}${Number(`${digits}e${ex}`)}`;
	const abs = String(Math.abs(ex)).padStart(2, "0");
	return `${sign}${digits}e${ex < 0 ? "-" : "+"}${abs}`;
}

// How Go prints a float constant's value in a message (`1e+400`).
export function floatConstText(val) {
	if (val.w) return gText(val.w.m, val.w.e);
	if (!floatConstOutOfRange(val)) return gText(val.v, 0);
	// No exact form is known (an untyped complex part past float64 range).
	if (!val.r) return val.v > 0 ? "+Inf" : val.v < 0 ? "-Inf" : "NaN";
	const w = ratToWide(val.r.num, val.r.den);
	return gText(w.m, w.e);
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

// A float result typed `t` rounds to `t`; one that leaves its range is null,
// or an overflow when `exact()` gives its exact value for the message.
function typedFloat(v, t, exact) {
	const r = t === "float32" ? Math.fround(v) : v;
	if (Number.isFinite(r)) return t ? { k: FLOAT, v: r, t } : { k: FLOAT, v: r };
	if (!t || !exact) return null;
	return { k: FLOAT, v: floatConstText(exact()), t, overflow: true };
}

function negateFloat(x) {
	const e = exactOf(x);
	if (!e) return typedFloat(-x.v, x.t);
	return e.w ? wideConst({ m: -e.w.m, e: e.w.e }) : ratConst(-e.num, e.den);
}

export function foldUnary(op, x) {
	if (x.k === COMPLEX) {
		if (op === "+") return x;
		if (op !== "-") return null;
		// Constants have no negative zero: `-(2 + 0i)` is `-2 + 0i`.  A typed
		// operand keeps its type (`-c` of a complex128 `c` is complex128).
		const neg = complexConst(0 - x.v.re, 0 - x.v.im);
		return x.t ? { ...neg, t: x.t } : neg;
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

// The exact value of an untyped INT or FLOAT: a fraction `{ num, den }`,
// `{ w }` past MAX_RAT_BITS, or null (typed, or not a finite number).
function exactOf(val) {
	if (val.t) return null;
	if (val.k === INT) return { num: val.v, den: 1n };
	if (val.r) return val.r;
	if (val.w) return { w: val.w };
	return Number.isFinite(val.v) ? ratOfDouble(val.v) : null;
}

// The approximate `{ m, e }` of an exact value, or null for zero.
function wideOf(x) {
	if (x.w) return x.w;
	return x.num === 0n ? null : ratToWide(x.num, x.den);
}

// `x op y` of approximate values (null is zero), as a constant.
function wideArith(op, x, y) {
	switch (op) {
		case "*":
			return wideConst(x && y && normWide(x.m * y.m, x.e + y.e));
		case "/":
			if (!y) throw new Error("invalid operation: division by zero");
			return wideConst(x && normWide(x.m / y.m, x.e - y.e));
		default: {
			const yy = y && op === "-" ? { m: -y.m, e: y.e } : y;
			if (!x || !yy) return wideConst(x ?? yy);
			const e = Math.max(x.e, yy.e);
			return wideConst(
				normWide(x.m * 10 ** (x.e - e) + yy.m * 10 ** (yy.e - e), e),
			);
		}
	}
}

// `x op y` of exact fractions for + - * /, as a constant.
function ratArith(op, x, y) {
	switch (op) {
		case "+":
			return ratConst(x.num * y.den + y.num * x.den, x.den * y.den);
		case "-":
			return ratConst(x.num * y.den - y.num * x.den, x.den * y.den);
		case "*":
			return ratConst(x.num * y.num, x.den * y.den);
		default:
			if (y.num === 0n) throw new Error("invalid operation: division by zero");
			return ratConst(x.num * y.den, x.den * y.num);
	}
}

// The sign (-1, 0, 1) of `x - y` for exact values.
function exactSign(x, y) {
	if (x.w || y.w) {
		const d = wideArith("-", wideOf(x), wideOf(y));
		if (d.r) return d.r.num === 0n ? 0 : d.r.num < 0n ? -1 : 1;
		return Math.sign(d.w?.m ?? d.v);
	}
	const d = x.num * y.den - y.num * x.den;
	return d === 0n ? 0 : d < 0n ? -1 : 1;
}

// `x op y` of exact values: + - * / give a constant (rounded to float64 only
// in `v`), comparisons a boolean; null for any other operator.
function exactArith(op, x, y) {
	if (op === "+" || op === "-" || op === "*" || op === "/")
		return x.w || y.w
			? wideArith(op, wideOf(x), wideOf(y))
			: ratArith(op, x, y);
	const r = compare(op, exactSign(x, y), 0);
	return r === null ? null : { k: BOOL, v: r };
}

// `x op y` of finite float64 values typed `t`: rounded to `t`, and an
// overflow when the result leaves its range.
function typedFloatArith(op, x, y, t) {
	const exact = () => ratArith(op, ratOfDouble(x), ratOfDouble(y));
	switch (op) {
		case "+":
			return typedFloat(x + y, t, exact);
		case "-":
			return typedFloat(x - y, t, exact);
		case "*":
			return typedFloat(x * y, t, exact);
		case "/":
			if (y === 0) throw new Error("invalid operation: division by zero");
			return typedFloat(x / y, t, exact);
		default: {
			const r = compare(op, x, y);
			return r === null ? null : { k: BOOL, v: r };
		}
	}
}

function foldFloats(op, a, b, t) {
	// Untyped operands are exact: rounding to float64 happens only in `v`.
	const x = t ? null : exactOf(a);
	const y = t ? null : exactOf(b);
	if (x && y) return exactArith(op, x, y);
	// An untyped operand converts to the typed one's type first.
	const round = t === "float32" ? Math.fround : (v) => v;
	const fx = round(asFloat(a));
	const fy = round(asFloat(b));
	if (!Number.isFinite(fx) || !Number.isFinite(fy)) return null;
	return typedFloatArith(op, fx, fy, t);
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
		// A typed constant that leaves the range overflows (`float32(d)`); an
		// untyped one is the checker's to report.
		const exact = val.t ? () => val : null;
		return typedFloat(asFloat(val), name, exact);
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
