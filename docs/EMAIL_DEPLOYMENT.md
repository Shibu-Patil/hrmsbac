# Email deployment

The backend never hardcodes a mail vendor. `EMAIL_PROVIDER` selects one provider; the same templates and `email_logs` apply to all.

## Which script do I need to upload?

**None for SMTP or Gmail API.** For the webhook provider you upload **one Apps Script file** — `scripts/gmail-webhook.gs` from this folder.

| Provider | What to deploy | Config needed |
| --- | --- | --- |
| `smtp` | Nothing. Use any SMTP host (Gmail App Password, Brevo, SES SMTP, etc.). | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` |
| `gmail` | No client-side script. One-time local OAuth helper generates a refresh token. | `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `GMAIL_SENDER` |
| `webhook` | Upload `scripts/gmail-webhook.gs` to Google Apps Script and deploy as a web app. | `MAIL_WEBHOOK_URL` (the `/exec` URL), `MAIL_WEBHOOK_SECRET` |
| `preview` / `console` / `noop` | Development only. Production boot rejects these. | — |

## Recommended: SMTP with a Gmail App Password

1. Enable 2FA on the Google account.
2. Google Account → Security → App passwords → create one for "Mail" (16 characters).
3. Set in `backend/.env` (or your host's environment dashboard):

```env
NODE_ENV=production
EMAIL_PROVIDER=smtp
EMAIL_FROM="Your Company <you@gmail.com>"
APP_BASE_URL=https://hrms.yourdomain.com
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=you@gmail.com
SMTP_PASS=abcdefghijklmnop
```

`APP_BASE_URL` must be the public frontend URL — all reset/invite links are absolute.

## Alternative: Gmail API (HTTPS, no SMTP port)

Useful on hosts that block outbound SMTP ports (e.g. some free tiers).

1. Google Cloud project → enable Gmail API → OAuth consent screen with your address as a Test user.
2. Create an OAuth client of type **Desktop app**; set `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET`.
3. Run the local one-time helper:

```bash
cd backend
npm run gmail:authorize
```

Open the printed URL, approve `gmail.send`, and copy the printed `GMAIL_REFRESH_TOKEN` into `.env`.

4. Set `EMAIL_PROVIDER=gmail`, `GMAIL_SENDER=you@gmail.com`, `GMAIL_USER_ID=me`.

Note: while the OAuth app is in Testing mode, Google expires refresh tokens after 7 days of inactivity — re-run the helper. Publishing the app avoids this but needs Google verification.

## Alternative: Google Apps Script webhook

Works where only HTTPS outbound is allowed; no OAuth client and no SMTP ports.

1. Create a script at https://script.google.com (or open your existing one and **delete all old code first** — a duplicate `SECRET` declaration causes `SyntaxError: Identifier 'SECRET' has already been declared`).
2. Paste the **entire** contents of `backend/scripts/gmail-webhook.gs` (it uses `HRMS_WEBHOOK_SECRET`, not `SECRET`).
3. Run `setupSecret` once to store the secret in Script Properties and authorize the script.
4. Deploy → Web app. Execute as: **Me**. Who has access: **Anyone**. To keep the same `/exec` URL, use **Manage deployments → edit → new version** for later updates.
5. Copy the `/exec` URL and set:

```env
EMAIL_PROVIDER=webhook
MAIL_WEBHOOK_URL=https://script.google.com/macros/s/<id>/exec
MAIL_WEBHOOK_SECRET=<the same long random secret>
```

The backend POSTs `{ secret, to, subject, text, template }` and requires `{ ok: true }`. The public URL is protected only by the shared secret, so make it long and random. Apps Script has a daily send quota.

## Render deployment (same sender as schoolbackend)

`backend/.env` is already configured with the same Gmail identity used by `schoolbackend`:

```env
EMAIL_FROM="HRMS Platform <patilshibu@gmail.com>"
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=patilshibu@gmail.com
SMTP_PASS=<the Gmail App Password copied from schoolbackend/.env>
```

Local `EMAIL_PROVIDER` stays `preview` so the automated tests can read one-time links. On Render, set these environment variables in the service dashboard (never commit secrets):

```env
NODE_ENV=production
EMAIL_PROVIDER=smtp
EMAIL_FROM="HRMS Platform <patilshibu@gmail.com>"
APP_BASE_URL=https://<your-render-frontend-url>
CORS_ORIGINS=https://<your-render-frontend-url>
MONGODB_URI=<the Atlas URI with /hrms>
JWT_SECRET=<new random 48-byte value>
JWT_REFRESH_SECRET=<different random 48-byte value>
SUPER_ADMIN_EMAIL=<your admin email>
SUPER_ADMIN_PASSWORD=<strong password — not the default>
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=patilshibu@gmail.com
SMTP_PASS=<Gmail App Password>
```

Boot fails fast if any required production value is missing, insecure (`http://` base URL/CORS), or still the default Super Admin password. No Apps Script needs to be uploaded for this setup — it is plain SMTP. Render's free tier permits outbound SMTP on port 587; if your host blocks it, switch to `EMAIL_PROVIDER=gmail` with `npm run gmail:authorize`, or upload `scripts/gmail-webhook.gs` and use the webhook provider.

## Verification

Run `cd backend && npm run test:email` (override recipient with `TEST_EMAIL_TO=you@example.com`). It sends one real email through the webhook and prints `{ "status": "SENT" }` only when the script replies `{ ok: true }`. Anything else (including a script syntax error) is reported as `FAILED` with the provider error in the backend log.

- `GET /api/v1/platform/email-logs` (Super Admin) shows delivery status, provider, template and metadata — never email bodies.
- Local development with `EMAIL_PROVIDER=preview` returns one-time links in API responses and prints them to the backend terminal, so the entire approval/reset/attendance flow can be tested without an inbox.
- Sensitive links are stored as `NULL` in the email log; only metadata is persisted.
