// GoFront native test runner and harness generator.
// Handles test function discovery, test harness emission, and subprocess execution.

import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
	checkWasmRuntime,
	compilePackageTests,
	compilePackageTestsWasm,
	gwFilesIn,
} from "../compiler.js";
import { colorEnabled, createColors, formatDiagnostic } from "./colors.js";

// One parameter rule for Go's testing package: the single parameter is a
// `*testing.X` — or, under a dot-import, `*X` or a bare `X` — where X is the
// kind of test function being discovered (T, B or M). Shared by the three
// discovery predicates below.
function hasTestingParam(decl, letter) {
	if (decl.params?.length !== 1) return false;
	const pType = decl.params[0].type;
	if (
		pType?.kind === "PointerType" &&
		(pType.base?.name === `testing.${letter}` || pType.base?.name === letter)
	)
		return true;
	if (
		pType?.kind === "TypeName" &&
		(pType.name === `testing.${letter}` || pType.name === letter)
	)
		return true;
	return false;
}

export function isTestFunc(decl) {
	if (decl.kind !== "FuncDecl") return false;
	if (!decl.name.startsWith("Test")) return false;
	if (decl.name === "TestMain") return false;
	return hasTestingParam(decl, "T");
}

export function isBenchmarkFunc(decl) {
	if (decl.kind !== "FuncDecl") return false;
	if (!decl.name.startsWith("Benchmark")) return false;
	return hasTestingParam(decl, "B");
}

export function isTestMainFunc(decl) {
	if (decl.kind !== "FuncDecl") return false;
	if (decl.name !== "TestMain") return false;
	return hasTestingParam(decl, "M");
}

// Only programs from *_test.go files are scanned, matching Go. Programs
// without a `_filename` (constructed by hand) are treated as test files.
export function discoverTests(programs) {
	const testNames = [];
	for (const p of programs) {
		if (p._filename && !p._filename.endsWith("_test.go")) continue;
		for (const d of p.decls) {
			if (isTestFunc(d) && !testNames.includes(d.name)) {
				testNames.push(d.name);
			}
		}
	}
	return testNames;
}

// The `async func Test…` names (js packages only).
function discoverAsyncTests(programs) {
	const names = [];
	for (const p of programs) {
		if (p._filename && !p._filename.endsWith("_test.go")) continue;
		for (const d of p.decls) {
			if (isTestFunc(d) && (d.async || d.isAsync) && !names.includes(d.name))
				names.push(d.name);
		}
	}
	return names;
}

function discoverBenchmarks(programs) {
	const benchNames = [];
	for (const p of programs) {
		if (p._filename && !p._filename.endsWith("_test.go")) continue;
		for (const d of p.decls) {
			if (isBenchmarkFunc(d) && !benchNames.includes(d.name)) {
				benchNames.push(d.name);
			}
		}
	}
	return benchNames;
}

function discoverTestMain(programs) {
	for (const p of programs) {
		if (p._filename && !p._filename.endsWith("_test.go")) continue;
		for (const d of p.decls) {
			if (isTestMainFunc(d)) return d.name;
		}
	}
	return null;
}

// ── Example discovery ─────────────────────────────────────────────────────
//
// Go runs an Example function when its body's last comment group is an
// `// Output:` or `// Unordered output:` comment: the captured stdout is
// compared with the comment's text. An example without one is compiled
// but not run. The lexer drops comments, so the runner reads the source
// text again to find them.

// An Example function: named Example, ExampleF, ExampleT_M or
// Example_suffix — the first character after "Example" is not a
// lower-case letter, as Go's isTest does — with no parameters and no
// results. Methods are never examples. An async example cannot be run:
// the runner calls it without awaiting, and Go has no async functions to
// match, so they are skipped.
export function isExampleFunc(decl) {
	if (decl.kind !== "FuncDecl") return false;
	if (!decl.name.startsWith("Example")) return false;
	if (decl.async || decl.isAsync) return false;
	if (decl.params?.length) return false;
	if (decl.returnType) return false;
	if (decl.typeParams?.length) return false;
	if (decl.name === "Example") return true;
	const first = String.fromCodePoint(decl.name.codePointAt(7));
	return !/\p{Lower}/u.test(first);
}

// The offset of the start of 1-based line `line` in `source`.
function lineOffset(source, line) {
	let offset = 0;
	for (let i = 1; i < line; i++) {
		const nl = source.indexOf("\n", offset);
		if (nl === -1) return source.length;
		offset = nl + 1;
	}
	return offset;
}

// The 1-based line number of the character at `offset`.
function lineNumberOf(source, offset) {
	let line = 1;
	for (let i = 0; i < offset; i++) if (source[i] === "\n") line++;
	return line;
}

// True when the character at `i` starts a // or /* */ comment.
function startsComment(source, i) {
	return source[i] === "/" && (source[i + 1] === "/" || source[i + 1] === "*");
}

// True when the character is white space between tokens.
function isSpace(ch) {
	return ch === " " || ch === "\t" || ch === "\r";
}

// True when the character opens a string literal.
function isQuote(ch) {
	return ch === "`" || ch === '"' || ch === "'";
}

// The end of the comment starting at `i`, and how many newlines it
// crosses: a // comment runs to the line end (or `limit`), a /* */ runs
// to its terminator (or `limit` when unterminated).
function scanComment(source, i, limit) {
	if (source[i + 1] === "/") {
		let j = i;
		while (j < limit && source[j] !== "\n") j++;
		return { end: j, newlines: 0 };
	}
	let j = i + 2;
	let newlines = 0;
	while (j < limit && !(source[j] === "*" && source[j + 1] === "/")) {
		if (source[j] === "\n") newlines++;
		j++;
	}
	return j >= limit ? { end: limit, newlines } : { end: j + 2, newlines };
}

// The end of the string literal starting at `i` (the quote char itself,
// escapes in "..." and '...', nothing in `...`), and how many newlines
// it crosses.
function scanString(source, i, limit) {
	const q = source[i];
	let j = i + 1;
	let newlines = 0;
	while (j < limit && source[j] !== q) {
		if (q !== "`" && source[j] === "\\") j++;
		if (j < limit && source[j] === "\n") newlines++;
		j++;
	}
	return { end: Math.min(j + 1, limit), newlines };
}

// The offsets of a function's body braces: the `{` that opens the body
// and the `}` that closes it, found by scanning from `startOffset` and
// skipping comments and string literals. Returns null when no body is
// found.
function scanFuncBody(source, startOffset) {
	let i = startOffset;
	let depth = 0;
	let open = -1;
	const n = source.length;
	while (i < n) {
		const ch = source[i];
		if (startsComment(source, i)) {
			i = scanComment(source, i, n).end;
		} else if (isQuote(ch)) {
			i = scanString(source, i, n).end;
		} else if (ch === "{") {
			if (depth === 0) open = i;
			depth++;
			i++;
		} else if (ch === "}") {
			depth--;
			if (depth === 0) return { open, close: i };
			i++;
		} else {
			i++;
		}
	}
	return null;
}

// Marks the last span as having code after it on its line, when the code
// token at `line` follows a span that ends on that line.
function markCodeAfterEnd(spans, line) {
	const last = spans.at(-1);
	if (last && last.endLine === line) last.codeAfterEnd = true;
}

// The comment spans of a function body, in source order. Each span keeps
// its line range and two flags go/parser's grouping needs: `trailing`
// (a code token precedes it on its line) and `codeAfterEnd` (code
// follows it on its line, possible for a block comment).
function bodyCommentSpans(source, open, close, startLine) {
	const spans = [];
	let i = open + 1;
	let line = startLine;
	let codeOnLine = false;
	while (i < close) {
		const ch = source[i];
		if (ch === "\n") {
			line++;
			codeOnLine = false;
			i++;
		} else if (isSpace(ch)) {
			i++;
		} else if (startsComment(source, i)) {
			const start = line;
			const { end, newlines } = scanComment(source, i, close);
			spans.push({
				start: i,
				end,
				startLine: start,
				endLine: start + newlines,
				trailing: codeOnLine,
				codeAfterEnd: false,
			});
			line += newlines;
			i = end;
		} else {
			codeOnLine = true;
			markCodeAfterEnd(spans, line);
			// String literals are code tokens; skip them.
			if (isQuote(ch)) {
				const { end, newlines } = scanString(source, i, close);
				line += newlines;
				i = end;
			} else {
				i++;
			}
		}
	}
	return spans;
}

// The last comment group of the body, following go/parser: comments on
// adjacent lines form one group; a blank line, a code token between two
// comments, or a trailing comment after code ends the group.
function lastCommentGroup(spans) {
	if (spans.length === 0) return null;
	const groups = [[spans[0]]];
	for (let k = 1; k < spans.length; k++) {
		const s = spans[k];
		const group = groups.at(-1);
		const prev = group.at(-1);
		const later = s.startLine > prev.endLine;
		const joins =
			!prev.codeAfterEnd &&
			s.startLine <= prev.endLine + 1 &&
			!(later && (prev.trailing || s.trailing));
		if (joins) group.push(s);
		else groups.push([s]);
	}
	return groups.at(-1);
}

// go/ast isASCIIAlphanumeric.
function isAlphaNum(b) {
	return (b >= "a" && b <= "z") || (b >= "0" && b <= "9");
}

// go/ast isDirective: "//line ", "//extern ", "//export ", or
// "//[a-z0-9]+:[a-z0-9]" (the // removed). Directive lines are ignored
// by CommentGroup.Text().
function isDirective(c) {
	if (
		c.startsWith("line ") ||
		c.startsWith("extern ") ||
		c.startsWith("export ")
	)
		return true;
	const colon = c.indexOf(":");
	if (colon <= 0 || colon + 1 >= c.length) return false;
	for (let i = 0; i <= colon + 1; i++) {
		if (i === colon) continue;
		if (!isAlphaNum(c[i])) return false;
	}
	return true;
}

// The lines of one comment after its marker is stripped, as
// CommentGroup.Text() does: // comments drop one leading space and
// directive lines, and every line loses trailing white space.
function commentLines(source, span) {
	let c = source.slice(span.start, span.end);
	if (!c.startsWith("//")) return c.slice(2, -2).split("\n");
	c = c.slice(2);
	if (c.length === 0) return [""];
	if (c[0] === " ") c = c.slice(1);
	else if (isDirective(c)) return [];
	return c.split("\n");
}

// go/ast CommentGroup.Text(): comment markers stripped, one leading
// space after // removed, directives skipped, trailing white space
// stripped per line, leading blank lines removed and runs of interior
// blank lines collapsed to one.
function commentGroupText(source, group) {
	const lines = [];
	for (const span of group)
		for (const l of commentLines(source, span))
			lines.push(l.replace(/[ \t\r]+$/, ""));
	const out = [];
	for (const line of lines) {
		if (line !== "" || (out.length > 0 && out.at(-1) !== "")) out.push(line);
	}
	if (out.length > 0 && out.at(-1) !== "") out.push("");
	return out.join("\n");
}

// Go's exampleOutput rule: the group's text matched against
// ^[[:space:]]*(unordered )?output: (case-insensitive); the text after
// the match, minus leading spaces and one leading newline, is the
// expected output. Returns { output, unordered }, or null when the last
// comment group is not an output comment.
const OUTPUT_COMMENT_RE = /^[\s]*(unordered )?output:/i;

function exampleOutputFromSource(source, decl) {
	if (typeof source !== "string" || !decl._line) return null;
	const body = scanFuncBody(source, lineOffset(source, decl._line));
	if (!body) return null;
	const spans = bodyCommentSpans(
		source,
		body.open,
		body.close,
		lineNumberOf(source, body.open),
	);
	const group = lastCommentGroup(spans);
	if (!group) return null;
	const text = commentGroupText(source, group);
	const m = OUTPUT_COMMENT_RE.exec(text);
	if (!m) return null;
	let rest = text.slice(m[0].length).replace(/^ +/, "");
	if (rest.startsWith("\n")) rest = rest.slice(1);
	return { output: rest, unordered: m[1] !== undefined };
}

// The package's runnable Example functions: those whose body's last
// comment group is an output comment. An example without one is
// compiled but not run, as in Go, so it is not in the table.
export function discoverExamples(programs) {
	const found = [];
	for (const p of programs) {
		if (p._filename && !p._filename.endsWith("_test.go")) continue;
		for (const d of p.decls) {
			if (!isExampleFunc(d) || found.some((e) => e.name === d.name)) continue;
			const out = exampleOutputFromSource(p._source, d);
			if (out)
				found.push({
					name: d.name,
					output: out.output,
					unordered: out.unordered,
				});
		}
	}
	return found;
}

// The Go source of the driver the runner compiles with a package's tests (see
// `testDriver` in compileFiles; it is never written to disk). `target` is the
// package's target: a `js` package is driven asynchronously so that async
// tests and subtests can be awaited; a TestMain gets the M and runs it
// itself.
const NAMED_DECL_KINDS = new Set([
	"FuncDecl",
	"TypeDecl",
	"TemplDecl",
	"CssDecl",
]);

function freeFmtAlias(programs) {
	const taken = new Set();
	for (const p of programs) {
		for (const d of p.decls ?? []) {
			if (NAMED_DECL_KINDS.has(d.kind)) taken.add(d.name);
			else if (d.kind === "VarDecl" || d.kind === "ConstDecl")
				for (const spec of d.decls ?? [])
					for (const n of spec.names ?? []) taken.add(n);
		}
	}
	let name = "_gf_fmt";
	for (let i = 2; taken.has(name); i++) name = `_gf_fmt${i}`;
	return name;
}

export function generateTestDriver(
	pkgName,
	target,
	{
		testNames,
		benchNames,
		testMain,
		asyncTests = [],
		examples = [],
		fmtAlias = "_gf_fmt",
	},
) {
	if (testMain && asyncTests.length > 0) {
		throw new Error(
			`async test functions cannot be combined with TestMain (${asyncTests.join(", ")}): remove TestMain or make the tests synchronous`,
		);
	}
	const entries = (names, _type) =>
		names.map((n) => `\t\t{Name: ${JSON.stringify(n)}, F: ${n}},`).join("\n");
	const table = (type, names) =>
		names.length === 0
			? `[]testing.${type}{}`
			: `[]testing.${type}{\n${entries(names)}\n\t}`;
	const exampleTable =
		examples.length === 0
			? `[]testing.GofrontExample{}`
			: `[]testing.GofrontExample{\n${examples
					.map(
						(e) =>
							`\t\t{Name: ${JSON.stringify(e.name)}, F: ${e.name}, Output: ${JSON.stringify(e.output)}, Unordered: ${e.unordered}},`,
					)
					.join("\n")}\n\t}`;
	const make = `\tm := testing.GofrontMain(${JSON.stringify(pkgName)}, run, bench, verbose, ${table("GofrontTest", testNames)}, ${table("GofrontBenchmark", benchNames)}, ${exampleTable})`;
	let body;
	let head = "func";
	if (testMain) {
		body = `\tTestMain(m)\n\treturn m.ExitCode()`;
	} else if (target === "js") {
		head = "async func";
		body = "\treturn await m.RunAsync()";
	} else {
		body = "\treturn m.Run()";
	}
	return `package ${pkgName}

import (
	${fmtAlias} "fmt"
	"testing"
)

// testing formats its own timings and benchmark results through fmt at run
// time, out of any package's view: the float and complex formatters are
// registered when the module loads, before any test runs.
var _ = ${fmtAlias}.RegisterFloat()
var _ = ${fmtAlias}.RegisterComplex()

${head} GofrontRunTests(run, bench string, verbose bool) int {
${make}
${body}
}
`;
}

// The Go source of the driver when a directory has both `<pkg>` and external
// `<pkg>_test` packages: the driver is its own package importing both via
// compiler-provided synthetic paths.
function generateXTestDriver(
	pkgName,
	target,
	{
		intTests,
		extTests,
		intBench,
		extBench,
		intExamples,
		extExamples,
		intMain,
		extMain,
		asyncTests = [],
	},
) {
	const testMain = intMain ?? extMain;
	if (testMain && asyncTests.length > 0) {
		throw new Error(
			`async test functions cannot be combined with TestMain (${asyncTests.join(", ")}): remove TestMain or make the tests synchronous`,
		);
	}
	const useInt =
		intTests.length > 0 ||
		intBench.length > 0 ||
		intExamples.length > 0 ||
		Boolean(intMain);
	const useExt =
		extTests.length > 0 ||
		extBench.length > 0 ||
		extExamples.length > 0 ||
		Boolean(extMain);
	const imports = [
		`\t_gf_fmt "fmt"`,
		`\t"testing"`,
		`\t${useInt ? "_gf_int" : "_"} "./__gofront_xtest_int__"`,
		`\t${useExt ? "_gf_ext" : "_"} "./__gofront_xtest_ext__"`,
	];
	const fnEntries = (intList, extList) => [
		...intList.map((n) => `\t\t{Name: ${JSON.stringify(n)}, F: _gf_int.${n}},`),
		...extList.map((n) => `\t\t{Name: ${JSON.stringify(n)}, F: _gf_ext.${n}},`),
	];
	const table = (type, items) =>
		items.length === 0
			? `[]testing.${type}{}`
			: `[]testing.${type}{\n${items.join("\n")}\n\t}`;
	const exItems = [
		...intExamples.map(
			(e) =>
				`\t\t{Name: ${JSON.stringify(e.name)}, F: _gf_int.${e.name}, Output: ${JSON.stringify(e.output)}, Unordered: ${e.unordered}},`,
		),
		...extExamples.map(
			(e) =>
				`\t\t{Name: ${JSON.stringify(e.name)}, F: _gf_ext.${e.name}, Output: ${JSON.stringify(e.output)}, Unordered: ${e.unordered}},`,
		),
	];
	const make = `\tm := testing.GofrontMain(${JSON.stringify(pkgName)}, run, bench, verbose, ${table("GofrontTest", fnEntries(intTests, extTests))}, ${table("GofrontBenchmark", fnEntries(intBench, extBench))}, ${table("GofrontExample", exItems)})`;
	let body;
	let head = "func";
	if (intMain) {
		body = `\t_gf_int.TestMain(m)\n\treturn m.ExitCode()`;
	} else if (extMain) {
		body = `\t_gf_ext.TestMain(m)\n\treturn m.ExitCode()`;
	} else if (target === "js") {
		head = "async func";
		body = "\treturn await m.RunAsync()";
	} else {
		body = "\treturn m.Run()";
	}
	return `package gofront_testmain

import (
${imports.join("\n")}
)

// testing formats its own timings and benchmark results through fmt at run
// time, out of any package's view: the float and complex formatters are
// registered when the module loads, before any test runs.
var _ = _gf_fmt.RegisterFloat()
var _ = _gf_fmt.RegisterComplex()

${head} GofrontRunTests(run, bench string, verbose bool) int {
${make}
${body}
}
`;
}

// The module the test child process runs: the compiled package (with its
// driver), then one call to GofrontRunTests. Everything else (running,
// filtering, reporting) happens inside the package.
export function generateTestHarness(bundleJs, options = {}) {
	const verbose = Boolean(options.verbose);
	const dom = Boolean(options.dom);
	const color = Boolean(options.color);
	const pkgName = options.pkgName ?? "main";
	// The harness runs from stdin with cwd = project dir, so a bare "jsdom"
	// import only works if the project has it locally. Use the resolved path.
	const jsdomSpec = options.jsdomPath
		? pathToFileURL(options.jsdomPath).href
		: "jsdom";
	const run = options.run ?? "";
	const bench = options.bench
		? options.bench === true
			? "."
			: options.bench
		: "";

	return `
${
	dom
		? `import { JSDOM } from ${JSON.stringify(jsdomSpec)};
const __dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
});
globalThis.window = __dom.window;
globalThis.document = __dom.window.document;
try {
  Object.defineProperty(globalThis, "navigator", {
    value: __dom.window.navigator,
    configurable: true,
    writable: true,
  });
} catch {
  try { globalThis.navigator = __dom.window.navigator; } catch {}
}
globalThis.location = __dom.window.location;
globalThis.history = __dom.window.history;
globalThis.HTMLElement = __dom.window.HTMLElement;
globalThis.Element = __dom.window.Element;
globalThis.Node = __dom.window.Node;
globalThis.customElements = __dom.window.customElements;
`
		: `globalThis.window = globalThis.window ?? null;
globalThis.document = globalThis.document ?? null;
`
}
// The package line and colours the testing package prints come from here.
process.env.GOFRONT_TEST_LABEL = ${JSON.stringify(pkgName)};
process.env.GOFRONT_TEST_COLOR = ${color ? '"1"' : '"0"'};
${
	options.wasmBytes
		? `globalThis.__GOFRONT_WASM_BYTES = Uint8Array.from(atob(${JSON.stringify(Buffer.from(options.wasmBytes).toString("base64"))}), (c) => c.charCodeAt(0));
`
		: ""
}
// ── Compiled Package Bundle ──
${bundleJs}
// ─────────────────────────────

let __exitCode = 1;
try {
  __exitCode = Number(await GofrontRunTests(${JSON.stringify(run)}, ${JSON.stringify(bench)}, ${verbose}));
} catch (e) {
  console.error("panic: " + (e?.message ?? String(e)));
}
process.exit(__exitCode);
`;
}

// Project-local jsdom wins; fall back to the one next to GoFront (global/npx installs).
export function resolveJsdomPath(projectDir) {
	for (const from of [join(projectDir, "dummy.js"), import.meta.url]) {
		try {
			return createRequire(from).resolve("jsdom");
		} catch {}
	}
	return null;
}

function validateTestOptions(options, resolvedDir) {
	if (options.run) {
		try {
			new RegExp(options.run);
		} catch (e) {
			throw new Error(`gofront: invalid regex for -run: ${e.message}`);
		}
	}

	let jsdomPath = null;
	if (options.dom) {
		jsdomPath = resolveJsdomPath(resolvedDir);
		if (!jsdomPath) {
			throw new Error(
				"gofront: --dom requires 'jsdom' to be installed. Run 'npm install --save-dev jsdom' to enable DOM testing.",
			);
		}
	}
	return { jsdomPath };
}

function reportEmptyTests(label, reason, options) {
	const out = `?   \t${label}\t[${reason}]\n`;
	if (options.captureOutput) {
		return { exitCode: 0, stdout: out, stderr: "", noTests: true };
	}
	const dest = options.stdout ?? process.stdout;
	dest.write(colorsFor(options, dest).dim(out));
	return { exitCode: 0, noTests: true };
}

// Color is decided here because the harness child writes to a pipe, not a TTY.
function colorsFor(options, stream) {
	const enabled =
		options.color ?? (!options.captureOutput && colorEnabled(stream));
	return createColors(enabled);
}

function spawnTestRunner(resolvedDir, harnessJs, testCount, options) {
	return new Promise((resolvePromise, rejectPromise) => {
		const child = spawn(process.execPath, ["--input-type=module", "-"], {
			cwd: resolvedDir,
			env: process.env,
			stdio: ["pipe", "pipe", "pipe"],
		});

		let stdout = "";
		let stderr = "";

		child.stdout.on("data", (chunk) => {
			const str = chunk.toString();
			if (options.captureOutput) {
				stdout += str;
			} else {
				(options.stdout ?? process.stdout).write(str);
			}
		});

		child.stderr.on("data", (chunk) => {
			const str = chunk.toString();
			if (options.captureOutput) {
				stderr += str;
			} else {
				(options.stderr ?? process.stderr).write(str);
			}
		});

		child.on("error", (err) => {
			rejectPromise(err);
		});

		child.on("close", (exitCode) => {
			resolvePromise({
				exitCode: exitCode ?? 0,
				stdout,
				stderr,
				testCount,
			});
		});

		child.stdin.on("error", () => {});
		child.stdin.end(harnessJs);
	});
}

function reportBuildFailure(err, resolvedDir, options) {
	const msg = err?.message ?? String(err);
	if (options.captureOutput) {
		const out = `FAIL\t${basename(resolvedDir)} [build failed]\n${msg}\n`;
		return { exitCode: 1, stdout: "", stderr: out };
	}
	const dest = options.stderr ?? process.stderr;
	const c = colorsFor(options, dest);
	dest.write(
		`${c.bold(c.red("FAIL"))}\t${basename(resolvedDir)} ${c.red("[build failed]")}\n${formatDiagnostic(msg, c)}\n`,
	);
	return { exitCode: 1 };
}

// `both` packages run twice (JS and wasm) so the two backends are kept in
// agreement; output of both runs is concatenated.
async function runDualTarget(
	compiled,
	resolvedDir,
	runHarness,
	compileOptions,
	options,
) {
	let wasmCompiled;
	try {
		wasmCompiled = compilePackageTestsWasm(resolvedDir, compileOptions);
	} catch (err) {
		return reportBuildFailure(err, resolvedDir, options);
	}
	const label = compiled.pkgName;
	const jsRun = await runHarness(compiled.js, `${label} [js]`, null);
	const wasmRun = await runHarness(
		wasmCompiled.js,
		`${label} [wasm]`,
		wasmCompiled.wasm,
	);
	return {
		exitCode: jsRun.exitCode !== 0 ? jsRun.exitCode : wasmRun.exitCode,
		stdout: jsRun.stdout + wasmRun.stdout,
		stderr: jsRun.stderr + wasmRun.stderr,
		testCount: jsRun.testCount + wasmRun.testCount,
	};
}

function discoverAll(programs) {
	return {
		tests: discoverTests(programs),
		benches: discoverBenchmarks(programs),
		examples: discoverExamples(programs),
		testMain: discoverTestMain(programs),
		asyncTests: discoverAsyncTests(programs),
	};
}

function buildTestDriver(programs, target, extra, state) {
	if (extra) {
		const intD = discoverAll(extra.internal);
		const extD = discoverAll(extra.external);
		if (intD.testMain && extD.testMain) {
			throw new Error(
				"TestMain declared in both package and external _test package",
			);
		}
		state.testNames = [...intD.tests, ...extD.tests];
		state.benchNames = [...intD.benches, ...extD.benches];
		state.examples = [...intD.examples, ...extD.examples];
		state.testMain = intD.testMain ?? extD.testMain;
		if (
			state.testNames.length === 0 &&
			state.benchNames.length === 0 &&
			state.examples.length === 0 &&
			!state.testMain
		)
			return null;
		return generateXTestDriver(extra.pkgName, target, {
			intTests: intD.tests,
			extTests: extD.tests,
			intBench: intD.benches,
			extBench: extD.benches,
			intExamples: intD.examples,
			extExamples: extD.examples,
			intMain: intD.testMain,
			extMain: extD.testMain,
			asyncTests: [...intD.asyncTests, ...extD.asyncTests],
		});
	}
	const d = discoverAll(programs);
	state.testNames = d.tests;
	state.benchNames = d.benches;
	state.examples = d.examples;
	state.testMain = d.testMain;
	if (
		d.tests.length === 0 &&
		d.benches.length === 0 &&
		d.examples.length === 0 &&
		!d.testMain
	)
		return null;
	return generateTestDriver(programs[0].pkg.name, target, {
		testNames: d.tests,
		benchNames: d.benches,
		testMain: d.testMain,
		asyncTests: d.asyncTests,
		examples: d.examples,
		fmtAlias: freeFmtAlias(programs),
	});
}

export async function runTests(targetDir, options = {}) {
	let resolvedDir = resolve(targetDir);
	try {
		if (statSync(resolvedDir).isFile()) {
			resolvedDir = dirname(resolvedDir);
		}
	} catch {}
	const { jsdomPath } = validateTestOptions(options, resolvedDir);

	const allFiles = gwFilesIn(resolvedDir, { includeTests: true });
	if (allFiles.length === 0) {
		throw new Error(`No .go files found in ${targetDir}`);
	}

	const testFiles = allFiles.filter((f) => f.endsWith("_test.go"));
	if (testFiles.length === 0) {
		return reportEmptyTests(basename(resolvedDir), "no test files", options);
	}

	// The driver is generated while the package compiles, once its files are
	// parsed and its target is known.
	const state = {
		testNames: [],
		benchNames: [],
		examples: [],
		testMain: null,
	};
	const compileOptions = {
		...options,
		testDriver: (programs, target, extra) =>
			buildTestDriver(programs, target, extra, state),
	};
	let compiled;
	try {
		compiled = compilePackageTests(resolvedDir, compileOptions);
	} catch (err) {
		return reportBuildFailure(err, resolvedDir, options);
	}

	const { pkgName, js } = compiled;
	const { testNames, benchNames, examples, testMain } = state;
	if (
		testNames.length === 0 &&
		benchNames.length === 0 &&
		examples.length === 0 &&
		!testMain
	) {
		return reportEmptyTests(pkgName, "no tests to run", options);
	}

	const runHarness = (bundleJs, label, wasmBytes) =>
		spawnTestRunner(
			resolvedDir,
			generateTestHarness(bundleJs, {
				...options,
				pkgName: label,
				jsdomPath,
				wasmBytes,
				color: colorsFor(options, options.stdout ?? process.stdout).enabled,
			}),
			testNames.length + benchNames.length + examples.length,
			options,
		);

	// `wasm` packages run inside the linked app.wasm; `js` packages that import
	// wasm packages need the linked module too (hybrid packages).
	if (compiled.target === "both" || compiled.wasm) {
		try {
			checkWasmRuntime();
		} catch (err) {
			return reportBuildFailure(err, resolvedDir, options);
		}
	}
	if (compiled.target === "both") {
		return runDualTarget(
			compiled,
			resolvedDir,
			runHarness,
			compileOptions,
			options,
		);
	}
	return runHarness(js, pkgName, compiled.wasm ?? null);
}
