import { authenticateAdmin, authenticateIdentity } from './auth.ts'
import { handleRestaurantMenuRoutes } from './menu.ts'
import { handleOrderOperations } from './order-operations.ts'
import { handleRestaurantFinance } from './restaurant-finance.ts'
import { handleGuestReviewRoutes, handleRestaurantReviewRoutes } from './restaurant-reviews.ts'
import { handleRestaurantDataExport } from './restaurant-export.ts'
import { handleGuestOrder } from './guest-orders.ts'
import { handleGuestLifecycle } from './guest-lifecycle.ts'
import { dailySharedGuestPin, hashGuestPin, verifyGuestSessionPin } from './guest-session-security.ts'
import type { Env, Identity } from './types.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const QR_TOKEN = /^[A-Za-z0-9_-]{43}$/
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/
const FSSAI = /^\d{14}$/

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } })
}

function fail(status: number, code: string): never {
  throw Object.assign(new Error(code), { status })
}

function errorResponse(error: unknown, fallback: string): Response {
  const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 500
  const code = error instanceof Error && status < 500 ? error.message : fallback
  return json(status, { error: code })
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const declared = Number(request.headers.get('Content-Length') || 0)
  if (declared > 8192) fail(413, 'payload_too_large')
  const raw = await request.text()
  if (new TextEncoder().encode(raw).byteLength > 8192) fail(413, 'payload_too_large')
  try {
    const body: unknown = JSON.parse(raw)
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'invalid_json')
    return body as Record<string, unknown>
  } catch (error) {
    if (error && typeof error === 'object' && 'status' in error) throw error
    fail(400, 'invalid_json')
  }
}

function parseJson(value: unknown, fallback: unknown = {}) {
  if (typeof value !== 'string') return fallback
  try { return JSON.parse(value) } catch { return fallback }
}

function base64url(bytes: Uint8Array): string {
  let binary = ''
  bytes.forEach(byte => { binary += String.fromCharCode(byte) })
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

async function sha256(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

interface TenantActor {
  tenantId: string
  userId: string
  staffId: string | null
  role: string
}

async function resolveTenant(env: Env, slug: string): Promise<string> {
  const tenant = await env.DB.prepare(
    "SELECT id FROM tenants WHERE slug=? AND status='active' LIMIT 1",
  ).bind(slug).first<{ id: string }>()
  if (!tenant) fail(404, 'restaurant_not_found')
  return tenant.id
}

async function authenticateTenant(env: Env, tenantId: string, identity: Identity): Promise<TenantActor> {
  const enabled = await env.DB.prepare(
    `SELECT 1 AS enabled FROM tenant_applications ta
     JOIN applications a ON a.id=ta.application_id
     WHERE ta.tenant_id=? AND ta.status='active' AND a.app_key='restaurant' AND a.status='active' LIMIT 1`,
  ).bind(tenantId).first()
  if (!enabled) fail(403, 'restaurant_application_not_enabled')

  const row = await env.DB.prepare(
    `SELECT pu.id AS user_id,tm.role AS membership_role,
       rs.id AS staff_id,rs.role AS staff_role
     FROM platform_users pu
     JOIN tenant_memberships tm ON tm.user_id=pu.id
     LEFT JOIN restaurant_staff rs ON rs.tenant_id=tm.tenant_id AND rs.user_id=pu.id AND rs.active=1
     WHERE pu.auth_provider=? AND pu.auth_subject=? AND tm.tenant_id=? AND tm.status='active'
     LIMIT 1`,
  ).bind(identity.issuer, identity.subject, tenantId).first<{
    user_id: string; membership_role: string; staff_id: string | null; staff_role: string | null
  }>()
  if (!row) fail(403, 'restaurant_membership_required')
  if (row.membership_role === 'owner' || row.membership_role === 'admin') {
    return { tenantId, userId: row.user_id, staffId: row.staff_id, role: 'owner' }
  }
  if (row.membership_role === 'staff' && row.staff_id && row.staff_role) {
    return { tenantId, userId: row.user_id, staffId: row.staff_id, role: row.staff_role }
  }
  fail(403, 'restaurant_role_forbidden')
}

function requireRole(actor: TenantActor, allowed: string[]) {
  if (!allowed.includes(actor.role)) fail(403, 'restaurant_role_forbidden')
}

async function loadMenu(env: Env, tenantId: string) {
  const [profile, categories, items, variants, addonGroups, addons, itemAddonGroups] = await Promise.all([
    env.DB.prepare(
      `SELECT display_name,currency_code,timezone,default_language,tax_mode,tax_rate,gst_rate,
        tax_inclusive,accepting_orders,shared_table_pin_enabled,legal_name,gstin,address_line1,address_line2,city,state_name,state_code,postal_code,invoice_prefix
       FROM restaurant_profiles WHERE tenant_id=?`,
    ).bind(tenantId).first<Record<string, unknown>>(),
    env.DB.prepare('SELECT * FROM restaurant_menu_categories WHERE tenant_id=? ORDER BY sort_order,name').bind(tenantId).all<Record<string, unknown>>(),
    env.DB.prepare('SELECT * FROM restaurant_menu_items WHERE tenant_id=? ORDER BY category_id,sort_order,name').bind(tenantId).all<Record<string, unknown>>(),
    env.DB.prepare('SELECT * FROM restaurant_menu_variants WHERE tenant_id=? ORDER BY item_id,sort_order,name').bind(tenantId).all<Record<string, unknown>>(),
    env.DB.prepare('SELECT * FROM restaurant_addon_groups WHERE tenant_id=? ORDER BY sort_order,name').bind(tenantId).all<Record<string, unknown>>(),
    env.DB.prepare('SELECT * FROM restaurant_addons WHERE tenant_id=? ORDER BY group_id,sort_order,name').bind(tenantId).all<Record<string, unknown>>(),
    env.DB.prepare('SELECT * FROM restaurant_item_addon_groups WHERE tenant_id=? ORDER BY item_id,group_id').bind(tenantId).all<Record<string, unknown>>(),
  ])
  const parseRows = (rows: Record<string, unknown>[], columns: string[]) => rows.map(row => {
    const output = { ...row }
    for (const column of columns) output[column] = parseJson(output[column])
    return output
  })
  return {
    restaurant: profile ? { ...profile, tax_inclusive: Boolean(profile.tax_inclusive), accepting_orders: Boolean(profile.accepting_orders), shared_table_pin_enabled: Boolean(profile.shared_table_pin_enabled) } : null,
    categories: parseRows(categories.results, ['name','schedule']),
    items: parseRows(items.results, ['name','description','schedule']),
    variants: parseRows(variants.results, ['name']),
    addon_groups: parseRows(addonGroups.results, ['name']),
    addons: parseRows(addons.results, ['name']),
    item_addon_groups: itemAddonGroups.results,
  }
}

async function handleGuestMenu(env: Env, tenantId: string, token: string): Promise<Response> {
  if (!QR_TOKEN.test(token)) return json(404, { error: 'qr_not_found' })
  try {
    const hash = await sha256(token)
    const table = await env.DB.prepare(
      'SELECT id,label,table_type FROM restaurant_tables WHERE tenant_id=? AND public_token_hash=? AND active=1 LIMIT 1',
    ).bind(tenantId, hash).first<Record<string, unknown>>()
    if (!table) return json(404, { error: 'qr_not_found' })
    const [menu, session] = await Promise.all([
      loadMenu(env, tenantId),
      env.DB.prepare(
        "SELECT id,status,guest_pin_expires_at FROM restaurant_table_sessions WHERE tenant_id=? AND table_id=? AND status='open' LIMIT 1",
      ).bind(tenantId, table.id).first(),
    ])
    const categories = menu.categories.filter(row => Boolean(row.active))
    const categoryIds = new Set(categories.map(row => String(row.id)))
    const items = menu.items.filter(row => Boolean(row.active) && categoryIds.has(String(row.category_id)))
    const itemIds = new Set(items.map(row => String(row.id)))
    const addon_groups = menu.addon_groups.filter(row => Boolean(row.active))
    const groupIds = new Set(addon_groups.map(row => String(row.id)))
    const variants = menu.variants.filter(row => Boolean(row.active) && itemIds.has(String(row.item_id)))
    const addons = menu.addons.filter(row => Boolean(row.active) && groupIds.has(String(row.group_id)))
    const item_addon_groups = menu.item_addon_groups.filter(row => itemIds.has(String(row.item_id)) && groupIds.has(String(row.group_id)))
    // The guest app renders items nested under each category. Build that public
    // menu shape here so a valid table QR never opens an empty category list.
    const guestCategories = categories.map(category => ({
      ...category,
      items: items.filter(item => String(item.category_id) === String(category.id)).map(item => ({
        ...item,
        variants: variants.filter(variant => String(variant.item_id) === String(item.id)),
        addon_groups: item_addon_groups
          .filter(link => String(link.item_id) === String(item.id))
          .map(link => {
            const group = addon_groups.find(candidate => String(candidate.id) === String(link.group_id))
            return group ? {
              ...group,
              addons: addons.filter(addon => String(addon.group_id) === String(group.id)),
            } : null
          })
          .filter(Boolean),
      })),
    }))
    return json(200, { table, session: session ?? null, ...menu, categories: guestCategories, items, variants, addon_groups, addons, item_addon_groups })
  } catch { return json(500, { error: 'restaurant_menu_unavailable' }) }
}

function normalizeSettings(profile: Record<string, unknown>) {
  return {
    ...profile,
    tax_inclusive: Boolean(profile.tax_inclusive),
    accepting_orders: Boolean(profile.accepting_orders),
    shared_table_pin_enabled: Boolean(profile.shared_table_pin_enabled),
  }
}

async function handleSettings(request: Request, env: Env, actor: TenantActor): Promise<Response> {
  requireRole(actor, ['owner','manager'])
  if (request.method === 'GET') {
    const row = await env.DB.prepare(
      `SELECT display_name,currency_code,timezone,default_language,tax_mode,tax_rate,gst_rate,
        tax_inclusive,accepting_orders,shared_table_pin_enabled,legal_name,gstin,fssai_license_no,address_line1,address_line2,city,state_name,state_code,postal_code,invoice_prefix
       FROM restaurant_profiles WHERE tenant_id=?`,
    ).bind(actor.tenantId).first<Record<string, unknown>>()
    if (!row) fail(404, 'restaurant_profile_not_configured')
    return json(200, { settings: normalizeSettings(row), daily_shared_table_pin: Boolean(row.shared_table_pin_enabled) ? await dailySharedGuestPin(env, actor.tenantId, String(row.timezone || 'Asia/Kolkata')) : null })
  }
  if (request.method !== 'PATCH') return json(405, { error: 'method_not_allowed' })
  const body = await readBody(request)
  const allowed = new Set(['display_name','currency_code','timezone','default_language','tax_mode','tax_rate','gst_rate','tax_inclusive','accepting_orders','shared_table_pin_enabled','legal_name','gstin','fssai_license_no','address_line1','address_line2','city','state_name','state_code','postal_code','invoice_prefix'])
  if (!Object.keys(body).length || Object.keys(body).some(key => !allowed.has(key))) fail(400, 'invalid_settings')
  const current = await env.DB.prepare('SELECT * FROM restaurant_profiles WHERE tenant_id=?').bind(actor.tenantId).first<Record<string, unknown>>()
  if (!current) fail(404, 'restaurant_profile_not_configured')
  const merged: Record<string, unknown> = { ...current, ...body }
  if (typeof merged.display_name !== 'string' || !merged.display_name.trim() || merged.display_name.trim().length > 160) fail(400, 'invalid_settings')
  if (merged.currency_code !== 'INR' || merged.timezone !== 'Asia/Kolkata' || !['en','hi','kn'].includes(String(merged.default_language))) fail(400, 'invalid_settings')
  if (!['none','single','gst'].includes(String(merged.tax_mode))) fail(400, 'invalid_settings')
  for (const key of ['tax_rate','gst_rate']) {
    const value = Number(merged[key])
    if (!Number.isFinite(value) || value < 0 || value > 100) fail(400, 'invalid_settings')
    merged[key] = value
  }
  for (const key of ['tax_inclusive','accepting_orders','shared_table_pin_enabled']) if (typeof merged[key] !== 'boolean' && merged[key] !== 0 && merged[key] !== 1) fail(400, 'invalid_settings')
  const optionalText = ['legal_name','address_line1','address_line2','city','state_name','postal_code']
  for (const key of optionalText) {
    if (merged[key] === '') merged[key] = null
    if (merged[key] !== null && merged[key] !== undefined && (typeof merged[key] !== 'string' || merged[key].length > 200)) fail(400, 'invalid_settings')
  }
  if (merged.gstin === '') merged.gstin = null
  if (merged.fssai_license_no === '') merged.fssai_license_no = null
  if (merged.fssai_license_no !== null && merged.fssai_license_no !== undefined && (typeof merged.fssai_license_no !== 'string' || !FSSAI.test(merged.fssai_license_no))) fail(400, 'invalid_fssai_license_no')
  if (merged.gstin !== null && merged.gstin !== undefined && (typeof merged.gstin !== 'string' || !GSTIN.test(merged.gstin))) fail(400, 'invalid_gstin')
  if (merged.state_code === '') merged.state_code = null
  if (merged.state_code !== null && merged.state_code !== undefined && (typeof merged.state_code !== 'string' || !/^\d{2}$/.test(merged.state_code))) fail(400, 'invalid_state_code')
  if (typeof merged.invoice_prefix !== 'string' || !/^[A-Z0-9]{1,3}$/.test(merged.invoice_prefix)) fail(400, 'invalid_invoice_prefix')
  if (Boolean(merged.shared_table_pin_enabled) && !env.AUTH_ENCRYPTION_KEY) fail(503, 'shared_table_pin_secret_not_configured')
  const columns = ['display_name','currency_code','timezone','default_language','tax_mode','tax_rate','gst_rate','tax_inclusive','accepting_orders','shared_table_pin_enabled','legal_name','gstin','fssai_license_no','address_line1','address_line2','city','state_name','state_code','postal_code','invoice_prefix']
  const values = columns.map(key => key === 'display_name' ? String(merged[key]).trim() : (['tax_inclusive','accepting_orders','shared_table_pin_enabled'].includes(key)) ? Number(Boolean(merged[key])) : merged[key] ?? null)
  const assignments = columns.map((key,index) => `${key}=?`).join(',')
  const result = await env.DB.prepare(
    `UPDATE restaurant_profiles SET ${assignments},updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE tenant_id=? RETURNING display_name,currency_code,timezone,default_language,tax_mode,tax_rate,gst_rate,
       tax_inclusive,accepting_orders,shared_table_pin_enabled,legal_name,gstin,fssai_license_no,address_line1,address_line2,city,state_name,state_code,postal_code,invoice_prefix`,
  ).bind(...values, actor.tenantId).all<Record<string, unknown>>()
  if (!result.results[0]) fail(404, 'restaurant_profile_not_configured')
  return json(200, { settings: normalizeSettings(result.results[0]), daily_shared_table_pin: Boolean(result.results[0].shared_table_pin_enabled) ? await dailySharedGuestPin(env, actor.tenantId, String(result.results[0].timezone || 'Asia/Kolkata')) : null })
}

async function handleTables(request: Request, env: Env, actor: TenantActor, parts: string[]): Promise<Response> {
  const tableId = parts[3]
  if (parts.length === 3 && request.method === 'GET') {
    requireRole(actor, ['owner','manager','waiter'])
    const result = await env.DB.prepare(
      `SELECT t.id,t.table_number,t.label,t.table_type,t.active,
        s.id AS session_id,s.opened_at,s.guest_count,
        (SELECT count(*) FROM restaurant_service_requests r WHERE r.tenant_id=t.tenant_id AND r.table_id=t.id AND r.status='open') AS open_requests
       FROM restaurant_tables t
       LEFT JOIN restaurant_table_sessions s ON s.tenant_id=t.tenant_id AND s.table_id=t.id AND s.status='open'
       WHERE t.tenant_id=?
       ORDER BY t.table_type,t.table_number IS NULL,t.table_number,t.label`,
    ).bind(actor.tenantId).all<Record<string, unknown>>()
    const tenant = await env.DB.prepare('SELECT slug FROM tenants WHERE id=?').bind(actor.tenantId).first<{ slug: string }>()
    let demoTokens: Record<string, string> = {}
    if (tenant?.slug === 'platform-demo-restaurant') {
      const saved = await env.DB.prepare("SELECT setting_value FROM restaurant_settings WHERE tenant_id=? AND setting_key='demo_qr_tokens'")
        .bind(actor.tenantId).first<{ setting_value: string }>()
      try { demoTokens = JSON.parse(saved?.setting_value || '{}') as Record<string, string> } catch { demoTokens = {} }
    }
    return json(200, { tables: result.results.map(row => ({
      ...row,
      active: Boolean(row.active),
      qr_url: typeof demoTokens[String(row.id)] === 'string' ? '/r/' + tenant?.slug + '/' + demoTokens[String(row.id)] : null,
    })) })
  }

  if (parts.length === 3 && request.method === 'POST') {
    requireRole(actor, ['owner','manager'])
    const body = await readBody(request)
    const label = typeof body.label === 'string' ? body.label.trim() : ''
    const tableType = body.table_type ?? 'dine_in'
    const tableNumber = body.table_number ?? null
    if (!label || label.length > 80 || !['dine_in','takeaway'].includes(String(tableType)) ||
        (tableNumber !== null && (typeof tableNumber !== 'number' || !Number.isInteger(tableNumber) || tableNumber < 1 || tableNumber > 9999)) ||
        (tableType === 'takeaway' && tableNumber !== null)) fail(400, 'invalid_table')
    const token = base64url(crypto.getRandomValues(new Uint8Array(32)))
    const hash = await sha256(token)
    try {
      const result = await env.DB.prepare(
        `INSERT INTO restaurant_tables(tenant_id,table_number,label,table_type,public_token_hash)
         VALUES(?,?,?,?,?) RETURNING id,table_number,label,table_type,active`,
      ).bind(actor.tenantId, tableNumber, label, tableType, hash).all<Record<string, unknown>>()
      const row = result.results[0]
      if (!row) fail(500, 'table_create_failed')
      const tenant = await env.DB.prepare('SELECT slug FROM tenants WHERE id=?').bind(actor.tenantId).first<{ slug: string }>()
      if (tenant?.slug === 'platform-demo-restaurant') {
        const saved = await env.DB.prepare("SELECT setting_value FROM restaurant_settings WHERE tenant_id=? AND setting_key='demo_qr_tokens'")
          .bind(actor.tenantId).first<{ setting_value: string }>()
        let tokens: Record<string, string> = {}
        try { tokens = JSON.parse(saved?.setting_value || '{}') as Record<string, string> } catch { tokens = {} }
        tokens[String(row.id)] = token
        await env.DB.prepare(`INSERT INTO restaurant_settings(tenant_id,setting_key,setting_value,updated_by)
          VALUES(?,'demo_qr_tokens',?,?)
          ON CONFLICT(tenant_id,setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_by=excluded.updated_by,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
          .bind(actor.tenantId, JSON.stringify(tokens), actor.staffId).run()
      }
      return json(201, { table: { ...row, active: Boolean(row.active) }, qr_token: token })
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      return json(/UNIQUE|constraint/i.test(message) ? 409 : 500, { error: /UNIQUE|constraint/i.test(message) ? 'table_number_exists' : 'table_create_failed' })
    }
  }

  if (parts.length === 4 && UUID.test(tableId || '') && request.method === 'PATCH') {
    requireRole(actor, ['owner','manager'])
    const body = await readBody(request)
    const keys = Object.keys(body)
    if (keys.length === 1 && typeof body.active === 'boolean') {
      if (!body.active) {
        const openSession = await env.DB.prepare(
          "SELECT id FROM restaurant_table_sessions WHERE tenant_id=? AND table_id=? AND status='open' LIMIT 1",
        ).bind(actor.tenantId, tableId).first()
        if (openSession) fail(409, 'table_has_open_session')
      }
      const result = await env.DB.prepare(
        'UPDATE restaurant_tables SET active=? WHERE tenant_id=? AND id=? RETURNING id,table_number,label,table_type,active',
      ).bind(body.active ? 1 : 0, actor.tenantId, tableId).all<Record<string, unknown>>()
      if (!result.results[0]) fail(404, 'table_not_found')
      return json(200, { table: { ...result.results[0], active: Boolean(result.results[0].active) } })
    }
    if (keys.length !== 1 || typeof body.label !== 'string') fail(400, 'invalid_table_update')
    const label = body.label.trim()
    if (!label || label.length > 80) fail(400, 'invalid_table_label')
    const result = await env.DB.prepare(
      `UPDATE restaurant_tables SET label=? WHERE tenant_id=? AND id=? AND active=1
       RETURNING id,table_number,label,table_type,active`,
    ).bind(label, actor.tenantId, tableId).all<Record<string, unknown>>()
    if (!result.results[0]) fail(404, 'table_not_found')
    return json(200, { table: { ...result.results[0], active: Boolean(result.results[0].active) } })
  }

  if (parts.length === 4 && UUID.test(tableId || '') && request.method === 'DELETE') {
    requireRole(actor, ['owner','manager'])
    const openSession = await env.DB.prepare(
      "SELECT id FROM restaurant_table_sessions WHERE tenant_id=? AND table_id=? AND status='open' LIMIT 1",
    ).bind(actor.tenantId, tableId).first()
    if (openSession) fail(409, 'table_has_open_session')
    const result = await env.DB.prepare(
      `UPDATE restaurant_tables SET active=0 WHERE tenant_id=? AND id=? AND active=1
       RETURNING id,label,active`,
    ).bind(actor.tenantId, tableId).all<Record<string, unknown>>()
    if (!result.results[0]) fail(404, 'table_not_found')
    return json(200, { table: { ...result.results[0], active: Boolean(result.results[0].active) } })
  }

  if (parts.length === 5 && parts[4] === 'sessions' && request.method === 'POST') {
    if (!UUID.test(tableId || '')) fail(404, 'table_not_found')
    requireRole(actor, ['owner','manager','waiter'])
    const body = await readBody(request)
    const guestCount = body.guest_count ?? null
    if (guestCount !== null && (typeof guestCount !== 'number' || !Number.isInteger(guestCount) || guestCount < 1 || guestCount > 100)) fail(400, 'invalid_guest_count')
    const table = await env.DB.prepare(
      'SELECT t.id,p.shared_table_pin_enabled,p.timezone FROM restaurant_tables t JOIN restaurant_profiles p ON p.tenant_id=t.tenant_id WHERE t.tenant_id=? AND t.id=? AND t.active=1',
    ).bind(actor.tenantId, tableId).first<{id:string;shared_table_pin_enabled:number;timezone:string|null}>()
    if (!table) fail(404, 'table_not_found')
    try {
      const sessionId = crypto.randomUUID()
      const sharedEnabled = Number(table.shared_table_pin_enabled || 0) === 1
      const guestPin = sharedEnabled ? await dailySharedGuestPin(env, actor.tenantId, table.timezone || 'Asia/Kolkata') : null
      const pinExpiresAt = sharedEnabled ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() : null
      const pinHash = guestPin ? await hashGuestPin(sessionId, guestPin) : null
      const result = await env.DB.prepare(
        `INSERT INTO restaurant_table_sessions(id,tenant_id,table_id,guest_count,opened_by,guest_pin_hash,guest_pin_expires_at,guest_pin_attempts)
         VALUES(?,?,?,?,?,?,?,0) RETURNING id,table_id,status,guest_count,opened_at,guest_pin_expires_at`,
      ).bind(sessionId, actor.tenantId, tableId, guestCount, actor.staffId, pinHash, pinExpiresAt).all<Record<string, unknown>>()
      return json(201, { session: { ...result.results[0], guest_pin: guestPin } })
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      return json(/UNIQUE|constraint/i.test(message) ? 409 : 500, { error: /UNIQUE|constraint/i.test(message) ? 'table_session_already_open' : 'table_session_open_failed' })
    }
  }

  if (parts.length === 7 && parts[4] === 'sessions' && parts[6] === 'pin' && request.method === 'POST') {
    const sessionId = parts[5]
    if (!UUID.test(tableId || '') || !UUID.test(sessionId || '')) fail(404, 'session_not_found')
    requireRole(actor, ['owner','manager','waiter'])
    const session = await env.DB.prepare("SELECT s.id,p.shared_table_pin_enabled,p.timezone FROM restaurant_table_sessions s JOIN restaurant_profiles p ON p.tenant_id=s.tenant_id WHERE s.tenant_id=? AND s.table_id=? AND s.id=? AND s.status='open'")
      .bind(actor.tenantId, tableId, sessionId).first<{id:string;shared_table_pin_enabled:number;timezone:string|null}>()
    if (!session) fail(404, 'session_not_found')
    const sharedEnabled = Number(session.shared_table_pin_enabled || 0) === 1
    const guestPin = sharedEnabled ? await dailySharedGuestPin(env, actor.tenantId, session.timezone || 'Asia/Kolkata') : null
    if (!sharedEnabled) return json(200, { session: { id: sessionId, guest_pin: null, guest_pin_expires_at: null } })
    const pinExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    const pinHash = guestPin ? await hashGuestPin(sessionId, guestPin) : null
    const result = await env.DB.prepare("UPDATE restaurant_table_sessions SET guest_pin_hash=?,guest_pin_expires_at=?,guest_pin_attempts=0 WHERE tenant_id=? AND table_id=? AND id=? AND status='open' RETURNING id,guest_pin_expires_at")
      .bind(pinHash, pinExpiresAt, actor.tenantId, tableId, sessionId).first<Record<string, unknown>>()
    if (!result) fail(404, 'session_not_found')
    return json(200, { session: { ...result, guest_pin: guestPin } })
  }

  if (parts.length === 7 && parts[4] === 'sessions' && parts[6] === 'close' && request.method === 'POST') {
    const sessionId = parts[5]
    if (!UUID.test(tableId || '') || !UUID.test(sessionId || '')) fail(404, 'session_not_found')
    requireRole(actor, ['owner','manager','waiter'])
    const session = await env.DB.prepare(
      "SELECT id FROM restaurant_table_sessions WHERE tenant_id=? AND table_id=? AND id=? AND status='open'",
    ).bind(actor.tenantId, tableId, sessionId).first()
    if (!session) fail(404, 'session_not_found')
    const totals = await env.DB.prepare(
      `SELECT
        COALESCE((SELECT sum(total_minor) FROM restaurant_orders WHERE tenant_id=? AND session_id=? AND status<>'cancelled'),0) AS total_due,
        COALESCE((SELECT sum(amount_minor) FROM restaurant_payments WHERE tenant_id=? AND session_id=?),0) AS paid,
        COALESCE((SELECT sum(amount_minor) FROM restaurant_refunds WHERE tenant_id=? AND session_id=? AND was_paid=1),0) AS paid_refunds,
        COALESCE((SELECT sum(amount_minor) FROM restaurant_refunds WHERE tenant_id=? AND session_id=? AND was_paid=0),0) AS waived,
        EXISTS(SELECT 1 FROM restaurant_orders WHERE tenant_id=? AND session_id=? AND status NOT IN ('served','cancelled')) AS unfinished`,
    ).bind(actor.tenantId,sessionId,actor.tenantId,sessionId,actor.tenantId,sessionId,actor.tenantId,sessionId,actor.tenantId,sessionId).first<Record<string, unknown>>()
    if (Number(totals?.unfinished)) fail(409, 'orders_not_completed')
    const paid = BigInt(String(totals?.paid ?? 0)) - BigInt(String(totals?.paid_refunds ?? 0))
    const due = BigInt(String(totals?.total_due ?? 0)) - BigInt(String(totals?.waived ?? 0))
    if (paid < due) fail(409, 'payment_due')
    const result = await env.DB.prepare(
      `UPDATE restaurant_table_sessions SET status='closed',closed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),closed_by=?,close_reason='staff'
       WHERE tenant_id=? AND table_id=? AND id=? AND status='open' RETURNING id,status,closed_at`,
    ).bind(actor.staffId, actor.tenantId, tableId, sessionId).all()
    if (!result.results[0]) fail(404, 'session_not_found')
    return json(200, { session: result.results[0] })
  }

  return json(404, { error: 'restaurant_route_not_found' })
}

export async function handleRestaurantRoutes(request: Request, env: Env, path: string): Promise<Response> {
  const parts = path.split('/').filter(Boolean)
  if (parts.length < 2 || parts[0] !== 'restaurant') return json(404, { error: 'restaurant_not_found' })
  const slug = parts[1]
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(slug)) return json(404, { error: 'restaurant_not_found' })
  const isDemo = slug === 'platform-demo-restaurant'
  if (isDemo && !env.DEMO_DB) return json(503, { error: 'demo_storage_not_configured' })
  // Demo tenant records are isolated in the preview D1 database. Identity
  // verification remains on the primary DB so an existing Admin session works.
  const dataEnv: Env = isDemo ? { ...env, DB: env.DEMO_DB! } : env
  let tenantId: string
  try { tenantId = await resolveTenant(dataEnv, slug) }
  catch (error) { return errorResponse(error, 'restaurant_lookup_failed') }

  if (parts[2] === 'guest' && parts.length === 6 && parts[4] === 'session' && parts[5] === 'verify' && request.method === 'POST') {
    return handleGuestLifecycle(request, dataEnv, tenantId, parts[3], parts)
  }
  if (parts[2] === 'guest' && parts.length === 5 && parts[4] === 'menu' && request.method === 'GET') {
    return handleGuestMenu(dataEnv, tenantId, parts[3])
  }
  if (parts[2] === 'guest' && parts.length === 5 && parts[4] === 'orders' && request.method === 'POST') return handleGuestOrder(request, dataEnv, tenantId, parts[3])
  if (parts[2] === 'guest' && parts[4] === 'orders' && parts.length >= 6) return handleGuestLifecycle(request, dataEnv, tenantId, parts[3], parts)
  if (parts[2] === 'guest' && parts[4] === 'requests' && parts.length === 5) return handleGuestLifecycle(request, dataEnv, tenantId, parts[3], parts)
  if (parts[2] === 'guest' && parts.length === 5 && parts[4] === 'reviews') return handleGuestReviewRoutes(request, dataEnv, tenantId, parts[3])
  if (parts[2] === 'guest') return json(501, { error: 'guest_ordering_not_migrated_to_d1' })

  // Super Admins may export and validate any tenant's data. Restore remains
  // guarded by the export module's empty-target, explicit-confirmation checks.
  if (parts[2] === 'data-export') {
    let admin: Identity | null = null
    try { admin = await authenticateAdmin(request, env) } catch { /* fall through to owner authentication */ }
    if (admin) {
      const exported = await handleRestaurantDataExport(
        request, dataEnv, { tenantId, userId: '', staffId: null, role: 'super_admin' }, parts,
      )
      if (exported) {
        if (exported.ok) {
          const operation = parts[3] || 'catalog'
          const action = operation === 'restore' ? 'tenant.restore.completed'
            : operation === 'validate-backup' ? 'tenant.backup.validated'
            : operation === 'restore-preflight' ? 'tenant.restore.preflighted'
            : operation === 'backup' ? 'tenant.backup.downloaded'
            : 'tenant.data_export.accessed'
          try {
            await env.DB.prepare(
              'INSERT INTO platform_audit_events(actor_issuer,actor_subject,action,resource_type,resource_id,metadata) VALUES(?,?,?,?,?,?)',
            ).bind(admin.issuer, admin.subject, action, 'tenant', tenantId, JSON.stringify({ operation, method: request.method })).run()
          } catch {
            return json(500, { error: 'tenant_data_export_audit_failed' })
          }
        }
        return exported
      }
    }
  }

  let identity: Identity
  try { identity = await authenticateIdentity(request, env) }
  catch (error) {
    const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 401
    return json(status, { error: status === 503 ? 'identity_auth_not_configured' : status === 403 ? 'forbidden' : 'unauthorized' })
  }
  let actor: TenantActor
  try { actor = await authenticateTenant(dataEnv, tenantId, identity) }
  catch (error) { return errorResponse(error, 'restaurant_access_failed') }

  try {
    if (parts[2] === 'settings' && parts.length === 3) return await handleSettings(request, dataEnv, actor)
    if (parts[2] === 'tables') return await handleTables(request, dataEnv, actor, parts)
    if (parts[2] === 'menu') return await handleRestaurantMenuRoutes(request, dataEnv, actor, parts)
    const finance = await handleRestaurantFinance(request, dataEnv, actor, parts, new URL(request.url))
    if (finance) return finance
    if (parts[2] === 'reviews') {
      const reviews = await handleRestaurantReviewRoutes(request, dataEnv, actor, parts)
      if (reviews) return reviews
    }
    if (parts[2] === 'data-export') {
      const exported = await handleRestaurantDataExport(request, dataEnv, actor, parts)
      if (exported) return exported
    }
    if (parts[2] === 'kitchen' || parts[2] === 'waiter') {
      const operation = await handleOrderOperations(request, dataEnv, actor, parts)
      if (operation) return operation
    }
    return json(404, { error: 'restaurant_route_not_found' })
  } catch (error) {
    return errorResponse(error, 'restaurant_request_failed')
  }
}
