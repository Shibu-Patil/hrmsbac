# HRMS Backend

Express + TypeScript REST API for the multi-organization HRMS platform. Storage is MongoDB Atlas (database name from `MONGODB_URI`). The frontend is a separate Vite/React service hosted elsewhere.

> Secrets are never committed. Copy `.env.example` to `.env` and fill values locally / in your host's environment dashboard.

## Run locally

```bash
npm install
cp .env.example .env
npm run dev            # http://localhost:4100/api/v1
```

## Useful commands

```bash
npm run typecheck
npm run build && npm start
npm run db:indexes        # verify/create MongoDB indexes
npm run tokens:cleanup    # prune expired credentials
npm run bootstrap         # (re)create the Super Admin from env
npm test                  # end-to-end API smoke test
npm run emails:preview    # render all email templates to .email-previews/
npm run test:email        # send one real email through the configured provider
npm run gmail:authorize   # one-time Gmail OAuth helper (EMAIL_PROVIDER=gmail)
```

## Documentation

- `docs/ARCHITECTURE.md` — module layout, tenant isolation, token/rate-limit lifecycle, payroll customization.
- `docs/EMAIL_DEPLOYMENT.md` — SMTP, Gmail API and Apps Script webhook setup (including Render).

## Health checks

- `GET /health/live` — process liveness
- `GET /health/ready` — MongoDB ping
- `GET /api/v1/health` — proxied deployments

## Deploying on Render

Use build command `npm install && npm run build` and start command `npm start`. Set `NODE_ENV=production` and all required secrets in the Render dashboard. The service fails fast if secrets are missing, insecure (`http://` URLs) or the default Super Admin password is unchanged.

`EMAIL_PROVIDER=webhook` is supported with `MAIL_WEBHOOK_URL` and `MAIL_WEBHOOK_SECRET`. See `scripts/gmail-webhook.gs` for the Apps Script to deploy — replace the placeholder secret with your own before pasting it into Google Apps Script.
