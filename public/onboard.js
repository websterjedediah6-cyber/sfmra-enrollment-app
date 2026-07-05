const form = document.getElementById("onboardForm");
const statusEl = document.getElementById("status");
const ssnInput = document.getElementById("ssnInput");
const toggleSsnBtn = document.getElementById("toggleSsnBtn");

toggleSsnBtn.addEventListener("click", () => {
  const hidden = ssnInput.type === "password";
  ssnInput.type = hidden ? "text" : "password";
  toggleSsnBtn.textContent = hidden ? "Hide" : "Show";
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  statusEl.textContent = "Saving profile...";
  const data = Object.fromEntries(new FormData(form).entries());

  const res = await fetch("/api/onboard", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });

  const json = await res.json();
  if (!res.ok) {
    statusEl.textContent = `Error: ${json.error || "Failed"}`;
    return;
  }

  statusEl.textContent = "Profile saved successfully. Redirecting...";
  setTimeout(() => {
    window.location.href = `/profile.html?id=${json.id}`;
  }, 700);
});
