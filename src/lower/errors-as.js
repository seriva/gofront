// src/lower/errors-as.js
// errors.As as generated Go source.
//
// `errors.As(err, &x)` stores through a pointer whose type only the checker
// knows.  Each call site gets a function generated for its static target
// type; it walks the error tree like the real package and honours custom
// `As(any) bool` methods.  The functions are ordinary Go, parsed and checked
// as part of the package's generated file (src/link/stdlib.js), so both
// backends compile the same code.

import { importAliases, isPackageMemberRef } from "../parser/import-specs.js";
import { ERROR } from "../typechecker/types.js";
import {
	importsFor,
	mentionsTypeParam,
	TypeSpeller,
	walkNodes,
} from "./gen-types.js";

const ERRORS_PATH = "errors";
const NOT_POINTER =
	"errors.As: second argument must be a non-nil pointer to a type that implements error or to any interface type";

// The members of `errors` this lowering rewrites: `As` (the rest of the
// package is ordinary stdlib calls).
const AS_MEMBERS = new Set(["As"]);

const isAsCall = (node, aliases, info) =>
	node.kind === "CallExpr" &&
	isPackageMemberRef(node.func, aliases, AS_MEMBERS, info);

// Marks `call` to call the generated function `name`.  The function takes the
// typed pointer: the target is not boxed into an interface the way
// errors.As's `any` parameter asked.
function markCall(call, name) {
	call.func._genEntry = name;
	const arg = call.args[1];
	arg._ifaceBox = undefined;
	arg._ifaceSrc = undefined;
	arg._ifaceNamedType = undefined;
	arg._ifacePtrFields = undefined;
}

// One function per distinct target type; `tparams` ("[T any]") makes it the
// shared function for targets that are a type parameter.
function asFunction(name, target, tparams = "") {
	return `func ${name}${tparams}(err error, target *${target}) bool {
	if target == nil {
		panic("errors: target must be a non-nil pointer")
	}
	for err != nil {
		if v, ok := err.(${target}); ok {
			*target = v
			return true
		}
		if a, ok := err.(interface{ As(any) bool }); ok && a.As(target) {
			return true
		}
		switch u := err.(type) {
		case interface{ Unwrap() error }:
			err = u.Unwrap()
		case interface{ Unwrap() []error }:
			for _, e := range u.Unwrap() {
				if e != nil && ${name}${tparams ? "[T]" : ""}(e, target) {
					return true
				}
			}
			return false
		default:
			return false
		}
	}
	return false
}`;
}

// The `errors.As` calls of the programs, and a diagnostic for each use of
// errors.As that is not a call.
function findSites(programs, info) {
	const sites = [];
	const diagnostics = [];
	for (const program of programs) {
		const aliases = importAliases(program, ERRORS_PATH, "errors");
		if (aliases.size === 0) continue;
		const callees = new Set();
		const refs = [];
		walkNodes(program.decls, (node) => {
			if (isAsCall(node, aliases, info)) {
				sites.push({ call: node, program });
				callees.add(node.func);
			} else if (isPackageMemberRef(node, aliases, AS_MEMBERS, info)) {
				refs.push(node);
			}
		});
		for (const node of refs)
			if (!callees.has(node))
				diagnostics.push({
					program,
					node: node.expr,
					message: "errors.As cannot be used as a value",
					hint: "call errors.As directly",
				});
	}
	return { sites, diagnostics };
}

// What a call's target type allows: { base } for a target to generate for, or
// { message, hint } for one the generator rejects.
function classifyTarget(call, checker) {
	const argType = checker.info.typeOf(call.args[1]);
	if (argType?.kind !== "pointer") return { message: NOT_POINTER };
	const base = argType.base;
	if (base?.kind === "interface" && !base.name && base.methods?.size > 0)
		return {
			message:
				"errors.As with a target of an anonymous interface type is not yet available",
			hint: "declare a named interface type for the target",
		};
	if (base?.kind !== "typeParam" && mentionsTypeParam(base))
		return {
			message:
				"errors.As with a target that mentions a type parameter is not yet available",
			hint: "use a target that is a type parameter itself, or a concrete type",
		};
	// The generated `err.(base)` assertion only compiles when `base` implements
	// error; a concrete target that does not is rejected like a non-pointer
	// target. Interfaces (named or anonymous), `any` and type parameters are
	// exempt: an interface-to-interface assertion always compiles, and a type
	// parameter goes through the shared generic function.
	if (
		!checker._isInterfaceType(base) &&
		base?.kind !== "typeParam" &&
		!checker.implements(base, ERROR, null)
	)
		return { message: NOT_POINTER };
	return { base };
}

// Generates the `errors.As` functions for a package's call sites.  Returns
// null when it has none; otherwise { body, imports, diagnostics, link } and
// marks each call's SelectorExpr with `_genEntry`.
export function generateErrorsAs(programs, checker, pkgName) {
	const { sites, diagnostics } = findSites(programs, checker.info);
	if (sites.length + diagnostics.length === 0) return null;
	const qualifiers = new Map();
	const speller = new TypeSpeller(pkgName, qualifiers, programs, checker);
	const prefix = `gfe_${String(pkgName).replace(/[^A-Za-z0-9_]/g, "_")}_as_`;
	const names = new Map(); // spelled target -> function name
	const out = [];
	const sharedSites = []; // targets that are a type parameter
	for (const { call, program } of sites) {
		const { base, message, hint } = classifyTarget(call, checker);
		let target;
		try {
			if (base?.kind === "typeParam") sharedSites.push(call);
			else if (base) target = speller.spell(base);
		} catch (e) {
			diagnostics.push({
				program,
				node: call.func.expr,
				message: `errors.As: ${e.message}`,
			});
			continue;
		}
		if (!base) {
			diagnostics.push({ program, node: call.func.expr, message, hint });
			continue;
		}
		if (target === undefined) continue;
		if (!names.has(target)) {
			names.set(target, `${prefix}${names.size}`);
			out.push(asFunction(names.get(target), target));
		}
		markCall(call, names.get(target));
	}
	const sharedName = `${prefix}t`;
	if (sharedSites.length > 0) out.push(asFunction(sharedName, "T", "[T any]"));
	for (const call of sharedSites) markCall(call, sharedName);
	// The shared function is generic: once it is checked, its call sites take
	// the type arguments the checker would have inferred.
	const link = (chk) => {
		const generic = chk.globals.get(sharedName);
		for (const call of sharedSites) {
			const typeArgs = [checker.info.typeOf(call.args[1]).base];
			for (const n of [call, call.func]) {
				n._typeArgs = typeArgs;
				n._genericFnType = generic;
				chk.info.setTypeArgs(n, typeArgs);
				chk.info.setGenericFnType(n, generic);
			}
		}
	};
	return {
		body: out.join("\n\n"),
		imports: importsFor(qualifiers),
		diagnostics,
		link,
	};
}
