# Hybrid JS + WebAssembly Guide

GoFront compiles each package to JavaScript, WebAssembly (WasmGC), or both. This guide
covers how to pick a target, what the compiler enforces, how values cross the boundary,
and what is not supported yet. For the motivation and benchmark numbers see
[The Hybrid Architecture](../README.md#the-hybrid-architecture-js--wasmgc) in the README.

> **Runtime requirement:** GoFront needs Node.js 22.13+. Building WebAssembly packages
> needs Node.js 25+ (WasmGC and exnref exception handling), and running them needs
> Node.js 25+ or a recent Chrome, Firefox or Safari; pure-JS projects (no `wasm`/`both`
> packages) work on 22.13.

---

## Choosing a target

Put a `//gofront:target` directive in any file of the package, **before** the `package`
clause. Omitting it means `js`.

```go
//gofront:target wasm
package collision
```

| Target | Output | May import | Use for |
|---|---|---|---|
| `js` (default) | ES module | anything | DOM, `gom`, `.templ`, browser APIs, `async`/`await` |
| `wasm` | WasmGC module | `wasm` and `both` packages, the [WASM stdlib subset](#what-wasm-packages-support) | Physics, spatial indexing, raycasting, tight numeric loops |
| `both` | ES module **and** WasmGC | `both` packages, the WASM stdlib subset | Shared math/utility code (`vec3`, `mathx`, …) used from both sides |

Rules of thumb:

- Start with everything in `js`. Move a leaf package to `wasm` only when a profiler shows
  time in tight loops over numeric data.
- Make the helpers that both sides need `both`. Each side then uses its own copy, so no
  boundary crossing happens for those calls.
- Keep the boundary coarse: one call that casts 100 rays is cheap; 100 calls that cast
  one ray each are not.
- Watch what comes *out*: scalars, handles and `gofront/shared` buffers are free, but a
  slice result is copied on every call. A package whose main per-frame output is a
  `[]T` the JS side reads (e.g. skinning matrices) will measure at parity with JS; write
  that output into a shared buffer and return a count instead.
- Measure before committing: `gofront build --js-only` or a `gofront.json` `targets`
  override compiles the same code either way without editing source.

### Diagnostics

Unknown target values and directives placed after the `package` clause are compile errors.
Import-rule and `both`-restriction violations are reported per site and end with a
per-package summary such as:

```
package 'mathx' cannot be both: 3 blockers — mutates package variable 'scratch' (vec3.go:12), …
```

A `js` package that calls into a `wasm` package from inside a `for`/`range` body gets a
non-fatal warning (`'phys.Step' crosses the JS→WASM boundary inside a loop`): every call
copies its arguments, so the loop usually belongs on the WASM side, or the data in a
`gofront/shared` buffer.

---

## Pointers in `wasm` and `both` packages

Pointers to structs, to local variables and to struct-typed fields, elements and package-level variables work as in Go. A pointer to any other value (a number, string, bool, slice, map, interface such as `error`, pointer, func or SIMD vector) that lives inside a struct field, a slice or array element, or a package-level variable is a compile error, because WebAssembly cannot point into the middle of a managed object:

```go
//gofront:target wasm
package sim

type Body struct{ X int }

func bump(p *int) { *p++ }

// Rejected: cannot take the address of a field, element or
// package-level variable of type int in a wasm package
func Step(b *Body) { bump(&b.X) }
```

Pass the parent pointer or the index instead, or copy the value to a local:

```go
func bumpBody(b *Body) { b.X++ }

func Step(b *Body) { bumpBody(b) }
```

The same rule covers `&xs[i]` on a `[]float64`, `&pkgVar` on a package-level `int`, a pointer-receiver call on such an operand (`s.Count.Inc()` where `type Counter int` is the field type), the same operations on a scalar variable of another local package (`&lib.Count`, `lib.Counter.Inc()`, or the bare names after `import . "./lib"`), and a pointer-receiver method promoted from a value-embedded scalar (`o.Inc()`, or `&o` assigned or converted to an interface requiring `Inc`, with `type Outer struct{ Num }`; embed `*Num` instead). `encoding/json` hits the same rule: `json.Marshal(&o)`, `json.Unmarshal(data, &o)`, `json.NewEncoder(w).Encode(&o)`, `json.NewDecoder(r).Decode(&o)`, or encoding a `[]Outer` (whose elements are addressable) reports a compile error at the call when `Num` (or an anonymous `struct{ Num }`) has a pointer-receiver `MarshalJSON` or `UnmarshalJSON`; `json.Marshal(o)` on the value is fine, and so is a type holding an `Outer` whose own `MarshalJSON` or `UnmarshalJSON` `encoding/json` calls instead, because it then never looks inside. When such a value reaches `encoding/json` through an interface instead (an `any`, a generic `T`, or another package's `func(v any)`), the compiler cannot tell, so that call returns an error naming the type and this rule at run time. Pointers to struct- and array-typed fields and elements (`&items[i]` on a `[]Item`, `&g.Cells` on a `[4]int` field) are fine. Pointers to func-typed locals (`&f`, or a pointer-receiver call on a named func local) are fine; pointers to func-typed fields, elements, and package variables are rejected by the same scalar-interior rule. Converting a slice to an array pointer (`(*[2]int)(s)`) is also rejected, because the pointer would have to alias the slice's elements; convert to an array instead (`[2]int(s)`), which copies the first elements (struct and array elements included) and panics like Go when the slice is shorter. `js` packages are unchanged and accept all of these.

---

## `both` packages

A `both` package is compiled twice and the two copies share no state, so the compiler
rejects anything that would make them diverge:

- No `gom` usage.
- No mutation of package-level variables after initialisation: direct assignment, `++`/`--`,
  taking the address (`&x`) and pointer-receiver method calls on a package variable are all
  rejected (shadowing is respected).
- Only `both` packages and the WASM stdlib subset may be imported.

### Strict numeric mode

The JavaScript emitted for a `both` package follows Go's numeric rules so that the two
copies agree bit-for-bit:

| Construct | JS emission |
|---|---|
| `float32` arithmetic | `Math.fround(a op b)` |
| `int64` / `uint64` arithmetic | `BigInt.asIntN(64, …)` / `BigInt.asUintN(64, …)`; exact on all targets (hot loops should use `int`) |
| `int32` / `uint32` arithmetic | `(a op b) \| 0` / `(a op b) >>> 0`; `Math.imul` for `*` |
| `int8` / `int16` / `uint8` / `uint16` | masked and sign-extended to width |
| Integer `/`, `%` by zero | panics |
| Shift count ≥ width | yields `0` (or `-1` for negative signed `>>`) |
| `x op= y`, `x++`, `x--` | covered for locals, struct fields and slice/array elements; the index expression is evaluated once |
| `xs[i]` on a slice, array or string out of range | panics with `runtime error: index out of range [i] with length n` (`[i]` alone for a negative index) |
| Write to a nil map | panics with `assignment to entry in nil map`; reads, `len`, `range` and `delete` see an empty map |
| Field access through a nil struct pointer | panics with `runtime error: invalid memory address or nil pointer dereference` |

`wasm` packages get these semantics natively from the WASM instruction set.

---

## What `wasm` packages support

The backend (`src/backend/wasm/`) implements: structs, pointers (to locals, structs and struct-typed fields, elements and globals; see [Pointers in `wasm` and `both` packages](#pointers-in-wasm-and-both-packages)), methods (including method expressions and method values), value-copied fixed-size arrays, slices (`append`, slicing, `copy`, and slice-to-array conversions such as `[2]int(s)`), strings, maps (including struct-typed, array-typed, and interface-typed keys), interfaces (including anonymous interfaces), generics, closures (including closures inside methods and per-iteration loop variable captures), `for … range` over iterator functions (`iter.Seq`, `iter.Seq2`), complex numbers (`complex64`, `complex128`, `complex`, `real`, `imag`), `defer`/`panic`/`recover`, `error` values, and non-literal package constants.

Packages that `wasm` and `both` packages can import (JS-only packages such as `regexp` and `gom` are rejected there):

| Package | Targets | Notes |
|---|---|---|
| `bytes` | js, wasm, both | Buffer, Reader and the search/split/trim helpers |
| `cmp` | js, wasm, both | `Ordered`, `Compare`, `Less`, `Or` |
| `crypto/rand` | js, wasm, both | `Read`, `Reader` |
| `crypto/sha256` | js, wasm, both | `Sum256`, `Sum224`, `New`, `New224`, `Size`, `Size224`, `BlockSize` |
| `encoding/base64` | js, wasm, both | Std, URL and Raw encodings, `NewEncoding`, `WithPadding`, `Encode*`, `Decode*`, `Append*` |
| `encoding/binary` | js, wasm, both | `BigEndian` and `LittleEndian` (`ByteOrder`, `AppendByteOrder`), varints |
| `encoding/hex` | js, wasm, both | `EncodeToString`, `DecodeString`, `Encode`, `Decode`, `Append*`, `EncodedLen`, `DecodedLen`, `ErrLength`, `InvalidByteError` |
| `encoding/json` | js, wasm, both | Struct tags, `Marshal`, `Unmarshal`, `Decoder`, `Encoder` |
| `errors` | js, wasm, both | `New`, `Is`, `As`, `Unwrap`, `Join` |
| `fmt` | js, wasm, both | Print, Sprint, Fprint, Errorf, Append |
| `hash` | js, wasm, both | `Hash`, `Hash32`, `Hash64` interfaces |
| `html` | js, wasm, both | `EscapeString`, `UnescapeString` |
| `io` | js, wasm, both | Reader/Writer interfaces and helpers; no `Pipe` |
| `iter`, `maps`, `slices`, `sort` | js, wasm, both | Go 1.23 iterator APIs; no `iter.Pull` |
| `math`, `math/bits` | js, wasm, both | Elementary functions, constants and float bit conversions |
| `math/rand` | js, wasm, both | Top-level functions draw from the host; `New(NewSource(seed))` repeats for a seed but not in Go's sequence |
| `os` | js, wasm, both | `Stdout`, `Stderr`, `Stdin`, `File`, `Exit`, `Getenv`, `Setenv`, `Args` (always empty) |
| `path`, `path/filepath` | js, wasm, both | Lexical helpers only; no file-system walking |
| `strconv`, `strings`, `unicode`, `unicode/utf8` | js, wasm, both | `strings.Builder`, `Reader`, `Replacer` included |
| `sync` | js, wasm, both | Single-threaded: locking a locked `Mutex` reports a deadlock; no `sync.Cond`, no `WaitGroup.Go` |
| `testing` | js, wasm, both | `T`, `B`, subtests, benchmarks; no fuzzing |
| `context` | js, wasm, both | `Background`, `TODO`, `WithCancel`, `WithValue`; no `Done` channel |
| `time` | js, wasm, both | `Sleep`, `AfterFunc` and `Timer` are JS-only; no tickers |
| `gofront/shared`, `gofront/simd` | wasm, both | Shared memory and SIMD helpers |

Notable members per package:
- `math` (including 24 constants, `Float64bits`/`Float64frombits`, `Float32bits`/`Float32frombits`, `Sinh`, `Cosh`, `Tanh`, `Remainder`), `math/bits` (including `Len*`, `Reverse*`, `ReverseBytes*`), `math/rand`
- `cmp` (`Ordered`, `Compare`, `Less`, `Or`), `iter` (`Seq`, `Seq2`)
- `errors` (`New`, `Is`, `Unwrap`, `As`, `Join`, `ErrUnsupported`)
- `fmt` (`Sprintf`, `Printf`, `Println`, `Errorf`, `Fprintf`, `Fprintln`, `Fprint`, including `%v`/`%+v`/`%#v`/`%T` and `fmt.Stringer`; `%p` prints an id for pointers and funcs as in `js` packages)
- `strings` (including `Builder`, `Reader`, `Replacer`, `Cut*`, `Split*`, `*Func`, `FieldsFunc`, `Lines`, `*Seq`), `bytes` (including `Buffer`, `Reader`, `FieldsFunc`, `Clone`, `Lines`, `*Seq`)
- `strconv` (including `Unquote`, `QuotedPrefix`, `CanBackquote`, `Append*`, `Parse*`, `Format*`, `IsPrint`, `NumError`)
- `unicode` (character classes and case conversion; range tables are not supported), `unicode/utf8`
- `slices` (including `Compare`, `SortFunc`, `BinarySearch*`, `Min*`, `Max*`, `Compact*`, `Concat`, `Delete*`, `Insert`, `Replace`, `Grow`, `Clip`, `All`, `Values`, `Backward`, `Collect`, `AppendSeq`, `Sorted*`, `Chunk`), `maps` (including `All`, `Keys`, `Values`, `Insert`, `Collect`), `sort` (`Interface`, `Search*`, `Find`, `Slice*`)
- `io` (`Reader`, `Writer`, `ReadWriter`, `Closer`, `Seeker`, `ReaderAt`, `WriterTo`, `ByteReader`, `RuneReader`, `SectionReader`, `LimitedReader`, `MultiReader`, `MultiWriter`, `TeeReader`, `NopCloser`, `ReadAll`, `ReadFull`, `Copy`, `CopyN`, `CopyBuffer`), `os` (`Stdout`, `Stderr`, `Stdin`, `File`, `Exit`, `Getenv`, `Setenv`, `Args`)
- `path`, `path/filepath`, `html` (`EscapeString`, `UnescapeString`)
- `time` (`Duration` with `.Truncate()`, `.Round()`, `.Abs()`, `ParseDuration`; `Time` with calendar arithmetic, `.Compare()`, `FixedZone`, `Date`, `Parse`, `Unix`, `UnixMilli`, `UnixNano`; `Sleep`, `AfterFunc` and `Timer` stay JS-only)
- `sync` (`Mutex`, `RWMutex`, `Once`, `WaitGroup`, `OnceFunc`, `OnceValue`, `OnceValues`)
- `hash` (`Hash`, `Hash32`, `Hash64`), `crypto/rand` (`Reader`, `Read`), `crypto/sha256` (`Sum256`, `Sum224`, `New`, `New224`)
- `encoding/binary` (`LittleEndian`, `BigEndian`, varints), `encoding/hex`, `encoding/base64`
- `encoding/json` (`Marshal`, `MarshalIndent`, `Unmarshal`, `Valid`, `RawMessage`, `Number`, `Encoder`, `Decoder`, `Compact`, `Indent`, `HTMLEscape`; the codecs are generated Go linked into `app.wasm`)
- `testing` (`T`, `B`, `M`, `TB`, `Run`, `Cleanup`, `Setenv`), `context`, `gofront/shared`, and `gofront/simd` (experimental).

Any other import, or JS-only API (`regexp`, `gom`, `time.Sleep`, `time.AfterFunc`, `time.Timer`), reports a targeted diagnostic
(e.g. `'time.Sleep' is only available in js packages` or `package 'gom' is not available in wasm packages`).
`math` follows Go's results in every package. `Sqrt`, `Floor`, `Ceil`, `Trunc`, `Abs` and `Copysign` compile to single WASM instructions, `Round` rounds half away from zero, and `Min`, `Max` and `Pow` handle Go's special cases such as `Pow(1, NaN)`. Functions without a WASM instruction (`Sin`, `Cos`, `Atan2`, `Mod`, `Hypot`, `Cbrt`, …) are imported from the JavaScript host's `Math`; `Mod` keeps the sign of the dividend.

Package-level variables with non-literal initialisers and runtime-evaluated constants are initialised
from a WASM `start` function, so they are ready before any export is called.

---

## The boundary

Every `wasm` and `both` package reached by a build is linked into **one** `app.wasm`,
written next to `app.js` by `gofront build`, `gofront dev` and `-o`. The compiler splices
a facade into `app.js` that exposes each `wasm` package's exported functions, methods,
literal constants and structs under the package name — JS code calls them like any other
import.

Linked `wasm` packages keep their own names, as in Go: two of them (or a `wasm` package
and a `js` one) can declare the same function, variable, constant or type, and JS calls
`a.Make()` and `b.Make()` reach the right one.

A generic function of a `wasm` package cannot be called from a `js` package: the module
holds a copy only for each type its own `wasm` callers use, so a `js` caller has none to
reach. `util.Id(3)`, `util.Id[int](3)` and `f := util.Id[int]` are compile errors.
Wrap the call in a non-generic function inside the `wasm` package, or move the generic
function to a `both` package. A generic struct of a `wasm` package that the module never
instantiates still has a class on the facade; building one from JS throws
`GoFront: no Box instance` instead of failing with a `ReferenceError`.

Visibility follows Go on every target: only exported (uppercase) names, fields and methods
of a `wasm` package are on the facade, and Go code in another package cannot use the
unexported ones either, so the compiler rejects a use that the facade could not serve
(`name secret not exported by package util`) instead of failing when the program runs.
A type from an npm import cannot be named in a `wasm` or `both` package: `var x zzz.T` for
an untyped import reports `'zzz.T' is only available in js packages`.

### Type marshalling

| Go type | Crossing JS → WASM / WASM → JS |
|---|---|
| `bool`, `float32`, `float64`, narrow ints, `int`/`uint` | Converted directly as JS `Number`. |
| `int64`, `uint64` | Passed as JS `BigInt` across the boundary (matching WebAssembly JS API `i64`). |
| `string`, `any` | A `string` crosses through unchanged. An `any` boxes its value by dynamic type: a safe-integer `number` becomes `int` and any other `number` becomes `float64` (a `bigint` becomes `int64`), a `bool` becomes `bool`. A `both` struct crosses as its interface box and a `*T` as the struct itself (a typed nil as its marker); a `wasm` struct or `*T` crosses as its handle ref, so a WASM package can type-assert either form and pointers keep their identity across the round trip. A slice of scalars or a map keyed by string, number or bool crosses boxed and reads back with its elements and entries; a nil slice or map crosses as the empty tagged form, so `a == nil` stays false as in Go and its nil-ness survives the round trip. Values returned to JavaScript arrive as the values they hold (all scalar widths unboxed). |
| Struct from a `both` package (`T`, `*T`) | Copied into its JS class. `*T` parameters are written back after the call. |
| Struct from a `wasm` package (`T`, `*T`) | Opaque **handle** class with stable identity: `==` equates two handles only when they hold the same wasm object, directly and inside struct fields, array elements and an `any`-held struct alike (nil handles equal nil; map keys keep identity). Scalar fields are read/written through accessors; aggregate fields (`b.Pos.X = 1`, `b.Tags[0] = 2`) are live views, so writes reach WASM memory. |
| `[]T`, `[N]T` | Copied element-wise in both directions. TypedArray inputs (`Float32Array`, `Int32Array`, …) are accepted. |
| `simd.F32x4`, `simd.Mask32x4` | Copied: a 4-element `Float32Array` and a 4-element array of booleans. |
| `[]simd.F32x4`, `[]simd.Mask32x4` | In `wasm` packages a `[]F32x4` crosses as one copied `Float32Array` of `4n` floats; in `both` packages, which run as plain JavaScript, it stays an array of 4-element arrays. A `[]Mask32x4` crosses as an array of boolean arrays. |
| `func` values | Wrapped in both directions, so callbacks work either way. |
| Named non-empty interfaces | **WASM → JS:** an exported `*T` arrives as its handle class (or `both` live view); other dynamic types arrive as a facade object whose methods call into WASM. **JS → WASM:** only WASM-owned values (handles, facades) are accepted. A `js` type implementing a `wasm` interface is a compile error (`type '*tri' (js) cannot implement wasm interface 'Shape' across the boundary; …`); keep implementations in WASM or pass a `func` callback. |
| `*testing.T` | Does not cross the boundary: tests run inside the module, and only the test runner's generated entry point is exported. |
| `shared.Float32`, `shared.Int32`, … (`gofront/shared`) | **Zero-copy** TypedArray view over the module's linear memory in both directions (see below). |
| `error` | **WASM → JS:** `Error` subclass carrying `.message`, the WASM reference (`__ref`) and a bound `Unwrap()` — the wrapped error for the single form, the list for an `errors.Join` result — wrapped in the handle class of its dynamic type, so `errors.Is`, `errors.As` and `errors.Unwrap` walk the chain and type assertions match as in Go, including through `%w` wrapping and joined errors. A nil error is `null`. **JS → WASM:** only WASM-owned error instances are accepted; identity and value-versus-pointer form are preserved, so assertions on the way back match as in Go. Non-WASM error throws `TypeError`. |
| `map[K]V` (K = string, number, bool) | Copied both ways as a fresh JS `Map` in insertion order. Map parameters accept a plain JS object or a `Map`. Mutating the returned JS `Map` does not alter WASM state. Entries are also readable as properties (`m["a"]`, `Object.keys(m)`), which is how GoFront code reads a map, except for keys that are names a `Map` already has, such as `get` or `size`. |
| Pointers to non-structs (`*float64`, `*int`, …) | Copy-in/copy-out box `{ value }`, written back after the call. Write-back is skipped on panic and the panic propagates. |
| Generic and embedded types | Generic structs are built from GoFront code as in Go (`g.Box[int]{V: 4}`) and each instance has its own handle class. A struct that embeds another gets the embedded struct's exported methods. |
| Anonymous structs | Copied as plain JS objects `{ [field]: value }` with the same field names. |
| Anonymous interfaces (`interface{ … }`) | Keyed on the sorted method set; identical method sets share the same facade class. Same JS → WASM rule as named interfaces (only WASM-owned values). |
| Exported non-literal constants | Exposed on the facade as module constants read once after the `start` function runs. |
| `time.Duration` | Nanoseconds crossing as a JS `BigInt` (`int64`). |
| `time.Time` | Copied field by field like any struct, so nanoseconds and the zone offset survive. A `Date` (or an object holding one in `_d`) is accepted as an argument, and a `Time` handed to JS also reads as a `Date` through `_d`. |
| `complex64`, `complex128` | **Rejected** as a boundary value: a `wasm` function taking or returning one reports `type 'complex128' is not yet supported across the wasm boundary (planned)`. A complex number stored in a struct is fine; the struct crosses as usual. |
| `chan` | Not supported in GoFront: a `chan` declaration is a parse error (`channels are not supported in GoFront`), so it never reaches the boundary. |

### Package variables

Exported variables of a `wasm` package stay current for code on both sides. Go code in a
`js` package reads and writes them live: `w.Count` calls the module's getter and `w.Count = 5`
its setter, so `w.Inc(); w.Count` sees the value `Inc` stored and `p := &w.Count; *p = 7`
reaches the module; `++`, `+=` and slice assignment work the same. Handwritten JavaScript uses
the `getX()` and `setX()` accessors for the same live access (`getCount()`, `setCount(5)`),
because an ESM binding cannot be refreshed after every call: the `Count` the facade exports is
the documented load-time snapshot and keeps its initial value. `gofront/shared` buffers keep
their zero-copy view.

### Shared linear-memory buffers (`gofront/shared`)

Slices are copied across the boundary. For large numeric data that both sides touch every
frame (particle positions, vertex buffers, audio samples) a `wasm` package can allocate
**shared buffers** instead:

```go
//gofront:target wasm
package sim

import "gofront/shared"

const Max = 4096

var Positions = shared.NewFloat32(Max * 2) // x,y pairs
var Flags = shared.NewUint8(Max)

func Step(dt float32) {
	for i := range Positions {
		Positions[i] += dt
	}
}
```

```js
// JS side — a Float32Array aliasing the wasm memory; no copy per frame.
for (let i = 0; i < sim.Positions.length; i += 2) {
	ctx.fillRect(sim.Positions[i], sim.Positions[i + 1], 2, 2);
}
```

- Element types: `Float32`, `Float64`, `Int8`, `Int16`, `Int32`, `Uint8`, `Uint16`, `Uint32`
  (`shared.NewXxx(n)`). Buffers support indexing, `len`, `range`, `copy` to/from slices and
  `b.Subarray(lo, hi)` (an aliasing sub-view, bounds-checked).
- **Allocation only at startup**: `shared.NewXxx` may appear in package-level `var`
  initialisers and `init()` only. The memory is sized once, so views handed to JS never
  detach; the facade still re-creates a cached view if the buffer changed.
- A shared buffer is **not** a slice: passing it where `[]float32` is expected (or vice
  versa), slicing it with `b[lo:hi]`, `append` and `cap` are compile errors — use `copy`
  or `Subarray` explicitly.
- `gofront/shared` is only available in `wasm` packages (`both` packages have no linear
  memory on the JS side). In a `--js-only` build the buffers become plain TypedArrays.
- JS → WASM parameters must be a view of the right type over the module's memory
  (`sim.Positions.subarray(0, 8)` is fine); anything else throws a `TypeError`.

`example/hybrid` is a complete particle demo built this way.

### WASM SIMD (`gofront/simd`)

`gofront/simd` is experimental. It provides 4-wide 32-bit floating-point SIMD vector operations lowering to native WebAssembly `v128` instructions without GC overhead.

- **Types & Methods:**
  - `simd.F32x4` — 4-lane `float32` vector value type: `simd.F32x4{a, b, c, d}`, `simd.Splat(f)`.
  - Arithmetic & math: `v.Add(u)`, `v.Sub(u)`, `v.Mul(u)`, `v.Div(u)`, `v.Min(u)`, `v.Max(u)`, `v.MulAdd(u, w)` (`v*u + w`, rounded twice, not fused), `v.Neg()`, `v.Abs()`, `v.Sqrt()`, `v.Floor()`, `v.Ceil()`, `v.Trunc()`, `v.RoundToEven()`. `Min` and `Max` propagate `NaN` and order `-0` before `+0`, like `math.Min`/`math.Max`.
  - Dot products and sums: `v.Dot3(u)`, `v.Dot4(u)`, `v.Sum()`.
  - Lane access: `v.Lane(i)` (where index `i` is a constant $0 \le i \le 3$), `v.WithLane(i, f)`.
  - Shuffles with constant indexes: `v.Swizzle(i0, i1, i2, i3)` and `simd.Shuffle(a, b, i0, i1, i2, i3)` (lanes 0–3 come from `a`, 4–7 from `b`).
  - Lane indexes are baked into the instruction, so `Lane`, `WithLane`, `Swizzle` and `Shuffle` (on vectors and masks alike) must be called directly. Using one as a value (`f := v.Lane`, `apply(simd.Shuffle)`) or as a method expression (`simd.F32x4.Lane`) is a compile error; wrap the call in a function literal, `func() float32 { return v.Lane(0) }`, when you need a function value.
  - Every other `simd` and `shared` function, method value (`f := v.Add`, `sub := buf.Subarray`) and method expression (`simd.F32x4.Add`, `shared.Float32.Subarray`) can be used as a value and behaves the same on `js` and `wasm` packages. A `shared.New*` constructor used as a value (`var mk = shared.NewFloat32`) follows the allocation rule of a call: it is accepted only in a package-level var initializer or `init()`.
  - Comparisons return a `simd.Mask32x4`: `v.Equal(u)`, `NotEqual`, `Less`, `LessEqual`, `Greater`, `GreaterEqual`. A mask has `And`, `Or`, `Xor`, `AndNot`, `Not`, `Any()`, `All()`, `Bits()` (lane `i` is bit `i`) and `Lane(i)`; `simd.Select(m, a, b)` takes lane `i` from `a` where the mask is set and from `b` elsewhere.
  - Zero value: `var v simd.F32x4` initializes to `(0, 0, 0, 0)` (`v128.const` zeros in WASM, frozen `[0, 0, 0, 0]` in JS).
- **Direct Linear-Memory Load / Store:**
  - `simd.LoadF32x4(buf shared.Float32, i)` — loads 4 consecutive floats from element offset `i` (`v128.load`).
  - `simd.StoreF32x4(buf, i, v)` — stores vector `v` at element offset `i` (`v128.store`).
  - Bounds checks enforce $i + 4 \le \text{len}(buf)$ and trap with a panic on out-of-bounds access.
- **Slices and padding:**
  - `simd.LoadF32x4Slice(xs []float32, i)` and `simd.StoreF32x4Slice(xs, i, v)` do the same on an ordinary `[]float32`. A garbage-collected array cannot be read as a `v128`, so each lane moves separately in WASM; prefer `shared.Float32` buffers for hot loops.
  - `simd.Pad4(n)` rounds `n` up to a multiple of 4, for sizing a `shared.NewFloat32` buffer that is processed four lanes at a time. When the data is not padded, finish with a scalar loop:

    ```go
    i := 0
    for ; i+4 <= len(xs); i += 4 {
        simd.StoreF32x4Slice(xs, i, simd.LoadF32x4Slice(xs, i).Mul(simd.Splat(2)))
    }
    for ; i < len(xs); i++ {
        xs[i] *= 2
    }
    ```
  - An out-of-range offset panics with an index-out-of-range error on both backends.
- **Lowering & Semantics:**
  - **WASM:** compiles directly to unboxed `v128` locals, parameters, and struct fields using `0xFD` opcodes.
  - **Value semantics:** `F32x4` and `Mask32x4` are ordinary values: struct fields, array and slice elements, map keys and values, generic type arguments, closure captures, and values stored in `any`. `==` and `!=` compare lane by lane on vector operands and on structs and arrays containing them (`NaN != NaN`, `-0 == +0`), and `fmt` prints `[1 2 3 4]` for `%v` and `%+v`, and `simd.F32x4{1, 2, 3, 4}` for `%#v`. Converting a vector to `any` (`any(v) == any(v)`), comparing a vector with an `any` (`v == a`) and taking its address (`&v`) work on both backends; two `any` values holding equal vectors compare equal on both backends.
  - **JS:** compiles to frozen 4-element arrays using `Math.fround` per lane for bit-level 32-bit float parity.
  - **Boundary:** an `F32x4` crosses the JS↔WASM boundary as a copied 4-element `Float32Array` and a `Mask32x4` as a 4-element array of booleans, in exported function parameters and results and in exported struct fields. In `wasm` packages a `[]F32x4` crosses as one copied `Float32Array` of `4n` floats; in `both` packages, which run as plain JavaScript, it stays an array of 4-element arrays. A `[]Mask32x4` crosses as an array of boolean arrays. Vectors live in garbage-collected memory, so they cannot be viewed zero-copy from JavaScript; move bulk data through `gofront/shared.Float32` buffers.
- **Performance:**
  - Particle kinematics (65,536 particles, gravity, damping and a box bounce with `Select`, release build): about 1.6× faster than the equivalent scalar loop in the same module, with a small reported allocation per step (`node --expose-gc test/perf/particle-bench.js`).
  - Octree raycast (131,072 triangles, triangle-packet kernel): within noise of scalar WebAssembly, because spatial traversal dominates the 3-wide triangle checks. Use SIMD for flat, data-parallel loops over `shared.Float32` buffers rather than for pointer-chasing traversals.
  - `example/hybrid` runs its particle `Step` on `simd.F32x4`, two interleaved `x, y` particles per vector.

### Panics and traps

A Go `panic` inside WASM surfaces in JS as a thrown `Error` carrying the panic message.
A panic value the consumer recovers keeps its Go type: an error arrives with its `Unwrap`
chain and dynamic type intact (`errors.Is` holds against the wrapped sentinel), a plain
number, a `bool` or a struct arrives typed (`r.(int)` is `42`, `r.(w.T)` sees its fields),
and a plain string is recovered as the string it is. A value the facade cannot type — a
named scalar or named string, or an interface-typed panic whose dynamic type the crossing
table does not know — arrives as a message-only panic: `recover()` receives the message
text instead of the value.
A field access through a nil struct pointer is checked and raises the same Go panic,
so `recover()` catches it. A whole-value dereference of a nil pointer (`*p`) still traps
in hardware; the facade maps that trap to the matching Go panic message.

### Loading `app.wasm`

The generated `app.js` fetches `app.wasm` relative to **itself** (`import.meta.url`), so
the bundle keeps working under sub-path routes and when served from a CDN. Override this
before the bundle runs when needed:

```html
<script>
  globalThis.__GOFRONT_WASM_URL = "/static/app.wasm";      // custom location
  // or
  globalThis.__GOFRONT_WASM_BYTES = someUint8Array;        // pre-loaded bytes
</script>
<script type="module" src="app.js"></script>
```

`gofront dev` serves `.wasm` with `application/wasm` and `Cache-Control: no-store`, and
`gofront build --pwa` precaches it alongside the other assets.

### Overriding targets without touching code

- `gofront build --js-only` (alias `--target js`; also accepted by `dev`, `check` and the
  legacy `gofront <src> -o …` form) compiles **every** package to JavaScript — no
  `app.wasm` is produced. Use it for A/B benchmarking or as a fallback build for browsers
  without WasmGC.
- `gofront.json` can pin targets per package, keyed by the package directory relative to
  the source root (`"."` for the root package). An entry replaces the package's
  `//gofront:target` directive:

  ```json
  { "targets": { "engine/physics": "wasm", "engine/debug": "js" } }
  ```

### Inspecting the module

`--emit-wat` (with `build` or `-o`) also writes a human-readable `app.wat`. Every emitted
module carries a `gofront` custom section; stale `app.wasm`/`app.wat` files are only
removed by a rebuild when they carry that section, so hand-placed modules are never
deleted.

### Optimization pipeline (Binaryen)

`gofront build --release` (or `--wasm-opt`) optimizes `app.wasm` through Binaryen:

- **Zero setup:** Uses the `wasm-opt` CLI shipped by the optional `binaryen` npm package (run through node, no native toolchain) and automatically prefers a native `wasm-opt` binary if present on `PATH`. If neither is available, `--release`/`--wasm-opt` fail with an actionable error; plain `gofront build` is unaffected.
- **WasmGC feature flags:** Configured for `GC`, `ReferenceTypes`, `BulkMemory`, `Multivalue`, `ExceptionHandling`, `MutableGlobals`, `NontrappingFPToInt`, `TailCall`, and `SIMD`.
- **Optimization passes:** Level `-O3` combined with whole-program analysis (`--closed-world`: interface devirtualization, struct field pruning, type refinement), GUFA (`--gufa`), and pass convergence (`--converge`) in release builds, retaining hardware trap preservation by default (traps on nil struct dereference). Disassembly on `--emit-wat` translates the optimized binary directly in a single pass without re-running passes.
- **Size savings & validation:** Typically yields **~23% binary size reduction** and validates module structure post-optimization.
- **Source maps:** Passing `--source-map` emits a function-level `app.wasm.map` (one mapping per function body, resolved `sources`) and embeds the `sourceMappingURL` custom section. With `--release`/`--wasm-opt` the map is handed to Binaryen (`-ism`) so offsets stay correct after optimisation.
- **Instant dev reload:** `gofront dev` bypasses optimization for sub-10ms instant hot-reload.

---

## Testing hybrid packages

`gofront test` picks the backend from the package target:

| Package target | How tests run | Reported as |
|---|---|---|
| `js` | In Node (optionally JSDOM with `--dom`) | `pkg` |
| `wasm` | Inside the linked `app.wasm`, `t.Run` subtests included | `pkg` |
| `both` | Twice — once per backend; both must pass | `pkg [js]` and `pkg [wasm]` |

Running `wasm`/`both` tests needs Node 25+ (WasmGC and exnref exception handling); older
runtimes fail the build step with `building wasm packages requires Node 25+ …` and a
`--js-only` hint.

A `both` package whose two copies disagree therefore fails its own test suite, which is the
main guard that strict numeric mode is doing its job.

---

## Benchmarking

`npm run bench` (or `test/perf/raycast-bench.js`) compiles a snapshot of the simplefps
`mathx` (`both`) and `collision` (`wasm`) packages twice — all-JS and hybrid — casts 100k rays
through 131k triangles and reports rays/s, allocation per ray, and binary size.
Pass `--wasm-opt` to run the built-in Binaryen optimization pipeline over the emitted module.

For a whole-application comparison, simplefps's `npm run bench` (`tests/perf/js-vs-wasm.js`)
compiles its `physics` and `animation` packages with `forceTarget: "js"` and hybrid and times
raycasts, the FPS-controller fixed step and a skinned-character frame across the boundary;
the results are tabulated in the README under *Real-World Benchmark*.
