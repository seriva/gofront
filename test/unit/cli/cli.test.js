// GoFront test suite — CLI process smoke tests

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	assert,
	assertContains,
	assertRejects,
	ROOT,
	section,
	summarize,
	test,
	withTempDir,
} from "../helpers.js";

section("CLI process smoke tests");

const CLI = join(ROOT, "src", "index.js");

function cli(args) {
	const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
	return {
		stdout: r.stdout ?? "",
		stderr: r.stderr ?? "",
		code: r.status ?? 1,
	};
}

// A long-running command is killed as soon as stderr shows `needle`, so the
// test waits only as long as startup takes; the deadline only bounds a hang.
const DEV_DEADLINE_MS = 10_000;

function waitForStderr(args, needle, deadlineMs) {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, args, {
			stdio: ["ignore", "ignore", "pipe"],
		});
		let stderr = "";
		let done = false;
		const finish = (err) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			child.kill();
			if (err) reject(err);
			else resolve(stderr);
		};
		const timer = setTimeout(
			() =>
				finish(
					new Error(
						`no "${needle}" on stderr within ${deadlineMs} ms; got: ${stderr}`,
					),
				),
			deadlineMs,
		);
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (s) => {
			stderr += s;
			if (stderr.includes(needle)) finish();
		});
		child.on("error", finish);
		child.on("exit", (code) =>
			finish(
				new Error(`exited with ${code} before "${needle}"; stderr: ${stderr}`),
			),
		);
	});
}

test("--version prints version", () => {
	const { stdout, code } = cli(["--version"]);
	assert(code === 0, `expected exit 0, got ${code}`);
	assert(stdout.startsWith("gofront "), `unexpected output: ${stdout}`);
});

test("--help exits 0 and prints usage", () => {
	const { stdout, code } = cli(["--help"]);
	assert(code === 0, `expected exit 0, got ${code}`);
	assertContains(stdout, "gofront");
	assertContains(stdout, "Usage");
});

test("compiles single file to stdout", () => {
	withTempDir(
		{ "main.go": 'package main\nfunc main() { console.log("hello smoke") }\n' },
		(dir) => {
			const { stdout, code } = cli([join(dir, "main.go")]);
			assert(code === 0, `expected exit 0, got ${code}`);
			assertContains(stdout, "hello smoke");
		},
	);
});

test("exits with error on non-existent input file", () => {
	const { code, stderr } = cli(["/nonexistent/path/file.go"]);
	assert(code !== 0, "expected non-zero exit");
	assertContains(stderr, "gofront:");
});

test("gofront init initializes project in directory", () => {
	withTempDir((dir) => {
		const { code } = cli(["init", dir]);
		assert(code === 0, "expected exit 0 on init");
	});
});

test("gofront check exits 0 on valid directory", () => {
	withTempDir(
		{ "main.go": 'package main\nfunc main() { console.log("check ok") }\n' },
		(dir) => {
			const { code, stderr } = cli(["check", dir]);
			assert(code === 0, `expected exit 0, got ${code}: ${stderr}`);
		},
	);
});

test("gofront build compiles package to output directory", () => {
	withTempDir(
		{ "main.go": 'package main\nfunc main() { console.log("built") }\n' },
		(dir) => {
			const outDir = join(dir, "dist");
			const { code } = cli(["build", dir, "-o", outDir]);
			assert(code === 0, "expected exit 0 on build");
		},
	);
});

test("gofront single file with -o and --check and debug dumps", () => {
	withTempDir(
		{ "main.go": 'package main\nfunc main() { console.log("flags") }\n' },
		(dir) => {
			const file = join(dir, "main.go");
			const out = join(dir, "out.js");
			const resOut = cli([file, "-o", out]);
			assert(resOut.code === 0, "expected exit 0 on -o");

			const resChk = cli([file, "--check"]);
			assert(resChk.code === 0, "expected exit 0 on --check");

			const resTok = cli([file, "--tokens"]);
			assert(resTok.code === 0, "expected exit 0 on --tokens");

			const resAst = cli([file, "--ast"]);
			assert(resAst.code === 0, "expected exit 0 on --ast");
		},
	);
});

test("gofront test smoke test", () => {
	withTempDir(
		{
			"main.go": "package main\nfunc Add(a, b int) int { return a + b }\n",
			"main_test.go":
				'package main\nimport "testing"\nfunc TestAdd(t *testing.T) { if Add(1, 2) != 3 { t.Fatal("fail") } }\n',
		},
		(dir) => {
			const { code, stdout } = cli(["test", dir]);
			assert(code === 0, "expected exit 0 on test");
			assertContains(stdout, "PASS");
		},
	);
});

test("waitForStderr returns once the needle appears and kills the child", async () => {
	const keepAlive =
		"process.stderr.write('ready\\n'); setInterval(() => {}, 1000)";
	const start = Date.now();
	const stderr = await waitForStderr(["-e", keepAlive], "ready", 5000);
	assertContains(stderr, "ready");
	assert(Date.now() - start < 5000, "returned before the deadline");
	await assertRejects(
		() => waitForStderr(["-e", keepAlive], "never", 300),
		'no "never" on stderr within 300 ms',
	);
});

test("gofront dev <dir> starts dev server and prints running url", () =>
	withTempDir(
		{
			"src/main.go":
				'package main\nfunc main() { console.log("dev running") }\n',
			"index.html": "<h1>Dev</h1>",
		},
		async (dir) => {
			const stderr = await waitForStderr(
				[CLI, "dev", dir, "--port", "3899"],
				"dev server running",
				DEV_DEADLINE_MS,
			);
			assertContains(stderr, "dev server running → http://localhost:3899");
		},
	));

test("--watch starts, builds, and emits 'watching' message", () =>
	withTempDir(
		{ "main.go": 'package main\nfunc main() { console.log("hi") }\n' },
		async (dir) => {
			const stderr = await waitForStderr(
				[CLI, join(dir, "main.go"), "--watch"],
				"watching",
				DEV_DEADLINE_MS,
			);
			assertContains(stderr, "OK");
		},
	));

test("--watch with compile error logs ERROR without exiting", () =>
	withTempDir(
		{ "bad.go": "package main\nfunc main() { notDefined }\n" },
		async (dir) => {
			const stderr = await waitForStderr(
				[CLI, join(dir, "bad.go"), "--watch"],
				"watching",
				DEV_DEADLINE_MS,
			);
			assertContains(stderr, "ERROR");
		},
	));

test("--watch -o writes output file on initial build", () =>
	withTempDir(
		{ "main.go": 'package main\nfunc main() { console.log("hi") }\n' },
		async (dir) => {
			const outFile = join(dir, "out.js");
			const stderr = await waitForStderr(
				[CLI, join(dir, "main.go"), "--watch", "-o", outFile],
				"watching",
				DEV_DEADLINE_MS,
			);
			assertContains(stderr, "OK");
			assertContains(stderr, "wrote");
			assert(existsSync(outFile), "out.js written");
		},
	));

section("CLI startup — lazy module loading");

// Every module `src/index.js` pulls in at load time, before any command
// runs: static `import`/`export … from` specifiers only.  Dynamic
// `import()` and `createRequire(…)(…)` loads happen on first use and are
// not part of the closure.
function staticImports(file) {
	const specs = [];
	for (const line of readFileSync(file, "utf8").split("\n")) {
		if (!/^(?:import|export)\b|^\}\s*from\b/.test(line)) continue;
		const m =
			line.match(/^import\s*["']([^"']+)["']/) ??
			line.match(/\bfrom\s*["']([^"']+)["']/);
		if (!m) continue;
		const spec = m[1];
		if (spec.startsWith("./") || spec.startsWith("../"))
			specs.push(resolve(dirname(file), spec));
	}
	return specs;
}

function staticImportClosure(entry) {
	const seen = new Set();
	const stack = [entry];
	while (stack.length) {
		const file = stack.pop();
		if (seen.has(file)) continue;
		seen.add(file);
		for (const spec of staticImports(file)) stack.push(spec);
	}
	return seen;
}

test("CLI entry does not statically load dev server, test runner, vendor or PWA", () => {
	const paths = new Set(
		[...staticImportClosure(join(ROOT, "src", "index.js"))].map((f) =>
			relative(ROOT, f),
		),
	);
	for (const mod of [
		"src/cli/dev-server.js",
		"src/cli/test-runner.js",
		"src/cli/vendor.js",
		"src/cli/pwa.js",
	]) {
		assert(!paths.has(mod), `src/index.js still statically loads ${mod}`);
	}
	// `isGoFrontWasm` lives in the dependency-free encoder, so the CLI entry
	// needs it without loading the WASM backend.
	const cliCore = staticImports(join(ROOT, "src", "cli", "cli-core.js"));
	assert(
		cliCore.includes(join(ROOT, "src", "backend", "wasm", "encode.js")),
		"isGoFrontWasm must be imported from src/backend/wasm/encode.js",
	);
});

test("CLI entry statically loads no WASM backend module except the encoder", () => {
	const backend = [...staticImportClosure(join(ROOT, "src", "index.js"))]
		.map((f) => relative(ROOT, f))
		.filter((p) => p.startsWith("src/backend/wasm/"));
	assert(
		backend.length === 1 && backend[0] === "src/backend/wasm/encode.js",
		`src/index.js still statically loads WASM backend modules: ${backend.join(", ")}`,
	);
});

// The test worker itself has the backend loaded through helpers.js, so the
// lazy load is observed in a child process: a `module.registerHooks` resolve
// hook counts `/src/backend/wasm/` URLs while `compileFiles` runs.
test("WASM backend loads only on the first WASM compile", () => {
	withTempDir(
		{
			"main.go":
				"package main\n\nfunc main() {\n\ta := 1\n\tb := 2\n\t_ = a + b\n}\n",
		},
		(dir) => {
			const hook = join(dir, "resolve-count.mjs");
			writeFileSync(
				hook,
				`import { appendFileSync } from "node:fs";
import { registerHooks } from "node:module";

let count = 0;
registerHooks({
\tresolve(specifier, context, nextResolve) {
\t\tconst resolved = nextResolve(specifier, context);
\t\tif (resolved.url.includes("/src/backend/wasm/")) count += 1;
\t\treturn resolved;
\t},
});
process.on("exit", () =>
\tappendFileSync(process.env.WASM_RESOLVE_OUT, count + "\\n"),
);
`,
			);
			const child = join(dir, "compile-once.mjs");
			writeFileSync(
				child,
				`import { compileFiles } from ${JSON.stringify(
					pathToFileURL(join(ROOT, "src", "compiler.js")).href,
				)};

const [file, target] = process.argv.slice(2);
const res = compileFiles([file], { forceTarget: target });
if (target === "wasm" && !res.wasm) throw new Error("no wasm emitted");
`,
			);
			const runCount = (target, outFile) => {
				const r = spawnSync(
					process.execPath,
					[
						"--import",
						pathToFileURL(hook).href,
						child,
						join(dir, "main.go"),
						target,
					],
					{
						encoding: "utf8",
						env: { ...process.env, WASM_RESOLVE_OUT: outFile },
					},
				);
				assert(r.status === 0, `child failed (exit ${r.status}): ${r.stderr}`);
				return Number(readFileSync(outFile, "utf8").trim());
			};
			const jsResolved = runCount("js", join(dir, "js-count.txt"));
			const wasmResolved = runCount("wasm", join(dir, "wasm-count.txt"));
			assert(
				jsResolved === 0,
				`JS-only compile resolved ${jsResolved} backend modules`,
			);
			assert(wasmResolved > 0, "wasm compile resolved no backend modules");
		},
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
