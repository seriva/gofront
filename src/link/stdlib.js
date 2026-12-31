// Go-source stdlib pipeline: packages under stdlib/<path>/ are parsed, mangled
// and checked once, linked into app.wasm and spliced into the JS
// bundle.  compiler.js owns import resolution, so the functions that need it
// (and the parser/checker helpers it also exports) arrive through an injected
// `deps` argument: `{ gwFilesIn, resolveImports, TypeChecker }`.  Importing
// compiler.js from here would create a cycle.

import { readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
	CodeGen,
	helperPrelude,
	jsBindingName,
	sweepDeadDeclarations,
} from "../backend/js/index.js";
import { Lexer } from "../lexer/lexer.js";
import { generateErrorsAs } from "../lower/errors-as.js";
import { generateFmtFormatters } from "../lower/fmt-formatters.js";
import {
	LOCAL_QUALIFIER,
	localPackageOf,
	restoredTypeName,
} from "../lower/gen-types.js";
import {
	cloneAst,
	forEachChild,
	prepareLoweredPrograms,
} from "../lower/index.js";
import { generateJsonCodecs } from "../lower/json-codecs.js";
import { BuildReach, checkedDecl, StdlibReach } from "../lower/reachability.js";
import { importSpecs, Parser } from "../parser/index.js";
import {
	declarationsCurrent,
	dotImportMessage,
	errAtImport,
	errImportTarget,
	importNode,
	isDeclarationImport,
	isLocalPath,
	resolveStdlibSource,
} from "../resolver.js";
import {
	filesSignature,
	freezeStdlibPackage,
	freezesStoredUnits,
	underDir,
} from "./package-cache.js";
import { mangleStdlibNames } from "./pkg-names.js";
import { isExported } from "./type-names.js";
import { spliceUserChunk, userMarkerKey } from "./user-js.js";
import { lowerStdlibRefs, registerWasmUnit } from "./wasm.js";

export {
	mangleCollidingValues,
	pkgSuffix,
	renameDotImportedValues,
	topLevelValueNames,
} from "./pkg-names.js";
export {
	declaredTypeNames,
	mangleCollidingTypes,
	registerLocalTypeOwners,
	renameDotImportedTypes,
	renameLocalTypes,
	withOriginalNames,
} from "./type-names.js";

// ── Go-source stdlib ──────────────────────────────────────────
//
// Packages under stdlib/<path>/ are GoFront Go.  Each is type-checked
// and compiled once per build as a `both` package (strict numerics): its JS
// is bundled for js/both importers and its programs are linked into app.wasm
// for wasm/both importers, never through the boundary facade.  Top-level
// names are mangled to `Name$$path` so they cannot collide with user
// declarations in the flat JS bundle or the linked module.

function stdlibSuffix(importPath) {
	return `$$${importPath.replaceAll("/", "$")}`;
}

// Each file keeps its own `//gofront:target` (default `both`).  A package
// with `js` files is compiled whole for `js` importers (the `js` variant) and
// without those files for `wasm` and `both` importers (the `shared` variant).
function parseStdlibFiles(dir, deps, variant = "js", target = "both") {
	return deps
		.gwFilesIn(dir)
		.map((f) => {
			const source = readFileSync(f, "utf8");
			const filename = basename(f);
			const tokens = new Lexer(source, filename).tokenize();
			const ast = new Parser(tokens, filename, source).parse();
			ast._source = source;
			ast._path = resolve(f);
			ast._stdlib = true;
			ast._fileTarget = tokens.target ?? "both";
			return ast;
		})
		.filter((ast) => variant === "js" || ast._fileTarget !== "js")
		.map((ast) => Object.assign(ast, { target }));
}

// Targets of the package's files, read without parsing.  The answer is kept
// until a file of the package changes.
const targetsMemo = new Map();

// Test hook: drops the entries of stdlib packages at or below `dir` (a temp
// `stdlibRoot` that is about to be deleted).
export function evictStdlibTargetsUnder(dir) {
	const under = underDir(dir);
	for (const k of [...targetsMemo.keys()]) if (under(k)) targetsMemo.delete(k);
}

function stdlibFileTargets(dir, deps) {
	const files = deps.gwFilesIn(dir);
	const sig = filesSignature(files);
	const memo = targetsMemo.get(dir);
	if (memo?.sig === sig) return memo.targets;
	const targets = files.map((f) => {
		const m = /^\/\/gofront:target\s+(\S+)/m.exec(readFileSync(f, "utf8"));
		return m?.[1] ?? "both";
	});
	targetsMemo.set(dir, { sig, targets });
	return targets;
}

// Exported names declared by the `js` files (what a `wasm` or `both` importer
// cannot use).
function stdlibJsOnlyNames(dir, deps) {
	const programs = parseStdlibFiles(dir, deps).filter(
		(p) => p._fileTarget === "js",
	);
	const { values, types } = stdlibTopLevelNames(programs);
	return new Set([...values, ...types].filter(isExported));
}

// Whether every file of the package is `js`-only.
export function stdlibIsJsOnly(dir, deps) {
	const targets = stdlibFileTargets(dir, deps);
	return targets.length > 0 && targets.every((t) => t === "js");
}

// Top-level value and type names declared by the package.
function stdlibTopLevelNames(programs) {
	const values = new Set();
	const types = new Set();
	for (const p of programs) {
		for (const d of p.decls ?? []) {
			if (d.kind === "TypeDecl") types.add(d.name);
			else if (d.kind === "FuncDecl" && d.name !== "init") values.add(d.name);
			else if (d.kind === "VarDecl" || d.kind === "ConstDecl")
				for (const spec of d.decls ?? [])
					for (const n of spec.names ?? []) if (n !== "_") values.add(n);
		}
	}
	return { values, types };
}

function checkStdlibPrograms(programs, pkgName, options, deps, target) {
	const checker = new deps.TypeChecker();
	checker.target = target;
	checker.pkgName = pkgName;
	checker.isStdlib = true;
	checker.lazyBodies = true;
	// The package's own imports are not the importer's.
	deps.resolveImports(
		programs,
		programs[0]._path,
		checker,
		new Map(),
		new Set(),
		[],
		new Set(),
		{ ...options, importTokens: null },
	);
	return checker;
}

// Errors in stdlib source are compiler bugs; the importer reports them at its
// import (see reportStdlibLoadError), so only the message text is kept, never
// a location inside stdlib/.
function stdlibErrorText(errors) {
	const detail = (e) =>
		e.message
			.split("\n")[0]
			.replace(/^Type error(?: in \S+)?(?: at line \d+:\d+)?:\s*/, "");
	return [...new Set(errors.map(detail))].join("; ");
}

function throwStdlibErrors(errors) {
	if (errors.length === 0) return;
	throw new Error(stdlibErrorText(errors));
}

// Function and method bodies are checked when first reached (see
// `StdlibReach`): the declaration was mangled with the package's names before
// its single check, so the body only needs checking and lowering here.
// `decl._ensure()` does both once and returns the error text, or null.
//
// The stored declarations stay as the build left them (a later build may
// freeze them): the check runs on a copy, and `decl._checked()` returns the
// checked copy (the declaration itself until it has been checked).  A copy
// carries no hooks of its own, so copies of it (a link copy, the JS emitter's
// input) are plain finished ASTs.
function installLazyBodies(programs, checker) {
	programs.forEach((p) => {
		p.decls.forEach((decl) => {
			if (decl.kind !== "FuncDecl" && decl.kind !== "MethodDecl") return;
			let result;
			let checked = null;
			decl._checked = () => checked ?? decl;
			decl._ensure = () => {
				if (result !== undefined) return result;
				result = null; // a body that reaches itself is in progress
				// `seen` records the stored decl → checked copy pairs; the
				// package's `Info` table answers the copy from then on.  The
				// stdlib checker's `info` stays mutable (see
				// `freezeStdlibPackage`, which never reaches it).
				const seen = new Map();
				checked = cloneAst(decl, {}, seen);
				delete checked._ensure;
				delete checked._checked;
				// The complex-constant annotations hold AST values the decl
				// walk does not reach (the synthetic `x += 1` of a complex
				// `x++`): clone them into `seen` so the remap answers copies.
				checker.info.cloneAstValues(cloneAst, seen);
				checker.info.remapInPlace(seen);
				const before = checker.errors.length;
				checker.checkBody(checked, decl);
				// A body that failed its check is not lowered: the build reports
				// the failure and emits nothing from it.
				if (checker.errors.length === before) {
					lowerStdlibRefs(checked, checker.info);
					prepareLoweredPrograms([{ decls: [checked] }], {
						strict: true,
						context: programs,
						checker,
					});
				}
				const errors = checker.errors.slice(before);
				if (errors.length > 0) result = stdlibErrorText(errors);
				return result;
			};
		});
	});
}

// Exported members as seen by importers (original name -> type) and the
// original -> mangled name map.
function stdlibNamespace(checker, { pkgName, values, types, suffix }, jsOnly) {
	const members = {};
	const mangle = new Map();
	const consts = new Map();
	const kinds = new Map();
	for (const name of [...values, ...types]) {
		const obj = checker.globals.object(name + suffix);
		if (!isExported(name) || obj?.type === undefined) continue;
		members[name] = obj.type;
		kinds.set(name, obj.kind);
		mangle.set(name, name + suffix);
		// An exported constant's folded value, so importers fold `pkg.Name`.
		if (obj.kind === "const") {
			const v = checker.constValueOf(name + suffix);
			if (v) consts.set(name, v);
		}
	}
	return {
		kind: "namespace",
		name: pkgName,
		members,
		_gofront: true,
		_target: "both",
		_jsOnly: jsOnly,
		_mangle: mangle,
		_consts: consts,
		_kinds: kinds,
	};
}

// Mangled type names (needed by the backends) plus `pkg.T` for exported ones.
function stdlibExportedTypes(checker, { pkgName, suffix }) {
	const out = new Map();
	for (const [k, t] of checker.types) {
		const at = k.indexOf("$$");
		if (at < 0) continue;
		out.set(k, t);
		const orig = k.slice(0, at);
		if (k === orig + suffix && isExported(orig))
			out.set(`${pkgName}.${orig}`, t);
	}
	return out;
}

// The compilation a package gets for an importer: `js` importers see every
// file, `wasm` and `both` importers only the files for both targets (cached
// as `<path>#shared` when that differs).  Returns { key, variant, target }.
function stdlibVariant(importPath, dir, importerTarget, deps) {
	const hasJs = stdlibFileTargets(dir, deps).includes("js");
	importerTarget ??= "js";
	if (!hasJs) return { key: importPath, variant: "js", target: "both" };
	if (importerTarget === "js")
		return { key: importPath, variant: "js", target: "js" };
	return { key: `${importPath}#shared`, variant: "shared", target: "both" };
}

// Whether the stored package still matches its sources and the packages it was
// built against.  `checked` holds the keys already vouched for in this build.
function stdlibCurrent(pkg, table, deps, checked) {
	if (checked.has(pkg.key)) return true;
	const current =
		pkg.sig === filesSignature(deps.gwFilesIn(pkg.dir)) &&
		declarationsCurrent([...(pkg.checker.declarationStamps ?? [])]) &&
		pkg.deps.every(
			(d) => table.get(d.key) === d && stdlibCurrent(d, table, deps, checked),
		);
	if (current) checked.add(pkg.key);
	return current;
}

let stdlibIds = 0;

// Loads (once per build) and compiles the Go-source package at `dir`.  A
// failure is cached too, so every importer reports it.  With a package cache
// a stored package outlives the build: it is reused while its sources are
// unchanged, and a failure is never carried into another build.
function loadStdlibPackage(
	importPath,
	dir,
	options,
	deps,
	importerTarget = "js",
) {
	const v = stdlibVariant(importPath, dir, importerTarget, deps);
	const cache = options.stdlibCache;
	const stats = options.cacheStats;
	const checked = options.stdlibChecked;
	let cached = cache.get(v.key);
	if (cached && options.packageCache && !checked.has(v.key)) {
		if (
			cached instanceof Error ||
			!stdlibCurrent(cached, cache, deps, checked)
		) {
			cache.delete(v.key);
			cached = undefined;
		} else checked.add(v.key);
	}
	if (cached === null)
		throw new Error(`import cycle in Go-source stdlib: ${importPath}`);
	if (cached instanceof Error) throw cached;
	if (cached) {
		if (stats) stats.stdlibHits++;
		return cached;
	}
	if (stats) stats.stdlibMisses++;
	cache.set(v.key, null);
	try {
		const pkg = buildStdlibPackage(importPath, dir, options, deps, v);
		if (options.packageCache && freezesStoredUnits()) freezeStdlibPackage(pkg);
		cache.set(v.key, pkg);
		checked?.add(v.key);
		return pkg;
	} catch (e) {
		cache.set(v.key, e);
		checked?.add(v.key);
		throw e;
	}
}

function buildStdlibPackage(importPath, dir, options, deps, v) {
	const cache = options.stdlibCache;
	const suffix = stdlibSuffix(importPath);
	// One parse, mangled with the package's own names, then one check: the
	// renamers local packages use track shadowing and composite-literal keys,
	// so no probe pass is needed to record which names are package scope.
	const programs = parseStdlibFiles(dir, deps, v.variant, v.target);
	const pkgName = programs[0].pkg.name;
	const { values, types } = mangleStdlibNames(programs, suffix);
	const info = { pkgName, values, types, suffix };
	const checker = checkStdlibPrograms(
		programs,
		pkgName,
		options,
		deps,
		v.target,
	);
	throwStdlibErrors(checker.checkAll(programs));
	lowerStdlibRefs(programs, checker.info);
	installLazyBodies(programs, checker);
	// Function bodies are checked (and lowered) lazily, on their own copies; the
	// rest of the package is checked now and lowered before it is stored.
	prepareLoweredPrograms(
		programs.map((p) => ({
			...p,
			decls: p.decls.filter(
				(d) => d.kind !== "FuncDecl" && d.kind !== "MethodDecl",
			),
		})),
		{ strict: true, checker },
	);

	// A user reference to a member checks the bodies it reaches, so a type
	// error in the standard library surfaces at the call.  Failures from other
	// packages' bodies surface when the output is assembled.
	const reach = new StdlibReach(programs, checker.info);
	const jsOnly =
		v.variant === "shared" ? stdlibJsOnlyNames(dir, deps) : new Set();
	const namespace = stdlibNamespace(checker, info, jsOnly);
	namespace._path = importPath;
	namespace._reach = (name) => {
		const seen = reach.failures.length;
		reach.add([{ kind: "Ident", name }]);
		return reach.failures[seen] ?? null;
	};

	const pkg = {
		importPath,
		key: v.key,
		id: ++stdlibIds,
		dir,
		sig: filesSignature(deps.gwFilesIn(dir)),
		checker,
		pkgName: info.pkgName,
		namespace,
		exportedTypes: stdlibExportedTypes(checker, info),
		jsMemo: new Map(),
		deps: [...importSpecs(programs)]
			.map(([, { path }]) =>
				v.variant === "shared"
					? (cache.get(`${path}#shared`) ?? cache.get(path))
					: cache.get(path),
			)
			.filter(Boolean),
		unit: {
			key: `stdlib:${importPath}`,
			pkgName: info.pkgName,
			target: "both",
			programs,
			types: checker.types,
			// The package's side-table home: the WASM link merges it into the
			// linked module's `Info` (see `linkWasmUnits`).
			info: checker.info,
			bundledPackages: new Set(),
		},
	};
	return pkg;
}

// A Go-source package's JS is generated at the root compile, once every
// JS-emitted user program is known, so only reachable declarations are
// emitted (see lower/reachability.js).  Importers leave a marker line.
const STDLIB_MARKER_RE = /^\/\*__GOFRONT_STDLIB:([^*]*)\*\/$/;

function stdlibMarker(key) {
	return `/*__GOFRONT_STDLIB:${key}*/`;
}

// The package key a marker line names, else undefined.
function markerKey(line) {
	return line.startsWith("/*__GOFRONT_STDLIB:")
		? line.match(STDLIB_MARKER_RE)?.[1]
		: undefined;
}

// The package's emitted JS for a reached set, memoized per package by the
// reached declarations and `natives`.  Code generation only reads the stored
// (possibly frozen) checked declarations.  `stats` counts the memo's hits and misses when given.  The
// result is `{ js, helpers }`: the runtime helpers the code needs are left to
// the root compile (see `helperPrelude`).
function stdlibJs(pkg, reached, natives, elemAddrTypes, stats) {
	const ids = [];
	pkg.unit.programs.forEach((p, pi) => {
		p.decls.forEach((d, di) => {
			if (reached.has(d)) ids.push(`${pi}.${di}`);
		});
	});
	if (ids.length === 0) return NO_JS;
	const key = `${natives !== false}|${elemAddrTypes.join(";")}|${ids.join(",")}`;
	const hit = pkg.jsMemo.get(key);
	if (hit !== undefined) {
		if (stats) stats.stdlibJsHits = (stats.stdlibJsHits ?? 0) + 1;
		return hit;
	}
	if (stats) stats.stdlibJsMisses = (stats.stdlibJsMisses ?? 0) + 1;
	const programs = pkg.unit.programs.map((p) => ({
		...p,
		decls: p.decls.filter((d) => reached.has(d)).map(checkedDecl),
	}));
	const codegen = new CodeGen(pkg.checker, new Map(), new Set(), {
		target: pkg.checker.target,
		strict: true,
		natives,
		deferHelpers: true,
		elemAddrTypes,
	});
	const js = codegen.generateAll(programs, { isTest: false });
	const out = { js, helpers: codegen.helperNames() };
	pkg.jsMemo.set(key, out);
	return out;
}

const NO_JS = { js: "", helpers: [] };

// The JS text of one stdlib package, or nothing when it is not emitted or the
// run only checks: `check` keeps the reach (a reached body's errors surface
// above) but discards the output, so the stdlib's JS text is not generated.
function stdlibChunk(pkg, reach, options, elemAddrTypes, isEmitted) {
	if (!isEmitted(pkg) || options.checkOnly) return NO_JS;
	return stdlibJs(
		pkg,
		reach.reached,
		options.natives,
		elemAddrTypes,
		options.cacheStats,
	);
}

function stdlibChunkLines(pkg, js, reach) {
	if (js === "") return [];
	const code = js.split("\n");
	if (pkg.importPath === "fmt" && reach.extraFmtHooks.size > 0) {
		for (const fn of reach.extraFmtHooks) code.push(`${fn}();`);
	}
	return code;
}

function declRootNames(d) {
	if (
		(d.kind === "FuncDecl" && !d.recv) ||
		d.kind === "TypeDecl" ||
		d.kind === "TemplDecl" ||
		d.kind === "CssDecl"
	)
		return [d.name];
	if (d.kind === "VarDecl" || d.kind === "ConstDecl")
		return (d.decls ?? []).flatMap((spec) => spec.names ?? []);
	return [];
}

function addExportedRoot(roots, entry, name) {
	if (!isExported(name)) return;
	roots.add(name);
	roots.add(jsBindingName(name));
	const renamed =
		entry.renamedTypes?.get(name) ?? entry.renamedValues?.get(name);
	if (!renamed) return;
	roots.add(renamed);
	roots.add(jsBindingName(renamed));
}

// The names the dead-declaration sweep keeps whatever references them:
// `main`, the test driver's `GofrontRunTests` (the harness calls it from
// outside the bundle), the names a host calls by name (`jsRoots`), and the
// entry package's exported declarations — a package without `main` exports its
// API to the host.  Renamed forms count too.
function sweepRootNames(options) {
	const roots = new Set(options.jsRoots ?? []);
	roots.add("main");
	if (options.isTest) roots.add("GofrontRunTests");
	const entry = options.userUnits.find((u) => u.key === options.rootKey);
	if (!entry) return roots;
	for (const p of entry.programs) {
		for (const d of p.decls ?? []) {
			for (const n of declRootNames(d)) addExportedRoot(roots, entry, n);
		}
	}
	return roots;
}

// Replaces each marker with the package's reachable code (no line at all when
// nothing is reachable) and shifts the source-map lines that follow.  The
// markers of local packages and of Go-source stdlib packages are replaced in
// one pass, once the closure over all of them is known.
function spliceStdlibJs(merged, options) {
	const lines = merged.js.split("\n");
	const pkgs = lines
		.map(markerKey)
		.filter(Boolean)
		.map((key) => options.stdlibCache.get(key));
	const users = new Map(options.userUnits.map((u) => [u.key, u]));
	if (pkgs.length === 0 && !lines.some(userMarkerKey)) return;
	// The whole package carries everything its shared variant has.
	const keys = new Set(pkgs.map((pkg) => pkg.key));
	const emitted = (pkg) =>
		pkg.key.endsWith("#shared") ? !keys.has(pkg.importPath) : true;
	const emittedPkgs = pkgs.filter(emitted);
	// Each emitted stdlib program answers its own package's checked `Info`, so
	// the reachability walk reads types off the right package's side tables.
	const infoOf = new Map(
		emittedPkgs.flatMap((pkg) =>
			pkg.unit.programs.map((p) => [p, pkg.checker.info]),
		),
	);
	const reach = reachOfBuild(
		options,
		emittedPkgs.flatMap((pkg) => pkg.unit.programs),
		{ infoOf },
	);
	// A package compiled before its importer cannot see the importer's
	// element addresses: the build's decide whole-element slice stores.
	const elemAddrTypes = [
		...new Set(options.userUnits.flatMap((u) => u.elemAddrTypes)),
	].sort();
	const css = [];
	const out = [];
	const helpers = new Set();
	const spliced = new Set();
	const place = (code, mappings = []) => {
		const delta = code.length - 1;
		for (const m of merged.mappings)
			if (m.genLine > out.length) m.genLine += delta;
		for (const m of mappings)
			merged.mappings.push({ ...m, genLine: m.genLine + out.length });
		out.push(...code);
	};
	for (const line of lines) {
		const path = markerKey(line);
		const userKey = userMarkerKey(line);
		if (!path && userKey === undefined) {
			out.push(line);
			continue;
		}
		if (spliced.has(path ?? userKey)) continue;
		spliced.add(path ?? userKey);
		if (path) {
			const pkg = options.stdlibCache.get(path);
			const chunk = stdlibChunk(pkg, reach, options, elemAddrTypes, emitted);
			for (const h of chunk.helpers) helpers.add(h);
			place(stdlibChunkLines(pkg, chunk.js, reach));
			continue;
		}
		const chunk = spliceUserChunk(
			users.get(userKey),
			reach,
			merged,
			css,
			elemAddrTypes,
		);
		for (const h of chunk.helpers) helpers.add(h);
		if (userKey === options.rootKey) merged.rootWarnings = chunk.warnings;
		place(chunk.lines, chunk.mappings);
	}
	// The runtime helpers every chunk needs, defined once ahead of them all.
	const prelude = helperPrelude(helpers);
	for (const m of merged.mappings) m.genLine += prelude.length;
	// Drop the top-level declarations nothing references.  A build that links a
	// wasm module splices a facade naming bundle declarations after this point
	// (the facade exists exactly when a link unit targets wasm), so such
	// bundles keep every declaration.
	const body = [...prelude, ...out];
	const linksWasm = (options.wasmUnits ?? []).some((u) => u.target === "wasm");
	const swept = linksWasm
		? body
		: sweepDeadDeclarations(body, sweepRootNames(options), merged.mappings);
	merged.js = swept.join("\n");
	merged.css = css.join("\n\n");
}

// The closure over the build's local packages and the Go-source stdlib
// packages `stdlibPrograms`; a reached body that fails its (lazy) check throws.
// `options.userUnits` lists the local packages compiled so far; `prune: false`
// roots all of their code instead of what the entry package reaches.
export function reachOfBuild(
	options,
	stdlibPrograms,
	{ prune = true, infoOf = null } = {},
) {
	const reach = new BuildReach(stdlibPrograms, options.userUnits, {
		entry: options.rootKey,
		isTest: options.isTest ?? false,
		roots: options.jsRoots,
		prune,
		infoOf,
	});
	if (reach.failures.length > 0) throw new Error(reach.failures[0]);
	return reach;
}

// Records a package as part of the build; the root compile then splices in
// the stdlib code the local packages reach.
export function finishStdlibJs(merged, options, unit) {
	options.userUnits.push({
		key: unit.link.key,
		pkgName: unit.link.pkgName,
		programs: unit.rootPrograms,
		emitTarget: unit.emitTarget,
		emitted: unit.emitTarget !== "wasm",
		emitter: unit.emitter,
		info: unit.info,
		lowerResult: unit.lowerResult,
		elemAddrTypes: unit.elemAddrTypes ?? [],
		fmtKinds: unit.fmtKinds ?? [],
		renamedTypes: unit.link.renamedTypes,
		renamedValues: unit.link.renamedValues,
	});
	if (!options.isDependency) spliceStdlibJs(merged, options);
}

// Adds a loaded package (and, first, its Go-source dependencies) to the
// importer's output: JS for js/both importers, a link unit for wasm/both.
function emitStdlibPackage(
	pkg,
	importerTarget,
	preambles,
	bundledDirs,
	options,
) {
	for (const dep of pkg.deps)
		emitStdlibPackage(dep, importerTarget, preambles, bundledDirs, options);
	// Every importer leaves a JS marker: the facade of a wasm package may
	// expose a stdlib type; unreachable code splices to nothing.
	const key = `${pkg.key}:js`;
	if (!bundledDirs.has(key)) {
		bundledDirs.add(key);
		preambles.push(stdlibMarker(pkg.key));
	}
	if (importerTarget !== "js") registerWasmUnit(options, pkg.unit);
}

// Defines the import's namespace (and `pkg.T` type names) in the importer.
function bindStdlibImport(checker, p, spec, pkg) {
	const { path, alias } = spec;
	if (alias === "_") return;
	if (alias === ".") {
		errAtImport(checker, p, spec, dotImportMessage(path));
		return;
	}
	const name = alias ?? pkg.pkgName;
	const ns = { ...pkg.namespace, name };
	const file = p._filename ?? null;
	checker._fileScope(file).definePackage(name, ns);
	for (const [k, t] of pkg.exportedTypes) {
		const dot = k.indexOf(".");
		if (dot < 0) checker.types.set(k, t);
		else checker._bindImportedType(file, `${name}${k.slice(dot)}`, t);
	}
	if (!spec._implicit)
		checker.trackImport(name, importNode(spec), p._filename, p._source, {
			name: pkg.pkgName,
			path,
		});
}

// The generators behind the package's `gofront_gen.go`: each scans the
// checked programs for its call sites, marks them with `_genEntry` and returns
// null (no sites) or { body, imports, diagnostics }.
const GENERATORS = [
	generateJsonCodecs,
	generateErrorsAs,
	generateFmtFormatters,
];

// The generated Go names the package's own `Name$$pkg` types with a lexable
// stand-in (see `renamedStandIn`); the parsed references get the declared
// name back. An embedded field keeps the name the declared type gives it
// (`Name`).
function restoreRenamedTypes(node) {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) return node.forEach(restoreRenamedTypes);
	if (typeof node.name === "string" && RENAMEABLE.has(node.kind))
		node.name = restoredTypeName(node.name);
	else if (node.embedded && typeof node.embeddedName === "string")
		node.embeddedName = restoredTypeName(node.embeddedName).replace(
			/\$\$.*$/,
			"",
		);
	// `_gf_pkg_x.Name__PKG_x(v)`: a conversion names the type as a selector.
	else if (
		node.kind === "SelectorExpr" &&
		node.expr?.kind === "Ident" &&
		node.expr.name.startsWith(LOCAL_QUALIFIER) &&
		typeof node.field === "string"
	)
		node.field = restoredTypeName(node.field);
	forEachChild(node, restoreRenamedTypes);
}

const RENAMEABLE = new Set(["TypeName", "GenericTypeName", "Ident"]);

// Generates, imports and checks the package's generated Go (json codecs,
// `errors.As` functions) as one more file.  Returns the generated programs:
// none for a package with errors or one with no generated call sites.
export function checkGeneratedGo(
	programs,
	checker,
	preambles,
	options,
	deps,
	generators = GENERATORS,
) {
	if (checker.errors.length > 0) return [];
	const parts = generators
		.map((gen) => gen(programs, checker, checker.pkgName, options))
		.filter(Boolean);
	if (parts.length === 0) return [];
	let failed = false;
	for (const { diagnostics } of parts)
		for (const { program, node, message, hint } of diagnostics) {
			failed = true;
			checker._setCurrentFile(program);
			checker.recordBlocker("unsupported stdlib member", message);
			checker.err(message, node, hint);
		}
	if (failed) return [];
	// An import is a path or { path, alias }.
	const specs = new Map();
	for (const imp of parts.flatMap((p) => p.imports)) {
		const { path, alias } = typeof imp === "string" ? { path: imp } : imp;
		specs.set(`${alias ?? ""} ${path}`, { path, alias });
	}
	// A local package the generated Go names is bound by the checker; every
	// other import is written into the file.
	const locals = [];
	for (const [key, { path, alias }] of specs) {
		const pkgName = localPackageOf(path);
		if (pkgName === null) continue;
		locals.push({ alias, pkgName });
		specs.delete(key);
	}
	const imports = [...specs.values()];
	const source = [
		`package ${checker.pkgName}`,
		...(imports.length > 0
			? [
					`import (\n${imports.map(({ path, alias }) => `\t${alias ? `${alias} ` : ""}${JSON.stringify(path)}`).join("\n")}\n)`,
				]
			: []),
		...parts.map((p) => p.body),
		"",
	].join("\n\n");
	const filename = "gofront_gen.go";
	const ast = new Parser(
		new Lexer(source, filename).tokenize(),
		filename,
		source,
		{
			generated: true,
		},
	).parse();
	restoreRenamedTypes(ast.decls);
	ast._source = source;
	ast._generated = true;
	ast._fmtKinds = [...new Set(parts.flatMap((p) => p.fmtKinds ?? []))];
	for (const d of ast.decls) d._generated = true;
	ast._localQualifiers = locals.map((l) => l.alias);
	ast._path = join(dirname(programs[0]._path ?? "."), filename);
	ast.target = checker.target;
	importStdlibPackages(
		[ast],
		checker,
		preambles,
		options.bundledDirs ?? new Set(),
		options,
		deps,
	);
	checker.bindReachedPackages(filename);
	for (const { alias, pkgName } of locals)
		checker.bindGeneratedPackage(filename, alias, pkgName);
	bindGeneratedDeclarationImports(imports, checker, filename);
	for (const { types } of parts)
		for (const [name, type] of types ?? [])
			checker.bindGeneratedType(filename, name, type);
	const before = checker.errors.length;
	checker.checkAll([ast]);
	if (checker.errors.length > before) {
		const detail = checker.errors
			.slice(before)
			.map((e) => e.message)
			.join("\n");
		throw new Error(
			`internal error in the generated Go; please report\n${detail}`,
		);
	}
	for (const { link } of parts) link?.(checker);
	return [ast];
}

// Binds the declaration packages (`gofront/dom`) the generated file imports:
// its code names their types, which carry no Go source to load.
function bindGeneratedDeclarationImports(imports, checker, filename) {
	for (const { path, alias } of imports) {
		if (!isDeclarationImport(path)) continue;
		const name = path.slice(path.lastIndexOf("/") + 1);
		const pkg = checker.useDeclarationPackage(name);
		if (pkg) checker.bindDeclarationPackage(pkg, alias ?? name, filename);
	}
}

// Packages a `js` package may use without importing them, as the compiler
// has always allowed: a program that selects from the identifier (or, for
// `gom`, declares a templ component, typed as `gom.Node`) without declaring
// or importing it gets the import.
const IMPLICIT_PACKAGES = ["fmt", "gom", "regexp"];

function implicitImports(p, programs) {
	const topLevel = stdlibTopLevelNames(programs).values;
	const declared = (name) =>
		[...importSpecs([p])].some(
			([, s]) => s.path === name || s.alias === name,
		) || topLevel.has(name);
	const used = new Set();
	const visit = (node) => {
		if (!node || typeof node !== "object") return;
		if (Array.isArray(node)) return node.forEach(visit);
		if (node.kind === "TemplDecl") used.add("gom");
		else if (
			node.kind === "SelectorExpr" &&
			IMPLICIT_PACKAGES.includes(node.expr?.name)
		)
			used.add(node.expr.name);
		else if (typeof node.name === "string" && node.kind?.endsWith("TypeName"))
			for (const name of IMPLICIT_PACKAGES)
				if (node.name.startsWith(`${name}.`)) used.add(name);
		forEachChild(node, visit);
	};
	visit(p.decls);
	return [...used]
		.filter((name) => !declared(name))
		.map((path) => ({ path, _line: 1, _col: 1, _implicit: true }));
}

// Reports an import of a `js`-only package from a `wasm` or `both` package.
// The rule table (src/link/import-errors.js) carries the wording; gom keeps
// its own wording there.
function errJsOnlyImport(checker, p, spec) {
	// Its uses are not a second root cause.
	checker._unavailableImports ??= new Set();
	checker._unavailableImports.add(spec.alias ?? spec.path.split("/").at(-1));
	errImportTarget(checker, p, spec, "stdlib-js-only", { path: spec.path });
}

// Loads and binds one import of program `p`.
function importStdlibSpec(
	p,
	spec,
	checker,
	preambles,
	bundledDirs,
	options,
	deps,
) {
	if (spec.path.startsWith("js:") || isLocalPath(spec.path)) return;
	const dir = resolveStdlibSource(spec.path, options.stdlibRoot);
	if (!dir) return;
	const wasmImporter = checker.target === "wasm" || checker.target === "both";
	if (wasmImporter && stdlibIsJsOnly(dir, deps))
		return errJsOnlyImport(checker, p, spec);
	let pkg;
	try {
		pkg = loadStdlibPackage(spec.path, dir, options, deps, checker.target);
	} catch (e) {
		const msg = `internal stdlib error in ${spec.path}; please report`;
		return errAtImport(checker, p, spec, msg, e.message);
	}
	options.importTokens?.push(`std:${pkg.key}@${pkg.id}`);
	emitStdlibPackage(pkg, checker.target, preambles, bundledDirs, options);
	bindStdlibImport(checker, p, spec, pkg);
}

export function importStdlibPackages(
	programs,
	checker,
	preambles,
	bundledDirs,
	options,
	deps,
) {
	const wasmImporter = checker.target === "wasm" || checker.target === "both";
	for (const p of programs) {
		const specs = [...importSpecs([p])].map(([, spec]) => spec);
		if (!wasmImporter) specs.push(...implicitImports(p, programs));
		for (const spec of specs)
			importStdlibSpec(p, spec, checker, preambles, bundledDirs, options, deps);
	}
}
