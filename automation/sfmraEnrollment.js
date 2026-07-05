const { chromium } = require("playwright");

const FIND_FUNDS_URL = "https://sfmrafunds.sfcityoption.org/SFMRAFundsSearch.aspx";

function toDobMMDDYYYY(dobIso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dobIso || "").trim());
  if (!m) return "";
  return `${m[2]}/${m[3]}/${m[1]}`;
}

function toDobYYYYMMDD(dobIso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dobIso || "").trim());
  if (!m) return "";
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function ssnLast4(ssn) {
  const digits = String(ssn || "").replace(/\D/g, "");
  return digits.slice(-4);
}

function phone10(did) {
  const digits = String(did || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 11 && digits.startsWith("1")) return digits.slice(1);
  return digits.slice(-10);
}

async function fillFirstExisting(page, selectors, value) {
  for (const selector of selectors) {
    const loc = page.locator(selector).first();
    if (await loc.count()) {
      try {
        await loc.fill(value);
        return selector;
      } catch (_) {}
    }
  }
  return null;
}

async function clickFirstExisting(page, selectors) {
  for (const selector of selectors) {
    const loc = page.locator(selector).first();
    if (await loc.count()) {
      try {
        await loc.click({ timeout: 2500 });
        return selector;
      } catch (_) {}
    }
  }
  return null;
}

async function runSfmraAssistedEnrollment(profile, options = {}) {
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const log = [];
  const push = (m) => {
    log.push(m);
    console.log(`[SFMRA-AUTOMATION] ${m}`);
  };

  let operatorActionQueue = [];
  let operatorActionResolver = null;
  let actionSeq = 0;

  await page.exposeBinding("__sfmraOperatorAction", async (_source, actionRaw) => {
    const action = String(actionRaw || "").toLowerCase().trim();
    if (!["resume", "restart", "pause"].includes(action)) return "ignored";

    const event = { id: ++actionSeq, action };
    push(`Operator action received: ${action} (#${event.id})`);

    if (operatorActionResolver) {
      const resolve = operatorActionResolver;
      operatorActionResolver = null;
      resolve(event);
    } else {
      operatorActionQueue.push(event);
    }

    return "ok";
  });

  async function nextOperatorAction() {
    if (operatorActionQueue.length) return operatorActionQueue.shift();
    return new Promise((resolve) => {
      operatorActionResolver = resolve;
    });
  }

  function clearOperatorActionQueue() {
    operatorActionQueue = [];
  }

  async function waitForOperatorAction({ reason, restartStep }) {
    clearOperatorActionQueue();
    push(`${reason} | Controls: Alt+P pause, Alt+R resume, Alt+S restart`);
    push("Press Alt+R to continue or Alt+S to restart this step.");

    await page.evaluate((msg) => {
      const id = "__sfmra_pause_overlay__";

      function ensureOverlay() {
        let root = document.getElementById(id);
        if (!root) {
          root = document.createElement("div");
          root.id = id;
          root.style.position = "fixed";
          root.style.top = "16px";
          root.style.right = "16px";
          root.style.zIndex = "2147483647";
          root.style.background = "#b91c1c";
          root.style.color = "#fff";
          root.style.padding = "12px 14px";
          root.style.borderRadius = "8px";
          root.style.fontFamily = "Arial, sans-serif";
          root.style.fontSize = "13px";
          root.style.maxWidth = "380px";
          root.style.boxShadow = "0 6px 16px rgba(0,0,0,0.35)";
          document.body.appendChild(root);
        }

        root.innerHTML = `
          <div style="font-weight:700; margin-bottom:6px;">Manual action required</div>
          <div style="margin-bottom:8px; line-height:1.4;">${msg}</div>
          <div style="font-size:12px; opacity:.95; margin-bottom:6px;">
            Hotkeys: <b>Alt+R</b>=resume, <b>Alt+S</b>=restart step, <b>Alt+P</b>=stay paused
          </div>
          <div style="display:flex; gap:6px; align-items:center; margin-bottom:6px;">
            <input id="__sfmra_action_input__" placeholder="resume | restart | pause"
              style="flex:1; min-width:120px; border:1px solid rgba(255,255,255,.45); background:#991b1b; color:#fff; border-radius:6px; padding:6px 8px;" />
            <button id="__sfmra_action_btn__"
              style="border:none; border-radius:6px; padding:6px 10px; cursor:pointer; background:#111827; color:#fff;">Send</button>
          </div>
          <div style="display:flex; gap:6px; align-items:center;">
            <button id="__sfmra_resume_btn__"
              style="border:none; border-radius:6px; padding:6px 10px; cursor:pointer; background:#065f46; color:#fff;">Resume</button>
            <button id="__sfmra_restart_btn__"
              style="border:none; border-radius:6px; padding:6px 10px; cursor:pointer; background:#1d4ed8; color:#fff;">Restart Step</button>
            <button id="__sfmra_pause_btn__"
              style="border:none; border-radius:6px; padding:6px 10px; cursor:pointer; background:#374151; color:#fff;">Pause</button>
          </div>
          <div id="__sfmra_action_status__" style="margin-top:6px; font-size:12px; opacity:.95;">
            Waiting for action...
          </div>
        `;

        const input = document.getElementById("__sfmra_action_input__");
        const btn = document.getElementById("__sfmra_action_btn__");
        const resumeBtn = document.getElementById("__sfmra_resume_btn__");
        const restartBtn = document.getElementById("__sfmra_restart_btn__");
        const pauseBtn = document.getElementById("__sfmra_pause_btn__");
        const status = document.getElementById("__sfmra_action_status__");

        const setAction = async (value) => {
          const v = String(value || "").toLowerCase().trim();
          if (!["resume", "restart", "pause"].includes(v)) {
            if (status) status.textContent = "Invalid action. Use resume|restart|pause";
            return;
          }
          if (status) status.textContent = `Sending action: ${v}...`;
          try {
            if (typeof window.__sfmraOperatorAction === "function") {
              await window.__sfmraOperatorAction(v);
              if (status) status.textContent = `Action sent: ${v}`;
            } else {
              if (status) status.textContent = "Action bridge unavailable. Retry.";
            }
          } catch (_) {
            if (status) status.textContent = "Failed to send action. Retry.";
          }
        };

        const onSubmit = () => setAction(input && input.value ? input.value : "resume");

        if (btn) btn.onclick = onSubmit;
        if (resumeBtn) resumeBtn.onclick = () => setAction("resume");
        if (restartBtn) restartBtn.onclick = () => setAction("restart");
        if (pauseBtn) pauseBtn.onclick = () => setAction("pause");
        if (input) {
          input.onkeydown = (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onSubmit();
            }
          };
        }

        const handlerName = "__sfmra_key_handler__";
        if (window[handlerName]) {
          window.removeEventListener("keydown", window[handlerName], true);
        }

        window[handlerName] = async (e) => {
          if (!e.altKey) return;
          const key = String(e.key || "").toLowerCase();
          if (key === "r") {
            e.preventDefault();
            await setAction("resume");
          } else if (key === "s") {
            e.preventDefault();
            await setAction("restart");
          } else if (key === "p") {
            e.preventDefault();
            await setAction("pause");
          }
        };

        window.addEventListener("keydown", window[handlerName], true);
      }

      ensureOverlay();
    }, reason);

    let finished = false;
    while (!finished) {
      const event = await nextOperatorAction();
      const action = event?.action;

      if (!action || action === "pause") continue;

      if (action === "restart" && typeof restartStep === "function") {
        push(`Operator requested restart of current step. (#${event?.id ?? "n/a"})`);
        await restartStep();
        push("Step restarted. Waiting for explicit resume...");
        continue;
      }

      if (action === "resume") {
        push(`Operator resumed step. (#${event?.id ?? "n/a"})`);
        finished = true;
      }
    }

    await page.waitForTimeout(300);

    await page.evaluate(() => {
      const root = document.getElementById("__sfmra_pause_overlay__");
      if (root) root.remove();
      const handlerName = "__sfmra_key_handler__";
      if (window[handlerName]) {
        window.removeEventListener("keydown", window[handlerName], true);
        window[handlerName] = null;
      }
    });
  }

  async function fillFindFundsStep() {
    await fillFirstExisting(page, ["#SFMRAFundsMasterContentPlaceHolder_FirstNameTextBox"], profile.first_name || "");
    await fillFirstExisting(page, ["#SFMRAFundsMasterContentPlaceHolder_LastNameTextBox"], profile.last_name || "");
    await fillFirstExisting(page, ["#SFMRAFundsMasterContentPlaceHolder_DOBTextBox"], toDobMMDDYYYY(profile.dob));
    await fillFirstExisting(page, ["#SFMRAFundsMasterContentPlaceHolder_SSNTextbox"], ssnLast4(profile.ssn));
  }

async function fillEnrollmentStep() {
  await fillFirstExisting(page, ['#input_Eb83Ld', 'input[name*="first"]', 'input[aria-label*="First" i]'], profile.first_name || "");
  await fillFirstExisting(page, ['#input_Q68STc', 'input[name*="last"]', 'input[aria-label*="Last" i]'], profile.last_name || "");
  await fillFirstExisting(page, ['#input_I89i5D', 'input[name*="address"]', 'input[aria-label*="Address" i]'], profile.address || "");
  await fillFirstExisting(page, ['#input_7H2TuW', 'input[name*="zip"]', 'input[aria-label*="Zip" i]'], profile.zip || "");

  await fillFirstExisting(
    page,
    [
      'input[name*="city" i]',
      'input[id*="city" i]',
      'input[aria-label*="City" i]',
      'input[placeholder*="City" i]'
    ],
    profile.city || ""
  );

  await fillFirstExisting(
    page,
    ['#input_oPl8sC', 'input[name*="phone"]', 'input[id*="phone" i]', 'input[aria-label*="Phone" i]'],
    phone10(profile.did_number)
  );
  await fillFirstExisting(page, ['#input_tnqZxR', 'input[name*="email"]', 'input[aria-label*="Email" i]'], profile.email_alias || "");

  await fillFirstExisting(
    page,
    [
      'input[name*="dob" i]',
      'input[id*="dob" i]',
      'input[name*="birth" i]',
      'input[id*="birth" i]',
      'input[aria-label*="Date of Birth" i]',
      'input[placeholder*="MM/DD/YYYY" i]',
      'input[type="date"]'
    ],
    toDobMMDDYYYY(profile.dob)
  );

  await fillFirstExisting(
    page,
    ['input[type="date"][name*="dob" i]', 'input[type="date"][id*="dob" i]', 'input[type="date"]'],
    toDobYYYYMMDD(profile.dob)
  );

  await fillFirstExisting(
    page,
    [
      'input[name*="ssn" i]',
      'input[id*="ssn" i]',
      'input[aria-label*="SSN" i]',
      'input[placeholder*="SSN" i]',
      'input[name*="social" i]'
    ],
    ssnLast4(profile.ssn)
  );

  await fillFirstExisting(
    page,
    [
      'input[name*="employer" i]',
      'input[id*="employer" i]',
      'input[aria-label*="Employer" i]',
      'input[placeholder*="Employer" i]',
      'input[name*="company" i]'
    ],
    profile.employer || ""
  );

  const checkboxSelectors = [
    'input[type="checkbox"][required]',
    'input[type="checkbox"][name*="agree" i]',
    'input[type="checkbox"][name*="consent" i]',
    'input[type="checkbox"][name*="acknow" i]',
    'input[type="checkbox"][id*="agree" i]',
    'input[type="checkbox"][id*="consent" i]',
    'input[type="checkbox"][id*="acknow" i]'
  ];

  for (const selector of checkboxSelectors) {
    const boxes = page.locator(selector);
    const count = await boxes.count();
    for (let i = 0; i < count; i++) {
      const box = boxes.nth(i);
      try {
        if (!(await box.isChecked())) {
          await box.check({ timeout: 1500 });
        }
      } catch (_) {}
    }
  }
}

  try {
    push("Navigating to Find Funds page");
    await page.goto(FIND_FUNDS_URL, { waitUntil: "domcontentloaded" });

    await fillFindFundsStep();

    await waitForOperatorAction({
      reason:
        "Mandatory pause: complete CAPTCHA, then use overlay controls (Resume or Restart Step). Do NOT click Search manually.",
      restartStep: fillFindFundsStep
    });

    const clickedSearch = await clickFirstExisting(page, [
      '#SFMRAFundsMasterContentPlaceHolder_SearchButton',
      'input[type="submit"][value*="Search" i]',
      'button:has-text("Search")',
      'input[value="Search"]'
    ]);
    if (clickedSearch) {
      push(`Clicked Search using selector: ${clickedSearch}`);
      await page.waitForTimeout(1200);
    } else {
      push("Search button not found; continuing to Enroll detection.");
    }

    const clickedEnroll = await clickFirstExisting(page, [
      'button:has-text("Enroll Now")',
      'input[value="Enroll Now"]',
      'a:has-text("Enroll Now")'
    ]);

    if (clickedEnroll) {
      push(`Clicked enroll control using selector: ${clickedEnroll}`);
      await page.waitForTimeout(1200);
    } else {
      push("Enroll control not found yet; continuing with fill attempts on current page.");
    }

    push("Attempted to navigate to Enrollment form. Filling commonly matched fields where possible.");
    await fillEnrollmentStep();

    await waitForOperatorAction({
      reason: "Mandatory pause: review fields, complete required choices/CAPTCHA, then submit manually",
      restartStep: fillEnrollmentStep
    });

    push("Assisted automation session completed by operator.");
    return { ok: true, log };
  } catch (error) {
    push(`Error: ${error.message}`);
    return { ok: false, log, error: error.message };
  } finally {
    if (options.closeOnFinish) {
      await browser.close();
    }
  }
}

module.exports = { runSfmraAssistedEnrollment };
