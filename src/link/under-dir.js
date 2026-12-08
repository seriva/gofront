// The one rule the test hooks use to find what a compile cached for a
// directory: a key belongs to `dir` when it is `dir`, a path below it, or a
// package-unit key (`<dir>\0…`) for it.  `/tmp/x-ab` never matches `/tmp/x-abc`.
// Keys are compared by their resolved path, so an entry a relative
// `stdlibRoot` left behind matches too.  The bundled stdlib's key ("") never
// matches.

import { resolve, sep } from "node:path";

export function underDir(dir) {
	const base = resolve(dir);
	const below = base.endsWith(sep) ? base : base + sep;
	return (key) => {
		if (key === "") return false;
		const nul = key.indexOf("\0");
		const path = resolve(nul < 0 ? key : key.slice(0, nul));
		return path === base || path.startsWith(below);
	};
}
