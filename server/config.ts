// All settings come from environment variables. See .env.example for what each one means.
import { mkdirSync } from 'node:fs';
if (process.env.TMPDIR) mkdirSync(process.env.TMPDIR, { recursive: true, mode: 0o700 }); // on the data volume: a restore needs more room than /tmp has
const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`${k} is not set. Copy .env.example to .env and fill it in.`); return v };
const test = process.env.NODE_ENV === 'test';
export const config = {
  test,
  port: Number(process.env.PORT || 3000),
  baseDomain: need('BASE_DOMAIN').toLowerCase(), // crm.example.com, or localhost:3000 while developing
  https: process.env.HTTPS !== 'off',
  adminUrl: process.env.DATABASE_ADMIN_URL || '', // owner of the tables: migrations and whole-system backup only
  appUrl: need('DATABASE_URL'), // role nexus_app, always behind row level security
  masterKey: need('MASTER_KEY'),
  masterKeyOld: process.env.MASTER_KEY_OLD || '', // only while the key is being changed: scripts/new-master-key.sh
  internalKey: process.env.INTERNAL_KEY || '',
  dataDir: process.env.DATA_DIR || './data',
  smtp: process.env.SMTP_URL || '', mailFrom: process.env.MAIL_FROM || '',
  pdf: (process.env.PDF_URL || '').replace(/\/$/, ''), // the container that makes PDF files; empty: people print from the browser
  privateMail: test || process.env.MAIL_PRIVATE === 'on', // a mail server inside your own network
  privateAi: test || process.env.AI_PRIVATE === 'on', // an AI model server inside your own network
  google: { id: process.env.GOOGLE_CLIENT_ID || '', secret: process.env.GOOGLE_CLIENT_SECRET || '' },
  // Only the automated tests may point these at a fake server.
  googleApi: (test && process.env.TEST_GOOGLE) || '', s3Api: (test && process.env.TEST_S3) || '', twilioApi: (test && process.env.TEST_TWILIO) || '', aiApi: (test && process.env.TEST_AI) || '', stripeApi: (test && process.env.TEST_STRIPE) || '', paypalApi: (test && process.env.TEST_PAYPAL) || '',
  outApi: (test && process.env.TEST_OUT) || '',
  // The video server that runs beside this program (docs/VIDEO.md). api: how this program reaches it, url: how browsers do.
  video: { domain: (process.env.VIDEO_DOMAIN || '').toLowerCase(), turn: (process.env.VIDEO_TURN || '').toLowerCase(), url: process.env.VIDEO_URL || (process.env.VIDEO_DOMAIN ? `wss://${process.env.VIDEO_DOMAIN.toLowerCase()}` : ''), api: process.env.VIDEO_API || '', key: process.env.VIDEO_KEY || '', secret: process.env.VIDEO_SECRET || '', record: process.env.VIDEO_RECORDING === 'on', dir: process.env.VIDEO_DIR || `${process.env.DATA_DIR || './data'}/video` },
  licence: { key: process.env.LICENCE_KEY || '', server: process.env.LICENCE_SERVER || '' }, // only for copies that were bought
};
export const baseHost = config.baseDomain.split(':')[0];
export const urlFor = (host: string) => { const port = config.baseDomain.split(':')[1]; return `${config.https ? 'https' : 'http'}://${host}${port ? ':' + port : ''}` };
