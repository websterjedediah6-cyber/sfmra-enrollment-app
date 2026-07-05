# TODO

- [x] Update `createSimpleLoginAlias` in `server.js` to:
  - [x] Enforce Eli-style format: `first.last` (normalized)
  - [x] Randomly select a domain from `SIMPLELOGIN_CUSTOM_DOMAINS`
  - [x] Keep safe fallback domain behavior when env var is missing

- [x] Add Know.shit.vc continuous monitor (default 30s) in `server.js`
  - [x] Perform initial login once using env credentials:
    - [x] `process.env["KNOW.SHIT.USER_ID"]`
    - [x] `process.env["KNOW.SHIT.PASSWORD"]`
  - [x] Poll `https://know.shit.vc/mra/success.php` every 30s
  - [x] Parse entries into profile payloads
  - [x] Dedupe processed entries
  - [x] Auto-onboard new entries with status awaiting validation prompts

- [x] Add DB support in `server.js` for source-entry dedupe tracking

- [x] Add operator controls and mandatory pause alerts in `automation/sfmraEnrollment.js`
  - [x] Custom key combo: pause
  - [x] Custom key combo: resume/continue
  - [x] Custom key combo: restart current automation step
  - [x] On-screen alert overlay for mandatory CAPTCHA/manual intervention pauses

- [ ] Update `automation/runSfmraEnrollment.js` for any control wiring needed

- [ ] Add manual popup-auth fallback for Know.shit monitor in `server.js`
  - [ ] If env creds missing, launch headed browser and prompt operator to complete auth popup
  - [ ] Wait for authenticated page load with timeout guard
  - [ ] Continue scrape after manual auth and close browser safely

- [ ] Run focused testing for manual popup-auth monitor behavior

- [x] Fix assisted automation control flow in `automation/sfmraEnrollment.js`
  - [x] Replace blocking `page.pause()` + `prompt()` control loop with event-driven key handlers
  - [x] Support `Alt+R` resume, `Alt+S` restart current step, `Alt+P` keep paused
  - [x] Add non-hotkey fallback command input in overlay (`resume|restart|pause`)
  - [x] Ensure automation continues immediately after CAPTCHA completion when resumed
- [ ] Run focused sanity test for captcha-resume keypress flow

- [ ] Fix SSN handling for success.php imports in `server.js`
  - [ ] Remove hardcoded fallback full SSN (`111223333`)
  - [ ] Store imported SSN as full-9 only when present, else last4/empty
  - [ ] Keep strict 9-digit requirement for manual onboarding/update
  - [ ] Allow success.php ingest with last4-only SSN path
- [ ] Add admin endpoint to repair legacy placeholder SSNs from imports
- [ ] Add overlay action buttons (Resume/Restart/Pause) in assisted automation UI
- [ ] Run API + focused automation validation for SSN and resume flow

- [x] Replace continuous monitor flow with manual one-shot import
  - [x] Add backend endpoint `POST /api/import/know-success`
  - [x] Disable automatic `startKnowMonitor()` on boot
  - [x] Add dashboard button to trigger manual import
  - [x] Show import result summary and refresh profiles list

- [x] Add CSV upload option to dashboard
  - [x] Add CSV upload controls to `public/index.html`
  - [x] Add CSV upload client logic to `public/main.js`
  - [x] Add CSV import API endpoint to `server.js`
  - [ ] Validate CSV upload flow and mark complete
