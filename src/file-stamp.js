// The state of a file as the caches key it: modification time, change time
// and size, or `missing`. The change time moves on a rewrite even when the
// modification time was set back, so a same-size edit is still an edit.

import { statSync } from "node:fs";

export function fileStamp(path) {
	try {
		const st = statSync(path);
		return `${st.mtimeMs}:${st.ctimeMs}:${st.size}`;
	} catch {
		return "missing";
	}
}
