// Email + password accounts, limited to ALLOWED_EMAIL_DOMAINS, with email verification and password reset.

export type User = { email: string; name: string };

const enc = new TextEncoder();
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const unb64u = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const cookie = (req: Request, name: string) => req.headers.get("Cookie")?.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1];
const json = (data: unknown, status = 200, headers: HeadersInit = {}) => Response.json(data, { status, headers });

const SESSION = "robin_session";
const SESSION_DAYS = 14;
const PBKDF2_ITERATIONS = 100_000; // Workers caps PBKDF2 at 100k iterations.
const MIN_PASSWORD = 10;

export class AuthError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// ---------- passwords ----------

async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
}

export async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64u(salt)}$${b64u(await pbkdf2(password, salt, PBKDF2_ITERATIONS))}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [scheme, iter, salt, hash] = stored.split("$");
  if (scheme !== "pbkdf2" || !salt || !hash) return false;
  const got = await pbkdf2(password, unb64u(salt), Number(iter));
  const want = unb64u(hash);
  let diff = got.length ^ want.length;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ (want[i] ?? 0);
  return diff === 0;
}

// ---------- allowlist ----------

const domains = (env: Env) => (env.ALLOWED_EMAIL_DOMAINS ?? "").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);

export function normalizeEmail(env: Env, raw: unknown): string {
  const email = String(raw ?? "").trim().toLowerCase();
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) throw new AuthError(400, "Enter a valid email address.");
  if (!domains(env).length) throw new AuthError(503, "Sign-up is closed: set ALLOWED_EMAIL_DOMAINS on the server.");
  if (!domains(env).includes(email.split("@")[1])) throw new AuthError(403, `Use your @${domains(env)[0]} email address.`);
  return email;
}

// ---------- sessions ----------
// The cookie carries a fingerprint of the password hash, so a password reset signs out every other session.

async function sessionKey(env: Env) {
  const base = await crypto.subtle.importKey("raw", unb64u(env.ENCRYPTION_KEY), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: enc.encode("robin-session") },
    base,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign", "verify"],
  );
}

const pwv = (passwordHash: string) => passwordHash.slice(-12);

export async function sealSession(env: Env, email: string, passwordHash: string) {
  const body = b64u(enc.encode(JSON.stringify({ email, pwv: pwv(passwordHash), exp: Date.now() + SESSION_DAYS * 86400_000 })));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await sessionKey(env), enc.encode(body)));
  return `${body}.${b64u(sig)}`;
}

async function openSession(env: Env, value: string): Promise<{ email: string; pwv: string } | null> {
  const [body, sig] = value.split(".");
  if (!body || !sig) return null;
  try {
    if (!(await crypto.subtle.verify("HMAC", await sessionKey(env), unb64u(sig), enc.encode(body)))) return null;
    const s = JSON.parse(new TextDecoder().decode(unb64u(body)));
    return s.exp > Date.now() ? { email: s.email, pwv: s.pwv } : null;
  } catch {
    return null;
  }
}

const sessionCookie = (req: Request, value: string, maxAge: number) =>
  `${SESSION}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${new URL(req.url).protocol === "https:" ? "; Secure" : ""}`;

type Row = { email: string; name: string; password: string; verified_at: string | null };
const findUser = (env: Env, email: string) => env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first<Row>();

export async function currentUser(req: Request, env: Env): Promise<User | null> {
  // Local dev only. Through a tunnel, only OAuth callbacks pass; the console and API stay on localhost.
  const u = new URL(req.url);
  if (env.DEV_MODE === "true" && (u.hostname === "localhost" || u.pathname.startsWith("/oauth/"))) {
    return { email: "dev@localhost", name: "Local developer" };
  }
  const raw = cookie(req, SESSION);
  const s = raw ? await openSession(env, raw) : null;
  if (!s) return null;
  // Deleting a user, changing the domain allowlist, or resetting the password ends the session.
  const user = await findUser(env, s.email);
  if (!user?.verified_at || pwv(user.password) !== s.pwv || !domains(env).includes(s.email.split("@")[1])) return null;
  return { email: user.email, name: user.name };
}

// ---------- one-time tokens (verify email, reset password) ----------

async function sha256(s: string) {
  return b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));
}

async function issueToken(env: Env, email: string, purpose: "verify" | "reset", ttlMs: number) {
  const token = b64u(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare("INSERT INTO auth_tokens (token_hash, email, purpose, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256(token), email, purpose, Date.now() + ttlMs)
    .run();
  return token;
}

async function useToken(env: Env, token: string, purpose: "verify" | "reset") {
  const hash = await sha256(token);
  const row = await env.DB.prepare("SELECT email, expires_at FROM auth_tokens WHERE token_hash = ? AND purpose = ?")
    .bind(hash, purpose)
    .first<{ email: string; expires_at: number }>();
  await env.DB.prepare("DELETE FROM auth_tokens WHERE token_hash = ? OR expires_at < ?").bind(hash, Date.now()).run();
  if (!row || row.expires_at < Date.now()) throw new AuthError(400, "This link has expired or was already used. Request a new one.");
  return row.email;
}

async function sendLink(env: Env, to: string, subject: string, intro: string, link: string, cta: string) {
  // Local dev has no mail domain: print the link so the flow can still be tested.
  if (env.DEV_MODE === "true") console.log(`[robin] ${subject} for ${to}: ${link}`);
  if (!env.EMAIL) return;
  await env.EMAIL.send({
    to,
    from: { email: env.EMAIL_FROM, name: "Robin" },
    subject,
    text: `${intro}\n\n${cta}: ${link}\n\nIf you did not ask for this, ignore this email.`,
    html: `<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5;color:#18181b">
      <p>${intro}</p>
      <p><a href="${link}" style="display:inline-block;background:#18181b;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">${cta}</a></p>
      <p style="color:#71717a;font-size:12px">If you did not ask for this, ignore this email. The link expires soon.</p></div>`,
  });
}

// ---------- routes ----------

async function limit(env: Env, key: string) {
  const r = await env.AUTH_LIMIT?.limit({ key });
  if (r && !r.success) throw new AuthError(429, "Too many attempts. Wait a minute and try again.");
}

export async function handleAuth(req: Request, env: Env): Promise<Response | null> {
  const url = new URL(req.url);
  const ip = req.headers.get("CF-Connecting-IP") ?? "local";
  const dev = env.DEV_MODE === "true";
  try {
    if (url.pathname === "/auth/logout") {
      return new Response(null, { status: 302, headers: { Location: "/login", "Set-Cookie": sessionCookie(req, "", 0) } });
    }

    if (url.pathname === "/auth/verify" && req.method === "GET") {
      try {
        const email = await useToken(env, url.searchParams.get("token") ?? "", "verify");
        await env.DB.prepare("UPDATE users SET verified_at = COALESCE(verified_at, ?) WHERE email = ?").bind(new Date().toISOString(), email).run();
        const user = (await findUser(env, email))!;
        return new Response(null, { status: 302, headers: { Location: "/", "Set-Cookie": sessionCookie(req, await sealSession(env, email, user.password), SESSION_DAYS * 86400) } });
      } catch (e) {
        return Response.redirect(`${url.origin}/login?error=${encodeURIComponent((e as Error).message)}`, 302);
      }
    }

    if (req.method !== "POST" || !url.pathname.startsWith("/auth/")) return null;
    const body = (await req.json().catch(() => ({}))) as Record<string, string>;

    if (url.pathname === "/auth/signup") {
      await limit(env, `signup:${ip}`);
      const email = normalizeEmail(env, body.email);
      const name = String(body.name ?? "").trim().slice(0, 80);
      if (!name) throw new AuthError(400, "Enter your name.");
      if (String(body.password ?? "").length < MIN_PASSWORD) throw new AuthError(400, `Use at least ${MIN_PASSWORD} characters for the password.`);
      const existing = await findUser(env, email);
      if (existing?.verified_at) throw new AuthError(409, "An account with this email exists. Sign in instead.");
      // An unverified account can be claimed again: only the inbox owner can finish verification.
      await env.DB.prepare(
        `INSERT INTO users (email, name, password, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(email) DO UPDATE SET name = excluded.name, password = excluded.password`,
      )
        .bind(email, name, await hashPassword(body.password), new Date().toISOString())
        .run();
      const link = `${env.PUBLIC_URL}/auth/verify?token=${await issueToken(env, email, "verify", 24 * 3600_000)}`;
      await sendLink(env, email, "Verify your email for Robin", `Hi ${name}, confirm your email address to finish creating your Robin account.`, link, "Verify email");
      return json({ ok: true, ...(dev ? { devLink: link } : {}) });
    }

    if (url.pathname === "/auth/login") {
      const email = normalizeEmail(env, body.email);
      await limit(env, `login:${email}`);
      const user = await findUser(env, email);
      // Same message for unknown email and wrong password, so the form does not reveal who has an account.
      if (!user || !(await verifyPassword(String(body.password ?? ""), user.password))) throw new AuthError(401, "The email or password is not correct.");
      if (!user.verified_at) throw new AuthError(403, "Verify your email first. Check your inbox, or sign up again to get a new link.");
      return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(req, await sealSession(env, email, user.password), SESSION_DAYS * 86400) });
    }

    if (url.pathname === "/auth/forgot") {
      await limit(env, `forgot:${ip}`);
      const email = normalizeEmail(env, body.email);
      const user = await findUser(env, email);
      let devLink: string | undefined;
      if (user) {
        const link = `${env.PUBLIC_URL}/reset?token=${await issueToken(env, email, "reset", 3600_000)}`;
        await sendLink(env, email, "Reset your Robin password", "Someone asked to reset the password for your Robin account.", link, "Set a new password");
        devLink = link;
      }
      // Same answer either way: no account enumeration.
      return json({ ok: true, ...(dev && devLink ? { devLink } : {}) });
    }

    if (url.pathname === "/auth/reset") {
      await limit(env, `reset:${ip}`);
      if (String(body.password ?? "").length < MIN_PASSWORD) throw new AuthError(400, `Use at least ${MIN_PASSWORD} characters for the password.`);
      const email = await useToken(env, String(body.token ?? ""), "reset");
      const hash = await hashPassword(body.password);
      // Opening the reset email also proves the inbox, so it verifies the account.
      await env.DB.prepare("UPDATE users SET password = ?, verified_at = COALESCE(verified_at, ?) WHERE email = ?")
        .bind(hash, new Date().toISOString(), email)
        .run();
      await env.DB.prepare("DELETE FROM auth_tokens WHERE email = ? AND purpose = 'reset'").bind(email).run();
      return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(req, await sealSession(env, email, hash), SESSION_DAYS * 86400) });
    }

    return null;
  } catch (e) {
    if (e instanceof AuthError) return json({ error: e.message }, e.status);
    throw e;
  }
}
