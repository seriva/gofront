// GoFront test helpers — shared across all test files
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { isMainThread, threadId } from "node:worker_threads";
import { checkSyntax } from "../../scripts/build-examples.js";
import { instantiateWasm } from "../../src/backend/wasm/glue.js";
import {
	CompileError,
	compileDir as compileDirReal,
	compileFiles as compileFilesReal,
	compileWasm as compileWasmSourceReal,
} from "../../src/compiler.js";
import {
	DtsParser,
	parseDeclarationPackage,
	parseDts,
} from "../../src/dts-parser.js";
import { Lexer } from "../../src/lexer/lexer.js";
import { evictPackageUnitsUnder } from "../../src/link/package-cache.js";
import { evictParseCacheUnder } from "../../src/link/parse-cache.js";
import { evictStdlibTargetsUnder } from "../../src/link/stdlib.js";
import { Parser } from "../../src/parser/index.js";
import { isBuiltinPackage, resolveStdlibSource } from "../../src/resolver.js";
import { discardCoverage, startCoverage, takeLines } from "./coverage.js";

export {
	checkSyntax,
	compileDir,
	DtsParser,
	instantiateWasm,
	join,
	Lexer,
	Parser,
	parseDeclarationPackage,
	parseDts,
};

// ── Output snapshot ──────────────────────────────────────────
//
// GOFRONT_OUTPUT_SNAPSHOT=record|verify hashes every artifact a helper-routed
// compile emits (js, css, wasm, wat, wasmSourceMap, facade — never
// sourceFiles, which carry temp-dir paths), keyed by test file, test name and
// a per-test call ordinal, so a refactor that changes any emitted byte fails
// the suite.  The three compiler entry points are wrapped once here, so all
// helper compile sites and the compileDir re-export go through one seam.
//
// record accumulates entries in memory: worker threads return theirs on their
// postMessage payload and run.js writes them once in finish(); direct file runs
// flush in summarize() and on exit.  Writes merge into the file's existing
// `unit` section, so a partial run never wipes the entries of files it did not
// run.  verify reads the snapshot file once per process and throws naming file,
// test, ordinal and artifact on any mismatch.  Nested runners and tail scripts
// strip the variables so they never touch the real snapshot.

const SNAPSHOT_ARTIFACTS = [
	"js",
	"css",
	"wasm",
	"wat",
	"wasmSourceMap",
	"facade",
];
const TOP_LEVEL_TEST = "<top-level>";

// The test whose body is running; compiles outside any test() fall back to
// "<top-level>".  runTest sets it per test and resets it on sync exit, on a
// sync throw, and inside settle() for async tests — never in a sync finally
// around fn(), which would clear it before awaited compiles execute.
let currentTestName = TOP_LEVEL_TEST;

const snapshotOrdinals = new Map();
let recordedSnapshot = {};
const snapshotUnitCache = new Map();

function invalidSnapshotModeError(mode) {
	return new Error(
		`GOFRONT_OUTPUT_SNAPSHOT must be "record" or "verify" (or unset), got ${JSON.stringify(mode)}`,
	);
}

export function outputSnapshotMode() {
	const mode = process.env.GOFRONT_OUTPUT_SNAPSHOT ?? "";
	if (mode !== "" && mode !== "record" && mode !== "verify") {
		throw invalidSnapshotModeError(mode);
	}
	return mode;
}

// A bad mode fails the run immediately, not at the first compile.
outputSnapshotMode();

export function outputSnapshotPath() {
	return (
		process.env.GOFRONT_OUTPUT_SNAPSHOT_FILE ??
		join(ROOT, "node_modules/.cache/gofront/output-snapshot.json")
	);
}

function hashArtifact(value) {
	const hash = createHash("sha256");
	if (typeof value === "string") hash.update(value, "utf8");
	else if (ArrayBuffer.isView(value)) hash.update(value);
	else hash.update(String(value), "utf8");
	return hash.digest("hex");
}

// The emitted artifacts of one compile result, as SHA-256 hex digests; a
// null or absent artifact is not emitted and is skipped.
export function snapshotArtifacts(res) {
	const out = {};
	if (!res || typeof res !== "object") return out;
	for (const name of SNAPSHOT_ARTIFACTS) {
		const value = res[name];
		if (value == null) continue;
		out[name] = hashArtifact(value);
	}
	return out;
}

function recordEntry(store, entry) {
	store[entry.file] ??= {};
	const byName = store[entry.file];
	byName[entry.name] ??= {};
	byName[entry.name][String(entry.ordinal)] = entry.artifacts;
}

function loadSnapshotUnitAt(path) {
	const key = resolve(path);
	if (snapshotUnitCache.has(key)) return snapshotUnitCache.get(key);
	let doc;
	try {
		doc = JSON.parse(readFileSync(path, "utf8"));
	} catch (e) {
		throw new Error(
			`GOFRONT_OUTPUT_SNAPSHOT=verify cannot read the snapshot file ${path}: ${e.message}. Run GOFRONT_OUTPUT_SNAPSHOT=record first.`,
		);
	}
	const unit = doc?.unit;
	if (!unit || typeof unit !== "object" || Array.isArray(unit)) {
		throw new Error(
			`GOFRONT_OUTPUT_SNAPSHOT=verify: the snapshot file ${path} has no unit section. Run GOFRONT_OUTPUT_SNAPSHOT=record first.`,
		);
	}
	snapshotUnitCache.set(key, unit);
	return unit;
}

// One snapshot step: record `entry` into `store`, or verify it against the
// snapshot file at `path`.  The compile wrappers call this per compile; the
// self-tests drive it directly with synthetic identities.
export function outputSnapshotStep(mode, path, entry, store) {
	if (mode === "record") {
		recordEntry(store ?? {}, entry);
		return;
	}
	if (mode !== "verify") throw invalidSnapshotModeError(mode);
	const expected =
		loadSnapshotUnitAt(path)[entry.file]?.[entry.name]?.[String(entry.ordinal)];
	if (!expected) {
		throw new Error(
			`GOFRONT_OUTPUT_SNAPSHOT=verify: no recorded output for ${entry.file} › ${entry.name} #${entry.ordinal}. Run GOFRONT_OUTPUT_SNAPSHOT=record first.`,
		);
	}
	for (const artifact of SNAPSHOT_ARTIFACTS) {
		const got = entry.artifacts[artifact];
		const want = expected[artifact];
		if (got !== want) {
			throw new Error(
				`GOFRONT_OUTPUT_SNAPSHOT=verify: ${entry.file} › ${entry.name} #${entry.ordinal} artifact ${artifact} changed: recorded ${want ?? "<absent>"}, got ${got ?? "<absent>"}. Re-record with GOFRONT_OUTPUT_SNAPSHOT=record if the change is intended.`,
			);
		}
	}
}

// The wrapper seam: consumes the per-(test file, test name) ordinal for one
// compile call and records or verifies its emitted artifacts.
function withOutputSnapshot(run) {
	const mode = outputSnapshotMode();
	if (!mode) return run();
	const file = currentTestFile();
	const name = currentTestName;
	const key = `${file}\u0000${name}`;
	const ordinal = snapshotOrdinals.get(key) ?? 0;
	snapshotOrdinals.set(key, ordinal + 1);
	const res = run();
	outputSnapshotStep(
		mode,
		outputSnapshotPath(),
		{ file, name, ordinal, artifacts: snapshotArtifacts(res) },
		recordedSnapshot,
	);
	return res;
}

// The wrapped compiler entry points: every helper compile site calls these.
function compileFiles(files, options) {
	return withOutputSnapshot(() => compileFilesReal(files, options));
}

function compileDir(dir, options) {
	return withOutputSnapshot(() => compileDirReal(dir, options));
}

function compileWasmSource(source, options) {
	return withOutputSnapshot(() => compileWasmSourceReal(source, options));
}

// Worker threads accumulate entries in memory and return them on their
// postMessage payload; run.js merges them and writes the `unit` section once.
export function takeSnapshotEntries() {
	const entries = recordedSnapshot;
	recordedSnapshot = {};
	return entries;
}

export function mergeSnapshotEntries(target, source) {
	for (const [file, names] of Object.entries(source)) {
		target[file] ??= {};
		const byName = target[file];
		for (const [name, ordinals] of Object.entries(names)) {
			byName[name] ??= {};
			Object.assign(byName[name], ordinals);
		}
	}
	return target;
}

// Writes the `unit` section merged into the file's existing one: a partial
// record run (one file argument, --grep, --fast) must not wipe the entries of
// files it did not run.  Stale entries from renamed or removed tests are
// harmless — verify only checks what ran.
export function writeUnitSection(entries, path = outputSnapshotPath()) {
	let existing = {};
	try {
		const unit = JSON.parse(readFileSync(path, "utf8"))?.unit;
		if (unit && typeof unit === "object" && !Array.isArray(unit)) {
			existing = unit;
		}
	} catch {}
	mergeSnapshotEntries(existing, entries);
	writeSnapshotSection("unit", existing, path);
}

function sortKeysDeep(value) {
	if (Array.isArray(value)) return value.map(sortKeysDeep);
	if (value && typeof value === "object") {
		const out = {};
		for (const key of Object.keys(value).sort()) {
			out[key] = sortKeysDeep(value[key]);
		}
		return out;
	}
	return value;
}

// Writes one section of the snapshot file, keeping the other sections, with
// sorted keys and an atomic temp-file + rename so parallel writers never
// interleave a half-written file.
export function writeSnapshotSection(
	sectionName,
	data,
	path = outputSnapshotPath(),
) {
	let doc = {};
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8"));
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			doc = parsed;
		}
	} catch {}
	doc[sectionName] = data;
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(sortKeysDeep(doc), null, 2)}\n`);
	renameSync(tmp, path);
	snapshotUnitCache.delete(resolve(path));
}

// Flushes recorded entries into the snapshot file.  Direct file runs reach
// this from summarize() — which must flush because `process.exit()` never fires
// beforeExit — and, when the event loop drains, from the exit hook below.
function flushRecordedSnapshot() {
	if (process.env.GOFRONT_OUTPUT_SNAPSHOT !== "record") return;
	const entries = takeSnapshotEntries();
	if (Object.keys(entries).length === 0) return;
	writeUnitSection(entries);
}

export function withTempDir(files, fn) {
	if (typeof files === "function") {
		fn = files;
		files = {};
	}
	const dir = mkdtempSync(join(tmpdir(), "gofront-test-"));
	// What a compile of `dir` left in the process-wide caches is dead once the
	// dir is gone.
	const cleanup = () => {
		evictParseCacheUnder(dir);
		evictPackageUnitsUnder(dir);
		evictStdlibTargetsUnder(dir);
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {}
	};
	try {
		if (files) {
			for (const [relPath, content] of Object.entries(files)) {
				const fullPath = join(dir, relPath);
				mkdirSync(dirname(fullPath), { recursive: true });
				writeFileSync(fullPath, content);
			}
		}
		const res = fn(dir);
		if (res && typeof res.then === "function") {
			return res.finally(cleanup);
		}
		cleanup();
		return res;
	} catch (err) {
		cleanup();
		throw err;
	}
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
export const ROOT = resolve(__dirname, "../..");
export const FIXTURES = join(__dirname, "fixtures");

// ── Compiler ─────────────────────────────────────────────────

// Whether the program imports a package that exists only as Go source under
// stdlib/ (no typechecker table).  The in-memory `compile` and `compileWasm`
// helpers do not link those; they go through `compileFiles` instead.
function importsGoSourceStdlib(ast, source = "") {
	// `fmt`, `gom` and `regexp` need no import in a js package.
	if (/\b(?:fmt|gom|regexp)\./.test(source)) return true;
	return ast.imports.some((imp) =>
		imp.imports.some(
			({ path }) =>
				!path.startsWith("js:") &&
				!path.startsWith(".") &&
				!isBuiltinPackage(path) &&
				resolveStdlibSource(path) !== null,
		),
	);
}

// Runs `fn`; a `CompileError` comes back as `{ res: null, errors }` and any
// other exception (a compiler crash) propagates so the test fails with it.
export function toCompileResult(fn) {
	try {
		return { res: fn(), errors: [] };
	} catch (e) {
		if (e instanceof CompileError) return { res: null, errors: e.errors };
		throw e;
	}
}

// `compileFiles` for one in-memory source, written as `fileName` in a fresh
// temp dir. Imports resolve from `options.fromDir` when given.
function compileSourceFile(source, target, options = {}) {
	const { fileName = "main.go", ...rest } = options;
	return withTempDir({ [fileName]: source }, (dir) =>
		toCompileResult(() =>
			compileFiles([join(dir, fileName)], {
				...(target ? { forceTarget: target } : {}),
				...rest,
			}),
		),
	);
}

export function compileWasm(source, options = {}) {
	const filename = options.filename ?? "main.go";
	const ast = new Parser(
		new Lexer(source, filename).tokenize(),
		filename,
		source,
	).parse();
	if (!importsGoSourceStdlib(ast, source))
		return compileWasmSource(source, { ...options, ast });
	const { res, errors } = compileSourceFile(source, "wasm", {
		exportAll: options.exportAll ?? true,
		emitWat: options.emitWat,
	});
	return errors.length > 0
		? { wasm: null, errors }
		: { ...res, stringTable: res.stringTable ?? [], errors: [] };
}

export function compile(
	source,
	{
		fromFile = join(FIXTURES, "_dummy.go"),
		strict = false,
		target = null,
		jsRoots,
	} = {},
) {
	const { res, errors } = compileSourceFile(source, target, {
		strict,
		jsRoots,
		fileName: basename(fromFile),
		fromDir: dirname(resolve(fromFile)),
	});
	return errors.length > 0
		? { js: null, errors }
		: { js: res.js, errors: [], warnings: res.warnings };
}

// Compiles `source` (the one Go file of a package) next to `types.d.ts`,
// which the source imports as `js:./types.d.ts`.
export function compileDts(dts, source, options = {}) {
	return withTempDir({ "types.d.ts": dts, "main.go": source }, (dir) => {
		const { res, errors } = toCompileResult(() => compileDir(dir, options));
		return errors.length > 0
			? { js: null, errors }
			: { js: res.js, errors: [], warnings: res.warnings };
	});
}

export function compileFile(path) {
	return compile(readFileSync(path, "utf8"), { fromFile: path });
}

// ── Runners ──────────────────────────────────────────────────

function stripImports(js) {
	return js.replace(/^import\s[^;]+;\n?/gm, "");
}

export function runJs(js, extraGlobals = {}) {
	if (!js) throw new Error("runJs: js is null — compilation likely failed");
	const lines = [];
	const ctx = vm.createContext({
		Math,
		JSON,
		String,
		Number,
		Boolean,
		Array,
		Object,
		TextEncoder,
		TextDecoder,
		console: {
			log: (...args) => lines.push(args.map((a) => String(a)).join(" ")),
		},
		...extraGlobals,
	});
	try {
		vm.runInContext(stripImports(js), ctx);
	} catch (e) {
		throw new Error(`Runtime error in generated JS: ${e.message}`);
	}
	// A host without `process` prints whole lines; the partial last line of
	// os.Stdout (fmt.Print) is still buffered.
	if (ctx.__os_buf) lines.push(ctx.__os_buf);
	return lines.join("\n");
}

const _require = createRequire(import.meta.url);
let _JSDOM;

export function runInDom(
	js,
	html = "<!DOCTYPE html><html><body></body></html>",
) {
	if (!_JSDOM) {
		_JSDOM = _require("jsdom").JSDOM;
	}
	const dom = new _JSDOM(html);
	const { window } = dom;
	const lines = [];
	const ctx = vm.createContext({
		Math,
		JSON,
		String,
		Number,
		Boolean,
		Array,
		Object,
		TextDecoder,
		TextEncoder,
		document: window.document,
		console: {
			log: (...args) => lines.push(args.map((a) => String(a)).join(" ")),
		},
	});
	vm.runInContext(stripImports(js), ctx);
	return { lines, document: window.document };
}

export function runWasm(
	wasmBytes,
	{ stringTable = [], extraImports = {} } = {},
) {
	assertValidWasm(wasmBytes);
	const lines = [];
	const { exports, instance, module } = instantiateWasm(wasmBytes, {
		stringTable,
		stdout: (msg) => lines.push(msg),
		extraImports,
	});
	return { exports, lines, instance, module };
}

// Every module produced in tests must pass the engine's validator — a
// module that instantiates lazily could otherwise hide an encoding bug in a
// function the test never calls.
export function assertValidWasm(bytes) {
	if (!WebAssembly.validate(bytes)) {
		let detail = "";
		try {
			new WebAssembly.Module(bytes);
		} catch (e) {
			detail = `: ${e.message}`;
		}
		throw new Error(`WebAssembly.validate failed${detail}`);
	}
}

export function compileHybrid(source, options = {}) {
	const { js, errors: jsErrors } = compile(source, {
		strict: true,
		...options,
	});
	if (jsErrors && jsErrors.length > 0) {
		throw new Error(
			`JS compile failed:\n${jsErrors.map((e) => e.message).join("\n")}`,
		);
	}

	const {
		wasm,
		stringTable,
		wat,
		errors: wasmErrors,
	} = compileWasm(source, options);
	if (wasmErrors && wasmErrors.length > 0) {
		throw new Error(
			`WASM compile failed:\n${wasmErrors.map((e) => e.message).join("\n")}`,
		);
	}
	assertValidWasm(wasm);

	const wasmModule = new WebAssembly.Module(wasm);
	// A linked module imports the facade's closure callers for the
	// exported functions that take or return a func.
	const closureEnv = {};
	for (const imp of WebAssembly.Module.imports(wasmModule))
		if (imp.module === "env" && imp.name.startsWith("__invoke$"))
			closureEnv[imp.name] = () => {
				throw new Error("a closure crossed the host boundary");
			};

	return {
		js,
		wasm,
		wat,
		stringTable,
		run(fnName = "Main", args = []) {
			const jsLines = [];
			let jsRes;
			let jsErr = null;
			let stdoutBuf = "";
			const jsCtx = vm.createContext({
				Math,
				Date,
				JSON,
				String,
				Number,
				Boolean,
				Array,
				Object,
				TextEncoder,
				TextDecoder,
				crypto: globalThis.crypto,
				get __GOFRONT_CLOCK() {
					return globalThis.__GOFRONT_CLOCK;
				},
				process: {
					stdout: {
						write: (s) => {
							stdoutBuf += s;
							if (stdoutBuf.includes("\n")) {
								const lines = stdoutBuf.split("\n");
								stdoutBuf = lines.pop();
								for (const l of lines) jsLines.push(l);
							}
						},
					},
				},
				console: {
					log: (...a) => {
						if (stdoutBuf) {
							jsLines.push(stdoutBuf + a.map(String).join(" "));
							stdoutBuf = "";
						} else {
							jsLines.push(a.map(String).join(" "));
						}
					},
				},
			});
			try {
				vm.runInContext(stripImports(js), jsCtx);
				if (typeof jsCtx[fnName] === "function") {
					jsRes = jsCtx[fnName](...args);
				}
				if (stdoutBuf) {
					jsLines.push(stdoutBuf);
					stdoutBuf = "";
				}
			} catch (e) {
				jsErr = e;
			}

			const wasmLines = [];
			let wasmRes;
			let wasmErr = null;
			try {
				const { exports } = instantiateWasm(wasmModule, {
					stringTable,
					stdout: (msg) => wasmLines.push(msg),
					extraImports: { env: closureEnv },
				});
				if (typeof exports[fnName] === "function") {
					wasmRes = exports[fnName](...args);
				}
			} catch (e) {
				wasmErr = e;
			}

			if (jsErr || wasmErr) {
				if (!jsErr) {
					throw new Error(
						`WASM threw "${wasmErr.message}" but JS did not throw`,
					);
				}
				if (!wasmErr) {
					throw new Error(`JS threw "${jsErr.message}" but WASM did not throw`);
				}
				if (jsErr.message !== wasmErr.message) {
					throw new Error(
						`Error message mismatch:\n  JS:   ${jsErr.message}\n  WASM: ${wasmErr.message}`,
					);
				}
			} else {
				const jsOut = jsLines.join("\n");
				const wasmOut = wasmLines.join("\n");
				if (jsOut !== wasmOut) {
					throw new Error(
						`Output mismatch:\n  JS:   ${JSON.stringify(jsOut)}\n  WASM: ${JSON.stringify(wasmOut)}`,
					);
				}
				if (typeof jsRes === "number" && typeof wasmRes === "bigint") {
					if (BigInt(jsRes) !== wasmRes) {
						throw new Error(`Return mismatch: JS ${jsRes} vs WASM ${wasmRes}`);
					}
				} else if (jsRes !== wasmRes) {
					const fmt = (v) =>
						typeof v === "bigint" ? `${v}n` : JSON.stringify(v);
					throw new Error(
						`Return mismatch: JS ${fmt(jsRes)} vs WASM ${fmt(wasmRes)}`,
					);
				}
			}

			return {
				jsRes,
				wasmRes,
				output: wasmLines.join("\n"),
			};
		},
	};
}

// Compiles `source` lazily on first call and delegates to `.run(fnName, args)`
// so a suite of independent test cases compiles once while skipping work when
// filtered out by `--fast` or `--grep`.
export function lazyHybridSuite(source, options = {}) {
	let compiled = null;
	return (fnName = "Main", args = []) => {
		if (!compiled) compiled = compileHybrid(source, options);
		return compiled.run(fnName, args);
	};
}

// ── Generated modules, evaluated in memory ──────────────────
//
// Runs the ES module `js` a compile produced without writing it to disk or
// importing it (Node never unloads an imported module).  Top-level `import`
// lines are dropped and `export` is stripped from declarations; the linked
// wasm bytes (`wasm`) replace the `__GOFRONT_WASM_BYTES` global, `process` and
// `console` are local collectors, and `"use strict"` stays on.  Returns
// `out` (everything written, as text), `lines` (whole lines, a live array that
// keeps filling when `exports` are called later) and `exports` (the named
// top-level bindings).

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

export async function evalGeneratedModule(js, { wasm, exports = [] } = {}) {
	if (wasm) assertValidWasm(wasm);
	let out = "";
	let partial = "";
	// Once the module has run, `lines` ends with the unfinished line (if any),
	// which later output extends instead of starting a new one.
	let settled = false;
	let open = false;
	const lines = [];
	const write = (text) => {
		out += text;
		if (open) lines.pop();
		partial += text;
		let i = partial.indexOf("\n");
		while (i >= 0) {
			lines.push(partial.slice(0, i));
			partial = partial.slice(i + 1);
			i = partial.indexOf("\n");
		}
		open = settled && partial !== "";
		if (open) lines.push(partial);
	};
	const process = {
		stdout: {
			write(chunk) {
				write(String(chunk));
			},
		},
	};
	// Node's console.log writes to stdout too, so it finishes an open line.
	const console = {
		log(...args) {
			write(`${args.map((x) => String(x)).join(" ")}\n`);
		},
	};
	const body = js
		.replace(/^import\s[^;]+;\n?/gm, "")
		.replace(
			/^export (?=(?:async\s+)?function\b|class\b|const\b|let\b|var\b)/gm,
			"",
		)
		.replaceAll("globalThis.__GOFRONT_WASM_BYTES", "__wasmBytes")
		.replaceAll("import.meta.url", '"file:///bundle.mjs"');
	const run = new AsyncFunction(
		"__wasmBytes",
		"process",
		"console",
		`"use strict";\n${body}\nreturn { ${exports.join(", ")} };`,
	);
	const bound = await run(wasm ?? undefined, process, console);
	settled = true;
	write("");
	return {
		get out() {
			return out;
		},
		lines,
		exports: bound,
	};
}

// Precompiles generated JS + WASM once so `lazyOutputSuite` can execute many
// exported cases with fresh per-case module state and stdout collectors.
function compileModuleRunner(js, { wasm, exports = [] } = {}) {
	let wasmModule = null;
	let wasmApi = WebAssembly;
	if (wasm) {
		assertValidWasm(wasm);
		wasmModule = new WebAssembly.Module(wasm);
		wasmApi = {
			__proto__: WebAssembly,
			instantiate: async (src, imports) =>
				src instanceof WebAssembly.Module
					? {
							instance: await WebAssembly.instantiate(src, imports),
							module: src,
						}
					: WebAssembly.instantiate(src, imports),
		};
	}
	const body = js
		.replace(/^import\s[^;]+;\n?/gm, "")
		.replace(
			/^export (?=(?:async\s+)?function\b|class\b|const\b|let\b|var\b)/gm,
			"",
		)
		.replaceAll("globalThis.__GOFRONT_WASM_BYTES", "__wasmBytes")
		.replaceAll("import.meta.url", '"file:///bundle.mjs"');
	const run = new AsyncFunction(
		"__wasmBytes",
		"process",
		"console",
		"WebAssembly",
		`"use strict";\n${body}\nreturn { ${exports.join(", ")}, __flush: typeof __gfw_flushOut === "function" ? __gfw_flushOut : undefined };`,
	);
	return async function invoke(fnName, args = []) {
		let out = "";
		let partial = "";
		let settled = false;
		let open = false;
		const lines = [];
		const write = (text) => {
			out += text;
			if (open) lines.pop();
			partial += text;
			let i = partial.indexOf("\n");
			while (i >= 0) {
				lines.push(partial.slice(0, i));
				partial = partial.slice(i + 1);
				i = partial.indexOf("\n");
			}
			open = settled && partial !== "";
			if (open) lines.push(partial);
		};
		const processObj = {
			stdout: {
				write(chunk) {
					write(String(chunk));
				},
			},
		};
		const consoleObj = {
			log(...args) {
				write(`${args.map((x) => String(x)).join(" ")}\n`);
			},
		};
		const bound = await run(wasmModule, processObj, consoleObj, wasmApi);
		settled = true;
		if (fnName == null) {
			return { out, lines, result: undefined, mod: bound };
		}
		if (typeof bound[fnName] !== "function") {
			throw new Error(`exported function ${fnName} not found`);
		}
		const result = await bound[fnName](...args);
		bound.__flush?.();
		write("");
		return { out, lines, result, mod: bound };
	};
}

// ── Hybrid projects (JS root + wasm/both packages) ───────────
//
// `files` maps relative paths (e.g. "mathx/vec.go", "main.go") to sources.
// Compiles the root directory through the real compiler pipeline, embeds the
// linked app.wasm bytes and imports the resulting ES module so the test can
// call the facade's exports directly.  `exports` lists the top-level names to
// re-export from the bundle; other options go to compileDir.

export function lazyHybridProjectSuite(
	files,
	{ exports, ...compileOptions } = {},
) {
	const exportNames = [
		...new Set(
			exports ??
				[...(files["main.go"] ?? "").matchAll(/^func\s+([A-Z]\w*)\s*\(/gm)].map(
					(m) => m[1],
				),
		),
	];
	if (exportNames.length === 0) {
		throw new Error(
			"lazyHybridProjectSuite requires at least one exported function or explicit exports",
		);
	}
	let compiled = null;
	return async function runCase(fnName, ...args) {
		if (!compiled) {
			compiled = withTempDir(files, (root) => {
				const res = compileDir(root, {
					jsRoots: exportNames,
					...compileOptions,
				});
				return {
					js: res.js,
					wasm: res.wasm ?? null,
					invoke: compileModuleRunner(res.js, {
						wasm: res.wasm ?? null,
						exports: exportNames,
					}),
				};
			});
		}
		const ran = await compiled.invoke(fnName, args);
		return { ...ran, js: compiled.js, wasm: compiled.wasm };
	};
}

export async function compileHybridProject(
	files,
	{ exports = [], ...compileOptions } = {},
) {
	return withTempDir(files, async (root) => {
		// The bundle re-exports `exports`, so the build keeps them.
		const result = compileDir(root, { jsRoots: exports, ...compileOptions });
		const { lines, exports: mod } = await evalGeneratedModule(result.js, {
			wasm: result.wasm,
			exports,
		});
		return { ...result, mod: { ...mod, __lines: lines }, lines, root };
	});
}

// ── Whole-program parity (expected output captured from real Go) ──
//
// Compiles a `package main` program as a `both` package (JS backend) and as a
// `wasm` package (linked app.wasm behind the facade), runs `main` on each, and
// returns the stdout of both.  `assertProgramOutput` compares both with the
// text real Go printed for the same program.

// Runs the JS (and linked wasm) of one generated program in memory and
// returns its stdout.
async function runProgramModule(js, wasm) {
	return (await evalGeneratedModule(js, { wasm })).out;
}

// First line where `got` differs from `want`, as a ready-to-print message part:
// `line N: want "<x>", got "<y>"` (`<EOF>` when one side ends early).
export function firstDiff(want, got) {
	const w = want.split("\n");
	const g = got.split("\n");
	let i = 0;
	while (i < Math.max(w.length, g.length) && w[i] === g[i]) i++;
	return `line ${i + 1}: want ${JSON.stringify(w[i] ?? "<EOF>")}, got ${JSON.stringify(g[i] ?? "<EOF>")}`;
}

async function runProgramInDir(
	dir,
	{ target = "both", natives = true, stdlibRoot } = {},
) {
	let res;
	try {
		res = compileFiles([join(dir, "main.go")], {
			forceTarget: target,
			natives,
			...(stdlibRoot && { stdlibRoot }),
		});
	} catch (e) {
		throw new Error(`${target} compile failed:\n${e.message}`);
	}
	if (target === "wasm") assertValidWasm(res.wasm);
	return await runProgramModule(res.js, res.wasm ?? null);
}

// Compiles `source` as one package `target` (`js`, `both` or `wasm`), runs
// `main` and returns its stdout.  `natives: false` compiles with the native
// registries off (the Go bodies of `//gofront:native` functions run);
// `stdlibRoot` swaps the stdlib directory; `files` are written next to
// `main.go` (data for `//go:embed`).
export async function runProgram(
	source,
	{ target = "both", natives = true, stdlibRoot, files = {} } = {},
) {
	return withTempDir({ ...files, "main.go": source }, (dir) =>
		runProgramInDir(dir, { target, natives, stdlibRoot }),
	);
}

// `both` as the JS side, `wasm`, or a plain `js` package.
const TARGET_LABELS = { both: "js", wasm: "wasm", js: "js package" };

// Runs `source` on each of `targets` (default `both`, `wasm`) and for each
// `natives` setting (default on), and fails naming the first configuration
// (`js (natives on)`, `wasm (natives off)`, `js package (natives on)`) whose
// output differs from `expected`.
export async function assertOutput(
	source,
	expected,
	{ targets = ["both", "wasm"], natives = [true], stdlibRoot, files = {} } = {},
) {
	return withTempDir({ ...files, "main.go": source }, async (dir) => {
		for (const n of natives) {
			for (const target of targets) {
				const got = await runProgramInDir(dir, {
					target,
					natives: n,
					stdlibRoot,
				});
				if (got === expected) continue;
				throw new Error(
					`${TARGET_LABELS[target]} (natives ${n ? "on" : "off"}) output differs from real Go at ${firstDiff(expected, got)}`,
				);
			}
		}
	});
}

export async function compileHybridProgram(source, options = {}) {
	return {
		js: await runProgram(source, { ...options, target: "both" }),
		wasm: await runProgram(source, { ...options, target: "wasm" }),
	};
}

// `both` (JS side) and `wasm` against the text real Go printed.
export const assertProgramOutput = (source, expected) =>
	assertOutput(source, expected);

// JS and WASM, each with natives on and off.
export const assertFourWay = (source, expected, options = {}) =>
	assertOutput(source, expected, { ...options, natives: [true, false] });

// `assertProgramOutput` plus the same program as a plain `js` package.
export const assertAllTargetsOutput = (source, expected) =>
	assertOutput(source, expected, { targets: ["both", "wasm", "js"] });

// A program only the JS side of a `both` package is expected to run.
export const assertJsProgramOutput = (source, expected) =>
	assertOutput(source, expected, { targets: ["both"] });

// A `js` package and the JS side of a `both` package.
export const assertJsTargetsOutput = (source, expected) =>
	assertOutput(source, expected, { targets: ["js", "both"] });

// A program only the WASM backend can run the way Go does.
export const assertWasmProgramOutput = (source, expected) =>
	assertOutput(source, expected, { targets: ["wasm"] });

// Compiles a multi-case Go program lazily on first execution across `targets`
// × `natives`, returning `async (fnName, expected)` that asserts stdout parity
// for each exported zero-arg `Case*` function in isolation.
export function lazyOutputSuite(
	source,
	{
		targets = ["both", "wasm", "js"],
		natives = [true],
		stdlibRoot,
		files = {},
		exports,
	} = {},
) {
	const exportNames = [
		...new Set(
			exports ??
				[...source.matchAll(/^func\s+([A-Z]\w*)\s*\(\s*\)/gm)].map((m) => m[1]),
		),
	];
	if (exportNames.length === 0) {
		throw new Error("lazyOutputSuite requires at least one exported function");
	}
	let runners = null;
	return async function runCase(fnName, expected) {
		if (!runners) {
			runners = withTempDir({ ...files, "main.go": source }, (dir) => {
				const built = [];
				for (const n of natives) {
					for (const target of targets) {
						let res;
						try {
							res = compileFiles([join(dir, "main.go")], {
								forceTarget: target,
								natives: n,
								jsRoots: exportNames,
								...(stdlibRoot && { stdlibRoot }),
							});
						} catch (e) {
							throw new Error(`${target} compile failed:\n${e.message}`);
						}
						built.push({
							target,
							natives: n,
							invoke: compileModuleRunner(res.js, {
								wasm: res.wasm ?? null,
								exports: exportNames,
							}),
						});
					}
				}
				return built;
			});
		}
		for (const { target, natives: n, invoke } of runners) {
			const { out: got } = await invoke(fnName);
			if (typeof expected === "function") {
				expected(got, { target, natives: n });
				continue;
			}
			if (got === expected) continue;
			throw new Error(
				`${TARGET_LABELS[target]} (natives ${n ? "on" : "off"}) output differs from real Go at ${firstDiff(expected, got)}`,
			);
		}
	};
}

export const lazyAllTargetsSuite = (source, options = {}) =>
	lazyOutputSuite(source, { ...options, targets: ["both", "wasm", "js"] });

export const lazyProgramSuite = (source, options = {}) =>
	lazyOutputSuite(source, { ...options, targets: ["both", "wasm"] });

// ── Test harness ─────────────────────────────────────────────

let passed = 0,
	failed = 0,
	skipped = 0,
	selected = 0;
const failures = [];
const seenTestNames = new Set();
// Tail of the chain of queued tests, and how many of them have not finished.
let tail = Promise.resolve();
let outstanding = 0;
let summarized = false;
let exitHookInstalled = false;

// Output is written in registration order: sync results print immediately,
// but once an async test is queued, later results wait for it to settle.
const slots = [];
let flushed = 0;

function flush() {
	while (flushed < slots.length && slots[flushed] !== null) {
		process.stdout.write(slots[flushed++]);
	}
}

function reserveSlot() {
	return slots.push(null) - 1;
}

function fillSlot(i, text) {
	slots[i] = text;
	flush();
}

// TEST_QUIET (run.js --quiet) hides passing tests and section titles; failures
// and the summary still print.
const quiet = () => Boolean(process.env.TEST_QUIET);

function reportPass(slot, name) {
	passed++;
	fillSlot(slot, quiet() ? "" : `  \x1b[32m✓\x1b[0m ${name}\n`);
}

function reportFail(slot, name, e) {
	const message = e?.message ?? String(e);
	failures.push({ name, error: message });
	failed++;
	fillSlot(
		slot,
		`  \x1b[31m✗\x1b[0m ${name}\n    ${message.split("\n").join("\n    ")}\n`,
	);
}

// One test gets 30 s: its timer starts when it starts, and tests in a file run
// one at a time, so the time spent waiting for other tests never counts. A
// whole file gets 300 s. Both knobs are read per call: run.js sets TEST_GREP
// after this module has already been imported.
export const DEFAULT_TEST_TIMEOUT_MS = 30_000;
export const DEFAULT_FILE_TIMEOUT_MS = 300_000;

const envMs = (name, fallback) => {
	const n = Number(process.env[name]);
	return n > 0 ? n : fallback;
};

export const testTimeoutMs = () =>
	envMs("TEST_TIMEOUT_MS", DEFAULT_TEST_TIMEOUT_MS);
export const fileTimeoutMs = () =>
	envMs("TEST_FILE_TIMEOUT_MS", DEFAULT_FILE_TIMEOUT_MS);

function matchesGrep(name) {
	const grep = process.env.TEST_GREP;
	return !grep || new RegExp(grep).test(name);
}

// A file run directly (no run.js, no footer) still reports and sets the exit
// code once the event loop drains. A file that already printed its summary
// only gets the exit code; one loaded by run.js is left alone.
function installExitHook() {
	if (exitHookInstalled || !isMainThread) return;
	exitHookInstalled = true;
	process.on("beforeExit", () => {
		if (globalThis.__GOFRONT_TEST_RUNNER) return;
		if (summarized) {
			flushRecordedSnapshot();
			if (failed > 0) process.exitCode = 1;
			return;
		}
		return summarize().then((n) => {
			flushRecordedSnapshot();
			process.exitCode = n > 0 ? 1 : 0;
		});
	});
}

// ── Fast-tier selection (TEST_SELECT) ────────────────────────
//
// run.js --fast points TEST_SELECT at the committed manifest
// (test/unit/fast-tier.json) and schedules only its files.  test() then runs
// exactly the manifest's tests for the current file and counts the rest as
// skipped; the `selected` stat tells run.js how many entries matched, so it
// can report stale ones.

let selection = null;
let selectionRead = false;

function selectionMap() {
	if (selectionRead) return selection;
	selectionRead = true;
	const path = process.env.TEST_SELECT;
	if (!path) return null;
	selection = new Map(
		Object.entries(JSON.parse(readFileSync(path, "utf8")).tests).map(
			([file, names]) => [file, new Set(names)],
		),
	);
	return selection;
}

// ── Per-test src/ line coverage (TEST_COVERAGE_OUT) ─────────────
//
// scripts/gen-fast-tier.js runs the suite with TEST_COVERAGE_OUT set and
// collects one JSONL record per test.  The session opens lazily on the first
// test() call, so the run.js orchestrator (which never registers tests) never
// opens one; worker threads and direct file runs each get their own.

let coverage = null;
let coverageOff = false;

function coverageSession() {
	if (coverage || coverageOff) return coverage;
	const out = process.env.TEST_COVERAGE_OUT;
	if (!out) {
		coverageOff = true;
		return null;
	}
	mkdirSync(out, { recursive: true });
	coverage = startCoverage();
	return coverage;
}

// The test file a record names: run.js and worker.js set __GOFRONT_TEST_FILE
// (a "./"-relative path under test/unit); a direct file run falls back to
// argv[1].
function currentTestFile() {
	if (globalThis.__GOFRONT_TEST_FILE) return globalThis.__GOFRONT_TEST_FILE;
	const argv1 = process.argv[1];
	if (!argv1) return "./unknown.test.js";
	const rel = relative(__dirname, resolve(argv1)).split("\\").join("/");
	return rel.startsWith("..") ? `./${basename(argv1)}` : `./${rel}`;
}

function recordCoverage(name, ok, ms) {
	try {
		const rec = {
			file: currentTestFile(),
			name,
			ms: Math.round(ms * 100) / 100,
			ok,
			lines: takeLines(),
		};
		appendFileSync(
			join(process.env.TEST_COVERAGE_OUT, `${process.pid}-${threadId}.jsonl`),
			`${JSON.stringify(rec)}\n`,
		);
	} catch {
		// A broken recorder must never fail the test it measures.
	}
}

// Runs one test body now. A synchronous test reports at once and returns
// undefined; an async one returns a promise that settles once it has reported.
// Its timeout starts here, when `fn` starts.
function runTest(slot, name, fn) {
	currentTestName = name;
	const recording = coverageSession();
	if (recording) discardCoverage();
	const t0 = performance.now();
	let result;
	try {
		result = fn();
	} catch (e) {
		currentTestName = TOP_LEVEL_TEST;
		if (recording) recordCoverage(name, false, performance.now() - t0);
		reportFail(slot, name, e);
		return undefined;
	}
	if (!(result && typeof result.then === "function")) {
		currentTestName = TOP_LEVEL_TEST;
		if (recording) recordCoverage(name, true, performance.now() - t0);
		reportPass(slot, name);
		return undefined;
	}
	const ms = testTimeoutMs();
	return new Promise((done) => {
		// The slot is filled once: a timed-out test that settles later must not
		// be counted again.
		let settled = false;
		const settle = (report) => {
			if (settled) return;
			settled = true;
			currentTestName = TOP_LEVEL_TEST;
			clearTimeout(timer);
			report();
			done();
		};
		const timer = setTimeout(
			() =>
				settle(() => {
					if (recording) recordCoverage(name, false, performance.now() - t0);
					reportFail(slot, name, new Error(`timed out after ${ms}ms`));
				}),
			ms,
		);
		result.then(
			() =>
				settle(() => {
					if (recording) recordCoverage(name, true, performance.now() - t0);
					reportPass(slot, name);
				}),
			(e) =>
				settle(() => {
					if (recording) recordCoverage(name, false, performance.now() - t0);
					reportFail(slot, name, e);
				}),
		);
	});
}

// Tests run one at a time. While no async test is outstanding a test runs at
// registration, so a file of sync tests behaves as before; once one is, every
// later test waits its turn behind it.
// The Go toolchain the Go-backed fuzz tests judge their baselines with.
// Under GOFRONT_REQUIRE_GO=1 a missing `go` registers one failing test that
// names the toolchain, so CI never hides it; without the variable the
// Go-backed tests register nothing, as they always have.
export function requireGo() {
	if (spawnSync("go", ["version"]).status === 0) return true;
	if (process.env.GOFRONT_REQUIRE_GO === "1") {
		test("the Go toolchain is installed", () => {
			assert(
				false,
				"Go toolchain required: `go` is not on PATH (GOFRONT_REQUIRE_GO=1); install Go, or run without the variable to skip the Go-backed tests",
			);
		});
	}
	return false;
}

export function test(name, fn) {
	installExitHook();
	if (seenTestNames.has(name)) {
		throw new Error(`duplicate test name in file: ${JSON.stringify(name)}`);
	}
	seenTestNames.add(name);
	const select = selectionMap();
	if (select) {
		const names = select.get(currentTestFile());
		if (!names?.has(name)) {
			skipped++;
			return;
		}
		selected++;
	}
	if (!matchesGrep(name)) {
		skipped++;
		return;
	}
	const slot = reserveSlot();
	if (outstanding === 0) {
		const running = runTest(slot, name, fn);
		if (!running) return;
		outstanding++;
		tail = running.then(finishOne);
		return;
	}
	outstanding++;
	tail = tail.then(() => runTest(slot, name, fn)).then(finishOne);
}

function finishOne() {
	outstanding--;
}

export function section(title) {
	fillSlot(reserveSlot(), quiet() ? "" : `\n\x1b[1m── ${title}\x1b[0m\n`);
}

export function assert(cond, msg) {
	if (!cond) throw new Error(msg ?? "assertion failed");
}

export function assertEqual(actual, expected) {
	if (typeof actual === "bigint" && typeof expected === "number") {
		if (actual === BigInt(expected)) return;
	} else if (typeof actual === "number" && typeof expected === "bigint") {
		if (BigInt(actual) === expected) return;
	}
	if (actual !== expected) {
		const fmt = (v) => (typeof v === "bigint" ? `${v}n` : JSON.stringify(v));
		throw new Error(`expected ${fmt(expected)}, got ${fmt(actual)}`);
	}
}

export function assertContains(haystack, needle) {
	if (!haystack.includes(needle))
		throw new Error(
			`expected output to contain ${JSON.stringify(needle)}\ngot: ${JSON.stringify(haystack)}`,
		);
}

export function assertThrows(fn, substring) {
	let threw = false;
	let msg = "";
	try {
		fn();
	} catch (e) {
		threw = true;
		msg = e.message ?? String(e);
	}
	if (!threw) throw new Error("expected function to throw, but it did not");
	if (substring) {
		const matches =
			substring instanceof RegExp
				? substring.test(msg)
				: msg.includes(substring);
		if (!matches) {
			throw new Error(
				`expected error containing ${String(substring)}\ngot: ${JSON.stringify(msg)}`,
			);
		}
	}
}

export async function assertRejects(fn, substring) {
	let threw = false;
	let msg = "";
	try {
		await fn();
	} catch (e) {
		threw = true;
		msg = e.message ?? String(e);
	}
	if (!threw) throw new Error("expected function to reject, but it did not");
	if (substring) {
		const matches =
			substring instanceof RegExp
				? substring.test(msg)
				: msg.includes(substring);
		if (!matches) {
			throw new Error(
				`expected error containing ${String(substring)}\ngot: ${JSON.stringify(msg)}`,
			);
		}
	}
}

export function assertErrorContains(errors, needle) {
	const msgs = errors.map((e) => e.message).join("\n");
	if (!msgs.includes(needle))
		throw new Error(
			`expected error containing ${JSON.stringify(needle)}\ngot: ${JSON.stringify(msgs)}`,
		);
}

export async function waitForPending() {
	// A test registered while the chain drains extends it.
	let seen;
	do {
		seen = tail;
		await seen;
	} while (seen !== tail);
	flush();
}

export function resetTestStats() {
	passed = 0;
	failed = 0;
	skipped = 0;
	selected = 0;
	failures.length = 0;
	seenTestNames.clear();
	tail = Promise.resolve();
	outstanding = 0;
	slots.length = 0;
	flushed = 0;
}

export function getTestStats() {
	return { passed, failed, skipped, selected, failures: [...failures] };
}

export async function summarize() {
	summarized = true;
	await waitForPending();
	const total = passed + failed;
	process.stdout.write(`\n${total} tests: \x1b[32m${passed} passed\x1b[0m`);
	if (failed > 0) {
		process.stdout.write(`, \x1b[31m${failed} failed\x1b[0m`);
		if (skipped > 0) process.stdout.write(`, ${skipped} skipped`);
		process.stdout.write("\n\nFailed tests:\n");
		for (const f of failures) process.stdout.write(`  • ${f.name}\n`);
	}
	if (failed === 0 && skipped > 0) {
		process.stdout.write(`, ${skipped} skipped`);
	}
	process.stdout.write("\n");
	// A direct file run may exit through process.exit() right here, which never
	// fires beforeExit; flush before handing the exit code back.
	flushRecordedSnapshot();
	return failed;
}
