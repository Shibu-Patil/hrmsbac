/**
 * Sends one real email through the configured webhook provider.
 * Run from backend/:  npm run test:email
 * Override recipient: TEST_EMAIL_TO=you@example.com npm run test:email
 */
import { connectDb, closeDb } from '../dist/modules/database/database.js';
import { setEmailProvider, createEmailProvider } from '../dist/notifications/email.provider.js';
import { sendEmail } from '../dist/notifications/email.service.js';

await connectDb();
setEmailProvider(createEmailProvider('webhook'));
const to = process.env.TEST_EMAIL_TO ?? 'patilshibu@gmail.com';
const result = await sendEmail({
  to,
  subject: 'HRMS email service test',
  text: `Hello,\n\nThis is a test email from the HRMS webhook provider.\nSent at ${new Date().toISOString()}.`,
  template: 'test-email',
  metadata: { source: 'scripts/test-email.mjs' },
});
console.log(JSON.stringify(result, null, 2));
await closeDb();
process.exit(result.status === 'SENT' ? 0 : 1);
