-- Partner lead intake and one-time self-onboarding invitations.
CREATE TABLE partner_leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_name text NOT NULL CHECK(length(trim(business_name)) BETWEEN 1 AND 160),
  instagram_handle text,
  phone text,
  city text NOT NULL CHECK(length(trim(city)) BETWEEN 1 AND 120),
  outreach_channel text NOT NULL CHECK(outreach_channel IN ('instagram','google_maps','referral','manual','other')),
  status text NOT NULL DEFAULT 'new' CHECK(status IN ('new','qualified','invited','onboarding','converted','declined')),
  source_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX partner_leads_instagram_unique ON partner_leads(lower(instagram_handle)) WHERE instagram_handle IS NOT NULL AND instagram_handle<>'';
CREATE UNIQUE INDEX partner_leads_source_ref_unique ON partner_leads(outreach_channel,source_ref) WHERE source_ref IS NOT NULL AND source_ref<>'';
CREATE INDEX partner_leads_status_created ON partner_leads(status,created_at DESC);
CREATE TABLE partner_onboarding_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id uuid NOT NULL REFERENCES partner_leads(id) ON DELETE RESTRICT,
  token_hash char(64) NOT NULL UNIQUE CHECK(token_hash ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','redeemed','revoked','expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz,
  tenant_id uuid REFERENCES tenants(id) ON DELETE RESTRICT,
  CHECK((status='redeemed' AND redeemed_at IS NOT NULL AND tenant_id IS NOT NULL) OR status<>'redeemed')
);
CREATE INDEX partner_onboarding_invites_lead ON partner_onboarding_invites(lead_id,created_at DESC);
