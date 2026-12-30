// GoFront test suite — native unit testing and test runner
// Tests for file filtering (*_test.go), testing package stdlib, discovery,
// harness generation, and test execution.

import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { handleCheck, handleTest } from "../../../src/cli/cli-core.js";
import {
	discoverExamples,
	discoverTests,
	generateTestDriver,
	generateTestHarness,
	isBenchmarkFunc,
	isExampleFunc,
	isTestFunc,
	isTestMainFunc,
	resolveJsdomPath,
	runTests,
} from "../../../src/cli/test-runner.js";
import {
	CompileError,
	checkWasmRuntime,
	compileDir,
	compilePackageTests,
	gwFilesIn,
	InternalCompilerError,
	MIN_WASM_NODE_MAJOR,
	validateWasm,
} from "../../../src/compiler.js";
import {
	assert,
	assertContains,
	assertEqual,
	assertErrorContains,
	assertThrows,
	assertValidWasm,
	compile,
	section,
	summarize,
	test,
	withTempDir,
} from "../helpers.js";

section("test-runner — file filtering");

test("gwFilesIn excludes *_test.go by default", () => {
	withTempDir(
		{
			"app.go": "package mypkg\n",
			"app_test.go": "package mypkg\n",
			"helper.templ": "package mypkg\n",
		},
		(dir) => {
			const defaultFiles = gwFilesIn(dir);
			assertEqual(defaultFiles.length, 2);
			assert(!defaultFiles.some((f) => f.endsWith("_test.go")));

			const testFiles = gwFilesIn(dir, { includeTests: true });
			assertEqual(testFiles.length, 3);
			assert(testFiles.some((f) => f.endsWith("_test.go")));
		},
	);
});

test("compileDir excludes *_test.go from production bundle", () => {
	withTempDir(
		{
			"main.go": `package main
func ProdSecret() string { return "production-code" }
func main() { println(ProdSecret()) }
`,
			"main_test.go": `package main
import "testing"
func TestSecret(t *testing.T) {
  _ = "test-only-secret-key"
}
`,
		},
		(dir) => {
			const { js } = compileDir(dir);
			assertContains(js, "production-code");
			assert(!js.includes("test-only-secret-key"));
		},
	);
});

section("test-runner — testing package stdlib & type checking");

test("type-checks testing.T methods without errors", () => {
	const { errors } = compile(`package main
import "testing"

func TestMethods(t *testing.T) {
  t.Log("logging", 42)
  t.Logf("hello %s", "world")
  t.Error("error occurred")
  t.Errorf("expected %d, got %d", 1, 2)
  if t.Failed() {
    t.Fail()
  }
  t.Helper()
  name := t.Name()
  _ = name
  if testing.Short() {
    t.Skip("skipping in short mode")
  }
}
`);
	assertEqual(errors.length, 0);
});

test("type-checks subtests with t.Run", () => {
	const { errors } = compile(`package main
import "testing"

func TestSub(t *testing.T) {
  t.Run("subtest_a", func(t *testing.T) {
    t.Log("in subtest")
  })
}
`);
	assertEqual(errors.length, 0);
});

test("rejects invalid method call on testing.T", () => {
	const { errors } = compile(`package main
import "testing"

func TestBad(t *testing.T) {
  t.NonExistentMethod()
}
`);
	assertErrorContains(errors, "No field 'NonExistentMethod' on testing.T");
});

section("test-runner — test discovery");

test("isTestFunc accurately identifies test functions", () => {
	assert(
		isTestFunc({
			kind: "FuncDecl",
			name: "TestAdd",
			params: [
				{
					type: {
						kind: "PointerType",
						base: { kind: "TypeName", name: "testing.T" },
					},
				},
			],
		}),
	);

	// Wrong prefix
	assert(
		!isTestFunc({
			kind: "FuncDecl",
			name: "testAdd",
			params: [
				{
					type: {
						kind: "PointerType",
						base: { kind: "TypeName", name: "testing.T" },
					},
				},
			],
		}),
	);

	// Wrong param count
	assert(
		!isTestFunc({
			kind: "FuncDecl",
			name: "TestAdd",
			params: [],
		}),
	);
});

test("test, benchmark and TestMain discovery share one *testing.X parameter rule", () => {
	const ptr = (name) => ({
		kind: "PointerType",
		base: { kind: "TypeName", name },
	});
	const val = (name) => ({ kind: "TypeName", name });
	const fn = (name, types) => ({
		kind: "FuncDecl",
		name,
		params: types.map((type) => ({ type })),
	});

	const positives = [
		// *testing.T, dot-imported *T, value testing.T and value T
		[isTestFunc, fn("TestAdd", [ptr("testing.T")])],
		[isTestFunc, fn("TestAdd", [ptr("T")])],
		[isTestFunc, fn("TestAdd", [val("testing.T")])],
		[isTestFunc, fn("TestAdd", [val("T")])],
		[isBenchmarkFunc, fn("BenchmarkAdd", [ptr("testing.B")])],
		[isBenchmarkFunc, fn("BenchmarkAdd", [ptr("B")])],
		[isBenchmarkFunc, fn("BenchmarkAdd", [val("testing.B")])],
		[isBenchmarkFunc, fn("BenchmarkAdd", [val("B")])],
		[isTestMainFunc, fn("TestMain", [ptr("testing.M")])],
		[isTestMainFunc, fn("TestMain", [ptr("M")])],
		[isTestMainFunc, fn("TestMain", [val("testing.M")])],
		[isTestMainFunc, fn("TestMain", [val("M")])],
	];
	for (const [pred, decl] of positives) {
		assert(
			pred(decl),
			`${decl.name} with ${JSON.stringify(decl.params[0].type)} must be discovered`,
		);
	}

	const negatives = [
		// wrong arity
		[isTestFunc, fn("TestAdd", [])],
		[isTestFunc, fn("TestAdd", [ptr("testing.T"), val("testing.T")])],
		[isBenchmarkFunc, fn("BenchmarkAdd", [])],
		[isTestMainFunc, fn("TestMain", [])],
		// wrong parameter type
		[isTestFunc, fn("TestAdd", [ptr("testing.B")])],
		[isTestFunc, fn("TestAdd", [ptr("testing.M")])],
		[isBenchmarkFunc, fn("BenchmarkAdd", [ptr("testing.T")])],
		[isBenchmarkFunc, fn("BenchmarkAdd", [val("testing.M")])],
		[isTestMainFunc, fn("TestMain", [ptr("testing.T")])],
		[isTestMainFunc, fn("TestMain", [val("testing.B")])],
		// TestMain is never a Test*, and a non-test name is never a TestMain
		[isTestFunc, fn("TestMain", [ptr("testing.M")])],
		[isTestMainFunc, fn("TestAdd", [ptr("testing.M")])],
		// wrong prefix
		[isTestFunc, fn("testAdd", [ptr("testing.T")])],
		[isBenchmarkFunc, fn("benchAdd", [ptr("testing.B")])],
		// not a function declaration
		[
			isTestFunc,
			{ kind: "VarDecl", name: "TestAdd", params: [ptr("testing.T")] },
		],
	];
	for (const [pred, decl] of negatives) {
		assert(
			!pred(decl),
			`${decl.name} (${decl.kind}) with ${JSON.stringify(decl.params?.[0]?.type ?? null)} must not be discovered`,
		);
	}
});

test("discoverTests extracts matching test names from programs", () => {
	withTempDir(
		{
			"calc.go": `package calc
import "testing"
func Add(a, b int) int { return a + b }
func TestNotInTestFile(t *testing.T) {}
`,
			"calc_test.go": `package calc
import "testing"
func HelperFunc() {}
func TestAdd(t *testing.T) {}
func TestSubtract(t *testing.T) {}
`,
		},
		(dir) => {
			const { programs } = compilePackageTests(dir);
			const names = discoverTests(programs);
			assertEqual(names.length, 2);
			assert(names.includes("TestAdd"));
			assert(names.includes("TestSubtract"));
			assert(
				!names.includes("TestNotInTestFile"),
				"Test funcs outside *_test.go must not be discovered",
			);
		},
	);
});

test("discoverTests treats programs without _filename as test files", () => {
	const decl = {
		kind: "FuncDecl",
		name: "TestBare",
		params: [{ type: { kind: "PointerType", base: { name: "testing.T" } } }],
	};
	assert(isTestFunc(decl), "fixture must be a valid test func");
	assertEqual(discoverTests([{ decls: [decl] }]).length, 1);
});

test("isExampleFunc follows Go's example name and signature rules", () => {
	const fn = (name, params = [], returnType = null, extra = {}) => ({
		kind: "FuncDecl",
		name,
		params,
		returnType,
		...extra,
	});
	const positives = [
		fn("Example"),
		fn("ExampleF"),
		fn("ExampleT"),
		fn("ExampleT_M"),
		fn("Example_suffix"),
		fn("Example_"),
	];
	for (const decl of positives) {
		assert(isExampleFunc(decl), `${decl.name} must be discovered`);
	}
	const negatives = [
		// a lower-case letter after "Example" is not an example name, as in Go
		fn("Examplef"),
		// parameters and results disqualify it
		fn("ExampleTestAdd", [{ type: { kind: "TypeName", name: "testing.T" } }]),
		fn("ExampleF", [], { kind: "TypeName", name: "int" }),
		// methods are never examples, and other declarations are not functions
		{ kind: "MethodDecl", name: "ExampleM" },
		{ kind: "VarDecl", name: "Example" },
	];
	for (const decl of negatives) {
		assert(
			!isExampleFunc(decl),
			`${decl.name ?? decl.kind} must not be discovered`,
		);
	}
});

test("discoverExamples reads the output comment of each example body", () => {
	withTempDir(
		{
			"pkg.go": `package ex
func Helper() {}
func ExampleNotInTestFile() {
	// Output: nope
}
`,
			"ex_test.go": `package ex
import "fmt"

func Example() {
	fmt.Println("whole")
	// Output: whole
}

func ExampleF() {
	fmt.Println("hi")
	fmt.Println("there")
	// Output:
	// hi
	// there
}

func Example_suffix() {
	fmt.Println("suf")
	// Unordered output: suf
}

func Examplef() {
	fmt.Println("lower")
	// Output: lower
}

func ExampleNoComment() {
	fmt.Println("never run")
}

func ExampleEmpty() {
	// Output:
}
`,
		},
		(dir) => {
			const { programs } = compilePackageTests(dir);
			const found = discoverExamples(programs);
			const byName = Object.fromEntries(found.map((e) => [e.name, e]));
			assertEqual(found.length, 4);
			assertEqual(byName.Example.output, "whole\n");
			assertEqual(byName.ExampleF.output, "hi\nthere\n");
			assertEqual(byName.Example_suffix.output, "suf\n");
			assertEqual(byName.Example_suffix.unordered, true);
			assertEqual(byName.ExampleEmpty.output, "");
			assert(!byName.Examplef, "Examplef is not an example name in Go");
			assert(
				!byName.ExampleNoComment,
				"an example without an output comment is compiled but not run",
			);
			assert(
				!byName.ExampleNotInTestFile,
				"examples outside *_test.go must not be discovered",
			);
		},
	);
});

test("generateTestHarness produces executable runner module", () => {
	const harness = generateTestHarness("function GofrontRunTests() {}", {
		pkgName: "demopkg",
		verbose: true,
		run: "TestDemo",
	});
	assertContains(harness, "GofrontRunTests(");
	assertContains(harness, '"TestDemo", "", true');
	assertContains(harness, "demopkg");
});

section("test-runner — test execution");

test("runTests passes with exitCode 0 on passing assertions", async () => {
	await withTempDir(
		{
			"math.go": `package mathpkg
func Multiply(a, b int) int { return a * b }
`,
			"math_test.go": `package mathpkg
import "testing"
func TestMultiply(t *testing.T) {
  if Multiply(3, 4) != 12 {
    t.Errorf("expected 12, got %d", Multiply(3, 4))
  }
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "PASS");
			assertContains(result.stdout, "ok  \tmathpkg");
		},
	);
});

test("runTests verbose mode outputs RUN and PASS lines", async () => {
	await withTempDir(
		{
			"greet.go": `package greet
func Hello() string { return "hello" }
`,
			"greet_test.go": `package greet
import "testing"
func TestHello(t *testing.T) {
  t.Log("greeting checked")
  if Hello() != "hello" {
    t.Error("unexpected greeting")
  }
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "=== RUN   TestHello");
			assertContains(result.stdout, "--- PASS: TestHello");
			assertContains(result.stdout, "greeting checked");
		},
	);
});

test("runTests passes when a test build formats no values itself", async () => {
	// The testing package formats its own timings through fmt at run time,
	// out of any package's view: a test build registers the float formatter
	// even when the tests carry no fmt call sites.
	await withTempDir(
		{
			"plain.go": `package plainpkg
func Value() int { return 2 }
`,
			"plain_test.go": `package plainpkg
import "testing"
func TestPlain(t *testing.T) {
	_ = t
	if Value() != 2 {
		panic("bad")
	}
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "PASS");
		},
	);
});

test("runTests fails with exitCode 1 on t.Error and prints logs", async () => {
	await withTempDir(
		{
			"fail.go": `package failpkg
func Value() int { return 100 }
`,
			"fail_test.go": `package failpkg
import "testing"
func TestFailure(t *testing.T) {
  t.Errorf("something broke: got %d", Value())
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "=== RUN   TestFailure");
			assertContains(result.stdout, "something broke: got 100");
			assertContains(result.stdout, "--- FAIL: TestFailure");
			assertContains(result.stdout, "FAIL\tfailpkg");
		},
	);
});

test("runTests isolates fatal abort with t.Fatal", async () => {
	await withTempDir(
		{
			"fatal_test.go": `package fatalpkg
import "testing"

func TestFatal(t *testing.T) {
  t.Fatal("critical error")
  t.Log("THIS_SHOULD_NEVER_BE_LOGGED")
}

func TestSubsequent(t *testing.T) {
  t.Log("subsequent test ran")
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "--- FAIL: TestFatal");
			assertContains(result.stdout, "critical error");
			assert(!result.stdout.includes("THIS_SHOULD_NEVER_BE_LOGGED"));
			assertContains(result.stdout, "--- PASS: TestSubsequent");
			assertContains(result.stdout, "subsequent test ran");
		},
	);
});

test("runTests handles subtests via t.Run", async () => {
	await withTempDir(
		{
			"sub_test.go": `package subpkg
import "testing"

func TestGroup(t *testing.T) {
  t.Run("child_pass", func(t *testing.T) {
    t.Log("child a ok")
  })
  t.Run("child_fail", func(t *testing.T) {
    t.Error("child b failed")
  })
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "=== RUN   TestGroup/child_pass");
			assertContains(result.stdout, "--- PASS: TestGroup/child_pass");
			assertContains(result.stdout, "=== RUN   TestGroup/child_fail");
			assertContains(result.stdout, "--- FAIL: TestGroup/child_fail");
			assertContains(result.stdout, "child b failed");
			assertContains(result.stdout, "--- FAIL: TestGroup");
		},
	);
});

test("runTests filters tests by -run regex", async () => {
	await withTempDir(
		{
			"filter_test.go": `package filterpkg
import "testing"

func TestOne(t *testing.T) {
  t.Log("test one ran")
}

func TestTwo(t *testing.T) {
  t.Log("test two ran")
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
				run: "Two",
			});
			assertEqual(result.exitCode, 0);
			assert(!result.stdout.includes("TestOne"));
			assertContains(result.stdout, "TestTwo");
			assertContains(result.stdout, "test two ran");
		},
	);
});

test("runTests supports DOM manipulation with --dom flag", async () => {
	await withTempDir(
		{
			"dom_test.go": `package dompkg
import "testing"

func TestDOM(t *testing.T) {
  btn := document.createElement("button")
  btn.textContent = "Click Me"
  document.body.appendChild(btn)
  if document.body.children.length != 1 {
    t.Error("expected 1 child")
  }
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				dom: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "PASS");
		},
	);
});

test("handleTest reports [no test files] for directories without tests", async () => {
	await withTempDir({ "util.go": "package util\n" }, async (dir) => {
		const result = await handleTest(dir, { captureOutput: true });
		assertEqual(result.exitCode, 0);
		assertContains(result.stdout, "[no test files]");
	});
});

test("handleTest with dir/... runs every package below the root", async () => {
	await withTempDir(
		{
			"root.go": "package root\n",
			"a/a_test.go": `package a
import "testing"
func TestA(t *testing.T) {}
`,
			"b/deep/deep_test.go": `package deep
import "testing"
func TestDeep(t *testing.T) { t.Error("deep failure") }
`,
			"node_modules/x/x.go": "package x\n",
		},
		async (dir) => {
			const result = await handleTest(`${dir}/...`, { captureOutput: true });
			assertEqual(result.exitCode, 1);
			assertEqual(result.packages.length, 3);
			assert(!result.packages.some((p) => p.includes("node_modules")));
			assertContains(result.stdout, "[no test files]");
			assertContains(result.stdout, "ok");
			assertContains(result.stdout, "deep failure");
		},
	);
});

test("handleCheck with dir/... type-checks every package below the root", () => {
	withTempDir(
		{
			"ok/ok.go": "package ok\nfunc F() int { return 1 }\n",
		},
		(dir) => {
			const good = handleCheck(`${dir}/...`);
			assertEqual(good.packages.length, 1);

			mkdirSync(join(dir, "bad"), { recursive: true });
			writeFileSync(
				join(dir, "bad", "bad.go"),
				'package bad\nfunc F() int { return "x" }\n',
			);
			const bad = handleCheck(`${dir}/...`);
			assertEqual(bad.failed, true);
			assertEqual(bad.packages.length, 2);
			assertEqual(
				bad.packages.find((p) => p.dir.endsWith("bad")).status,
				"fail",
			);
		},
	);
});

test("runTests handles t.Skip and t.Skipf marking test as skipped", async () => {
	await withTempDir(
		{
			"skip_test.go": `package skippkg
import "testing"

func TestSkip(t *testing.T) {
  t.Skip("skipping this test")
  t.Error("THIS_SHOULD_NEVER_RUN")
}

func TestSkipf(t *testing.T) {
  t.Skipf("skipping %s %d", "item", 42)
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "--- SKIP: TestSkip");
			assertContains(result.stdout, "skipping this test");
			assert(!result.stdout.includes("THIS_SHOULD_NEVER_RUN"));
			assertContains(result.stdout, "--- SKIP: TestSkipf");
			assertContains(result.stdout, "skipping item 42");
			assertContains(result.stdout, "PASS");
		},
	);
});

test("runTests handles t.FailNow stopping execution immediately", async () => {
	await withTempDir(
		{
			"failnow_test.go": `package failnowpkg
import "testing"

func TestFailNow(t *testing.T) {
  t.Log("before FailNow")
  t.FailNow()
  t.Log("THIS_SHOULD_NOT_EXECUTE")
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "before FailNow");
			assert(!result.stdout.includes("THIS_SHOULD_NOT_EXECUTE"));
			assertContains(result.stdout, "--- FAIL: TestFailNow");
		},
	);
});

test("runTests respects testing.Verbose() flag", async () => {
	await withTempDir(
		{
			"verb_test.go": `package verbpkg
import "testing"

func TestVerb(t *testing.T) {
  if !testing.Verbose() {
    t.Error("expected testing.Verbose() to be true")
  }
}
`,
		},
		async (dir) => {
			const resVerb = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(resVerb.exitCode, 0);

			const resNonVerb = await runTests(dir, {
				captureOutput: true,
				verbose: false,
			});
			assertEqual(resNonVerb.exitCode, 1);
		},
	);
});

test("runTests supports async test functions", async () => {
	await withTempDir(
		{
			"async_test.go": `package asyncpkg
import "testing"
import "time"

async func delayedSuccess() int {
  time.Sleep(5 * time.Millisecond)
  return 42
}

async func TestAsyncSuccess(t *testing.T) {
  val := await delayedSuccess()
  if val != 42 {
    t.Errorf("expected 42, got %d", val)
  }
}

async func TestAsyncFailure(t *testing.T) {
  time.Sleep(5 * time.Millisecond)
  t.Errorf("async error after delay")
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "--- PASS: TestAsyncSuccess");
			assertContains(result.stdout, "--- FAIL: TestAsyncFailure");
			assertContains(result.stdout, "async error after delay");
		},
	);
});

test("t.Deadline and b.Elapsed return time values without importing time", async () => {
	await withTempDir(
		{
			"clock_test.go": `package clockpkg
import "testing"

func TestClock(t *testing.T) {
  d, ok := t.Deadline()
  if ok || !d.IsZero() {
    t.Error("expected no deadline")
  }
}

func BenchmarkClock(b *testing.B) {
  _ = b.Elapsed().Seconds()
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "--- PASS: TestClock");
		},
	);
});

test("runTests marks parent test failed if any subtest fails", async () => {
	await withTempDir(
		{
			"subfail_test.go": `package subfailpkg
import "testing"

func TestParent(t *testing.T) {
  t.Run("sub_fails", func(t *testing.T) {
    t.Fail()
  })
  if !t.Failed() {
    t.Error("expected parent to be failed after subtest failed")
  }
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "--- FAIL: TestParent");
		},
	);
});

test("compilePackageTests throws on invalid test code and runTests reports compile error", async () => {
	await withTempDir(
		{
			"main.go": `package main
func Value() int { return 42 }
`,
			"main_test.go": `package main
import "testing"
func TestInvalid(t *testing.T) {
  var x int = "type mismatch"
}
`,
		},
		async (dir) => {
			assertThrows(
				() => compilePackageTests(dir),
				'cannot use "type mismatch" (untyped string constant) as int value in variable declaration',
			);

			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 1);
			assertContains(result.stderr, "[build failed]");
			assertContains(
				result.stderr,
				'cannot use "type mismatch" (untyped string constant) as int value in variable declaration',
			);
		},
	);
});

test("runTests rejects invalid regex for -run", async () => {
	await withTempDir(
		{
			"demo_test.go": `package demo
import "testing"
func TestDemo(t *testing.T) {}
`,
		},
		async (dir) => {
			let err = null;
			try {
				await runTests(dir, { run: "[" });
			} catch (e) {
				err = e;
			}
			assert(err !== null, "expected invalid regex to throw");
			assertContains(err.message, "invalid regex for -run");
		},
	);
});

test("generateTestHarness calls only the generated driver and avoids eval", () => {
	const harness = generateTestHarness("function GofrontRunTests() {}");
	assertContains(harness, "GofrontRunTests(");
	assert(!harness.includes("__testRegistry"), "no per-test registry");
	assert(!harness.includes("eval("), "harness should not contain eval");
});

test("generateTestHarness imports jsdom via resolved file:// URL, not bare specifier", () => {
	const jsdomPath = "/some where/node_modules/jsdom/lib/api.js";
	const harness = generateTestHarness("function GofrontRunTests() {}", {
		dom: true,
		jsdomPath,
	});
	assertContains(
		harness,
		`from ${JSON.stringify(pathToFileURL(jsdomPath).href)}`,
	);
	assert(
		!harness.includes('from "jsdom"'),
		"harness must not import jsdom by bare specifier",
	);
});

test("resolveJsdomPath finds jsdom from a directory without local node_modules", () => {
	withTempDir((dir) => {
		const path = resolveJsdomPath(dir);
		assert(typeof path === "string" && path.length > 0, "expected a path");
		assertContains(path, "jsdom");
	});
});

test("runTests --dom works from a project dir with no local jsdom", async () => {
	await withTempDir(
		{
			"dom_test.go": `package dompkg
import "testing"

func TestDOM(t *testing.T) {
  el := document.createElement("div")
  if el == nil {
    t.Error("expected element")
  }
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true, dom: true });
			assertEqual(result.exitCode, 0, result.stderr);
			assertContains(result.stdout, "PASS");
		},
	);
});

test("runTests safely logs circular structures in t.Log", async () => {
	await withTempDir(
		{
			"circ_test.go": `package circ
import "testing"

type Node struct {
  Name string
}

func TestCircular(t *testing.T) {
  n := Node{Name: "root"}
  t.Log("node:", n)
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "--- PASS: TestCircular");
			assertContains(result.stdout, "node: {root}");
		},
	);
});

test("runTests filters tests with -run=Pattern equals syntax", async () => {
	await withTempDir(
		{
			"filter_test.go": `package filterpkg
import "testing"

func TestAlpha(t *testing.T) {
  t.Log("alpha ran")
}

func TestBeta(t *testing.T) {
  t.Log("beta ran")
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
				run: "^TestBeta$",
			});
			assertEqual(result.exitCode, 0);
			assert(!result.stdout.includes("alpha ran"));
			assertContains(result.stdout, "beta ran");
		},
	);
});

section("test-runner — output format snapshot");

const SNAPSHOT_SRC = `package snap
import "testing"

func TestPassWithLog(t *testing.T) {
  t.Log("pass log")
}

func TestFailTop(t *testing.T) {
  t.Error("top failure")
}

func TestSkipTop(t *testing.T) {
  t.Skip("skip reason")
}

func TestGroup(t *testing.T) {
  t.Run("ok", func(t *testing.T) { t.Log("sub ok log") })
  t.Run("bad", func(t *testing.T) { t.Errorf("sub bad %d", 1) })
  t.Run("skipped", func(t *testing.T) { t.Skip("sub skip") })
}
`;

// Timing values differ per run; normalise them so the snapshot is stable.
const normalizeTiming = (s) =>
	s.replace(/\(\d+\.\d+s\)/g, "(T)").replace(/\t\d+\.\d+s/g, "\tT");

const SNAPSHOT_VERBOSE = [
	"=== RUN   TestPassWithLog",
	"    pass log",
	"--- PASS: TestPassWithLog (T)",
	"=== RUN   TestFailTop",
	"    top failure",
	"--- FAIL: TestFailTop (T)",
	"=== RUN   TestSkipTop",
	"--- SKIP: TestSkipTop (T)",
	"    skip reason",
	"=== RUN   TestGroup",
	"=== RUN   TestGroup/ok",
	"    sub ok log",
	"--- PASS: TestGroup/ok (T)",
	"=== RUN   TestGroup/bad",
	"    sub bad 1",
	"--- FAIL: TestGroup/bad (T)",
	"=== RUN   TestGroup/skipped",
	"--- SKIP: TestGroup/skipped (T)",
	"    sub skip",
	"--- FAIL: TestGroup (T)",
	"FAIL",
	"FAIL\tsnap\tT",
	"",
].join("\n");

const SNAPSHOT_QUIET = [
	"=== RUN   TestFailTop",
	"    top failure",
	"--- FAIL: TestFailTop (T)",
	"--- SKIP: TestSkipTop (T)",
	"    skip reason",
	"=== RUN   TestGroup/bad",
	"    sub bad 1",
	"--- FAIL: TestGroup/bad (T)",
	"--- SKIP: TestGroup/skipped (T)",
	"    sub skip",
	"=== RUN   TestGroup",
	"--- FAIL: TestGroup (T)",
	"FAIL",
	"FAIL\tsnap\tT",
	"",
].join("\n");

test("runTests verbose output matches Go-style snapshot", async () => {
	await withTempDir({ "snap_test.go": SNAPSHOT_SRC }, async (dir) => {
		const result = await runTests(dir, { captureOutput: true, verbose: true });
		assertEqual(result.exitCode, 1);
		assertEqual(normalizeTiming(result.stdout), SNAPSHOT_VERBOSE);
	});
});

test("runTests non-verbose output matches Go-style snapshot", async () => {
	await withTempDir({ "snap_test.go": SNAPSHOT_SRC }, async (dir) => {
		const result = await runTests(dir, { captureOutput: true });
		assertEqual(result.exitCode, 1);
		assertEqual(normalizeTiming(result.stdout), SNAPSHOT_QUIET);
	});
});

section("test-runner — dual-target (wasm / both packages)");

test("checkWasmRuntime rejects Node versions below the WASM floor with a clear hint", () => {
	checkWasmRuntime(`v${MIN_WASM_NODE_MAJOR}.0.0`);
	checkWasmRuntime("v26.15.1");
	assertThrows(
		() => checkWasmRuntime("v24.11.0"),
		`building wasm packages requires Node ${MIN_WASM_NODE_MAJOR}+ (WasmGC and exnref exception handling); found v24.11.0`,
	);
	assertThrows(
		() => checkWasmRuntime("v22.13.0"),
		`requires Node ${MIN_WASM_NODE_MAJOR}+`,
	);
	assertThrows(() => checkWasmRuntime("v22.13.0"), "--js-only");
});

test("validateWasm checks the runtime before it validates the module", () => {
	const valid = new Uint8Array([
		0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
	]);
	assert(WebAssembly.validate(valid), "the fixture must be a valid module");
	let err = null;
	try {
		validateWasm(valid, "v24.11.0");
	} catch (e) {
		err = e;
	}
	assert(err, "a below-floor runtime must be rejected before validation");
	assert(
		err instanceof CompileError,
		`expected a CompileError, got ${err instanceof InternalCompilerError ? "InternalCompilerError" : err.name}`,
	);
	assertContains(err.message, `requires Node ${MIN_WASM_NODE_MAJOR}+`);
	assertContains(err.message, "--js-only");
	// On a floor runtime the same module validates without the runtime check.
	validateWasm(valid, `v${MIN_WASM_NODE_MAJOR}.0.0`);
});

test("runTests runs a wasm package's tests inside app.wasm", async () => {
	await withTempDir(
		{
			"calc.go": `//gofront:target wasm
package calc
func Add(a, b int) int { return a + b }
`,
			"calc_test.go": `package calc
import "testing"
func TestAdd(t *testing.T) {
  if Add(1, 2) != 3 {
    t.Errorf("Add(1,2) = %d, want 3", Add(1, 2))
  }
  t.Log("name:", t.Name())
}
func TestFails(t *testing.T) {
  t.Errorf("got %v and %s and %t", 2.5, "str", true)
  if !t.Failed() {
    t.Fatal("Failed() should be true")
  }
}
func TestSkips(t *testing.T) {
  t.Skip("not today")
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "--- PASS: TestAdd");
			assertContains(result.stdout, "name: TestAdd");
			assertContains(result.stdout, "got 2.5 and str and true");
			assertContains(result.stdout, "--- FAIL: TestFails");
			assertContains(result.stdout, "--- SKIP: TestSkips");
			assertContains(result.stdout, "not today");
			assert(!result.stdout.includes("Failed() should be true"));
		},
	);
});

test("runTests runs a both package's tests on JS and wasm", async () => {
	await withTempDir(
		{
			"vec.go": `//gofront:target both
package vec
type V struct{ X, Y float64 }
func (v V) Dot(o V) float64 { return v.X*o.X + v.Y*o.Y }
func Scale(v V, k float64) V { return V{v.X * k, v.Y * k} }
`,
			"vec_test.go": `package vec
import "testing"
func TestDot(t *testing.T) {
  v := V{1, 2}
  if v.Dot(V{3, 4}) != 11 {
    t.Fatalf("dot = %v", v.Dot(V{3, 4}))
  }
  s := Scale(v, 2)
  if s.X != 2 || s.Y != 4 {
    t.Errorf("scale = %v,%v", s.X, s.Y)
  }
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 0);
			assertEqual(result.testCount, 2);
			assertContains(result.stdout, "ok  \tvec [js]");
			assertContains(result.stdout, "ok  \tvec [wasm]");
		},
	);
});

test("runTests reports a both package failing on either target", async () => {
	await withTempDir(
		{
			"n.go": `//gofront:target both
package n
func Twice(x int) int { return x * 2 }
`,
			"n_test.go": `package n
import "testing"
func TestTwice(t *testing.T) {
  if Twice(4) != 9 {
    t.Errorf("Twice(4) = %d", Twice(4))
  }
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "FAIL\tn [js]");
			assertContains(result.stdout, "FAIL\tn [wasm]");
			assertEqual(result.stdout.split("Twice(4) = 8").length, 3);
		},
	);
});

test("wasm test packages support t.Run subtests", async () => {
	await withTempDir(
		{
			"r.go": `//gofront:target wasm
package r
func One() int { return 1 }
`,
			"r_test.go": `package r
import "testing"
func TestSub(t *testing.T) {
  ok := t.Run("inner", func(t *testing.T) { if One() != 1 { t.Fail() } })
  if !ok { t.Error("inner should pass") }
  t.Run("bad", func(t *testing.T) { t.Errorf("one is %d", One()) })
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "--- PASS: TestSub/inner");
			assertContains(result.stdout, "--- FAIL: TestSub/bad");
			assertContains(result.stdout, "one is 1");
			assert(!result.stdout.includes("inner should pass"));
		},
	);
});

section("test-runner — testing additions (Task 3.6)");

test("t.Cleanup runs in LIFO order even after t.Fatal (JS)", async () => {
	await withTempDir(
		{
			"cleanup_test.go": `package cleanup
import "testing"
import "fmt"
import "os"

func TestCleanupOrder(t *testing.T) {
  t.Cleanup(func() {
    fmt.Fprintln(os.Stderr, "cleanup 1")
  })
  t.Cleanup(func() {
    fmt.Fprintln(os.Stderr, "cleanup 2")
  })
  t.Fatal("fatal error")
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "--- FAIL: TestCleanupOrder");
			assertContains(result.stdout, "fatal error");
			const combined = result.stdout + result.stderr;
			const idx2 = combined.indexOf("cleanup 2");
			const idx1 = combined.indexOf("cleanup 1");
			assert(idx2 !== -1 && idx1 !== -1 && idx2 < idx1);
		},
	);
});

test("t.Cleanup runs in LIFO order in wasm packages", async () => {
	await withTempDir(
		{
			"w.go": `//gofront:target wasm
package w
`,
			"w_test.go": `package w
import "testing"
import "fmt"
import "os"

func TestWasmCleanup(t *testing.T) {
  t.Cleanup(func() {
    fmt.Fprintln(os.Stderr, "wasm cleanup 1")
  })
  t.Cleanup(func() {
    fmt.Fprintln(os.Stderr, "wasm cleanup 2")
  })
  t.Fatal("wasm fatal")
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "--- FAIL: TestWasmCleanup");
			assertContains(result.stdout, "wasm fatal");
			const combined = result.stdout + result.stderr;
			const idx2 = combined.indexOf("wasm cleanup 2");
			const idx1 = combined.indexOf("wasm cleanup 1");
			assert(idx2 !== -1 && idx1 !== -1 && idx2 < idx1);
		},
	);
});

test("t.TempDir and t.Chdir report host exclusion diagnostic", () => {
	const srcTemp = `package p
import "testing"
func TestTemp(t *testing.T) {
  _ = t.TempDir()
}
`;
	const resTemp = compile(srcTemp);
	assertErrorContains(
		resTemp.errors,
		"testing.T.TempDir is not available: file system",
	);

	const srcChdir = `package p
import "testing"
func TestCd(t *testing.T) {
  t.Chdir("dir")
}
`;
	const resChdir = compile(srcChdir);
	assertErrorContains(
		resChdir.errors,
		"testing.T.Chdir is not available: file system",
	);
});

test("runTests executes benchmarks matching -bench flag", async () => {
	await withTempDir(
		{
			"bench_test.go": `package bench
import "testing"

func BenchmarkClassic(b *testing.B) {
  var count int
  for i := 0; i < b.N; i++ {
    count++
  }
}

func BenchmarkLoop(b *testing.B) {
  var count int
  for b.Loop() {
    count++
  }
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				bench: ".",
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "BenchmarkClassic");
			assertContains(result.stdout, "BenchmarkLoop");
			assertContains(result.stdout, "ns/op");
		},
	);
});

test("runTests executes TestMain and skips tests when m.Run() is not called", async () => {
	await withTempDir(
		{
			"main_test.go": `package tm
import "testing"
import "fmt"
import "os"

var testRan = false

func TestMain(m *testing.M) {
  fmt.Fprintln(os.Stderr, "TestMain running without m.Run()")
  // Omitting m.Run() skips tests
}

func TestSkippedByMain(t *testing.T) {
  testRan = true
  t.Error("should not run")
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(
				result.stdout + result.stderr,
				"TestMain running without m.Run()",
			);
			assert(!result.stdout.includes("should not run"));
		},
	);
});

test("runTests executes TestMain and runs tests when m.Run() is called", async () => {
	await withTempDir(
		{
			"main2_test.go": `package tm2
import "testing"
import "fmt"
import "os"

func TestMain(m *testing.M) {
  fmt.Fprintln(os.Stderr, "setup before m.Run()")
  code := m.Run()
  fmt.Fprintf(os.Stderr, "exit code: %d\\n", code)
}

func TestPass(t *testing.T) {
  t.Log("test passed")
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			const combined = result.stdout + result.stderr;
			assertContains(combined, "setup before m.Run()");
			assertContains(combined, "exit code: 0");
			assertContains(result.stdout, "--- PASS: TestPass");
		},
	);
});

test("testing.Benchmark compiles and runs in JS without ICE or constant reassignment", () => {
	const src = `package main
import "testing"
func main() {
  res := testing.Benchmark(func(b *testing.B) {
    for i := 0; i < b.N; i++ {}
  })
  _ = res
}
`;
	const out = compile(src);
	assertEqual(out.errors.length, 0);
	new Function(out.js)();
});

test("package-level testing functions compile in wasm packages", async () => {
	await withTempDir(
		{
			"s_test.go": `//gofront:target wasm
package s
import "testing"
func TestShort(t *testing.T) {
  if testing.Short() || !testing.Testing() {
    t.Error("unexpected flags")
  }
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "ok  \ts");
		},
	);
});

test("WASM benchmarks and testing types (b.N, b.Loop, BenchmarkResult.N, testing.TB, m.Run)", async () => {
	await withTempDir(
		{
			"w_test.go": `//gofront:target wasm
package w
import "testing"
func helper(tb testing.TB) {
  tb.Helper()
}
func BenchmarkWasm(b *testing.B) {
  for i := 0; i < b.N; i++ {}
  for b.Loop() {}
  var res testing.BenchmarkResult
  _ = res.N
  helper(b)
  _ = b.Elapsed()
}
func TestWasmTB(t *testing.T) {
  helper(t)
  t.Context()
  t.Output()
  t.Deadline()
}
func TestMain(m *testing.M) {
  code := m.Run()
  _ = code
}
`,
		},
		async (dir) => {
			const out = compilePackageTests(dir);
			assertValidWasm(out.wasm);
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
				bench: "Wasm",
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "--- PASS: TestWasmTB");
			assertContains(result.stdout, "BenchmarkWasm");
		},
	);
});

test("runTests propagates failure when TestMain calls os.Exit(m.Run())", async () => {
	await withTempDir(
		{
			"tm_fail_test.go": `package tmfail
import "testing"
import "os"

func TestMain(m *testing.M) {
  os.Exit(m.Run())
}

func TestShouldFail(t *testing.T) {
  t.Fatal("expected failure")
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
			});
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "--- FAIL: TestShouldFail");
		},
	);
});

test("sync.OnceFunc, OnceValue, and OnceValues re-panic on subsequent calls", async () => {
	await withTempDir(
		{
			"main.go": `package main
import "sync"

func main() {
  f := sync.OnceFunc(func() { panic("panic-func") })
  func() {
    defer func() { _ = recover() }()
    f()
  }()
  func() {
    defer func() {
      r := recover()
      if r != "panic-func" { panic("expected re-panic") }
    }()
    f()
  }()

  fVal := sync.OnceValue(func() int { panic("panic-val") })
  func() {
    defer func() { _ = recover() }()
    fVal()
  }()
  func() {
    defer func() {
      r := recover()
      if r != "panic-val" { panic("expected re-panic") }
    }()
    fVal()
  }()

  fVals := sync.OnceValues(func() (int, string) { panic("panic-vals") })
  func() {
    defer func() { _ = recover() }()
    fVals()
  }()
  func() {
    defer func() {
      r := recover()
      if r != "panic-vals" { panic("expected re-panic") }
    }()
    fVals()
  }()
}
`,
		},
		async (dir) => {
			const out = compileDir(dir);
			new Function(out.js)();
		},
	);
});

section("test-runner — generated driver");

test("generateTestDriver writes the tests table and the run call per package kind", () => {
	const names = {
		testNames: ["TestA", "TestB"],
		benchNames: ["BenchmarkA"],
		testMain: null,
	};
	const sync = generateTestDriver("pkg", "both", names);
	assertContains(sync, "package pkg");
	assertContains(
		sync,
		"func GofrontRunTests(run, bench string, verbose bool) int",
	);
	assertContains(sync, '{Name: "TestA", F: TestA},');
	assertContains(sync, '{Name: "BenchmarkA", F: BenchmarkA},');
	assertContains(sync, "return m.Run()");
	assert(!sync.includes("async"), "a both package is driven synchronously");

	const js = generateTestDriver("pkg", "js", names);
	assertContains(js, "async func GofrontRunTests");
	assertContains(js, "return await m.RunAsync()");

	const main = generateTestDriver("pkg", "js", {
		...names,
		testMain: "TestMain",
	});
	assertContains(main, "TestMain(m)");
	assertContains(main, "return m.ExitCode()");
	assert(!main.includes("async"), "TestMain drives the run itself");

	assertContains(
		generateTestDriver("pkg", "wasm", { testNames: [], benchNames: [] }),
		"[]testing.GofrontTest{}",
	);
});

test("the driver is compiled in memory and never written to the package", async () => {
	await withTempDir(
		{
			"ro.go": "package ro\nfunc One() int { return 1 }\n",
			"ro_test.go": `package ro
import "testing"
func TestOne(t *testing.T) { if One() != 1 { t.Fatal("one") } }
`,
		},
		async (dir) => {
			const before = readdirSync(dir).sort();
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 0);
			assertEqual(readdirSync(dir).sort().join(","), before.join(","));
		},
	);
});

test("a package without tests reports [no tests to run] without a driver", async () => {
	await withTempDir(
		{
			"nt_test.go": `package nt
import "testing"
func helper(t *testing.T) {}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "[no tests to run]");
		},
	);
});

section("test-runner — async tests and subtests");

test("an async test that fails or panics after await fails and the run goes on", async () => {
	await withTempDir(
		{
			"as_test.go": `package as
import (
	"testing"
	"time"
)
async func TestLate(t *testing.T) {
	time.Sleep(2 * time.Millisecond)
	t.Error("late error")
}
async func TestPanicsLate(t *testing.T) {
	time.Sleep(2 * time.Millisecond)
	panic("late boom")
}
async func TestFine(t *testing.T) {
	time.Sleep(2 * time.Millisecond)
}
func TestSync(t *testing.T) {}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "--- FAIL: TestLate");
			assertContains(result.stdout, "late error");
			assertContains(result.stdout, "panic: late boom");
			assertContains(result.stdout, "--- PASS: TestFine");
			assertContains(result.stdout, "--- PASS: TestSync");
		},
	);
});

test("a failing async subtest fails its parent before the summary", async () => {
	await withTempDir(
		{
			"sub_test.go": `package sub
import (
	"testing"
	"time"
)
func TestParent(t *testing.T) {
	t.Run("late", async func(t *testing.T) {
		time.Sleep(2 * time.Millisecond)
		t.Error("async sub failed")
	})
	t.Run("now", func(t *testing.T) {})
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "--- FAIL: TestParent/late");
			assertContains(result.stdout, "--- FAIL: TestParent (");
			assert(
				result.stdout.indexOf("--- FAIL: TestParent (") <
					result.stdout.indexOf("FAIL\tsub"),
				"the parent reports before the summary",
			);
		},
	);
});

test("async tests cannot be combined with TestMain", async () => {
	await withTempDir(
		{
			"tm_test.go": `package tm
import "testing"
func TestMain(m *testing.M) { m.Run() }
async func TestAsync(t *testing.T) {}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 1);
			assertContains(
				result.stderr,
				"async test functions cannot be combined with TestMain",
			);
		},
	);
});

section("test-runner — example functions");

test("generateTestDriver writes the examples table", () => {
	const driver = generateTestDriver("pkg", "both", {
		testNames: [],
		benchNames: [],
		examples: [
			{ name: "ExampleA", output: "a\n", unordered: false },
			{ name: "ExampleB", output: "b\n", unordered: true },
		],
	});
	assertContains(driver, "package pkg");
	assertContains(
		driver,
		'{Name: "ExampleA", F: ExampleA, Output: "a\\n", Unordered: false},',
	);
	assertContains(
		driver,
		'{Name: "ExampleB", F: ExampleB, Output: "b\\n", Unordered: true},',
	);
	assertContains(driver, "[]testing.GofrontTest{}");
});

test("runTests runs an Example and checks its // Output: comment", async () => {
	await withTempDir(
		{
			"ex.go": `//gofront:target both
package ex
func Greet() string { return "hi" }
`,
			"ex_test.go": `package ex
import "fmt"
func ExampleGreet() {
	fmt.Println(Greet())
	// Output: hi
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "=== RUN   ExampleGreet");
			assertContains(result.stdout, "--- PASS: ExampleGreet");
			assertContains(result.stdout, "ok  \tex [js]");
			assertContains(result.stdout, "ok  \tex [wasm]");
		},
	);
});

test("runTests fails an Example whose output does not match", async () => {
	await withTempDir(
		{
			"f.go": `//gofront:target both
package fpkg
`,
			"f_test.go": `package fpkg
import "fmt"
func ExampleBad() {
	fmt.Println("got wrong")
	// Output: right
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "--- FAIL: ExampleBad");
			assertContains(result.stdout, "got:");
			assertContains(result.stdout, "got wrong");
			assertContains(result.stdout, "want:");
			assertContains(result.stdout, "right");
			assertContains(result.stdout, "FAIL\tfpkg [js]");
			assertContains(result.stdout, "FAIL\tfpkg [wasm]");
		},
	);
});

test("runTests checks // Unordered output: ignoring line order", async () => {
	await withTempDir(
		{
			"u.go": `//gofront:target both
package upkg
`,
			"u_test.go": `package upkg
import "fmt"
func ExampleOrder() {
	fmt.Println("a")
	fmt.Println("b")
	// Unordered output: b
	// a
}
func ExampleWrongOrder() {
	fmt.Println("a")
	fmt.Println("b")
	// Unordered output: a
	// c
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "--- PASS: ExampleOrder");
			assertContains(result.stdout, "--- FAIL: ExampleWrongOrder");
			assertContains(result.stdout, "want (unordered):");
		},
	);
});

test("an example with an empty // Output: is run and expected to print nothing", async () => {
	await withTempDir(
		{
			"e.go": `//gofront:target both
package empkg
`,
			"e_test.go": `package empkg
import "fmt"
func ExampleQuiet() {
	// Output:
}
func ExampleNoisy() {
	fmt.Println("oops")
	// Output:
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "--- PASS: ExampleQuiet");
			assertContains(result.stdout, "--- FAIL: ExampleNoisy");
		},
	);
});

test("an example without an output comment is compiled but not run", async () => {
	await withTempDir(
		{
			"n.go": `//gofront:target both
package npkg
`,
			"n_test.go": `package npkg
import "fmt"
func ExampleSilent() {
	fmt.Println("SHOULD_NOT_APPEAR")
}
func ExampleRuns() {
	fmt.Println("runs")
	// Output: runs
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "--- PASS: ExampleRuns");
			assert(
				!result.stdout.includes("ExampleSilent"),
				"the example without an output comment must not run",
			);
			assert(
				!result.stdout.includes("SHOULD_NOT_APPEAR"),
				"its output must never reach the run",
			);
		},
	);
	await withTempDir(
		{
			"c_test.go": `package cpkg
func ExampleBroken() {
	UndefinedFunc()
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 1);
			assertContains(result.stderr, "build failed");
			assertContains(result.stderr, "UndefinedFunc");
		},
	);
});

test("runTests fails a panicking example with its panic text", async () => {
	await withTempDir(
		{
			"p.go": `//gofront:target both
package ppkg
`,
			"p_test.go": `package ppkg
import "fmt"
func ExampleBoom() {
	fmt.Println("before")
	panic("boom")
	// Output: before
}
func ExampleAfter() {
	fmt.Println("still runs")
	// Output: still runs
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 1);
			assertContains(result.stdout, "--- FAIL: ExampleBoom");
			assertContains(result.stdout, "panic: boom");
			assertContains(result.stdout, "--- PASS: ExampleAfter");
		},
	);
});

test("runTests filters examples by -run", async () => {
	await withTempDir(
		{
			"r.go": `//gofront:target both
package rpkg
`,
			"r_test.go": `package rpkg
import "fmt"
func ExampleSelected() {
	fmt.Println("sel")
	// Output: sel
}
func ExampleUnselected() {
	fmt.Println("un")
	// Output: un
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
				run: "Selected",
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "--- PASS: ExampleSelected");
			assert(
				!result.stdout.includes("ExampleUnselected"),
				"the unselected example must not run",
			);
		},
	);
});

section("test-runner — external test packages");

test("a foo_test file importing the package under test runs alongside internal tests", async () => {
	await withTempDir(
		{
			"foo.go": `//gofront:target both
package foo

func Add(a, b int) int { return a + b }
`,
			"internal_test.go": `package foo

import "testing"

func TestInternal(t *testing.T) {
	if Add(1, 2) != 3 {
		t.Fatal("Add(1, 2) != 3")
	}
}
`,
			"external_test.go": `package foo_test

import (
	"testing"

	"."
)

func TestExternal(t *testing.T) {
	if foo.Add(2, 4) != 6 {
		t.Fatal("Add(2, 4) != 6")
	}
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "--- PASS: TestInternal");
			assertContains(result.stdout, "--- PASS: TestExternal");
			assertContains(result.stdout, "ok  \tfoo [js]");
			assertContains(result.stdout, "ok  \tfoo [wasm]");
		},
	);
});

test("an x_test Example runs under an aliased import and is checked", async () => {
	await withTempDir(
		{
			"greet.go": `//gofront:target both
package greet

func Greet() string { return "hi" }
`,
			"ext_test.go": `package greet_test

import (
	"fmt"
	"testing"

	g "."
)

func ExampleGreet() {
	fmt.Println(g.Greet())
	// Output: hi
}

func TestAliased(t *testing.T) {
	if g.Greet() != "hi" {
		t.Fatal("Greet() != hi")
	}
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "=== RUN   ExampleGreet");
			assertContains(result.stdout, "--- PASS: ExampleGreet");
			assertContains(result.stdout, "--- PASS: TestAliased");
		},
	);
});

test("a qualified use before a same-name local declaration compiles and runs", async () => {
	await withTempDir(
		{
			"foo.go": `//gofront:target both
package foo

type Box struct{ X int }
`,
			"shadow_test.go": `package foo_test

import (
	"testing"

	f "."
)

func TestUseBeforeDeclare(t *testing.T) {
	b := f.Box{X: 1}
	f := 5
	if b.X != 1 || f != 5 {
		t.Fatal("shadowed names disagree")
	}
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "--- PASS: TestUseBeforeDeclare");
			assertContains(result.stdout, "ok  \tfoo [js]");
			assertContains(result.stdout, "ok  \tfoo [wasm]");
		},
	);
});

test("a qualified use after an inner block that declared the same name compiles", async () => {
	await withTempDir(
		{
			"foo.go": `//gofront:target both
package foo

type Box struct{ X int }
`,
			"scope_test.go": `package foo_test

import (
	"testing"

	f "."
)

func TestBlockScope(t *testing.T) {
	{
		f := 5
		if f != 5 {
			t.Fatal("local f != 5")
		}
	}
	b := f.Box{X: 1}
	if b.X != 1 {
		t.Fatal("b.X != 1")
	}
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "--- PASS: TestBlockScope");
			assertContains(result.stdout, "ok  \tfoo [js]");
			assertContains(result.stdout, "ok  \tfoo [wasm]");
		},
	);
});

test("a qualified use inside a closure before the enclosing local is declared compiles", async () => {
	await withTempDir(
		{
			"foo.go": `//gofront:target both
package foo

type Box struct{ X int }
`,
			"closure_test.go": `package foo_test

import (
	"testing"

	f "."
)

func TestClosureScope(t *testing.T) {
	cl := func() int {
		b := f.Box{X: 1}
		return b.X
	}
	f := 5
	if cl() != 1 || f != 5 {
		t.Fatal("closure and local disagree")
	}
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "--- PASS: TestClosureScope");
			assertContains(result.stdout, "ok  \tfoo [js]");
			assertContains(result.stdout, "ok  \tfoo [wasm]");
		},
	);
});

test("a qualified use in a later switch clause compiles when an earlier clause declared the name", async () => {
	await withTempDir(
		{
			"foo.go": `//gofront:target both
package foo

type Box struct{ X int }
`,
			"clause_test.go": `package foo_test

import (
	"testing"

	f "."
)

func TestClauseScope(t *testing.T) {
	x := 1
	switch x {
	case 1:
		f := 5
		if f != 5 {
			t.Fatal("local f != 5")
		}
	case 2:
		b := f.Box{X: 1}
		if b.X != 1 {
			t.Fatal("b.X != 1")
		}
	}
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "--- PASS: TestClauseScope");
			assertContains(result.stdout, "ok  \tfoo [js]");
			assertContains(result.stdout, "ok  \tfoo [wasm]");
		},
	);
});

test("a type-switch variable named like the import still hides it inside its clauses", async () => {
	await withTempDir(
		{
			"foo.go": `//gofront:target both
package foo

type Box struct{ X int }
`,
			"typeswitch_test.go": `package foo_test

import (
	"testing"

	f "."
)

func TestTypeSwitchShadow(t *testing.T) {
	var v any = "s"
	switch f := v.(type) {
	case string:
		b := f.Box{X: 1}
		_ = b
	}
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 1);
			assertContains(result.stderr, "[build failed]");
		},
	);
});

test("a qualified type before a same-name local declaration compiles", async () => {
	await withTempDir(
		{
			"foo.go": `//gofront:target both
package foo

type Box struct{ X int }
`,
			"typename_test.go": `package foo_test

import (
	"testing"

	f "."
)

func TestTypeBeforeDeclare(t *testing.T) {
	var b f.Box
	f := 5
	_ = b
	_ = f
	if f != 5 {
		t.Fatal("f != 5")
	}
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "--- PASS: TestTypeBeforeDeclare");
			assertContains(result.stdout, "ok  \tfoo [js]");
			assertContains(result.stdout, "ok  \tfoo [wasm]");
		},
	);
});

test("a qualified type after a same-name local declaration still fails the build", async () => {
	await withTempDir(
		{
			"foo.go": `//gofront:target both
package foo

type Box struct{ X int }
`,
			"typename_test.go": `package foo_test

import (
	"testing"

	f "."
)

func TestTypeDeclareFirst(t *testing.T) {
	f := 5
	var b f.Box
	_ = b
	_ = f
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 1);
			assertContains(result.stderr, "[build failed]");
		},
	);
});

test("a qualified use after a same-name local declaration still fails the build", async () => {
	await withTempDir(
		{
			"foo.go": `//gofront:target both
package foo

type Box struct{ X int }
`,
			"shadow_test.go": `package foo_test

import (
	"testing"

	f "."
)

func TestDeclareFirst(t *testing.T) {
	f := 5
	b := f.Box{X: 1}
	if f != 5 || b.X != 1 {
		t.Fatal("mismatch")
	}
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 1);
			assertContains(result.stderr, "[build failed]");
		},
	);
});

test("bare func Example enforces zero-param, void-return, and non-async guards", async () => {
	await withTempDir(
		{
			"ex_test.go": `package ex

import (
	"fmt"
	"testing"
)

func Example(x int) {
	fmt.Println(x)
	// Output: 1
}

func TestOk(t *testing.T) {}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "--- PASS: TestOk");
		},
	);
	await withTempDir(
		{
			"ex_test.go": `package ex

import (
	"fmt"
	"testing"
)

func Example() int {
	fmt.Println(1)
	return 1
	// Output: 1
}

func TestOk(t *testing.T) {}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "--- PASS: TestOk");
		},
	);
	await withTempDir(
		{
			"ex_test.go": `package ex

import (
	"fmt"
	"testing"
)

async func Example() {
	fmt.Println("hi")
	// Output: hi
}

func TestOk(t *testing.T) {}
`,
		},
		async (dir) => {
			const result = await runTests(dir, {
				captureOutput: true,
				verbose: true,
			});
			assertEqual(result.exitCode, 0);
			assertContains(result.stdout, "--- PASS: TestOk");
		},
	);
});

test("x_test compiles separately from the package under test (private helpers isolated, unexported rejected)", async () => {
	for (const target of ["js", "both", "wasm"]) {
		await withTempDir(
			{
				"p.go": `//gofront:target ${target}
package p

func secret() int { return 42 }
func Public() int { return secret() }
`,
				"p_test.go": `package p

import "testing"

func TestBoth(t *testing.T) {
	if secret() != 42 {
		t.Fatal("internal secret")
	}
}
`,
				"p_ext_test.go": `package p_test

import (
	"testing"
	"."
)

func secret() int { return 99 }

func TestBoth(t *testing.T) {
	if p.Public() != 42 || secret() != 99 {
		t.Fatal("external secret")
	}
}
`,
			},
			async (dir) => {
				const result = await runTests(dir, {
					captureOutput: true,
					verbose: true,
				});
				assertEqual(result.exitCode, 0);
				assertContains(result.stdout, "--- PASS: TestBoth");
			},
		);
	}
	await withTempDir(
		{
			"p.go": `package p

func secret() int { return 42 }
func Public() int { return secret() }
`,
			"p_ext_test.go": `package p_test

import (
	"testing"
	"."
)

func TestLeak(t *testing.T) {
	_ = p.secret()
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(result.exitCode, 1);
			assertContains(result.stderr, "not exported by package p");
		},
	);
});

test("gofront test succeeds on packages declaring fmt or _gf_fmt", async () => {
	const cases = [
		[
			"func fmt",
			"package a\nfunc fmt() int { return 42 }\n",
			`package a
import "testing"
func TestA(t *testing.T) { if fmt() != 42 { t.Fail() } }
`,
		],
		[
			"var fmt",
			"package a\nvar fmt = 42\n",
			`package a
import "testing"
func TestA(t *testing.T) { if fmt != 42 { t.Fail() } }
`,
		],
		[
			"type fmt",
			"package a\ntype fmt struct{ X int }\n",
			`package a
import "testing"
func TestA(t *testing.T) { v := fmt{X: 42}; if v.X != 42 { t.Fail() } }
`,
		],
		[
			"const fmt",
			"package a\nconst fmt = 42\n",
			`package a
import "testing"
func TestA(t *testing.T) { if fmt != 42 { t.Fail() } }
`,
		],
		[
			"func fmt and func _gf_fmt",
			"package a\nfunc fmt() int { return 40 }\nfunc _gf_fmt() int { return 2 }\n",
			`package a
import "testing"
func TestA(t *testing.T) { if fmt()+_gf_fmt() != 42 { t.Fail() } }
`,
		],
	];
	for (const [label, src, testSrc] of cases) {
		await withTempDir(
			{
				"a.go": src,
				"a_test.go": testSrc,
			},
			async (dir) => {
				const result = await runTests(dir, { captureOutput: true });
				assertEqual(
					result.exitCode,
					0,
					`${label}: stderr=${result.stderr}\nstdout=${result.stdout}`,
				);
			},
		);
	}
});

test("x_test package importing fmt runs cleanly when the package under test imports strings", async () => {
	await withTempDir(
		{
			"util.go": `package util

import "strings"

func Shout(s string) string { return strings.ToUpper(s) }
`,
			"util_test.go": `package util_test

import (
	"fmt"
	"testing"

	"."
)

func ExampleShout() {
	fmt.Println(util.Shout("hi"))
	// Output: HI
}

func TestShout(t *testing.T) {
	if got := util.Shout("go"); got != "GO" {
		t.Fatalf("got %q, want GO", got)
	}
}
`,
		},
		async (dir) => {
			const result = await runTests(dir, { captureOutput: true });
			assertEqual(
				result.exitCode,
				0,
				`stderr=${result.stderr}\nstdout=${result.stdout}`,
			);
		},
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
