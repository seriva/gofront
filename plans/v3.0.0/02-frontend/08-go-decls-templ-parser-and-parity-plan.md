# Go Declarations, .templ Parser & AST Parity Gate — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [06-go-parser-types-and-signatures-plan.md](06-go-parser-types-and-signatures-plan.md) and [07-go-parser-exprs-and-stmts-plan.md](07-go-parser-exprs-and-stmts-plan.md) (`internal/parser` core, types, signatures, expressions, statements). Prerequisite for [09-dts-parser-plan.md](09-dts-parser-plan.md), [10-package-resolver-plan.md](10-package-resolver-plan.md), and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md) (`internal/checker`). Re-audited on `a14b8df1` (`src/parser/` unchanged since tag `2.3.0` `383e69e2`; `signatures.go` lives in `02-frontend/06` Tasks 8–9) and upgraded to the low-tier (`Qwen4`) task contract with exact Go signatures, dependency tables, pseudocode, JS→Go gotchas, and concrete test assertions (with `decls_iota.go` split into type-node vs expression cloners in Tasks 3–4 and Task 11 honestly tagged `Frontier` for full-corpus parity debugging). Ports `src/parser/declarations.js` (excluding signatures already in `02-frontend/06`) and `src/parser/templ.js`, deletes `internal/parser/stubs.go`, and wires the `"parse"` daemon RPC + JS↔Go AST parity harness. **Model tier:** Qwen4 (Task 11: Frontier).  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Finish `internal/parser` by porting Go declarations (funcs, methods, type/var/const, `//go:embed` attachment, `iota` substitution), deleting `internal/parser/stubs.go`, porting the `.templ`/`css` parser, wiring the `"parse"` daemon RPC, and proving zero unallowlisted AST/parse-error diffs against the JS parser across all 7 parser/templ unit test suites, all 68 `stdlib/**/*.go` files, and every `.go`/`.templ` file in `example/`.

**Done means:**
- `go test -race -count=5 ./internal/parser/... ./internal/daemon/...` and `go vet . ./cmd/... ./internal/...` pass with deterministic output, and `internal/parser/stubs.go` no longer exists.
- `node test/unit/run.js compiler/go-frontend-parity.test.js` reports zero unallowlisted diffs between Go (`"parse"` RPC) and JS parse output/errors for every source harvested from `test/unit/parser/constraint-elements.test.js`, `test/unit/parser/embed-directives.test.js`, `test/unit/parser/generics.test.js`, `test/unit/parser/positions.test.js`, `test/unit/parser/type-args.test.js`, `test/unit/compiler/lexer-parser.test.js`, `test/unit/compiler/templ.test.js`, all 68 `stdlib/**/*.go` files, all 40 `example/**/*.go` files, `example/hybrid/src/controls.templ`, and `example/templ/src/render.templ` — with a per-suite harvested-input count > 0.
- `node test/unit/run.js compiler/plan-paths.test.js`, `node scripts/check-go-layers.js`, and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Go declarations, `//go:embed` attachment (`UnclaimedEmbeds`/`InFunc`), `iota` substitution, `.templ`/`css` parser, `stubs.go` deletion, `"parse"` daemon RPC, AST parity harness (`toParityJSON` + child-process harvester), `go-divergences.js` stage extension (`"parser"`, `"dts"`), and `plan-paths.test.js` exemption cleanup | `internal/parser/{declarations,decls_var,decls_iota,decls_const,templ_exprs,templ,templ_control}.go`, delete `internal/parser/stubs.go`, `internal/daemon/handlers.go`, `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js`, `test/unit/go-divergences.js`, `test/unit/compiler/plan-paths.test.js` | |
| **Excluded: deferred** | `.d.ts` parser, `"parseDts"` RPC, and `internal/resolver` | [09-dts-parser-plan.md](09-dts-parser-plan.md), [10-package-resolver-plan.md](10-package-resolver-plan.md) | Separate layer-2 packages |
| **Excluded: deferred** | Reporting unclaimed/misplaced `//go:embed` and invalid `//gofront:target` errors | Stage `03-checker` (`internal/checker`) | Parser attaches and preserves directives; checker reports them |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `a14b8df1` (`src/parser/` unchanged since tag `2.3.0` `383e69e2`; original probes on `ff333997`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `//go:embed` attachment | Parser never errors on embeds: `_attachEmbeds` (`src/parser/declarations.js`) attaches directives whose `_tok` (`TokIndex`) equals the var's token index to a top-level spec (`VarSpec.Embeds`), flags ones before a local `var` (`InFunc: true` via parser-side `inFuncEmbeds` map so `ast.Directives` is never mutated), and leaves unclaimed ones on `Program.UnclaimedEmbeds`; the **checker** reports them (`src/typechecker/index.js`) | Read of `src/parser/declarations.js` (`parseVarDecl`, `_attachEmbeds`) and `02-frontend/06` Task 2 (`Parser.parse`) |
| Directive inputs, `TypeDecl` pos & `_bodyless` | Parser reads `dirs.Target`, `dirs.TargetDirective`, `dirs.Embeds`, and `dirs.IntrinsicAt(line-1)` / `dirs.NativeAt(line-1)` (all nil-safe on `dirs == nil`). `_parseTypeSpec` sets `StartPos` on `TypeDecl` from the name token (local `type`/`var`/`const` inside a func body have `StartPos` overwritten from the keyword by `parseStmt`, `src/parser/statements.js`). `FuncDecl` emits `_bodyless` (`true` or `false`) whenever `intrinsic` or `native` is present, and omits it otherwise (`src/parser/declarations.js` `parseFuncOrMethod`); `MethodDecl` never emits `intrinsic` or `_bodyless`; `async func` takes `_line` from `func`, not `async` (`parseAsyncFuncOrMethod`), and `FuncDecl`/`MethodDecl`/`TemplDecl`/`CssDecl` set `Line` only (`Col: 0`) | Read of `src/parser/declarations.js` (`parseFuncOrMethod`, `parseAsyncFuncOrMethod`, `_parseTypeSpec`), `src/parser/templ.js` (`_parseDecl`), `02-frontend/01` Task 14 |
| `iota` & `ArrayType.Size` | `_substituteIota` (`src/parser/declarations.js`) deep-clones every child AST node and array, replacing `Ident{name: "iota"}` with `BasicLit{litKind: "INT", value: String(val)}` (keeping `_line`/`_col` from `iota`, omitting `raw`). Because `const` expressions can contain type nodes such as `len([iota+1]int{})` or `CompositeLit`/`TypeConversion`/`InstantiationExpr`, Go needs mutually recursive `substituteIotaExpr` and `substituteIotaType` recursing through all `Expr` and `TypeNode` fields including `ArrayType.Size` (note: field is `Size`, not `Length`, per `02-frontend/01` `internal/ast/types.go`) | Read of `src/parser/declarations.js` (`parseConstDecl`, `_substituteIota`) and `02-frontend/01` Task 5 (`ArrayType`) |
| `_namedReturns` self-cycle | Single named return (`func f() (r int)`) sets `retType._namedReturns = [{ name: "r", type: retType }]` (`src/parser/declarations.js` `parseReturnType`), a cycle at 14 sites in `stdlib/` (e.g. `stdlib/unicode/utf8/utf8.go`). Naive recursive `toParityJSON` overflows the call stack unless it suppresses nested `_namedReturns` when serializing `r.type` (matching `ast.MarshalParityJSON` `writeNamedReturns`) | Corpus walk of `stdlib/` → 14 cycles; `src/parser/declarations.js` (`parseReturnType`) |
| Parser `_` fields & lone surrogates | Full corpus + harvested AST walk finds `_`-prefixed parser fields `_line`, `_col`, `_namePos`, `_embeds`, `_embedDirectives`, `_targetDirective`, `_bodyless`, `_assignNode`, `_emptyStmt`, `_spread`, `_namedReturns`, plus `raw`/`rune` on `BasicLit` (`raw` on `ImagLit`) and nested `Token` arrays on templ nodes. Harvested inputs (`test/unit/compiler/lexer-parser.test.js` `"\xc3"` and `"a\xffb"`) produce lone surrogates (`\udcc3`, `a\udcffb`) inside `BasicLit.value` → Go `ast.MarshalParityJSON` uses `token.AppendParityString` (`02-frontend/01`) | Corpus & harvested AST walk on `a14b8df1`; `src/parser/*.js` |
| Non-enumerable templ fields | `TemplParser` (`src/parser/templ.js` `attach`) attaches `expr`, `exprs`, `exprError`, `raw`, `forStmt`, `forError`, and `attr.expr`/`attr.exprError` as non-enumerable properties (including `TemplChildren.{expr, exprError}`); `toParityJSON` must read them explicitly so parity verifies pre-parsed templ expressions | Read of `src/parser/templ.js` (`attach`, `parseHtmlNode`, `templComponent`, `parseTemplIf`, `parseTemplFor`, `parseTemplSwitch`, `parseAttrExprs`) |
| Sourceless parse & harvesting isolation | 14 `new Parser(...)` calls in `test/unit/compiler/lexer-parser.test.js` omit `source` → parity inputs must be harvested at the lexer, not the parser. In ESM, class constructors cannot be patched: `Parser.prototype.parse` (inherited by `TemplParser`) captures `this.generated` (40 deduped inputs with `generated: true`) via a `WeakMap` from `tokens` to the lexer record. Guarding `Lexer.prototype.tokenize` with a `templDepth` counter around `TemplLexer.prototype.tokenize` avoids capturing internal `TemplLexer._goTokens` Go fragments as bogus parse errors (yields **657** globally deduped inputs, 11–351 deduped [11–1198 raw] per suite, when awaited per suite with `resetTestStats()` + `waitForPending()`). Because 5 of the 7 suites have `async` tests and share `test/unit/helpers.js`'s global test queue (`TEST_GREP`/`TEST_SELECT`/`GOFRONT_OUTPUT_SNAPSHOT`/`GOFRONT_OUTPUT_SNAPSHOT_FILE`), harvesting runs in an isolated child Node process with those env vars stripped, `globalThis.__GOFRONT_TEST_RUNNER = true`, and `process.stdout.write` stubbed | `grep -n 'new Parser(' test/unit/compiler/lexer-parser.test.js`; harvesting probe on `a14b8df1` |
| `go-divergences.js` stages & `plan-paths.test.js` | `01-prep/10` validates `stage` in `test/unit/go-divergences.js` against `"checker" \| "lower" \| "js" \| "wasm"`; Task 10 adds `"parser"` and `"dts"` so `go-frontend-parity.js` can honor them. `test/unit/compiler/plan-paths.test.js` exempts `test/unit/go-frontend-parity.js` under `02-frontend/08`, `02-frontend/09`, and `08-release/03`, and `test/unit/compiler/go-frontend-parity.test.js` under `02-frontend/08` and `02-frontend/09`; Task 10 removes all 5 entries | Read of `01-prep/10` *F.* and `test/unit/compiler/plan-paths.test.js` (`EXEMPT`) |
| Corpus & RE2 check | 68 `stdlib/**/*.go`, 40 `example/**/*.go`, 2 `example/**/*.templ` (`example/hybrid/src/controls.templ`, `example/templ/src/render.templ`), 5 `test/unit/parser/*.test.js` suites, `test/unit/compiler/lexer-parser.test.js`, `test/unit/compiler/templ.test.js`. Zero RE2-incompatible regexes in `src/parser/{declarations,templ}.js` | `find` counts & regex grep on `a14b8df1` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. Stub Lifecycle (`internal/parser/stubs.go`)
Entering `02-frontend/08` (end of `02-frontend/07`), `stubs.go` holds exactly 6 stubs: `parseTopDecl`, `parseVarDecl`, `parseConstDecl`, `parseTypeDecl`, `parseTemplDecl`, `parseCssDecl`.
- Task 1 removes `parseTopDecl` (5 left).
- Task 2 removes `parseTypeDecl`, `parseVarDecl` (3 left).
- Task 5 removes `parseConstDecl` (2 left).
- Task 7 removes `parseTemplDecl`, `parseCssDecl` and adds `parseTemplIf(tok token.Token) *ast.TemplIf`, `parseTemplFor(tok token.Token) *ast.TemplFor`, `parseTemplSwitch(tok token.Token) *ast.TemplSwitch` (3 left).
- Task 8 removes those 3 and **deletes `internal/parser/stubs.go`**.

#### B. Daemon RPC (`internal/daemon/handlers.go`, Task 9)
Registered inside `RegisterBaseline(s, opts)` (layer 1 → `internal/lexer` [7], `internal/parser` [6], `internal/ast` [8]):
- `"parse"`:
  - Params: `{"source": string, "filename": string, "isTempl": bool, "generated": bool}`
  - Lexes with `lexer.TokenizeTempl(p.Source, p.Filename)` if `p.IsTempl`, else `lexer.Tokenize(p.Source, p.Filename)`.
  - Parses with `parser.ParseTempl(toks, dirs, p.Filename, p.Source)` if `p.IsTempl`, else `parser.Parse(toks, dirs, p.Filename, p.Source, parser.Options{Generated: p.Generated})`.
  - Result: `{"ast": json.RawMessage(<ast.MarshalParityJSON(prog)>)}`.
  - Errors: invalid JSON params → `ErrKindUsage`; `*lexer.LexError` → `ErrKindCompile` with `Message: lexErr.Text` and `Diagnostics: []Diagnostic{{File, Line, Col, Message}}`; `parser.ParseError` (including `TemplParser` unclosed-tag error) → `ErrKindCompile` with `Message: pe.Error()` and `Diagnostics: []Diagnostic{{File: pe.File, Line: pe.Line, Col: pe.Col, Message: pe.Message}}`; `ast.MarshalParityJSON` error → `ErrKindInternal`.

#### C. Parity Harness (`test/unit/go-frontend-parity.js`, Tasks 10–11)
- `export function toParityJSON(node)`: compact generic normalizer (≤150 JS LOC — NOT 64 hand-written switches) mapping any JS parser AST to the exact JSON object shape produced by `ast.MarshalParityJSON`:
  - Drops ONLY `_source`, `_filename`, `_tok`; omits any property whose value is `undefined`.
  - Renames `Program._embedDirectives` → `unclaimedEmbeds` and `VarSpec._embeds` → `embeds` (omitting `embeds` when absent/empty; stripping `_tok` and omitting falsy `inFunc` / empty `error` on embed directive objects).
  - Throws `Error("toParityJSON: unmapped internal field <key>")` if any other `_`-prefixed key appears (allowlist: `_line`, `_col`, `_namePos`, `_embeds`, `_embedDirectives`, `_targetDirective`, `_bodyless`, `_assignNode`, `_emptyStmt`, `_spread`, `_namedReturns`, plus dropped `_source`, `_filename`, `_tok`).
  - Breaks the single-named-return `_namedReturns` self-cycle by passing `{ omitNamedReturns: true }` when recursing into each `r.type` inside `_namedReturns`.
  - Explicitly reads non-enumerable templ fields (`expr`, `exprs`, `exprError?.message`, `raw`, `forStmt`, `forError?.message`, and `attr.expr`/`attr.exprError?.message` on `expr`/`cond-bool` attrs, including `TemplChildren.{expr, exprError}`).
  - Normalizes nested `Token[]` fields (`tokens`, `condTokens`, `stmtTokens`, `exprTokens`, non-null `caseTokens`, `attr.tokens`) to `{ type, value, line, col, ...(rune ? { rune: true } : {}), ...(raw ? { raw } : {}) }` matching `token.MarshalParityJSON`.
- `export function harvestParserInputs(suites)` (Task 11): spawns an isolated child Node process (stripping `TEST_GREP`, `TEST_SELECT`, `TEST_COVERAGE_OUT`, `GOFRONT_OUTPUT_SNAPSHOT`, `GOFRONT_OUTPUT_SNAPSHOT_FILE`, `GOFRONT_COMPILER`, `GOFRONT_PARITY_STAGE`, setting `globalThis.__GOFRONT_TEST_RUNNER = true`, saving `realWrite = process.stdout.write.bind(process.stdout)` and stubbing `process.stdout.write = () => true` plus `console.log`/`console.warn`) that wraps `Lexer.prototype.tokenize` (recording `{ source, filename, isTempl: false, generated: false }` before calling original whenever `templDepth === 0` so lex-error inputs are kept and internal `TemplLexer._goTokens` fragments are skipped), `TemplLexer.prototype.tokenize` (incrementing/decrementing `templDepth` in `try/finally`), and `Parser.prototype.parse` (marking `generated: true` via a `WeakMap` from `tokens` → record), runs `resetTestStats()` → `await import(suiteUrl)` → `await waitForPending()` per suite, and emits `{ inputs, suiteCounts }` via `realWrite`. Replaying against JS passes `filename || undefined` to `TemplLexer` and `filename || null` to `Parser`/`TemplParser` (matching Go's `""` → `"<templ>"`), calls `callGoSync("parse", ...)` from `test/unit/go-bridge.js`, and honors `test/unit/go-divergences.js` (`stage: "parser"`).

### 2. Invariants & Safety Bounds
- `internal/parser` at layer 6 → `internal/lexer` (7), `internal/ast`, `internal/token`, `internal/jscompat` (8); `internal/daemon` at layer 1 → `internal/parser` (6), `internal/lexer` (7), `internal/ast` (8).
- Zero mutation of `token.Token` inputs, `ast.Directives`, `token.Attr`, or returned `*ast.Program` (Go tracks `claimedEmbeds`/`inFuncEmbeds` on `Parser` and builds `Program.UnclaimedEmbeds[i].InFunc` instead of mutating `d.inFunc = true`).
- `//go:embed` before a local `var` → `InFunc: true`; malformed directive keeps its `Error` for the checker; neither is a parse error.
- `go test -race -count=5` deterministic output; all non-nullable slices initialized non-nil `[]T{}`.

### 3. Edge Cases & Error Handling
- `FuncDecl.Bodyless`: emitted as `"_bodyless": true` or `"_bodyless": false` whenever `Intrinsic != ""` or `Native != ""` (including `false` when a `//gofront:native` func has a body), omitted otherwise; `MethodDecl` never emits `intrinsic` or `_bodyless`.
- `substituteIotaExpr` / `substituteIotaType`: recurse through every `Expr` and `TypeNode` child including `ArrayType.Size` (`len([iota+1]int{})`), `CompositeLit.TypeExpr`, `TypeConversion.TargetType`, `TypeAssertExpr.Type`, `InstantiationExpr.TypeArgs`, and `TypeExpr.Type`; iota-substituted `BasicLit` leaves `Raw` empty and preserves `iota`'s `NodePos`.
- `TemplParser` sub-parsers (`parseExprTokens`, `parseForHeader`): construct their inner Go `Parser` with empty `filename`/`source` (`newParser(toks, nil, "", "", Options{}, false)`) so `ExprError`/`ForError` match JS `new Parser([...tokens, eofTok])` byte-for-byte.
- `@templ.Raw(...)` in `templComponent`: guard `len(trimmed) > 5` before slicing `trimmed[4 : len(trimmed)-1]` so malformed `@templ.Raw(` yields `nil` tokens (matching JS `.slice(4, -1)`) instead of panicking.
- `TemplParser` unclosed-tag error: populates `ParseError{File, Line, Message, Text}` with `filename == ""` formatted as `"<templ>"` in `File` and `Text` (`"<file>:<line>: unclosed tag <tag>"` or `"<file>:<line>: unclosed tag <tag>, got </close>"`), so both `err.Error()` and daemon `Diagnostics` match JS.
- Lone surrogates in parsed `BasicLit.Value` (`"\xc3"`, `"a\xffb"`): JS `JSON.stringify` emits `\udcXX`; Go `ast.MarshalParityJSON` (`02-frontend/01`) uses `token.AppendParityString` so `JSON.parse` on both sides produces identical strings.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/10` *Go package pattern*). Tasks 1–10 are sized for `Qwen4`; Task 11 is honestly tagged `Frontier` (full-corpus parity debugging).

### Go Declarations (`internal/parser`)

- [ ] Task 1: `parseTopDecl`, `parseFuncOrMethod`, `parseAsyncFuncOrMethod`, receivers, `isReceiverTerminator`, and `opensTypeParams` wrapper (`internal/parser/declarations.go`)
  - Files: `internal/parser/declarations.go`, `internal/parser/stubs.go`, `internal/parser/declarations_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/declarations.js` (`parseTopDecl`, `parseFuncOrMethod`, `parseAsyncFuncOrMethod`, `isReceiverTerminator`, `_opensTypeParams`), `src/parser/templ.js` (`TemplParser.parseTopDecl`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `FuncDecl`, `MethodDecl`, `Block`, `PointerType`, `TypeParam` | `ast.*` (`internal/ast/{decls,stmts,types}.go`) |
      | `tokens.intrinsics.get(line-1)` / `tokens.natives.get(line-1)` | `p.dirs.IntrinsicAt(line - 1)` / `p.dirs.NativeAt(line - 1)` (nil-receiver-safe, `internal/ast/directives.go`) |
      | `_isGenericInstanceAt`, `parseSignature`, `parseType`, `parseTypeParamList` | `internal/parser/{signatures,types}.go` (`02-frontend/06`) |
      | `parseBlock`, `opensTypeParams` | `internal/parser/{statements,type_param_split}.go` (`02-frontend/07`) |
      | `parseTypeDecl`, `parseVarDecl`, `parseConstDecl`, `parseTemplDecl`, `parseCssDecl` | Stubs in `internal/parser/stubs.go` (removed in Tasks 2, 5, 7) |
    - Stub edits in `internal/parser/stubs.go`: **remove** `parseTopDecl`.
    - Exact unexported methods in `internal/parser/declarations.go`:
      - `func (p *Parser) parseTopDecl() []ast.Decl`:
        - If `p.isTempl`: `if p.check(token.TEMPL_KW) { return []ast.Decl{p.parseTemplDecl()} }`; `if p.check(token.CSS_KW) { return []ast.Decl{p.parseCssDecl()} }`.
        - Switch on `p.peek().Kind`: `ASYNC` → `[]ast.Decl{p.parseAsyncFuncOrMethod()}`; `FUNC` → `[]ast.Decl{p.parseFuncOrMethod(false)}`; `TYPE` → converts `[]*ast.TypeDecl` from `p.parseTypeDecl()` into `[]ast.Decl`; `VAR` → `[]ast.Decl{p.parseVarDecl(true)}`; `CONST` → `[]ast.Decl{p.parseConstDecl()}`; default → `p.err("Expected top-level declaration"); return nil`.
      - `func (p *Parser) parseAsyncFuncOrMethod() ast.Decl`: `p.expect(token.ASYNC); return p.parseFuncOrMethod(true)` (so `line` is taken from `func`, NOT `async`, and `Async` is set immutably at construction!).
      - `func (p *Parser) parseFuncOrMethod(async bool) ast.Decl`:
        - `line := p.peek().Pos.Line`, `p.expect(token.FUNC)`, `pos := token.Pos{Line: line}` (zero `Col`!).
        - Method (`p.check(token.LPAREN)`): `p.expect(token.LPAREN)`; `recvName := "_"`; if `p.check(token.IDENT) && !p.isReceiverTerminator(p.peek2()) && !p.isGenericInstanceAt(p.pos)` `{ recvName = p.advance().Value }`; `recvPointer := p.match(token.STAR)`; `recvType := p.parseType()`; if `!recvPointer` `{ if pt, ok := recvType.(*ast.PointerType); ok { recvPointer = true; recvType = pt.Base } }`; `p.expect(token.RPAREN)`; `name := p.expect(token.IDENT).Value`; `params, ret, named := p.parseSignature()`; `native, _ := p.dirs.NativeAt(line - 1)`; `body := p.parseBlock()`; `p.semi()`; return `&ast.MethodDecl{NodePos: ast.NodePos{StartPos: pos}, Native: native, RecvName: recvName, RecvType: recvType, RecvPointer: recvPointer, Name: name, Params: params, ReturnType: ret, NamedReturns: named, Body: body, Async: async}`.
        - Plain/generic func: `name := p.expect(token.IDENT).Value`; `var typeParams []*ast.TypeParam`; if `p.check(token.LBRACKET)` `{ typeParams = p.parseTypeParamList() }`; `params, ret, named := p.parseSignature()`; `intrinsic, hasIntrinsic := p.dirs.IntrinsicAt(line - 1)`; `native, hasNative := p.dirs.NativeAt(line - 1)`; `bodyless := (hasIntrinsic || hasNative) && !p.check(token.LBRACE)`; `var body *ast.Block; if bodyless { body = &ast.Block{Stmts: []ast.Stmt{}} } else { body = p.parseBlock() }`; `p.semi()`; return `&ast.FuncDecl{NodePos: ast.NodePos{StartPos: pos}, Name: name, TypeParams: typeParams, Params: params, ReturnType: ret, NamedReturns: named, Body: body, Intrinsic: intrinsic, Native: native, Bodyless: bodyless, Async: async}`.
      - `func (p *Parser) isReceiverTerminator(tok token.Token) bool`: `tok.Kind == token.RPAREN || tok.Kind == token.COMMA || tok.Kind == token.SEMICOLON || tok.Kind == token.EOF`.
      - `func (p *Parser) opensTypeParams() bool { return opensTypeParams(p.tokens, p.pos) }`.
    - Gotchas: `StartPos` on `FuncDecl`/`MethodDecl` MUST have `Col == 0` (so JSON emits `_line` only); `Bodyless` is `false` (still emitted by `MarshalParityJSON` when `Native != ""`) for body-bearing `//gofront:native` funcs, and `true` for body-less `//gofront:intrinsic`/`native` funcs; `TypeParams` is `nil` (JSON `null`) for non-generic funcs; top-level `;` hits `default` → `"Expected top-level declaration"`.
    - Non-goals: `type`/`var`/`const` declarations land in Tasks 2–5.
  - Test: `internal/parser/declarations_test.go` — `Parse` on `"package main\n..."`: plain/generic `func f[T any](x T) (r T) { return x }`, `"package main\nasync\nfunc a() {}"` (`Async: true`, `Pos().Line == 3`, `Pos().Col == 0`), methods `func (t *T) M() {}`, `func (t (*T)) M() {}` (`RecvPointer: true`, `RecvType == TypeName("T")`), `func (GA[T]) M() {}` (`RecvName == "_"`), `//gofront:intrinsic foo\nfunc f()` (`Intrinsic: "foo", Bodyless: true`, empty non-nil `Body.Stmts`), `//gofront:native bar\nfunc g() {}` (`Native: "bar", Bodyless: false`), `//gofront:native m\nfunc (T) M() {}` (`MethodDecl.Native == "m"`), top-level `;` (`"package main\n;"`) → `"Expected top-level declaration"`.
  - Done when: `go test -v ./internal/parser -run Decl` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 2: `parseTypeDecl` / `parseTypeSpec`, `parseVarDecl`, `attachEmbeds`, and `parseVarSpec` (`internal/parser/decls_var.go`)
  - Files: `internal/parser/decls_var.go`, `internal/parser/stubs.go`, `internal/parser/embed_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/declarations.js` (`parseTypeDecl`, `_parseTypeSpec`, `parseVarDecl`, `_attachEmbeds`, `parseVarSpec`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `TypeDecl`, `VarDecl`, `VarSpec`, `EmbedDirective` | `ast.*` (`internal/ast/{decls,directives}.go`) |
      | `claimedEmbeds`, `inFuncEmbeds`, `dirs` | Fields on `Parser` (`internal/parser/parser.go`, `02-frontend/06` Tasks 1–2) |
      | `parseIdentList`, `parseType`, `parseTypeParamList`, `parseExprList`, `opensTypeParams` | `internal/parser/{parser,types,expressions,declarations}.go` |
    - Stub edits in `internal/parser/stubs.go`: **remove** `parseTypeDecl`, `parseVarDecl`.
    - Exact unexported methods in `internal/parser/decls_var.go`:
      - `func (p *Parser) parseTypeDecl() []*ast.TypeDecl`: `p.expect(token.TYPE)`; if `p.match(token.LPAREN)` collects specs in `decls := []*ast.TypeDecl{}` until `RPAREN`/`EOF` (with `p.semi()`), `p.expect(token.RPAREN)`, `p.semi()`, returns `decls`; else `decl := p.parseTypeSpec(); p.semi(); return []*ast.TypeDecl{decl}`.
      - `func (p *Parser) parseTypeSpec() *ast.TypeDecl`: `nameTok := p.expect(token.IDENT)`; `var typeParams []*ast.TypeParam`; if `p.check(token.LBRACKET) && p.opensTypeParams()` `{ typeParams = p.parseTypeParamList() }`; `isAlias := p.match(token.ASSIGN)`; `typ := p.parseType()`; returns `&ast.TypeDecl{NodePos: ast.NodePos{StartPos: nameTok.Pos}, Name: nameTok.Value, TypeParams: typeParams, Type: typ, IsAlias: isAlias}`.
      - `func (p *Parser) parseVarDecl(topLevel bool) *ast.VarDecl`: `varIndex := p.pos; p.expect(token.VAR); decls := []ast.VarSpec{}`; if `p.match(token.LPAREN)` loops `!check(RPAREN) && !check(EOF)`: `at := p.pos; spec := p.parseVarSpec(); p.attachEmbeds(&spec, at, topLevel); decls = append(decls, spec); p.semi()`, `p.expect(token.RPAREN)`; else `spec := p.parseVarSpec(); p.attachEmbeds(&spec, varIndex, topLevel); decls = append(decls, spec)`; `p.semi()`; returns `&ast.VarDecl{Decls: decls}`.
      - `func (p *Parser) attachEmbeds(spec *ast.VarSpec, tokIndex int, topLevel bool)`:
        - If `p.dirs == nil` return.
        - Collects `found := []*ast.EmbedDirective{}` for every `i := range p.dirs.Embeds` where `p.dirs.Embeds[i].TokIndex == tokIndex` (taking `&p.dirs.Embeds[i]`, NEVER copying the struct by value!).
        - If `len(found) == 0` return.
        - If `topLevel`: lazily init `p.claimedEmbeds` if `nil`, set `spec.Embeds = found`, mark `p.claimedEmbeds[ed] = true` for each `ed`.
        - Else: lazily init `p.inFuncEmbeds` if `nil`, mark `p.inFuncEmbeds[ed] = true` for each `ed` (NEVER mutate `*ed`!).
      - `func (p *Parser) parseVarSpec() ast.VarSpec`: `at := p.peek(); nameStart := p.pos; names := p.parseIdentList()`; builds `namePos := make([]token.Pos, len(names))` with `namePos[i] = p.tokens[nameStart+2*i].Pos`; `var typ ast.TypeNode`; `var value []ast.Expr`; if `!check(ASSIGN) && !check(SEMICOLON) && !check(RPAREN)` `{ typ = p.parseType() }`; if `p.match(token.ASSIGN)` `{ value = p.parseExprList(false) }`; returns `ast.VarSpec{Names: names, Type: typ, Value: value, Pos: at.Pos, NamePos: namePos}`.
    - Gotchas: take `&p.dirs.Embeds[i]` (NOT `&ed` from `for _, ed := range p.dirs.Embeds`, which points to the loop copy and breaks pointer-keyed `claimedEmbeds`/`inFuncEmbeds` lookups in `Parser.parse()`!); `VarSpec.Value` MUST be `nil` when there is no `=`; `TypeDecl.StartPos` is `nameTok.Pos` at top level (and overwritten to `type` keyword's `Pos` by `parseStmt` when inside a block); `VarDecl.Decls` is non-nil `[]ast.VarSpec{}`.
    - Non-goals: `iota` substitution, `parseConstDecl`, and the `//go:embed` before `const` test case land in Tasks 3–5 (`parseConstDecl` is still stubbed here).
  - Test: `internal/parser/embed_test.go` — port EVERY parser-level case from `test/unit/parser/embed-directives.test.js` that does not use `const`: bare/multi/quoted/backtick/escaped patterns + positions, consecutive directives attaching in order, empty `//go:embed` error carried on `EmbedDirective.Error`, unterminated quote error carried, misplaced `//go:embed` stays unclaimed on `Program.UnclaimedEmbeds`, comments/blank lines between directive and `var` still attach, grouped `var ( //go:embed a.txt\n a string )` attaches to spec while `//go:embed` before `var (` stays unclaimed, directives before `func`/`type`/EOF stay unclaimed (directive before `const` is added in Task 5), local `var` flags `UnclaimedEmbeds[i].InFunc == true` without mutating `ast.Directives` (assert `dirs` unchanged!), zero parse errors raised; also test `TypeDecl` `Pos` at name token vs local `func f() { type ( A int; B string ) }` flattened with keyword `Pos`, `type G[T *int] struct{}` → `ArrayType` vs `type G[T *int | ~string] struct{}` → `TypeParams`, and `VarSpec.NamePos` on `var a, b int`.
  - Done when: `go test -v ./internal/parser -run 'Decl|Embed'` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 3: Immutable `iota` type-node substitution helpers (`internal/parser/decls_iota.go`)
  - Files: `internal/parser/decls_iota.go`, `internal/parser/decls_iota_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `github.com/seriva/gofront/internal/ast`).
    - JS anchor: `src/parser/declarations.js` (`_substituteIota`).
    - Dependency table:
      | JS AST concept | Existing Go symbol/signature |
      |---|---|
      | `ArrayType.size` | `ast.ArrayType.Size` (`internal/ast/types.go`, `02-frontend/01`) |
      | All 13 `TypeNode` kinds & helpers | `ast.*`, `ast.Param`, `ast.NamedReturn`, `ast.StructField`, `ast.InterfaceMethod`, `ast.UnionConstraint`, `ast.UnionTerm` (`internal/ast/{ast,types}.go`) |
    - Exact unexported immutable type-node cloners in `internal/parser/decls_iota.go` (parameterized by `subExpr func(ast.Expr, int) ast.Expr` so Task 3 compiles and tests standalone with zero stubs before `substituteIotaExpr` lands in Task 4):
      - `func substituteIotaType(typ ast.TypeNode, val int, subExpr func(ast.Expr, int) ast.Expr) ast.TypeNode`: `nil` → `nil`; shallow-copies (`cp := *t`) and clones child fields across all 13 `TypeNode` kinds:
        - `*ast.ArrayType`: clones `Size` via `subExpr(t.Size, val)` (when `subExpr != nil`) and `Elem` via `substituteIotaType`.
        - `*ast.SliceType`: `Elem`. `*ast.MapType`: `Key`, `Value`. `*ast.PointerType`: `Base`.
        - `*ast.FuncType`: `Params`, `ReturnType`, `NamedReturns`.
        - `*ast.StructType`: `Fields` (via `substituteIotaStructFields`, copying `Names` slice + cloning `Type` + copying `Tag` pointer).
        - `*ast.InterfaceType`: `Methods`, `Embeds`, `UnionConstraint` (via `substituteIotaUnion`), `ExtraUnions` (slice of `*ast.UnionConstraint`).
        - `*ast.TupleType`: `Types`. `*ast.GenericTypeName`: `TypeArgs`. `*ast.TypeParam`: `Constraint`.
        - `*ast.UnionConstraint`: delegates to `substituteIotaUnion`.
        - `*ast.TypeExpr`: `Type`. `*ast.TypeName`: shallow copy `&cp`.
      - Small field/slice helpers (preserving `nil` vs non-nil empty slices: `if s == nil { return nil }; out := make([]T, len(s))`): `substituteIotaTypes`, `substituteIotaParams`, `substituteIotaNamedReturns`, `substituteIotaStructFields`, `substituteIotaInterfaceMethods`, and `substituteIotaUnion(u *ast.UnionConstraint, val int, subExpr func(ast.Expr, int) ast.Expr) *ast.UnionConstraint`.
    - Gotchas:
      - `InterfaceType.UnionConstraint` and `ExtraUnions[i]` have concrete type `*ast.UnionConstraint` (not `ast.TypeNode`) — nil-guard and use `substituteIotaUnion`.
      - Preserve `nil` vs non-nil empty slices in every helper so empty `Params`/`Fields`/`Methods`/`Embeds`/`Terms` never turn into `nil` (or vice versa).
      - NEVER mutate the input `TypeNode`; every cloned node/slice is freshly allocated.
    - Non-goals: `substituteIotaExpr` lands in Task 4; `parseConstDecl` and `corpus_test.go` land in Task 5.
  - Test: `internal/parser/decls_iota_test.go` — immutability (distinct pointers, input unchanged) across all 13 `TypeNode` kinds with a test `subExpr` callback: `ArrayType.Size` substitution (`[iota+1]int`), `FuncType.{Params,ReturnType,NamedReturns}`, `StructType.Fields` (preserving non-nil empty `Fields`), `InterfaceType.{Methods,Embeds,UnionConstraint,ExtraUnions}`, `TupleType`/`GenericTypeName`/`TypeParam`/`TypeExpr`/`TypeName`, and `nil` inputs.
  - Done when: `go test -race -v ./internal/parser -run Iota` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 4: Immutable `iota` expression substitution (`internal/parser/decls_iota.go`)
  - Files: `internal/parser/decls_iota.go`, `internal/parser/decls_iota_test.go`
  - Spec:
    - Package `parser` (layer 6; add `strconv` import to `internal/parser/decls_iota.go`).
    - JS anchor: `src/parser/declarations.js` (`_substituteIota`).
    - Existing Go dependencies (Task 3): `substituteIotaType`, `substituteIotaTypes`, `substituteIotaParams`, `substituteIotaNamedReturns` (`internal/parser/decls_iota.go`), all 18 `Expr` kinds (`internal/ast/exprs.go`).
    - Exact unexported immutable expression cloners added to `internal/parser/decls_iota.go`:
      - `func substituteIotaExpr(expr ast.Expr, val int) ast.Expr`: `nil` → `nil`; `*ast.Ident` with `e.Name == "iota"` → `&ast.BasicLit{NodePos: e.NodePos, LitKind: "INT", Value: strconv.Itoa(val)}` (preserves `iota`'s `NodePos`, leaves `Raw: ""`, `Rune: false`!); shallow-copies every other concrete `*ast.<Expr>` (`cp := *e`) and clones every child field across all 18 `Expr` kinds:
        - `Ident` (non-`iota`), `BasicLit`, `ImagLit`: shallow copy `&cp`.
        - `UnaryExpr`: `Operand`. `BinaryExpr`: `Left`, `Right`. `SelectorExpr`: `Expr`. `IndexExpr`: `Expr`, `Index`. `SliceExpr`: `Expr`, `Low`, `High`, `Max`. `KeyValueExpr`: `Key`, `Value`. `AwaitExpr`: `Expr`. `RangeExpr`: `Expr`. `TypeSwitchExpr`: `Expr`.
        - `CallExpr`: `Func`, `Args` (via `substituteIotaExprs`), and copy `Spread` slice when non-nil (`append([]bool(nil), e.Spread...)`).
        - `CompositeLit`: `Elems` (via `substituteIotaExprs`) + `TypeExpr` (static type `ast.Node`: type-switch on `ast.TypeNode` → `substituteIotaType(tn, val, substituteIotaExpr)` vs `ast.Expr` → `substituteIotaExpr(ex, val)`).
        - `TypeAssertExpr`: `Expr`, `Type` (via `substituteIotaType`). `TypeConversion`: `TargetType` (via `substituteIotaType`), `Expr`. `InstantiationExpr`: `Expr`, `TypeArgs` (via `substituteIotaTypes`). `TypeExpr`: `Type` (via `substituteIotaType`).
        - `FuncLit`: `Params`, `ReturnType`, `NamedReturns` (via Task 3 helpers; leaves `Body` unchanged since function bodies cannot appear in valid Go `const` expressions).
      - `func substituteIotaExprs(xs []ast.Expr, val int) []ast.Expr`: preserves `nil` vs non-nil empty slices.
    - Gotchas:
      - `CompositeLit.TypeExpr` has static type `ast.Node` (`*ast.TypeExpr` implements both `TypeNode` and `Expr` and clones cleanly in either branch).
      - Preserve non-nil empty slices (`CallExpr.Args`, `CompositeLit.Elems`, `InstantiationExpr.TypeArgs`) and clone `CallExpr.Spread` when non-nil.
      - NEVER mutate the input AST; every cloned node/slice is freshly allocated so implied repeats in `parseConstDecl` (Task 5) stay independent.
    - Non-goals: `parseConstDecl` and `corpus_test.go` land in Task 5.
  - Test: extend `internal/parser/decls_iota_test.go` — immutability across all 18 `Expr` kinds, `*ast.Ident("iota")` `NodePos` preservation + `Raw == ""`, `len([iota+1]int{})` (`CallExpr` → `CompositeLit` with `*ast.ArrayType` `TypeExpr` whose `Size` substitutes `iota`), `CompositeLit` with `Expr` `TypeExpr`, `SliceExpr.{Low,High,Max}`, `CallExpr.Spread` independence, `TypeConversion`/`TypeAssertExpr`/`InstantiationExpr`/`FuncLit`, and `nil` inputs.
  - Done when: `go test -race -v ./internal/parser -run Iota` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 5: `parseConstDecl` and Go corpus parse test (`internal/parser/decls_const.go`, `internal/parser/corpus_test.go`)
  - Files: `internal/parser/decls_const.go`, `internal/parser/stubs.go`, `internal/parser/declarations_test.go`, `internal/parser/embed_test.go`, `internal/parser/corpus_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `strconv`, `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchor: `src/parser/declarations.js` (`parseConstDecl`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `ConstDecl`, `ConstSpec`, `BasicLit` | `ast.*` (`internal/ast/{decls,exprs}.go`) |
      | `_substituteIota` | `substituteIotaExpr(expr ast.Expr, val int) ast.Expr` (`internal/parser/decls_iota.go`, Tasks 3–4) |
      | `parseIdentList`, `parseType`, `parseExprList` | `internal/parser/{parser,types,expressions}.go` |
    - Stub edits in `internal/parser/stubs.go`: **remove** `parseConstDecl`. (Only `parseTemplDecl` and `parseCssDecl` remain.)
    - Exact unexported method in `internal/parser/decls_const.go`:
      - `func (p *Parser) parseConstDecl() *ast.ConstDecl`:
        - `p.expect(token.CONST)`, `decls := []ast.ConstSpec{}` (non-nil!).
        - Grouped `(`: tracks `iotaVal := 0`, `var prevRawExprs []ast.Expr`, `var prevType ast.TypeNode`. Per spec: `at := p.peek(); names := p.parseIdentList()`; branches: (a) `check(ASSIGN)` → `advance(); rawExprs = p.parseExprList(false); prevRawExprs = rawExprs; prevType = nil`; (b) `!check(SEMICOLON) && !check(RPAREN)` → `typ = p.parseType(); prevType = typ; p.expect(token.ASSIGN); rawExprs = p.parseExprList(false); prevRawExprs = rawExprs`; (c) omitted expr → if `prevRawExprs != nil` `rawExprs = prevRawExprs` else `rawExprs = []ast.Expr{&ast.BasicLit{NodePos: ast.NodePos{StartPos: at.Pos}, LitKind: "INT", Value: strconv.Itoa(iotaVal)}}`, `typ = prevType`. Substitutes each `rawExprs[i]` via `substituteIotaExpr(v, iotaVal)` into fresh `value := make([]ast.Expr, len(rawExprs))`, appends `ast.ConstSpec{Names: names, Type: typ, Value: value, Pos: at.Pos}`, increments `iotaVal++`, calls `p.semi()`. `p.expect(token.RPAREN)`.
        - Single spec: `at := p.peek(); names := p.parseIdentList()`; optional `typ := p.parseType()` if `!check(ASSIGN)`; `p.expect(token.ASSIGN)`; substitutes each expr with `iotaVal = 0`, appends `ConstSpec`.
        - `p.semi()`, returns `&ast.ConstDecl{Decls: decls}`.
    - Gotchas: NEVER mutate `prevRawExprs` (each implied repeat calls `substituteIotaExpr` returning fresh cloned nodes); iota-substituted `BasicLit` leaves `Raw == ""` (omitted in JSON) and keeps `iota`'s `NodePos` (so implied repeat `B` in `const ( A = iota; B )` has `1@4:6`, matching `test/unit/parser/positions.test.js` `"an iota literal sits where the iota (or the implied repeat) was"`).
    - Non-goals: `.templ` parsing lands in Tasks 6–8.
  - Test: extend `internal/parser/declarations_test.go` — `const x = iota` (`Value: "0", Raw: ""`), `const ( A = iota; B; C = 1 << iota; D )` (checking `0@4:6`, `1@4:6`, `1 << 2`, `1 << 3` and that mutating/inspecting `A` and `B` are distinct pointers), `const ( A = len([iota+1]int{}); B )` (`ArrayType.Size` substituted to `0+1` and `1+1`), `const ( A int = iota; B )` (`prevType` carried to `B`). Extend `internal/parser/embed_test.go` with the `//go:embed` before `func`/`type`/`const`/EOF unclaimed case from `test/unit/parser/embed-directives.test.js` (now that `parseConstDecl` is live). Create `internal/parser/corpus_test.go` walking repo `stdlib/` and `example/` via `filepath.WalkDir`: assert exactly 68 `stdlib/**/*.go` and 40 `example/**/*.go` files found, and every file passes `lexer.Tokenize` + `parser.Parse` with zero errors.
  - Done when: `go test -race -v ./internal/parser` and `go vet . ./cmd/... ./internal/...` pass

### `.templ` & `css` Parser (`internal/parser`)

- [ ] Task 6: Templ sub-parser helpers (`internal/parser/templ_exprs.go`)
  - Files: `internal/parser/templ_exprs.go`, `internal/parser/templ_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `fmt`, `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/templ.js` (`parseExprTokens`, `parseExprListTokens`, `parseCondTokens`, `isTemplRaw`, `trimSemicolons`, `parseForHeader`, `parseAttrExprs`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `new Parser(toks)` / `try/catch` | `newParser(toks, nil, "", "", Options{}, false)`, `catchParseError` (`internal/parser/parser.go`, `02-frontend/06` Task 1) |
      | `p.parseExpr()` / `p.parseFor()` | `internal/parser/{expressions,statements_for}.go` (`02-frontend/07`) |
      | `Token`, `Attr` | `token.Token`, `token.Attr` (`internal/token/templ_token.go`) |
      | `TemplAttr`, `ForStmt` | `ast.TemplAttr`, `*ast.ForStmt` (`internal/ast/{templ,stmts}.go`) |
    - Exact unexported types & functions in `internal/parser/templ_exprs.go`:
      - `type parsedExpr struct { expr ast.Expr; exprError string }`
      - `type parsedExprList struct { expr ast.Expr; exprs []ast.Expr; exprError string }`
      - `type parsedFor struct { forStmt *ast.ForStmt; forError string }`
      - `func parseExprTokens(tokens []token.Token, allowEmpty bool) parsedExpr`:
        - If `allowEmpty && len(tokens) == 0` return `parsedExpr{}`.
        - Builds `toks := make([]token.Token, len(tokens)+1); copy(toks, tokens); toks[len(tokens)] = token.Token{Kind: token.EOF, Pos: token.Pos{Line: 1, Col: 1}}`.
        - `p := newParser(toks, nil, "", "", Options{}, false)` (empty `filename`/`source`!).
        - Inside `catchParseError`: `expr = p.parseExpr(0, false); for p.check(token.SEMICOLON) { p.advance() }; if !p.check(token.EOF) { p.err(fmt.Sprintf("unexpected '%s' after expression", p.peek().Value)) }`.
        - If `caught` return `parsedExpr{exprError: pe.Error()}`; else return `parsedExpr{expr: expr}`.
      - `func parseExprListTokens(tokens []token.Token) parsedExprList`:
        - If `len(tokens) == 0` return `parsedExprList{}` (`exprs == nil`!).
        - Splits `trimSemicolons(tokens)` into `parts := [][]token.Token{{}}` (initialized with 1 empty slice, matching JS `[[]]`) on top-level `token.COMMA` (tracking `LPAREN`/`LBRACKET`/`LBRACE` vs `RPAREN`/`RBRACKET`/`RBRACE` depth).
        - Calls `parseExprTokens(part, false)` for each part; on `exprError != ""` returns `parsedExprList{exprError: res.exprError}` (`exprs == nil`!).
        - Returns `parsedExprList{expr: exprs[0], exprs: exprs}`.
      - `func parseCondTokens(tokens []token.Token) parsedExpr`: if `len(tokens) == 0` return `parsedExpr{}`; if `tokens[0].Kind == token.IF` `{ tokens = tokens[1:] }`; return `parseExprTokens(tokens, false)`.
      - `func isTemplRaw(toks []token.Token) bool`: `len(toks) >= 4 && toks[0].Value == "templ" && toks[1].Kind == token.DOT && toks[2].Value == "Raw" && toks[3].Kind == token.LPAREN`.
      - `func trimSemicolons(tokens []token.Token) []token.Token`: returns prefix without trailing `token.SEMICOLON`s (never mutates input).
      - `func parseForHeader(tokens []token.Token) parsedFor`: builds `withFor` (prepending `token.Token{Kind: token.FOR, Value: "for", Pos: token.Pos{Line: 1, Col: 1}}` unless `len(tokens) > 0 && tokens[0].Kind == token.FOR`, appending `{`, `}`, `;`, `EOF` all at `Line: 1, Col: 1`), runs `newParser(withFor, nil, "", "", Options{}, false).parseFor()` inside `catchParseError`, returning `parsedFor{forError: pe.Error()}` on bail else `parsedFor{forStmt: fs}`.
      - `func parseAttrExprs(attrs []token.Attr) []ast.TemplAttr`: allocates non-nil `out := make([]ast.TemplAttr, len(attrs))`; copies `Kind`, `Name`, `Value`, `Tokens`; if `Kind == "expr" || Kind == "cond-bool"`, populates `Expr` and `ExprError` from `parseExprTokens(a.Tokens, true)` (no JS `Object.defineProperty` `attach`; never mutates `attrs`).
    - Gotchas: inner `newParser` MUST receive `filename: "", source: ""` so `ExprError`/`ForError` omit filename and source-line context, matching JS `new Parser([...tokens, eofTok])`; `parseExprListTokens` on empty slice or error MUST leave `exprs == nil` (omitted in JSON); `parseAttrExprs(nil)` MUST return non-nil `[]ast.TemplAttr{}`.
    - Non-goals: `ParseTempl` HTML/decl/control-flow productions land in Tasks 7–8.
  - Test: `internal/parser/templ_test.go` — `parseExprTokens` on `x + 1`, empty with `allowEmpty: true` (`expr == nil, exprError == ""`) vs `allowEmpty: false` (`exprError != ""`), trailing junk `1 2` → `"Parse error at 1:3: unexpected '2' after expression (got INT \"2\")"` (no filename, no line context!); `parseExprListTokens` on `1, f(2, 3)` → 2 exprs, on `1, +` → `expr == nil, exprs == nil, exprError != ""`; `parseCondTokens` strips leading `if`; `isTemplRaw` true on `templ.Raw(x)` and false on `templ.Other(x)`; `parseForHeader` on `x := range xs`, `for i := 0; i < n; i++`, and invalid `:= bad` → `forStmt == nil, forError != ""`; `parseAttrExprs` across all 5 `token.Attr` kinds (empty `nil` → non-nil empty slice).
  - Done when: `go test -v ./internal/parser -run Templ` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 7: `templ`/`css` decls, HTML children/nodes/elements, `@comp`/`@templ.Raw`, and `TemplChildren` (`internal/parser/templ.go`)
  - Files: `internal/parser/templ.go`, `internal/parser/stubs.go`, `internal/parser/templ_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `fmt`, `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/templ.js` (`_parseDecl`, `parseCssDecl`, `parseTemplDecl`, `parseHtmlChildren`, `parseHtmlNode`, `templComponent`, `parseHtmlElement`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `VOID_ELEMENTS.has(tag)` | `token.IsVoidElement(tag string) bool` (`internal/token/templ_token.go`) |
      | `TemplDecl`, `CssDecl`, `TemplElement`, `TemplText`, `TemplExpr`, `TemplComponent`, `TemplChildren` | `ast.*` (`internal/ast/{decls,templ}.go`) |
      | `parseExprTokens`, `isTemplRaw`, `trimSemicolons`, `parseAttrExprs` | `internal/parser/templ_exprs.go` (Task 6) |
      | `parseTemplIf`, `parseTemplFor`, `parseTemplSwitch` | Temporary stubs added to `internal/parser/stubs.go` in this task (removed in Task 8) |
    - Stub edits in `internal/parser/stubs.go`: **remove** `parseTemplDecl`, `parseCssDecl`; **add** `parseTemplIf(tok token.Token) *ast.TemplIf`, `parseTemplFor(tok token.Token) *ast.TemplFor`, `parseTemplSwitch(tok token.Token) *ast.TemplSwitch`.
    - Exact unexported methods in `internal/parser/templ.go`:
      - `func (p *Parser) parseTemplDeclHeader() (int, string, []ast.Param)`: `line := p.peek().Pos.Line; p.advance(); name := p.expect(token.IDENT).Value; params := p.parseParamList(); p.semi(); p.expect(token.LBRACE); return line, name, params`.
      - `func (p *Parser) parseCssDecl() ast.Decl`: calls `parseTemplDeclHeader()`, `bodyTok := p.expect(token.CSS_BODY)`, `p.expect(token.RBRACE)`, `p.semi()`, returns `&ast.CssDecl{NodePos: ast.NodePos{StartPos: token.Pos{Line: line}}, Name: name, Params: params, CSSText: bodyTok.Value}` (`Col: 0`!).
      - `func (p *Parser) parseTemplDecl() ast.Decl`: calls `parseTemplDeclHeader()`, `body := p.parseHtmlChildren()`, `p.semi()`, returns `&ast.TemplDecl{NodePos: ast.NodePos{StartPos: token.Pos{Line: line}}, Name: name, Params: params, Body: body}` (`Col: 0`!).
      - `func (p *Parser) parseHtmlChildren() []ast.TemplNode`: `nodes := []ast.TemplNode{}` (non-nil!), loops `!check(RBRACE) && !check(EOF)`: breaks on `TEMPL_ELSE`; if `n := p.parseHtmlNode(); n != nil` appends; consumes trailing `RBRACE` if present; returns `nodes`.
      - `func (p *Parser) parseHtmlNode() ast.TemplNode`: switch on `t := p.peek()`:
        - `HTML_OPEN`: `return p.parseHtmlElement()`
        - `HTML_SELF`: `p.advance()`; extracts `tag`/`attrs` safely from `t.Elem`, returns `&ast.TemplElement{Tag: tag, Attrs: parseAttrExprs(attrs), Children: []ast.TemplNode{}}`.
        - `HTML_TEXT`: `p.advance(); return &ast.TemplText{Value: t.Value}`.
        - `TEMPL_EXPR`: `p.advance(); res := parseExprTokens(t.Sub, true); return &ast.TemplExpr{Tokens: t.Sub, Expr: res.expr, ExprError: res.exprError}`.
        - `TEMPL_COMP`: `p.advance(); return p.templComponent(t.Sub)`.
        - `TEMPL_CHILDREN`: `p.advance(); res := parseExprTokens([]token.Token{{Kind: token.IDENT, Value: t.Value, Pos: t.Pos}}, true); return &ast.TemplChildren{Name: t.Value, Expr: res.expr, ExprError: res.exprError}`.
        - `TEMPL_IF` / `TEMPL_FOR` / `TEMPL_SWITCH`: `p.advance()`, delegate to `parseTemplIf(t)` / `parseTemplFor(t)` / `parseTemplSwitch(t)`.
        - default: `p.advance(); return nil`.
      - `func (p *Parser) templComponent(tokens []token.Token) *ast.TemplComponent`:
        ```go
        raw := isTemplRaw(tokens)
        argToks := tokens
        if raw {
            trimmed := trimSemicolons(tokens)
            if len(trimmed) > 5 {
                argToks = trimmed[4 : len(trimmed)-1]
            } else {
                argToks = nil
            }
        }
        res := parseExprTokens(argToks, true)
        return &ast.TemplComponent{Tokens: tokens, Raw: raw, Expr: res.expr, ExprError: res.exprError}
        ```
      - `func (p *Parser) parseHtmlElement() *ast.TemplElement`:
        - `openTok := p.advance()`, extracts `tag`/`attrs` safely from `openTok.Elem` (nil-guarding `openTok.Elem`), `parsedAttrs := parseAttrExprs(attrs)`.
        - If `token.IsVoidElement(tag)` → returns `&ast.TemplElement{Tag: tag, Attrs: parsedAttrs, Children: []ast.TemplNode{}}`.
        - Loops `!check(EOF) && !check(RBRACE)` breaking on `HTML_CLOSE` or `TEMPL_ELSE`, collecting non-nil `parseHtmlNode()` into `children := []ast.TemplNode{}`.
        - `file := p.filename; if file == "" { file = "<templ>" }`.
        - If `p.check(token.HTML_CLOSE)`: `closeTok := p.peek()`; if `closeTok.Value != tag` → `msg := fmt.Sprintf("unclosed tag <%s>, got </%s>", tag, closeTok.Value); panic(parseBail{err: ParseError{File: file, Line: closeTok.Pos.Line, Message: msg, Text: fmt.Sprintf("%s:%d: %s", file, closeTok.Pos.Line, msg)}})`; `p.advance()`.
        - Else (non-void missing close tag): `msg := fmt.Sprintf("unclosed tag <%s>", tag); panic(parseBail{err: ParseError{File: file, Line: openTok.Pos.Line, Message: msg, Text: fmt.Sprintf("%s:%d: %s", file, openTok.Pos.Line, msg)}})`.
        - Returns `&ast.TemplElement{Tag: tag, Attrs: parsedAttrs, Children: children}`.
    - Gotchas: `@templ.Raw(` MUST guard `len(trimmed) > 5` (never slice `trimmed[4:3]`); `TemplDecl`/`CssDecl` set `StartPos.Line` ONLY (`Col: 0`); `ParseError.Text` MUST be set on unclosed-tag errors with `""` → `"<templ>"` AND `File`/`Line`/`Message` populated for daemon `Diagnostics`.
    - Non-goals: `if`/`for`/`switch` templ control flow and `stubs.go` deletion land in Task 8.
  - Test: extend `internal/parser/templ_test.go` — `lexer.TokenizeTempl` + `ParseTempl` on `"package p\n..."`: `"package p\ncss Box() { color: red; }"` (`CssDecl` line 2, col 0), `"package p\ntempl Page(t string) { <div class=\"a\" data-x={ t }><br/><input type=\"text\">{ children... }@Comp(1)@templ.Raw(t)</div> }"` (verifying void `<input>` has empty `Children`, `TemplChildren.Expr` is `Ident("children")`, `@templ.Raw(t)` has `Raw: true, Expr: Ident("t")`), direct unit call to `templComponent` with malformed 4-token `[templ, ., Raw, (]` succeeds without panic (`Raw: true, Expr: nil`), `"package p\ntempl A() { <div> }"` with `filename: ""` → `"<templ>:2: unclosed tag <div>"` and `File: "<templ>", Line: 2`, `"package p\ntempl A() { <div><span></div> }"` with `filename: "a.templ"` → `"a.templ:2: unclosed tag <span>, got </div>"`.
  - Done when: `go test -v ./internal/parser -run Templ` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 8: Templ control flow (`if`/`else`, `for`, `switch`/`case`/`default`) and `stubs.go` deletion (`internal/parser/templ_control.go`)
  - Files: `internal/parser/templ_control.go`, `internal/parser/stubs.go` (deleted), `internal/parser/templ_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/templ.js` (`parseTemplIf`, `parseTemplFor`, `parseTemplSwitch`, `parseTemplCaseBody`).
    - Existing Go dependencies (Tasks 6–7): `parseHtmlChildren`, `parseHtmlNode`, `parseCondTokens`, `parseForHeader`, `parseExprTokens`, `parseExprListTokens`, `trimSemicolons`, `ast.TemplIf`, `ast.TemplFor`, `ast.TemplSwitch`, `ast.TemplCase`, `token.TEMPL_ELSE`/`TEMPL_IF`/`TEMPL_END`/`TEMPL_CASE`/`TEMPL_DEFAULT`.
    - **Delete `internal/parser/stubs.go`** completely (zero stubs remain anywhere in `internal/parser`).
    - Exact unexported methods in `internal/parser/templ_control.go`:
      - `func (p *Parser) parseTemplIf(tok token.Token) *ast.TemplIf`: `condTokens := tok.Sub`, `then := p.parseHtmlChildren()`, `var elseBody []ast.TemplNode` (`nil` when no `else`!); if `p.check(token.TEMPL_ELSE)` `{ p.advance(); if p.check(token.TEMPL_IF) { t2 := p.advance(); elseBody = []ast.TemplNode{p.parseTemplIf(t2)} } else { elseBody = p.parseHtmlChildren() } }`; `res := parseCondTokens(condTokens)`; returns `&ast.TemplIf{CondTokens: condTokens, Then: then, Else: elseBody, Expr: res.expr, ExprError: res.exprError}`.
      - `func (p *Parser) parseTemplFor(tok token.Token) *ast.TemplFor`: `stmtTokens := tok.Sub`, `body := p.parseHtmlChildren()`, `res := parseForHeader(trimSemicolons(stmtTokens))`; returns `&ast.TemplFor{StmtTokens: stmtTokens, Body: body, ForStmt: res.forStmt, ForError: res.forError}`.
      - `func (p *Parser) parseTemplSwitch(tok token.Token) *ast.TemplSwitch`: `exprTokens := tok.Sub`, `cases := []*ast.TemplCase{}` (non-nil!), loops `!check(TEMPL_END) && !check(RBRACE) && !check(EOF)`: on `TEMPL_CASE`/`TEMPL_DEFAULT`: `isDefault := check(TEMPL_DEFAULT); caseTok := p.advance(); body := p.parseTemplCaseBody()`; if `isDefault` appends `&ast.TemplCase{CaseTokens: nil, Body: body}` else `res := parseExprListTokens(caseTok.Sub)` and appends `&ast.TemplCase{CaseTokens: caseTok.Sub, Body: body, Expr: res.expr, Exprs: res.exprs, ExprError: res.exprError}`; else `p.advance()`. Consumes `TEMPL_END` if present. `res := parseExprTokens(exprTokens, true)`. Returns `&ast.TemplSwitch{ExprTokens: exprTokens, Cases: cases, Expr: res.expr, ExprError: res.exprError}`.
      - `func (p *Parser) parseTemplCaseBody() []ast.TemplNode`: `nodes := []ast.TemplNode{}` (non-nil!), loops `!check(TEMPL_CASE) && !check(TEMPL_DEFAULT) && !check(TEMPL_END) && !check(RBRACE) && !check(EOF)` breaking on `TEMPL_ELSE`, appending non-nil `p.parseHtmlNode()`.
    - Gotchas: `TemplIf.Else` MUST be `nil` (no `else`) vs non-nil `[]ast.TemplNode{}` (`else {}`); `TemplCase.CaseTokens` MUST be `nil` for `default:` (JSON `null`) and non-nil `[]token.Token{}` for non-default `case:` (guard `caseToks := caseTok.Sub; if caseToks == nil { caseToks = []token.Token{} }`), and `TemplCase.Exprs` MUST be `nil` for `default:` (omitted in JSON).
    - Non-goals: daemon `"parse"` RPC and JS parity harness land in Tasks 9–11.
  - Test: extend `internal/parser/templ_test.go` — `if / else if / else {}` (`Else` nil vs non-nil empty vs 1-elem `*ast.TemplIf`), `for x := range xs` (`ForStmt != nil`) and `for := bad` (`ForStmt == nil, ForError != ""`), `switch x { case 1, 2: <p>a</p> default: <p>b</p> }` (`Exprs` length 2, default `CaseTokens == nil, Exprs == nil`), plus read and parse BOTH real corpus `.templ` files (`example/hybrid/src/controls.templ` and `example/templ/src/render.templ`) with zero errors and verify `ast.MarshalParityJSON` succeeds on both.
  - Done when: `go test -race -count=5 -v ./internal/parser`, `go vet . ./cmd/... ./internal/...`, and `test ! -e internal/parser/stubs.go` pass

### Daemon RPC & Full-Corpus AST Parity Gate

- [ ] Task 9: `"parse"` daemon RPC (`internal/daemon/handlers.go`)
  - Files: `internal/daemon/handlers.go`, `internal/daemon/handlers_test.go`
  - Spec:
    - Package `daemon` (layer 1; imports `encoding/json`, `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/lexer`, `github.com/seriva/gofront/internal/parser`).
    - Dependency table:
      | JS caller / concept | Existing Go symbol/signature |
      |---|---|
      | `Lexer` / `TemplLexer` | `lexer.Tokenize(src, filename)` / `lexer.TokenizeTempl(src, filename)` (`internal/lexer/`, `02-frontend/04–05`) |
      | `Parser` / `TemplParser` | `parser.Parse(toks, dirs, filename, source, parser.Options{Generated})` / `parser.ParseTempl(toks, dirs, filename, source)` (`internal/parser/`, `02-frontend/06–08`) |
      | Parity JSON | `ast.MarshalParityJSON(n ast.Node) ([]byte, error)` (`internal/ast/json.go`, `02-frontend/01`) |
      | RPC error kinds | `ErrKindUsage`, `ErrKindCompile`, `ErrKindInternal`, `RPCError`, `Diagnostic` (`internal/daemon/protocol.go`, `01-prep/10`) |
    - Exact structs & handler registered in `RegisterBaseline(s *Server, opts Options)`:
      - `type parseParams struct { Source string `json:"source"`; Filename string `json:"filename"`; IsTempl bool `json:"isTempl"`; Generated bool `json:"generated"` }`
      - `type parseResult struct { AST json.RawMessage `json:"ast"` }`
      - `s.Register("parse", handleParse)`:
        1. Unmarshal `params` into `parseParams`; on error return `nil, &RPCError{Kind: ErrKindUsage, Message: err.Error()}`.
        2. If `p.IsTempl`: call `lexer.TokenizeTempl(p.Source, p.Filename)`, else `lexer.Tokenize(p.Source, p.Filename)`. If `lexErr != nil` return `nil, &RPCError{Kind: ErrKindCompile, Message: lexErr.Text, Diagnostics: []Diagnostic{{File: lexErr.File, Line: lexErr.Line, Col: lexErr.Col, Message: lexErr.Message}}}`.
        3. If `p.IsTempl`: call `parser.ParseTempl(toks, dirs, p.Filename, p.Source)`, else `parser.Parse(toks, dirs, p.Filename, p.Source, parser.Options{Generated: p.Generated})`. If `len(errs) > 0`: `e := errs[0]`; return `nil, &RPCError{Kind: ErrKindCompile, Message: e.Error(), Diagnostics: []Diagnostic{{File: e.File, Line: e.Line, Col: e.Col, Message: e.Message}}}`.
        4. Call `raw, err := ast.MarshalParityJSON(prog)`; on error return `nil, &RPCError{Kind: ErrKindInternal, Message: err.Error()}`.
        5. Return `parseResult{AST: json.RawMessage(raw)}, nil`.
    - Gotchas: `raw` MUST be wrapped as `json.RawMessage(raw)` so `encoding/json` embeds `ast.MarshalParityJSON`'s pre-serialized JSON directly and preserves `\udcXX` escapes (preventing lone surrogates from turning into `\ufffd`); note that Go's outer `json.Marshal` in `internal/daemon/server.go` still HTML-escapes `<`/`>`/`&` to `\u003c`/`\u003e`/`\u0026` on the NDJSON wire (which Node's `JSON.parse` decodes back identically).
    - Non-goals: JS parity harness lands in Tasks 10–11.
  - Test: extend `internal/daemon/handlers_test.go` — `"parse"` on Go source (`isTempl: false, generated: false` and `generated: true` with `struct { Alias = int }`), `"parse"` on `.templ` source (`isTempl: true`), `"parse"` on `"package p\nvar s = \"<\\xff\""` verifying `ast.MarshalParityJSON` (or `parseResult.AST`) contains literal `<` and `\udcff`, while `s.Serve` raw NDJSON wire bytes preserve `\udcff` and `json.Unmarshal` decodes `"<\udcff"` / `"<"` cleanly, malformed JSON params → `ErrKindUsage`, lex error (`"@"`) → `ErrKindCompile` with `Message` + `Diagnostics`, parse error (`"package"`) → `ErrKindCompile` with `Message` + `Diagnostics`, templ unclosed tag (`"package p\ntempl A() { <div> }"`, `filename: ""`) → `ErrKindCompile` with `Message == "<templ>:2: unclosed tag <div>"` and `Diagnostics[0] == {File: "<templ>", Line: 2, Message: "unclosed tag <div>"}`.
  - Done when: `go test -race -count=5 -v ./internal/daemon`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 10: `toParityJSON(ast)` generic normalizer, `go-divergences.js` stage extension (`"parser"`, `"dts"`), unit tests, and `plan-paths.test.js` exemption cleanup
  - Files: `test/unit/go-frontend-parity.js`, `test/unit/go-divergences.js`, `test/unit/compiler/go-frontend-parity.test.js`, `test/unit/compiler/plan-paths.test.js`
  - Spec:
    - In `test/unit/go-divergences.js`: extend `VALID_STAGES` (`Set`) from `["checker", "lower", "js", "wasm"]` to include `"parser"` and `"dts"`.
    - In `test/unit/go-frontend-parity.js`: export `toParityJSON(ast)` (compact generic normalizer, ≤150 JS LOC — NOT 64 hand-written switches):
      ```js
      const DROPPED_KEYS = new Set(["_source", "_filename", "_tok"]);
      const ALLOWED_UNDERSCORE_KEYS = new Set([
          "_line", "_col", "_namePos", "_embeds", "_embedDirectives",
          "_targetDirective", "_bodyless", "_assignNode", "_emptyStmt",
          "_spread", "_namedReturns",
      ]);
      const TOKEN_ARRAY_KEYS = new Set([
          "tokens", "condTokens", "stmtTokens", "exprTokens", "caseTokens",
      ]);
      // normalizeToken(t) -> { type, value (recursing Token[] / {tag, attrs}), line, col,
      //   ...(t.rune ? { rune: true } : {}), ...(t.raw ? { raw: t.raw } : {}) }
      // normalizeEmbed(d, { includeInFunc }) -> { line, col, patterns,
      //   ...(d.error ? { error: d.error } : {}),
      //   ...(includeInFunc && d.inFunc ? { inFunc: true } : {}) }
      // normalizeNode(v, { omitNamedReturns = false } = {}):
      //   - primitives / null -> v; Array -> v.map((item) => normalizeNode(item))
      //   - walk Object.entries(v):
      //     - skip value === undefined or DROPPED_KEYS.has(k)
      //     - if k === "_namedReturns": skip if omitNamedReturns; else map
      //       ({ name, type }) => ({ name, type: normalizeNode(type, { omitNamedReturns: true }) })
      //     - if k === "_embedDirectives": out.unclaimedEmbeds = val.map(d => normalizeEmbed(d, { includeInFunc: true }))
      //     - if k === "_embeds": if (val.length > 0) out.embeds = val.map(d => normalizeEmbed(d, { includeInFunc: false }))
      //     - if k.startsWith("_") && !ALLOWED_UNDERSCORE_KEYS.has(k): throw new Error(...)
      //     - if TOKEN_ARRAY_KEYS.has(k): out[k] = val === null ? null : val.map(normalizeToken)
      //     - else out[k] = normalizeNode(val)
      //   - attach non-enumerable templ properties by v.kind:
      //     - TemplExpr/TemplComponent/TemplChildren/TemplIf/TemplSwitch/TemplCase:
      //       out.expr = v.expr ? normalizeNode(v.expr) : null;
      //       if (v.exprError) out.exprError = v.exprError.message;
      //     - TemplComponent: out.raw = Boolean(v.raw);
      //     - TemplCase: if (Array.isArray(v.exprs)) out.exprs = v.exprs.map((e) => normalizeNode(e));
      //     - TemplFor: out.forStmt = v.forStmt ? normalizeNode(v.forStmt) : null;
      //       if (v.forError) out.forError = v.forError.message;
      //     - TemplAttr (v.kind === "expr" || v.kind === "cond-bool"):
      //       out.expr = v.expr ? normalizeNode(v.expr) : null;
      //       if (v.exprError) out.exprError = v.exprError.message;
      ```
    - In `test/unit/compiler/plan-paths.test.js`: remove the 5 now-satisfied `EXEMPT` entries (`test/unit/go-frontend-parity.js` under `02-frontend/08`, `02-frontend/09`, `08-release/03`; `test/unit/compiler/go-frontend-parity.test.js` under `02-frontend/08`, `02-frontend/09`).
    - Gotchas: `TemplCase.caseTokens === null` (`default:`) MUST stay `null` (not `[]`); `BasicLit` rune literal has enumerable `raw: undefined` in JS — MUST be omitted; `TemplAttr` has `kind: "expr" | "cond-bool"` without a Go AST `Node` discriminant, so check `v.kind === "expr" || v.kind === "cond-bool"` safely; `VarSpec._embeds` when absent or empty MUST NOT emit `"embeds"`.
    - Non-goals: child-process corpus harvesting and full corpus parity sweep land in Task 11.
  - Test: `test/unit/compiler/go-frontend-parity.test.js` — unit tests covering `toParityJSON` by parsing compact Go + `.templ` fixtures with JS `Parser`/`TemplParser` covering all 64 node kinds (collect distinct `node.kind` values recursively and assert `seen.size === 64` rather than hand-constructing 64 synthetic AST objects!), plus focused checks on: single-named-return cycle (`func f() (r int) { return 1 }`) serializing cleanly via `JSON.stringify` without `TypeError: Converting circular structure to JSON`, `_bodyless: false` vs `true` vs omitted, `_assignNode`, `_targetDirective`, `_namePos`, `rune`/`raw`, `TemplChildren.{expr, exprError}`, nested templ `Token[]`, `exprError?.message`/`forError?.message`, lone-surrogate `BasicLit` string (`"\xc3"` → `"\udcc3"`), throwing on unmapped `_foo` field; and `loadDivergences` accepting `"parser"` and `"dts"` while rejecting `"unknown"`. Run `node test/unit/run.js compiler/go-frontend-parity.test.js compiler/plan-paths.test.js`.
  - Done when: `node test/unit/run.js compiler/go-frontend-parity.test.js compiler/plan-paths.test.js` and `npm run check` pass
- [ ] Task 11 (`Frontier`): Isolated child-process corpus harvesting and full JS↔Go AST parity sweep
  - Files: `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js` (plus any bug fixes in `internal/parser/` or `internal/ast/` surfaced by parity diffs)
  - Spec:
    - In `test/unit/go-frontend-parity.js`:
      - Export `PARSER_HARVEST_SUITES`: exact 7 suite paths:
        - `test/unit/parser/constraint-elements.test.js`
        - `test/unit/parser/embed-directives.test.js`
        - `test/unit/parser/generics.test.js`
        - `test/unit/parser/positions.test.js`
        - `test/unit/parser/type-args.test.js`
        - `test/unit/compiler/lexer-parser.test.js`
        - `test/unit/compiler/templ.test.js`
      - Export `harvestParserInputs(suites = PARSER_HARVEST_SUITES)`: spawns an isolated child `node --input-type=module` process with `env` stripping `TEST_GREP`, `TEST_SELECT`, `TEST_COVERAGE_OUT`, `GOFRONT_OUTPUT_SNAPSHOT`, `GOFRONT_OUTPUT_SNAPSHOT_FILE`, `GOFRONT_COMPILER`, `GOFRONT_PARITY_STAGE`. Inside child:
        - Set `globalThis.__GOFRONT_TEST_RUNNER = true` (prevents `helpers.js`'s `beforeExit` hook from firing).
        - Save `const realWrite = process.stdout.write.bind(process.stdout)` and stub `process.stdout.write = () => true` (plus `console.log`/`console.warn`) before importing suites, because `helpers.js` writes test output via `process.stdout.write`, NOT `console.log`. Emit the final JSON payload via `realWrite(...)`.
        - Maintain `let templDepth = 0` and `const byTokens = new WeakMap()`.
        - Wrap `TemplLexer.prototype.tokenize`: record `{ source: this.src, filename: this.filename === "<templ>" ? "" : (this.filename ?? ""), isTempl: true, generated: false }` before invoking original inside `templDepth++; try { const toks = orig.call(this); byTokens.set(toks, rec); return toks; } finally { templDepth--; }`.
        - Wrap `Lexer.prototype.tokenize`: when `templDepth === 0`, record `{ source: this.src, filename: this.filename ?? "", isTempl: false, generated: false }` before invoking original and store `byTokens.set(toks, rec)`.
        - Wrap `Parser.prototype.parse`: if `this.generated`, set `const rec = byTokens.get(this.tokens); if (rec) rec.generated = true;` before calling original.
        - Loop **per suite**: `resetTestStats()` → set `currentSuite = suite` → `await import(suiteUrl)` → `await waitForPending()` (all exported from `test/unit/helpers.js`; never a single `summarize()` after importing all suites, otherwise async queuing in `helpers.js` collapses 5 of 7 `suiteCounts` to `0`!). Deduplicate by JSON key `[isTempl, generated, filename, source]` and return `{ inputs, suiteCounts }`.
      - Export `compareParseParity(input, divergences)`:
        - Replay JS: `isTempl ? new TemplParser(new TemplLexer(source, filename || undefined).tokenize(), filename || null, source).parse() : new Parser(new Lexer(source, filename || null).tokenize(), filename || null, source, { generated }).parse()`. On success normalize via `JSON.parse(JSON.stringify(toParityJSON(ast)))`; on error capture `err.message`.
        - Call Go: `callGoSync("parse", { source, filename, isTempl, generated })` from `test/unit/go-bridge.js` (treating only `err.kind === "CompileError"` as a comparable compile/parse error; any `InternalCompilerError`/`ProtocolError`/`MethodNotFound`/`UsageError` fails immediately).
        - Diff AST JSON (deep equality) or error message; consult `findDivergence(divergences, { testFile, testName, stage: "parser" })` and `markDivergenceUsed` on allowlisted matches; return structured diff on mismatch.
    - In `test/unit/compiler/go-frontend-parity.test.js`:
      - Run `harvestParserInputs()` and assert EVERY suite in `PARSER_HARVEST_SUITES` has `suiteCounts[suite] > 0` AND at least one harvested input has `generated === true`.
      - Walk and compare all 68 `stdlib/**/*.go`, all 40 `example/**/*.go`, `example/hybrid/src/controls.templ`, `example/templ/src/render.templ`, AND all harvested inputs (657 deduped inputs including lex errors, parse errors, templ unclosed-tag errors, and lone-surrogate strings).
      - Assert zero unallowlisted diffs and zero unused `"parser"` entries in `test/unit/go-divergences.json`.
    - Gotchas: replaying `filename: ""` MUST pass `filename || undefined` to `TemplLexer` (NOT `""`, because `new TemplLexer(src, "")` produces `":L:C"` instead of `"<templ>:L:C"`!) and `filename || null` to `Parser`/`TemplParser`; strip all test-filter env vars in the harvester child process so running `TEST_GREP=... node test/unit/run.js compiler/go-frontend-parity.test.js` still harvests every suite cleanly.
    - Non-goals: `.d.ts` parity (`parseDts` RPC) lands in `02-frontend/09`.
  - Test: `node test/unit/run.js compiler/go-frontend-parity.test.js` (zero unallowlisted diffs across all 7 suites + 68 `stdlib/**/*.go` + 40 `example/**/*.go` + 2 `example/**/*.templ`)
  - Done when: zero unallowlisted AST/parse-error diffs, `go test -race -count=5 ./internal/parser/... ./internal/daemon/...`, `go vet . ./cmd/... ./internal/...`, `node scripts/check-go-layers.js`, and `npm run check` pass
