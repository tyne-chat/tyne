import {FluxerApiClient} from '../../api-helpers/client.js';
import {openEmailSignIn, signInWithEmail} from '../support/auth.js';
import {expect, test} from '../support/watched-test.js';

test.describe('Authentication Flows', () => {
	const baseURL = process.env.E2E_BASE_URL || 'http://localhost:9188';

	test('login page loads and displays brand elements', async ({page}) => {
		await openEmailSignIn(page);
		await expect(page).toHaveTitle(/Tyne|Fluxer|Sign In|Log In/i);
		// The email comes first; the password is asked for once the server knows the account.
		await expect(page.locator('input[name="email"]')).toBeVisible();
		await expect(page.getByRole('button', {name: 'Next', exact: true})).toBeVisible();
		await expect(page.locator('input[name="password"]')).toHaveCount(0);
	});

	test('user can log in with valid credentials and reach app shell', async ({page}) => {
		// Generate a dedicated user via API client for clean login test
		const timestamp = Date.now().toString().slice(-6);
		const client = new FluxerApiClient(baseURL);
		const email = `e2e_login_${timestamp}@test.local`;
		const password = 'TestPassword123!';
		const username = `login_${timestamp}`;

		await client.register({
			username,
			email,
			password,
			global_name: 'Login Tester',
		});

		await openEmailSignIn(page);

		await signInWithEmail(page, email, password);

		// Verify redirect to authenticated app shell (/channels/@me or main navigation)
		await expect(page).toHaveURL(/.*channels.*/);
	});
});
