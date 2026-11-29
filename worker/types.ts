export interface D1Result<T> {
  results: T[]
  success: boolean
  meta?: { changes?: number }
}

export interface D1Statement {
  bind(...values: unknown[]): D1Statement
  first<T = Record<string, unknown>>(): Promise<T | null>
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>
  run(): Promise<D1Result<never>>
}

export interface D1Database {
  prepare(sql: string): D1Statement
  batch<T = D1Result<never>>(statements: D1Statement[]): Promise<T[]>
}

export interface R2Bucket { put(key: string, value: ArrayBuffer | ArrayBufferView | ReadableStream | string | Blob, options?: { httpMetadata?: { contentType?: string; cacheControl?: string }; customMetadata?: Record<string,string> }): Promise<unknown>; delete(key: string): Promise<void> }

export interface Env {
  DB: D1Database
  DEMO_DB?: D1Database
  RELEASE_BUCKET?: R2Bucket
  PARTNER_INGEST_SECRET?: string
  ASSETS: { fetch(request: Request): Promise<Response> }
  OIDC_ISSUER?: string
  OIDC_AUDIENCE?: string
  OIDC_CLIENT_ID?: string
  OIDC_JWKS_URL?: string
  PLATFORM_ADMIN_SUBJECT?: string
  AUTH_ENCRYPTION_KEY?: string
  AUTH_BOOTSTRAP_SECRET?: string
  ENVIRONMENT?: string
  DEMO_OWNER_LOGIN_ID?: string
  DEMO_ADMIN_LOGIN_ID?: string
}

export interface Identity {
  issuer: string
  subject: string
  email?: string
  emailVerified?: boolean
}
