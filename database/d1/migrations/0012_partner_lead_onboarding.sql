-- Partner lead intake and one-time self-onboarding invitations.
-- Additive only. This migration never reads or mutates DEMO_DB.
CREATE TABLE partner_leads (
  id TEXT PRIMARY KEY,
  business_name TEXT NOT NULL CHECK(length(trim(business_name)) BETWEEN 1 AND 160),
  instagram_handle TEXT,
  phone TEXT,
  city TEXT NOT NULL CHECK(length(trim(city)) BETWEEN 1 AND 120),
  outreach_channel TEXT NOT NULL CHECK(outreach_channel IN ('instagram','google_maps','referral','manual','other')),
  status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','qualified','invited','onboarding','converted','declined')),
  source_ref TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX partner_leads_instagram_unique ON partner_leads(lower(instagram_handle)) WHERE instagram_handle IS NOT NULL AND instagram_handle<>'';
CREATE UNIQUE INDEX partner_leads_source_ref_unique ON partner_leads(outreach_channel,source_ref) WHERE source_ref IS NOT NULL AND source_ref<>'';
CREATE INDEX partner_leads_status_created ON partner_leads(status,created_at DESC);
CREATE TABLE partner_onboarding_invites (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES partner_leads(id) ON DELETE RESTRICT,
  token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','redeemed','revoked','expired')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL,
  redeemed_at TEXT,
  tenant_id TEXT REFERENCES tenants(id) ON DELETE RESTRICT,
  CHECK((status='redeemed' AND redeemed_at IS NOT NULL AND tenant_id IS NOT NULL) OR status<>'redeemed')
);
CREATE INDEX partner_onboarding_invites_lead ON partner_onboarding_invites(lead_id,created_at DESC);
