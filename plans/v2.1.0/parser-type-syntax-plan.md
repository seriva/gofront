# Parser: Type Arguments & Parenthesized Types — Design Plan

**Version:** v2.1.0  
**Status:** Draft  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user). Origin PRs #264, #268, #296, #330, #334, #340, #344. Lands before [checker-generics-and-scopes-plan.md](checker-generics-and-scopes-plan.md) Phase 5 (its instantiation-expression tests parse through Phase 1 here). `.templ` parse fixes are in [tooling-dts-templ-plan.md](tooling-dts-templ-plan.md).  
**Release note:** More valid Go syntax parses: type parameter lists whose constraint starts with `*`, `[]` or `interface{…} |`, instantiations whose type arguments are interface literals, pointer-to-array types or several types used as values, and parenthesized types such as `func (p (*T)) M()`. A parenthesized type in a composite literal now reports Go's syntax error.

---

## Goal

Go parses the contents of `[` … `]` after a name as a list that may hold types or expressions and decides afterwards; it parses `(` Type `)` wherever a type may appear. GoFront instead runs five separate token-scan heuristics to guess "type list or index expression" up front, and `parseType` has no parenthesized-type case. Replace the heuristics with one bracket-list parser and add the parenthesized type production.

**Done means:**
- Every row below parses and, where valid, prints Go's output on `js`, `both`, `wasm` (`assertOutput`) in `test/unit/parser/` (new `type-args.test.js`) and `test/unit/compiler/lexer-parser.test.js`.
- F55 fails with Go's `cannot parenthesize type in composite literal` (`assertErrorContains`).
- Every existing parser test and `example/` still parse; the controls S-par1, S-par2, S-par5 and the index/slice expression forms (`a[i]`, `a[i:j]`, `m[k]`, `[n]T`, `x[i][j]`) keep their AST.
- `npm test`, `npm run check`, `npm run test:e2e` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `bracket-list-guess`: one `parseBracketList` that accepts types-or-expressions and classifies afterwards, replacing `looksLikeTypeArgList`/`tryParseTypeLiteralArgs` (`src/parser/expressions.js:286,328`), `_looksLikeTypeParamList` (`src/parser/declarations.js:107`), `_isGenericInstanceAt` (`:136`) and `_looksLikeTypeArgListInType` (`src/parser/types.js:63`) | F19 (constraint form), F84, F87, F105, F127, S-par3, S-par4 | |
| **In scope: core** | Root `paren-type`: `parseType` accepts `"(" Type ")"`; composite literals reject a parenthesized type syntactically | F24, F55, S-par6 | |
| **Excluded: runtime / platform** | `chan` types | `func f(s chan int)` | No channels (no-runtime principle); clear parse error kept |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01) via `.probes/harness.mjs` (`runProgram` on `js`/`both`/`wasm` + `go run`, Go 1.26.11). F-IDs are `plans/follow-ups.md` line numbers at that commit; S-rows are new sibling probes.

### Root `bracket-list-guess`
| Area | Finding (GoFront → Go) | Evidence |
|---|---|---|
| pointer constraint first (F19) | `func g[T *int](x T) {}` → `Parse error … expected '(' (got [ "[")` → compiles | b1 L19 |
| union of pointers (S-par4) | `func f[P *int \| *string](p P) bool` → same parse error → `true` | sib S-par4 |
| union starting with slice (F105) | `func f[S []uint8 \| B](s S) []byte` → `expected '(' (got [ "[")` → `1` | b2 L105 |
| union starting with `interface{…}` (S-par3) | `func f[T interface{ ~int } \| ~string](t T) T` → `expected ']' (got \| "\|")` → `1` | sib S-par3 |
| interface literal type arg in results (F84) | `func f() (int, Box[interface{ M() int }])` → `expected '(' (got ] "]")` → `0` | b2 L84 |
| several type args as a value (F87) | `f := Mk[int, string]` → `expected ']' (got , ",")` → `{1 x}` | b2 L87 |
| pointer-to-array type arg (F127) | `f[*[3]int]()` → `expected '{' (got ] "]")` → `1` | b3 L127 |
| controls | `f[[]int, map[string]int]()`, `var x G[*int, []int]`, `f[func(int) bool]` parse and run | sib S-par1, S-par2, S-par5 |
| fixed since logged | `(*int)(nil)` as map-literal key (F79), parenthesised pointer conversions over composite type literals (F28), trailing comma in conversion `int(1,)` (F56) | b2 L79, b1 L28, b1 L56 |

### Root `paren-type`
| Area | Finding | Evidence |
|---|---|---|
| parenthesized receiver (F24) | `func (p (P)) M() int` → `Expected type, got '('` → `1` | b1 L24 |
| parenthesized pointer receiver (S-par6) | `func (t (*T)) M() int` → same → `2` | sib S-par6 |
| parenthesized type in composite literal (F55) | `_ = (([]int)){1, 2}` → type error `invalid composite literal type any` → syntax error `cannot parenthesize type in composite literal` | b1 L55 |

---

## Approach

### 1. Architecture & Design Decisions
- **One bracket parser.** `parseBracketList()` parses `[` elem (`,` elem)* `]` where each elem is parsed by `parseTypeOrExpr()`: a type literal (`*T`, `[]T`, `[N]T`, `map`, `func`, `struct`, `interface`, `~T`, unions with `|`) or an expression. Results are classified by the caller: after a declared name in a `type`/`func` header with an identifier followed by a constraint → type parameter list; after an expression → instantiation when any elem is unambiguously a type or the list has more than one elem with no `:`, else index/slice. `IndexExpr` nodes whose operand later resolves to a generic are already turned into instantiations by the checker (`_resolveGenericTypeName` accepts `IndexExpr`), so ambiguous single-name lists stay `IndexExpr`.
- **Type parameter lists.** `_looksLikeTypeParamList` becomes "identifier list followed by anything but `]`", so `*int`, `[]uint8 | B`, `interface{…} | ~string` constraints parse; a union is parsed by `parseConstraintElem` (`~`? type, joined by `|`).
- **Parenthesized types.** `parseType` adds `T.LPAREN` → `parseType` → expect `)`, returning the inner node with `_paren: true`. Receivers accept it. `parsePrimary`'s composite-literal path raises `cannot parenthesize type in composite literal` when the type node has `_paren`.

### 2. Invariants & Safety Bounds
- AST node kinds unchanged (`IndexExpr`, `SliceExpr`, `InstantiationExpr`, `GenericTypeName`, `TypeParam`), so the checker and lowering need no change.
- No backtracking over more than one bracket list (linear time).

### 3. Edge Cases & Error Handling
- `a[b]` where `b` is a type name and `a` a generic func: stays `IndexExpr`, checker converts.
- `x[i:j:k]` and `m[[2]int{1, 2}]` (composite key) remain expressions.
- `func f[T interface{ M() }]` without union keeps parsing.

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01).

### Phase 1: One bracket-list parser (root `bracket-list-guess`)
- [ ] Task 1.1: `parseTypeOrExpr` + `parseBracketList` with post-classification for expressions (F84, F87, F127)
  - Files: `src/parser/expressions.js`, `src/parser/types.js`
  - Test: `test/unit/parser/type-args.test.js` — F84, F87, F127 parse and run; S-par1/2/5 and index/slice/composite-key controls keep their AST
  - Done when: all pass, existing parser tests green
- [ ] Task 1.2: Type parameter lists parse any constraint element incl. unions (F19 constraint form, F105, S-par3, S-par4)
  - Files: `src/parser/declarations.js`, `src/parser/types.js`
  - Test: same file — four programs print Go's output on all targets
  - Done when: all four run
- [ ] Task 1.3: Remove `looksLikeTypeArgList`, `tryParseTypeLiteralArgs`, `_isGenericInstanceAt`, `_looksLikeTypeArgListInType` callers in type and result-list contexts
  - Files: `src/parser/declarations.js`, `src/parser/types.js`, `src/parser/expressions.js`
  - Test: `test/unit/compiler/lexer-parser.test.js` — result lists `(int, Box[interface{ M() int }])`, `(a []int)`, `(Box[int], error)`
  - Done when: heuristics deleted, suite green

### Phase 2: Parenthesized types (root `paren-type`)
- [ ] Task 2.1: `parseType` accepts `(` Type `)`; receivers use it (F24, S-par6)
  - Files: `src/parser/types.js`, `src/parser/declarations.js`
  - Test: `test/unit/parser/type-args.test.js` — F24 (`1`), S-par6 (`2`) on all targets
  - Done when: both run
- [ ] Task 2.2: Composite literal with a parenthesized type is a syntax error (F55)
  - Files: `src/parser/expressions.js`
  - Test: same file — F55 `cannot parenthesize type in composite literal`
  - Done when: parse error with Go's text
