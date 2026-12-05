# MIRROR 2K27 registration

Node.js and SQLite registration portal for the MIRROR 2K27 intercollegiate IT fete.

## Run locally

1. Install Node.js 22.13 or newer.
2. From PowerShell in this folder, run `npm.cmd start` (or `npm start` in Command Prompt).
3. Open `http://localhost:3000` for registration.
4. Click **Admin Login** on the registration page, or open `http://localhost:3000/admin`, to create the first admin account and view the dashboard. Use **Registration** in the admin header to return to the form.

Create the first admin account from the server computer over `localhost`. The username starts as `1234`; enter a four-digit PIN such as `1234` during setup. The PIN is not hardcoded and is stored as a salted scrypt hash. Registration data is stored in `data/mirror-registration.sqlite`.

In local mode, the server listens on all network interfaces by default so other devices on the same trusted local network can register. Admin pages and APIs are restricted to `localhost` on the server computer. Do not expose this local HTTP server directly to the public internet.

Set `PORT` to change the port, or set `HOST=127.0.0.1` to restrict the server to this computer.

## Free deployment to Render and Neon

The root `render.yaml` defines a free Node.js web service in Singapore. Hosted registrations use Neon PostgreSQL because Render Free filesystems are temporary and can lose local SQLite data after a restart, sleep, or deploy. Local development continues to use SQLite when `DATABASE_URL` is not set.

See Render's [free service limits](https://render.com/docs/free) and Neon's [free plan limits](https://neon.com/pricing) before using this for a real event. Render Free services can sleep when idle and are not intended for production; Neon Free has storage and compute quotas and scales to zero when idle.

1. Create a free Neon project and database. From its **Connect** dialog, copy the pooled PostgreSQL connection string with `sslmode=require`.
2. In Render, choose **New → Blueprint**, connect this repository, and provide the Neon connection string as `DATABASE_URL`. Keep it private; do not put it in source control or chat.
3. Set `ADMIN_PASSWORD` in Render to a unique password of at least 12 characters. Do not use the local 4-digit PIN and do not send the password in chat. The username is `1234` by default.
4. After the service is live, open its `onrender.com` URL for registration and append `/admin` for the dashboard. All laptops need internet access, not the same Wi-Fi. The hosted admin login uses a Secure, HttpOnly cookie and limits repeated login attempts.

The Render service's local filesystem is disposable; the hosted database is Neon. Student names, mobile numbers, food choices and payment details submitted after deployment are processed by the hosting provider. Existing local SQLite records are not automatically copied to Neon; export or retain them locally before deployment if needed. Keep regular PDF/Excel exports as an additional backup.

## Animation and accessibility

Registration and admin pages use staggered entrance animations, subtle hover feedback and a slow ambient background effect. The animations respect the device's `prefers-reduced-motion` setting.

## Registration rules

- Any or all of the six events can be selected, with up to 10 teams per event.
- Per-team limits: Quiz 2, Paper Presentation 2, Web Designing 2, Solo Dance 1, Group Dance 7, Short Film 2.
- A student is identified within their college by normalized name, class and 10-digit phone number. Reusing the same student across events counts them once; conflicting food choices are rejected.
- The fee is ₹150 per newly recorded unique student, once even when they enter multiple events in the same or a later registration. GPay requires the final four digits of the UPI transaction ID; no screenshot is collected.
- The registration form shows a live estimated amount based on unique students in the selected teams; previously registered students are not charged again, and the server confirms the final fee after saving. The page also shows live overall participant, Veg and Non-veg totals. After saving, choose all events or one event and download a college/student/event/mobile/payment report as a PDF or Excel workbook.
- Each unique student receives a stable sequential ID (`spot-1`, `spot-2`, …), shown after registration, in the admin dashboard, and in PDF/Excel exports. A student participating in multiple events keeps the same Spot ID.
- The admin dashboard provides direct PDF and Excel workbook downloads for all colleges, with an all-events or single-event filter. PDF exports save as `.pdf` files without opening the print dialog.
- Admins can delete an individual student from the dashboard after confirmation; this removes all of that student's event entries and adjusts the registration fee totals.
- In local mode, the four-digit admin PIN is stored as a salted scrypt hash; dashboard access is localhost-only. In hosted mode, set a 12+ character admin password in the hosting environment; its scrypt hash is kept in memory, dashboard routes are remotely available behind login, and repeated login attempts are throttled. Admin sessions are in-memory, so sign in again after a server restart.

## Verify

Run `npm.cmd test` in PowerShell (`npm test` in Command Prompt) for the registration and admin API tests.
