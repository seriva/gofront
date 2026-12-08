// Harness fixture: two async tests that each yield one event-loop turn, burn
// 150 ms of CPU, and yield again so a due timer can fire. Each timeout must
// start when its own test starts.
import { test } from "../../helpers.js";

const tick = () => new Promise((r) => setImmediate(r));
const busy = async () => {
	await tick();
	const end = Date.now() + 150;
	while (Date.now() < end) {}
	await tick();
};
test("busy one", busy);
test("busy two", busy);
