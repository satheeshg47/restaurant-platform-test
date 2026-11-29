import { test, expect } from '@playwright/test'

test('guest QR ordering does not prompt for or submit a PIN when protection is disabled', async ({ page }) => {
  const slug = 'pinless-guest'
  const token = 'A'.repeat(43)
  const sessionId = '11111111-1111-4111-8111-111111111111'
  const itemId = '22222222-2222-4222-8222-222222222222'
  let postedOrder: Record<string, unknown> | null = null

  await page.route(`**/api/restaurant/${slug}/guest/${token}/menu`, route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      restaurant: { display_name: 'PINless Bistro', currency_code: 'INR', default_language: 'en', accepting_orders: true, shared_table_pin_enabled: false },
      table: { id: '33333333-3333-4333-8333-333333333333', label: 'Table 1', table_type: 'dine_in' },
      session: { id: sessionId, status: 'open' },
      categories: [{ id: '44444444-4444-4444-8444-444444444444', name: 'Mains', items: [{
        id: itemId, name: 'Paneer Bowl', description: 'Fresh paneer', base_price_minor: 12000,
        food_type: 'veg', available: true, variants: [], addon_groups: [],
      }] }],
      items: [], variants: [], addon_groups: [], addons: [], item_addon_groups: [],
    }),
  }))

  await page.route(`**/api/restaurant/${slug}/guest/${token}/orders`, async route => {
    postedOrder = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ order: { id: '55555555-5555-4555-8555-555555555555', order_number: 1, status: 'new', total_minor: 12000 } }),
    })
  })

  await page.goto(`/r/${slug}/${token}`)
  await expect(page.locator('.guest-pin-card')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Enter your table PIN' })).toHaveCount(0)
  await page.getByRole('button', { name: 'ADD +' }).click()
  await page.getByRole('button', { name: 'Add to order' }).click()
  await page.locator('.guest-cart-bar').click()
  const placeOrder = page.getByRole('button', { name: /Place order/ })
  await expect(placeOrder).toBeEnabled()
  await placeOrder.click()
  await expect(page.getByText('ORDER PLACED')).toBeVisible()
  expect(postedOrder).not.toBeNull()
  expect(postedOrder).not.toHaveProperty('guest_pin')
})

test('owner quick access is exactly five visible, non-overlapping items on mobile and desktop', async ({ page }) => {
  await page.route('**/api/auth/session', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      authenticated: true,
      user: { id: 'owner-user', email: 'owner@example.test', login_id: 'demo-owner', is_admin: false, tenant_role: 'owner', memberships: [] },
    }),
  }))
  await page.route('**/api/owner/restaurants', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ restaurants: [{
      tenant_id: '66666666-6666-4666-8666-666666666666',
      tenant_name: 'Demo Bistro', tenant_slug: 'demo-bistro', tenant_status: 'active',
      role: 'owner', display_name: 'Demo Bistro', city: 'Bengaluru', state_name: 'Karnataka',
      currency_code: 'INR', timezone: 'Asia/Kolkata', accepting_orders: true,
    }] }),
  }))
  await page.route('**/api/owner/communications**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ conversations: [], announcements: [], groups: [] }),
  }))
  let savedSettings: Record<string, unknown> | null = null
  await page.route('**/api/restaurant/demo-bistro/settings', async route => {
    if (route.request().method() === 'PATCH') {
      savedSettings = route.request().postDataJSON() as Record<string, unknown>
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        settings: { ...(savedSettings || {}), display_name: 'Demo Bistro', shared_table_pin_enabled: true },
        daily_shared_table_pin: '123456',
      }) })
      return
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      settings: { display_name: 'Demo Bistro', currency_code: 'INR', timezone: 'Asia/Kolkata', default_language: 'en', tax_mode: 'none', tax_rate: 0, gst_rate: 5, tax_inclusive: false, accepting_orders: true, invoice_prefix: 'INV', shared_table_pin_enabled: false },
      daily_shared_table_pin: null,
    }) })
  })

  await page.goto('/owner')
  await page.getByRole('button', { name: 'Open restaurant workspace' }).click()
  const nav = page.getByRole('navigation', { name: 'Restaurant navigation' })
  await expect(nav).toBeVisible()
  const buttons = nav.locator('button')
  await expect(buttons).toHaveCount(5)
  expect(await buttons.allTextContents()).toEqual(['Menu', 'Tables', 'Kitchen', 'Reports', 'More'])

  const metrics = await buttons.evaluateAll(nodes => nodes.map(node => {
    const rect = node.getBoundingClientRect()
    const label = node.querySelector('span')
    const labelStyle = label ? getComputedStyle(label) : null
    return {
      left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
      width: rect.width, height: rect.height,
      labelHeight: label?.getBoundingClientRect().height || 0,
      labelWidth: label?.getBoundingClientRect().width || 0,
      labelScrollHeight: label?.scrollHeight || 0,
      labelScrollWidth: label?.scrollWidth || 0,
      iconCount: node.querySelectorAll('svg').length,
      whiteSpace: labelStyle?.whiteSpace || '',
    }
  }))
  expect(metrics.every(item => item.height >= 44 && item.width >= 44)).toBeTruthy()
  expect(metrics.every(item => item.labelScrollHeight <= item.labelHeight + 1 && item.labelScrollWidth <= item.labelWidth + 1 && item.iconCount === 1 && item.whiteSpace === 'nowrap')).toBeTruthy()
  for (let index = 1; index < metrics.length; index++) {
    expect(metrics[index].left).toBeGreaterThanOrEqual(metrics[index - 1].right - 1)
  }
  expect(await nav.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBeTruthy()
  expect(await nav.evaluate(node => getComputedStyle(node).position)).toBe('fixed')
  const navRect = await nav.boundingBox()
  expect(navRect).not.toBeNull()
  expect(navRect!.y + navRect!.height).toBeGreaterThanOrEqual((page.viewportSize()?.height || 0) - 1)

  await buttons.nth(4).click()
  await expect(page.getByRole('button', { name: 'Support inbox' })).toBeVisible()
  await expect(nav).toBeVisible()
  const navZ = Number(await nav.evaluate(node => getComputedStyle(node).zIndex))
  const drawer = page.locator('.owner-workspace-sidebar')
  const drawerZ = await drawer.evaluate(node => getComputedStyle(node).zIndex)
  if (drawerZ !== 'auto') expect(navZ).toBeGreaterThan(Number(drawerZ))
  const scrim = page.locator('.owner-workspace-scrim')
  if (await scrim.isVisible()) {
    const scrimZ = Number(await scrim.evaluate(node => getComputedStyle(node).zIndex))
    expect(navZ).toBeGreaterThan(scrimZ)
  }

  await page.locator('.owner-workspace-sidebar').getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('heading', { name: 'Restaurant settings' })).toBeVisible()
  const sharedPinToggle = page.getByRole('checkbox', { name: /Require one shared daily PIN for all tables/ })
  await expect(sharedPinToggle).not.toBeChecked()
  await sharedPinToggle.check()
  await page.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.locator('.restaurant-shared-daily-pin')).toHaveText('123456')
  expect(savedSettings?.shared_table_pin_enabled).toBe(true)
  await expect(page.getByText(/Same PIN across all tables.*rotates at midnight Asia\/Kolkata/)).toBeVisible()
})
