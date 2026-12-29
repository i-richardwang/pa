-- A new code replaces the verification record, but must not reset either budget.
CREATE TABLE IF NOT EXISTS login_attempt (
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('send', 'failure')),
  at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS login_attempt_member ON login_attempt(user_id, kind, at_ms);

-- Better Auth rotates on a uniqueness conflict. Never choose between two login codes
-- by timestamp, and leave unrelated verification purposes alone.
CREATE UNIQUE INDEX IF NOT EXISTS login_code_per_address ON verification(identifier)
  WHERE identifier GLOB 'sign-in-otp-*';
