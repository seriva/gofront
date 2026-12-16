// Names that local packages share.
//
// Every local package is inlined into one flat JS module and linked into one
// flat WebAssembly module, so two packages that declare the same top-level
// name (`helper`, `Make`, a var, a const, or a type) would collide.  The
// first package to declare a name keeps it; a later one gets the name renamed
// to `name$$suffix` before it is type-checked, the convention the Go-source
// stdlib uses: importers still write `b.Make`, and diagnostics and `%T` show
// the declared name.  `pkgSuffix` is the only producer of the suffix, and
// `suffixPackageName` (typechecker/types.js) reads it back.
//
// Also home of the Go-source stdlib's renamer, which renames a whole package
// with the same renamers, before its single type-check.

import { renameTypeRefs } from "../lower/local-types.js";
import { isExported } from "../typechecker/types.js";

// The suffix (`$$util`) of the local package in `pkgKey` (its directory)
// named `pkgName`.  `suffixes` is the build's table of the suffixes it handed
// out: the first package of a name takes the bare name and a later one in
// another directory gets `util__2`, so `p1/util` and `p2/util` stay apart.
export function pkgSuffix(suffixes, pkgKey, pkgName) {
	const known = suffixes.get(pkgKey);
	if (known) return known;
	const taken = new Set(suffixes.values());
	let suffix = `$$${pkgName}`;
	for (let n = 2; taken.has(suffix); n++) suffix = `$$${pkgName}__${n}`;
	suffixes.set(pkgKey, suffix);
	return suffix;
}

// The declarations that bind one name as a function: a function, a `templ`
// component and a `css` class.
const FUNC_KINDS = new Set(["FuncDecl", "TemplDecl", "CssDecl"]);

// The names the programs declare at package level as values: functions (not
// `init`), `templ` components, `css` classes, vars and consts, in source
// order.  Methods, types and `_` are not.
export function topLevelValueNames(programs) {
	const names = [];
	for (const p of programs)
		for (const d of p.decls ?? []) {
			if (FUNC_KINDS.has(d.kind) && d.name !== "init") names.push(d.name);
			else if (d.kind === "VarDecl" || d.kind === "ConstDecl")
				for (const spec of d.decls ?? [])
					for (const n of spec.names ?? []) if (n !== "_") names.push(n);
		}
	return names;
}

function topLevelTypeDecls(programs) {
	const decls = new Map();
	for (const p of programs)
		for (const d of p.decls ?? [])
			if (d.kind === "TypeDecl") decls.set(d.name, d);
	return decls;
}

// Renames the package-level values in `renamed` (name -> new name) that
// `decl` declares, and every reference to them under it.
function renameValues(decl, renamed, mode, declares) {
	if (declares) {
		if (FUNC_KINDS.has(decl.kind) && renamed.has(decl.name))
			decl.name = renamed.get(decl.name);
		else if (decl.kind === "VarDecl" || decl.kind === "ConstDecl")
			for (const spec of decl.decls ?? [])
				spec.names = spec.names.map((n) => renamed.get(n) ?? n);
	}
	// Package-level specs do not shadow one another the way a function's
	// locals do: every spec sees the whole package.
	if (decl.kind === "VarDecl" || decl.kind === "ConstDecl")
		for (const spec of decl.decls ?? [])
			renameTypeRefs(spec, renamed, new Set(), new Set(), mode);
	else renameTypeRefs(decl, renamed, new Set(), new Set(), mode);
}

// Registers the package's top-level value names in `owners` (name -> package
// key, shared with the type names) and renames those another package
// registered first to `name` + `suffix`.  Returns Map<name, renamed>, empty
// when nothing collides.  A value and a type share one name space across
// packages: `func Box()` in one package and `type Box` in another collide the
// way two functions do.
export function mangleCollidingValues(programs, pkgKey, suffix, owners) {
	const renamed = new Map();
	for (const name of topLevelValueNames(programs)) {
		const owner = owners.get(name);
		if (owner === undefined) owners.set(name, pkgKey);
		else if (owner !== pkgKey) renamed.set(name, `${name}${suffix}`);
	}
	if (renamed.size === 0) return renamed;
	const mode = { typeDecls: topLevelTypeDecls(programs) };
	for (const p of programs)
		for (const d of p.decls ?? []) renameValues(d, renamed, mode, true);
	return renamed;
}

// A file that dot-imports a package spells a value the package renamed by its
// declared name (`Make`), but the build knows it by the renamed one
// (`Make$$b`).  Renames those spellings in `program` once.  `renamed` is the
// package's declared -> renamed map of values; `pkgPrograms` are the importing
// package's files, whose own package-level names are left.  A local that
// shadows the name keeps it.
export function renameDotImportedValues(
	program,
	renamed,
	pkgPrograms = [program],
) {
	const own = new Set([
		...topLevelValueNames(pkgPrograms),
		...topLevelTypeDecls(pkgPrograms).keys(),
	]);
	const refs = new Map(
		[...renamed].filter(([name]) => isExported(name) && !own.has(name)),
	);
	if (refs.size === 0) return;
	const mode = { typeDecls: topLevelTypeDecls(pkgPrograms) };
	for (const d of program.decls ?? []) renameValues(d, refs, mode, false);
}

// ── Go-source stdlib ─────────────────────────────────

// Renames a Go-source stdlib package's top-level declarations and every
// reference to them, syntactically, with the renamers local packages use:
// a name a local shadows keeps its name, and a composite-literal key is
// renamed only when it is not a struct field (see `renameTypeRefs`).  Runs
// once, before the package's single type-check; `suffix` is the package's
// `$$path` suffix.  Returns the package's top-level value and type names.
export function mangleStdlibNames(programs, suffix) {
	const types = new Set(topLevelTypeDecls(programs).keys());
	const values = new Set(topLevelValueNames(programs));
	if (types.size > 0) {
		const renamedTypes = new Map();
		for (const name of types) renamedTypes.set(name, `${name}${suffix}`);
		for (const p of programs)
			for (const d of p.decls ?? [])
				renameTypeRefs(d, renamedTypes, new Set(), new Set());
	}
	if (values.size > 0) {
		const renamedValues = new Map();
		for (const name of values) renamedValues.set(name, `${name}${suffix}`);
		// Built after the type rename, so `typeDecls` keys are the mangled type
		// names a composite literal's type spells (its keys are then read as the
		// renamed package's fields).
		const mode = { typeDecls: topLevelTypeDecls(programs) };
		for (const p of programs)
			for (const d of p.decls ?? []) renameValues(d, renamedValues, mode, true);
	}
	return { values, types };
}
