import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ExcelJS from 'exceljs'
import session from 'express-session'
import request from 'supertest'
import { newDb } from 'pg-mem'
import bcrypt from 'bcryptjs'
import { createApp } from './app.js'
import { calculatePrice, readRoutePrices } from './pricing.js'
import { detectsDeparture } from './tracking.js'

async function workbookBuffer() {
  const book = new ExcelJS.Workbook()
  book.addWorksheet('Read Me').addRow(['Route assumption', 'Oldtown / Glasgow assumed as operating origin'])
  const sheet = book.addWorksheet('Route Price Table')
  sheet.addRow(['Haulier', 'Customer', 'Depot / route', 'Records', 'Lowest total GBP', 'Highest total GBP'])
  sheet.addRow(['A', 'One', 'Sampleton', 1, 100, 100])
  sheet.addRow(['B', 'Two', 'sampleton', 1, 150, 150])
  sheet.getRow(3).getCell(15).value = 'Needs review'
  sheet.addRow(['C', 'Two', 'Bad row', 1, 0, 'not a price'])
  sheet.addRow(['D', 'Three', 'Oldtown to Edinburgh', 1, 200, 200])
  sheet.addRow(['E', 'Three', 'Glasgow to Edinburgh', 1, 250, 250])
  sheet.addRow(['F', 'Four', '2SFG Carlisle', 1, 400, 400])
  sheet.addRow(['G', 'Five', 'Carlisle', 1, 80, 630.85])
  sheet.addRow(['H', 'Six', 'Darnley', 1, 212, 500])
  sheet.addRow(['I', 'Seven', 'Darnley', 1, 200, 540])
  sheet.addRow(['J', 'Eight', 'ABP Oldtown', 1, 100, 100])
  return Buffer.from(await book.xlsx.writeBuffer())
}

test('route import combines historical bounds and normalizes Glasgow labels', async () => {
  const result = await readRoutePrices(await workbookBuffer())
  assert.deepEqual(result.routes.find(route => route.name === 'sampleton'), { name: 'sampleton', minBasePence: 10000, basePence: 15000, warning: 'Needs review' })
  assert.deepEqual(result.routes.find(route => route.name === 'Darnley'), { name: 'Darnley', minBasePence: 20000, basePence: 54000, warning: '' })
  assert.deepEqual(result.routes.find(route => route.name === 'Glasgow'), { name: 'Glasgow', minBasePence: 10000, basePence: 10000, warning: '' })
  assert.equal(result.skipped, 1)
  assert.equal(result.normalizeLabel('Oldtown to Edinburgh'), 'Glasgow to Edinburgh')
  const unsupported = new ExcelJS.Workbook()
  unsupported.addWorksheet('Route Price Table')
  await assert.rejects(readRoutePrices(Buffer.from(await unsupported.xlsx.writeBuffer())), /route-assumption notes/)
  assert.equal(calculatePrice(15000, [15, 5, 10]), 19500)
  assert.equal(calculatePrice(101, [15]), 116)
  const anchor = { latitude: 51.5, longitude: 0, accuracy: 10, at: '2027-01-01T10:00:00Z' }
  assert.equal(detectsDeparture(anchor, { latitude: 51.51, longitude: 0, accuracy: 10 }, new Date('2027-01-01T10:00:31Z')), true)
  assert.equal(detectsDeparture(anchor, { latitude: 51.51, longitude: 0, accuracy: 101 }, new Date('2027-01-01T10:00:31Z')), false)
  assert.equal(detectsDeparture(anchor, { latitude: 51.51, longitude: 0, accuracy: 10 }, new Date('2027-01-01T10:00:10Z')), false)
  assert.equal(detectsDeparture(anchor, { latitude: 51.5001, longitude: 0, accuracy: 10 }, new Date('2027-01-01T10:00:31Z')), false)
})

test('tracking schema migration preserves existing jobs', async () => {
  const db = newDb({ noAstCoverageCheck: true })
  db.public.none(`CREATE TABLE jobs (
    id text PRIMARY KEY, customer_email text NOT NULL, customer_name text NOT NULL,
    phone text NOT NULL, pickup text NOT NULL, origin_area text NOT NULL,
    destination text NOT NULL, travel_date text NOT NULL, goods text NOT NULL,
    base_pence integer, initial_estimate_pence integer, assigned_driver text,
    job_fee numeric NOT NULL DEFAULT 0, quoted_pence integer,
    status text NOT NULL DEFAULT 'new', created_at timestamptz NOT NULL DEFAULT now()
  )`)
  db.public.none("INSERT INTO jobs (id,customer_email,customer_name,phone,pickup,origin_area,destination,travel_date,goods) VALUES ('old','c@example.test','Customer','1','Pickup','London','Edinburgh','2027-01-01','Pallet')")
  db.public.none(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'))
  // pg-mem's existing primary-key index does not reflect columns added by ALTER TABLE.
  const job = db.public.one('SELECT id, revision, gps_sharing, tracking_hash FROM jobs')
  assert.equal(job.id, 'old')
  assert.equal(job.revision, 0)
  assert.equal(job.gps_sharing, false)
  assert.equal(job.tracking_hash, null)
})

test('activity clock is shared and persists across schema updates and app instances', async () => {
  const db = newDb({ noAstCoverageCheck: true })
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8')
  db.public.none(schema)
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()
  const startedAt = new Date('2027-01-01T10:00:00Z')
  await pool.query("UPDATE activity_clock SET started_at=$1 WHERE id='default'", [startedAt])
  db.public.none(schema)
  let now = new Date(startedAt.getTime() + 4999)
  const options = { pool, sessionStore: new session.MemoryStore(), sessionSecret: 'test-secret-with-at-least-thirty-two-characters', appUrl: 'http://localhost:5173', sendEmail: async () => {}, sendTrackingEmail: async () => {}, clock: () => now }
  const first = createApp(options)
  const second = createApp(options)
  const response = await request(first).get('/api/activity-clock').expect(200)
  assert.equal(response.headers['cache-control'], 'no-store')
  assert.deepEqual(response.body, { startedAt: startedAt.getTime(), serverTime: now.getTime() })
  assert.deepEqual((await request(second).get('/api/activity-clock').expect(200)).body, response.body)
  now = new Date(startedAt.getTime() + 30000)
  assert.deepEqual((await request(second).get('/api/activity-clock').expect(200)).body, { startedAt: startedAt.getTime(), serverTime: now.getTime() })
  await pool.end()
})

test('driver account closure revokes sessions and protects active jobs and unpaid payouts', async () => {
  const db = newDb()
  db.public.none(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'))
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()
  const password = 'a long test password'
  await pool.query("INSERT INTO users (id,email,password_hash,role,name) VALUES ('admin','admin@example.test',$1,'admin','Admin')", [await bcrypt.hash(password, 4)])
  const app = createApp({ pool, sessionStore: new session.MemoryStore(), sessionSecret: 'test-secret-with-at-least-thirty-two-characters', appUrl: 'http://localhost:5173', sendEmail: async () => {}, sendTrackingEmail: async () => {} })
  const driver = request.agent(app), otherSession = request.agent(app), admin = request.agent(app)
  await driver.post('/api/drivers/register').send({ name: 'Driver', email: 'driver@example.test', password, phone: '123', hasTruck: false, locations: 'London' }).expect(201)
  await otherSession.post('/api/login').send({ email: 'driver@example.test', password }).expect(200)
  await admin.post('/api/login').send({ email: 'admin@example.test', password }).expect(200)
  const id = (await admin.get('/api/admin/data').expect(200)).body.drivers[0].id
  await admin.delete('/api/driver/account').send({ password }).expect(403)
  await driver.delete('/api/driver/account').send({ password: 'wrong' }).expect(401)
  await pool.query(`INSERT INTO jobs (id,customer_email,customer_name,phone,pickup,origin_area,destination,travel_date,goods,assigned_driver,status,payee_type,agreed_pay_pence)
    VALUES ('job','customer@example.test','Customer','1','Pickup','London','Edinburgh','2027-01-01','Goods',$1,'assigned','driver',10000)`, [id])
  await pool.query("INSERT INTO invoices (id,job_id) VALUES ('invoice','job')")
  await driver.delete('/api/driver/account').send({ password }).expect(409)
  await pool.query("UPDATE jobs SET status='completed' WHERE id='job'")
  await driver.delete('/api/driver/account').send({ password }).expect(409)
  await pool.query("UPDATE jobs SET payout_paid=true WHERE id='job'")
  await driver.delete('/api/driver/account').send({ password }).expect(200)
  assert.equal((await otherSession.get('/api/session').expect(200)).body.user, null)
  await otherSession.get('/api/driver/profile').expect(403)
  await driver.post('/api/login').send({ email: 'driver@example.test', password }).expect(401)
  assert.ok((await admin.get('/api/admin/data').expect(200)).body.drivers[0].closed_at)
  await admin.put('/api/admin/jobs/job').send({ driver: id, jobFee: 0, status: 'assigned', revision: 0 }).expect(400)
  assert.equal((await pool.query("SELECT assigned_driver FROM jobs WHERE id='job'")).rows[0].assigned_driver, id)
  await pool.end()
})

test('verification, estimates, fees and role restrictions work together', async () => {
  const db = newDb()
  db.public.none(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'))
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()
  const password = 'a long test password'
  await pool.query("INSERT INTO users (id,email,password_hash,role,name) VALUES ($1,$2,$3,'admin','Admin')", ['admin', 'admin@example.test', await bcrypt.hash(password, 4)])
  let link, trackingCode, failTracking = false
  let now = new Date('2027-12-25T10:00:00Z')
  const app = createApp({
    pool, sessionStore: new session.MemoryStore(), sessionSecret: 'test-secret-with-at-least-thirty-two-characters',
    appUrl: 'http://localhost:5173', sendEmail: async (_email, value) => { link = value },
    sendTrackingEmail: async (_email, code) => {
      if (failTracking) throw new Error('Test email delivery failure')
      trackingCode = code
    }, clock: () => now,
  })
  const customer = request.agent(app), admin = request.agent(app), driver = request.agent(app)
  await request(app).post('/api/login').set('Origin', 'https://other.example').send({ email: 'admin@example.test', password }).expect(403)
  await customer.get('/api/admin/data').expect(403)
  await customer.get('/api/routes').expect(403)
  await customer.post('/api/jobs').send({}).expect(403)
  await customer.post('/api/estimate').send({ origin: 'Glasgow', destination: 'sampleton', travelDate: '2027-12-25' }).expect(403)
  await admin.post('/api/login').send({ email: 'admin@example.test', password }).expect(200)
  await admin.post('/api/admin/import').set('Content-Type', 'application/octet-stream').send(await workbookBuffer()).expect(200)
  await customer.put('/api/admin/routes').send({ origin: 'London', destination: 'sampleton', basePence: 20000 }).expect(403)
  await admin.put('/api/admin/routes').send({ origin: 'London', destination: 'sampleton', basePence: 20000 }).expect(200)
  await customer.post('/api/customer/send-link').send({ email: 'customer@example.test' }).expect(200)
  const token = new URL(link).hash.slice(1)
  await customer.post('/api/customer/verify').send({ token }).expect(200)
  const suggestions = (await customer.get('/api/routes').expect(200)).body.routes
  assert.ok(suggestions.includes('2SFG Carlisle'))
  assert.ok(suggestions.includes('Carlisle'))
  assert.ok(!suggestions.includes('Glasgow'))
  await request(app).post('/api/customer/verify').send({ token }).expect(400)
  const estimate = await customer.post('/api/estimate').send({ origin: 'Glasgow', destination: 'sampleton', travelDate: '2027-12-25' }).expect(200)
  assert.equal(estimate.body.estimatePence, 17250)
  assert.equal(estimate.body.estimateMinPence, 11500)
  assert.deepEqual((await customer.post('/api/estimate').send({ origin: 'Glasgow', destination: '2SFG Carlisle', travelDate: '2027-12-25' }).expect(200)).body, { estimateMinPence: 46000, estimatePence: 46000 })
  assert.deepEqual((await customer.post('/api/estimate').send({ origin: 'Darnley', destination: 'Glasgow', travelDate: '2027-12-25' }).expect(200)).body, { estimateMinPence: 23000, estimatePence: 62100 })
  assert.deepEqual((await customer.post('/api/estimate').send({ origin: 'Glasgow', destination: 'unknown', travelDate: '2027-12-25' }).expect(200)).body, { estimateMinPence: null, estimatePence: null })
  await admin.put('/api/admin/routes').send({ origin: 'Glasgow', destination: 'sampleton', basePence: 9000 }).expect(200)
  assert.equal((await customer.post('/api/estimate').send({ origin: 'GLASGOW', destination: 'SAMPLETON', travelDate: '2027-12-25' }).expect(200)).body.estimatePence, 10350)
  await admin.delete('/api/admin/routes').send({ origin: 'glasgow', destination: 'sampleton' }).expect(200)
  assert.equal((await customer.post('/api/estimate').send({ origin: 'Glasgow', destination: 'sampleton', travelDate: '2027-12-25' }).expect(200)).body.estimatePence, 17250)
  const manual = await customer.post('/api/estimate').send({ origin: 'LONDON', destination: 'SAMPLETON', travelDate: '2027-12-25' }).expect(200)
  assert.equal(manual.body.estimatePence, 23000)
  await admin.post('/api/admin/import').set('Content-Type', 'application/octet-stream').send(await workbookBuffer()).expect(200)
  assert.equal((await customer.post('/api/estimate').send({ origin: 'London', destination: 'sampleton', travelDate: '2027-12-25' }).expect(200)).body.estimatePence, 23000)
  const other = await customer.post('/api/estimate').send({ origin: 'Other', destination: 'sampleton', travelDate: '2027-12-25' }).expect(200)
  assert.equal(other.body.estimatePence, null)
  await admin.post('/api/admin/rules').send({ kind: 'route', target: 'sampleton', percentage: 5 }).expect(201)
  await admin.post('/api/admin/rules').send({ kind: 'date', startDate: '2027-12-24', endDate: '2027-12-26', percentage: 10 }).expect(201)
  assert.deepEqual((await customer.post('/api/estimate').send({ origin: 'sampleton', destination: 'Glasgow', travelDate: '2027-12-25' }).expect(200)).body, { estimateMinPence: 13000, estimatePence: 19500 })
  await driver.post('/api/drivers/register').send({ name: 'Driver', email: 'driver@example.test', password, phone: '12345', hasTruck: false, locations: 'sampleton' }).expect(201)
  const adminData = await admin.get('/api/admin/data').expect(200)
  const driverId = adminData.body.drivers[0].id
  await admin.post('/api/admin/rules').send({ kind: 'driver', target: driverId, percentage: 3 }).expect(201)
  const job = await customer.post('/api/jobs').send({
    name: 'Customer', phone: '12345', pickup: 'Glasgow', origin: 'Glasgow',
    destination: 'sampleton', travelDate: '2027-12-25', goods: 'One pallet',
  }).expect(201)
  assert.equal(job.body.estimatePence, 19500)
  assert.equal(job.body.estimateMinPence, 13000)
  const savedJob = (await admin.get('/api/admin/data').expect(200)).body.jobs.find(item => item.id === job.body.id)
  assert.equal(savedJob.initial_estimate_min_pence, 13000)
  assert.equal(savedJob.initial_estimate_pence, 19500)
  await admin.put(`/api/admin/jobs/${job.body.id}`).send({ driver: driverId, jobFee: 2, status: 'new', revision: 0 }).expect(200)
  assert.equal((await driver.get('/api/driver/jobs').expect(200)).body.length, 0)
  const allocated = await admin.put(`/api/admin/jobs/${job.body.id}`).send({ driver: driverId, jobFee: 2, status: 'assigned', revision: 1, durationMinutes: 360 }).expect(200)
  assert.equal(allocated.body.quotedPence, 20250)
  assert.equal(allocated.body.notification, 'sent')
  assert.match(trackingCode, /^[0-9A-F]{32}$/)
  await customer.post('/api/tracking/access').send({ code: trackingCode }).expect(200)
  assert.equal((await customer.get('/api/tracking').expect(200)).body.eta, null)
  const assigned = await driver.get('/api/driver/jobs').expect(200)
  assert.equal(assigned.body.length, 1)
  assert.equal(assigned.body[0].id, job.body.id)
  await driver.post(`/api/driver/jobs/${job.body.id}/location`).send({ latitude: 51.5, longitude: 0, accuracy: 10 }).expect(403)
  await driver.post(`/api/driver/jobs/${job.body.id}/location/start`).send({}).expect(200)
  const otherDriver = request.agent(app)
  await otherDriver.post('/api/drivers/register').send({ name: 'Other driver', email: 'other@example.test', password, phone: '555', hasTruck: false, locations: 'London' }).expect(201)
  await otherDriver.post(`/api/driver/jobs/${job.body.id}/location`).send({ latitude: 51.5, longitude: 0, accuracy: 10 }).expect(404)
  await admin.put(`/api/admin/jobs/${job.body.id}`).send({ driver: driverId, jobFee: 2, status: 'collected', revision: 2, durationMinutes: 360 }).expect(200)
  await driver.post(`/api/driver/jobs/${job.body.id}/location`).send({ latitude: 51.5, longitude: 0, accuracy: 10 }).expect(200)
  now = new Date('2027-12-25T10:00:31Z')
  const departed = await driver.post(`/api/driver/jobs/${job.body.id}/location`).send({ latitude: 51.51, longitude: 0, accuracy: 10 }).expect(200)
  assert.equal(departed.body.departureDetected, true)
  const tracked = await customer.get('/api/tracking').expect(200)
  assert.equal(tracked.body.status, 'in_transit')
  assert.equal(tracked.body.departureSource, 'gps')
  assert.equal(tracked.body.eta, '2027-12-25T16:00:31.000Z')
  assert.equal(tracked.body.location.latitude, 51.51)
  await admin.put(`/api/admin/jobs/${job.body.id}`).send({ driver: driverId, jobFee: 2, status: 'collected', revision: 3 }).expect(409)
  now = new Date('2027-12-25T10:03:00Z')
  assert.equal((await customer.get('/api/tracking').expect(200)).body.location.fresh, false)
  now = new Date('2027-12-25T10:16:00Z')
  assert.equal((await customer.get('/api/tracking').expect(200)).body.location, null)
  await driver.delete(`/api/driver/jobs/${job.body.id}/location`).send({}).expect(200)
  assert.equal((await customer.get('/api/tracking').expect(200)).body.location, null)
  await driver.post(`/api/driver/jobs/${job.body.id}/location`).send({ latitude: 51.5, longitude: 0, accuracy: 10 }).expect(403)
  const oldCode = trackingCode
  await admin.post(`/api/admin/jobs/${job.body.id}/send-tracking`).send({}).expect(200)
  assert.notEqual(trackingCode, oldCode)
  await customer.get('/api/tracking').expect(403)
  await customer.post('/api/tracking/access').send({ code: oldCode }).expect(400)
  await customer.post('/api/tracking/access').send({ code: trackingCode }).expect(200)
  const unpriced = await customer.post('/api/jobs').send({
    name: 'Customer', phone: '12345', pickup: 'London', origin: 'London',
    destination: 'Newtown', travelDate: '2027-12-27', goods: 'One pallet',
  }).expect(201)
  assert.equal(unpriced.body.estimatePence, null)
  await admin.put('/api/admin/routes').send({ origin: 'London', destination: 'Newtown', basePence: 10000 }).expect(200)
  failTracking = true
  const failed = await admin.put(`/api/admin/jobs/${unpriced.body.id}`).send({ driver: driverId, jobFee: 0, status: 'assigned', revision: 0 }).expect(200)
  assert.equal(failed.body.quotedPence, 11800)
  assert.equal(failed.body.notification, 'failed')
  const afterFailure = await admin.get('/api/admin/data').expect(200)
  const failedJob = afterFailure.body.jobs.find(item => item.id === unpriced.body.id)
  assert.equal(failedJob.tracking_email_status, 'failed')
  assert.equal('tracking_hash' in failedJob, false)
  failTracking = false
  assert.equal((await admin.post(`/api/admin/jobs/${unpriced.body.id}/send-tracking`).send({}).expect(200)).body.notification, 'sent')
  await customer.post('/api/tracking/access').send({ code: trackingCode }).expect(200)
  assert.equal((await customer.get('/api/tracking').expect(200)).body.destination, 'Newtown')
  await admin.put(`/api/admin/jobs/${unpriced.body.id}`).send({ driver: driverId, jobFee: 0, status: 'in_transit', durationMinutes: 90, revision: 1 }).expect(200)
  const manualStart = await customer.get('/api/tracking').expect(200)
  assert.equal(manualStart.body.departureSource, 'manual')
  assert.equal(manualStart.body.eta, '2027-12-25T11:46:00.000Z')
  now = new Date('2027-12-25T10:46:00Z')
  await admin.put(`/api/admin/jobs/${unpriced.body.id}`).send({ driver: driverId, jobFee: 0, status: 'in_transit', durationMinutes: 120, revision: 2 }).expect(200)
  assert.equal((await customer.get('/api/tracking').expect(200)).body.eta, '2027-12-25T12:16:00.000Z')
  await driver.post(`/api/driver/jobs/${unpriced.body.id}/location/start`).send({}).expect(200)
  const originalQuery = pool.query.bind(pool)
  let simulateStatusChange = true
  pool.query = async (...args) => {
    if (simulateStatusChange && typeof args[0] === 'string' && args[0].includes('gps_anchor_lat=$5')) {
      simulateStatusChange = false
      await originalQuery("UPDATE jobs SET status='arrived',revision=revision+1 WHERE id=$1", [unpriced.body.id])
    }
    return originalQuery(...args)
  }
  const concurrentUpdate = await driver.post(`/api/driver/jobs/${unpriced.body.id}/location`).send({ latitude: 51.5, longitude: 0, accuracy: 10 }).expect(200)
  pool.query = originalQuery
  assert.equal(concurrentUpdate.body.status, 'arrived')
  assert.equal((await customer.get('/api/tracking').expect(200)).body.status, 'arrived')
  now = new Date('2028-01-25T10:16:00Z')
  await request(app).post('/api/tracking/access').send({ code: trackingCode }).expect(400)
  await driver.get('/api/admin/data').expect(403)
  await pool.end()
})

test('legacy benchmark labels are withheld until workbook reimport', async () => {
  const db = newDb({ noAstCoverageCheck: true })
  db.public.none("CREATE TABLE routes (name text PRIMARY KEY, base_pence integer NOT NULL, warning text NOT NULL DEFAULT '')")
  db.public.none("INSERT INTO routes (name,base_pence) VALUES ('Oldtown to Edinburgh',20000)")
  db.public.none("CREATE TABLE fee_rules (id text PRIMARY KEY, kind text NOT NULL, target text, start_date text, end_date text, percentage numeric NOT NULL, active boolean NOT NULL DEFAULT true)")
  db.public.none("INSERT INTO fee_rules (id,kind,target,percentage) VALUES ('legacy','route','Oldtown to Edinburgh',5)")
  db.public.none(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'))
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()
  await pool.query("INSERT INTO users (id,email,password_hash,role,name) VALUES ('admin','admin@example.test',$1,'admin','Admin')", [await bcrypt.hash('test password', 4)])
  const app = createApp({ pool, sessionStore: new session.MemoryStore(), sessionSecret: 'test-secret-with-at-least-thirty-two-characters', appUrl: 'http://localhost:5173', sendEmail: async () => {}, sendTrackingEmail: async () => {} })
  const admin = request.agent(app)
  await admin.post('/api/login').send({ email: 'admin@example.test', password: 'test password' }).expect(200)
  let data = (await admin.get('/api/admin/data').expect(200)).body
  assert.equal(data.benchmarkNeedsImport, true)
  assert.deepEqual(data.routes, [])
  assert.equal(data.rules[0].target, null)
  await admin.post('/api/admin/import').set('Content-Type', 'application/octet-stream').send(await workbookBuffer()).expect(200)
  data = (await admin.get('/api/admin/data').expect(200)).body
  assert.equal(data.benchmarkNeedsImport, false)
  assert.equal(data.rules[0].target, 'Glasgow to Edinburgh')
  assert.equal(data.routes.find(route => route.name === 'Glasgow to Edinburgh').base_pence, 25000)
  await pool.end()
})

test('pre-range benchmarks require reimport while manual routes remain available', async () => {
  const db = newDb({ noAstCoverageCheck: true })
  db.public.none("CREATE TABLE routes (name text PRIMARY KEY, base_pence integer NOT NULL, warning text NOT NULL DEFAULT '')")
  db.public.none("INSERT INTO routes (name,base_pence) VALUES ('Sampleton',15000)")
  db.public.none("CREATE TABLE settings (key text PRIMARY KEY, value text NOT NULL)")
  db.public.none("INSERT INTO settings (key,value) VALUES ('benchmark_labels_normalized','true')")
  db.public.none(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'))
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()
  await pool.query("INSERT INTO users (id,email,password_hash,role,name) VALUES ('admin','admin@example.test',$1,'admin','Admin')", [await bcrypt.hash('test password', 4)])
  let link
  const app = createApp({ pool, sessionStore: new session.MemoryStore(), sessionSecret: 'test-secret-with-at-least-thirty-two-characters', appUrl: 'http://localhost:5173', sendEmail: async (_email, value) => { link = value }, sendTrackingEmail: async () => {} })
  const admin = request.agent(app), customer = request.agent(app)
  await admin.post('/api/login').send({ email: 'admin@example.test', password: 'test password' }).expect(200)
  assert.equal((await admin.get('/api/admin/data').expect(200)).body.benchmarkNeedsImport, true)
  await customer.post('/api/customer/send-link').send({ email: 'customer@example.test' }).expect(200)
  await customer.post('/api/customer/verify').send({ token: new URL(link).hash.slice(1) }).expect(200)
  assert.deepEqual((await customer.get('/api/routes').expect(200)).body.routes, [])
  assert.equal((await customer.post('/api/estimate').send({ origin: 'Glasgow', destination: 'Sampleton', travelDate: '2027-01-01' }).expect(200)).body.estimatePence, null)
  await admin.put('/api/admin/routes').send({ origin: 'London', destination: 'Sampleton', basePence: 10000 }).expect(200)
  assert.equal((await customer.post('/api/estimate').send({ origin: 'London', destination: 'Sampleton', travelDate: '2027-01-01' }).expect(200)).body.estimatePence, 11500)
  await admin.post('/api/admin/import').set('Content-Type', 'application/octet-stream').send(await workbookBuffer()).expect(200)
  assert.equal((await admin.get('/api/admin/data').expect(200)).body.benchmarkNeedsImport, false)
  assert.deepEqual((await customer.post('/api/estimate').send({ origin: 'Glasgow', destination: 'Sampleton', travelDate: '2027-01-01' }).expect(200)).body, { estimateMinPence: 11500, estimatePence: 17250 })
  await pool.end()
})

test('business assignments produce protected VAT drafts and separate payee balances', async () => {
  const db = newDb()
  db.public.none(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'))
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()
  await pool.query("INSERT INTO users (id,email,password_hash,role,name) VALUES ('admin','admin@example.test',$1,'admin','Admin')", [await bcrypt.hash('test password', 4)])
  const app = createApp({
    pool, sessionStore: new session.MemoryStore(), sessionSecret: 'test-secret-with-at-least-thirty-two-characters',
    appUrl: 'http://localhost:5173', sendEmail: async () => {}, sendTrackingEmail: async () => {},
    clock: () => new Date('2027-01-10T12:00:00Z'),
  })
  const admin = request.agent(app), driver = request.agent(app), anonymous = request.agent(app)
  await admin.post('/api/login').send({ email: 'admin@example.test', password: 'test password' }).expect(200)
  await driver.post('/api/drivers/register').send({ name: 'Driver', email: 'driver@example.test', password: 'test password long', phone: '123', hasTruck: false, locations: 'London' }).expect(201)
  await anonymous.post('/api/admin/businesses').send({}).expect(403)
  const customer = (await admin.post('/api/admin/businesses').send({ name: 'Customer Ltd', role: 'customer', email: 'customer@example.test', phone: '123', address: '1 Customer Road' }).expect(201)).body.id
  const provider = (await admin.post('/api/admin/businesses').send({ name: 'Provider Ltd', role: 'provider', email: 'provider@example.test', phone: '456', address: '2 Provider Road' }).expect(201)).body.id
  await admin.put('/api/admin/routes').send({ origin: 'London', destination: 'Edinburgh', basePence: 10000 }).expect(200)
  const createJob = () => admin.post('/api/admin/jobs').send({ businessId: customer, pickup: 'London depot', origin: 'London', destination: 'Edinburgh', travelDate: '2027-01-11', goods: 'One pallet' })
  const jobId = (await createJob().expect(201)).body.id
  let data = (await admin.get('/api/admin/data').expect(200)).body
  const driverId = data.drivers[0].id
  await admin.put(`/api/admin/jobs/${jobId}`).send({ driver: driverId, provider, payeeType: null, agreedPayPence: 12345, jobFee: 0, status: 'assigned', revision: 0 }).expect(400)
  await admin.put(`/api/admin/jobs/${jobId}`).send({ driver: driverId, provider, payeeType: 'provider', agreedPayPence: 12345, jobFee: 0, status: 'assigned', revision: 0 }).expect(200)
  data = (await admin.get('/api/admin/data').expect(200)).body
  const job = data.jobs.find(row => row.id === jobId)
  const invoice = data.invoices.find(row => row.job_id === jobId)
  assert.equal(invoice.status, 'draft')
  assert.equal(job.quoted_pence, 14197)
  const driverJobs = (await driver.get('/api/driver/jobs').expect(200)).body
  assert.equal(driverJobs[0].owed_pence, null)
  await anonymous.post(`/api/admin/invoices/${invoice.id}/issue`).send({}).expect(403)
  await admin.post(`/api/admin/invoices/${invoice.id}/payment`).send({ paid: true }).expect(400)
  await admin.post(`/api/admin/invoices/${invoice.id}/issue`).send({ taxPointDate: '2027-01-11' }).expect(400)
  const settings = { legalName: 'GH Example Ltd', address: '3 Issuer Road', email: 'issuer@example.test', vatNumber: '', vatRegistered: true, paymentDays: 30 }
  await admin.put('/api/admin/invoice-settings').send(settings).expect(400)
  await admin.put('/api/admin/invoice-settings').send({ ...settings, vatNumber: 'GB123456789' }).expect(200)
  await admin.post(`/api/admin/invoices/${invoice.id}/issue`).send({ taxPointDate: '2027-01-11' }).expect(200)
  await admin.post(`/api/admin/invoices/${invoice.id}/issue`).send({ taxPointDate: '2027-01-11' }).expect(409)
  data = (await admin.get('/api/admin/data').expect(200)).body
  const issued = data.invoices.find(row => row.id === invoice.id)
  assert.equal(issued.number, 'GH-000001')
  assert.equal(issued.transport_pence, 12345)
  assert.equal(issued.finder_fee_pence, 1852)
  assert.equal(issued.vat_pence, 2839)
  assert.equal(issued.total_pence, 17036)
  assert.equal(issued.tax_point_date, '2027-01-11')
  assert.equal(issued.due_date, '2027-02-09')
  await admin.put('/api/admin/businesses/' + customer).send({ name: 'Changed Ltd', role: 'customer', email: 'new@example.test', phone: '123', address: 'New address' }).expect(200)
  await admin.put('/api/admin/invoice-settings').send({ ...settings, legalName: 'Changed issuer', vatNumber: 'GB123456789' }).expect(200)
  data = (await admin.get('/api/admin/data').expect(200)).body
  assert.equal(data.invoices.find(row => row.id === invoice.id).customer_name, 'Customer Ltd')
  assert.equal(data.invoices.find(row => row.id === invoice.id).seller_name, 'GH Example Ltd')
  await admin.put(`/api/admin/jobs/${jobId}`).send({ driver: driverId, provider, payeeType: 'provider', agreedPayPence: 1, jobFee: 0, status: 'collected', revision: 1 }).expect(409)
  await admin.put('/api/admin/businesses/' + provider).send({ name: 'Provider Ltd', role: 'customer', email: 'provider@example.test', phone: '456', address: '2 Provider Road' }).expect(200)
  await admin.put(`/api/admin/jobs/${jobId}`).send({ driver: driverId, provider, payeeType: 'provider', agreedPayPence: 12345, jobFee: 0, status: 'collected', revision: 1 }).expect(200)
  await admin.post(`/api/admin/invoices/${invoice.id}/payment`).send({ paid: true }).expect(200)
  await admin.post(`/api/admin/jobs/${jobId}/payout`).send({ paid: true }).expect(200)
  data = (await admin.get('/api/admin/data').expect(200)).body
  assert.equal(data.invoices.find(row => row.id === invoice.id).payment_status, 'paid')
  assert.equal(data.jobs.find(row => row.id === jobId).payout_paid, true)
  const secondId = (await createJob().expect(201)).body.id
  await admin.put(`/api/admin/jobs/${secondId}`).send({ driver: driverId, provider: null, payeeType: 'driver', agreedPayPence: 10000, jobFee: 0, status: 'assigned', revision: 0 }).expect(200)
  assert.equal((await driver.get('/api/driver/jobs').expect(200)).body.find(row => row.id === secondId).owed_pence, 10000)
  const secondInvoice = (await admin.get('/api/admin/data').expect(200)).body.invoices.find(row => row.job_id === secondId)
  await admin.post(`/api/admin/invoices/${secondInvoice.id}/issue`).send({}).expect(400)
  await admin.post(`/api/admin/invoices/${secondInvoice.id}/issue`).send({ taxPointDate: '2027-01-11' }).expect(200)
  assert.equal((await admin.get('/api/admin/data').expect(200)).body.invoices.find(row => row.id === secondInvoice.id).number, 'GH-000002')
  await admin.put(`/api/admin/jobs/${secondId}`).send({ driver: driverId, provider: null, payeeType: 'driver', agreedPayPence: 10000, jobFee: 0, status: 'cancelled', revision: 1 }).expect(200)
  assert.equal((await driver.get('/api/driver/jobs').expect(200)).body.find(row => row.id === secondId).owed_pence, 10000)
  await admin.post(`/api/admin/jobs/${secondId}/payout`).send({ paid: true }).expect(200)
  assert.equal((await driver.get('/api/driver/jobs').expect(200)).body.find(row => row.id === secondId).payout_paid, true)
  const providerOnly = (await admin.post('/api/admin/businesses').send({ name: 'Both Ltd', role: 'both', email: 'both@example.test', phone: '789', address: '4 Both Road' }).expect(201)).body.id
  const thirdId = (await createJob().expect(201)).body.id
  const providerAssignment = await admin.put(`/api/admin/jobs/${thirdId}`).send({ driver: null, provider: providerOnly, payeeType: 'provider', agreedPayPence: 10000, jobFee: 0, status: 'assigned', revision: 0 }).expect(200)
  assert.equal(providerAssignment.body.notification, 'sent')
  await admin.post(`/api/admin/jobs/${thirdId}/send-tracking`).send({}).expect(200)
  assert.equal((await driver.get('/api/driver/jobs').expect(200)).body.some(row => row.id === thirdId), false)
  assert.equal((await admin.get('/api/admin/data').expect(200)).body.invoices.find(row => row.job_id === thirdId).status, 'draft')
  await pool.end()
})
