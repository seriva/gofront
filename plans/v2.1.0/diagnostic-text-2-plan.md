# Diagnostic Text Matches Go, Part 2 — Design Plan

**Version:** v2.1.0  
**Status:** Draft  
**Base branch:** main  
**Related:** Follows the v2.0.0 [diagnostic-text-plan.md](../v2.0.0/diagnostic-text-plan.md). Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user). Origin PRs #264, #265, #268, #273, #274, #277, #329, #336, #339, feat/diagnostic-text-phase-1/3/4. Text only: no verdict changes (verdicts belong to [checker-generics-and-scopes-plan.md](checker-generics-and-scopes-plan.md) and [checker-constants-and-statements-plan.md](checker-constants-and-statements-plan.md)). Run after those two plans' Phase 1 so new messages are written once.  
**Release note:** More compile errors use Go's exact wording: operands are spelled as written (`'a'`, `1_000`, `f(xs...)`), variables and their kinds are named as Go names them (`variable of struct type A`, `variable of interface type any`), types print as Go prints them (`func(int)`, `[]byte`, `rune`, alias names), and operator errors point at the operand Go blames.

---

## Goal

Make the remaining compile-error texts match `go/types`, so messages are searchable and `npm run conformance:go` reports only the documented, intentionally different lines.

**Done means:**
- Every row below prints Go's text (asserted with `assertErrorContains` on the Go substring) in `test/unit/types/errors.test.js` (or the existing message test of the area).
- `npm run conformance:go` reports 0 baseline lines tagged `any-operand-kind`, `type-as-value-text`, `label-text`, `undefined-text`, `shift-text`, `unused-binding-text`, `generic-value-text` (49 lines today); only `excluded:*` lines remain (43 today).
- No verdict change: `npm run fuzz:check` baseline unchanged; `npm test`, `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `operand-spelling`: operand text comes from the source tokens of the expression, not from folded constants or a normalized AST (`exprText`, `src/typechecker/operand-text.js`; `constKeyText`, `src/typechecker/expressions.js:3873`) | F20/F44, F34, F35, F36, F37, F100c | |
| **In scope: core** | Root `operand-kind-and-type-text`: one `operandKind` (`operand-text.js:205`) and one `typeStr` (`src/typechecker/types.js:831`) matching `go/types`' operand modes and type spelling (aliases kept, `byte`/`rune`, no `void`, kind words for named types, constraint names) | F33 (`any-operand-kind`), F39, F40, F41, F42, F43, F45, F100a, F100b | |
| **In scope: core** | Root `operator-operand-choice`: operator diagnostics test operands in Go's order (shifted operand before count; left operand's kind for ordering; innermost non-integer shifted operand) (`src/typechecker/operators.js`) | F21, F46, F47 (`shift-text`) | |
| **In scope: core** | Root `decl-message-text`: declaration, label, undefined-name, unused-binding, type-as-value and generic-value messages; user-facing names never show internal renames (`$$pkg`) | F23, F78, F92, `type-as-value-text`, `label-text`, `undefined-text`, `unused-binding-text`, `generic-value-text` | |
| **Excluded: deferred** | `excluded: gofront-only`, `documented-restriction`, `secondary-lines`, `verdict` baseline lines | `wasm`/`both` pointer restrictions, `.d.ts` errors | GoFront-specific rules with no Go text, or Go's "previous case" secondary lines (CLI prints one line per error) |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01) via `.probes/harness.mjs` (GoFront message on all targets vs `go run`, Go 1.26.11) and `npm run conformance:go` (342 cases, 563 markers, 92 baseline lines). F-IDs are `plans/follow-ups.md` line numbers at that commit.

### Root `operand-spelling`
| Area | GoFront → Go | Evidence |
|---|---|---|
| rune literal (F44, F20a) | `invalid operation: s + 97 (…)` → `s + 'a' (mismatched types string and untyped rune)` (F20b `a + 1` on `any` now matches) | b1 L20a/L20b, b2 L44 |
| spread call (F34) | `cannot take address of f(xs)` → `f(xs...)` | b1 L34 |
| underscores (F35) | `invalid argument: 1000 (untyped int constant) for built-in len` → `1_000 (untyped int constant 1000)` | b1 L35 |
| `nil` operand (F36) | `cannot range over nil (value of type nil)` → `cannot range over nil` | b1 L36 |
| func literal statement (F37) | `(func() (a int, b int) literal) (value of type func() (int, int)) is not used` → `func() (a, b int) {…} (value of type func() (a int, b int)) is not used` | b1 L37 |
| array key text (F100c) | `index expression must be integer constant` → `index f(5) must be integer constant` | b2 L100c |

### Root `operand-kind-and-type-text`
| Area | GoFront → Go | Evidence |
|---|---|---|
| `any` operand kind (F33) | `cannot index v (variable of type any)` → `cannot index v (variable of interface type any)`; 17 baseline lines tagged `any-operand-kind` | b1 L33, conformance:go |
| defined-type constant (F39) | `(constant 1 of type MyInt)` → `(constant 1 of int type MyInt)` | b1 L39 |
| constraint text (F40) | `constrained by interface{~string; ~int \| ~float64}` → `constrained by interface{Num; ~string} with empty type set` | b1 L40 |
| rune alias (F41) | `duplicate case 97 (constant of type int32)` → `(constant of type rune)` | b1 L41 |
| selector operand mode (F42) | `w.X (value of type int)` → `(variable of type int)` | b1 L42a |
| named struct kind (F42) | `a (variable of type A)` → `(variable of struct type A)` | b1 L42b |
| func without result (F43) | `func(int) void` → `func(int)` | b1 L43 |
| alias / `recover()` (F45) | `mismatched types any and untyped int` → `A and untyped int`; `recover()` → `interface{}` | b1 L45a/L45b |
| `[]byte` spelling (F100a) | `(value of type []uint8)` → `[]byte` | b2 L100a |
| package var via selector (F100b) | `io.EOF (value of interface type error)` → `(variable of interface type error)` | b2 L100b |

### Root `operator-operand-choice`
| Area | GoFront → Go | Evidence |
|---|---|---|
| nested shift (F21) | `shifted operand 1 << s (type float64)` → `shifted operand 1 (type float64)` | b1 L21 |
| shift with `any` count (F46) | `shift count v (variable of type any) must be integer` → `shifted operand s (variable of type string) must be integer` | b1 L46 |
| ordering vs `any` (F47) | `operator < not defined on interface` → `operator < not defined on struct` | b1 L47 |

### Root `decl-message-text`
| Area | GoFront → Go | Evidence |
|---|---|---|
| undefined receiver (F23) | `Unknown type 'U'` + `invalid receiver type U` → single `undefined: U` | b1 L23 |
| `T := 1` in `F[T]` (F78) | `cannot use 1 (untyped int constant) as T value in assignment` → `cannot assign to T` and `T (type) is not an expression` (the ledger's "want it to compile" was wrong: Go rejects it) | b2 L78 |
| boundary interface name (F92) | `cannot implement wasm interface 'Shape$$b'` → `'Shape'` (`_checkWasmIfaceProvider`, `src/typechecker/assignability.js:1380`, quotes `target.name`) | `.probes/l92.mjs` |
| conformance tags | `type-as-value-text` 16, `label-text` 5, `undefined-text` 4, `unused-binding-text` 2, `generic-value-text` 2 baseline lines | `test/fuzz/conformance-go-baseline.txt` |

---

## Approach

### 1. Architecture & Design Decisions
- **Source text.** The parser keeps each token's source slice (`raw`) for literals and the `...` flag on calls; `exprText` prints raw literal text, `f(xs...)`, `func(…) (…) {…}` for literals (Go's elision), and bare `nil`. `constKeyText` uses `exprText`.
- **Operand modes.** `operandKind` follows `go/types` modes: `variable` for any addressable operand (identifier of a var, selector of a field or package var, index of addressable array/slice element, pointer indirection); `value` otherwise; `constant N`. The kind word (`struct`, `interface`, `pointer`, `int`, …) is added for named types whose underlying is not the name itself, as `go/types` does (`operandTypeWithKind`).
- **Type spelling.** `typeStr` keeps alias names (the checker records `_alias` on resolved alias types), prints `byte`/`rune` where the source or default type is the alias, never prints `void`, and prints constraints with embedded constraint names plus `with empty type set` when the set is empty. `recover()`'s result type prints `interface{}`.
- **Operator order.** Shifts check the shifted operand before the count and report the innermost non-integer shifted operand; ordering reports the left operand's kind when it is not ordered.
- **Decl messages.** An unknown receiver base type reports `undefined: U` once. Type-as-value, label, undefined, unused-binding and generic-value messages adopt Go's text for each conformance marker. User-visible names strip collision suffixes through the existing `displayTypeName` (`src/typechecker/types.js:1231`), called by every message builder.

### 2. Invariants & Safety Bounds
- No change in which programs compile (verdicts); `npm run fuzz:check` baseline unchanged.
- Positions (line:col) unchanged except where Go reports a different operand (F21, F46).

### 3. Edge Cases & Error Handling
- Raw strings and multi-line literals print as written, truncated like Go (`…`).
- Generic instance names in messages keep type arguments (`Box[int]`).

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01).

### Phase 1: Operands as written (root `operand-spelling`)
- [ ] Task 1.1: Parser keeps literal raw text and call spread flag; `exprText` uses them (F44, F35, F34)
  - Files: `src/parser/expressions.js`, `src/typechecker/operand-text.js`
  - Test: `test/unit/types/errors.test.js` — F44, F35, F34 Go substrings
  - Done when: all three print Go's operand
- [ ] Task 1.2: `nil`, function literals and array-key operands print as Go does (F36, F37, F100c)
  - Files: `src/typechecker/operand-text.js`, `src/typechecker/expressions.js`
  - Test: same file — F36, F37, F100c
  - Done when: Go's substrings

### Phase 2: Operand modes and type spelling (root `operand-kind-and-type-text`)
- [ ] Task 2.1: `operandKind` follows `go/types` modes incl. kind words for named types (F33, F42, F100b, F39)
  - Files: `src/typechecker/operand-text.js`
  - Test: same file — F33, F42 (both), F100b, F39; `any-operand-kind` baseline lines removed by `npm run conformance:go -- --write-baseline`
  - Done when: 0 `any-operand-kind` lines
- [ ] Task 2.2: `typeStr` keeps aliases and `byte`/`rune`, drops `void`, prints `interface{}` for `recover()` (F41, F43, F45, F100a)
  - Files: `src/typechecker/types.js`, `src/typechecker/resolve.js` (record `_alias`)
  - Test: same file — F41, F43, F45 (both), F100a
  - Done when: Go's substrings
- [ ] Task 2.3: Constraint text keeps embedded names and reports empty type sets (F40)
  - Files: `src/typechecker/types.js`
  - Test: same file — F40
  - Done when: `constrained by interface{Num; ~string} with empty type set`

### Phase 3: Operator diagnostics blame Go's operand (root `operator-operand-choice`)
- [ ] Task 3.1: Shifts check the shifted operand before the count and report the innermost non-integer shifted operand (F21, F46)
  - Files: `src/typechecker/operators.js`
  - Test: `test/unit/types/numeric-operands.test.js` — F21, F46; `shift-text` baseline lines removed
  - Done when: 0 `shift-text` lines
- [ ] Task 3.2: Ordering comparisons report the left operand's kind when it is not ordered (F47, plus the `bool` left-operand form)
  - Files: `src/typechecker/operators.js`, `src/typechecker/assignability.js` (`_checkComparison`)
  - Test: same file — F47 `operator < not defined on struct`, `true < v` → `operator < not defined on bool`
  - Done when: both match Go

### Phase 4: Declaration and name messages (root `decl-message-text`)
- [ ] Task 4.1: Single `undefined: U` for an unknown receiver; `cannot assign to T` / `T (type) is not an expression` (F23, F78); `type-as-value-text` and `undefined-text` lines
  - Files: `src/typechecker/index.js`, `src/typechecker/expressions.js`
  - Test: `test/unit/types/errors.test.js` — F23, F78; conformance baseline regenerated
  - Done when: 0 `type-as-value-text`, `undefined-text` lines
- [ ] Task 4.2: Label, unused-binding and generic-value messages match Go
  - Files: `src/typechecker/statements.js`, `src/typechecker/expressions.js`
  - Test: `test/unit/types/conformance.test.js` fixtures behind the `label-text`, `unused-binding-text`, `generic-value-text` lines
  - Done when: 0 lines with those tags
- [ ] Task 4.3: Every message builder names types through `displayTypeName` (F92)
  - Files: `src/typechecker/types.js`, `src/typechecker/assignability.js`
  - Test: `test/unit/wasm/boundary.test.js` — F92 says `'Shape'`
  - Done when: no `$$` in any diagnostic (grep assertion over the conformance corpus output)
