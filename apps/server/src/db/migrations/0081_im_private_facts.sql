-- Explicit visitor notes are kept apart from NenoChat's own AI memory and published IM facts.
CREATE TABLE im_private_facts (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES im_connections(id) ON DELETE CASCADE,
  persona_id TEXT NOT NULL REFERENCES ai_personas(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('private', 'group')),
  target_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  valid_to BIGINT
);
CREATE INDEX ix_im_private_facts_scope
  ON im_private_facts(connection_id, persona_id, kind, target_id, valid_to DESC);
