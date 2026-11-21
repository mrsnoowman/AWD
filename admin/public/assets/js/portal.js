(() => {
  const tokenKey = "awd_portal_token";
  let token = localStorage.getItem(tokenKey) || "";

  const $ = (id) => document.getElementById(id);
  const show = (el, on) => el.classList.toggle("hidden", !on);

  async function api(path, opts = {}) {
    const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = await fetch(path, { ...opts, headers });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.detail || data.error || r.statusText);
    return data;
  }

  async function loadCaptcha() {
    const c = await api("/api/auth/captcha");
    $("cid").value = c.captcha_id;
    $("captcha-svg").innerHTML = c.svg;
    $("lc").value = "";
  }

  async function boot() {
    if (!token) {
      show($("login"), true); show($("app"), false);
      await loadCaptcha();
      return;
    }
    try {
      const me = await api("/api/portal/me");
      $("shop-name").textContent = me.name || "Toko";
      $("shop-meta").textContent = `${me.panel_host || "-"} · @${me.portal_username || "-"}`;
      show($("login"), false); show($("app"), true);
      await loadRows();
    } catch {
      token = ""; localStorage.removeItem(tokenKey);
      show($("login"), true); show($("app"), false);
      await loadCaptcha();
    }
  }

  async function loadRows() {
    const status = $("filter-status").value;
    const q = status ? `?status=${encodeURIComponent(status)}&limit=150` : "?limit=150";
    const data = await api(`/api/portal/withdrawals${q}`);
    $("rows").innerHTML = (data.items || []).map((w) => {
      const pending = ["pending", "0"].includes(String(w.status));
      return `<tr>
        <td>${esc(w.requested_at || w.first_seen_at || "-")}</td>
        <td>${esc(w.username)}</td>
        <td><strong>${esc(w.amount)}</strong></td>
        <td>${esc(w.bank_code)} · ${esc(w.account_number)}<div class="muted">${esc(w.account_name)}</div></td>
        <td><span class="badge ${pending ? "warn" : "ok"}">${esc(w.status)}</span></td>
        <td class="mono">${esc(w.txid)}</td>
      </tr>`;
    }).join("") || `<tr><td colspan="6" class="muted">Belum ada history withdrawal</td></tr>`;
  }

  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("login-err").textContent = "";
    try {
      const data = await api("/api/portal/login", {
        method: "POST",
        body: JSON.stringify({
          username: $("lu").value,
          password: $("lp").value,
          captcha_id: $("cid").value,
          captcha_code: $("lc").value,
        }),
      });
      token = data.token;
      localStorage.setItem(tokenKey, token);
      await boot();
    } catch (err) {
      $("login-err").textContent = err.message || "Gagal login";
      await loadCaptcha();
    }
  });

  $("captcha-refresh").onclick = () => loadCaptcha();
  $("logout").onclick = async () => {
    try { await api("/api/portal/logout", { method: "POST" }); } catch {}
    token = ""; localStorage.removeItem(tokenKey); boot();
  };
  $("refresh").onclick = () => loadRows();
  $("filter-status").onchange = () => loadRows();

  function esc(v) {
    return String(v ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  boot();
})();
