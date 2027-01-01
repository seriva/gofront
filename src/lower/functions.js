// src/lower/functions.js
// Analyzes function signatures, named returns and defer structures.

import { isVoid } from "../typechecker/types.js";
import { getOrCreateIteratorFuncLit, isIteratorRangeFor } from "./range.js";
import {
	forEachChild,
	hasCallOrReceive,
	mapChildren,
	someChild,
} from "./walk.js";

// The name of the captured local a yield closure uses to reach its owner's
// defer list on WASM: the owner keeps the list head in a shared cell, and the
// yield closure packs the cell into its environment, so the defers in the
// loop body land on the owner's list (see src/backend/wasm/emit.js).
export const DEFER_CELL_NAME = "__defersCell";

export function extractNamedReturns(decl) {
	const named = decl?.returnType?._namedReturns;
	if (!named || named.length === 0) return null;
	return {
		entries: named, // [{ name, type }]
		names: named.map((r) => r.name).filter(Boolean),
	};
}

// True when `body` defers for `owner`.  A `defer` in a range-over-func loop
// body registers on the enclosing function, not on the yield closure, so the
// walk counts a marked defer only for its owner and walks into yield closures
// as the owner's own code.  With no `owner`, every defer in the body counts.
export function hasDefer(body, owner = null, info = null) {
	if (!body) return false;
	const hd = info?.hasDeferOf(body);
	if (hd != null) return Boolean(hd);

	const walk = (node) => {
		if (!node || typeof node !== "object") return false;
		if (Array.isArray(node)) return node.some(walk);
		if (node.kind === "DeferStmt")
			return owner === null || !node._deferOwner || node._deferOwner === owner;
		if (node.kind === "FuncLit")
			// A yield closure is not a boundary for its owner's defers; any
			// other func literal is a separate function boundary.
			return node._isYieldClosure ? walk(node.body) : false;
		return someChild(node, walk);
	};

	return walk(body);
}

// True when `node` holds a `defer` owned by `owner` outside any nested
// function: those defers register on the owner, so the owner needs a defer
// list of its own.
function bodyDefersFor(node, owner) {
	if (!node || typeof node !== "object") return false;
	if (Array.isArray(node)) return node.some((n) => bodyDefersFor(n, owner));
	if (node.kind === "DeferStmt") return node._deferOwner === owner;
	if (node.kind === "FuncLit")
		return node._isYieldClosure ? bodyDefersFor(node.body, owner) : false;
	return someChild(node, (child) => bodyDefersFor(child, owner));
}

// Marks every `defer` with the function it registers on and every
// range-over-func yield closure with `_deferOwner`, its nearest enclosing
// real function: on JS the defers in a loop body close over the owner's
// `__defers` list, and WASM mirrors that.  A yield body that defers makes the
// owner allocate the list (`_ownsYieldDefer`); the yield closures of its loops
// then capture the owner's cell.
function markDeferOwners(node, owner, ctx, info = null) {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const item of node) markDeferOwners(item, owner, ctx, info);
		return;
	}
	if (node.kind === "DeferStmt") {
		node._deferOwner = owner;
		// The deferred call's own closures are functions of their own.
		forEachChild(node, (child) => markDeferOwners(child, owner, ctx, info));
		return;
	}
	if (isIteratorRangeFor(node, info)) {
		const lit = getOrCreateIteratorFuncLit(node, ctx, info);
		lit._deferOwner = owner;
		markDeferOwners(node.body, owner, ctx, info);
		// The ranged expression's closures are their own too.
		markDeferOwners(
			node.cond?.expr ?? node.init?.rhs?.[0]?.expr,
			owner,
			ctx,
			info,
		);
		if (bodyDefersFor(lit.body, owner)) owner._ownsYieldDefer = true;
		return;
	}
	if (node.kind === "FuncLit") {
		markDeferOwners(node.body, node._isYieldClosure ? owner : node, ctx, info);
		return;
	}
	forEachChild(node, (child) => markDeferOwners(child, owner, ctx, info));
}

// Runs the defer-owner marking for one declaration (a FuncDecl, MethodDecl or
// a synthesized function whose body holds the initializers).
export function markDeferOwnersForDecl(decl, ctx, info = null) {
	if (decl?.body) markDeferOwners(decl.body, decl, ctx, info);
}

// A `recover()` call: marked as the builtin by the checker, or, in a body the
// checker has not reached yet (a lazily checked stdlib function), a bare
// `recover` that nothing resolved.
function isRecoverCall(call, info = null) {
	if (info?.builtinNameOf(call) === "recover") return true;
	const f = call.func;
	return (
		f?.kind === "Ident" &&
		f.name === "recover" &&
		!info?.typeOf(f) &&
		!info?.builtinNameOf(call)
	);
}

/**
 * True when `body` contains a direct `recover()` call (not nested inside a
 * FuncLit).  Used to decide which functions may legitimately observe an
 * in-flight panic: Go only honours recover() when it is called directly by
 * a deferred function.
 */
export function hasDirectRecover(body, info = null) {
	if (!body) return false;
	if (body._hasDirectRecover != null) return Boolean(body._hasDirectRecover);
	const walk = (node) => {
		if (!node || typeof node !== "object") return false;
		if (Array.isArray(node)) return node.some(walk);
		if (node.kind === "FuncLit") return false;
		if (node.kind === "CallExpr" && isRecoverCall(node, info)) return true;
		return someChild(node, walk);
	};
	const result = walk(body);
	// A stored (frozen) body cannot take the cache.
	if (!Object.isFrozen(body)) body._hasDirectRecover = result;
	return result;
}

export function normalizeDefers(
	programOrPrograms,
	contextPrograms = null,
	info = null,
) {
	const programs = Array.isArray(programOrPrograms)
		? programOrPrograms
		: [programOrPrograms];

	const pkgFuncNames = new Set();
	// Package-level funcs/methods whose body calls recover() directly.  A
	// `defer f()` whose callee is one of these must keep recover armed when the
	// synthesized wrapper forwards the call.
	const recoverFuncs = new Set();
	// The callee names come from the whole package when only some of its
	// functions are rewritten.
	for (const program of contextPrograms ?? programs) {
		for (const d of program?.decls ?? []) {
			if (d.kind === "FuncDecl") pkgFuncNames.add(d.name);
			if (
				(d.kind === "FuncDecl" || d.kind === "MethodDecl") &&
				hasDirectRecover(d.body, info)
			)
				recoverFuncs.add(d.name);
		}
	}
	const ctx = { pkgFuncNames, recoverFuncs, defargCounter: 0, info };

	for (const program of programs) {
		if (!program?.decls) continue;
		for (const d of program.decls) {
			if (d.body) normalizeBlockDefers(d.body, ctx);
			// A package-level `VarDecl` initializer can hold a function literal
			// whose body defers; the declaration has no `.body`, so its children
			// are walked to reach those literals.
			else if (d.kind === "VarDecl") normalizeBlockDefers(d, ctx);
		}
	}
}

function normalizeBlockDefers(node, ctx) {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (let i = 0; i < node.length; i++) {
			const item = node[i];
			if (item && item.kind === "DeferStmt") {
				const inserted = normalizeDeferStmt(item, node, i, ctx);
				i += inserted;
			} else {
				normalizeBlockDefers(item, ctx);
			}
		}
		return;
	}

	if (node.kind === "FuncLit") {
		normalizeBlockDefers(node.body, ctx);
		return;
	}

	forEachChild(node, (child) => normalizeBlockDefers(child, ctx));
}

// Does the deferred callee possibly call recover() directly?  Known package
// funcs/methods are looked up; unknown callees (closure variables, func
// values) are assumed to, so recover stays armed through the wrapper.
function deferCalleeMayRecover(call, ctx) {
	if (!ctx) return false;
	const funcExpr = call.func;
	if (funcExpr.kind === "Ident") {
		if (ctx.info?.builtinNameOf(call) !== undefined) return false;
		if (ctx.pkgFuncNames.has(funcExpr.name))
			return ctx.recoverFuncs.has(funcExpr.name);
		return true;
	}
	if (funcExpr.kind === "SelectorExpr") {
		if (ctx.info?.typeOf(funcExpr.expr)?.kind === "namespace") return false;
		return ctx.recoverFuncs.has(funcExpr.field);
	}
	if (funcExpr.kind === "FuncLit")
		return hasDirectRecover(funcExpr.body, ctx.info);
	return true;
}

// A constant argument (`2.5`, `"a"`, `nil`, `k` for a constant `k`, `-1`)
// has no value to capture at the `defer` statement, so it stays in the
// deferred call, where it takes the callee's parameter type exactly as in a
// direct call.  Hoisting it into a temporary would default its type (`float64`,
// `int`) and reject a defined-type, interface, pointer or generic parameter.
function isDeferConstant(arg, info = null) {
	if (arg?.kind === "BasicLit" && arg.litKind === "NIL") return true;
	if (info?.typeOf(arg)?.kind !== "untyped") return false;
	if (info?.constOf(arg)) return true;
	switch (arg.kind) {
		case "BasicLit":
		case "ImagLit":
			return true;
		case "ParenExpr":
			return isDeferConstant(arg.expr, info);
		case "UnaryExpr":
			return isDeferConstant(arg.operand, info);
		case "BinaryExpr":
			return (
				isDeferConstant(arg.left, info) && isDeferConstant(arg.right, info)
			);
		default:
			return false;
	}
}

// A package-level basic or defined type a temporary can be declared with by
// its name; other parameter types (qualified, generic, composite) are not
// hoisted with a declared type.
function isNamedScalarParam(t) {
	if (t?.kind === "basic")
		return t.name !== "any" && /^[A-Za-z_]\w*$/.test(t.name ?? "");
	return (
		t?.kind === "named" &&
		t.underlying?.kind === "basic" &&
		!t.typeArgs?.length &&
		/^[A-Za-z_]\w*$/.test(t.name ?? "")
	);
}

// A non-constant untyped expression (`1 << n`) the typechecker already gave
// its parameter's type: it is still untyped when the lowered code is checked
// again, so its temporary needs that type declared.
function isRetypedUntyped(e, info = null) {
	if (!e || info?.constOf(e)) return false;
	switch (e.kind) {
		case "ParenExpr":
			return isRetypedUntyped(e.expr, info);
		case "UnaryExpr":
			return isRetypedUntyped(e.operand, info);
		case "BinaryExpr":
			if (e.op === "<<" || e.op === ">>") return Boolean(info?.constOf(e.left));
			return isRetypedUntyped(e.left, info) || isRetypedUntyped(e.right, info);
		default:
			return false;
	}
}

// The type of the temporary that holds deferred argument `a`: an untyped
// non-constant value (a shift, a comparison) takes its basic or defined
// scalar parameter's type, as it does in a direct call.  A variadic call's
// trailing arguments take the element type.
function deferTempType(funcType, a, arg, info = null) {
	const argType = info?.typeOf(arg);
	if (argType?.kind !== "untyped" && !isRetypedUntyped(arg, info))
		return argType;
	const params = funcType?.params;
	let param = params?.[a];
	if (funcType?.variadic && a >= params.length - 1) {
		// The last parameter's type is the element type (a slice only when
		// a table spells it that way).
		param = params[params.length - 1];
		if (!isNamedScalarParam(param)) param = param?.elem;
	}
	return isNamedScalarParam(param) ? param : argType;
}

// Whether `type` is what a package name evaluates to (`pkg.F()`, `window.F()`
// through an import), as opposed to a value of a `.d.ts` interface or class,
// which is a namespace-kind type too.
function isPackageQualifier(type) {
	return type?.kind === "namespace" && type._dtsType !== true;
}

function normalizeDeferStmt(stmt, parentList = null, index = -1, ctx = null) {
	if (stmt.call?.kind !== "CallExpr") return 0;
	const call = stmt.call;
	const isZeroArgFuncLit =
		call.func?.kind === "FuncLit" && (!call.args || call.args.length === 0);
	if (isZeroArgFuncLit) {
		// The FuncLit itself is the deferred function: recover() inside it is
		// honoured.
		call.func._isDeferTarget = true;
		normalizeBlockDefers(call.func.body, ctx);
		return 0;
	}
	const pkgFuncNames = ctx?.pkgFuncNames ?? null;

	const tempStmts = [];
	let funcExpr = call.func;

	// Hoist method receiver if call.func is a method call (e.g. defer r.Close()).
	// Skipped for pointer-receiver methods on an addressable (non-pointer)
	// operand: Go evaluates `&recv` at defer time, so the deferred call must
	// observe later mutations of the original variable — copying the struct
	// into a temp would break that.  The receiver expression itself is then
	// re-evaluated at run time, which matches Go for the common `defer x.M()`
	// / `defer s.f.M()` cases. A method expression (`defer T.M(x)`) has no
	// receiver to hoist: its base is a type, and the receiver is an argument.
	const recvIsAddressableValue =
		ctx?.info?.typeOf(call.func)?._ptrRecv === true &&
		ctx?.info?.typeOf(call.func.expr)?.kind !== "pointer";
	if (
		parentList &&
		index >= 0 &&
		call.func?.kind === "SelectorExpr" &&
		!ctx?.info?.isMethodExpr(call.func) &&
		!isPackageQualifier(ctx?.info?.typeOf(call.func.expr)) &&
		!recvIsAddressableValue
	) {
		const recv = call.func.expr;
		ctx.defargCounter++;
		const recvName = `__defrecv$${ctx.defargCounter}`;
		const recvType = ctx?.info?.typeOf(recv);
		const recvIdent = {
			kind: "Ident",
			name: recvName,
			_type: recvType,
		};
		ctx?.info?.setType(recvIdent, recvType);
		const recvLhs = { kind: "Ident", name: recvName, _type: recvType };
		ctx?.info?.setType(recvLhs, recvType);
		tempStmts.push({
			kind: "DefineStmt",
			lhs: [recvLhs],
			rhs: [recv],
		});
		funcExpr = {
			...call.func,
			expr: recvIdent,
		};
		// The spread copy is a fresh node identity: carry its Info annotations
		// (type and every checker mark) over so info-based reads see the method.
		ctx?.info?.copyNode(call.func, funcExpr);
	} else if (
		parentList &&
		index >= 0 &&
		call.func?.kind === "Ident" &&
		pkgFuncNames &&
		ctx?.info?.builtinNameOf(call) === undefined &&
		!pkgFuncNames.has(call.func.name)
	) {
		// Hoist local function variable (e.g. fn := f1; defer fn(); fn = f2)
		ctx.defargCounter++;
		const fnName = `__deffn$${ctx.defargCounter}`;
		const fnType = ctx?.info?.typeOf(call.func);
		const fnIdent = {
			kind: "Ident",
			name: fnName,
			_type: fnType,
		};
		ctx?.info?.setType(fnIdent, fnType);
		const fnLhs = { kind: "Ident", name: fnName, _type: fnType };
		ctx?.info?.setType(fnLhs, fnType);
		tempStmts.push({
			kind: "DefineStmt",
			lhs: [fnLhs],
			rhs: [call.func],
		});
		funcExpr = fnIdent;
	}

	const args = call.args ?? [];
	const tempIdents = [];

	if (parentList && index >= 0 && args.length > 0) {
		for (let a = 0; a < args.length; a++) {
			const arg = args[a];
			const argType = ctx?.info?.typeOf(arg);
			if (argType?.kind === "tuple" && Array.isArray(argType.types)) {
				const tupleTypes = argType.types;
				const tupleLhs = [];
				for (let t = 0; t < tupleTypes.length; t++) {
					ctx.defargCounter++;
					const tempName = `__defarg$${ctx.defargCounter}`;
					const ident = {
						kind: "Ident",
						name: tempName,
						_type: tupleTypes[t],
					};
					ctx?.info?.setType(ident, tupleTypes[t]);
					tempIdents.push(ident);
					tupleLhs.push(ident);
				}
				tempStmts.push({
					kind: "DefineStmt",
					lhs: tupleLhs,
					rhs: [arg],
				});
			} else if (isDeferConstant(arg, ctx?.info)) {
				tempIdents.push(arg);
			} else {
				ctx.defargCounter++;
				const tempName = `__defarg$${ctx.defargCounter}`;
				const tempType = deferTempType(
					ctx?.info?.typeOf(call.func),
					a,
					arg,
					ctx?.info,
				);
				const tempIdent = {
					kind: "Ident",
					name: tempName,
					_type: tempType,
					// A spread argument stays one: the call gets the slice itself.
					...(arg._spread && { _spread: true }),
				};
				ctx?.info?.setType(tempIdent, tempType);
				tempIdents.push(tempIdent);
				const tempLhs = { kind: "Ident", name: tempName, _type: tempType };
				ctx?.info?.setType(tempLhs, tempType);
				tempStmts.push(
					tempType === argType &&
						!(isRetypedUntyped(arg, ctx?.info) && isNamedScalarParam(tempType))
						? {
								kind: "DefineStmt",
								lhs: [tempLhs],
								rhs: [arg],
							}
						: {
								// Declared with the parameter's type so the lowered code
								// type-checks again with the constant converted.
								kind: "VarDecl",
								decls: [
									{
										names: [tempName],
										type: { kind: "TypeName", name: tempType.name },
										value: [arg],
									},
								],
							},
				);
			}
		}
	}

	if (parentList && index >= 0 && tempStmts.length > 0) {
		parentList.splice(index, 0, ...tempStmts);
	}

	const callArgs = tempIdents.length > 0 ? tempIdents : args;
	const innerCall = {
		...call,
		func: funcExpr,
		args: callArgs,
		// A deferred native call runs the Go body, as on the JS backend.
		_noNative: true,
		_multiForward:
			tempIdents.length > 0 ? false : ctx?.info?.isMultiForward(call),
	};
	const callType = ctx?.info?.typeOf(call);
	if (callType !== undefined) ctx?.info?.setType(innerCall, callType);
	// The spread copy is a fresh node identity: carry the call's Info
	// annotations (type arguments, generic function type, core type, …) over so
	// info-based reads see them on the deferred call.
	ctx?.info?.copyNode(call, innerCall);
	// The temp split drops the forward: the deferred call runs as a plain call.
	if (tempIdents.length > 0) ctx?.info?.setMultiForward(innerCall, false);
	const wrapperType = { kind: "FuncType", params: [], returnType: null };
	const synthFuncLit = {
		kind: "FuncLit",
		params: [],
		returnType: null,
		body: {
			kind: "Block",
			stmts: [{ kind: "ExprStmt", expr: innerCall }],
			list: [{ kind: "ExprStmt", expr: innerCall }],
			_hasDefer: false,
		},
		_type: wrapperType,
		_isDeferTarget: true,
		// The wrapper only forwards to the real deferred callee; when that
		// callee may call recover() directly, recover must stay armed across
		// the wrapper frame.
		_deferForward: deferCalleeMayRecover(call, ctx),
	};
	if (call.func?.kind === "FuncLit") normalizeBlockDefers(call.func.body, ctx);
	ctx?.info?.setType(synthFuncLit, wrapperType);
	ctx?.info?.setHasDefer(synthFuncLit.body, false);
	const voidType = { kind: "basic", name: "void" };
	stmt.call = {
		kind: "CallExpr",
		func: synthFuncLit,
		args: [],
		_type: voidType,
	};
	ctx?.info?.setType(stmt.call, voidType);

	return tempStmts.length;
}

/**
 * Splits a multi-value call forwarded into interfaces into temps:
 * `return f()` where some result is an interface becomes
 * `__fwd$1, __fwd$2 := f(); return __fwd$1, __fwd$2`, and `g(f())` where
 * some parameter is an interface becomes `…; g(__fwd$1, __fwd$2)`.  The
 * typechecker records per-element interface-box marks in `call._fwdIface`;
 * each temp takes its element's marks, so both backends box it through their
 * ordinary per-value path.  Forwards with no interface element are left alone.
 *
 * `g(f())` is split only as the operand of a statement (expression
 * statement, single-value `:=`/`=`/`var`/`return`) whose callee evaluates
 * no call, so hoisting `f()` keeps Go's evaluation order.
 */
export function splitForwardedTuples(programOrPrograms, info = null) {
	const ctx = { fwdCounter: 0 };
	const programs = Array.isArray(programOrPrograms)
		? programOrPrograms
		: [programOrPrograms];
	for (const program of programs)
		for (const d of program?.decls ?? []) splitForwardsIn(d, ctx, info);
}

function splitForwardsIn(node, ctx, info = null) {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (let i = 0; i < node.length; i++) {
			const item = node[i];
			splitForwardsIn(item, ctx, info);
			const defines = splitForwardsInStmt(item, ctx, info);
			if (defines.length === 0) continue;
			node.splice(i, 0, ...defines);
			i += defines.length;
		}
		return;
	}
	forEachChild(node, (child) => splitForwardsIn(child, ctx, info));
}

// The `:=` statements to insert before `stmt` (in order) after rewriting its
// forwarded calls to read the temps.
function splitForwardsInStmt(stmt, ctx, info = null) {
	const defines = [];
	const operand = statementOperand(stmt);
	if (
		operand?.kind === "CallExpr" &&
		info?.isMultiForward(operand) &&
		operand.args?.length === 1 &&
		!hasCallOrReceive(operand.func, info)
	) {
		const split = forwardTemps(operand.args[0], ctx, info);
		if (split) {
			operand.args = split.operands;
			operand._multiForward = false;
			info?.setMultiForward(operand, false);
			defines.push(split.define);
		}
	}
	if (stmt?.kind === "ReturnStmt") {
		const define = splitForwardedReturn(stmt, ctx, info);
		if (define) defines.push(define);
	}
	return defines;
}

// The single expression a statement evaluates last, or null.
function statementOperand(stmt) {
	switch (stmt?.kind) {
		case "ExprStmt":
			return stmt.expr;
		case "DefineStmt":
		case "AssignStmt":
			return stmt.rhs?.length === 1 &&
				stmt.lhs?.every((e) => e.kind === "Ident")
				? stmt.rhs[0]
				: null;
		case "ReturnStmt":
			return stmt.values?.length === 1 ? stmt.values[0] : null;
		case "VarDecl":
			return stmt.decls?.length === 1 && stmt.decls[0].value?.length === 1
				? stmt.decls[0].value[0]
				: null;
		default:
			return null;
	}
}

// Splits one forwarded call into temps: returns the `:=` statement defining
// them and the operand idents (carrying each element's interface-box marks),
// or null when the call needs no split.
function forwardTemps(call, ctx, info = null) {
	const holders = info?.fwdIfaceOf(call);
	const types = info?.typeOf(call)?.types;
	if (!holders || !Array.isArray(types) || types.length !== holders.length)
		return null;
	const names = types.map(() => `__fwd$${++ctx.fwdCounter}`);
	const lhs = names.map((name, i) => {
		const n = { kind: "Ident", name, _type: types[i] };
		info?.setType(n, types[i]);
		return n;
	});
	const define = {
		kind: "DefineStmt",
		lhs,
		rhs: [call],
	};
	// The call is no longer a forward; a cached AST must not split it again.
	call._fwdIface = undefined;
	info?.setFwdIface(call, null);
	const operands = names.map((name, i) => {
		const n = {
			kind: "Ident",
			name,
			_type: types[i],
			...holders[i],
		};
		info?.setType(n, types[i]);
		return n;
	});
	return { define, operands };
}

function splitForwardedReturn(stmt, ctx, info = null) {
	if (stmt.values?.length !== 1) return null;
	const split = forwardTemps(stmt.values[0], ctx, info);
	if (!split) return null;
	stmt.values = split.operands;
	return split.define;
}

// --- Built-in members used as values -------------------------------------
// `simd` and `shared` members have code only at call sites (each backend
// inlines them there).  A member that is not called is replaced by a typed
// func literal that calls it, so both backends only ever see direct calls.
// Fixed arity suffices: no built-in member is variadic, takes a callback,
// returns several values or has type parameters.

function ident(name, type, at, info = null) {
	const n = {
		kind: "Ident",
		name,
		_type: type,
		_line: at._line,
		_col: at._col,
	};
	info?.setType(n, type);
	return n;
}

const isNoResult = (t) => !t || isVoid(t);

// The built-in named type (`simd.F32x4`, `shared.Float32`) `t` is or points
// to, else null.  A user type defined over one is a different type.
function builtinRecvType(t) {
	if (t?.kind === "pointer") t = t.base;
	if (t?.kind !== "named" || !/^(simd|shared)\./.test(t.name)) return null;
	const k = t.underlying?.kind;
	return k === "simd" || k === "shared" ? t : null;
}

// A function of the `gofront/simd` or `gofront/shared` namespace itself,
// however it is imported: a user package may share its name.
function isBuiltinPackageFunc(node, info = null) {
	const ns = node.expr;
	return (
		node.kind === "SelectorExpr" &&
		info?.typeOf(node)?.kind === "func" &&
		!info?.isMethodExpr(node) &&
		!info?.stdNameOf(node) &&
		ns?.kind === "Ident" &&
		info?.typeOf(ns)?.kind === "namespace" &&
		info?.typeOf(ns)?._builtinPath !== undefined
	);
}

// `*recv` for a pointer receiver (built-in methods take their receiver by
// value), else `recv`.
function derefRecv(recv, at, info = null) {
	const t = info?.typeOf(recv);
	if (t?.kind !== "pointer") return recv;
	const base = t.base;
	const n = {
		kind: "UnaryExpr",
		op: "*",
		operand: recv,
		_type: base,
		_line: at._line,
		_col: at._col,
	};
	info?.setType(n, base);
	return n;
}

// The call `recv.M(args)` through a method type `fnType` (receiver excluded).
function builtinMethodCall(sel, recv, args, fnType, info = null) {
	const result = fnType.returns?.[0];
	const callType = isNoResult(result)
		? { kind: "basic", name: "void" }
		: result;
	const funcNode = {
		kind: "SelectorExpr",
		expr: derefRecv(recv, sel, info),
		field: sel.field,
		_type: fnType,
		_line: sel._line,
		_col: sel._col,
	};
	info?.setType(funcNode, fnType);
	const n = {
		kind: "CallExpr",
		func: funcNode,
		args,
		_type: callType,
		_line: sel._line,
		_col: sel._col,
	};
	info?.setType(n, callType);
	return n;
}

// `func(<names[0]> P0, …) R { return makeCall(<names…>) }` for `fnType`.
// Its params and result hold resolved types, and `_forwarder` tells a later
// check (after monomorphisation) to take its signature from `_type`.
function forwarderLit(fnType, at, names, makeCall, info = null) {
	const ps = fnType.params ?? [];
	const result = fnType.returns?.[0];
	const noResult = isNoResult(result);
	const call = makeCall(ps.map((t, i) => ident(names[i], t, at, info)));
	const stmts = noResult
		? [
				{ kind: "ExprStmt", expr: call },
				{ kind: "ReturnStmt", values: [] },
			]
		: [{ kind: "ReturnStmt", values: [call] }];
	const n = {
		kind: "FuncLit",
		params: ps.map((t, i) => ({ name: names[i], type: t })),
		returnType: noResult ? null : result,
		body: { kind: "Block", stmts },
		_type: fnType,
		_forwarder: true,
		_line: at._line,
		_col: at._col,
	};
	info?.setType(n, fnType);
	return n;
}

const argNames = (n, from = 0) =>
	Array.from({ length: n }, (_, i) => `a$${i + from}`);

// The method type of `sel` (a method expression `func(recv, …)`) without
// its receiver.
function methodTypeOf(fnType) {
	return {
		kind: "func",
		params: fnType.params.slice(1),
		returns: fnType.returns,
		variadic: fnType.variadic,
	};
}

// `func(r$N T, a$0 P0, …) R { return r$N.M(a$0, …) }` for a method expression.
function methodExprLit(sel, ctx, info = null) {
	const fnType = info?.typeOf(sel);
	const recvName = `r$${ctx.recvCounter++}`;
	const names = [recvName, ...argNames(fnType.params.length - 1)];
	return forwarderLit(
		fnType,
		sel,
		names,
		([recv, ...rest]) =>
			builtinMethodCall(sel, recv, rest, methodTypeOf(fnType), info),
		info,
	);
}

// `func(r$N T) func(P0, …) R { return func(a$0 P0, …) R { return r$N.M(…) } }(recv)`:
// the receiver is evaluated once, when the method value is.
function methodValueCall(sel, recv, ctx, info = null) {
	const fnType = info?.typeOf(sel);
	// `p.M` with a pointer receiver binds a copy of `*p`.
	const recvArg = derefRecv(recv, sel, info);
	const recvType = info?.typeOf(recvArg);
	const recvName = `r$${ctx.recvCounter++}`;
	const inner = forwarderLit(
		fnType,
		sel,
		argNames(fnType.params?.length ?? 0),
		(args) =>
			builtinMethodCall(
				sel,
				ident(recvName, recvType, sel, info),
				args,
				fnType,
				info,
			),
		info,
	);
	const innerFuncType = { kind: "func", params: [recvType], returns: [fnType] };
	const innerFunc = {
		kind: "FuncLit",
		params: [{ name: recvName, type: recvType }],
		returnType: fnType,
		body: { kind: "Block", stmts: [{ kind: "ReturnStmt", values: [inner] }] },
		_type: innerFuncType,
		_forwarder: true,
		_line: sel._line,
		_col: sel._col,
	};
	info?.setType(innerFunc, innerFuncType);
	const n = {
		kind: "CallExpr",
		func: innerFunc,
		args: [recvArg],
		_type: fnType,
		_line: sel._line,
		_col: sel._col,
	};
	info?.setType(n, fnType);
	return n;
}

/**
 * Rewrites every built-in (`simd`/`shared`) function value, method value and
 * method expression (as a value or a direct call) into forwarding func
 * literals and direct method calls, in place.
 */
export function lowerBuiltinValues(programOrPrograms, info = null) {
	const programs = Array.isArray(programOrPrograms)
		? programOrPrograms
		: [programOrPrograms];
	const ctx = { recvCounter: 0 };
	for (const program of programs)
		for (const d of program?.decls ?? []) lowerBuiltinIn(d, ctx, info);
}

// The forwarder for the built-in package function `node` used as a value.
function packageFuncLit(node, info = null) {
	const t = info?.typeOf(node);
	const result = t.returns?.[0];
	return forwarderLit(
		t,
		node,
		argNames(t.params?.length ?? 0),
		(args) => {
			const callType = isNoResult(result)
				? { kind: "basic", name: "void" }
				: result;
			const n = {
				kind: "CallExpr",
				func: node,
				args,
				_type: callType,
				_line: node._line,
				_col: node._col,
			};
			info?.setType(n, callType);
			return n;
		},
		info,
	);
}

function rewriteBuiltinSelector(node, isCallee, ctx, info = null) {
	if (isCallee) return null;
	if (isBuiltinPackageFunc(node, info)) return packageFuncLit(node, info);
	if (info?.isMethodExpr(node))
		return builtinRecvType(info?.methodExprRecvOf(node))
			? methodExprLit(node, ctx, info)
			: null;
	if (
		info?.isMethodValue(node) &&
		info?.typeOf(node)?.kind === "func" &&
		builtinRecvType(info?.typeOf(node.expr))
	) {
		lowerBuiltinIn(node, ctx, info);
		return methodValueCall(node, node.expr, ctx, info);
	}
	return null;
}

// The forwarder a direct call to the built-in member `f` can call instead,
// or null: a method expression, a method of a built-in value (`recv.M`) or a
// package function each get the literal they get as a value.
function builtinCallee(f, ctx, info = null) {
	if (f?.kind !== "SelectorExpr") return null;
	if (info?.isMethodExpr(f))
		return builtinRecvType(info?.methodExprRecvOf(f))
			? methodExprLit(f, ctx, info)
			: null;
	if (isBuiltinPackageFunc(f, info)) return packageFuncLit(f, info);
	if (info?.typeOf(f)?.kind === "func" && builtinRecvType(info?.typeOf(f.expr)))
		return methodValueCall(f, f.expr, ctx, info);
	return null;
}

// A direct call to a built-in member.  Built-in members are inlined per
// operand, so a call whose operands come from one multi-value call
// (`simd.NewF32x4(quad())`) calls the member's forwarder with them instead,
// which keeps Go's evaluation order (receiver, then operands).  Otherwise
// `T.M(recv, args)` becomes `recv.M(args)`, and `p.M(args)` through a
// pointer to a built-in value becomes `(*p).M(args)`.
function rewriteBuiltinCall(node, ctx, info = null) {
	const f = node.func;
	if (f?.kind !== "SelectorExpr") return null;
	if (info?.isMultiForward(node)) {
		if (f.expr) lowerBuiltinIn(f.expr, ctx, info);
		const callee = builtinCallee(f, ctx, info);
		if (!callee) return null;
		lowerBuiltinIn(node.args, ctx, info);
		node.func = callee;
		return node;
	}
	if (info?.isMethodExpr(f)) {
		if (!builtinRecvType(info?.methodExprRecvOf(f)) || !(node.args?.length > 0))
			return null;
		lowerBuiltinIn(node.args, ctx, info);
		const [recv, ...rest] = node.args;
		const call = builtinMethodCall(
			f,
			recv,
			rest,
			methodTypeOf(info?.typeOf(f)),
			info,
		);
		const t = info?.typeOf(node);
		call._type = t;
		info?.setType(call, t);
		return call;
	}
	if (
		info?.typeOf(f.expr)?.kind === "pointer" &&
		builtinRecvType(info?.typeOf(f.expr))
	)
		f.expr = derefRecv(f.expr, f, info);
	return null;
}

// The replacement for `node`, or null.  Operands are rewritten before they
// are wrapped, and a synthesized literal is never walked, so the call inside
// it keeps its member as the callee.
function rewriteBuiltin(node, isCallee, ctx, info = null) {
	if (node.kind === "SelectorExpr")
		return rewriteBuiltinSelector(node, isCallee, ctx, info);
	if (node.kind === "CallExpr") return rewriteBuiltinCall(node, ctx, info);
	return null;
}

function lowerBuiltinIn(node, ctx, info = null) {
	mapChildren(node, (child, key) => {
		if (!child || typeof child !== "object" || Array.isArray(child)) {
			if (Array.isArray(child)) lowerBuiltinIn(child, ctx, info);
			return child;
		}
		const isCallee = node.kind === "CallExpr" && key === "func";
		const rewritten = rewriteBuiltin(child, isCallee, ctx, info);
		if (rewritten) return rewritten;
		lowerBuiltinIn(child, ctx, info);
		return child;
	});
}
