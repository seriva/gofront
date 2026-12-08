// Harness fixture: async tests must never overlap, and a sync test registered
// between them runs only after the first async test settles.
import { assert, section, test } from "../../helpers.js";

const tick = () => new Promise((r) => setImmediate(r));
let running = 0;
const log = [];

section("harness async order");
test("async one", async () => {
	assert(++running === 1, "overlap in async one");
	log.push("one:start");
	await tick();
	await tick();
	log.push("one:end");
	running--;
});
test("sync between", () => {
	assert(running === 0, "sync test ran while an async test was running");
	assert(log.join() === "one:start,one:end", `order was ${log.join()}`);
	log.push("sync");
});
test("async two", async () => {
	assert(++running === 1, "overlap in async two");
	assert(log.join() === "one:start,one:end,sync", `order was ${log.join()}`);
	await tick();
	running--;
});
