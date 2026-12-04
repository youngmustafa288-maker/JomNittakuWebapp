# JomNittaku Architecture

How the app is built and where every piece of data lives. Update this file whenever routes, roles, data ownership, server functions or the report flow change.

## 1. The big picture

JomNittaku is a coach training-report app for sports centres. Each centre gets its own branded link; coaches sign in, add students, write lesson reports and print certificates.

```text
 Browser (Vite single-page app, plain JavaScript)
   │
   ├── Supabase Auth ............ sign-in (Google or email)
   ├── Supabase database ........ accounts and centres ONLY
   ├── Supabase Storage ......... centre logos only (legacy images are moved out)
   │
   └── Supabase Edge Functions
         ├── google-drive-oauth .. everything that touches a coach's Google Drive
         ├── drive-media ......... shows Drive images through signed links
         └── dev-console ......... internal tools for the dev account
                 │
                 ▼
        Each coach's own Google Drive
        (students, photos, reports, PDFs, certificate designs, backups)
```

**Data rule:** the database keeps only what is needed to sign in and run centres. Everything about students, reports and designs lives in the coach's own Google Drive.

Hosting: the frontend is on Vercel and deploys automatically from `main`. Edge Functions do **not** deploy with Vercel; they are deployed with the Supabase CLI (see section 10).

## 2. Code layout

| Path | What it is |
|---|---|
| `index.html`, `app-config.js`, `src/main.js` | Entry point. `main.js` sets the Supabase URL/publishable key and calls `initApp()`. |
| `src/legacy-app.js` | Almost the whole app: state, auth, routing, rendering, actions, Supabase/Drive calls, certificate editor, exports. |
| `src/coach-onboarding.js` | First-login setup guide for coaches (profile, Drive, design, QR, students). |
| `src/report-drive.js` | Report record format and the client for Drive report actions. |
| `src/report-local.js` | IndexedDB cache and outbox for report drafts (works offline, syncs later). |
| `src/certificate-*.js`, `src/report-template-picker.js` | Certificate templates, studio gallery, editor and the picker in the report wizard. |
| `src/first-report-tour.js` | Guided tour for a coach's first report. |
| `src/logo-cleanup.js`, `src/logo-fit.js`, `src/sport-scenes.js` | Logo processing, logo fitting and the login page sport artwork. |
| `src/styles.css`, `src/redesign.css` | Global styles. |
| `public/` | Static files: logos, certificate artwork, and the legal pages `terms.html`, `privacy.html`, `legal.css`. |
| `supabase/migrations/` | Database changes, in order. Never edit one that has already run; add a new one. |
| `supabase/functions/` | Edge Functions (`google-drive-oauth`, `drive-media`, `dev-console`, `_shared/`). |
| `tests/` | Node tests (`npm test`). No browser needed; Supabase and Google are mocked. |
| `preview.html`, `src/preview-main.js` | Certificate studio demo with sample data and no backend. |

### How the frontend works

- No framework and no router. `render()` rebuilds the `#app` element from the in-memory `state`.
- Buttons use `data-action="..."` (handled in one delegated click handler) and `data-nav="page"` for navigation.
- Pattern: **user action → handler → change `state` → `render()`**. Because `render()` replaces the page, anything half-typed must be read before re-rendering (see `keepQrBioDraft()` for an example).
- Always escape user text with `escapeHtml()` before putting it into HTML.

## 3. Routes

Vercel sends these paths to `index.html` (see `vercel.json`); the app reads `window.location.pathname`:

| Path | Screen |
|---|---|
| `/` | Login, or the dashboard of the signed-in account's centre |
| `/centre/:slug` | A centre's branded login page, then its dashboard |
| `/centre` | Public centre entry page |
| `/coach/:slug` | Public coach QR page (name, bio, photo, links) — no sign-in |
| `/auth/callback` | Google sign-in return |
| `/api/auth/google-drive/callback` | Google Drive connection return |
| `/terms`, `/privacy` | Static legal pages (`public/terms.html`, `public/privacy.html`) |

## 4. Accounts and roles

| Role | Who | Notes |
|---|---|---|
| `dev` | The owner (you) | Licensing console: create centres, activation codes, licences, logos. |
| `coach` | Centre coaches | Students, reports, certificate design, own Google Drive. |
| `admin`, `centre_admin` | Switched off | `ADMIN_ROLES_ENABLED = false` in `legacy-app.js`. Centre admins sign in as coaches. The Drive functions only accept the `coach` role. |

Sign-up flow for a coach:

1. Opens their centre link `/centre/:slug` and signs in with Google.
2. A brand-new Google account joins that centre as a coach (`join_centre_as_coach` database function). An account from another centre is refused.
3. Agrees to the Terms and Privacy Policy (once per version — see section 8).
4. Enters the centre activation code if the centre isn't activated yet.
5. Goes through the setup guide, then the dashboard.

Security is enforced by database Row Level Security and by the Edge Functions. Showing or hiding buttons in the browser is not security.

## 5. Where data lives

### In the Supabase database (accounts and centres only)

| Table | Holds |
|---|---|
| `centres` | Name, slug, sport, logo URL, status, activation date |
| `centre_memberships` | Which account belongs to which centre, and its role |
| `centre_licences`, `activation_keys` | Licence dates and activation codes |
| `coaches` | Name, email, centre, slug, **bio and QR links** (public on the QR page), and a **link** to the coach photo (the picture itself is in Drive) |
| `coach_drive_connections` | Coach's Google email, Drive folder ID/link, encrypted refresh token (server-only) |
| `coach_drive_oauth_states` | One-time, 10-minute codes used while connecting Drive |
| `legal_acceptances` | Which Terms/Privacy version each account agreed to, and when |
| `centre_links`, `dashboard_state` | Centre links and dashboard settings (never students or reports) |
| `audit_logs` | Basic activity (joined, Drive connected, data moved) |
| `students`, `reports`, `drive_connections`, `drive_sync_jobs` | **Old.** No longer used for new data. `students` is emptied automatically as coaches' data moves to Drive. `reports` may still hold data from an early version. |

Supabase Storage bucket `profile-images`: now only **centre logos**. Old student, coach and certificate images are copied to Drive and deleted.

### In each coach's Google Drive

When a coach connects Drive, the server creates a folder for them: `Dao Sports Method - <Centre> - <Coach>`. The app only has `drive.file` access, so it can see only files it created.

```text
<coach folder>/
  Students/        one JSON file per student (name, age, parent phone, lessons, status, photo file id)
  Images/          student photos, the coach photo, certificate images
  Settings/        certificate-design.json, my-profile.json (coach phone)
  Reports/
    Records/       report and draft JSON records
    Exports/       finished report PDFs
  Backups/         daily backup JSON files (newest 30 kept)
```

Student files also keep a copy of the record in the Drive file description, so loading all students is one list call.

### In the browser

- IndexedDB (`dao-report-hybrid-v1`): cached reports and unsynced draft edits, per account and centre.
- Nothing personal is kept in localStorage.

## 6. Edge Functions

### `google-drive-oauth` (sign-in required)

Every request checks the Supabase session, then the centre membership. All Drive data actions require the **coach** role and only touch that coach's own Drive.

| Action | Does |
|---|---|
| `connect`, `callback`, `disconnect`, `connection-status` | Connect/disconnect Google Drive. The refresh token is encrypted (AES-GCM) and never sent to the browser. |
| `report-list`, `report-save`, `report-pdf`, `report-template-capabilities` | Reports and PDFs in the coach's Drive. Report students are checked against the coach's Drive students (and old database rows while moving). |
| `data-load` | Returns students, certificate design, coach phone, last backup time, folder link, and whether old database data still needs moving. |
| `student-save` | Creates or updates one student file. |
| `image-upload` | Saves an image (student, coach, certificate) to `Images/` and returns a signed link. |
| `design-save` | Saves the certificate design; clears the old database copy. |
| `profile-save` | Saves the coach phone number; clears the old database copy. |
| `data-migrate` | Moves old database data into Drive, 10 students per call: students and photos, then coach phone and photo, then certificate design and images (and rewrites old image links inside saved reports). Deletes the database copies only after each copy succeeds. Safe to run again. |
| `backup-run` | Writes a backup (students, design, phone, all report records, image list) to `Backups/`. Skips if the last one is under 20 hours old unless `force` is set. Keeps the newest 30. |

Response header `x-dao-drive-api-version: coach-v5-drive-data` shows which version is deployed.

### `drive-media` (public, no sign-in)

Image tags can't send a sign-in header, so each image link carries a signature:
`/functions/v1/drive-media?c=<coachId>&f=<driveFileId>&s=<signature>`.
The signature is an HMAC made from `DRIVE_TOKEN_ENCRYPTION_KEY`; a link opens only the one file it was made for. The function fetches the file from the coach's Drive and returns it with CORS headers (so certificate exports work) and long caching. Must be deployed with `--no-verify-jwt`.

### `dev-console` (dev role only)

Create centres and accounts, issue activation codes and licences, rename centres, update logos.

### Secrets (set once in Supabase, already in place)

`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `DRIVE_TOKEN_ENCRYPTION_KEY`, plus Supabase's own `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. Never put these in browser code.

## 7. How the app uses Drive data

The browser keeps a `driveDataMode` for the signed-in coach:

| Mode | Meaning | Behaviour |
|---|---|---|
| `unknown` | First load not finished | Shows any old database students meanwhile. |
| `drive` | Drive works | Students, photos, design and phone come from Drive. |
| `needs-drive` | Coach hasn't connected Drive | Adding students or student photos is blocked with "Connect your Google Drive first". |
| `drive-error` | Drive couldn't be reached | Shows a "Try again" notice on the Students page. Saves still go to Drive. |
| `legacy` | Server not updated yet | Old behaviour (database). Lets the frontend ship before the functions. |

- Drive data loads **in the background** after sign-in, so the first screen never waits for Google.
- If old data is still in the database, the app runs `data-migrate` once per sign-in and shows "Moving your students to your Google Drive…".
- A backup runs at most once a day when the coach opens the app. Settings → **My data and backups** shows the last backup time, **Back up now** and **Open my Drive folder**.
- The coach's certificate design and phone come from Drive and are laid over the coach record (`normalizeCoach`). `saveCoachRecord` sends them to Drive and writes blanks to the database.
- Images are shrunk in the browser before upload (photos ≤1000 px JPEG, certificate images ≤2000 px).

## 8. Terms and Privacy

- Page: `public/terms.html` (one short Terms and Privacy page; `/privacy` redirects to it). The **login page** first shows it in a scroll box; **Accept and continue** stays grey until the end is reached, then turns red, and only then do the sign-in options appear. Acceptance is remembered on the device (`localStorage` key `jomnittaku-terms-accepted` = `LEGAL_VERSION`) and saved to `legal_acceptances` after sign-in. A coach who never saw the login page (already signed in, or new device) gets the same box after sign-in.
- Linked from the login page and from coach Settings.
- `LEGAL_VERSION` in `legacy-app.js` (currently `2026-12-04-short`). A coach without a `legal_acceptances` row for that version sees the "I agree" screen before anything else. Change the version after an important text change to ask everyone again.
- If the `legal_acceptances` table is missing, nobody is blocked.

## 9. Reports and certificates

1. Coach starts a report for a student. Draft edits save to IndexedDB first, then sync to `Reports/Records` in the background.
2. The last wizard step picks a certificate design; a snapshot is stored with the report.
3. Generating writes the final record to Drive. The PDF (html2canvas + jsPDF) is saved to `Reports/Exports` and downloaded.
4. The QR code on the certificate opens the coach's public page `/coach/:slug`, which shows name, bio, photo and links from the database.

Certificate Design (studio) lets coaches pick Classic, Performance or Heritage, move and resize every layer, edit headings, and upload images. The design is saved to `Settings/certificate-design.json` in Drive.

Help inside Certificate Design: the **▶ Tutorial videos** button (gallery and editor) opens four pointer guides — Add a text box, Change the words, Replace the logo, Upload your own design. They are tours in `src/first-report-tour.js` (`cert-*` ids) and also appear on the Tutorials page. Selecting a picture on the certificate shows a **Replace image** button in the toolbar. Picking a guide first plays a short silent video from `public/guides/<guide-id>-phone.mp4` (screens up to 860 px wide) or `-computer.mp4`, then **Show me step by step** starts the pointer guide.

## 10. Deploying a change

1. **Frontend:** merge to `main`; Vercel builds and deploys.
2. **Database:** run new files from `supabase/migrations/` in the Supabase SQL Editor (or `supabase db push`).
3. **Edge Functions** (from a computer with Node.js, in the project folder):

```bash
npx supabase login
npx supabase link --project-ref vjhjvcvmtfpkoyjxfmxu
npx supabase functions deploy google-drive-oauth
npx supabase functions deploy drive-media --no-verify-jwt
npx supabase functions deploy dev-console
```

Deploying the functions before or with the frontend is safe: the frontend falls back to the old behaviour until the new actions exist.

## 11. Tests and checks

- `npm test` runs all Node tests (Node 22.13+ or 24). Six tests in `report-local.test.mjs` and `drive-performance.cjs` currently fail on this setup without the `fake-indexeddb` package; they are known and unrelated.
- `tests/drive-backend.cjs`: Drive connection, OAuth state, encryption, report ownership.
- `tests/drive-data.cjs`: students, photos, design, phone, moving old data, backups — with an in-memory Drive.
- `npm run build` builds the app; `npm run dev` runs it locally.
- Not covered by tests: real Google sign-in and Drive, browser visuals, PDF output. Check these by hand after deploying.

## 12. Rules for future changes

- Keep the plain JavaScript/DOM approach; don't rewrite `legacy-app.js` or `styles.css` wholesale.
- New personal data goes in the coach's Drive, not the database. Update the Privacy Policy when what you store changes.
- Database changes are new migration files; check Row Level Security and centre isolation.
- Service-role keys and Google secrets stay in Edge Functions.
- Escape user text before rendering.
- Update this file when anything in it changes.
