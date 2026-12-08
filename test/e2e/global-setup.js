import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chromium } from "@playwright/test";

export default function () {
	execSync("npm run build", {
		stdio: "inherit",
	});
	if (existsSync(chromium.executablePath())) return;
	try {
		execSync("npx playwright install chromium", {
			stdio: "inherit",
		});
	} catch {
		// Ignore if offline and browser is already present
	}
}
