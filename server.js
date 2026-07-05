require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const morgan = require("morgan");
const path = require("path");
const sqlite3 = require("sqlite3").verbose();
const { spawn } = require("child_process");
const https = require("https");
const { chromium, request } = require("playwright");

const app = express();
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || "127.0.0.1";

app.use(helmet());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(morgan("dev"));
app.use(express.static(path.join(__dirname, "public")));

const db = new sqlite3.Database(path.join(__dirname, "data.db"));

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(row);
    });
  });
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows);
    });
  });
}

async function initDb() {
  await run(`
    CREATE TABLE IF NOT EXISTS profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      dob TEXT NOT NULL,
      ssn TEXT DEFAULT '',
      employer TEXT DEFAULT '',
      address TEXT NOT NULL,
      city TEXT NOT NULL,
      state TEXT NOT NULL,
      zip TEXT NOT NULL,
      email_alias TEXT,
      did_number TEXT,
      validation_status TEXT NOT NULL DEFAULT 'PENDING',
      enrollment_status TEXT NOT NULL DEFAULT 'NOT_STARTED',
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL,
      channel TEXT NOT NULL,
      direction TEXT NOT NULL,
      sender TEXT NOT NULL,
      recipient TEXT NOT NULL,
      subject TEXT DEFAULT '',
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(profile_id) REFERENCES profiles(id)
    )
  `);

  await run(`ALTER TABLE profiles ADD COLUMN ssn TEXT DEFAULT ''`).catch(() => {});
  await run(`ALTER TABLE profiles ADD COLUMN employer TEXT DEFAULT ''`).catch(() => {});
  await run(`ALTER TABLE messages ADD COLUMN subject TEXT DEFAULT ''`).catch(() => {});

  await run(`
    CREATE TABLE IF NOT EXISTS external_ingest_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      external_key TEXT NOT NULL UNIQUE,
      raw_payload TEXT DEFAULT '',
      profile_id INTEGER,
      status TEXT NOT NULL DEFAULT 'INGESTED',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);
}

const sanitize = (v) => String(v || "").trim();

function normalizeDobYYYYMMDD(dob) {
  const v = sanitize(dob);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return "";
  return v.replaceAll("-", "");
}

function isValidSsn(ssn) {
  const digits = sanitize(ssn).replace(/\D/g, "");
  return digits.length === 9;
}

function validateInput(payload) {
  const required = ["first_name", "last_name", "dob", "ssn"];
  for (const key of required) {
    if (!sanitize(payload[key])) return `${key} is required`;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sanitize(payload.dob))) return "dob must be YYYY-MM-DD";
  if (!isValidSsn(payload.ssn)) return "ssn must contain 9 digits";
  return null;
}

function callUsfullSearchExtended({ firstname, lastname, dobYYYYMMDD }) {
  const body = JSON.stringify({
    firstname,
    lastname,
    dob: dobYYYYMMDD
  });

  const baseUrl = sanitize(process.env.USFULL_BASE_URL || "https://usfull.pro");
  const searchPath = sanitize(process.env.USFULL_SEARCH_PATH || "/api/search_extended/");
  const apiKey = sanitize(process.env.USFULL_API_KEY || "p3mssOFTn86q4yBUTG1IAgnyDOBF8d9dUpgHn1tnDtwS4gl0DIm9Cv4vHnZStcly");

  const targetUrl = `${baseUrl.replace(/\/+$/, "")}/${searchPath.replace(/^\/+/, "")}`;
  const timeoutMs = Number(process.env.USFULL_TIMEOUT_MS || 20000);

  return new Promise((resolve) => {
    const req = https.request(
      targetUrl,
      {
        method: "POST",
        timeout: timeoutMs,
        headers: {
          "X-API-KEY": apiKey,
          "Content-Type": "application/json",
          "User-Agent": "SFMRA-Enroll/1.0",
          "Content-Length": Buffer.byteLength(body)
        }
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          let parsed = null;
          try {
            parsed = data ? JSON.parse(data) : null;
          } catch {
            parsed = { raw: data };
          }
          resolve({
            ok: (res.statusCode || 500) >= 200 && (res.statusCode || 500) < 300,
            status: res.statusCode || 500,
            data: parsed
          });
        });
      }
    );

    req.on("timeout", () => {
      req.destroy(new Error(`USFULL timeout after ${timeoutMs}ms`));
    });

    req.on("error", (err) => {
      resolve({
        ok: false,
        status: 502,
        data: {
          error: "USFULL_REQUEST_FAILED",
          message: String(err?.message || err),
          target: targetUrl
        }
      });
    });

    req.write(body);
    req.end();
  });
}

function pickAddressCandidate(payload) {
  const root = payload && typeof payload === "object" ? payload : {};
  const candidates = [];

  const maybePush = (obj) => {
    if (obj && typeof obj === "object") candidates.push(obj);
  };

  maybePush(root);
  if (Array.isArray(root.results)) root.results.forEach(maybePush);
  if (Array.isArray(root.data)) root.data.forEach(maybePush);
  if (root.result && typeof root.result === "object") maybePush(root.result);
  if (root.response && typeof root.response === "object") maybePush(root.response);

  for (const c of candidates) {
    const address =
      sanitize(c.address) ||
      sanitize(c.street) ||
      sanitize(c.address1) ||
      sanitize(c.full_address);

    const city = sanitize(c.city);
    const state = sanitize(c.state);
    const zip = sanitize(c.zip) || sanitize(c.postal_code);

    if (address || city || state || zip) {
      return { address, city, state, zip };
    }

    if (Array.isArray(c.addresses)) {
      for (const a of c.addresses) {
        const address2 =
          sanitize(a?.address) ||
          sanitize(a?.street) ||
          sanitize(a?.address1) ||
          sanitize(a?.full_address);
        const city2 = sanitize(a?.city);
        const state2 = sanitize(a?.state);
        const zip2 = sanitize(a?.zip) || sanitize(a?.postal_code);
        if (address2 || city2 || state2 || zip2) {
          return { address: address2, city: city2, state: state2, zip: zip2 };
        }
      }
    }
  }

  return null;
}

function pickVerifiedSsnCandidate(payload) {
  const root = payload && typeof payload === "object" ? payload : {};
  const candidates = [];

  const maybePush = (obj) => {
    if (obj && typeof obj === "object") candidates.push(obj);
  };

  maybePush(root);
  if (Array.isArray(root.results)) root.results.forEach(maybePush);
  if (Array.isArray(root.data)) root.data.forEach(maybePush);
  if (root.result && typeof root.result === "object") maybePush(root.result);
  if (root.response && typeof root.response === "object") maybePush(root.response);

  for (const c of candidates) {
    const raw =
      sanitize(c.ssn) ||
      sanitize(c.ssn_full) ||
      sanitize(c.social_security_number) ||
      sanitize(c.social);

    const digits = raw.replace(/\D/g, "");
    if (digits.length >= 9) return digits.slice(0, 9);
  }

  return "";
}

// Integration stubs
async function runApifyPublicRecordValidation(profile) {
  return { passed: true, source: "apify-stub", confidence: 0.95, profile };
}
function getUsableEmailDomains() {
  const fallbackPool = [
    "chmmovers.com",
    "benstoneassociates.cloud",
    "rnlservicessf.shop",
    "crackback.org",
    "tcldesigngroup.cloud",
    "chmmovers.org",
    "norrisinteriors.org"
  ];

  const domains = (process.env.SIMPLELOGIN_CUSTOM_DOMAINS || "")
    .split(/[\s,]+/)
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean)
    .map((d) => d.replace(/^@+/, "").replace(/^https?:\/\//, "").split("/")[0]);

  return [...new Set((domains.length ? domains : fallbackPool).filter(Boolean))];
}

function buildAliasLocalPart(profile) {
  const first = sanitize(profile.first_name).toLowerCase().replace(/[^a-z]/g, "");
  const last = sanitize(profile.last_name).toLowerCase().replace(/[^a-z]/g, "");
  return [first, last].filter(Boolean).join(".") || "user.alias";
}

async function createSimpleLoginAlias(profile) {
  const local = buildAliasLocalPart(profile);
  const domains = getUsableEmailDomains();
  const domain = domains[Math.floor(Math.random() * domains.length)];
  return `${local}@${domain}`;
}
async function assignDidFromPool() {
  return `+1415${Math.floor(1000000 + Math.random() * 8999999)}`;
}

async function createProfileFromPayload(payload, overrides = {}) {
  const normalized = {
    first_name: sanitize(payload.first_name),
    last_name: sanitize(payload.last_name),
    dob: sanitize(payload.dob),
    address: sanitize(payload.address),
    city: sanitize(payload.city),
    state: sanitize(payload.state),
    zip: sanitize(payload.zip),
    ssn: sanitize(payload.ssn),
    employer: sanitize(payload.employer),
    notes: sanitize(payload.notes)
  };

  const allowLast4Ssn = !!overrides.allow_last4_ssn;
  const error = allowLast4Ssn
    ? (() => {
        const required = ["first_name", "last_name", "dob"];
        for (const key of required) {
          if (!sanitize(normalized[key])) return `${key} is required`;
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(sanitize(normalized.dob))) return "dob must be YYYY-MM-DD";
        const digits = sanitize(normalized.ssn).replace(/\D/g, "");
        if (digits && digits.length !== 4 && digits.length !== 9) {
          return "ssn must be empty, 4 digits, or 9 digits for imported profiles";
        }
        normalized.ssn = digits.length === 9 ? digits : digits.length === 4 ? digits : "";
        return null;
      })()
    : validateInput(normalized);

  if (error) throw new Error(error);

  const email_alias = await createSimpleLoginAlias(normalized);
  const did_number = await assignDidFromPool();

  const validationStatus = sanitize(overrides.validation_status) || "PENDING_SSN_VERIFICATION";
  const enrollmentStatus = sanitize(overrides.enrollment_status) || "AWAITING_VALIDATION_PROMPTS";

  const insert = await run(
    `INSERT INTO profiles
    (first_name, last_name, dob, ssn, employer, address, city, state, zip, email_alias, did_number, validation_status, enrollment_status, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      normalized.first_name,
      normalized.last_name,
      normalized.dob,
      normalized.ssn,
      normalized.employer,
      normalized.address,
      normalized.city,
      normalized.state,
      normalized.zip,
      email_alias,
      did_number,
      validationStatus,
      enrollmentStatus,
      normalized.notes
    ]
  );

  return get("SELECT * FROM profiles WHERE id = ?", [insert.lastID]);
}

function toIsoDate(raw) {
  const v = sanitize(raw);
  if (!v) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const m1 = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
  if (m1) {
    const mm = String(m1[1]).padStart(2, "0");
    const dd = String(m1[2]).padStart(2, "0");
    return `${m1[3]}-${mm}-${dd}`;
  }
  return "";
}

function normalizeSuccessEntry(entry) {
  const stripRowPrefix = (v) => sanitize(v).replace(/^\s*\d+\s+/, "").trim();

  const rawFirst = stripRowPrefix(entry.first_name || entry.firstname || entry.first || "");
  const rawLast = stripRowPrefix(entry.last_name || entry.lastname || entry.last || "");
  const rawFull = stripRowPrefix(entry.name || entry.full_name || "");
  const fullParts = rawFull.split(/\s+/).filter(Boolean);

  const first_name = rawFirst || fullParts[0] || "";
  const last_name = rawLast || fullParts.slice(1).join(" ") || "";

  const dob = toIsoDate(entry.dob || entry.birthdate || entry.date_of_birth);
  const ssnRaw = sanitize(entry.ssn || entry.ssn_last4 || "");
  const ssnDigits = ssnRaw.replace(/\D/g, "");

  let ssn = "";
  if (ssnDigits.length >= 9) {
    ssn = ssnDigits.slice(0, 9);
  } else if (ssnDigits.length === 4) {
    ssn = ssnDigits;
  }

  return {
    first_name,
    last_name,
    dob,
    ssn,
    address: sanitize(entry.address || entry.street || "Pending Address"),
    city: sanitize(entry.city || "San Francisco"),
    state: sanitize(entry.state || "CA"),
    zip: sanitize(entry.zip || entry.postal_code || "94102"),
    employer: sanitize(entry.employer || ""),
    notes: "Auto-ingested from know.shit.vc success.php"
  };
}

function decodeHtmlEntities(input) {
  return String(input || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/</gi, "<")
    .replace(/>/gi, ">")
    .replace(/&#39;/g, "'")
    .replace(/"/gi, '"');
}

function stripTags(input) {
  return decodeHtmlEntities(String(input || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

function parseSuccessEntriesFromHtml(html) {
  const text = String(html || "");
  const out = [];

  const scriptJsonMatch = text.match(/<script[^>]*id=["']success-data["'][^>]*>([\s\S]*?)<\/script>/i);
  if (scriptJsonMatch) {
    try {
      const data = JSON.parse(scriptJsonMatch[1]);
      if (Array.isArray(data)) out.push(...data);
      else if (Array.isArray(data.entries)) out.push(...data.entries);
    } catch (_) {}
  }

  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch;
  while ((rowMatch = rowRegex.exec(text))) {
    const rowHtml = rowMatch[1];
    const cells = Array.from(rowHtml.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)).map((m) => stripTags(m[1]));
    if (cells.length < 2) continue;

    const joined = cells.join(" ").toLowerCase();
    if (joined.includes("first name") || joined.includes("last name") || joined.includes("birth")) continue;

    const rankAndFirst = sanitize(cells[0] || "");
    const secondCol = sanitize(cells[1] || "");
    const rankMatch = rankAndFirst.match(/^(\d+)\s+(.+)$/);

    let maybeFirst = "";
    let maybeLast = "";
    if (rankMatch) {
      maybeFirst = sanitize(rankMatch[2]);
      maybeLast = secondCol;
    } else {
      maybeFirst = rankAndFirst;
      maybeLast = secondCol;
      if (!maybeLast && maybeFirst.includes(" ")) {
        const parts = maybeFirst.split(/\s+/).filter(Boolean);
        maybeFirst = parts.shift() || "";
        maybeLast = parts.join(" ");
      }
    }

    const maybeDob =
      toIsoDate(cells[2] || "") ||
      toIsoDate(cells.find((c) => /\d{1,2}\/\d{1,2}\/\d{4}/.test(c)) || "") ||
      toIsoDate(cells.find((c) => /\d{4}-\d{2}-\d{2}/.test(c)) || "");

    const maybeAddress = sanitize(cells[3] || "");
    const maybeCity = sanitize(cells[4] || "");
    const maybeState = sanitize(cells[5] || "");
    const maybeZip = sanitize(cells[6] || "");
    const maybeSsn = sanitize(cells[7] || "");
    const maybeEmployer = sanitize(cells[8] || "");
    const externalKey = sanitize(cells[9] || `${maybeFirst}|${maybeLast}|${maybeDob}|${maybeAddress}`);

    if (!maybeFirst || !maybeLast) continue;

    out.push({
      id: externalKey,
      first_name: maybeFirst,
      last_name: maybeLast,
      dob: maybeDob,
      address: maybeAddress,
      city: maybeCity,
      state: maybeState,
      zip: maybeZip,
      ssn: maybeSsn,
      employer: maybeEmployer
    });
  }

  return out;
}

async function loginAndFetchKnowSuccessPage() {
  const userId = sanitize(
    process.env["KNOW.SHIT.USER_ID"] ||
    process.env["KNOW.SHIT_USERID"] ||
    process.env["KNOW_SHIT_USERID"] ||
    process.env["KNOW.SHIT.USERID"]
  );

  const password = sanitize(
    process.env["KNOW.SHIT.PASSWORD"] ||
    process.env["KNOW.SHIT_PASSWORD"] ||
    process.env["KNOW_SHIT_PASSWORD"] ||
    process.env["KNOW.SHIT.PASS"]
  );

  const hasCreds = userId.length > 0 && password.length > 0;
  const manualAuthTimeoutMs = Number(process.env.KNOW_SHIT_MANUAL_AUTH_TIMEOUT_MS || 180000);

  const browser = await chromium.launch({ headless: hasCreds ? true : false });
  const context = await browser.newContext(
    hasCreds
      ? {
          httpCredentials: {
            username: String(userId),
            password: String(password)
          }
        }
      : {}
  );
  const page = await context.newPage();

  try {
    if (hasCreds) {
      await page.goto("https://know.shit.vc/mra/success.php", { waitUntil: "domcontentloaded", timeout: 120000 });
      return await page.content();
    }

    console.log("[KNOW-MONITOR] Manual login required. Complete popup auth in the opened browser window.");
    console.log(`[KNOW-MONITOR] Waiting up to ${Math.floor(manualAuthTimeoutMs / 1000)}s for authenticated success.php page...`);

    const deadline = Date.now() + manualAuthTimeoutMs;
    while (Date.now() < deadline) {
      try {
        await page.goto("https://know.shit.vc/mra/success.php", { waitUntil: "domcontentloaded", timeout: 20000 });
      } catch (_) {
        // keep window open and keep polling
      }

      const currentUrl = page.url();
      const html = await page.content();
      const hasAuthChallenge =
        /authorization required|401 unauthorized|www-authenticate|invalid auth credentials/i.test(html) ||
        /ERR_INVALID_AUTH_CREDENTIALS/i.test(html);

      if (/\/mra\/success\.php/i.test(currentUrl) && !hasAuthChallenge) {
        return html;
      }

      await page.waitForTimeout(2500);
    }

    throw new Error("Manual auth timeout: Please complete login in the popup window and retry import.");
  } finally {
    await browser.close();
  }
}

let knowMonitorStarted = false;
let knowMonitorTickInFlight = false;
let knowMonitorManualSessionActive = false;
let knowMonitorBackoffUntil = 0;

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === "," && !inQuotes) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out.map((v) => sanitize(v));
}

function parseCsvToObjects(csvText) {
  const lines = String(csvText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return [];
  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = parseCsvLine(lines[i]);
    const row = {};
    headers.forEach((h, idx) => {
      row[h] = sanitize(cols[idx] || "");
    });
    rows.push(row);
  }
  return rows;
}

async function fetchKnowSuccessDownload() {
  const userId = sanitize(
    process.env["KNOW.SHIT.USER_ID"] ||
    process.env["KNOW.SHIT_USERID"] ||
    process.env["KNOW_SHIT_USERID"] ||
    process.env["KNOW.SHIT.USERID"]
  );

  const password = sanitize(
    process.env["KNOW.SHIT.PASSWORD"] ||
    process.env["KNOW.SHIT_PASSWORD"] ||
    process.env["KNOW_SHIT_PASSWORD"] ||
    process.env["KNOW.SHIT.PASS"]
  );

  const hasCreds = userId.length > 0 && password.length > 0;
  const api = await request.newContext(
    hasCreds
      ? {
          httpCredentials: {
            username: String(userId),
            password: String(password)
          }
        }
      : {}
  );

  try {
    const jsonResp = await api.get("https://know.shit.vc/mra/success.php?download=json", { timeout: 120000 });
    if (jsonResp.ok()) {
      const jsonText = await jsonResp.text();
      try {
        const parsed = JSON.parse(jsonText);
        const entries = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.entries) ? parsed.entries : [];
        if (entries.length) return entries;
      } catch (_) {
        // fallback to csv
      }
    }

    const csvResp = await api.get("https://know.shit.vc/mra/success.php?download=csv", { timeout: 120000 });
    if (!csvResp.ok()) {
      throw new Error(`Download failed: ${csvResp.status()} ${csvResp.statusText()}`);
    }
    const csvText = await csvResp.text();
    return parseCsvToObjects(csvText);
  } finally {
    await api.dispose();
  }
}

async function importKnowSuccessOnce() {
  let imported = 0;
  let skipped = 0;
  let errors = 0;

  const skippedReasons = {};
  const seenNames = [];
  const ingestedNames = [];

  const entries = await fetchKnowSuccessDownload();

  for (const rawEntry of entries) {
    try {
      const normalized = normalizeSuccessEntry(rawEntry);
      const fullName = `${normalized.first_name} ${normalized.last_name}`.trim();
      if (fullName) seenNames.push(fullName);

      if (!normalized.first_name || !normalized.last_name || !normalized.dob) {
        skipped += 1;
        skippedReasons.invalid_required_fields = (skippedReasons.invalid_required_fields || 0) + 1;
        continue;
      }

      const externalKey =
        sanitize(rawEntry.id || rawEntry.entry_id || rawEntry.uuid) ||
        `${normalized.first_name.toLowerCase()}|${normalized.last_name.toLowerCase()}|${normalized.dob}|${normalized.address.toLowerCase()}`;

      const exists = await get(
        "SELECT id, profile_id FROM external_ingest_entries WHERE source=? AND external_key=?",
        ["know.shit.vc/success.php", externalKey]
      );
      if (exists) {
        skipped += 1;
        skippedReasons.duplicate_external_key = (skippedReasons.duplicate_external_key || 0) + 1;
        continue;
      }

      const profile = await createProfileFromPayload(normalized, {
        validation_status: "PENDING_SSN_VERIFICATION",
        enrollment_status: "NOT_STARTED",
        allow_last4_ssn: true
      });

      await run(
        `INSERT INTO external_ingest_entries (source, external_key, raw_payload, profile_id, status, updated_at)
         VALUES (?, ?, ?, ?, 'INGESTED', datetime('now'))`,
        ["know.shit.vc/success.php", externalKey, JSON.stringify(rawEntry), profile.id]
      );

      imported += 1;
      if (fullName) ingestedNames.push(fullName);
    } catch (_) {
      errors += 1;
      skippedReasons.import_exception = (skippedReasons.import_exception || 0) + 1;
    }
  }

  return {
    imported,
    skipped,
    errors,
    seen: entries.length,
    skipped_reasons: skippedReasons,
    seen_names_sample: seenNames.slice(0, 10),
    ingested_names_sample: ingestedNames.slice(0, 10)
  };
}

function startKnowMonitor() {
  if (knowMonitorStarted) return;
  knowMonitorStarted = true;

  const intervalMs = Number(process.env.KNOW_SHIT_POLL_INTERVAL_MS || 30000);

  const tick = async () => {
    const now = Date.now();
    if (knowMonitorTickInFlight) return;
    if (knowMonitorManualSessionActive) {
      console.log("[KNOW-MONITOR] Manual session active; skipping poll tick.");
      return;
    }
    if (now < knowMonitorBackoffUntil) return;

    knowMonitorTickInFlight = true;
    try {
      const html = await loginAndFetchKnowSuccessPage();
      const entries = parseSuccessEntriesFromHtml(html);

      for (const rawEntry of entries) {
        const externalKey = sanitize(rawEntry.id || rawEntry.entry_id || rawEntry.uuid || "");
        if (!externalKey) continue;

        const exists = await get(
          "SELECT id, profile_id FROM external_ingest_entries WHERE source=? AND external_key=?",
          ["know.shit.vc/success.php", externalKey]
        );
        if (exists) continue;

        const normalized = normalizeSuccessEntry(rawEntry);
        const profile = await createProfileFromPayload(normalized, {
          validation_status: "PENDING_SSN_VERIFICATION",
          enrollment_status: "AWAITING_VALIDATION_PROMPTS",
          allow_last4_ssn: true
        });

        await run(
          `INSERT INTO external_ingest_entries (source, external_key, raw_payload, profile_id, status, updated_at)
           VALUES (?, ?, ?, ?, 'INGESTED', datetime('now'))`,
          ["know.shit.vc/success.php", externalKey, JSON.stringify(rawEntry), profile.id]
        );
      }
    } catch (err) {
      const message = String(err?.message || err);
      console.error("[KNOW-MONITOR]", message);
      if (/ERR_INVALID_AUTH_CREDENTIALS/i.test(message)) {
        knowMonitorManualSessionActive = true;
        knowMonitorBackoffUntil = Date.now() + 5 * 60 * 1000;
        console.log("[KNOW-MONITOR] Auth challenge detected. Backing off for 5 minutes to prevent browser popup loops.");
        setTimeout(() => {
          knowMonitorManualSessionActive = false;
          console.log("[KNOW-MONITOR] Manual session lock released; polling can resume.");
        }, 5 * 60 * 1000);
      }
    } finally {
      knowMonitorTickInFlight = false;
    }
  };

  tick().catch(() => {});
  setInterval(() => tick().catch(() => {}), intervalMs);
}

// APIs
function isLikelyTestProfileServer(p) {
  const fullName = `${sanitize(p.first_name)} ${sanitize(p.last_name)}`.toLowerCase().trim();
  const notes = sanitize(p.notes).toLowerCase();
  const email = sanitize(p.email_alias).toLowerCase();

  const explicitNameMarkers = new Set([
    "test user",
    "test profile",
    "monitor test",
    "monitortest",
    "loopguard"
  ]);

  const hasExplicitNameMarker = explicitNameMarkers.has(fullName);
  const hasExplicitNotesMarker =
    notes.includes("loopguard") ||
    notes.includes("monitortest") ||
    notes.includes("[test-data]") ||
    notes.includes("seed test profile");
  const hasExplicitEmailMarker =
    email.includes("example.test") ||
    email.includes("customdomain.test") ||
    email.includes("simplelogin-alias.test");
  const hasGenericTestMarker =
    fullName.includes(" test") ||
    fullName.startsWith("test ") ||
    email.includes("test");

  return hasExplicitNameMarker || hasExplicitNotesMarker || hasExplicitEmailMarker || hasGenericTestMarker;
}

app.get("/api/profiles", async (req, res) => {
  try {
    const hideTestEntries = String(req.query.hide_test_entries || "").toLowerCase() === "true";
    const rows = await all("SELECT * FROM profiles ORDER BY id DESC");
    const visibleRows = hideTestEntries ? rows.filter((p) => !isLikelyTestProfileServer(p)) : rows;
    const masked = visibleRows.map((p) => ({
      ...p,
      ssn: p.ssn ? `***-**-${String(p.ssn).replace(/\D/g, "").slice(-4)}` : ""
    }));
    res.json(masked);
  } catch (e) {
    res.status(500).json({ error: "Failed to fetch profiles" });
  }
});

app.get("/api/profiles/:id", async (req, res) => {
  try {
    const row = await get("SELECT * FROM profiles WHERE id = ?", [req.params.id]);
    if (!row) return res.status(404).json({ error: "Profile not found" });
    const messages = await all("SELECT * FROM messages WHERE profile_id = ? ORDER BY id DESC", [req.params.id]);
    res.json({ ...row, messages });
  } catch (e) {
    res.status(500).json({ error: "Failed to fetch profile" });
  }
});

app.post("/api/onboard", async (req, res) => {
  try {
    const payload = {
      first_name: sanitize(req.body.first_name),
      last_name: sanitize(req.body.last_name),
      dob: sanitize(req.body.dob),
      address: sanitize(req.body.address),
      city: sanitize(req.body.city),
      state: sanitize(req.body.state),
      zip: sanitize(req.body.zip),
      ssn: sanitize(req.body.ssn),
      employer: sanitize(req.body.employer),
      notes: sanitize(req.body.notes)
    };

    const row = await createProfileFromPayload(payload, {
      validation_status: "PENDING_SSN_VERIFICATION",
      enrollment_status: "NOT_STARTED"
    });

    res.status(201).json(row);
  } catch (e) {
    res.status(500).json({
      error: "Failed creating profile",
      details: String(e?.message || e)
    });
  }
});

app.post("/api/profiles/:id/validate-and-provision", async (req, res) => {
  try {
    const existing = await get("SELECT * FROM profiles WHERE id = ?", [req.params.id]);
    if (!existing) return res.status(404).json({ error: "Profile not found" });

    const validation = await runApifyPublicRecordValidation(existing);
    if (!validation.passed) {
      await run("UPDATE profiles SET validation_status='FAILED', updated_at=datetime('now') WHERE id = ?", [req.params.id]);
      return res.status(422).json({ error: "Public record validation failed", validation });
    }

    const email_alias = existing.email_alias || await createSimpleLoginAlias(existing);
    const did_number = existing.did_number || await assignDidFromPool();

    await run(
      "UPDATE profiles SET email_alias=?, did_number=?, validation_status='VALIDATED', updated_at=datetime('now') WHERE id=?",
      [email_alias, did_number, req.params.id]
    );

    const row = await get("SELECT * FROM profiles WHERE id = ?", [req.params.id]);
    res.json({ ok: true, profile: row, validation });
  } catch (e) {
    res.status(500).json({ error: "Failed validate/provision flow" });
  }
});

function isPlaceholderAddressValue(v) {
  const s = sanitize(v).toLowerCase();
  return !s || s === "pending address" || s === "n/a" || s === "unknown";
}

app.post("/api/profiles/:id/validation-search", async (req, res) => {
  try {
    const existing = await get("SELECT * FROM profiles WHERE id = ?", [req.params.id]);
    if (!existing) return res.status(404).json({ error: "Profile not found" });

    const provider = sanitize(req.body.provider).toLowerCase();
    const allowed = ["skip_trace", "fast_people_search", "fast_background_search", "linkedin_profile_search"];
    if (!allowed.includes(provider)) {
      return res.status(400).json({ error: "Invalid provider" });
    }

    res.json({
      provider,
      configured: false,
      count: 0,
      results: [],
      message: "Provider integration not configured"
    });
  } catch (e) {
    res.status(500).json({ error: "Failed validation search" });
  }
});

app.post("/api/profiles/:id/verify-ssn", async (req, res) => {
  try {
    const existing = await get("SELECT * FROM profiles WHERE id = ?", [req.params.id]);
    if (!existing) return res.status(404).json({ error: "Profile not found" });

    const dobYYYYMMDD = normalizeDobYYYYMMDD(existing.dob);
    if (!dobYYYYMMDD) {
      return res.status(400).json({ error: "Profile dob must be YYYY-MM-DD before verification" });
    }

    const response = await callUsfullSearchExtended({
      firstname: existing.first_name,
      lastname: existing.last_name,
      dobYYYYMMDD
    });

    if (!response.ok) {
      await run(
        "UPDATE profiles SET validation_status='VERIFY_ERROR', updated_at=datetime('now') WHERE id = ?",
        [req.params.id]
      );
      return res.status(response.status).json({
        error: "SSN verification API call failed",
        status: response.status,
        raw: response.data
      });
    }

    const candidate = pickAddressCandidate(response.data);
    const verifiedSsn = pickVerifiedSsnCandidate(response.data);
    let addressApplied = false;

    if (candidate || verifiedSsn) {
      const existingAddress = sanitize(existing.address);
      const existingCity = sanitize(existing.city);
      const existingState = sanitize(existing.state);
      const existingZip = sanitize(existing.zip);

      const candAddress = sanitize(candidate?.address);
      const candCity = sanitize(candidate?.city);
      const candState = sanitize(candidate?.state);
      const candZip = sanitize(candidate?.zip);

      const useAddress = isPlaceholderAddressValue(existingAddress) ? candAddress || existingAddress : existingAddress;
      const useCity = isPlaceholderAddressValue(existingCity) ? candCity || existingCity : existingCity;
      const useState = isPlaceholderAddressValue(existingState) ? candState || existingState : existingState;
      const useZip = isPlaceholderAddressValue(existingZip) ? candZip || existingZip : existingZip;
      const useSsn = verifiedSsn || sanitize(existing.ssn);

      const fieldsOverwritten = [];
      if (useAddress !== existingAddress) fieldsOverwritten.push("address");
      if (useCity !== existingCity) fieldsOverwritten.push("city");
      if (useState !== existingState) fieldsOverwritten.push("state");
      if (useZip !== existingZip) fieldsOverwritten.push("zip");
      if (useSsn !== sanitize(existing.ssn)) fieldsOverwritten.push("ssn");

      addressApplied = fieldsOverwritten.some((f) => ["address", "city", "state", "zip"].includes(f));

      await run(
        `UPDATE profiles
         SET address=?, city=?, state=?, zip=?, ssn=?, validation_status='VERIFIED', updated_at=datetime('now')
         WHERE id=?`,
        [useAddress, useCity, useState, useZip, useSsn, req.params.id]
      );

      const row = await get("SELECT * FROM profiles WHERE id = ?", [req.params.id]);
      return res.json({
        ok: true,
        profile: row,
        verification: {
          verified: true,
          address_applied: addressApplied,
          ssn_applied: !!verifiedSsn,
          fields_overwritten: fieldsOverwritten,
          source_quality: candidate ? "verified_address_match" : "verified_ssn_only",
          parsed_address: candidate,
          raw: response.data
        }
      });
    } else {
      await run(
        "UPDATE profiles SET validation_status='NOT_FOUND', updated_at=datetime('now') WHERE id = ?",
        [req.params.id]
      );
    }

    const row = await get("SELECT * FROM profiles WHERE id = ?", [req.params.id]);
    res.json({
      ok: true,
      profile: row,
      verification: {
        verified: !!candidate,
        address_applied: addressApplied,
        parsed_address: candidate,
        raw: response.data
      }
    });
  } catch (e) {
    await run(
      "UPDATE profiles SET validation_status='VERIFY_ERROR', updated_at=datetime('now') WHERE id = ?",
      [req.params.id]
    ).catch(() => {});
    res.status(500).json({ error: "Failed SSN verification" });
  }
});

app.put("/api/profiles/:id", async (req, res) => {
  try {
    const existing = await get("SELECT * FROM profiles WHERE id = ?", [req.params.id]);
    if (!existing) return res.status(404).json({ error: "Profile not found" });

    const updated = {
      ...existing,
      first_name: sanitize(req.body.first_name || existing.first_name),
      last_name: sanitize(req.body.last_name || existing.last_name),
      dob: sanitize(req.body.dob || existing.dob),
      address: sanitize(req.body.address || existing.address),
      city: sanitize(req.body.city || existing.city),
      state: sanitize(req.body.state || existing.state),
      zip: sanitize(req.body.zip || existing.zip),
      ssn: sanitize(req.body.ssn || existing.ssn),
      employer: sanitize(req.body.employer || existing.employer),
      notes: sanitize(req.body.notes || existing.notes),
      enrollment_status: sanitize(req.body.enrollment_status || existing.enrollment_status)
    };

    const error = validateInput(updated);
    if (error) return res.status(400).json({ error });

    const ensuredEmailAlias = existing.email_alias || await createSimpleLoginAlias(updated);
    const ensuredDidNumber = existing.did_number || await assignDidFromPool();

    await run(
      `UPDATE profiles
       SET first_name=?, last_name=?, dob=?, address=?, city=?, state=?, zip=?, ssn=?, employer=?, notes=?, enrollment_status=?, email_alias=?, did_number=?, updated_at=datetime('now')
       WHERE id=?`,
      [
        updated.first_name,
        updated.last_name,
        updated.dob,
        updated.address,
        updated.city,
        updated.state,
        updated.zip,
        updated.ssn,
        updated.employer,
        updated.notes,
        updated.enrollment_status,
        ensuredEmailAlias,
        ensuredDidNumber,
        req.params.id
      ]
    );

    const row = await get("SELECT * FROM profiles WHERE id = ?", [req.params.id]);
    res.json(row);
  } catch (e) {
    res.status(500).json({ error: "Failed updating profile" });
  }
});

app.post("/api/profiles/:id/enroll-automation", async (req, res) => {
  try {
    const existing = await get("SELECT * FROM profiles WHERE id = ?", [req.params.id]);
    if (!existing) return res.status(404).json({ error: "Profile not found" });

    await run("UPDATE profiles SET enrollment_status = 'IN_PROGRESS', updated_at=datetime('now') WHERE id = ?", [req.params.id]);

    const profilePayload = JSON.stringify(existing);
    const child = spawn(process.execPath, ["automation/runSfmraEnrollment.js"], {
      cwd: __dirname,
      env: {
        ...process.env,
        SFMRA_PROFILE_JSON: profilePayload
      },
      stdio: "ignore",
      detached: true
    });
    child.unref();

    res.json({
      ok: true,
      message:
        "Assisted automation launched. Browser will open for operator-assisted completion (manual CAPTCHA and final submit required).",
      target: "https://sfmrafunds.sfcityoption.org/SFMRAFundsSearch.aspx",
      mode: "assisted"
    });
  } catch (e) {
    res.status(500).json({ error: "Failed to trigger assisted automation" });
  }
});

app.post("/api/admin/fix-email-domains", async (req, res) => {
  try {
    const domains = getUsableEmailDomains();
    const invalidDomains = new Set(["customdomain.test", "simplelogin-alias.test", "example.test"]);

    const rows = await all("SELECT id, first_name, last_name, email_alias FROM profiles ORDER BY id ASC");
    let updated = 0;
    let skipped = 0;
    const samples = [];

    for (const row of rows) {
      const currentAlias = sanitize(row.email_alias).toLowerCase();
      const currentDomain = currentAlias.includes("@") ? currentAlias.split("@").pop() : "";
      const isMissing = !currentAlias;
      const isInvalid = !currentDomain || invalidDomains.has(currentDomain);

      if (!isMissing && !isInvalid) {
        skipped += 1;
        continue;
      }

      const local = buildAliasLocalPart(row);
      const newDomain = domains[Math.floor(Math.random() * domains.length)];
      const newAlias = `${local}@${newDomain}`;

      await run(
        "UPDATE profiles SET email_alias=?, updated_at=datetime('now') WHERE id=?",
        [newAlias, row.id]
      );

      updated += 1;
      if (samples.length < 20) {
        samples.push({
          id: row.id,
          old_alias: row.email_alias || "",
          new_alias: newAlias
        });
      }
    }

    res.json({
      ok: true,
      scanned: rows.length,
      updated,
      skipped,
      usable_domains: domains,
      updated_samples: samples
    });
  } catch (e) {
    res.status(500).json({ error: "Failed to fix email domains", details: String(e?.message || e) });
  }
});

app.post("/api/admin/repair-imported-ssn", async (req, res) => {
  try {
    const source = "know.shit.vc/success.php";
    const placeholderFullSsns = new Set(["111223333"]);

    const rows = await all(
      `SELECT p.id, p.ssn
       FROM profiles p
       INNER JOIN external_ingest_entries e ON e.profile_id = p.id
       WHERE e.source = ?`,
      [source]
    );

    let repaired = 0;
    let untouched = 0;
    const repairedIds = [];

    for (const row of rows) {
      const digits = sanitize(row.ssn).replace(/\D/g, "");
      if (placeholderFullSsns.has(digits)) {
        await run(
          "UPDATE profiles SET ssn='', validation_status='PENDING_SSN_VERIFICATION', updated_at=datetime('now') WHERE id=?",
          [row.id]
        );
        repaired += 1;
        repairedIds.push(row.id);
      } else {
        untouched += 1;
      }
    }

    res.json({
      ok: true,
      source,
      scanned: rows.length,
      repaired,
      untouched,
      repaired_profile_ids: repairedIds
    });
  } catch (e) {
    res.status(500).json({ error: "Failed to repair imported SSNs", details: String(e?.message || e) });
  }
});

app.post("/api/admin/delete-test-entries", async (req, res) => {
  try {
    const rows = await all("SELECT id, first_name, last_name, notes, email_alias FROM profiles ORDER BY id ASC");
    const targets = rows.filter((p) => isLikelyTestProfileServer(p));
    const targetIds = targets.map((p) => p.id);

    let deletedMessages = 0;
    let deletedIngestEntries = 0;
    let deletedProfiles = 0;

    for (const profileId of targetIds) {
      const m = await run("DELETE FROM messages WHERE profile_id = ?", [profileId]);
      const e = await run("DELETE FROM external_ingest_entries WHERE profile_id = ?", [profileId]);
      const p = await run("DELETE FROM profiles WHERE id = ?", [profileId]);

      deletedMessages += m.changes || 0;
      deletedIngestEntries += e.changes || 0;
      deletedProfiles += p.changes || 0;
    }

    res.json({
      ok: true,
      scanned: rows.length,
      matched_test_entries: targetIds.length,
      deleted_profiles: deletedProfiles,
      deleted_messages: deletedMessages,
      deleted_external_ingest_entries: deletedIngestEntries,
      deleted_profile_ids: targetIds
    });
  } catch (e) {
    res.status(500).json({ error: "Failed to delete test entries", details: String(e?.message || e) });
  }
});

app.get("/api/profiles/:id/inbox", async (req, res) => {
  try {
    const existing = await get("SELECT * FROM profiles WHERE id = ?", [req.params.id]);
    if (!existing) return res.status(404).json({ error: "Profile not found" });

    const rows = await all("SELECT * FROM messages WHERE profile_id = ? ORDER BY id DESC", [req.params.id]);
    res.json(rows);
  } catch (e) {
    res.status(500).json({ error: "Failed to fetch inbox" });
  }
});

function mapCsvRowToProfilePayload(row) {
  const getAny = (...keys) => {
    for (const k of keys) {
      const v = sanitize(row[k]);
      if (v) return v;
    }
    return "";
  };

  return {
    first_name: getAny("first_name", "firstname", "first", "fname"),
    last_name: getAny("last_name", "lastname", "last", "lname"),
    dob: toIsoDate(getAny("dob", "date_of_birth", "birthdate")),
    ssn: getAny("ssn", "social", "social_security_number"),
    employer: getAny("employer", "company"),
    address: getAny("address", "street", "address1"),
    city: getAny("city"),
    state: getAny("state"),
    zip: getAny("zip", "postal_code", "zipcode"),
    notes: getAny("notes")
  };
}

app.post("/api/import/csv", async (req, res) => {
  try {
    const csvText = sanitize(req.body.csv);
    if (!csvText) return res.status(400).json({ error: "csv is required" });

    const rows = parseCsvToObjects(csvText);
    if (!rows.length) return res.status(400).json({ error: "CSV has no data rows" });

    let imported = 0;
    let skipped = 0;
    let errors = 0;
    const skippedReasons = {};

    for (const row of rows) {
      try {
        const payload = mapCsvRowToProfilePayload(row);
        if (!payload.first_name || !payload.last_name || !payload.dob) {
          skipped += 1;
          skippedReasons.missing_required_fields = (skippedReasons.missing_required_fields || 0) + 1;
          continue;
        }

        await createProfileFromPayload(payload, {
          validation_status: "PENDING_SSN_VERIFICATION",
          enrollment_status: "NOT_STARTED",
          allow_last4_ssn: true
        });

        imported += 1;
      } catch (_) {
        errors += 1;
        skippedReasons.import_exception = (skippedReasons.import_exception || 0) + 1;
      }
    }

    res.json({
      seen: rows.length,
      imported,
      skipped,
      errors,
      skipped_reasons: skippedReasons
    });
  } catch (e) {
    res.status(500).json({ error: "Failed CSV import", details: String(e?.message || e) });
  }
});

app.post("/api/import/know-success", async (req, res) => {
  try {
    const summary = await importKnowSuccessOnce();
    res.json(summary);
  } catch (e) {
    const message = String(e?.message || e);
    if (/manual auth timeout/i.test(message)) {
      return res.status(401).json({ error: message });
    }
    res.status(500).json({ error: "Failed one-time import from success.php", details: message });
  }
});

app.post("/api/profiles/:id/inbox/reply", async (req, res) => {
  try {
    const existing = await get("SELECT * FROM profiles WHERE id = ?", [req.params.id]);
    if (!existing) return res.status(404).json({ error: "Profile not found" });

    const channel = sanitize(req.body.channel || "email");
    const body = sanitize(req.body.body);
    if (!body) return res.status(400).json({ error: "body is required" });

    const sender = channel === "sms" ? existing.did_number : existing.email_alias;
    const recipient = sanitize(req.body.recipient || "sfmra-support@example.test");

    const subject = sanitize(req.body.subject);
    const result = await run(
      `INSERT INTO messages (profile_id, channel, direction, sender, recipient, subject, body)
       VALUES (?, ?, 'outbound', ?, ?, ?, ?)`,
      [req.params.id, channel, sender, recipient, subject, body]
    );

    const message = await get("SELECT * FROM messages WHERE id = ?", [result.lastID]);
    res.status(201).json(message);
  } catch (e) {
    res.status(500).json({ error: "Failed to send reply" });
  }
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

initDb()
  .then(() => {
    app.listen(PORT, HOST, () => {
      const displayHost = HOST === "0.0.0.0" ? "localhost" : HOST;
      console.log(`SFMRA app running on http://${displayHost}:${PORT}`);
      if (HOST === "0.0.0.0") {
        console.log("LAN access enabled: app is bound to all network interfaces.");
      }
    });
  })
  .catch(() => {
    process.exit(1);
  });
