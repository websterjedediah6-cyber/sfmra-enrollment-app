const HIDE_TEST_STORAGE_KEY = "sfmra.hideTestEntries";

async function loadProfiles() {
  const toggle = document.getElementById("hideTestEntriesToggle");
  const hideTestEntries = !!toggle?.checked;

  const query = hideTestEntries ? "?hide_test_entries=true" : "";
  const res = await fetch(`/api/profiles${query}`);
  const rows = await res.json();

  const tbody = document.querySelector("#profilesTable tbody");
  tbody.innerHTML = "";

  rows.forEach((p) => {
    const tr = document.createElement("tr");
    tr.className = "clickable";
    tr.innerHTML = `
      <td>${p.id}</td>
      <td>${p.first_name} ${p.last_name}</td>
      <td>${p.dob}</td>
      <td>${p.email_alias || ""}</td>
      <td>${p.did_number || ""}</td>
      <td>${p.validation_status}</td>
      <td>${p.enrollment_status}</td>
      <td>${p.updated_at}</td>
    `;
    tr.onclick = () => {
      window.location.href = `/profile.html?id=${p.id}`;
    };
    tbody.appendChild(tr);
  });
}

async function importKnowSuccessOnce() {
  const statusEl = document.getElementById("importStatus");
  const btn = document.getElementById("importKnowBtn");
  if (!statusEl || !btn) return;

  btn.disabled = true;
  statusEl.textContent = "Import in progress...";

  try {
    const res = await fetch("/api/import/know-success", { method: "POST" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Import failed");

    const reasons = data.skipped_reasons
      ? Object.entries(data.skipped_reasons)
          .map(([k, v]) => `${k}:${v}`)
          .join(", ")
      : "none";
    const seen = data.seen ?? "n/a";
    const sample = (data.ingested_names_sample || []).join(" | ") || "none";

    statusEl.textContent =
      `Import complete: seen=${seen}, imported=${data.imported || 0}, skipped=${data.skipped || 0}, errors=${data.errors || 0}. ` +
      `reasons=[${reasons}] ingested_sample=[${sample}]`;
    await loadProfiles();
  } catch (err) {
    statusEl.textContent = `Import failed: ${err.message || err}`;
  } finally {
    btn.disabled = false;
  }
}

async function importCsvOnce() {
  const statusEl = document.getElementById("importStatus");
  const btn = document.getElementById("importCsvBtn");
  const fileInput = document.getElementById("csvFileInput");
  if (!statusEl || !btn || !fileInput) return;

  const file = fileInput.files && fileInput.files[0];
  if (!file) {
    statusEl.textContent = "Please select a CSV file first.";
    return;
  }

  btn.disabled = true;
  statusEl.textContent = "CSV upload in progress...";

  try {
    const csvText = await file.text();
    const res = await fetch("/api/import/csv", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ csv: csvText })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "CSV import failed");

    const reasons = data.skipped_reasons
      ? Object.entries(data.skipped_reasons).map(([k, v]) => `${k}:${v}`).join(", ")
      : "none";

    statusEl.textContent =
      `CSV import complete: seen=${data.seen ?? 0}, imported=${data.imported || 0}, skipped=${data.skipped || 0}, errors=${data.errors || 0}. reasons=[${reasons}]`;
    fileInput.value = "";
    await loadProfiles();
  } catch (err) {
    statusEl.textContent = `CSV import failed: ${err.message || err}`;
  } finally {
    btn.disabled = false;
  }
}

function initImportButton() {
  const btn = document.getElementById("importKnowBtn");
  if (btn) btn.addEventListener("click", importKnowSuccessOnce);

  const csvBtn = document.getElementById("importCsvBtn");
  if (csvBtn) csvBtn.addEventListener("click", importCsvOnce);
}

function initHideTestToggle() {
  const toggle = document.getElementById("hideTestEntriesToggle");
  if (!toggle) return;

  const stored = localStorage.getItem(HIDE_TEST_STORAGE_KEY);
  if (stored === "true") toggle.checked = true;

  toggle.addEventListener("change", async () => {
    localStorage.setItem(HIDE_TEST_STORAGE_KEY, String(toggle.checked));
    await loadProfiles();
  });
}

initImportButton();
initHideTestToggle();
loadProfiles();
