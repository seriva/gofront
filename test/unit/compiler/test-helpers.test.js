// GoFront test suite — the unit-test helpers themselves

import { spawnSync } from "node:child_process";
import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import {
	CompileError,
	clearParseCache,
	compileDir,
	compileWasm as compileWasmFromSource,
	gwFilesIn,
	parseCacheSize,
	resetPackageCache,
} from "../../../src/compiler.js";
import {
	defaultPackageCache,
	evictPackageUnitsUnder,
} from "../../../src/link/package-cache.js";
import { evictParseCacheUnder } from "../../../src/link/parse-cache.js";
import {
	evictStdlibTargetsUnder,
	stdlibIsJsOnly,
} from "../../../src/link/stdlib.js";
import {
	assert,
	assertContains,
	assertEqual,
	assertErrorContains,
	assertRejects,
	assertThrows,
	compile,
	compileDts,
	compileHybridProject,
	compileWasm,
	evalGeneratedModule,
	FIXTURES,
	firstDiff,
	Lexer,
	lazyAllTargetsSuite,
	lazyHybridProjectSuite,
	lazyProgramSuite,
	Parser,
	test as registerTest,
	runProgram,
	section,
	toCompileResult,
	withTempDir,
} from "../helpers.js";

// The tests here assert on process-wide caches, so the async ones run one
// after another instead of interleaving.
let tail = Promise.resolve();
function test(name, fn) {
	if (fn.constructor.name !== "AsyncFunction") return registerTest(name, fn);
	return registerTest(name, () => {
		const run = tail.then(fn);
		tail = run.catch(() => {});
		return run;
	});
}

// A temp dir that, unlike `withTempDir`, evicts nothing on cleanup.
function withRawDir(files, fn) {
	const dir = mkdtempSync(join(tmpdir(), "gofront-raw-"));
	try {
		for (const [rel, content] of Object.entries(files)) {
			mkdirSync(dirname(join(dir, rel)), { recursive: true });
			writeFileSync(join(dir, rel), content);
		}
		return fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

// Keys of `map` at or below `dir` (key forms: path, `path\0…`).
function keysUnder(map, dir) {
	return [...map.keys()].filter((k) => k.startsWith(dir));
}

section("compile() on the production path");

test("a type error comes back in errors with the fixture basename", () => {
	const { errors } = compile('package main\nfunc main() { var x int = "s" }', {
		fromFile: join(FIXTURES, "type_alias_test.go"),
	});
	assertContains(errors[0]?.message ?? "", "type_alias_test.go");
});

test("a parse error comes back in errors instead of throwing", () => {
	const { js, errors } = compile("package main\nfunc main() { goto }");
	assertEqual(js, null);
	assertErrorContains(errors, "expected");
});

test("warnings are returned", () => {
	const { warnings } = compile(
		"package main\nfunc main() {\n\tvar x int = 9007199254740993\n\t_ = x\n}\n",
		{ target: "js" },
	);
	assert(
		warnings.some((w) => w.includes("2^53") || w.includes("precision")),
		`warnings: ${warnings.join("|")}`,
	);
});

section("toCompileResult");

test("a CompileError becomes errors", () => {
	const { res, errors } = toCompileResult(() => {
		throw new CompileError([new Error("boom")]);
	});
	assertEqual(res, null);
	assertEqual(errors.length, 1);
	assertEqual(errors[0].message, "boom");
});

test("a non-CompileError exception propagates", () => {
	assertThrows(
		() =>
			toCompileResult(() => {
				throw new TypeError("crash");
			}),
		"crash",
	);
});

section("firstDiff and runProgram");

test("firstDiff names the first differing line", () => {
	assertEqual(firstDiff("a\nb", "a\nc"), 'line 2: want "b", got "c"');
});

test("firstDiff reports <EOF> on a length mismatch", () => {
	assertEqual(firstDiff("a\nb", "a"), 'line 2: want "b", got "<EOF>"');
	assertEqual(firstDiff("a", "a\nb"), 'line 2: want "<EOF>", got "b"');
});

const HELLO = 'package main\n\nfunc main() { println("hello") }\n';

for (const target of ["js", "both", "wasm"]) {
	test(`runProgram returns stdout for target ${target}`, async () => {
		assertEqual(await runProgram(HELLO, { target }), "hello\n");
	});
}

section("temp-dir eviction hooks");

const STD_PKG = "package strutil\n\nfunc Up(s string) string { return s }\n";
const APP_SRC =
	'package main\n\nimport "strutil"\n\nfunc main() { println(strutil.Up("a")) }\n';

test("evictParseCacheUnder, evictPackageUnitsUnder and evictStdlibTargetsUnder clear a temp project and its stdlibRoot", () => {
	clearParseCache();
	resetPackageCache();
	withRawDir(
		{ "app/main.go": APP_SRC, "std/strutil/strutil.go": STD_PKG },
		(dir) => {
			compileDir(join(dir, "app"), { stdlibRoot: join(dir, "std") });
			assert(parseCacheSize() > 0, "the compile cached the app file");
			assert(
				[...defaultPackageCache.stdlibTables.keys()].some((k) =>
					k.startsWith(dir),
				),
				"the compile built a table for the temp stdlibRoot",
			);
			evictParseCacheUnder(dir);
			evictPackageUnitsUnder(dir);
			evictStdlibTargetsUnder(dir);
			assertEqual(parseCacheSize(), 0);
			assertEqual(keysUnder(defaultPackageCache.units, dir).length, 0);
			assertEqual(keysUnder(defaultPackageCache.stats.packages, dir).length, 0);
			assertEqual(keysUnder(defaultPackageCache.stdlibTables, dir).length, 0);
			// A second compile of the same stdlibRoot still works after eviction.
			const second = compileDir(join(dir, "app"), {
				stdlibRoot: join(dir, "std"),
			});
			assert(second.js.length > 0, "second compile produced output");
		},
	);
});

// How many files the target check of the stdlib package in `dir` reads.
function targetReads(dir) {
	const original = fs.readFileSync;
	let reads = 0;
	fs.readFileSync = (...args) => {
		reads++;
		return original(...args);
	};
	syncBuiltinESMExports();
	try {
		stdlibIsJsOnly(dir, { gwFilesIn });
	} finally {
		fs.readFileSync = original;
		syncBuiltinESMExports();
	}
	return reads;
}

test("evictStdlibTargetsUnder drops a package read through a relative stdlibRoot", () => {
	withRawDir({ "std/strutil/strutil.go": STD_PKG }, (dir) => {
		const relRoot = relative(process.cwd(), join(dir, "std"));
		const pkg = join(relRoot, "strutil");
		assertEqual(targetReads(pkg), 1);
		assertEqual(targetReads(pkg), 0, "the second check is memoised");
		evictStdlibTargetsUnder(dir);
		assertEqual(targetReads(pkg), 1, "an absolute dir evicts the entry");
		evictStdlibTargetsUnder(relRoot);
		assertEqual(targetReads(pkg), 1, "a relative dir evicts the entry");
		evictStdlibTargetsUnder(dir);
	});
});

test("eviction leaves the bundled stdlib table and fixture units alone", () => {
	resetPackageCache();
	compile("package main\nfunc main() { println(1) }\n");
	const before = keysUnder(defaultPackageCache.units, FIXTURES).length;
	assert(before > 0, "compile() stored a fixtures unit");
	defaultPackageCache.stdlibFor(undefined).set("k", 1);
	evictPackageUnitsUnder(tmpdir());
	evictParseCacheUnder(tmpdir());
	assertEqual(keysUnder(defaultPackageCache.units, FIXTURES).length, before);
	assert(defaultPackageCache.stdlibTables.has(""), "bundled table kept");
});

section("temp-compile helpers evict what they cached");

// Entries of every process-wide path-keyed cache under the OS temp dir.
function tempCacheKeys() {
	const t = tmpdir();
	return [
		...keysUnder(defaultPackageCache.units, t),
		...keysUnder(defaultPackageCache.stats.packages, t),
		...keysUnder(defaultPackageCache.stdlibTables, t),
	];
}

function assertNoTempEntries(what) {
	assertEqual(parseCacheSize(), 0);
	const keys = tempCacheKeys();
	assert(keys.length === 0, `${what} left cache keys: ${keys.join(", ")}`);
}

const cold = () => {
	clearParseCache();
	resetPackageCache();
};

for (const target of ["both", "wasm"]) {
	test(`runProgram (${target}) leaves no temp entries in the caches`, async () => {
		cold();
		await runProgram(HELLO, { target });
		assertNoTempEntries(`runProgram ${target}`);
	});
}

test("compileDts leaves no temp entries in the caches", () => {
	cold();
	const { errors } = compileDts(
		"export declare function f(): number;\n",
		'package main\n\nimport "js:./types.d.ts"\n\nfunc main() {}\n',
	);
	assertEqual(errors.length, 0);
	assertNoTempEntries("compileDts");
});

test("compileHybridProject leaves no temp entries in the caches", async () => {
	cold();
	await compileHybridProject({ "main.go": HELLO });
	assertNoTempEntries("compileHybridProject");
});

test("a withTempDir callback that compiles leaves no temp entries", () => {
	cold();
	withTempDir({ "main.go": HELLO }, (dir) => {
		compileDir(dir);
	});
	assertNoTempEntries("withTempDir");
});

test("a withTempDir callback with a temp stdlibRoot leaves no temp entries", () => {
	cold();
	withTempDir(
		{ "app/main.go": APP_SRC, "std/strutil/strutil.go": STD_PKG },
		(dir) => {
			compileDir(join(dir, "app"), { stdlibRoot: join(dir, "std") });
		},
	);
	assertNoTempEntries("withTempDir stdlibRoot");
});

test("an async withTempDir callback evicts after it settles", async () => {
	cold();
	await withTempDir({ "main.go": HELLO }, async (dir) => {
		await Promise.resolve();
		compileDir(dir);
	});
	assertNoTempEntries("async withTempDir");
});

test("compile() keeps its single fixtures unit and evicts nothing there", () => {
	cold();
	compile(HELLO);
	const first = keysUnder(defaultPackageCache.units, FIXTURES).length;
	assert(first > 0, "compile() stored a fixtures unit");
	compile(HELLO);
	assertEqual(keysUnder(defaultPackageCache.units, FIXTURES).length, first);
	assertNoTempEntries("compile");
});

section("compileWasm parses once");

const WASM_SRC =
	"package main\n\nfunc Add(a int32, b int32) int32 { return a + b }\n";

// Runs `fn` and returns how many times a `Parser` parsed during it.
function countParses(fn) {
	const original = Parser.prototype.parse;
	let n = 0;
	Parser.prototype.parse = function (...args) {
		n++;
		return original.apply(this, args);
	};
	try {
		fn();
	} finally {
		Parser.prototype.parse = original;
	}
	return n;
}

test("the compileWasm helper parses a single-file source once", () => {
	assertEqual(
		countParses(() => compileWasm(WASM_SRC)),
		1,
	);
});

test("compileWasm with a pre-parsed ast parses nothing and matches the source path", () => {
	const ast = new Parser(
		new Lexer(WASM_SRC, "main.go").tokenize(),
		"main.go",
		WASM_SRC,
	).parse();
	let given;
	const parses = countParses(() => {
		given = compileWasmFromSource(WASM_SRC, { ast });
	});
	assertEqual(parses, 0);
	const plain = compileWasmFromSource(WASM_SRC);
	assertEqual(given.errors.length, 0);
	assertEqual(Buffer.from(given.wasm).equals(Buffer.from(plain.wasm)), true);
});

test("the ast option is not forwarded into the wasm module options", () => {
	const ast = new Parser(
		new Lexer(WASM_SRC, "main.go").tokenize(),
		"main.go",
		WASM_SRC,
	).parse();
	const res = compileWasmFromSource(WASM_SRC, { ast, emitWat: true });
	assertEqual(res.errors.length, 0);
	assert(typeof res.wat === "string", "emitWat still reaches the backend");
});

test("a diagnostic keeps the filename the helper parsed under", () => {
	const { errors } = compileWasm(
		'package main\nfunc F() int32 { return "s" }',
		{
			filename: "named.go",
		},
	);
	assertContains(errors[0]?.message ?? "", "named.go");
});

section("generated programs run in memory");

// Paths of every `.mjs` file written while `fn` runs.
async function mjsWritesDuring(fn) {
	const original = fs.writeFileSync;
	const written = [];
	fs.writeFileSync = (path, ...rest) => {
		if (String(path).endsWith(".mjs")) written.push(String(path));
		return original(path, ...rest);
	};
	syncBuiltinESMExports();
	try {
		await fn();
	} finally {
		fs.writeFileSync = original;
		syncBuiltinESMExports();
	}
	return written;
}

const MIXED_OUTPUT = `package main

import "fmt"

func main() {
	fmt.Println("first")
	println("second")
	fmt.Print("third")
}
`;

test("runProgram runs js, both and wasm without a bundle file or a global", async () => {
	const written = await mjsWritesDuring(async () => {
		for (const target of ["js", "both", "wasm"])
			assertEqual(
				await runProgram(MIXED_OUTPUT, { target }),
				"first\nsecond\nthird",
			);
	});
	assertEqual(written.length, 0);
	assertEqual(globalThis.__GOFRONT_WASM_BYTES, undefined);
	assertEqual(globalThis.__gofrontProgramSinks, undefined);
});

test("evalGeneratedModule keeps strict mode", async () => {
	let message = "";
	try {
		await evalGeneratedModule("undeclaredName = 1;");
	} catch (e) {
		message = String(e);
	}
	assertContains(message, "undeclaredName");
});

test("evalGeneratedModule collects console and process output in order", async () => {
	const { out, lines } = await evalGeneratedModule(
		'console.log("a", 1);\nprocess.stdout.write("b\\nc");\nconsole.log("d");',
	);
	assertEqual(out, "a 1\nb\ncd\n");
	assertEqual(lines.join("|"), "a 1|b|cd");
});

test("evalGeneratedModule keeps a trailing partial line open for later output", async () => {
	const m = await evalGeneratedModule(
		'process.stdout.write("head");\nexport function after() { process.stdout.write("after\\nx"); }\nexport function log() { console.log("y"); }',
		{ exports: ["after", "log"] },
	);
	assertEqual(m.lines.join("|"), "head");
	m.exports.after();
	assertEqual(m.out, "headafter\nx");
	assertEqual(m.lines.join("|"), "headafter|x");
	m.exports.log();
	assertEqual(m.out, "headafter\nxy\n");
	assertEqual(m.lines.join("|"), "headafter|xy");
});

test("evalGeneratedModule does not write globalThis", async () => {
	await evalGeneratedModule("var leaked = 1; function leakedFn() {}", {
		wasm: new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]),
	});
	assertEqual(globalThis.leaked, undefined);
	assertEqual(globalThis.leakedFn, undefined);
	assertEqual(globalThis.__GOFRONT_WASM_BYTES, undefined);
});

test("evalGeneratedModule rejects invalid wasm bytes", async () => {
	let failed = false;
	try {
		await evalGeneratedModule("", { wasm: new Uint8Array([1, 2, 3]) });
	} catch {
		failed = true;
	}
	assert(failed, "invalid wasm must be rejected");
});

test("compileHybridProject writes no bundle and its exports still log after load", async () => {
	let res;
	const written = await mjsWritesDuring(async () => {
		res = await compileHybridProject(
			{
				"calc/calc.go":
					"//gofront:target wasm\npackage calc\n\nfunc Add(a int32, b int32) int32 { return a + b }\n",
				"main.go": `package main

import "./calc"

func Run() { println("sum", calc.Add(2, 3)) }

func main() { println("loaded") }
`,
			},
			{ exports: ["Run"] },
		);
	});
	assertEqual(written.length, 0);
	assertEqual(globalThis.__GOFRONT_WASM_BYTES, undefined);
	assertEqual(res.lines.join("|"), "loaded");
	res.mod.Run();
	assertEqual(res.lines.join("|"), "loaded|sum 5");
});

section("lazy output suites and duplicate test guard");

test("lazyAllTargetsSuite skips compilation until first call", () => {
	// Invalid Go syntax would fail immediately if compiled eagerly.
	const runInvalid = lazyAllTargetsSuite("package main\nfunc Broken() { = }\n");
	assertEqual(typeof runInvalid, "function");
});

test("lazyAllTargetsSuite runs isolated cases, flushes Print, and names target on diff", async () => {
	const run = lazyAllTargetsSuite(`package main

import "fmt"

type box struct { n int }

func CaseOne() {
	b := box{n: 10}
	fmt.Println(b)
}

func CaseTwo() {
	fmt.Print("partial")
}

func main() {}
`);
	await run("CaseOne", "{10}\n");
	await run("CaseTwo", "partial");
	await run("CaseOne", (got, { target, natives }) => {
		assertEqual(got, "{10}\n");
		assertEqual(natives, true);
		assert(["js", "both", "wasm"].includes(target));
	});
	await assertRejects(
		() => run("CaseOne", "wrong\n"),
		/js \(natives on\) output differs from real Go/,
	);
});

test("lazyProgramSuite supports custom exports across both and wasm", async () => {
	const run = lazyProgramSuite(
		`package main

func Custom() { println(42) }
func main() {}
`,
		{ exports: ["Custom"] },
	);
	await run("Custom", "42\n");
});

test("lazyHybridProjectSuite compiles lazily and runs isolated hybrid calls", async () => {
	const lazyInvalid = lazyHybridProjectSuite({
		"main.go": "package main\nfunc Broken() { = }\n",
	});
	assertEqual(typeof lazyInvalid, "function");

	const suite = lazyHybridProjectSuite({
		"calc/calc.go":
			"//gofront:target wasm\npackage calc\n\nfunc Add(a int32, b int32) int32 { return a + b }\n",
		"main.go": `package main

import "./calc"

func CaseSum(x int32, y int32) int32 {
	r := calc.Add(x, y)
	println("sum", r)
	return r
}

func CaseOther() string {
	println("other")
	return "ok"
}

func main() {}
`,
	});
	const a = await suite("CaseSum", 4, 5);
	assertEqual(a.result, 9);
	assertEqual(a.lines.join("|"), "sum 9");
	assertEqual(a.out, "sum 9\n");
	assert(a.wasm instanceof Uint8Array && a.wasm.length > 0);
	assertEqual(typeof a.js, "string");

	const b = await suite("CaseOther");
	assertEqual(b.result, "ok");
	assertEqual(b.lines.join("|"), "other");
});

test("test() rejects duplicate test names within the same file", () => {
	const res = spawnSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`import { test } from ${JSON.stringify(new URL("../helpers.js", import.meta.url).href)};
globalThis.__GOFRONT_TEST_RUNNER = true;
test("same name", () => {});
test("same name", () => {});`,
		],
		{ encoding: "utf8" },
	);
	assertEqual(res.status !== 0, true);
	assertContains(res.stderr, "duplicate test name in file");
});
