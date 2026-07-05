# SFMRA Enrollment App (Secure Scaffold)

This app provides:

- Landing dashboard with master table of enrolled profiles
- Onboarding flow with validation pipeline steps
- Profile detail page for update + enrollment automation trigger
- Inbox view for email/SMS messages tied to profile
- SQLite persistence

## Security

Do **not** hardcode credentials in source code.
Use `.env` from `.env.example`.

## Run

```bash
cd /Users/kungpowlau/Blackbox/AGENTS/sfmra-enrollment-app
npm install
cp .env.example .env
npm start
```

Open: `http://localhost:3000`

## Run Tasks (macOS)

Use these npm scripts to kill stale process(es) on port 3000, start server, and open UI:

```bash
cd /Users/kungpowlau/Blackbox/AGENTS/sfmra-enrollment-app
npm run kill:3000
npm run dev:clean
```

In another terminal tab/window:

```bash
cd /Users/kungpowlau/Blackbox/AGENTS/sfmra-enrollment-app
npm run open:ui
```

Single command convenience flow:

```bash
cd /Users/kungpowlau/Blackbox/AGENTS/sfmra-enrollment-app
npm run run:all
```

Available scripts:
- `npm run kill:3000` → kills any process bound to TCP port 3000
- `npm run dev:clean` → kill stale process then start server
- `npm run open:ui` → open browser at `http://localhost:3000`
- `npm run run:all` → kill stale process, start server in background, open UI
- `npm run automation:sfmra` → run assisted Playwright flow using `SFMRA_PROFILE_JSON`

### VS Code Run Tasks

From VS Code: `Terminal` → `Run Task...`

Available tasks (in `sfmra-enrollment-app/.vscode/tasks.json`):
- `SFMRA: Run Server + Open UI` → starts server, then opens UI
- `SFMRA: Clean Run (Kill 3000 + Start + Open Clean UI)` → kills stale process on port 3000, starts server, opens UI in a clean Chrome incognito window (falls back to default browser if Chrome is unavailable)

## Notes on Integrations

Current implementation includes **stubs** for:
- Apify public record validation
- SimpleLogin alias creation
- VoIP.ms DID assignment
- Email/SMS send-reply abstraction

You can replace these stubs in `server.js` with real API calls using environment variables.

## SFMRA Enrollment Automation (Assisted Mode)

Endpoint:
- `POST /api/profiles/:id/enroll-automation`

Behavior:
- Loads selected profile data.
- Launches Playwright in **assisted mode**.
- Opens SF MRA Find Funds page and prefills search fields.
- Waits for operator action for CAPTCHA and Search.
- Attempts to open Enroll flow and prefill common enrollment fields.
- Waits again for operator action for CAPTCHA and final Submit.

Automation files:
- `automation/sfmraEnrollment.js`
- `automation/runSfmraEnrollment.js`

Install browser runtime once:
```bash
cd /Users/kungpowlau/Blackbox/AGENTS/sfmra-enrollment-app
npx playwright install chromium
```

Manual CLI run example:
```bash
cd /Users/kungpowlau/Blackbox/AGENTS/sfmra-enrollment-app
SFMRA_PROFILE_JSON='{"first_name":"Laura","last_name":"Ray","dob":"1972-01-17","ssn":"123-45-5778","address":"99 Eastwood Dr","city":"San Francisco","state":"CA","zip":"94112","email_alias":"laura@example.test","did_number":"+14159941682"}' npm run automation:sfmra
```

Important limitations:
- No CAPTCHA bypass/solving is implemented.
- Operator must complete CAPTCHA and final submit steps manually.
- Selectors on third-party pages can change; update fallback selectors in automation module as needed.
