const params = new URLSearchParams(window.location.search);
const id = params.get("id");
document.getElementById("backProfile").href = `/profile.html?id=${id}`;
const messagesEl = document.getElementById("messages");
const statusEl = document.getElementById("status");
const form = document.getElementById("replyForm");

async function loadInbox() {
  const res = await fetch(`/api/profiles/${id}/inbox`);
  const rows = await res.json();
  if (!res.ok) {
    statusEl.textContent = rows.error || "Failed loading inbox";
    return;
  }

  messagesEl.innerHTML = rows.map(m => `
    <div class="msg">
      <strong>${m.channel.toUpperCase()}</strong> ${m.direction}<br/>
      <small>${m.sender} ➜ ${m.recipient}</small><br/>
      ${m.subject ? `<small><strong>Subject:</strong> ${m.subject}</small><br/>` : ""}
      <small>${m.created_at}</small>
      <p>${m.body}</p>
    </div>
  `).join("") || "<p>No messages yet.</p>";
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(form).entries());
  const res = await fetch(`/api/profiles/${id}/inbox/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
  const json = await res.json();
  statusEl.textContent = res.ok ? "Reply queued/sent (stub)." : `Error: ${json.error || "Failed"}`;
  if (res.ok) {
    form.reset();
    loadInbox();
  }
});

loadInbox();
