import express from 'express'
import session from 'express-session'
import connectPgSimple from 'connect-pg-simple'
import helmet from 'helmet'
import { rateLimit } from 'express-rate-limit'
import bcrypt from 'bcryptjs'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { calculatePrice, readRoutePrices } from './pricing.js'
import { detectsDeparture } from './tracking.js'
import { invoiceAmounts } from './billing.js'

const emailSchema = z.email().max(254).transform(value => value.toLowerCase())
const text = max => z.string().trim().min(1).max(max)
const percentage = z.union([z.number(), z.string().trim().min(1)]).pipe(z.coerce.number().finite().min(0).max(500))
const date = z.iso.date()
const hash = value => createHash('sha256').update(value).digest('hex')
const routeKey = value => value.trim().toLowerCase()
const isGlasgow = value => ['glasgow', 'abp', 'penston', 'abp penston', 'penston abp'].includes(routeKey(value))
const routeTarget = (origin, destination) => isGlasgow(destination) && !isGlasgow(origin) ? origin : destination
const activeStatuses = ['assigned', 'collected', 'in_transit', 'arrived']
const jobStatuses = ['new', ...activeStatuses, 'completed', 'cancelled']
const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next)
class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

export function createApp({ pool, sessionStore, sessionSecret, appUrl, sendEmail, sendTrackingEmail, production = false, clock = () => new Date() }) {
  const app = express()
  if (production) app.set('trust proxy', 1)
  app.use(helmet({ contentSecurityPolicy: production ? undefined : false }))
  const rateMessage = { error: 'Too many requests. Please try again later.' }
  app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false, message: rateMessage }))
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
  const PgStore = connectPgSimple(session)
  app.use(session({
    store: sessionStore || new PgStore({ pool, createTableIfMissing: true }),
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, secure: production, sameSite: 'strict', maxAge: 24 * 60 * 60 * 1000 },
  }))
  app.use('/api', (req, res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const origin = req.get('origin')
      if (origin && origin !== appUrl) return res.status(403).json({ error: 'Invalid request origin.' })
      if (!req.is('application/json') && !req.is('application/octet-stream')) {
        return res.status(415).json({ error: 'Unsupported content type.' })
      }
    }
    next()
  })
  app.use(express.json({ limit: '32kb' }))
  const authLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 15, standardHeaders: 'draft-8', legacyHeaders: false, message: rateMessage })
  const estimateLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false, message: rateMessage })
  const trackingLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 15, standardHeaders: 'draft-8', legacyHeaders: false, message: rateMessage })
  const requireRole = role => (req, res, next) => {
    if (req.session.user?.role !== role) return res.status(403).json({ error: 'Please sign in with the appropriate account.' })
    next()
  }
  const regenerate = req => new Promise((resolve, reject) => req.session.regenerate(err => err ? reject(err) : resolve()))
  const save = req => new Promise((resolve, reject) => req.session.save(err => err ? reject(err) : resolve()))
  const query = (...args) => pool.query(...args)
  const benchmarksReady = async (dbQuery = query) => (await dbQuery("SELECT value FROM settings WHERE key='benchmark_labels_normalized'")).rows[0].value === 'true'
  const rangesReady = async (dbQuery = query) => (await dbQuery("SELECT value FROM settings WHERE key='benchmark_ranges_ready'")).rows[0].value === 'true'

  app.use('/api', async (req, _res, next) => {
    if (req.session.user?.role === 'driver') {
      const active = await query("SELECT id FROM users WHERE id=$1 AND role='driver' AND closed_at IS NULL", [req.session.user.id])
      if (!active.rows.length) {
        delete req.session.user
        await save(req)
      }
    }
    next()
  })

  async function getPercentages(destination, travelDate, driver, jobFee = 0, dbQuery = query) {
    const settings = await dbQuery("SELECT value FROM settings WHERE key = 'default_fee'")
    const rules = await dbQuery('SELECT kind, target, start_date, end_date, percentage FROM fee_rules WHERE active = true')
    const ready = await benchmarksReady(dbQuery)
    return [Number(settings.rows[0].value), Number(jobFee), ...rules.rows.filter(rule =>
      (ready && rule.kind === 'route' && rule.target.toLowerCase() === destination.toLowerCase()) ||
      (rule.kind === 'date' && rule.start_date <= travelDate && rule.end_date >= travelDate) ||
      (rule.kind === 'driver' && driver && rule.target === driver)
    ).map(rule => Number(rule.percentage))]
  }

  async function estimate(origin, destination, travelDate, dbQuery = query) {
    let routes = await dbQuery('SELECT base_pence FROM manual_routes WHERE origin_key=$1 AND destination_key=$2', [routeKey(origin), routeKey(destination)])
    let minBasePence
    const target = routeTarget(origin, destination)
    if (!routes.rows.length && (isGlasgow(origin) !== isGlasgow(destination)) && await benchmarksReady(dbQuery) && await rangesReady(dbQuery)) {
      routes = await dbQuery('SELECT base_pence,min_base_pence FROM routes WHERE lower(name) = lower($1)', [target.trim()])
      if (routes.rows.length) minBasePence = routes.rows[0].min_base_pence
    }
    if (!routes.rows.length) return null
    const basePence = routes.rows[0].base_pence
    if (minBasePence === null) throw new Error('Imported route range is missing. Reimport the workbook.')
    const percentages = await getPercentages(target, travelDate, null, 0, dbQuery)
    return { basePence, total: calculatePrice(basePence, percentages), minTotal: calculatePrice(minBasePence ?? basePence, percentages) }
  }

  app.get('/api/session', (req, res) => res.json({ user: req.session.user || null, customerEmail: req.session.customerEmail || null }))
  app.get('/api/routes', asyncRoute(async (req, res) => {
    if (!req.session.customerEmail) return res.status(403).json({ error: 'Verify your email before viewing route suggestions.' })
    if (!await benchmarksReady() || !await rangesReady()) return res.json({ routes: [] })
    const result = await query('SELECT name FROM routes ORDER BY name')
    res.json({ routes: result.rows.map(row => row.name).filter(name => !isGlasgow(name)) })
  }))
  app.get('/api/activity-clock', asyncRoute(async (_req, res) => {
    const row = (await query("SELECT started_at FROM activity_clock WHERE id='default'")).rows[0]
    const startedAt = row ? new Date(row.started_at).getTime() : NaN
    const serverTime = clock().getTime()
    if (!Number.isFinite(startedAt) || !Number.isFinite(serverTime) || startedAt > serverTime) {
      throw new Error('Activity clock is missing or invalid.')
    }
    res.json({ startedAt, serverTime })
  }))
  app.post('/api/estimate', estimateLimit, asyncRoute(async (req, res) => {
    if (!req.session.customerEmail) return res.status(403).json({ error: 'Verify your email before requesting an estimate.' })
    const input = z.object({ origin: text(200), destination: text(200), travelDate: date }).parse(req.body)
    const result = await estimate(input.origin, input.destination, input.travelDate)
    res.json({ estimatePence: result?.total ?? null, estimateMinPence: result?.minTotal ?? null })
  }))
  app.post('/api/login', authLimit, asyncRoute(async (req, res) => {
    const input = z.object({ email: emailSchema, password: z.string().max(200) }).parse(req.body)
    if (Buffer.byteLength(input.password, 'utf8') > 72) return res.status(401).json({ error: 'Incorrect email or password.' })
    const result = await query('SELECT id, email, password_hash, role, name FROM users WHERE email = $1 AND closed_at IS NULL', [input.email])
    const user = result.rows[0]
    if (!user || !(await bcrypt.compare(input.password, user.password_hash))) {
      return res.status(401).json({ error: 'Incorrect email or password.' })
    }
    await regenerate(req)
    req.session.user = { id: user.id, email: user.email, role: user.role, name: user.name }
    await save(req)
    res.json({ user: req.session.user })
  }))
  app.post('/api/logout', (req, res, next) => req.session.destroy(err => {
    if (err) return next(err)
    res.clearCookie('connect.sid')
    res.json({ ok: true })
  }))
  app.post('/api/drivers/register', authLimit, asyncRoute(async (req, res) => {
    const input = z.object({
      name: text(120), email: emailSchema, password: z.string().min(12).max(72),
      phone: text(40), hasTruck: z.boolean(), locations: text(1000),
    }).parse(req.body)
    if (Buffer.byteLength(input.password, 'utf8') > 72) return res.status(400).json({ error: 'Password must be at most 72 UTF-8 bytes.' })
    const id = randomUUID()
    const passwordHash = await bcrypt.hash(input.password, 12)
    try {
      await query('INSERT INTO users (id,email,password_hash,role,name,phone,has_truck,locations) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [id, input.email, passwordHash, 'driver', input.name, input.phone, input.hasTruck, input.locations])
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'An account already exists for that email.' })
      throw error
    }
    await regenerate(req)
    req.session.user = { id, email: input.email, role: 'driver', name: input.name }
    await save(req)
    res.status(201).json({ user: req.session.user })
  }))
  app.delete('/api/driver/account', requireRole('driver'), authLimit, asyncRoute(async (req, res) => {
    const { password } = z.object({ password: z.string().min(1).max(200) }).parse(req.body)
    if (Buffer.byteLength(password, 'utf8') > 72) return res.status(401).json({ error: 'Incorrect password.' })
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const driver = (await client.query("SELECT password_hash FROM users WHERE id=$1 AND role='driver' AND closed_at IS NULL FOR UPDATE", [req.session.user.id])).rows[0]
      if (!driver || !await bcrypt.compare(password, driver.password_hash)) throw new RequestError(401, 'Incorrect password.')
      const pending = await client.query(`SELECT id FROM jobs WHERE assigned_driver=$1 AND
        (status IN ('assigned','collected','in_transit','arrived') OR
        (payee_type='driver' AND agreed_pay_pence IS NOT NULL AND payout_paid=false AND id IN (SELECT job_id FROM invoices))) LIMIT 1`, [req.session.user.id])
      if (pending.rows.length) throw new RequestError(409, 'Contact GH Transport before closing an account with an active job or unpaid amount.')
      await client.query("UPDATE users SET closed_at=$1,password_hash='' WHERE id=$2", [clock(), req.session.user.id])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally { client.release() }
    try {
      await new Promise((resolve, reject) => req.session.destroy(err => err ? reject(err) : resolve()))
    } catch (error) {
      console.error('Account closed but session destruction failed:', error)
      return res.status(500).json({ error: 'Your account was closed, but sign-out failed. Close your browser and contact GH Transport if needed.' })
    }
    res.clearCookie('connect.sid')
    res.json({ ok: true })
  }))
  app.get('/api/driver/jobs', requireRole('driver'), asyncRoute(async (req, res) => {
    const jobs = await query(`SELECT id, pickup, destination, travel_date, goods, status,
      CASE WHEN payee_type='driver' THEN agreed_pay_pence ELSE NULL END AS owed_pence,
      CASE WHEN payee_type='driver' THEN payout_paid ELSE NULL END AS payout_paid
      FROM jobs WHERE assigned_driver = $1 AND (status IN ('assigned', 'collected', 'in_transit', 'arrived', 'completed')
        OR (status IN ('new','cancelled') AND id IN (SELECT job_id FROM invoices))) ORDER BY created_at DESC`, [req.session.user.id])
    res.json(jobs.rows)
  }))
  app.post('/api/driver/jobs/:id/location/start', requireRole('driver'), asyncRoute(async (req, res) => {
    const result = await query(`UPDATE jobs SET gps_sharing=true,gps_lat=NULL,gps_lon=NULL,gps_accuracy=NULL,gps_updated_at=$3,
      gps_anchor_lat=NULL,gps_anchor_lon=NULL,gps_anchor_accuracy=NULL,gps_anchor_at=NULL
      WHERE id=$1 AND assigned_driver=$2 AND status IN ('assigned','collected','in_transit','arrived') RETURNING id`,
    [req.params.id, req.session.user.id, clock()])
    if (!result.rows.length) return res.status(404).json({ error: 'Active assigned job not found.' })
    res.json({ ok: true })
  }))
  app.post('/api/driver/jobs/:id/location', requireRole('driver'), asyncRoute(async (req, res) => {
    const input = z.object({
      latitude: z.number().finite().min(-90).max(90),
      longitude: z.number().finite().min(-180).max(180),
      accuracy: z.number().finite().min(0).max(10000),
    }).parse(req.body)
    const found = await query('SELECT * FROM jobs WHERE id=$1 AND assigned_driver=$2', [req.params.id, req.session.user.id])
    const job = found.rows[0]
    if (!job || !activeStatuses.includes(job.status)) return res.status(404).json({ error: 'Active assigned job not found.' })
    if (!job.gps_sharing) return res.status(403).json({ error: 'Start location sharing before sending an update.' })
    const now = clock()
    let anchor = job.gps_anchor_at ? { latitude: job.gps_anchor_lat, longitude: job.gps_anchor_lon, accuracy: job.gps_anchor_accuracy, at: job.gps_anchor_at } : null
    let departed = false
    if (job.status === 'collected' && input.accuracy <= 100) {
      if (!anchor || now.getTime() - new Date(anchor.at).getTime() > 15 * 60 * 1000) {
        anchor = { ...input, at: now }
      } else {
        departed = detectsDeparture(anchor, input, now)
      }
    }
    const result = await query(`UPDATE jobs SET gps_lat=$1,gps_lon=$2,gps_accuracy=$3,gps_updated_at=$4,
      gps_anchor_lat=$5,gps_anchor_lon=$6,gps_anchor_accuracy=$7,gps_anchor_at=$8,
      status=$9,trip_started_at=$10,departure_source=$11,revision=revision+$15
      WHERE id=$12 AND assigned_driver=$13 AND status=$14 AND gps_sharing=true RETURNING status`, [
      input.latitude, input.longitude, input.accuracy, now,
      anchor?.latitude ?? null, anchor?.longitude ?? null, anchor?.accuracy ?? null, anchor?.at ?? null,
      departed ? 'in_transit' : job.status, departed ? now : job.trip_started_at, departed ? 'gps' : job.departure_source,
      job.id, req.session.user.id, job.status, departed ? 1 : 0,
    ])
    if (!result.rows.length) {
      const current = await query(`UPDATE jobs SET gps_lat=$1,gps_lon=$2,gps_accuracy=$3,gps_updated_at=$4
        WHERE id=$5 AND assigned_driver=$6 AND gps_sharing=true AND status IN ('assigned','collected','in_transit','arrived') RETURNING status`,
      [input.latitude, input.longitude, input.accuracy, now, job.id, req.session.user.id])
      if (!current.rows.length) return res.status(409).json({ error: 'Job changed. Refresh your dashboard before sharing again.' })
      return res.json({ status: current.rows[0].status, departureDetected: false })
    }
    res.json({ status: result.rows[0].status, departureDetected: departed })
  }))
  app.delete('/api/driver/jobs/:id/location', requireRole('driver'), asyncRoute(async (req, res) => {
    const result = await query(`UPDATE jobs SET gps_sharing=false,gps_lat=NULL,gps_lon=NULL,gps_accuracy=NULL,gps_updated_at=NULL,
      gps_anchor_lat=NULL,gps_anchor_lon=NULL,gps_anchor_accuracy=NULL,gps_anchor_at=NULL
      WHERE id=$1 AND assigned_driver=$2 RETURNING id`, [req.params.id, req.session.user.id])
    if (!result.rows.length) return res.status(404).json({ error: 'Assigned job not found.' })
    res.json({ ok: true })
  }))
  app.get('/api/driver/profile', requireRole('driver'), asyncRoute(async (req, res) => {
    const result = await query('SELECT name,phone,has_truck,locations FROM users WHERE id = $1', [req.session.user.id])
    if (!result.rows.length) return res.status(404).json({ error: 'Driver profile not found.' })
    res.json(result.rows[0])
  }))
  app.put('/api/driver/profile', requireRole('driver'), asyncRoute(async (req, res) => {
    const input = z.object({ name: text(120), phone: text(40), hasTruck: z.boolean(), locations: text(1000) }).parse(req.body)
    await query('UPDATE users SET name=$1, phone=$2, has_truck=$3, locations=$4 WHERE id=$5',
      [input.name, input.phone, input.hasTruck, input.locations, req.session.user.id])
    req.session.user.name = input.name
    res.json({ ok: true })
  }))
  app.post('/api/customer/send-link', authLimit, asyncRoute(async (req, res) => {
    const { email } = z.object({ email: emailSchema }).parse(req.body)
    const token = randomBytes(32).toString('base64url')
    const tokenHash = hash(token)
    await query('DELETE FROM verification_tokens WHERE expires_at <= now()')
    await query("INSERT INTO verification_tokens (token_hash, email, expires_at) VALUES ($1,$2,now() + interval '30 minutes')", [tokenHash, email])
    try {
      await sendEmail(email, `${appUrl}/verify#${token}`)
    } catch (error) {
      await query('DELETE FROM verification_tokens WHERE token_hash = $1', [tokenHash])
      throw error
    }
    res.json({ ok: true })
  }))
  app.post('/api/customer/verify', authLimit, asyncRoute(async (req, res) => {
    const { token } = z.object({ token: z.string().min(40).max(100) }).parse(req.body)
    const result = await query('DELETE FROM verification_tokens WHERE token_hash = $1 AND expires_at > now() RETURNING email', [hash(token)])
    if (!result.rows.length) return res.status(400).json({ error: 'This link is invalid or has expired. Request a new one.' })
    await regenerate(req)
    req.session.customerEmail = result.rows[0].email
    await save(req)
    res.json({ email: req.session.customerEmail })
  }))
  app.post('/api/jobs', asyncRoute(async (req, res) => {
    if (!req.session.customerEmail) return res.status(403).json({ error: 'Verify your email before submitting an enquiry.' })
    const input = z.object({
      name: text(120), phone: text(40), pickup: text(250), origin: text(200),
      destination: text(200), travelDate: date, goods: text(2000),
    }).parse(req.body)
    const quote = await estimate(input.origin, input.destination, input.travelDate)
    const id = randomUUID()
    await query(`INSERT INTO jobs (id, customer_email, customer_name, phone, pickup, origin_area, destination, travel_date, goods, base_pence, initial_estimate_pence, initial_estimate_min_pence)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, req.session.customerEmail, input.name, input.phone, input.pickup, input.origin, input.destination, input.travelDate, input.goods, quote?.basePence ?? null, quote?.total ?? null, quote?.minTotal ?? null])
    res.status(201).json({ id, estimatePence: quote?.total ?? null, estimateMinPence: quote?.minTotal ?? null })
  }))
  app.post('/api/tracking/access', trackingLimit, asyncRoute(async (req, res) => {
    const { code } = z.object({ code: z.string().max(80) }).parse(req.body)
    const normalized = code.replace(/[\s-]/g, '').toUpperCase()
    if (!/^[0-9A-F]{32}$/.test(normalized)) return res.status(400).json({ error: 'Invalid tracking code.' })
    const trackingHash = hash(normalized)
    const result = await query('SELECT id FROM jobs WHERE tracking_hash=$1 AND tracking_expires_at > $2', [trackingHash, clock()])
    if (!result.rows.length) return res.status(400).json({ error: 'Invalid tracking code.' })
    req.session.trackingHash = trackingHash
    req.session.trackingValidUntil = clock().getTime() + 2 * 60 * 60 * 1000
    await save(req)
    res.json({ ok: true })
  }))
  app.post('/api/tracking/leave', asyncRoute(async (req, res) => {
    delete req.session.trackingHash
    delete req.session.trackingValidUntil
    await save(req)
    res.json({ ok: true })
  }))
  app.get('/api/tracking', asyncRoute(async (req, res) => {
    if (!req.session.trackingHash || !req.session.trackingValidUntil || req.session.trackingValidUntil <= clock().getTime()) return res.status(403).json({ error: 'Enter your tracking code.' })
    const result = await query(`SELECT status, pickup, destination, duration_minutes, trip_started_at, departure_source,
      gps_sharing,gps_lat, gps_lon, gps_accuracy, gps_updated_at FROM jobs WHERE tracking_hash=$1 AND tracking_expires_at > $2`, [req.session.trackingHash, clock()])
    const job = result.rows[0]
    if (!job) return res.status(403).json({ error: 'This tracking code is no longer valid. Enter your latest code.' })
    const age = job.gps_updated_at ? clock().getTime() - new Date(job.gps_updated_at).getTime() : Infinity
    const location = job.gps_sharing && age >= 0 && age <= 15 * 60 * 1000 && job.gps_lat !== null
      ? { latitude: job.gps_lat, longitude: job.gps_lon, accuracy: job.gps_accuracy, updatedAt: job.gps_updated_at, fresh: age < 2 * 60 * 1000 }
      : null
    const eta = job.trip_started_at && job.duration_minutes
      ? new Date(new Date(job.trip_started_at).getTime() + job.duration_minutes * 60000).toISOString()
      : null
    res.set('Cache-Control', 'no-store')
    res.json({ status: job.status, pickup: job.pickup, destination: job.destination, durationMinutes: job.duration_minutes, departureSource: job.departure_source, eta, location })
  }))
  app.get('/api/admin/data', requireRole('admin'), asyncRoute(async (_req, res) => {
    const [drivers, jobs, rules, settings, routes, manualRoutes, businesses, invoices, invoiceSettings, ready, rangeReady] = await Promise.all([
      query("SELECT id,name,email,phone,has_truck,locations,closed_at FROM users WHERE role = 'driver' ORDER BY name"),
      query(`SELECT id,customer_email,customer_name,phone,pickup,origin_area,destination,travel_date,goods,
        base_pence,initial_estimate_pence,initial_estimate_min_pence,assigned_driver,job_fee,quoted_pence,status,created_at,
        duration_minutes,revision,trip_started_at,departure_source,tracking_email_status,gps_lat,gps_lon,gps_accuracy,gps_updated_at,
        customer_business_id,billing_address,provider_id,payee_type,agreed_pay_pence,payout_paid
        FROM jobs ORDER BY created_at DESC`),
      query('SELECT * FROM fee_rules ORDER BY kind, id'),
      query("SELECT value FROM settings WHERE key = 'default_fee'"),
      query('SELECT name, base_pence, min_base_pence, warning FROM routes ORDER BY name'),
      query('SELECT origin,destination,base_pence FROM manual_routes ORDER BY origin,destination'),
      query('SELECT * FROM businesses ORDER BY name'),
      query('SELECT * FROM invoices ORDER BY issued_at DESC'),
      query("SELECT * FROM invoice_settings WHERE id='default'"),
      benchmarksReady(),
      rangesReady(),
    ])
    res.set('Cache-Control', 'no-store')
    res.json({ drivers: drivers.rows, jobs: jobs.rows, rules: ready ? rules.rows : rules.rows.map(rule => rule.kind === 'route' ? { ...rule, target: null } : rule), defaultFee: Number(settings.rows[0].value), routes: ready ? routes.rows : [], manualRoutes: manualRoutes.rows, businesses: businesses.rows, invoices: invoices.rows, invoiceSettings: invoiceSettings.rows[0], benchmarkNeedsImport: !ready || !rangeReady })
  }))
  const businessInput = z.object({ name: text(120), role: z.enum(['customer', 'provider', 'both']), email: emailSchema, phone: text(40), address: text(1000) })
  app.post('/api/admin/businesses', requireRole('admin'), asyncRoute(async (req, res) => {
    const input = businessInput.parse(req.body)
    const id = randomUUID()
    await query('INSERT INTO businesses (id,name,role,email,phone,address) VALUES ($1,$2,$3,$4,$5,$6)', [id, input.name, input.role, input.email, input.phone, input.address])
    res.status(201).json({ id })
  }))
  app.put('/api/admin/businesses/:id', requireRole('admin'), asyncRoute(async (req, res) => {
    const input = businessInput.parse(req.body)
    const result = await query('UPDATE businesses SET name=$1,role=$2,email=$3,phone=$4,address=$5 WHERE id=$6 RETURNING id', [input.name, input.role, input.email, input.phone, input.address, req.params.id])
    if (!result.rows.length) return res.status(404).json({ error: 'Business not found.' })
    res.json({ ok: true })
  }))
  app.post('/api/admin/jobs', requireRole('admin'), asyncRoute(async (req, res) => {
    const input = z.object({ businessId: text(100), pickup: text(250), origin: text(200), destination: text(200), travelDate: date, goods: text(2000) }).parse(req.body)
    const business = (await query("SELECT * FROM businesses WHERE id=$1 AND role IN ('customer','both')", [input.businessId])).rows[0]
    if (!business) return res.status(400).json({ error: 'Select a customer business.' })
    const quote = await estimate(input.origin, input.destination, input.travelDate)
    const id = randomUUID()
    await query(`INSERT INTO jobs (id,customer_email,customer_name,phone,pickup,origin_area,destination,travel_date,goods,base_pence,initial_estimate_pence,initial_estimate_min_pence,customer_business_id,billing_address)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [id, business.email, business.name, business.phone, input.pickup, input.origin, input.destination, input.travelDate, input.goods, quote?.basePence ?? null, quote?.total ?? null, quote?.minTotal ?? null, business.id, business.address])
    res.status(201).json({ id })
  }))
  app.put('/api/admin/invoice-settings', requireRole('admin'), asyncRoute(async (req, res) => {
    const input = z.object({
      legalName: z.string().trim().max(120), address: z.string().trim().max(1000),
      email: z.union([emailSchema, z.literal('')]), vatNumber: z.string().trim().max(40),
      vatRegistered: z.boolean(), paymentDays: z.number().int().min(0).max(365),
    }).parse(req.body)
    if (input.vatRegistered && !input.vatNumber) return res.status(400).json({ error: 'A VAT number is required to confirm registration.' })
    await query("UPDATE invoice_settings SET legal_name=$1,address=$2,email=$3,vat_number=$4,vat_registered=$5,payment_days=$6 WHERE id='default'",
      [input.legalName, input.address, input.email, input.vatNumber, input.vatRegistered, input.paymentDays])
    res.json({ ok: true })
  }))
  app.put('/api/admin/routes', requireRole('admin'), asyncRoute(async (req, res) => {
    const input = z.object({ origin: text(100), destination: text(200), basePence: z.number().int().min(1).max(100000000) }).parse(req.body)
    await query(`INSERT INTO manual_routes (origin_key,destination_key,origin,destination,base_pence) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (origin_key,destination_key) DO UPDATE SET origin=$3,destination=$4,base_pence=$5`,
    [routeKey(input.origin), routeKey(input.destination), input.origin, input.destination, input.basePence])
    res.json({ ok: true })
  }))
  app.delete('/api/admin/routes', requireRole('admin'), asyncRoute(async (req, res) => {
    const input = z.object({ origin: text(100), destination: text(200) }).parse(req.body)
    const result = await query('DELETE FROM manual_routes WHERE origin_key=$1 AND destination_key=$2 RETURNING origin', [routeKey(input.origin), routeKey(input.destination)])
    if (!result.rows.length) return res.status(404).json({ error: 'Manual route not found.' })
    res.json({ ok: true })
  }))
  app.post('/api/admin/import', requireRole('admin'), express.raw({ type: 'application/octet-stream', limit: '5mb' }), asyncRoute(async (req, res) => {
    if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: 'Upload an XLSX workbook.' })
    const { routes, skipped, normalizeLabel } = await readRoutePrices(req.body)
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const rules = (await client.query("SELECT id,target FROM fee_rules WHERE kind='route'")).rows
      const normalized = rules.map(rule => ({ ...rule, normalized: normalizeLabel(rule.target) }))
      if (normalized.some(rule => rule.normalized !== rule.target && normalized.some(other => other.id !== rule.id && other.normalized.toLowerCase() === rule.normalized.toLowerCase()))) {
        throw new RequestError(409, 'Conflicting route adjustments must be resolved before importing. Remove the conflicting legacy adjustments and add them again after import.')
      }
      for (const rule of normalized) {
        if (rule.normalized !== rule.target) await client.query('UPDATE fee_rules SET target=$1 WHERE id=$2', [rule.normalized, rule.id])
      }
      await client.query('DELETE FROM routes')
      for (const route of routes) await client.query('INSERT INTO routes (name, base_pence, min_base_pence, warning) VALUES ($1,$2,$3,$4)', [route.name, route.basePence, route.minBasePence, route.warning])
      await client.query("UPDATE settings SET value='true' WHERE key='benchmark_labels_normalized'")
      await client.query("UPDATE settings SET value='true' WHERE key='benchmark_ranges_ready'")
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally { client.release() }
    res.json({ imported: routes.length, skipped })
  }))
  app.put('/api/admin/default-fee', requireRole('admin'), asyncRoute(async (req, res) => {
    const { value } = z.object({ value: percentage }).parse(req.body)
    await query("UPDATE settings SET value = $1 WHERE key = 'default_fee'", [String(value)])
    res.json({ ok: true })
  }))
  app.post('/api/admin/rules', requireRole('admin'), asyncRoute(async (req, res) => {
    const input = z.object({
      kind: z.enum(['route', 'date', 'driver']), target: z.string().max(200).optional(),
      startDate: z.string().optional(), endDate: z.string().optional(), percentage,
    }).parse(req.body)
    if (input.kind === 'date') {
      if (!date.safeParse(input.startDate).success || !date.safeParse(input.endDate).success || input.startDate > input.endDate) {
        return res.status(400).json({ error: 'Enter a valid start and end date.' })
      }
    } else if (!input.target?.trim()) return res.status(400).json({ error: 'Select a route or driver.' })
    if (input.kind === 'driver') {
      const driver = await query("SELECT id FROM users WHERE id = $1 AND role = 'driver' AND closed_at IS NULL", [input.target])
      if (!driver.rows.length) return res.status(400).json({ error: 'Driver not found.' })
    }
    if (input.kind === 'route') {
      if (!await benchmarksReady()) return res.status(409).json({ error: 'Reimport the benchmark workbook before managing route adjustments.' })
      const route = await query('SELECT name FROM routes WHERE name = $1', [input.target])
      const manual = await query('SELECT destination FROM manual_routes WHERE destination_key = $1', [routeKey(input.target)])
      if (!route.rows.length && !manual.rows.length) return res.status(400).json({ error: 'Route not found.' })
    }
    await query('INSERT INTO fee_rules (id,kind,target,start_date,end_date,percentage) VALUES ($1,$2,$3,$4,$5,$6)',
      [randomUUID(), input.kind, input.target || null, input.startDate || null, input.endDate || null, input.percentage])
    res.status(201).json({ ok: true })
  }))
  app.delete('/api/admin/rules/:id', requireRole('admin'), asyncRoute(async (req, res) => {
    const result = await query('DELETE FROM fee_rules WHERE id = $1 RETURNING id', [req.params.id])
    if (!result.rows.length) return res.status(404).json({ error: 'Rule not found.' })
    res.json({ ok: true })
  }))
  async function notifyTracking(job) {
    const code = randomBytes(16).toString('hex').toUpperCase()
    const trackingHash = hash(code)
    const expiresAt = new Date(clock().getTime() + 30 * 24 * 60 * 60 * 1000)
    await query("UPDATE jobs SET tracking_hash=$1,tracking_email_status='pending',tracking_expires_at=$3 WHERE id=$2", [trackingHash, job.id, expiresAt])
    try {
      await sendTrackingEmail(job.customer_email, code, `${appUrl}/`)
    } catch (error) {
      console.error('Tracking notification failed:', error)
      await query("UPDATE jobs SET tracking_email_status='failed' WHERE id=$1 AND tracking_hash=$2", [job.id, trackingHash])
      return 'failed'
    }
    await query("UPDATE jobs SET tracking_email_status='sent' WHERE id=$1 AND tracking_hash=$2", [job.id, trackingHash])
    return 'sent'
  }
  app.post('/api/admin/jobs/:id/send-tracking', requireRole('admin'), asyncRoute(async (req, res) => {
    const found = await query('SELECT id,customer_email,assigned_driver,provider_id,status FROM jobs WHERE id=$1', [req.params.id])
    const job = found.rows[0]
    if (!job || (!job.assigned_driver && !job.provider_id) || !activeStatuses.includes(job.status)) return res.status(400).json({ error: 'Assign an active job before sending a tracking code.' })
    const notification = await notifyTracking(job)
    res.json({ notification })
  }))
  app.put('/api/admin/jobs/:id', requireRole('admin'), asyncRoute(async (req, res) => {
    const input = z.object({
      driver: z.string().max(100).nullable(), jobFee: percentage, status: z.enum(jobStatuses),
      durationMinutes: z.number().int().min(1).max(10080).nullable().optional(), revision: z.number().int().min(0),
      provider: z.string().max(100).nullable().optional(), payeeType: z.enum(['driver', 'provider']).nullable().optional(),
      agreedPayPence: z.number().int().min(0).max(100000000).nullable().optional(),
      billingAddress: z.string().trim().max(1000).optional(),
    }).parse(req.body)
    const client = await pool.connect()
    let job, total, changedAssignment, hasAssignment
    try {
      await client.query('BEGIN')
      const dbQuery = (...args) => client.query(...args)
      job = (await dbQuery('SELECT * FROM jobs WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0]
      if (!job) throw new RequestError(404, 'Job not found.')
      if (job.revision !== input.revision) throw new RequestError(409, 'Job changed. Refresh the dashboard and try again.')
      const provider = input.provider === undefined ? job.provider_id : input.provider
      hasAssignment = !!(input.driver || provider)
      const payee = input.payeeType === undefined ? (job.payee_type || (input.driver && !provider ? 'driver' : null)) : input.payeeType
      const billingAddress = input.billingAddress === undefined ? job.billing_address : input.billingAddress || null
      const needsPayee = activeStatuses.includes(input.status) || input.status === 'completed'
      if (needsPayee && !input.driver && !provider) throw new RequestError(400, 'Select a driver or provider for an assigned or completed job.')
      if (input.driver) {
        const driver = (await dbQuery("SELECT id,closed_at FROM users WHERE id=$1 AND role='driver' FOR UPDATE", [input.driver])).rows[0]
        if (!driver || (driver.closed_at && (input.driver !== job.assigned_driver || activeStatuses.includes(input.status)))) {
          throw new RequestError(400, 'Select an active driver.')
        }
      }
      if (provider && provider !== job.provider_id && !(await dbQuery("SELECT id FROM businesses WHERE id=$1 AND role IN ('provider','both')", [provider])).rows.length) throw new RequestError(400, 'Provider not found.')
      if (needsPayee && (!payee || (payee === 'driver' && !input.driver) || (payee === 'provider' && !provider))) throw new RequestError(400, 'Select the assigned driver or provider as payee.')
      const updatedReference = job.base_pence === null ? await estimate(job.origin_area, job.destination, job.travel_date, dbQuery) : null
      const basePence = job.base_pence ?? updatedReference?.basePence ?? null
      const agreed = input.agreedPayPence === undefined ? (job.agreed_pay_pence ?? basePence) : input.agreedPayPence
      if (needsPayee && agreed === null) throw new RequestError(400, 'Enter the agreed payee amount before assignment.')
      const invoice = (await dbQuery('SELECT * FROM invoices WHERE job_id=$1', [job.id])).rows[0]
      const changedDriver = job.assigned_driver !== input.driver
      changedAssignment = changedDriver || (job.provider_id ?? null) !== (provider ?? null)
      const financialChange = changedAssignment || (job.payee_type ?? null) !== payee ||
        (job.agreed_pay_pence ?? null) !== agreed || Number(job.job_fee) !== Number(input.jobFee) ||
        (job.billing_address ?? null) !== billingAddress
      if (invoice?.status === 'issued' && financialChange) throw new RequestError(409, 'Issued invoice details cannot be changed. Handle corrections outside the app.')
      if (job.payout_paid && financialChange) throw new RequestError(409, 'Mark the payout unpaid before changing the payee or amount.')
      total = invoice?.status === 'issued' ? job.quoted_pence : agreed === null ? null : calculatePrice(agreed, await getPercentages(routeTarget(job.origin_area, job.destination), job.travel_date, input.driver, input.jobFee, dbQuery))
      if (total !== null) invoiceAmounts(agreed, total)
      const resetDeparture = changedDriver || (input.status !== job.status && ['new', 'assigned', 'collected'].includes(input.status))
      const started = input.status === 'in_transit' && (job.status !== 'in_transit' || changedDriver)
      const startedAt = started ? clock() : resetDeparture ? null : job.trip_started_at
      const source = started ? 'manual' : resetDeparture ? null : job.departure_source
      const clearLocation = changedDriver || ['new', 'completed', 'cancelled'].includes(input.status)
      const clearAnchor = clearLocation || (input.status === 'collected' && job.status !== 'collected')
      const updated = await dbQuery(`UPDATE jobs SET assigned_driver=$1,job_fee=$2,quoted_pence=$3,status=$4,duration_minutes=$5,
        trip_started_at=$6,departure_source=$7,
        gps_sharing=CASE WHEN $8 THEN false ELSE gps_sharing END,
        gps_lat=CASE WHEN $8 THEN NULL ELSE gps_lat END,gps_lon=CASE WHEN $8 THEN NULL ELSE gps_lon END,
        gps_accuracy=CASE WHEN $8 THEN NULL ELSE gps_accuracy END,gps_updated_at=CASE WHEN $8 THEN NULL ELSE gps_updated_at END,
        gps_anchor_lat=CASE WHEN $9 THEN NULL ELSE gps_anchor_lat END,gps_anchor_lon=CASE WHEN $9 THEN NULL ELSE gps_anchor_lon END,
        gps_anchor_accuracy=CASE WHEN $9 THEN NULL ELSE gps_anchor_accuracy END,gps_anchor_at=CASE WHEN $9 THEN NULL ELSE gps_anchor_at END,
        revision=revision+1,base_pence=$12,provider_id=$13,payee_type=$14,agreed_pay_pence=$15,billing_address=$16
        WHERE id=$10 AND revision=$11 RETURNING id`, [
        input.driver, input.jobFee, total, input.status, input.durationMinutes === undefined ? job.duration_minutes : input.durationMinutes,
        startedAt, source, clearLocation, clearAnchor, job.id, input.revision, basePence,
        provider, payee, agreed, billingAddress,
      ])
      if (!updated.rows.length) throw new RequestError(409, 'Job changed. Refresh the dashboard and try again.')
      if (needsPayee && !invoice) await dbQuery('INSERT INTO invoices (id,job_id) VALUES ($1,$2)', [randomUUID(), job.id])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally { client.release() }
    let notification = null
    if (hasAssignment && activeStatuses.includes(input.status) && (!job.tracking_hash || changedAssignment || !activeStatuses.includes(job.status))) notification = await notifyTracking(job)
    res.json({ quotedPence: total, notification })
  }))
  app.post('/api/admin/jobs/:id/payout', requireRole('admin'), asyncRoute(async (req, res) => {
    const { paid } = z.object({ paid: z.boolean() }).parse(req.body)
    const result = await query("UPDATE jobs SET payout_paid=$1,revision=revision+1 WHERE id=$2 AND payee_type IS NOT NULL AND agreed_pay_pence IS NOT NULL AND id IN (SELECT job_id FROM invoices) RETURNING id", [paid, req.params.id])
    if (!result.rows.length) return res.status(400).json({ error: 'An active or completed payable job is required.' })
    res.json({ ok: true })
  }))
  app.post('/api/admin/invoices/:id/issue', requireRole('admin'), asyncRoute(async (req, res) => {
    const { taxPointDate } = z.object({ taxPointDate: date }).parse(req.body)
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const found = (await client.query('SELECT job_id FROM invoices WHERE id=$1', [req.params.id])).rows[0]
      if (!found) throw new RequestError(404, 'Invoice not found.')
      const job = (await client.query('SELECT * FROM jobs WHERE id=$1 FOR UPDATE', [found.job_id])).rows[0]
      const invoice = (await client.query('SELECT * FROM invoices WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0]
      const settings = (await client.query("SELECT * FROM invoice_settings WHERE id='default'")).rows[0]
      if (invoice.status !== 'draft') throw new RequestError(409, 'Invoice has already been issued.')
      if (!settings.vat_registered || !settings.vat_number.trim()) throw new RequestError(400, 'Confirm VAT registration and enter a VAT number before issuing a VAT invoice.')
      if (!settings.legal_name.trim() || !settings.address.trim()) throw new RequestError(400, 'Enter the issuer legal name and address before issuing.')
      if (!job.billing_address?.trim()) throw new RequestError(400, 'Enter the customer billing address before issuing.')
      if (!activeStatuses.includes(job.status) && job.status !== 'completed') throw new RequestError(400, 'An assigned or completed job is required to issue an invoice.')
      const amounts = invoiceAmounts(job.agreed_pay_pence, job.quoted_pence)
      const sequence = (await client.query("SELECT nextval('invoice_number_seq') AS value")).rows[0].value
      const now = clock()
      const due = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + settings.payment_days)).toISOString().slice(0, 10)
      await client.query(`UPDATE invoices SET status='issued',number=$1,issued_at=$2,due_date=$3,
        seller_name=$4,seller_address=$5,seller_email=$6,seller_vat_number=$7,customer_name=$8,customer_address=$9,customer_email=$10,
        description=$11,transport_pence=$12,finder_fee_pence=$13,subtotal_pence=$14,vat_pence=$15,total_pence=$16,tax_point_date=$18 WHERE id=$17`,
      [`GH-${String(sequence).padStart(6, '0')}`, now, due, settings.legal_name, settings.address, settings.email, settings.vat_number,
        job.customer_name, job.billing_address, job.customer_email, `1 transport service: ${job.pickup} to ${job.destination}. ${job.goods}`,
        amounts.transportPence, amounts.finderFeePence, amounts.subtotalPence, amounts.vatPence, amounts.totalPence, invoice.id, taxPointDate])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally { client.release() }
    res.json({ ok: true })
  }))
  app.post('/api/admin/invoices/:id/payment', requireRole('admin'), asyncRoute(async (req, res) => {
    const { paid } = z.object({ paid: z.boolean() }).parse(req.body)
    const result = await query("UPDATE invoices SET payment_status=$1 WHERE id=$2 AND status='issued' RETURNING id", [paid ? 'paid' : 'unpaid', req.params.id])
    if (!result.rows.length) return res.status(400).json({ error: 'Only issued invoices can be marked paid.' })
    res.json({ ok: true })
  }))
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }))
  if (production) {
    app.use(express.static('dist'))
    app.get('/{*path}', (_req, res) => res.sendFile('index.html', { root: 'dist' }))
  }
  app.use((err, _req, res, _next) => {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ') })
    if (err instanceof RequestError) return res.status(err.status).json({ error: err.message })
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Upload is too large.' })
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'The request contains invalid JSON.' })
    if (err instanceof RangeError && err.message === 'Calculated price exceeds the supported limit.') return res.status(422).json({ error: err.message })
    if (err instanceof RangeError && err.message.startsWith('Invoice ')) return res.status(422).json({ error: err.message })
    console.error('Request failed:', err)
    res.status(500).json({ error: 'The request could not be completed. Please try again.' })
  })
  return app
}
