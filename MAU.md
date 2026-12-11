# MAU Usage Calculation Plan

This file captures the implementation plan for MAU-based billing in Nexera.

It is a planning document only. The live schema snapshot is read-only and must not be edited by hand. After any database changes, regenerate the snapshot by running `dbSchema.js` so the updated schema is captured from the live bootstrap path.

## AutoPay for hosted Nexera

Tenant owners can opt in from **Profile Settings → AutoPay** and authorize a UPI mandate on Razorpay. The tenant selects a maximum of ₹1 to ₹15,000 per invoice. Razorpay handles the ₹1 mandate authorization. The app stores mandate references and the limit. Enrollment applies to invoices issued after authorization.

The worker attempts one debit for the finalized outstanding amount after Razorpay confirms delivery of the pre-debit notice and the required time has passed. Invoices outside the approved limit or without enough time before the due date go to manual payment. Manual checkout reuses the same Razorpay order after an unsuccessful debit. A verified capture settles the invoice and uses the existing billing restoration flow.

For an existing hosted database, run `npm run db:migrate:billing-autopay` from the backend with the intended database configuration. Confirm the Razorpay merchant supports decoupled UPI pre-debit notices and checkout on the original order after a failed debit before enabling `NEXERA_BILLING_AUTOPAY_ENABLED=true`. The flag defaults to false. Turning it off stops new setups and debits while existing attempts can still reconcile.

## 1. Goal

Build a monthly active user billing model that:

- counts MAUs per application
- bills each application separately
- keeps tenant billing profile and payment method handling intact
- uses calendar months in `Asia/Kolkata`
- preserves raw usage events and monthly aggregates for 10 years
- generates invoices from a monthly snapshot without changing old invoices when env pricing changes later

## 2. Confirmed Billing Rules

- MAU is counted per application.
- The same linked person using two different roles in the same application counts as 2 MAUs.
- The same linked person using email/password, Google, or Apple in the same app and month still counts as 1 MAU.
- If a linked account is later unlinked and signs in again in the same month, it counts again as a new MAU.
- A user is counted only when they make a foreground auth-related action.
- Silent background traffic, keepalive checks, push-notification polling, and similar non-user-visible requests must not create MAU counts.
- MAU should be based on successful auth-related API calls.
- Monthly billing runs on the calendar month window from 12:00 AM on the 1st through 11:59 PM on the last day of the month, in `Asia/Kolkata`.
- Invoices are generated on the 5th day using the previous month snapshot.
- Invoices are due on the 15th day of the same invoiced month.
- Billing is per active application.
- Base monthly fee is charged before MAU usage.
- If the base monthly fee is `0` and there is no usage, no invoice should be created.
- Pricing is progressive slab pricing.
- Old invoices must keep their pricing snapshot and must not change if env values change later.
- All usage tables must be retained for 10 years and then fully deleted.

## 3. DB Changes

The current schema snapshot already contains the core usage and billing tables, so the first step is to verify whether each table already has every field needed for the final MAU rules.

### 3.1 UsageEvents

Review `UsageEvents` for the fields needed to support both MAU and endpoint analytics.

The table should be able to store:

- tenant
- application
- role
- user identity
- event type
- endpoint key where relevant
- idempotency key
- billing year and month
- occurred timestamp
- processing status
- metadata needed to distinguish foreground auth actions from background traffic

If any of those fields are missing or too limited, add only the minimum columns and indexes needed.

### 3.2 RoleMonthlyUsage

Keep `RoleMonthlyUsage` as the monthly aggregate for MAU counting.

It should support:

- tenant
- application
- role
- billing year and month
- distinct MAU total
- any derived billing-friendly totals needed by invoice generation

This table should remain a derived monthly summary, not the source of truth.

### 3.3 EndpointUsageCounters

Keep endpoint counters separate from MAU.

These counters are for analytics and future endpoint billing, but they must not be used as the MAU source.

### 3.4 TenantInvoices And TenantInvoiceLineItems

Verify that invoices can store:

- invoice month
- generated date
- due date
- minimum fee amount
- subtotal
- total
- outstanding amount
- pricing snapshot JSON

Verify that line items can store:

- app id
- role id when relevant
- line type
- quantity
- unit price
- amount
- tier start and tier end
- pricing snapshot JSON

The invoice snapshot is important so later env changes do not rewrite old invoice amounts.

### 3.5 Applications

Use the existing application status fields to decide billing eligibility.

The plan should treat `Applications.setup_status = active` as the main billing-eligible state.

Keep the existing service suspension fields for access control, but do not let old billing snapshots change retroactively because an app later changed state.

### 3.6 Identity Linking Support

The billing logic needs a stable way to resolve linked identities across login methods.

If the current identity tables already expose a canonical user mapping across password, Google, Apple, and other auth methods, reuse it.

If not, add the minimum DB support needed so one linked account can be resolved to one canonical person for MAU counting.

That canonical person still counts separately for each role in the same app.

### 3.7 Schema Verification Workflow

After DB changes:

1. update the live schema bootstrap path
2. run the schema generation flow through `dbSchema.js`
3. compare the resulting snapshot against the live schema
4. keep `backend/schema-snapshot.json` read-only

Do not hand-edit the snapshot file.

## 4. Backend Changes

### 4.1 Usage Capture

Separate MAU capture from generic protected-request tracking.

The backend should emit MAU events only from successful auth-related actions such as:

- password login
- signup verification
- passwordless OTP login
- social login callback
- refresh/session continuation when it is the first auth activity for that user in the month

The auth middleware can still record endpoint usage counters, but it should not treat every protected request as an MAU event.

This is important because silent app traffic should not inflate billing.

### 4.2 MAU Idempotency Rules

Add idempotency handling so retries do not double-count.

The effective MAU logic should:

- count a linked person once per app-role-month
- count that person again if they later use another role in the same app-month
- count that person again if a link is removed and they authenticate again later in the same month

### 4.3 Canonical Identity Resolution

Build the MAU logic around a canonical account identity, not around a single login method.

That means:

- email/password and linked Google/Apple identities should collapse to the same person
- the same person should not be double-counted just because the login method changed
- the same person can still count more than once in the same app-month if they authenticate through different roles

### 4.4 Monthly Aggregation Job

Keep the monthly aggregation worker/cron as the main place where raw usage events become billing totals.

The worker should:

1. read unprocessed usage events
2. classify which events are MAU-eligible
3. group them by tenant, application, role, and billing month
4. compute distinct MAU totals
5. write the results into `RoleMonthlyUsage`
6. compute endpoint totals into `EndpointUsageCounters`
7. mark raw events as processed

### 4.5 Billing Calculation Service

Build the invoice calculator as a progressive slab system.

The calculator should:

- calculate usage per application
- apply the monthly base fee first
- apply MAU slab pricing on the application total
- sum all application totals into the tenant invoice
- store a pricing snapshot on the invoice and line items

The expected slab order is:

- first 10,000 MAUs at tier 1 rate
- next 40,000 MAUs at tier 2 rate
- next 50,000 MAUs at tier 3 rate
- next 100,000 MAUs at tier 4 rate
- remaining MAUs at tier 5 unlimited rate

### 4.6 Invoice Generation

Generate invoices on the 5th using the previous month snapshot.

The invoice flow should:

1. gather the previous calendar month usage
2. find active billing-eligible applications
3. calculate the base fee per active application
4. calculate MAU slab charges per application
5. create invoice line items
6. store the pricing snapshot
7. set the due date to the 15th

If the base fee is `0` and there is no MAU usage, skip invoice creation for that application.

### 4.7 Service Status And Access Control

Keep billing access checks separate from MAU counting.

The application can be stopped for payment reasons without changing how monthly usage is counted historically.

The billing plan should preserve the current idea that:

- active apps are billable
- stopped apps are blocked from use
- billing snapshots remain historical records

### 4.8 Cleanup Job

Delete all usage tables older than 10 years.

The cleanup job should run in `Asia/Kolkata` and fully delete old records rather than archiving them.

### 4.9 Backend Testing

Add or update tests for:

- linked identities counting as one MAU
- role switching counting as an additional MAU
- unlink and re-auth counting again in the same month
- background protected traffic not creating MAU counts
- invoice generation on the 5th
- due date on the 15th
- zero-usage plus zero-base-fee producing no invoice
- pricing snapshots protecting old invoices from env changes

## 5. Frontend Changes

### 5.1 Billing Page

Update the developer billing page to stop showing the current placeholder language about usage being part of a later phase.

The billing page should show:

- active applications
- applications needing billing setup
- payment method status per app
- monthly fee
- MAU totals per application
- tier breakdown per application
- invoice totals
- due dates
- invoice status
- pricing snapshot or summary

### 5.2 Usage Explanation

Add a clear explanation in the UI that:

- foreground auth actions count toward MAU
- background polling and keepalive requests do not
- the same linked account across email/password and social login counts once
- different roles in the same app count separately

### 5.3 Application And Billing Surfaces

Make sure the application management and billing surfaces reflect the active-app-only billing rule.

If an app is not active for setup, it should not look billable yet.

If an app is active, the billing surface should show whether it has enough payment setup and what its MAU billing state looks like.

### 5.4 Empty States

Keep the empty states useful:

- no applications yet
- no invoices yet
- no usage yet
- no active billing setup yet

## 6. Rollout Order

Recommended order:

1. confirm any missing DB columns or indexes
2. update backend usage event emission rules
3. add canonical identity-based MAU aggregation
4. implement the monthly billing calculator
5. wire invoice snapshot generation
6. update frontend billing explanations and breakdowns
7. regenerate the schema snapshot from `dbSchema.js`
8. verify the snapshot against the live bootstrap schema

## 7. Non-Goals For This Pass

Do not add:

- new trial-app billing behavior
- a rolling 30-day usage model
- pooled tenant-wide MAU billing
- automatic invoice repricing after env changes
- archived usage retention instead of deletion
- endpoint billing pricing, unless it is already part of the existing flow and only needs display support

## 8. Final Acceptance Checklist

This work is done when:

- MAU is counted per application
- role changes create additional MAUs in the same app-month
- linked social and password identities collapse to one MAU
- silent background traffic does not count
- invoices are generated on the 5th for the prior month
- due dates are set to the 15th
- base fee is charged before usage
- zero base fee plus zero usage creates no invoice
- invoices keep pricing snapshots
- usage tables are retained for 10 years and then fully deleted
- `backend/schema-snapshot.json` is regenerated, not edited manually
