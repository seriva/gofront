// GoFront package compiler.
//
// compileSingleFile(path, options) — compile one .go file
// compileDir(dir, options)         — compile all *.go in a directory as one package
// compileFiles(files, options)     — compile an explicit list of .go files
//
// compileSingleFile returns: { js } (or { tokens } / { ast } for debug modes)
// compileDir / compileFiles return:
//   {
//     pkgName:         string,
//     js:              string,          // generated JS bundle (may include dep preamble)
//     exportedSymbols: Map<name, type>, // for importers to build a namespace
//     exportedTypes:   Map<name, type>, // the package's own declared types
//     reachedTypes:    Map<name, type>, // types its imports registered (table only)
//     exportedBoxed:   Set<name>,   // package-level variables declared boxed (`{ value }`)
//     foreignTypes:    Map<pkgId, Map<file, Map<name, type>>>, // what generic declarations name from their imports
//     exportedKinds:   Map<name, kind>, // what each name is declared as (see Scope)
//     renamedTypes:    Map<name, name>, // types the build renamed (`Pt` -> `Pt$$b`)
//   }
//
// Local imports (`import "./subpkg"`) are compiled recursively and bundled inline.
// Cross-package access uses the qualified form: `pkg.Foo`.  The codegen
// de-qualifies it because the dependency is inlined.

import {
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import { log } from "./cli/colors.js";
import { mergeDts, parseDts } from "./dts-parser.js";
import { Lexer } from "./lexer/lexer.js";
import {
	defaultPackageCache,
	embedSignature,
	filesSignature,
	freezePackageCache,
	optionsSignature,
	PackageCache,
	resetPackageCache,
	unitSummary,
} from "./link/package-cache.js";
import {
	clearParseCache,
	evictParseCache,
	freezeParseCache,
	parseCacheSize,
	parseGoFrontFile,
} from "./link/parse-cache.js";
import {
	attachSourceMap,
	buildWasmMap,
	mergeCompilationChunks,
	WASM_MAP_URL,
} from "./link/sourcemap.js";
import {
	checkGeneratedGo,
	declaredTypeNames,
	finishStdlibJs,
	importStdlibPackages,
	mangleCollidingTypes,
	mangleCollidingValues,
	pkgSuffix,
	registerLocalTypeOwners,
	renameDotImportedTypes,
	renameDotImportedValues,
	renameLocalTypes,
	topLevelValueNames,
	withOriginalNames,
} from "./link/stdlib.js";
import { userEmitter, userMarker } from "./link/user-js.js";
import {
	linkIntoBundle,
	loadWasmBackend,
	registerPackageUnit,
	wasmMarker,
} from "./link/wasm.js";
import {
	boxedGlobalNames,
	cloneAst,
	elementAddressTypes,
	LowerResult,
	prepareLoweredPrograms,
	takesElementAddress,
} from "./lower/index.js";
import { importSpecs } from "./parser/import-specs.js";
import { ParseError, Parser } from "./parser/index.js";
import {
	bindDeclarationImports,
	bindUntypedImports,
	declarationsCurrent,
	errImportTarget,
	isBuiltinPackage,
	isDeclarationImport,
	isLocalPath,
	resolveAll,
	resolveGwDir,
	resolveStdlibSource,
} from "./resolver.js";
import {
	EXCLUDED_STDLIB_PACKAGES,
	TypeChecker,
	universeTypeNames,
} from "./typechecker/index.js";
import {
	BASIC_TYPES,
	isExported,
	JS_BUILTIN_CLASSES,
	TypeCheckError,
	UnsupportedError,
	WASM_SUPPORTED_STDLIB,
} from "./typechecker/types.js";

// The parse cache lives in link/parse-cache.js; tests and the CLI reach it here.
// The package cache lives in link/package-cache.js; tests and the CLI reach it
// here.
export {
	clearParseCache,
	evictParseCache,
	freezePackageCache,
	freezeParseCache,
	PackageCache,
	parseCacheSize,
	resetPackageCache,
};

// A user-code diagnostic (parse, package or type errors) as opposed to a
// compiler crash. `message` is the joined text the CLI prints; `errors`
// holds the individual error objects.
export class CompileError extends Error {
	constructor(errors) {
		super(errors.map((e) => e.message).join("\n"));
		this.name = "CompileError";
		this.errors = errors;
	}
}

const ISSUES_URL = "https://github.com/seriva/gofront/issues";

// A failure of the compiler itself (lowering, code generation, linking or the
// validity check of the emitted WebAssembly) as opposed to a problem in the
// user's program. `cause` holds the original error.
export class InternalCompilerError extends Error {
	constructor(cause) {
		const detail = cause instanceof Error ? cause.message : String(cause);
		super(
			`internal compiler error: ${detail}\nThis is a bug in GoFront, not in your program; please report it at ${ISSUES_URL}`,
			{ cause },
		);
		this.name = "InternalCompilerError";
	}
}

// Runs `fn` as a compiler stage that has no user diagnostics of its own: a
// `CompileError` passes through, an `UnsupportedError`, `TypeCheckError` or
// `ParseError` becomes one, and anything else is a compiler bug and becomes an
// `InternalCompilerError`.
export function asInternalError(fn) {
	try {
		return fn();
	} catch (e) {
		if (e instanceof CompileError || e instanceof InternalCompilerError)
			throw e;
		// A malformed templ expression is parsed leniently and raised by the
		// code generator.
		if (
			e instanceof UnsupportedError ||
			e instanceof TypeCheckError ||
			e instanceof ParseError
		)
			throw new CompileError([e]);
		throw new InternalCompilerError(e);
	}
}

// One Node-version rule for WebAssembly, shared by `gofront build` (through
// `validateWasm`) and the test runner: the backend emits WasmGC with exnref
// exception handling, which V8 enables by default from Node 25 (Node 22 and
// 24 fail to load the module at instantiate time). The check runs before the
// compiler validates a module, so a build on an older Node reports the
// requirement instead of the engine's rejection.
export const MIN_WASM_NODE_MAJOR = 25;

export function checkWasmRuntime(version = process.version) {
	const major = Number.parseInt(version.replace(/^v/, ""), 10);
	if (Number.isNaN(major) || major >= MIN_WASM_NODE_MAJOR) return;
	throw new CompileError([
		new Error(
			`building wasm packages requires Node ${MIN_WASM_NODE_MAJOR}+ (WasmGC and exnref exception handling); found ${version}\n  hint: upgrade Node, or compile with --js-only to run the JS backend instead`,
		),
	]);
}

// Throws `CompileError` when the runtime is below `MIN_WASM_NODE_MAJOR`, and
// `InternalCompilerError` when the engine rejects `bytes` as a WebAssembly
// module: the compiler must never hand out a module the browser refuses to
// load. `version` is injectable for tests; it defaults to the running Node.
export function validateWasm(bytes, version = process.version) {
	checkWasmRuntime(version);
	if (WebAssembly.validate(bytes)) return;
	let detail = "the module does not validate";
	try {
		new WebAssembly.Module(bytes);
	} catch (e) {
		detail = e.message;
	}
	throw new InternalCompilerError(
		new Error(`the generated WebAssembly is invalid: ${detail}`),
	);
}

// ── //go:embed ───────────────────────────────────────────────

// Whether `pattern` is not a plain path below the package directory: Go
// rejects absolute paths, `.` and `..` elements, leading or trailing
// slashes and backslashes; the `.` elements and trailing slashes are the
// pattern syntax errors of `embedPatternInvalid`.
function embedPatternEscapes(pattern) {
	if (pattern.includes("\\") || isAbsolute(pattern)) return true;
	return pattern.startsWith("/") || pattern.split("/").includes("..");
}

// Go's fs.ValidPath for what is left once escapes are ruled out: no empty or
// `.` element and no trailing slash. The empty pattern is invalid too.
function embedPatternInvalid(pattern) {
	return pattern.split("/").some((e) => e === "" || e === ".");
}

// The character class of a glob element that starts at `chars[i]` (just after
// its `[`): `{ neg, ranges, end }` with `end` the index of the closing `]`, or
// null when it is malformed.
function parseGlobClass(chars, i) {
	const cls = { neg: chars[i] === "^", ranges: [], end: 0 };
	if (cls.neg) i++;
	const bound = (c) => c !== undefined && c !== "-" && c !== "]";
	while (chars[i] !== "]" || cls.ranges.length === 0) {
		const lo = chars[i];
		let hi = lo;
		if (!bound(lo)) return null;
		i++;
		if (chars[i] === "-") {
			hi = chars[i + 1];
			if (!bound(hi)) return null;
			i += 2;
		}
		if (i >= chars.length) return null;
		cls.ranges.push([lo.codePointAt(0), hi.codePointAt(0)]);
	}
	cls.end = i;
	return cls;
}

// A glob element as path.Match reads it, as tokens: "*", "?", a literal
// character or a character class `{ neg, ranges }`. null when it is malformed.
function parseGlobElement(element) {
	const chars = Array.from(element);
	const tokens = [];
	for (let i = 0; i < chars.length; i++) {
		const c = chars[i];
		if (c === "*" || c === "?") tokens.push(c);
		else if (c !== "[") tokens.push({ lit: c });
		else {
			const cls = parseGlobClass(chars, i + 1);
			if (!cls) return null;
			tokens.push(cls);
			i = cls.end;
		}
	}
	return tokens;
}

// Whether `name` matches the parsed glob element `tokens` (path.Match for one
// path element: `*` never matches a slash because elements have none).
function globMatches(tokens, name) {
	const chars = Array.from(name);
	const at = (t, n) => {
		if (t === tokens.length) return n === chars.length;
		const tok = tokens[t];
		if (tok === "*") {
			for (let k = n; k <= chars.length; k++) if (at(t + 1, k)) return true;
			return false;
		}
		if (n === chars.length) return false;
		if (tok === "?") return at(t + 1, n + 1);
		if (tok.lit !== undefined) return tok.lit === chars[n] && at(t + 1, n + 1);
		const cp = chars[n].codePointAt(0);
		const hit = tok.ranges.some(([lo, hi]) => lo <= cp && cp <= hi);
		return hit !== tok.neg && at(t + 1, n + 1);
	};
	return at(0, 0);
}

// The package-relative paths `elements` (a pattern split at its slashes)
// matches below `realDir`, in directory order. An element without `*?[` is
// taken as written.
function globPaths(realDir, elements) {
	let found = [""];
	for (const element of elements) {
		const tokens = /[*?[]/.test(element) ? parseGlobElement(element) : null;
		const next = [];
		for (const base of found) {
			const join_ = (name) => (base === "" ? name : `${base}/${name}`);
			if (!tokens) {
				try {
					lstatSync(join(realDir, join_(element)));
					next.push(join_(element));
				} catch {}
				continue;
			}
			let names;
			try {
				names = readdirSync(join(realDir, base)).sort();
			} catch {
				continue;
			}
			for (const name of names)
				if (globMatches(tokens, name)) next.push(join_(name));
		}
		found = next;
	}
	return found;
}

// A path that does not leave `realDir`: `real` is its real path.
function insideDir(realDir, real) {
	const rel = relative(realDir, real);
	return !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}

// Adds the files of the directory `rel` to `files`, as Go does: names that
// start with `.` or `_` are left out unless `all`, and so are nested modules.
// A symlink or other irregular file is an error. Returns that error or null.
function walkEmbedDir(realDir, rel, all, files) {
	const entries = readdirSync(join(realDir, rel), { withFileTypes: true });
	for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
		const path = `${rel}/${entry.name}`;
		if (!all && (entry.name[0] === "." || entry.name[0] === "_")) continue;
		if (entry.isDirectory()) {
			if (existsSync(join(realDir, path, "go.mod"))) continue;
			const error = walkEmbedDir(realDir, path, all, files);
			if (error) return error;
		} else if (entry.isFile()) {
			files.set(path, readEmbedFile(realDir, path));
		} else return `cannot embed irregular file ${path}`;
	}
	return null;
}

const readEmbedFile = (realDir, path) => ({
	path,
	bytes: new Uint8Array(readFileSync(join(realDir, path))),
});

// Adds what the matched path `rel` names to `files`: a file, or the tree of a
// directory. Returns the error, or null.
function addEmbedMatch(realDir, rel, all, files) {
	let real;
	let st;
	try {
		real = realpathSync(join(realDir, rel));
		st = statSync(real);
	} catch {
		return `cannot embed irregular file ${rel}`;
	}
	if (!insideDir(realDir, real))
		return "embed pattern escapes package directory";
	if (st.isFile()) {
		files.set(rel, readEmbedFile(realDir, rel));
		return null;
	}
	if (!st.isDirectory()) return `cannot embed irregular file ${rel}`;
	const before = files.size;
	const error = walkEmbedDir(realDir, rel, all, files);
	if (error) return error;
	return files.size === before
		? `cannot embed directory ${rel}: contains no embeddable files`
		: null;
}

// The files `pattern` names below `realDir` (the real path of the package
// directory): `{ files: { path, bytes }[] }`, or `{ error }`. A pattern is a
// path.Match glob over the package tree, optionally prefixed with `all:`; a
// directory it matches contributes its tree. Containment is checked on the real
// path of every match, so a symlink pointing out of the package is refused.
function embedPatternFiles(realDir, pattern) {
	const escapes = { error: "embed pattern escapes package directory" };
	const all = pattern.startsWith("all:");
	const glob = all ? pattern.slice(4) : pattern;
	if (embedPatternEscapes(glob)) return escapes;
	const elements = glob.split("/");
	if (
		embedPatternInvalid(glob) ||
		elements.some((e) => /[*?[]/.test(e) && !parseGlobElement(e))
	)
		return { error: `pattern ${pattern}: invalid pattern syntax` };
	const matches = globPaths(realDir, elements);
	if (matches.length === 0)
		return { error: `pattern ${pattern}: no matching files found` };
	const files = new Map();
	for (const rel of matches) {
		const error = addEmbedMatch(realDir, rel, all, files);
		if (error) return { error };
	}
	return { files: [...files.values()] };
}

// Resolves the patterns of every `//go:embed` directive attached to a var to
// `_embedFiles: { path, bytes }[]`, relative to the directory of the file that
// declares it. It runs on every compile, because a cached AST must not keep
// the bytes of an earlier build. Returns the diagnostics for patterns that
// escape the package directory or match nothing.
export function resolveEmbedFiles(programs) {
	const errors = [];
	for (const p of programs) {
		if (!p._path) continue;
		let realDir = null;
		for (const d of p.decls) {
			if (d.kind !== "VarDecl") continue;
			for (const spec of d.decls) {
				for (const directive of spec._embeds ?? []) {
					directive._embedFiles = undefined;
					if (directive.error) continue;
					realDir ??= realpathSync(dirname(p._path));
					const files = new Map();
					const before = errors.length;
					for (const pattern of directive.patterns) {
						const f = embedPatternFiles(realDir, pattern);
						if (f.error)
							errors.push(
								new TypeCheckError(f.error, directive, p._filename, p._source),
							);
						else for (const file of f.files) files.set(file.path, file);
					}
					if (errors.length === before)
						directive._embedFiles = [...files.values()].sort((a, b) =>
							a.path < b.path ? -1 : 1,
						);
				}
			}
		}
	}
	return errors;
}

// Reads the flag per call (tests flip it in-process) and deep-freezes the
// ASTs this compile owns when `GOFRONT_FREEZE_AST=1`.  Kept as its own
// function so the pipeline functions stay branch-free.
function freezeAstIfEnabled(programs) {
	if (process.env.GOFRONT_FREEZE_AST === "1") freezeAst(programs);
}

// Built-ins the guard must not freeze or walk into: `Object.freeze` on a
// `Uint8Array` view throws, and Maps/Sets/RegExps keep working through their
// internals.
const OPAQUE_TYPES = [
	ArrayBuffer,
	Map,
	Set,
	WeakMap,
	WeakSet,
	RegExp,
	Date,
	Error,
];

function isOpaqueBuiltIn(node) {
	return (
		ArrayBuffer.isView(node) || OPAQUE_TYPES.some((t) => node instanceof t)
	);
}

// Test-only guard (`GOFRONT_FREEZE_AST=1`): deep-freeze a parsed or lowered
// AST so every pass that still writes to it throws instead of leaking state
// across builds.  Opaque built-ins are left alone (see `isOpaqueBuiltIn`),
// and `_`-prefixed keys are not traversed: their values are side tables
// (embed bytes, `._type` type objects) that point at process-wide singletons
// which must stay mutable until the side-table migration lands.  Freezing the
// node itself still blocks every new or updated `._*` write on it.
export function freezeAst(node, seen = new WeakSet()) {
	if (!node || typeof node !== "object") return;
	if (seen.has(node)) return;
	seen.add(node);
	if (isOpaqueBuiltIn(node)) return;
	Object.freeze(node);
	// Own property names cover the non-enumerable templ keys (`expr`, `exprs`,
	// `forStmt`, `raw`, `exprError`, `forError`) as well.
	for (const key of Object.getOwnPropertyNames(node)) {
		if (key.startsWith("_")) continue;
		const desc = Object.getOwnPropertyDescriptor(node, key);
		if (desc && "value" in desc) freezeAst(desc.value, seen);
	}
}

// ── Helpers ──────────────────────────────────────────────────

export function gwFilesIn(dir, { includeTests = false } = {}) {
	return readdirSync(dir)
		.filter((f) => {
			if (!f.endsWith(".go") && !f.endsWith(".templ")) return false;
			if (!includeTests && f.endsWith("_test.go")) return false;
			return true;
		})
		.sort() // deterministic order
		.map((f) => join(dir, f));
}

// Shared tail of compileFiles / compileSingleFile: link `app.wasm`, run
// wasm-opt when requested and produce the wasm source map.
function finishWasm(options, merged, pkgTarget, outputDir) {
	const wantMap = Boolean(options.sourceMap && !options.isDependency);
	let { wasm, wat, sourceMapInfo, stringTable } = asInternalError(() =>
		linkIntoBundle(options, merged, pkgTarget, {
			sourceMappingURL: wantMap ? WASM_MAP_URL : null,
		}),
	);
	if (wasm) validateWasm(wasm);
	let wasmOptInfo = null;
	let wasmSourceMap =
		wantMap && wasm ? buildWasmMap(sourceMapInfo, outputDir) : null;

	if (wasm && options.wasmOpt) {
		const opt = loadWasmBackend().optimizeWasm(wasm, {
			sourceMap: Boolean(wasmSourceMap),
			inputSourceMap: wasmSourceMap,
			sourceMapUrl: WASM_MAP_URL,
			emitWat: Boolean(options.emitWat),
			converge: Boolean(options.release),
		});
		wasm = opt.wasm;
		if (opt.wat) wat = opt.wat;
		wasmOptInfo = opt;
		if (opt.sourceMap) wasmSourceMap = opt.sourceMap;
	}
	return { wasm, wat, wasmOptInfo, wasmSourceMap, stringTable };
}

// ── Import resolution ─────────────────────────────────────────

// What link/stdlib.js needs from this module.  Injected rather than imported
// so that link/stdlib.js does not depend on compiler.js.
const STDLIB_DEPS = { gwFilesIn, resolveImports, TypeChecker };
//
// Shared by compileFiles (multi-file) and the single-file path in index.js.
// Mutates checker, jsImports, bundledPackages, and preambles in place.

function resolveImports(
	programs,
	fromFile,
	checker,
	jsImports,
	bundledPackages,
	preambles,
	bundledDirs = new Set(),
	options = {},
) {
	const fromDir = dirname(resolve(fromFile));
	const pkgTarget = checker.target ?? "js";

	// npm packages — exclude side-effect imports from type resolution
	const resolved = resolveAll(
		[...importSpecs(programs)]
			.filter(([, spec]) => spec.alias !== "_")
			.map(([, spec]) => spec),
		fromFile,
		parseDts,
		options.stdlibRoot,
	);

	// The typings of an npm import are part of what the package was compiled
	// against.
	for (const [path, info] of resolved)
		options.importTokens?.push(
			`npm:${path}:${info ? filesSignature([info.dtsPath]) : "none"}`,
		);

	// The declaration files of the typed web packages a build reads are part of
	// what the package was compiled against.
	const declarationFiles = bindDeclarationImports(
		programs,
		checker,
		pkgTarget,
		options.stdlibRoot,
	);
	for (const file of declarationFiles)
		options.importTokens?.push(`decl:${file}:${filesSignature([file])}`);

	// Target rules for the non-local imports, before .d.ts binding.
	checkImportTargets(programs, checker, resolved, pkgTarget, options);

	// Declaration imports: local `js:` .d.ts files and typed npm packages.
	bindDtsImports(programs, checker, resolved, jsImports, fromDir);

	importStdlibPackages(
		programs,
		checker,
		preambles,
		bundledDirs,
		options,
		STDLIB_DEPS,
	);

	// Local GoFront packages, compiled and bound per importing file.
	bindLocalPackages(
		programs,
		checker,
		fromFile,
		fromDir,
		bundledPackages,
		preambles,
		bundledDirs,
		options,
	);
}

// Validates the non-local import target rules for a `wasm` or `both` package:
// one rule table (src/link/import-errors.js) decides each row. Runs after
// bindDeclarationImports and before .d.ts binding.
function checkImportTargets(programs, checker, resolved, pkgTarget, options) {
	if (pkgTarget !== "wasm" && pkgTarget !== "both") return;
	for (const [p, spec] of importSpecs(programs)) {
		const { path, alias } = spec;
		if (path.startsWith("js:")) {
			errImportTarget(checker, p, spec, "js-file", { path });
		} else if (path === "gofront/shared" && pkgTarget === "both") {
			errImportTarget(checker, p, spec, "shared-both", { path });
		} else if (
			!isLocalPath(path) &&
			!isDeclarationImport(path) &&
			!EXCLUDED_STDLIB_PACKAGES.has(path) &&
			(isBuiltinPackage(path) || !resolveStdlibSource(path, options.stdlibRoot))
		) {
			// An npm package without types is a dynamic global: the
			// checker reports it where the name is used.
			if (
				!isBuiltinPackage(path) &&
				resolved.get(path) === null &&
				alias !== "."
			) {
				errImportTarget(checker, p, spec, "npm-untyped", { path });
			} else if (!isBuiltinPackage(path)) {
				errImportTarget(checker, p, spec, "npm-typed", { path });
			} else if (!WASM_SUPPORTED_STDLIB.has(path)) {
				errImportTarget(checker, p, spec, "stdlib-unsupported", { path });
			}
		}
	}
}

// Binds the declaration imports of every program — local `js:` .d.ts files and
// npm packages with types.
function bindDtsImports(programs, checker, resolved, jsImports, fromDir) {
	// js: prefix — local .d.ts files, bound in the file that imports them
	const localDts = new Map();
	// What each file's imports declare, merged into one set of definitions per
	// file (a name declared by two imports merges as TypeScript merges it).
	const declared = new Map();
	for (const [p, { path, alias }] of importSpecs(programs)) {
		if (!path.startsWith("js:") || alias === "_") continue;
		const dtsPath = join(fromDir, path.slice(3));
		if (!localDts.has(dtsPath)) {
			try {
				localDts.set(dtsPath, parseDts(readFileSync(dtsPath, "utf8")));
			} catch (e) {
				throw new CompileError([
					new Error(`Cannot read '${dtsPath}': ${e.message}`),
				]);
			}
		}
		declared.set(p, [...(declared.get(p) ?? []), localDts.get(dtsPath)]);
	}

	// npm packages with types, likewise bound per importing file
	for (const [path, info] of resolved) {
		if (info) jsImports.set(path, [...info.values.keys()]);
	}
	for (const p of programs) {
		for (const [, { path, alias }] of importSpecs([p])) {
			const info = alias === "_" ? null : resolved.get(path);
			if (info) declared.set(p, [...(declared.get(p) ?? []), info]);
		}
		if (declared.has(p)) {
			const { types, values } = mergeDts(declared.get(p));
			checker.addDefinitions(types, values, { file: p._filename ?? null });
		}
	}
	bindUntypedImports(programs, resolved, checker);
}

// Compiles and binds the local GoFront packages (./subdir) each program
// imports; a package reached through several files or paths is compiled once.
// The target rules consult the table per dependency — dep.target only exists
// after the dependency compiled.
function bindLocalPackages(
	programs,
	checker,
	fromFile,
	fromDir,
	bundledPackages,
	preambles,
	bundledDirs,
	options,
) {
	const pkgName = checker.pkgName ?? programs[0]?.pkg?.name ?? "main";
	for (const [p, spec] of importSpecs(programs)) {
		const { path, alias } = spec;
		if (!isLocalPath(path)) continue;
		const synth = options.syntheticDeps?.get(path);
		let depKey;
		let dep;
		let alreadyBundled;
		if (synth) {
			depKey = synth.key;
			dep = synth.dep;
			alreadyBundled = bundledDirs.has(depKey);
			bundledDirs.add(depKey);
		} else {
			const depDir = resolveGwDir(path, fromFile);
			if (!depDir) {
				log.warn(`cannot find local package '${path}' relative to ${fromDir}`);
				continue;
			}
			// Diamond imports: a package reached through several paths is
			// compiled once per build so its exported types keep their
			// identity across every importer, and emitted only once.
			depKey = resolve(depDir);
			alreadyBundled = bundledDirs.has(depKey);
			bundledDirs.add(depKey);
			const depCache = options.depCache ?? new Map();
			dep = depCache.get(depKey);
			if (!dep) {
				try {
					dep = compileDir(depDir, {
						...options,
						pkgKey: undefined,
						syntheticDeps: undefined,
						bundledDirs,
						depCache,
						isDependency: true,
					});
				} catch (e) {
					// Tag the failing package (innermost wins) so callers can tell
					// a dependency's error from the importer's own.
					if (e instanceof CompileError && !e.packageDir) e.packageDir = depKey;
					throw e;
				}
				depCache.set(depKey, dep);
			}
		}
		if (!alreadyBundled) preambles.push(dep);
		options.importTokens?.push(`dep:${depKey}@${dep.summary}`);
		// A dependency that hands out `&xs[i]` makes whole-element
		// stores in this package write in place too.
		if (dep.elemAddrTaken) checker.depElemAddrTaken = true;
		// The dependency's bodies are bundled into this build and code generation
		// walks them (the argument-copy decisions read their types), so its side
		// tables answer those nodes for the importer too.  Merging copies the
		// entries into this checker's `Info`; the dependency's own cached `Info`
		// is only read, never written.
		checker.info.mergeFrom(dep.info);

		// Target import rules for local packages — the table decides them;
		// dep.target only exists after the dependency compiled above.
		if (dep.target === "js") {
			errImportTarget(checker, p, spec, "local-js", {
				pkgName,
				depName: dep.pkgName,
			});
		} else if (dep.target === "wasm") {
			errImportTarget(checker, p, spec, "local-wasm", {
				pkgName,
				depName: dep.pkgName,
			});
		}

		if (alias === "_") continue;
		// The reachability closure resolves `pkg.Name` and dot-imported
		// names against this package.
		noteLocalImport(p, alias ?? dep.pkgName, alias === ".", depKey);
		if (alias === ".") {
			if (!p._generated) {
				renameDotImportedTypes(
					p,
					dep.renamedTypes,
					options.typeOwners,
					options.pkgKey ?? resolve(fromDir),
					programs,
				);
				renameDotImportedValues(p, dep.renamedValues, programs);
			}
			// A dot import binds only what the package exports.
			const bind = p._generated ? (m) => m : exportedEntries;
			checker.addDefinitions(
				bind(dep.exportedTypes),
				bind(dep.exportedSymbols),
				{
					external: false,
					consts: bind(dep.exportedConsts),
					kinds: dep.exportedKinds,
					file: p._filename ?? null,
					reached: p._generated ? dep.reachedTypes : withUnexportedTypes(dep),
					foreign: dep.foreignTypes,
					boxed: dep.exportedBoxed,
				},
			);
			continue;
		}
		const nameUsed = alias ?? dep.pkgName;
		bundledPackages.add(nameUsed);
		const renamed = new Map([
			...(dep.renamedTypes ?? []),
			...(dep.renamedValues ?? []),
		]);
		checker.addPackageNamespace(
			nameUsed,
			dep.exportedSymbols,
			dep.exportedTypes,
			dep.target,
			dep.exportedConsts,
			dep.exportedKinds,
			p._filename ?? null,
			dep.reachedTypes,
			renamed,
			dep.foreignTypes,
			dep.exportedBoxed,
		);
		checker.trackImport(
			nameUsed,
			{ _line: spec._line },
			p._filename,
			p._source,
			{
				name: dep.pkgName,
				path,
			},
		);
	}
}

// Records on `program` which local package a name or dot import stands for.
function noteLocalImport(program, name, dot, depKey) {
	if (dot) program._dotImports = [...(program._dotImports ?? []), depKey];
	else program._localImports = new Map(program._localImports).set(name, depKey);
}

// The types `dep` reaches (table only) plus its unexported ones: a dot import
// does not bind them, but the importer's generated Go names the unexported
// type of a value an exported function returns.
function withUnexportedTypes(dep) {
	const hidden = [...dep.exportedTypes].filter(([name]) => !isExported(name));
	return new Map([...hidden, ...dep.reachedTypes]);
}

// The entries of `map` whose name is exported (Go's export rule).
function exportedEntries(map) {
	return new Map([...map].filter(([name]) => isExported(name)));
}

// ── Package dependency graph ──────────────────────────────────

// The local imports of the package in `pkgDir`: `{ dir, program, spec }` for
// each import whose directory resolveImports will find.
function* localImports(programs, pkgDir) {
	const fromFile = join(pkgDir, "_dummy.go");
	for (const [program, spec] of importSpecs(programs)) {
		if (!isLocalPath(spec.path)) continue;
		const dir = resolveGwDir(spec.path, fromFile);
		if (dir) yield { dir: resolve(dir), program, spec };
	}
}

// The parsed files of the dependency in `dir`, as compileDir would read them;
// null when it has none or does not parse (compiling it reports that).
function parseDependency(dir, options) {
	try {
		const files = gwFilesIn(dir, {
			includeTests: options.includeTests ?? false,
		});
		return files.length > 0 ? files.map(parseGoFrontFile) : null;
	} catch {
		return null;
	}
}

// `import cycle not allowed` for the cycle `trail` (the packages from the
// first member of the cycle down to the importer) closes by importing
// `closing`. It is reported at the import that leaves the first member.
function importCycleError(trail, closing, names, rootKey) {
	const keys = [...trail.map((f) => f.key), closing];
	const named = keys.map((k) => names.get(k));
	const label =
		new Set(named).size === new Set(keys).size
			? named
			: keys.map((k) => relative(rootKey, k).split(sep).join("/") || ".");
	const { program, spec } = trail[0].via;
	return new CompileError([
		new TypeCheckError(
			`import cycle not allowed: ${label.join(" imports ")}`,
			{ line: spec.line ?? spec._line, col: spec.col ?? spec._col ?? 1 },
			program._filename,
			program._source,
		),
	]);
}

// The graph of the local packages `rootPrograms` (the package in `rootKey`)
// imports, directly or not: `{ edges: Map<dir, Set<dir>> }`. Throws the
// CompileError of the first import cycle, before any package is checked. The
// root counts as a member, so a package that a dependency imports back is a
// cycle even when the root's own test files start it. A package reached
// through several paths is visited once.
function buildPackageGraph(rootKey, rootPrograms, options, rootDir = rootKey) {
	const edges = new Map();
	const names = new Map();
	const trail = [];
	const visit = (key, dir, programs) => {
		const deps = new Set();
		edges.set(key, deps);
		names.set(key, programs[0]?.pkg?.name ?? basename(dir));
		const frame = { key, via: null };
		trail.push(frame);
		for (const imp of localImports(programs, dir)) {
			frame.via = imp;
			const at = trail.findIndex((f) => f.key === imp.dir);
			if (at >= 0)
				throw importCycleError(trail.slice(at), imp.dir, names, rootDir);
			deps.add(imp.dir);
			if (edges.has(imp.dir)) continue;
			const dep = parseDependency(imp.dir, options);
			if (dep) visit(imp.dir, imp.dir, dep);
		}
		trail.pop();
	};
	visit(rootKey, rootDir, rootPrograms);
	return { edges };
}

// ── Main entry points ─────────────────────────────────────────

// Package target after build-time overrides (Task H6.3): `forceTarget`
// (`--js-only`) compiles every package to JS; `targetOverrides` maps package
// directories relative to the root source dir (`"engine/physics"`, `"."` for
// the root) to a target, replacing the `//gofront:target` directive.
const PACKAGE_TARGETS = new Set(["js", "wasm", "both"]);

function resolvePackageTarget(declared, pkgDir, options = {}) {
	if (options.forceTarget) return options.forceTarget;
	const overrides = options.targetOverrides;
	if (!overrides || !options.rootDir) return declared;
	const rel = relative(resolve(options.rootDir), resolve(pkgDir))
		.split(sep)
		.join("/");
	const key = rel === "" ? "." : rel;
	const t = overrides[key] ?? (key === "." ? overrides[""] : undefined);
	if (t === undefined) return declared;
	if (!PACKAGE_TARGETS.has(t))
		throw new CompileError([
			new Error(
				`gofront.json: invalid target '${t}' for package '${key}' (expected js, wasm or both)`,
			),
		]);
	return t;
}

export function compileSingleFile(inputPath, options = {}) {
	const { outputFile = null, dumpTokens = false, dumpAst = false } = options;

	if (dumpTokens || dumpAst) {
		let source;
		try {
			source = readFileSync(inputPath, "utf8");
		} catch (e) {
			throw new Error(`cannot read '${inputPath}': ${e.message}`);
		}
		const tokens = new Lexer(source, basename(inputPath)).tokenize();
		if (dumpTokens) return { tokens };
		const ast = new Parser(tokens, basename(inputPath), source).parse();
		ast._source = source;
		ast._path = resolve(inputPath);
		return { ast };
	}

	return compileFiles([resolve(inputPath)], {
		...options,
		outputDir:
			options.outputDir ??
			(outputFile ? dirname(resolve(outputFile)) : resolve(".")),
	});
}

export function compileDir(dir, options = {}) {
	const files = gwFilesIn(dir, { includeTests: options.includeTests ?? false });
	if (files.length === 0) throw new Error(`No .go files found in ${dir}`);
	return compileFiles(files, { ...options, fromDir: dir });
}

export function compilePackageTests(dir, options = {}) {
	const files = gwFilesIn(dir, { includeTests: true });
	if (files.length === 0) throw new Error(`No .go files found in ${dir}`);
	return compileFiles(files, { ...options, fromDir: dir, isTest: true });
}

// Compiles a `both` package's tests through the wasm backend (the JS run uses
// compilePackageTests).  Returns null for packages that are not `both`.
export function compilePackageTestsWasm(dir, options = {}) {
	const res = compilePackageTests(dir, { ...options, wasmTests: true });
	return res.target === "both" ? res : null;
}

// ── External test packages (x_test) ──────────────────────────────────────
//
// Go's rule for a directory's package names, as go/build applies it: every
// file carries the directory's package name, except `*_test.go` files, which
// may also carry `<pkg>_test` — the external test package. The package's name
// is the first file's (stripped of a leading `_test.go` external marker); a
// later file with any other name is Go's `found packages A (a.go) and B (b.go)
// in <dir>`, reported at the first file of the second package.

// The name a file's package contributes to the directory: the declared name
// with `_test` stripped when a `*_test.go` file declares the package under
// test's external test package, null for every other file.
function xTestName(file, declared, pkgName) {
	if (!file.endsWith("_test.go")) return null;
	if (!declared.endsWith("_test")) return null;
	if (pkgName === declared) return null;
	return declared.slice(0, -"_test".length);
}

function splitPackagePrograms(programs, fromDir) {
	let pkgName = null;
	let firstFile = null;
	const external = [];
	for (const p of programs) {
		const file = basename(p._filename);
		const xtest = xTestName(file, p.pkg.name, pkgName);
		const name = xtest ?? p.pkg.name;
		if (pkgName === null) {
			pkgName = name;
			firstFile = file;
		} else if (name !== pkgName) {
			throw mixedPackagesError(pkgName, firstFile, name, file, p, fromDir);
		}
		if (xtest !== null) external.push(p);
	}
	return { pkgName, external };
}

// Go's loader message for a directory declaring two packages, positioned at
// the first file of the second one.
function mixedPackagesError(pkgName, firstFile, name, file, program, fromDir) {
	return new CompileError([
		new TypeCheckError(
			`found packages ${pkgName} (${firstFile}) and ${name} (${file}) in ${fromDir}`,
			packageClausePosition(program),
			program._filename,
			program._source,
		),
	]);
}

// The position of a program's package clause, for diagnostics: the first line
// that starts with `package`, past directive comments.
function packageClausePosition(program) {
	const lines = (program._source ?? "").split("\n");
	for (let i = 0; i < lines.length; i++) {
		const t = lines[i].trim();
		if (t.startsWith("//")) continue;
		if (t.startsWith("package")) return { line: i + 1, col: 1 };
	}
	return { line: 1, col: 1 };
}

// Validates `//gofront:target` directives across all files of a package and
// resolves the effective package target.
function resolveDeclaredTarget(programs, pkgName, fromDir, options) {
	const declaredTargets = new Map();
	for (const p of programs) {
		const declared = p._declaredTarget;
		if (declared) {
			if (!declaredTargets.has(declared)) declaredTargets.set(declared, []);
			declaredTargets.get(declared).push(p._filename);
		}
	}
	if (declaredTargets.size > 1) {
		const list = [...declaredTargets.entries()]
			.map(([t, fList]) => `${t} (${fList.join(", ")})`)
			.join(" vs ");
		throw new CompileError([
			new Error(
				`Conflicting //gofront:target directives in package '${pkgName}': ${list}`,
			),
		]);
	}
	return resolvePackageTarget(
		declaredTargets.size === 1
			? declaredTargets.keys().next().value
			: (options.target ?? "js"),
		fromDir,
		options,
	);
}

// Compiles a directory containing both `<pkg>` and `<pkg>_test` files as two
// separate packages: `<pkg>` (with its internal tests) compiles first and is
// exposed in `depCache` under its directory path so `<pkg>_test` imports only
// its exported API (and may declare private helpers colliding with unexported
// names in `<pkg>`). When running tests, a synthetic driver imports both.
function compileMixedXTest(
	files,
	programs,
	pkgName,
	external,
	options,
	fromDir,
	outputDir,
) {
	const pkgTarget = resolveDeclaredTarget(programs, pkgName, fromDir, options);
	const extSet = new Set(external);
	const internalFiles = files.filter((_, i) => !extSet.has(programs[i]));
	const externalFiles = files.filter((_, i) => extSet.has(programs[i]));
	const dirKey = resolve(fromDir);
	const xtestKey = `${dirKey}\0x_test`;
	const driverKey = `${dirKey}\0testmain`;
	const depCache = options.depCache ?? new Map();
	const sharedOpts = {
		...options,
		fromDir,
		outputDir,
		target: pkgTarget,
		depCache,
		rootKey: options.testDriver ? driverKey : xtestKey,
		testDriver: null,
	};
	const internalDep = compileFiles(internalFiles, {
		...sharedOpts,
		pkgKey: dirKey,
		isDependency: true,
	});
	depCache.set(dirKey, internalDep);
	if (!options.testDriver) {
		const extRes = compileFiles(externalFiles, {
			...sharedOpts,
			pkgKey: xtestKey,
			isDependency: options.isDependency ?? false,
			ensureDeps: [{ key: dirKey, dep: internalDep }],
		});
		return { ...extRes, pkgName };
	}
	const externalDep = compileFiles(externalFiles, {
		...sharedOpts,
		pkgKey: xtestKey,
		isDependency: true,
		ensureDeps: [{ key: dirKey, dep: internalDep }],
	});
	const internal = programs.filter((p) => !extSet.has(p));
	const driverSource = options.testDriver(programs, pkgTarget, {
		pkgName,
		internal,
		external,
	});
	if (!driverSource) {
		return {
			...externalDep,
			pkgName,
			target: pkgTarget,
			...(options.keepSideTables
				? {
						sideTables: dedupeSideTables(
							internalDep.sideTables,
							externalDep.sideTables,
						),
					}
				: {}),
		};
	}
	const driverAst = parseMemoryDriver(driverSource, pkgTarget, fromDir);
	const syntheticDeps = new Map([
		["./__gofront_xtest_int__", { dep: internalDep, key: dirKey }],
		["./__gofront_xtest_ext__", { dep: externalDep, key: xtestKey }],
	]);
	const driverRes = compileFiles([], {
		...sharedOpts,
		memoryPrograms: [driverAst],
		pkgKey: driverKey,
		isDependency: false,
		syntheticDeps,
		ensureDeps: [
			{ key: dirKey, dep: internalDep },
			{ key: xtestKey, dep: externalDep },
		],
	});
	return {
		...driverRes,
		pkgName,
		target: pkgTarget,
		...(options.keepSideTables
			? {
					sideTables: dedupeSideTables(
						internalDep.sideTables,
						externalDep.sideTables,
						driverRes.sideTables,
					),
				}
			: {}),
	};
}

export function compileFiles(files, options = {}) {
	const fromDir = options.fromDir ?? dirname(resolve(files[0]));
	const pkgKey = options.pkgKey ?? resolve(fromDir);
	const memoryPrograms = options.memoryPrograms;
	const syntheticDeps = options.syntheticDeps;
	const ensureDeps = options.ensureDeps;
	// The process-lifetime cache unless the caller brings its own (`null`: none).
	const cache =
		options.packageCache === undefined
			? defaultPackageCache
			: options.packageCache;
	options = {
		...options,
		pkgKey: undefined,
		memoryPrograms: undefined,
		syntheticDeps: undefined,
		ensureDeps: undefined,
		packageCache: cache,
		wasmUnits: options.wasmUnits ?? [],
		stdlibCache:
			options.stdlibCache ?? cache?.stdlibFor(options.stdlibRoot) ?? new Map(),
		stdlibChecked: options.stdlibChecked ?? new Set(),
		cacheStats: options.cacheStats ?? cache?.stats,
		userUnits: options.userUnits ?? [],
		rootKey: options.rootKey ?? pkgKey,
		rootDir: options.rootDir ?? fromDir,
		bundledDirs: options.bundledDirs ?? new Set(),
		typeOwners: options.typeOwners ?? new Map(),
		pkgSuffixes: options.pkgSuffixes ?? new Map(),
		jsonBuild: options.jsonBuild ?? { js: false, wasm: false },
	};
	const outputDir =
		options.outputDir ??
		(options.outputFile ? dirname(resolve(options.outputFile)) : fromDir);

	// ── 1. Parse ─────────────────────────────────────────────────
	const parseErrors = [];
	const programs = memoryPrograms ? [...memoryPrograms] : [];
	for (const f of files) {
		try {
			programs.push(parseGoFrontFile(f));
		} catch (e) {
			parseErrors.push(e);
		}
	}
	if (parseErrors.length > 0) {
		throw new CompileError(parseErrors);
	}

	// Go's package-name rule: the package plus its external test package.
	const { pkgName: splitName, external } = splitPackagePrograms(
		programs,
		fromDir,
	);
	// A directory of only `<pkg>_test` files stays a single package, as before;
	// the external-test split compiles `<pkg>` and `<pkg>_test` separately.
	const mixed = external.length > 0 && external.length < programs.length;
	if (mixed) {
		return compileMixedXTest(
			files,
			programs,
			splitName,
			external,
			options,
			fromDir,
			outputDir,
		);
	}
	const pkgName = programs[0].pkg.name;

	// The first compile of a build (the root) walks the local imports once;
	// every dependency it compiles inherits the graph.  `packageCompiles`, when
	// given, counts the compiles per package directory.
	options.packageGraph ??= buildPackageGraph(
		pkgKey,
		programs,
		options,
		resolve(fromDir),
	);
	// With a package cache the count waits for the verdict: only a compile
	// that was not served from the cache counts.
	const countCompile = () => {
		if (!options.packageCompiles) return;
		options.packageCompiles.set(
			pkgKey,
			(options.packageCompiles.get(pkgKey) ?? 0) + 1,
		);
	};
	if (!cache) countCompile();

	const pkgTarget = resolveDeclaredTarget(programs, pkgName, fromDir, options);
	for (const p of programs) p.target = pkgTarget;

	// Local packages share one flat JS module: a type name another package
	// already declared, or a JS built-in (`Map`), is renamed here
	// (`Pt` -> `Pt$$b`), and so is a function, var or const another package
	// declared (`Make` -> `Make$$b`).
	const suffix = pkgSuffix(options.pkgSuffixes, pkgKey, pkgName);
	const renamedTypes = mangleLocalTypes(
		programs,
		pkgKey,
		suffix,
		options.typeOwners,
		pkgTarget,
	);
	const renamedValues = mangleCollidingValues(
		programs,
		pkgKey,
		suffix,
		options.typeOwners,
	);
	// The test runner's driver is a source that exists only in memory: it is
	// parsed and checked with the package but never written next to it.
	const driver = testDriverProgram(options, programs, pkgTarget, fromDir);
	if (driver) programs.push(driver);

	const embedErrors = resolveEmbedFiles(programs);
	if (embedErrors.length > 0) throw new CompileError(embedErrors);
	const inputs = watchedInputs(programs, fromDir);

	// ── 2. Resolve imports ────────────────────────────────────────
	const checker = new TypeChecker();
	checker.target = pkgTarget;
	checker.pkgName = pkgName;
	const jsImports = new Map(); // npm imports → exported names (for ESM emit)
	const bundledPackages = new Set(); // package names whose code is inlined
	const preambles = []; // JS code / chunks from compiled sub-packages
	const importTokens = []; // the packages this one was compiled against

	const dummyFromFile = join(fromDir, "_dummy.go");
	// Precompiled dependencies (e.g. from compileMixedXTest) already claimed
	// their transitive stdlib packages in `bundledDirs`, so emit them before
	// `resolveImports` bundles any further stdlib packages that depend on them.
	if (ensureDeps) {
		for (const entry of ensureDeps) {
			if (!options.bundledDirs.has(entry.key)) {
				options.bundledDirs.add(entry.key);
				preambles.push(entry.dep);
			}
		}
	}
	resolveImports(
		programs,
		dummyFromFile,
		checker,
		jsImports,
		bundledPackages,
		preambles,
		options.bundledDirs ?? new Set(),
		{
			...options,
			pkgKey,
			syntheticDeps,
			depCache: options.depCache ?? new Map(),
			outputDir,
			importTokens,
		},
	);
	// The names the renaming left (a dot import renames the local types that
	// shadow it): a stored unit is only valid where they come out the same,
	// which is how it notices a different set of packages that declare the
	// same types or values.  The package's suffix names its `init`.
	const typeNames = cache
		? [
				declaredTypeNames(programs.filter((p) => p !== driver)).join(","),
				topLevelValueNames(programs.filter((p) => p !== driver)).join(","),
				suffix,
			].join("|")
		: "";

	// ── 3. Type-check and generate, or reuse the stored unit ──────
	const unitKey = cache
		? `${pkgKey}\0${optionsSignature(options, pkgTarget)}`
		: null;
	const stored = cache
		? storedUnit(cache, unitKey, checker, {
				sources: ownSignature(files, programs, fromDir),
				typeNames,
				imports: importTokens.join("|"),
				json: `${options.jsonBuild.js}${options.jsonBuild.wasm}`,
			})
		: null;
	const own = stored
		? reuseUnit(stored, {
				preambles,
				bundledPackages,
				options,
				pkgName,
				pkgTarget,
			})
		: null;
	if (cache) cache.count(pkgKey, own !== null);
	const unit =
		own ??
		compileOwnUnit({
			programs,
			checker,
			jsImports,
			bundledPackages,
			preambles,
			options,
			driver,
			pkgName,
			pkgTarget,
			fromDir,
			pkgKey,
			renamedTypes,
			renamedValues,
			suffix,
			countCompile: cache ? countCompile : () => {},
		});
	if (cache && !own) {
		unit.keys = {
			sources: ownSignature(files, programs, fromDir),
			typeNames,
			imports: importTokens.join("|"),
			json: unit.jsonBefore,
		};
		cache.setUnit(unitKey, unit);
	}

	// ── 4. Assemble the build's output ────────────────────────────
	const merged = asInternalError(() => {
		const chunks = mergeCompilationChunks([...preambles, unit.chunk]);
		finishStdlibJs(chunks, options, unit);
		return chunks;
	});
	const { wasm, wat, wasmOptInfo, wasmSourceMap, stringTable } = finishWasm(
		options,
		merged,
		pkgTarget,
		outputDir,
	);

	if (options.sourceMap && !options.isDependency) {
		attachSourceMap(merged, outputDir);
	}

	const sideTables = options.keepSideTables
		? collectSideTables(preambles, unit, pkgKey, pkgName)
		: undefined;

	return {
		pkgName,
		target: pkgTarget,
		warnings: [...unit.warnings, ...(merged.rootWarnings ?? [])],
		elemAddrTaken: unit.elemAddrTaken,
		// The package's side tables: an importer merges them into its own `Info`
		// so the bundled dependency bodies answer type reads (see
		// `bindLocalPackages`).
		info: unit.info,
		js: merged.js,
		css: merged.css ?? "",
		wasm,
		wat,
		wasmOptInfo,
		wasmSourceMap,
		stringTable,
		programs: unit.programs,
		exportedSymbols: unit.exportedSymbols,
		exportedTypes: unit.exportedTypes,
		reachedTypes: unit.reachedTypes,
		foreignTypes: unit.foreignTypes,
		exportedBoxed: unit.exportedBoxed,
		exportedConsts: unit.exportedConsts,
		exportedKinds: unit.exportedKinds,
		renamedTypes: unit.link.renamedTypes,
		renamedValues: unit.link.renamedValues,
		sourceFiles: merged.sourceFiles,
		sourcesContent: merged.sourcesContent,
		mappings: merged.mappings,
		// The non-Go files the build read, dependencies included.
		watchedFiles: [
			...new Set([
				...preambles.flatMap((p) => p.watchedFiles ?? []),
				...inputs,
				...unit.declarations.map(([file]) => file),
			]),
		].sort(),
		// Only an importer reads it, so a package nobody imports never pays
		// for the digest.
		get summary() {
			return cache ? unitSummary(unit) : undefined;
		},
		...(sideTables ? { sideTables } : {}),
	};
}

// Merges side-table arrays in order, deduplicating by `pkgKey`.
function dedupeSideTables(...lists) {
	const seen = new Set();
	const out = [];
	for (const list of lists) {
		for (const entry of list ?? []) {
			if (!entry || seen.has(entry.pkgKey)) continue;
			seen.add(entry.pkgKey);
			out.push(entry);
		}
	}
	return out;
}

// The side tables of a build in deterministic order: every dependency's
// entries first (dependencies before their importers, deduplicated by package
// key), then the package itself.  Preambles without entries (stdlib markers,
// bundled chunks) are skipped; only `keepSideTables` compiles carry them.
function collectSideTables(preambles, unit, pkgKey, pkgName) {
	return dedupeSideTables(...preambles.map((p) => p.sideTables), [
		{
			pkgKey,
			pkgName,
			parsedPrograms: unit.parsedPrograms ?? unit.rootPrograms,
			loweredPrograms: unit.rootPrograms,
			info: unit.info,
			parsedInfo: unit.parsedInfo ?? unit.info,
			lowerResult: unit.lowerResult,
		},
	]);
}

// The `.d.ts` files the package's `js:` imports name.
function dtsInputs(programs, fromDir) {
	const dts = [];
	for (const [, { path, alias }] of importSpecs(programs))
		if (path.startsWith("js:") && alias !== "_")
			dts.push(join(fromDir, path.slice(3)));
	return dts;
}

// The files besides the Go sources a build of the package read: its `.d.ts`
// files and the files its `//go:embed` directives matched.  `gofront dev`
// rebuilds when one of them changes.
function watchedInputs(programs, fromDir) {
	const files = dtsInputs(programs, fromDir);
	for (const p of programs)
		for (const d of p.decls ?? []) {
			if (d.kind !== "VarDecl") continue;
			for (const spec of d.decls ?? [])
				for (const directive of spec._embeds ?? [])
					for (const f of directive._embedFiles ?? [])
						files.push(resolve(dirname(p._path), f.path));
		}
	return files;
}

// What a stored unit must still match for a build to reuse it: the files the
// package is made of (`.d.ts` imports, embedded files and the in-memory test
// driver included) and their state.
function ownSignature(files, programs, fromDir) {
	const paths = new Set(files.map((f) => resolve(f)));
	const memory = [];
	for (const p of programs) if (!paths.has(p._path)) memory.push(p._source);
	const dts = dtsInputs(programs, fromDir);
	return [
		filesSignature([...paths]),
		filesSignature(dts),
		embedSignature(programs),
		memory.join("\0"),
	].join("\n");
}

// The stored unit of the package when it is valid for this build, else null.
// `now` holds what the build has in common with the build that made it; the
// packages it imports and the state of the build when it was checked (`json`)
// are part of that.
function storedUnit(cache, unitKey, checker, now) {
	const unit = cache.getUnit(unitKey);
	if (!unit || checker.errors.length > 0) return null;
	for (const k of Object.keys(now)) if (unit.keys[k] !== now[k]) return null;
	// A browser global the package reads loads its declaration file while the
	// package is checked, so the files are known only once it has been.
	if (!declarationsCurrent(unit.declarations)) return null;
	return unit;
}

// Makes the stored unit's effects on the build happen again: its messages,
// the JSON use it noted, the stdlib packages its generated Go imports and its
// link unit. Returns the unit, or null when a stdlib package it was checked
// against was rebuilt since.
function reuseUnit(unit, ctx) {
	const { preambles, bundledPackages, options } = ctx;
	if (unit.codecs.length > 0) {
		const imports = [];
		const scratch = new TypeChecker();
		scratch.target = ctx.pkgTarget;
		scratch.pkgName = ctx.pkgName;
		importStdlibPackages(
			unit.codecs,
			scratch,
			preambles,
			options.bundledDirs ?? new Set(),
			{ ...options, importTokens: imports },
			STDLIB_DEPS,
		);
		if (imports.join("|") !== unit.generatedImports) return null;
	}
	noteGeneratedQualifiers(unit.codecs, bundledPackages);
	for (const w of unit.warnings) log.warn(w);
	for (const t of unit.jsonSet) options.jsonBuild[t] = true;
	const emitTarget = asInternalError(() =>
		registerPackageUnit(options, { ...unit.link, bundledPackages }),
	);
	return { ...unit, emitTarget };
}

// The generated Go reaches local packages through synthetic qualifiers, which
// the flat output dequalifies like any import of them.
function noteGeneratedQualifiers(codecs, bundledPackages) {
	for (const p of codecs)
		for (const q of p._localQualifiers ?? []) bundledPackages.add(q);
}

// Type-checks and generates the package's own code: the part of a compile
// that depends on nothing but its sources, its options, the packages it
// imports and the build state `keys` records.
function compileOwnUnit(ctx) {
	const {
		programs,
		checker,
		jsImports,
		bundledPackages,
		preambles,
		options,
		driver,
		pkgName,
		pkgTarget,
		fromDir,
		pkgKey,
		renamedTypes,
		renamedValues,
		suffix,
	} = ctx;
	ctx.countCompile();
	// Importers name a renamed type or value by its declared name.
	const renamed = new Map([...renamedTypes, ...renamedValues]);
	// Opt-in guard: freeze before the checker so any AST annotation it writes
	// throws (the checker still annotates until the side-table migration).
	freezeAstIfEnabled(programs);
	const errors = checker.checkAll(programs);
	const jsonBefore = `${options.jsonBuild.js}${options.jsonBuild.wasm}`;
	const jsonFlags = { ...options.jsonBuild };
	const generatedImports = [];
	const codecs = checkGeneratedGo(
		programs,
		checker,
		preambles,
		{ ...options, importTokens: generatedImports },
		STDLIB_DEPS,
	);
	noteGeneratedQualifiers(codecs, bundledPackages);
	checker.reportUnusedImports();
	if (errors.length > 0) {
		throw new CompileError(errors);
	}
	for (const w of checker.warnings) log.warn(w);

	// ── Code generation ───────────────────────────────────────────
	const parsedPrograms = [...programs, ...codecs];
	// `keepSideTables` hands the side tables out: lowering runs on a structural
	// copy so the checked originals stay pristine (never clone *after* checking —
	// cloned nodes would miss the checker's `._type` annotations).  Normal builds
	// pay no cloning cost.
	const keepSideTables = Boolean(options.keepSideTables);
	// `seen` records every original → clone pair so the lowered tables can
	// answer the clones: `parsedInfo` keeps answering the checked originals,
	// while `loweredInfo` (a remapped clone of the checker's `info`) answers
	// `rootPrograms`.  The cached `checker.info` is never mutated.
	const cloneSeen = new Map();
	const rootPrograms = keepSideTables
		? cloneAst(parsedPrograms, {}, cloneSeen)
		: parsedPrograms;
	// The complex-constant annotations hold AST values the program walk does
	// not reach (the synthetic `x += 1` of a complex `x++`): clone them into
	// `cloneSeen` so the remapped table answers the copies.
	if (keepSideTables) checker.info.cloneAstValues(cloneAst, cloneSeen);
	const loweredInfo = keepSideTables
		? checker.info.cloneWithRemap(cloneSeen)
		: checker.info;
	// The in-place lowering passes run here, once, before the unit is stored
	// (and possibly frozen); code generation only reads the result.
	const isStrict = Boolean(options.strict || pkgTarget === "both");
	prepareLoweredPrograms(rootPrograms, {
		strict: isStrict,
		checker,
		info: loweredInfo,
	});
	// Freeze again after lowering so code generation cannot write to the AST.
	freezeAstIfEnabled(rootPrograms);
	// Side-table shells (v3.0.0 scaffolding): empty today, filled by the
	// checker and lowering migrations (01-prep/02 and 01-prep/03).  One
	// LowerResult per package, shared by its link record and unit.
	const lowerResult = new LowerResult();
	const link = {
		key: pkgKey ?? resolve(fromDir),
		pkgName,
		pkgTarget,
		programs: rootPrograms,
		types: checker.types,
		info: loweredInfo,
		lowerResult,
		renamedTypes,
		renamedValues,
	};
	const emitTarget = asInternalError(() =>
		registerPackageUnit(options, { ...link, bundledPackages }),
	);

	// The JS is generated at the root compile, once the build knows what its
	// packages reach (see link/user-js.js); the chunk is a marker until then.
	// The variables the package declares boxed, whatever of it a build reaches:
	// what its importers read through `.value`.
	const boxedGlobals = boxedGlobalNames(
		programs.filter((p) => p !== driver).flatMap((p) => p.decls),
		undefined,
		checker.info,
	);
	const emitter =
		emitTarget === "wasm"
			? null
			: userEmitter(
					checker,
					jsImports,
					bundledPackages,
					{
						target: pkgTarget,
						strict: isStrict,
						natives: options.natives,
						isTest: options.isTest ?? false,
						// A dependency's `init` shares the bundle with the others'.
						initSuffix: options.isDependency ? suffix : null,
						boxedGlobals,
					},
					rootPrograms,
				);

	const unit = {
		emitTarget,
		emitter,
		info: loweredInfo,
		lowerResult,
		...(keepSideTables ? { parsedPrograms, parsedInfo: checker.info } : {}),
		chunk: {
			js: emitTarget === "wasm" ? wasmMarker(pkgName) : userMarker(link.key),
			sourceFiles: programs.map((p) => p._path),
			sourcesContent: programs.map((p) => p._source),
			mappings: [],
		},
		warnings: [...checker.warnings],
		elemAddrTaken:
			checker.depElemAddrTaken === true ||
			programs.some((p) => takesElementAddress(p.decls, checker.info)),
		// The element types whose elements this package points into (the
		// linker joins every package's: `elementAddressTypes`).
		elemAddrTypes: [
			...elementAddressTypes(
				programs.map((p) => p.decls),
				undefined,
				checker.info,
			),
		].sort(),
		fmtKinds: [
			...new Set([
				...codecs.flatMap((c) => c._fmtKinds ?? []),
				...(driver || (options.isTest && !options.isDependency)
					? ["KFloat", "KComplex"]
					: []),
			]),
		],
		rootPrograms,
		link,
		codecs,
		generatedImports: generatedImports.join("|"),
		jsonSet: ["js", "wasm"].filter(
			(t) => options.jsonBuild[t] && !jsonFlags[t],
		),
		jsonBefore,
		// Every declaration file the check read, as `[file, stamp]` pairs.
		declarations: [...(checker.declarationStamps ?? [])],
		programs: driver ? programs.filter((p) => p !== driver) : programs,
		exportedSymbols: withOriginalNames(checker.getExportedSymbols(), renamed),
		exportedTypes: withOriginalNames(checker.getExportedTypes(), renamedTypes),
		reachedTypes: checker.getReachedTypes(),
		foreignTypes: checker.getForeignTypes(),
		exportedBoxed: new Set(
			withOriginalNames(
				new Map([...boxedGlobals].map((n) => [n, n])),
				renamed,
			).keys(),
		),
		exportedConsts: withOriginalNames(checker.getExportedConsts(), renamed),
		exportedKinds: withOriginalNames(checker.getExportedKinds(), renamed),
	};
	return unit;
}

// Parses an in-memory test driver source as a `_test.go` file.
function parseMemoryDriver(source, pkgTarget, fromDir) {
	const filename = "gofront_testmain_test.go";
	const ast = new Parser(
		new Lexer(source, filename).tokenize(),
		filename,
		source,
	).parse();
	ast._source = source;
	ast._path = join(fromDir, filename);
	ast._declaredTarget = ast.target;
	ast.target = pkgTarget;
	return ast;
}

// Parses the in-memory driver source `options.testDriver(programs, target)`
// returns (null: no driver) as a `_test.go` file of the package.
function testDriverProgram(options, programs, pkgTarget, fromDir) {
	if (!options.testDriver || options.isDependency) return null;
	const source = options.testDriver(programs, pkgTarget);
	if (!source) return null;
	return parseMemoryDriver(source, pkgTarget, fromDir);
}

// The names the programs' imports can bind: the alias, or the last path
// element (the one before a `/v2` suffix).
function importedNames(programs) {
	const names = new Set();
	for (const [, imp] of importSpecs(programs)) {
		if (imp.alias && imp.alias !== ".") names.add(imp.alias);
		const parts = String(imp.path).split("/");
		names.add(parts.at(-1));
		if (/^v\d+$/.test(parts.at(-1)) && parts.length > 1)
			names.add(parts.at(-2));
	}
	return names;
}

// Predeclared names besides the basic types that a declared type may shadow.
const PREDECLARED_NAMES = ["error", "comparable", "true", "false", "nil"];

// Renames the programs' local types in place. They are this build's copies of
// the cached ASTs, so a later build starts from the unrenamed baseline.
function mangleLocalTypes(programs, pkgKey, suffix, owners, pkgTarget) {
	const predeclared = new Set([
		...Object.keys(BASIC_TYPES),
		...PREDECLARED_NAMES,
	]);
	const renamed = mangleCollidingTypes(
		programs,
		pkgKey,
		suffix,
		owners,
		predeclared,
		{ target: pkgTarget, builtins: JS_BUILTIN_CLASSES },
	);
	// A local type named after a JS built-in would shadow it in the bundle.
	// A local type named after a universe type (`WebGL2RenderingContext`) must not reuse it.
	const foreign = new Set([...JS_BUILTIN_CLASSES, ...universeTypeNames()]);
	// A local type that shadows a predeclared type (`type int32 = string`)
	// gets its own name, so `int32` keeps meaning the predeclared type
	// everywhere else.
	for (const name of predeclared) foreign.add(name);
	for (const [name, owner] of owners ?? [])
		if (owner !== pkgKey) foreign.add(name);
	// A local type spelled like an import would hide the package in the other
	// functions of the file.
	for (const name of importedNames(programs)) foreign.add(name);
	// A local type spelled like a package-level var, const or func would take
	// over that value inside its function.
	for (const p of programs)
		for (const d of p.decls ?? []) {
			if (d.kind === "FuncDecl") foreign.add(d.name);
			else if (d.kind === "VarDecl" || d.kind === "ConstDecl")
				for (const spec of d.decls ?? [])
					for (const n of spec.names ?? []) foreign.add(n);
		}
	renameLocalTypes(programs, foreign);
	registerLocalTypeOwners(programs, pkgKey, owners);
	return renamed;
}

export function compileWasm(source, options = {}) {
	// `ast`: the caller's own parse of `source`, so it is not parsed twice.
	const { ast: given, ...rest } = options;
	const filename = rest.filename ?? "main.go";
	const ast =
		given ??
		new Parser(
			new Lexer(source, filename).tokenize(),
			filename,
			source,
		).parse();

	const checker = new TypeChecker();
	checker.target = "wasm";
	checker.pkgName = ast.pkg?.name ?? "main";

	// Opt-in guard, as in compileOwnUnit: freeze before the checker so any AST
	// annotation it writes throws.
	freezeAstIfEnabled(ast);
	const errors = checker.check(ast);
	if (errors.length > 0) {
		return { wasm: null, errors };
	}

	// `keepSideTables` hands out the checked original as `parsedPrograms`:
	// emission lowers in place, so pass a structural copy into
	// `compileWasmModule`.  Normal builds pay no cloning cost.  `seen` records
	// every original → clone pair so `loweredInfo` answers the clones while
	// `parsedInfo` keeps answering the checked original; the checker's own
	// `info` is never mutated.
	const keepSideTables = Boolean(options.keepSideTables);
	const cloneSeen = new Map();
	const lowerAst = keepSideTables ? cloneAst(ast, {}, cloneSeen) : ast;
	// The complex-constant annotations hold AST values the program walk does
	// not reach (the synthetic `x += 1` of a complex `x++`): clone them into
	// `cloneSeen` so the remapped table answers the copies.
	if (keepSideTables) checker.info.cloneAstValues(cloneAst, cloneSeen);
	const loweredInfo = keepSideTables
		? checker.info.cloneWithRemap(cloneSeen)
		: checker.info;

	// Freeze before emission so the WASM backend cannot write to the AST.
	freezeAstIfEnabled(lowerAst);
	const res = asInternalError(() =>
		loadWasmBackend().compileWasmModule([lowerAst], checker, {
			...rest,
			exportAll: rest.exportAll ?? true,
			info: loweredInfo,
		}),
	);

	if (checker.errors?.length > 0) {
		return { wasm: null, errors: checker.errors };
	}

	if (res?.wasm) validateWasm(res.wasm);
	const out = { ...res, errors: [] };
	if (options.keepSideTables && res.wasm) {
		// The module's own lowering record and programs: compileWasmModule does
		// not call `lower()` through the link path, so it hands them back here.
		out.sideTables = [
			{
				pkgKey: null,
				pkgName: checker.pkgName,
				parsedPrograms: [ast],
				loweredPrograms: res.loweredPrograms ?? [],
				info: res.info,
				parsedInfo: checker.info,
				lowerResult: res.lowerResult,
			},
		];
	}
	return out;
}
