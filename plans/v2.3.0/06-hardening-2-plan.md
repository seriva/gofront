# Hardening 2: Go's Rules, the WASM Facade, the CLI & Test Runner — Design Plan

**Version:** v2.3.0  
**Status:** Completed (2026-12-23)  
**Base branch:** main  
**Related:** Source: audit 2026-12-18/19 (about 1,600 probe runs in 14 batches) on `main` `ff333997`. Every gap re-probed on `origin/feat/hardening` `488c5558` (hardening Phases 1–4 merged) with the same pass counts. Runs after [05-hardening-plan.md](05-hardening-plan.md). Phase 7 builds on that plan's `any` crossing table (its Phases 5–6). Sibling plan: [07-runtime-speed-size-plan.md](07-runtime-speed-size-plan.md), which owns JS map representation (and with it the `__proto__`/`constructor` map-key gaps), `append` growth, integer formatting and bundle size. User decisions 2026-12-19: two plans. Include `Example` functions with `x_test` packages, and typed `panic(err)` across the boundary. `plans/follow-ups.md` (2 open entries on `feat/hardening`: tuple-assignment fuzz order, `import ("gofront/simd"; "./simd")`) is untouched. Those entries wait for `/bs-plan follow-ups`. `/bs-plan review` 2026-12-19: every gap re-probed on `main` `ff333997` and `feat/hardening` `488c5558`, expected outputs and messages confirmed with go1.26.0 (`/usr/local/go/bin/go run`/`vet`); user decision 2026-12-19: blank-field equality joins R9. Line numbers are as on `feat/hardening` `488c5558` unless marked `main`.  
**Release note:** More Go programs behave as Go says they should. `defer` inside a range-over-function loop, conversions of large constants to floats, old-style octal literals such as `017`, and structs with blank `_` fields now work on every target. Go's own literal, declaration and statement rules are now enforced, so some invalid programs that used to compile now fail with Go's error message. When JavaScript code uses a WebAssembly package, its package variables stay current, its pointer values compare correctly, methods on non-struct types can be called, and its errors work with `errors.Is`/`errors.As`. `gofront test` runs `Example` functions and external `_test` packages, and the CLI rejects unknown flags.  

---

## Goal

The 2026-12-18/19 audit found four kinds of defect that the first hardening plan does not cover.
- **Valid Go miscompiles.** A range-over-func `defer` on WASM (wrong order, a loop cut short, lost results), big constants converted to float on WASM, leading-zero literals on JS, the empty statement, and blank identifiers (including blank fields in `==` and map keys on every target).
- **Invalid Go compiles.** The `08` literal, six declaration rules, four statement rules, the constant index/slice/`make` rules and the map literal without a key are missing. Most then crash later with a JS `SyntaxError`, a stack overflow or an internal error, not a diagnostic.
- **The `wasm` facade loses Go semantics.** Package variables are read once. Any two pointer handles inside a compared struct, array or `any` compare equal. Methods on named non-struct types are `undefined`. Errors lose `Unwrap` and their type, and `panic` values lose theirs.
- **The tools and docs lag behind.** The CLI accepts unknown flags, and `-o` without a value writes to stdout. The test runner skips `Example` functions and refuses `package x_test`. The boundary docs miss `complex128`, mis-describe `chan` and leave out package variables.

Each root below is fixed once, in the mechanism every path goes through. No new language features: each change makes a construct behave as Go specifies, or reports a Go-invalid program at its position with Go's wording.

**Done means:**
- Every failing row in Verified Gaps prints Go's output on each target it names (`assertOutput`/`compileHybridProject` in the test file its task names). The rows producing `SyntaxError`, `internal compiler error`, an invalid module or a run-time `TypeError` now produce Go's output or a diagnostic.
- Each new reject fixture in `test/unit/fixtures/conformance/reject/` carries Go's message as `// ERROR "…"` and passes `test/unit/types/conformance.test.js`. `test/unit/cli/conformance-go.test.js`, which runs real Go in CI after hardening Phase 1, confirms Go rejects each fixture.
- `test/unit/cli/cli-core.test.js` shows every command (`prep`, `init`, `test`, `check`, `build`, `dev` and the legacy form) rejects an unknown flag and a missing value with exit code 2 and a usage line. `test/unit/cli/test-runner.test.js` shows `Example` functions run with their `// Output:` and `// Unordered output:` checked on `js` and `wasm`, and a `package x_test` file compiles against its package.
- `docs/hybrid-wasm.md` states the boundary rules as they now behave: package variables, the `complex128` and `chan` rows, handle equality, errors and panics. `docs/usage.md` documents `Example` and `x_test`. `CHANGELOG.md` has one **Breaking:** entry under `### Changed` for invalid programs and unknown flags that are now rejected.
- `npm test`, `npm run test:e2e` and `npm run check` pass at every phase head. `node test/perf/bundle-size.js` stays within its ceilings.

---

## Scope Rule & Boundary Matrix

A change is in scope when it makes a construct Go accepts behave as Go specifies on the targets GoFront documents it for. It is also in scope when it makes a construct Go rejects fail with a positioned diagnostic in Go's wording, or makes the CLI or test runner follow `go`'s rules for the same input. Each fix goes in the shared mechanism named below, not at the single repro.

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `literal-text-verbatim`: the lexer gives each numeric literal one canonical value text (legacy octal `017`/`0_17` → `0o17`; leading-zero decimal floats and imaginaries `08.5`/`09e2`/`017i` → `8.5`/`9e2`/`17i`) and rejects a legacy octal with a digit `8`/`9` (`08`, `0_8`: `invalid digit '8' in octal literal`). Every consumer reads the canonical text, and the raw text is kept only for diagnostics | `readNumber` (`src/lexer/lexer.js:499`, `_readDecimalNumber`), push sites `:738-744,847-849`. Consumers: `Number(x.value)` ×17 (`src/typechecker/resolve.js:727,956`, `src/typechecker/types.js:577`, `src/backend/js/expressions.js:585,5258`, `src/backend/wasm/boundary.js:413`, `src/backend/wasm/emit.js:1575,1577`, `src/backend/wasm/emit-exprs.js:1564,1670,1776`, `src/backend/wasm/emit-stmts.js:1145`, `src/backend/wasm/globals.js:137,326`, `src/backend/wasm/stdlib/simd.js:459,464,482`), `BigInt(x.value)` ×6 (`src/backend/wasm/emit-exprs.js:1371,1406,2812`, `src/backend/wasm/emit-stmts.js:4056,4095,4128`; `BigInt("017")` is `17n`), the `ImagLit` fold `Number(String(expr.value)…)` (`src/typechecker/constants.js:318`), JS literal emission, and `constFromLit`'s private octal rewrite (`src/typechecker/const-fold.js:220`). `_` separators are already dropped by the lexer | |
| **In scope: core** | Root `stmt-dispatch-semicolon`: the statement parser treats a lone `;` as Go's empty statement | `_parseStmt` (`src/parser/statements.js:113`); labels already use `{kind:"Block",stmts:[]}` (`:147`) | |
| **In scope: core** | Root `checker-decl-rules`: Go's declaration rules, checked once where each declaration is registered or each type name resolved | `_registerFuncDecl` (`src/typechecker/index.js:2101`), method registration (`:2203-2220`), `_resolveStructType` (`src/typechecker/resolve.js:1169`) and generic instantiation (`L[T]` inside `L`), `resolveTypeNode` TypeName (`:340`: every use of a generic type name — var, parameter, field, conversion), the one parameter-list check shared by `FuncDecl`, `FuncLit` and `FuncType` | |
| **In scope: core** | Root `checker-stmt-rules`: `fallthrough` placement (last statement of a non-final clause, never nested in a block), duplicate type-switch cases (by type identity: `byte`/`uint8`, `nil`) and shadowed result parameters at a bare `return` (any inner scope, including `if`/`for`/`switch` init) | `fallthrough` check (`src/typechecker/statements.js:1194-1197`), expression-switch duplicates only (`:820`) | |
| **In scope: core** | Root `checker-const-index`: one constant-index rule (representable as `int`, non-negative, in range for constant-length operands — arrays, pointers to arrays and constant strings, for index and slice alike — and `lo <= hi <= max`) used by index, slice, string and `make` operands | `_checkArrayBoundsExpr` (`src/typechecker/expressions.js:1386`, index only: `a[1:5]` on `[3]int` is accepted), the shared-buffer check (`:1694`) | |
| **In scope: core** | Root `map-lit-elements`: every element of a map composite literal must be a key/value pair | `_checkMapCompositeLit` skips non-KeyValue elements (`src/typechecker/expressions.js:3939`) | |
| **In scope: core** | Root `blank-ident-names`: `_` declares nothing. Blank functions and methods are not registered or exported. A blank struct field always holds its zero value (Go never stores into it), so a composite-literal element for it is evaluated and discarded, it never takes part in `==` or map-key identity, and nothing selects it by name | "_ redeclared" (`src/typechecker/index.js:2102-2103`); export `${recv}_${name}` (`src/backend/wasm/index.js:398`); the `fmt` formatter generator writes `x._` as Go source (`src/lower/fmt-formatters.js:541` `structArg`), which WASM renamed to `_${n}` (`src/backend/wasm/types.js:479`) and then fails to select ("Unknown field '_'", `src/backend/wasm/emit-exprs.js:822`); composite-literal stores (`src/backend/wasm/emit-exprs.js:770` `_emitFieldInit`, the JS struct constructor) keep the element, so JS `__equal` (`src/backend/js/runtime.js:1428`), JS key descriptors (`src/backend/js/type-info.js:864` `_structKeyFields`), WASM `_emitStructEq` (`src/backend/wasm/emit-exprs.js:2463`) and `emitKeyHash` (`src/backend/wasm/emit-maps.js:298`) all see it | |
| **In scope: target-specific** | Root `wasm-const-conversion`: WASM `T(x)` of a constant `x` to a float or complex type uses the checker's folded value, as integer targets already do | `emitTypeConversion` ignores `conv._const` (`src/backend/wasm/emit-exprs.js:3014`, `convert_` at `:3146`), integer path `_emitFoldedIntConversion` (`:1639`) | |
| **In scope: target-specific** | Root `rangefunc-defer-owner`: a `defer` in a range-over-func loop body registers on the enclosing function's defer list on WASM, as it does on JS, so the yield closure has no defer epilogue of its own (today that epilogue also makes `yield` return `false` and loses `return x` from the body) | yield FuncLit built by `getOrCreateIteratorFuncLit` (`src/lower/range.js:43`), lifted by `src/backend/wasm/index.js:476-491`, `emitDeferStmt` (`src/backend/wasm/emit.js:751`) → `this.defersLocalIndex` (allocated `:484`), `hasDefer` stops at FuncLit (`src/lower/functions.js:21`); JS control `__defers.push` (`src/backend/js/statements.js:500`) | |
| **In scope: target-specific** | Root `facade-pkg-vars`: exported package variables of a `wasm` package are read and written live, through facade accessors | `const X = outExpr(__w.__var_X())` at load (`src/backend/wasm/boundary.js:3017-3021`), `collectVarDecl` (`:736`) | |
| **In scope: target-specific** | Root `handle-identity`: a facade handle's identity is its `__ref`. The deep comparison `__equal` and `errors.Is` use it, so a handle inside a compared struct, array or `any` compares by identity | `HELPER_EQUAL` walks `Object.keys` into `__ref`, an opaque WasmGC ref with no keys, so any two handles compare equal (`src/backend/js/runtime.js:1428-1458`). Direct `p == q` (`===`) and map keys (`docs/go-compatibility.md:323`: a pointer key is its identity) are already right | |
| **In scope: target-specific** | Root `facade-method-owners`: every named type with exported methods gets a facade method owner, whatever its underlying type | `collectMethodMeta` returns without `meta.structByName[recv]` (`src/backend/wasm/boundary.js:746-749`); JS call `${info.cls}.$${field}(...)` (`src/backend/js/expressions.js:1935,1976,2010`) | |
| **In scope: target-specific** | Root `facade-error-panic`: errors and panic values cross the facade as Go values. An error keeps `Unwrap` and its dynamic type; a panic value keeps its type through hardening's `anyout` | `class GoError` with only `Error()`/`__ref` (`src/backend/wasm/boundary.js:2957-2985`), `env.panic(msg)` stringifies (`:2322-2331`) | |
| **In scope: core** | Root `cli-flag-parsing`: one flag-spec parser for every command. Unknown flags and missing values are usage errors | `parsePrepArgs` (`src/cli/cli-core.js:342`), `parseTestArgs` (`:367`), `parseCheckArgs` (`:582`), `parseBuildArgs` (`:685`), `parseLegacyArgs` (`:981`), `parseDevArgs` (`:1222`), the `--target`/`--js-only` pre-pass `parseTargetFlag`/`stripTargetFlag` (`:95,136`), and `init`, which reads `args[1]` inline in the entry point (`src/index.js:71-72`). Every parse call in `src/index.js` sits outside its `try`, so a throw would print a stack trace | |
| **In scope: core** | Root `test-discovery`: the test runner discovers `Test`, `Benchmark` and `Example` functions, and accepts the `<pkg>_test` package name as Go does | `src/cli/test-runner.js:39-90`, driver `testing.GofrontMain(...)` (`:140`, `main`), "Mixed package names" without a position (`src/compiler.js:996`) | |
| **In scope: core** | Boundary docs match the facade | `docs/hybrid-wasm.md` marshalling table: no `complex128` row; `chan` row claims a boundary rejection, but channels do not parse; package variables undocumented | |
| **Excluded: deferred** | JS map keys `__proto__`, `constructor`, `toString`, `hasOwnProperty` | probe batch `g` (100/144) | Same root as the map representation; scheduled in [07-runtime-speed-size-plan.md](07-runtime-speed-size-plan.md) Tasks 7–10 (user decision 2026-12-19: null-prototype maps) |
| **Excluded: deferred** | `complex64`/`complex128` across the facade | "not yet supported (planned)" | A new crossing kind, not a defect. This plan documents the existing rejection |
| **Excluded: deferred** | Channels | do not parse | Language feature; documented limitation in `docs/go-compatibility.md` |
| **Excluded: runtime / platform** | A JS-side pointer inside a compared struct, array or `any` compares by contents (`H{&T{}} == H{&T{}}` and `G{&x} == G{&y}` with `x == y` are `true` on js, `false` on wasm and in Go) | review batch `r7` | Documented JS-representation limitation (`docs/go-compatibility.md:342`, *Erased generics & dynamic types on JS*): a struct pointer is the struct object. Only facade handles, which have no visible contents, change (R3) |
| **Excluded: deferred** | Handwritten JS importing a `wasm` package reads `X` as a snapshot | facade `export const X` | ESM bindings can't be live without a refresh after every call. Handwritten JS gets `getX()`/`setX()` instead (Task 6.1) and `X` stays the documented load-time value |
| **Excluded: deferred** | `plans/follow-ups.md` entries | tuple-assignment fuzz order; `import ("gofront/simd"; "./simd")` | Never scheduled without the user's answer (`/bs-plan follow-ups`) |

---

## Verified Gaps & Baseline Audit

Probes: batch runners under the session scratchpad compiled each snippet with `node src/index.js` on `js`, `both` and `wasm` and diffed the output against Go's specified output (the Go toolchain download was denied, so expectations come from the spec). Hybrid batches `h1`–`h3` build a `wasm` package plus a `js` consumer with `compileHybridProject`. Pass counts on `main` `ff333997`, identical on `feat/hardening` `488c5558`: `a` 275/281, `c` 194/207, `e` 50/168, `f` 194/228, `g` 100/144, `h` 43/66, `i` 33/42, `j` 18/24, `h1` 87/102, `h2` 1/14, `h3` 3/9. Review batches `r1`–`r8` (2026-12-19, `/bs-plan review`, `.probes/` runners over `runProgram`/`compileHybridProject` on js, both and wasm; rejects via `node src/index.js <file> --check`; expectations from go1.26.0) added the sibling rows marked *(review)*.

### R1 `rangefunc-defer-owner` (WASM)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Range-over-func `defer` | `func f() { for x := range seq2 { defer fmt.Println("d", x) }; fmt.Println("end") }` with `f(); fmt.Println("after")`: Go prints `end`, `d 2`, `d 1`, `after`. On WASM each defer runs when its yield call returns, so the `d` lines print before `end` | batch `c`; `emitDeferStmt` pushes onto the lifted yield closure's own `defersLocalIndex` (`src/backend/wasm/emit.js:751`) |
| Sibling: `yield` result *(review)* | with a `defer` in the body, `yield` returns `false` on WASM, so the iterator stops after the first element. `seq2` printing `yield`'s result: Go `y1 true`, `y2 true`, `end`, `d 2`, `d 1`; WASM `d 1`, `y1 false`, `d 2`, `y2 false`, `end`. With `if !yield(1) { return }` the repro above prints only `d 1`, `end` | batch `r3` (`rf-yieldret`); control without `defer` prints Go's order on WASM |
| Sibling: `break` / `return` in the body *(review)* | `for x := range seq2 { defer …; if x == 2 { break } }` over `1..3`: Go `stop 2`, `end`, `d 2`, `d 1`; WASM `d 1`, `stop 1`, `end`. `if x == 2 { return x }` in `func g() int`: Go returns `2` after `d 2`, `d 1`; WASM `d 1` then `0` | batch `r4` (`rf-break`, `rf-return`) |
| Sibling: named result *(review)* | `func h() (r int) { for x := range seq2 { defer func() { r += x }() }; return 10 }` over `1..3`: Go `16`; WASM `10` | batch `r2` (`rf-defer-retval`) |
| Sibling: owner kinds *(review)* | the same wrong order when the owner is a closure, a method or a generic function | batch `r2` |
| Sibling: nested range-over-func | `defer` two range-func loops deep: same wrong owner | batch `c` |
| Sibling: `recover` | a deferred `recover()` in a range-func body, with `panic` after the loop, does not catch it on WASM (the defer has already run): Go `rec boom`, `rec <nil>`, `after`; WASM uncaught `boom` | batch `c`, `r2` |
| Control: plain closure with `defer` returning a value | `func() bool { defer …; return true }()` returns `true` on WASM, so the lost result is specific to yield closures | batch `r4` |
| Control: JS / `both` | all three print Go's order | `__defers.push` to the shared lexical list (`src/backend/js/statements.js:500`) |
| Control: `defer` in a plain closure inside the loop body | runs at the closure's return on every target, which is correct | batch `c` |

### R2–R5 `wasm` facade

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| R2 package var read | `var Count int` with `func Inc() { Count++ }` in a `wasm` package. A `js` consumer calling `w.Inc(); fmt.Println(w.Count)` prints `0`; Go prints `1` | batch `h2`; `const X = outExpr(__w.__var_X())` at load (`src/backend/wasm/boundary.js:3017-3021`) |
| R2 package var write | `w.Count = 5` in the consumer throws `TypeError: Assignment to constant variable` at run time | batch `h2` |
| Sibling: `string`/`[]int` package vars | same snapshot behaviour | batch `h2` |
| Sibling: `w.Count++`, `w.S += "x"`, `p := &w.Count; *p = 7` *(review)* | `TypeError: Assignment to constant variable` | batch `r5` |
| Control: `shared` buffer vars | the view stays live, which is correct | `collectVarDecl` shared branch (`:736`) |
| R3 handle inside a compared struct *(review: corrected)* | `type H struct{ p *w.T }`: `H{w.NewN(1)} == H{w.NewN(2)}` is `true` (two distinct handles, different contents); Go `false` | batch `r5`/`r6` on `main` and `feat/hardening`; `__equal` recurses through `Object.keys` into `__ref`, an opaque WasmGC ref with no own keys, so every pair of refs is equal (`src/backend/js/runtime.js:1428-1458`) |
| Sibling: array and `any` *(review)* | `[1]*w.T{w.New()} == [1]*w.T{w.New()}` → `true`; `var a, b any = H{…}, H{…}; a == b` → `true`; Go `false` | batch `r5`/`r6` |
| Control *(review: was listed as gaps)* | `w.New() == w.New()` → `false`, `p == p` → `true`, nil handles equal each other and `nil`, `var a, b any = w.New(), w.New(); a == b` → `false`; `map[*w.T]int` with two handles → `len` 2, lookup by the same handle finds it, `map[H]int`/`map[[1]*w.T]int` keep 2 keys. The batch `h1` `== true` and map-key `TypeError` rows do not reproduce on `main` or `feat/hardening` | batch `r5`/`r6` |
| R4 named non-struct methods | `type C int; func (c C) Double() C` in a `wasm` package; `w.C(3).Double()` in the consumer → `ReferenceError: C is not defined`. Also named `[]int`, func and `string` receivers | batch `h1`; `collectMethodMeta` (`src/backend/wasm/boundary.js:746-749`) |
| Control: `both`-target package | same program passes | batch `h1` |
| R5 `errors.Is` through wrapping | `return fmt.Errorf("x: %w", ErrNotFound)` in the `wasm` package; `errors.Is(err, w.ErrNotFound)` → `false`; Go `true` | batch `h3`; `class GoError` has only `Error()`/`__ref` (`:2957-2985`) |
| R5 `errors.Unwrap`, `errors.As` (pointer and value targets) | `nil` / `false`; Go returns the wrapped error / `true` | batch `h3` |
| R5 `panic(err)`, `panic(42)` | `recover()` in the consumer gets a plain `Error` with the stringified message. `r.(error)` and `r.(int)` fail | batch `h3`; `env.panic(msg)` (`:2322-2331`) |
| Control: `panic("s")` | recovered as the string, which is correct | batch `h3` |
| Control: an unwrapped error's `Error()` | correct | batch `h3` |

### R6 `wasm-const-conversion` (WASM)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `float64(1<<64)` | prints `0`; Go `1.8446744073709552e+19` | batch `i`; the operand is emitted as `i64` and then `f64.convert_i64_s` (`src/backend/wasm/emit-exprs.js:3014,3146`) |
| `float64(1<<63)` | negative; Go `9.223372036854776e+18` | batch `i` |
| `float64(1e20)` with an integer-valued constant | `7.77e18`-range garbage; Go `1e+20` | batch `i` |
| Siblings: `float32(…)`, `complex128(…)` | same | batch `i` |
| Siblings: named float type `F(1<<64)`, `const c = 1 << 64; float64(c)` *(review)* | `0`; Go `1.8446744073709552e+19` | batch `r2` |
| Control: implicit `var f float64 = 1 << 64`, an argument `f(1<<64)` to a `float64` parameter, `complex64(1<<40)`, integer targets | correct | `_emitFoldedIntConversion` (`:1639`); batch `r2` |

### R7 `literal-text-verbatim`

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| JS `017`, `00`, `08.5`, `09e2`, `017i` | strict-mode `SyntaxError` (octal literal) when the bundle loads | batch `j`; the JS backend emits `lit.value` verbatim |
| Siblings: index, slice bound, `make` length positions | same `SyntaxError` | batch `j` |
| `var a [010]int; fmt.Println(len(a))` | `10` on every target; Go `8` | batch `j`; `Number("010")` is 10 in `src/typechecker/resolve.js:727` (and the other `Number`/`BigInt(x.value)` sites) |
| Siblings *(review)* | `0_17`, `-017`, `for i := 0; i < 010; i++`, `x / 010`, `const c = 010`, a package-level `var g = 017`, `var f float32 = 017`: JS `SyntaxError` | batch `r1` |
| `08`, `0_8` *(review)* | accepted: WASM prints `8`, JS `SyntaxError`; Go: `invalid digit '8' in octal literal` | batch `r1`; go1.26.0 `vet`. `_readDecimalNumber` has no octal-digit check |
| Controls: `[...]int{010: 9}`, `1<<010`, `0o10`, `0x10`, `1_0`, `[1_0]int`, hex floats `0x1p-2` | correct (they go through `constFromLit`, or the lexer already rewrote the text) | `src/typechecker/const-fold.js:220`; batch `r1` |

### R8 empty statement

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `for { ; break }`, `if x { ; }`, `;;` at statement start, `case true: ;` | parse error "Unexpected token in expression: ';'"; Go accepts | batch `f`, `r2`; `_parseStmt` has no `T.SEMICOLON` case (`src/parser/statements.js:113`) |
| Not tested: `L: ;` *(review: was a control)* | fails the same way (the label path only accepts `}`/`case`/`default` after `:`, `:147`), but Go rejects every labeled empty statement no `goto` targets (`label L defined and not used`) and GoFront has no `goto`, so no valid program reaches it. The `;` case fixes it by construction | batch `r3`; go1.26.0 |

### R9 `blank-ident-names`

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Two `func _() {}` | "_ redeclared"; Go accepts | batch `h`; `src/typechecker/index.js:2101-2103` |
| Two methods `func (T) _() {}` | "_ redeclared" on the checker; WASM duplicate export `T._` | batch `h`; `src/backend/wasm/index.js:398` |
| `fmt.Println(S{1, 0, 2})` with `struct{ a int; _ int; b int }` | WASM internal error "Unknown field '_'"; Go `{1 0 2}`. Also `%+v` (Go `{a:1 _:0 b:2}`) and two blank fields `_, _ int` | batch `h`, `r2`; the generated formatter selects `x._` (`src/lower/fmt-formatters.js:541`), which WASM renamed (`src/backend/wasm/types.js:479`) and cannot find (`src/backend/wasm/emit-exprs.js:822`, stack via `emitCompositeLit` → `_emitFieldInit` → `emitSelectorExpr`) |
| Blank field value *(review)* | `fmt.Println(S{1, 5, 2})`: Go `{1 0 2}` (the element is never stored); JS prints `{1 5 2}` | go1.26.0; batch `r8` |
| Blank field in `==`, map keys, `any` *(review)* | `S{1, 5, 2} == S{1, 6, 2}`: Go `true`, every target `false`. `map[S]int` with both: Go `len` 1, every target 2. `var x, y any = …; x == y`: Go `true`, every target `false` | batch `r8`; go1.26.0 |
| Control: JS prints `S{1, 0, 2}` as `{1 0 2}`; `S{1,0,2} == S{1,0,2}` is `true` on WASM | correct | batch `h`, `r2` |

### R10–R13 invalid Go accepted (batches `d`, `e`: 50/168 rejected)

| Area | Finding (Go's message) | Evidence & Probe Reference |
|---|---|---|
| R10 `func main() int`, `func main(x int)` | accepted; Go: `func main must have no arguments and no return values` | batch `e`; no such message in `src/typechecker` |
| R10 `func init() int`, `func init(x int)`, `init` referenced as a value or called (`init()`) | accepted; Go: `func init must have no arguments and no return values`, `undefined: init` | batch `e`, `r5` |
| R10 `type T struct{ t T }`, `type A [2]A`, mutual `A`/`B`, `type A [1]struct{ a A }`, generic `type L[T any] struct{ next L[T] }` *(review: last two)* | JS run: `Maximum call stack size exceeded` (struct, mutual, generic) or internal error (arrays); Go: `invalid recursive type: T refers to itself` (self), `invalid recursive type A` (mutual) | batch `e`, `r5` |
| Control *(review)* | `*T`, `[]T`, `map[int]T`, `func() T` fields, generic `*L[T]`, `type I interface{ M() I }` compile and run | batch `r5` |
| R10 field and method with one name | accepted, then JS `__r.X.bind is not a function` at run time; Go: `field and method with the same name X` (also for a pointer receiver, where GoFront reports `cannot call pointer method X on T` only at the use) | batch `e`, `r5` |
| R10 `struct{ *I }` with `I` an interface | accepted; Go: `embedded field type cannot be a pointer to an interface` | batch `e` |
| R10 `var x List` with `type List[T any]`; also a parameter `func f(l List)`, a field `struct{ l List }`, a conversion `List(nil)` *(review: last three)* | accepted; Go: `cannot use generic type List[T any] without instantiation` | batch `e`, `r5`; only functions are checked (`src/typechecker/expressions.js:289`) |
| R10 `func f(a ...int, b int)`; also in a `func` literal and a `func` type *(review)* | accepted; Go 1.26: `can only use ... with final parameter` | batch `e`, `r5`; go1.26.0 `vet` (the earlier `… in list` wording is older Go) |
| R11 `fallthrough` in the final case (also after `default:`) | accepted; Go: `cannot fallthrough final case in switch` | batch `e`, `r6`; `src/typechecker/statements.js:1194-1197` |
| R11 `fallthrough` not last in its clause, or nested in an `if`/`for` block *(review: nested)* | accepted; Go: `fallthrough statement out of place` | batch `e`, `r6` |
| R11 `case int, int:` in a type switch; also `case int: case int:`, `case nil: case nil:`, `case byte: case uint8:` *(review)* | accepted; Go: `duplicate case int in type switch` (`… uint8 …`, `… nil …`) | batch `e`, `r6`; only expression switches are checked (`:820`) |
| R11 bare `return` with a shadowed result, in a block or in an `if` init (`if n := 1; n > 0 { return }`) *(review: `if` init)* | accepted; Go: `result parameter err not in scope at return` | batch `e`, `r6` |
| R12 `s[-1]` (slice), `"abc"[-1]`, `"abc"[5]`, `const s = "abc"; s[3]`, `s[2:1]`, `s[-1:]`, `s[0:2:1]`, `"abc"[1:5]` | accepted (then a run-time panic, or none); Go: `invalid argument: index -1 (constant of type int) must not be negative`, `invalid argument: index 5 out of bounds [0:3]`, `invalid slice indices: 1 < 2` | batch `e`, `r6`; only arrays are checked (`src/typechecker/expressions.js:1386`) |
| R12 array slice `a[1:5]` on `[3]int` *(review)* | accepted; Go: `invalid argument: index 5 out of bounds [0:4]` | batch `r6`; `_checkArrayBoundsExpr` checks index expressions only |
| R12 `s[1<<70]` *(review)* | accepted; Go: `1 << 70 (untyped int constant 1180591620717411303424) overflows int` | batch `r6`; go1.26.0 |
| R12 `make([]int, -1)`, `make([]int, 3, 1)`, `make(map[int]int, -1)` | accepted; Go: `… must not be negative`, `invalid argument: length and capacity swapped` | batch `e` |
| R12 `s[1:2:3]` on a string | accepted; Go: `invalid operation: 3-index slice of string` | batch `e` |
| R13 `map[string]int{1}` | JS `SyntaxError`, WASM internal error; Go: `missing key in map literal` | batch `e`; `src/typechecker/expressions.js:3938` |
| Controls | array constant index bounds (`a[5]`, `p[5]` through `*[3]int`), array-literal keys (`[]int{-1: 1}`, `[2]int{5: 1}`), `make([]int, 1.5)`, expression-switch duplicates, `fallthrough` outside a switch and in a type switch are rejected correctly. A variable string `s[5]` is accepted and panics at run time, as in Go. A bare `return` after the shadowing inner block has ended is accepted, as in Go | batch `e`, `r6` |

### CLI and test runner

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Unknown flags | `gofront build --bogus src`, `gofront test --nope dir`, `gofront check -x dir`, `gofront prep --zzz dir`, `gofront main.go --qqq` exit 0 and ignore the flag; Go's tools exit 2 with `flag provided but not defined` | six parsers in `src/cli/cli-core.js` (342, 367, 582, 685, 981, 1222); none rejects unknown flags; batch `r7` |
| `init` *(review)* | `gofront init --zzz n` exits 0 and scaffolds a project in a directory named `--zzz` | `src/index.js:71-72` reads `args[1]` with no parser; batch `r7` |
| Missing value *(review: corrected)* | legacy `gofront main.go -o` writes the bundle to stdout; `gofront build src -o`, `gofront build src --port` and `gofront test src -run` exit 0 and ignore the flag | `parseLegacyArgs` (`:988` `argv[outputFlag + 1] ?? null`), `parseBuildArgs` (`:702`); batch `r7` |
| `Example` functions | `func ExampleHello() { fmt.Println("hi") }` with `// Output: hi` is neither run nor checked; Go runs and compares it | `src/cli/test-runner.js:39-90` discovers `Test`/`Benchmark` only; the lexer drops comments (`src/lexer/lexer.js:270`) |
| `package foo_test` | `Mixed package names in <dir>: foo, foo_test`, without a file or position; Go compiles it as a separate package that imports `foo` | `src/compiler.js:976` |
| Sibling: genuinely mixed names (`foo`, `bar`) | error names no files; Go: `found packages foo (a.go) and bar (b.go) in <dir>` | `src/compiler.js:976` |

### Docs

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `docs/hybrid-wasm.md` marshalling table | no `complex128` row, although the boundary rejects it with "not yet supported (planned)"; the `chan` row claims a boundary rejection, but channels don't parse; package variables aren't described | read of the table; batch `h1` |

---

## Approach

### 1. Architecture & Design Decisions

- **Literals (R7).** `readNumber` returns `{ n, raw }`. `n` is canonical text that JS accepts and `Number()`/`BigInt()` read as Go does:
  - a legacy octal integer → `0o…`;
  - a leading-zero decimal float or imaginary → its leading zeros stripped, with at least one digit kept;
  - a legacy octal integer containing `8` or `9` (`08`, `0_8`; not a float or imaginary) → the lexer error `invalid digit '8' in octal literal` at the literal;
  - `_` separators are already removed by today's lexer.

  The token keeps `raw` for diagnostics. With that, all 17 `Number(x.value)` sites, the 6 `BigInt(x.value)` sites, the `ImagLit` fold and the JS emitter are right by construction, and `constFromLit`'s private octal rewrite is deleted. This was chosen over patching each consumer, which would leave the next new site wrong.
- **Empty statement (R8).** `_parseStmt` returns `{kind:"Block",stmts:[]}` for `;`, reusing the label form, so no backend change is needed.
- **Checker rules (R10–R13).**
  - Each rule lives where its declaration or statement is first seen.
  - Recursive types use a resolving-set walk in `_resolveStructType`/array resolution and generic instantiation (`L[T]` inside `L`); pointer, slice, map, chan, func and interface types break a cycle.
  - Uninstantiated generic types are rejected in `resolveTypeNode`'s TypeName case, so var, parameter, field and conversion uses share one check. The `...` rule lives in the one parameter-list check that `FuncDecl`, `FuncLit` and `FuncType` share.
  - `fallthrough` is valid only as the last statement of a non-final clause: the switch checker records the clause's final statement, and any other `fallthrough` (including one nested in a block) is out of place. Type-switch duplicates compare by type identity, so `byte`/`uint8` collide.
  - The constant-index rule is one helper, `_checkConstIndex(expr, length|null, what)`, called from index, slice (arrays, pointers to arrays, constant strings, slices), string-slice and `make`. It checks `int` representability first and returns the folded value, so slice-bound ordering reuses it.
  - Messages copy `go/types` wording, because fixtures are checked against real Go.
- **Blank identifiers (R9).**
  - `_registerFuncDecl` and method registration skip the scope insert for `_`.
  - The WASM backend never exports a `_` method.
  - A blank field always holds its zero value, as in Go (go1.26.0 prints `S{1, 5, 2}` as `{1 0 2}`). The checker marks each composite-literal element that lands on a `_` field (`_blankField`); both backends' struct-literal emitters evaluate it for its side effects, in order, and store the field's zero value. Equality (`__equal`, `_emitStructEq`) and map keys (`_structKeyFields`, `emitKeyHash`) are then right by construction, with no change to them.
  - The `fmt` formatter generator (`structArg`, `src/lower/fmt-formatters.js:535`) describes a `_` field as its type's zero value instead of selecting `x._`, so no backend looks a blank field up by name.
- **WASM constant conversion (R6).** When `conv._const` is set and the target is a float or complex type, `emitTypeConversion` emits an `f64.const`/`f32.const` from the folded value, mirroring `_emitFoldedIntConversion`.
- **Range-func `defer` (R1).**
  - Lowering marks each yield FuncLit `_deferOwner = <enclosing FuncDecl/FuncLit>`.
  - `hasDefer` counts defers inside `_isYieldClosure` bodies toward the owner, so the owner allocates its defer list, and the yield closure no longer counts as deferring.
  - The WASM lifter passes the owner's defer list into the lifted closure as a captured local, and `emitDeferStmt` pushes there when `_deferOwner` is set. The yield closure then has no defer epilogue, so its `return true`, the body's `break`/`return x` signalling and the owner's named results go through the existing paths unchanged.

  JS already behaves this way lexically, so only lowering and WASM change. A JS-side change was rejected because it is already right.
- **Package variables (R2).**
  - The facade emits `__get_X()`/`__set_X(v)`; WASM gets a setter export per exported var.
  - The JS backend, for a selector whose package is a `wasm` facade, calls the getter on reads and the setter on assignment, including `op=` and `++`. `&w.X` builds the accessor reference the JS backend already uses for `&s.Field`, over the getter and setter.
  - Handwritten JS gets `getX`/`setX` exports. `X` stays as a load-time snapshot, documented as such.
- **Handle identity (R3).**
  - `HELPER_EQUAL` treats an object with `__ref` as a handle and compares `a.__ref === b.__ref`. WasmGC refs keep JS identity.
  - Direct `==` already compiles to `===` and map keys already encode a pointer by identity, so neither changes. The earlier `WeakMap` key-encoding design was dropped in review: its repro does not reproduce.
- **Named non-struct methods (R4).** `collectMethodMeta` builds a method owner class for every named type with exported methods. For non-struct types the owner has only the static `$Method(recv, …)` forwarders the JS codegen calls.
- **Errors and panics (R5).**
  - `errout` stores `__type` (the dynamic type's facade name) and a lazily bound `Unwrap()` that calls a new `__err_unwrap(ref)` export. That export returns the wrapped error, or a joined list for `Unwrap() []error`.
  - `errors.Is` then works through R3 identity, and `errors.As` matches `__type` against the target's facade type.
  - `env.panic` receives the panic value through hardening's `anyout` and throws a `GoPanic` carrying it, so the consumer's `recover()` returns the typed value.
- **CLI flags.**
  - New module `src/cli/flags.js`: `parseFlags(argv, spec)` takes spec entries `{ name, alias, takesValue, repeat }`.
  - It returns `{ flags, positionals }` or throws `UsageError("flag provided but not defined: -x")` / `UsageError("flag needs an argument: -o")`.
  - The six parsers, a new `parseInitArgs`, and the `--target`/`--js-only` pre-pass become specs plus their positional rules.
  - `src/index.js` is a top-level script with no `main`, and it must not hold logic. So `cli-core.js` exports `parseCommandArgs(cmd, argv)`, which runs the command's spec, prints `UsageError`'s message and the command's usage line to stderr, and exits 2. `src/index.js` only swaps each `parseXArgs(...)` call (and `init`'s `args[1]`) for it.
- **Test runner.**
  - Discovery adds `Example*` functions: no parameters and no results. Their names follow Go's suffix rules: `Example`, `ExampleF`, `ExampleT_M`, `_suffix`.
  - The expected output comes from the last comment group of the body, read from the source text using the function's end position, since the lexer drops comments.
  - Capture uses a new intrinsic pair, `testing_capture_begin`/`testing_capture_end`, declared with `//gofront:intrinsic` in `stdlib/testing/testing.go` and registered next to `os_write` in `src/typechecker/types.js:257`. It buffers host fd 1 writes in `os_write` (`src/backend/js/index.js:224`, `src/backend/wasm/boundary.js:2367`, `src/backend/wasm/natives.js:72`).
  - `testing.GofrontMain` gets a `[]GofrontExample` table and compares outputs. `Unordered output` compares sorted lines.
  - `x_test`: `compileFiles` splits the `<pkg>_test` files into a second package that imports the package under test by its directory path. The driver imports both. Any other name mismatch reports Go's `found packages A (a.go) and B (b.go)` at the first file of the second package.

### 2. Invariants & Safety Bounds
- Valid programs that already compiled produce byte-identical output, except where a row above changes behaviour: literal canonicalization changes only leading-zero literals, blank-field zeroing changes only composite literals of structs with `_` fields, and the facade accessors change only `wasm`-package variables. `test/unit/wasm/golden.test.js` and the example builds stay unchanged otherwise.
- Every new diagnostic carries a source position and Go's wording. No new rule may reject a program in `test/unit/fixtures/conformance/accept/`.
- Natives stay function-level, and the four-way natives test (`test/unit/stdlib/natives.test.js`) is untouched.
- The flag parser keeps every currently documented flag spelling (`-v`, `--verbose`, `-run`, `-bench`, `--dom`, `-o`, `--release`, …). `docs/usage.md` is the list `test/unit/cli/cli-core.test.js` checks against.

### 3. Edge Cases & Error Handling
- `0` alone and `0.`, `0e1` and `0i` stay valid, as do `08.5`, `08e2` and `08i` (decimal by Go's rules). `08` and `0_8` are new lexer errors (`invalid digit '8' in octal literal`); today they are accepted. `0x`/`0b`/`0o` forms and hex floats are untouched.
- A blank-field element with side effects (`S{1, f(), 2}`) still calls `f` once, in source order.
- `defer` inside a range-func loop inside a closure registers on the closure, its nearest real function. A yield closure that escapes after the loop has finished panics on JS and WASM alike, as hardening defines today.
- A recursive type through a type parameter (`type L[T any] struct{ next *L[T] }`) is valid; the pointer breaks the cycle.
- A bare `return` is fine when the shadowing declaration is in an inner block that has ended. Only result parameters shadowed at the point of the `return` are reported.
- A facade handle with a `nil` `__ref` is a nil pointer. Two nil handles are equal, and one equals `nil`.
- A `UsageError` raised inside `gofront dev` reports and exits before the server starts.
- An `Example` without an output comment is compiled but not run, as in Go. A panic inside an example fails it with the panic text.

---

## Implementation Tasks

### Phase 1: Literals and the empty statement
- [x] Task 1.1: Canonical numeric literal text in the lexer
  - Files: `src/lexer/lexer.js`, `src/typechecker/const-fold.js`, `src/typechecker/constants.js`
  - Test: `test/unit/compiler/lexer-parser.test.js`: token values for `017`, `0_17`, `00`, `08.5`, `09e2`, `017i`, `08i`, `1_0` (`0o17 0o17 0 8.5 9e2 17i 8i 10`), each with `raw` kept. Reject fixture `octal_invalid_digit.go` (`_ = 08` → `// ERROR "invalid digit '8' in octal literal"`; `0_8` alike). `test/unit/language/constants.test.js` (js, both, wasm): `fmt.Println(017, 00, 08.5, 09e2, 017i, 0_17)` → `15 0 8.5 900 (0+17i) 15`; `var a [010]int; len(a)` → `8`; `s[010]`, `s[01:02]` and `make([]int, 010)` in index, slice and `make` positions; the `BigInt` consumers `for i := 0; i < 010; i++`, `x / 010` and `const c = 010; var x int64 = c`; `-017` and a package-level `var g = 017`
  - Done when: every R7 row prints Go's output or Go's diagnostic, `constFromLit` has no octal branch of its own, and `CHANGELOG.md` has the **Breaking:** entry for invalid programs now rejected (starting with `08`; rewritten by Phases 2, 3 and 8)
- [x] Task 1.2: Empty statement
  - Files: `src/parser/statements.js`
  - Test: `test/unit/compiler/lexer-parser.test.js` parses `for { ; break }`, `if x { ; }`, `switch { case true: ; }` and `;;`. `test/unit/language/control-flow.test.js` runs them on js and wasm
  - Done when: the R8 rows compile and run

### Phase 2: Go's declaration rules
- [x] Task 2.1: `main`/`init` signatures and `...` placement
  - Files: `src/typechecker/index.js`, `src/typechecker/resolve.js`
  - Test: reject fixtures `main_signature.go`, `init_signature.go`, `init_value.go` (a value use and a call `init()`), `variadic_not_last.go` (a `func` declaration, a `func` literal and a `func` type; `can only use ... with final parameter`) with Go's messages
  - Done when: the R10 `main`/`init`/variadic rows are rejected
- [x] Task 2.2: Invalid recursive types
  - Files: `src/typechecker/resolve.js`
  - Test: reject fixtures `recursive_struct.go`, `recursive_array.go` (also `[1]struct{ a A }`), `recursive_mutual.go`, `recursive_generic.go` (`struct{ next L[T] }`) (`invalid recursive type`). Accept fixture `recursive_via_pointer.go` covers `*T`, `[]T`, `map[K]T`, `func() T`, generic `*L[T]` and `interface{ M() I }`
  - Done when: the cycle rows are rejected, with no hang and no internal error, and the accept fixture passes
- [x] Task 2.3: Struct member rules
  - Files: `src/typechecker/index.js`, `src/typechecker/resolve.js`
  - Test: reject fixtures `field_method_same_name.go` (value and pointer receiver), `embed_pointer_to_interface.go`, `generic_type_no_inst.go` (var, parameter, field and conversion uses), using Go's messages
  - Done when: the remaining R10 rows are rejected; the `CHANGELOG.md` **Breaking:** entry covers the declaration rules

### Phase 3: Go's statement, constant-index and map-literal rules
- [x] Task 3.1: `fallthrough` placement and duplicate type-switch cases
  - Files: `src/typechecker/statements.js`
  - Test: reject fixtures `fallthrough_final.go` (also after `default:`), `fallthrough_not_last.go` (also nested in an `if` and a `for` block), `typeswitch_duplicate.go` (`int, int`; `int:`/`int:`; `nil`/`nil`; `byte`/`uint8`)
  - Done when: the R11 switch rows are rejected and the expression-switch duplicate fixture still passes
- [x] Task 3.2: Shadowed result parameters at a bare `return`
  - Files: `src/typechecker/statements.js`
  - Test: reject fixture `result_shadowed_return.go` (an inner block and an `if` init). Accept fixture `result_shadow_closed_block.go` covers an inner block that ended before the `return`
  - Done when: both pass
- [x] Task 3.3: One constant-index rule
  - Files: `src/typechecker/expressions.js`
  - Test: reject fixtures `const_index_negative_slice.go` (index and `s[-1:]`), `const_index_string_oob.go` (literal and `const` strings, index and slice), `const_index_overflow.go` (`s[1<<70]`), `array_slice_oob.go` (`a[1:5]` on `[3]int`), `slice_bounds_inverted.go` (2- and 3-index), `make_negative.go`, `make_len_cap_swapped.go`, `make_map_negative.go`, `string_three_index.go`. The existing array bounds fixtures still pass; a variable string `s[5]` still compiles and panics at run time
  - Done when: every R12 row is rejected through `_checkConstIndex`; the `CHANGELOG.md` **Breaking:** entry covers the statement and index rules
- [x] Task 3.4: Map literal elements need keys
  - Files: `src/typechecker/expressions.js`
  - Test: reject fixture `map_lit_missing_key.go` (`map[string]int{1}` and the nested `map[string][]int{"a": {1}, {2}}` → `// ERROR "missing key in map literal"`), checked by `test/unit/types/conformance.test.js`
  - Done when: R13 is a positioned diagnostic on every target

### Phase 4: WASM constant conversions and blank identifiers
- [x] Task 4.1: Folded constants converted to float and complex types
  - Files: `src/backend/wasm/emit-exprs.js`
  - Test: `test/unit/wasm/scalars.test.js` (wasm and js): `float64(1<<64)`, `float64(1<<63)`, `float64(1e20)`, `float32(1<<40)`, `complex128(1<<64)`, named `type F float64; F(1<<64)`, `const c = 1 << 64; float64(c)` → Go's output; the implicit forms and a `float64` argument `f(1<<64)` are controls
  - Done when: the R6 rows match JS and Go
- [x] Task 4.2: Blank functions and methods
  - Files: `src/typechecker/index.js`, `src/backend/wasm/index.js`
  - Test: `test/unit/language/declarations.test.js` (js and wasm): two `func _()` and two `func (T) _()` compile and run; the module validates
  - Done when: the R9 function and method rows run on every target
- [x] Task 4.3: Blank fields hold their zero value
  - Files: `src/typechecker/expressions.js`, `src/backend/js/expressions.js`, `src/backend/wasm/emit-exprs.js`, `src/lower/fmt-formatters.js`
  - Test: `test/unit/language/declarations.test.js` (js, both and wasm) with `type S struct{ a int; _ int; b int }`: `fmt.Println(S{1, 5, 2})` → `{1 0 2}`; `%+v` → `{a:1 _:0 b:2}`; two blank fields `_, _ int`; `S{1, 5, 2} == S{1, 6, 2}` → `true`; `map[S]int` with both → `len` 1; both in `any` compare equal; `S{1, f(), 2}` calls `f` once, in order
  - Done when: the R9 field rows print Go's output on every target and `__equal`, `_emitStructEq`, `_structKeyFields` and `emitKeyHash` are unchanged

### Phase 5: `defer` in range-over-func loops on WASM
- [x] Task 5.1: Yield closures defer into their owner
  - Files: `src/lower/range.js`, `src/lower/functions.js`
  - Test: `test/unit/compiler/lower.test.js` checks that yield FuncLits carry `_deferOwner` and that the owner's `hasDefer` is true when only the loop body defers
  - Done when: the lowering marks owners and the JS output is byte-identical
- [x] Task 5.2: WASM pushes owned defers onto the owner's list
  - Files: `src/backend/wasm/index.js`, `src/backend/wasm/emit.js`
  - Test: `test/unit/wasm/range_func.test.js` and `test/unit/language/range-func.test.js` (js and wasm): the R1 repro; `yield` returns `true` (an iterator printing its results); `break` and `return x` from a deferring body; a deferred closure changing a named result (`16`); a closure, a method and a generic function as owners; nested range-func loops; `recover` after a panic past the loop; and the plain-closure control
  - Done when: every R1 row prints Go's order and values on WASM

### Phase 6: `wasm` facade — variables, handle identity, named types
- [x] Task 6.1: Live package variables
  - Files: `src/backend/wasm/boundary.js`, `src/backend/js/expressions.js`, `src/backend/js/statements.js`
  - Test: `test/unit/wasm/boundary.test.js` (hybrid): `w.Inc(); w.Count` → `1`; `w.Count = 5; w.Get()` → `5`; `w.Count++`, `w.S += "x"`, `p := &w.Count; *p = 7`, `[]int` var; handwritten JS `getCount()`/`setCount()`; the `shared` var control
  - Done when: the R2 rows print Go's output
- [x] Task 6.2: Handle identity inside compared values
  - Files: `src/backend/js/runtime.js`
  - Test: `test/unit/wasm/boundary.test.js`: `H{w.NewN(1)} == H{w.NewN(2)}` and `H{w.New()} == H{w.New()}` → `false`, `p := w.New(); H{p} == H{p}` → `true`; `[1]*w.T{…}` and `any`-held `H` alike. Controls stay green: `w.New() == w.New()` → `false`, `p == p` → `true`, nil handles equal; `map[*w.T]int` with two handles → `len` 2, and a lookup by the same handle finds it
  - Done when: the R3 rows pass and `test/unit/builtins/operators.test.js` is unchanged
- [x] Task 6.3: Method owners for named non-struct types
  - Files: `src/backend/wasm/boundary.js`
  - Test: `test/unit/wasm/boundary.test.js`: methods on named `int`, `[]int`, `func` and `string` types called from a `js` consumer; the `both`-target control
  - Done when: the R4 rows pass
- [x] Task 6.4: Boundary docs
  - Files: `docs/hybrid-wasm.md`
  - Test: `test/unit/language/parity-matrix.test.js` is unaffected. The marshalling table gains a `complex128` row (rejected for now), a corrected `chan` row (doesn't parse) and a package-variables section: live from Go, `getX`/`setX` from handwritten JS, `X` a snapshot. Handle equality is stated: by identity, directly and inside structs, arrays and `any`
  - Done when: the docs match Tasks 6.1–6.3

### Phase 7: Errors and panics across the facade
Requires hardening Phases 5–6 (`anyin`/`anyout` crossing table), which merge before this plan starts.
- [x] Task 7.1: Errors keep `Unwrap` and their dynamic type
  - Files: `src/backend/wasm/boundary.js`
  - Test: `test/unit/wasm/boundary.test.js`: `errors.Is(err, w.ErrNotFound)` through `%w`; `errors.Unwrap`; `errors.Join` plus `errors.Is`; `errors.As(err, &pe)` with `*w.PathError` and with a value-receiver type; the unwrapped-error control
  - Done when: the R5 error rows pass
- [x] Task 7.2: Typed panic values
  - Files: `src/backend/wasm/boundary.js`
  - Test: `test/unit/wasm/boundary.test.js`: `panic(err)` recovered in the consumer → `r.(error)` succeeds and `errors.Is` holds; `panic(42)` → `r.(int)` is `42`; `panic(w.T{…})`; the `panic("s")` control; an unrecovered panic still reports `panic: …` with the value
  - Done when: the R5 panic rows pass
- [x] Task 7.3: Errors and panics in the docs
  - Files: `docs/hybrid-wasm.md`
  - Test: `test/unit/language/parity-matrix.test.js` is unaffected; the errors section states `errors.Is`/`As`/`Unwrap` and typed `recover`
  - Done when: the docs match Tasks 7.1–7.2

### Phase 8: One flag parser for the CLI
- [x] Task 8.1: `parseFlags` and `UsageError`
  - Files: `src/cli/flags.js`, `src/cli/cli-core.js`
  - Test: `test/unit/cli/cli-core.test.js`: spec parsing of `-x v`, `-x=v`, `--x`, repeats, `--` ending flags, `--target js`/`--target=js`/`--js-only`, the unknown-flag error and the missing-value error
  - Done when: the helper passes and `parseBuildArgs`/`parseCheckArgs` use it
- [x] Task 8.2: Remaining parsers on the shared spec
  - Files: `src/cli/cli-core.js`, `src/index.js` (call sites only: each `parseXArgs(...)` and `init`'s `args[1]` become `parseCommandArgs(cmd, argv)`)
  - Test: `test/unit/cli/cli-core.test.js`: each of `prep`, `init`, `test`, `check`, `build`, `dev` and the legacy form rejects `--bogus` and a missing value (`-o`, `--port`, `-run`) with exit code 2 and its usage line, without a stack trace; `gofront init --zzz n` creates nothing; every flag in `docs/usage.md` still parses; `test/unit/cli/cli.test.js` passes unchanged
  - Done when: the CLI rows are fixed and `CHANGELOG.md`'s **Breaking:** entry also mentions unknown flags

### Phase 9: `Example` functions and `x_test` packages
- [x] Task 9.1: Output capture intrinsic
  - Files: `src/typechecker/types.js`, `stdlib/testing/testing.go`, `src/backend/js/index.js`, `src/backend/wasm/boundary.js`, `src/backend/wasm/natives.js`
  - Test: `test/unit/stdlib/testing.test.js` (js and wasm): begin capture, `fmt.Println` plus `os.Stdout.WriteString`, end capture → the text is returned and nothing reaches stdout
  - Done when: capture works on both targets
- [x] Task 9.2: Discover and run examples
  - Files: `src/cli/test-runner.js`, `stdlib/testing/testing.go`
  - Test: `test/unit/cli/test-runner.test.js` (js and wasm): passing and failing `// Output:`, `// Unordered output:`, an example without output (compiled, not run), a panicking example, `-run` matching example names, and the `-v` lines `=== RUN ExampleX` / `--- PASS`
  - Done when: examples are run and checked as in Go
- [x] Task 9.3: `x_test` packages and Go's mixed-package message
  - Files: `src/compiler.js`, `src/cli/test-runner.js`, `docs/usage.md`
  - Test: `test/unit/cli/test-runner.test.js`: a `foo_test` file importing `foo` runs alongside internal tests, and an `x_test` `Example` runs. `test/unit/compiler/packages.test.js`: `foo` plus `bar` in one dir → `found packages foo (a.go) and bar (b.go) in <dir>`, positioned at `b.go`
  - Done when: the test-runner rows pass and `docs/usage.md` documents examples and `x_test`
