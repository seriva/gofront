// GoFront test suite — bundle size budget logic (test/perf/bundle-size.js)

import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compileFiles } from "../../../src/compiler.js";
import {
	caseNames,
	ceilingsFor,
	checkBudgets,
	checkedSize,
	measureAll,
	selfCheck,
} from "../../perf/bundle-size.js";
import {
	assert,
	assertContains,
	assertEqual,
	assertRejects,
	ROOT,
	section,
	test,
	withTempDir,
} from "../helpers.js";

section("Bundle size budgets");

test("a size within its ceiling passes", () => {
	assertEqual(checkBudgets({ a: 100 }, { a: 100 }).length, 0);
});

test("a size over its ceiling reports old and new bytes", () => {
	const problems = checkBudgets({ a: 101 }, { a: 100 });
	assertEqual(problems.length, 1);
	assertContains(problems[0], "a: 101 B exceeds its ceiling of 100 B (+1 B)");
});

test("a fixture without a ceiling is reported", () => {
	const problems = checkBudgets({ a: 1, b: 2 }, { a: 1 });
	assertEqual(problems.length, 1);
	assertContains(problems[0], "b: no ceiling");
});

test("a ceiling without a fixture is reported", () => {
	const problems = checkBudgets({ a: 1 }, { a: 1, gone: 5 });
	assertEqual(problems.length, 1);
	assertContains(problems[0], "gone: ceiling has no fixture");
});

test("ceilings are the measured size plus 5 percent, rounded up", () => {
	assertEqual(ceilingsFor({ a: 100, b: 1001 }).a, 105);
	assertEqual(ceilingsFor({ a: 100, b: 1001 }).b, 1052);
});

test("the baseline file has a ceiling for every fixture and example", () => {
	const baseline = JSON.parse(
		readFileSync(join(ROOT, "test/perf/bundle-size.baseline.json"), "utf8"),
	);
	assertEqual(
		Object.keys(baseline).sort().join(","),
		caseNames().sort().join(","),
	);
	for (const [name, ceiling] of Object.entries(baseline)) {
		assert(Number.isInteger(ceiling) && ceiling > 0, `${name} ceiling`);
	}
});

test("checkedSize returns the app.js size of a valid bundle", () => {
	withTempDir(
		{ "app.js": "export const a = 1;\n", "note.txt": "not js" },
		(dir) => {
			assertEqual(checkedSize(dir), "export const a = 1;\n".length);
		},
	);
});

test("checkedSize throws naming the file for a syntactically invalid bundle", () => {
	withTempDir({ "app.js": "const a=0 b00000000;\n" }, (dir) => {
		let thrown = null;
		try {
			checkedSize(dir);
		} catch (e) {
			thrown = e;
		}
		assert(thrown, "checkedSize should throw for an invalid bundle");
		assertContains(thrown.message, join(dir, "app.js"));
		assertContains(thrown.message, "SyntaxError");
		assertContains(thrown.message, "b00000000");
	});
});

test("checkedSize parse-checks every .js file in the bundle, not just app.js", () => {
	withTempDir(
		{ "app.js": "export const a = 1;\n", "chunk.js": "a = = 1;\n" },
		(dir) => {
			let thrown = null;
			try {
				checkedSize(dir);
			} catch (e) {
				thrown = e;
			}
			assert(thrown, "checkedSize should throw for an invalid chunk");
			assertContains(thrown.message, join(dir, "chunk.js"));
		},
	);
});

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

test("measureAll returns every case and never exceeds the concurrency", async () => {
	let running = 0;
	let peak = 0;
	const cases = ["a", "b", "c", "d", "e"].map((name, i) => ({
		name,
		measure: async () => {
			running++;
			peak = Math.max(peak, running);
			await delay(10);
			running--;
			return i + 1;
		},
	}));
	const sizes = await measureAll({ cases, concurrency: 2 });
	assertEqual(JSON.stringify(sizes), '{"a":1,"b":2,"c":3,"d":4,"e":5}');
	assertEqual(peak, 2);
});

test("measureAll removes every temp dir even when a measurer throws", async () => {
	const dirs = [];
	const cases = ["ok1", "bad", "ok2"].map((name) => ({
		name,
		measure: async (tmp) => {
			dirs.push(tmp);
			assert(existsSync(tmp), "temp dir exists while measuring");
			if (name === "bad") throw new Error("boom");
			return 1;
		},
	}));
	await assertRejects(() => measureAll({ cases, concurrency: 2 }), "bad: boom");
	assert(dirs.length >= 2, "measurers ran");
	for (const d of dirs) assert(!existsSync(d), `${d} removed`);
});

test("measureAll rejects a concurrency below one or not a whole number", async () => {
	for (const concurrency of [0, -1, Number.NaN, 1.5, "2", Infinity]) {
		let ran = false;
		const cases = [
			{
				name: "a",
				measure: async () => {
					ran = true;
					return 100;
				},
			},
		];
		await assertRejects(
			() => measureAll({ cases, concurrency }),
			`concurrency must be a whole number of at least 1, got ${String(concurrency)}`,
		);
		assert(!ran, `no case measured for concurrency ${String(concurrency)}`);
	}
});

test("measureAll accepts a concurrency larger than the number of cases", async () => {
	const cases = [{ name: "a", measure: async () => 7 }];
	assertEqual(
		JSON.stringify(await measureAll({ cases, concurrency: 8 })),
		'{"a":7}',
	);
});

test("selfCheck passes for the real budget check", () => {
	assertEqual(selfCheck({ a: 100, b: 7 }, ["a", "b"]).length, 0);
});

test("selfCheck reports a check that lets a low ceiling through", () => {
	const problems = selfCheck({ a: 100 }, ["a"], () => []);
	assertEqual(problems.length, 1);
	assertContains(problems[0], "expected one violation for a, got: (none)");
});

test("selfCheck reports a check that rejects an equal ceiling", () => {
	const strict = (sizes, ceilings) =>
		Object.entries(sizes)
			.filter(([n, b]) => b >= ceilings[n])
			.map(([n, b]) => `${n}: ${b} B`);
	const problems = selfCheck({ a: 100 }, ["a"], strict);
	assertEqual(problems.length, 1);
	assertContains(problems[0], "a ceiling equal to the size of a must pass");
});

// ── Formatter reachability ───────────────────────────────────
// The glue registers only the kinds a program can format, so the float and
// complex formatters — and the strconv code they reach — stay out of a bundle
// that never formats them.

// The declarations of fmt's float formatting chain: the formatter printDesc
// dispatches through, and the strconv code it calls.  Complex has its own
// formatter and is registered only where a program formats a complex number.
const FLOAT_CHAIN = [
	"fmtFloatArg$$fmt",
	"AppendFloat$$strconv",
	"bigFtoa$$strconv",
];

function bundleOf(source) {
	const dir = mkdtempSync(resolve(tmpdir(), "gofront-formatters-"));
	try {
		const goPath = resolve(dir, "main.go");
		writeFileSync(goPath, source);
		const res = compileFiles([goPath]);
		assert(
			res.js !== null,
			`compile failed: ${res.errors?.map((e) => e.message)}`,
		);
		return res.js;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("a bundle that formats only a string carries no float or complex formatter", () => {
	const js = bundleOf(`package main

import "fmt"

func main() {
	fmt.Println("x")
}
`);
	for (const name of FLOAT_CHAIN)
		assert(!js.includes(name), `${name} is absent from the bundle`);
	// The string formatter stays: fmt registers every kind but float and complex.
	assert(js.includes("fmtStringArg$$fmt"), "the string formatter stays");
});

test("formatting a float brings the float formatter and its strconv code in", () => {
	const js = bundleOf(`package main

import "fmt"

func main() {
	fmt.Println(1.5)
}
`);
	for (const name of FLOAT_CHAIN)
		assert(js.includes(name), `${name} is in the bundle`);
	// The complex formatter has its own kind: printing a float does not bring
	// it in, and a program that formats a complex number does.
	assert(!js.includes("fmtComplexArg$$fmt"), "the complex formatter stays out");
	const complex = bundleOf(`package main

import "fmt"

func main() {
	fmt.Println(1 + 2i)
}
`);
	assert(
		complex.includes("fmtComplexArg$$fmt"),
		"formatting a complex registers it",
	);
});

test("%v of a struct with a float field registers the float formatter", () => {
	const js = bundleOf(`package main

import "fmt"

type Point struct {
	X float64
	Y int
}

func main() {
	fmt.Printf("%v\\n", Point{X: 1.5, Y: 2})
}
`);
	for (const name of FLOAT_CHAIN)
		assert(js.includes(name), `${name} is in the bundle`);
});
