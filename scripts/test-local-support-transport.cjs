/* LocalSupportFlowTest.py starts this only with a disposable local server and database. */
const { fetch } = require('undici');
const { submitSupportRequest, SUPPORT_SUBMISSION_URL } = require('../main/feedback/supportSubmission');
const { execFileSync } = require('child_process');

const endpoint = new URL(process.env.ARC_LOCAL_TEST_SUBMISSION_URL || '');
if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || endpoint.pathname !== '/api/submit-ticket.php') {
  throw new Error('Expected local test server');
}
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const localFetch = (url, options) => {
  if (url !== SUPPORT_SUBMISSION_URL) throw new Error('Unexpected ARC submission URL');
  return fetch(endpoint, options);
};
async function run() {
await submitSupportRequest({
  email: 'local-flow@example.invalid', impact: 'minor', subject: 'Flow test', body: 'User report',
  images: [{ name: 'user.png', bytes: png }], privacyConsent: true,
  diagnostics: { v: 1, events: [{ code: 'app_started', level: 'info', at: 1 }] }
}, '0.1.19', 'test-policy', localFetch);
await submitSupportRequest({
  email: 'no-diagnostics@example.invalid', impact: 'minor', subject: 'Without attachments', body: 'Test only',
  images: [], privacyConsent: true, diagnostics: null
}, '0.1.19', 'test-policy', localFetch);
const dbName = /(?:^|;)dbname=(arc_flow_test_[0-9a-f]{16})(?:;|$)/.exec(process.env.ARC_DB_DSN || '')?.[1];
const mysql = process.env.ARC_LOCAL_MYSQL_EXE;
if (!dbName || !mysql) throw new Error('Missing isolated test database');
const query = "SELECT IF(t.diagnostics_json IS NULL, 1, 0), (SELECT COUNT(*) FROM support_attachments f JOIN support_messages m ON m.id=f.message_id WHERE m.ticket_id=t.id), (SELECT COUNT(*) FROM consent_events e WHERE e.contact_id=t.contact_id AND e.purpose='support_diagnostics') FROM support_tickets t JOIN contacts c ON c.id=t.contact_id WHERE c.email_normalized='no-diagnostics@example.invalid'";
const result = execFileSync(mysql, ['--protocol=tcp', '--host=127.0.0.1', '--port=33317', '--user=root', '--batch', '--skip-column-names', dbName, '-e', query], { encoding: 'utf8' }).trim();
if (result !== '1\t0\t0') throw new Error('No-diagnostics submission stored unexpected data');
}
run().then(() => {
  process.stdout.write('ARC transport submitted image and diagnostic data to local server.\n');
  process.stdout.write('ARC transport submitted without attachments or diagnostics; no diagnostic consent stored.\n');
}, (error) => { console.error(error); process.exitCode = 1; });
