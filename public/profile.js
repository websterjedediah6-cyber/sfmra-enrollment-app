const params = new URLSearchParams(window.location.search);
const id = params.get("id");
const form = document.getElementById("profileForm");
const statusEl = document.getElementById("status");
const openInbox = document.getElementById("openInbox");
const validationStatusEl = document.getElementById("validationStatus");
const validationResultsEl = document.getElementById("validationResults");
const selectedResultActions = document.getElementById("selectedResultActions");
const ssnVerificationResultsEl = document.getElementById("ssnVerificationResults");
const profileSummaryList = document.getElementById("profileSummaryList");

let selectedValidationResult = null;

openInbox.href = `/inbox.html?id=${id}`;

function escapeHtml(v) {
  return String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function maskSsn(ssn) {
  const digits = String(ssn || "").replace(/\D/g, "");
  if (!digits) return "";
  const last4 = digits.slice(-4);
  return `***-**-${last4}`;
}

function renderSummaryField(label, value) {
  const hasValue = String(value ?? "").trim().length > 0;
  if (!hasValue) {
    return `
      <li>
        <span class="missing-field-label">${escapeHtml(label)}:</span>
        <span class="missing-field-value">MISSING</span>
      </li>
    `;
  }

  return `
    <li>
      <strong>${escapeHtml(label)}:</strong>
      <span>${escapeHtml(value)}</span>
    </li>
  `;
}

function renderProfileSummary(p) {
  if (!profileSummaryList) return;

  const fields = [
    ["First Name", p.first_name],
    ["Last Name", p.last_name],
    ["DOB", p.dob],
    ["SSN", maskSsn(p.ssn)],
    ["Address", p.address],
    ["City", p.city],
    ["State", p.state],
    ["Zip", p.zip],
    ["Employer", p.employer],
    ["Email Alias", p.email_alias],
    ["DID", p.did_number],
    ["Validation Status", p.validation_status],
    ["Enrollment Status", p.enrollment_status],
    ["Notes", p.notes]
  ];

  profileSummaryList.innerHTML = fields
    .map(([label, value]) => renderSummaryField(label, value))
    .join("");
}

async function loadProfile() {
  const res = await fetch(`/api/profiles/${id}`);
  const p = await res.json();
  if (!res.ok) {
    statusEl.textContent = p.error || "Failed loading profile";
    return;
  }

  renderProfileSummary(p);

  form.innerHTML = `
    <div class="grid">
      <label>First Name<input name="first_name" value="${escapeHtml(p.first_name)}" /></label>
      <label>Last Name<input name="last_name" value="${escapeHtml(p.last_name)}" /></label>
      <label>DOB<input name="dob" value="${escapeHtml(p.dob)}" /></label>
      <label>Address<input name="address" value="${escapeHtml(p.address)}" /></label>
      <label>City<input name="city" value="${escapeHtml(p.city)}" /></label>
      <label>State<input name="state" value="${escapeHtml(p.state)}" /></label>
      <label>Zip<input name="zip" value="${escapeHtml(p.zip)}" /></label>
      <label>Employer<input name="employer" value="${escapeHtml(p.employer || "")}" /></label>
      <label>SSN
        <div class="ssn-row">
          <input id="profileSsnInput" name="ssn" type="password" value="${escapeHtml(p.ssn || "")}" />
          <button id="profileToggleSsnBtn" type="button" class="btn secondary">Show</button>
        </div>
      </label>
      <label>Email Alias<input value="${escapeHtml(p.email_alias || "")}" disabled /></label>
      <label>DID<input value="${escapeHtml(p.did_number || "")}" disabled /></label>
      <label>Validation Status<input value="${escapeHtml(p.validation_status || "PENDING")}" disabled /></label>
      <label>Enrollment Status
        <select name="enrollment_status">
          ${["NOT_STARTED", "IN_PROGRESS", "SUBMITTED", "APPROVED", "REJECTED"]
            .map((s) => `<option ${p.enrollment_status === s ? "selected" : ""}>${s}</option>`)
            .join("")}
        </select>
      </label>
    </div>
    <label>Notes<textarea name="notes">${escapeHtml(p.notes || "")}</textarea></label>
  `;

  const profileSsnInput = document.getElementById("profileSsnInput");
  const profileToggleSsnBtn = document.getElementById("profileToggleSsnBtn");
  if (profileSsnInput && profileToggleSsnBtn) {
    profileToggleSsnBtn.addEventListener("click", () => {
      const hidden = profileSsnInput.type === "password";
      profileSsnInput.type = hidden ? "text" : "password";
      profileToggleSsnBtn.textContent = hidden ? "Hide" : "Show";
    });
  }

  const msgContainer = document.getElementById("messages");
  msgContainer.innerHTML =
    (p.messages || [])
      .map(
        (m) => `
    <div class="msg">
      <strong>${escapeHtml(m.channel).toUpperCase()}</strong> ${escapeHtml(m.direction)} <br/>
      <small>${escapeHtml(m.created_at)}</small>
      <p>${escapeHtml(m.body)}</p>
    </div>
  `
      )
      .join("") || "<p>No messages yet.</p>";
}

function renderValidationResults(results) {
  selectedValidationResult = null;
  selectedResultActions.style.display = "none";
  validationResultsEl.innerHTML =
    results
      .map(
        (r, idx) => `
      <div class="msg validation-result">
        <label><input type="radio" name="validation_match" value="${idx}" /> Select</label>
        <div><strong>${escapeHtml(r.full_name)}</strong> (${escapeHtml(r.source)})</div>
        <div><small>${escapeHtml(r.address)}, ${escapeHtml(r.city)}, ${escapeHtml(r.state)} ${escapeHtml(r.zip)}</small></div>
        <div><small>Employer: ${escapeHtml(r.employer || "")}</small></div>
      </div>
    `
      )
      .join("") || "<p>No validation results.</p>";

  [...document.querySelectorAll('input[name="validation_match"]')].forEach((radio) => {
    radio.addEventListener("change", () => {
      selectedValidationResult = results[Number(radio.value)];
      selectedResultActions.style.display = selectedValidationResult ? "block" : "none";
    });
  });
}

document.getElementById("saveBtn").addEventListener("click", async () => {
  const data = Object.fromEntries(new FormData(form).entries());
  const res = await fetch(`/api/profiles/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
  const json = await res.json();
  statusEl.textContent = res.ok ? "Profile updated." : `Error: ${json.error || "Failed"}`;
  if (res.ok) loadProfile();
});

document.getElementById("verifySsnBtn").addEventListener("click", async () => {
  statusEl.textContent = "Verifying SSN...";
  ssnVerificationResultsEl.innerHTML = "";
  const res = await fetch(`/api/profiles/${id}/verify-ssn`, { method: "POST" });
  const json = await res.json();

  if (!res.ok) {
    statusEl.textContent = `Error: ${json.error || "Failed SSN verification"}`;
    ssnVerificationResultsEl.innerHTML = `
      <div class="msg">
        <strong>SSN Verification Failed</strong>
        <pre>${escapeHtml(JSON.stringify(json, null, 2))}</pre>
      </div>
    `;
    return;
  }

  const parsed = json.verification?.parsed_address || {};
  statusEl.textContent = json.verification?.verified
    ? "SSN verified successfully."
    : "SSN verification completed but no matching address found.";

  ssnVerificationResultsEl.innerHTML = `
    <div class="msg">
      <strong>SSN Verification Result</strong>
      <p>Verified: ${json.verification?.verified ? "Yes" : "No"}</p>
      <p>Address auto-applied: ${json.verification?.address_applied ? "Yes" : "No"}</p>
      <p>Parsed Address: ${escapeHtml(
        [parsed.address, parsed.city, parsed.state, parsed.zip].filter(Boolean).join(", ") || "None"
      )}</p>
    </div>
  `;

  await loadProfile();
});

document.querySelectorAll(".validation-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const provider = btn.dataset.provider;
    validationStatusEl.textContent = `Running ${provider}...`;
    validationResultsEl.innerHTML = "";
    const res = await fetch(`/api/profiles/${id}/validation-search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider })
    });
    const json = await res.json();
    if (!res.ok) {
      validationStatusEl.textContent = `Error: ${json.error || "Failed search"}`;
      return;
    }
    validationStatusEl.textContent = `Loaded ${json.count} results from ${provider}`;
    renderValidationResults(json.results || []);
  });
});

document.getElementById("applySelectedBtn").addEventListener("click", () => {
  if (!selectedValidationResult) return;
  const addr = form.querySelector('input[name="address"]');
  const city = form.querySelector('input[name="city"]');
  const state = form.querySelector('input[name="state"]');
  const zip = form.querySelector('input[name="zip"]');
  const employer = form.querySelector('input[name="employer"]');

  if (addr) addr.value = selectedValidationResult.address || addr.value;
  if (city) city.value = selectedValidationResult.city || city.value;
  if (state) state.value = selectedValidationResult.state || state.value;
  if (zip) zip.value = selectedValidationResult.zip || zip.value;
  if (employer) employer.value = selectedValidationResult.employer || employer.value;

  statusEl.textContent = "Selected validation data applied to form. Save updates to persist.";
});

document.getElementById("enrollBtn").addEventListener("click", async () => {
  const res = await fetch(`/api/profiles/${id}/enroll-automation`, { method: "POST" });
  const json = await res.json();
  statusEl.textContent = res.ok ? json.message : `Error: ${json.error || "Failed"}`;
  if (res.ok) loadProfile();
});

loadProfile();
