# Architecture and multi-tenancy

## Why one database with shared collections?

The platform stores every tenant in the **same MongoDB database (`hrms`)** and scopes every tenant-owned document with `organization_id`. This is deliberate and is the standard model for multi-tenant SaaS:

| Approach | Verdict |
| --- | --- |
| **Shared collections + `organization_id` on every document** ✅ | One set of indexes, one migration path, simple consolidation queries, cheap onboarding of new organizations, and a single place to enforce tenant isolation. Chosen here. |
| Separate database/schema per organization | Operationally heavy: N collections/databases to index, back up, migrate and monitor. Consolidated reports require fan-out. Useful only for strict physical-isolation contracts. |
| Separate collection per company | Explicitly rejected by the PRD — it creates schema explosion and per-company code paths. |

Application-level isolation is enforced by resolving `organization_id` from the **signed JWT**, never from request bodies. Each request is additionally checked against the authenticated user's role and organization status. MongoDB unique indexes back the invariants (organization codes, per-organization user emails, company codes, employee codes, one attendance row per employee/day, unique configuration scopes).

If a customer later requires physical isolation, the repository/service boundary (`src/modules/*`, `src/modules/database/database.ts`) allows moving that tenant's data to a separate database without changing HTTP contracts; the `organization_id` filter becomes a database selector.

## Service boundary

```
frontend/  (React SPA, port 5175, proxies /api to backend)
backend/   (Express API, port 4100)
  src/config/env.ts        validated configuration, production fail-fast
  src/modules/database/    MongoDB connection, indexes, shared helpers, cleanup
  src/common/              crypto (scrypt, HMAC JWT, hashed tokens), errors, HTTP
  src/middleware/          auth, roles, rate limits
  src/modules/<domain>/    *.schema.ts (document shape + collection accessor),
                           *.service.ts (business rules), *.routes.ts (HTTP)
                           domains: auth, organizations, platform, companies,
                           employees, attendance, configuration, audit, notifications
  src/notifications/       pluggable email providers, email log, templates
  scripts/                 deploy utilities: indexes, token cleanup, Gmail OAuth,
                           Apps Script webhook, end-to-end smoke test
```

Modules expose service functions; routes only validate input, resolve tenant context and call services. This keeps a modular-monolith shape that can be split into services later.

## Token and rate-limit lifecycle

- Access tokens: short-lived HMAC JWT (`ACCESS_TOKEN_TTL_MINUTES`, default 15). Carry user id, organization id, role and token version.
- Refresh tokens: opaque 40-byte tokens, stored as SHA-256 hashes, rotated on every use; reusing a revoked token revokes the entire family (theft detection).
- One-time links (invite/reset): 32-byte tokens, stored as hashes only, single-use, TTL 72 h / 60 min. Consuming one bumps `token_version`, revokes sessions and writes an audit entry.
- Login lockout: after `MAX_LOGIN_ATTEMPTS` failures the account is locked for `LOGIN_LOCK_MINUTES`.
- Rate limits: strict bucket for credential endpoints (`AUTH_RATE_LIMIT_*`), coarse bucket for all API traffic (`API_RATE_LIMIT_*`). Responses include `X-RateLimit-*` and `Retry-After`. `/auth/me` is exempt so page loads never trip the limiter. The in-memory implementation is correct for a single instance; use a shared Redis store when scaling horizontally.
- `npm run tokens:cleanup` (and an hourly in-process timer) removes expired/revoked credentials. Audit and email logs are append-only and never pruned by it.

## Company assignments and payroll customization

- `employee_company_assignments` holds effective-dated company ownership. A one-day move is simply `effective_from == effective_to`. Overlapping ranges are closed automatically, and attendance records resolve the owning company **for the recorded date**, not the employee's current company.
- Temporary (end-dated) assignments never change the employee's home company, so a one-day move automatically reverts to the original company the next day. Existing attendance records inside the affected range are re-attributed and the change is audited.
- `GET /organizations/current/employees/:id/company?date=YYYY-MM-DD` answers "which company is this employee working for on this date?" and is used by the UI preview — no need to re-enter an assignment every day.
- Payroll settings (`payroll_settings`) are versioned and scoped to the organization or a company, with effective dates. They define pay frequency (monthly/fortnightly/weekly/custom), cutoff days (e.g. `1,20`), currency, working days, salary components and statutory rules.
- Salary components support `FIXED`, `PERCENTAGE` (of any component) and `FORMULA`. Formulas are parsed by a small arithmetic evaluator (`+ - * /`, parentheses, component variables) — never `eval`/JavaScript. Every formula is validated when settings are saved.
- Statutory rules are data, not code: percentage + base component + ceiling, or tax slabs. Employee salary amounts are effective-dated and override template defaults.
- Payroll preview resolves, per employee, the company for each day in the period, the dominant company's settings, the salary effective for the period, and produces earnings/deductions/net in the configured currency. Nothing about HRA, PF or cutoff days is hardcoded.

## Health and operations

- `GET /health/live` — process liveness, no database dependency.
- `GET /health/ready` — MongoDB ping.
- `GET /api/v1/health` — alias of liveness for proxied deployments.
- Every response carries `X-Request-Id`; structured JSON logs include request id, method, path, status and duration.
- Graceful shutdown on SIGTERM/SIGINT stops accepting requests, closes MongoDB and exits; forced exit after 15 s.
- `npm run db:indexes` verifies/creates all indexes on deploy.
