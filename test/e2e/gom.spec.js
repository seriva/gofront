import { expect, gotoApp, seedStorage, test } from "./helpers.js";
import { S } from "./selectors.js";

test.beforeEach(async ({ page }) => {
	await seedStorage(page);
	await gotoApp(page);
});

test("gom.Style injected a style tag into head", async ({ page }) => {
	const styleCount = await page.locator("head style").count();
	expect(styleCount).toBeGreaterThan(0);
});

test("high-badge absent when no urgent todos", async ({ page }) => {
	// gom uses gom.If — element is not rendered at all when no urgent todos
	const badge = page.locator(S.highBadge);
	await expect(badge).not.toBeVisible();
});

test("high-badge appears after adding urgent todo", async ({ page }) => {
	await page.locator(S.priorityBtn).click();
	await page.locator(S.input).fill("Critical fix");
	await page.locator(S.addBtn).click();
	await expect(page.locator(S.highBadge)).toContainText("urgent");
});

test("stats-bar renders as .stats-bar", async ({ page }) => {
	await expect(page.locator(".stats-bar")).toBeVisible();
});

test("sync status updates its text and class in place via gom.Effect", async ({
	page,
}) => {
	await page.locator(S.checkbox(1)).click();
	const sync = page.locator(S.syncStatus);
	await expect(sync).toContainText("Saved", { timeout: 5000 });
	await expect(sync).toHaveClass(/saved/);
	// Hold the element: a render() would replace it with a new one.
	const el = await sync.elementHandle();
	await expect
		.poll(
			() => el.evaluate((n) => [n.isConnected, n.textContent, n.className]),
			{ timeout: 5000 },
		)
		.toEqual([true, "", "sync-status"]);
});
