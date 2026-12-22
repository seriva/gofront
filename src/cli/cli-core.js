// CLI compilation core — extracted for direct import in tests.
// index.js retains only arg parsing, dispatch, and process.exit.

import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	watch,
	writeFileSync,
} from "node:fs";
import {
	basename,
	dirname,
	extname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import { isGoFrontWasm } from "../backend/wasm/encode.js";
import {
	CompileError,
	compileDir,
	compilePackageTests,
	compileSingleFile,
} from "../compiler.js";
import { copyAssets } from "./asset-manager.js";
import { colors, formatDiagnostic, log, ms, stamp } from "./colors.js";
import { parseFlags, UsageError } from "./flags.js";
import { minify } from "./minifier.js";
import { loadProjectConfig } from "./project-config.js";

export const GOFRONT_VERSION = JSON.parse(
	readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
).version;

export function runCompile(inputPath, isDir, options) {
	const {
		sourceMap = false,
		outputFile = null,
		dumpTokens = false,
		dumpAst = false,
		emitWat = false,
		wasmOpt = false,
		natives = true,
		forceTarget = null,
		targetOverrides = null,
		rootDir = null,
		checkTests = false,
		checkOnly = false,
		stdlibRoot,
		packageCache,
	} = options ?? {};
	const targetOpts = { natives };
	if (packageCache !== undefined) targetOpts.packageCache = packageCache;
	if (forceTarget) targetOpts.forceTarget = forceTarget;
	if (targetOverrides) targetOpts.targetOverrides = targetOverrides;
	if (rootDir) targetOpts.rootDir = rootDir;
	// `check` type-checks without keeping the output: the stdlib reach still
	// runs (a reached body's errors surface) but its JS text is not generated.
	if (checkOnly) targetOpts.checkOnly = true;
	if (stdlibRoot) targetOpts.stdlibRoot = stdlibRoot;

	if (isDir) {
		const outputDir = outputFile ? dirname(resolve(outputFile)) : resolve(".");
		// `check` compiles the file set `gofront test` compiles, including
		// `_test.go` files, without running anything.
		const compileFn = checkTests ? compilePackageTests : compileDir;
		return compileFn(inputPath, {
			sourceMap,
			outputDir,
			emitWat,
			wasmOpt,
			...targetOpts,
		});
	}

	return compileSingleFile(inputPath, {
		sourceMap,
		outputFile,
		dumpTokens,
		dumpAst,
		emitWat,
		wasmOpt,
		...targetOpts,
	});
}

function unsupportedTargetError(value) {
	return new Error(
		`unsupported --target '${value}' (only 'js' is supported; package targets come from //gofront:target directives or gofront.json "targets")`,
	);
}

// `--js-only` / `--target js` compile every package to JavaScript (A/B
// benchmarking, fallback builds for browsers without WasmGC).
export function parseTargetFlag(argv) {
	if (argv.includes("--js-only")) return "js";
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const value =
			arg === "--target"
				? argv[i + 1]
				: arg.startsWith("--target=")
					? arg.slice("--target=".length)
					: null;
		if (value === null || value === undefined) continue;
		if (value !== "js") throw unsupportedTargetError(value);
		return "js";
	}
	return null;
}

// The same rule for parsers that read the target flag through `parseFlags`:
// `--js-only` forces JS, `--target js` is its alias, anything else is
// rejected, and an absent flag leaves the package directives in charge.
function forceTargetFromFlags(flags) {
	if (flags["js-only"]) return "js";
	const target = flags.target;
	if (target === undefined) return null;
	if (target !== "js") throw unsupportedTargetError(target);
	return "js";
}

// One usage line per command, printed after a usage error the way Go's tools
// print their error and usage, then exit 2.
const COMMAND_USAGE = {
	prep: "gofront prep [dir] [--minify]",
	init: "gofront init [dir]",
	test: "gofront test [dir|dir/...] [--dom] [-v] [-run <regex>] [-bench <regex>]",
	check: "gofront check [dir|dir/...]",
	build: "gofront build [dir] [options]",
	dev: "gofront dev [dir] [options]",
	legacy: "gofront <input> [flags]",
};

// Parses one command's arguments with its flag spec.  A UsageError (unknown
// flag, missing value, missing input) prints its message and the command's
// usage line to stderr and exits 2 — no stack trace.
export function parseCommandArgs(cmd, argv) {
	const parsers = {
		prep: parsePrepArgs,
		init: parseInitArgs,
		test: parseTestArgs,
		check: parseCheckArgs,
		build: parseBuildArgs,
		dev: parseDevArgs,
	};
	try {
		return (parsers[cmd] ?? parseLegacyArgs)(argv);
	} catch (e) {
		if (!(e instanceof UsageError)) throw e;
		console.error(e.message);
		console.error(`Usage: ${COMMAND_USAGE[cmd] ?? COMMAND_USAGE.legacy}`);
		process.exit(2);
	}
}

// Per-package target overrides from `gofront.json` (`"targets": { "engine/physics": "wasm" }`).
function projectTargetOverrides(project) {
	const t = project?.config?.targets;
	return t && typeof t === "object" ? t : null;
}

// Override keys are relative to the project's source root, so every command
// (build, dev, check, test — including `dir/...`) must resolve them against
// the same `rootDir` or a sub-package would see itself as ".".
function projectTargetOptions(project, options = {}) {
	const targetOverrides =
		options.targetOverrides ?? projectTargetOverrides(project);
	if (!targetOverrides) return {};
	return {
		targetOverrides,
		rootDir: options.rootDir ?? project.srcDir,
	};
}

// Creates `dir` and any missing parents.  `mkdirSync(dir, { recursive: true })`
// retries forever when mkdir fails with ENOENT under an existing parent (as it
// does below /proc), so each missing segment is created on its own and the
// first failure is thrown.
export function ensureDir(dir) {
	const missing = [];
	let cur = resolve(dir);
	while (!existsSync(cur)) {
		missing.push(cur);
		const parent = dirname(cur);
		if (parent === cur) break;
		cur = parent;
	}
	for (const d of missing.reverse()) mkdirSync(d);
}

// Writes the JS bundle plus, when the project links wasm packages, the
// sibling `app.wasm` (and `app.wat` when requested).  Stale wasm artifacts
// are removed so a project that drops its wasm packages serves clean output —
// but only when the existing file is one GoFront produced (recognised by its
// `gofront` custom section), so a hand-placed `app.wasm` is left alone.
export function writeCompileOutput(outputFile, result, js = result.js) {
	ensureDir(dirname(outputFile));
	writeFileSync(outputFile, `${js}\n`);
	const wasmFile = join(dirname(outputFile), "app.wasm");
	const watFile = join(dirname(outputFile), "app.wat");
	const wasmMapFile = join(dirname(outputFile), "app.wasm.map");
	const written = [outputFile];
	let ownsWasm = Boolean(result.wasm);
	if (result.wasm) {
		writeFileSync(wasmFile, result.wasm);
		written.push(wasmFile);
		if (result.wasmSourceMap) {
			writeFileSync(wasmMapFile, result.wasmSourceMap);
			written.push(wasmMapFile);
		} else if (existsSync(wasmMapFile)) {
			rmSync(wasmMapFile);
		}
	} else if (existsSync(wasmFile)) {
		if (isGoFrontWasm(readFileSync(wasmFile))) {
			rmSync(wasmFile);
			ownsWasm = true;
			if (existsSync(wasmMapFile)) rmSync(wasmMapFile);
		}
	}
	if (result.wat) {
		writeFileSync(watFile, result.wat);
		written.push(watFile);
	} else if (ownsWasm && existsSync(watFile)) {
		rmSync(watFile);
	}
	return written;
}

export function formatWrittenDesc(written, outputFile = written?.[0] ?? "") {
	if (!written || written.length <= 1) return colors.cyan(outputFile);
	const extras = written
		.slice(1)
		.map((p) => colors.cyan(basename(p)))
		.join(" + ");
	return `${colors.cyan(outputFile)} + ${extras}`;
}

export function maybeMinify(js, options) {
	const {
		minify: doMinify = false,
		mangle = false,
		sourceMap = false,
	} = options ?? {};
	if (!doMinify) return js;
	if (sourceMap)
		throw new Error("--source-map and --minify cannot be used together");
	return minify(js, { mangle });
}

function sanitizeProjectName(dirPath) {
	const base = basename(resolve(dirPath));
	const clean = base
		.toLowerCase()
		.replace(/[^a-z0-9_-]/g, "-")
		.replace(/^[0-9_-]+/, "");
	return clean || "gofront-app";
}

function checkScaffoldConflicts(targetDir, filePaths) {
	const legacyMain = join(targetDir, "main.go");
	const allToCheck = [...filePaths, legacyMain];
	for (const p of allToCheck) {
		if (existsSync(p)) {
			throw new Error(`${p} already exists — nothing written`);
		}
	}
}

function getScaffoldTemplates(targetDir) {
	const projName = sanitizeProjectName(targetDir);
	const indexPath = join(targetDir, "app", "index.html");
	const mainPath = join(targetDir, "app", "src", "main.go");
	const gitignorePath = join(targetDir, ".gitignore");
	const pkgPath = join(targetDir, "package.json");

	const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${projName}</title>
</head>
<body>
  <div id="app"></div>
  <script type="module" src="app.js"></script>
</body>
</html>
`;

	const mainGo = `package main

func main() {
	console.log("Hello from GoFront!")
}
`;

	const gitignore = `dist/
public/
app/vendor.js
app/app.js
node_modules/
`;

	const pkgJson = `${JSON.stringify(
		{
			name: projName,
			type: "module",
			scripts: {
				dev: "gofront dev",
				build: "gofront build",
				test: "gofront test",
				check: "gofront check",
			},
			dependencies: {},
			devDependencies: { gofront: `^${GOFRONT_VERSION}` },
		},
		null,
		2,
	)}\n`;

	return [
		{ path: indexPath, content: html },
		{ path: mainPath, content: mainGo },
		{ path: gitignorePath, content: gitignore },
		{ path: pkgPath, content: pkgJson },
	];
}

export function handleInit(targetDir) {
	try {
		ensureDir(targetDir);
	} catch (e) {
		throw new Error(`cannot create '${targetDir}': ${e.message}`);
	}

	const templates = getScaffoldTemplates(targetDir);
	checkScaffoldConflicts(
		targetDir,
		templates.map((t) => t.path),
	);

	for (const { path: filePath, content } of templates) {
		try {
			ensureDir(dirname(filePath));
			writeFileSync(filePath, content);
		} catch (e) {
			throw new Error(`cannot write '${filePath}': ${e.message}`);
		}
	}

	const mainPath = join(targetDir, "app", "src", "main.go");
	return {
		mainPath,
		files: templates.map((t) => t.path),
	};
}

export async function handlePrep(targetDir, options = {}) {
	const resolvedTarget = resolve(targetDir);
	const assets = copyAssets(resolvedTarget, options.assetConfig);
	// Loaded on demand: only `prep`/`build` need the vendor bundler.
	const { bundleVendor } = await import("./vendor.js");
	const vendor = await bundleVendor(resolvedTarget, options.vendorConfig);
	return { assets, vendor };
}

// `gofront prep` documents one flag; unknown flags are usage errors.
const PREP_FLAGS = [{ name: "minify" }];

export function parsePrepArgs(argv) {
	const { flags, positionals } = parseFlags(argv, PREP_FLAGS);
	return {
		targetDir: positionals[0] ?? ".",
		vendorConfig: flags.minify === true ? { minify: true } : {},
	};
}

export function formatPrepSummary({ assets, vendor }) {
	const lines = [];
	if (assets.copied > 0 || assets.skipped > 0) {
		lines.push(`copied ${assets.copied} assets (${assets.skipped} skipped)`);
	}
	if (vendor.bundled?.length > 0) {
		const dest = Array.isArray(vendor.dest)
			? vendor.dest.join(", ")
			: vendor.dest;
		const min = vendor.minify ? " (minified)" : "";
		lines.push(
			`bundled ${vendor.bundled.length} vendor dependencies → ${dest}${min}`,
		);
	}
	return lines;
}

// `gofront init` documents no flags: a flag is a usage error, so
// `gofront init --zzz n` fails instead of scaffolding a project named `--zzz`.
export function parseInitArgs(argv) {
	const { positionals } = parseFlags(argv, []);
	return { targetArg: positionals[0] ?? "." };
}

// Every flag `gofront test` documents (HELP_TEXT, docs/usage.md); unknown
// flags are usage errors.  `-bench` is not in the spec: its regex is
// optional and a bare `-bench` runs every benchmark, which parseFlags cannot
// express — a value flag always consumes its next argument — so its
// occurrences are split out first (splitBenchFlag).
const TEST_FLAGS = [
	{ name: "v" },
	{ name: "dom" },
	{ name: "run", takesValue: true },
	{ name: "target", takesValue: true },
	{ name: "js-only" },
];

// The spec's value flags: their next argument is theirs even when it looks
// like a flag, so a `-bench` right after one is its value, not a flag.
const TEST_VALUE_FLAGS = new Set(
	TEST_FLAGS.filter((f) => f.takesValue).map((f) => f.name),
);

// Pulls the `-bench` occurrences out of argv, with the consumption rules
// parseFlags applies to the other value flags (`-run -bench` passes `-bench`
// to `-run`, as Go does).  A bare `-bench` — nothing or another flag after
// it — selects every benchmark; `-bench=<regex>` and `--bench=<regex>` keep
// their inline value, everything after the first `=`.
function splitBenchFlag(argv) {
	let bench = null;
	const rest = [];
	let endOfFlags = false;
	let consumed = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (consumed) {
			consumed = false;
			rest.push(arg);
			continue;
		}
		if (endOfFlags || arg === "--" || arg === "-" || !arg.startsWith("-")) {
			if (arg === "--") endOfFlags = true;
			rest.push(arg);
			continue;
		}
		const body = arg.startsWith("--") ? arg.slice(2) : arg.slice(1);
		const eq = body.indexOf("=");
		const name = eq === -1 ? body : body.slice(0, eq);
		if (name === "bench") {
			if (eq !== -1) {
				bench = body.slice(eq + 1);
			} else {
				const next = argv[i + 1];
				if (next !== undefined && !next.startsWith("-")) {
					bench = next;
					i++;
				} else {
					bench = true;
				}
			}
			continue;
		}
		if (TEST_VALUE_FLAGS.has(name) && eq === -1) consumed = true;
		rest.push(arg);
	}
	return { bench, rest };
}

export function parseTestArgs(argv) {
	const { bench, rest } = splitBenchFlag(argv);
	const { flags, positionals } = parseFlags(rest, TEST_FLAGS);
	return {
		targetDir: positionals[0] ?? ".",
		verbose: flags.v === true,
		dom: flags.dom === true,
		run: flags.run ?? null,
		bench,
		forceTarget: forceTargetFromFlags(flags),
	};
}

export async function handleTest(targetDir = ".", options = {}) {
	// Loaded on demand: only `test` needs the test runner.
	const { runTests } = await import("./test-runner.js");
	const pattern = parsePackagePattern(targetDir);
	if (pattern) {
		const project = detectProject(pattern);
		return runTestsRecursive(pattern, {
			...options,
			...projectTargetOptions(project, options),
		});
	}

	let testTarget = targetDir;
	let project = null;
	try {
		project = detectProject(targetDir);
		const targetPath = resolve(targetDir);
		if (
			statSync(targetPath).isDirectory() &&
			targetPath === project.projectRoot &&
			project.srcDir !== project.projectRoot
		) {
			testTarget = statSync(project.srcDir).isDirectory()
				? project.srcDir
				: dirname(project.srcDir);
		}
	} catch {}
	return runTests(testTarget, {
		...options,
		...projectTargetOptions(project, options),
	});
}

async function runTestsRecursive(rootDir, options) {
	const { runTests } = await import("./test-runner.js");
	const dirs = findPackageDirs(rootDir);
	if (dirs.length === 0) {
		throw new Error(`No .go files found under ${rootDir}`);
	}
	let exitCode = 0;
	let stdout = "";
	let stderr = "";
	for (const dir of dirs) {
		const result = await runTests(dir, options);
		if (result.exitCode !== 0) exitCode = result.exitCode;
		if (options.captureOutput) {
			stdout += result.stdout ?? "";
			stderr += result.stderr ?? "";
		}
	}
	return options.captureOutput
		? { exitCode, stdout, stderr, packages: dirs }
		: { exitCode, packages: dirs };
}

// ── Package patterns (`dir/...`) ──────────────────────────────

// Returns the root directory of a Go-style recursive pattern (`./...`,
// `app/src/...`), or null when the argument is a plain path.
function parsePackagePattern(arg) {
	if (arg === "...") return resolve(".");
	if (!arg.endsWith("/...")) return null;
	return resolve(arg.slice(0, -4) || ".");
}

const SKIPPED_DIRS = new Set(["node_modules", "dist", "public"]);

// Lists every directory under root (inclusive) that contains .go or .templ
// files, in sorted order, skipping hidden directories and build output.
function findPackageDirs(root) {
	const out = [];
	const walk = (dir) => {
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		if (
			entries.some(
				(e) =>
					e.isFile() && (e.name.endsWith(".go") || e.name.endsWith(".templ")),
			)
		) {
			out.push(dir);
		}
		for (const e of entries) {
			if (!e.isDirectory()) continue;
			if (e.name.startsWith(".") || SKIPPED_DIRS.has(e.name)) continue;
			walk(join(dir, e.name));
		}
	};
	walk(resolve(root));
	return out;
}

// ── Project detection ─────────────────────────────────────────

function resolveSrcDir(projectRoot, config) {
	const src = config.src || config.input;
	if (src) return isAbsolute(src) ? src : resolve(projectRoot, src);
	if (existsSync(join(projectRoot, "app", "src"))) {
		return join(projectRoot, "app", "src");
	}
	if (existsSync(join(projectRoot, "src"))) {
		return join(projectRoot, "src");
	}
	if (existsSync(join(projectRoot, "main.go"))) {
		try {
			const entries = readdirSync(projectRoot);
			const srcFiles = entries.filter(
				(e) =>
					(e.endsWith(".go") || e.endsWith(".templ")) &&
					!e.endsWith("_test.go"),
			);
			if (srcFiles.length === 1 && srcFiles[0] === "main.go") {
				return join(projectRoot, "main.go");
			}
		} catch {}
	}
	return projectRoot;
}

function resolveServeDir(projectRoot, config) {
	const serve = config.serveDir;
	if (serve) return isAbsolute(serve) ? serve : resolve(projectRoot, serve);
	if (existsSync(join(projectRoot, "app", "index.html"))) {
		return join(projectRoot, "app");
	}
	if (existsSync(join(projectRoot, "index.html"))) {
		return projectRoot;
	}
	if (existsSync(join(projectRoot, "public", "index.html"))) {
		return join(projectRoot, "public");
	}
	return existsSync(join(projectRoot, "app"))
		? join(projectRoot, "app")
		: projectRoot;
}

function resolveOutDir(projectRoot, config) {
	const out =
		config.outDir ||
		config.dist ||
		(typeof config.public === "string" ? config.public : null);
	if (out) return isAbsolute(out) ? out : resolve(projectRoot, out);
	return join(projectRoot, "public");
}

function resolveDevOutputFile(projectRoot, serveDir, config) {
	const out = config.output;
	if (out) return isAbsolute(out) ? out : resolve(projectRoot, out);
	if (existsSync(join(projectRoot, "app"))) {
		return join(projectRoot, "app", "app.js");
	}
	return join(serveDir, "app.js");
}

function detectProject(dir = ".") {
	const projectRoot = resolve(dir);
	const config = loadProjectConfig(projectRoot);
	const srcDir = resolveSrcDir(projectRoot, config);
	const serveDir = resolveServeDir(projectRoot, config);
	const devOutputFile = resolveDevOutputFile(projectRoot, serveDir, config);
	const outDir = resolveOutDir(projectRoot, config);
	const port = config.port || config.serverPort || 3000;

	return {
		projectRoot,
		srcDir,
		serveDir,
		devOutputFile,
		outDir,
		port,
		config,
	};
}

// ── check command ─────────────────────────────────────────────

// `check` documents no flags beside the target ones; unknown flags are
// usage errors.
const CHECK_FLAGS = [{ name: "target", takesValue: true }, { name: "js-only" }];

export function parseCheckArgs(argv) {
	const { flags, positionals } = parseFlags(argv, CHECK_FLAGS);
	return {
		targetDir: positionals[0] ?? ".",
		forceTarget: forceTargetFromFlags(flags),
	};
}

// Type-checks each package directory and records its result instead of
// throwing, so one failing package never hides another. A package whose
// dependency failed is `skipped`; a failing dependency outside `dirs` is
// recorded once as its own failed package.
function checkPackages(dirs, options) {
	const packages = [];
	const inPattern = new Set(dirs.map((d) => resolve(d)));
	const reportedExternal = new Set();
	for (const dir of dirs) {
		const pkgStart = performance.now();
		const pkg = { dir, status: "ok" };
		try {
			runCompile(dir, true, options);
		} catch (e) {
			const depDir = e instanceof CompileError ? e.packageDir : undefined;
			if (depDir && depDir !== resolve(dir)) {
				pkg.status = "skipped";
				pkg.dep = depDir;
				if (!inPattern.has(depDir) && !reportedExternal.has(depDir)) {
					reportedExternal.add(depDir);
					packages.push({
						dir: depDir,
						status: "fail",
						errors: e.message,
						elapsedMs: "0",
					});
				}
			} else {
				pkg.status = "fail";
				pkg.errors = e?.message ?? String(e);
			}
		}
		pkg.elapsedMs = (performance.now() - pkgStart).toFixed(0);
		packages.push(pkg);
	}
	return packages;
}

export function handleCheck(targetDir = ".", options = {}) {
	const pattern = parsePackagePattern(targetDir);
	if (pattern) {
		const dirs = findPackageDirs(pattern);
		if (dirs.length === 0) {
			throw new Error(`No .go files found under ${targetDir}`);
		}
		const targetOpts = projectTargetOptions(detectProject(pattern), options);
		const startMs = performance.now();
		const packages = checkPackages(dirs, {
			...options,
			...targetOpts,
			checkTests: true,
			checkOnly: true,
		});
		const elapsedMs = (performance.now() - startMs).toFixed(0);
		return {
			target: targetDir,
			compileTarget: pattern,
			elapsedMs,
			packages,
			failed: packages.some((p) => p.status !== "ok"),
		};
	}

	const project = detectProject(targetDir);
	const targetPath = resolve(targetDir);
	let isDir = false;
	try {
		isDir = statSync(targetPath).isDirectory();
	} catch (e) {
		throw new Error(`cannot access '${targetDir}': ${e.message}`);
	}

	let compileTarget = targetPath;
	if (
		isDir &&
		targetPath === project.projectRoot &&
		project.srcDir !== project.projectRoot
	) {
		compileTarget = project.srcDir;
	}

	const targetIsDir = statSync(compileTarget).isDirectory();
	const startMs = performance.now();
	runCompile(compileTarget, targetIsDir, {
		...options,
		...projectTargetOptions(project, options),
		checkTests: true,
		checkOnly: true,
	});
	const elapsedMs = (performance.now() - startMs).toFixed(0);
	return { target: targetDir, compileTarget, elapsedMs };
}

// ── build command ─────────────────────────────────────────────

// Every flag `gofront build` documents (HELP_TEXT, docs/usage.md) plus the
// spellings the parser already accepted; unknown flags are usage errors.
const BUILD_FLAGS = [
	{ name: "target", takesValue: true },
	{ name: "js-only" },
	{ name: "out-dir", alias: ["o", "out"], takesValue: true },
	{ name: "pwa" },
	{ name: "source-map" },
	{ name: "minify" },
	{ name: "no-minify" },
	{ name: "no-mangle" },
	{ name: "emit-wat" },
	{ name: "release" },
	{ name: "wasm-opt" },
	{ name: "no-wasm-opt" },
	{ name: "no-natives" },
];

export function parseBuildArgs(argv) {
	const { flags, positionals } = parseFlags(argv, BUILD_FLAGS);
	const noMinify = flags["no-minify"] === true;
	const noMangle = flags["no-mangle"] === true;
	const release = flags.release === true;
	return {
		targetDir: positionals[0] ?? ".",
		outDir: flags["out-dir"] ?? null,
		pwa: flags.pwa === true,
		sourceMap: flags["source-map"] === true,
		emitWat: flags["emit-wat"] === true,
		minify: !noMinify,
		mangle: !noMangle && !noMinify,
		release,
		wasmOpt:
			flags["no-wasm-opt"] !== true && (flags["wasm-opt"] === true || release),
		natives: flags["no-natives"] !== true,
		forceTarget: forceTargetFromFlags(flags),
	};
}

function isSubdirectory(parent, child) {
	const rel = relative(parent, child);
	return (
		rel !== "" &&
		rel !== ".." &&
		!rel.startsWith(`..${sep}`) &&
		!isAbsolute(rel)
	);
}

function cleanOutputDir(outDir, project, srcDir) {
	const resolvedOut = resolve(outDir);
	const resolvedRoot = resolve(project.projectRoot);
	const protectedDirs = [
		resolvedRoot,
		resolve(srcDir),
		resolve(project.serveDir),
	];

	// Only ever delete a directory inside the project that holds no sources.
	const isSafe =
		isSubdirectory(resolvedRoot, resolvedOut) &&
		protectedDirs.every(
			(p) => p !== resolvedOut && !isSubdirectory(resolvedOut, p),
		);

	if (isSafe && existsSync(resolvedOut)) {
		rmSync(resolvedOut, { recursive: true, force: true });
	}
	try {
		ensureDir(resolvedOut);
	} catch (e) {
		throw new Error(`cannot write '${outDir}': ${e.message}`);
	}
}

const STATIC_ASSET_EXTS = new Set([
	".html",
	".css",
	".js",
	".mjs",
	".json",
	".webmanifest",
	".png",
	".jpg",
	".jpeg",
	".gif",
	".svg",
	".webp",
	".avif",
	".ico",
	".woff",
	".woff2",
	".ttf",
	".otf",
	".mp3",
	".wav",
	".ogg",
	".mp4",
	".webm",
	".txt",
	".xml",
	".wasm",
]);

const ROOT_CONFIG_EXTS = new Set([".js", ".mjs", ".json"]);

// Builds the asset extension whitelist: defaults plus any `assetExtensions` from project config.
export function resolveAssetExtensions(config = {}) {
	const exts = new Set(STATIC_ASSET_EXTS);
	const extra = config.assetExtensions;
	if (!Array.isArray(extra)) return exts;
	for (const raw of extra) {
		if (typeof raw !== "string" || raw.trim() === "") continue;
		const ext = raw.trim().toLowerCase();
		exts.add(ext.startsWith(".") ? ext : `.${ext}`);
	}
	return exts;
}

// Whether a file in the served directory is a web asset worth copying to the build output.
function isStaticAsset(name, atProjectRoot, exts = STATIC_ASSET_EXTS) {
	const ext = extname(name).toLowerCase();
	if (!exts.has(ext)) return false;
	// At the project root, .js/.json files are tooling config, not web assets.
	if (atProjectRoot && ROOT_CONFIG_EXTS.has(ext))
		return name === "manifest.json";
	return true;
}

// Copies static web assets (css, images, fonts, ...) from the served directory into the build output.
function copyServeDirAssets(project, outDir, srcDir) {
	const serveDir = resolve(project.serveDir);
	const out = resolve(outDir);
	if (!existsSync(serveDir) || serveDir === out) return 0;
	const isRoot = serveDir === resolve(project.projectRoot);
	const exts = resolveAssetExtensions(project.config);
	const skipDirs = [out, resolve(srcDir)];
	const devOutput = resolve(project.devOutputFile);
	const skipFiles = new Set([devOutput, `${devOutput}.map`]);
	let copied = 0;

	const copyFile = (full) => {
		const dest = join(out, relative(serveDir, full));
		if (existsSync(dest)) return;
		ensureDir(dirname(dest));
		copyFileSync(full, dest);
		copied++;
	};
	const walk = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				if (!skipDirs.some((d) => d === full || isSubdirectory(d, full)))
					walk(full);
			} else if (
				entry.isFile() &&
				!skipFiles.has(full) &&
				isStaticAsset(entry.name, isRoot, exts)
			) {
				copyFile(full);
			}
		}
	};
	walk(serveDir);
	return copied;
}

function copyReleaseAssets(project, outDir, srcDir, assetConfig) {
	const assetResult = copyAssets(project.projectRoot, assetConfig);

	const candidates = [
		join(project.serveDir, "index.html"),
		join(project.projectRoot, "index.html"),
		join(project.projectRoot, "app", "index.html"),
	];
	const destIndex = join(outDir, "index.html");
	for (const candidate of candidates) {
		if (existsSync(candidate) && resolve(candidate) !== resolve(destIndex)) {
			copyFileSync(candidate, destIndex);
			break;
		}
	}
	copyServeDirAssets(project, outDir, srcDir);
	return assetResult;
}

function collectOutputFiles(outDir) {
	const files = [];
	try {
		for (const name of readdirSync(outDir)) {
			const filePath = join(outDir, name);
			const stat = statSync(filePath);
			if (stat.isFile()) {
				files.push({ name, size: stat.size, path: filePath });
			}
		}
	} catch {}
	return files;
}

export function formatBuildSummary({ outDir, elapsedMs, files, pwa, wasmOpt }) {
	const lines = [`build complete in ${elapsedMs}ms → ${outDir}`];
	for (const f of files) {
		const sizeKb = (f.size / 1024).toFixed(1);
		lines.push(`  ${f.name} (${sizeKb} kB)`);
	}
	if (wasmOpt && wasmOpt.originalSize > 0) {
		const origKb = (wasmOpt.originalSize / 1024).toFixed(1);
		const optKb = (wasmOpt.optimizedSize / 1024).toFixed(1);
		lines.push(
			`  wasm-opt: app.wasm ${origKb} kB → ${optKb} kB (-${wasmOpt.percentSaved}%) [${wasmOpt.engine}]`,
		);
	}
	if (pwa) {
		lines.push(
			`  pwa: generated sw.js (${pwa.assetsCount} cached assets, ${pwa.version})`,
		);
	}
	return lines;
}

export async function handleBuild(targetDir = ".", options = {}) {
	const startMs = performance.now();
	const project = detectProject(targetDir);
	const outDir = options.outDir ? resolve(options.outDir) : project.outDir;
	const srcDir = options.srcDir ? resolve(options.srcDir) : project.srcDir;

	cleanOutputDir(outDir, project, srcDir);

	const isDir = statSync(srcDir).isDirectory();
	const outputFile = join(outDir, "app.js");
	const compileResult = runCompile(srcDir, isDir, {
		outputFile,
		sourceMap: options.sourceMap ?? false,
		emitWat: options.emitWat ?? false,
		wasmOpt: options.wasmOpt ?? false,
		natives: options.natives ?? true,
		forceTarget: options.forceTarget ?? null,
		...projectTargetOptions(project, options),
	});

	const doMinify = options.minify ?? true;
	const doMangle = options.mangle ?? true;
	const js = maybeMinify(compileResult.js, {
		minify: doMinify,
		mangle: doMangle,
		sourceMap: options.sourceMap ?? false,
	});
	writeCompileOutput(outputFile, compileResult, js);

	let vendor = null;
	try {
		const { bundleVendor } = await import("./vendor.js");
		vendor = await bundleVendor(project.projectRoot, {
			minify: doMinify,
			...options.vendorConfig,
			dest: join(outDir, "vendor.js"),
		});
	} catch (e) {
		log.warn(`vendor bundle: ${e.message}`);
	}

	const assets = copyReleaseAssets(
		project,
		outDir,
		srcDir,
		options.assetConfig,
	);

	let pwa = null;
	if (options.pwa) {
		const { generatePwa } = await import("./pwa.js");
		pwa = generatePwa(outDir);
	}

	const elapsedMs = (performance.now() - startMs).toFixed(0);
	const files = collectOutputFiles(outDir);

	return {
		outDir,
		srcDir,
		elapsedMs,
		files,
		assets,
		vendor,
		pwa,
		wasmOpt: compileResult.wasmOptInfo,
	};
}

// ── legacy `gofront <input> [flags]` command ──────────────────

// Every flag the legacy form documents (HELP_TEXT, docs/usage.md), plus
// `--emit-wat` and `--no-natives`, which docs/usage.md lists for it; unknown
// flags are usage errors.  The input is the first positional argument.
const LEGACY_FLAGS = [
	{ name: "o", takesValue: true },
	{ name: "port", takesValue: true },
	{ name: "serve" },
	{ name: "release" },
	{ name: "check" },
	{ name: "ast" },
	{ name: "tokens" },
	{ name: "source-map" },
	{ name: "watch" },
	{ name: "copy-assets" },
	{ name: "wasm-opt" },
	{ name: "no-wasm-opt" },
	{ name: "minify" },
	{ name: "mangle" },
	{ name: "emit-wat" },
	{ name: "no-natives" },
	{ name: "target", takesValue: true },
	{ name: "js-only" },
];

export function parseLegacyArgs(argv) {
	const { flags, positionals } = parseFlags(argv, LEGACY_FLAGS);
	const inputArg = positionals[0];
	if (inputArg === undefined) {
		throw new UsageError("missing input file or directory");
	}
	const release = flags.release === true;
	return {
		inputArg,
		outputFile: flags.o ?? null,
		checkOnly: flags.check === true,
		dumpAst: flags.ast === true,
		dumpTokens: flags.tokens === true,
		sourceMap: flags["source-map"] === true,
		emitWat: flags["emit-wat"] === true,
		natives: flags["no-natives"] !== true,
		forceTarget: forceTargetFromFlags(flags),
		serve: flags.serve === true,
		watch: flags.watch === true || flags.serve === true,
		copyAssets: flags["copy-assets"] === true,
		release,
		wasmOpt:
			flags["no-wasm-opt"] !== true && (flags["wasm-opt"] === true || release),
		minify: flags.minify === true || release,
		mangle: flags.mangle === true || release,
		port: flags.port !== undefined ? parseInt(flags.port, 10) : 3000,
	};
}

// `gofront --help` text.
export const HELP_TEXT = `
GoFront — a Go-inspired language that compiles to JavaScript and WebAssembly

Usage:
  gofront dev [dir] [options]    Start dev server with live reload (default port 3000)
  gofront build [dir] [options]  Build production bundle (-o <dir>, --pwa, --minify, --emit-wat, --release, --wasm-opt, --js-only)
  gofront check [dir|dir/...]    Type-check only (dir/... recurses into every package)
  gofront test [dir|dir/...] [--dom]  Run unit tests (-v verbose, -run <regex>, -bench <regex>)
  gofront prep [dir] [--minify]  Copy static assets and bundle vendor dependencies
  gofront init [dir]             Scaffold a new GoFront project
  gofront <file.go>              Compile single file and print to stdout
  gofront <dir>  (or gofront .)  Compile all *.go in directory as one bundle
  gofront <input> -o out.js      Compile and write to file (wasm packages also emit app.wasm)
  gofront <input> --release      Production build with minification and Binaryen wasm optimization
  gofront <input> --wasm-opt     Optimize wasm output with Binaryen (-O3 + GUFA)
  gofront <input> --check        Type-check only
  gofront <input> --watch        Watch for changes and recompile
  gofront <input> -o out.js --serve          Watch + serve with live reload (default port 3000)
  gofront <input> -o out.js --serve --port 8080  Use a custom port
  gofront <input> -o out.js --copy-assets    Compile and synchronize static assets
  gofront <input> --source-map   Append inline source map to output
  gofront <input> --minify       Minify output
  gofront <input> --minify --mangle  Minify and mangle identifiers
  gofront <file.go> --ast        Dump AST (debug)
  gofront <file.go> --tokens     Dump tokens (debug)
  gofront --version              Print version
`.trim();

// Print the `gofront check` result: one line per package, then a total.
// Returns the process exit code (1 when any package failed).
export function reportCheck({ elapsedMs, packages, failed }, targetDir) {
	if (!packages) {
		log.info(
			`${colors.cyan(targetDir)} — ${colors.green("OK")} ${ms(elapsedMs)}`,
		);
		return 0;
	}
	const rel = (dir) => relative(process.cwd(), dir) || ".";
	const count = (status) => packages.filter((p) => p.status === status).length;
	for (const pkg of packages) {
		if (pkg.status === "ok") {
			log.info(
				`${colors.cyan(rel(pkg.dir))} — ${colors.green("OK")} ${ms(pkg.elapsedMs)}`,
			);
		} else if (pkg.status === "skipped") {
			log.info(
				`${colors.cyan(rel(pkg.dir))} — ${colors.yellow(`skipped (${rel(pkg.dep)} failed)`)}`,
			);
		} else {
			console.error(`${colors.bold(colors.red("FAIL"))} ${rel(pkg.dir)}`);
			console.error(formatDiagnostic(pkg.errors));
		}
	}
	const summary = `${packages.length} packages — ${count("ok")} ok, ${count("fail")} failed, ${count("skipped")} skipped`;
	log.info(
		`${colors.bold(failed ? colors.red(summary) : colors.green(summary))} ${ms(elapsedMs)}`,
	);
	return failed ? 1 : 0;
}

// Print the `gofront build` summary lines.
export function reportBuild(result) {
	for (const line of formatBuildSummary(result)) {
		log.info(
			line
				.replace(/^build complete/, colors.green("build complete"))
				.replace(/\(([\d.]+ kB)\)$/, (_, s) => colors.dim(`(${s})`)),
		);
	}
}

// Copy the project's static assets into place; failures only warn.
function copyProjectAssets(verbose, projectDir = ".") {
	try {
		const { copied, skipped } = copyAssets(resolve(projectDir));
		if (verbose && (copied > 0 || skipped > 0)) {
			log.info(`copied ${copied} assets (${skipped} skipped)`);
		}
	} catch (e) {
		log.warn(`asset copy failed: ${e.message}`);
	}
}

// Legacy `gofront <input> [flags]` single-shot flow. `flags` is the result of
// parseLegacyArgs. Returns the process exit code.
export function runSingleShot(inputPath, isDir, flags) {
	const {
		inputArg,
		outputFile,
		checkOnly,
		dumpAst,
		dumpTokens,
		sourceMap,
		emitWat,
		natives,
		copyAssets: copyAssetsFlag,
		wasmOpt,
		minify: minifyOutput,
		mangle: mangleOutput,
		forceTarget,
	} = flags;

	let result;
	const startMs = performance.now();
	try {
		result = runCompile(inputPath, isDir, {
			sourceMap,
			outputFile,
			dumpTokens,
			dumpAst,
			emitWat,
			natives,
			wasmOpt,
			forceTarget,
			checkTests: checkOnly,
			checkOnly,
		});
	} catch (e) {
		log.fail(e.message);
		return 1;
	}

	if (result.tokens) {
		for (const tok of result.tokens) console.log(tok.toString());
		return 0;
	}
	if (result.ast) {
		console.log(JSON.stringify(result.ast, null, 2));
		return 0;
	}

	if (checkOnly) {
		const elapsedMs = (performance.now() - startMs).toFixed(0);
		log.info(
			`${colors.cyan(inputArg)} — ${colors.green("OK")} ${ms(elapsedMs)}`,
		);
		return 0;
	}

	let js;
	try {
		js = maybeMinify(result.js, {
			minify: minifyOutput,
			mangle: mangleOutput,
			sourceMap,
		});
	} catch (e) {
		log.fail(`minify failed: ${e.message}`);
		return 1;
	}

	const elapsedMs = (performance.now() - startMs).toFixed(0);

	if (outputFile) {
		try {
			const written = writeCompileOutput(resolve(outputFile), result, js);
			log.info(
				`wrote ${formatWrittenDesc(written, outputFile)} ${ms(elapsedMs)}`,
			);
			if (result.wasmOptInfo && result.wasmOptInfo.originalSize > 0) {
				const origKb = (result.wasmOptInfo.originalSize / 1024).toFixed(1);
				const optKb = (result.wasmOptInfo.optimizedSize / 1024).toFixed(1);
				log.info(
					`wasm-opt: app.wasm ${origKb} kB → ${optKb} kB (-${result.wasmOptInfo.percentSaved}%) [${result.wasmOptInfo.engine}]`,
				);
			}
		} catch (e) {
			log.fail(`cannot write '${outputFile}': ${e.message}`);
			return 1;
		}
	} else {
		console.log(js);
		if (result.wasm) {
			log.warn(
				"wasm packages were linked but app.wasm needs -o <file> to be written",
			);
		}
	}

	if (copyAssetsFlag) copyProjectAssets(true);

	return 0;
}

// Reporters for the legacy `--watch` mode: build and error lines on stderr
// (the compiled JS goes to stdout when there is no output file).
export function devReporters({
	outputFile = null,
	copyAssets = false,
	projectDir = ".",
} = {}) {
	const prefix = () => `${stamp()} ${colors.bold("gofront:")}`;
	return {
		onBuild: ({ js, written, elapsedMs, changedFile }) => {
			const changeNote = changedFile ? ` — ${changedFile} changed` : "";
			const timing = colors.dim(`(${elapsedMs}ms${changeNote})`);
			if (outputFile) {
				console.error(
					`${prefix()} ${colors.green("OK")} — wrote ${formatWrittenDesc(written, outputFile)} ${timing}`,
				);
			} else {
				// Clear screen then print
				process.stdout.write("\x1Bc");
				console.log(js);
				console.error(`${prefix()} ${colors.green("OK")} ${timing}`);
			}
			if (copyAssets) copyProjectAssets(false, projectDir);
		},
		onError: (e) => {
			console.error(`${prefix()} ${colors.bold(colors.red("ERROR"))}`);
			for (const line of formatDiagnostic(e.message).split("\n"))
				console.error(`  ${line}`);
		},
	};
}

// ── dev command ───────────────────────────────────────────────

// `gofront dev` documents `--port` (alias `-p`) and `-o`/`--output`; unknown
// flags are usage errors.
const DEV_FLAGS = [
	{ name: "port", alias: "p", takesValue: true },
	{ name: "output", alias: "o", takesValue: true },
	{ name: "target", takesValue: true },
	{ name: "js-only" },
];

export function parseDevArgs(argv) {
	const { flags, positionals } = parseFlags(argv, DEV_FLAGS);
	const port = flags.port !== undefined ? parseInt(flags.port, 10) : null;
	return {
		targetDir: positionals[0] ?? ".",
		port: Number.isNaN(port) ? null : port,
		// undefined → fall back to project.devOutputFile; null means "do not write".
		outputFile: flags.output,
		forceTarget: forceTargetFromFlags(flags),
	};
}

// Compiles once and writes the output when an output file is configured.
// Returns the build info; throws on compile errors.  Every build of a dev
// session shares one package cache (`packageCache`, else the process-wide
// one), so a rebuild compiles only the packages whose inputs changed.
export function runDevBuild(
	{
		srcDir,
		isDir,
		outputFile,
		sourceMap,
		minify,
		mangle,
		forceTarget,
		targetOverrides,
		rootDir,
		packageCache,
	},
	changedFile = null,
) {
	const startMs = performance.now();
	const result = runCompile(srcDir, isDir, {
		outputFile,
		sourceMap,
		forceTarget,
		targetOverrides,
		rootDir,
		packageCache,
	});
	const js = maybeMinify(result.js, { minify, mangle, sourceMap });
	const written = outputFile
		? writeCompileOutput(outputFile, result, js)
		: null;
	const elapsedMs = (performance.now() - startMs).toFixed(0);
	return { result, js, written, outputFile, elapsedMs, changedFile };
}

function reportDevBuild({ written, outputFile, elapsedMs, changedFile }) {
	const note = changedFile ? ` — ${changedFile} changed` : "";
	log.ok(
		`— wrote ${formatWrittenDesc(written, outputFile)} ${colors.dim(`(${elapsedMs}ms${note})`)}`,
	);
}

function buildDevOnce(config, changedFile = null) {
	try {
		const info = runDevBuild(config, changedFile);
		config.watchedFiles = new Set(info.result.watchedFiles);
		config.buildFailed = false;
		(config.onBuild ?? reportDevBuild)(info);
		config.devServer?.notify();
	} catch (e) {
		config.buildFailed = true;
		if (config.onError) config.onError(e);
		else log.error(e.message);
		config.devServer?.notifyError(e);
	}
}

// `isInput(filename)` tells a file the last build read besides the Go sources
// (an embedded file, a `.d.ts` file): it rebuilds whatever its extension, so
// an embedded `.css` file is a rebuild and not a style reload.
function createSrcWatcher(
	watchTarget,
	onCss,
	onRebuild,
	isInput = () => false,
) {
	try {
		return watch(watchTarget, { recursive: true }, (_event, filename) => {
			if (!filename) return;
			if (isInput(filename)) {
				onRebuild(filename);
			} else if (filename.endsWith(".css")) {
				onCss(filename);
			} else if (filename.endsWith(".go") || filename.endsWith(".templ")) {
				onRebuild(filename);
			}
		});
	} catch {
		return null;
	}
}

function createServeWatcher(serveDir, watchTarget, onCss, onHtml) {
	if (!existsSync(serveDir) || resolve(serveDir) === resolve(watchTarget)) {
		return null;
	}
	try {
		return watch(serveDir, { recursive: true }, (_event, filename) => {
			if (!filename) return;
			if (filename.endsWith(".css")) {
				onCss(filename);
			} else if (filename.endsWith(".html")) {
				onHtml();
			}
		});
	} catch {
		return null;
	}
}

function setupDevWatchers(config) {
	let debounce = null;
	let cssDebounce = null;
	let htmlDebounce = null;

	const handleCss = (filename) => {
		if (config.copyAssets) {
			try {
				copyAssets(config.project.projectRoot, config.assetConfig);
			} catch {}
		}
		config.devServer?.notifyCss(filename);
	};

	const watchers = [];
	const srcWatcher = createSrcWatcher(
		config.watchTarget,
		(fn) => {
			clearTimeout(cssDebounce);
			cssDebounce = setTimeout(() => handleCss(fn), 50);
		},
		(fn) => {
			clearTimeout(debounce);
			debounce = setTimeout(() => buildDevOnce(config, fn), 80);
		},
		// A failed build did not say what it read (an embed pattern may match
		// nothing yet), so any file may be the fix.
		(fn) =>
			config.buildFailed ||
			(config.watchedFiles?.has(resolve(config.watchTarget, fn)) ?? false),
	);
	if (srcWatcher) watchers.push(srcWatcher);

	const serveWatcher = config.devServer
		? createServeWatcher(
				config.serveDir,
				config.watchTarget,
				(fn) => {
					clearTimeout(cssDebounce);
					cssDebounce = setTimeout(() => handleCss(fn), 50);
				},
				() => {
					clearTimeout(htmlDebounce);
					// Typed reload keeps a pending build error visible after the page reloads.
					htmlDebounce = setTimeout(
						() => config.devServer.notify({ type: "reload" }),
						50,
					);
				},
			)
		: null;
	if (serveWatcher) watchers.push(serveWatcher);

	return {
		watchers,
		close: () => {
			clearTimeout(debounce);
			clearTimeout(cssDebounce);
			clearTimeout(htmlDebounce);
			for (const w of watchers) {
				try {
					w?.close();
				} catch {}
			}
		},
	};
}

// Options beyond the `dev` subcommand's own (used by the legacy `--watch` path):
//   serve: false        → no dev server (watch + rebuild only)
//   outputFile: null    → never write; the compiled JS is passed to `onBuild`
//   copyAssets: false   → skip the initial and per-CSS-change asset copy
//   minify / mangle     → applied to every build
//   onBuild / onError   → replace the default log lines
export async function handleDev(targetDir = ".", options = {}) {
	const project = detectProject(targetDir);
	const port = options.port ?? project.port ?? 3000;
	const serveDir = options.serveDir
		? resolve(options.serveDir)
		: project.serveDir;
	const srcDir = options.srcDir ? resolve(options.srcDir) : project.srcDir;
	const outputFile =
		options.outputFile === null
			? null
			: options.outputFile
				? resolve(options.outputFile)
				: project.devOutputFile;
	const doCopyAssets = options.copyAssets ?? true;

	if (doCopyAssets) copyAssets(project.projectRoot, options.assetConfig);

	const isDir = statSync(srcDir).isDirectory();
	// Loaded on demand: only a served dev run needs the dev server.
	let devServer = null;
	if (options.serve !== false) {
		const { createDevServer } = await import("./dev-server.js");
		devServer = createDevServer(serveDir, port, {
			...options,
			silent: options.silent ?? true,
		});
	}
	const buildConfig = {
		srcDir,
		isDir,
		outputFile,
		sourceMap: options.sourceMap ?? true,
		minify: options.minify ?? false,
		mangle: options.mangle ?? false,
		forceTarget: options.forceTarget ?? null,
		packageCache: options.packageCache,
		...projectTargetOptions(project, options),
		devServer,
		onBuild: options.onBuild,
		onError: options.onError,
	};
	let initialError = null;

	let written = null;
	try {
		const info = runDevBuild(buildConfig);
		buildConfig.watchedFiles = new Set(info.result.watchedFiles);
		written = info.written;
		options.onBuild?.(info);
	} catch (err) {
		initialError = err;
		buildConfig.buildFailed = true;
		options.onError?.(err);
		devServer?.notifyError(err);
	}

	let watcherController = null;
	if (options.watch !== false) {
		const watchTarget = isDir ? srcDir : dirname(srcDir);
		watcherController = setupDevWatchers({
			...buildConfig,
			watchTarget,
			project,
			serveDir,
			copyAssets: doCopyAssets,
			assetConfig: options.assetConfig,
		});
	}

	return {
		devServer,
		project,
		port,
		serveDir,
		srcDir,
		outputFile,
		initialError,
		written,
		close: async () => {
			watcherController?.close();
			await devServer?.close();
		},
	};
}
