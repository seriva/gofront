# Parser: Type Arguments & Parenthesized Types — Design Plan

**Version:** v2.1.0  
**Status:** Completed (2026-12-02)  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user). Origin PRs #264, #268, #296, #330, #334, #340, #344. Lands before [checker-generics-and-scopes-plan.md](checker-generics-and-scopes-plan.md) Phase 5 (its instantiation-expression tests parse through Phase 1 here). F146 (nested instantiation as a type argument) moved here from that plan's Task 5.1 on 2026-12-01 (user decision in `/bs-plan review`): it is the same expr→type conversion Phase 1 relies on. `.templ` parse fixes are in [tooling-dts-templ-plan.md](tooling-dts-templ-plan.md).  
**Release note:** More valid Go syntax parses: type parameter lists whose constraint starts with `*`, `[]`, `map`, `interface{…}` or a generic type, instantiations whose type arguments are interface literals, pointer-to-array types or other generic types (also when the function is used as a value), and parenthesized types such as `func (p (*T)) M()` or `var x (int)`. A parenthesized type in a composite literal, such as `(T){…}`, now reports Go's syntax error.

---

## Goal

Go parses the contents of `[` … `]` after a name as a list that may hold types or expressions and decides afterwards (types-only for unambiguous elements; the checker resolves the rest); it parses `(` Type `)` wherever a type may appear. GoFront instead runs separate token-scan heuristics to guess "type list or index expression" up front, and `parseType` has no parenthesized-type case. Replace the heuristics with one bracket-list parser plus one shared expr→type converter, follow Go's rule for `type` declarations, and add the parenthesized type production.

**Done means:**
- Every failing row below parses and, where valid, prints Go's output on `both` and `wasm` (`assertOutput`) in `test/unit/parser/type-args.test.js` (new) and `test/unit/compiler/lexer-parser.test.js`.
- F55 and R-cl1 fail with Go's `cannot parenthesize type in composite literal` (`assertErrorContains`).
- Every control row (S-par1/2/5, R-td1/2, R-ex1–R-ex9, R-pr1–R-pr3, R-uc1, R-cl2) keeps its output, every existing parser test and `example/` still parse, and index/slice forms (`a[i]`, `a[i:j:k]`, `m[k]`, `[n]T`, `x[i][j]`) keep their AST kinds.
- `npm test`, `npm run check`, `npm run test:e2e` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `bracket-list-guess`: one `parseBracketList` that accepts types-or-expressions and classifies afterwards, plus one `exprToTypeNode` shared by the parser and the checker, replacing `looksLikeTypeArgList`/`tryParseTypeLiteralArgs`/`_hasTopLevelComma` (`src/parser/expressions.js:286,312,328`), `_looksLikeTypeParamList` (`src/parser/declarations.js:107`), `_isGenericInstanceAt`'s `{` bail-out (`:136`), `_looksLikeTypeArgListInType` (`src/parser/types.js:63`), `_looksLikeUnionConstraint` (`:138`), and the checker's local `toTypeNode` (`src/typechecker/expressions.js:1595`) | F19, F84, F87, F105, F127, F146, S-par3, S-par4, R-td3–R-td6, R-uc2, R-uc3, R-ex10–R-ex12, R-pr4, R-pr5 | |
| **In scope: core** | Root `paren-type`: `parseType` accepts `"(" Type ")"` in every type position (including param lists and receivers); a parenthesized operand directly before a composite literal's `{` is a syntax error | F24, F55, S-par6, R-pt1–R-pt8, R-cl1 | |
| **Excluded: runtime / platform** | `chan` types | `func f(s chan int)` | No channels (no-runtime principle); clear parse error kept |
| **Excluded: deferred** | Go's diagnostics for `type G[T *int] struct{}` (parsed as an array type, as in Go) | `undefined: T` text | Diagnostic wording belongs to [diagnostic-text-2-plan.md](../v2.2.0/diagnostic-text-2-plan.md); this plan only matches Go's parse |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01) via `.probes/harness.mjs` (`runProgram` on `js`/`both`/`wasm` + `go run`, Go 1.26.11). F-IDs are `plans/follow-ups.md` line numbers at that commit; S-rows are new sibling probes. R-rows: `/bs-plan review` re-probe on `d750c56e` (2026-12-01; `.probes/h.mjs` = parse with `Parser` + `runProgram` on `both`,`wasm`; Go expectations from go/parser `parseGenericType`/`extractName`/`isTypeElem` and the spec). All F/S rows re-reproduced at review.

### Root `bracket-list-guess`
**Mechanism.** Each call site scans tokens up front and guesses. The guesses miss forms: `_looksLikeTypeParamList` accepts only `IDENT IDENT|~|interface` after the name, `_looksLikeUnionConstraint` stops at the first `,` even inside nested brackets, `_isGenericInstanceAt` gives up at any `{`, and `looksLikeTypeArgList` rejects interface bodies used as values and treats `fns[*p](…)` as an instantiation. The checker patches two guesses afterwards: `_genericFuncValueAsInstantiation` (`src/typechecker/expressions.js:1595`, IndexExpr → InstantiationExpr; its `toTypeNode` handles only Ident/Selector/`*X`/TypeExpr) and `_instantiationAsIndex` (`:2424`, the reverse, sole `TypeName` arg only).

| Area | Finding (GoFront → Go) | Evidence |
|---|---|---|
| pointer constraint first (F19) | `func g[T *int](x T) {}` → `Parse error … expected '(' (got [ "[")` → compiles | b1 L19 |
| union of pointers (S-par4) | `func f[P *int \| *string](p P) bool` → same parse error → `true` | sib S-par4 |
| union starting with slice (F105) | `func f[S []uint8 \| B](s S) []byte` → `expected '(' (got [ "[")` → `1` | b2 L105 |
| union starting with map (R-uc2) | `func f[T map[string]int \| int](t T) int` → `expected '(' (got [ "[")` → `1` | review R-uc2 |
| union starting with `interface{…}` (S-par3) | `func f[T interface{ ~int } \| ~string](t T) T` → `expected ']' (got \| "\|")` → `1` | sib S-par3 |
| union starting with multi-arg generic (R-uc3) | `func f[T Pair[int, string] \| int](t T) int` → `expected ']' (got \| "\|")` (`_looksLikeUnionConstraint` stops at the nested `,`) → `1` | review R-uc3 |
| type decl: slice union (R-td3) | `type G[S []uint8 \| B] struct{ s S }` → `Unexpected token in expression: ']'` → generic, `1` | review R-td3 |
| type decl: interface union (R-td4) | `type G[T interface{ ~int } \| ~string] struct{ t T }` → `expected ']' (got \| …)` → generic, `1` | review R-td4 |
| type decl: pointer + trailing comma (R-td5) | `type G[T *int,] struct{ t T }` → `expected ']' (got , …)` → generic, `true` | review R-td5 |
| type decl: pointer \| `~` term (R-td6) | `type G[T *int \| ~string] struct{ t T }` → `Unexpected token in expression: '~'` → generic (`isTypeElem(~string)`), `a` | review R-td6 |
| interface literal type arg in results (F84) | `func f() (int, Box[interface{ M() int }])` → `expected '(' (got ] "]")` → `0` | b2 L84 |
| interface literal type arg, unnamed param (R-pr4) | `func g(Box[interface{ M() int }]) int` → `expected '(' (got ] "]")` → `1` | review R-pr4 |
| interface literal type arg, func-type param (R-pr5) | `var h func(Box[interface{ M() int }]) int` → same → `true` | review R-pr5 |
| interface literal type arg as value (R-ex10) | `g := Id[interface{ M() int }]` → `expected '(' (got ] "]")` → `true` | review R-ex10 |
| several type args as a value (F87) | `f := Mk[int, string]` → `expected ']' (got , ",")` → `{1 x}` | b2 L87 |
| pointer-to-array type arg (F127) | `f[*[3]int]()` → `expected '{' (got ] "]")` → `1` | b3 L127 |
| deref index then call (R-ex11) | `fns[*p](1)` → parsed as instantiation, `Cannot call non-function type []func(int) int` → `2` | review R-ex11 |
| generic type arg as value (R-ex12) | `g := Id[Box[int]]` → IndexExpr; `toTypeNode(IndexExpr)` = null → `Box[int] (type) is not an expression` → `3` | review R-ex12 |
| nested instantiation type arg (F146, moved from checker-generics) | `gen[G[[2]int]](3)` → AST `IndexExpr{index: InstantiationExpr}` → `G[[2]int] (type) is not an expression` → `3` | checker-generics b3 L146; review AST dump |
| controls (expressions) | S-par1 `f[[]int, map[string]int]()`, S-par2 `var x G[*int, []int]`, S-par5 `f[func(int) bool]`; R-ex1 `g := Id[myInt]` (`3`), R-ex2 `g := Id[*int]` (`true`), R-ex3 `Id[MyT](4)`, R-ex4 `Id[Box[int]](Box[int]{3}).v` (`3`, works only via today's `(`-follows guess: must not regress), R-ex5 `Id[(int)]`, R-ex6 `fns[i](1)` (`2`), R-ex7 `m["a"]()` (`7`), R-ex8 `m[[2]int{1, 2}]` (`5`), R-ex9 `a[1:2:3]`, `xs[d.F]`, `if 1 == s[i] {` | sib + review |
| controls (declarations) | R-td1 `const N = 2; type A [N + 1]int` (`3`), R-td2 `type A [N * 2]int` (`4`): Go reads both as arrays, so a "name followed by anything but `]`" rule would regress them. R-uc1 `[T int \| string]`. R-pr1 `func g(b Box[interface{ M() int }])`, R-pr2 `var h func(Box[int]) int`, R-pr3 `struct{ Box[interface{ M() int }] }` (`_bracketEndsEmbeddedField`) | review |
| fixed since logged | `(*int)(nil)` as map-literal key (F79), parenthesised pointer conversions over composite type literals (F28), trailing comma in conversion `int(1,)` (F56) | b2 L79, b1 L28, b1 L56 |

### Root `paren-type`
**Mechanism.** `parseType` (`src/parser/types.js:27`) has no `T.LPAREN` case. `looksLikeType` (`src/parser/declarations.js:211`) lacks `(`, so `x (int)` in a param list reads `x` as an unnamed type. The receiver parser (`:32-35`) takes `*` before `parseType`, so `(*T)` would arrive as `PointerType` with `recvPointer` false and `_checkReceiverType` (`src/typechecker/index.js:1796`) would reject it. In expressions, `_parsePrimary`'s `(` branch (`src/parser/expressions.js:581-588`) returns the inner node unmarked, so `parsePostfix`'s composite-literal branch (`:259-264`) cannot see the parentheses. Only `_tryParseParenTypeLiteral` (`:467-469`) checks the one-level type-literal form.

| Area | Finding | Evidence |
|---|---|---|
| parenthesized receiver (F24) | `func (p (P)) M() int` → `Expected type, got '('` → `1` | b1 L24 |
| parenthesized pointer receiver (S-par6) | `func (t (*T)) M() int` → same → `2` | sib S-par6 |
| pointer to parenthesized receiver (R-pt1) | `func (t *(T)) M() int` → same → `8` | review R-pt1 |
| var / field / elem / key / assert / type arg (R-pt2–R-pt7) | `var x (int)`, `struct{ a (int) }`, `[](int)`, `map[(string)]int`, `a.((int))`, `Id[(int)](6)` → `Expected type, got '('` | review |
| named param (R-pt8) | `func f(x (int)) int` → `expected ')' (got ( "(")` (`looksLikeType` lacks `(`) → `5` | review R-pt8 |
| parenthesized type in composite literal (F55) | `_ = (([]int)){1, 2}` → type error `invalid composite literal type any` → syntax error `cannot parenthesize type in composite literal` | b1 L55 |
| parenthesized named type in composite literal (R-cl1) | `_ = (P){1}` → accepted, prints `bad` → same syntax error | review R-cl1 |
| control (R-cl2) | `_ = ([]int){1}` → already `cannot parenthesize type in composite literal` (`_tryParseParenTypeLiteral`) | review R-cl2 |

---

## Approach

### 1. Architecture & Design Decisions
- **One expr→type converter.** New `exprToTypeNode(expr)` in `src/parser/type-expr.js` maps an expression that could name a type to its type node: `Ident`/`SelectorExpr` → `TypeName`, `UnaryExpr *` → `PointerType`, `TypeExpr` → its type, `IndexExpr`/`InstantiationExpr` → `GenericTypeName` (recursing into args), parenthesized → inner. It returns null for anything else. The checker's `_genericFuncValueAsInstantiation` uses it in place of its local `toTypeNode` (typechecker → parser imports are allowed: `.sentrux/rules.toml` layers typechecker(4) above parser(5), precedent `resolve.js:4`). That fixes F146 and R-ex12, and lets the parser leave every ambiguous single-element list as `IndexExpr`.
- **One bracket parser.** `parseBracketList()` parses `[` elem (`,` elem)* `,`? `]` where `parseTypeOrExpr()` returns a type node marked unambiguous when the element starts with `[`, `map`, `struct`, `interface`, `~`, or `func` without a body, or is `*` applied to an unambiguous type; otherwise it returns an expression.
- **Classification by caller.**
  - *Expression postfix* (`x[…]`): a `:` → `SliceExpr` (existing slice parsing); more than one element, or any unambiguous type → `InstantiationExpr` (ambiguous elements converted with `exprToTypeNode`); otherwise `IndexExpr`, which the checker converts when the operand is a generic function or type. Only a type ever reaches `InstantiationExpr` with one argument, so `_instantiationAsIndex` (`typechecker/expressions.js:2424`) becomes unreachable and is deleted. `fns[*p](1)` stays an `IndexExpr` (R-ex11).
  - *Type context* (`parseTypeName`): in Go's grammar a `[` after a type name always opens type arguments, so `parseTypeName` parses the list and converts the elements (an element with no type form is a parse error), replacing `_looksLikeTypeArgListInType`. `_embeddedTypeName` reuses the same path.
  - *`func` declaration*: `[` after the name is always a type-parameter list (no array form exists there).
  - *`type` declaration*: follow go/parser `parseGenericType`/`extractName`. `[` `]` is a slice. `[` IDENT `]` is an array. `[` IDENT followed by `*` or `|` is a type-parameter list only when a later term is a type element (a type literal or `~T`, Go's `isTypeElem`) or the first parameter ends with `,`; otherwise it is an array length expression (R-td1/2, and `type G[T *int] struct{}` stays an array as in Go). Any other token after the IDENT (IDENT, `[`, `~`, `interface`, `map`, `func`, `struct`, `.`) starts a type-parameter list. Anything else is an array.
  - *Param and result lists*: `_isGenericInstanceAt` keeps its rule (a list entry `Name[…]` followed by `,` or `)` is a type), but its matching-`]` scan steps over the `{…}` bodies of `struct`/`interface` instead of giving up at `{` (F84, R-pr4, R-pr5).
- **Constraints.** `parseConstraint` always parses `~`? Type (`|` `~`? Type)*. It returns the bare type for a single term without `~` (AST unchanged for `T any`, `T interface{…}`) and a `UnionConstraint` otherwise. `_looksLikeUnionConstraint` is deleted (R-uc3).
- **Parenthesized types.** `parseType` adds `T.LPAREN` → `parseType` → expect `)` and returns the inner node. `looksLikeType` accepts `(`. The receiver parser unwraps the parentheses: when `recvPointer` is false and the unwrapped type is `PointerType`, it sets `recvPointer = true` and takes the base. That base is unwrapped again, so `(*T)`, `*(T)` and `(P)` all give the AST `func (t *T)`/`func (p P)` gives today, while `**T` still reaches the checker.
- **Composite-literal parentheses.** `_parsePrimary`'s `(` branch marks its result `_paren`. `parsePostfix` raises `cannot parenthesize type in composite literal` when a `{` that would start a composite literal follows a `_paren` operand with no postfix applied after it. The existing check in `_tryParseParenTypeLiteral` (`:467-469`) folds into this one site. Conditions (`noCompLit`) never reach the check.

### 2. Invariants & Safety Bounds
- AST node kinds unchanged (`IndexExpr`, `SliceExpr`, `InstantiationExpr`, `GenericTypeName`, `TypeParam`, `UnionConstraint`). Lowering and backends need no change; the checker changes only by swapping `toTypeNode` for `exprToTypeNode` and deleting `_instantiationAsIndex`.
- No backtracking over more than one bracket list (linear time).
- Every list the old heuristics classified as an instantiation either still is one, or is now an `IndexExpr` that the checker converts (R-ex1–R-ex5 controls guard this).

### 3. Edge Cases & Error Handling
- `a[b]`, where `b` is a type name and `a` a generic func, stays `IndexExpr`; the checker converts it.
- `x[i:j:k]` and `m[[2]int{1, 2}]` (composite key) remain expressions: `[2]int{…}` is a composite literal, not a bare type.
- `func f[T interface{ M() }]` without a union keeps its single-term AST.
- `type G[T *int] struct{}` is an array type (Go), so the checker reports an undefined `T`; matching Go's exact wording is excluded (see the matrix).
- `if (x) {` / `for … range (xs) {`: `noCompLit` contexts never try a composite literal, so the `_paren` check cannot fire there.

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01).

### Phase 1: One bracket-list parser (root `bracket-list-guess`)
- [x] Task 1.1: Shared `exprToTypeNode`; the checker's generic-value conversion uses it (F146, R-ex12)
  - Files: `src/parser/type-expr.js` (new), `src/typechecker/expressions.js`
  - Test: `test/unit/parser/type-args.test.js` — F146 (`3`), R-ex12 (`3`) on `both`/`wasm`; R-ex1, R-ex2, R-ex4 controls; unit test of `exprToTypeNode` on Ident, Selector, `*X`, nested `IndexExpr`/`InstantiationExpr`, and a `BasicLit` (null)
  - Done when: all pass; no parser call site changed yet
- [x] Task 1.2: `parseTypeOrExpr` + `parseBracketList`; expression-postfix and type-name classification; delete `looksLikeTypeArgList`, `tryParseTypeLiteralArgs`, `_hasTopLevelComma`, `_looksLikeTypeArgListInType`, `_instantiationAsIndex` (F87, F127, R-ex10, R-ex11; plus 2026-12-02 follow-ups: `as[*[2]int](&[2]int{1, 2})` / `as[*[2]T](x)` / `as[*func(T)](x)` and `fmt.Println(len(m), m[*n])` / `m[(*s)]` inside call argument lists)
  - Files: `src/parser/expressions.js`, `src/parser/types.js`, `src/typechecker/expressions.js`
  - Test: same file — F87, F127, R-ex10, R-ex11, `as[*[2]int](&[2]int{1, 2})`, `fmt.Println(len(m), m[*n])`, `m[(*s)]` print Go's output; S-par1/2/5 and R-ex1–R-ex9 keep output; AST kinds for `a[i]`, `a[i:j:k]`, `m[k]`, `x[i][j]`, `m[[2]int{1, 2}]`
  - Done when: all pass, deleted symbols have no references, existing parser tests green
- [x] Task 1.3: Type-parameter lists: `func` always, `type` by Go's `extractName` rule; constraints always parse unions; unnamed generic method receivers (`func (GA[T]) M() {}`); delete `_looksLikeTypeParamList`, `_looksLikeUnionConstraint` (F19, F105, S-par3, S-par4, R-uc2, R-uc3, R-td3–R-td6; plus 2026-12-02 follow-up `func (GA[T]) M() {}`)
  - Files: `src/parser/declarations.js`, `src/parser/types.js`
  - Test: same file — the ten programs plus `type GA[T any] [1]T; func (GA[T]) M() {}` print Go's output on `both`/`wasm`; R-td1 (`3`), R-td2 (`4`), R-uc1 controls; `type G[T *int] struct{}` parses as `ArrayType`; `T any` keeps a bare `TypeName` constraint
  - Done when: all pass
- [x] Task 1.4: Param/result entry rule steps over `struct`/`interface` bodies (F84, R-pr4, R-pr5)
  - Files: `src/parser/declarations.js`
  - Test: `test/unit/compiler/lexer-parser.test.js` — result lists `(int, Box[interface{ M() int }])`, `(a []int)`, `(Box[int], error)`; F84, R-pr4, R-pr5 run; R-pr1–R-pr3 controls
  - Done when: all pass, suite green

### Phase 2: Parenthesized types (root `paren-type`)
- [x] Task 2.1: `parseType` accepts `(` Type `)`; `looksLikeType` accepts `(`; receivers unwrap and normalize `(*T)`/`*(T)` (F24, S-par6, R-pt1–R-pt8)
  - Files: `src/parser/types.js`, `src/parser/declarations.js`
  - Test: `test/unit/parser/type-args.test.js` — F24 (`1`), S-par6 (`2`), R-pt1 (`8`), R-pt2–R-pt8 print Go's output on `both`/`wasm`; `func (t (*T))` AST equals `func (t *T)` (`recvPointer: true`)
  - Done when: all run
- [x] Task 2.2: A parenthesized operand before a composite literal's `{` is a syntax error, at one site (F55, R-cl1)
  - Files: `src/parser/expressions.js`
  - Test: same file — F55 and R-cl1 `cannot parenthesize type in composite literal`; R-cl2 keeps its error; `if (x) {`, `for _, v := range (xs) {`, `f((a), (b))`, `[]T{(a)}` still parse
  - Done when: parse errors with Go's text; the `_tryParseParenTypeLiteral` check removed
