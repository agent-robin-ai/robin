-- Email + password accounts (see src/auth.ts). Only verified users can sign in.
CREATE TABLE users (
  email TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  password TEXT NOT NULL,          -- pbkdf2$iterations$salt$hash
  verified_at TEXT,
  created_at TEXT NOT NULL
);

-- One-time links for email verification and password reset. Only the SHA-256 of the token is stored.
CREATE TABLE auth_tokens (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL,           -- verify | reset
  expires_at INTEGER NOT NULL
);
