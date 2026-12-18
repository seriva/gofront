// The lone-surrogate UTF-8 encoding loop, shared by the JS runtime helper
// (`__u8enc`) and the WASM boundary glue (`${P}u8enc`): a lone surrogate
// U+DC80-U+DCFF — a raw byte from a \xNN escape — encodes as that single
// byte, everything else as UTF-8.  Each site keeps its own encoder setup and
// declaration form; `body` and `inner` are the indentation prefixes so the
// spliced text keeps each site's output bytes exactly as they were.

export function u8encLoop(body, inner) {
	return [
		`${body}const out = [];`,
		`${body}for (let i = 0; i < s.length; i++) {`,
		`${inner}const c = s.charCodeAt(i);`,
		`${inner}if (c >= 0xdc80 && c <= 0xdcff && !(i > 0 && (s.charCodeAt(i - 1) & 0xfc00) === 0xd800)) { out.push(c - 0xdc00); continue; }`,
		`${inner}const cp = s.codePointAt(i);`,
		`${inner}if (cp > 0xffff) i++;`,
		`${inner}for (const b of e.encode(String.fromCodePoint(cp))) out.push(b);`,
		`${body}}`,
		`${body}return Uint8Array.from(out);`,
	].join("\n");
}
