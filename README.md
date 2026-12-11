# Nanny Tracker — Care Ledger

Private browser-based tracking of nanny shifts, family-specific age/child-count rate profiles, receipts, reimbursable expenses, and weekly/monthly pay. Runs as a Node/Express web service on Render with MongoDB Atlas.

## Configure

Set the following **on the Render web service** under Environment (not only in GitHub repository secrets):

- `MONGODB_URI`: complete Atlas URI containing a URL-encoded MongoDB username/password, with database `nanny_wage_tracker`.
- `MONGODB_DB`: `nanny_wage_tracker`.
- `ADMIN_EMAIL`: your sign-in email.
- `ADMIN_PASSWORD_HASH`: bcrypt hash (produce using `npm run hash-password`).
- `SESSION_SECRET`: secure random string of 32+ characters.
- `NODE_ENV`: `production`.
- `TZ`: `Australia/Melbourne`.

GitHub Actions secrets are **not** automatically forwarded to Render. Never commit plaintext secrets. Atlas must allow inbound access from the Render service egress IPs via Atlas Network Access.

Run `npm install`, `npm test` and `npm start` for local development. Select service type Web Service, Node runtime, region Singapore, build `npm install --omit=dev` and start `npm start`.

The health endpoint `/healthz` verifies the database. App intentionally refuses to start when mandatory authentication or database configuration is missing. Receipt files are stored in MongoDB GridFS. App supports one administrator; future multi-user access requires a separate identity/authorization design.


## Child-specific profiles and segmented shifts (2026 update)

- Add a family, then use **Edit family** under **Families & Rates** to add or correct children.
- Select individual children when creating a profile. One child uses its first four normalised letters; a subset combines four-letter names alphabetically; selecting all children in a multi-child family uses five letters of the family name. IDs end in `DDMMYY`, with `-02` etc. on collision.
- Saved profiles snapshot the selected children's IDs and names. Adding a new child will not change an existing all-children profile or its Rate ID.
- Each profile applies to one service type and is either hourly or flat per time segment; multiple profiles may exist per family.
- A segmented shift can contain up to 24 nonoverlapping, chronological parts (including overnight). Each part references a specific profile and its saved child selection, rate, unit, times and earnings. Historical stored earnings are never recalculated using newer rate profiles.
- Existing shift documents and earlier rate profiles remain readable and usable through the same shift form: leave children unselected, select an older profile, and choose its service.
- Receipts may be uploaded as PDF/JPG/PNG or captured by supported mobile cameras, to an 8 MB maximum. The image/PDF can be previewed, replaced or removed before saving.
- Every **new** expense requires a type; previously saved uncategorised expenses are retained and displayed as **Uncategorised**. Editing an old expense requires choosing a type.
- The optional expense-category report never changes payment or reimbursement totals.
- Mobile Recent Shifts uses stacked cards and expandable segment details.
- Primary colour `#660066`; accent `#9900cc`; visible focus and error states.

### Notes for deployment
No database migration or new secret is required. The server creates a unique child-name index on startup. Keep the existing MongoDB and authentication variables on Render. Physical camera capture varies with device and browser: the device upload choice always remains available. The automated tests cover rate code generation, billing and category logic; verify camera UI on the target handset before production use.

## Family editing and handset verification

Family edits use MongoDB transactions and require a replica set (MongoDB Atlas already provides this). No data migration is needed. Only family and child metadata changes; saved rate codes, rates, shift snapshots, expenses, payments and historical earnings are never rewritten. New shifts use corrected current names in their own snapshots.

Use **Edit family** from the family list or its expanded details. Save applies all changes together; Cancel discards them. Linked children can be archived and restored. Removing an unlinked child hides it while retaining its identity as a tombstone, so concurrent requests cannot leave dangling references. Names of removed/archived children remain reserved; restore and correct the existing child instead of adding a duplicate. Profiles containing archived children are unavailable for new shifts and remain visible in history. Older profiles with no child references cannot automatically be attributed to a particular child.

Run `npm ci && npm test`. For browser and database integration checks, run `npx playwright install chromium` and `npm run test:browser`. The latter creates a disposable MongoDB 7.0 replica set and local server on port 4317, runs Chromium at 375×812, 812×375, 375×390 and 1440×900, and writes screenshots to `audit/screenshots`. It never connects to production. Browser and Mongo binaries are downloaded on first use. See [the audit report](audit/AUDIT.md) for results and remaining physical-device checks.

## Family portal and booking calendar

The home page opens the family sign-in. Carers use the **Carer access** tab. Signed-in carers use **Manage client access and booking calendar** on Overview. Existing families redeem a private, single-use invitation from the carer (valid for 24 hours). New families create an account with a child profile, callback number and emergency contact. Each account sees only its linked family's weekly expenses, child notes, bookings and current agreement.

Set regular working hours, a session length, two AUD deposit amounts and a notice threshold once in Booking management. Notice strictly below the threshold uses the short-notice amount. Requests reserve the entire session and snapshot the deposit. A new family's first request requires a successful callback before payment instructions appear. Share bank details privately and reconcile transfers using the booking reference. Mark the deposit received to confirm the booking. Declining a pending request reopens the session.

### Connect the carer’s Google Calendar

In Google Cloud, enable the Calendar API and create an OAuth client of type **Web application**. Configure the OAuth consent screen for the intended Google account. Register the app’s exact callback URL, for example `https://nanny-wage-tracker.onrender.com/portal-api/manage/google/callback`. For a testing OAuth app, add the carer's Google account as a test user. External apps in Google’s Testing mode receive refresh tokens with a seven-day lifetime for Calendar access.

Set these values on the server:

- `GOOGLE_CALENDAR_CLIENT_ID` and `GOOGLE_CALENDAR_CLIENT_SECRET` from the OAuth client.
- `GOOGLE_CALENDAR_REDIRECT_URI` with the registered callback URL.
- `GOOGLE_CALENDAR_TOKEN_KEY` with a persistent, random 32-byte encryption key written as 64 hexadecimal characters. Generate it with `openssl rand -hex 32` and keep it in Render’s environment.

Open **Booking management → Settings → Google Calendar**, choose **Connect Google Calendar**, and grant consent. The primary calendar is selected initially. Use **Choose calendars** to add or change calendars and **Test connection** to verify that Google returns busy times. The app reads calendar names for the carer’s settings and uses only busy intervals for family availability. A Google outage prevents requests when the app cannot verify the chosen time. Disconnect removes the stored token from Care Ledger and returns to manual availability. To revoke the app’s Google grant as well, remove it from the Google account’s connected apps.

An existing server-configured `GOOGLE_CALENDAR_REFRESH_TOKEN` and optional `GOOGLE_CALENDAR_ID` continue to work until the carer connects or disconnects through the portal. Published sessions remain in Care Ledger.

The calendar automatically offers dates within regular hours over a rolling six-week window. Carers can block a whole day or part of a day from **Block a date or time**. New requests immediately reserve the booked period and one hour on either side. Families see available times without the details of other bookings. Changing the regular hours preserves existing bookings.

Once the carer confirms a transfer, Care Ledger queues an event on a dedicated **Care Ledger Bookings** calendar in the connected Google account. Existing connections with busy-time access only must reconnect and allow booking event access. The app creates one private event with a generic title and the session times. Keep the dedicated calendar private in Google. Families see their own bookings and may add them to their own calendars using the existing link.

The carer can see sync progress in the booking calendar and under **Booking requests and deposits**. Temporary failures retry while the service is running. Resolve any Google conflict or reconnect the original account before using **Retry Google Calendar sync**. Care Ledger retains the confirmed booking and payment throughout. Bookings confirmed before the connection was active are excluded from automatic sync. Google Calendar edits never change Care Ledger booking records.

Run `node scripts/verify-portal.mjs` for the isolated portal integration suite (Chromium, MongoDB replica set, port 4318).
