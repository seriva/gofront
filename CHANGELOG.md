# Changelog

All notable changes to this project will be documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.0.0/)
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html)

## [Unreleased]

### Changed
- **Breaking:** `print` and `println` of a struct or an array no longer compile, as in Go: print the value's fields or use `fmt.Println`.
- **Breaking:** `simd.` and `shared.` now require an import of `gofront/simd` or `gofront/shared`: the names were bound in every file without one, so code that used them without an import compiled; they are now undefined names, as in Go, including their types (`simd.F32x4`, `shared.Float32`). Add `import "gofront/simd"` or `import "gofront/shared"` to each file that uses them; an alias (`import s "gofront/simd"`) binds the name the alias gives.
- **Breaking:** GoFront now needs Node.js 22.13 or newer, and building WebAssembly packages needs Node.js 25 or newer, because the backend's exception handling needs the WebAssembly engine Node 25 ships: builds on Node 22 and 24 now stop with `building wasm packages requires Node 25+` instead of an internal error. Node 20 users stay on GoFront 2.2; upgrade Node.js, or build with `--js-only` to run the JavaScript backend.
- **Breaking:** `simd` `Lane`, `WithLane`, `Swizzle` and `Shuffle` must now be called directly on every target, because their lane indexes have to be constants: using one as a value (`f := v.Lane`, `sh := simd.Shuffle`) or a method expression (`simd.F32x4.Lane`) is now a compile error, where it used to build on JavaScript and could crash or miscompile WebAssembly builds. Wrap the call in a function literal, such as `func(a, b simd.F32x4) simd.F32x4 { return simd.Shuffle(a, b, 0, 1, 4, 5) }`, where you need a function value.
- **Breaking:** Legacy octal literals containing the digit `8` or `9` (`08`, `0_8`) no longer compile, as in Go: they used to compile and were read as decimal. They now fail with `invalid digit '8' in octal literal`; write the value without the leading zero, or in a `0o`, `0x` or `0b` literal.
- **Breaking:** Declarations now follow Go's rules: `main` and `init` take no arguments, return nothing and take no type parameters (`init` is not a value you can call or pass), a `...` parameter must come last, a type may not contain itself through a field or array element, a field and a method may not share a name, an embedded field may not be a pointer to an interface, and a generic type must be instantiated before use. Code Go itself rejects no longer compiles: where it used to build or crash the compiler, it now fails with Go's message at the offending line.
- **Breaking:** Go's statement, constant-index and map-literal rules are now enforced, as in Go: a `fallthrough` must be the last statement of a non-final `switch` case, a type switch rejects duplicate cases, a bare `return` in a function with named results is rejected when an inner declaration shadows a result, a constant index, slice bound or `make` size must be a non-negative integer representable as `int` and in range, with slice bounds ordered `lo <= hi <= max`, and every map literal element must have a key. Code Go itself rejects no longer compiles: where it used to build or crash the compiler, it now fails with Go's message at the offending line.
- **Breaking:** the CLI now rejects unknown flags and flags missing their value, as Go's tools do: `gofront build --bogus`, `gofront test src -run` and `gofront main.go -o` used to exit 0 and ignore the flag (`-o` without a value wrote the bundle to stdout), and `gofront init --zzz n` used to scaffold a project in a directory named `--zzz`. They now print `flag provided but not defined: -x` or `flag needs an argument: -o`, the command's usage line, and exit 2; drop the unknown flag or give the value it needs.
- **Duplicate declarations rejected**: the type checker now rejects programs that repeat a name — within a short variable declaration, `range` header, function or interface parameter and named-return list, type-parameter list, struct field list, receiver method set, or package-level declaration — as well as non-function `init` declarations. Shadowing in a new scope, blank `_` names, and multiple `init` functions stay valid.
- **Faster WebAssembly builds**: builds and `gofront dev` rebuilds of projects with `wasm` packages are faster: the standard library code a program uses is no longer copied in full and analysed twice on every build, and the compiler's AST traversals are leaner. There are no language or CLI changes.
- **Faster builds and checks**: cold builds are about 10% faster and `gofront check` about 15–20% faster, because the compiler now type-checks each standard-library package once per build and `gofront check` no longer generates the standard library's JavaScript, which it discards. There are no language or CLI changes.
- **Faster production builds**: `gofront build` is about 20% faster on large apps: the minifier now assembles its output in one pass instead of rebuilding the whole output after every string token.
- **Faster command startup**: every `gofront` command, `--version` included, starts about 30 ms sooner: the WebAssembly backend and the dev-server, test-runner, vendor and PWA modules now load only when the command that needs them runs.

### Fixed
- **More valid Go compiles and runs across JavaScript and WebAssembly**: package-level `simd` globals, pointers to `gofront/shared` buffers, `main` and underscore-named function values, named-vs-unnamed struct comparisons, local packages named `simd` or `shared`, `print`/`println` of references, slices, maps, funcs, complex numbers and interfaces, values of type `any` crossing between JavaScript and WebAssembly (scalars, structs, pointers, slices, maps and nil sentinels), JSON decoded into `any` (including `UseNumber`), JS argument copies through unresolvable or cross-package callees, untyped constants in `real`/`imag`, and `(*error)(x)` conversions now match Go on every target. Invalid `min`/`max` over `comparable` and non-error `errors.As` targets now report compile errors at the call instead of failing later.
- **`simd` and `shared` members as values**: `gofront/simd` and `gofront/shared` functions, method values (`f := v.Add`, `b := buf.Subarray`) and method expressions (`simd.F32x4.Add`, `shared.Float32.Subarray`), other than the constant-lane `simd` members (`Lane`, `WithLane`, `Swizzle`, `Shuffle`), now work the same on JavaScript and WebAssembly, where they used to crash or fail to compile on one target Calling a `simd` method through a pointer (`p.Add(v)`, `p.Lane(1)`) and passing a multi-value call's results to a `simd` or `shared` member (`simd.NewF32x4(quad())`, `buf.Subarray(bounds())`) also work on both targets now. A `shared.New*` constructor used as a value follows the same rule as a call: it is accepted only in a package-level var initializer or `init()`.
- **Function literals assigned to `_`**: `_ = func() {}` now compiles on JavaScript, where it produced invalid output.
- **More valid Go across JavaScript and WebAssembly**: embedded and by-value structs, generic struct literals, typed-array wrapping, argument aliasing, templ handlers, and cross-package `encoding/json` decoding into `any` now work across JavaScript and WebAssembly. Type-parameter `nil` switches, `*[N]T` indexing and slicing, `value` fields and methods on pointers, and `.d.ts` type-and-value names also resolve as expected.
- **`range` over a shared buffer with captured loop variables**: a `range` loop over a `gofront/shared` buffer now compiles on WebAssembly when a closure captures its loop variables, whether they are declared by the loop (`:=`) or before it (`=`), where it used to produce an invalid module. As in Go, each iteration's closures keep their own `:=` variable, and closures that capture a `=` variable see each value the loop assigns.
- **Legacy octal and leading-zero literals match Go on every target**: `017`, `00`, `08.5`, `09e2` and `017i` now print the values Go gives them — `15`, `0`, `8.5`, `900` and `17i` — where JavaScript bundles used to fail to load on them, and array lengths such as `[010]int` are now 8, as in Go.
- **Empty statements compile**: `;` is now allowed wherever Go allows it — as a statement in a block or case body, and as the empty init of an `if`, `for` or `switch` — where it used to be a syntax error.
- **Blank `_` functions, methods and struct fields now behave as Go on every target**: `func _()` and methods named `_` compile and run where two of them used to fail to compile or crash the WebAssembly build, and a blank struct field holds its zero value, so such a struct prints, compares with `==`, keys a map and is compared inside an `any` the way Go does. A literal element written for a blank field is still evaluated for its side effects, as in Go.
- **Conversions of large constants to float and complex types keep the exact value on WebAssembly**: `float64(1<<64)`, `complex128(1<<64)` and a named float conversion such as `F(1<<64)` now print the value Go gives them, where WebAssembly used to print `0` or a rounded number; JavaScript already did.
- **`defer` inside a range-over-func loop works on WebAssembly**: the deferred call runs when the enclosing function returns, in LIFO order, and `yield` returns `true`, so the loop runs to completion. Previously each deferred call ran when its yield call returned, which cut the loop short after the first element, lost the body's `return` value, and left `break`, named results and `recover` wrong.
- **Legacy `--emit-wat` and `--no-natives` now work**: `gofront <input> --emit-wat` writes `app.wat` next to the output, and `--no-natives` runs the Go bodies of standard-library functions instead of the host fast paths, as the usage guide documents; both were silently ignored before.
- **WebAssembly package variables stay current across JavaScript**: exported variables of a `wasm` package now read and write live from JavaScript instead of being a load-time snapshot; handwritten JavaScript gets `getX()`/`setX()` accessors for live access, and the plain exported binding stays the documented load-time value.
- **WebAssembly handles compare by identity and named non-struct types reach JavaScript**: a value holding a WebAssembly handle now compares by the object it holds, so two handles are equal only when they wrap the same object, inside structs, arrays and `any` alike; a method on a named `int`, `string`, slice or func type in a `wasm` package can now be called from a JavaScript package.
- **Errors and panic values keep their type across the WebAssembly facade**: an error crossing from a `wasm` package to JavaScript carries its `Unwrap` chain and its concrete type, so `errors.Is`, `errors.Unwrap` and `errors.As` behave as in Go, including through `%w` wrapping and `errors.Join`; a `panic` value reaching JavaScript's `recover()` keeps its type too — an error, a plain number, a bool, or a struct — so type assertions on it succeed as in Go, where previously both arrived as a plain message.
- **`gofront test` runs `Example` functions and external `_test` packages**: an example ending with a `// Output:` or `// Unordered output:` comment is now run and its output compared with the comment, as `go test` does, and `-run` selects example names too. An example without such a comment is compiled but not run. A `package foo_test` file in `foo`'s directory now compiles as an external test package that imports the package under test, and its tests and examples run alongside the package's internal tests, where the directory used to fail with a mixed-package error.

## [2.2.0] - 2026-12-11

GoFront 2.2 closes the correctness gaps left after 2.0 and 2.1: valid Go that failed to compile or run correctly on JavaScript or WebAssembly now behaves as Go does, and builds are faster and use less memory. The **Breaking** entry below makes comparing an uncomparable function panic, as Go does.

### Changed
- **Breaking:** comparing a browser function held in an `any` or interface with `==`, `!=` or a `switch` case now panics as Go does for uncomparable func values; compare the function with `nil` or keep the original reference instead (see the compatibility table in the Go compatibility guide).
- **Faster, leaner builds**: WebAssembly output is encoded with far less memory on large builds and large embedded assets, `math.Float64bits` and the other float-bit functions and `crypto/rand` no longer allocate on every call in generated JavaScript, and cached packages are no longer copied before each emit. There are no language or CLI changes.

### Fixed
- **Elided pointer literals on JavaScript**: `[]*T{{eval: 1}}` and the map, array and nested forms now keep fields named like JavaScript reserved words (`eval`, `undefined`) instead of reading them back as zero.
- **Generic slices on JavaScript**: a `[]byte`, `[]int16` or similar slice that generic code builds with `make`, `append` or a slice literal (including the results of `slices.Repeat`, `slices.Grow`, `slices.Concat` and `slices.Collect`), and a literal of a named slice type with methods, now wraps values like Go. `copy` and `append(dst, src...)` over generic slices of structs or arrays now copy the elements instead of sharing them.
- **Whole-array stores, `range` over array pointers and map `++`**: storing a whole array or struct into a field or element reached through a pointer or slice (from any package or generic code) or into a package-level variable now writes into the existing value, so slices and pointers taken earlier see it while values passed to functions or methods and the old elements of a slice that `append` grew keep their own copies, and `range` over a `*[N]T` reads the live array, while ranging a nil one without a value variable runs N times, on JavaScript and WebAssembly. `m[k]++` and `m[k]--` wrap to the element type in `both` packages, and an `=` or `op=` assignment through a nil struct or array pointer (including one returned by a call, a map field, and `for`, `if` and `switch` clauses) now runs the calls in its indexes and right-hand side before the nil panic.
- **Browser functions and objects on JavaScript**: a browser function stored in a variable now stays a browser call or becomes a Go call by the variable it is assigned from, even when an inner block reuses a name, a slice of variadic browser functions passed to Go code (including generic code) receives its arguments as a list, `NS.fn = f` on a declared method no longer fails to compile, comparing browser functions held in interfaces panics as Go does for functions, and a map keyed by a declared browser object type keeps distinct objects distinct.
- **Package-cache keys and compiler internals**: two different packages can no longer end up with the same package-cache key, and the compiler's internal state, cache immutability, memory use and WebAssembly emitter structure are hardened; there are no language or CLI changes.
- **JavaScript slices of structs and 64-bit constants**: `make` no longer gives every element of a slice of anonymous structs or of struct arrays one shared value, and 64-bit integers written with a float constant such as `1.0`, `1e3` or `-1.0` no longer crash at run time.
- **`.d.ts` declaration merging**: a name a `.d.ts` file declares as both a type and a value, such as `type mat4` plus `namespace mat4`, `interface Foo` plus `const Foo`, or a namespace next to a class, function or enum, now merges as in TypeScript, so the type, the value and the namespace's own types (`mat4.Opts`) are all usable, including when two imported `.d.ts` files declare it. Two declarations of the same kind still keep only the later one; see the declaration-merging table in the usage guide.
- **Methods versus embedded fields on JavaScript**: a method declared on a struct, or promoted from a shallower embedded struct, now wins over a field of the same name in a struct it embeds, as in Go, including in generic structs, assignments, comparisons and conversions; the field stays reachable through the embedded struct (`o.HasF.Get`).
- **Non-ASCII exports from `wasm` packages**: Go names that start with a non-ASCII uppercase letter, such as `Über`, are now exported from `wasm` packages and reachable from JavaScript, as in Go.
- **`--emit-wat` output**: `app.wat` now shows the heap type of every `ref.null` instruction (`ref.null any`, `ref.null extern`, or the struct type), matching what `app.wasm` contains.
- **Embedded structs on JavaScript and across the WebAssembly boundary**: a struct that embeds another struct now compares equal and finds the same map entry however it was built, changed or passed through a `wasm` package, and a keyed literal evaluates the embedded value once, as in Go. A struct with fields after an embedded struct keeps them when JavaScript builds it from a `wasm` or `both` package, and JavaScript type assertions to an interface now accept `wasm` structs whose methods come from an embedded type.
- **Unexported array fields of `wasm` structs passed as `null`**: when JavaScript passes `null` for a `wasm` struct parameter, the zero struct's unexported array fields now have their declared length instead of trapping with an out-of-bounds error on first use.
- **Local names that match an imported package or its members**: a local variable, parameter or function named like an imported package (`a`) or one of its variables and functions (`X`, `Get`, `Map`) no longer hides the package or that member, so `a.X` and `a.Get()` reach the package on JavaScript and WebAssembly, in closures and deferred calls too, and generic functions that use such a member beside a same-named local of type-parameter type read the right value.
- **Local names in generic code on JavaScript**: a local, variable or parameter of type-parameter type named `true`, `yield` or the like now reads back as itself, and a type parameter named like a basic type (`func F[int32 any]`) no longer makes `[]int32{x}`, `make([]int32, n)` or `[1]int32{x}` allocate a typed array. `var a, ok = m[a]` and `var a, b I = f()` inside a block that shadows `a` now read the outer `a`, and the latter boxes each result for the interface.
- **Struct methods named `toString` on JavaScript**: such a method now runs as written on an empty struct, where it used to return `{}`, and on a nil pointer called through an interface, where it used to skip its nil check.
- **Same-named variables where one has its address taken on JavaScript**: a variable whose address is taken no longer changes how another variable of the same name is compiled, so a `range` variable or block variable that shares a name with an address-taken variable, including in the range expression itself (`for _, v := range ps[v:]`), now matches Go. A variadic parameter whose address is taken (`p := &xs`) now reads its arguments instead of an empty slice.

## [2.1.0] - 2026-12-08

GoFront 2.1 fixes the correctness gaps found after 2.0: valid Go that failed to parse, compile or run correctly on JavaScript or WebAssembly now behaves as Go does. The **Breaking** entries below only reject code that Go itself rejects; the error message names the line to fix.

### Changed
- **Breaking:** Like Go, a variable that is only assigned and never read, a `defer` of a builtin that only computes a value, and `break` or `continue` to the outer label of stacked labels are now compile errors. Read or remove the variable, drop the `defer` or use the result, and branch to the innermost label.
- **Breaking:** Like Go, a variable, parameter, result, constant or function that shadows a type is no longer accepted where the type is meant (`int := 1; var x int` is `int (local variable) is not a type`, also in `Box[int]`), nor as a conversion or builtin in an array length (`const len = 1; type A [len("abc")]int`). A name declared twice in one block is an error too, including a parameter and a result of the same name, `var x, x`, and a local `var`, `const` or `type` that repeats a name of its block; rename the value or the type, or move the declaration into an inner block.
- **Breaking:** Like Go, a package-level function, type, variable or constant whose name is also an import name in any file of the package (`import "strings"` in one file, `func strings()` in another) is now a compile error at the declaration. Rename the declaration or the import alias.
- **Breaking:** Like Go, type arguments must satisfy their constraints exactly: a type other than the one a constraint such as `[T X]` or `[U []T]` names, a type parameter whose constraint allows more types than the callee's, a type parameter used as a constraint or union term (`[T T]`, `[T ~int | T]`), arguments that infer different types for one type parameter (`put(m, &S{})` with `m` an `any`), and comparing a type parameter with an interface it does not implement (`a == err`) or ordering it against one (`a < b`) are now compile errors. Satisfy the constraint, pass arguments of one type or explicit type arguments, and don't use a type parameter as a constraint.
- **Breaking:** Like Go, two distinct defined pointer types (`type P1 *int; type P2 P1`) are no longer assignable to each other, and an interface with methods can no longer be one term of a union (`interface{ error | int }`). Convert explicitly (`P2(a)`) or drop the methods from the union.

### Fixed
- **Type names and `.d.ts` values in `fmt`, panics and JSON**: `%T`, `%v`, panic messages and JSON errors now name types as Go does in many more cases, including anonymous structs and interfaces, defined func types, `bytes.Buffer`, types that collide with another package's or a dot import, and another package's types held in an `any` or `error`, instead of printing `<nil>`, an empty name or failing to compile; on `js`, `%s`, `%d` and `%p` now format a `.d.ts` object as Go formats such a value, and one inside a slice, map, struct or pointer held in an `any` prints as its `toString()` text, a cross-origin object as `[object]`. `encoding/json` now encodes and decodes embedded fields of non-struct type, and `wasm` and `both` packages report a compile error at `json.Marshal(&o)` when a pointer-receiver `MarshalJSON` is promoted from a value-embedded scalar field: embed a pointer to that type instead.
- **Interface literals inside interfaces**: an interface can now embed an interface literal (`type E interface{ interface{ M() } }`) as in Go, instead of treating it as a type-set term.
- **Generic aliases and type-parameter conversions**: an instantiated generic alias now works as a conversion, a method-expression base (`Alias[int].Get(b)`, `(*Alias[int]).Set`) and a type argument, and converting a slice to an array or array pointer works when either side is a type parameter: an array is a copy and a pointer shares the slice's elements, as in Go (WebAssembly packages report the usual array-pointer restriction).
- **Generic methods and type parameters**: methods of a generic type may rename its type parameters or leave them blank (`func (b Box[U]) M() U`, `func (b Box[_]) M()`), a constraint may name another type parameter of its type (`[A any, B interface{ ~[]A }]`), and a constraint method can be called on a field of type `T`. A variadic generic call infers its type argument from every argument (`f(1, 2.5)` is `float64`).
- **Promoted methods on every struct type**: structs declared inside a function, anonymous structs such as `struct{ Num }`, and structs embedding an alias of one (`type A = struct{ Base }`) now get the methods of their embedded fields. Calls, method values and expressions (`(struct{ Num }).Get(s)`), interface assignments, type assertions and switches on these structs work like Go on JavaScript and WebAssembly.
- **Method expressions**: `error.Error(err)` and `f := error.Error` now compile, and deferring a method expression (`defer I.M(i)`, `defer T.M(v)`) now runs like Go on every target instead of failing at run time or compile time.
- **`//go:embed` errors match Go**: a directive that does not start its line is reported as a misplaced compiler directive, empty, `./` and trailing-slash patterns report `invalid pattern syntax`, a pattern with no match reports `no matching files found`, and `ReadFile` of a directory reports `is a directory`.
- **Package loading and rebuilds**: `import "."` and `import ".."` resolve as local packages like `./x`, and `gofront dev` no longer serves a stale build after an edit that keeps a file's size and modification time.
- **Types in a `.d.ts` `declare namespace`**: Go code can now name, convert to and declare variables of a type a namespace holds (`var p N.Point`, `N.Point(x)`), and a type a namespace refers to by its bare name is now checked as that member instead of falling back to `any`.
- **`.templ` text, style and script bodies**: text such as `what if <b>{ x }</b>`, `wait for { x }`, `case study`, or a `case 2:` line inside an element now renders as written instead of failing or hanging the compiler, while `if`, `for` and `switch` still open a block when a `{` follows them on the same line and `case …:`/`default:` still start a branch at the start of a line or after an element in a `switch` body. `<style>` and `<script>` bodies are kept as written, and `case` headers may hold composite literals, slice or map indexes and comments (`case Box[int]{V: 1}.Get():`).
- **A struct field hides a promoted method of the same name**: as in Go, a field named like a method of an embedded type now hides that method, so calling a function-valued field such as `x.Get()` works on JavaScript and WebAssembly and `fmt` no longer formats through the hidden method. Such a type no longer satisfies an interface that needs the method (reported as `… is a field, not a method`), even when JavaScript code receives it from a WebAssembly package, and a `.templ` expression calling the field is no longer treated as a signal read.
- **Constant expressions follow Go more closely**: typed integer constants and `real` or `imag` of typed complex constants work as array lengths, constants can use `len` and `cap` of a package variable declared later (also through `&`, `*`, an index or a field), untyped float constants stay exact under division and far past or below the `float64` range, and an overflowing `float64` or `float32` constant (including typed arithmetic and an operand of `complex`) is a compile error. A slice or array literal with a huge index such as `[]int{1<<40: 1}` now compiles and panics only when it runs, instead of crashing the compiler or wrapping its length, and a literal element that leaves out `&` before a slice, array or map (`[]*[]int{{1}}`) works on every target.
- **Exact Go types in an `any` on JavaScript**: type assertions, type switches, `==` and map keys now tell `complex64` from `complex128`, a defined pointer type from a plain pointer, generic types with different type arguments, and distinct struct, array, pointer and complex values apart as Go does, with NaN never equal to itself and structs that refer to themselves usable as keys. Comparing two values of an uncomparable type in an `any`, or using one as a map key, panics as in Go (a function a `.d.ts` file declares still compares by identity), and `maps.Clone` and generic map lookups keep composite and interface keys while complex keys print and range correctly.
- **Anonymous structs that embed a type**: an anonymous struct embedding another package's type no longer produces JavaScript that fails to load when it is copied, printed from an `any` or bound in a type switch. Copies of anonymous structs with embedded fields made in a type switch or for a function parameter now compare equal to the original with `==` on JavaScript.
- **More valid Go syntax parses**: type parameter lists whose first constraint starts with `*`, `[]`, `map`, `interface{…}`, a parenthesized type or a generic type, instantiations whose type arguments are interface literals, pointer or generic types (also as values such as `f := Mk[int, string]` or `Box[*int].Get`), unnamed generic receivers such as `func (GA[T]) M()`, and parenthesized types such as `func (p (*T)) M()` or `var x (int)` no longer fail. `fns[*p](1)` and `a[i,]` index instead of instantiating, a mistake inside type arguments is reported where it is, and a parenthesized composite literal type such as `(T){…}` or `(Box[int]){…}` reports Go's syntax error.
- **WebAssembly closures, shadowing, receivers, recursive types, pointers, and generic types**: generic functions with local types, shadowed type parameters, colliding package names or imported aliases, closures referencing a shadowed type name, range-over-func loops returning inside a function literal or a function with blank named returns, recursive defined types, structs with multiple blank fields, `var` or multi-value `:=` declarations that shadow an outer variable in their initializer, and address-taken function-typed locals (including pointer-receiver calls) now compile and match Go on WebAssembly. Promoted value-receiver calls, pointers to named arrays in interfaces, method values on type parameters, type assertions on generic interface, function, struct-tag, defined-pointer, and pointer-slice types, `string(...)` conversions of out-of-range 64-bit integers, generic struct- or array-keyed maps, and right-hand-side evaluation before nil checks in pointer-target stores also match Go, and cross-boundary interface errors report clean package-qualified type names.

## [2.0.0] - 2026-11-30

GoFront 2.0 checks programs by the Go specification, so code that 1.x accepted but Go rejects is now a compile error, and browser globals are typed. Every change that can break a 1.x project is listed first under **Changed**, each with what to do; the error messages name the line to fix.

### Added
- **Signals for `gom` and `.templ`**: `gom.NewSignal`, `gom.NewComputed` and `gom.Effect` hold values that notify what depends on them, and `.templ` text and attributes bound to a signal (`{ count.Get() }`, `{ count }`, `class={ cls }`, `disabled?={ busy }`) update in place when it changes, without re-rendering the page ([details](docs/compilation-mapping.md#signals-in-templ)).

- **`//go:embed` for `string`, `[]byte` and `embed.FS`**: a package-level variable under `//go:embed` (with `import _ "embed"`, or `import "embed"` for `embed.FS`) holds the matched files, from single files, globs and directories, on JavaScript and WebAssembly alike, so shaders, templates and data load with no network request. An `embed.FS` reads them with `ReadFile`; `ReadDir` and `Open` are not available ([details](docs/go-compatibility.md#embedding-files-with-goembed)).

- **Faster `gofront dev` rebuilds**: after a save, `gofront dev` re-checks only the edited package and the packages that import something it changed, and `dev` now also rebuilds when an embedded file or a `.d.ts` file changes ([details](docs/usage.md#the-dev-loop)).

- **Typed DOM, Canvas, Fetch, WebSocket and WebGPU**: `import "gofront/dom"` (and `gofront/canvas`, `gofront/fetch`, `gofront/websocket`, `gofront/webgpu`) type-checks elements, events, drawing calls, responses, sockets and GPU objects against the browser's own API, so a misspelled member is a compile error, and `x.(webgpu.Device)` accepts a standard browser device. The packages are for `js` packages only and add nothing to the emitted code.

### Changed
- **Breaking:** Like Go, instantiating a generic type with a type argument that does not satisfy its constraint (`Box[int]{}`), declaring a generic type inside a function, using a dot-imported type where another package's type of the same name is meant, using a non-integer constant as an array or slice literal index (`[2]int{"x": 1}`), and, in `wasm` and `both` packages, taking `&a.X` or calling a pointer method (`lib.Counter.Inc()`) on another package's scalar variable are compile errors. Fix the type argument, move the generic type to package level, convert or correct the value, or update the variable through a function in its own package ([rules](docs/hybrid-wasm.md#pointers-in-wasm-and-both-packages)).
- **Breaking:** `document`, `window`, `fetch`, `console`, `localStorage` and the other browser globals are typed, so a misspelled member is a compile error and reading a property that only a specific element type has (`document.querySelector(".todo-input").value`) needs a type assertion first. Assert the element type (`.(dom.HTMLInputElement)`) and convert numbers (`float64(e.clientX)`, `int(delay)` for a timer) where the compiler points; `Math`, `JSON` and the other ECMAScript built-ins stay dynamic ([migration guide](docs/usage.md#typed-browser-globals)).
- **Breaking:** Like Go, numeric types no longer mix implicitly: `int + float64`, `float64 == int`, `%` or `&` on floats, and passing an `int` as a `float64` argument or assigning it to a `float64` variable are compile errors. Convert where the error points, for example `float64(n)`; these programs used to print wrong values or build a WebAssembly module the browser refused to load ([rules](docs/go-compatibility.md#numeric-operands-need-identical-types)).
- **Breaking:** Like Go, different anonymous struct types, different anonymous interface types, and a local type that shadows an outer type of the same name are no longer assignable to each other. Make the two types identical or convert the value explicitly ([rules](docs/go-compatibility.md#type-identity)).
- **Breaking:** Like Go, a Go `any` value no longer supports arithmetic, `++`, calls, indexing, slicing, `range`, use as a condition, or as an argument to `len`, `append`, `copy`, `min` and similar builtins. Assert its type first (`v.(int) * 2`); ECMAScript built-ins and `.d.ts` values stay dynamic ([rules](docs/go-compatibility.md#go-any-versus-javascript-values)).
- **Breaking:** Like Go, `nil` can no longer be assigned to a number, string, bool or array, and a function can no longer return more values than it declares. Use the zero value, or fix the return statement where the compiler reports it ([rules](docs/go-compatibility.md#nil)).
- **Breaking:** Like Go, `range` over a float (including constants such as `1e3`), bool, struct, interface or `any`, and two iteration variables over an integer, are compile errors. Range over an integer, string, slice, array, map or iterator function, with at most one variable for an integer ([rules](docs/go-compatibility.md#statements-and-assignments)).
- **Breaking:** Like Go, assigning to, taking the address of, or calling a pointer method on something that is not addressable (a string element, a map entry's field, a call result, a constant, an imported package's function) is a compile error. Assign the whole map entry, convert the string to `[]byte`, or store the value in a variable first ([rules](docs/go-compatibility.md#statements-and-assignments)).
- **Breaking:** Like Go, `break` or `continue` with an undefined label, a label that nothing uses, a repeated label, and a statement that computes a value and discards it (`x + 1`, `x == 2`, a function name, `len(s)`) are compile errors. Remove the label or statement, or use the result ([rules](docs/go-compatibility.md#statements-and-assignments)).
- **Breaking:** Like Go, a positional struct literal that omits fields, duplicate integer, float or string `case` constants in a `switch`, and duplicate keys in a map literal are compile errors. List every field or use keyed fields, and remove the duplicate ([rules](docs/go-compatibility.md#literals-and-duplicates)).
- **Breaking:** Like Go, a type assertion or type switch case to a concrete type that can never match the interface (`i.(S)` when `S` lacks a method of `I`) is a compile error. Add the missing method, or assert to a different type ([rules](docs/go-compatibility.md#type-assertions)).
- **Breaking:** Like Go, a generic function used as a value must be instantiated: `f := Id` and `fmt.Println(slices.Reverse)` are compile errors. Write `Id[int]` instead ([rules](docs/go-compatibility.md#generic-functions-as-values)).
- **Breaking:** Like Go, comparing or combining a value with a constant or `nil` of the wrong kind (`s == 'a'`, `n == nil`), untyped `nil` (`x := nil`), and invalid compound or `++`/`--` operations (`f <<= 1`, `s++`) are compile errors instead of miscompiling or failing on WebAssembly. A pointer to a defined empty interface is no longer assignable to `*any`, and a Go `any` is not a `templ` condition; fix each reported line as Go would ([rules](docs/go-compatibility.md#nil)).
- **Breaking:** Like Go, a generic function body is checked against its constraint where it is defined, even if never called: `a % b` with `T ~int | ~float64`, `a + b` with `T any`, or `len(v)` with `T any` are compile errors. Narrow the constraint (for example to `cmp.Ordered`) or convert the operand to `T` ([rules](docs/go-compatibility.md#generic-function-bodies)).
- **Breaking:** Like Go, a type-parameter value converts or assigns only as its type set allows (`var t T = n`, `string(t)` with `T any`), `range` and field access work only through a core type, and a constraint with several union elements or embedded constraints intersects them. Convert through `any(t)`, constrain `T` further, or fix the type argument the compiler points at ([rules](docs/go-compatibility.md#constraints)).
- **Breaking:** Like Go, a builtin called with the wrong number of arguments (`len()`, `delete(m)`) and `min` or `max` over arguments that do not unify (`min(1, "a")`, an `int` with a `float64`) are compile errors instead of crashing the compiler or producing a rejected WebAssembly module. Pass the right arguments or convert one operand ([rules](docs/go-compatibility.md#builtin-argument-counts)).
- **Breaking:** Like Go, a type declared inside a function or block is visible only there, and a type, builtin or package name used as a value (`_ = len`, `fmt.Println(int)`) or a composite literal of a basic type (`int{}`) is a compile error. Declare the type at package level if other functions need it, and call or convert with the name instead ([rules](docs/go-compatibility.md#names-used-as-values)).
- **Breaking:** Like Go, `switch x := v.(type)` is rejected when no clause uses `x`, and `switch _ := v.(type)` has no new variable. Use `x` in a clause or write `switch v.(type)`.
- **Breaking:** Like Go, ordering (`<`) on booleans, pointers, structs or interfaces, `&&`, `||` and `!` on non-booleans, `^` on a non-integer, unary `-` or `+` on a non-number, and comparing an interface with a value that does not implement it are compile errors. Use operands the operator accepts, as in Go ([rules](docs/go-compatibility.md#operators-and-comparisons)).
- **Breaking:** Like Go, shifting a float, string or complex value (including `var f float64 = 1 << s`) and a constant too large for its type (`var f float32 = 1e40`, `for range 1 << 63`) are compile errors. Convert the operand to an integer first, or use a type that can hold the constant ([rules](docs/go-compatibility.md#operators-and-comparisons)).
- **Breaking:** Like Go, assigning between pointer, array, slice, map or function types whose elements differ (`*int` to `*any`, `[]int` to `[]any`) and invalid conversions (`[]MyInt(ints)`, `string(f)` of a float, `bool(n)`, `int(1.5)`, `[]int(array)`) are compile errors. Convert element by element, or use matching types ([rules](docs/go-compatibility.md#operators-and-comparisons)).
- **Breaking:** Like Go, methods on an interface, pointer, predeclared or imported type, a `switch` or `case` whose values cannot be compared, and a map key or `==` operand that holds a slice, map or func (`map[[]int]int`, a struct with a slice field) are compile errors. Declare methods on your own defined type, and compare or key by a comparable value such as a string or an index ([rules](docs/go-compatibility.md#operators-and-comparisons)).
- **Breaking:** Like Go, passing `xs...` to a function that is not variadic, to a builtin other than `append`, or to a type conversion, and passing extra arguments next to a spread (`f(1, 2, xs...)`), are compile errors. Pass the slice itself, or drop the `...` ([rules](docs/go-compatibility.md#builtin-operands)).
- **Breaking:** Like Go, a method or promoted method selected through a defined pointer type (`type P *S`, then `p.Method()`), a field that does not exist, and a field selected on an unnamed pointer to a non-struct (`var p *int; p.Y`) are compile errors. Call the method through the base type (`(*p).Method()`), or fix the field name.
- **Breaking:** Like Go, an import now applies only to the file that declares it, a package exports only the names it declares (never what it imports), an unused import of an npm package is an error, and a type from an npm package named in a WebAssembly package reports a clear error. Add the import to each file that uses the package, remove the ones a file does not use, and import a dependency's package directly rather than through another package.
- **Breaking:** Like Go, a package can no longer use another package's unexported names, types, fields or methods, including positional struct literals that set them and names bound by a dot import, on every target (`util.secret()`, `v.count`, `util.Rec{1, 2}`). Export the name by capitalizing it, or move the code into the package that owns it ([rules](docs/usage.md#visibility-between-packages)); the examples and standard library needed no changes.
- **Breaking:** The built-in `GPUDevice`, `GPUQueue` and `GPUAdapter` types are removed, along with their PascalCase methods (`CreateBuffer`). Import `gofront/webgpu` and use `webgpu.Device`, `webgpu.Queue` and `webgpu.Adapter` with the standard member names (`createBuffer`).
- **Breaking:** Browser and WebGPU parameters and descriptor members that take a list now need a slice of their element type, so write `queue.submit([]webgpu.CommandBuffer{cmd})` and `"targets": []webgpu.ColorTargetState{map[string]any{...}}` instead of `[]any{...}`. Indexing, calling, ranging over, testing, or doing arithmetic on a browser value (`el[0]`, `for range el`, `if el`, `window + 1`) is now a compile error, so use `== nil`, a type assertion or its API.
- **Breaking:** A browser or `.d.ts` type is no longer a value: `fetch.Response{}`, `fetch.Response.clone`, `(*MyEl).id` and a type defined from one are compile errors, and an options object such as `RequestInit{...}` or `webgpu.BufferDescriptor{...}` is now written `map[string]any{...}`. As in Go, an elided `{}` is rejected in a struct field and where its type cannot be a composite literal (a basic, browser, func or interface element, or a pointer to a pointer), and the fields and elements of one under a pointer or type parameter (`[]*T{{a: "x"}}`) are checked like any other literal's, so write `S{t: T{a: 1}}`.
- **Breaking:** Like Go, a type no longer satisfies another package's interface through unexported methods it declares itself (`var _ util.I = Mine{}` where `I` has a method `secret()`). Embed a type from that package instead, or ask the package to export the method ([rules](docs/usage.md#visibility-between-packages)).
- **Breaking:** Calling or referencing a generic function of a `wasm` package from a `js` package (`util.Id(3)`, `util.Id[int]`) is now a compile error instead of a `ReferenceError` when the program runs. Wrap it in a non-generic function inside the `wasm` package, or move it to a `both` package.
- **Breaking:** Like Go, a `const` initialized from something that is not a constant (`const C = f(5)`, a variable, a browser global such as `window.innerWidth`, `len` of a slice, `min` of variables, `[]byte("abc")`, `any(1)`) and `complex(a, b)` with integer, mismatched or type-parameter arguments are compile errors, and `complex` of a type defined from `float32` now gives a `complex64`. Use `var` instead of `const`, and convert `complex` arguments to `float64` or `float32` ([rules](docs/go-compatibility.md#builtin-operands)).
- **Breaking:** Pointer-receiver methods promoted from a value-embedded scalar (`o.Inc()` with `type Outer struct{ Num }`, or `&o` as an interface requiring `Inc`) are now compile errors in `wasm` and `both` packages because WebAssembly cannot point into a scalar struct field. Embed `*Num` instead ([details](docs/hybrid-wasm.md#pointers-in-wasm-and-both-packages)).
- **Compiler errors point at the offending expression**: errors on operators, calls, field selections, indexing, literals and type assertions report a line and column, and `declared and not used` points at the variable. A failure inside the compiler, or a WebAssembly module that would be invalid, stops the build with an `internal compiler error` that links to the issue tracker instead of writing a broken `app.wasm` ([details](docs/go-compatibility.md#internal-compiler-errors)).
- Compile errors now describe your code in Go's words: operands appear as written (`[2]int{…}[0]`), constants show their value (`constant 2 of type float64`), types are spelled out (`struct{X int}`), a value that cannot be assigned reads `cannot use b (variable of type []string) as []int value in argument to append` instead of `Cannot assign []string to []int`, and an operator on an `any` value reads `invalid operation: v * 2 (mismatched types any and untyped int)`. Messages match Go's documentation, so they are easier to search for.
- **Smaller JavaScript bundles**: functions, types, constants, variables and methods that your program never uses are left out of the JavaScript output, and each runtime helper is defined once per bundle, so a `fmt` hello world is about a third smaller. A package without `main` keeps its exported declarations, and code that only a script outside the bundle calls by name is no longer included.

### Fixed
- **Browser windows and stored browser functions**: a cross-origin window held in an `any` (for example `ev.source` or `window.opener`) can be compared, type-asserted, used as a map key and passed to variadic functions without a security error. A browser function used as a Go function value (stored in a typed variable, converted with `func(...any)(console.log)`, or passed to a generic function) now spreads `g(xs...)` into separate arguments, while one handed straight to JavaScript stays the same function.
- **`fmt` prints browser and local `.d.ts` values**: `%T` and `%v` show the real type and value of a browser object, or of a slice, array or map of local `.d.ts` types, whether it is formatted directly, held in an `any` or held in a struct field. Formatting a cross-origin `Window` or a frozen object no longer throws or changes it.
- **Spaces in `.templ` text**: a space between two pieces of inline content on the same line (text, `{ expr }`, `@Comp()`, inline tags, void elements such as `<img>`, and `if`, `for` or `switch` blocks) is kept, so `<p>Clicks: { n } times</p>` renders `Clicks: 0 times` instead of `Clicks:0times`. Line breaks between elements still add no text, and non-breaking spaces stay as written.
- **`gom` signal cleanup**: stopping a `gom.Effect` or `Subscribe` callback from inside a `gom.Computed` it depends on no longer panics.
- **More programs match Go**: arrays and `make` slices of slices (`var a [1][]int`) start out empty on WebAssembly instead of crashing, slices grown by `append` read zero values in their spare capacity (`s[:cap(s)]`), and on JavaScript `(*[N]T)(s)` and `[N]T(s)` conversions, keyed literals of named slices (`Vec{2: "ok"}`), zero values of generic struct aliases, `&a.X` on another package's variable, taking the address of a named result or a map or iterator `range` variable, and shadowing an outer variable with `var` or `const` now behave as in Go instead of failing or throwing a `ReferenceError`.
- **Generic non-struct methods, local type aliases, method expressions, and generic builtins, conversions, `switch` and `&v`**: methods declared on generic non-struct types (`type List[T any] []T`) and on type aliases of local types (`type A = P`), method expressions on interfaces and type parameters (`N.M`, `T.M`), and generic `clear`, `len`, `cap`, `copy`, `append`, `string(t)` and `T(x)` conversions, `switch` on struct or array values, and `&v` of a struct parameter or local now work on JavaScript and WebAssembly. Declaring methods on an alias of an instantiated generic type (`type A = G[int]`) and pointer-to-interface method expressions (`(*N).M`) are compile errors, as in Go.
- **`encoding/json` and `fmt` with types from other local packages**: `json.Unmarshal` into a struct that holds another package's type (including through an import alias, a dot import, or a package that only another package imports), and `fmt.Println`, `%v` and `%T` on an imported generic struct such as `util.Pair[int]`, now work on `js`, `both` and `wasm` instead of failing to build or printing `<nil>`; `%T` names the package as its `package` clause spells it.
- **Local packages that reuse each other's names**: two local packages can now declare the same function, variable, constant, type, `templ` component or `init()`, even two packages named alike in different folders (`p1/util` and `p2/util`), and a function in one package can share a name with a type in another. They build and give Go's output on `js`, `both` and `wasm`, where they used to fail with `Identifier '...' has already been declared`, `cannot link wasm packages`, or silently use the other package's value ([details](docs/usage.md#names-shared-between-packages)).
- **Generic struct of a `wasm` package that it never instantiates**: building one from a `js` package (`util.Box[int]{V: 5}`) now throws a `GoFront: no Box instance` `TypeError` instead of a `ReferenceError`.
- **Dot-importing a type that another local package also declares**: `import . "./util"` now finds a type such as `Map`, `Num` or `Box` when another package declares the same name or it is named like a JavaScript built-in, so `Map(3)`, `Box{V: 2}` and `var b Box[int]` compile and run on `js`, `both` and `wasm` instead of failing as undefined or building an invalid module. This also holds inside `.templ` expressions and in files where a function declares its own type of the same name, which now shadows the imported one only inside that function's block.
- **WebAssembly package variables, `new` of a func type, defined complex types, interfaces in arrays and structs, local types in generic functions, and slice-to-array conversions**: package-level `any`, float and complex variables with literal initializers (`var a any = 1`), `new(F)` for a defined func type, pointers to, arrays of and `any` values holding a defined complex type (`type C complex128`), comparing arrays or structs that hold interfaces or using them as map keys (`map[[2]any]int`), structs, parameters and package variables with anonymous-interface types at any depth (`v.X.M()`), local types in a generic function called with more than one type argument, and `[N]T(s)` now build and give Go's output instead of an invalid-module or internal compiler error. Converting a slice to an array pointer (`(*[N]T)(s)`), which never built in `wasm` and `both` packages, is now a clear compile error there; convert to an array (`[N]T(s)`) instead ([details](docs/hybrid-wasm.md#pointers-in-wasm-and-both-packages)).
- **Typed browser slices, type names and stored functions**: slices of browser and WebGPU values such as `[]webgpu.CommandBuffer` and `[]dom.Node` now type-check, `fmt.Sprintf("%T", el)` and failed type assertions print the real type name (`dom.Element`, `[]dom.Node`) instead of an empty string or `[]interface {}`, and a browser function stored in a variable (`fn := console.log`) keeps its receiver, copies nothing and spreads `fn(xs...)`.
- **Unused imports are checked per file**: an import that is never used in its file is reported even when another file uses a browser global of the same name.
- **Converting to a type from an imported package**: `sub.MyInt(5)` now compiles instead of failing with `No member 'MyInt' in namespace sub`, and a type you dot-import in one file no longer hides your own type of the same name in another file.
- **JavaScript statements with a discarded map literal and `for range` over a string**: `_ = map[string]int{"a": 1}` no longer fails with a syntax error, and `for range s` runs once per character instead of once per UTF-16 unit.
- **WebAssembly comparisons with an interface**: `n == v` and `s != v` with an `int`, `string`, array, pointer, struct or complex value against an interface, and `switch x { case v: }` with an interface `v`, now build and give Go's result instead of an invalid module.
- **WebAssembly type switches and assertions on empty interfaces**: `case interface{}:`, a case naming a defined empty interface (`type B interface{}`), and `x.(interface{})` or `x.(B)` (single-value or comma-ok) now succeed for any non-nil value instead of never matching.
- **Defined pointer types work**: `type P *int`, `type PS *S` and `type PA *[3]int` now build and run: `*p`, `*p = v`, `*p += v`, `*p++`, `p.X` and `p[i]` read and write through the pointer on WebAssembly and JavaScript instead of failing with an invalid module, an internal error or wrong values.
- **WebAssembly packages that name a function, variable, constant or type like a builtin**: `func append(...)`, `var copy = 1`, `const min = 2` or `type make int` in one package no longer break generic or helper code in another linked package, which now keeps calling the real builtin.
- **Complex constants, interface comparisons and tagless `switch` follow Go**: `var n int = 1 + 0i` and `real(c)` of a constant as an array length compile, `switch { case v: }` with an interface `v` holding a bool works, and comparing an interface with a struct or array value is `true` when type and value match. `c++` and `c--` on a complex number also work for variables, fields, map elements and `for` loops on every target.
- **Multi-value calls as builtin arguments:** `min(f())`, `max(f())`, `append(f())` and similar accept a call returning several values, as in Go.
- **Partly instantiated generic functions work as values**: `f := slices.Sort[[]int]` and user generics whose remaining type parameters follow from their constraints now compile and run.
- **`gofront check` reports every package and its test files**: `gofront check <dir>/...` now lists the errors of all failing packages in one run, covers `_test.go` files, marks dependents of a failed package as skipped, and exits 1 when anything failed ([details](docs/usage.md#checking-packages)).
- **Predeclared names can be shadowed like in Go**: your own `func len`, a local `max := 3`, `type error int` or a type named like an import now behave as written instead of crashing the compiler or calling the built-in ([details](docs/go-compatibility.md#names-that-shadow-predeclared-types)).
- **Valid Go type rules the compiler used to reject now compile**: a defined struct type and an unnamed struct with the same fields assign to each other, and a type declared over another defined type (`type Temp Celsius`) takes constants, operators and conversions like its underlying type ([rules](docs/go-compatibility.md#type-identity)).
- **Assignments keep Go's value semantics in more places**: a struct or array reassigned inside a closure stays visible through earlier pointers, `p, *p = &b, x` stores through the old pointer, and comma-ok lookups and type assertions into a `*p` of a concrete type no longer crash in JavaScript. Arrays yielded by a range-over-func loop are copies, a call in a comma-ok `:=` map lookup or on the right side of a complex compound assignment now runs once, and storing a struct variable through a pointer on WebAssembly copies its array and struct fields.
- **Valid Go no longer breaks or misbehaves in the generated JavaScript**: functions, variables, local types and `templ` or `css` components named after JavaScript built-ins (`Map`, `BigInt`, `NaN`), and names starting with `__`, now work; a call in a divisor, shift count or multiple assignment runs once and in Go's order; and anonymous structs copy their array and struct fields and work in literals that omit the type. `recover()` on WebAssembly now returns the panic value with its type and slice-bounds panics report the bounds as Go does; hand-written JavaScript reaches a renamed function through a `$`-suffixed name such as `Map$` ([details](docs/go-compatibility.md#names-that-shadow-js-globals)).
- **More valid Go compiles and runs correctly**: aliases and conversions of anonymous structs, generic types over different anonymous structs, local types and variables that share a name with package-level ones or their own type, same-named local types used in map-literal keys, type parameters and generic alias parameters spelled like predeclared types (`Box[int32 any]`, `F[comparable any]`), and `range` over a defined string type in JavaScript now work, and evaluation order in comma-ok, multiple and `x += f()` assignments follows Go. Imports of npm packages without type declarations also compile, with the existing missing-types warning; WebAssembly packages reject using them ([details](docs/usage.md#vendoring-npm-packages)).
- **`iota` works in a single `const` declaration**: `const A = iota` outside parentheses is `0`, as in Go.
- **Anonymous structs work in more WebAssembly programs**: structs with embedded fields, anonymous structs as map keys and as type arguments of generic functions, and conversions between named and anonymous struct types now read the right fields and find their map entries instead of returning wrong values or stopping the build with an `internal compiler error`. Generic functions that use `(*T)(nil)` and method expressions called with a `nil` receiver (`(*U).IsNil(nil)`) also compile, and `%T` of a generic type instantiated with an anonymous struct prints Go's `struct { ... }` spelling.
- **Types named after JavaScript built-ins and reserved words, type expressions, and WebAssembly integer bounds and panics now work**: a type called `Map`, `Symbol` or `WeakMap` and a WebAssembly struct called `let` or `yield` run as written (hand-written JavaScript sees a `$$` suffix such as `Map$$main`, [details](docs/go-compatibility.md#names-that-shadow-js-globals)), and conversions through type aliases, struct tags in type arguments, parenthesised type literals, and calls to functions or variables named after predeclared types (`func bool()`, `int := ...`) work. On WebAssembly, slice bounds, `make` sizes and integer `range` counts of 2³² or more are no longer truncated, and panics show Go's message for `panic(nil)`, unsigned indexes and `bool`, unsigned, complex, `error`, `Stringer` and defined-type values, also when the value is held in an interface.
- **Assignment targets are evaluated once, in Go's order, and stored in place**: `p.F, *p.F = &b, 99` stores through the old pointer, complex compound assignments (`m[k()] += z`, `c += f()`) evaluate each operand once, and `for x = range seq`, comma-ok lookups, type assertions and multi-value calls update a variable whose address was taken, a slice-viewed array, a `*p` or a generic `*T` in place on JavaScript and WebAssembly, also in `for` initializers and post statements. On WebAssembly, a struct stored into a captured variable, a composite literal field, or a range or comma-ok target is now a copy, so it no longer shares arrays or embedded structs with its source. `(*p).Inc()` and `&(*p)` on a named number, slice or string type now act on the value `p` points to.
- **Import cycles are compile errors**: a local package that imports itself, directly or through other packages, now reports `import cycle not allowed` with the packages involved and the import that starts the cycle, in `check`, `build`, `dev` and `test`, instead of crashing the compiler.
- **Methods on a defined type held in a generic struct**: calling or taking a method of a non-struct defined type stored in a field of a generic struct (`h.c.Double()` with `Counter int` in `Holder[T]`) no longer fails at run time with "is not a function".
- **Type switch `init` statements, struct conversions, pointer stores, embedded fields and scalar methods, and JavaScript 64-bit loops and bitwise ops follow Go**: `switch y := f(); x := v.(type)` and `switch setup(); v.(type)` run the init on JavaScript and WebAssembly (reporting unused init variables), `T(src)` copies structs, `*p = v` updates pointees in place so slices of array fields stay current, and multi-level embedded fields, embedded anonymous-struct aliases and methods promoted from an embedded `*Num` (plus pointer-receiver scalar promotions on JavaScript) work as in Go. On JavaScript, `[]int(s)` shares backing storage, `[N]T(s)` copies elements, type-parameter string/slice conversions dispatch by type argument, `int64`/`uint64` range loops count with 64-bit integers and evaluate range expressions once, `int`/`uint`/`uintptr` shifts and bitwise operators (including unary `^`) work beyond 32 bits, a nil func stored in `any` keeps its type instead of comparing equal to `nil`, and asserting `nil` to `any` or `interface{}` fails like Go.

## [1.9.2] - 2026-11-13

### Fixed
- **Minified builds that import the standard library work again**: `gofront build` and `--minify` no longer emit a bundle with a syntax error when a program imports `fmt`, `strings`, `strconv` or other standard library packages. The [usage guide](docs/usage.md#bundle-size) now lists what common imports add to a release bundle.

## [1.9.1] - 2026-11-12

### Fixed
- **Go programs behave more consistently across JavaScript and WebAssembly**: nil-pointer method calls, labeled loops, 64-bit constant arithmetic, interface type assertions and generic map formatting now match Go, and invalid switch cases and negative array lengths are rejected with Go's errors. In JavaScript output, `encoding/json` no longer fails on JavaScript-interop (`.d.ts`) types and generates leaner code, `float32` constants are rounded as in Go, and `fmt` calls in `.templ` files format by type; WebAssembly packages now accept package-level struct variables that hold SIMD vectors.
- **More valid Go compiles and behaves like Go**: conversions to interface types such as `I(v)` and `interface{ M() }(v)` and slices of funcs written directly as call arguments now compile, and `gofront dev` no longer reports a package used only in an array length as unused. Nil-pointer method calls, labeled `break` and `continue` across nested range-over-func loops, range loops that assign to address-taken variables, multi-value calls such as `return f()` into `any`, 64-bit loop updates, `complex64` constants, templ `case a, b:` lists and several map-key, `%T`, embedded-method and `encoding/json` edge cases now give Go's results on JavaScript and WebAssembly alike ([details](docs/go-compatibility.md)).
- **Constraints embedding `comparable`, embedded pointers and arrays in an `any` work as in Go**: constraints such as `interface{ ~int; comparable }` compile, a struct that embeds `*T` satisfies interfaces through `T`'s pointer methods, a `complex64` variable can be set from a named complex constant, and arrays in an `any` compare equal (and work as `map[any]` keys on WebAssembly) when their elements are equal. A `switch` on a nil map matches `case nil`, `break` and `continue` work with any of several stacked labels on a range-over-func loop, `%T` prints func types such as `[]func()` like Go, on WebAssembly a multi-value call passed to `any` parameters keeps its values' types and a nil pointer behind an interface panics with Go's nil-dereference error, and an unparenthesized composite literal in an `if`, `switch` or `for` header is reported as needing parentheses.
- **Structs that embed an interface work as in Go**: a struct that embeds an interface (`struct{ error }`) now gets its methods, and a method promoted from an embedded type wins over a same-named field embedded deeper.
- **Deferred calls accept more arguments**: `defer` now takes `nil`, untyped constants and variadic arguments, including constants for generic or defined-type parameters and spread arguments in JavaScript. A non-constant untyped argument takes the parameter's type.
- **Range assignments store the right value**: assigning a `range` or range-over-func value into an element, field, pointer or interface now works on JavaScript and WebAssembly, and an interface target keeps a named type's methods. WebAssembly builds no longer produce invalid modules for a range assignment into an `any` or a range-over-func loop nested in a `range` loop.
- **Arrays, slices and maps in an `any` keep their types**: on WebAssembly, named array and slice types and their element types survive boxing into an `any`, and `fmt` prints them, including maps and arrays of `bool` or small integers and func values. In JavaScript, generic code that boxes a slice, an array or several maps or arrays into an `any` keeps each one's own type, and a nil defined slice asserted out of an `any` stays nil.
- **Complex numbers match Go more closely**: in JavaScript, `complex64` arithmetic and typed constants keep float32 precision, `append` of untyped constants to `[]complex128` works, and comparing complex values evaluates each operand once. WebAssembly builds accept untyped constants where a complex value is stored through a pointer, switched on or passed to a deferred call.
- **Generic code and defined bools work as in Go**: `f[func(int)]()` compiles, type arguments are inferred from array parameters, `len` and `cap` of an array can size another array, and generic JavaScript code that boxes a struct value after a pointer keeps the value's own type. A comparison such as `x == 1` and `&&` or `||` of defined bool values fit a defined bool type.

### Changed
- **Breaking:** Like Go, assigning an `any` to `error`, `fmt.Stringer` or any other interface with methods now needs a type assertion. Add the assertion (`e = v.(error)`) where the compiler reports `need type assertion`.
- **Breaking:** Like Go, the compiler now rejects `case nil` in a `switch` whose tag cannot be nil, `cap` of a value that is not a slice, array or pointer to an array, and constraint interfaces such as `interface{ ~int | ~string }` or `comparable` used as ordinary types. Remove the `nil` case, use `len` or a slice for `cap`, and keep such interfaces in type-parameter constraints.
- **Breaking:** Like Go, converting an `any` to an interface with methods (`I(v)`) now needs a type assertion. Write `I(v.(I))` where the compiler reports `need type assertion`.
- **Breaking:** Like Go, a rune literal such as `'a'` now has type `rune`, and `rune` and `int` no longer convert implicitly. Convert with `int(r)` or `rune(n)` where the compiler reports `Cannot assign int32 to int`.
- **Breaking:** Like Go, the index of a `range` over a string, slice or array can only be assigned to an `int` variable. Declare such index variables as `int`.
- **Breaking:** Like Go, a method or field that two embedded fields declare at the same depth is no longer promoted: using it reports `ambiguous selector`, and the struct does not satisfy interfaces that need a method like that. Declare the member on the outer struct or select it through the embedded field you mean (`c.A.X`).
- **Breaking:** Like Go, an array length must be an integer constant, so `[1 == 1]int` or a variable length such as `[n]int` is now a compile error. Use an integer constant for the length.
- **Breaking:** Like Go, an index, slice bound or `make` size must be an integer, so a non-integer constant or a value of another type (`s["a"]`, a `float64`, a struct, pointer, slice, map, func or interface, or a type parameter such as `T any`) is now a compile error. Convert the value to an integer type (`int(f)`) or constrain the type parameter to integers (`T ~int`).
- **Breaking:** Like Go, `&&` or `||` that mixes a defined bool type with `bool` is now rejected. Convert the `bool` operand to the defined type.
- **Breaking:** Like Go, a type argument must match a `~int`-style term of its constraint, so `f("a")` for `T ~int | ~uint` is now rejected. Pass an argument whose type matches the constraint.
- **Breaking:** Like Go, a range-over-func assignment now checks the yielded type against its target, so `for s = range seq` with `s string` and `seq` yielding `int` is rejected. Declare the target with the yielded type.

## [1.9.0] - 2026-11-09

### Added
- **Standard library that matches Go**: `slices`, `sort`, `maps`, `errors`, `io`, `strings`, `bytes`, `strconv`, `time`, `sync`, `math/bits`, `math/rand` and the `encoding` and `crypto/sha256` packages now follow Go's signatures and results on every target, so sorting orders ties and `NaN` like Go, `slices` and `maps` accept named types such as `type IDs []int`, `errors.Is` walks `errors.Join` trees, and `io.Copy` and `io.ReadAll` work with `bytes.Buffer`. `time` keeps nanoseconds and parses every layout, `strconv` formats and parses floats exactly as Go does, and `encoding/binary` gains varints and `sha256` gains `Sum224` and `New224` ([details](docs/go-compatibility.md#standard-library-behaviour)).
- **Exact 64-bit integers**: `int64` and `uint64` are now exact in JavaScript output, including across the WebAssembly boundary, while `int` stays a JavaScript number that is exact up to 2⁵³. Prefer `int` in hot loops, because 64-bit arithmetic is slower in JavaScript.
- **Generic code over named slice and map types**: type parameters such as `[S ~[]E, E any]` and `[M ~map[K]V, K comparable, V any]` support indexing, slicing, `range`, `len`, `append` and `make`, and type arguments can be written as `[]int`, `map[K]V` or `func(…)`.
- **`--no-natives` flag**: runs the Go code of standard library functions instead of host fast paths, which helps when comparing results.
- **More of the standard library is written in Go**: `fmt`, `testing`, `os`, `unicode`, `regexp`, `crypto/rand`, the timers in `time` and `gom` now compile from Go source, so WebAssembly packages format values and run their tests inside the module instead of calling back into JavaScript. `os.Setenv` is new, `os.File.WriteString` reports byte counts, and a minimal `context` package backs `t.Context()`.
- **`testing` follows `go test` more closely**: `Skip` after `Error` reports FAIL, `-run` matches each `/`-separated level of a test name with its own pattern, and `t.Log` formats structs like Go. Tests in WebAssembly packages run inside the module, subtests included.
- **`encoding/json` and smaller output**: `encoding/json` can now be imported under an alias (`import myjson "encoding/json"`), `json.RawMessage` has its `MarshalJSON` and `UnmarshalJSON` methods, and single-file builds work with `encoding/json` and `errors.As`. Programs that use `encoding/json` produce smaller JavaScript, and WebAssembly packages that import `time` ship less JavaScript glue.

### Fixed
- **Go programs behave like Go on every target**: many programs that failed to compile, built an invalid WebAssembly module, or printed different results on JavaScript and WebAssembly now match Go, including nil pointers in interfaces, map keys, runtime panics recovered as `error` values, `fmt` verbs (`%p` now prints a stable id such as `0x1`), `encoding/json` values stored in `any`, and generic types exported from WebAssembly packages. Templ components accept every Go `for` form, a `switch` without a tag and a `{ children... }` spread under any parameter name ([details](docs/go-compatibility.md)).
- **`strings.Builder`, `math` and `encoding/json` match Go on every target**: a `strings.Builder` can now be a field of an exported WebAssembly struct, `math` follows Go's special cases such as `math.Pow(1, NaN)` and `math.Round`, and `encoding/json` gives the same results and error messages in JavaScript and WebAssembly while encoding and decoding about twice as fast in JavaScript.
- **`errors.As` and JavaScript-only packages**: custom `As` methods are honoured on JavaScript and WebAssembly alike, and importing a JavaScript-only package such as `regexp` or using `time.Sleep` from a WebAssembly package reports a clear error instead of crashing the compiler.
- **More Go programs match Go on JavaScript and WebAssembly**: same-named types in different functions, cross-package type aliases, `%p` of maps and slices, generic values stored in `any`, `fmt` verbs applied to `errors.New` values, `range` over a nil map, `os.Stderr` under Node.js and templ `case a, b:` now work like Go, and `b.Run` sub-benchmarks run to the target duration and report their own result line ([details](docs/go-compatibility.md)).

### Changed
- **Breaking:** An `async` test function cannot be combined with `TestMain` in the same package, and the build now reports an error. Remove `TestMain` or make the tests synchronous.
- **Breaking:** `gom.Node` is now `Mount(parent any, refs any)`, and `gom.Map` is generic over the slice's element type. Add the `refs any` parameter to your own `Mount` methods.
- **Breaking:** Like Go, the `unicode` functions take and return `rune` rather than `int`. Convert an `int` argument with `rune(x)`.
- **Breaking:** Like Go, the compiler now rejects assigning a `float64` variable or a fractional constant to an `int`, assigning an `any` to a concrete type without a type assertion, a `switch` case of the wrong type or whose constant does not fit the tag's type, `:=` that declares no new variable, `cap` of a string, and constants or package variables that depend on themselves. Convert explicitly (`int(y)`), add the assertion (`x.(A)`), or fix the case value or circular definition.
- **Breaking:** Like Go, indexing a string (`s[i]`) gives a `byte` rather than an `int`, `strings.Builder.WriteByte` takes a `byte`, and `cap` on a map is rejected. Convert with `int(s[i])` where an `int` is needed and use `len` for maps.
- **Breaking:** `\xNN` and octal escapes in string literals are now raw bytes as in Go, so `"\xe9"` is one byte rather than `é`. Write the character itself or a `\u` escape such as `"\u00e9"` when you mean text.
- **Breaking:** In `.templ` files a conditional attribute `name?={ expr }` must be a `bool`, and tokens left after a `{ }` expression (as in `{ name ) }`) are a parse error. Fix the expression.
- **Breaking:** Like Go, standard library packages such as `errors`, `sort`, `strings`, `os`, `unicode` and `crypto/rand` must now be imported before use. Add the missing `import` line wherever the compiler reports `No member … in namespace`.
- **Breaking:** `maps.Delete` and the top-level `binary.AppendUint16`, `AppendUint32` and `AppendUint64` are removed because Go has no such functions. Use the built-in `delete` and `binary.LittleEndian.AppendUint16` (or `binary.BigEndian`).
- **Breaking:** `binary.Read`, `binary.Write` and `binary.Size` are removed and report a compile error. Use the `binary.LittleEndian` or `binary.BigEndian` methods to encode and decode bytes.
- **Breaking:** `fmt.Sscan`, `fmt.Sscanf` and `fmt.Sscanln` are removed and report a compile error. Split the text with `strings.Fields` and parse each part with `strconv`.
- **Breaking:** Copying a `strings.Builder` that has been written to and then writing to the copy now panics, as in Go. Pass the builder by pointer instead of copying it.
- **Breaking:** `sort.Slice`, `slices.SortFunc` and similar sorts now order equal elements as Go does, which can change output that depended on the old order. Use `sort.SliceStable` or `slices.SortStableFunc` when equal elements must keep their input order.
- **Breaking:** `errors.New` values with equal text no longer match each other under `errors.Is`; compare against the same error value instead.
- **Breaking:** Locking a locked `sync.Mutex`, or calling `WaitGroup.Wait` with a positive counter, now panics instead of carrying on. Fix the lock or counter logic that the program was silently skipping.
- **Breaking:** `rand.Seed` no longer repeats the top-level `math/rand` sequence in WebAssembly. Use `rand.New(rand.NewSource(seed))` for repeatable numbers.
- **Breaking:** `strconv.FormatFloat` takes its format as a `byte`, so pass `'f'` rather than an `int` variable.
- **Breaking:** In JavaScript, `time.Time` is a struct rather than a plain object, and across the WebAssembly boundary `_d` is a read-only `Date`. Read fields through `Time` methods or `_d` instead of building or mutating the object by hand.
- **Breaking:** `math/bits` functions on a `uint` are exact only below 2⁵³ in JavaScript. Convert to `uint64` and use the `*64` forms for wider values.
- **Breaking:** Exported JavaScript functions and the WebAssembly facade now take and return `BigInt` for `int64` and `uint64`, including `time.Duration`. Pass `BigInt(n)` from hand-written JavaScript and convert results with `Number(…)` where a plain number is needed.

## [1.8.0] - 2026-10-30

### Added
- **Iterators and a wider standard library**: `iter` and `cmp`, the Go 1.23 iterator functions in `slices`, `maps`, `strings` and `bytes`, `os.Stdout`/`Stderr`/`Stdin` as `io.Writer`/`io.Reader`, and many more functions in `math`, `math/bits`, `time`, `io`, `sort`, `unicode`, `unicode/utf8`, `strconv` and `sync` now work on both backends. Only the functions your code reaches end up in the bundle; see [the package list](docs/language-support.md#standard-library-shims).
- **`fmt` behaves like Go**: Nearly every format verb and flag, except `%p`, now formats as in Go on both backends, including `%T`, `%#v` for most types, argument indexes, floats in hex and shortest form, and Go's error output; `Sprint`, `Sprintln` and the `Append` functions are new, and `Print`, `Println` and `Sprint` accept a call that returns several values (in WebAssembly, an `any` result holding a struct, pointer, map or slice still prints `<nil>`). Your own `String()` and `Error()` methods are used for plain values, slices, maps and struct fields, and WebAssembly now prints `any` values, signed and unsigned 64-bit integers, `Println` spacing and struct map-key order like Go, except that a `float32` inside an `any` still prints with `float64` digits and a func value passed directly prints a placeholder address.
- **`encoding/json` in WebAssembly, with streaming**: `encoding/json` now works in `wasm` and `both` packages, compiled into the module with exact 64-bit integers, and both backends add `Encoder`, `Decoder`, `Number`, `Compact`, `Indent`, `HTMLEscape`, typed errors such as `*json.SyntaxError`, and JSON support for `time.Duration` (and for `time.Time` in `wasm` packages). In `js` and `both` packages `Marshal` and `Unmarshal` now match Go for nil and empty maps, `omitempty` maps, struct tags on named structs held in `any`, `json.RawMessage`, infinities, `-0` and invalid `Unmarshal` targets, and in `wasm` packages slices, arrays and maps that reach `any` through a function result or variable now encode too; see [the compatibility notes](docs/go-compatibility.md#semantic-differences) for what still differs.
- **Benchmarks and test lifecycle**: `gofront test -bench` runs `BenchmarkXxx(*testing.B)` functions (with `b.N`, `b.Loop()`, `ResetTimer` and `ReportAllocs`), and tests can use `TestMain`, `t.Cleanup`, `t.Context`, `t.Setenv` and `t.Deadline` in `js`, `wasm` and `both` packages.
- **More of Go on both backends**: `wasm` and `both` packages now support range-over-func iterators, complex numbers, `min`/`max`, `[]rune` conversions, variadic functions and method values, and both backends add generic type aliases, method expressions on pointer and generic receivers, package-qualified generic calls (`cmp.Compare[int]`), recursive generic types and map literals with elided key types. Declarations may shadow predeclared names such as `len` or `document`; JavaScript callers see browser-global names with a `$` suffix (see [shadowed names](docs/go-compatibility.md#names-that-shadow-js-globals)).
- **SIMD vectors as ordinary values (experimental)**: `simd.F32x4` and the new comparison mask `simd.Mask32x4` work in struct fields, slices, map keys, `==`, `fmt` and generics and can cross the JS↔WASM boundary (a `[]simd.F32x4` in a `wasm` package arrives as one flat `Float32Array`), with new rounding, `MulAdd`, `Sum`, shuffle, lane comparison and `Select`, slice load/store and `Pad4` operations. A 65,536-particle step runs about 1.6× faster than scalar WebAssembly; see [the hybrid guide](docs/hybrid-wasm.md#wasm-simd-gofrontsimd).
- **More valid Go compiles**: Floats like `.5`, Unicode identifiers such as `θ`, parameters named `new`, trailing labels, grouped result names such as `(r, theta float64)`, `return f()` forwarding every result, `interface{}` matching `any` in method signatures, embedded generic types, array type arguments in type assertions, `case nil` with a bound variable and `type S Base` over a non-generic struct now work. A composite literal with an elided key of a non-composite type and shifting a non-integer value are compile errors.
- **Stricter generic checks**: Instantiated generic functions can be used as values (`f := Id[int]`) and a method can return a copy of its own receiver. Too many type arguments, type arguments on a non-generic function, converting an integer to an unconstrained type parameter and a type that instantiates itself with ever larger arguments are now compile errors.
- **Known gaps in generics and defined types**: Methods of an embedded generic type are promoted only through a generic wrapper in `js` and `both` packages and not at all in `wasm` packages, and fields of an embedded `*Inner[T]` are not yet promoted in `wasm` packages. `case nil` does not yet work in `wasm` packages when the same switch has an interface case, and in `js` and `both` packages a defined type over a generic instance (`type S Base[int]`) cannot be constructed and an alias of a struct cannot be used with positional literals, methods, copies or embedding.

### Changed
- **Breaking:** `maps.Keys` and `maps.Values` return an `iter.Seq`, as in Go 1.23, instead of a slice. Range over the result, or wrap it in `slices.Collect(...)` or `slices.Sorted(...)` where you need a slice.
- **Breaking:** `strconv.ParseInt` returns `int64`, and `strconv` parse errors are `*strconv.NumError` values wrapping `strconv.ErrSyntax` or `strconv.ErrRange`. Convert with `int(...)` where you need an `int`, and inspect errors with `errors.Is` or `errors.As` rather than their text.
- **Breaking:** In `js` packages, sub-slices (`a[i:j]`, `a[i:j:k]`) and variadic spreads now share the original backing array and capacity as in Go instead of copying, and a partial slice handed to JavaScript is a fixed-length array proxy that cannot be resized, frozen, cloned or posted. Copy with `slices.Clone` where Go code relied on the copy, and with `Array.from(v)` in JavaScript before those operations ([details](docs/go-compatibility.md#semantic-differences)).
- **Breaking:** In `wasm` and `both` packages, out-of-range indexes, writes to a nil map and field access through a nil struct pointer now panic with Go's messages on both backends instead of reading `undefined` or trapping. Fix the out-of-range or nil access, or `recover()` where you expect the panic.
- **Breaking:** In `wasm` and `both` packages, taking the address of a value that is not a struct or array (a number, string, bool, slice, map, interface such as `error`, pointer, func or SIMD vector) held in a struct field, slice or array element or package-level variable (`&s.X`, `&xs[i]`, `&pkgVar`, or a pointer-receiver call such as `s.Count.Inc()`) is now a compile error, where it used to lose writes silently, and so is taking the address of any func-typed variable, including a local (`&f`, or a pointer-receiver call on a named func type). Pass the parent struct pointer or the index, copy the value to a local, or return the new func; `js` packages are unaffected ([details](docs/hybrid-wasm.md#pointers-in-wasm-and-both-packages)).
- **Breaking:** Package-level variables whose initialisers depend on each other in a cycle, directly or through the functions and methods they call, are now a compile error as in Go. Break the cycle, for example by assigning one of the variables in `init`.
- **Breaking:** Constants that overflow their type (`int32(1 << 40)`), negative shift counts, constant division by zero, and duplicate or non-constant array and slice literal keys are now compile errors as in Go, and integer constants and literals beyond ±2⁵³ in JavaScript output give a precision warning. Change the value, its type or the literal keys so they fit.
- **Breaking:** Taking the address of a map element (`&m[k]`, `&m[k].Field`) or calling a pointer method on one (`m[k].Inc()`) is now a compile error on every target, as in Go. Copy the element to a local variable, change it and store it back, or keep pointers in the map.
- **Breaking:** In `js` and `both` packages, a struct type or a named type with methods can no longer be named after a JavaScript built-in that generated code uses (`Array`, `Object`, `Error`, `Map`, …). Rename the type, for example to `ArrayData` or `AppError`.
- **Breaking:** Unknown escape sequences in interpreted string literals, such as `\c` or `\8`, are now compile errors instead of being kept as written. Use a valid Go escape or a raw string literal.
- **Breaking:** Go expressions in `.templ` files are now type-checked like Go code, so undefined names, mismatched types and unused `for` loop variables fail the build. Fix the expression, or write `_` for a loop variable you do not use.
- **Clearer errors for unsupported Go**: `goto`, `//go:embed` and Go packages or functions GoFront does not provide (such as `reflect`, `unsafe`, `net/http`, `math/big` or `iter.Pull`) now say why they are not available in every target, and suggest an alternative where there is one.
- **Faster constant slice indexes in `both` packages**: Indexes like `m[0]` through `m[15]` skip the bounds check once the function has shown the length, with `_ = m[15]` or an `if len(m) > 15` guard, so matrix and vector code runs closer to plain JavaScript.
- **Examples are built on demand**: The compiler's behaviour and output are unchanged, but the examples are no longer committed pre-built, so run `npm run build` before opening one in a browser.

### Fixed
- **Calls with nested indexing parse again**: Arguments such as `f(s.Items[s.Idx[i].N])` no longer fail with `expected ']'`.
- **WebAssembly semantics**: Fixed-size arrays copy by value, closures capture a fresh variable per iteration of a three-clause `for`, inner `:=` stays block-scoped, multi-value assignments evaluate every right-hand side first, assignments from a multi-value call may target indexes, fields, dereferences and redeclared names, `fallthrough` runs the next clause, and package-level arrays, named array types, pointers to arrays, pointers to pointers, pointer-receiver methods on named maps and same-named methods with different signatures work. Anonymous struct variables start as zero structs, named strings and maps stored in `any` support type assertions, nil maps can be filled through pointers, and JavaScript can read exported package variables of `wasm` packages. In `wasm` packages, `append` and `copy` accept a string, constants can be declared inside functions, integer widths can be compared, and a nil map, pointer or func stored in `any` is no longer equal to `nil`. Reading through a nil pointer (`*p`, field access, value-receiver calls) and calling a nil func are panics that `recover()` catches, and generic types of generic types, named results in generic methods, pointers to named numbers behind interfaces and qualified type names in exported signatures now work. Package variables now initialise in dependency order.
- **JavaScript semantics**: In `both` packages, integer arithmetic on narrow types, shifts and negation now follows Go, and 64-bit shifts wrap and panic on a negative count. 64-bit arithmetic is exact only while values fit in 53 bits, and spreading slices into variadic functions, tuple assignments, generics and stores into elements whose address was taken in the same function now behave as in Go.
- **Exact constants**: Constant expressions fold with exact integer precision instead of floating point.
- **Generics behave as in Go**: Zero values, struct equality and copies on type parameters, and type switches across generic instantiations now give Go's results. In JavaScript, type assertions to a type parameter follow the instantiated type except that all numeric types still match each other, conversions to a type parameter truncate and wrap, and instantiations of a generic type differ at run time.
- **Literals, fields and maps**: Keyed and anonymous composite literals, writes to promoted fields and comparisons of a map with `nil` now behave as in Go. In JavaScript, maps keyed by `any` now tell apart strings, numbers, booleans and your own defined string, number and bool types, including in generic code, and maps keyed by a named struct type compare keys field by field, print in Go's order and return the struct when ranged over.
- **Pointers and assertions**: Type assertions to struct pointers and writes through a pointer to a func variable now behave as in Go, and a named string, number or bool stored in an `any` no longer matches its underlying type in JavaScript, while a type switch can tell a single-error `Unwrap` from a multi-error one. In WebAssembly, `errors.Join` results do not yet match either form.
- **Valid Go no longer crashes in JavaScript output**: Several valid constructs that used to fail now run like Go, including keyed struct literals with embedded values, `i := i` and `x := f(x)` in loops and blocks, and `make` and `new` of named slice and array types. A pointer method that checks its receiver for nil can be called directly on a nil pointer in the same package, reading through `*p` on a nil struct pointer panics with Go's message, and `clear` on a slice zeroes its elements.
- **String escapes and standard library edge cases**: Interpreted strings decode every Go `\x`, octal, `\u`, `\U` and control escape on both backends, `encoding/json` writes promoted fields where Go does, and `fmt.Print` spaces operands like Go and prints structs with named slice fields in WebAssembly. `unicode.IsSpace`, `strings.Fields` and `bytes.Index` handle non-ASCII UTF-8 like Go, and in JavaScript `math.IsInf(math.NaN(), 0)` is `false` and `slices.Contains`/`slices.Index` compare structs and arrays by value.
- **Templ fixes**: A malformed `for` loop in a `.templ` file is now reported instead of silently dropped, and templ parameters named like JavaScript keywords or browser globals, such as `class` or `document`, now work.
- **CLI fixes**: `-o` pointing at a directory that cannot be created now fails with an error instead of hanging, and `gofront prep` writes the same `vendor.js` on every run.

## [1.7.0] - 2026-10-20

### Added
- **`encoding/json` in `js` packages**: `json.Marshal`, `json.MarshalIndent`, `json.Unmarshal`, and `json.Valid` now work in `js` packages without runtime reflection, supporting struct tags (`omitempty`, `string`, `-`), embedded structs, `json.RawMessage`, and `MarshalJSON`/`UnmarshalJSON` methods. See [standard library support](docs/language-support.md#standard-library-shims) for details.
- **TypeScript tuple returns and variadic declarations**: `.d.ts` functions that return tuples (`[A, B]`) now map to Go multi-value returns, and rest parameters (`...args`) work as variadic parameters when calling JavaScript libraries.
- **Subpath vendor imports and named globals**: `gofront.vendor` now supports package subpaths such as `preact/hooks` and binds named exports directly onto `window`.
- **Preact TodoMVC example**: Added a Preact TodoMVC example app using function components, hooks, and Go struct props.
- **Experimental WebAssembly SIMD (`gofront/simd`)**: Opt-in `simd.F32x4` 4-wide float32 vector operations and shared-buffer load/store helpers compile to native WebAssembly SIMD instructions with a JavaScript scalar fallback.

### Fixed
- **Named non-struct types with methods**: Values of types such as `type Celsius float64` or `type Names []string` now keep their underlying representation in `js` packages, so arithmetic, comparisons, map keys, pointer receivers, type switches, and `errors.Is`/`errors.As` work without wrapper-object bugs.
- **Interface type assertions**: `v.(SomeInterface)` and interface cases in type switches now check at runtime that the value implements the interface's methods instead of always succeeding.
- **Address-taken variables and multi-value declarations**: Taking the address of a variable declared alongside another (`a, b := 1, 2; &a`) or a function parameter no longer crashes at runtime, and `var a, b = f()` destructures multi-value returns properly.
- **Assignability of unnamed slice, map, and function types**: Assigning an unnamed composite type such as `[]string` to a named type with the same underlying type (`type Names []string`) is now accepted, matching Go.

### Removed
- **Reactive example**: Retired the legacy `reactive.js` example in favor of the Preact example.

## [1.6.1] - 2026-10-18

### Added
- **Expanded standard library across `wasm` and `js` packages**: Added `encoding/binary`, `encoding/hex`, `encoding/base64`, `crypto/rand`, `crypto/sha256`, and single-threaded `sync` primitives (`Mutex`, `RWMutex`, `Once`, `WaitGroup`) on both backends, and brought `strings`, `bytes`, `strconv`, `math`, `math/bits`, `math/rand`, `slices`, `fmt`, `unicode`, `io`, `path`, `html`, `time`, and `errors` (`As`, `Join`) to `wasm` packages. See the [coverage tables](docs/language-support.md#standard-library-shims).
- **Richer `wasm` language and boundary support**: `wasm` packages now support package-level non-literal constants and array or interface map keys, and the JS↔WASM boundary now passes `error`, `map`, pointers to primitives, anonymous structs, anonymous interfaces, `time.Time`, and `time.Duration`. See [hybrid WebAssembly](docs/hybrid-wasm.md).
- **Faster and smaller WebAssembly output**: Release builds optimize more aggressively while preserving nil-pointer traps, and avoid redundant struct copies and bounds checks on fixed-size arrays.

### Fixed
- **Generic structs and package-qualified conversions**: Instantiated generic structs keep their type arguments across calls, and package-qualified conversions (`time.Duration(x)`) validate their argument count and type on both backends.
- **Standard library and WebAssembly edge cases**: Byte-slice functions consistently return `Uint8Array`, 64-bit unsigned functions return plain numbers, `crypto/rand.Read` handles buffers larger than 64 KiB, and compound assignments (`/=`, `%=`, `<<=`, `>>=`), `fmt.Sscan*`, and `time` formatting and parsing match Go across both backends.

### Removed
- **`fmt.Scan`**: Removed `fmt.Scan` because browser environments do not have a synchronous standard input stream.

## [1.6.0] - 2026-10-10

### Added
- **Interfaces, generics, ordered maps, and `defer`/`recover` in `wasm` packages**: `wasm` packages now support non-empty interfaces (including across the JS↔WASM boundary), generic functions and structs, insertion-ordered maps, `defer`/`recover`, subtests (`t.Run`), and a wider set of standard library packages (`errors`, `fmt`, `strings`, `strconv`, `unicode/utf8`, `slices`, `maps`, `sort`, `math`).
- **Zero-copy shared buffers (`gofront/shared`)**: `wasm` packages can allocate typed linear-memory buffers (`shared.NewFloat32`, `NewUint8`, and friends) that JavaScript reads and writes directly as TypedArray views without copying; see [hybrid WebAssembly](docs/hybrid-wasm.md).
- **Release WebAssembly optimization and source maps**: `gofront build --release` (or `--wasm-opt`) shrinks and speeds up `app.wasm` with Binaryen when available, and `--source-map` emits `app.wasm.map` for browser debugging.
- **Per-package target configuration and `--js-only`**: Package targets are now configured under `"targets"` in `gofront.json` (or overridden with `--js-only` / `--target js` on any CLI command), and the compiler warns when a `js` loop crosses into `wasm` on every iteration.

### Changed
- **Breaking: `fmt.Print`, `fmt.Println`, and `print` no longer format `%` verbs**: They now join their arguments like Go instead of treating the first argument as a format string; use `fmt.Printf` or `fmt.Sprintf` when you need format verbs.
- **Go-compliant `defer`, `recover`, and nil interface calls**: `recover()` now catches a panic only when called directly inside a deferred function, `defer` evaluates its arguments when the statement runs, and calling a method on a nil interface panics on both backends.

### Fixed
- **JS↔WASM boundary calls and loader URLs**: Methods on exported `wasm` types now accept and return `int` values from JavaScript without `BigInt` errors, and `app.wasm` is loaded relative to `app.js` so subpath and CDN deployments work.
- **`strconv`, `strings`, `utf8`, and `math.Round` parity**: `strconv` parse functions return Go-style `error` values on both backends, `strings.Split(s, "")` splits on Unicode code points in `wasm`, and `math.Round` rounds half away from zero in `wasm`.
- **WebAssembly structs, maps, and generics**: Package-level structs with string, interface, or nested struct fields initialize cleanly in `wasm`, struct and float map keys compare by value, and generic struct literals work inside generic functions.
- **`gofront dev` default output**: Running `gofront dev` without `-o` now writes the configured development bundle instead of serving stale output.

## [1.5.1] - 2026-10-06

### Added
- **Experimental WebAssembly (WasmGC) backend and hybrid builds**: Packages can target `js`, `wasm`, or `both`, and `gofront build` / `dev` links all `wasm` and `both` packages into a single `app.wasm` with a generated JavaScript facade (`--emit-wat` also writes `app.wat`). `gofront test` runs `wasm` tests inside WebAssembly and runs `both` packages against both backends.
- **Strict Go numeric semantics in `both` packages**: Sized integers and `float32` wrap and truncate with Go semantics, integer division by zero panics, and large shifts return 0 so code behaves identically in JS and WebAssembly.

### Changed
- **`cap(nil)` returns `0`**: Calling `cap` on a `nil` slice now returns `0` instead of throwing a runtime error, matching `len`.

### Fixed
- **WebAssembly struct types, float literals, and `BigInt` minification**: Structs with slice, array, or closure fields and integer literals used in float expressions now emit valid WebAssembly modules, and the minifier preserves `BigInt` literals (`123n`).

## [1.4.0] - 2026-10-02

### Added
- **Scoped `css` blocks in `.templ` files**: `css Name() { ... }` declarations generate scoped class names and inject their stylesheet into `<head>` automatically, supporting nested selectors, media queries, and keyframes.
- **Template-only local packages**: Local packages that contain only `.templ` files are now discovered and bundled, and imports used only inside templates are recognized as used.

## [1.3.12] - 2026-10-02

### Added
- **Element `ref` attributes in `.templ` templates**: Adding `ref="name"` to an element captures the live DOM node into the optional `refs` map passed to `gom.Mount` or `gom.MountTo`, without querying the DOM by selector.
- **Multi-package source maps**: Source maps now map line numbers and embed source text across all bundled local packages, not only the entry package.

## [1.3.11] - 2026-10-01

### Added
- **Colored CLI diagnostics**: Terminal output for `check`, `build`, `dev`, `prep`, and `test` now highlights pass/fail status and points to error columns with a caret when writing to a terminal, respecting `NO_COLOR` and `FORCE_COLOR`.

### Fixed
- **Untyped constants and interface-to-interface assignments**: String and numeric literals can now be assigned to named basic types (`type Mode string`), and an interface value can be assigned to any narrower interface whose methods it implements.

## [1.3.10] - 2026-10-01

### Added
- **Custom static asset extensions (`assetExtensions`)**: Configure `"assetExtensions": [".bmesh", ".mat"]` in `gofront.json` so `gofront build` and PWA precaching include project-specific binary or data files from `serveDir`.

### Changed
- **Breaking: `vendor` and `assetCopy` must live under `"gofront"`**: Top-level `"vendor"` and `"assetCopy"` keys in `package.json` are no longer read; move them into `gofront.json` or the `"gofront"` block in `package.json`.

### Fixed
- **Minifier `--mangle` with global variables**: Mangling no longer mistakes function call arguments for parameter declarations or renames free globals used inside functions.

## [1.3.9] - 2026-10-01

### Fixed
- **Minifier division after `)` or `]`**: Division following a closing parenthesis or bracket (such as `(x * Math.PI) / 180`) is no longer misread as the start of a regular expression, so the rest of the bundle is minified properly.
- **Inline `<svg>` in `.templ` templates**: `<svg>` elements and their children are now created in the SVG namespace so they render in the browser and accept `class` attributes.

## [1.3.8] - 2026-10-01

### Added
- **Recursive `./...` package patterns**: `gofront check ./...` and `gofront test ./...` (or `<dir>/...`) now check or test every GoFront package under the target directory in one command.

### Fixed
- **Cross-package structs, pointers, and diamond imports**: Shared local packages in diamond import graphs are bundled only once, pointer types `*T` satisfy interfaces implemented by `T`, and qualified types (`pkg.T{}`, `[]pkg.T{...}`) resolve and initialize properly.
- **`sort.Slice`, `math.Round`, and `rand.Float32`**: `sort.Slice` and `sort.SliceStable` now pass `(i, j)` indices to the comparator instead of elements, `math.Round` rounds half away from zero, and `rand.Float32()` has type `float32`.
- **Indexing with qualified names and repeated blank assignments**: Indexing a slice or map with `pkg.Const` or `obj.Field` is no longer misparsed as a generic type argument, `_, x = f()` can be used multiple times in one scope, and `f().(T)` evaluates `f()` only once.

## [1.3.7] - 2026-09-30

### Fixed
- **Pointer receivers and imported struct fields**: Method receivers declared as `(n *Node)` now have pointer type `*Node` inside the method body, and omitted struct fields whose type comes from another local package are zero-initialized instead of left `null`.

## [1.3.6] - 2026-09-29

### Changed
- **Go value semantics for structs, arrays, runes, and sized integers**: Assigning or passing a struct or array now copies it, `rune` aliases `int32`, and conversions to `int8`/`uint8`/`int16`/`uint16`/`int32`/`uint32` wrap to the target bit width. `[]float64` is a plain JavaScript array again so it works with standard Web APIs, while other sized numeric slices stay TypedArrays.
- **WebGL, WebGPU, and DOM method calls**: PascalCase calls on browser graphics and DOM types (`gl.BindBuffer`, `gl.Uniform1F`) automatically compile to their camelCase JavaScript methods, and optional trailing arguments may be omitted.
- **Safer `gofront dev` and `gofront build` defaults**: `gofront dev` binds to `localhost` by default and prints startup compile errors in the terminal, `gofront build` copies static assets from `serveDir` into the output directory, and `gofront init` adds `gofront` to `devDependencies`.

### Fixed
- **Operator precedence, reserved words, and `range` loops**: Bitwise and shift expressions parenthesize with Go precedence in generated JavaScript, Go identifiers that are reserved words in JavaScript (`in`, `class`, `delete`) compile cleanly, and `for i, v = range s` preserves the final iteration values.
- **TypedArray `len`/`append`, rune conversions, and type aliases**: `len()` and `append()` work on `nil` and populated TypedArrays, `[]rune(s)` decodes Unicode code points instead of `NaN`, forward-referenced type aliases resolve regardless of declaration order, and `fmt.Fprint*` evaluates its writer argument once.
- **Build output cleaning, dev error overlay, and PWA offline fallback**: `gofront build` refuses to clean outside the project directory, reconnecting browsers immediately see active compile errors, and the `--pwa` service worker serves cached `index.html` when offline.

## [1.3.5] - 2026-09-29

### Fixed
- **Multi-file type resolution, named function types, and package constants**: Types and constants referenced across files in the same package now resolve regardless of filename order, and function literals can be assigned directly to named function types.

## [1.3.4] - 2026-09-29

### Fixed
- **Unary operator precedence**: Negated binary expressions such as `-(a + b)` keep their grouping parentheses in generated JavaScript instead of evaluating as `-a + b`.

## [1.3.3] - 2026-09-29

### Fixed
- **Binary operator precedence**: Parenthesized sub-expressions such as `2 * (3 + 4)` keep their grouping parentheses in generated JavaScript.

## [1.3.2] - 2026-09-29

### Added
- **Static asset live reload in `gofront dev`**: Editing `.css` or `.html` files in `serveDir` now hot-reloads styles or refreshes the page automatically.

### Fixed
- **Multi-file `main` packages and `gofront test` defaults**: `gofront check` and builds now include sibling `.go` files alongside `main.go`, and running `gofront test` with no arguments automatically uses the configured `src` directory.

## [1.3.1] - 2026-09-29

### Fixed
- **`gofront dev` startup**: `gofront dev` now stays running to serve and watch your project instead of exiting after initial startup.

## [1.3.0] - 2026-09-29

### Added
- **`gofront init`, `gofront dev`, and `gofront build` (`--pwa`)**: New CLI subcommands scaffold a project, run a live-reloading dev server with an in-browser error overlay, and build production bundles with optional offline PWA service-worker generation (`--pwa`).
- **WebGL2 and WebGPU typings and zero-copy TypedArray slicing**: Built-in browser typings now cover `WebGLRenderingContext`, `WebGL2RenderingContext`, `GPUDevice`, `ArrayBuffer`, `DataView`, and TypedArrays, and sub-slicing a TypedArray (`s[lo:hi]`) uses `.subarray` for zero-copy views.
- **Zero-allocation `for range` loops and struct pointers**: Ranging over slices and arrays and taking pointers to structs no longer allocate per-iteration tuples or wrapper objects.

### Changed
- **Breaking: sized numeric slices compile to JavaScript TypedArrays**: Slices of `float32`, `int8`, `int16`, `int32`, `uint8`/`byte`, `uint16`, and `uint32` now compile to their matching JavaScript TypedArrays (`Float32Array`, `Uint8Array`, and so on) instead of plain arrays; convert them if you pass them to JavaScript APIs that require `Array`.

## [1.2.3] - 2026-09-24

### Fixed
- **Minifier string preservation**: Constant folding during `--minify` no longer alters hyphenated numbers inside string literals such as SVG path data.

## [1.2.2] - 2026-09-24

### Fixed
- **Minifier identifier mangling, struct field names, and single-variable map `range`**: `--mangle` no longer collides with existing top-level names, struct fields named after their own type no longer crash at startup, and `for k := range m` yields keys instead of `[key, value]` pairs.

## [1.2.1] - 2026-09-23

### Changed
- **Breaking: custom vendor globals use `vendor.globals`**: Package-specific `window` aliases are no longer hardcoded; configure custom global names in `"vendor": { "globals": { "fuse.js": ["Fuse"] } }`.

### Fixed
- **Dev server path containment, `--dom` test lookup, and `*_test.go` discovery**: The dev server blocks sibling-prefix path traversal, `gofront test --dom` finds `jsdom` when GoFront is installed globally or run via `npx`, and `gofront test` only runs `Test*` functions from `*_test.go` files.

## [1.2.0] - 2026-09-23

### Added
- **Built-in test runner (`gofront test`)**: Run unit and DOM tests in `*_test.go` files with the standard `testing` package (`testing.T`, subtests, `-v`, `-run`, and `--dom`), while excluding test files from normal builds.
- **Vendor bundle minification and multiple outputs (`gofront prep --minify`)**: `gofront prep` now supports `--minify` and accepts an array of output paths in `vendor.dest`.

### Changed
- **`nil` comparisons match `undefined`**: Comparing against `nil` (`x == nil`, `x != nil`) now treats JavaScript `undefined` as `nil` so missing JS properties and unset fields behave as expected.

### Fixed
- **Cross-file package variable types**: Functions that reference a package-level `var` or `const` declared in another file now see its inferred type instead of `any`.

## [1.1.0] - 2026-09-22

### Added
- **Vendor bundling (`gofront prep`) and static asset copying (`--copy-assets`)**: Bundle npm dependencies for the browser using your project's `rolldown` or `esbuild` install and copy static files configured in `assetCopy`.
- **SPA route fallback in `--serve`**: Extensionless URLs such as `/blog` now fall back to `index.html` so client-side routers work on page reload during development.

## [1.0.1] - 2026-05-04

### Changed
- **Fewer cascading type errors**: An undefined variable or type error no longer triggers a flood of follow-on type errors on every expression that uses that variable.

### Fixed
- **Union type constraints on named interfaces**: Generic functions constrained by a union interface such as `type Pet interface { Cat | Dog }` now reject type arguments that do not match the union.

## [1.0.0] - 2026-04-30

### Changed
- **Fault-tolerant `.d.ts` parsing**: An unsupported declaration in a TypeScript `.d.ts` file now logs a warning and is skipped instead of aborting compilation of the rest of the file.

### Fixed
- **Multi-argument `fmt.Fprintln`/`fmt.Fprint`, generic type arguments, and complex assignments**: `fmt.Fprintln` and `fmt.Fprint` now write all arguments instead of only the first, user-defined types work as explicit type arguments in function calls (`Identity[MyType](x)`), and unsupported compound operators on complex numbers are rejected instead of silently dropping the operator.

## [0.0.9] - 2026-04-24

### Added
- **`else if`, `switch`, and `@templ.Raw` in `.templ` files**: Templates now support `else if` chains, `switch` statements, and raw HTML injection with `@templ.Raw(html)`.
- **Column carets in type errors and faster `--watch` rebuilds**: Type errors now show the exact column and source line, and watch mode caches unchanged files so rebuilds only re-parse edited files.

### Fixed
- **Void HTML elements and `switch` text in `.templ` files**: Void tags (`<br>`, `<img>`, `<input>`) no longer require a trailing `/`, and text inside `switch` cases no longer swallows the next `case` or `default` branch.

## [0.0.8] - 2026-04-22

### Added
- **Expanded standard library (`math/rand`, `unicode/utf8`, `path`, `time`, `io`, `fmt`)**: Added `math/rand`, `unicode/utf8`, `path` (`path/filepath`), `io.Reader` helpers, `fmt.Sscan*`, `time.Time` formatting and parsing, and additional functions across `math`, `sort`, `strings`, `bytes`, and `strconv`.

### Changed
- **Breaking: `time.Now()` returns a `time.Time` value**: `time.Now()` no longer returns a raw millisecond number; call `.UnixMilli()` or `.Unix()` when you need a numeric timestamp.

### Fixed
- **`time.Format` token replacement and stdlib import warnings**: Formatting dates can no longer corrupt values that happen to match another layout token, and importing built-in stdlib packages no longer prints a missing-types warning.

## [0.0.7] - 2026-04-22

### Added
- **Built-in `gom` DOM builder and `io.Writer` support**: `gom.*` is now built into the compiler with HTML element and attribute helpers (`gom.Div`, `gom.El`, `gom.If`, `gom.Map`, `gom.Mount`), and `io.Writer` / `io.WriteString` work with `strings.Builder` and `bytes.Buffer`.
- **Methods on named non-struct types and cross-package type names**: You can now declare methods on named function and slice types (`type Handler func()`), and reference exported types from other packages as `pkg.Type`.

## [0.0.6] - 2026-04-20

### Added
- **`html`, `maps`, `slices`, `regexp`, `strings.Builder`, and `bytes.Buffer`**: Added Go's `maps`, `slices`, `regexp`, and `html` packages, `strings.Builder`, `bytes.Buffer`, and `fmt.Fprint*`.
- **Live-reloading dev server (`--serve`)**: Passing `--serve` (and optional `--port`) starts a local static server that reloads the browser whenever watch mode finishes a build.

### Fixed
- **Directory source maps and shared runtime helpers**: `--source-map` now works for multi-file directory builds with per-file mappings in browser DevTools, and bundling sub-packages no longer duplicates runtime helpers.

## [0.0.5] - 2026-04-17

### Added
- **Generics, complex numbers, iterator functions, and `bytes`**: Added generic functions and structs with type inference and union constraints, `complex64`/`complex128` arithmetic, Go 1.23 `for range` over iterator functions, slice-to-array conversions (`[N]T(s)`), fixed-size array bounds checking, and the `bytes` package.
- **Value pointers (`&x`, `*p`) and built-in minifier (`--minify`, `--mangle`)**: Taking the address of a local variable now allows mutating it through the pointer, and `--minify` uses a built-in zero-dependency minifier with optional identifier mangling (`--mangle`).

### Changed
- **Breaking: `error` is now an interface with `.Error()`**: `errors.New` and `fmt.Errorf` (including `%w` wrapping, `errors.Is`, and `errors.Unwrap`) return objects implementing `error` instead of plain strings, and custom structs with `Error() string` satisfy `error`; replace `err == "msg"` with `err.Error() == "msg"` or `errors.Is`.

## [0.0.4] - 2026-04-17

### Added
- **Method values, method expressions, and struct/array `==`**: Methods can be passed as values (`p.Dist`) or called as expressions (`Point.Dist(p)`), structs and arrays compare by value with `==` and `!=`, multi-return calls forward directly into `f(g())`, and `unicode` and basic `os` helpers are available.
- **Stricter Go checks**: Missing return statements, accessing unexported `pkg.name` symbols across packages, and comparing two slices or maps are now compile errors, `iota` expressions repeat across `const` blocks, and indexing a string (`s[i]`) returns a byte code.

### Fixed
- **Assignments, positional struct literals, `interface{}`, and string `range`**: Blank assignments (`_ = f()`), comma-ok assignments with `=`, positional struct literals (`Point{1, 2}`), and `interface{}` variables now work as in Go, and `for i, r := range s` yields integer rune code points.

## [0.0.3] - 2026-04-16

### Added
- **Core standard library (`strings`, `strconv`, `sort`, `math`, `errors`, `time`) and richer `fmt` verbs**: Added built-in support for common Go standard library packages and width, precision, hex, octal, binary, and scientific `fmt.Sprintf` verbs.
- **Untyped constants, anonymous structs, dot imports, and Go numeric literals**: Added Go untyped constant rules, inline `struct { ... }` types, grouped `type (...)` blocks, `import . "pkg"`, `&^` bit-clear, and binary, octal, hex-float, and underscore-separated number literals; unused local variables and imports are now reported as errors.

### Changed
- **Breaking: type assertions check types at runtime**: `x.(T)` now requires an interface or `any` operand and panics when the dynamic type does not match, and `v, ok := x.(T)` returns the zero value of `T` on failure instead of `x`.

### Fixed
- **Nested `defer`, integer division on named types, and map key evaluation**: `defer` inside nested `if` or `for` blocks inside a `switch` now runs on return, integer division on named integer types truncates toward zero, and indexing a map with a function call (`m[getKey()]`) evaluates the call only once.

## [0.0.2] - 2026-04-14

### Added
- **Type switches, interface embedding, rune literals, and Go 1.22 loop features**: Added `switch x.(type)`, embedded interfaces, rune literals (`'a'`), `[]byte(s)` and `[]rune(s)` conversions, `[...]T` array length inference, `for i := range n`, `min`/`max`/`clear`, labeled `break`/`continue`, bitwise compound assignments, type aliases, sized integer types, struct tags, and import aliases.

### Fixed
- **`new(T)` on basic types, `[]int` conversions, and anonymous IIFEs**: `new(int)` and `new(string)` no longer fail type checking, converting a numeric slice with `[]int(s)` no longer treats elements as strings, and immediately invoked `func(){}()()` literals emit valid JavaScript.

## [0.0.1] - 2026-04-12

### Added
- **Initial release**: Compiles Go-inspired `.go` packages to JavaScript ES modules with structs, interfaces, methods, closures, multiple returns, `defer`/`panic`/`recover`, `async`/`await`, `.d.ts` TypeScript interop, source maps, watch mode, and `gofront init`.

<!-- How to write entries:
- Write for someone upgrading, not for the reviewer reading the diff.
- At most two plain sentences per entry: what is different for them and why it matters.
- Name only the APIs or flags the reader needs to act on; link to docs for full lists.
- Never task, phase, or follow-up IDs, file paths, test fixture names, or internal identifiers.
- One entry per feature or plan: rewrite it as later work lands instead of appending.
- Breaking changes go under Changed, start with **Breaking:**, and say what to do.

  Good: Collision checks are about twice as fast on large maps.
  Bad:  Add 4-wide SIMD triangle-packet kernel in `collision/packet.go` behind `useSIMD` gate (Task 2.3).
-->
