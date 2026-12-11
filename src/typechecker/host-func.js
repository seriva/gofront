// A variable that holds a function JavaScript implements (`fn := console.log`)
// is called as JavaScript calls it: arguments reach the function as they are.
// A variable that may be assigned a Go function is called as one instead
// (as for `var fn func(...any) = console.log`); assigning it another function
// JavaScript implements (`fn = console.warn`) or `nil` changes nothing.

// What `node` (a function body, or every declaration of a package) stores into
// its variables and how often it binds each name. A variable is told apart by
// its key: a name declared inside `node` (a local, parameter, range or
// type-switch variable) has an object of its own, so another declaration of
// the same name never shares it; any other name (a package-level variable, or
// one declared outside `node`) keys by its name string.
//   stores: key -> the values assigned to it (`name = v`, a redeclaring
//     `a, name := ...`), `null` standing for a value that cannot be told apart
//     (a call's result, a range, a store through the address `&name`);
//   bound: key -> how many times a declaration binds it, so a package-level
//     name that more than one declaration binds cannot be trusted to mean one
//     variable;
//   defs: key -> the value that declares it (`name := v`, `var name = v`);
//   keys: an identifier of `node` (declaring or referring) -> its key;
//   specKeys: a `var` spec of `node` -> the keys of its names.
export function scanStores(node) {
	const out = {
		stores: new Map(),
		bound: new Map(),
		defs: new Map(),
		keys: new WeakMap(),
		specKeys: new WeakMap(),
		scopes: [],
		// The key of the variable a declaration binds: `{ ident }` for a short
		// variable declaration, `{ spec, i }` for the `i`th name of a `var`.
		keyOf(ref) {
			if (ref.spec) return this.specKeys.get(ref.spec)?.[ref.i] ?? ref.name;
			return this.keys.get(ref.ident) ?? ref.ident?.name ?? ref.name;
		},
	};
	walk(node, out);
	return out;
}

const walk = (node, out) => {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const n of node) walk(n, out);
		return;
	}
	if (node.kind === "Ident") {
		out.keys.set(node, resolve(out, node.name));
		return;
	}
	if (WALKERS[node.kind]) WALKERS[node.kind](node, out);
	else walkChildren(node, out);
};

const walkChildren = (node, out) => {
	for (const key of Object.keys(node)) {
		if (key.charCodeAt(0) === 95) continue; // "_" side tables
		walk(node[key], out);
	}
};

// Walks `fn` inside a scope of its own.
const scoped = (out, fn) => {
	out.scopes.push(new Map());
	fn();
	out.scopes.pop();
};

const resolve = (out, name) => {
	for (let i = out.scopes.length - 1; i >= 0; i--)
		if (out.scopes[i].has(name)) return out.scopes[i].get(name);
	return name;
};

// Declares `name` in the innermost scope (or at package level when there is
// none) and returns its key.
const declare = (out, name) => {
	if (name === "_" || !name) return name;
	const scope = out.scopes[out.scopes.length - 1];
	const key = scope ? { name } : name;
	scope?.set(name, key);
	out.bound.set(key, (out.bound.get(key) ?? 0) + 1);
	return key;
};

const store = (out, key, value) => {
	const values = out.stores.get(key) ?? [];
	values.push(value);
	out.stores.set(key, values);
};

// The value `stmt` gives its i-th target, null when one call gives several.
const valueAt = (stmt, i) =>
	stmt.rhs.length === stmt.lhs.length ? stmt.rhs[i] : null;

// A function's parameters, results and receiver, declared in the scope its
// body statements share.
const walkFunc = (node, out) => {
	scoped(out, () => {
		if (node.recvName) declare(out, node.recvName);
		for (const p of node.params ?? []) declare(out, p.name);
		for (const r of node.returnType?._namedReturns ?? []) declare(out, r.name);
		walk(node.body?.stmts, out);
	});
};

const WALKERS = {
	Block(node, out) {
		scoped(out, () => walk(node.stmts, out));
	},
	FuncDecl: walkFunc,
	MethodDecl: walkFunc,
	FuncLit: walkFunc,
	AssignStmt(node, out) {
		walkChildren(node, out);
		if (node.op !== "=") return;
		node.lhs.forEach((l, i) => {
			if (l?.kind === "Ident") store(out, out.keys.get(l), valueAt(node, i));
		});
	},
	DefineStmt(node, out) {
		walk(node.rhs, out);
		const scope = out.scopes[out.scopes.length - 1];
		node.lhs.forEach((l, i) => {
			if (l?.kind !== "Ident") return;
			// With a second name `:=` may redeclare a name this scope binds: an
			// assignment to that variable.
			if (node.lhs.length > 1 && scope?.has(l.name)) {
				out.keys.set(l, scope.get(l.name));
				store(out, scope.get(l.name), valueAt(node, i));
				return;
			}
			const key = declare(out, l.name);
			out.keys.set(l, key);
			if (valueAt(node, i)) out.defs.set(key, node.rhs[i]);
		});
	},
	UnaryExpr(node, out) {
		walkChildren(node, out);
		if (node.op === "&" && node.operand?.kind === "Ident")
			store(out, out.keys.get(node.operand), null);
	},
	VarDecl(node, out) {
		for (const d of node.decls ?? []) {
			walk(d.value, out);
			const keys = d.names.map((n) =>
				declare(out, typeof n === "string" ? n : n?.name),
			);
			out.specKeys.set(d, keys);
			if (!d.type && d.value?.length === d.names.length)
				keys.forEach((key, i) => {
					out.defs.set(key, d.value[i]);
				});
		}
	},
	IfStmt(node, out) {
		scoped(out, () => {
			walk(node.init, out);
			walk(node.cond, out);
			walk(node.body, out);
			walk(node.elseBody, out);
		});
	},
	ForStmt(node, out) {
		scoped(out, () => {
			walk(node.init, out);
			walk(node.cond, out);
			walk(node.post, out);
			walk(node.body, out);
		});
	},
	SwitchStmt(node, out) {
		scoped(out, () => {
			walk(node.init, out);
			walk(node.tag, out);
			for (const c of node.cases ?? [])
				scoped(out, () => {
					walk(c.list, out);
					walk(c.stmts, out);
				});
		});
	},
	TypeSwitchStmt(node, out) {
		scoped(out, () => {
			walk(node.init, out);
			walk(node.expr, out);
			for (const c of node.cases ?? [])
				scoped(out, () => {
					declare(out, node.assign);
					walk(c.stmts, out);
				});
		});
	},
};

// The Go func type of the `func` type `t` a `.d.ts` declares: the same
// signature, without the marks that make a call pass arguments through.
// A `.d.ts` call may leave optional arguments out; a Go call may not.
export function goFuncType(t) {
	const go = { ...t };
	delete go._hostFunc;
	delete go.minArgs;
	const plain = (p) => {
		if (!p?._hostAny) return p;
		const { _hostAny, ...rest } = p;
		return rest;
	};
	go.params = t.params.map(plain);
	return go;
}

// The value stored in the `i`th of `names` declared from `values`: its own
// value, or for `x, ok := a.(T)` the asserted value in x. Null when no single
// expression yields it (`a, b := f()`).
export function commaOkOperand(names, values, i) {
	if (names.length === values.length) return values[i];
	return i === 0 && values[0]?.kind === "TypeAssertExpr" ? values[0] : null;
}
