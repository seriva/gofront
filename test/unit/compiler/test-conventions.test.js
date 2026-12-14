// GoFront test suite — conventions enforced on the test tree itself

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { assertEqual, section, test } from "../helpers.js";

const UNIT_DIR = fileURLToPath(new URL("..", import.meta.url));

function testFiles(dir) {
	const out = [];
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		if (e.name === "fixtures" || e.name === "node_modules") continue;
		const p = join(dir, e.name);
		if (e.isDirectory()) out.push(...testFiles(p));
		else if (e.name.endsWith(".test.js")) out.push(p);
	}
	return out;
}

// A negative test must check the message, not just that some error exists.
const WEAK_NEGATIVE = /assert\(\s*[A-Za-z_.]*errors\.length\s*(>|!==)\s*0/;

// Scan `source` for calls to `fnName(` (declarations ignored) and return the
// 1-based line of each call that passes fewer than two arguments.
function findBareAssertionCall(source, fnName) {
	const code = maskNonCode(source);
	const out = [];
	const re = new RegExp(`(?<![\\w.$])${fnName}\\(`, "g");
	let m = re.exec(code);
	while (m !== null) {
		const isDecl =
			code.slice(Math.max(0, m.index - 9), m.index) === "function ";
		if (!isDecl && countArgs(code, m.index + m[0].length) < 2)
			out.push(code.slice(0, m.index).split("\n").length);
		m = re.exec(code);
	}
	return out;
}

export function findBareAssertThrows(source) {
	return findBareAssertionCall(source, "assertThrows");
}

export function findBareAssertRejects(source) {
	return findBareAssertionCall(source, "assertRejects");
}

// 1-based lines where `summarize(` is called outside an `argv[1]` or
// `__GOFRONT_TEST_RUNNER` guard (unguarded calls double-print in workers).
export function findUnguardedSummarize(source) {
	const code = maskNonCode(source);
	const lines = code.split("\n");
	const out = [];
	const re = /(?<![\w.$])summarize\(/g;
	for (let m = re.exec(code); m !== null; m = re.exec(code)) {
		const isDecl =
			code.slice(Math.max(0, m.index - 9), m.index) === "function ";
		if (isDecl) continue;
		const lineNum = code.slice(0, m.index).split("\n").length;
		let guarded = false;
		for (let i = lineNum - 1; i >= Math.max(0, lineNum - 5); i--) {
			const line = lines[i];
			if (i < lineNum - 1 && (line.includes("}") || line.includes(";"))) break;
			if (line.includes("argv[1]") || line.includes("__GOFRONT_TEST_RUNNER")) {
				guarded = true;
				break;
			}
		}
		if (!guarded) out.push(lineNum);
	}
	return out;
}

const ASYNC_TEST_HELPERS = new Set([
	"assertOutput",
	"assertAllTargetsOutput",
	"assertProgramOutput",
	"assertFourWay",
	"assertJsProgramOutput",
	"assertJsTargetsOutput",
	"assertWasmProgramOutput",
	"compileHybridProject",
	"compileHybridProgram",
	"runProgram",
	"assertRejects",
]);

// 1-based lines calling an async test helper without awaiting, returning, or
// binding its returned Promise (floating promises pass runTest unconditionally).
export function findUnawaitedAsyncHelpers(source) {
	const code = maskNonCode(source);
	const out = [];
	const re = new RegExp(
		`(?<![\\w.$])(${[...ASYNC_TEST_HELPERS].join("|")})\\(`,
		"g",
	);
	for (let m = re.exec(code); m !== null; m = re.exec(code)) {
		if (code.slice(Math.max(0, m.index - 9), m.index) === "function ") {
			continue;
		}
		const before = code.slice(Math.max(0, m.index - 25), m.index).trimEnd();
		if (/(?:\bawait|\breturn|=>|[=(,:?[])$/.test(before)) continue;
		out.push(code.slice(0, m.index).split("\n").length);
	}
	return out;
}

// `src` with the text of every comment, string, template and regex literal
// blanked to spaces (newlines and delimiters kept, template `${…}` code kept),
// so a scan of the result sees only code at the original offsets.
export function maskNonCode(src) {
	const out = src.split("");
	const st = { depth: 0, holes: [], prev: "", gap: false };
	let i = 0;
	while (i < src.length) {
		const end = literalEnd(src, i, st);
		if (end !== i) {
			blank(src, out, i, end, st);
			i = end;
			continue;
		}
		trackCode(src[i], st);
		i++;
	}
	return out.join("");
}

// Blank src[from..to) in `out` to spaces, keeping newlines.  A string,
// template part or regex keeps its first and last character (and the `$` of
// a closing `${`) and then counts as an operand for the regex check.
function blank(src, out, from, to, st) {
	for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
	const isComment = src[from] === "/" && "/*".includes(src[from + 1]);
	if (isComment) return;
	out[from] = src[from];
	out[to - 1] = src[to - 1];
	if (src.endsWith("${", to)) out[to - 2] = "$";
	st.prev = src.endsWith("${", to) ? "{" : ")";
	st.gap = false;
}

// Track the last code token (a whole name, or one punctuation character),
// which decides whether a following `/` starts a regex, and the brace depth.
function trackCode(c, st) {
	if (c === "{") st.depth++;
	if (c === "}") st.depth--;
	if (/\s/.test(c)) {
		st.gap = true;
		return;
	}
	const word = /[\w$]/.test(c);
	st.prev = word && !st.gap && /[\w$]$/.test(st.prev) ? st.prev + c : c;
	st.gap = false;
}

// End of the comment, string, template part or regex literal starting at
// src[i], or i when code starts there.
function literalEnd(src, i, st) {
	const c = src[i];
	if (c === "}" && st.holes.at(-1) === st.depth) {
		st.holes.pop();
		st.depth--;
		return templateEnd(src, i + 1, st);
	}
	if (c === "`") return templateEnd(src, i + 1, st);
	if (c === '"' || c === "'") return quotedEnd(src, i + 1, c);
	if (c !== "/") return i;
	if (src[i + 1] === "/") return lineEnd(src, i);
	if (src[i + 1] === "*") {
		const end = src.indexOf("*/", i + 2);
		return end === -1 ? src.length : end + 2;
	}
	return regexAllowed(st.prev) ? regexEnd(src, i) : i;
}

function lineEnd(src, i) {
	const end = src.indexOf("\n", i);
	return end === -1 ? src.length : end;
}

function quotedEnd(src, j, q) {
	while (j < src.length && src[j] !== q && src[j] !== "\n")
		j += src[j] === "\\" ? 2 : 1;
	return Math.min(j + 1, src.length);
}

// Template text from src[j] up to and including the closing backtick, or up
// to and including the `${` that opens an interpolation (pushed on st.holes).
function templateEnd(src, j, st) {
	while (j < src.length && src[j] !== "`") {
		if (src[j] === "$" && src[j + 1] === "{") {
			st.depth++;
			st.holes.push(st.depth);
			return j + 2;
		}
		j += src[j] === "\\" ? 2 : 1;
	}
	return Math.min(j + 1, src.length);
}

const REGEX_KEYWORDS = new Set([
	"return",
	"typeof",
	"case",
	"do",
	"else",
	"in",
	"of",
	"delete",
	"void",
	"throw",
	"new",
	"instanceof",
	"yield",
	"await",
]);

// A `/` after `prev` (the last code token) starts a regex unless it follows
// an operand: a name, number, `)`, `]` or a literal (recorded as `)`).
function regexAllowed(prev) {
	if (prev === "" || REGEX_KEYWORDS.has(prev)) return true;
	return !/[\w$)\]]$/.test(prev);
}

// End of the regex literal at src[i] (flags included), or i when the line
// ends first.
function regexEnd(src, i) {
	let j = i + 1;
	let inClass = false;
	while (j < src.length && src[j] !== "\n") {
		const c = src[j];
		if (c === "\\") j++;
		else if (c === "[") inClass = true;
		else if (c === "]") inClass = false;
		else if (c === "/" && !inClass) {
			j++;
			while (/[a-z]/.test(src[j] ?? "")) j++;
			return j;
		}
		j++;
	}
	return i;
}

// Number of top-level arguments of the call whose "(" ends just before
// `start`, in masked code.  A trailing comma does not add an argument.
function countArgs(code, start) {
	let depth = 1;
	let commas = 0;
	let trailing = false;
	let any = false;
	for (let i = start; i < code.length; i++) {
		const c = code[i];
		if (/\s/.test(c)) continue;
		if (")]}".includes(c) && --depth === 0) break;
		if ("([{".includes(c)) depth++;
		const topComma = c === "," && depth === 1;
		if (topComma) commas++;
		any = any || !topComma;
		trailing = topComma;
	}
	return any ? commas + 1 - (trailing ? 1 : 0) : 0;
}

// Same-file duplicates among static test names: `test("name"`, `test('name'`
// or a backtick name without `${`.  Returns [{ name, lines }].
export function findDuplicateTestNames(source) {
	const code = maskNonCode(source);
	const call = /(?<![\w.$])test\(/g;
	const name =
		/\s*(?:"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\$]|\\.|\$(?!\{))*)`)/y;
	const seen = new Map();
	for (let m = call.exec(code); m !== null; m = call.exec(code)) {
		name.lastIndex = m.index + m[0].length;
		const n = name.exec(source);
		if (n === null) continue;
		const key = n[1] ?? n[2] ?? n[3];
		const line = code.slice(0, m.index).split("\n").length;
		if (!seen.has(key)) seen.set(key, []);
		seen.get(key).push(line);
	}
	return [...seen]
		.filter(([, lines]) => lines.length > 1)
		.map(([name, lines]) => ({ name, lines }));
}

section("Test conventions");

test("findBareAssertThrows flags 1-arg calls and ignores 2-arg controls and declarations", () => {
	const src = [
		"function assertThrows(fn, substring) {}",
		"assertThrows(() => a());",
		'assertThrows(() => b(), "boom");',
		"assertThrows(() =>",
		"\tc(1, 2),",
		");",
		"assertThrows(",
		"\t() => d(),",
		"\t/boom/,",
		");",
		'assertThrows(() => e("x, y"));',
		'assertThrows(() => f(), "x",);',
	].join("\n");
	assertEqual(
		JSON.stringify(findBareAssertThrows(src)),
		JSON.stringify([2, 4, 11]),
	);
});

test("findDuplicateTestNames flags repeated static names and keeps distinct ones", () => {
	const src = [
		'test("a", () => {});',
		'test("b", () => {});',
		'test("a", () => {});',
		"test('it\\'s fine', () => {});",
		"test('it\\'s fine', () => {});",
		"test(`x $" + "{n}`, () => {});",
		"test(`x $" + "{n}`, () => {});",
		'test("don\'t", () => {});',
		'test("dont", () => {});',
		'mytest("a", () => {});',
	].join("\n");
	assertEqual(
		JSON.stringify(findDuplicateTestNames(src)),
		JSON.stringify([
			{ name: "a", lines: [1, 3] },
			{ name: "it\\'s fine", lines: [4, 5] },
		]),
	);
});

test("findBareAssertThrows counts arguments past regex literals", () => {
	const src = [
		'assertThrows(() => f(/a"b/), "err");',
		'assertThrows(() => f(/a)b/), "err");',
		'assertThrows(() => f(/[)/]/g), "err");',
		"assertThrows(() => f(a / b, c / d));",
		'assertThrows(() => f(x) / 2, "err");',
		"assertThrows(() => f(/a,b/));",
	].join("\n");
	assertEqual(
		JSON.stringify(findBareAssertThrows(src)),
		JSON.stringify([4, 6]),
	);
});

test("findBareAssertThrows ignores calls inside comments, strings and templates", () => {
	const src = [
		"// assertThrows(() => f());",
		"/* assertThrows(() => f()); */",
		'const s = "assertThrows(() => f())";',
		"const t = 'assertThrows(() => f())';",
		"const u = `assertThrows(() => f())`;",
		"const v = `$" + "{assertThrows(() => f())}`;",
		"const w = `a $" + "{`b`} c`; assertThrows(() => g());",
	].join("\n");
	assertEqual(
		JSON.stringify(findBareAssertThrows(src)),
		JSON.stringify([6, 7]),
	);
});

test("findDuplicateTestNames ignores names inside comments and strings", () => {
	const src = [
		'// test("dup", () => {})',
		'// test("dup", () => {})',
		'/* test("dup", () => {}) */',
		"const s = 'test(\"dup\", () => {})';",
		'test("dup", () => {});',
	].join("\n");
	assertEqual(JSON.stringify(findDuplicateTestNames(src)), "[]");
});

test("findBareAssertRejects flags 1-arg calls and ignores 2-arg controls", () => {
	const src = [
		"async function assertRejects(fn, substring) {}",
		"await assertRejects(async () => a());",
		'await assertRejects(async () => b(), "boom");',
	].join("\n");
	assertEqual(JSON.stringify(findBareAssertRejects(src)), JSON.stringify([2]));
});

test("findUnguardedSummarize flags bare calls and allows argv[1] guards", () => {
	const src = [
		"if (process.argv[1] === fileURLToPath(import.meta.url)) summarize();",
		"summarize();",
		"// summarize();",
	].join("\n");
	assertEqual(JSON.stringify(findUnguardedSummarize(src)), JSON.stringify([2]));
});

test("findUnawaitedAsyncHelpers flags floating calls and allows awaited/bound ones", () => {
	const src = [
		"async function assertRejects(fn, sub) {}",
		'await assertAllTargetsOutput("a", "b");',
		'const run = () => assertProgramOutput("a", "b");',
		'function f() { return runProgram("a"); }',
		'Promise.all([assertOutput("a", "b"), assertFourWay("c", "d")]);',
		'const p = assertJsTargetsOutput("a", "b");',
		'assertJsProgramOutput("a", "b");',
		'assertRejects(async () => {}, "err");',
		'// assertOutput("comment", "ignored");',
		'const txt = "assertProgramOutput(\\"ignored\\", \\"x\\")";',
	].join("\n");
	assertEqual(
		JSON.stringify(findUnawaitedAsyncHelpers(src)),
		JSON.stringify([7, 8]),
	);
});

test("every async test helper call is awaited or returned", () => {
	const floating = [];
	for (const file of testFiles(UNIT_DIR)) {
		if (file.endsWith("test-conventions.test.js")) continue;
		for (const line of findUnawaitedAsyncHelpers(readFileSync(file, "utf8")))
			floating.push(`${relative(UNIT_DIR, file)}:${line}`);
	}
	assertEqual(floating.join("\n"), "");
});

test("every assertThrows call checks the thrown error message", () => {
	const bare = [];
	for (const file of testFiles(UNIT_DIR)) {
		if (file.endsWith("test-conventions.test.js")) continue;
		for (const line of findBareAssertThrows(readFileSync(file, "utf8")))
			bare.push(`${relative(UNIT_DIR, file)}:${line}`);
	}
	assertEqual(bare.join("\n"), "");
});

test("every assertRejects call checks the rejected error message", () => {
	const bare = [];
	for (const file of testFiles(UNIT_DIR)) {
		if (file.endsWith("test-conventions.test.js")) continue;
		for (const line of findBareAssertRejects(readFileSync(file, "utf8")))
			bare.push(`${relative(UNIT_DIR, file)}:${line}`);
	}
	assertEqual(bare.join("\n"), "");
});

test("no test file calls summarize() without a direct-run guard", () => {
	const unguarded = [];
	for (const file of testFiles(UNIT_DIR)) {
		if (file.endsWith("test-conventions.test.js")) continue;
		for (const line of findUnguardedSummarize(readFileSync(file, "utf8")))
			unguarded.push(`${relative(UNIT_DIR, file)}:${line}`);
	}
	assertEqual(unguarded.join("\n"), "");
});

test("no test name is repeated within a file", () => {
	const dups = [];
	for (const file of testFiles(UNIT_DIR)) {
		if (file.endsWith("test-conventions.test.js")) continue;
		for (const d of findDuplicateTestNames(readFileSync(file, "utf8")))
			dups.push(
				`${relative(UNIT_DIR, file)}: "${d.name}" at ${d.lines.join(", ")}`,
			);
	}
	assertEqual(dups.join("\n"), "");
});

test("negative tests check error messages, not just errors.length > 0", () => {
	const weak = [];
	for (const file of testFiles(UNIT_DIR)) {
		if (file.endsWith("test-conventions.test.js")) continue;
		readFileSync(file, "utf8")
			.split("\n")
			.forEach((line, i) => {
				if (WEAK_NEGATIVE.test(line))
					weak.push(`${relative(UNIT_DIR, file)}:${i + 1}`);
			});
	}
	assertEqual(weak.join("\n"), "");
});
