import { test, expect } from '@playwright/test'
import { api, signIn, createContextPage, QA_CREDENTIALS } from '../demo-helpers'

test('Super Admin partner lead invite, self-onboarding and ZIP intake controls work on mobile and desktop', async ({ page, browser }, testInfo) => {
  const admin = await signIn(page, QA_CREDENTIALS.admin)
  expect(admin.is_admin).toBe(true)
  await page.goto('/')
  const viewport = testInfo.project.use.viewport as { width: number; height: number }
  const nav = async (label: string) => {
    if (viewport.width < 500) {
      const sidebar = page.locator('.sidebar')
      if (!(await sidebar.evaluate(element => element.classList.contains('sidebar-open')).catch(() => false))) {
        await page.getByRole('button', { name: 'Open navigation' }).click()
      }
      await expect(sidebar).toHaveClass(/sidebar-open/)
    }
    const item = page.locator('.sidebar nav .nav-item').filter({ hasText: label }).first()
    await item.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'nearest' }))
    await item.click({ force: viewport.width < 500 })
  }

  const unique = Date.now().toString()
  const sourceLead = {
    business_name: 'QA Partner Cafe ' + viewport.width + ' ' + unique,
    instagram_handle: 'qa.partner.' + viewport.width + '.' + unique,
    phone: '+919876543210',
    city: 'Bengaluru',
    outreach_channel: 'instagram',
    source_ref: 'playwright-' + viewport.width + '-' + unique,
  }
  const intake = await page.evaluate(async lead => {
    const response = await fetch('/api/integrations/partner-leads', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Partner-Secret': 'qa-partner-secret-only' },
      body: JSON.stringify(lead),
    })
    return { status: response.status, body: await response.json() }
  }, sourceLead)
  expect(intake.status, JSON.stringify(intake.body)).toBe(201)

  await nav('Partners')
  await expect(page.getByRole('heading', { name: 'Restaurant leads' })).toBeVisible()
  const leadCard = page.locator('.monitoring-event').filter({ hasText: sourceLead.business_name })
  await expect(leadCard).toBeVisible()
  await leadCard.getByRole('button', { name: 'Generate onboarding link' }).click()
  const linkText = await page.locator('.feature-note').filter({ hasText: 'One-time onboarding link' }).locator('p').innerText()
  const inviteToken = new URL(linkText.trim()).hash.slice('#token='.length)
  expect(inviteToken).toMatch(/^[A-Za-z0-9_-]{43}$/)

  await page.goto('/partner/onboarding#token=' + inviteToken)
  await expect(page.getByRole('heading', { name: 'Set up your restaurant' })).toBeVisible()
  const onboardingWidth = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, document: document.documentElement.scrollWidth }))
  expect(onboardingWidth.document).toBeLessThanOrEqual(onboardingWidth.viewport + 2)
  await page.getByLabel('Restaurant name').fill(sourceLead.business_name)
  await page.getByLabel('Legal name').fill(sourceLead.business_name + ' Foods LLP')
  const slug = 'qa-partner-' + viewport.width + '-' + Date.now()
  await page.getByLabel('Restaurant URL slug').fill(slug)
  await page.getByLabel('Owner email').fill('owner-' + viewport.width + '@qa.example')
  await page.getByLabel('City').fill('Bengaluru')
  await page.getByLabel('GSTIN (optional)').fill('29ABCDE1234F1Z5')
  await page.getByLabel('FSSAI licence number (optional)').fill('12345678901234')
  await page.getByLabel('Initial table count (1–30)').fill('2')
  await page.getByLabel(/Starter menu/).fill('Idli, 30, veg\nDosa, 50, veg')
  await page.getByRole('button', { name: 'Create restaurant workspace' }).click()
  await expect(page.getByRole('heading', { name: 'Restaurant profile created' })).toBeVisible({ timeout: 20000 })
  await expect(page.getByRole('link', { name: 'Continue to owner invitation' })).toBeVisible()
  await expect(page.locator('.signin-card ul li')).toHaveCount(2)
  await expect(page.locator('.signin-card ul li a').first()).toContainText('/r/')

  const ownerContext = await createContextPage(browser, viewport)
  await signIn(ownerContext.page, QA_CREDENTIALS.owner)
  expect((await api(ownerContext.page, 'GET', '/api/admin/partner-leads')).status).toBe(403)
  expect((await api(ownerContext.page, 'POST', '/api/admin/releases/upload', {})).status).toBe(403)
  await ownerContext.context.close()

  await page.goto('/')
  await expect(page.locator('.shell')).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, 0))
  await nav('Updates')
  await expect(page.getByRole('heading', { name: 'Upload application ZIP' })).toBeVisible()
  await page.getByLabel('Application ZIP package').setInputFiles({ name: 'sample.zip', mimeType: 'application/zip', buffer: Buffer.from('not-a-real-zip') })
  await page.getByRole('button', { name: 'Validate and upload ZIP' }).click()
  await expect(page.getByRole('status')).toContainText('Private R2 storage is not configured')
  await page.screenshot({ path: 'test-results/' + testInfo.project.name + '-partner-onboarding-and-zip-intake.png', fullPage: true })
})
