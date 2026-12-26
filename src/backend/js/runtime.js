import { MAX_ALLOC_LEN } from "../shared/alloc-limit.js";
import { u8encLoop } from "../shared/u8enc-loop.js";

// Runtime helpers emitted by the code generator when the corresponding feature is used.
// Every top-level statement of an export is `var __x = __x || <initializer>;` (the
// two exceptions: `var __lv;` in HELPER_BOUNDS and the `globalThis` seeding in
// HELPER_IFACE_BOX_HOST), so that multiple compiled files bundled together can
// safely repeat the declaration, and the dead-declaration sweep can drop an
// unreferenced helper whatever its initializer.

// The symbol under which a Go map carries its size counter (`__msz` in
// HELPER_MAPRT).  `__clear` in HELPER_GENERICS resets it through `Symbol.for`
// with the same key, so a generic `clear` keeps `len` exact without depending
// on HELPER_MAPRT being emitted.
const MAP_SIZE_SYMBOL = "gofront.mapSize";

export const HELPER_LEN = `var __len = __len || function(a, n) {
  if (n != null) return n;
  if (a && typeof a === 'object' && !Array.isArray(a) && !ArrayBuffer.isView(a)) return Object.keys(a).length;
  return a?.length ?? 0;
};`;

// string -> []byte: UTF-8, except that a lone surrogate U+DC80-U+DCFF (a raw
// byte from a \xNN escape) encodes as that single byte.
export const HELPER_U8ENC = `var __u8e = __u8e || new TextEncoder();
var __u8enc = __u8enc || function(s) {
  const e = __u8e;
  if (s.isWellFormed()) return e.encode(s);
${u8encLoop("  ", "    ")}
};`;

// []byte -> string: UTF-8 with U+FFFD for invalid bytes. A typed array is
// decoded in place; anything else is copied into one first.
export const HELPER_U8DEC = `var __u8d = __u8d || null;
var __u8dec = __u8dec || function(b) {
  return (__u8d ??= new TextDecoder()).decode(ArrayBuffer.isView(b) ? b : new Uint8Array(b));
};`;

// base64 (unpadded) -> Uint8Array: a `//go:embed` []byte starts as a fresh copy
// of the file's bytes, decoded without `atob` so it runs in any JS host.
export const HELPER_B64 = `var __b64t = __b64t || null;
var __b64 = __b64 || function(s) {
  if (!__b64t) {
    __b64t = new Uint8Array(128);
    const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for (let i = 0; i < 64; i++) __b64t[a.charCodeAt(i)] = i;
  }
  const t = __b64t, n = s.length, out = new Uint8Array((n * 3) >> 2);
  let acc = 0, bits = 0, o = 0;
  for (let i = 0; i < n; i++) {
    acc = (acc << 6) | t[s.charCodeAt(i)];
    bits += 6;
    if (bits >= 8) { bits -= 8; out[o++] = (acc >> bits) & 255; }
  }
  return out;
};`;

// Slice views (Go's `b[lo:hi:max]` shares the backing store).  A view of a
// plain array is a Proxy over an empty `__SV` array that holds the backing
// array `b`, offset `o`, length `n` and capacity `c`: Array.isArray, length,
// indexing, iteration and the Array.prototype methods work through the traps,
// so the rest of the runtime and JS callers see an ordinary array (`__SV`
// makes Array.prototype methods return plain arrays and Node print the
// elements).  A view covering its whole backing array is that array.  A
// typed-array view is a `subarray`; a capacity beyond its length is kept in a
// WeakMap shared by every compiled module.  `__slice` also accepts strings
// (generic code).  `__reslice` is `x = x[lo:hi]`: within `len(x)` a plain
// array is copied instead (a Proxy is much slower to index, and the old
// value of `x` is usually dead), see docs/go-compatibility.md.
// The copy keeps the capacity of the old value: its `__rcap` symbol property
// (shared by every compiled module) is `{b, o, c, s, so, own}` (backing array,
// offset, capacity, snapshot of the copy, its offset in `s`, and false while
// `s` is shared with another copy).  An index
// write `x[i] = v` to a chain that the package self-reslices is followed by
// `__rcs(x, i)`, which writes the element through to `b` (and `s`), so it is
// ordered with writes through other slices of `b`.  A slice or `append`
// beyond the copy's length writes the remaining elements that differ from the
// snapshot (written through other references to the copy) back into `b`
// first and continues with a view over `b`.  `__mkslice` is `make([]T, n, cap)`.
// `__sv` is its own helper ("sv") so range loops can unwrap a view without
// pulling in the rest.
export const HELPER_SV = `var __sv = __sv || Symbol.for("gofront.sliceView");`;

export const HELPER_SLICE = `var __tcap = __tcap || (globalThis[Symbol.for("gofront.typedCap")] ??= new WeakMap());
var __SV = __SV || class extends Array {
  static get [Symbol.species]() { return Array; }
  [Symbol.for("nodejs.util.inspect.custom")]() { return Array.from(this); }
};
var __rcap = __rcap || Symbol.for("gofront.resliceCap");
var __svh = __svh || {
  get(t, k) {
    if (typeof k === "string") {
      const ch = k.charCodeAt(0);
      if (ch >= 48 && ch <= 57) { const i = +k; return i < t.n ? t.b[t.o + i] : undefined; }
      if (k === "length") return t.n;
    } else if (k === __sv) return t;
    return t[k];
  },
  set(t, k, v) {
    if (typeof k === "string") {
      const ch = k.charCodeAt(0);
      if (ch >= 48 && ch <= 57) { const i = +k; if (i < t.n) t.b[t.o + i] = v; return true; }
      if (k === "length") return true;
    }
    t[k] = v;
    return true;
  },
  has(t, k) {
    if (typeof k === "string") {
      const ch = k.charCodeAt(0);
      if (ch >= 48 && ch <= 57) return +k < t.n;
    }
    return k in t;
  },
  defineProperty(t, k, d) {
    if (typeof k === "string") {
      const ch = k.charCodeAt(0);
      if (ch >= 48 && ch <= 57) {
        const i = +k;
        if (i >= t.n || d.get || d.set || d.configurable === false) return false;
        if ("value" in d) t.b[t.o + i] = d.value;
        return true;
      }
    }
    return Reflect.defineProperty(t, k, d);
  },
  preventExtensions() { return false; },
  deleteProperty(t, k) {
    if (typeof k === "string" && k.charCodeAt(0) >= 48 && k.charCodeAt(0) <= 57) return true;
    return delete t[k];
  },
  ownKeys(t) {
    const ks = [];
    for (let i = 0; i < t.n; i++) ks.push(String(i));
    ks.push("length");
    return ks;
  },
  getOwnPropertyDescriptor(t, k) {
    if (typeof k === "string") {
      const ch = k.charCodeAt(0);
      if (ch >= 48 && ch <= 57) {
        const i = +k;
        return i < t.n ? { value: t.b[t.o + i], writable: true, enumerable: true, configurable: true } : undefined;
      }
      if (k === "length") return { value: t.n, writable: true, enumerable: false, configurable: false };
    }
    return Reflect.getOwnPropertyDescriptor(t, k);
  },
};
var __mkview = __mkview || function(b, o, n, c, f) {
  if (o === 0 && n === b.length && c === n && !f) return b;
  if (c === 0) return [];
  const t = new __SV();
  t.b = b; t.o = o; t.n = n; t.c = c;
  return new Proxy(t, __svh);
};
var __cap = __cap || function(a, n) {
  if (n != null) return n;
  if (a == null) return 0;
  const s = a[__sv];
  if (s !== undefined) return s.c;
  if (ArrayBuffer.isView(a)) return __tcap.get(a) ?? a.length;
  return a[__rcap]?.c ?? a.length;
};
// A snapshot shared by a copy of a copy (e.own false) is cloned before it is
// updated, so the update does not reach the other copy's snapshot (whose
// write-back would then revert the element).
var __rcown = __rcown || function(e, a) {
  if (e.own === false) { e.s = e.s.slice(e.so, e.so + a.length); e.so = 0; e.own = true; }
  return e.s;
};
// Write back only the elements of a __reslice copy that changed since it was
// made (e.s from e.so is its snapshot, kept up to date by __rcs), so writes
// made meanwhile through other slices of the backing array are kept.
var __rcput = __rcput || function(e, a, from, to) {
  for (let i = from; i < to; i++) {
    const v = a[i];
    if (!Object.is(v, e.s[e.so + i])) { e.b[e.o + i] = v; __rcown(e, a)[e.so + i] = v; }
  }
};
// After an index write to a possible __reslice copy: write element i through.
var __rcs = __rcs || function(a, i) {
  const e = a?.[__rcap];
  if (e !== undefined && i >= 0 && i < e.c && i < a.length) { const v = a[i]; e.b[e.o + i] = v; __rcown(e, a)[e.so + i] = v; }
};
var __rcdef = __rcdef || function(r, e) {
  Object.defineProperty(r, __rcap, { value: e, writable: true });
};
var __rcflush = __rcflush || function(a) {
  const e = a[__rcap];
  if (e !== undefined) __rcput(e, a, 0, a.length);
  return e;
};
var __slice = __slice || function(a, lo, hi, max, arr) {
  if (typeof a === "string") return a.slice(lo, hi);
  const s = a == null ? undefined : a[__sv];
  const n = s !== undefined ? s.n : a == null ? 0 : a.length;
  const c = s !== undefined ? s.c : __cap(a);
  const mx = max;
  if (hi === undefined) hi = n;
  if (max === undefined) max = c;
  if (!(lo >= 0 && lo <= hi && hi <= max && max <= c)) __slicefail(lo, hi, mx, c, arr);
  if (a == null) return a;
  if (s !== undefined) return __mkview(s.b, s.o + lo, hi - lo, max - lo);
  if (c > n && Array.isArray(a)) {
    // a is a __reslice copy (only those have cap > len): reach past its
    // length or capacity through the backing array, else stay on the copy
    // (an explicit max needs a view: the copy itself keeps the old cap).
    if (hi <= n && (mx === undefined || mx <= n)) return __mkview(a, lo, hi - lo, Math.min(max, n) - lo, mx !== undefined);
    else { const e = __rcflush(a); return __mkview(e.b, e.o + lo, hi - lo, max - lo); }
  }
  if (ArrayBuffer.isView(a)) {
    const r = hi <= n ? a.subarray(lo, hi) : new a.constructor(a.buffer, a.byteOffset + lo * a.BYTES_PER_ELEMENT, hi - lo);
    if (max - lo > hi - lo) __tcap.set(r, max - lo);
    return r;
  }
  return __mkview(a, lo, hi - lo, max - lo);
};
var __reslice = __reslice || function(a, lo, hi) {
  if (Array.isArray(a) && a[__sv] === undefined) {
    const n = a.length;
    if (hi === undefined) hi = n;
    if (lo >= 0 && lo <= hi && hi <= n) {
      if (lo === 0 && hi === n) return a;
      const e = a[__rcap];
      const r = a.slice(lo, hi);
      if (e === undefined) {
        __rcdef(r, { b: a, o: lo, c: n - lo, s: a.slice(lo, hi), so: 0 });
        return r;
      }
      // A copy of a copy: write back the changed elements it drops and share
      // the snapshot (copied on write, __rcown), so a pop costs no more than
      // the copy itself.
      if (lo > 0) __rcput(e, a, 0, lo);
      __rcput(e, a, hi, n);
      e.own = false;
      __rcdef(r, { b: e.b, o: e.o + lo, c: e.c - lo, s: e.s, so: e.so + lo, own: false });
      return r;
    }
  }
  return __slice(a, lo, hi);
};
var __mkslice = __mkslice || function(n, b) {
  if (!(n >= 0 && n <= b.length)) throw new Error("runtime error: makeslice: cap out of range");
  return __slice(b, 0, n);
};`;

// `make([]T, n, cap)` argument checks with Go's messages: a negative length is
// a len panic, a negative capacity (or one below the length) a cap panic.
export const HELPER_MKLEN = `var __mkn = __mkn || function(n) {
  if (!(n >= 0 && n < ${MAX_ALLOC_LEN})) throw new Error("runtime error: makeslice: len out of range");
  return n;
};
var __mkc = __mkc || function(c) {
  if (!(c >= 0 && c < ${MAX_ALLOC_LEN})) throw new Error("runtime error: makeslice: cap out of range");
  return c;
};`;

// string(rune): an out-of-range rune or a surrogate is U+FFFD.
export const HELPER_RUNESTR = `var __rstr = __rstr || function(c) {
  return String.fromCodePoint(c >= 0 && c <= 0x10ffff && !(c >= 0xd800 && c <= 0xdfff) ? c : 0xfffd);
};`;

export const HELPER_APPEND = `var __tn = __tn || function(c) {
  return Object.hasOwn(c, "__tnil") ? c.__tnil : Object.defineProperty(c, "__tnil", { value: Object.defineProperty(new c(0), "__nilt", { value: true }) }).__tnil;
};
// Append the elements of the array-like b to a typed array.
var __tapp = __tapp || function(a, b) {
  const c = __tcap.get(a);
  if (c !== undefined && a.length + b.length <= c) {
    const r = new a.constructor(a.buffer, a.byteOffset, a.length + b.length);
    r.set(b, a.length);
    if (c > r.length) __tcap.set(r, c);
    return r;
  }
  // Grow with spare capacity so repeated appends cost O(1) amortized.
  const n = a.length + b.length;
  const cap = Math.max(n, a.length * 2);
  const res = new a.constructor(new a.constructor(cap).buffer, 0, n);
  res.set(a);
  res.set(b, a.length);
  __tcap.set(res, cap);
  return res;
};
// The nil typed array for a type argument whose slices are typed arrays (its
// factory carries the constructor, see \`__zt\`); null for any other.
var __tnz = __tnz || function(f) {
  const c = f?.tc;
  return c ? __tn(c) : null;
};
var __append = __append || function(a, ...b) {
  return __apw(a, b, null);
};
// append with an element writer: when the appended elements land in spare
// capacity of the old backing array, w(backing, j, v) writes each value
// into the slot (held element addresses stay valid); null moves the element
// reference instead.
var __apw = __apw || function(a, b, w) {
  if (b.length === 0) return a !== null && a !== undefined && a.__nilt === true ? null : a;
  if (a && ArrayBuffer.isView(a)) return __tapp(a, b);
  const s = a ? a[__sv] : undefined;
  if (s !== undefined && s.n + b.length <= s.c) {
    for (let i = 0; i < b.length; i++) {
      const j = s.o + s.n + i;
      if (w !== null) w(s.b, j, b[i]);
      else s.b[j] = b[i];
    }
    return __mkview(s.b, s.o, s.n + b.length, s.c);
  }
  if (s === undefined && a) {
    const e = a[__rcap];
    if (e !== undefined && a.length + b.length <= e.c) {
      __rcflush(a);
      for (let i = 0; i < b.length; i++) {
        const j = e.o + a.length + i;
        if (w !== null) w(e.b, j, b[i]);
        else e.b[j] = b[i];
      }
      return __mkview(e.b, e.o, a.length + b.length, e.c);
    }
  }
  return a ? [...a, ...b] : b;
};
// append(a, b...) of a typed array with one source: no argument spread.
var __appendv = __appendv || function(a, b) {
  if (b.length === 0) return a !== null && a !== undefined && a.__nilt === true ? null : a;
  return __tapp(a, b);
};`;

// append(a, ...b) of array or struct elements whose JS objects a grow would
// otherwise share: a grown slice has its own backing array, so its old
// elements are copies (\`cl\`), as Go copies them into the new backing array.
// With a zero-value factory \`z\`, elements appended into spare capacity are
// written into the existing element storage (as __storeAt does), so an
// element address taken earlier stays valid; with \`z\` null the elements
// move into the spare capacity instead (no code holds an element address).
export const HELPER_APPENDC = `var __appendc = __appendc || function(cl, z, a, ...b) {
  const w = z === null ? null : (__arr, __j, __v) => {
    const slot = __arr[__j];
    if (slot === null || slot === undefined || Object.isFrozen(slot)) __arr[__j] = __v;
    else __storeAt(z, __arr, __j, __v);
  };
  const r = __apw(a, b, w);
  if (a && r !== a && r[__sv] === undefined && !ArrayBuffer.isView(r)) for (let i = 0; i < a.length; i++) r[i] = cl(r[i]);
  return r;
};`;

// `x = append(x, …)` where the compiler proved the local `x` is the only
// reference to the array it holds (the ownership flag, see
// src/lower/ownership.js): a plain array grows in place, O(1) amortized.
// A typed array, an `__sv` view or an `__rcap` reslice takes the general
// __apw, which writes into spare capacity or copies as today.
export const HELPER_APO =
	"var __apo = __apo || function(a, own, ...b) { if (own && Array.isArray(a) && a[__sv] === undefined && a[__rcap] === undefined) { for (let i = 0; i < b.length; i++) a.push(b[i]); return a; } return __apw(a, b, null); };";

export const HELPER_S = "var __s = __s || function(a) { return a || []; };";

// Copy of a struct value whose class is not statically known.
export const HELPER_SCLONE = `var __sclone = __sclone || function(x) {
  if (x === null || typeof x !== "object") return x;
  if (typeof x.__clone === "function") return x.__clone();
  return Object.assign(Object.create(Object.getPrototypeOf(x)), x);
};`;

// Gives an anonymous struct value the methods its embedded fields promote
// (hidden from enumeration, so printing and comparison are unaffected).
// `po` names the methods outside the value's method set (pointer-receiver
// ones promoted from an embedded value), which interface checks skip.
// A typed nil pointer in an interface still has the methods, but each reads
// its embedded field through the nil pointer and panics.
export const HELPER_ANONM = `var __anonm = __anonm || function(o, m, po) {
  if (o === null || typeof o !== "object") return o;
  const nilp = o.__nilp === true;
  for (const k of Object.keys(m))
    if (!Object.hasOwn(o, k))
      Object.defineProperty(o, k, { value: nilp ? function() { throw new Error("runtime error: invalid memory address or nil pointer dereference"); } : m[k], configurable: true, writable: true });
  if (po && !Object.hasOwn(o, "__pmo"))
    Object.defineProperty(o, "__pmo", { value: po, configurable: true });
  return o;
};`;

// Variadic prologue.  `f(xs...)` to a Go-compiled variadic function passes
// `{ __sp: xs }`, so the parameter is the caller's slice itself (or nil).
export const HELPER_VA = `var __va = __va || function(a, nilEmpty) {
  const f = a.length === 1 ? a[0] : undefined;
  if (a.length === 0 && nilEmpty) return null;
  if (f === null || typeof f !== "object") return a;
  // A cross-origin window throws on any property read: it is no spread.
  try { return f.__sp !== undefined ? f.__sp : a; } catch { return a; }
};`;

// A variadic browser function stored in a Go func value: `f(xs...)` to Go
// passes `{ __sp: xs }`, so the adapter spreads it for the browser function.
// A cross-origin window as the last argument has no `__sp` to read. One
// adapter per function and arity, so a listener added and removed is one,
// and it passes on the \`this\` a browser API calls it with.
export const HELPER_HVA = `var __hvc = __hvc || new WeakMap();
var __hvo = __hvo || new WeakMap();
var __hva = __hva || function(f, n) {
  if (typeof f !== "function" || __hvo.has(f)) return f;
  let byN = __hvc.get(f);
  if (byN === undefined) __hvc.set(f, byN = new Map());
  let w = byN.get(n);
  if (w === undefined) byN.set(n, w = function(...a) {
    const s = a.length === n + 1 ? a[n] : undefined;
    let sp = false;
    if (s !== null && typeof s === "object") { try { sp = "__sp" in s; } catch {} }
    return f.apply(this, sp ? [...a.slice(0, n), ...(s.__sp ?? [])] : a);
  });
  __hvo.set(w, f);
  return w;
};`;

// A slice or array of variadic browser functions that Go code holds as a
// \`[]func(...T)\`: a view of the same elements that hands out the cached
// adapter of each function read, and stores the function itself when an
// adapter is written, so a write through either name is seen through the
// other and JavaScript still sees its own functions.
export const HELPER_HVS = `var __hvx = __hvx || new WeakMap();
var __hvs = __hvs || function(a, n) {
  if (a === null || typeof a !== "object") return a;
  let byN = __hvx.get(a);
  if (byN === undefined) __hvx.set(a, byN = new Map());
  let p = byN.get(n);
  if (p === undefined) byN.set(n, p = new Proxy(a, {
    get(t, k) {
      const v = Reflect.get(t, k, t);
      return typeof k === "string" && typeof v === "function" && k >>> 0 == k ? __hva(v, n) : v;
    },
    set(t, k, v) { t[k] = __hvo.get(v) ?? v; return true; },
  }));
  return p;
};`;

// Copy of a value whose type is a type parameter.  `z` is the argument's
// zero-value factory: an object zero means a struct or array (copied by
// value); anything else (scalars, pointers, interfaces) is returned as is.
export const HELPER_VCLONE = `var __vclone = __vclone || function __vclone(z, x) {
  if (x === null || typeof x !== "object") return x;
  const zero = z?.();
  if (zero === null || zero === undefined || typeof zero !== "object") return x;
  // A Go map's zero (__nm() or __nilmap) or a frozen value (SIMD, complex) stays shared.
  if (zero[__mfz] === true || zero[__mnt] === true || Object.isFrozen(zero)) return x;
  // A copy keeps the hidden tags (__t, __map, ...) that name the value's type
  // in an interface: the generic code boxes the value first and copies after.
  // A map carries its tags as symbols, so they are copied too.
  const keep = (v, c) => {
    for (const k of Object.getOwnPropertyNames(v)) {
      const d = Object.getOwnPropertyDescriptor(v, k);
      if (!d.enumerable && k !== "length" && k !== "__p" && !(k === "__t" && v.__p === true))
        Object.defineProperty(c, k, d);
    }
    for (const s of Object.getOwnPropertySymbols(v)) {
      const d = Object.getOwnPropertyDescriptor(v, s);
      if (!d.enumerable) Object.defineProperty(c, s, d);
    }
    return c;
  };
  // The zero value z is the shape of v: a field or element is copied only
  // where z holds an array or an object (a struct or array value); a null
  // zero is a pointer, slice, map, func or interface, which stays shared.
  // A nil map zero (__nm() or __nilmap) or frozen value (SIMD, complex) stays shared.
  const isObj = (o) => o !== null && typeof o === "object";
  const isShape = (o) => isObj(o) && o[__mfz] !== true && o[__mnt] !== true && !Object.isFrozen(o);
  const cp = (v, z) => {
    if (!isObj(v)) return v;
    if (v[__mfz] === true) return v;
    if (ArrayBuffer.isView(v)) return keep(v, v.slice());
    if (Array.isArray(v)) return keep(v, v.map((e, i) => (isShape(z?.[i]) ? cp(e, z[i]) : e)));
    if (typeof v.__clone === "function") return keep(v, v.__clone());
    const c = Object.assign(Object.create(Object.getPrototypeOf(v)), v);
    for (const k of Object.keys(v)) if (isObj(v[k]) && isShape(z?.[k])) c[k] = cp(v[k], z[k]);
    return keep(v, c);
  };
  return cp(x, zero);
};
// The elements of slice a, each copied by __vclone; a itself when its elements
// are scalars, pointers or interfaces (nothing to copy), [] for nil.
var __vclonea = __vclonea || function(z, a) {
  if (a == null) return [];
  const zero = z?.();
  if (zero === null || zero === undefined || typeof zero !== "object") return a;
  return Array.from(a, (e) => __vclone(z, e));
};`;

// `*p = v` through a type-parameter pointer to a struct: copies `v` into the
// pointee, keeping the storage of its array and nested struct fields (slices
// and pointers into them stay valid).  `z` is the zero-value factory, whose
// value shows which fields are arrays or structs (a pointer's zero is null).
// An array of numbers may be a typed array on one side and a plain array on
// the other (erased generic code builds `[N]E` as a plain array), so only a
// typed destination is filled with `set`; any other is copied element-wise.
// Frozen zero values (SIMD vectors, complex numbers, nil maps) are immutable
// values rather than mutable aggregate storage, so they are replaced directly.
export const HELPER_COPYINTO = `var __copyInto = __copyInto || function(z, dst, src) {
  const isObj = (o) => o !== null && typeof o === "object";
  const isShape = (o) => isObj(o) && o[__mfz] !== true && o[__mnt] !== true && !Object.isFrozen(o);
  const cp = (d, s, zero) => {
    if (ArrayBuffer.isView(d)) { d.set(s); return; }
    const keys = Array.isArray(s) || ArrayBuffer.isView(s) ? s.keys() : Object.keys(s);
    for (const k of keys) {
      if (isShape(zero?.[k]) && isObj(s[k]) && isObj(d[k])) cp(d[k], s[k], zero[k]);
      else d[k] = s[k];
    }
  };
  cp(dst, src, z?.());
};`;

// A store into the field or element \`o[k]\` of a type-parameter type: a
// struct or array type argument (decided from the zero-value factory, as
// \`__copyInto\` does) is copied into the existing value, so pointers and
// slices into it see the store; any other value is assigned.
export const HELPER_STOREAT = `var __storeAt = __storeAt || function(z, o, k, v) {
  const zero = z();
  // A named-struct zero has a class prototype chain; a null-prototype zero
  // (a map's) is no struct: the first prototype read stops there.
  if (z.k !== "complex64" && z.k !== "complex128" && zero !== null && typeof zero === "object" && !Object.isFrozen(zero) &&
    (Array.isArray(zero) || ArrayBuffer.isView(zero) || (Object.getPrototypeOf(zero) !== null && Object.getPrototypeOf(Object.getPrototypeOf(zero)) !== null) || Object.keys(zero).length > 0)) __copyInto(z, o[k], v);
  else o[k] = v;
};`;

// == on type-parameter operands: structs and arrays compare by value, other
// type arguments with ===.  Decided at run time from the zero-value factory.
export const HELPER_GEQ = `var __geq = __geq || function(z, a, b) {
  if (z?.k === "iface") return __ifeq(a, b);
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b;
  const zero = z?.();
  if (zero === null || zero === undefined || typeof zero !== "object") return a === b;
  // A struct or array compared with itself compares with a copy: a NaN in it
  // is unequal to itself.
  return __equal(a, a === b ? __vclone(z, a) : b);
};`;

// Interface boxing: tag struct values (__v) vs struct pointers (__p) so type
// switches can tell T from *T; tags are non-enumerable so __equal/JSON ignore them.
// The `host` variant, for a program that boxes `.d.ts` objects, keeps their
// types in a side table (`__gfHostT`) and never writes to or reads from them.
const ifaceBox = (host) => `var __ifv = __ifv || function(x, ptrFields, fresh) {
  if (x === null || typeof x !== "object") return x;
  const c = fresh === true ? x : typeof x.__clone === "function" ? x.__clone() : Object.assign(Object.create(Object.getPrototypeOf(x)), x);
  Object.defineProperty(c, "__v", { value: true, configurable: true });
  if (Array.isArray(ptrFields)) {
    for (const f of ptrFields) {
      if (f.indexOf(".") !== -1) {
        const parts = f.split(".");
        let cur = c;
        for (let j = 0; j < parts.length - 1; j++) cur = cur?.[parts[j]];
        const last = parts[parts.length - 1];
        if (cur?.[last] !== null && typeof cur?.[last] === "object") __ifp(cur[last]);
      } else if (c[f] !== null && typeof c[f] === "object") {
        __ifp(c[f]);
      }
    }
  }
  for (const k in c) {
    const v = c[k];
    if (v !== null && typeof v === "object" && !Array.isArray(v) && !ArrayBuffer.isView(v)${host ? " && !__gfHostT.has(v)" : ""}) {
      try {
        if (!v.__v && !v.__p && Object.isExtensible(v) && (!Array.isArray(ptrFields) || !ptrFields.includes(k))) {
          Object.defineProperty(v, "__v", { value: true, configurable: true });
        }
      } catch {}
    }
  }
  return c;
};
var __ifp = __ifp || function(x, ptrFields, seen) {
  if (x === null || typeof x !== "object") return x;
  if (x.__v === true && Object.isExtensible(x)) delete x.__v;
  if (x.__p !== true && Object.isExtensible(x))
    Object.defineProperty(x, "__p", { value: true, configurable: true, writable: true });
  if (Array.isArray(ptrFields)) {
    seen = seen || new Set();
    if (seen.has(x)) return x;
    seen.add(x);
    for (const f of ptrFields) {
      if (f.indexOf(".") !== -1) {
        const parts = f.split(".");
        let cur = x;
        for (let j = 0; j < parts.length - 1; j++) cur = cur?.[parts[j]];
        const last = parts[parts.length - 1];
        if (cur?.[last] !== null && typeof cur?.[last] === "object") __ifp(cur[last]);
      } else if (x[f] !== null && typeof x[f] === "object") {
        __ifp(x[f]);
      }
    }
  }
  return x;
};
var __mknil = __mknil || function(C) {
  const s = Object.create(C.prototype);
  Object.defineProperty(s, "__nilp", { value: true });
  Object.defineProperty(s, "__p", { value: true });
  const vm = C.__vm || [];
  for (const k of Object.getOwnPropertyNames(C.prototype)) {
    // A descriptor read: an accessor (a promoted field) is no method to wrap.
    const f = Object.getOwnPropertyDescriptor(C.prototype, k).value;
    if (k === "constructor" || (k.startsWith("__") && !k.endsWith("$")) || typeof f !== "function") continue;
    Object.defineProperty(s, k, { value: (vm.includes(k) || vm.includes(k.endsWith("$") ? k.slice(0, -1) : k))
      ? function() { throw new Error("runtime error: invalid memory address or nil pointer dereference"); }
      : function(...a) { return f.apply(null, a); } });
  }
  Object.defineProperty(C, "__nil", { value: s });
  return s;
};
var __ifn = __ifn || function(x, C) {
  return x === null ? (Object.hasOwn(C, "__nil") ? C.__nil : __mknil(C)) : x;
};
var __pbs = __pbs || function(p, f) {
  var isNamedStruct = false;
  var isAnonStruct = false;
  if (p !== null && typeof p === "object") {
    var z = typeof f === "function" ? f() : undefined;
    isNamedStruct = z !== null && typeof z === "object" && !Array.isArray(z) && !ArrayBuffer.isView(z) && Object.getPrototypeOf(z) !== null && Object.getPrototypeOf(Object.getPrototypeOf(z)) !== null;
    isAnonStruct = typeof f?.id === "string" && f.id.startsWith("struct{");
    if (isNamedStruct) {
      if (!(p instanceof z.constructor) && p.value instanceof z.constructor) p = p.value;
    } else if (isAnonStruct) {
      if (p.__target !== undefined || (!("value" in z) && "value" in p && p.value !== null && typeof p.value === "object" && Object.keys(p).length === 1))
        p = p.value;
    } else if (!f) {
      var e = p.value;
      if (e !== null && typeof e === "object" && e.value === e) return __ifp(e);
    }
  }
  return f?.pb ? f.pb(p) : (isNamedStruct || isAnonStruct) && p !== null && typeof p === "object" ? __ifp(p) : p;
};
var __unnil = __unnil || function(x) {
  return x != null && x.__nilp === true ? null : x;
};
var __ifm = __ifm || function(x) {
  if (x === null || x === undefined) return x;
  if (typeof x !== "object") return x;
  if (x[__mmp] !== true && Object.isExtensible(x))
    Object.defineProperty(x, __mmp, { value: true, configurable: true });
  return x;
};
var __ifpm = __ifpm || function(x) {
  if (x === null || x === undefined) return x;
  if (typeof x !== "object") return x;
  if (x[__mmp] !== true && Object.isExtensible(x)) {
    Object.defineProperty(x, __mmp, { value: true, configurable: true });
    Object.defineProperty(x, "__ptr_map", { value: true, configurable: true });
  }
  return x;
};
var __ifs = __ifs || function(x, ptrFields) {
  if (x === null || x === undefined) return x;
  if (x.__slice !== true && Object.isExtensible(x))
    Object.defineProperty(x, "__slice", { value: true, configurable: true });
  if (Array.isArray(ptrFields) && Object.isExtensible(x))
    Object.defineProperty(x, "__ptr_fields", { value: ptrFields, configurable: true });
  return x;
};
var __ifps = __ifps || function(x) {
  if (x === null || x === undefined) return x;
  if (x.__slice !== true && Object.isExtensible(x)) {
    Object.defineProperty(x, "__slice", { value: true, configurable: true });
    Object.defineProperty(x, "__ptr_slice", { value: true, configurable: true });
  }
  return x;
};
var __tfn = __tfn || function(f, t, iface) {
  // A defined func type tags a fresh wrapper, so the shared func keeps its own type.
  if (f == null) {
    if (!iface) return f;
    return Object.defineProperties({}, { __nilf: { value: true }, __nilp: { value: true }, __t: { value: t } });
  }
  if (typeof f !== "function" || f.__t === t) return f;
  const w = function(...a) { return f.apply(this, a); };
  Object.defineProperty(w, "__t", { value: t, configurable: true, writable: true });
  return w;
};
var __tnm = __tnm || function(f) {
  // The type name of a type argument's info factory, spelled as a static tag.
  return f?.nm ?? f?.id;
};
var __ity = __ity || function(x, t, ptr, sl, fn) {
  if (t === undefined) return x;
  // The frozen nil map cannot carry a tag: a copy of it keeps its map type.
  // The copy is a map like every other: null prototype, counter, symbol tags.
  if (x !== null && x !== undefined && x[__mfz] === true && x[__mtg] === undefined)
    return Object.freeze(Object.defineProperties(Object.create(null), { [__msz]: { value: 0 }, [__mmp]: { value: true }, [__mfz]: { value: true }, [__mtg]: { value: t } }));
  if (x === null || x === undefined) {
    // A nil slice, pointer, or func keeps its type as a tagged sentinel (not a nil interface).
    const isFunc = fn || t.startsWith("func(");
    if (!ptr && !sl && !isFunc && t.charCodeAt(0) !== 91) return x;
    const n = ptr || isFunc ? {} : [];
    if (isFunc) Object.defineProperty(n, "__nilf", { value: true });
    else if (!ptr) Object.defineProperty(n, "__nils", { value: true });
    Object.defineProperty(n, "__nilp", { value: true });
    Object.defineProperty(n, "__t", { value: t });
    return n;
  }
  // A func already tagged with another type keeps it: tag a fresh wrapper.
  if (typeof x === "function" && x.__t !== undefined && x.__t !== t) x = __tfn(x, undefined);
  if ((typeof x === "object" || typeof x === "function") && Object.isExtensible(x)) {
    // A Go map carries its type as a symbol, so its string-keyed own
    // properties stay only its keys; every other value keeps the \`__t\` tag.
    if (x[__msz] !== undefined)
      Object.defineProperty(x, __mtg, { value: t, configurable: true, writable: true });
    else
      Object.defineProperty(x, "__t", { value: t, configurable: true, writable: true });
    // An array marked \`ptr\` holds pointers (a pointer to an array is not one).
    if (ptr && Array.isArray(x)) Object.defineProperty(x, "__pe", { value: 1 });
  }${
		host
			? `
  // A frozen object cannot carry the tag: it goes in the side table.
  else if (Object(x) === x) __gfHostT.set(x, t);`
			: ""
	}
  return x;
};${
	host
		? `
// A \`.d.ts\` object is the host's: its type goes in the side table, and none
// of its properties is read (a cross-origin window throws on any read).
var __ityh = __ityh || function(x, t) {
  if (Object(x) === x) __gfHostT.set(x, t);
  return x;
};`
		: ""
}
var __hasm = __hasm || function(v, ms, mu, sc) {
  if (v == null) return false;
  try {
    for (const [m, jm] of ms) {
      if (typeof v[jm] !== "function") return false;
      if (m === "Unwrap" && mu !== null && mu !== undefined && (v[jm].__multi === true) !== mu) return false;
      if (v.__v === true && (v.constructor.__pm ?? v.__pmo)?.includes(m)) return false;
      if (sc && v.constructor?.__sm?.includes(m)) return false;
    }
    return true;
  } catch { return false; }
};
var __isty = __isty || function(v, t, k, c, n) {
  if (v === null || v === undefined || (typeof v !== "object" && typeof v !== "function")) return false;
  // A cross-origin window throws on any property read: it is no other type.
  try { return __isty1(v, t, k, c, n); } catch { return false; }
};
var __isty1 = __isty1 || function(v, t, k, c, n) {
  if (k === "complex") return typeof v.re === "number" && typeof v.im === "number" && (v.__t ?? "") === t;
  if (k === "namedfunc") return (typeof v === "function" || v.__nilf === true) && v.__t === t;
  if (k === "func") return (typeof v === "function" || v.__nilf === true) && (v.__t === undefined || t === "" || v.__t === t);
  // A map carries its type tag as a symbol; every other value the string \`__t\`.
  const tt = v.__t ?? v[__mtg];
  if (tt !== undefined && t !== "") return tt === t;
  if (v.__nilp === true) return false;
  if (k === "named" || k === "struct") return false;
  if (k === "ptr") {
    if (!(typeof v === "object" && "value" in v && v.value !== v && typeof v.__gfUnbox !== "function" && !(v instanceof Array))) return false;
    // An untagged pointer (to a type parameter's variable): the pointee's
    // shape picks the pointer type; a nil slice or map is decoded as an any.
    if (t.charCodeAt(0) === 42) {
      var pt = t.slice(1), pe = v.value;
      if (pe === null || pe === undefined) return pt === "interface {}";
      if (typeof pe === "number") return pt === "float64";
      if (typeof pe === "string") return pt === "string";
      if (typeof pe === "boolean") return pt === "bool";
      if (typeof pe === "bigint") return pt === "int64";
      if (ArrayBuffer.isView(pe)) return pt.startsWith("[]");
      if (typeof pe === "object" && !Array.isArray(pe)) return pt === "interface {}";
    }
    return true;
  }
  if (k === "map") return typeof v === "object" && (v[__mmp] === true || Object.getPrototypeOf(v) === Object.prototype);
  if (k === "array") return Array.isArray(v) && v.length === n;
  if (c) return v instanceof c;
  if (!Array.isArray(v)) return false;
  // An untagged array (a value of a type parameter's type): its first element
  // must at least have the shape of the tag's element type.
  if (k === "slice" && v.length > 0 && t.startsWith("[]")) {
    var x = t.slice(2), e = v[0];
    if (x === "bool") return typeof e === "boolean";
    if (x === "string") return typeof e === "string";
    if (x === "int64" || x === "uint64") return typeof e === "bigint";
    if (/^(u?int(8|16|32)?|uintptr|float(32|64))$/.test(x)) return typeof e === "number";
  }
  return true;
};
var __dtn = __dtn || function(v) {
  if (v === null || v === undefined) return "nil";
  switch (typeof v) {
    case "string": return "string";
    case "boolean": return "bool";
    case "number": return Number.isInteger(v) ? "int" : "float64";
    case "bigint": return "int64";
  }
${
	host
		? `  // A tagged \`.d.ts\` object is named without reading it.
  const ht = __gfHostT.get(v);
  if (ht) return ht;
`
		: ""
}  const tt = v.__t ?? v[__mtg];
  if (tt !== undefined) return tt;
  if (Array.isArray(v)) return "[]interface {}";
  const c = v.constructor;
  if (c && c !== Object && typeof c.name === "string" && c.name !== "") {
    const ptr = c.name.endsWith("$Ptr");
    const n = ptr ? c.name.slice(0, -4) : c.name;
    const i = n.indexOf("$$");
    const q = i < 0 ? "main." + n : n.slice(i + 2) + "." + n.slice(0, i);
    return (ptr || v.__v !== true && typeof v.__gfUnbox !== "function" ? "*" : "") + q;
  }
  return typeof v === "function" ? "func()" : "map[string]interface {}";
};
var __tafail = __tafail || function(src, v, target, methods) {
  if (methods) {
    if (v === null || v === undefined) return new Error("interface conversion: interface is nil, not " + target);
    const m = methods.find((n) => typeof v[n] !== "function" || (v.__v === true && (v.constructor?.__pm ?? v.__pmo)?.includes(n)))
      ?? methods.find((n) => v.constructor?.__sm?.includes(n))
      ?? methods[0];
    return new Error("interface conversion: " + __dtn(v) + " is not " + target + ": missing method " + m);
  }
  return new Error("interface conversion: " + src + " is " + __dtn(v) + ", not " + target);
};`;
export const HELPER_IFACE_BOX = ifaceBox(false);
// A pointer to a generic struct boxed into an interface: a nil one is the typed
// nil of its instantiation, the last entry of \`tz\`.
export const HELPER_IFNZ = `var __ifnz = __ifnz || function(x, C, tz) {
  if (x !== null) return x;
  const id = tz?.[tz.length - 1];
  if (typeof id !== "string") return __ifn(x, C);
  if (!Object.hasOwn(C, "__nilById")) Object.defineProperty(C, "__nilById", { value: new Map() });
  let s = C.__nilById.get(id);
  if (s === undefined) C.__nilById.set(id, s = Object.create(__ifn(x, C), { [Symbol.for("gofront.typeArgs")]: { value: tz } }));
  return s;
};`;
// Marks pointer fields inside an array of anonymous structs boxed into \`any\`
// so \`__ifsc\` keeps those pointers shared instead of cloning them.
export const HELPER_IFAP = `var __ifap = __ifap || function(x, d) {
  const mp = (v, p) => {
    if (v == null || typeof v !== "object") return;
    if (Array.isArray(p)) { if (Array.isArray(v)) for (const e of v) mp(e, p[0]); return; }
    for (const k in p) if (p[k] === 1) __ifp(v[k]); else if (p[k]) mp(v[k], p[k]);
  };
  mp(x, d);
  return x;
};`;

// \`x.(*T)\` for a type parameter T.
export const HELPER_ISPTR = `var __isptr = __isptr || function(v, f, t) {
  if (v === null || v === undefined) return false;
  // The instantiation of a generic type: the last of its \`__tz\` entries.
  var id = (o) => { var tz = o?.[Symbol.for("gofront.typeArgs")]; var i = tz?.[tz.length - 1]; return typeof i === "string" ? i : undefined; };
  var sameArgs = (a, b) => id(a) === undefined || id(b) === undefined || id(a) === id(b);
  // A struct is its own pointer: the instantiated type's zero value says
  // whether it is one, and a value box is not a pointer.
  var z = typeof f === "function" ? f() : undefined;
  if (z !== null && typeof z === "object" && !Array.isArray(z) && !ArrayBuffer.isView(z) && Object.getPrototypeOf(z) !== null && Object.getPrototypeOf(Object.getPrototypeOf(z)) !== null)
    return typeof v === "object" && v instanceof z.constructor && v.__v !== true && sameArgs(v, z);
  // A pointer to a defined type that has a box class is an instance of its pointer class.
  var pz = typeof f?.pb === "function" ? f.pb({ value: z }) : null;
  if (pz !== null && typeof pz === "object" && pz.constructor !== Object && !Array.isArray(pz))
    return typeof v === "object" && v instanceof pz.constructor && sameArgs(v, pz);
  return __isty(v, t, "ptr", null, 0);
}`;

export const HELPER_IFACE_BOX_HOST = `var __gfHostT = globalThis.__gfHostT ??= new WeakMap();
${ifaceBox(true)}`;

// Nil-interface method call guard (strict mode only): matches Go's panic
// message instead of a JS TypeError.
// 64-bit shifts: count is converted to BigInt; negative count panics;
// wraps with BigInt.asIntN / BigInt.asUintN.
export const HELPER_SHIFT = `var __shc = __shc || function(n) {
  if (n < 0) throw new Error("runtime error: negative shift amount");
  return n;
};
var __shl64 = __shl64 || function(x, n, u) {
  var b = BigInt(n);
  if (b < 0n) throw new Error("runtime error: negative shift amount");
  if (typeof x === "bigint") {
    if (b >= 64n) return 0n;
    var bx = u ? BigInt.asUintN(64, x) : BigInt.asIntN(64, x);
    var r = bx << b;
    return u ? BigInt.asUintN(64, r) : BigInt.asIntN(64, r);
  }
  if (b >= 64n) return 0;
  var nb = Number(b);
  var r = x * 2 ** nb;
  if (Number.isSafeInteger(r)) return r;
  var bxx = BigInt(Math.trunc(x)) << b;
  return Number(u ? BigInt.asUintN(64, bxx) : BigInt.asIntN(64, bxx));
};
var __shr64 = __shr64 || function(x, n, u) {
  var b = BigInt(n);
  if (b < 0n) throw new Error("runtime error: negative shift amount");
  if (typeof x === "bigint") {
    var bx = u ? BigInt.asUintN(64, x) : BigInt.asIntN(64, x);
    if (b >= 64n) return u || bx >= 0n ? 0n : -1n;
    var r = bx >> b;
    return u ? BigInt.asUintN(64, r) : BigInt.asIntN(64, r);
  }
  if (b >= 64n) return u || x >= 0 ? 0 : -1;
  return Math.floor(x / 2 ** Number(b));
};`;

export const HELPER_BIT64 = `var __bit64 = __bit64 || function(op, a, b, u) {
  if ((a | 0) === a && (b | 0) === b && (!u || (a >= 0 && b >= 0))) {
    switch (op) {
      case "&": return a & b;
      case "|": return a | b;
      case "^": return a ^ b;
      default: return a & ~b;
    }
  }
  var ba = BigInt(Math.trunc(a)), bb = BigInt(Math.trunc(b)), r;
  switch (op) {
    case "&": r = ba & bb; break;
    case "|": r = ba | bb; break;
    case "^": r = ba ^ bb; break;
    default: r = ba & ~bb;
  }
  return Number(u ? BigInt.asUintN(64, r) : BigInt.asIntN(64, r));
};`;

export const HELPER_TO64 = `var __to_i64 = __to_i64 || function(v) {
  if (typeof v === "bigint") return BigInt.asIntN(64, v);
  return Number.isFinite(v) ? BigInt.asIntN(64, BigInt(Math.trunc(v))) : -9223372036854775808n;
};
var __to_u64 = __to_u64 || function(v) {
  if (typeof v === "bigint") return BigInt.asUintN(64, v);
  return Number.isFinite(v) ? BigInt.asUintN(64, BigInt(Math.trunc(v))) : 9223372036854775808n;
};`;

export const HELPER_NIL_CALL = `var __nilcall = __nilcall || function(x) {
  if (x == null) throw new Error("runtime error: invalid memory address or nil pointer dereference");
  return x;
};`;

// Strict-mode index checks (`both` packages): Go's out-of-range panic for
// slices, arrays and strings.  `__at` reads an element; `__ix` returns the
// checked index for writes, compound assignments and string reads.  A nil
// slice (`null`) has length 0.
export const HELPER_BOUNDS = `var __ixerr = __ixerr || function(i, n) {
  throw new Error(i < 0 ? "runtime error: index out of range [" + i + "]" : "runtime error: index out of range [" + i + "] with length " + n);
};
var __at = __at || function(a, i) {
  if (a != null && i >= 0 && i < a.length) return a[i];
  return __ixerr(i, a == null ? 0 : a.length);
};
var __ix = __ix || function(a, i) {
  if (a != null && i >= 0 && i < a.length) return i;
  return __ixerr(i, a == null ? 0 : a.length);
};
var __lv;`;

// Go's "slice bounds out of range" panic text for `__slice` and `__sslice`
// (`arr`: the operand has a length, not a capacity).  The first failing
// bound picks the message: max, then hi, then lo.
export const HELPER_SLICEFAIL = `var __slicefail = __slicefail || function(lo, hi, mx, c, arr) {
  const t = mx !== undefined, m = t ? mx : hi;
  let s;
  if (!(m >= 0 && m <= c)) s = (t ? "[::" : "[:") + m + (m < 0 ? "]" : "] with " + (arr ? "length " : "capacity ") + c);
  else if (t && !(hi >= 0 && hi <= mx)) s = "[:" + hi + ":" + (hi < 0 ? "" : mx) + "]";
  else s = "[" + lo + ":" + (lo < 0 ? "" : hi) + (t ? ":" : "") + "]";
  throw new Error("runtime error: slice bounds out of range " + s);
};`;

// `[n]T(s)`: the first `n` elements of slice `s` as a new array (a nil slice
// converts to `[0]T`); panics when `s` is shorter, as Go does.
export const HELPER_S2A = `var __s2a = __s2a || function(s, n) {
  const len = s?.length ?? 0;
  if (len < n) throw new Error("runtime error: cannot convert slice with length " + len + " to array or pointer to array with length " + n);
  return s ? s.slice(0, n) : [];
};`;

// `(*[n]T)(s)`: a pointer to the first `n` elements of slice `s`, sharing its
// storage with capacity `n` (a nil slice converts to a nil pointer when `n` is
// 0); panics when `s` is shorter, as Go does.
export const HELPER_S2AP = `var __s2apc = __s2apc || new WeakMap();
var __s2ap = __s2ap || function(s, n) {
  const len = s?.length ?? 0;
  if (len < n) throw new Error("runtime error: cannot convert slice with length " + len + " to array or pointer to array with length " + n);
  if (s == null) return null;
  // One pointer per backing array, offset and length: converting a slice twice
  // yields pointers that compare equal and key a map alike.
  const v = s[__sv];
  const e = v === undefined && !ArrayBuffer.isView(s) ? s[__rcap] : undefined;
  const root = v !== undefined ? v.b : e !== undefined ? e.b : ArrayBuffer.isView(s) ? s.buffer : s;
  const off = v !== undefined ? v.o : e !== undefined ? e.o : ArrayBuffer.isView(s) ? s.byteOffset : 0;
  let byOff = __s2apc.get(root);
  if (byOff === undefined) __s2apc.set(root, byOff = new Map());
  const key = off + ":" + n;
  let p = byOff.get(key);
  if (p === undefined) byOff.set(key, p = { value: __slice(s, 0, n, n) });
  return p;
};`;

// `P(s)` with `s` a slice and P a type parameter: an array type argument
// copies the first `f.al` elements (each through `c` when given), a pointer
// to an array shares them (`__s2ap`). Any other type argument, or a source
// type argument `sf` that is a pointer, converts through `__tconv`.
export const HELPER_TS2A = `var __ts2a = __ts2a || function(f, v, c, sf) {
  if (f?.al == null || sf?.k === "ptr") return __tconv(f, v);
  if (f.k === "ptr") return __s2ap(v, f.al);
  const a = __s2a(v, f.al);
  return c ? a.map(c) : a;
};`;

// Checked string slice of a `both` package (`s[lo:hi]`, `hi` undefined for
// `s[lo:]`): Go's bounds text instead of JavaScript's silent clamping.
export const HELPER_SSLICE = `var __sslice = __sslice || function(s, lo, hi = s.length) {
  if (!(lo >= 0 && lo <= hi && hi <= s.length)) __slicefail(lo, hi, undefined, s.length, true);
  return s.slice(lo, hi);
};`;

// Generic zero values (generics are erased in JS): a generic function takes
// one zero-value factory per type parameter as leading arguments, and an
// instance of a generic struct keeps its factories under the `__tz` symbol
// (a symbol, so field iteration, equality and JSON never see it).  Shared
// factories for the common zero values avoid a closure per call.
export const HELPER_GENERICS = `var __tz = __tz || Symbol.for("gofront.typeArgs");
var __zn = __zn || (() => null);
var __zp = __zp || Object.assign(() => null, { k: "ptr" });
var __zi = __zi || Object.assign(() => null, { k: "iface" });
var __z0 = __z0 || (() => 0);
var __zs = __zs || (() => "");
var __zf = __zf || (() => false);
var __z64 = __z64 || Object.assign(() => 0n, { k: "int64" });
var __zu64 = __zu64 || Object.assign(() => 0n, { k: "uint64" });
var __zt = __zt || Object.fromEntries([Int8Array, Int16Array, Int32Array, Uint8Array, Uint16Array, Uint32Array, Float32Array].map((c) => [c.name, Object.assign(() => 0, { tc: c })]));
var __zc = __zc || Object.assign(() => Object.freeze({ re: 0, im: 0 }), { k: "complex128" });
// \`make([]E, k)\` for type parameter E with zero factory f: a typed array
// when E's slices are one, else k fresh zero values.
var __mkt = __mkt || function(f, k) {
  return f.tc ? new f.tc(k) : Array.from({ length: k }, () => f());
};
// \`[]E{…}\` for type parameter E with zero factory f: the elements \`a\` in
// a typed array when E's slices are one.
var __tlit = __tlit || function(f, a) {
  return f.tc ? new f.tc(a) : a;
};
var __tbox = __tbox || function(f, x) {
  if (f && f.b) return f.b(x);
  if (x === null && f && f.fb) {
    const r = f.fb(x);
    if (r != null && r.__nilp === true && r.__p === true) return r;
  }
  return x;
};
var __ti = __ti || function(f, k, id, is, u, b, fb, nm, ez, al, pb) {
  const g = () => f();
  g.tc = f.tc; g.k = k; g.id = id; g.is = is; g.u = u; g.b = b; g.fb = fb; g.nm = nm; g.ez = ez; g.al = al; g.pb = pb;
  return g;
};
var __clear = __clear || function(v, ez) {
  if (v == null) return;
  if (v instanceof Map) { v.clear(); return; }
  if (Array.isArray(v) || ArrayBuffer.isView(v)) {
    for (let i = 0; i < v.length; i++) v[i] = ez ? ez() : 0;
    return;
  }
  for (const k in v) delete v[k];
  // A Go map carries its size under a symbol: reset it so len stays exact.
  // The counter is only written when it holds a size (the frozen strict nil
  // map's is read-only and already zero; a JS-created map has none).
  const sz = Symbol.for("${MAP_SIZE_SYMBOL}");
  if (v[sz]) v[sz] = 0;
};
var __tar = __tar || function(f, op, a, b) {
  const k = f?.k;
  const dz = () => { throw new Error("runtime error: integer divide by zero"); };
  const ns = () => { throw new Error("runtime error: negative shift amount"); };
  if (typeof a === "bigint") {
    const sh = op === "<<" || op === ">>";
    if (sh) { b = Number(b); if (b < 0) ns(); }
    else if (typeof b !== "bigint") b = BigInt(b);
    const w = k === "uint64" ? (v) => BigInt.asUintN(64, v) : (v) => BigInt.asIntN(64, v);
    switch (op) {
      case "+": return w(a + b);
      case "-": return w(a - b);
      case "*": return w(a * b);
      case "/": return b === 0n ? dz() : w(a / b);
      case "%": return b === 0n ? dz() : w(a % b);
      case "&": return w(a & b);
      case "|": return w(a | b);
      case "^": return w(a ^ b);
      case "&^": return w(a & ~b);
      case "<<": return b >= 64 ? 0n : w(a << BigInt(b));
      default: return b >= 64 ? (k === "uint64" || a >= 0n ? 0n : -1n) : w(a >> BigInt(b));
    }
  }
  let bits = 0, signed = true;
  switch (k) {
    case "int8": bits = 8; break;
    case "int16": bits = 16; break;
    case "int32": case "rune": bits = 32; break;
    case "uint8": case "byte": bits = 8; signed = false; break;
    case "uint16": bits = 16; signed = false; break;
    case "uint32": bits = 32; signed = false; break;
    case "uint": case "uintptr": signed = false; break;
  }
  const w = bits === 0 ? (v) => v
    : bits === 32 ? (signed ? (v) => v | 0 : (v) => v >>> 0)
    : signed ? (v) => (v << (32 - bits)) >> (32 - bits)
    : (v) => v & ((1 << bits) - 1);
  const int = bits !== 0 || k === "int" || k === "uint" || k === "uintptr";
  switch (op) {
    case "+": return k === "float32" ? Math.fround(a + b) : w(a + b);
    case "-": return k === "float32" ? Math.fround(a - b) : w(a - b);
    case "*": return k === "float32" ? Math.fround(a * b) : bits === 0 ? a * b : w(Math.imul(a, b));
    case "/": return int ? (b === 0 ? dz() : w(Math.trunc(a / b))) : k === "float32" ? Math.fround(a / b) : a / b;
    case "%": return int && b === 0 ? dz() : w(a % b);
    case "&": return bits === 0 ? __bit64(op, a, b, !signed) : w(a & b);
    case "|": return bits === 0 ? __bit64(op, a, b, !signed) : w(a | b);
    case "^": return bits === 0 ? __bit64(op, a, b, !signed) : w(a ^ b);
    case "&^": return bits === 0 ? __bit64(op, a, b, !signed) : w(a & ~b);
  }
  b = Number(b);
  if (b < 0) ns();
  if (bits === 0) return op === "<<" ? __shl64(a, b, !signed) : __shr64(a, b, !signed);
  if (b >= bits) return op === ">>" && signed && a < 0 ? -1 : 0;
  return op === "<<" ? w(a << b) : signed ? a >> b : a >>> b;
};
var __tid = __tid || function(...ids) {
  return ids.every((i) => i !== undefined) ? ids.join(",") : undefined;
};
var __tstr = __tstr || function(v) {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return __rstr(v);
  if (typeof v === "bigint") return __rstr(Number(v));
  if (v instanceof Uint8Array) return __u8dec(v);
  if (Array.isArray(v) || ArrayBuffer.isView(v)) return Array.from(v, (c) => __rstr(c)).join("");
  return String(v);
};
var __tconv = __tconv || function(f, v) {
  switch (f?.k) {
    case "int64": return typeof v === "bigint" ? BigInt.asIntN(64, v) : (typeof v === "number" ? BigInt.asIntN(64, BigInt(Math.trunc(v))) : v);
    case "uint64": return typeof v === "bigint" ? BigInt.asUintN(64, v) : (typeof v === "number" ? BigInt.asUintN(64, BigInt(Math.trunc(v))) : v);
    case "int": case "uint": case "uintptr": return Math.trunc(Number(typeof v === "bigint" ? Number(v) : v));
    case "int8": return (Number(typeof v === "bigint" ? Number(v) : v) << 24) >> 24;
    case "int16": return (Number(typeof v === "bigint" ? Number(v) : v) << 16) >> 16;
    case "int32": case "rune": return Number(typeof v === "bigint" ? Number(v) : v) | 0;
    case "uint8": case "byte": return Number(typeof v === "bigint" ? Number(v) : v) & 0xFF;
    case "uint16": return Number(typeof v === "bigint" ? Number(v) : v) & 0xFFFF;
    case "uint32": return Number(typeof v === "bigint" ? Number(v) : v) >>> 0;
    case "float32": return Math.fround(Number(typeof v === "bigint" ? Number(v) : v));
    case "float64": return Number(typeof v === "bigint" ? Number(v) : v);
    case "complex128": return v && typeof v === "object" ? { re: v.re, im: v.im } : { re: Number(v), im: 0 };
    case "complex64": return v && typeof v === "object" ? { re: Math.fround(v.re), im: Math.fround(v.im) } : { re: Math.fround(Number(v)), im: 0 };
    case "string": return __tstr(v);
    case "[]byte": return v == null ? null : typeof v === "string" ? __u8enc(v) : v;
    case "[]rune": return v == null ? null : typeof v === "string" ? Int32Array.from(v, (c) => c.codePointAt(0)) : v;
    default: return typeof v === "number" && f && (f() === 0n || typeof f() === "bigint") ? BigInt(v) : v;
  }
};`;

// Go maps are null-prototype objects: their only string-keyed own properties
// are the Go keys.  A non-enumerable symbol holds the size counter, and the
// internal tags (the nil-map markers, the map marker, a map's type tag) are
// symbols too, so no Go key can collide with them and enumeration sees only
// the keys.  `range` walks a snapshot of the keys (`__mkeys`, `__mrange`),
// skipping a key deleted before its entry is reached and reading each value
// when its entry is reached, as Go does.
export const HELPER_MAPRT = `var __msz = __msz || Symbol.for("${MAP_SIZE_SYMBOL}");
var __mnt = __mnt || Symbol.for("gofront.nilMapOpen");
var __mfz = __mfz || Symbol.for("gofront.nilMapFrozen");
var __mmp = __mmp || Symbol.for("gofront.isMap");
var __mtg = __mtg || Symbol.for("gofront.typeTag");
var __mnew = __mnew || function() {
  const m = Object.create(null);
  Object.defineProperty(m, __msz, { value: 0, writable: true });
  return m;
};
var __mlit = __mlit || function(pairs) {
  const m = __mnew();
  let n = 0;
  for (let i = 0; i < pairs.length; i += 2) {
    const k = pairs[i];
    if (!Object.hasOwn(m, k)) n++;
    m[k] = pairs[i + 1];
  }
  m[__msz] = n;
  return m;
};
var __mlen = __mlen || function(m) {
  return m == null ? 0 : m[__msz] ?? Object.keys(m).length;
};
var __mhas = __mhas || function(m, k) {
  return m != null && Object.hasOwn(m, k);
};
var __mset = __mset || function(m, k, v) {
  if (m == null || m[__mfz] === true) throw new Error("assignment to entry in nil map");
  const had = Object.hasOwn(m, k);
  m[k] = v;
  if (!had && m[__msz] !== undefined) m[__msz] += 1;
  return m;
};
var __mdel = __mdel || function(m, k) {
  if (m == null) return;
  const had = Object.hasOwn(m, k);
  delete m[k];
  if (had && m[__msz] !== undefined) m[__msz] -= 1;
};
var __mkeys = __mkeys || function*(m) {
  if (m == null) return;
  for (const k of Object.keys(m)) {
    if (!Object.hasOwn(m, k)) continue;
    yield k;
  }
};
var __mrange = __mrange || function*(m) {
  if (m == null) return;
  for (const k of Object.keys(m)) {
    if (!Object.hasOwn(m, k)) continue;
    yield [k, m[k]];
  }
};`;

// Strict-mode nil maps: the zero value of a map type is one frozen empty
// object, so reads, `len` and `range` behave as on an empty map, and every
// write goes through `__mw`, which panics with Go's message.
export const HELPER_NIL_MAP = `var __nilmap = __nilmap || Object.freeze(Object.defineProperties(Object.create(null), { [__msz]: { value: 0 }, [__mmp]: { value: true }, [__mfz]: { value: true } }));
var __mw = __mw || function(m) {
  if (m == null || m[__mfz] === true) throw new Error("assignment to entry in nil map");
  return m;
};
var __isnm = __isnm || function(m) {
  return m == null || m[__mfz] === true || (m[__mnt] === true && Object.keys(m).length === 0);
};`;

// js-package nil maps: the zero value is a fresh null-prototype map carrying
// the counter and a hidden tag; `m == nil` holds while it stays empty
// (writes are allowed, as in plain JS).
export const HELPER_NM = `var __nm = __nm || function() {
  const m = __mnew();
  Object.defineProperty(m, __mnt, { value: true });
  return m;
};
var __isnm = __isnm || function(m) {
  return m == null || m[__mfz] === true || (m[__mnt] === true && Object.keys(m).length === 0);
};`;

// Type keys of the types Go cannot compare or hash, with their Go names: a
// defined slice, map, func or array type registers at its declaration (a
// generic one its base name), an unnamed array or struct type where the
// compiler spells its key. \`.<name>\`: the Go name of a type of another
// package whose key does not show its package (see \`__ugo\`).
export const HELPER_UHN = `var __uht = __uht || new Map();`;

// Comparability of interface values, one check shared by \`==\` and map keys.
// \`__uhs\` names the type with key \`t\` when Go cannot compare it (a key
// registered in \`__uht\`, or a generic base's instance: \`GF[int]\`); \`__uhx\`
// the dynamic type of interface value \`a\` (a struct class or a box of a
// defined type carries \`__uh\`: its name, or for a generic type whose type
// arguments decide, the name and the indexes of those arguments). A function
// no Go code tagged compares by identity. A cross-origin window throws on any
// property read.
export const HELPER_UHX = `// The instantiation id of a generic instance (the last of its type arguments).
var __ifid = __ifid || function(o) {
  return o[Symbol.for("gofront.typeArgs")]?.at(-1);
};
// The type arguments of instance id \`s\` (\`p\` ";": the fields of a struct
// key), split where \`p\` is outside brackets and quotes.
var __uha = __uha || function(s, p = ",") {
  const r = [];
  let d = 0, j = 0;
  (s + p).replace(/"(\\\\.|[^"])*"|./g, (c, _, i) => {
    if ("[({".includes(c)) d++;
    else if ("])}".includes(c)) d--;
    else if (!d && c === p) r.push(s.slice(j, i).trim()), j = i + 1;
  });
  return r;
};
// Go's spelling of type key \`k\` (\`[]T\` is \`[]main.T\`), worked out only for
// a panic: a type name gets its package, a struct its spaces, a generic
// type's arguments lose theirs; an embedded field is its type alone.
var __ugo = __ugo || function(k) {
  const s = [];
  return k.replace(/(struct\\{\\}?)|([{[(])|([}\\])])|(, )|( embedded(?=[;}])|(?<=[{;] ?)[\\w$]+ (?=[^;{}]* embedded[;}]))|("(\\\\.|[^"])*"|(?<=[{;] ?)[\\w$]+|(bool|string|error|u?int(\\d+|ptr)?|float\\d+|complex\\d+|map|func|interface)(?![\\w$.])|[A-Za-z_][\\w$]*\\.[\\w$.]*)|[A-Za-z_][\\w$]*/g,
    (m, st, op, cl, cm, drop, keep) => st ? (m[7] ? "struct {}" : (s.push(" }"), "struct { "))
      : op ? (s.push({ "{": "}", "[": "]", "(": ")" }[m]), m) : cl ? s.pop() : cm ? (s.at(-1) === "]" ? "," : m)
      : drop ? "" : keep ? m
      : __uht.get("." + m) ?? __uht.get(m) ?? ("main." + m).replace(/__L\\d+/, "").replace(/^main\\.(.+?)\\$\\$(.*\\$)?(.+?)(__\\d+)?$/, "$3.$1"));
};
var __uhs = __uhs || function(t) {
  if (typeof t === "string" && (__uht.has(t) || __uht.has(t.split("[")[0]) || /^(\\[\\]|map\\[|func\\()/.test(t) ||
      (/^\\[\\d/.test(t) ? __uhs(t.replace(/^\\[\\d+\\]/, "")) :
      // A struct key generic code spelled: \`struct{X T "tag"; ...}\`.
      /^struct\\{.*\\}$/.test(t) && __uha(t.slice(7, -1), ";").some((f) => __uhs(f.slice(f.search(" ") + 1).replace(/( ".*")?( embedded)?$/, ""))))))
    return __ugo(t);
};
var __uhx = __uhx || function(a) {
  try {
    if (Object(a) !== a) return;
    // A map carries its type tag as a symbol; every other value the \`__t\`.
    const t = a.__t ?? a[__mtg];
    if (t !== undefined) return __uhs(t);
    const u = (a.__v || a.__gfUnbox) && a.constructor?.__uh, id = __ifid(a),
      n = typeof u === "string" ? u : u && typeof id === "string" && u.some((x, j) => j && __uhs(__uha(id)[x])) && u[0];
    if (n) return typeof id === "string" ? n + __ugo("[" + id + "]") : n;
  } catch {}
};
// Whether interface values \`a\` (an object or function) and \`b\` have one dynamic type.
var __ifsame = __ifsame || function(a, b) {
  try {
    const ta = a.__t ?? a[__mtg], tb = b.__t ?? b[__mtg];
    return Object(b) === b && (ta !== undefined || tb !== undefined ? ta === tb
      : a.constructor === b.constructor && !a.__v === !b.__v && __ifid(a) === __ifid(b));
  } catch { return false; }
};
// Two values of one uncomparable dynamic type cannot be compared, not even a
// value with itself.
var __uhc = __uhc || function(a, b) {
  const x = __uhx(a);
  if (x !== undefined && __ifsame(a, b))
    throw Object.assign(new Error("runtime error: comparing uncomparable type " + x), { __cmp: true });
};
// A copy of \`a\` to compare it with itself, when its identity must not decide:
// an array, a complex value, a value box of a defined type with methods (a
// pointer box holds \`_p\`), or a struct value an interface holds (marked
// \`__v\`) or one inside such a value (\`d\`). Its struct and array values get
// their own objects (a NaN in them is unequal to itself); pointers, interface
// values and anything else (a cross-origin window too) stay \`a\` itself.
var __ifsc = __ifsc || function(a, d) {
  try {
    if (Object(a) !== a || a.__p || a.__t?.[0] === "*") return a;
    if (ArrayBuffer.isView(a)) return a.slice();
    if (Array.isArray(a)) {
      // Its elements are pointers (\`__pe\`, see \`__ity\`): they stay shared.
      const p = a.__pe || /^(\\[\\d+\\])+\\*/.test(a.__t);
      return d || typeof a.__t === "string" ? a.map((e) => __ifsc(e, !p)) : a.slice();
    }
    // A facade handle (the __ref it wraps) stays itself: its identity decides,
    // a clone would wrap a copied object and never compare equal to it.
    if (a.__clone && a.__ref === undefined && (d || a.__v || a.__gfUnbox)) return a.__clone();
    if (a.__gfUnbox ? a._p !== undefined : !(a.constructor === Object && (d || a.__v || typeof a.re === "number"))) return a;
    // An anonymous struct: its anonymous struct fields are values too.
    const c = { ...a };
    for (const f in c) c[f] = __ifsc(c[f], c[f]?.constructor === Object);
    return c;
  } catch { return a; }
};`;

// Map keys: a JS object key is a string, so a key that is not one becomes an
// injective encoding of its type and value (`__ke`), and the key is kept in a
// table so ranging and fmt can recover it. A descriptor `d` says where a
// value holds a pointer (1, keyed by identity) or an interface value (2, keyed
// with its dynamic type); any other value is encoded as it is. `__kdr` holds
// the descriptor of each struct class by name and of each unnamed array or
// struct type by its type tag; a key site passes its own.
export const HELPER_STRUCT_KEY = `var __kt = __kt || new Map();
var __kdr = __kdr || new Map();
// A cross-origin window throws on any property read: it keys by identity.
var __xo = __xo || function(o) { try { o?.__t; } catch { return 1; } };
// A copy of key value \`o\` to keep: pointers and interface values stay shared.
var __kcl = __kcl || function(o, d) {
  if (typeof o !== "object" || !o || d === 1 || d === 2 || __xo(o)) return o;
  if (typeof o.__clone === "function") return o.__clone();
  if (ArrayBuffer.isView(o)) return o.slice();
  if (Array.isArray(o)) return o.map((e) => __kcl(e, d?.[0]));
  const c = Object.create(Object.getPrototypeOf(o));
  for (const f of Object.keys(o)) c[f] = __kcl(o[f], d?.[f]);
  return c;
};
// Pointer keys compare by identity: a per-object id (a pointer to an element
// is its container plus index) stands for the pointer.
var __pids = __pids || new WeakMap();
var __pidn = __pidn || { n: 0 };
var __pid = __pid || function(o) {
  let id = __pids.get(o);
  if (id === undefined) __pids.set(o, id = ++__pidn.n);
  return id;
};
var __pe = __pe || function(p) {
  return p == null ? "nil" : "*" + (!__xo(p) && p.__target != null ? __pid(p.__target) + ":" + p.__index : __pid(p));
};
// Records the key value \`k\` (described by \`d\`; \`c\`: copied) of encoded key \`s\`.
var __kts = __kts || function(s, k, d, c) {
  if (!__kt.has(s)) __kt.set(s, [c ? __kcl(k, d) : k, d]);
  return s;
};
var __pk = __pk || function(p) {
  return p == null ? "\\u0001nil" : __kts("\\u0001" + __pe(p), p, 1);
};
// The encoding of value \`v\` described by \`d\`. A NaN is unequal to itself,
// so it gets an id of its own.
var __ke = __ke || function(v, d, o) {
  // A type parameter's type: the instance's type argument says what it is.
  if (typeof d === "number" && d > 9) {
    const f = o?.[Symbol.for("gofront.typeArgs")]?.[d - 10];
    d = f?.k === "iface" ? 2 : f?.k === "ptr" || f?.k === "obj" ? 1 : __kdr.get(f?.nm ?? f?.id);
  }
  if (d === 1) return __pe(v);
  if (d === 2) return __ki(v);
  if (v == null) return "nil";
  switch (typeof v) {
    case "number": return v !== v ? "NaN#" + ++__pidn.n : Object.is(v, -0) ? "0" : "" + v;
    case "string": return JSON.stringify(v);
    case "object": break;
    default: return "" + v;
  }
  if (__xo(v)) return __pe(v);
  if (Array.isArray(v) || ArrayBuffer.isView(v)) return "[" + Array.from(v, (e) => __ke(e, d?.[0], o)).join() + "]";
  d ??= __kdr.get(v.constructor.name);
  return "{" + Object.keys(v).map((f) => __ke(v[f], d?.[f], v)).join() + "}";
};
var __sk = __sk || function(o, d) {
  return __kts("\\u0001" + __ke(o, d), o, d, 1);
};
var __kd = __kd || function(s, copy) {
  if (typeof s !== "string" || s.charCodeAt(0) !== 1) return s;
  if (s.charCodeAt(1) === 1) return s.slice(2);
  const e = __kt.get(s);
  if (s === "\\u0001nil") return null;
  if (e) return copy ? __kcl(e[0], e[1]) : e[0];
  if (s.startsWith("\\u0001number:")) return Number(s.slice(8));
  if (s.startsWith("\\u0001boolean:")) return s.slice(9) === "true";
  if (s.startsWith("\\u0001bigint:")) return BigInt(s.slice(8));
  return s;
};
var __kdt = __kdt || function(f, s) {
  if (typeof s !== "string") return s;
  const z = f?.();
  switch (typeof z) {
    case "number": return Number(s);
    case "bigint": return BigInt(s);
    case "boolean": return s === "true";
    case "string": return s;
    default: return __kd(s, true);
  }
};`;

// Interface map keys: a key of a type Go cannot hash panics; another dynamic
// value is encoded with its type (see HELPER_STRUCT_KEY).
export const HELPER_IK = `var __uhe = __uhe || function(n) { throw new Error("runtime error: hash of unhashable type " + n); };
// The encoding of interface value \`v\`: its dynamic type, then its value. A
// pointer, a cross-origin window and any other host value is its identity.
var __ki = __ki || function(v) {
  if (v == null) return "nil";
  const t = typeof v;
  if (t === "string") return "string:" + JSON.stringify(v);
  if (t !== "object" && t !== "function") return t + ":" + __ke(v);
  if (__xo(v)) return __pe(v);
  const u = __uhx(v);
  if (u !== undefined) __uhe(u);
  // A facade handle's own names are the wasm ref and the members the boundary
  // attached, not value fields to encode, so it keys by identity.
  if (v.__ref !== undefined) return __pe(v);
  // A class's type: its name, then a generic instance's type arguments in
  // brackets (never part of a class name).
  const q = (n, e) => JSON.stringify(n) + ":" + e, c = v.constructor, i = __ifid(v),
    cn = typeof i === "string" ? c.name + "[" + i + "]" : c.name;
  if (v.__nilp === true) return "*nil" + JSON.stringify(v.__t ?? cn);
  if (typeof v.__gfUnbox === "function") return q(cn, v._p !== undefined ? __pe(v.__gfUnbox()) : __ki(v.__gfUnbox()));
  const a = Array.isArray(v) || ArrayBuffer.isView(v), o = c === Object;
  // A struct value is marked, an array is a value and a complex one a plain
  // {re, im}; any other object is a pointer or a host value.
  if (!(a || v.__v === true || o && typeof v.re === "number" && typeof v.im === "number" && v.__t?.[0] !== "*")) return __pe(v);
  const n = a || o ? v.__t ?? "" : cn;
  return q(n, __ke(v, a || o ? __kdr.get(n) : undefined));
};
var __ik = __ik || function(k, tag) {
  // A nil slice, map or func of a static type Go cannot hash panics too.
  if (tag?.[0] === "!") __uhe(tag.slice(1));
  if (k == null) return "\\u0001nil";
  const t = typeof k;
  if (tag && (t === "number" || t === "bigint")) return __kts("\\u0001" + tag + ":" + __ke(k), k, 2);
  if (t === "string") return k.charCodeAt(0) === 1 ? "\\u0001\\u0001" + k : k;
  const s = "\\u0001" + __ki(k);
  return t === "object" || t === "function" ? __kts(s, k, 2) : s;
};
// A key typed by a type parameter whose factory is \`f\`: an interface type
// argument keys by dynamic type, a pointer by identity and an array, struct
// or complex value by value; \`box\` (an \`any\`-keyed map) boxes a named basic
// value first, other keys are left as they are.
var __ikt = __ikt || function(f, k, box) {
  if (f?.k === "iface") return __ik(k);
  if (box) return __ik((f?.b ?? f?.fb)?.(k) ?? k);
  if (f?.k === "ptr" || f?.k === "obj") return __pk(k);
  return k !== null && typeof k === "object" ? __sk(k, __kdr.get(f?.nm ?? f?.id)) : k;
};`;

// Interface equality: named non-struct values are boxed in interfaces, so two
// boxes are equal when they share a type and hold the same value (as in Go).
// \`d\`: an operand is JS-dynamic, so two functions compare by identity as
// JavaScript compares them.
export const HELPER_IFEQ = `var __ifeq = __ifeq || function(a, b, d) {
  if (a === null || a === undefined || b === null || b === undefined) return a == null && b == null;
  if (typeof a !== "object" && typeof a !== "function") return a === b;
  if (d === true && typeof a === "function" && typeof b === "function") return a === b;
  // A cross-origin window throws on any property read: only identity equates it.
  try { return __ifeq1(a, b); } catch (e) { if (e?.__cmp === true) throw e; return a === b; }
};
var __ifeq1 = __ifeq1 || function(a, b) {
  __uhc(a, b);
  if (a.__nilp === true && b.__nilp === true && a.__t !== undefined) return a.__t === b.__t;
  // Pointers, functions and other reference values compare by identity.
  if (typeof a !== "object" || typeof b !== "object") return a === b;
  if (a.__target !== undefined && b.__target !== undefined && a.__v !== true && b.__v !== true && a.__t === b.__t) {
    return a.__target === b.__target && a.__index === b.__index;
  }
  if (a.constructor === b.constructor && typeof a.__gfUnbox === "function") {
    if (__ifid(a) !== __ifid(b)) return false;
    const ua = a.__gfUnbox(), ub = b.__gfUnbox();
    if (ua != null && ub != null && ua.__target !== undefined && ub.__target !== undefined)
      return ua.__target === ub.__target && ua.__index === ub.__index;
    // A pointer box (\`*T\` of a type with methods, or a defined pointer
    // type) compares by address.
    if (a._p !== undefined) return ua === ub;
    // A box compared with itself compares with a copy (see \`__ifsc\`).
    return __equal(a, b);
  }
  // Struct values boxed by __ifv compare field by field; two struct types
  // (anonymous ones too, told apart by their tags) are never equal.
  if (a.__v === true && b.__v === true) return __ifsame(a, b) && __equal(a, b);
  // Complex values are plain {re, im} objects: equal when both parts are. A
  // pointer to a {re, im} struct has their shape: compared with itself, it
  // is equal by identity (see \`__ifsc\`), a complex value never is with NaN.
  if (a.constructor === Object && b.constructor === Object &&
      a.__t === b.__t && a.__v !== true && b.__v !== true &&
      typeof a.re === "number" && typeof a.im === "number" && typeof b.re === "number" && typeof b.im === "number" &&
      Object.keys(a).length === 2 && Object.keys(b).length === 2) {
    return __equal(a, b);
  }
  // Array values of the same type compare element by element (slices and
  // defined slice types panic above).
  if (typeof a.__t === "string" && a.__t === b.__t &&
      (Array.isArray(a) || ArrayBuffer.isView(a)) && (Array.isArray(b) || ArrayBuffer.isView(b)) &&
      !a.__t.startsWith("[]")) {
    return __equal(a, b);
  }
  return a === b;
};`;

// \`v\`: a function copying a struct or array value compared with itself
// (pointers in it stay shared), so that a NaN in it is unequal to itself;
// another value is copied by \`__ifsc\` when its identity must not decide.
export const HELPER_EQUAL = `var __equal = __equal || function __equal(a, b, v) {
  if (Object(a) === a) {
    // An interface field holding an uncomparable value panics when compared.
    __uhc(a, b);
    if (a === b) b = v ? v(a) : __ifsc(a);
  }
  if (a === b) return true;
  if (a === null || b === null) return false;
  // A cross-origin window throws on any property read: only identity equates it.
  // A wasm object — the __ref a handle wraps, a func/error handle's ref, or a
  // value returned straight from wasm — carries no prototype and no own names,
  // so a field walk would call two distinct objects equal.  Only identity equates
  // them.  The prototype reads sit inside the same guard: a cross-origin object
  // throws there too, and identity is the only safe answer either way.
  try {
    if (Object.getPrototypeOf(a) === null && Object.getPrototypeOf(b) === null) return a === b;
    const t = a.__target, u = b.__target;
    if (t !== undefined && u !== undefined) return t === u && a.__index === b.__index;
  } catch { return false; }
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (ArrayBuffer.isView(a) && ArrayBuffer.isView(b)) {
    if (a.byteLength !== b.byteLength || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!__equal(a[i], b[i])) return false;
    return true;
  }
  if (typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) if (!__equal(a[k], b[k])) return false;
    return true;
  }
  return false;
};`;

export const HELPER_CMUL = `var __cmul = __cmul || function(a, b) {
  return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re };
};`;

export const HELPER_CDIV = `var __cdiv = __cdiv || function(a, b) {
  const d = b.re * b.re + b.im * b.im;
  return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d };
};`;

// The owner shared by every pointer to a package-level variable of another
// local package (`&a.X`), keyed by the variable's bundle-wide binding name, so
// two such pointers to one variable compare equal (see `__ptreq`).
export const HELPER_PKGVARS = `var __pkgvars = __pkgvars || {};`;

export const HELPER_PTREQ = `var __ptreq = __ptreq || function __ptreq(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.__target !== undefined && b.__target !== undefined) {
    return a.__target === b.__target && a.__index === b.__index;
  }
  return false;
};`;

// Panic/defer runtime.  `stack` holds the in-flight panic of every frame
// currently running its defers; `armed` is set right before a deferred
// function is invoked and consumed by that function's prologue, so recover()
// only takes effect when called directly by the deferred function (Go spec).
// panic(v): a string panics with that message; any other value is kept in
// the thrown error's pv field so recover() returns it unchanged (an error's
// message is its Error()).
export const HELPER_PANIC = `var __gopanic = __gopanic || { stack: [], armed: false };
var __runDefers = __runDefers || function(defers, frame) {
  for (let i = defers.length - 1; i >= 0; i--) {
    __gopanic.armed = true;
    try { defers[i](); }
    catch (e) {
      if (frame.pn !== null) __gopanic.stack.pop();
      frame.pn = { err: e, recovered: false };
      __gopanic.stack.push(frame.pn);
    } finally { __gopanic.armed = false; }
  }
  if (frame.pn !== null) {
    __gopanic.stack.pop();
    if (!frame.pn.recovered) throw frame.pn.err;
  }
};
var __gopanicv = __gopanicv || function(v) {
  if (typeof v === "string") {
    // The value rides in pv so recover() returns the string itself, never a
    // runtime error value, however the message reads.
    const se = new Error(v);
    se.pv = { v };
    throw se;
  }
  let msg;
  try { msg = typeof v?.Error === "function" ? v.Error() : String(v); } catch { msg = String(v); }
  const e = new Error(msg);
  e.pv = { v };
  throw e;
};
var __recover = __recover || function(ok) {
  if (!ok) return null;
  const s = __gopanic.stack;
  const top = s.length > 0 ? s[s.length - 1] : null;
  if (top === null || top.recovered) return null;
  top.recovered = true;
  const e = top.err;
  if (e && e.pv) return e.pv.v;
  // A JS TypeError from using null as a pointer is Go's nil dereference.
  if (e && e.name === "TypeError" && /of null|undefined or null/.test(e.message))
    return __error("runtime error: invalid memory address or nil pointer dereference");
  const msg = e?.message ?? String(e);
  // A Go runtime panic recovers as an error value (runtime.Error).
  if (/^(runtime error: |assignment to entry in nil map$|interface conversion: )/.test(msg)) return __error(msg);
  return msg;
};`;

// A runtime error value (\`fmt.Errorf\`, parse failures, io.EOF).  A wrapped
// cause is exposed through \`Unwrap() error\`; an array of causes (several %w
// verbs) through \`Unwrap() []error\`, tagged \`__multi\` so type assertions tell
// the two apart.
export const HELPER_ERROR = `var __error = __error || function(msg, cause) {
  const e = { Error() { return msg; }, toString() { return msg; }, _msg: msg, _cause: cause ?? null };
  if (Array.isArray(cause)) {
    e.Unwrap = function() { return cause; };
    e.Unwrap.__multi = true;
  } else if (cause !== undefined && cause !== null) {
    e.Unwrap = function() { return cause; };
  }
  return e;
};`;

export const HELPER_INJECT_STYLES = `var __injectStyles = __injectStyles || function(css) {
  if (typeof document === "undefined" || !document || !document.head || !css) return;
  let s = document.getElementById("gofront-styles");
  if (!s) {
    s = document.createElement("style");
    s.id = "gofront-styles";
    document.head.appendChild(s);
  }
  s.textContent += "\\n" + css;
};`;

// internal/jsonrt's encoder writes into `e.buf[0:e.n]`; these helpers append
// to it directly (see the jsonrt natives in natives.js).
export const HELPER_JSONRT = `var __jte = __jte || new TextEncoder();
var __jroom = __jroom || function(e, k) {
  var need = e.n + k;
  if (need > e.buf.length) {
    var nb = new Uint8Array(Math.max(need, e.buf.length * 2));
    nb.set(e.buf.subarray(0, e.n));
    e.buf = nb;
  }
};
var __jput = __jput || function(e, s) {
  var l = s.length, i = 0;
  __jroom(e, l);
  var buf = e.buf, n = e.n;
  for (; i < l; i++) {
    var c = s.charCodeAt(i);
    if (c > 127) break;
    buf[n + i] = c;
  }
  e.n = n + i;
  if (i < l) {
    var u = __jte.encode(s.slice(i));
    __jroom(e, u.length);
    e.buf.set(u, e.n);
    e.n += u.length;
  }
};
var __jint = __jint || function(e, v) { __jput(e, String(v)); };
var __jfloat = __jfloat || function(e, f, bits) {
  if (bits === 32) {
    var g = Math.fround(f);
    for (var p = 1; p <= 9; p++) {
      var t = g.toPrecision(p);
      if (Math.fround(+t) === g) { f = +t; break; }
    }
  }
  __jput(e, String(f));
};
var __jescRe = __jescRe || /[\\u0000-\\u001f"\\\\<>&\\u2028\\u2029\\ud800-\\udfff]/;
var __jescRe2 = __jescRe2 || /[\\u0000-\\u001f"\\\\\\u2028\\u2029\\ud800-\\udfff]/;
var __jesc = __jesc || function(s, html) {
  var out = "", start = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i), r = null;
    if (c < 0x20) {
      r = c === 8 ? "\\\\b" : c === 12 ? "\\\\f" : c === 10 ? "\\\\n" : c === 13 ? "\\\\r" : c === 9 ? "\\\\t" : "\\\\u00" + (c < 16 ? "0" : "") + c.toString(16);
    } else if (c === 34) r = '\\\\"';
    else if (c === 92) r = "\\\\\\\\";
    else if (html && (c === 60 || c === 62 || c === 38)) r = "\\\\u00" + c.toString(16);
    else if (c === 0x2028 || c === 0x2029) r = "\\\\u202" + (c & 15).toString(16);
    else if (c >= 0xd800 && c <= 0xdfff) {
      var d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (c < 0xdc00 && d >= 0xdc00 && d <= 0xdfff) { i++; continue; }
      r = "\\ufffd";
    }
    if (r !== null) { out += s.slice(start, i) + r; start = i + 1; }
  }
  return out + s.slice(start);
};
var __jtd = __jtd || new TextDecoder("utf-8", { ignoreBOM: true });
var __jrstr = __jrstr || function(d, unquote) {
  var data = d.data, p = d.pos + 1, start = p, n = data.length, esc = false;
  for (; p < n; p++) {
    var c = data[p];
    if (c === 34) break;
    if (c === 92) { esc = true; p++; }
  }
  d.pos = p + 1;
  if (esc) return unquote(data.subarray(start, p));
  if (p - start < 32) {
    var s = "";
    for (var i = start; i < p; i++) {
      var b = data[i];
      if (b > 127) return __jtd.decode(data.subarray(start, p));
      s += String.fromCharCode(b);
    }
    return s;
  }
  return __jtd.decode(data.subarray(start, p));
};
var __jrnum = __jrnum || function(d) {
  var data = d.data, p = d.pos, start = p, n = data.length, s = "";
  for (; p < n; p++) {
    var c = data[p];
    if (!((c >= 48 && c <= 57) || c === 45 || c === 43 || c === 46 || c === 101 || c === 69)) break;
    s += String.fromCharCode(c);
  }
  d.pos = p;
  return s;
};
var __jvalid = __jvalid || function(data) {
  if (data === null || data === undefined) return false;
  var n = data.length;
  if (n > 10000) {
    // encoding/json stops at a nesting depth of 10000.
    var depth = 0, inStr = false;
    for (var i = 0; i < n; i++) {
      var c = data[i];
      if (inStr) { if (c === 92) i++; else if (c === 34) inStr = false; }
      else if (c === 34) inStr = true;
      else if (c === 91 || c === 123) { if (++depth > 10000) return false; }
      else if (c === 93 || c === 125) depth--;
    }
  }
  try { JSON.parse(__jtd.decode(data)); return true; } catch (e) { return false; }
};
var __jquote = __jquote || function(e, s) {
  __jroom(e, 1);
  e.buf[e.n++] = 34;
  __jput(e, (e.EscapeHTML ? __jescRe : __jescRe2).test(s) ? __jesc(s, e.EscapeHTML) : s);
  __jroom(e, 1);
  e.buf[e.n++] = 34;
};`;

export const HELPER_SIMD = `var __simd_f32x4 = __simd_f32x4 || function(a, b, c, d) {
  return Object.freeze([Math.fround(Number(a ?? 0)), Math.fround(Number(b ?? 0)), Math.fround(Number(c ?? 0)), Math.fround(Number(d ?? 0))]);
};
var __simd_splat = __simd_splat || function(v) {
  var s = Math.fround(Number(v ?? 0));
  return Object.freeze([s, s, s, s]);
};
var __simd_add = __simd_add || function(a, b) {
  return Object.freeze([Math.fround(a[0] + b[0]), Math.fround(a[1] + b[1]), Math.fround(a[2] + b[2]), Math.fround(a[3] + b[3])]);
};
var __simd_sub = __simd_sub || function(a, b) {
  return Object.freeze([Math.fround(a[0] - b[0]), Math.fround(a[1] - b[1]), Math.fround(a[2] - b[2]), Math.fround(a[3] - b[3])]);
};
var __simd_mul = __simd_mul || function(a, b) {
  return Object.freeze([Math.fround(a[0] * b[0]), Math.fround(a[1] * b[1]), Math.fround(a[2] * b[2]), Math.fround(a[3] * b[3])]);
};
var __simd_div = __simd_div || function(a, b) {
  return Object.freeze([Math.fround(a[0] / b[0]), Math.fround(a[1] / b[1]), Math.fround(a[2] / b[2]), Math.fround(a[3] / b[3])]);
};
var __simd_min = __simd_min || function(a, b) {
  return Object.freeze([Math.fround(Math.min(a[0], b[0])), Math.fround(Math.min(a[1], b[1])), Math.fround(Math.min(a[2], b[2])), Math.fround(Math.min(a[3], b[3]))]);
};
var __simd_max = __simd_max || function(a, b) {
  return Object.freeze([Math.fround(Math.max(a[0], b[0])), Math.fround(Math.max(a[1], b[1])), Math.fround(Math.max(a[2], b[2])), Math.fround(Math.max(a[3], b[3]))]);
};
var __simd_dot3 = __simd_dot3 || function(a, b) {
  return Math.fround(Math.fround(Math.fround(a[0] * b[0]) + Math.fround(a[1] * b[1])) + Math.fround(a[2] * b[2]));
};
var __simd_dot4 = __simd_dot4 || function(a, b) {
  return Math.fround(Math.fround(Math.fround(Math.fround(a[0] * b[0]) + Math.fround(a[1] * b[1])) + Math.fround(a[2] * b[2])) + Math.fround(a[3] * b[3]));
};
var __simd_with_lane = __simd_with_lane || function(a, i, v) {
  var r = [a[0], a[1], a[2], a[3]];
  r[i] = Math.fround(v);
  return Object.freeze(r);
};
var __simd_map = __simd_map || function(a, f) {
  return Object.freeze([Math.fround(f(a[0])), Math.fround(f(a[1])), Math.fround(f(a[2])), Math.fround(f(a[3]))]);
};
var __simd_neg = __simd_neg || function(a) { return __simd_map(a, function(x) { return -x; }); };
var __simd_abs = __simd_abs || function(a) { return __simd_map(a, Math.abs); };
var __simd_sqrt = __simd_sqrt || function(a) { return __simd_map(a, Math.sqrt); };
var __simd_floor = __simd_floor || function(a) { return __simd_map(a, Math.floor); };
var __simd_ceil = __simd_ceil || function(a) { return __simd_map(a, Math.ceil); };
var __simd_trunc = __simd_trunc || function(a) { return __simd_map(a, Math.trunc); };
var __simd_nearest = __simd_nearest || function(a) {
  return __simd_map(a, function(x) {
    if (!isFinite(x)) return x;
    var f = Math.floor(x), d = x - f, r;
    if (d < 0.5) r = f; else if (d > 0.5) r = f + 1; else r = (f % 2 === 0) ? f : f + 1;
    return (r === 0 && (x < 0 || Object.is(x, -0))) ? -0 : r;
  });
};
var __simd_muladd = __simd_muladd || function(a, b, c) {
  return Object.freeze([Math.fround(Math.fround(a[0] * b[0]) + c[0]), Math.fround(Math.fround(a[1] * b[1]) + c[1]), Math.fround(Math.fround(a[2] * b[2]) + c[2]), Math.fround(Math.fround(a[3] * b[3]) + c[3])]);
};
var __simd_sum = __simd_sum || function(a) {
  return Math.fround(Math.fround(Math.fround(a[0] + a[1]) + a[2]) + a[3]);
};
var __simd_cmp = __simd_cmp || function(a, b, f) {
  return Object.freeze([f(a[0], b[0]), f(a[1], b[1]), f(a[2], b[2]), f(a[3], b[3])]);
};
var __simd_eq = __simd_eq || function(a, b) { return __simd_cmp(a, b, function(x, y) { return x === y; }); };
var __simd_ne = __simd_ne || function(a, b) { return __simd_cmp(a, b, function(x, y) { return x !== y; }); };
var __simd_lt = __simd_lt || function(a, b) { return __simd_cmp(a, b, function(x, y) { return x < y; }); };
var __simd_le = __simd_le || function(a, b) { return __simd_cmp(a, b, function(x, y) { return x <= y; }); };
var __simd_gt = __simd_gt || function(a, b) { return __simd_cmp(a, b, function(x, y) { return x > y; }); };
var __simd_ge = __simd_ge || function(a, b) { return __simd_cmp(a, b, function(x, y) { return x >= y; }); };
var __simd_equal = __simd_equal || function(a, b) {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
};
var __simd_mask_and = __simd_mask_and || function(a, b) { return __simd_cmp(a, b, function(x, y) { return x && y; }); };
var __simd_mask_or = __simd_mask_or || function(a, b) { return __simd_cmp(a, b, function(x, y) { return x || y; }); };
var __simd_mask_xor = __simd_mask_xor || function(a, b) { return __simd_cmp(a, b, function(x, y) { return x !== y; }); };
var __simd_mask_andnot = __simd_mask_andnot || function(a, b) { return __simd_cmp(a, b, function(x, y) { return x && !y; }); };
var __simd_mask_not = __simd_mask_not || function(a) { return Object.freeze([!a[0], !a[1], !a[2], !a[3]]); };
var __simd_mask_any = __simd_mask_any || function(a) { return a[0] || a[1] || a[2] || a[3]; };
var __simd_mask_all = __simd_mask_all || function(a) { return a[0] && a[1] && a[2] && a[3]; };
var __simd_mask_bits = __simd_mask_bits || function(a) { return (a[0] ? 1 : 0) | (a[1] ? 2 : 0) | (a[2] ? 4 : 0) | (a[3] ? 8 : 0); };
var __simd_select = __simd_select || function(m, a, b) {
  return Object.freeze([m[0] ? a[0] : b[0], m[1] ? a[1] : b[1], m[2] ? a[2] : b[2], m[3] ? a[3] : b[3]]);
};
var __simd_shuffle = __simd_shuffle || function(a, b, i0, i1, i2, i3) {
  var c = [a[0], a[1], a[2], a[3], b[0], b[1], b[2], b[3]];
  return Object.freeze([c[i0], c[i1], c[i2], c[i3]]);
};
var __simd_swizzle = __simd_swizzle || function(a, i0, i1, i2, i3) {
  return Object.freeze([a[i0], a[i1], a[i2], a[i3]]);
};
var __simd_load = __simd_load || function(buf, i) {
  if (i < 0 || i + 4 > buf.length) throw new Error("panic: runtime error: index out of range");
  return Object.freeze([Math.fround(buf[i]), Math.fround(buf[i + 1]), Math.fround(buf[i + 2]), Math.fround(buf[i + 3])]);
};
var __simd_store = __simd_store || function(buf, i, v) {
  if (i < 0 || i + 4 > buf.length) throw new Error("panic: runtime error: index out of range");
  buf[i] = v[0]; buf[i + 1] = v[1]; buf[i + 2] = v[2]; buf[i + 3] = v[3];
};
var __simd_load_slice = __simd_load_slice || function(xs, i) {
  if (xs == null || i < 0 || i + 4 > xs.length) throw new Error("panic: runtime error: index out of range");
  return Object.freeze([xs[i], xs[i + 1], xs[i + 2], xs[i + 3]]);
};
var __simd_store_slice = __simd_store_slice || function(xs, i, v) {
  if (xs == null || i < 0 || i + 4 > xs.length) throw new Error("panic: runtime error: index out of range");
  xs[i] = v[0]; xs[i + 1] = v[1]; xs[i + 2] = v[2]; xs[i + 3] = v[3];
};`;

// One 8-byte scratch buffer for the float-bit and crypto/rand intrinsics.  They
// are synchronous leaf calls that return a primitive before anything else
// runs, so the views never alias across calls.
export const HELPER_FBITS = `var __fb_ab = __fb_ab || new ArrayBuffer(8);
var __fb_f64 = __fb_f64 || new Float64Array(__fb_ab);
var __fb_u64 = __fb_u64 || new BigUint64Array(__fb_ab);
var __fb_f32 = __fb_f32 || new Float32Array(__fb_ab);
var __fb_u32 = __fb_u32 || new Uint32Array(__fb_ab);
var __fb_r32 = __fb_r32 || new Uint32Array(__fb_ab, 0, 1);`;

// print/println of an operand that is not a number, bool or string: Go prints
// a reference by its id (`0x<hex>`), a slice as `[<len>/<cap>]0x<id>`, an
// interface as `(0x<type id>,0x<value id>)`, and a complex number in the
// println number style `(1+2i)`.  Reference ids come from the same table
// `fmt_ptr_id` numbers with, so one reference keeps one id within a run; a nil
// reference, slice or interface prints the zero form.  `form` is the operand's
// printed form (src/typechecker/print-operand.js).  The slice form reads the
// capacity through the `slice` helper's `__cap`, so marking `printv` for a
// slice operand also marks `slice`.
export const HELPER_PRINTV = `var __printv = __printv || function(v, form) {
  if (form === "dynamic") {
    if (typeof v === "number" || typeof v === "boolean" || typeof v === "string" || typeof v === "bigint") return String(v);
    if (v === null || v === undefined) return "0x0";
    if (typeof v === "object" && typeof v.re === "number" && typeof v.im === "number" && !Array.isArray(v)) form = "complex";
    else if (Array.isArray(v) || ArrayBuffer.isView(v)) form = "slice";
    else form = "ref";
  }
  if (form === "complex") {
    return "(" + String(v.re) + (v.im < 0 ? "-" : "+") + String(Math.abs(v.im)) + "i)";
  }
  if (v === null || v === undefined) {
    return form === "iface" ? "(0x0,0x0)" : form === "slice" ? "[0/0]0x0" : "0x0";
  }
  const t = (globalThis.__fmtptr ??= { m: new WeakMap(), n: 1 });
  const id = (o) => {
    if (typeof o !== "object" && typeof o !== "function") return 0;
    let x = t.m.get(o);
    if (!x) { x = t.n++; t.m.set(o, x); }
    return x;
  };
  const hex = (n) => "0x" + n.toString(16);
  if (form === "slice") {
    if (v.__nils === true) return "[0/0]0x0";
    return "[" + v.length + "/" + __cap(v) + "]" + hex(id(v));
  }
  if (form === "iface") {
    let tid = 0;
    try {
      const c = v?.constructor;
      if (c) tid = id(c);
    } catch {}
    // A typed-nil box is a non-nil interface holding a nil value: the value
    // word is zero, the type word still names the boxed type.
    const val = v.__nilp === true || v[__mfz] === true || v[__mnt] === true || v.__nilf === true ? 0 : id(v);
    return "(" + hex(tid) + "," + hex(val) + ")";
  }
  if (v.__nilp === true || v[__mfz] === true || v[__mnt] === true || v.__nilf === true) return "0x0";
  return hex(id(v));
};`;

// strings.Builder JS-string fast path helpers: module-scoped so they never
// allocate a closure per write or pollute globalThis across bundles.
export const HELPER_BUILDER = `var __gfbw = __gfbw || ((b, p) => {
  if (p == null || p.length === 0) return 0;
  if (b.buf == null) {
    let i = 0;
    while (i < p.length && p[i] < 0x80) i++;
    if (i === p.length) {
      b.s += __u8dec(p);
      b.n += p.length;
      if (b.n > b.c) b.c = b.n;
      return p.length;
    }
    b.buf = __u8enc(b.s);
  }
  b.buf = __appendv(b.buf, p);
  b.n = b.buf.length;
  if (b.n > b.c) b.c = b.n;
  return p.length;
});
var __gfbwb = __gfbwb || ((b, c) => {
  if (b.buf == null && c < 0x80) {
    b.s += String.fromCharCode(c);
    b.n++;
    if (b.n > b.c) b.c = b.n;
    return null;
  }
  if (b.buf == null) b.buf = __u8enc(b.s);
  b.buf = __appendv(b.buf, [c]);
  b.n = b.buf.length;
  if (b.n > b.c) b.c = b.n;
  return null;
});
var __gfbwr = __gfbwr || ((b, r) => {
  const ok = r >= 0 && r <= 0x10ffff && !(r >= 0xd800 && r <= 0xdfff);
  const ch = ok ? String.fromCodePoint(r) : "\\ufffd";
  if (b.buf == null) {
    b.s += ch;
    const k = !ok ? 3 : r < 0x80 ? 1 : r < 0x800 ? 2 : r < 0x10000 ? 3 : 4;
    b.n += k;
    if (b.n > b.c) b.c = b.n;
    return k;
  }
  const bytes = __u8enc(ch);
  b.buf = __appendv(b.buf, bytes);
  b.n = b.buf.length;
  if (b.n > b.c) b.c = b.n;
  return bytes.length;
});
var __gfbws = __gfbws || ((b, s) => {
  if (b.buf == null) {
    let ascii;
    if (s === b.lastS) {
      ascii = b.lastAscii;
    } else {
      ascii = true;
      for (let i = 0; i < s.length; i++) {
        if (s.charCodeAt(i) > 0x7f) { ascii = false; break; }
      }
      b.lastS = s;
      b.lastAscii = ascii;
    }
    if (ascii) {
      b.s += s;
      b.n += s.length;
      if (b.n > b.c) b.c = b.n;
      return s.length;
    }
    if (s.isWellFormed()) {
      let k = 0;
      for (let i = 0; i < s.length; i++) {
        const cp = s.codePointAt(i);
        if (cp > 0xffff) i++;
        k += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
      }
      b.s += s;
      b.n += k;
      if (b.n > b.c) b.c = b.n;
      return k;
    }
    b.buf = __u8enc(b.s);
  }
  const bytes = __u8enc(s);
  b.buf = __appendv(b.buf, bytes);
  b.n = b.buf.length;
  if (b.n > b.c) b.c = b.n;
  return bytes.length;
});`;
