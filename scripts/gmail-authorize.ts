import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';

/** One-time OAuth helper for EMAIL_PROVIDER=gmail. See docs/EMAIL_DEPLOYMENT.md. */
const PORT = 4123;
const REDIRECT_URI = `http://localhost:${PORT}/callback`;
const SCOPE = 'https://www.googleapis.com/auth/gmail.send';

const clientId = process.env.GMAIL_CLIENT_ID?.trim();
const clientSecret = process.env.GMAIL_CLIENT_SECRET?.trim();
if (!clientId || !clientSecret) {
  console.error('Set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET before running this script.');
  process.exit(1);
}

const state = randomBytes(16).toString('hex');
const authorizeUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
authorizeUrl.searchParams.set('client_id', clientId);
authorizeUrl.searchParams.set('redirect_uri', REDIRECT_URI);
authorizeUrl.searchParams.set('response_type', 'code');
authorizeUrl.searchParams.set('scope', SCOPE);
authorizeUrl.searchParams.set('access_type', 'offline');
authorizeUrl.searchParams.set('prompt', 'consent');
authorizeUrl.searchParams.set('state', state);

const server = createServer(async (req, res) => {
  const incoming = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  if (incoming.pathname !== '/callback') {
    res.writeHead(404).end('Not found');
    return;
  }
  const code = incoming.searchParams.get('code');
  if (!code || incoming.searchParams.get('state') !== state) {
    res.writeHead(400).end('Invalid OAuth callback');
    return;
  }
  try {
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: REDIRECT_URI,
        grant_type: 'authorization_code',
      }),
    });
    if (!response.ok) throw new Error(`Token exchange failed (${response.status}): ${await response.text()}`);
    const tokens = (await response.json()) as { refresh_token?: string; access_token?: string };
    res
      .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      .end('<h1>Authorization complete</h1><p>Close this tab and check the terminal.</p>');
    process.stdout.write(
      `\nGMAIL_REFRESH_TOKEN=${tokens.refresh_token ?? '(missing — revoke access and retry)'}\n` +
        `ACCESS_TOKEN_RECEIVED=${Boolean(tokens.access_token)}\n`,
    );
    server.close();
  } catch (error) {
    res.writeHead(500).end('Token exchange failed');
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    server.close();
    process.exitCode = 1;
  }
});

server.listen(PORT, () => {
  process.stdout.write(`Open this URL to authorize Gmail sending:\n\n${authorizeUrl.toString()}\n\n`);
});
