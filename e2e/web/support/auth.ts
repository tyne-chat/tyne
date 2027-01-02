import {expect, type Page, test} from './watched-test.js';

/** Opens the login page, which asks for the email first and for the password after Next. */
export async function openEmailSignIn(page: Page): Promise<void> {
	await page.goto('/login');
	await expect(page.locator('[data-flx="auth.flow.identifier-first.email-form"]')).toBeVisible({timeout: 15_000});
}

/** From the open login page: the email, Next, the password, Sign in, and into the app. */
export async function signInWithEmail(page: Page, email: string, password: string): Promise<void> {
	const emailForm = page.locator('[data-flx="auth.flow.identifier-first.email-form"]');
	await emailForm.locator('input[name="email"]').fill(email);
	await emailForm.locator('button[type="submit"]').click();

	const passwordForm = page.locator('[data-flx="auth.flow.identifier-first.password-form"]');
	await passwordForm.locator('input[name="password"]').fill(password, {timeout: 15_000});
	await passwordForm.locator('button[type="submit"]').click();

	await expect(page).toHaveURL(/.*channels.*/, {timeout: 20_000});
}

export async function loginAs(page: Page, email: string, password = 'TestPassword123!'): Promise<void> {
	await openEmailSignIn(page);
	await signInWithEmail(page, email, password);
}

export async function openUserSettings(page: Page): Promise<void> {
	// The layout is the project's, not whatever is on screen yet: isVisible() answers at once, so a
	// page still drawing its user area went down the phone path (tyne-chat/tyne#385).
	if (!test.info().project.use.isMobile) {
		// The settings button in the UserArea, bottom left.
		await page
			.locator('button[data-flx*="control-button.settings-click"], button[aria-label*="User Settings" i]')
			.first()
			.click();
		return;
	}

	// If on mobile inside a channel view, tap back button first to reveal mobile nav
	const backBtn = page.locator('button[aria-label*="Back" i], [data-flx*="back-button"]').first();
	if (
		await backBtn.waitFor({state: 'visible', timeout: 1_000}).then(
			() => true,
			() => false,
		)
	) {
		await backBtn.click();
	}

	// Mobile navigation: tap "You" in bottom nav, then tap the settings gear button
	const youBtn = page
		.locator('[data-flx*="mobile-bottom-nav.nav-button"], [data-flx*="mobile-bottom-nav"] button, button')
		.filter({hasText: /You/i})
		.first();
	if (
		await youBtn.waitFor({state: 'visible', timeout: 3_000}).then(
			() => true,
			() => false,
		)
	) {
		await youBtn.click();
		const mobileSettingsBtn = page
			.locator('[data-flx="app.you-page.settings-button"], button[aria-label*="Settings" i]')
			.first();
		await expect(mobileSettingsBtn).toBeVisible({timeout: 5_000});
		await mobileSettingsBtn.click();
		return;
	}

	// Fallback: click any visible settings button
	const fallbackBtn = page.locator('button[aria-label*="Settings" i]').first();
	await fallbackBtn.click();
}

export async function openPersonasSettings(page: Page): Promise<void> {
	await openUserSettings(page);
	// Find Personas tab in the settings list / sidebar
	const personasTab = page
		.locator('[data-flx*="sidebar-item"], [data-flx*="settings-item"], [data-flx*="tab-select"], button, div')
		.filter({hasText: /^Personas$/i})
		.first();
	await expect(personasTab).toBeVisible({timeout: 10_000});
	await personasTab.click();
}
