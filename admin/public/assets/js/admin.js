(() => {
  const tokenKey = "awd_admin_token";
  let token = localStorage.getItem(tokenKey) || "";
  let bots = [];
  let clients = [];
  let modalMode = null;
  let modalId = null;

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
      show($("login"), true);
      show($("app"), false);
      await loadCaptcha();
      return;
    }
    try {
      await refreshAll();
      show($("login"), false);
      show($("app"), true);
    } catch {
      token = "";
      localStorage.removeItem(tokenKey);
      show($("login"), true);
      show($("app"), false);
      await loadCaptcha();
    }
  }

  async function refreshAll() {
    const [st, b, c] = await Promise.all([
      api("/api/admin/stats"),
      api("/api/admin/bots"),
      api("/api/admin/clients"),
    ]);
    bots = b.items || [];
    clients = c.items || [];
    $("stats").innerHTML = [
      ["Bot", st.bots],
      ["Toko", st.clients],
      ["Aktif", st.clients_active],
      ["History WD", st.withdrawals],
      ["Pending", st.withdrawals_pending],
    ].map(([k, v]) => `<div class="card"><h3>${k}</h3><div class="val">${v}</div></div>`).join("");
    renderClients();
    renderBots();
    renderHistSelect();
  }

  function botName(id) {
    return (bots.find((x) => x.id === id) || {}).name || id || "-";
  }

  function renderClients() {
    $("clients-body").innerHTML = clients.map((c) => `
      <tr>
        <td><strong>${esc(c.name)}</strong><div class="muted mono">${esc(c.id)}</div></td>
        <td>${esc(c.panel_host || "-")}<div class="muted">${esc(c.panel_username || "")}</div></td>
        <td class="mono">${esc(c.portal_username || "-")}</td>
        <td class="hide-sm">${esc(botName(c.bot_id))}</td>
        <td><span class="badge ${c.active ? "ok" : "off"}">${c.active ? "aktif" : "off"}</span></td>
        <td style="white-space:nowrap">
          <button class="btn secondary" data-edit-client="${c.id}">Edit</button>
          <button class="btn secondary" data-creds="${c.id}">Kredensial</button>
        </td>
      </tr>`).join("") || `<tr><td colspan="6" class="muted">Belum ada toko</td></tr>`;
  }

  function renderBots() {
    $("bots-body").innerHTML = bots.map((b) => `
      <tr>
        <td><strong>${esc(b.name)}</strong><div class="muted mono">${esc(b.id)}</div></td>
        <td>@${esc(b.telegram_username || "-")}</td>
        <td class="mono">${esc(b.telegram_token_masked || "***")}</td>
        <td><span class="badge ${b.active ? "ok" : "off"}">${b.active ? "aktif" : "off"}</span></td>
        <td><button class="btn secondary" data-edit-bot="${b.id}">Edit</button></td>
      </tr>`).join("") || `<tr><td colspan="5" class="muted">Belum ada bot</td></tr>`;
  }

  function renderHistSelect() {
    $("hist-client").innerHTML = clients.map((c) =>
      `<option value="${esc(c.id)}">${esc(c.name)}</option>`
    ).join("") || `<option value="">-</option>`;
  }

  async function loadHistory() {
    const id = $("hist-client").value;
    if (!id) { $("hist-body").innerHTML = ""; return; }
    const data = await api(`/api/admin/clients/${id}/withdrawals?limit=100`);
    $("hist-body").innerHTML = (data.items || []).map((w) => `
      <tr>
        <td>${esc(w.requested_at || w.first_seen_at || "-")}</td>
        <td>${esc(w.username)}</td>
        <td>${esc(w.amount)}</td>
        <td>${esc(w.bank_code)} ${esc(w.account_number)}</td>
        <td><span class="badge ${String(w.status)==='pending'||w.status==='0'?'warn':'ok'}">${esc(w.status)}</span></td>
        <td class="mono">${esc(w.txid)}</td>
      </tr>`).join("") || `<tr><td colspan="6" class="muted">Belum ada history</td></tr>`;
  }

  function openModal(title, fieldsHtml, mode, id) {
    modalMode = mode; modalId = id;
    $("modal-title").textContent = title;
    $("modal-body").innerHTML = fieldsHtml;
    $("modal-err").textContent = "";
    $("modal-ok").textContent = "";
    show($("modal"), true);
  }

  function closeModal() { show($("modal"), false); modalMode = null; modalId = null; }

  function field(name, label, value = "", type = "text") {
    return `<div class="field"><label>${label}</label><input name="${name}" type="${type}" value="${esc(value)}" /></div>`;
  }

  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("login-err").textContent = "";
    try {
      const data = await api("/api/auth/login", {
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
  $("logout").onclick = () => { token = ""; localStorage.removeItem(tokenKey); boot(); };

  document.querySelectorAll(".tab").forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      ["clients", "bots", "history"].forEach((t) => show($( `tab-${t}`), btn.dataset.tab === t));
      if (btn.dataset.tab === "history") loadHistory();
    };
  });

  $("btn-new-bot").onclick = () => openModal("Bot baru",
    field("name", "Nama") + field("telegram_token", "Telegram token") + field("telegram_username", "Username bot") + field("notes", "Catatan"),
    "new-bot");

  $("btn-new-client").onclick = () => {
    const botOpts = bots.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join("");
    openModal("Toko baru",
      `<div class="form-grid two">
        ${field("name", "Nama toko")}
        <div class="field"><label>Bot</label><select name="bot_id">${botOpts}</select></div>
        ${field("panel_login_url", "URL panel admin")}
        ${field("panel_username", "User panel")}
        ${field("panel_password", "Password panel", "", "password")}
        ${field("panel_notes", "PIN / notes panel")}
        ${field("telegram_chat_ids", "Chat ID Telegram (pisah koma)")}
        ${field("portal_username", "Username portal (opsional)")}
        ${field("poll_interval_sec", "Poll interval (detik)", "8")}
      </div>`,
      "new-client");
  };

  document.body.addEventListener("click", async (e) => {
    const t = e.target.closest("[data-edit-client],[data-edit-bot],[data-creds]");
    if (!t) return;
    if (t.dataset.editBot) {
      const b = bots.find((x) => x.id === t.dataset.editBot);
      if (!b) return;
      openModal("Edit bot",
        field("name", "Nama", b.name) + field("telegram_token", "Token baru (kosongkan jika tidak ganti)") +
        field("telegram_username", "Username", b.telegram_username || "") +
        `<div class="field"><label>Aktif</label><select name="active"><option value="1" ${b.active?"selected":""}>Ya</option><option value="0" ${!b.active?"selected":""}>Tidak</option></select></div>`,
        "edit-bot", b.id);
    }
    if (t.dataset.editClient) {
      const c = clients.find((x) => x.id === t.dataset.editClient);
      if (!c) return;
      const full = await api(`/api/admin/clients/${c.id}`);
      const botOpts = bots.map((b) => `<option value="${b.id}" ${b.id===full.bot_id?"selected":""}>${esc(b.name)}</option>`).join("");
      openModal("Edit toko",
        `<div class="form-grid two">
          ${field("name", "Nama toko", full.name)}
          <div class="field"><label>Bot</label><select name="bot_id">${botOpts}</select></div>
          ${field("panel_login_url", "URL panel", full.panel_login_url || "")}
          ${field("panel_username", "User panel", full.panel_username || "")}
          ${field("panel_password", "Password panel", full.panel_password || "", "password")}
          ${field("panel_notes", "PIN / notes", full.panel_notes || "")}
          ${field("telegram_chat_ids", "Chat IDs", full.telegram_chat_ids || "")}
          ${field("portal_username", "Username portal", full.portal_username || "")}
          <div class="field"><label>Aktif</label><select name="active"><option value="1" ${full.active?"selected":""}>Ya</option><option value="0" ${!full.active?"selected":""}>Tidak</option></select></div>
        </div>`,
        "edit-client", c.id);
    }
    if (t.dataset.creds) {
      const full = await api(`/api/admin/clients/${t.dataset.creds}`);
      openModal("Kredensial toko",
        `<p class="muted">Simpan CLIENT_ID / KEY untuk worker, dan user portal untuk pemilik toko.</p>
         <div class="field"><label>CLIENT_ID</label><input readonly class="mono" value="${esc(full.id)}" /></div>
         <div class="field"><label>Portal username</label><input readonly class="mono" value="${esc(full.portal_username || "")}" /></div>
         <div class="field"><label>Portal password</label><input readonly class="mono" value="${esc(full.portal_password_plain || "(sudah di-reset / tidak disimpan)")}" /></div>
         <div style="display:flex;gap:8px;flex-wrap:wrap">
           <button type="button" class="btn secondary" id="do-rotate">Rotate CLIENT_KEY</button>
           <button type="button" class="btn secondary" id="do-portal-pw">Reset portal password</button>
         </div>`,
        "creds", full.id);
      $("modal-save").classList.add("hidden");
      setTimeout(() => {
        const rot = $("do-rotate"); const rp = $("do-portal-pw");
        if (rot) rot.onclick = async () => {
          const row = await api(`/api/admin/clients/${full.id}/rotate-key`, { method: "POST" });
          $("modal-ok").textContent = `CLIENT_KEY baru:\n${row.client_key}`;
        };
        if (rp) rp.onclick = async () => {
          const row = await api(`/api/admin/clients/${full.id}/reset-portal-password`, { method: "POST" });
          $("modal-ok").textContent = `Portal password baru:\n${row.portal_password}`;
        };
      }, 0);
      return;
    }
  });

  $("modal-cancel").onclick = () => { $("modal-save").classList.remove("hidden"); closeModal(); };
  $("modal-save").onclick = async () => {
    $("modal-err").textContent = "";
    $("modal-ok").textContent = "";
    const inputs = [...$("modal-body").querySelectorAll("input,select")];
    const body = {};
    inputs.forEach((el) => {
      if (!el.name) return;
      if (el.name === "telegram_token" && !el.value.trim() && modalMode === "edit-bot") return;
      body[el.name] = el.name === "active" ? el.value === "1" : el.value;
      if (el.name === "poll_interval_sec") body[el.name] = Number(el.value || 8);
    });
    try {
      if (modalMode === "new-bot") {
        await api("/api/admin/bots", { method: "POST", body: JSON.stringify(body) });
      } else if (modalMode === "edit-bot") {
        await api(`/api/admin/bots/${modalId}`, { method: "PATCH", body: JSON.stringify(body) });
      } else if (modalMode === "new-client") {
        const row = await api("/api/admin/clients", { method: "POST", body: JSON.stringify(body) });
        $("modal-ok").textContent =
          `Toko dibuat.\nCLIENT_ID=${row.id}\nCLIENT_KEY=${row.client_key}\n` +
          `Portal user=${row.portal_username}\nPortal pass=${row.portal_password}`;
        await refreshAll();
        return;
      } else if (modalMode === "edit-client") {
        await api(`/api/admin/clients/${modalId}`, { method: "PATCH", body: JSON.stringify(body) });
      }
      $("modal-save").classList.remove("hidden");
      closeModal();
      await refreshAll();
    } catch (err) {
      $("modal-err").textContent = err.message || "Gagal simpan";
    }
  };

  $("hist-refresh").onclick = () => loadHistory();
  $("hist-client").onchange = () => loadHistory();

  function esc(v) {
    return String(v ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  boot();
})();
