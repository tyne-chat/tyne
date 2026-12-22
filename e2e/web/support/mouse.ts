import {expect, type Locator, type Page} from '@playwright/test';

// Points at `target` until `shown` appears, moving as a hand does. hover() is a single mouse event,
// and since upstream 95eb400dd1 a reaction's tooltip starts listening for the mouse only once it has
// arrived, so it opens at the next movement.
export async function pointAt(page: Page, target: Locator, shown: Locator): Promise<void> {
	await target.hover();
	let nudge = 0;
	await expect(async () => {
		const box = await target.boundingBox();
		if (box === null) {
			throw new Error('Nothing to point at');
		}
		nudge = nudge === 1 ? 2 : 1;
		await page.mouse.move(box.x + box.width / 2 + nudge, box.y + box.height / 2);
		await expect(shown).toBeVisible({timeout: 2_000});
	}).toPass({timeout: 10_000});
}
