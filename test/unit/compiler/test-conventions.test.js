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

// Scan `source` for assertThrows( calls (declarations ignored) and return the
// 1-based line of each call that passes fewer than two arguments.
export function findBareAssertThrows(source) {
	const out = [];
	const re = /(?<![\w.])assertThrows\(/g;
	let m = re.exec(source);
	while (m !== null) {
		const isDecl =
			source.slice(Math.max(0, m.index - 9), m.index) === "function ";
		if (!isDecl && countArgs(source, m.index + m[0].length) < 2)
			out.push(source.slice(0, m.index).split("\n").length);
		m = re.exec(source);
	}
	return out;
}

// Index just past the comment starting at src[i], or i when none starts there.
function skipComment(src, i) {
	if (src[i] !== "/") return i;
	if (src[i + 1] === "/") {
		const end = src.indexOf("\n", i);
		return end === -1 ? src.length : end;
	}
	if (src[i + 1] !== "*") return i;
	const end = src.indexOf("*/", i + 2);
	return end === -1 ? src.length : end + 2;
}

// Index just past the string or template literal starting at src[i], or i.
function skipString(src, i) {
	const q = src[i];
	if (q !== '"' && q !== "'" && q !== "`") return i;
	let j = i + 1;
	while (j < src.length && src[j] !== q) j += src[j] === "\\" ? 2 : 1;
	return j + 1;
}

// Number of top-level arguments of the call whose "(" ends just before `start`.
// A trailing comma does not add an argument.
function countArgs(src, start) {
	let depth = 1;
	let commas = 0;
	let trailing = false;
	let any = false;
	let i = start;
	while (i < src.length) {
		const afterComment = skipComment(src, i);
		const afterString = skipString(src, i);
		const c = src[i];
		if (afterComment !== i) {
			i = afterComment;
			continue;
		}
		const isCode = afterString === i && !/\s/.test(c);
		if (isCode && ")]}".includes(c) && --depth === 0) break;
		if (isCode && "([{".includes(c)) depth++;
		const topComma = isCode && c === "," && depth === 1;
		if (topComma) commas++;
		if (isCode || afterString !== i) {
			any = any || !topComma;
			trailing = topComma;
		}
		i = afterString !== i ? afterString : i + 1;
	}
	return any ? commas + 1 - (trailing ? 1 : 0) : 0;
}

// Same-file duplicates among static test names: `test("name"`, `test('name'`
// or a backtick name without `${`.  Returns [{ name, lines }].
export function findDuplicateTestNames(source) {
	const re =
		/(?<![\w.])test\(\s*(?:"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\$]|\\.|\$(?!\{))*)`)/g;
	const seen = new Map();
	let m = re.exec(source);
	while (m !== null) {
		const name = m[1] ?? m[2] ?? m[3];
		const line = source.slice(0, m.index).split("\n").length;
		if (!seen.has(name)) seen.set(name, []);
		seen.get(name).push(line);
		m = re.exec(source);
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
		"test(`x ${n}`, () => {});",
		"test(`x ${n}`, () => {});",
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

test("every assertThrows call checks the thrown error message", () => {
	const bare = [];
	for (const file of testFiles(UNIT_DIR)) {
		if (file.endsWith("test-conventions.test.js")) continue;
		for (const line of findBareAssertThrows(readFileSync(file, "utf8")))
			bare.push(`${relative(UNIT_DIR, file)}:${line}`);
	}
	assertEqual(bare.join("\n"), "");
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
