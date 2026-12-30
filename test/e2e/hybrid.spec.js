import { expect, test } from "./helpers.js";

// example/hybrid — a `//gofront:target wasm` particle simulation whose
// `gofront/shared` buffers are rendered to a canvas from the JS side.

test.describe("Hybrid JS + WasmGC particle example", () => {
	test("loads app.wasm, renders particles and reacts to controls", async ({
		page,
	}) => {
		await page.goto("/");

		const canvas = page.locator("#sim");
		await expect(canvas).toBeVisible();
		await expect(page.locator("#live-count")).toHaveText("2048");
		await expect(page.locator("#config-name")).toHaveText("standard");

		// The simulation runs a few frames and paints onto the canvas, and the
		// signal-bound FPS span updates in place without replacing the element.
		const fpsEl = await page.locator("#fps").elementHandle();
		await expect
			.poll(
				() =>
					fpsEl.evaluate((n) => [
						n.isConnected,
						/^\d+ fps$/.test(n.textContent),
					]),
				{ timeout: 3000 },
			)
			.toEqual([true, true]);
		const painted = await canvas.evaluate((el) => {
			const data = el
				.getContext("2d")
				.getImageData(0, 0, el.width, el.height).data;
			let lit = 0;
			for (let i = 0; i < data.length; i += 4) {
				if (data[i + 2] > 150) lit++; // particle blue channel
			}
			return lit;
		});
		expect(painted).toBeGreaterThan(100);

		// Changing the particle count re-seeds the wasm buffers.
		await page.locator('[data-action="count"][data-count="512"]').click();
		await expect(page.locator("#live-count")).toHaveText("512");
		await expect(
			page.locator('[data-action="count"][data-count="512"]'),
		).toHaveClass(/active/);

		const pauseBtn = page.locator('[data-action="pause"]');
		const pauseEl = await pauseBtn.elementHandle();
		await pauseBtn.click();
		await expect(pauseBtn).toHaveText("Resume");
		// Pause button text is driven by gom.NewComputed and updates in place.
		expect(await pauseEl.evaluate((n) => n.isConnected)).toBe(true);
	});
});
