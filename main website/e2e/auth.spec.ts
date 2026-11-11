import { expect, test } from '@playwright/test'

/**
 * Authentication.
 *
 * The API was working long before these pages existed, and nothing caught that
 * every "Sign in" link in the navigation pointed at a 404. These tests assert
 * the pages exist and that the journey completes, not just that the endpoint
 * returns 200.
 */

const PRODUCER = { email: 'novasound@demo.roro.example', password: 'RoroDemo!2026' }

test.describe('authentication', () => {
  // Each test starts signed out. Without this, a test that signs in leaves a
  // session behind and /signin redirects away before the next test can use it.
  test.beforeEach(async ({ context }) => {
    await context.clearCookies()
  })

  test('every auth route the app links to actually exists', async ({ page }) => {
    for (const path of ['/signin', '/signup', '/forgot-password', '/verify-email']) {
      const response = await page.goto(path)
      expect(response?.status(), `${path} should render`).toBe(200)
    }
  })

  test('the navigation sign-in link resolves', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('link', { name: 'Sign in' }).first().click()
    await expect(page).toHaveURL(/\/signin/)
    await expect(page.getByRole('heading', { name: /Sign in to Roro/i })).toBeVisible()
  })

  test('a producer can sign in and reach their dashboard', async ({ page }) => {
    await page.goto('/signin')

    await page.getByLabel('Email').fill(PRODUCER.email)
    await page.getByLabel('Password').fill(PRODUCER.password)
    await page.getByRole('button', { name: 'Sign in' }).click()

    // Landing back on a page that knows who you are is the real assertion.
    await expect(page.getByRole('button', { name: /^Account menu for/ })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('link', { name: 'Sign in' })).toHaveCount(0)

    await page.goto('/app/dashboard')
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
    // A signed-in producer must not be told to sign in.
    await expect(page.getByText('Sign in to see your dashboard')).toHaveCount(0)
  })

  test('wrong credentials are refused without revealing whether the account exists', async ({ page }) => {
    await page.goto('/signin')
    await page.getByLabel('Email').fill(PRODUCER.email)
    await page.getByLabel('Password').fill('definitely-the-wrong-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    const alert = page.getByRole('alert')
    await expect(alert).toBeVisible()
    const knownAccountMessage = (await alert.textContent())?.trim() ?? ''

    await page.goto('/signin')
    await page.getByLabel('Email').fill('nobody-has-this-address@demo.roro.example')
    await page.getByLabel('Password').fill('definitely-the-wrong-password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    const unknownAccountMessage = (await page.getByRole('alert').textContent())?.trim() ?? ''

    // Different wording for a known versus unknown address is an account
    // enumeration oracle, so the two must be identical.
    expect(unknownAccountMessage).toBe(knownAccountMessage)
    await expect(page.getByRole('button', { name: /^Account menu for/ })).toHaveCount(0)
  })

  test('signin does not follow an off-site redirect target', async ({ page }) => {
    await page.goto('/signin?next=https://example.com/phish')
    await page.getByLabel('Email').fill(PRODUCER.email)
    await page.getByLabel('Password').fill(PRODUCER.password)
    await page.getByRole('button', { name: 'Sign in' }).click()

    await expect(page.getByRole('button', { name: /^Account menu for/ })).toBeVisible({ timeout: 15_000 })
    expect(new URL(page.url()).host).toBe(new URL(page.url()).host)
    expect(page.url()).not.toContain('example.com')
  })
})

test.describe('account menu', () => {
  test.beforeEach(async ({ context }) => {
    await context.clearCookies()
  })

  test('exposes account destinations and signs the user out', async ({ page }) => {
    await page.goto('/signin')
    await page.getByLabel('Email').fill(PRODUCER.email)
    await page.getByLabel('Password').fill(PRODUCER.password)
    await page.getByRole('button', { name: 'Sign in' }).click()

    const trigger = page.getByRole('button', { name: /^Account menu for/ })
    await expect(trigger).toBeVisible({ timeout: 15_000 })
    await trigger.click()

    const menu = page.getByRole('menu', { name: 'Account' })
    await expect(menu).toBeVisible()
    for (const label of ['Your profile', 'Library', 'Orders', 'Dashboard', 'Settings']) {
      await expect(menu.getByRole('menuitem', { name: label })).toBeVisible()
    }

    // Check every destination before signing out — a menu is a promise about
    // what the app can do, and a link here that 404s is worse than no link.
    for (const path of ['/app/library', '/app/projects', '/app/orders', '/app/notifications', '/app/dashboard', '/app/dashboard/sales', '/app/settings', '/search']) {
      const response = await page.goto(path)
      expect(response?.status(), path + ' should render').toBe(200)
    }

    await page.goto('/')
    await page.getByRole('button', { name: /^Account menu for/ }).click()
    await page.getByRole('menu', { name: 'Account' }).getByRole('menuitem', { name: 'Sign out' }).click()

    // Signed out means the session is actually gone, not just the menu closed.
    await expect(page.getByRole('link', { name: 'Sign in' }).first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('button', { name: /^Account menu for/ })).toHaveCount(0)
  })

})
