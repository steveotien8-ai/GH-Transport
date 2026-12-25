import { readFile } from 'node:fs/promises'
import pg from 'pg'
import bcrypt from 'bcryptjs'
import { randomUUID } from 'node:crypto'
import { createApp } from './app.js'

const required = ['DATABASE_URL', 'SESSION_SECRET', 'APP_URL', 'ADMIN_EMAIL', 'ADMIN_PASSWORD', 'RESEND_API_KEY', 'EMAIL_FROM']
for (const name of required) {
  if (!process.env[name]) throw new Error(`Missing required environment variable: ${name}`)
}
const production = process.env.NODE_ENV === 'production'
const appUrl = new URL(process.env.APP_URL)
if (appUrl.origin !== process.env.APP_URL || (production && appUrl.protocol !== 'https:')) {
  throw new Error('APP_URL must be an origin without a trailing slash; production requires HTTPS.')
}
if (process.env.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET must contain at least 32 characters.')
if (process.env.SESSION_SECRET.startsWith('replace-with-') || process.env.ADMIN_PASSWORD.startsWith('replace-with-')) {
  throw new Error('Replace the example session secret and administrator password before starting.')
}
if (process.env.ADMIN_PASSWORD.length < 12 || Buffer.byteLength(process.env.ADMIN_PASSWORD) > 72) {
  throw new Error('ADMIN_PASSWORD must be at least 12 characters and at most 72 UTF-8 bytes.')
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
await pool.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'))
const adminEmail = process.env.ADMIN_EMAIL.trim().toLowerCase()
const adminHash = await bcrypt.hash(process.env.ADMIN_PASSWORD, 12)
await pool.query(`INSERT INTO users (id,email,password_hash,role,name)
  VALUES ($1,$2,$3,'admin','Administrator') ON CONFLICT (email) DO NOTHING`, [randomUUID(), adminEmail, adminHash])
const admin = await pool.query('SELECT role FROM users WHERE email = $1', [adminEmail])
if (admin.rows[0]?.role !== 'admin') throw new Error('ADMIN_EMAIL belongs to a non-admin account.')

async function deliverEmail(email, subject, text) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM,
      to: [email],
      subject,
      text,
    }),
  })
  if (!response.ok) throw new Error(`Verification email provider returned ${response.status}.`)
}
const sendEmail = (email, link) => deliverEmail(email, 'Verify your email for GH Transport',
  `Use this link to verify your email and submit a transport enquiry. It expires in 30 minutes:\n\n${link}\n\nIf you did not request this, ignore this email.`)
const sendTrackingEmail = (email, code, url) => deliverEmail(email, 'Your GH Transport tracking code',
  `Your transport job has been assigned. Open ${url} and select Track a job, then enter this code:\n\n${code}\n\nThis code expires in 30 days. Keep it private: anyone with it can view this job's status and shared driver location.`)
const clearExpiredLocations = () => pool.query(`UPDATE jobs SET gps_sharing=false,gps_lat=NULL,gps_lon=NULL,gps_accuracy=NULL,gps_updated_at=NULL,
    gps_anchor_lat=NULL,gps_anchor_lon=NULL,gps_anchor_accuracy=NULL,gps_anchor_at=NULL
    WHERE gps_updated_at < now() - interval '15 minutes'`)
await clearExpiredLocations()
const cleanup = setInterval(() => {
  clearExpiredLocations().catch(error => console.error('GPS cleanup failed:', error))
}, 5 * 60 * 1000)
cleanup.unref()
const app = createApp({ pool, sessionSecret: process.env.SESSION_SECRET, appUrl: appUrl.origin, sendEmail, sendTrackingEmail, production })
const port = Number(process.env.PORT || 3000)
app.listen(port, '0.0.0.0', () => console.log(`GH Transport listening on port ${port}`))
