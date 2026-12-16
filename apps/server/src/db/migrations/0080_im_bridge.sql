CREATE TABLE im_connections (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  adapter TEXT NOT NULL CHECK (adapter IN ('onebot11', 'qq')),
  bot_id TEXT NOT NULL,
  label TEXT NOT NULL,
  endpoint TEXT,
  sandbox BOOLEAN NOT NULL DEFAULT TRUE,
  secret_enc TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  revision INTEGER NOT NULL DEFAULT 1,
  persona_id TEXT REFERENCES ai_personas(id) ON DELETE SET NULL,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  owner_selected_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  groups TEXT[] NOT NULL DEFAULT '{}',
  allow_visitors BOOLEAN NOT NULL DEFAULT FALSE,
  bound_id TEXT,
  pairing_hash TEXT,
  pairing_expected_id TEXT,
  pairing_expires_at BIGINT,
  pairing_attempts INTEGER NOT NULL DEFAULT 0,
  pairing_issued_at BIGINT,
  status TEXT NOT NULL DEFAULT 'disabled',
  last_event_at BIGINT,
  UNIQUE (adapter, bot_id)
);
CREATE UNIQUE INDEX ix_im_napcat_endpoint ON im_connections(endpoint) WHERE adapter = 'onebot11';
CREATE INDEX ix_im_connections_owner ON im_connections(owner_id);

-- Public IM context is enrolled separately from the private persona profile.
CREATE TABLE im_persona_policies (
  persona_id TEXT PRIMARY KEY REFERENCES ai_personas(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('isolated', 'shared')),
  public_prompt TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

-- Only authenticated owners can publish or retire these items.
CREATE TABLE im_shared_facts (
  id TEXT PRIMARY KEY,
  persona_id TEXT NOT NULL REFERENCES ai_personas(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  valid_to BIGINT
);
CREATE INDEX ix_im_facts_active ON im_shared_facts(persona_id, created_at) WHERE valid_to IS NULL;

CREATE TABLE im_shared_proposals (
  id TEXT PRIMARY KEY,
  persona_id TEXT NOT NULL REFERENCES ai_personas(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES im_connections(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  reviewed_at BIGINT
);
CREATE INDEX ix_im_proposals_pending ON im_shared_proposals(persona_id, created_at) WHERE reviewed_at IS NULL;

CREATE TABLE im_group_mirrors (
  connection_id TEXT NOT NULL REFERENCES im_connections(id) ON DELETE CASCADE,
  target_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
  PRIMARY KEY (connection_id, target_id)
);

CREATE TABLE im_events (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES im_connections(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('private', 'group')),
  target_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  sender_name TEXT,
  persona_id TEXT REFERENCES ai_personas(id) ON DELETE SET NULL,
  connection_revision INTEGER NOT NULL,
  policy_revision INTEGER NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('owner', 'isolated', 'shared', 'control')),
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  received_at BIGINT NOT NULL,
  retry_at BIGINT NOT NULL DEFAULT 0,
  expires_at BIGINT NOT NULL,
  input TEXT,
  reply TEXT,
  status TEXT NOT NULL,
  reason TEXT,
  delivery_id TEXT,
  UNIQUE (connection_id, kind, target_id, external_id)
);
CREATE INDEX ix_im_events_queue ON im_events(received_at, id) WHERE status IN ('pending', 'ready');
CREATE INDEX ix_im_events_history ON im_events(connection_id, kind, target_id, persona_id, scope, received_at DESC);
