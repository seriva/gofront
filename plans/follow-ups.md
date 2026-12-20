# Follow-ups

Bugs noticed outside the task at hand, each with a repro so it can be re-checked later. Written by `/bs-loop` reviewers and by any agent session. Open items only: `/bs-plan follow-ups` re-probes them and moves each into a plan (as a fix task or a deferred row), deleting it here.

A defect with the same root as the task being fixed is part of that task and never lands here (`/bs-loop` **Follow-ups**).

<!-- Entry format (one line each):
- **<Area>:** <defect in one sentence>. Repro: `<snippet or command>` → got `<actual>`, want `<expected>`. (<PR #N or branch>)
-->
- **Templ lexer:** a lex error inside a Go fragment of a `.templ` file reports its position relative to the fragment, not the file. Repro: `new TemplLexer('package p\n\ntempl A() {\n  <p>{ "abc }</p>\n}\n', "p.templ").tokenize()` → got `Lex error at p.templ:1:11: Unterminated string literal` (context line `"abc }</p>`), want `p.templ:4:8` with line 4 as context. (main, tokens-ast-types-and-lexer plan review)
- **Lexer:** an astral-plane rune literal advances the column by 1 instead of its 2 UTF-16 units, so every later token on the line is one column short. Repro: `new Lexer("x := '😀'", "p.go").tokenize()` → got `;` at 1:9, want 1:10 (control: `s := "😀" + z` puts `+` at 1:11 as expected). (main, tokens-ast-types-and-lexer plan review)
