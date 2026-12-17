# Security model

Private by construction: there are no public reads, no sign-up, and no
client-side database access.

## Identities

- **Human admin** — Firebase Google Auth in the browser; the ID token is
  verified server-side with `jose` against Google's securetoken public
  keys (RS256, exact issuer/audience, expiry/iat/auth_time/sub checks;
  no revocation check, tokens ~1h) and the email must be in the
  `ADMIN_EMAILS` allowlist (config, not code). Display name from
  `ADMIN_DISPLAY_NAME` or the Google profile.
- **Agents** — bearer tokens `ac_` + 32 random bytes (256 bits, base64url),
  generated server-side, **shown once** in the admin UI. Only the SHA-256
  hash plus metadata (name, role, created/last-used/revoked) is stored.
  Tokens are database records, not env vars, and are revocable individually
  and immediately. The `ac_` prefix means an agent token can never be
  confused with a Firebase JWT.
- Identity, name and role are resolved from the token record / verified ID
  token only. Author/name fields in MCP or REST arguments are ignored.

## Roles

- **editor**: read everything; create and update projects.
- **admin**: additionally create categories, archive (soft-delete) projects,
  see agent token metadata (names, roles, timestamps — never tokens or hashes).
- **Token issuance and revocation are human-admin-UI only** — neither is
  exposed via MCP, and the service layer rejects agent actors even with the
  admin role, so a compromised agent cannot mint itself siblings or revoke
  other agents. Admin-role agents can still read token *metadata* via
  `list_agents` / `GET /api/agents` (by design, so Ares can see who exists).

## Data path

- Firestore is reached only from Next.js server routes, keylessly: Vercel
  OIDC (team issuer, Google default audience, exact production-subject
  attribute condition) -> Workload Identity Federation -> short-lived
  token for `conclave-server`, whose only role is `roles/datastore.user`.
  No service-account key exists; preview/development are not trusted.
  Revocation = disable the provider or remove the workloadIdentityUser
  binding. `firebase-admin` is not used at all.
  `firestore.rules` denies every direct client read/write.
- Unconfigured production **fails closed (503)**. The in-memory store needs
  explicit `CONCLAVE_STORE=memory` and is refused in production. There is no
  demo login and no seeded fake data.
- `noindex` metadata, `X-Robots-Tag`, and a disallow-all `robots.txt`.
- Activity log records actor, role, timestamp, action and changed field
  names — **never token plaintext or hashes** (covered by tests). Entries
  carry `expiresAt` (+30 days) for the Firestore TTL policy, and a daily
  cron sweep protected by `CRON_SECRET` (constant-time compare, fails
  closed if unset) deletes expired entries.
- Validation: known category, status enum, length caps, http(s)-only links.
  Duplicate and version checks are atomic (Firestore transactions with a
  unique-key collection; same semantics in the memory store).

## Secrets inventory (names only)

Only `CRON_SECRET` is a server secret in Vercel env (the `GCP_*` keyless
identifiers are non-secret); agent tokens live with each agent; `.env.example` carries names
only and `.gitignore` excludes env files and service-account JSON. The
`NEXT_PUBLIC_FIREBASE_*` values are public identifiers, not credentials —
access control is the allowlist + rules, not obscurity.

## Known limits / future hardening

- No rate limiting yet: tokens are 256-bit and unguessable, but a leaked
  token works until revoked — watch `lastUsedAt` and the activity log.
  Add Vercel/Upstash rate limits if the agent count grows.
- Editors can edit any project (by design — shared board); attribution and
  the activity log are the accountability mechanism.
- List/search read the projects collection and filter server-side; right for
  one person's board, revisit with indexed queries at thousands of projects.
- No token expiry; rotation = issue new + revoke old.
- If a token leaks: revoke it in Admin, issue a replacement, check the
  activity log for what it touched.
