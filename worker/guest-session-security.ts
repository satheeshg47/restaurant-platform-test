import type { Env } from './types.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export async function hashGuestPin(sessionId: string, pin: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sessionId + ':' + pin)))
  return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function dailySharedGuestPin(env: Env, tenantId: string, timezone = 'Asia/Kolkata'): Promise<string> {
  if (!env.AUTH_ENCRYPTION_KEY) throw Object.assign(new Error('shared_table_pin_secret_not_configured'), { status: 503 })
  const businessDate = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date())
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.AUTH_ENCRYPTION_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('restaurant-shared-table-pin:v1:' + tenantId + ':' + businessDate)))
  const value = new DataView(signature.buffer, signature.byteOffset, signature.byteLength).getUint32(0, false) % 1000000
  return String(value).padStart(6, '0')
}

export async function verifyGuestSessionPin(env: Env, tenantId: string, tableId: string, sessionId: string, pin: unknown) {
  if (!UUID.test(sessionId) || typeof pin !== 'string' || !/^\d{6}$/.test(pin)) {
    throw Object.assign(new Error('guest_pin_required'), { status: 401 })
  }
  const session = await env.DB.prepare(
    "SELECT s.id,s.guest_pin_hash,s.guest_pin_expires_at,s.guest_pin_attempts,COALESCE(p.shared_table_pin_enabled,0) AS shared_table_pin_enabled,p.timezone FROM restaurant_table_sessions s LEFT JOIN restaurant_profiles p ON p.tenant_id=s.tenant_id WHERE s.tenant_id=? AND s.table_id=? AND s.id=? AND s.status='open' LIMIT 1",
  ).bind(tenantId, tableId, sessionId).first<{id:string;guest_pin_hash:string|null;guest_pin_expires_at:string|null;guest_pin_attempts:number;shared_table_pin_enabled:number;timezone:string|null}>()
  if (!session) throw Object.assign(new Error('table_session_not_open'), { status: 409 })
  if (!session.guest_pin_expires_at) throw Object.assign(new Error('guest_pin_not_set'), { status: 409 })
  if (Date.parse(session.guest_pin_expires_at) <= Date.now()) throw Object.assign(new Error('guest_pin_expired'), { status: 410 })
  if (Number(session.guest_pin_attempts) >= 10) throw Object.assign(new Error('guest_pin_locked'), { status: 429 })
  const sharedEnabled = Number(session.shared_table_pin_enabled || 0) === 1
  const expected = sharedEnabled
    ? await hashGuestPin('shared:' + tenantId, await dailySharedGuestPin(env, tenantId, session.timezone || 'Asia/Kolkata'))
    : await hashGuestPin(sessionId, pin)
  const supplied = sharedEnabled ? await hashGuestPin('shared:' + tenantId, pin) : expected
  if (supplied !== (sharedEnabled ? expected : session.guest_pin_hash)) {
    await env.DB.prepare('UPDATE restaurant_table_sessions SET guest_pin_attempts=MIN(10,guest_pin_attempts+1) WHERE tenant_id=? AND id=? AND status=\'open\'')
      .bind(tenantId, sessionId).run()
    throw Object.assign(new Error('guest_pin_invalid'), { status: 401 })
  }
  return session
}
