# GH Transport

A transport enquiry and driver-registration application. React and Vite serve the interface; Express, PostgreSQL and Resend provide the backend, sessions and customer email verification.

## What it does

- Drivers can register with or without a truck, select or enter preferred locations, update their profile and view assigned jobs and their agreed unpaid amounts. They can opt in to share their location for an active job and can stop sharing at any time.
- Customers verify their email before requesting an estimate or submitting an enquiry. They can choose a suggested route name or enter another location for review.
- The administrator imports the private XLSX workbook, adds and edits manual route prices, manages fees, creates customer and provider businesses and jobs, assigns a provider and/or driver, selects a single payee and updates job status and estimated duration.
- Assignment creates a customer invoice draft. The administrator can review it, issue a VAT invoice after confirming registration, print or save it as PDF, and record customer payments and payee payouts separately.
- On assignment, the customer is emailed a private tracking code. They can use it to view status, the countdown and any driver-shared location. The administrator must still contact customers to agree a final price. Drivers see assigned jobs when they sign in; driver notifications are not implemented.

The homepage activity figures are time-based demonstration counters, not counts of real drivers or completed jobs. Their shared start time is created when the database schema is first upgraded and survives application restarts; each visitor derives the displayed totals from the server clock. Restoring an older database backup can restore an older start time.

## Pricing

The importer reads the `Route Price Table` sheet, using `Depot / route`, `Lowest total GBP` and `Highest total GBP`. It requires the workbook's `Read Me` route-assumption metadata to normalize the source origin to Glasgow in imported labels and warnings. It groups route names case-insensitively and combines the lowest and highest historical prices for each. The highest-price row's review flag is visible in the admin dashboard. Verified customers can see imported route names as suggestions, but not source costs or the workbook. Importing replaces the existing route reference and normalizes matching route-adjustment labels, but does not rewrite existing jobs or manual routes. The workbook is processed in memory; customer and haulier columns and transaction history are not saved.

After upgrading a database with previously imported benchmarks, reimport the workbook to enable historical ranges and route suggestions. Legacy labels and route-based fee adjustments remain hidden if their labels have not previously been normalized. Manual routes and other adjustments remain available. If route-adjustment labels would collide after normalization, remove the conflicting legacy adjustments and recreate them after import. Existing customer-entered addresses and financial records are deliberately not rewritten; review them manually where needed.

Manual prices use an exact collection-area and destination match (ignoring case and surrounding spaces) and take priority over the spreadsheet. To request another collection area, customers choose Other and type the area. A manual price is the base transport cost before fees. Manual routes are private and are not replaced by a spreadsheet import.

If there is no matching manual route, the historical range is used only when one end is Glasgow and the other exactly matches an imported route name. Because the source generally does not identify direction, the same range is used in either direction as an indicative estimate, not evidence that the actual costs are the same. Where there is no match, the customer can still submit an enquiry for manual review. If a previously unpriced job is saved after a matching route is added, its base cost is captured then; the original customer estimate remains unchanged. The benchmark does not imply any affiliation.

The default finder's fee starts at 15%. All matching route and date adjustments are added to that percentage and applied to both ends of a range. When the administrator updates a job, matching driver adjustments and the job-specific adjustment are added too, using the editable agreed payee amount. For example, a £100 base with a 15% default, 5% route adjustment and 10% date adjustment gives an indicative £130 estimate. A later 3% driver adjustment and 2% job adjustment give £135. Estimates and the pre-VAT job quote exclude any applicable VAT.

**Historical prices are not current quotations.** Vehicle type, goods, quantity, origin, multi-stop routes, surcharges and date can make a historical record unsuitable. Review the spreadsheet, its flags and every enquiry before confirming a price. The customer estimate can change after driver allocation. The initial estimate and the most recently calculated admin amount are stored with each enquiry; changing a rule does not automatically recalculate existing jobs.

## Businesses, invoices and payouts

Business records can be customers, transport providers or both. An administrator can create a job for a customer business, which copies its contact and billing details to the job. Assign a provider and optionally a registered driver, or assign a driver alone; explicitly select which one is paid. The agreed payout defaults to the manual benchmark or the upper historical benchmark when available and must be reviewed or entered for each job. The finder’s fee is calculated on that agreed amount using the configured fee percentages. A driver assigned to a provider-payable job does not see the provider's payout as an amount owed to the driver.

An assignment creates a single invoice draft for the customer. Drafts display an **illustrative** 20% VAT calculation on the transport amount plus finder’s fee; this does not authorize charging VAT. To issue a VAT invoice, the administrator must enter issuer legal name and address, confirm VAT registration, enter a VAT number and customer billing address, and explicitly supply the tax-point date. The app does not verify registration or determine the correct VAT treatment; consult an accountant and [HMRC guidance](https://www.gov.uk/charge-reclaim-record-vat). Do not confirm registration unless it is true. Drafts are clearly marked as not issued and not VAT invoices.

Issuing assigns a unique invoice number and freezes the invoice's issuer, customer, tax-point, description and amounts. Later changes to a business or issuer settings do not alter issued invoices. Job status and duration remain editable, but changing a billed payee or financial detail is blocked. There is no credit-note or invoice-cancellation workflow: handle corrections separately with an accountant. Invoice payment status and the payee's payout status are independent manual records; neither processes or verifies a payment. Cancelled assigned jobs retain their recorded agreed payout for review; confirm any cancellation charges separately. Reassigning an unpaid draft replaces its single payee and does not keep a separate payout history.

View an invoice from its job to print or save it as a PDF. The application does not send invoices to customers automatically. Keep records and backups, and verify invoice content and tax requirements before using them commercially.

## Job tracking and location

The admin controls the stages: driver assigned, load collected, trip started, arrived, completed or cancelled. Enter a duration in hours; the countdown begins when the trip is marked started, not when the duration is entered. Editing the duration after departure recalculates the ETA from the recorded start. If no duration is available, the customer sees “ETA unavailable”; there is no Google Maps or other external routing integration. An ETA is not a guaranteed arrival time.

A driver must explicitly start location sharing for each job and grant browser permission. GPS requires HTTPS (or localhost during development). The administrator and anyone with that job's tracking code can see the latest coordinates and their timestamp; the app does not send coordinates to a map provider. The driver can stop sharing. Browser location updates can stop when the page is closed, backgrounded or the phone suspends it. The tracker marks updates older than two minutes as not live and hides updates older than 15 minutes. Only the latest position and a temporary departure-detection anchor are stored, not a location history. Stopping sharing, changing drivers, completion or cancellation clears the position; stale positions are also cleared by a periodic cleanup while the server is running.

After the administrator marks a load collected, two sufficiently accurate GPS readings at least 30 seconds apart and at least 1 km apart automatically mark the trip as started. This is a movement heuristic, not route or direction detection, and can be wrong or fail to trigger. In that case the administrator can correct the status manually. When GPS triggers departure, the countdown starts at detection time, which may be later than the actual departure. Drivers must not use the interface while driving.

Tracking codes contain 128 bits of randomness, are stored as hashes, expire after 30 days and should be kept private. The tracking session lasts up to two hours. Resending a code invalidates the previous one; if an email fails, the admin dashboard reports it and allows a retry. The dashboard reports when the email provider accepted a message, not confirmed delivery. The code is sent through the configured Resend account. Anyone with a valid code can view the job and shared coordinates, so do not forward it. GPS coordinates cannot be independently verified by the app.

## Privacy and account closure

The site displays an essential-storage notice and links to the privacy and terms pages. It currently uses a session cookie and local storage to remember the notice; it has no optional analytics or advertising cookies. Update the notice and obtain appropriate consent before adding non-essential storage or tracking.

Drivers can close their account with their password. Closure is blocked while they have active jobs or unpaid driver payouts; they must contact the administrator to resolve these. Closure prevents future sign-in and invalidates driver sessions on their next request, but retains account and job information for review and any applicable record-keeping obligations. Closed drivers cannot be assigned to new jobs; existing completed or cancelled job associations remain. Re-registering with the same email requires administrator assistance. Customer email verification does not create an account.

The privacy notice states a one-year target after the last interaction for non-financial personal information, subject to exceptions. **There is no automatic retention tracking or deletion.** The operator must establish and operate a manual retention and erasure process, including backups and processors, and retain accounting and tax records for the legally required period. Verify that the published privacy contact can receive email.

The terms describe GH Transport's intended agency model, but the application currently issues invoices in GH Transport's name and does not establish a carrier contract or collect acceptance of particular terms. Obtain legal and accounting advice, verify the company details and contact address, and align contracts, invoices and actual operations before relying on the terms or accepting commercial traffic.

## Local development

Requirements: Node.js 22 or later, pnpm, PostgreSQL and a Resend account with a verified sending domain.

1. Install dependencies: `pnpm install`
2. Create a PostgreSQL database.
3. Copy `.env.example` to `.env` and set each value. Set `APP_URL` to `http://localhost:5173` for the Vite development server. Use a long, unique random `SESSION_SECRET` and a unique administrator password.
4. Start the API: `pnpm server`
5. In another terminal, start the frontend: `pnpm dev`
6. Open the Vite URL, sign in with the configured administrator credentials, and import the workbook from the admin dashboard. The source workbook is not included in this repository.

The API listens on port 3000 by default. The initial admin is created at startup if its email is not already present. Changing `ADMIN_PASSWORD` later does **not** change an existing admin password; changing `ADMIN_EMAIL` creates another admin if that email is new. Manage existing accounts directly in PostgreSQL until an account-management workflow is added.

## Railway deployment

1. Push the project to the connected GitHub repository, create a Railway project and add a PostgreSQL service.
2. Deploy the GitHub repository as a separate Railway service. Configure the build command as `pnpm install --frozen-lockfile --prod=false && pnpm build`, and the start command as `pnpm start`.
3. Add service variables: `DATABASE_URL` (reference the PostgreSQL service's connection URL), `NODE_ENV=production`, `APP_URL` (the public HTTPS origin with no trailing slash), `SESSION_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `RESEND_API_KEY` and `EMAIL_FROM`. Railway supplies `PORT`.
4. Generate a Railway domain or attach your own domain, verify the sender domain in Resend, and set `EMAIL_FROM` to a permitted sender on that domain.
5. Once deployed, sign in as the administrator and import the workbook. Test a verification email, an enquiry, a driver signup, pricing and job assignment before accepting real traffic.

Keep credentials in Railway variables or a local ignored `.env`, never in Git. Back up PostgreSQL and restrict access to the Railway project, database and Resend account.

## Operational limitations

This is an initial implementation, not a fully hardened production service. Before opening it to the public, arrange a privacy notice and data-retention process covering location sharing, backups, monitoring and an independent security review. Driver email verification, password reset, administrator account management, consent/licence checks, automatic customer emails for later status changes, driver notifications, automatic route-time estimates, maps, credit notes and payment processing are not implemented. Rate limits are per application instance; use one instance or add shared rate limiting. The integration tests use an in-memory PostgreSQL emulator, which does not establish real transaction or concurrency behavior; verify migrations, invoice issuance and concurrent updates against actual PostgreSQL, as well as Resend delivery and real mobile browsers.

## Image credits

Homepage photographs: [Trucks on a Road](https://www.pexels.com/photo/trucks-on-a-road-19009379/), [Freight Trucks on Road by Daniil Ustinov](https://www.pexels.com/photo/freight-trucks-on-road-8360517/), and [A Cargo Trucks Moving on the Road by Mike Bird](https://www.pexels.com/photo/a-cargo-trucks-moving-on-the-road-13520550/), used under the [Pexels License](https://www.pexels.com/license/). These are illustrative stock photographs, not representations of GH Transport vehicles.

## Checks

- `pnpm test` — application and pricing tests
- `pnpm build` — TypeScript check and production build
- `pnpm lint` — Oxlint
