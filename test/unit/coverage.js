// Per-test `src/` line coverage recorder for the fast-tier generator
// (build-and-test-speed Phase 3).
//
// helpers.js starts a recorder only when TEST_COVERAGE_OUT is set: every test
// body is bracketed by a discard (before) and a take (after), and the run
// appends one JSONL record per test to `<TEST_COVERAGE_OUT>/<pid>-<threadId>.jsonl`.
//
// The bitset covers one bit per line of every `src/**/*.js` file, in sorted
// path order (`files`, with each file's first line at `lineBase[i]`).  A line
// is set when an executed byte of code lies on it.  Detailed coverage nests
// ranges (a block range inside a function range): the innermost enclosing
// range's count decides a byte, so a branch that did not run inside a function
// that did stays unmarked.
//
// `Profiler.takePreciseCoverage` is synchronous when posted with a callback:
// the callback fires before `post` returns (probed 2026-12-12, Node 24).

import { readdirSync, readFileSync } from "node:fs";
import { Session } from "node:inspector";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const UNIT_DIR = fileURLToPath(new URL(".", import.meta.url));
const SRC_DIR = resolve(UNIT_DIR, "../../src");

// Every `src/**/*.js`, sorted by path — the bitset's file order.
export function srcFiles() {
	const out = [];
	const walk = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) walk(path);
			else if (entry.name.endsWith(".js")) out.push(path);
		}
	};
	walk(SRC_DIR);
	return out.sort();
}

// Byte offset where each 0-based line of `source` starts; `[]` for no source.
function lineStartOffsets(source) {
	if (!source) return [];
	const offsets = [0];
	for (let i = 0; i < source.length; i++) {
		if (source[i] === "\n") offsets.push(i + 1);
	}
	return offsets;
}

// Index of the line containing `offset` (binary search over line starts).
function lineOf(lineStarts, offset) {
	let lo = 0;
	let hi = lineStarts.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (lineStarts[mid] <= offset) lo = mid;
		else hi = mid - 1;
	}
	return lo;
}

// `session.post` with a callback runs synchronously and hands back the result.
function postSync(session, method, params = {}) {
	let result;
	session.post(method, params, (err, res) => {
		if (err) throw err;
		result = res;
	});
	return result;
}

let state = null;
let layoutCache = null;

// The bitset layout: every `src/**/*.js` in sorted path order, each file's
// first line's flat index, and the total line count.  Computed once; the
// recorder and the decoder share it.
export function coverageLayout() {
	if (layoutCache) return layoutCache;
	const files = srcFiles();
	const lineBase = [];
	let totalLines = 0;
	for (const f of files) {
		lineBase.push(totalLines);
		totalLines += lineStartOffsets(readFileSync(f, "utf8")).length;
	}
	layoutCache = { files, lineBase, totalLines };
	return layoutCache;
}

// Opens the inspector session and starts precise coverage.  Returns the file
// list the bitset is laid out over.
export function startCoverage() {
	const { files, lineBase } = coverageLayout();
	const sources = files.map((f) => readFileSync(f, "utf8"));
	const lineStarts = sources.map(lineStartOffsets);
	const urlToIndex = new Map(files.map((f, i) => [pathToFileURL(f).href, i]));
	const session = new Session();
	session.connect();
	postSync(session, "Profiler.enable");
	postSync(session, "Profiler.startPreciseCoverage", {
		callCount: true,
		detailed: true,
	});
	state = {
		session,
		sources,
		lineStarts,
		lineBase,
		urlToIndex,
	};
	return files;
}

// Throws away everything covered since the last take (or since start).
export function discardCoverage() {
	postSync(state.session, "Profiler.takePreciseCoverage");
}

// Executed byte segments `[from, to)` of one script: the innermost range
// covering a byte decides its count, so a skipped branch (a nested range with
// count 0) is not executed even though the function around it ran.  `ranges`
// are every range of every function of the script; V8 nests them properly,
// with a nested function's range inside its parent's.
export function executedSegments(ranges, emit) {
	const sorted = ranges
		.map((r, i) => ({ r, i }))
		.sort(
			(a, b) =>
				a.r.startOffset - b.r.startOffset ||
				b.r.endOffset - a.r.endOffset ||
				a.i - b.i,
		)
		.map((x) => x.r);
	const stack = [];
	let cursor = 0;
	const popTo = (offset) => {
		while (stack.length > 0 && stack[stack.length - 1].endOffset <= offset) {
			const top = stack.pop();
			if (top.endOffset > cursor) {
				emit(cursor, top.endOffset, top.count);
				cursor = top.endOffset;
			}
		}
	};
	for (const range of sorted) {
		popTo(range.startOffset);
		if (stack.length > 0 && range.startOffset > cursor) {
			emit(cursor, range.startOffset, stack[stack.length - 1].count);
		}
		cursor = Math.max(cursor, range.startOffset);
		stack.push(range);
	}
	popTo(Number.POSITIVE_INFINITY);
}

// The lines covered since the last take/discard, as a base64 bitset over the
// sorted `src/**/*.js` line layout.  A line is set when an executed byte of
// code (not whitespace) lies on it.
export function takeLines() {
	const cov = postSync(state.session, "Profiler.takePreciseCoverage");
	const bits = new Uint8Array(Math.ceil(coverageLayout().totalLines / 8));
	const set = (i) => {
		bits[i >> 3] |= 1 << (i & 7);
	};
	for (const script of cov.result) {
		const idx = state.urlToIndex.get(script.url);
		if (idx === undefined) continue;
		const starts = state.lineStarts[idx];
		const base = state.lineBase[idx];
		const source = state.sources[idx];
		const markSegment = (from, to, count) => {
			if (count <= 0) return;
			let a = Math.min(from, source.length);
			let b = Math.min(to, source.length);
			while (a < b && /\s/.test(source[a])) a++;
			while (b > a && /\s/.test(source[b - 1])) b--;
			if (a >= b) return;
			for (let line = lineOf(starts, a); line <= lineOf(starts, b - 1); line++)
				set(base + line);
		};
		executedSegments(
			script.functions.flatMap((fn) => fn.ranges ?? []),
			markSegment,
		);
	}
	return Buffer.from(bits).toString("base64");
}

// Decodes a recorded bitset back into the layout it was taken over:
// `{ files, lineBase, lines }` with `lines` the set of flat line indices.
export function decodeCoverage(b64) {
	const { files, lineBase, totalLines } = coverageLayout();
	const bits = Buffer.from(b64, "base64");
	const lines = new Set();
	for (let byte = 0; byte * 8 < totalLines; byte++) {
		let b = bits[byte] ?? 0;
		while (b !== 0) {
			const bit = b & -b;
			let k = 0;
			while (((1 << k) & bit) === 0) k++;
			lines.add(byte * 8 + k);
			b ^= bit;
		}
	}
	return { files, lineBase, lines };
}
