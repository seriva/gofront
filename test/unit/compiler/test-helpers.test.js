// GoFront test suite — the unit-test helpers themselves

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	CompileError,
	clearParseCache,
	compileDir,
	parseCacheSize,
	resetPackageCache,
} from "../../../src/compiler.js";
import {
	defaultPackageCache,
	evictPackageUnitsUnder,
} from "../../../src/link/package-cache.js";
import { evictParseCacheUnder } from "../../../src/link/parse-cache.js";
import { evictStdlibTargetsUnder } from "../../../src/link/stdlib.js";
import {
	assert,
	assertContains,
	assertEqual,
	assertErrorContains,
	assertThrows,
	compile,
	FIXTURES,
	firstDiff,
	runProgram,
	section,
	test,
	toCompileResult,
} from "../helpers.js";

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
