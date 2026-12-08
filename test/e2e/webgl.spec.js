import { expect, test } from "./helpers.js";

test.describe("WebGL2 Rotating 3D Cube Showcase", () => {
	test("canvas renders and runs continuous animation loop without errors", async ({
		page,
	}) => {
		await page.goto("/");

		const canvas = page.locator("#glcanvas");
		await expect(canvas).toBeVisible();

		// Verify canvas dimensions
		expect(await canvas.evaluate((el) => el.width)).toBe(600);
		expect(await canvas.evaluate((el) => el.height)).toBe(600);

		// Await two animation frames, then check the WebGL2 context is healthy.
		const glError = await page.evaluate(async () => {
			const gl = document.querySelector("#glcanvas").getContext("webgl2");
			if (!gl) return "no webgl2 context";
			const tick = () => new Promise((r) => requestAnimationFrame(r));
			await tick();
			await tick();
			return gl.getError();
		});
		expect(glError).toBe(0);
	});
});
