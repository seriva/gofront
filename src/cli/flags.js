// One flag-spec parser for every gofront command: unknown flags and missing
// values are usage errors with Go's wording, instead of being silently
// ignored.
//
// parseFlags(argv, spec) follows Go's flag rules:
//   - `-name` and `--name` name the same flag; one or two dashes both work.
//   - `-name=value` / `--name=value` give the value inline (everything after
//     the first `=`); a value flag without `=` takes the next argument, even
//     when that argument looks like a flag.
//   - `--` ends flag parsing: everything after it is positional. A lone `-`
//     is a positional argument.
//   - An undefined flag, or a value flag left without its value, throws a
//     UsageError: `flag provided but not defined: -x` and `flag needs an
//     argument: -o`, with the name exactly as written (no dashes).
//
// Spec entries are `{ name, alias, takesValue, repeat }`:
//   name       the canonical spelling without dashes; the key in `flags`
//              (aliases share it, so one flag has one key).
//   alias      one alternative spelling, or an array of them (e.g. "p",
//              ["o", "out"]); every spelling binds the same entry.
//   takesValue true when the flag consumes a value argument (default false:
//              a boolean flag is either absent or true).
//   repeat     true collects every occurrence into an array under `name`.

/** A command-line usage error: the message is printed to stderr, exit code 2. */
export class UsageError extends Error {
	constructor(message) {
		super(message);
		this.name = "UsageError";
	}
}

// Every spelling of every spec entry maps to its entry.
function flagIndex(spec) {
	const byName = new Map();
	for (const entry of spec) {
		byName.set(entry.name, entry);
		for (const alias of [].concat(entry.alias ?? [])) {
			byName.set(alias, entry);
		}
	}
	return byName;
}

// Splits `-name`, `--name`, `-name=value` or `--name=value` into the name as
// written and the inline value (null when there is none).
function splitFlag(arg) {
	const body = arg.startsWith("--") ? arg.slice(2) : arg.slice(1);
	if (body === "" || body.startsWith("-") || body.startsWith("=")) {
		throw new UsageError(`bad flag syntax: ${arg}`);
	}
	const eq = body.indexOf("=");
	return eq === -1
		? { name: body, inline: null }
		: { name: body.slice(0, eq), inline: body.slice(eq + 1) };
}

// Stores one occurrence: a plain flag keeps its last value, a repeat flag
// collects every occurrence into an array.
function record(flags, entry, value) {
	if (!entry.repeat) {
		flags[entry.name] = value;
		return;
	}
	if (flags[entry.name] === undefined) flags[entry.name] = [];
	flags[entry.name].push(value);
}

export function parseFlags(argv, spec) {
	const byName = flagIndex(spec);
	const flags = {};
	const positionals = [];
	let endOfFlags = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (!endOfFlags && arg === "--") {
			endOfFlags = true;
			continue;
		}
		if (endOfFlags || arg === "-" || !arg.startsWith("-")) {
			positionals.push(arg);
			continue;
		}
		const { name, inline } = splitFlag(arg);
		const entry = byName.get(name);
		if (!entry) {
			throw new UsageError(`flag provided but not defined: -${name}`);
		}
		if (!entry.takesValue) {
			// A boolean flag takes no value; `--x=v` is not a valid spelling.
			if (inline !== null) {
				throw new UsageError(`bad flag syntax: ${arg}`);
			}
			record(flags, entry, true);
			continue;
		}
		let value = inline;
		if (value === null) {
			if (i + 1 >= argv.length) {
				throw new UsageError(`flag needs an argument: -${name}`);
			}
			value = argv[++i];
		}
		record(flags, entry, value);
	}
	return { flags, positionals };
}
