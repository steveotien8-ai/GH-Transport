import { useCallback, useEffect, useRef, useState } from 'react'
import './App.css'
import { PrivacyPolicy, Terms } from './Legal'

type User = { id: string; email: string; name: string; role: 'admin' | 'driver' }
type Session = { user: User | null; customerEmail: string | null }
type Driver = { id: string; name: string; email: string; phone: string; has_truck: boolean; locations: string; closed_at: string | null }
type Job = {
  id: string; customer_name: string; customer_email: string; phone: string; pickup: string
  origin_area: string; destination: string; travel_date: string; goods: string; status: string
  assigned_driver: string | null; job_fee: string | number; initial_estimate_pence: number | null; initial_estimate_min_pence: number | null
  quoted_pence: number | null; duration_minutes: number | null; revision: number
  trip_started_at: string | null; departure_source: string | null; tracking_email_status: string | null
  gps_lat: number | null; gps_lon: number | null; gps_updated_at: string | null
  base_pence: number | null; customer_business_id: string | null; billing_address: string | null
  provider_id: string | null; payee_type: 'driver' | 'provider' | null; agreed_pay_pence: number | null; payout_paid: boolean
}
type Business = { id: string; name: string; role: 'customer' | 'provider' | 'both'; email: string; phone: string; address: string }
type InvoiceSettings = { legal_name: string; address: string; email: string; vat_number: string; vat_registered: boolean; payment_days: number }
type Invoice = {
  id: string; job_id: string; status: 'draft' | 'issued'; number: string | null; issued_at: string | null; due_date: string | null
  payment_status: 'paid' | 'unpaid'; seller_name: string | null; seller_address: string | null; seller_email: string | null
  seller_vat_number: string | null; customer_name: string | null; customer_address: string | null; customer_email: string | null
  description: string | null; transport_pence: number | null; finder_fee_pence: number | null; subtotal_pence: number | null
  vat_pence: number | null; total_pence: number | null; tax_point_date: string | null
}
type InvoiceView = { invoice: Invoice; job: Job; settings: InvoiceSettings }
type Rule = { id: string; kind: string; target: string | null; start_date: string | null; end_date: string | null; percentage: string }
type ManualRoute = { origin: string; destination: string; base_pence: number }
type AdminData = { drivers: Driver[]; jobs: Job[]; rules: Rule[]; defaultFee: number; routes: { name: string; base_pence: number; min_base_pence: number | null; warning: string }[]; manualRoutes: ManualRoute[]; businesses: Business[]; invoices: Invoice[]; invoiceSettings: InvoiceSettings; benchmarkNeedsImport: boolean }
type Estimate = { estimatePence: number | null; estimateMinPence: number | null }
type DriverJob = Pick<Job, 'id' | 'pickup' | 'destination' | 'travel_date' | 'goods' | 'status'> & { owed_pence: number | null; payout_paid: boolean | null }
type Profile = { name: string; phone: string; has_truck: boolean; locations: string }
type TrackingData = {
  status: string; pickup: string; destination: string; durationMinutes: number | null; departureSource: string | null; eta: string | null
  location: { latitude: number; longitude: number; accuracy: number; updatedAt: string; fresh: boolean } | null
}

async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const isFile = body instanceof File
  const response = await fetch(`/api${path}`, {
    method,
    cache: 'no-store',
    headers: body === undefined ? undefined : { 'Content-Type': isFile ? 'application/octet-stream' : 'application/json' },
    body: body === undefined ? undefined : isFile ? body : JSON.stringify(body),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'Request failed.')
  return data as T
}
const money = (pence: number | null) => pence === null ? 'Quote on review' : `£${(pence / 100).toFixed(2)}`
const moneyRange = (min: number | null, max: number | null) => max === null ? 'Quote on review' : min === null || min === max ? money(max) : `${money(min)} – ${money(max)}`
const message = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong.'
const preferredLocations = ['Aberdeen', 'Birmingham', 'Carlisle', 'Dundee', 'Edinburgh', 'Glasgow', 'Inverness', 'London', 'Manchester', 'Perth', 'Stirling']
const statusNames: Record<string, string> = {
  new: 'New enquiry', assigned: 'Driver or provider assigned', collected: 'Load collected',
  in_transit: 'Trip started', arrived: 'Arrived at destination', completed: 'Completed', cancelled: 'Cancelled',
}
const statusName = (status: string) => statusNames[status] || status

function App() {
  const [session, setSession] = useState<Session>({ user: null, customerEmail: null })
  const [page, setPage] = useState(() => ({ '/verify': 'verify', '/privacy': 'privacy', '/terms': 'terms', '/contact': 'contact', '/about': 'about' }[location.pathname] || 'home'))
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [verifyToken] = useState(() => location.hash.slice(1))
  const [invoiceView, setInvoiceView] = useState<InvoiceView | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [cookieNotice, setCookieNotice] = useState(() => {
    try { return localStorage.getItem('gh-cookie-notice') === 'acknowledged' ? 'acknowledged' : 'show' }
    catch { return 'unavailable' }
  })

  const refresh = useCallback(async () => {
    const currentSession = await api<Session>('/session')
    setSession(currentSession)
  }, [])
  useEffect(() => {
    api<Session>('/session').then(setSession).catch(err => setError(message(err)))
  }, [])
  useEffect(() => {
    const onPopState = () => setPage(({ '/privacy': 'privacy', '/terms': 'terms', '/verify': 'verify', '/contact': 'contact', '/about': 'about' }[location.pathname] || 'home'))
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])
  const navigate = (next: string) => {
    setError(''); setNotice(''); setPage(next); setMenuOpen(false)
    if (next === 'privacy' || next === 'terms' || next === 'contact' || next === 'about') history.pushState(null, '', `/${next}`)
    else history.replaceState(null, '', '/')
    window.scrollTo(0, 0)
  }
  const acknowledgeCookies = () => {
    try { localStorage.setItem('gh-cookie-notice', 'acknowledged'); setCookieNotice('acknowledged') }
    catch { setCookieNotice('unavailable') }
  }
  const run = useCallback(async (fn: () => Promise<void>) => {
    setError(''); setNotice('')
    try { await fn() } catch (err) { setError(message(err)) }
  }, [])
  const logout = () => run(async () => {
    await api('/logout', 'POST', {})
    await refresh()
    navigate('home')
  })

  return (
    <>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <header className="topbar">
        <div className="shell nav">
          <button className="brand" onClick={() => navigate('home')} aria-label="GH Transport home"><span className="brand-mark">GH<span className="brand-dot">.</span></span><span>GH <b>Transport</b></span></button>
          <button className="nav-toggle" aria-expanded={menuOpen} aria-controls="main-navigation" onClick={() => setMenuOpen(!menuOpen)}>{menuOpen ? 'Close' : 'Menu'} <span aria-hidden="true">{menuOpen ? '×' : '☰'}</span></button>
          <nav id="main-navigation" className={`nav-links${menuOpen ? ' is-open' : ''}`} aria-label="Main navigation">
            <button onClick={() => navigate('enquiry')}>For customers</button>
            <button onClick={() => navigate('drivers')}>For drivers</button>
            <button onClick={() => navigate('tracking')}>Track a job</button>
            {session.user ? <><button onClick={() => navigate(session.user?.role === 'admin' ? 'admin' : 'driver')}>Dashboard</button><button onClick={logout}>Sign out</button></> :
              <button onClick={() => navigate('login')}>Sign in</button>}
            <button className="nav-cta" onClick={() => navigate('enquiry')}>Request transport <span aria-hidden="true">↗</span></button>
          </nav>
        </div>
      </header>
      <main id="main-content">
        {error && <div className="shell alert error" role="alert">{error}</div>}
        {notice && <div className="shell alert success" role="status">{notice}</div>}
        {page === 'home' && <Home navigate={navigate} />}
        {page === 'privacy' && <PrivacyPolicy />}
        {page === 'terms' && <Terms />}
        {page === 'contact' && <Contact navigate={navigate} />}
        {page === 'about' && <About navigate={navigate} />}
        {page === 'enquiry' && <Enquiry session={session} run={run} setNotice={setNotice} />}
        {page === 'tracking' && <Tracking />}
        {page === 'verify' && <section className="shell narrow section"><p className="eyebrow">One more step</p><h1>Verify your email</h1><p>Confirm your email address to send a transport enquiry. Verification links expire after 30 minutes.</p>
          <button className="button" disabled={!verifyToken} onClick={() => run(async () => {
            await api('/customer/verify', 'POST', { token: verifyToken })
            await refresh(); navigate('enquiry'); setNotice('Email verified. You can now submit your enquiry.')
          })}>Verify email</button>
          {!verifyToken && <p>This link is missing a verification token. Request another link from the enquiry page.</p>}
        </section>}
        {page === 'drivers' && <DriverRegister routes={preferredLocations} run={run} onSuccess={async () => { await refresh(); navigate('driver') }} />}
        {page === 'login' && <Login run={run} onSuccess={async user => { await refresh(); navigate(user.role === 'admin' ? 'admin' : 'driver') }} />}
        {page === 'driver' && session.user?.role === 'driver' && <DriverDashboard routes={preferredLocations} run={run} setNotice={setNotice} onClose={async () => { setSession({ user: null, customerEmail: null }); navigate('home'); setNotice('Your driver account has been closed.') }} />}
        {page === 'admin' && session.user?.role === 'admin' && <Admin run={run} setNotice={setNotice} openInvoice={value => { setInvoiceView(value); navigate('invoice') }} />}
        {page === 'invoice' && session.user?.role === 'admin' && invoiceView && <InvoicePage value={invoiceView} back={() => navigate('admin')} />}
      </main>
      <footer><div className="shell footer"><div><strong>GH Transport<span className="brand-dot">.</span></strong><p>Better connections for the road ahead.</p><p>Connecting people and transport across the UK.</p></div><div className="footer-links"><button onClick={() => navigate('enquiry')}>Request transport</button><button onClick={() => navigate('drivers')}>For drivers</button><button onClick={() => navigate('tracking')}>Track a job</button><a href="/about" onClick={e => { e.preventDefault(); navigate('about') }}>About us</a><a href="/contact" onClick={e => { e.preventDefault(); navigate('contact') }}>Contact us</a><a href="/privacy" onClick={e => { e.preventDefault(); navigate('privacy') }}>Privacy and cookies</a><a href="/terms" onClick={e => { e.preventDefault(); navigate('terms') }}>Terms</a></div><div className="footer-contact"><strong>Contact us</strong><a href="mailto:info@ghtransport.net">info@ghtransport.net</a><a href="tel:+447491977810">+44 7491 977810</a></div></div></footer>
      {cookieNotice !== 'acknowledged' && <aside className="cookie-notice" aria-label="Cookie notice">
        <div><strong>Cookies and your privacy</strong><p>We use only essential storage for secure sessions and to remember this notice. We do not use optional analytics or advertising cookies. <a href="/privacy" onClick={e => { e.preventDefault(); navigate('privacy') }}>Privacy and cookie details</a></p>{cookieNotice === 'unavailable' && <p role="status">Your browser could not save this choice, so this notice may reappear.</p>}</div>
        <button className="button" onClick={acknowledgeCookies}>OK</button>
      </aside>}
    </>
  )
}

function About({ navigate }: { navigate: (page: string) => void }) {
  return <>
    <section className="about-hero">
      <div className="shell about-hero-content">
        <p className="eyebrow light">ABOUT GH TRANSPORT</p>
        <h1>Better connections.<br /><span>Every journey.</span></h1>
        <p>Bringing customers and independent transport providers together, with people and communication at the heart of every job.</p>
        <button className="button accent" onClick={() => navigate('contact')}>Get in touch <span aria-hidden="true">↗</span></button>
      </div>
    </section>
    <section className="shell about-purpose">
      <p className="eyebrow">OUR PURPOSE</p>
      <div>
        <h2>Making transport feel more connected.</h2>
        <p>Moving goods starts with finding the right people. GH Transport helps businesses and individuals connect with drivers and transport providers, and keeps the conversation going throughout the journey.</p>
      </div>
    </section>
    <section className="about-approach">
      <div className="shell">
        <div className="about-section-heading"><p className="eyebrow">WHAT MATTERS TO US</p><h2>A more personal approach to transport.</h2></div>
        <div className="about-values">
          <article><span>01</span><h3>People first</h3><p>Every enquiry is a conversation. We take time to understand the details before connecting customers with transport providers.</p></article>
          <article><span>02</span><h3>Open opportunities</h3><p>Drivers can join with or without a truck and share the destinations where they want to work.</p></article>
          <article><span>03</span><h3>Clearer journeys</h3><p>Job updates and optional location sharing help customers follow the information available as a delivery progresses.</p></article>
        </div>
      </div>
    </section>
    <section className="about-community">
      <div className="about-community-image" role="img" aria-label="Freight trucks travelling along a road" />
      <div className="about-community-copy">
        <p className="eyebrow">BETTER TOGETHER</p>
        <h2>Where people and transport meet.</h2>
        <p>From a single delivery to a new driving opportunity, GH Transport brings the details together. We work as an intermediary, connecting customers with independent drivers and transport providers.</p>
        <div className="actions"><button className="button" onClick={() => navigate('enquiry')}>Request transport <span aria-hidden="true">↗</span></button><button className="button secondary" onClick={() => navigate('drivers')}>Drive with us <span aria-hidden="true">↗</span></button></div>
      </div>
    </section>
  </>
}

function Contact({ navigate }: { navigate: (page: string) => void }) {
  return <>
    <section className="contact-intro">
      <div className="shell">
        <p className="eyebrow">CONTACT GH TRANSPORT</p>
        <h1>Let’s get your<br className="desktop-break" /> journey started.</h1>
        <p>Whether you need transport, want to drive with us or have a question, we’re here to help you find the right next step.</p>
      </div>
    </section>
    <section className="shell contact-options" aria-label="Ways to get in touch">
      <article className="contact-card">
        <span className="contact-number">01 / TRANSPORT</span>
        <h2>Need a delivery?</h2>
        <p>Tell us what you need moved and where it’s going. We’ll review your enquiry and get in touch.</p>
        <button className="inline-link" onClick={() => navigate('enquiry')}>Request transport <span aria-hidden="true">→</span></button>
      </article>
      <article className="contact-card">
        <span className="contact-number">02 / DRIVERS</span>
        <h2>Drive with us</h2>
        <p>Join our network with or without a truck and tell us where you’d like to work.</p>
        <button className="inline-link" onClick={() => navigate('drivers')}>Join as a driver <span aria-hidden="true">→</span></button>
      </article>
      <article className="contact-card">
        <span className="contact-number">03 / GET IN TOUCH</span>
        <h2>Talk to our team</h2>
        <p>For general enquiries or questions about a job, contact us by email or phone.</p>
        <div className="contact-methods">
          <a href="mailto:info@ghtransport.net">info@ghtransport.net <span aria-hidden="true">↗</span></a>
          <a href="tel:+447491977810">+44 7491 977810 <span aria-hidden="true">↗</span></a>
        </div>
      </article>
    </section>
    <section className="shell contact-address">
      <div><p className="eyebrow">OUR ADDRESS</p><h2>Based in Grangemouth.</h2></div>
      <address>GH Transport LTD<br />Grangemouth Enterprise Centre<br />Falkirk Road<br />Grangemouth FK3 8XS</address>
    </section>
  </>
}

function Home({ navigate }: { navigate: (page: string) => void }) {
  const [slide, setSlide] = useState(0)
  const [playing, setPlaying] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = (event: MediaQueryListEvent) => { if (event.matches) setPlaying(false) }
    preference.addEventListener('change', onChange)
    return () => preference.removeEventListener('change', onChange)
  }, [])
  useEffect(() => {
    if (!playing) return
    const timer = window.setInterval(() => setSlide(current => (current + 1) % 3), 7000)
    return () => window.clearInterval(timer)
  }, [playing])
  return <><section className="hero">
    <div className="hero-images" aria-hidden="true">
      {['road', 'journey', 'highway'].map((image, index) => <div key={image} className={`hero-image hero-image-${image}${slide === index ? ' is-active' : ''}`} />)}
    </div>
    <div className="shell hero-content">
      <p className="hero-kicker"><span aria-hidden="true" /> TRANSPORT THAT MOVES WITH YOU</p>
      <h1>Good transport.<br /><span>Better connections.</span></h1>
      <p className="hero-copy">From the first enquiry to the final delivery, we bring people and transport together with a more personal approach.</p>
      <div className="actions"><button className="button accent" onClick={() => navigate('enquiry')}>Request transport <span aria-hidden="true">↗</span></button><button className="button outline-light" onClick={() => navigate('drivers')}>Drive with us <span aria-hidden="true">↗</span></button></div>
      <div className="hero-bottom">
        <p className="hero-caption">FOR BUSINESSES, INDIVIDUALS AND DRIVERS <span aria-hidden="true"> / </span> UK TRANSPORT</p>
        <div className="hero-controls" role="group" aria-label="Background slideshow controls" onFocusCapture={event => { if (event.target.matches(':focus-visible')) setPlaying(false) }}>
          {[0, 1, 2].map(index => <button key={index} className={`hero-slide-button${slide === index ? ' is-active' : ''}`} aria-label={`Show image ${index + 1} of 3`} aria-pressed={slide === index} onClick={() => { setSlide(index); setPlaying(false) }} />)}
          <button className="hero-play-button" onClick={() => setPlaying(current => !current)}>{playing ? 'Pause' : 'Play'} <span className="sr-only">slideshow</span></button>
        </div>
      </div>
    </div>
  </section>
    <div className="service-strip"><div className="shell service-strip-inner"><span>THE GH TRANSPORT APPROACH</span><p><b>01</b> Personal service</p><p><b>02</b> Flexible opportunities</p><p><b>03</b> Clearer updates</p></div></div>
    <PrototypeCounters />
    <section className="shell section home-intro">
      <div className="section-heading"><div><p className="eyebrow">MADE FOR THE ROAD AHEAD</p><h2>Moving goods is about<br className="desktop-break" /> more than the journey.</h2></div><p>Whether you’re arranging a delivery or looking for your next driving opportunity, we’re here to make the connection simpler.</p></div>
      <div className="home-cards">
        <article className="home-card"><div className="card-top"><span className="card-number">01 / CUSTOMERS</span><span className="card-arrow" aria-hidden="true">↗</span></div><h3>Need something moved?</h3><p>Tell us what you’re transporting, where it’s going and when you need it there. We’ll review the details and get in touch.</p><button className="inline-link" onClick={() => navigate('enquiry')}>Request transport <span aria-hidden="true">→</span></button></article>
        <article className="home-card"><div className="card-top"><span className="card-number">02 / DRIVERS</span><span className="card-arrow" aria-hidden="true">↗</span></div><h3>Ready for your next job?</h3><p>Join with or without your own truck. Share the locations you want to work in and we’ll review opportunities for you.</p><button className="inline-link" onClick={() => navigate('drivers')}>Join as a driver <span aria-hidden="true">→</span></button></article>
        <article className="home-card"><div className="card-top"><span className="card-number">03 / TRACKING</span><span className="card-arrow" aria-hidden="true">↗</span></div><h3>Know where things stand.</h3><p>Use your private tracking code to see job updates, an estimated time when available, and a driver’s location if shared.</p><button className="inline-link" onClick={() => navigate('tracking')}>Track a job <span aria-hidden="true">→</span></button></article>
      </div>
    </section>
    <section className="journey-section"><div className="journey-image" role="img" aria-label="Freight trucks travelling along a road" /><div className="journey-copy"><p className="eyebrow">A MORE CONNECTED JOURNEY</p><h2>More clarity.<br />Less chasing.</h2><p>Transport has a lot of moving parts. We keep the conversation going, with a dedicated tracking page for the updates available on your job.</p><div className="journey-details"><div><span>01</span><p><strong>A personal point of contact</strong><br />We review the details and coordinate your job.</p></div><div><span>02</span><p><strong>Updates when you need them</strong><br />Follow the progress shared by our team.</p></div></div><button className="inline-link" onClick={() => navigate('tracking')}>Explore job tracking <span aria-hidden="true">→</span></button></div></section>
    <section className="shell section process-section"><div className="section-heading"><div><p className="eyebrow">HOW IT WORKS</p><h2>From here to there,<br className="desktop-break" /> made straightforward.</h2></div><p>Every job starts with a conversation. Here’s what happens next.</p></div>
      <div className="steps"><article><span>01</span><h3>Tell us the details</h3><p>Share your route, date and details of the goods you want to move.</p></article><article><span>02</span><h3>We find the right fit</h3><p>We review your request, check pricing and look for a suitable driver or provider.</p></article><article><span>03</span><h3>Keep moving</h3><p>We confirm the details with you and share job updates as your delivery progresses.</p></article></div>
    </section>
    <section className="driver-section"><div className="shell driver-banner"><div><p className="eyebrow light">FOR DRIVERS</p><h2>Let’s go further,<br />together.</h2><p>With your own truck or without one, there’s a place for you in the conversation. Tell us where you want to drive.</p></div><button className="button accent" onClick={() => navigate('drivers')}>Join our driver network <span aria-hidden="true">↗</span></button></div></section>
  </>
}

function PrototypeCounters() {
  const [counts, setCounts] = useState<{ drivers: number; jobs: number } | null>(null)
  const [clockError, setClockError] = useState(false)
  useEffect(() => {
    let active = true
    let inFlight = false
    let reference: { elapsed: number; receivedAt: number } | null = null
    const updateCounts = () => {
      if (!reference) return
      const elapsed = reference.elapsed + performance.now() - reference.receivedAt
      const drivers = 1320 + Math.floor(elapsed / 5000)
      const jobs = 43567 + Math.floor(elapsed / 30000)
      setCounts(previous => previous?.drivers === drivers && previous.jobs === jobs ? previous : { drivers, jobs })
    }
    const sync = async () => {
      if (inFlight) return
      inFlight = true
      try {
        const clock = await api<{ startedAt: number; serverTime: number }>('/activity-clock')
        if (!Number.isFinite(clock.startedAt) || !Number.isFinite(clock.serverTime) || clock.serverTime < clock.startedAt) throw new Error('Invalid activity clock.')
        if (active) {
          reference = { elapsed: clock.serverTime - clock.startedAt, receivedAt: performance.now() }
          setClockError(false)
          updateCounts()
        }
      } catch {
        if (active) setClockError(true)
      } finally { inFlight = false }
    }
    const onVisibilityChange = () => { if (!document.hidden) void sync() }
    void sync()
    const updateTimer = window.setInterval(updateCounts, 250)
    const syncTimer = window.setInterval(() => { if (!document.hidden) void sync() }, 300000)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      active = false
      window.clearInterval(updateTimer)
      window.clearInterval(syncTimer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])
  return <section className="prototype-stats" aria-labelledby="prototype-stats-heading">
    <div className="shell prototype-stats-inner">
      <div className="prototype-stats-copy">
        <p className="eyebrow">OUR NETWORK</p>
        <h2 id="prototype-stats-heading">Activity at a glance.</h2>
        {clockError && <p className="activity-clock-error" role="status">Unable to update figures. Please try again later.</p>}
      </div>
      <div className="prototype-stat"><span>Drivers signed up</span><strong>{counts ? counts.drivers.toLocaleString('en-GB') : '—'}</strong></div>
      <div className="prototype-stat"><span>Jobs completed</span><strong>{counts ? counts.jobs.toLocaleString('en-GB') : '—'}</strong></div>
    </div>
  </section>
}

function LocationFields({ routes, selected, setSelected, extra, setExtra }: {
  routes: string[]; selected: string[]; setSelected: (value: string[]) => void; extra: string; setExtra: (value: string) => void
}) {
  return <><label>Preferred destinations <span className="hint">Select one or more using Ctrl or Cmd.</span><select multiple value={selected} onChange={e => setSelected(Array.from(e.target.selectedOptions, option => option.value))}>{routes.map(route => <option key={route}>{route}</option>)}</select></label>
    <label>Other locations <span className="hint">Add any not listed, separated by commas.</span><input value={extra} onChange={e => setExtra(e.target.value)} placeholder="e.g. Edinburgh, Dundee" /></label></>
}

function DriverRegister({ routes, run, onSuccess }: { routes: string[]; run: (fn: () => Promise<void>) => void; onSuccess: () => Promise<void> }) {
  const [name, setName] = useState(''), [email, setEmail] = useState(''), [password, setPassword] = useState(''), [phone, setPhone] = useState('')
  const [hasTruck, setHasTruck] = useState(false), [selected, setSelected] = useState<string[]>([]), [extra, setExtra] = useState('')
  const locations = [...selected, extra.trim()].filter(Boolean).join(', ')
  return <section className="shell narrow section"><p className="eyebrow">Drive with us</p><h1>Let’s go places together.</h1><p>Register with or without your own truck. Tell us where you’re happy to drive and we’ll review opportunities for you.</p>
    <form className="form-card" onSubmit={e => { e.preventDefault(); run(async () => { await api('/drivers/register', 'POST', { name, email, password, phone, hasTruck, locations }); await onSuccess() }) }}>
      <h2>Driver registration</h2><label>Full name<input required maxLength={120} value={name} onChange={e => setName(e.target.value)} /></label>
      <label>Email address<input required type="email" value={email} onChange={e => setEmail(e.target.value)} /></label>
      <label>Phone number<input required type="tel" maxLength={40} value={phone} onChange={e => setPhone(e.target.value)} /></label>
      <label>Password <span className="hint">At least 12 characters.</span><input required type="password" minLength={12} maxLength={72} value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" /></label>
      <label>Truck availability<select value={hasTruck ? 'yes' : 'no'} onChange={e => setHasTruck(e.target.value === 'yes')}><option value="no">I am available to drive someone else’s truck</option><option value="yes">I have my own truck</option></select></label>
      <LocationFields routes={routes} selected={selected} setSelected={setSelected} extra={extra} setExtra={setExtra} />
      <p>Read our <a href="/privacy">privacy and cookie policy</a> and <a href="/terms">terms</a>.</p>
      <button className="button" disabled={!locations}>Create driver account</button>
    </form></section>
}

function Login({ run, onSuccess }: { run: (fn: () => Promise<void>) => void; onSuccess: (user: User) => Promise<void> }) {
  const [email, setEmail] = useState(''), [password, setPassword] = useState('')
  return <section className="shell narrow section"><p className="eyebrow">Welcome back</p><h1>Sign in.</h1><p>For registered drivers and GH Transport administrators.</p>
    <form className="form-card" onSubmit={e => { e.preventDefault(); run(async () => { const result = await api<{ user: User }>('/login', 'POST', { email, password }); await onSuccess(result.user) }) }}>
      <label>Email<input type="email" required value={email} onChange={e => setEmail(e.target.value)} autoComplete="username" /></label>
      <label>Password<input type="password" required value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" /></label>
      <button className="button">Sign in</button>
    </form></section>
}

function Enquiry({ session, run, setNotice }: { session: Session; run: (fn: () => Promise<void>) => void; setNotice: (text: string) => void }) {
  const [email, setEmail] = useState(''), [name, setName] = useState(''), [phone, setPhone] = useState(''), [pickup, setPickup] = useState('')
  const [origin, setOrigin] = useState(''), [destination, setDestination] = useState(''), [routes, setRoutes] = useState<string[]>([])
  const [travelDate, setTravelDate] = useState(''), [goods, setGoods] = useState(''), [estimate, setEstimate] = useState<Estimate | undefined>(undefined)
  const estimateVersion = useRef(0)
  const resetEstimate = () => { estimateVersion.current++; setEstimate(undefined) }
  useEffect(() => {
    if (!session.customerEmail) return
    api<{ routes: string[] }>('/routes').then(result => setRoutes(result.routes)).catch(err => run(async () => { throw err }))
  }, [session.customerEmail, run])
  return <section className="shell narrow section"><p className="eyebrow">Request transport</p><h1>Tell us about your journey.</h1><p>Share a few details and we’ll review your request. Businesses and individuals are welcome.</p>
    <div className="info-box"><strong>A note on estimates</strong><p>Estimates use a matching manual price or a historical Glasgow route range, plus applicable fees. Historical ranges may be used in either direction and exclude any VAT that may apply. They are indicative only, not a confirmed quote. We review unlisted routes and confirm the price.</p></div>
    {!session.customerEmail ? <form className="form-card" onSubmit={e => { e.preventDefault(); run(async () => { await api('/customer/send-link', 'POST', { email }); setNotice('Check your email for a verification link. It expires in 30 minutes.') }) }}>
      <h2>First, verify your email.</h2><p>We’ll send a link so you can return and submit your enquiry. Read our <a href="/privacy">privacy and cookie policy</a> and <a href="/terms">terms</a>.</p><label>Email address<input required type="email" value={email} onChange={e => setEmail(e.target.value)} /></label><button className="button">Send verification link</button>
    </form> : <form className="form-card" onSubmit={e => { e.preventDefault(); run(async () => {
      const result = await api<Estimate & { id: string }>('/jobs', 'POST', { name, phone, pickup, origin, destination, travelDate, goods })
      setNotice(`Enquiry submitted. Reference: ${result.id}. ${result.estimatePence === null ? 'We will review your route and contact you.' : `Indicative estimate: ${moneyRange(result.estimateMinPence, result.estimatePence)}. We will contact you to confirm.`}`)
      setName(''); setPhone(''); setPickup(''); setOrigin(''); setDestination(''); setTravelDate(''); setGoods(''); resetEstimate()
    }) }}>
      <p className="verified">✓ Verified: {session.customerEmail}</p>
      <label>Your name or business name<input required value={name} onChange={e => setName(e.target.value)} maxLength={120} /></label>
      <label>Contact phone<input required type="tel" value={phone} onChange={e => setPhone(e.target.value)} maxLength={40} /></label>
      <datalist id="route-suggestions"><option value="Glasgow" />{routes.map(route => <option key={route} value={route} />)}</datalist>
      <label>Collection area <span className="hint">Choose a suggested route or enter another area for review.</span><input list="route-suggestions" required maxLength={200} value={origin} onChange={e => { setOrigin(e.target.value); resetEstimate() }} placeholder="e.g. Glasgow" /></label>
      <label>Full collection address<input required value={pickup} onChange={e => setPickup(e.target.value)} maxLength={250} /></label>
      <label>Destination <span className="hint">Choose a suggested depot or enter another destination for review.</span><input list="route-suggestions" required value={destination} onChange={e => { setDestination(e.target.value); resetEstimate() }} maxLength={200} /></label>
      <label>Requested date<input required type="date" value={travelDate} onChange={e => { setTravelDate(e.target.value); resetEstimate() }} /></label>
      <label>What are you transporting? <span className="hint">Include quantities, dimensions, weight and any special requirements.</span><textarea required value={goods} onChange={e => setGoods(e.target.value)} maxLength={2000} rows={4} /></label>
      <button className="button secondary" type="button" disabled={!origin.trim() || !destination.trim() || !travelDate} onClick={() => run(async () => { const version = estimateVersion.current; const result = await api<Estimate>('/estimate', 'POST', { origin, destination, travelDate }); if (version === estimateVersion.current) setEstimate(result) })}>Get indicative estimate</button>
      {estimate !== undefined && <div className="estimate"><span>Indicative estimate</span><strong>{moneyRange(estimate.estimateMinPence, estimate.estimatePence)}</strong><small>Subject to review and confirmation.</small></div>}
      <button className="button">Submit enquiry</button>
    </form>}
  </section>
}

function formatDuration(milliseconds: number) {
  const minutes = Math.ceil(Math.abs(milliseconds) / 60000)
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}

function Tracking() {
  const [code, setCode] = useState(''), [tracking, setTracking] = useState<TrackingData | null>(null)
  const [error, setError] = useState(''), [active, setActive] = useState(false), [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    let cancelled = false
    let loading = false
    const timer = window.setInterval(() => {
      if (loading) return
      loading = true
      api<TrackingData>('/tracking').then(result => { if (!cancelled) setTracking(result) }).catch(err => {
        if (!cancelled) { setTracking(null); setActive(false); setError(`Unable to refresh tracking: ${message(err)} Enter the code again.`) }
      }).finally(() => { loading = false })
    }, 15000)
    const ticker = window.setInterval(() => setNow(Date.now()), 1000)
    return () => { cancelled = true; window.clearInterval(timer); window.clearInterval(ticker) }
  }, [active])
  const locationAge = tracking?.location ? now - new Date(tracking.location.updatedAt).getTime() : Infinity
  const remaining = tracking?.eta ? new Date(tracking.eta).getTime() - now : null
  return <section className="shell narrow section"><p className="eyebrow">Track a job</p><h1>Follow your delivery.</h1>
    <p>Enter the private tracking code from your assignment email. Keep it private: anyone with the code can see this job’s updates and shared location.</p>
    {error && <div className="alert error" role="alert">{error}</div>}
    {!tracking ? <form className="form-card" onSubmit={async e => {
      e.preventDefault(); setError('')
      try {
        await api('/tracking/access', 'POST', { code })
        setTracking(await api<TrackingData>('/tracking'))
        setNow(Date.now()); setCode(''); setActive(true)
      } catch (err) { setError(message(err)) }
    }}><label>Tracking code<input required maxLength={80} autoComplete="off" spellCheck={false} value={code} onChange={e => setCode(e.target.value)} /></label><button className="button">View tracking</button></form> :
      <div className="form-card"><p className="eyebrow">Latest update</p><h2>{statusName(tracking.status)}</h2>
        <p>{tracking.pickup} → {tracking.destination}</p>
        {tracking.departureSource === 'gps' && <p>Trip start was detected from GPS movement and may need confirmation.</p>}
        <div className="estimate"><span>Estimated completion</span>
          {tracking.status === 'in_transit' && remaining !== null ? <><strong>{remaining >= 0 ? `${formatDuration(remaining)} remaining` : `${formatDuration(remaining)} overdue`}</strong><small>Estimated arrival: {new Date(tracking.eta!).toLocaleString()}. This is not a guarantee.</small></> :
            <strong>{['arrived', 'completed', 'cancelled'].includes(tracking.status) ? statusName(tracking.status) : !tracking.durationMinutes || tracking.status === 'in_transit' ? 'ETA unavailable' : 'Countdown starts when the trip begins'}</strong>}
        </div>
        {tracking.location && locationAge >= 0 && locationAge <= 15 * 60 * 1000 ? <div className="info-box"><strong>{locationAge < 2 * 60 * 1000 ? 'Latest shared location' : 'Last location — not live'}</strong>
          <p>Latitude {tracking.location.latitude.toFixed(5)}, longitude {tracking.location.longitude.toFixed(5)}<br />Approximate accuracy: {Math.round(tracking.location.accuracy)} metres<br />Updated: {new Date(tracking.location.updatedAt).toLocaleString()}</p></div> :
          <div className="info-box">No recent location is being shared. The driver may have stopped sharing or the device may be offline.</div>}
        <button className="button secondary" onClick={async () => { try { await api('/tracking/leave', 'POST', {}); setActive(false); setTracking(null) } catch (err) { setError(message(err)) } }}>Close tracking</button>
      </div>}
  </section>
}

function DriverDashboard({ routes, run, setNotice, onClose }: { routes: string[]; run: (fn: () => Promise<void>) => void; setNotice: (text: string) => void; onClose: () => void }) {
  const [profile, setProfile] = useState<Profile | null>(null), [jobs, setJobs] = useState<DriverJob[]>([])
  const [selected, setSelected] = useState<string[]>([]), [extra, setExtra] = useState('')
  const [closePassword, setClosePassword] = useState('')
  const refreshJobs = useCallback(() => {
    api<DriverJob[]>('/driver/jobs').then(setJobs).catch(err => run(async () => { throw err }))
  }, [run])
  useEffect(() => { Promise.all([api<Profile>('/driver/profile'), api<DriverJob[]>('/driver/jobs')]).then(([p, j]) => {
    setProfile(p); setJobs(j)
    const locations = p.locations.split(',').map(s => s.trim()).filter(Boolean)
    setSelected(locations.filter(location => routes.includes(location)))
    setExtra(locations.filter(location => !routes.includes(location)).join(', '))
  }).catch(err => run(async () => { throw err })) }, [routes, run])
  if (!profile) return <section className="shell section">Loading your dashboard…</section>
  const outstanding = jobs.reduce((sum, job) => sum + (job.owed_pence !== null && !job.payout_paid ? job.owed_pence : 0), 0)
  return <section className="shell section"><p className="eyebrow">Driver dashboard</p><h1>Your work, your way.</h1><div className="dashboard-grid"><div className="form-card"><h2>Assigned jobs</h2><p>Unpaid agreed amounts: <strong>{money(outstanding)}</strong></p><p>Amounts are shown only where you are the agreed payee. Check cancellation charges with GH Transport.</p><button className="button secondary" onClick={refreshJobs}>Refresh jobs</button>{jobs.length === 0 && <p>No jobs assigned yet.</p>}{jobs.map(job => <article className="list-item" key={job.id}><strong>{job.pickup} → {job.destination}</strong><p>{job.travel_date} · {statusName(job.status)}</p><p>{job.goods}</p>{job.owed_pence !== null && <p>Agreed amount: <strong>{money(job.owed_pence)}</strong> · {job.payout_paid ? 'Marked paid' : 'Unpaid'}</p>}{['assigned', 'collected', 'in_transit', 'arrived'].includes(job.status) && <LocationSharing jobId={job.id} onDeparture={refreshJobs} />}</article>)}</div>
    <form className="form-card" onSubmit={e => { e.preventDefault(); run(async () => { await api('/driver/profile', 'PUT', { name: profile.name, phone: profile.phone, hasTruck: profile.has_truck, locations: [...selected, extra.trim()].filter(Boolean).join(', ') }); setNotice('Your profile was saved.') }) }}>
      <h2>Your preferences</h2><label>Name<input required value={profile.name} onChange={e => setProfile({ ...profile, name: e.target.value })} /></label><label>Phone<input required value={profile.phone} onChange={e => setProfile({ ...profile, phone: e.target.value })} /></label>
      <label>Truck availability<select value={profile.has_truck ? 'yes' : 'no'} onChange={e => setProfile({ ...profile, has_truck: e.target.value === 'yes' })}><option value="no">Available to drive someone else’s truck</option><option value="yes">I have my own truck</option></select></label>
      <LocationFields routes={routes} selected={selected} setSelected={setSelected} extra={extra} setExtra={setExtra} /><button className="button">Save preferences</button>
    </form></div>
    <form className="form-card block" onSubmit={e => {
      e.preventDefault()
      if (!window.confirm('Close your driver account? You will lose access to your dashboard.')) return
      run(async () => { await api('/driver/account', 'DELETE', { password: closePassword }); onClose() })
    }}>
      <h2>Close your account</h2><p>Closing ends your access on all devices. Active jobs or unpaid amounts must be resolved first. We retain records where needed for payments, legal obligations or claims; contact us to request erasure. Contact us if you later want to register with the same email.</p>
      <label>Confirm your password<input type="password" required autoComplete="current-password" value={closePassword} onChange={e => setClosePassword(e.target.value)} /></label>
      <button className="button secondary">Close driver account</button>
    </form></section>
}

function LocationSharing({ jobId, onDeparture }: { jobId: string; onDeparture: () => void }) {
  const [sharing, setSharing] = useState(false), [starting, setStarting] = useState(false), [error, setError] = useState('')
  const watchId = useRef<number | null>(null), mounted = useRef(false), enabled = useRef(false)
  const inFlight = useRef(false), lastSent = useRef(0)
  const path = `/driver/jobs/${jobId}/location`
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current)
      watchId.current = null
      if (enabled.current) {
        enabled.current = false
        api(path, 'DELETE', {}).catch(err => console.error('Could not stop location sharing:', err))
      }
    }
  }, [path])
  const stop = async () => {
    if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current)
    watchId.current = null
    const wasEnabled = enabled.current
    enabled.current = false
    if (mounted.current) setSharing(false)
    if (wasEnabled) {
      try { await api(path, 'DELETE', {}) }
      catch (err) {
        enabled.current = true
        if (mounted.current) setSharing(true)
        throw err
      }
    }
  }
  const stopWithError = async (reason: string) => {
    try { await stop(); if (mounted.current) setError(reason) }
    catch (err) { if (mounted.current) setError(`${reason} Could not stop sharing remotely: ${message(err)}. It will expire after inactivity.`) }
  }
  const sendPosition = async (position: GeolocationPosition, force = false) => {
    if (!enabled.current || inFlight.current || (!force && Date.now() - lastSent.current < 15000)) return
    inFlight.current = true
    lastSent.current = Date.now()
    try {
      const { latitude, longitude, accuracy } = position.coords
      const result = await api<{ departureDetected: boolean }>(path, 'POST', { latitude, longitude, accuracy })
      if (result.departureDetected && enabled.current && mounted.current) onDeparture()
    } catch (err) {
      if (enabled.current) await stopWithError(`Location update failed: ${message(err)}.`)
    } finally { inFlight.current = false }
  }
  const start = () => {
    if (!navigator.geolocation) { setError('Location is not available in this browser.'); return }
    setError(''); setStarting(true)
    navigator.geolocation.getCurrentPosition(async position => {
      if (!mounted.current) return
      try {
        await api(`${path}/start`, 'POST', {})
        if (!mounted.current) { await api(path, 'DELETE', {}); return }
        enabled.current = true
        setSharing(true)
        await sendPosition(position, true)
        if (!enabled.current || !mounted.current) return
        watchId.current = navigator.geolocation.watchPosition(
          next => { void sendPosition(next) },
          failure => { void stopWithError(`Location sharing stopped: ${failure.message}`) },
          { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 },
        )
      } catch (err) {
        if (enabled.current) await stopWithError(`Could not start location sharing: ${message(err)}`)
        else if (mounted.current) setError(message(err))
        else console.error('Could not stop location sharing:', err)
      } finally { if (mounted.current) setStarting(false) }
    }, failure => {
      if (mounted.current) { setStarting(false); setError(`Location permission was not granted: ${failure.message}`) }
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 })
  }
  return <div className="location-sharing"><p>Sharing is optional. Your precise location is visible to GH Transport and the customer with the tracking code. Keep this page open; updates may stop in the background. Do not use the app while driving.</p>
    <p>After collection, movement may automatically mark the trip as started; GPS can be wrong.</p>
    {error && <p className="location-error" role="alert">{error}</p>}
    {sharing ? <button className="button secondary" onClick={() => { void stop().catch(err => setError(`Could not stop sharing remotely: ${message(err)}. It will expire after inactivity.`)) }}>Stop sharing location</button> :
      <button className="button secondary" disabled={starting} onClick={start}>{starting ? 'Starting…' : 'Share my location for this job'}</button>}
  </div>
}

function Admin({ run, setNotice, openInvoice }: { run: (fn: () => Promise<void>) => void; setNotice: (text: string) => void; openInvoice: (value: InvoiceView) => void }) {
  const [data, setData] = useState<AdminData | null>(null), [file, setFile] = useState<File | null>(null), [fee, setFee] = useState('15')
  const [now, setNow] = useState(() => Date.now())
  const [kind, setKind] = useState('route'), [target, setTarget] = useState(''), [startDate, setStartDate] = useState(''), [endDate, setEndDate] = useState(''), [percentage, setPercentage] = useState('')
  const load = useCallback(async () => { const result = await api<AdminData>('/admin/data'); setData(result); setFee(String(result.defaultFee)); setNow(Date.now()) }, [])
  useEffect(() => {
    api<AdminData>('/admin/data').then(result => { setData(result); setFee(String(result.defaultFee)); setNow(Date.now()) })
      .catch(err => run(async () => { throw err }))
  }, [run])
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000)
    return () => window.clearInterval(timer)
  }, [])
  if (!data) return <section className="shell section">Loading administration…</section>
  const routeTargets = [...new Map([...data.routes.map(route => route.name), ...data.manualRoutes.map(route => route.destination)].map(name => [name.toLowerCase(), name])).values()].sort()
  return <section className="shell section"><p className="eyebrow">GH Transport administration</p><h1>Manage your operation.</h1>
    <div className="info-box">Prices are historical estimates. Check route suitability, vehicle, date, current cost and customer requirements before agreeing a final quote. Driver and job adjustments can change the customer’s initial estimate.{data.benchmarkNeedsImport && ' Reimport the workbook to enable historical ranges and route suggestions.'}</div>
    <div className="dashboard-grid"><div className="form-card"><h2>Import route prices</h2><p>Upload the private XLSX workbook. This replaces the existing route reference. Verified customers can see route names, but not source costs or the workbook.</p><input type="file" accept=".xlsx" onChange={e => setFile(e.target.files?.[0] || null)} />
      <button className="button" disabled={!file} onClick={() => run(async () => { const result = await api<{ imported: number; skipped: number }>('/admin/import', 'POST', file); await load(); setNotice(`Imported ${result.imported} destinations; skipped ${result.skipped} invalid rows.`) })}>Import workbook</button><p>{data.routes.length} route references currently available.</p>
      <details><summary>Review imported reference prices</summary><p>These are historical source costs, not customer quotes. Flags come from the selected highest-price row; other source rows may also need review.</p>{data.routes.map(route => <div className="rule" key={route.name}><span>{route.name}{route.warning && ` — Review: ${route.warning}`}</span><strong>{moneyRange(route.min_base_pence, route.base_pence)}</strong></div>)}</details></div>
      <form className="form-card" onSubmit={e => { e.preventDefault(); run(async () => { await api('/admin/default-fee', 'PUT', { value: fee }); await load(); setNotice('Default fee updated.') }) }}><h2>Default finder’s fee</h2><p>Added to the historical transport cost before any applicable adjustments.</p><label>Percentage<input required type="number" min="0" max="500" step="0.01" value={fee} onChange={e => setFee(e.target.value)} /></label><button className="button">Save default fee</button></form></div>
    <BusinessManagement businesses={data.businesses} run={run} load={load} setNotice={setNotice} />
    <DirectJobForm businesses={data.businesses} run={run} load={load} setNotice={setNotice} />
    <InvoiceConfiguration key={JSON.stringify(data.invoiceSettings)} settings={data.invoiceSettings} run={run} load={load} setNotice={setNotice} />
    <ManualRoutes routes={data.manualRoutes} run={run} load={load} setNotice={setNotice} />
    <div className="form-card block"><h2>Fee adjustments</h2><p>All matching route, date, driver and per-job percentages are added to the default fee. Driver and job adjustments apply after allocation.</p>
      <form className="rule-form" onSubmit={e => { e.preventDefault(); run(async () => { await api('/admin/rules', 'POST', { kind, target, startDate, endDate, percentage }); await load(); setPercentage(''); setNotice('Adjustment added.') }) }}>
        <label>Adjustment type<select value={kind} onChange={e => { setKind(e.target.value); setTarget('') }}><option value="route">Route</option><option value="date">Date range</option><option value="driver">Driver</option></select></label>
        {kind === 'date' ? <><label>From<input type="date" required value={startDate} onChange={e => setStartDate(e.target.value)} /></label><label>To<input type="date" required value={endDate} onChange={e => setEndDate(e.target.value)} /></label></> :
          <label>{kind === 'route' ? 'Route' : 'Driver'}<select required value={target} onChange={e => setTarget(e.target.value)}><option value="">Select…</option>{kind === 'route' ? routeTargets.map(name => <option key={name} value={name}>{name}</option>) : data.drivers.filter(driver => !driver.closed_at).map(driver => <option key={driver.id} value={driver.id}>{driver.name} ({driver.email})</option>)}</select></label>}
        <label>Extra %<input type="number" required min="0" max="500" step="0.01" value={percentage} onChange={e => setPercentage(e.target.value)} /></label><button className="button">Add adjustment</button>
      </form>
      {data.rules.length === 0 ? <p>No adjustments configured.</p> : data.rules.map(rule => <div className="rule" key={rule.id}><span>{rule.kind}: {rule.kind === 'date' ? `${rule.start_date} to ${rule.end_date}` : rule.kind === 'driver' ? data.drivers.find(driver => driver.id === rule.target)?.name || 'Unknown driver' : rule.target || 'Legacy adjustment; reimport required'} · +{rule.percentage}%</span><button className="text-button" onClick={() => run(async () => { await api(`/admin/rules/${rule.id}`, 'DELETE', {}); await load(); setNotice('Adjustment removed.') })}>Remove</button></div>)}
    </div>
    <div className="block"><h2>Customer enquiries ({data.jobs.length})</h2><p>Refresh jobs to see the latest status and shared location.</p><button className="button secondary" onClick={() => run(load)}>Refresh jobs</button>{data.jobs.length === 0 && <p>No enquiries yet.</p>}{data.jobs.map(job => <JobCard key={`${job.id}-${job.revision}`} job={job} invoice={data.invoices.find(invoice => invoice.job_id === job.id)} settings={data.invoiceSettings} openInvoice={openInvoice} now={now} drivers={data.drivers} businesses={data.businesses} run={run} load={load} setNotice={setNotice} />)}</div>
    <div className="block"><h2>Drivers ({data.drivers.length})</h2><div className="steps">{data.drivers.map(driver => <article key={driver.id}><h3>{driver.name}{driver.closed_at && ' (account closed)'}</h3><p>{driver.email}<br />{driver.phone}</p><p>{driver.has_truck ? 'Has a truck' : 'Available to drive another truck'}</p><p><strong>Preferred locations:</strong> {driver.locations}</p></article>)}</div></div>
  </section>
}

function BusinessManagement({ businesses, run, load, setNotice }: { businesses: Business[]; run: (fn: () => Promise<void>) => void; load: () => Promise<void>; setNotice: (text: string) => void }) {
  const [id, setId] = useState('')
  const [name, setName] = useState(''), [role, setRole] = useState<Business['role']>('customer'), [email, setEmail] = useState(''), [phone, setPhone] = useState(''), [address, setAddress] = useState('')
  const clear = () => { setId(''); setName(''); setRole('customer'); setEmail(''); setPhone(''); setAddress('') }
  return <div className="form-card block"><h2>Businesses</h2><p>Add customers, transport providers, or businesses that do both. Existing jobs retain their customer details.</p>
    <form className="rule-form" onSubmit={e => { e.preventDefault(); run(async () => {
      await api(id ? `/admin/businesses/${id}` : '/admin/businesses', id ? 'PUT' : 'POST', { name, role, email, phone, address })
      await load(); clear(); setNotice('Business saved.')
    }) }}>
      <label>Name<input required maxLength={120} value={name} onChange={e => setName(e.target.value)} /></label>
      <label>Role<select value={role} onChange={e => setRole(e.target.value as Business['role'])}><option value="customer">Customer</option><option value="provider">Transport provider</option><option value="both">Both</option></select></label>
      <label>Email<input required type="email" maxLength={254} value={email} onChange={e => setEmail(e.target.value)} /></label>
      <label>Phone<input required maxLength={40} value={phone} onChange={e => setPhone(e.target.value)} /></label>
      <label>Billing address<textarea required maxLength={1000} value={address} onChange={e => setAddress(e.target.value)} /></label>
      <button className="button">{id ? 'Update business' : 'Add business'}</button>{id && <button className="button secondary" type="button" onClick={clear}>Cancel edit</button>}
    </form>
    {businesses.length === 0 ? <p>No businesses yet.</p> : businesses.map(business => <div className="rule" key={business.id}><span>{business.name} · {business.role} · {business.email}</span><button className="text-button" onClick={() => { setId(business.id); setName(business.name); setRole(business.role); setEmail(business.email); setPhone(business.phone); setAddress(business.address) }}>Edit</button></div>)}
  </div>
}

function DirectJobForm({ businesses, run, load, setNotice }: { businesses: Business[]; run: (fn: () => Promise<void>) => void; load: () => Promise<void>; setNotice: (text: string) => void }) {
  const [businessId, setBusinessId] = useState(''), [pickup, setPickup] = useState(''), [origin, setOrigin] = useState(''), [destination, setDestination] = useState(''), [travelDate, setTravelDate] = useState(''), [goods, setGoods] = useState('')
  return <form className="form-card block" onSubmit={e => { e.preventDefault(); run(async () => {
    await api('/admin/jobs', 'POST', { businessId, pickup, origin, destination, travelDate, goods })
    await load(); setPickup(''); setOrigin(''); setDestination(''); setTravelDate(''); setGoods(''); setNotice('Business enquiry created. Assign it below.')
  }) }}><h2>Create a business job</h2><p>Choose an existing customer business. Its contact and billing details are copied to the job.</p>
    <div className="rule-form"><label>Customer<select required value={businessId} onChange={e => setBusinessId(e.target.value)}><option value="">Select customer…</option>{businesses.filter(b => b.role !== 'provider').map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
      <label>Collection address<input required maxLength={250} value={pickup} onChange={e => setPickup(e.target.value)} /></label>
      <label>Collection area<input required maxLength={100} value={origin} onChange={e => setOrigin(e.target.value)} /></label>
      <label>Destination<input required maxLength={200} value={destination} onChange={e => setDestination(e.target.value)} /></label>
      <label>Travel date<input required type="date" value={travelDate} onChange={e => setTravelDate(e.target.value)} /></label>
      <label>Goods<textarea required maxLength={2000} value={goods} onChange={e => setGoods(e.target.value)} /></label>
      <button className="button">Create enquiry</button></div>
  </form>
}

function InvoiceConfiguration({ settings, run, load, setNotice }: { settings: InvoiceSettings; run: (fn: () => Promise<void>) => void; load: () => Promise<void>; setNotice: (text: string) => void }) {
  const [value, setValue] = useState(settings)
  return <form className="form-card block" onSubmit={e => { e.preventDefault(); run(async () => {
    await api('/admin/invoice-settings', 'PUT', { legalName: value.legal_name, address: value.address, email: value.email, vatNumber: value.vat_number, vatRegistered: value.vat_registered, paymentDays: Number(value.payment_days) })
    await load(); setNotice('Invoice settings saved.')
  }) }}><h2>Invoice settings</h2><p>Drafts show an illustrative 20% VAT calculation. VAT invoices cannot be issued until you confirm registration and enter your VAT number. Confirm tax treatment with your accountant.</p>
    <div className="rule-form"><label>Issuer legal name<input maxLength={120} value={value.legal_name} onChange={e => setValue({ ...value, legal_name: e.target.value })} /></label>
      <label>Issuer address<textarea maxLength={1000} value={value.address} onChange={e => setValue({ ...value, address: e.target.value })} /></label>
      <label>Issuer email<input type="email" maxLength={254} value={value.email} onChange={e => setValue({ ...value, email: e.target.value })} /></label>
      <label>VAT number<input maxLength={40} value={value.vat_number} onChange={e => setValue({ ...value, vat_number: e.target.value })} /></label>
      <label>VAT registration<select value={value.vat_registered ? 'yes' : 'no'} onChange={e => setValue({ ...value, vat_registered: e.target.value === 'yes' })}><option value="no">Not confirmed</option><option value="yes">Confirmed registered</option></select></label>
      <label>Payment due in days<input required type="number" min="0" max="365" value={value.payment_days} onChange={e => setValue({ ...value, payment_days: Number(e.target.value) })} /></label>
      <button className="button">Save invoice settings</button></div>
  </form>
}

function InvoicePage({ value, back }: { value: InvoiceView; back: () => void }) {
  const { invoice, job, settings } = value
  const issued = invoice.status === 'issued'
  const transport = issued ? invoice.transport_pence : job.agreed_pay_pence
  const subtotal = issued ? invoice.subtotal_pence : job.quoted_pence
  const fee = issued ? invoice.finder_fee_pence : subtotal !== null && transport !== null ? subtotal - transport : null
  const vat = issued ? invoice.vat_pence : subtotal === null ? null : Math.floor((subtotal * 20 + 50) / 100)
  const total = issued ? invoice.total_pence : subtotal !== null && vat !== null ? subtotal + vat : null
  return <section className="shell narrow section invoice-page">
    <div className="invoice-actions actions"><button className="button secondary" onClick={back}>Back to administration</button><button className="button" onClick={() => window.print()}>Print or save as PDF</button></div>
    <article className="form-card block"><p className="eyebrow">{issued ? `VAT invoice ${invoice.number}` : 'Draft — not a VAT invoice'}</p><h1>{issued ? 'Invoice' : 'Invoice draft'}</h1>
      {!issued && <div className="info-box">Illustrative only. VAT is provisional and must not be charged unless registration and tax treatment have been confirmed. This is not an issued invoice.</div>}
      <div className="invoice-columns"><div><h3>From</h3><p className="preserve-lines">{(issued ? invoice.seller_name : settings.legal_name) || 'Issuer details not set'}{'\n'}{issued ? invoice.seller_address : settings.address}{'\n'}{issued ? invoice.seller_email : settings.email}</p>{issued && <p>VAT number: {invoice.seller_vat_number}</p>}</div>
        <div><h3>Bill to</h3><p className="preserve-lines">{issued ? invoice.customer_name : job.customer_name}{'\n'}{(issued ? invoice.customer_address : job.billing_address) || 'Billing address required'}{'\n'}{issued ? invoice.customer_email : job.customer_email}</p></div></div>
      {issued && <p>Issued: {invoice.issued_at?.slice(0, 10)} · Supply/tax point: {invoice.tax_point_date} · Due: {invoice.due_date} · {invoice.payment_status}</p>}
      <p className="preserve-lines">{issued ? invoice.description : `1 transport service: ${job.pickup} to ${job.destination}. ${job.goods}`}</p>
      <div className="rule"><span>Transport</span><strong>{money(transport)}</strong></div><div className="rule"><span>Finder’s fee</span><strong>{money(fee)}</strong></div>
      <div className="rule"><span>Subtotal</span><strong>{money(subtotal)}</strong></div><div className="rule"><span>{issued ? 'VAT 20%' : 'Illustrative VAT 20%'}</span><strong>{money(vat)}</strong></div>
      <div className="rule"><span>{issued ? 'Total' : 'Illustrative total including VAT'}</span><strong>{money(total)}</strong></div>
    </article>
  </section>
}

function ManualRoutes({ routes, run, load, setNotice }: { routes: ManualRoute[]; run: (fn: () => Promise<void>) => void; load: () => Promise<void>; setNotice: (text: string) => void }) {
  const [origin, setOrigin] = useState(''), [destination, setDestination] = useState(''), [price, setPrice] = useState('')
  return <div className="form-card block"><h2>Manual route prices</h2><p>Set the transport cost before finder’s fees. An exact origin and destination match takes priority over an imported historical price. These routes stay private.</p>
    <form className="rule-form" onSubmit={e => { e.preventDefault(); run(async () => {
      await api('/admin/routes', 'PUT', { origin, destination, basePence: Math.round(Number(price) * 100) })
      await load(); setOrigin(''); setDestination(''); setPrice(''); setNotice('Manual route price saved.')
    }) }}>
      <label>Collection area<input required maxLength={100} value={origin} onChange={e => setOrigin(e.target.value)} placeholder="e.g. London" /></label>
      <label>Destination<input required maxLength={200} value={destination} onChange={e => setDestination(e.target.value)} placeholder="e.g. Edinburgh" /></label>
      <label>Base cost (£)<input required type="number" min="0.01" max="1000000" step="0.01" value={price} onChange={e => setPrice(e.target.value)} /></label>
      <button className="button">Save route</button>
    </form>
    {routes.length === 0 ? <p>No manual routes yet.</p> : routes.map(route => <div className="rule" key={`${route.origin.toLowerCase()}-${route.destination.toLowerCase()}`}>
      <span>{route.origin} → {route.destination}: {money(route.base_pence)}</span><span className="actions-inline">
        <button className="text-button" onClick={() => { setOrigin(route.origin); setDestination(route.destination); setPrice((route.base_pence / 100).toFixed(2)) }}>Edit</button>
        <button className="text-button" onClick={() => { if (!window.confirm('Remove this manual route price? Existing jobs will not change.')) return; run(async () => { await api('/admin/routes', 'DELETE', { origin: route.origin, destination: route.destination }); await load(); setNotice('Manual route removed.') }) }}>Remove</button>
      </span></div>)}
  </div>
}

function JobCard({ job, invoice, settings, openInvoice, now, drivers, businesses, run, load, setNotice }: { job: Job; invoice: Invoice | undefined; settings: InvoiceSettings; openInvoice: (value: InvoiceView) => void; now: number; drivers: Driver[]; businesses: Business[]; run: (fn: () => Promise<void>) => void; load: () => Promise<void>; setNotice: (text: string) => void }) {
  const [driver, setDriver] = useState(job.assigned_driver || ''), [fee, setFee] = useState(String(job.job_fee)), [status, setStatus] = useState(job.status)
  const [duration, setDuration] = useState(job.duration_minutes === null ? '' : String(job.duration_minutes / 60))
  const [provider, setProvider] = useState(job.provider_id || ''), [payee, setPayee] = useState(job.payee_type || '')
  const [agreed, setAgreed] = useState(job.agreed_pay_pence !== null ? (job.agreed_pay_pence / 100).toFixed(2) : job.base_pence !== null ? (job.base_pence / 100).toFixed(2) : '')
  const [billing, setBilling] = useState(job.billing_address || '')
  const [taxPointDate, setTaxPointDate] = useState('')
  const issued = invoice?.status === 'issued'
  const canSend = !!(job.assigned_driver || job.provider_id) && ['assigned', 'collected', 'in_transit', 'arrived'].includes(job.status)
  const locationAge = job.gps_updated_at ? now - new Date(job.gps_updated_at).getTime() : Infinity
  return <article className="form-card job"><div><p className="eyebrow">{statusName(job.status)} · {job.travel_date}</p><h3>{job.pickup} → {job.destination}</h3><p>Selected collection area: {job.origin_area}</p><p>{job.customer_name} · {job.customer_email} · {job.phone}</p><p>{job.goods}</p><p>Initial estimate: <strong>{moneyRange(job.initial_estimate_min_pence, job.initial_estimate_pence)}</strong> · Last calculated: <strong>{money(job.quoted_pence)}</strong></p>
    {job.departure_source === 'gps' && <p>Trip start was detected from GPS movement; confirm or correct it if needed.</p>}
    {job.gps_lat !== null && job.gps_lon !== null && job.gps_updated_at && locationAge >= 0 && locationAge <= 15 * 60 * 1000 && <p>Last shared GPS: {job.gps_lat.toFixed(5)}, {job.gps_lon.toFixed(5)} ({new Date(job.gps_updated_at).toLocaleString()}{locationAge >= 2 * 60 * 1000 ? ', stale' : ''})</p>}
    <p>Tracking email: {job.tracking_email_status === 'sent' ? 'accepted by email provider' : job.tracking_email_status || 'not sent'}</p><small>Reference: {job.id}</small>
    {invoice && <><p>Customer invoice: {invoice.status === 'draft' ? 'Draft (not issued)' : `${invoice.number} · ${invoice.payment_status}`}</p>
      <div className="actions-inline"><button className="text-button" onClick={() => openInvoice({ invoice, job, settings })}>View invoice</button>
        {invoice.status === 'draft' ? <button className="text-button" disabled={!taxPointDate} onClick={() => { if (!window.confirm('Issue this VAT invoice? Its financial and billing details will be frozen.')) return; run(async () => { await api(`/admin/invoices/${invoice.id}/issue`, 'POST', { taxPointDate }); await load(); setNotice('Invoice issued. View it to print or save as PDF.') }) }}>Issue VAT invoice</button> :
          <button className="text-button" onClick={() => run(async () => { await api(`/admin/invoices/${invoice.id}/payment`, 'POST', { paid: invoice.payment_status !== 'paid' }); await load(); setNotice('Invoice payment status updated. No payment was processed.') })}>{invoice.payment_status === 'paid' ? 'Mark invoice unpaid' : 'Mark invoice paid'}</button>}</div>
      {invoice.status === 'draft' && <label>Supply/tax point date (required to issue)<input type="date" value={taxPointDate} onChange={e => setTaxPointDate(e.target.value)} /></label>}
      <p>Agreed {job.payee_type} payout: {money(job.agreed_pay_pence)} · {job.payout_paid ? 'marked paid' : 'unpaid'}</p>
      <button className="text-button" onClick={() => run(async () => { await api(`/admin/jobs/${job.id}/payout`, 'POST', { paid: !job.payout_paid }); await load(); setNotice('Payout status updated. No payment was processed.') })}>{job.payout_paid ? 'Mark payout unpaid' : 'Mark payout paid'}</button>
      {issued && <p>Issued invoice details are frozen. Job status and duration can still be updated. Corrections require a separate manual process.</p>}
    </>}
    {canSend && <p><button className="text-button" onClick={() => { if (!window.confirm('Send a new tracking code? Any previous code will stop working.')) return; run(async () => { const result = await api<{ notification: string }>(`/admin/jobs/${job.id}/send-tracking`, 'POST', {}); await load(); if (result.notification === 'failed') throw new Error('Tracking email failed. Check the email service and retry.'); setNotice('The new tracking email was accepted by the email provider.') }) }}>Send a new tracking code</button></p>}
    </div>
    <form className="job-controls" onSubmit={e => { e.preventDefault()
      if (invoice && !issued && (driver !== (job.assigned_driver || '') || provider !== (job.provider_id || '') || payee !== (job.payee_type || '')) &&
        !window.confirm('Changing the assignment replaces the existing payee on this job. The app does not retain a separate payout history. Continue?')) return
      run(async () => {
      const result = await api<{ notification: string | null }>(`/admin/jobs/${job.id}`, 'PUT', { driver: driver || null, provider: provider || null, payeeType: payee || null, agreedPayPence: agreed === '' ? null : Math.round(Number(agreed) * 100), billingAddress: billing, jobFee: fee, status, durationMinutes: duration === '' ? null : Math.round(Number(duration) * 60), revision: job.revision })
      await load()
      if (result.notification === 'failed') throw new Error('Job was saved, but the tracking email failed. Check the email service and resend the code.')
      setNotice(result.notification === 'sent' ? 'Job saved. The tracking email was accepted by the email provider; confirm the final price with the customer.' : 'Job updated. Contact the customer to confirm the final price.')
      }) }}>
      <label>Driver (optional with provider)<select disabled={issued} value={driver} onChange={e => setDriver(e.target.value)}><option value="">Not assigned</option>{drivers.map(item => <option key={item.id} value={item.id} disabled={!!item.closed_at && item.id !== job.assigned_driver}>{item.name}{item.closed_at && ' (account closed)'}</option>)}</select></label>
      <label>Transport provider<select disabled={issued} value={provider} onChange={e => setProvider(e.target.value)}><option value="">Not assigned</option>{businesses.filter(item => item.role !== 'customer' || item.id === job.provider_id).map(item => <option key={item.id} value={item.id}>{item.name}{item.role === 'customer' ? ' (no longer a provider)' : ''}</option>)}</select></label>
      <label>Payee<select disabled={issued} value={payee} onChange={e => setPayee(e.target.value as '' | 'driver' | 'provider')}><option value="">Select payee…</option><option value="driver">Assigned driver</option><option value="provider">Assigned provider</option></select></label>
      <label>Agreed payee amount (£) <span className="hint">Starts from the benchmark where available; edit before agreeing.</span><input disabled={issued} type="number" min="0" max="1000000" step="0.01" value={agreed} onChange={e => setAgreed(e.target.value)} /></label>
      <label>Customer billing address<textarea disabled={issued} maxLength={1000} value={billing} onChange={e => setBilling(e.target.value)} /></label>
      <label>Extra job fee %<input disabled={issued} required type="number" min="0" max="500" step="0.01" value={fee} onChange={e => setFee(e.target.value)} /></label>
      <label>Estimated duration (hours) <span className="hint">Countdown starts when the trip starts. Leave blank if unknown.</span><input type="number" min="0.01" max="168" step="any" value={duration} onChange={e => setDuration(e.target.value)} placeholder="e.g. 6" /></label>
      <label>Status<select value={status} onChange={e => setStatus(e.target.value)}>{Object.entries(statusNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label><button className="button">Save job</button>
    </form></article>
}

export default App
