import { expect, test } from '@playwright/test';

test('serves the foundation page and reports the deployed commit', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'WPR Drafting' })).toBeVisible();
  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);

  // Background workers report ready a moment after the server starts listening.
  await expect.poll(async () => (await request.get('/health/ready')).status()).toBe(200);
  const ready = await request.get('/health/ready');
  expect(await ready.json()).toMatchObject({
    status: 'ready',
    commit: process.env.RELEASE_COMMIT ?? 'local-test',
    checks: { database: 'ready' },
  });
});
