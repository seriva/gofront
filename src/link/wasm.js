// Linking of `wasm`/`both` package units into one `app.wasm`: unit
// registration, collision checks, link-copy AST rewrites and the facade splice.

import { createRequire } from "node:module";
import { checkedDecl, reachableStdlibDecls } from "../lower/reachability.js";
import { cloneAst, mapChildren } from "../lower/walk.js";
import { TypeCheckError, TypeChecker } from "../typechecker/index.js";
import { Info } from "../typechecker/info.js";
import { UnsupportedError } from "../typechecker/types.js";

// The WASM backend is loaded on first use, not at startup: `compileFiles` is
// synchronous, so the backend comes in through `require(esm)` (Node 20.19 /
// 22.13+, where it is unflagged and warning-free), and JS-only builds never
// pay for it.  Memoised: every wasm compile in the process reuses one load.
const __req = createRequire(import.meta.url);
let wasmBackend = null;

export function loadWasmBackend() {
	wasmBackend ??= __req("../backend/wasm/index.js");
	return wasmBackend;
}

// ── WASM linking ──────────────────────────────────────────────
//
// Every `wasm`/`both` package reached during a build registers a unit in the
// shared `options.wasmUnits` array.  The root compile links all units into a
// single `app.wasm` and splices the generated JS facade into the bundle where
// the first wasm package's JS would have been.

const WASM_MARKER_RE = /^\/\*__GOFRONT_WASM_UNIT:[^*]*\*\/$/m;

export function wasmMarker(pkgName) {
	return `/*__GOFRONT_WASM_UNIT:${pkgName}*/`;
}

export function registerWasmUnit(options, unit) {
	const units = options.wasmUnits;
	if (!units) return;
	if (units.some((u) => u.key === unit.key)) return;
	units.push(unit);
}

// Registers a `wasm`/`both` package as a link unit and returns the target the
// package's own code is emitted for.  `options.wasmTests` runs a `both`
// package's tests through the wasm backend (the package is then treated as
// `wasm` for linking so its test functions are exposed by the facade).
export function registerPackageUnit(options, unit) {
	const { pkgTarget, programs } = unit;
	if (pkgTarget !== "wasm" && pkgTarget !== "both") return pkgTarget;
	const emitTarget =
		options.wasmTests && options.isTest && pkgTarget === "both"
			? "wasm"
			: pkgTarget;
	registerWasmUnit(options, {
		...unit,
		target: emitTarget,
		programs:
			emitTarget === pkgTarget
				? programs
				: programs.map((p) => ({ ...p, target: emitTarget })),
	});
	return emitTarget;
}

const FMT_KIND_HOOKS = {
	KFloat: "RegisterFloat$$fmt",
	KComplex: "RegisterComplex$$fmt",
};

// A synthetic program whose blank var initialisers install fmt's float and/or
// complex formatters in WASM's fmtrt table when a JS unit in a hybrid build
// can pass those kinds across the boundary into WASM `fmt`.  The synthetic
// nodes' types are registered into `info` alongside their temporary `_type`
// dual-writes (01-prep/02 Task 9; the dual-writes drop in 01-prep/03 Task 9).
function makeFmtHookProgram(hooks, info = null) {
	return {
		kind: "Program",
		pkg: { name: "fmt" },
		target: "both",
		imports: [],
		decls: hooks.map((name) => {
			const funcType = {
				kind: "func",
				params: [],
				returns: [{ kind: "basic", name: "bool" }],
			};
			const ident = { kind: "Ident", name, _type: funcType };
			info?.setType(ident, funcType);
			const callType = { kind: "basic", name: "bool" };
			const call = { kind: "CallExpr", func: ident, args: [], _type: callType };
			info?.setType(call, callType);
			return {
				kind: "VarDecl",
				_generated: true,
				decls: [
					{
						kind: "VarSpec",
						names: ["_"],
						type: null,
						value: [call],
					},
				],
			};
		}),
		_generated: true,
		_unitKey: "__gofront_fmt_hooks__",
	};
}

// When a JS unit in a hybrid build can pass floats or complex numbers across
// the boundary into WASM `fmt`, returns a synthetic hook program that installs
// those formatters in WASM's fmtrt table, or null when WASM does not use fmt.
function buildWasmFmtHooks(stdUnits, reached, extraFmtKinds, info = null) {
	if (!extraFmtKinds?.size) return null;
	const fmtrtUnit = stdUnits.find((u) => u.key === "stdlib:internal/fmtrt");
	const fmtUnit = stdUnits.find((u) => u.key === "stdlib:fmt");
	const fmtrtReached =
		fmtrtUnit?.programs.some((p) => p.decls.some((d) => reached.has(d))) ??
		false;
	if (!fmtrtReached || !fmtUnit) return null;
	const hooks = [...extraFmtKinds]
		.map((k) => FMT_KIND_HOOKS[k])
		.filter(Boolean);
	return hooks.length > 0
		? { fmtUnit, hookProg: makeFmtHookProgram(hooks, info) }
		: null;
}

function linkWasmUnits(
	units,
	{
		emitWat = false,
		rootTarget = "js",
		sourceMappingURL = null,
		natives = true,
		extraFmtKinds = null,
	} = {},
) {
	if (!units.some((u) => u.target === "wasm")) return null;
	checkLinkCollisions(units);

	// The linked module's side-table home: every unit's `Info` merges into it
	// through the per-unit clone remapping below, so it answers the link copies
	// while no unit's own table is mutated.
	const mergedInfo = new Info();
	const types = new Map();
	const bundledPackages = new Set();
	const programs = [];
	const stdlibPrograms = [];
	const userPrograms = units
		.filter((u) => !u.key.startsWith("stdlib:"))
		.flatMap((u) => u.programs);
	const stdUnits = units.filter((u) => u.key.startsWith("stdlib:"));
	const stdPrograms = stdUnits.flatMap((u) => u.programs);
	// Pre-copy reach walks the ORIGINAL programs; `preInfoOf` maps each to its
	// unit's `Info` so the reach reads types from the side table (01-prep/02
	// Task 9).  The synthetic fmt hook program's nodes are registered into
	// `mergedInfo` when it is built, so it maps there.
	const preInfoOf = new Map();
	for (const u of units) for (const p of u.programs) preInfoOf.set(p, u.info);
	// Check the stdlib bodies the linked code reaches before the ASTs are
	// copied; a lazily checked body keeps its stored declaration and hands out
	// a checked copy (`checkedDecl`).  The reached set is captured: a stdlib
	// unit is copied as only its reached declarations (see `copyLinkPrograms`).
	let reached = reachableStdlibDecls(userPrograms, stdPrograms, preInfoOf);
	const fmtHooks = buildWasmFmtHooks(
		stdUnits,
		reached,
		extraFmtKinds,
		mergedInfo,
	);
	if (fmtHooks) {
		preInfoOf.set(fmtHooks.hookProg, mergedInfo);
		reached = reachableStdlibDecls(
			[...userPrograms, fmtHooks.hookProg],
			stdPrograms,
			preInfoOf,
		);
	}
	// Type names dropped here are absent from the copy the post-rewrite prune
	// walks, so `pruneStdlibPrograms` must still drop them from the types.
	const preDropped = new Set();
	for (const u of units) {
		for (const b of u.bundledPackages) bundledPackages.add(b);
		const isStdlib = u.key.startsWith("stdlib:");
		// One `seen` per unit records its original → clone pairs; the unit's
		// table merges into `mergedInfo` through it.
		const seen = new Map();
		const copies = copyLinkPrograms(
			u.programs,
			reached,
			isStdlib,
			preDropped,
			seen,
		);
		// The complex-constant annotations hold AST values the program walk
		// does not reach (the synthetic `x += 1` of a complex `x++`): clone
		// them into `seen` so the merge remaps them onto the copies.
		u.info.cloneAstValues(cloneAst, seen);
		mergedInfo.mergeFrom(u.info, seen);
		for (const c of copies) c._unitKey = u.key;
		programs.push(...copies);
		if (isStdlib) stdlibPrograms.push(...copies);
		if (fmtHooks && u === fmtHooks.fmtUnit) programs.push(fmtHooks.hookProg);
	}
	lowerStdlibRefs(programs, mergedInfo);
	dequalifyBundledRefs(programs, bundledPackages, mergedInfo);
	const keepType = pruneStdlibPrograms(
		programs,
		stdlibPrograms,
		preDropped,
		mergedInfo,
	);
	for (const u of units)
		for (const [k, v] of u.types) if (keepType(v)) types.set(k, v);
	const checker = Object.assign(new TypeChecker(), {
		target: "wasm",
		types,
		info: mergedInfo,
		errors: [],
		err(msg, node) {
			const e = new TypeCheckError(
				msg,
				node,
				this._currentFile,
				this._currentSource,
			);
			this.errors.push(e);
			return e;
		},
	});
	return loadWasmBackend().compileWasmModule(programs, checker, {
		boundary: true,
		bundledPackages,
		natives,
		emitWat,
		callMain: rootTarget === "wasm",
		sourceMappingURL,
		// The synthetic merged checker carries its own Info — the linked
		// module's side-table home.  The module's lowering builds its own
		// LowerResult, so no unit shell is threaded here (v3.0.0 scaffolding;
		// nothing reads them yet).
		info: checker.info,
	});
}

// Structural copies of the link's programs: the WASM pipeline rewrites ASTs
// in place (package dequalification, monomorphisation, variadic desugaring),
// so the link works on a copy; side tables (`_type`, …) are shared by
// reference.  A stdlib program copies only the declarations `reached` holds
// (the pre-copy reach, a superset of the post-rewrite reach), which hands out
// the checked copies the reach already produced (`checkedDecl`).  Type names
// filtered out here are recorded in `preDropped` for the post-rewrite prune.
// `seen` records the original → clone pairs so the caller can remap a unit's
// `Info` table onto the copies (`Info.mergeFrom`).
export function copyLinkPrograms(
	programs,
	reached,
	isStdlib,
	preDropped = null,
	seen = null,
) {
	return programs.map((p) => {
		if (!isStdlib) return seen ? cloneAst(p, {}, seen) : cloneAst(p);
		const decls = [];
		for (const d of p.decls) {
			if (!reached.has(d)) {
				if (preDropped && d.kind === "TypeDecl") preDropped.add(d.name);
				continue;
			}
			decls.push(checkedDecl(d));
		}
		return seen
			? cloneAst({ ...p, decls }, {}, seen)
			: cloneAst({ ...p, decls });
	});
}

// Drops unreachable Go-source stdlib declarations from the link copy and
// returns a filter that drops their (mangled) named types.  `preDropped` are
// the type names the pre-copy filter already removed: the copies no longer
// hold them, so the prune must still drop them from the linked types.
//
// A build with no Go-source stdlib copies nothing and drops nothing, so every
// type stays: the linked checker needs the user's own types (a `TypeName` it
// cannot resolve falls back to an integer width).
// `info` is scaffolding for the `_type` read migration (01-prep/02 Task 9):
// the post-copy walk reads types through it (`mergedInfo` answers the link
// copies).
function pruneStdlibPrograms(
	programs,
	stdlibPrograms,
	preDropped,
	info = null,
) {
	if (stdlibPrograms.length === 0) return () => true;
	const std = new Set(stdlibPrograms);
	const reached = reachableStdlibDecls(
		programs.filter((p) => !std.has(p)),
		stdlibPrograms,
		info,
	);
	const types = new Set();
	const dropped = new Set(preDropped);
	for (const p of stdlibPrograms) {
		for (const d of p.decls)
			if (d.kind === "TypeDecl" && !reached.has(d)) dropped.add(d.name);
		p.decls = p.decls.filter((d) => reached.has(d));
		for (const d of p.decls) if (d.kind === "TypeDecl") types.add(d.name);
	}
	// A user type renamed `Name$$pkg` (see `mangleCollidingTypes`) is not a
	// stdlib type and stays.
	return (t) => {
		const name = typeof t?.name === "string" ? t.name : "";
		const base = name.replace(/\[.*$/, "");
		return !name.includes("$$") || types.has(base) || !dropped.has(base);
	};
}

// The linked module is flat, so `util.Two` names the top-level `Two`.  Done on
// the link copy before monomorphisation, whose re-check of all programs has no
// package namespaces.  A local variable that shadows the package is typed and
// is left alone.
function isBundledSelector(node, bundled, info = null) {
	const base = node.expr;
	const t = info?.typeOf(base);
	return (
		base?.kind === "Ident" &&
		bundled.has(base.name) &&
		(t == null || t.kind === "namespace")
	);
}

// A selector the rewrite turns into an identifier is replaced in its parent's
// slot by a new `Ident` that keeps every side key (`_type`, positions, …) of
// the selector, so the selector node itself is never retyped in place.
const CONSUMED_REF_TAGS = new Set([
	"kind",
	"expr",
	"field",
	"_stdName",
	"_genEntry",
	"_jsonStream",
]);

function identFromSelector(sel, name, info = null) {
	const id = { kind: "Ident", name, _pkgMember: true };
	for (const key of Object.keys(sel))
		if (!CONSUMED_REF_TAGS.has(key)) id[key] = sel[key];
	// The side tables keyed by the selector answer the replacement too.
	info?.copyNode(sel, id);
	// `_stdName` is consumed above: the replacement names its member directly,
	// so it must not inherit the selector's stale std name (readers of the side
	// tables would resolve a name the node no longer stands for).
	info?.setStdName(id, null);
	return id;
}

// Returns the node that takes `node`'s place (`node` itself when unchanged).
export function dequalifyBundledRefs(node, bundled, info = null) {
	if (!node || typeof node !== "object") return node;
	if (Array.isArray(node)) {
		for (let i = 0; i < node.length; i++)
			node[i] = dequalifyBundledRefs(node[i], bundled, info);
		return node;
	}
	if (node.kind === "SelectorExpr" && isBundledSelector(node, bundled, info))
		return identFromSelector(node, node.field, info);
	if (node.kind === "TypeName" || node.kind === "GenericTypeName") {
		const dot = node.name?.indexOf(".") ?? -1;
		if (dot > 0 && bundled.has(node.name.slice(0, dot)))
			node.name = node.name.slice(dot + 1);
	}
	mapChildren(node, (child) => dequalifyBundledRefs(child, bundled, info));
	return node;
}

// The linked module is one flat namespace (like the JS bundle), so a top-level
// name declared by two different packages would silently resolve to whichever
// was emitted last.  Reject it up front.
function topLevelDeclNames(decl) {
	switch (decl.kind) {
		case "FuncDecl":
			return [decl.name];
		case "MethodDecl":
			return [`${decl.recvType?.name ?? "?"}.${decl.name}`];
		case "TypeDecl":
			return [decl.name];
		case "VarDecl":
		case "ConstDecl":
			return (decl.decls ?? []).flatMap((spec) => spec.names ?? []);
		default:
			return [];
	}
}

// After the build renamed the names that local packages share (see
// link/pkg-names.js), only a true clash is left.  A package owns its names by
// directory (`key`), not by package name, so two packages of one name in
// different directories are told apart.  `init` is not a name: the backend
// numbers each package's.
export function checkLinkCollisions(units) {
	const owner = new Map(); // name -> the unit that declares it
	const errors = [];
	const label = (u) =>
		units.filter((o) => o.pkgName === u.pkgName).length > 1 && u.key
			? u.key
			: u.pkgName;
	for (const u of units) {
		for (const p of u.programs) {
			for (const d of p.decls ?? []) {
				for (const name of topLevelDeclNames(d)) {
					if (name === "_" || (name === "init" && d.kind === "FuncDecl"))
						continue;
					const prev = owner.get(name);
					if (prev === undefined) owner.set(name, u);
					else if ((prev.key ?? prev.pkgName) !== (u.key ?? u.pkgName))
						errors.push(
							`cannot link wasm packages: '${name}' is declared in both '${label(prev)}' and '${label(u)}' (linked wasm packages share one namespace)`,
						);
				}
			}
		}
	}
	if (errors.length > 0)
		throw new UnsupportedError([...new Set(errors)].join("\n"));
}

// Replaces the first wasm marker with the facade (dropping the others) and
// shifts source-map lines that follow it.
function spliceFacade(merged, facade) {
	const lines = merged.js.split("\n");
	const first = lines.findIndex((l) => WASM_MARKER_RE.test(l));
	if (first < 0) {
		merged.js = `${facade}\n${merged.js}`;
		const shift = facade.split("\n").length;
		for (const m of merged.mappings) m.genLine += shift;
		return;
	}
	const facadeLines = facade.split("\n");
	const delta = facadeLines.length - 1;
	for (const m of merged.mappings) {
		if (m.genLine > first) m.genLine += delta;
	}
	const out = [...lines.slice(0, first), ...facadeLines];
	for (let i = first + 1; i < lines.length; i++) {
		if (!WASM_MARKER_RE.test(lines[i])) out.push(lines[i]);
	}
	merged.js = out.join("\n");
}

// Root compiles only: link every registered unit into app.wasm and splice the
// facade into the merged bundle.  Returns `{ wasm, wat, sourceMapInfo }`
// (nulls when there is nothing to link).
export function linkIntoBundle(
	options,
	merged,
	pkgTarget,
	{ sourceMappingURL } = {},
) {
	const none = {
		wasm: null,
		wat: null,
		sourceMapInfo: null,
		stringTable: null,
	};
	if (options.isDependency) return none;
	const extraFmtKinds = new Set(
		(options.userUnits ?? [])
			.filter((u) => u.emitTarget === "js")
			.flatMap((u) => u.fmtKinds ?? []),
	);
	const linked = linkWasmUnits(options.wasmUnits, {
		emitWat: options.emitWat,
		natives: options.natives,
		rootTarget: pkgTarget,
		sourceMappingURL,
		extraFmtKinds,
	});
	if (!linked) return none;
	spliceFacade(merged, linked.facade);
	return {
		wasm: linked.wasm,
		wat: linked.wat ?? null,
		sourceMapInfo: linked.sourceMapInfo ?? null,
		stringTable: linked.stringTable ?? null,
	};
}

// Turns `cmp.Compare` / `cmp.Ordered` references (marked `_stdName` by the
// checker) into plain identifiers with the mangled name, so WASM
// monomorphisation sees ordinary top-level references.  Only for ASTs that
// are not cached: a stdlib package's own parse and the WASM link copy (user
// ASTs are re-checked on the next build; the JS backend reads `_stdName`).
export function lowerStdlibRefs(node, info = null) {
	lowerRefs(node, info);
}

// Returns the node that takes `node`'s place (`node` itself when unchanged).
function lowerRefs(node, info) {
	if (!node || typeof node !== "object") return node;
	if (Array.isArray(node)) {
		for (let i = 0; i < node.length; i++) node[i] = lowerRefs(node[i], info);
		return node;
	}
	const stdName = info?.stdNameOf(node);
	if (stdName) {
		info.setStdName(node, null);
		if (node._genEntry) {
			// A generated entry replaces the stdlib declaration the checker
			// resolved (errors.As) the call to: the name below takes over.
			delete node._stdName;
		} else if (node.kind === "SelectorExpr") {
			return identFromSelector(node, stdName, info);
		} else {
			node.name = stdName;
			delete node._stdName;
		}
	}
	if (node.kind === "CallExpr" && node.func?._jsonStream) {
		node.args.unshift(node.func.expr);
		node.func = identFromSelector(node.func, node.func._genEntry, info);
	} else if (node._genEntry && node.kind === "SelectorExpr") {
		return identFromSelector(node, node._genEntry, info);
	}
	mapChildren(node, (child) => lowerRefs(child, info));
	return node;
}
