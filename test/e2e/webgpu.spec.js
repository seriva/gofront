import { expect, test } from "./helpers.js";

test.describe("WebGPU Showcase", () => {
	test("initializes canvas and reports WebGPU status without errors", async ({
		page,
	}) => {
		await page.goto("/");

		const canvas = page.locator("#gpucanvas");
		await expect(canvas).toBeVisible();
		expect(await canvas.evaluate((el) => el.width)).toBe(600);
		expect(await canvas.evaluate((el) => el.height)).toBe(600);

		const status = page.locator("#gpu-status");
		await expect(status).toHaveText(/^(Running|WebGPU unavailable)/, {
			timeout: 3000,
		});
	});
});
