# Language Features & Stdlib

Everything below is available in `js` packages. The subset available inside `wasm`/`both`
packages is listed in the [hybrid guide](hybrid-wasm.md#what-wasm-packages-support).

### Core language

| Feature | Status |
|---|---|
| Variables (`var`, `:=` short re-declaration) | ✓ <!-- fixture: package main; func Main() int { var a = 1; a, b := 2, 3; return a + b } --> |
| Constants (`const`, `iota`, untyped constants) | ✓ <!-- fixture: package main; const ( A = iota; B; C ); func Main() int { return A + B + C } --> |
| Constant expressions | ✓ <!-- fixture: package main; const X = (1 << 10) + 24; func Main() int { return X } --> |
| Functions, multiple returns, named returns, variadic | ✓ <!-- fixture: package main; func f(a int, b int) int { return a + b }; func Main() int { return f(20, 22) } --> |
| `init()` functions | ✓ <!-- fixture: package main; var x = 1; func init() { x += 41 }; func Main() int { return x } --> |
| Closures / function literals | ✓ <!-- fixture: package main; func Main() int { f := func(x int) int { return x * 2 }; return f(21) } --> |
| `async func` / `await` expressions | ✓ <!-- no-fixture: JS-only language extension; not supported in WASM --> |
| `defer`, `panic()` / `recover()` | ✓ <!-- fixture: package main; func Main() int { defer func() { recover() }(); panic("test"); return 0 } --> |
| `print` / `println` builtins | ✓ — numbers, bools and strings print as written; a pointer, map or func prints `0x<id>`, a slice `[<len>/<cap>]0x<id>`, an interface `(0x<type id>,0x<value id>)`, and a complex number `(1+2i)`, on both backends; a struct or array operand is a compile error, as in Go <!-- no-fixture: output side-effect only --> |
| Runtime panics (index, nil map, nil deref) | ✓ — `both` packages panic with Go's message on both backends (JS strict mode), and `recover()` catches them on both <!-- fixture: package main; func Main() (res int) { defer func() { if recover() != nil { res = 1 } }(); var m map[string]int; m["k"] = 1; return 0 } --> |

### Types & data structures

| Feature | Status |
|---|---|
| Structs + methods (value & pointer receivers) | ✓ <!-- fixture: package main; type S struct { N int }; func (s S) Val() int { return s.N }; func (s *S) Inc() { s.N++ }; func Main() int { s := S{41}; (&s).Inc(); return s.Val() } --> |
| Embedded structs (flattened fields + promoted methods) | ✓ — an embedded interface (`struct{ error }`) promotes its methods too, and a name that two embedded types provide at the same depth is an `ambiguous selector` <!-- fixture: package main; type Inner struct { X int }; func (i Inner) Get() int { return i.X }; type Outer struct { Inner }; func Main() int { o := Outer{Inner: Inner{X: 42}}; return o.X } --> |
| Anonymous struct types | ✓ — compile to plain JS objects <!-- fixture: package main; func Main() int { s := struct { X int }{X: 42}; return s.X } --> |
| Interfaces (with embedding) | ✓ <!-- fixture: package main; type Reader interface { Read() int }; type ReadCloser interface { Reader; Close() int }; type Impl struct { V int }; func (i Impl) Read() int { return i.V }; func (i Impl) Close() int { return 0 }; func Main() int { var rc ReadCloser = Impl{42}; return rc.Read() } --> |
| Slices (`append`, `len`, `make`) | ✓ <!-- fixture: package main; func Main() int { s := make([]int, 0, 2); s = append(s, 10, 32); return len(s)*100 + s[0] + s[1] } --> |
| Maps (`make`, `delete`, comma-ok) | ✓ <!-- fixture: package main; func Main() int { m := make(map[string]int); m["a"] = 42; v, ok := m["a"]; delete(m, "a"); _, ok2 := m["a"]; if ok && !ok2 { return v }; return 0 } --> |
| Arrays with compile-time enforcement | ✓ — reject `append`, bounds checking, size matching, integer-constant lengths (including `len` and `cap` of an array), `[...]T` inference, compile-time `len()` <!-- fixture: package main; func Main() int { a := [...]int{1, 2, 3}; return len(a)*10 + a[1] } --> |
| Slice → array conversion (`[N]T(slice)`) | ✓ — Go 1.20 <!-- no-fixture: JS-only; covered by test/unit/types/arrays.test.js --> |
| Pointers (`&x`, `*p`, `new(T)`) | ✓ — scalar locals boxed as `{ value: T }` for shared mutation <!-- fixture: package main; func Main() int { x := 42; p := &x; *p = 100; return x } --> |
| `error` type | ✓ — interface `{ Error() string }`; custom error types, `errors.Is`/`Unwrap`, `%w` wrapping <!-- fixture: package main; import "errors"; func Main() int { err := errors.New("err"); if err != nil && err.Error() == "err" { return 1 }; return 0 } --> |
| Complex numbers (`complex64`, `complex128`, `3i`) | ✓ — `complex()`, `real()`, `imag()` builtins; `__cmul`/`__cdiv` helpers <!-- fixture: package main; func Main() int { c := complex(1.0, 2.0) + 3i; if real(c) == 1.0 && imag(c) == 5.0 { return 1 }; return 0 } --> |
| Type definitions, type aliases (`type A = B`) | ✓ <!-- fixture: package main; type MyInt int; type Alias = MyInt; func Main() int { var a Alias = 42; return int(a) } --> |
| Generic type aliases (Go 1.24) | ✓ — `type A[T any] = B[T]` <!-- fixture: package main; type Box[T any] struct { Val T }; type Alias[T any] = Box[T]; func Main() int { b := Alias[int]{Val: 42}; return b.Val } --> |
| Methods on named non-struct types | ✓ — basic, slice, map, func and generic (`type List[T any] []T`) types (`type Celsius float64`, `type Names []string`); value and pointer receivers; values stay plain JS values, methods dispatch statically, and values are boxed only inside interfaces; satisfies interfaces, type assertions and switches <!-- fixture: package main; type MyInt int; func (m MyInt) Double() int { return int(m * 2) }; type List[T any] []T; func (l List[T]) Len() int { return len(l) }; func Main() int { x := MyInt(21); return x.Double() + List[int]{1, 2}.Len() } --> |
| Type conversions, type assertions (plain & comma-ok) | ✓ — conversions between numeric types are explicit, and a Go `any` needs a type assertion before arithmetic, calls or indexing ([type checking](go-compatibility.md#type-checking)) <!-- fixture: package main; func Main() int { var x any = 42; n, ok := x.(int); if ok { return n }; return 0 } --> |
| Type switch (`switch v := x.(type)`) | ✓ — compiles to `if/else if` with `typeof` / `instanceof` <!-- fixture: package main; func check(x any) int { switch v := x.(type) { case int: return v; default: return 0 } }; func Main() int { return check(42) } --> |
| Sized integers (`int8`–`int64`, `uint8`–`uint64`, `float32`) | ✓ — distinct types in the checker; mixing them (or `int` with `float64`) in one expression or assignment needs an explicit conversion, as in Go ([type checking](go-compatibility.md#type-checking)); `rune` = `int32`, `byte` = `uint8`; conversions truncate to width; `int64`/`uint64` are exact BigInt on every target; `int`/`uint` stay JS numbers exact up to 2⁵³ in `js` packages (hot loops should use `int`), while narrower integer arithmetic wraps at type width in `wasm`/`both` <!-- fixture: package main; func Main() int { var a int8 = 10; var b int16 = 20; var c int32 = 30; return int(a) + int(b) + int(c) } --> |
| Generics (`func F[T any]`, `type S[T any] struct`) | ✓ — type erasure to JS; generic functions, structs, constraints (`any`, `comparable`, interfaces, unions), type inference (including from array parameters such as `[2]V`) <!-- fixture: package main; func Identity[T any](x T) T { return x }; func Main() int { return Identity(42) } --> |
| Core types of constrained type parameters (`[S ~[]E, E any]`) | ✓ — index, slice, `range`, `len`, `append`, `make(S, n)`, `S{…}` and `S(nil)` work on a parameter whose constraint has one underlying type; `E` (slices) or `K` and `V` (maps) are inferred from the argument <!-- fixture: package main; type IDs []int; func (s IDs) Sum() int { t := 0; for _, v := range s { t += v }; return t }; func Twice[S ~[]E, E any](s S) S { return append(S(nil), append(s, s...)...) }; func First[S ~[]E, E any](s S) E { return s[0] }; func Main() int { return Twice(IDs{1, 2}).Sum() + First(IDs{10}) } --> |
| Core types of map type parameters (`[M ~map[K]V, K comparable, V any]`) | ✓ — index, comma-ok, `range`, `len` and `make(M)` work over named map types <!-- fixture: package main; type Set map[string]bool; func Copy[M ~map[K]V, K comparable, V any](m M) M { out := make(M, len(m)); for k, v := range m { out[k] = v }; return out }; func Main() int { s := Copy(Set{"a": true, "b": true}); _, ok := s["a"]; if ok { return len(s) }; return 0 } --> |
| Type-literal type arguments (`Id[[]int, int]`) | ✓ — `[]T`, `map[K]V` and `func(…)` can be written as explicit type arguments, and `*T` in a call or in a list of two or more arguments <!-- fixture: package main; func Index[S ~[]E, E comparable](s S, v E) int { for i, x := range s { if x == v { return i } }; return -1 }; func Main() int { f := Index[[]int, int]; return f([]int{4, 5}, 5) } --> |
| Struct field tags | ✓ — parsed and preserved; `json:"…"` tags drive the compile-time `encoding/json` codecs (no reflection) <!-- no-fixture: struct tags are compile-time metadata for encoding/json --> |
| Struct and array equality (`a == b`) | ✓ — deep comparison via `__equal` helper <!-- fixture: package main; type Pt struct { X, Y int }; func Main() int { p1 := Pt{1, 2}; p2 := Pt{1, 2}; p3 := Pt{1, 3}; if p1 == p2 && p1 != p3 { return 1 }; return 0 } --> |
| Builtin `min`, `max`, and `clear` (Go 1.21) | ✓ — numbers and strings; float `NaN` propagates and `min(-0.0, 0.0)` is `-0` <!-- fixture: package main; func Main() int { a, b := 10, 20; s := min("b", "a"); if s != "a" { return 0 }; return min(a, b) + max(1, 2) } --> |

### Control flow

| Feature | Status |
|---|---|
| `if` / `else if` / `else` (with init statement) | ✓ <!-- fixture: package main; func Main() int { if x := 10; x > 5 { return x } else { return 0 } } --> |
| `for` (C-style, condition-only, infinite, `range`) | ✓ <!-- fixture: package main; func Main() int { sum := 0; for i := 0; i < 5; i++ { sum += i }; return sum } --> |
| Per-iteration loop variables (Go 1.22) | ✓ <!-- fixture: package main; func Main() int { var fs []func() int; for i := 0; i < 3; i++ { fs = append(fs, func() int { return i }) }; return fs[0]()*100 + fs[1]()*10 + fs[2]() } --> |
| `range` over slice, map, string, integer | ✓ <!-- fixture: package main; func Main() int { sum := 0; for i, v := range []int{10, 20, 30} { sum += i + v }; return sum } --> |
| Range over iterator functions (Go 1.23) | ✓ — `func(yield func(K, V) bool)` protocol; break/continue/return propagation <!-- fixture: package main; func count(yield func(int) bool) { yield(1); yield(2); yield(3) }; func Main() int { sum := 0; for v := range count { sum += v }; return sum } --> |
| `switch` / `fallthrough` (with init statement) | ✓ <!-- fixture: package main; func Main() int { switch x := 2; x { case 1: return 10; case 2: return 20; default: return 0 } } --> |
| `break` / `continue` / labeled variants | ✓ <!-- fixture: package main; func Main() int { sum := 0; Outer: for i := 0; i < 5; i++ { for j := 0; j < 5; j++ { if i == 2 { break Outer }; sum++ } }; return sum } --> |
| Terminating statement analysis | ✓ — missing `return` in non-void functions is a type error <!-- no-fixture: compile-time analysis rejecting missing return --> |
| `goto` statement | ✗ — targeted diagnostic: `goto is not supported; restructure with labeled break/continue` <!-- fixture: diagnostic: goto is not supported => package main; func Main() int { goto L; L: return 1 } --> |

### Expressions & literals

| Feature | Status |
|---|---|
| Arithmetic, comparison, logical, bitwise operators | ✓ — includes `&^` (bit clear) <!-- fixture: package main; func Main() int { a := 10 + 2; b := 5 &^ 1; if a > 10 && b == 4 { return a + b }; return 0 } --> |
| Compound assignment, increment / decrement | ✓ <!-- fixture: package main; func Main() int { x := 10; x += 5; x++; x--; return x } --> |
| Slice expressions (`s[lo:hi]`, `s[lo:hi:max]`) | ✓ <!-- fixture: package main; func Main() int { s := []int{1, 2, 3, 4, 5}; sub := s[1:3]; return sub[0]*10 + sub[1] } --> |
| Variadic spread (`f(slice...)`, `append(a, b...)`) | ✓ <!-- fixture: package main; func Main() int { a := []int{10, 20}; b := []int{30, 40}; c := append(a, b...); return c[0] + c[1] + c[2] + c[3] } --> |
| Positional struct literals (`Point{1, 2}`) | ✓ <!-- fixture: package main; type Pt struct { X, Y int }; func Main() int { p := Pt{10, 20}; return p.X + p.Y } --> |
| Method expressions with value receiver (`T.Method`) / method values (`x.Method`) | ✓ — also on interfaces (`N.M`) and type parameters (`T.M`) <!-- fixture: package main; type N interface { Add(int) int }; type C struct { N int }; func (c C) Add(k int) int { return c.N + k }; func apply[T N](t T, k int) int { return T.Add(t, k) }; func Main() int { c := C{N: 10}; f := C.Add; g := c.Add; h := N.Add; return f(c, 5) + g(7) + h(c, 1) + apply(c, 2) } --> |
| Method expressions on pointer receivers (`(*T).Method`) | ✓ — `(*T).M` is a `func(*T, …)`, also on generic types (`(*Box[int]).Set`) <!-- fixture: package main; type C struct { N int }; func (c *C) Inc() { c.N++ }; func Main() int { f := (*C).Inc; c := &C{N: 1}; f(c); return c.N } --> |
| Multi-value function forwarding (`f(g())`) | ✓ <!-- fixture: package main; func g() (int, int) { return 10, 20 }; func f(a, b int) int { return a + b }; func Main() int { return f(g()) } --> |
| Raw string literals (backticks), rune literals | ✓ <!-- fixture: package main; func Main() int { s := `raw`; r := 'A'; if s == "raw" && r == 65 { return 1 }; return 0 } --> |
| Numeric separators (`1_000_000`), binary/octal/hex literals | ✓ <!-- fixture: package main; func Main() int { a := 1_000; b := 0b101; c := 0o12; d := 0x1f; return a + b + c + d } --> |
| `[]byte(s)` conversions | ✓ <!-- fixture: package main; func Main() int { b := []byte("hello"); return len(b)*10 + int(b[0]) } --> |
| `[]rune(s)` conversions | ✓ — code points; `string(r)` and `string(r[i])` <!-- fixture: package main; func Main() int { r := []rune("héllo"); r = append(r, 'x'); if string(r[1]) != "é" || string(r) != "héllox" { return 0 }; return len(r) } --> |

### Standard library shims

Coverage of the Go standard library, per package. Anything not listed here is not available; importing it gives an error naming the package.

| Package | Targets | Notes |
|---|---|---|
| `bytes` | js, wasm, both | Buffer, Reader and the search/split/trim helpers |
| `cmp` | js, wasm, both | `Ordered`, `Compare`, `Less`, `Or` |
| `crypto/rand` | js, wasm, both | `Read`, `Reader` |
| `crypto/sha256` | js, wasm, both | `Sum256`, `Sum224`, `New`, `New224`, `Size`, `Size224`, `BlockSize` |
| `embed` | js, wasm, both | `//go:embed` on `string`, `[]byte` and `embed.FS` variables; `FS.ReadFile`; no `ReadDir` or `Open` (see [embedding files](go-compatibility.md#embedding-files-with-goembed)) |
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
| `regexp` | js | Backed by the JS `RegExp` engine |
| `strconv`, `strings`, `unicode`, `unicode/utf8` | js, wasm, both | `strings.Builder`, `Reader`, `Replacer` included |
| `sync` | js, wasm, both | Single-threaded: locking a locked `Mutex` reports a deadlock; no `sync.Cond`, no `WaitGroup.Go` |
| `testing` | js, wasm, both | `T`, `B`, subtests, benchmarks; async tests in `js` packages; no fuzzing |
| `context` | js, wasm, both | `Background`, `TODO`, `WithCancel`, `WithValue`; no `Done` channel, deadlines or timeouts |
| `time` | js, wasm, both | `Sleep`, `AfterFunc` and `Timer` are JS-only; no tickers |
| `gom` | js | GoFront DOM package |
| `gofront/shared`, `gofront/simd` | wasm, both | Shared memory and SIMD helpers |

Notable members and behaviour per package, including GoFront's own packages:

| Package | Functions |
|---|---|
| `fmt` | `Sprintf`, `Printf`, `Println`, `Print`, `Errorf`, `Fprintf`, `Fprintln`, `Fprint`, `Sprint`, `Sprintln`, `Append`, `Appendf`, `Appendln` — format verbs: `%v`, `%+v`, `%#v`, `%T`, `%d`, `%s`, `%t`, `%x`, `%X`, `%o`, `%O`, `%b`, `%q`, `%c`, `%U`, `%e`, `%E`, `%f`, `%F`, `%g`, `%G`, `%w`, width/precision, positional indexes (`%[1]d`), `fmt.Stringer` (`%p` prints an id instead of an address, stable for pointers and funcs, see [Go compatibility](go-compatibility.md)); a `.d.ts` object prints its `toString()` text with `%v` and `%s`, also inside a slice, map, struct or pointer; no scanning functions (`Scan*`, `Fscan*`, `Sscan*`), parse text with `strings.Fields` and `strconv` |
| `strings` | `Contains`, `HasPrefix`, `HasSuffix`, `Index`, `LastIndex`, `Count`, `Repeat`, `Replace`, `ReplaceAll`, `ToUpper`, `ToLower`, `TrimSpace`, `Trim`, `TrimPrefix`, `TrimSuffix`, `TrimLeft`, `TrimRight`, `Split`, `Join`, `EqualFold`, `Fields`, `FieldsFunc`, `Cut`, `CutPrefix`, `CutSuffix`, `SplitN`, `SplitAfter`, `SplitAfterN`, `IndexAny`, `LastIndexAny`, `ContainsAny`, `ContainsRune`, `ContainsFunc`, `IndexRune`, `IndexByte`, `LastIndexByte`, `Map`, `Title`, `ToTitle`, `ToValidUTF8`, `TrimFunc`, `TrimLeftFunc`, `TrimRightFunc`, `IndexFunc`, `LastIndexFunc`, `Compare`, `Clone`, `Lines`, `SplitSeq`, `SplitAfterSeq`, `FieldsSeq`, `FieldsFuncSeq`, `NewReplacer`; **`Builder`**, **`Reader`**, **`Replacer`** types. Import `strings` as in Go. Offsets count UTF-16 code units, see [String semantics](go-compatibility.md#string-semantics-both-backends). `ToUpper` and `ToLower` map each letter through the host's case tables, which differs from Go for letters whose upper or lower case is several characters, such as `ß` |
| `bytes` | `Contains`, `HasPrefix`, `HasSuffix`, `Index`, `Join`, `Split`, `Replace`, `ToUpper`, `ToLower`, `TrimSpace`, `Equal`, `EqualFold`, `Compare`, `Count`, `Repeat`, `ReplaceAll`, `Trim`, `TrimPrefix`, `TrimSuffix`, `TrimLeft`, `TrimRight`, `TrimFunc`, `TrimLeftFunc`, `TrimRightFunc`, `IndexByte`, `LastIndex`, `LastIndexByte`, `IndexAny`, `LastIndexAny`, `IndexRune`, `IndexFunc`, `LastIndexFunc`, `Fields`, `FieldsFunc`, `Cut`, `CutPrefix`, `CutSuffix`, `ContainsAny`, `ContainsRune`, `ContainsFunc`, `Map`, `SplitN`, `SplitAfter`, `SplitAfterN`, `ToTitle`, `ToValidUTF8`, `Runes`, `Clone`, `Lines`, `SplitSeq`, `SplitAfterSeq`, `FieldsSeq`, `FieldsFuncSeq`; **`Buffer`**, **`Reader`** types. |
| `strconv` | `Itoa`, `Atoi`, `FormatBool`, `FormatInt`, `FormatFloat`, `FormatUint`, `ParseFloat`, `ParseInt`, `ParseBool`, `ParseUint`, `Quote`, `QuoteToASCII`, `QuoteRune`, `QuoteRuneToASCII`, `Unquote`, `UnquoteChar`, `QuotedPrefix`, `CanBackquote`, `IsPrint`, `IsGraphic`, `AppendInt`, `AppendFloat`, `AppendUint`, `AppendBool`, `AppendQuote`, `AppendQuoteToASCII`, `AppendQuoteRune`, `AppendQuoteRuneToASCII`, `IntSize`, `NumError`, `ErrRange`, `ErrSyntax` |
| `sort` | `Interface`, `Sort`, `Stable`, `Reverse`, `IsSorted`, `Ints`, `Float64s`, `Strings`, `Slice`, `SliceStable`, `SliceIsSorted`, `Search`, `SearchInts`, `SearchFloat64s`, `SearchStrings`, `Find`, `IntsAreSorted`, `Float64sAreSorted`, `StringsAreSorted`, `IntSlice`, `Float64Slice`, `StringSlice`. `Slice`, `SliceStable` and `SliceIsSorted` take the slice as a type parameter, so a slice held in an `any` value is not accepted. Equal elements end up in the same order as in Go. |
| `math` | `Abs`, `Floor`, `Ceil`, `Round`, `RoundToEven`, `Sqrt`, `Cbrt`, `Pow`, `Log`, `Log2`, `Log10`, `Log1p`, `Sin`, `Cos`, `Tan`, `Atan`, `Atan2`, `Asin`, `Acos`, `Sinh`, `Cosh`, `Tanh`, `Exp`, `Exp2`, `Expm1`, `Trunc`, `Hypot`, `Signbit`, `Copysign`, `Dim`, `Remainder`, `Mod`, `Modf`, `Frexp`, `Ldexp`, `Nextafter`, `Nextafter32`, `FMA`, `Float64bits`, `Float64frombits`, `Float32bits`, `Float32frombits`, `Min`, `Max`, `Inf`, `IsNaN`, `IsInf`, `NaN` + constants |
| `math/rand` | `Intn`, `Float64`, `Float32`, `Int`, `Int63`, `Int63n`, `Int31`, `Int31n`, `Uint32`, `Uint64`, `Shuffle`, `Perm`, `Read`, `Seed` (does nothing), `Rand`, `Source`, `New`, `NewSource` |
| `math/bits` | `LeadingZeros*`, `TrailingZeros*`, `OnesCount*`, `RotateLeft*`, `Reverse*`, `ReverseBytes*`, `Len*`, `Add*`, `Sub*`, `Mul*`, `Div*`, `Rem*`, `UintSize`; in JavaScript a `uint` argument is exact only below 2⁵³, so use the `*64` forms for wider values |
| `errors` | `New`, `Is`, `Unwrap`, `As`, `Join`, `ErrUnsupported` — custom error types via interface satisfaction. `Is` follows `Unwrap() error` and `Unwrap() []error`, so wrapped errors from `fmt.Errorf` with several `%w` verbs and `Join` results match; `Unwrap` calls only `Unwrap() error`; in `wasm` and `both` packages `As` follows only `Unwrap() error` chains. |
| `time` | `Now` → `time.Time`, `Since`, `Sleep` (JS-only), `Parse`, `ParseDuration`, `Unix`, `UnixMilli`, `UnixMicro`, `Date`, `FixedZone`; **`time.Duration`** methods: `Seconds`, `Milliseconds`, `Microseconds`, `Nanoseconds`, `Minutes`, `Hours`, `Truncate`, `Round`, `Abs`, `String`; **`time.Time`** methods: `Format`, `String`, `Year`, `Month`, `Day`, `YearDay`, `ISOWeek`, `Clock`, `Date`, `Hour`, `Minute`, `Second`, `Weekday`, `Unix`, `UnixMilli`, `UnixNano`, `Nanosecond`, `UTC`, `Local`, `In`, `Location`, `Zone`, `IsZero`, `Add`, `AddDate`, `Sub`, `Before`, `After`, `Equal`, `Compare`, `Truncate`, `Round`, `MarshalJSON`, `UnmarshalJSON`, `MarshalText`, `UnmarshalText`; layout, duration, month, and weekday constants. Times have nanosecond precision and the zero `Time` is January 1, year 1 UTC. `Local` is the host's time zone |
| `html` | `EscapeString`, `UnescapeString` (unescapes numeric references, the Latin-1 names, `amp`, `lt`, `gt`, `quot`, `apos` and a few common symbols such as `euro` and `hellip`) |
| `cmp` | `Ordered`, `Compare`, `Less`, `Or` |
| `iter` | `Seq`, `Seq2` — range over them with `for v := range seq`. `Pull` and `Pull2` require coroutines and report `requires coroutines; out of scope (no runtime)`. |
| `maps` | `Clone`, `Copy`, `Equal`, `EqualFunc`, `DeleteFunc`, `All`, `Keys`, `Values`, `Insert`, `Collect`. `Keys` and `Values` return `iter.Seq`, as in Go 1.23: use `slices.Collect(maps.Keys(m))` or `slices.Sorted(maps.Keys(m))` for a slice. |
| `slices` | `Contains`, `ContainsFunc`, `Index`, `IndexFunc`, `BinarySearch`, `BinarySearchFunc`, `Equal`, `EqualFunc`, `Compare`, `CompareFunc`, `Sort`, `SortFunc`, `SortStableFunc`, `IsSorted`, `IsSortedFunc`, `Reverse`, `Max`, `Min`, `MaxFunc`, `MinFunc`, `Clone`, `Compact`, `CompactFunc`, `Concat`, `Delete`, `DeleteFunc`, `Insert`, `Replace`, `Grow`, `Clip`, `Repeat`, `All`, `Values`, `Backward`, `Collect`, `AppendSeq`, `Sorted`, `SortedFunc`, `SortedStableFunc`, `Chunk`. Functions that return a slice (`Insert`, `Delete`, `Clone`, `Compact`, `Grow`, `Repeat`, …) keep a named slice type. |
| `regexp` | `MustCompile`, `Compile`, `MatchString`, `QuoteMeta`; **`*Regexp`** methods: `MatchString`, `FindString`, `FindStringIndex`, `FindAllString`, `FindStringSubmatch`, `FindAllStringSubmatch`, `ReplaceAllString`, `ReplaceAllLiteralString`, `ReplaceAllStringFunc`, `Split`, `String`. Patterns use JavaScript `RegExp` syntax and indexes count UTF-16 units; `$1` and `$&` expand in `ReplaceAllString`, and `Split` keeps captured groups. Inline flags (`(?i)`, `(?m)`, `(?s)`) are extracted automatically into the JS `RegExp` constructor. A pattern the engine rejects makes `Compile` return an error and `MustCompile` panic. |
| `unicode`, `utf8` | `unicode`: `IsLetter`, `IsDigit`, `IsSpace`, `IsUpper`, `IsLower`, `IsPunct`, `IsControl`, `IsPrint`, `IsGraphic`, `ToUpper`, `ToLower`, `ToTitle`, `SimpleFold`. Range tables (`RangeTable`, `unicode.Is`, `unicode.In`, the category tables) are not supported. `unicode/utf8`: `RuneCount*`, `RuneLen`, `RuneStart`, `Valid*`, `DecodeRune*`, `DecodeLastRune*`, `EncodeRune`, `AppendRune`, `FullRune*`, constants. The `*InString` functions decode code points but report widths in UTF-16 code units, so `s = s[size:]` walks a string; byte widths come from the `[]byte` functions. |
| `path`, `path/filepath` | `Base`, `Dir`, `Ext`, `Join`, `Clean`, `IsAbs`, `Split`, `Match` |
| `os` | `File` (`Write`, `WriteString`, `Read`, `Close`), `Stdout`, `Stderr`, `Stdin`, `Exit`, `Getenv`, `Setenv`, `Args` (always empty); `Stdin` is always at end of input; under Node, `Stderr` writes to the process's standard error |
| `io` | `Reader`, `Writer`, `ReadWriter`, `Closer`, `ReadCloser`, `WriteCloser`, `ReadWriteCloser`, `Seeker`, `ReadSeeker`, `WriteSeeker`, `ReadWriteSeeker`, `ReaderFrom`, `WriterTo`, `ReaderAt`, `WriterAt`, `ByteReader`, `ByteScanner`, `ByteWriter`, `RuneReader`, `RuneScanner`, `StringWriter`; `ReadAll`, `ReadFull`, `ReadAtLeast`, `WriteString`, `Copy`, `CopyN`, `CopyBuffer`, `LimitReader`, `NewSectionReader`, `TeeReader`, `MultiReader`, `MultiWriter`, `NopCloser`, `Discard`, `EOF`, `ErrUnexpectedEOF`, `ErrShortWrite`, `ErrShortBuffer`, `ErrNoProgress`, `SeekStart`, `SeekCurrent`, `SeekEnd`; `LimitedReader`, `SectionReader`. `fmt.Fprint*` accepts any value with a `Write([]byte) (int, error)` method. |
| `sync` | `Locker`, `Mutex`, `RWMutex`, `Once`, `WaitGroup`, `OnceFunc`, `OnceValue`, `OnceValues`; no `sync.Cond` |
| `hash`, `crypto/*` | `hash`: `Hash`, `Hash32`, `Hash64`. `crypto/rand`: `Reader`, `Read`. `crypto/sha256`: `New`, `New224`, `Sum256`, `Sum224`, `Size`, `Size224`, `BlockSize`; the digest is a `hash.Hash` |
| `encoding/binary`, `hex`, `base64` | `encoding/binary`: `LittleEndian`, `BigEndian`, `ByteOrder`, `AppendByteOrder`, `Uvarint`/`Varint` and their `Put*`, `Append*` and `Read*` forms, `MaxVarintLen*`; no `NativeEndian`, `binary.Append`, `Encode`, `Decode`, or the reflection-based `Read`, `Write` and `Size`. `encoding/hex`: `EncodeToString`, `DecodeString`, `EncodedLen`, `DecodedLen`, `Encode`, `Decode`, `AppendEncode`, `AppendDecode`, `ErrLength`, `InvalidByteError`; no `Dump` or `NewEncoder`/`NewDecoder`. `encoding/base64`: `StdEncoding`, `URLEncoding`, `RawStdEncoding`, `RawURLEncoding`, `NewEncoding`, `StdPadding`, `NoPadding`, `CorruptInputError`, `*Encoding` methods (`Encode*`, `Decode*`, `Append*`, `WithPadding`); no `Strict`, `NewEncoder` or `NewDecoder` |
| `encoding/json` | `Marshal`, `MarshalIndent`, `Unmarshal`, `Valid`, `RawMessage` (with `MarshalJSON`, `UnmarshalJSON`), `Number`, `Compact`, `Indent`, `HTMLEscape`, `Encoder` (`NewEncoder`, `Encode`, `SetIndent`, `SetEscapeHTML`), `Decoder` (`NewDecoder`, `Decode`, `Buffered`, `More`, `UseNumber`, `DisallowUnknownFields`, `InputOffset`), and typed error values (`*SyntaxError`, `*UnmarshalTypeError`, `*InvalidUnmarshalError`, `*UnsupportedTypeError`, `*UnsupportedValueError`, `*MarshalerError`) — codecs generated per type at compile time from `json` struct tags (`omitempty`, `string`, `-`, embedded-field promotion) on both `js` and `wasm`/`both` backends; works under an import alias; call `Marshal`, `MarshalIndent` and `Unmarshal` directly, not as values; calls `MarshalJSON`/`UnmarshalJSON` methods (see [compatibility notes](go-compatibility.md)). |
| `gom` | Browser-native declarative DOM component library. **Types**: `Node` (interface with `Mount(parent any, refs any)`), `NodeFunc`, `Group`. **Core**: `El(tag, children...)`, `Text(s)`, `Mount(sel, node[, refs])`, `MountTo(sel, node[, refs])` — the optional `refs map[string]any` receives elements marked `ref="name"` in `.templ` templates. **Attributes**: `Attr`, `Class`, `Href`, `Type`, `Src`, `Placeholder`, `DataAttr`, `Style`, `For`, `Name`, `Value`, `Target`, `Rel`, `Alt`, `Title`, `Draggable`, `Role`, `AriaLabel`, `StyleAttr`; boolean: `Disabled`, `Checked`, `Selected`, `Readonly`. **Logic**: `If(cond, node)`, `Map(slice, fn)`. **Signals**: `NewSignal(v)` returns a `*Signal[T]` (`Get`, `Set`, `Subscribe`), `NewComputed(fn)` a `*Computed[T]` derived from other signals (`Get`, `Subscribe`), and `Effect(fn)` runs `fn` again whenever a signal it read changes and returns the function that stops it; `.templ` text and attributes that read a signal update in place ([details](compilation-mapping.md#signals-in-templ)). **Elements**: full HTML element set (`Div`, `Span`, `Button`, `Input`, `Ul`, `Li`, `Table`, `Form`, `Img`, `A`, `H1`–`H6`, …) |
| `gofront/shared` | Fixed-size linear-memory buffers for zero-copy JS↔WASM sharing (`Float32`, `Float64`, `Int8`, `Int16`, `Int32`, `Uint8`, `Uint16`, `Uint32` via `shared.NewXxx(n)` and `.Subarray(lo, hi)`). Lowered to plain TypedArrays in `--js-only` builds. See the [hybrid guide](hybrid-wasm.md#shared-linear-memory-buffers-gofrontshared). |
| `gofront/simd` (experimental) | `F32x4` 4-lane `float32` vector: `F32x4{a, b, c, d}`, `Splat`, `NewF32x4`, `Add`, `Sub`, `Mul`, `Div`, `Min`, `Max`, `MulAdd`, `Neg`, `Abs`, `Sqrt`, `Floor`, `Ceil`, `Trunc`, `RoundToEven`, `Dot3`, `Dot4`, `Sum`, `Lane`, `WithLane`, `Swizzle` (constant lane indexes), `Shuffle`; comparisons returning `Mask32x4` (`And`, `Or`, `Xor`, `AndNot`, `Not`, `Any`, `All`, `Bits`, `Lane`) and `Select`; `LoadF32x4`/`StoreF32x4` on `shared.Float32`, `LoadF32x4Slice`/`StoreF32x4Slice` on `[]float32`, and `Pad4`. WASM `v128` in `wasm` packages, `Math.fround` arrays in `js`. See the [hybrid guide](hybrid-wasm.md#wasm-simd-gofrontsimd). |
| `testing` | **`testing.T`**: `Error`, `Errorf`, `Fatal`, `Fatalf`, `Fail`, `Failed`, `FailNow`, `Log`, `Logf`, `Skip`, `Skipf`, `Skipped`, `Helper`, `Run`, `Name`, `Cleanup`, `Setenv`, `Context`, `Deadline`, `Parallel`. **`testing.B`**: `N`, `Loop`, `ResetTimer`, `StartTimer`, `StopTimer`, `Elapsed`, `ReportAllocs`, `ReportMetric`, `SetBytes`, `Run`. **`testing.M`** (`TestMain(m *testing.M)` with `m.Run()`) and **`testing.TB`** interface. **Package functions**: `Short()`, `Verbose()`, `Testing()`, `Benchmark`. In `js` packages a test or subtest may be an `async func`. Run via `gofront test` (and `gofront test -bench`). |

### Packages & imports

| Feature | Status |
|---|---|
| Multi-file packages | ✓ |
| Cross-package imports | ✓ |
| Import aliases (`import m "./pkg"`) | ✓ |
| Side-effect imports (`import _ "pkg"`) | ✓ |
| Dot imports (`import . "pkg"`) | ✓ |
| Unused import detection | ✓ |
| External `.d.ts` types | ✓ — TypeScript tuple returns map to Go multi-value results (`state, setState := useState(0)`); rest parameters become variadic |
| npm package type resolution | ✓ |
| `.templ` files in packages | ✓ — mix `.go` and `.templ` files freely; templ components and `css` declarations visible across the whole package |
| `//go:embed` directives | ✓ — embed files and directory trees into a `string`, `[]byte` or `embed.FS` variable at build time <!-- no-fixture: needs data files next to the source; see test/unit/compiler/embed-manifest.test.js --> |
| `//gofront:target` directives | ✓ — per-package `js` / `wasm` / `both` targets; see the [hybrid guide](hybrid-wasm.md) |

### `.templ` templates

| Feature | Status |
|---|---|
| `templ Name(params) { <html/> }` components | ✓ — compile to direct `createElement` calls; return a `gom.Node` |
| `{ expr }` interpolation, `attr={ expr }`, `attr?={ bool }` | ✓ — `attr?=` needs a `bool` |
| `{ sig.Get() }`, `{ sig }`, `class={ sig }`, `attr?={ boolSig }` with a `gom.Signal` or `gom.Computed` | ✓ — the text or attribute updates in place when the signal is `Set`; `if`, `for`, `switch` and component arguments are read once, when the component mounts |
| `@Component(args)`, `@templ.Raw(html)` | ✓ |
| `{ name... }` for a variadic `gom.Node` parameter (`children ...gom.Node` or any other name) | ✓ — a nil spread mounts nothing |
| `if` / `else if` / `else`, `switch` inside bodies | ✓ — including a `switch` without a tag, whose cases are conditions |
| `for` inside bodies | ✓ — every Go form: three-clause and condition loops, `for range x`, and `range` over slices, arrays, maps, strings and integers, with or without index and value variables |
| Type checking | ✓ — Go expressions in templ bodies are checked like Go code (undefined names, mismatched types, unused loop variables); a malformed expression or `for` header fails the build |
| `css Name() { … }` scoped styles | ✓ — class `gfc_<name>_<hash>`, injected into `<head>` once; nested `&`, media queries and keyframes supported |
| `ref="name"` element capture | ✓ — stripped from output; populated into the `refs` map passed to `gom.Mount`/`gom.MountTo`; forwarded through nested `@Component()` calls |
| SVG elements | ✓ — created in the SVG namespace, `class` set via `setAttribute` |

---

