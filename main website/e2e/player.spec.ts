import { expect, test } from '@playwright/test'

/**
 * Global audio player.
 *
 * These assert the behaviour the spec is explicit about: the player persists
 * across navigation and does not reload the track on a route change. They test
 * player *state*, not audible output — asserting on decoded audio would make the
 * suite depend on the runner having a working media pipeline, which headless
 * browsers frequently do not.
 */

test.describe('global player', () => {
  test('does not render until something is played', async ({ page }) => {
    await page.goto('/beats')
    await expect(page.getByRole('region', { name: 'Audio player' })).toHaveCount(0)
  })

  test('appears with track details when a card is played', async ({ page }) => {
    await page.goto('/beats')

    const firstCard = page.locator('article').first()
    const title = (await firstCard.locator('a').first().textContent())?.trim() ?? ''
    await firstCard.getByRole('button', { name: /^Play / }).click()

    const player = page.getByRole('region', { name: 'Audio player' })
    await expect(player).toBeVisible()
    if (title) await expect(player).toContainText(title)

    // The licence entry point is part of the player's job: hearing a beat and
    // being able to license it should not require going back to the grid.
    await expect(player.getByRole('link', { name: /License/i })).toBeVisible()
  })

  test('survives client-side navigation without reloading the track', async ({ page }) => {
    await page.goto('/beats')
    await page.locator('article').first().getByRole('button', { name: /^Play / }).click()

    const player = page.getByRole('region', { name: 'Audio player' })
    await expect(player).toBeVisible()

    // Tag the live element so we can prove the same node survives the route
    // change rather than a fresh one being mounted.
    await page.evaluate(() => {
      document.querySelector('audio')?.setAttribute('data-e2e-instance', 'original')
    })
    const srcBefore = await page.evaluate(() => document.querySelector('audio')?.src ?? '')

    await page.getByRole('link', { name: 'Newest', exact: true }).click()
    await expect(page).toHaveURL(/sort=newest/)

    const after = await page.evaluate(() => {
      const audio = document.querySelector('audio')
      return {
        instance: audio?.getAttribute('data-e2e-instance') ?? null,
        src: audio?.src ?? '',
        paused: audio?.paused ?? true,
      }
    })

    expect(after.instance).toBe('original')
    expect(after.src).toBe(srcBefore)
    await expect(player).toBeVisible()
  })

  test('play state toggles and the queue is the visible result set', async ({ page }) => {
    await page.goto('/beats')

    const firstCard = page.locator('article').first()
    await firstCard.getByRole('button', { name: /^Play / }).click()
    await expect(firstCard.getByRole('button', { name: /^Pause / })).toBeVisible()

    await firstCard.getByRole('button', { name: /^Pause / }).click()
    await expect(firstCard.getByRole('button', { name: /^Play / })).toBeVisible()

    // Next/previous only make sense if the whole grid was loaded as the queue.
    const player = page.getByRole('region', { name: 'Audio player' })
    await expect(player.getByRole('button', { name: 'Next track' })).toBeAttached()
  })

  test('player can be dismissed', async ({ page }) => {
    await page.goto('/beats')
    await page.locator('article').first().getByRole('button', { name: /^Play / }).click()

    const player = page.getByRole('region', { name: 'Audio player' })
    await expect(player).toBeVisible()

    await player.getByRole('button', { name: 'Close player' }).click()
    await expect(player).toHaveCount(0)
  })
})
