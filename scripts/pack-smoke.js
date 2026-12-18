// GoFront published-tarball smoke test — run by `npm run test:pack`.
//
// Packs the tarball with `npm pack --ignore-scripts`, installs it into a
// fresh directory, and builds and runs one `js` program (fmt + strings) and
// one `wasm` program using defer/recover with the installed `gofront`
// binary: the published package must contain everything a fresh install
// needs (`src/` and `stdlib/`). Below MIN_WASM_NODE_MAJOR the wasm build is
// expected to fail with the Node 25 message instead, so the script also
// passes on the Node floor job (Node 22.13).

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { MIN_WASM_NODE_MAJOR } from "../src/compiler.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// One `js` program using fmt and strings, and one `wasm` program whose
// recovered value proves exception handling (defer/panic/recover) works.
const JS_PROGRAM = `package main

import (
	"fmt"
	"strings"
)

func main() {
	fmt.Println(strings.ToUpper("gofront"))
}
`;

const WASM_PROGRAM = `//gofront:target wasm
package main

func recovered() (r int) {
	defer func() {
		if recover() != nil {
			r = 2
		}
	}()
	panic("x")
}

func main() {
	println(recovered())
}
`;

// Runs the linked app.wasm behind the built app.js: the facade loads
// __GOFRONT_WASM_BYTES when it is set, so no fetch is needed under Node.
const WASM_RUNNER = `import { readFileSync } from "node:fs";
globalThis.__GOFRONT_WASM_BYTES = readFileSync(
	new URL("./out/app.wasm", import.meta.url),
);
const lines = [];
const log = console.log;
console.log = (...args) => lines.push(args.join(" "));
try {
	await import("./out/app.js");
} finally {
	console.log = log;
}
process.stdout.write(lines.join("\\n") + "\\n");
`;

function fail(message) {
	console.error(`pack-smoke: ${message}`);
	process.exit(1);
}

// One command of the smoke test; the installed binary runs under the Node
// that runs this script (the floor job's Node 22.13 included).
function run(bin, args, cwd) {
	return spawnSync(bin, args, { cwd, encoding: "utf8", timeout: 300_000 });
}

function main() {
	const dir = mkdtempSync(join(tmpdir(), "gofront-pack-smoke-"));
	try {
		// Pack the tarball into the temp dir, never into the repo.
		const pack = spawnSync(
			"npm",
			["pack", "--ignore-scripts", "--pack-destination", dir],
			{ cwd: ROOT, encoding: "utf8", timeout: 300_000 },
		);
		if (pack.status !== 0) fail(`npm pack failed:\n${pack.stderr}`);
		const packed = pack.stdout.trim().split("\n").at(-1);
		const tarball = packed.includes(sep) ? resolve(packed) : join(dir, packed);

		// Install it into the fresh dir: node_modules/gofront plus the
		// `.bin/gofront` link a consumer gets.
		const install = spawnSync(
			"npm",
			["install", "--ignore-scripts", "--no-audit", "--no-fund", tarball],
			{ cwd: dir, encoding: "utf8", timeout: 300_000 },
		);
		if (install.status !== 0)
			fail(`installing the tarball failed:\n${install.stderr}`);
		const gofront = join(dir, "node_modules", ".bin", "gofront");

		// The js program: build with the installed gofront, run app.js.
		const jsDir = join(dir, "app");
		mkdirSync(jsDir);
		writeFileSync(join(jsDir, "main.go"), JS_PROGRAM);
		const jsBuild = run(gofront, ["build", ".", "-o", "out"], jsDir);
		if (jsBuild.status !== 0)
			fail(
				`the js program did not build:\n${jsBuild.stdout}\n${jsBuild.stderr}`,
			);
		const jsRun = run(process.execPath, [join(jsDir, "out", "app.js")], jsDir);
		if (jsRun.status !== 0 || !jsRun.stdout.includes("GOFRONT"))
			fail(
				`the js program did not print GOFRONT (status ${jsRun.status}):\n${jsRun.stdout}\n${jsRun.stderr}`,
			);

		// The wasm program: below the WASM floor the build must fail with the
		// Node requirement; on the floor it builds and runs behind app.wasm.
		const wasmDir = join(dir, "wasm-app");
		mkdirSync(wasmDir);
		writeFileSync(join(wasmDir, "main.go"), WASM_PROGRAM);
		writeFileSync(join(wasmDir, "run.mjs"), WASM_RUNNER);
		const wasmBuild = run(gofront, ["build", ".", "-o", "out"], wasmDir);
		const major = Number.parseInt(process.version.replace(/^v/, ""), 10);
		if (major < MIN_WASM_NODE_MAJOR) {
			if (wasmBuild.status === 0)
				fail("the wasm program built below the WASM floor");
			const out = wasmBuild.stdout + wasmBuild.stderr;
			if (!out.includes(`requires Node ${MIN_WASM_NODE_MAJOR}+`))
				fail(
					`the wasm build on ${process.version} did not report the Node ${MIN_WASM_NODE_MAJOR} requirement:\n${out}`,
				);
			console.log(
				`pack-smoke ok: the js program built and ran; the wasm build on ${process.version} was refused with the Node ${MIN_WASM_NODE_MAJOR} requirement`,
			);
			return;
		}
		if (wasmBuild.status !== 0)
			fail(
				`the wasm program did not build:\n${wasmBuild.stdout}\n${wasmBuild.stderr}`,
			);
		const wasmRun = run(process.execPath, [join(wasmDir, "run.mjs")], wasmDir);
		if (wasmRun.status !== 0 || !wasmRun.stdout.includes("2"))
			fail(
				`the wasm program did not print 2 (status ${wasmRun.status}):\n${wasmRun.stdout}\n${wasmRun.stderr}`,
			);
		console.log(
			`pack-smoke ok: the js and wasm programs built and ran on ${process.version}`,
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

main();
