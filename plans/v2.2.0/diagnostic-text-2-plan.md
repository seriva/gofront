# Diagnostic Text Matches Go, Part 2 — Design Plan

**Version:** v2.2.0  
**Status:** Deferred (moved from v2.1.0 on 2026-12-02 — cosmetic wording only; deferred so v2.1.0 ships and v2.2.0 architecture hardening starts sooner)  
**Base branch:** main  
**Related:** Follows the v2.0.0 [diagnostic-text-plan.md](../v2.0.0/diagnostic-text-plan.md). Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user). Origin PRs #264, #265, #268, #273, #274, #277, #329, #336, #339, feat/diagnostic-text-phase-1/3/4. Text only: no verdict changes (verdicts belong to [checker-generics-and-scopes-plan.md](../v2.1.0/checker-generics-and-scopes-plan.md) and [checker-constants-and-statements-plan.md](../v2.1.0/checker-constants-and-statements-plan.md)). Run after those two plans' Phase 1 so new messages are written once.  
**Release note:** More compile errors use Go's exact wording: operands are spelled as written (`'a'`, `1_000`, `` `raw` ``, `f(xs...)`), variables and their kinds are named as Go names them (`variable of struct type A`, `map index expression of type int`), types print as Go prints them (`func(x int)`, `[]byte`, `rune`, alias names), and undefined names, labels and unused variables are reported in Go's words.

---

## Goal

Make the remaining compile-error texts match `go/types`, so messages are searchable and `npm run conformance:go` reports only the documented, intentionally different lines.

**Done means:**
- Every row below prints Go's text (asserted with `assertErrorContains` on the Go substring) in `test/unit/types/errors.test.js` (or the existing message test of the area named in the task).
- `npm run conformance:go` reports 0 baseline lines tagged `any-operand-kind`, `type-as-value-text`, `label-text`, `undefined-text`, `shift-text`, `unused-binding-text`, `generic-value-text` (48 text lines today, plus `generic_function_value_forms:15`, which is a verdict and is retagged `excluded: verdict` in Task 4.3); only `excluded:*` lines remain (44 after that retag).
- No verdict change: `npm run fuzz:check` baseline unchanged; `npm test`, `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `operand-spelling`: operand text comes from the source tokens of the expression, not from folded constants or a normalized AST (`exprText`/`litText`/`callText`/`FuncLit` printer, `src/typechecker/operand-text.js`; `constKeyText`, `src/typechecker/expressions.js:3873`) | F20/F44, F34, F35 (+ raw strings), F36 (+ `len`/`cap`/`&nil`), F37 (operand part), F100c | |
| **In scope: core** | Root `operand-kind-and-type-text`: one `operandKind` (`operand-text.js:205`) and one `typeStr` (`src/typechecker/types.js:831`) matching `go/types`' operand modes and type spelling (aliases kept, `byte`/`rune`, no `void`, parameter/result names in func types, kind words for named types, constraint names) | F33 (`any-operand-kind`), F37 (type part), F39, F40, F41, F42, F43, F45, F100a, F100b, map-index mode, func-name values | |
| **In scope: core** | Root `operator-operand-choice`: shift and ordering diagnostics blame Go's operand with Go's text (`_checkDeclaredAnyBinary`, `_checkShiftContext`, the shift-count checks; all in `src/typechecker/assignability.js`) | F21, F46, F47, `shift-text`, non-constant shift count | |
| **In scope: core** | Root `decl-message-text`: undefined-name, type-as-value, label, unused-variable and generic-value messages in Go's words; user-facing names never show internal renames (`$$pkg`) | F23, F78, F92, `type-as-value-text`, `label-text`, `undefined-text`, `unused-binding-text`, `generic-value-text` | |
| **Excluded: deferred** | `excluded: gofront-only`, `documented-restriction`, `secondary-lines`, `verdict` baseline lines | `wasm`/`both` pointer restrictions, `.d.ts` errors, `generic_function_value_forms:15` | GoFront-specific rules with no Go text, Go's "previous case" secondary lines (CLI prints one line per error), or verdicts (this plan is text only) |
| **Excluded: deferred** | Column differences where the operand and message already match Go's | `len(nil)` 3:19 vs Go 3:23 (call vs argument), `&f(xs...)` 35 vs 36, `fmt.Nope` 15 vs 19 | Text-only plan; `conformance:go` compares lines, not columns |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01) via a probe harness (GoFront message on all targets vs `go run`, Go 1.26) and `npm run conformance:go` (342 cases, 563 markers, 92 baseline lines). F-IDs are `plans/follow-ups.md` line numbers at that commit. **Re-audit** (`/bs-plan review`, 2026-12-01, `main` `5dd68224`, Go 1.26.0 via `test/fuzz/gocheck`): every row below re-probed with `.probes/h.mjs` (GoFront `compile()` vs gocheck `all: true`); `conformance:go` still 92 lines, 0 not matching the baseline; rows marked **R** are new siblings or corrected expectations from that audit.

### Root `operand-spelling`
**Mechanism.** `litText` (`operand-text.js:98`) prints `node.value`, the lexer's decoded value: a rune literal is its code point, `1_000` loses its underscores, a raw string is re-quoted with `JSON.stringify`. `callText` (`:124`) ignores `arg._spread`, which the parser already sets (`src/parser/expressions.js:417`, `:424`). `constKeyText` (`expressions.js:3873`) is a second, smaller printer that falls back to `expression`. The `nil` operand gets a `(value of type nil)` suffix from its callers.

| Area | GoFront → Go | Evidence |
|---|---|---|
| rune literal (F44, F20a) | `invalid operation: s + 97 (…)` → `s + 'a' (mismatched types string and untyped rune)` (F20b `a + 1` on `any` now matches) | b1 L20a/L20b, b2 L44; R f20a/f20b |
| spread call (F34) | `cannot take address of f(xs)` → `f(xs...)` | b1 L34; R f34 |
| underscores (F35) | `invalid argument: 1000 (untyped int constant) for built-in len` → `1_000 (untyped int constant 1000)` | b1 L35; R f35 |
| raw string (F35 sibling) **R** | ``var i int; _ = i + `a\n` `` → `i + "a\\n"` → `` i + `a\n` `` | R rawstr |
| `nil` operand (F36) | `cannot range over nil (value of type nil)` → `cannot range over nil`; `len(nil)` → `invalid argument: nil for built-in len`; `&nil` → `cannot take address of nil` | b1 L36; R f36/f36b/f36c |
| `cap(nil)` (F36 sibling) **R** | `invalid argument: nil (value of type nil) for cap` → `invalid argument: nil for built-in cap` (`expressions.js:3471` omits `built-in`) | R capnil |
| func literal statement (F37) **R** | `(func() (a int, b int) literal) (value of type func() (int, int)) is not used` → `(func() (a, b int) literal) (value of type func() (a int, b int)) is not used` (the earlier `{…}` expectation was wrong; Go keeps the `literal` form). Operand part here; type part under the next root | b1 L37; R f37 |
| array key text (F100c) | `index expression must be integer constant` → `index f(5) must be integer constant` | b2 L100c; R f100c |
| controls | `s + 0x10`, `s + 1e3`, `s + 2i`, `i + "a\tb"`, `duplicate key 1` / `duplicate index 1` with `0x1` keys already match | R hex/float/imag/escstr/dupkeyhex/dupidx |

### Root `operand-kind-and-type-text`
**Mechanism.** `operandKind` (`operand-text.js:205`) says `variable` for every `Ident` and `value` for everything else, and takes only a type *string*, so it cannot add kind words. `typeStr` (`types.js:831`) prints the resolved type: aliases (`A = any`, `byte`, `rune`) resolve to their targets, func types drop parameter/result names and print `void` for no result. The constant-decl check builds its own `value of interface type` text (`src/typechecker/index.js:2448`).

| Area | GoFront → Go | Evidence |
|---|---|---|
| `any` operand kind (F33) | `cannot index v (variable of type any)` → `cannot index v (variable of interface type any)`; 17 baseline lines tagged `any-operand-kind`; same in `v << n` (`shifted operand v (variable of interface type any)`) | b1 L33, conformance:go; R f33/anyshl |
| defined-type constant (F39) | `(constant 1 of type MyInt)` → `(constant 1 of int type MyInt)` | b1 L39; R f39 |
| constraint text (F40) | `constrained by interface{~string; ~int \| ~float64}` → `constrained by interface{Num; ~string} with empty type set` | b1 L40; R f40 |
| rune alias (F41) | `duplicate case 97 (constant of type int32)` → `(constant of type rune)` | b1 L41; R f41 |
| addressable operands (F42) | `w.X`, `t.X` via `*T`, `a[0]` (array and slice), `*p` → `value of type int` → `variable of type int` (control: `mk().X` stays `value`) | b1 L42a; R f42a/structfield/ptrfield/arrelem/sliceelem/deref/retfield |
| map index mode **R** | `m[0] (value of type int)` → `m[0] (map index expression of type int)` | R mapidx |
| func name value **R** | `var y int = g` (func decl) → `g (variable of type func() void)` → `g (value of type func())` | R funcvalue |
| named type kind (F42) | `a (variable of type A)` → `(variable of struct type A)`; also `slice type S`, `pointer type P`, `func type F`, and alias `type B = []int` → `[]int` → `slice type B` | b1 L42b; R f42b/namedslice/namedptr/namedfunc/aliasnamed |
| func without result (F43) | `func(int) void` → `func(int)` | b1 L43; R f43 |
| func type names (F37 type part) **R** | `var f func(x int) (r int)` → `func(int) int` → `func(x int) (r int)`; F37 `func() (int, int)` → `func() (a int, b int)` (control: unnamed `func() (int, error)` matches) | R namedparams/f37/funcres |
| alias / `recover()` (F45) | `mismatched types any and untyped int` → `A and untyped int`; `recover()` → `interface{}` | b1 L45a/L45b; R f45a/f45b |
| `byte`/`rune` spelling (F100a) | `(value of type []uint8)` → `[]byte`; `var b byte` → `uint8` → `byte`; `[]rune` → `[]int32` → `[]rune` | b2 L100a; R f100a/bytevar/runeslice |
| package var via selector (F100b) | `io.EOF (value of interface type error)` → `(variable of interface type error)` (built at `index.js:2448`) | b2 L100b; R f100b |

### Root `operator-operand-choice`
**Mechanism.** All in `src/typechecker/assignability.js` (`operators.js` only holds the operator/kind table and is unchanged). `_checkDeclaredAnyBinary` (`:622`) always blames the `any` operand: a shift reports the count, an ordering says `interface`. `_checkShiftContext` (`:962`) prints `exprText(left)` of the outermost shift and appends `constrained by …`. The shift-count checks (`:505–545`) build their own texts (`invalid shift count: T is not an integer type`, `… constant) overflows uint`).

| Area | GoFront → Go | Evidence |
|---|---|---|
| nested shift (F21) | `shifted operand 1 << s (type float64)` → `shifted operand 1 (type float64)` | b1 L21; R f21 |
| shift with `any` count (F46) | `shift count v (variable of type any) must be integer` → `shifted operand s (variable of type string) must be integer` | b1 L46; R f46 |
| ordering vs `any` (F47) | `operator < not defined on interface` → `operator < not defined on struct`; `true < v` → `not defined on bool` | b1 L47; R f47/f47b |
| shift context in generics (`shift-text`) | `shifted operand 1 (type T constrained by ~float64) must be integer` → `shifted operand 1 (type T) must be integer` (`shift_nonconst_typeparam_conversion:4`, `shift_nonconst_typeparam_ctx:4`) | conformance:go --show |
| constant shift count (`shift-text`) | `1e20 (untyped float constant) overflows uint` → `1e20 (untyped float constant 1e+20) truncated to uint` (`shift_count_overflow:5`, `:527`) | conformance:go --show |
| non-constant shift count **R** | `x << f` → `invalid shift count: float64 is not an integer type` → `invalid operation: shift count f (variable of type float64) must be integer` (`:515`, `:541`) | R shiftcount |
| controls | `s << f` (both bad), type-param count `x << t`, `m < n` on maps, `v < b` with `any` left: match | R shiftboth/tpcount/ordermap/ordervany |

### Root `decl-message-text`
**Mechanism.** Each message family has its own builders with GoFront wording: undefined names (`resolve.js:310`, `:781` `Unknown type 'Q'`; `expressions.js:368` `Undefined: 'q'`; `resolve.js:2218` `No member 'X' in namespace p`), labels (`statements.js:1088/1094/1104`), unused variables (`index.js:737`, `statements.js:1029`, both `'x' declared and not used`), and boundary errors quoting raw `.name` (`assignability.js:1390`).

| Area | GoFront → Go | Evidence |
|---|---|---|
| undefined receiver (F23) | `Unknown type 'U'` + `invalid receiver type U` → single `undefined: U` | b1 L23; R f23 |
| undefined names (`undefined-text`) | `Unknown type 'Q'`, `Undefined: 'q'` → `undefined: Q`, `undefined: q` (`assign_local_type_leak:8/9`, `block_type_used_outside:8`, `local_type_used_outside:9`) | conformance:go; R undeftype/undefval |
| undefined package member **R** | `fmt.Nope()` → `No member 'Nope' in namespace fmt` → `undefined: fmt.Nope` | R undefsel |
| `T := 1` in `F[T]` (F78) **R** | three errors `cannot use 1 (untyped int constant) as T value in assignment`, `no new variables on left side of :=`, `T (type) is not an expression` → Go's two: `cannot assign to T`, `T (type) is not an expression` (Go rejects it; the ledger's "want it to compile" was wrong) | b2 L78; R f78 |
| type-as-value (`type-as-value-text`, 16) | three Go texts: `P (type) is not an expression` for assigning/addressing a type name (GoFront `cannot assign to P`, `cannot take address of P`); `len (built-in) must be called` (GoFront `cannot take address of len (variable of type ?)`); `use of package fmt not in selector` (`&fmt`) | conformance:go --show addr_*/assign_* |
| labels (`label-text`, 5) | `label L defined and not used` → `label L declared and not used`; `label b already defined` → `already declared`; `break label not defined: a` → `invalid break label a` (same for `continue`) | conformance:go; R unusedlabel |
| unused variables (`unused-binding-text`, 2) | type switch `'x' declared and not used` → `x declared and not used` (`statements.js:1029`); **R** plain `x := 1` → `'x' declared and not used` → `declared and not used: x` (`index.js:737`) | conformance:go; R unusedvar |
| generic value (`generic-value-text`, 2) | `fmt.Println(slices.Reverse)` → `cannot use generic function slices.Reverse without instantiation` → `in call to fmt.Println, cannot infer S`; **R** `generic_function_value_forms:15` (`apply(Id)` with `apply(func(int) int)`) is a verdict: Go 1.26 accepts it (infers `T` from the parameter type) → retag `excluded: verdict` (user decision 2026-12-01; follow-up logged) | conformance:go --show |
| boundary interface name (F92) | `cannot implement wasm interface 'Shape$$b'` → `'Shape'` (`_checkWasmIfaceProvider`, `assignability.js:1380`, quotes `target.name` and `src.name`) | code read `assignability.js:1390` |

---

## Approach

### 1. Architecture & Design Decisions
- **Source text.** The lexer records each literal token's source slice (`raw`) and the parser copies it onto `BasicLit`; `litText` prints `raw` when present (rune, underscored and raw-string literals), `callText` appends `...` when the last arg has `_spread`. `FuncLit` keeps its `(func(…) (…) literal)` form; `resultText` groups consecutive named results that share a type node like `paramsText` does. `constKeyText` is deleted and its caller uses `exprText`. `nil` operands print bare (no kind suffix), and `cap` says `for built-in cap`.
- **Operand modes.** `operandKind` reads `node._type` and an addressability/mode tag instead of the node kind: `variable` for any addressable operand (identifier of a var, selector of a field reached through a variable or pointer, or of a package var, index of an addressable array or a slice, `*p`); `map index expression` for `m[k]`; `value` otherwise (incl. func names, call results); `constant N`. The kind word (`struct`, `interface`, `pointer`, `slice`, `map`, `func`, `int`, …) is added for named and alias types whose printed name is not the underlying spelling, as `go/types` does. `index.js:2448` uses `operandKind` instead of its own text.
- **Type spelling.** `typeStr` prints alias names: resolving an alias (`type A = …`, `byte`, `rune`) yields a type marked `_alias` (a wrapper/clone, never a mutation of a shared singleton such as `UINT8`, `INT32` or the `any` interface), and `identical()` and every other type check see through it. Func types keep parameter/result names, never print `void`; constraints print embedded constraint names plus `with empty type set` when the set is empty. `recover()`'s result type prints `interface{}`.
- **Operator order.** `_checkDeclaredAnyBinary` reports a shift's shifted operand before its count and an ordering's left operand kind; `_checkShiftContext` reports the innermost non-integer shifted operand as `(type T)` without the constraint; shift counts use Go's `shift count x (…) must be integer` and the constant `truncated to uint` text.
- **Decl messages.** One `undefined: X` / `undefined: p.X` builder for unknown types, values and package members, reported once per name (no follow-on receiver error). Type-as-value, label, unused-variable and generic-value messages adopt Go's text. Conformance fixture markers change with the messages, then `npm run conformance:go -- --write-baseline` drops the lines. User-visible names strip collision suffixes through the existing `displayTypeName` (`src/typechecker/types.js:1232`).

### 2. Invariants & Safety Bounds
- No change in which programs compile (verdicts); `npm run fuzz:check` baseline unchanged.
- Positions (line:col) unchanged except where Go blames a different operand (F46 shifted operand, F47 binary expression start).
- `_alias` markers are display-only: `identical`, assignability, method sets and codegen keys behave as before (existing `test/unit/types/identity.test.js` passes unchanged).

### 3. Edge Cases & Error Handling
- Raw strings and multi-line literals print as written, truncated like Go (`…`).
- Generic instance names in messages keep type arguments (`Box[int]`).
- Synthetic nodes without `raw` (folded constants, `_spelling` nodes) keep today's text.

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01).

### Phase 1: Operands as written (root `operand-spelling`)
- [ ] Task 1.1: Lexer/parser keep literal raw text; `litText` prints it and `callText` prints `...` for `_spread` (F44, F35, raw strings, F34)
  - Files: `src/lexer/lexer.js`, `src/parser/expressions.js`, `src/typechecker/operand-text.js`
  - Test: `test/unit/types/errors.test.js` — `s + 'a'`, `1_000 (untyped int constant 1000)`, `` i + `a\n` ``, `f(xs...)`; controls `0x10`, `1e3` unchanged
  - Done when: all print Go's operand
- [ ] Task 1.2: `nil`, function-literal and array-key operands print as Go does; `cap` says `built-in` (F36 + `len`/`cap`/`&nil`, F37 operand part, F100c)
  - Files: `src/typechecker/operand-text.js`, `src/typechecker/expressions.js`
  - Test: same file — `cannot range over nil`, `nil for built-in len`, `nil for built-in cap`, `cannot take address of nil`, `(func() (a, b int) literal)`, `index f(5) must be integer constant`
  - Done when: Go's substrings; `constKeyText` removed

### Phase 2: Operand modes and type spelling (root `operand-kind-and-type-text`)
- [ ] Task 2.1: `operandKind` follows `go/types` modes (variable / map index expression / value / constant) with kind words for named and alias types (F33, F42, map index, func names, F100b, F39)
  - Files: `src/typechecker/operand-text.js`, `src/typechecker/index.js` (`:2448`)
  - Test: same file — F33, `w.X`/`t.X`/`a[0]`/`*p` `variable`, `mk().X` `value`, `m[0] (map index expression of type int)`, `g (value of type func())`, `struct type A`/`slice type S`/`pointer type P`/`func type F`, F100b, F39; `any-operand-kind` baseline lines removed by `npm run conformance:go -- --write-baseline`
  - Done when: 0 `any-operand-kind` lines
- [ ] Task 2.2: Alias types keep their names in `typeStr` (`A`, `byte`, `rune`, `type B = []int` → `slice type B`) (F41, F45a, F100a)
  - Files: `src/typechecker/resolve.js` (mark `_alias`), `src/typechecker/types.js`
  - Test: same file — F41 `(constant of type rune)`, F45a `mismatched types A and untyped int`, `[]byte`, `variable of type byte`, `[]rune`, `slice type B`; `test/unit/types/identity.test.js` unchanged and passing
  - Done when: Go's substrings, no identity regressions
- [ ] Task 2.3: Func types print Go's signature: no `void`, parameter/result names kept; `recover()` prints `interface{}` (F43, F37 type part, F45b)
  - Files: `src/typechecker/types.js`
  - Test: same file — `func(int)` / `func(string)`, `func(x int) (r int)`, `value of type func() (a int, b int)`, `mismatched types interface{} and untyped int`; control `func() (int, error)`
  - Done when: Go's substrings
- [ ] Task 2.4: Constraint text keeps embedded names and reports empty type sets (F40)
  - Files: `src/typechecker/types.js`
  - Test: same file — F40
  - Done when: `constrained by interface{Num; ~string} with empty type set`

### Phase 3: Operator diagnostics blame Go's operand (root `operator-operand-choice`)
- [ ] Task 3.1: Shift diagnostics: `_checkShiftContext` reports the innermost shifted operand as `(type T)`; `_checkDeclaredAnyBinary` checks the shifted operand before the count; shift counts use Go's texts (F21, F46, `shift-text`, non-constant count)
  - Files: `src/typechecker/assignability.js`
  - Test: `test/unit/types/numeric-operands.test.js` — F21, F46, `shifted operand 1 (type T) must be integer`, `1e20 (untyped float constant 1e+20) truncated to uint`, `shift count f (variable of type float64) must be integer`; fixture markers updated and `shift-text` baseline lines removed
  - Done when: 0 `shift-text` lines
- [ ] Task 3.2: Ordering comparisons against `any` report the left operand's kind when it is not ordered (F47, `bool` left operand)
  - Files: `src/typechecker/assignability.js` (`_checkDeclaredAnyBinary`, `_checkComparison`)
  - Test: same file — `x < v` → `operator < not defined on struct`, `true < v` → `operator < not defined on bool`; control `v < b` stays `interface`
  - Done when: all three match Go

### Phase 4: Declaration and name messages (root `decl-message-text`)
- [ ] Task 4.1: One `undefined: X` / `undefined: p.X` builder for unknown types, values and package members; an unknown receiver reports it once (F23, `undefined-text`)
  - Files: `src/typechecker/resolve.js`, `src/typechecker/expressions.js`, `src/typechecker/index.js`
  - Test: `test/unit/types/errors.test.js` — F23 (exactly one error), `undefined: Q`, `undefined: q`, `undefined: fmt.Nope`; fixture markers updated, baseline regenerated
  - Done when: 0 `undefined-text` lines
- [ ] Task 4.2: Type names, built-ins and packages used as values say Go's text (`P (type) is not an expression`, `len (built-in) must be called`, `use of package fmt not in selector`); `T := 1` in `F[T]` reports `cannot assign to T` only (F78, `type-as-value-text`)
  - Files: `src/typechecker/expressions.js`, `src/typechecker/statements.js`
  - Test: same file — F78 (exactly Go's two errors), `P (type) is not an expression`, `len (built-in) must be called`; fixture markers updated, baseline regenerated
  - Done when: 0 `type-as-value-text` lines
- [ ] Task 4.3: Label, unused-variable and generic-value messages match Go; `generic_function_value_forms:15` retagged `excluded: verdict`
  - Files: `src/typechecker/statements.js`, `src/typechecker/index.js` (`_reportUnused`), `src/typechecker/expressions.js`
  - Test: `test/unit/types/conformance.test.js` fixtures behind the `label-text`, `unused-binding-text`, `generic-value-text` lines, plus `errors.test.js` — `declared and not used: x` for a plain variable, `x declared and not used` for a type-switch binding, `in call to fmt.Println, cannot infer S`
  - Done when: 0 lines with those tags
- [ ] Task 4.4: Every message builder names types through `displayTypeName` (F92)
  - Files: `src/typechecker/assignability.js`, `src/typechecker/types.js`
  - Test: `test/unit/wasm/boundary.test.js` — F92 says `'Shape'` (both the source and the interface name)
  - Done when: no `$$` in any diagnostic of that test or the conformance corpus
