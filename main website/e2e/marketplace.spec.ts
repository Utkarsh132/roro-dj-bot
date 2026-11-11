import { expect, test } from '@playwright/test'

/**
 * Marketplace browsing.
 *
 * These assert against the seeded catalogue, so they check structure and
 * behaviour rather than exact titles — re-seeding with a different
 * SEED_RANDOM_SEED must not break them.
 */

test.describe('marketplace', () => {
  test('home page shows real catalogue counts and trending beats', async ({ page }) => {
    await page.goto('/')

    // Asserts the heading exists and is non-empty rather than its wording:
    // marketing copy changes, and a test that fails on a reworded headline is
    // reporting a copy edit as a broken page.
    const heading = page.getByRole('heading', { level: 1 })
    await expect(heading).toBeVisible()
    expect((await heading.textContent())?.trim().length ?? 0).toBeGreaterThan(10)

    // The stat tiles are counted from the database; a zero here would mean the
    // page rendered without data, which is a genuine failure rather than noise.
    await expect(page.locator('dd').first()).not.toHaveText('0')

    await expect(page.getByRole('heading', { name: 'Trending now' })).toBeVisible()
    await expect(page.locator('article').first()).toBeVisible()
  })

  test('beats grid renders cards with a licence entry point', async ({ page }) => {
    await page.goto('/beats')

    const cards = page.locator('article')
    await expect(cards.first()).toBeVisible()
    expect(await cards.count()).toBeGreaterThan(1)

    // A beat with no purchasable tier should not be in the marketplace at all.
    await expect(
      cards.first().getByRole('link', { name: /License|licence options/i }),
    ).toBeVisible()
  })

  test('genre filter is URL-driven and therefore shareable', async ({ page }) => {
    await page.goto('/beats')

    await page.locator('a[href*="genre="]').first().click()
    await expect(page).toHaveURL(/genre=/)

    // Reloading the filtered URL must reproduce the same view.
    await page.reload()
    await expect(page).toHaveURL(/genre=/)
    await expect(page.locator('article').first()).toBeVisible()
  })

  test('sort changes the URL and keeps results', async ({ page }) => {
    await page.goto('/beats')
    await page.getByRole('link', { name: 'Newest', exact: true }).click()
    await expect(page).toHaveURL(/sort=newest/)
    await expect(page.locator('article').first()).toBeVisible()
  })

  test('beat detail states licence limits honestly', async ({ page }) => {
    await page.goto('/beats')
    await page.locator('article').first().getByRole('link').first().click()

    await expect(page).toHaveURL(/\/beats\/[a-z0-9-]+$/)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

    // "Unlimited" and "Not permitted" are different statements about the deal;
    // rendering an uncapped tier as 0 would misstate it.
    await expect(page.locator('body')).toContainText(/Unlimited|Not permitted/)
  })

  test('a missing beat returns 404 rather than an empty shell', async ({ page }) => {
    const response = await page.goto('/beats/this-track-does-not-exist')
    expect(response?.status()).toBe(404)
  })

  test('producer storefront lists catalogue and services', async ({ page }) => {
    await page.goto('/u/novasound')
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Nova Sound')
    await expect(page.locator('body')).toContainText(/Beats|Services/)
  })

  test('a missing handle returns 404', async ({ page }) => {
    const response = await page.goto('/u/definitelynotarealhandle')
    expect(response?.status()).toBe(404)
  })
})
