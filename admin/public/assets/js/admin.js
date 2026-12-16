(() => {
  const TOKEN_KEY = "awd_admin_token";
  const THEME_KEY = "awd_theme";
  const SIDEBAR_KEY = "awd_sidebar";

  let token = localStorage.getItem(TOKEN_KEY) || "";
  let bots = [];
  let clients = [];
  let modalMode = null;
  let modalId = null;
  let clientQuery = "";
  let workerQuery = "";
  let workerFilter = "";
  let histRows = [];
  let ppStatus = null;
  const WORKER_ONLINE_MS = 90_000;

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  function lucideCreate() {
    if (window.lucide) window.lucide.createIcons();
  }

  function esc(v) {
    return String(v ?? "").replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
    );
  }

  function toast(msg, type = "ok") {
    const host = $("#toast-host");
    if (!host) return;
    const el = document.createElement("div");
    el.className = `toast toast-${type}`;
    el.innerHTML = `<span class="toast-icon"><i data-lucide="${type === "ok" ? "check-circle-2" : "alert-circle"}"></i></span><span>${esc(msg)}</span>`;
    host.appendChild(el);
    lucideCreate();
    setTimeout(() => el.remove(), 3200);
  }

  let confirmResolver = null;

  function closeConfirm(result) {
    const root = $("#confirm-root");
    if (!root) return;
    root.classList.add("closing");
    setTimeout(() => {
      root.classList.add("hidden");
      root.classList.remove("closing", "awd-confirm--ok", "awd-confirm--danger");
      root.setAttribute("aria-hidden", "true");
      const resolve = confirmResolver;
      confirmResolver = null;
      if (resolve) resolve(!!result);
    }, 160);
  }

  function askConfirm({
    title = "Konfirmasi",
    message = "",
    note = "",
    okLabel = "Ya, lanjut",
    cancelLabel = "Batal",
    variant = "ok",
    icon = "help-circle",
    okIcon = "check",
  } = {}) {
    return new Promise((resolve) => {
      const root = $("#confirm-root");
      if (!root) {
        resolve(false);
        return;
      }
      if (confirmResolver) confirmResolver(false);
      confirmResolver = resolve;
      $("#confirm-title").textContent = title;
      $("#confirm-msg").textContent = message;
      const noteEl = $("#confirm-note");
      noteEl.textContent = note || "";
      noteEl.classList.toggle("hidden", !note);
      $("#confirm-ok-label").textContent = okLabel;
      $("#confirm-cancel").textContent = cancelLabel;
      root.classList.remove("awd-confirm--ok", "awd-confirm--danger", "closing", "hidden");
      root.classList.add(variant === "danger" ? "awd-confirm--danger" : "awd-confirm--ok");
      root.setAttribute("aria-hidden", "false");
      const iconEl = $("#confirm-icon");
      if (iconEl) {
        iconEl.setAttribute("data-lucide", icon);
        iconEl.innerHTML = "";
      }
      const okIconEl = $("#confirm-ok-icon");
      if (okIconEl) {
        okIconEl.setAttribute("data-lucide", okIcon);
        okIconEl.innerHTML = "";
      }
      lucideCreate();
      setTimeout(() => $("#confirm-ok")?.focus(), 40);
    });
  }

  async function api(path, opts = {}) {
    const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = await fetch(path, { ...opts, headers });
    const data = await r.json().catch(() => ({}));
    if (r.status === 401 && token && !path.startsWith("/api/auth/")) {
      dropSession();
      throw new Error("Sesi berakhir, silakan login ulang");
    }
    if (!r.ok) throw new Error(data.detail || data.error || r.statusText || "Request gagal");
    return data;
  }

  let sessionDropping = false;
  function dropSession() {
    if (sessionDropping) return;
    sessionDropping = true;
    token = "";
    localStorage.removeItem(TOKEN_KEY);
    closeTrxModal();
    setAuthed(false);
    loadCaptcha().catch(() => {});
    toast("Sesi berakhir, silakan login ulang", "err");
    setTimeout(() => { sessionDropping = false; }, 1500);
  }

  function setTheme(theme) {
    const dark = theme === "dark";
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem(THEME_KEY, dark ? "dark" : "light");
    $$(".theme-icon-dark").forEach((el) => el.classList.toggle("hidden", !dark));
    $$(".theme-icon-light").forEach((el) => el.classList.toggle("hidden", dark));
  }

  function toggleTheme() {
    setTheme(document.documentElement.classList.contains("dark") ? "light" : "dark");
  }

  function setAuthed(on) {
    document.documentElement.classList.toggle("cb-unauth", !on);
    const login = $("#login-screen");
    if (login) {
      login.classList.toggle("hidden", on);
      login.setAttribute("aria-hidden", on ? "true" : "false");
    }
  }

  function captchaDigits() {
    return $$("#login-captcha-digits .login-captcha-digit");
  }

  function captchaValue() {
    return captchaDigits().map((el) => el.value.replace(/\D/g, "")).join("");
  }

  function clearCaptchaDigits() {
    captchaDigits().forEach((el) => { el.value = ""; });
  }

  async function loadCaptcha() {
    const box = $("#login-captcha-svg");
    const idInp = $("#login-captcha-id");
    try {
      const data = await api("/api/auth/captcha");
      idInp.value = data.captcha_id || "";
      box.innerHTML = data.svg || "";
      clearCaptchaDigits();
      captchaDigits()[0]?.focus();
    } catch {
      box.innerHTML = `<div class="login-captcha-fallback">Gagal memuat captcha</div>`;
    }
    lucideCreate();
  }

  function wireCaptchaDigits() {
    const inputs = captchaDigits();
    inputs.forEach((el, idx) => {
      el.addEventListener("input", () => {
        el.value = el.value.replace(/\D/g, "").slice(0, 1);
        if (el.value && inputs[idx + 1]) inputs[idx + 1].focus();
      });
      el.addEventListener("keydown", (e) => {
        if (e.key === "Backspace" && !el.value && inputs[idx - 1]) inputs[idx - 1].focus();
      });
      el.addEventListener("paste", (e) => {
        const text = (e.clipboardData?.getData("text") || "").replace(/\D/g, "").slice(0, 5);
        if (!text) return;
        e.preventDefault();
        text.split("").forEach((ch, i) => { if (inputs[i]) inputs[i].value = ch; });
        inputs[Math.min(text.length, inputs.length - 1)]?.focus();
      });
    });
  }

  function showSection(name) {
    $$(".section").forEach((s) => s.classList.add("hidden"));
    $(`#section-${name}`)?.classList.remove("hidden");
    $$(".sb-item").forEach((b) => b.classList.toggle("is-on", b.dataset.section === name));
    const titles = {
      clients: ["Toko", "Kelola toko & portal WD"],
      permatapay: ["Saldo", "Saldo transfer H2H"],
      "pp-send": ["Kirim TF", "Transfer manual ke rekening"],
      "pp-history": ["Riwayat TF", "Transaksi & webhook transfer"],
      "pp-deposit": ["Deposit", "Tiket top-up saldo transfer"],
      workers: ["Workers", "Status worker per toko"],
      history: ["History WD", "Riwayat withdraw per toko"],
      howto: ["Cara pakai", "Alur setup AutoWD"],
    };
    const [t, s] = titles[name] || ["AutoWD", ""];
    $("#topbar-title").textContent = t;
    $("#topbar-sub").textContent = s;
    if (name === "history") loadHistory();
    if (name === "workers") renderWorkers();
    if (name === "permatapay") loadPermataPay(true);
    if (name === "pp-history") {
      initPpHistDates();
      loadPpHistory();
      loadPpWebhooks();
    }
    if (name === "pp-send") {
      loadPermataPay(true).then(() => renderSendPage());
    }
    if (name === "pp-deposit") {
      loadPermataPay(true).then(() => renderDepositPage());
      syncDepositPreview();
    }
    document.documentElement.classList.remove("sidebar-open");
    lucideCreate();
  }

  function fmtRp(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return "—";
    return `Rp ${v.toLocaleString("id-ID")}`;
  }

  function maskSecret(v, keep = 2) {
    const s = String(v || "").trim();
    if (!s) return "—";
    if (s.length <= keep) return "•".repeat(Math.max(3, s.length));
    return `${s.slice(0, keep)}${"•".repeat(Math.min(6, Math.max(3, s.length - keep)))}`;
  }

  function ppStatusMeta(st) {
    const s = String(st || "");
    if (s === "ok") return { label: "Terhubung", tone: "ok", icon: "wifi" };
    if (s === "ip_blocked") return { label: "IP diblokir", tone: "warn", icon: "shield-off" };
    if (s === "auth_error") return { label: "Auth gagal", tone: "danger", icon: "key-round" };
    if (s === "not_configured") return { label: "Belum dikonfigurasi", tone: "neutral", icon: "settings-2" };
    if (s === "unreachable") return { label: "Tidak terjangkau", tone: "danger", icon: "unplug" };
    if (s === "error") return { label: "Error", tone: "danger", icon: "alert-circle" };
    return { label: "Menunggu", tone: "neutral", icon: "loader" };
  }

  function ppReadyTone(d) {
    if (d.tf_ready) return { label: "Siap transfer", tone: "ok", icon: "check-circle-2" };
    const meta = ppStatusMeta(d.api_status);
    if (!d.api_ok) return { label: meta.label, tone: meta.tone, icon: meta.icon };
    if (!d.pin_ready) return { label: "PIN belum diisi", tone: "warn", icon: "shield-alert" };
    return { label: "Belum siap", tone: "warn", icon: "alert-circle" };
  }

  function ppActionItems(d) {
    const items = [];
    if (!d.configured) {
      items.push({ title: "Lengkapi kredensial", detail: "Isi USERNAME, APIKEY, dan MEMBER_ID di file .env" });
    }
    if (d.api_status === "ip_blocked") {
      items.push({ title: "Whitelist IP server", detail: "Daftarkan IP public server ini di akun mitra H2H agar saldo bisa dibaca" });
    } else if (d.api_status === "auth_error") {
      items.push({ title: "Perbaiki autentikasi", detail: "Cek ulang USERNAME / APIKEY / MEMBER_ID — tanda tangan tidak cocok" });
    } else if (d.api_status === "unreachable") {
      items.push({ title: "Cek koneksi API", detail: d.message || "Server tidak bisa menghubungi gateway transfer" });
    } else if (d.configured && !d.api_ok && d.api_status !== "idle") {
      items.push({ title: "Saldo belum bisa dibaca", detail: d.hint || d.message || "Refresh atau cek status API" });
    }
    if (d.configured && !d.pin_ready) {
      items.push({ title: "Isi PIN & password", detail: "Tambahkan PERMATAPAY_PIN dan PERMATAPAY_PASSWORD di .env agar transfer jalan" });
    }
    return items;
  }

  function renderPermataPayDash() {
    const host = $("#pp-dash-card");
    if (!host) return;
    const d = ppStatus;
    if (!d) {
      host.innerHTML = `
        <div class="pp-dash-loading">
          <i data-lucide="loader" class="spin"></i>
          <span>Memuat saldo transfer…</span>
        </div>`;
      lucideCreate();
      return;
    }
    const ready = ppReadyTone(d);
    const saldo = d.api_ok && d.saldo != null ? fmtRp(d.saldo) : "Rp —";
    const meta = d.api_ok
      ? `Diperbarui ${fmtAgo(d.checked_at)}`
      : (d.hint || d.message || "Saldo belum tersedia");
    host.innerHTML = `
      <div class="pp-dash pp-dash--kpi">
        <div class="pp-dash-kpi-top">
          <div class="pp-dash-kpi-label">
            <span class="pp-dash-mark"><i data-lucide="wallet"></i></span>
            <span>Saldo Transfer</span>
          </div>
          <div class="pp-dash-trail">
            <span class="pp-pill pp-pill--${ready.tone}"><i data-lucide="${ready.icon}"></i>${esc(ready.label)}</span>
            <div class="pp-dash-actions">
              <button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" id="pp-dash-refresh" title="Refresh">
                <i data-lucide="refresh-cw"></i>
              </button>
              <button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-section-jump="permatapay" title="Detail">
                <i data-lucide="arrow-right"></i>
              </button>
            </div>
          </div>
        </div>
        <div class="pp-dash-saldo">${esc(saldo)}</div>
        <div class="pp-dash-sub">${esc(meta)}</div>
      </div>`;
    lucideCreate();
    $("#pp-dash-refresh")?.addEventListener("click", () => loadPermataPay(true));
  }

  function renderPermataPayPage() {
    const hero = $("#pp-hero");
    const metrics = $("#pp-metrics");
    const actions = $("#pp-actions");
    if (!hero) return;
    const d = ppStatus;
    if (!d) {
      hero.innerHTML = `<div class="pp-hero-loading"><i data-lucide="loader" class="spin"></i><span>Memuat…</span></div>`;
      if (metrics) metrics.innerHTML = "";
      if (actions) { actions.className = "pp-actions-panel hidden"; actions.innerHTML = ""; }
      lucideCreate();
      return;
    }
    const ready = ppReadyTone(d);
    const meta = ppStatusMeta(d.api_status);
    const saldo = d.api_ok && d.saldo != null ? fmtRp(d.saldo) : "Rp —";
    hero.innerHTML = `
      <div class="pp-hero-glow" aria-hidden="true"></div>
      <div class="pp-hero-balance">
        <div class="pp-hero-kicker">Saldo tersedia</div>
        <div class="pp-hero-saldo">${esc(saldo)}</div>
        <div class="pp-hero-foot">
          <span class="pp-pill pp-pill--${ready.tone}"><i data-lucide="${ready.icon}"></i>${esc(ready.label)}</span>
          <span class="pp-hero-meta">Diperbarui ${esc(fmtAgo(d.checked_at))}</span>
        </div>
      </div>`;

    if (metrics) {
      metrics.innerHTML = `
        <article class="pp-metric">
          <div class="pp-metric-label">Koneksi</div>
          <div class="pp-metric-value pp-metric-value--${meta.tone}">${esc(meta.label)}</div>
        </article>
        <article class="pp-metric">
          <div class="pp-metric-label">Transfer Auto WD</div>
          <div class="pp-metric-value pp-metric-value--${d.tf_ready ? "ok" : "warn"}">${d.tf_ready ? "Aktif" : "Belum aktif"}</div>
        </article>
        <article class="pp-metric">
          <div class="pp-metric-label">Kredensial</div>
          <div class="pp-metric-value pp-metric-value--${d.configured ? "ok" : "warn"}">${d.configured ? "Terkonfigurasi" : "Belum dikonfigurasi"}</div>
        </article>`;
    }

    if (actions) {
      const items = ppActionItems(d);
      if (items.length) {
        actions.className = "pp-actions-panel";
        actions.innerHTML = `
          <div class="pp-actions-head">
            <i data-lucide="list-checks"></i>
            <div>
              <h2>Perlu ditindaklanjuti</h2>
              <p>Selesaikan agar saldo terbaca dan transfer Auto WD berjalan.</p>
            </div>
          </div>
          <ol class="pp-actions-list">
            ${items.map((it) => `<li><div><strong>${esc(it.title)}</strong><span>${esc(it.detail)}</span></div></li>`).join("")}
          </ol>`;
      } else {
        actions.className = "pp-actions-panel pp-actions-panel--ok";
        actions.innerHTML = `
          <div class="pp-actions-head">
            <i data-lucide="check-circle-2"></i>
            <div>
              <h2>Semua siap</h2>
              <p>Saldo terbaca dan transfer Auto WD dapat berjalan otomatis.</p>
            </div>
          </div>`;
      }
    }

    const wh = $("#pp-webhook-url");
    if (wh) wh.textContent = `${location.origin}${d.webhook_path || "/api/h2h/webhook"}`;
    lucideCreate();
  }

  async function loadPermataPay(refresh = true) {
    try {
      ppStatus = await api(`/api/admin/permatapay?refresh=${refresh ? 1 : 0}`);
    } catch (e) {
      ppStatus = {
        configured: false,
        api_ok: false,
        api_status: "error",
        message: e.message || "Gagal muat status",
        checked_at: new Date().toISOString(),
      };
    }
    renderPermataPayDash();
    renderPermataPayPage();
    if ($("#pp-dep-saldo")) renderDepositPage();
    if ($("#pp-send-saldo")) renderSendPage();
  }

  function isoDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function initPpHistDates() {
    const from = $("#pp-hist-from");
    const to = $("#pp-hist-to");
    if (!from || !to) return;
    if (!to.value) to.value = isoDate(new Date());
    if (!from.value) {
      const d = new Date();
      d.setDate(d.getDate() - 7);
      from.value = isoDate(d);
    }
  }

  function ppStatusLabel(st) {
    const n = Number(st);
    const map = {
      20: ["Sukses", "ok"],
      40: ["Gagal", "danger"],
      43: ["Saldo kurang", "warn"],
      45: ["Stok kosong", "warn"],
      46: ["Double", "warn"],
      47: ["Gangguan", "danger"],
      50: ["Dibatalkan", "danger"],
      52: ["Tujuan salah", "danger"],
      55: ["Timeout", "warn"],
      0: ["Antre", "neutral"],
      1: ["Diproses", "neutral"],
      2: ["Menunggu", "neutral"],
      200: ["Proses ulang", "neutral"],
    };
    return map[n] || [`Status ${st ?? "—"}`, "neutral"];
  }

  function ppProductLabel(code) {
    const c = String(code || "").toUpperCase();
    if (!c) return "—";
    const opt = Array.isArray(ppStatus?.product_options)
      ? ppStatus.product_options.find((o) => o.code === c)
      : null;
    return opt?.label || c;
  }

  function ppNow() {
    return new Date().toLocaleString("id-ID", {
      day: "2-digit", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
  }

  // ID tampilan profesional: TRX-2026-000075 (angka asli tetap dipakai untuk GetTrx)
  function ppDisplayTrxId(id, when) {
    const raw = String(id ?? "").trim();
    if (!/^\d+$/.test(raw)) return raw;
    const m = String(when || "").match(/^(\d{4})-/);
    const year = m ? m[1] : String(new Date().getFullYear());
    return `TRX-${year}-${raw.padStart(6, "0")}`;
  }

  function ppRawTrxId(input) {
    const s = String(input || "").trim();
    const m = s.match(/^TRX-\d{4}-(\d+)$/i);
    if (m) return String(parseInt(m[1], 10));
    return s.replace(/^#/, "");
  }

  function ppCopyChip(value, name) {
    const v = String(value ?? "");
    if (!v) return "";
    const long = v.length > 26 ? " pp-trx-id--long" : "";
    return `<button type="button" class="pp-trx-id${long}" data-copy-val="${esc(v)}" data-copy-name="${esc(name)}" title="Salin ${esc(name)}"><span>${esc(v)}</span><i data-lucide="copy"></i></button>`;
  }

  function ppRowsHtml(rows) {
    // Judul bagian ditampilkan hanya jika ada baris berisi setelahnya
    const parts = [];
    let pendingHeading = "";
    (rows || []).forEach((r) => {
      if (!r) return;
      if (r.heading) {
        pendingHeading = r.heading;
        return;
      }
      if (!r.html) return;
      if (pendingHeading) {
        parts.push(`<div class="pp-receipt-heading">${esc(pendingHeading)}</div>`);
        pendingHeading = "";
      }
      parts.push(`<div class="pp-receipt-row"><dt>${esc(r.label)}</dt><dd>${r.html}</dd></div>`);
    });
    return parts.join("");
  }

  function ppParseDepositInstruction(raw) {
    const text = String(raw || "").replace(/\s+/g, " ").trim();
    const amt = text.match(/Rp\.?\s*([\d][\d.]*(?:,\d+)?)/i);
    const rek = text.match(/Rek\.?\s+([A-Za-z0-9]+)\s+(\d{5,20})/i);
    const name = text.match(/\b(?:an\.?|a\/n)\s+([A-Za-z][A-Za-z0-9\s.'-]{0,60}?)(?=\s+Sebelum|\s*$|\s*\()/i);
    return {
      amountText: amt ? `Rp ${amt[1]}` : "",
      bank: rek ? String(rek[1] || "").toUpperCase() : "",
      account: rek ? String(rek[2] || "") : "",
      name: name ? String(name[1] || "").trim() : "",
    };
  }

  function ppHighlightDepositMsg(raw) {
    let s = esc(String(raw || "").trim());
    if (!s || s === "—") return s || "—";
    s = s.replace(/(Rp\.?\s*[\d][\d.]*(?:,\d+)?)/gi, '<strong class="pp-dep-hl pp-dep-hl--amt">$1</strong>');
    s = s.replace(/\b(Rek\.?\s+)([A-Za-z0-9]+)\s+(\d{5,20})\b/gi,
      '$1<strong class="pp-dep-hl pp-dep-hl--bank">$2</strong> <strong class="pp-dep-hl pp-dep-hl--rek">$3</strong>');
    s = s.replace(/\b(an\.?|a\/n)\s+([A-Za-z][A-Za-z0-9\s.'-]{0,60}?)(?=\s+Sebelum|\s*$|\s*\()/gi,
      '$1 <strong class="pp-dep-hl pp-dep-hl--name">$2</strong>');
    s = s.replace(/(\(HRS\s*SAMA\))/gi, '<strong class="pp-dep-hl pp-dep-hl--warn">$1</strong>');
    return s;
  }

  function ppDepositInstrSummary(message, existing = []) {
    const instr = ppParseDepositInstruction(message);
    const rows = [...existing];
    if (instr.amountText) {
      rows.push({
        label: "Nominal TF",
        html: `<strong class="pp-dep-hl pp-dep-hl--amt">${esc(instr.amountText)}</strong> <span class="pp-dep-hl-hint">harus sama</span>`,
      });
    }
    if (instr.bank || instr.account) {
      rows.push({
        label: "Rekening",
        html: [
          instr.bank ? `<strong class="pp-dep-hl pp-dep-hl--bank">${esc(instr.bank)}</strong>` : "",
          instr.account ? ppCopyChip(instr.account, "No. rekening") : "",
        ].filter(Boolean).join(" "),
      });
    }
    if (instr.name) {
      rows.push({
        label: "a/n",
        html: `<strong class="pp-dep-hl pp-dep-hl--name">${esc(instr.name)}</strong>`,
      });
    }
    return rows;
  }

  // summary = baris ringkas (selalu tampil); rows = rincian (buka/tutup)
  function ppReceiptHtml({ tone = "neutral", icon = "info", title, subtitle = "", amount = null, summary = [], rows = [], message = "", messageLabel = "Pesan sistem", messageInDetails = false, detailLabel = "Lihat detail", actions = "" }) {
    const summaryHtml = ppRowsHtml(summary);
    const detailHtml = ppRowsHtml(rows);
    const noteHtml = message ? `<div class="pp-receipt-note"><span class="pp-receipt-note-label">${esc(messageLabel)}</span>${ppHighlightDepositMsg(message)}</div>` : "";
    const moreInner = `${detailHtml ? `<dl class="pp-receipt-rows pp-receipt-rows--more">${detailHtml}</dl>` : ""}${messageInDetails ? noteHtml : ""}`;
    const hasMore = !!moreInner.trim();
    return `
      <div class="pp-receipt pp-receipt--${tone}">
        <div class="pp-receipt-hero">
          <div class="pp-receipt-badge"><i data-lucide="${icon}"></i></div>
          <div class="pp-receipt-title">${esc(title)}</div>
          ${subtitle ? `<div class="pp-receipt-sub">${esc(subtitle)}</div>` : ""}
          ${amount != null ? `<div class="pp-receipt-amount">${esc(fmtRp(amount))}</div>` : ""}
        </div>
        <div class="pp-receipt-tear" aria-hidden="true"></div>
        ${summaryHtml ? `<dl class="pp-receipt-rows">${summaryHtml}</dl>` : ""}
        ${messageInDetails ? "" : noteHtml}
        ${hasMore ? `
          <button type="button" class="pp-receipt-toggle" data-pp-toggle aria-expanded="false" data-label-open="${esc(detailLabel)}" data-label-close="Sembunyikan detail">
            <span>${esc(detailLabel)}</span><i data-lucide="chevron-down"></i>
          </button>
          <div class="pp-receipt-more"><div class="pp-receipt-more-inner">${moreInner}</div></div>` : ""}
        ${actions ? `<div class="pp-receipt-actions">${actions}</div>` : ""}
      </div>`;
  }

  function ppTransferReceipt({ data = null, err = null, product = "", dest = "", amount = 0 }) {
    const st = Number(data?.status);
    let tone = "danger";
    let icon = "x-circle";
    let title = "Transfer Gagal";
    if (!err && st === 20) {
      tone = "ok"; icon = "check-circle-2"; title = "Transfer Berhasil";
    } else if (!err && [0, 1, 2, 200].includes(st)) {
      tone = "warn"; icon = "clock"; title = "Transfer Diproses";
    }
    const subtitle = err ? "Transfer tidak diproses" : (data?.status_desc || ppStatusLabel(st)[0]);
    const trxid = data?.trxid ? String(data.trxid) : "";
    const actions = [
      trxid
        ? `<button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-pp-trx="${esc(trxid)}" data-section-jump="pp-history"><i data-lucide="scan-search"></i><span>Cek status</span></button>`
        : "",
      `<button type="button" class="ptb-btn ptb-btn-primary ptb-btn-sm" id="pp-send-again"><i data-lucide="rotate-ccw"></i><span>${err ? "Coba lagi" : "Transfer lagi"}</span></button>`,
    ].join("");
    return ppReceiptHtml({
      tone, icon, title, subtitle, amount,
      summary: [
        { label: "Tujuan", html: `<span class="pp-receipt-dest">${esc(ppProductLabel(product))}</span><span class="mono">${esc(dest)}</span>` },
        { label: "TrxID", html: ppCopyChip(ppDisplayTrxId(trxid), "TrxID") },
      ],
      rows: [
        { label: "Ref ID", html: ppCopyChip(data?.refid, "Ref ID") },
        { label: "Serial number", html: data?.sn ? `<span class="mono">${esc(data.sn)}</span>` : "" },
        { label: "Waktu", html: esc(ppNow()) },
      ],
      messageInDetails: !err && tone === "ok",
      message: err ? (err.message || "Transfer gagal") : (data?.message || ""),
      actions,
    });
  }

  function maskDest(v) {
    const s = String(v || "").replace(/\D/g, "");
    if (s.length < 6) return s || "—";
    return `${s.slice(0, 3)}…${s.slice(-3)}`;
  }

  async function loadPpHistory() {
    const tbody = $("#pp-hist-tbody");
    const foot = $("#pp-hist-foot");
    const count = $("#pp-hist-count");
    if (!tbody) return;
    initPpHistDates();
    const from = $("#pp-hist-from")?.value || "";
    const to = $("#pp-hist-to")?.value || "";
    const limit = $("#pp-hist-limit")?.value || "50";
    tbody.innerHTML = `<tr><td colspan="7" class="ptb-empty">Memuat riwayat…</td></tr>`;
    try {
      const q = new URLSearchParams({ tgl_awal: from, tgl_akhir: to, limit: String(limit) });
      const data = await api(`/api/admin/permatapay/history?${q}`);
      if (!data.ok && data.error) throw new Error(data.error);
      const items = Array.isArray(data.items) ? data.items : [];
      if (count) count.textContent = String(items.length);
      if (!items.length) {
        tbody.innerHTML = `<tr><td colspan="7" class="ptb-empty">Tidak ada transaksi di rentang ini</td></tr>`;
        if (foot) foot.textContent = data.error ? esc(data.error) : "0 transaksi";
        return;
      }
      tbody.innerHTML = items.map((it) => {
        const [label, tone] = ppStatusLabel(it.status);
        const kode = String(it.kode ?? it.trxid ?? "—");
        const harga = it.harga != null ? fmtRp(it.harga) : (it.qty != null ? fmtRp(it.qty) : "—");
        const whenRaw = String(it.tgl_entri || it.timestamp || "").replace("T", " ").slice(0, 19);
        const tgl = whenRaw.slice(0, 10) || "—";
        const jam = whenRaw.slice(11, 19) || "";
        const prodCode = String(it.kode_produk || it.product || "");
        const prodLabel = ppProductLabel(prodCode);
        return `<tr>
          <td class="pp-hist-when">
            <div class="pp-hist-date">${esc(tgl)}</div>
            <div class="pp-hist-time">${esc(jam)}</div>
          </td>
          <td>
            <button type="button" class="pp-trx-id" data-copy-val="${esc(ppDisplayTrxId(kode, it.tgl_entri))}" data-copy-name="TrxID" title="Salin TrxID">
              <span>${esc(ppDisplayTrxId(kode, it.tgl_entri))}</span><i data-lucide="copy"></i>
            </button>
          </td>
          <td>
            <div class="pp-prod">
              <strong>${esc(prodLabel)}</strong>
              ${prodLabel !== prodCode && prodCode ? `<small>${esc(prodCode)}</small>` : ""}
            </div>
          </td>
          <td><span class="pp-dest" title="${esc(it.tujuan || "")}">${esc(maskDest(it.tujuan))}</span></td>
          <td class="pp-num">${esc(harga)}</td>
          <td><span class="pp-pill pp-pill--${tone}">${esc(it.statusDesc || it.status_desc || label)}</span></td>
          <td class="th-actions">
            <button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-pp-trx="${esc(kode)}" title="Lihat detail">
              <i data-lucide="eye"></i>
            </button>
          </td>
        </tr>`;
      }).join("");
      if (foot) foot.textContent = `Menampilkan ${items.length} transaksi (${from} – ${to})`;
      lucideCreate();
    } catch (e) {
      tbody.innerHTML = `<tr><td colspan="7" class="ptb-empty">${esc(e.message || "Gagal muat riwayat")}</td></tr>`;
      if (foot) foot.textContent = "Gagal";
      if (count) count.textContent = "0";
    }
  }

  function openTrxModal(html) {
    const root = $("#trx-modal");
    const body = $("#trx-modal-body");
    if (!root || !body) return;
    body.innerHTML = html;
    root.classList.remove("hidden", "closing");
    root.setAttribute("aria-hidden", "false");
    lucideCreate();
  }

  function closeTrxModal() {
    const root = $("#trx-modal");
    if (!root || root.classList.contains("hidden")) return;
    root.classList.add("closing");
    setTimeout(() => {
      root.classList.add("hidden");
      root.classList.remove("closing");
      root.setAttribute("aria-hidden", "true");
    }, 160);
  }

  document.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pp-toggle]");
    if (!btn) return;
    const receipt = btn.closest(".pp-receipt");
    if (!receipt) return;
    const open = receipt.classList.toggle("is-expanded");
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    const label = btn.querySelector("span");
    if (label) label.textContent = open ? btn.dataset.labelClose : btn.dataset.labelOpen;
  });

  // SN dari gateway bisa berupa "NAMA:xxx/NOMINAL:12000/IDT:2026..." → pecah jadi field
  function ppParseSn(sn) {
    const out = { name: "", nominal: null, idt: "", extra: [] };
    String(sn || "").split("/").forEach((part) => {
      const i = part.indexOf(":");
      if (i < 0) return;
      const k = part.slice(0, i).trim().toUpperCase();
      const v = part.slice(i + 1).trim();
      if (!v) return;
      if (k === "NAMA") out.name = v;
      else if (k === "NOMINAL") out.nominal = Number(v.replace(/\D/g, "")) || null;
      else if (k === "IDT") out.idt = v;
      else out.extra.push([k, v]);
    });
    return out;
  }

  function ppFmtWhen(raw) {
    const s = String(raw || "").replace("T", " ").slice(0, 19);
    if (!s) return "";
    const d = new Date(s.replace(" ", "T"));
    if (Number.isNaN(d.getTime())) return s;
    return d.toLocaleString("id-ID", {
      day: "2-digit", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
  }

  async function lookupPpTrx(trxid, { toastOk = false } = {}) {
    const id = ppRawTrxId(trxid);
    if (!id) return;
    if ($("#pp-trx-id")) $("#pp-trx-id").value = ppDisplayTrxId(id);
    $("#pp-trx-result")?.classList.add("hidden");
    openTrxModal(
      `<div class="pp-trx-modal-loading"><span class="pp-spinner"></span><strong>Memuat transaksi…</strong><small>${esc(ppDisplayTrxId(id))}</small></div>`
    );
    try {
      const data = await api(`/api/admin/permatapay/trx/${encodeURIComponent(id)}`);
      if (!data.ok && data.error) throw new Error(data.error);
      const it = data.item || {};
      const [label] = ppStatusLabel(it.status);
      const st = Number(it.status);
      let tone = "danger";
      let icon = "x-circle";
      let title = "Transaksi Gagal";
      if (st === 20) {
        tone = "ok"; icon = "check-circle-2"; title = "Transaksi Berhasil";
      } else if ([0, 1, 2, 200].includes(st)) {
        tone = "warn"; icon = "clock"; title = "Transaksi Diproses";
      }
      const statusText = it.statusDesc || it.status_desc || label;
      const displayId = ppDisplayTrxId(it.kode ?? id, it.tgl_entri);
      const refId = String(it.ref_id || it.refid || "");
      const when = ppFmtWhen(it.tgl_entri);
      const prodCode = String(it.kode_produk || "");
      const prodLabel = ppProductLabel(prodCode);
      const total = it.harga != null ? Number(it.harga) : null;
      const sn = ppParseSn(it.sn);
      const hasParsed = !!(sn.name || sn.nominal || sn.idt);
      const nominal = sn.nominal || total;
      const fee = sn.nominal && total != null && total > sn.nominal ? total - sn.nominal : null;

      const summary = [
        { label: "TrxID", html: ppCopyChip(displayId, "TrxID") },
        { label: "Layanan", html: `<span class="pp-receipt-dest">${esc(prodLabel)}</span>${it.tujuan ? `<span class="mono">${esc(it.tujuan)}</span>` : ""}` },
        { label: "Waktu", html: when ? esc(when) : "" },
      ];
      const rows = [
        { heading: "Rincian transaksi" },
        { label: "Ref ID", html: ppCopyChip(refId, "Ref ID") },
        { label: "Kode produk", html: prodLabel !== prodCode && prodCode ? `<span class="mono">${esc(prodCode)}</span>` : "" },
        { heading: "Penerima" },
        { label: "Nama", html: sn.name ? esc(sn.name) : "" },
        { heading: "Pembayaran" },
        { label: "Nominal transfer", html: nominal != null ? esc(fmtRp(nominal)) : "" },
        { label: "Biaya layanan", html: fee != null ? esc(fmtRp(fee)) : "" },
        { label: "Total terpotong saldo", html: total != null ? `<strong>${esc(fmtRp(total))}</strong>` : "" },
      ];
      if (sn.idt) {
        rows.push({ heading: "Bukti dari bank" });
        rows.push({ label: "ID transaksi bank", html: ppCopyChip(sn.idt, "ID bank") });
      }
      sn.extra.forEach(([k, v]) => rows.push({ label: k, html: `<span class="mono">${esc(v)}</span>` }));
      if (!hasParsed && it.sn) {
        rows.push({ heading: "Bukti dari bank" });
        rows.push({ label: "Serial number", html: `<span class="mono">${esc(it.sn)}</span>` });
      }

      const copyText = [
        "BUKTI TRANSAKSI",
        `Status      : ${statusText}`,
        `TrxID       : ${displayId}`,
        refId ? `Ref ID      : ${refId}` : "",
        when ? `Waktu       : ${when}` : "",
        `Layanan     : ${prodLabel}`,
        sn.name ? `Penerima    : ${sn.name}` : "",
        `Tujuan      : ${it.tujuan || "-"}`,
        nominal != null ? `Nominal     : ${fmtRp(nominal)}` : "",
        fee != null ? `Biaya       : ${fmtRp(fee)}` : "",
        total != null ? `Total       : ${fmtRp(total)}` : "",
        sn.idt ? `ID Bank     : ${sn.idt}` : "",
      ].filter(Boolean).join("\n");

      openTrxModal(ppReceiptHtml({
        tone,
        icon,
        title,
        subtitle: statusText,
        amount: nominal,
        summary,
        rows,
        actions: `
          <button type="button" class="ptb-btn ptb-btn-primary ptb-btn-sm" data-copy-val="${esc(copyText)}" data-copy-name="Bukti transaksi"><i data-lucide="copy"></i><span>Salin bukti</span></button>
          <button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-pp-trx="${esc(id)}"><i data-lucide="refresh-cw"></i><span>Cek ulang</span></button>
          <button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-trx-close><i data-lucide="x"></i><span>Tutup</span></button>`,
      }));
      if (toastOk) toast(`${displayId}: ${statusText}`);
    } catch (e) {
      openTrxModal(ppReceiptHtml({
        tone: "danger",
        icon: "x-circle",
        title: "Transaksi Tidak Ditemukan",
        subtitle: ppDisplayTrxId(id),
        message: e.message || "Gagal cek transaksi",
        messageLabel: "Keterangan",
        actions: `<button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-trx-close><i data-lucide="x"></i><span>Tutup</span></button>`,
      }));
      toast(e.message || "Gagal cek transaksi", "err");
    }
  }

  async function loadPpWebhooks() {
    const tbody = $("#pp-wh-tbody");
    const count = $("#pp-wh-count");
    if (!tbody) return;
    try {
      const data = await api("/api/admin/permatapay/webhooks?limit=50");
      const items = Array.isArray(data.items) ? data.items : [];
      if (count) count.textContent = String(items.length);
      if (!items.length) {
        tbody.innerHTML = `<tr><td colspan="6" class="ptb-empty">Belum ada webhook masuk</td></tr>`;
        return;
      }
      tbody.innerHTML = items.map((it) => {
        const [label, tone] = ppStatusLabel(it.status);
        return `<tr>
          <td>${esc(String(it.created_at || "").replace("T", " ").slice(0, 19))}</td>
          <td>${esc(it.event || "—")}</td>
          <td><code>${esc(it.refid || "—")}</code></td>
          <td><code>${esc(it.trxid ? ppDisplayTrxId(it.trxid, it.created_at) : "—")}</code></td>
          <td><span class="pp-pill pp-pill--${tone}">${esc(it.status_desc || label)}</span></td>
          <td class="pp-wh-msg" title="${esc(it.message || "")}">${esc((it.message || "—").slice(0, 80))}</td>
        </tr>`;
      }).join("");
    } catch (e) {
      tbody.innerHTML = `<tr><td colspan="6" class="ptb-empty">${esc(e.message || "Gagal muat webhook")}</td></tr>`;
      if (count) count.textContent = "0";
    }
  }

  function botName(id) {
    return (bots.find((x) => x.id === id) || {}).name || "—";
  }

  function fmtAgo(iso) {
    if (!iso) return "Belum pernah";
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return String(iso);
    const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (sec < 60) return `${sec}s lalu`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m lalu`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}j lalu`;
    return `${Math.floor(sec / 86400)}h lalu`;
  }

  function workerStatus(c) {
    if (!c.active) {
      return { kind: "disabled", label: "Nonaktif", badge: "badge-danger", icon: "circle-off" };
    }
    const procOn = !!(c.worker && c.worker.active);
    const t = Date.parse(c.last_seen_at || "");
    const hbOn = !Number.isNaN(t) && Date.now() - t <= WORKER_ONLINE_MS;
    if (procOn || hbOn) {
      return { kind: "online", label: "Online", badge: "badge-ok", icon: "wifi" };
    }
    return { kind: "offline", label: "Offline", badge: "badge-warn", icon: "wifi-off" };
  }

  function renderKpis(st) {
    const items = [
      { label: "Total WD", value: st.withdrawals || 0, icon: "layers", tone: "neutral", hint: "Semua transaksi" },
      { label: "Pending", value: st.withdrawals_pending || 0, icon: "clock", tone: "warn", hint: "Menunggu proses" },
      { label: "Approved", value: st.withdrawals_approved || 0, icon: "circle-check", tone: "ok", hint: "Sudah disetujui" },
      { label: "Rejected", value: st.withdrawals_rejected || 0, icon: "circle-x", tone: "danger", hint: "Ditolak" },
      {
        label: "Nominal approve",
        value: st.withdrawals_approved_amount || 0,
        icon: "banknote",
        tone: "money",
        hint: "Total disetujui",
        money: true,
      },
    ];
    $("#kpi-row").innerHTML = items.map((it) => `
      <article class="portal-stat portal-stat--${it.tone}">
        <div class="portal-stat-top">
          <div>
            <div class="portal-stat-label">${it.label}</div>
            <div class="portal-stat-value">${Number(it.value).toLocaleString("id-ID")}</div>
          </div>
          <span class="portal-stat-icon"><i data-lucide="${it.icon}"></i></span>
        </div>
        <div class="portal-stat-hint">${it.hint}</div>
      </article>`).join("");
  }

  function filteredClients() {
    const q = clientQuery.trim().toLowerCase();
    if (!q) return clients;
    return clients.filter((c) =>
      [c.name, c.id, c.panel_host, c.panel_username, c.portal_username, botName(c.bot_id)]
        .join(" ").toLowerCase().includes(q)
    );
  }

  function filteredWorkers() {
    const q = workerQuery.trim().toLowerCase();
    return clients.filter((c) => {
      const st = workerStatus(c);
      if (workerFilter && st.kind !== workerFilter) return false;
      if (!q) return true;
      return [c.name, c.id, c.panel_host, c.last_device, c.portal_username]
        .join(" ").toLowerCase().includes(q);
    });
  }

  function renderClients() {
    const rows = filteredClients();
    $("#clients-count").textContent = String(rows.length);
    $("#clients-foot").textContent = `Menampilkan ${rows.length} data`;
    $("#clients-tbody").innerHTML = rows.map((c) => {
      const w = workerStatus(c);
      return `
      <tr>
        <td>
          <div class="font-semibold">${esc(c.name)}</div>
          <div class="text-xs text-faint mono">${esc(c.id)}</div>
        </td>
        <td>
          <div>${esc(c.panel_host || "—")}</div>
          <div class="text-xs text-faint">${esc(c.panel_username || "")}</div>
        </td>
        <td class="mono">${esc(c.portal_username || "—")}</td>
        <td>
          <span class="badge ${w.badge} badge-with-icon">
            <i data-lucide="${w.icon}"></i>
            <span>${w.label}</span>
          </span>
        </td>
        <td>
          <span class="badge ${c.active ? "badge-ok" : "badge-danger"} badge-with-icon">
            <i data-lucide="${c.active ? "check-circle-2" : "circle-off"}"></i>
            <span>${c.active ? "AKTIF" : "OFF"}</span>
          </span>
        </td>
        <td class="td-actions">
          <button class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-edit-client="${esc(c.id)}" title="Edit toko"><i data-lucide="pencil"></i></button>
        </td>
      </tr>`;
    }).join("") || `<tr><td colspan="6" class="text-faint">Belum ada toko</td></tr>`;
    lucideCreate();
  }

  function renderWorkers() {
    const online = clients.filter((c) => workerStatus(c).kind === "online").length;
    const offline = clients.filter((c) => workerStatus(c).kind === "offline").length;
    const disabled = clients.filter((c) => workerStatus(c).kind === "disabled").length;
    const cards = [
      { label: "Total worker", value: clients.length, icon: "cpu", tone: "neutral", hint: "1 worker per toko" },
      { label: "Online", value: online, icon: "wifi", tone: "ok", hint: "Heartbeat ≤ 90 detik" },
      { label: "Offline", value: offline, icon: "wifi-off", tone: "warn", hint: "Tidak ada heartbeat" },
      { label: "Nonaktif", value: disabled, icon: "circle-off", tone: "danger", hint: "Toko dimatikan" },
      { label: "Toko aktif", value: clients.filter((c) => c.active).length, icon: "store", tone: "money", hint: "Siap dijalankan" },
    ];
    const kpi = $("#workers-kpi");
    if (kpi) {
      kpi.innerHTML = cards.map((it) => `
        <article class="portal-stat portal-stat--${it.tone}">
          <div class="portal-stat-top">
            <div>
              <div class="portal-stat-label">${it.label}</div>
              <div class="portal-stat-value">${Number(it.value).toLocaleString("id-ID")}</div>
            </div>
            <span class="portal-stat-icon"><i data-lucide="${it.icon}"></i></span>
          </div>
          <div class="portal-stat-hint">${it.hint}</div>
        </article>`).join("");
    }

    const rows = filteredWorkers();
    $("#workers-count").textContent = String(rows.length);
    $("#workers-foot").textContent = `Menampilkan ${rows.length} data · Online ${online} · Offline ${offline}`;
    $("#workers-tbody").innerHTML = rows.map((c) => {
      const w = workerStatus(c);
      return `<tr>
        <td>
          <div class="font-semibold">${esc(c.name)}</div>
          <div class="text-xs text-faint mono">${esc(c.id)}</div>
        </td>
        <td>
          <div>${esc(c.panel_host || "—")}</div>
          <div class="text-xs text-faint">${esc(c.panel_username || "")}</div>
        </td>
        <td class="mono">${esc(c.last_device || c.device_name || "—")}</td>
        <td>${esc(fmtAgo(c.last_seen_at))}</td>
        <td>
          <span class="badge ${w.badge} badge-with-icon">
            <i data-lucide="${w.icon}"></i>
            <span>${w.label}</span>
          </span>
        </td>
        <td class="td-actions">
          ${w.kind === "online"
            ? `<button class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-worker-stop="${esc(c.id)}" title="Stop worker"><i data-lucide="square"></i></button>`
            : `<button class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-worker-start="${esc(c.id)}" title="Start worker"><i data-lucide="play"></i></button>`}
          <button class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-worker-restart="${esc(c.id)}" title="Restart worker"><i data-lucide="refresh-cw"></i></button>
          <button class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-edit-client="${esc(c.id)}" title="Edit toko"><i data-lucide="pencil"></i></button>
        </td>
      </tr>`;
    }).join("") || `<tr><td colspan="6" class="text-faint">Belum ada worker / toko</td></tr>`;
    lucideCreate();
  }

  function renderHistSelect() {
    const sel = $("#hist-client");
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = clients.map((c) =>
      `<option value="${esc(c.id)}">${esc(c.name)}</option>`
    ).join("") || `<option value="">— pilih toko —</option>`;
    if (cur) sel.value = cur;
  }

  function statusKind(raw) {
    const s = String(raw ?? "").trim().toLowerCase();
    if (s === "1" || s === "approved" || s === "approve" || s === "ok") return "approved";
    if (s === "2" || s === "3" || s === "rejected" || s === "reject") return "rejected";
    if (s === "processing" || s === "queued") return "processing";
    if (s === "0" || s === "pending" || s === "" || s === "null") return "pending";
    return "other";
  }

  function statusMeta(raw) {
    const kind = statusKind(raw);
    if (kind === "approved") return { kind, label: "Approved", badge: "badge-ok", icon: "circle-check" };
    if (kind === "rejected") return { kind, label: "Rejected", badge: "badge-danger", icon: "circle-x" };
    if (kind === "processing") return { kind, label: "Diproses", badge: "badge-info", icon: "loader" };
    if (kind === "pending") return { kind, label: "Pending", badge: "badge-warn", icon: "clock" };
    return { kind, label: String(raw || "—"), badge: "badge-info", icon: "info" };
  }

  function parseAmount(v) {
    const n = Number(String(v ?? "").replace(/[^\d.-]/g, ""));
    return Number.isFinite(n) ? n : 0;
  }

  function fmtAmount(v) {
    return parseAmount(v).toLocaleString("id-ID");
  }

  function fmtTime(v) {
    if (!v) return "—";
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return String(v);
    return d.toLocaleString("id-ID", {
      day: "2-digit", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit",
    });
  }

  function filteredHistory() {
    const status = $("#hist-status")?.value || "";
    const q = ($("#hist-q")?.value || "").trim().toLowerCase();
    return histRows.filter((w) => {
      if (status && statusKind(w.status) !== status) return false;
      if (!q) return true;
      const hay = [
        w.username, w.txid, w.bank_code, w.account_number, w.account_name, w.amount, w.status, w.fund_method,
      ].join(" ").toLowerCase();
      return hay.includes(q);
    });
  }

  function histRowHtml(w) {
    const meta = statusMeta(w.status);
    return `<tr>
      <td class="portal-td-time">${esc(fmtTime(w.requested_at || w.first_seen_at || w.updated_at))}</td>
      <td>
        <div class="portal-member">${esc(w.username || "—")}</div>
        ${w.fund_method ? `<div class="portal-muted">${esc(w.fund_method)}</div>` : ""}
      </td>
      <td class="portal-td-amount">Rp ${esc(fmtAmount(w.amount))}</td>
      <td>
        <div class="portal-bank">${esc(w.bank_code || "—")} · ${esc(w.account_number || "—")}</div>
        <div class="portal-muted">${esc(w.account_name || "")}</div>
      </td>
      <td>
        <span class="badge badge-with-icon ${meta.badge}">
          <i data-lucide="${meta.icon}"></i><span>${esc(meta.label)}</span>
        </span>
      </td>
      <td class="mono portal-td-trx">${esc(w.txid || "—")}</td>
    </tr>`;
  }

  function histEmpty(msg, sub) {
    return `<tr><td colspan="6" class="portal-empty">
      <div class="portal-empty-inner">
        <i data-lucide="inbox"></i>
        <div>${esc(msg)}</div>
        ${sub ? `<p>${esc(sub)}</p>` : ""}
      </div>
    </td></tr>`;
  }

  function renderHistoryTable() {
    const items = filteredHistory();
    const sum = items.reduce((a, w) => a + parseAmount(w.amount), 0);
    const countEl = $("#hist-count");
    const footEl = $("#hist-foot");
    const sumEl = $("#hist-sum");
    if (countEl) countEl.textContent = String(items.length);
    if (footEl) {
      footEl.textContent = !histRows.length
        ? ($("#hist-client")?.value ? "Belum ada history withdrawal" : "Pilih toko")
        : (items.length
          ? `Menampilkan ${items.length} dari ${histRows.length} data`
          : "Tidak ada data untuk filter ini");
    }
    if (sumEl) sumEl.textContent = `Total tampil: Rp ${fmtAmount(sum)}`;
    const tbody = $("#hist-tbody");
    if (!tbody) return;
    if (!histRows.length) {
      tbody.innerHTML = histEmpty(
        $("#hist-client")?.value ? "Belum ada data" : "Pilih toko",
        "History muncul setelah worker menyimpan transaksi."
      );
    } else {
      tbody.innerHTML = items.map(histRowHtml).join("") || histEmpty("Tidak ada data", "Coba ubah filter atau kata kunci.");
    }
    lucideCreate();
  }

  async function loadHistory() {
    const id = $("#hist-client")?.value;
    if (!id) {
      histRows = [];
      renderHistoryTable();
      return;
    }
    try {
      const data = await api(`/api/admin/clients/${id}/withdrawals?limit=200`);
      histRows = data.items || [];
      renderHistoryTable();
    } catch (e) {
      histRows = [];
      renderHistoryTable();
      toast(e.message || "Gagal muat history", "err");
    }
  }

  function exportHistoryCsv() {
    const items = filteredHistory();
    if (!items.length) {
      toast("Tidak ada data untuk diexport", "err");
      return;
    }
    const headers = ["Waktu", "Member", "Nominal", "Bank", "No Rek", "Nama Rek", "Status", "Trx", "Metode"];
    const lines = [headers.join(",")];
    for (const w of items) {
      const meta = statusMeta(w.status);
      const cells = [
        w.requested_at || w.first_seen_at || w.updated_at || "",
        w.username || "",
        parseAmount(w.amount),
        w.bank_code || "",
        w.account_number || "",
        w.account_name || "",
        meta.label,
        w.txid || "",
        w.fund_method || "",
      ].map((v) => `"${String(v).replace(/"/g, '""')}"`);
      lines.push(cells.join(","));
    }
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    const shop = clients.find((c) => c.id === $("#hist-client")?.value);
    a.href = URL.createObjectURL(blob);
    a.download = `awd-history-${(shop?.name || "toko").replace(/\s+/g, "_")}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast("CSV diunduh");
  }

  async function refreshAll() {
    const [st, b, c] = await Promise.all([
      api("/api/admin/stats"),
      api("/api/admin/bots"),
      api("/api/admin/clients"),
    ]);
    bots = b.items || [];
    clients = c.items || [];
    renderKpis(st);
    renderClients();
    renderWorkers();
    renderHistSelect();
    loadPermataPay(true).catch(() => {});
    lucideCreate();
  }

  function field(name, label, value = "", type = "text", extra = "", ph = "") {
    return `<div class="ptb-field">
      <label>${label}</label>
      <input class="input-style" name="${name}" type="${type}" value="${esc(value)}" placeholder="${esc(ph)}" ${extra} />
    </div>`;
  }

  function secretField(name, label, value = "", extra = "", ph = "") {
    const id = `sec-${name}`;
    return `<div class="ptb-field">
      <label>${label}</label>
      <div class="ptb-secret">
        <input id="${id}" class="input-style" name="${name}" type="password" value="${esc(value)}" placeholder="${esc(ph)}" spellcheck="false" autocomplete="off" ${extra} />
        <button type="button" class="ptb-secret-toggle" data-secret-toggle="${id}" title="Tampilkan / sembunyikan">
          <i data-lucide="eye" class="secret-icon-show"></i>
          <i data-lucide="eye-off" class="secret-icon-hide hidden"></i>
        </button>
      </div>
    </div>`;
  }

  function selectField(name, label, optionsHtml) {
    return `<div class="ptb-field"><label>${label}</label><select class="input-style" name="${name}">${optionsHtml}</select></div>`;
  }

  function openModal(title, bodyHtml, mode, id, opts = {}) {
    const {
      hideSave = false,
      wide = false,
      sub = "",
      saveLabel = "Simpan",
      extraHtml = "",
    } = opts;
    modalMode = mode;
    modalId = id;
    $("#modal-title").textContent = title;
    const subEl = $("#modal-sub");
    subEl.textContent = sub || "";
    subEl.classList.toggle("hidden", !sub);
    $("#modal-body").innerHTML = bodyHtml;
    const extra = $("#modal-extra");
    if (extraHtml) {
      extra.innerHTML = extraHtml;
      extra.classList.remove("hidden");
    } else {
      extra.innerHTML = "";
      extra.classList.add("hidden");
    }
    $("#modal-save-label").textContent = saveLabel;
    $("#modal-save").classList.toggle("hidden", hideSave);
    $("#modal-card").classList.toggle("modal-card-wide", !!wide);
    $("#modal-root").classList.remove("hidden");
    $("#modal-root").setAttribute("aria-hidden", "false");
    lucideCreate();
  }

  function closeModal() {
    $("#modal-root").classList.add("hidden");
    $("#modal-root").setAttribute("aria-hidden", "true");
    modalMode = null;
    modalId = null;
    $("#modal-save").classList.remove("hidden");
    $("#modal-card").classList.remove("modal-card-wide");
    $("#modal-extra").classList.add("hidden");
    $("#modal-extra").innerHTML = "";
  }

  function clientFormHtml({ id = "", name = "", botId = "", panelUrl = "", panelUser = "", panelPass = "", panelNotes = "", portalUser = "", portalPass = "", poll = "8", active = true, isEdit = false } = {}) {
    const opts = bots.map((b) =>
      `<option value="${esc(b.id)}" ${b.id === botId ? "selected" : ""}>${esc(b.name)}</option>`
    ).join("");
    const credsBox = isEdit ? `
      <div class="ptb-key-box" style="margin-top:12px">
        <div class="ptb-col-head"><i data-lucide="key-round"></i><span>Kredensial</span></div>
        <div class="ptb-field"><label>CLIENT_ID</label><input class="input-style mono" readonly value="${esc(id)}" /></div>
        <p class="ptb-hint">CLIENT_KEY hanya tampil saat dibuat / di-rotate.</p>
        <div class="ptb-field-row" style="margin-top:10px">
          <div class="ptb-field">
            <label>Portal username</label>
            <input class="input-style mono" readonly value="${esc(portalUser || "—")}" />
          </div>
          <div class="ptb-field">
            <label>Portal password</label>
            <div class="ptb-secret">
              <input id="portal-pass-view" class="input-style mono" type="text" readonly value="${esc(portalPass || "(kosong — reset dulu)")}" />
              <button type="button" class="ptb-secret-toggle" data-secret-toggle="portal-pass-view" title="Tampilkan / sembunyikan">
                <i data-lucide="eye" class="secret-icon-show"></i>
                <i data-lucide="eye-off" class="secret-icon-hide hidden"></i>
              </button>
            </div>
          </div>
        </div>
        <div class="ptb-field-row" style="margin-top:10px; gap:8px">
          <button type="button" class="ptb-btn ptb-btn-ghost" id="do-rotate">
            <i data-lucide="refresh-cw"></i><span>Rotate CLIENT_KEY</span>
          </button>
          <button type="button" class="ptb-btn ptb-btn-ghost" id="do-portal-pw">
            <i data-lucide="key-round"></i><span>Reset portal password</span>
          </button>
        </div>
      </div>` : "";
    return `
      <div class="ptb-modal-cols">
        <div class="ptb-modal-col">
          <div class="ptb-col-head"><i data-lucide="store"></i><span>Toko</span></div>
          ${field("name", "Nama toko", name, "text", "required", "mis. BABON88")}
          ${selectField("bot_id", "Bot Telegram (opsional)", `<option value="">— tanpa Telegram —</option>` + opts)}
          ${isEdit ? selectField("active", "Status", `
            <option value="1" ${active ? "selected" : ""}>Aktif</option>
            <option value="0" ${!active ? "selected" : ""}>Nonaktif</option>`) : ""}
          ${field("poll_interval_sec", "Interval poll (detik)", poll, "number", "min=3", "8")}
        </div>
        <div class="ptb-modal-col">
          <div class="ptb-col-head"><i data-lucide="globe"></i><span>Panel admin</span></div>
          ${field("panel_login_url", "URL login panel", panelUrl, "text", "", "https://…/?passkey=…")}
          ${field("panel_username", "Username panel", panelUser)}
          ${secretField("panel_password", "Password panel", panelPass)}
          ${field("panel_notes", "PIN / catatan", panelNotes, "text", "", "PIN 1111")}
        </div>
      </div>
      ${credsBox}`;
  }

  async function boot() {
    setTheme(localStorage.getItem(THEME_KEY) || "dark");
    if (!token) {
      setAuthed(false);
      await loadCaptcha();
      lucideCreate();
      return;
    }
    try {
      await refreshAll();
      setAuthed(true);
      showSection("clients");
    } catch {
      token = "";
      localStorage.removeItem(TOKEN_KEY);
      setAuthed(false);
      await loadCaptcha();
    }
    lucideCreate();
  }

  // ── events ──
  $("#login-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#login-error");
    err.classList.add("hidden");
    try {
      const data = await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({
          username: $("#login-username").value,
          password: $("#login-password").value,
          captcha_id: $("#login-captcha-id").value,
          captcha_code: captchaValue(),
        }),
      });
      token = data.token;
      localStorage.setItem(TOKEN_KEY, token);
      await boot();
      toast("Login berhasil");
    } catch (ex) {
      $("#login-error-msg").textContent = ex.message || "Gagal login";
      err.classList.remove("hidden");
      await loadCaptcha();
      lucideCreate();
    }
  });

  $("#login-captcha-refresh")?.addEventListener("click", () => loadCaptcha());
  $("#login-theme-toggle")?.addEventListener("click", toggleTheme);
  $("#theme-toggle")?.addEventListener("click", toggleTheme);
  $("#login-toggle-pw")?.addEventListener("click", () => {
    const inp = $("#login-password");
    const show = inp.type === "password";
    inp.type = show ? "text" : "password";
    $(".pw-icon-show")?.classList.toggle("hidden", show);
    $(".pw-icon-hide")?.classList.toggle("hidden", !show);
  });

  function logout() {
    token = "";
    localStorage.removeItem(TOKEN_KEY);
    boot();
  }
  $("#btn-logout")?.addEventListener("click", logout);
  $("#sb-logout")?.addEventListener("click", logout);

  $("#user-btn")?.addEventListener("click", () => {
    const wrap = $("#user-dropdown");
    wrap.classList.toggle("is-open");
    $("#user-menu").classList.toggle("hidden");
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#user-dropdown")) {
      $("#user-dropdown")?.classList.remove("is-open");
      $("#user-menu")?.classList.add("hidden");
    }
  });

  $$(".sb-item").forEach((btn) => btn.addEventListener("click", () => showSection(btn.dataset.section)));
  document.body.addEventListener("click", (e) => {
    const jump = e.target.closest("[data-section-jump]");
    if (jump) showSection(jump.getAttribute("data-section-jump"));
  });
  $("#pp-refresh")?.addEventListener("click", async () => {
    try {
      await loadPermataPay(true);
      toast("Status saldo diperbarui");
    } catch (e) {
      toast(e.message || "Gagal refresh", "err");
    }
  });
  $("#pp-copy-webhook")?.addEventListener("click", async () => {
    const url = ($("#pp-webhook-url")?.textContent || "").trim();
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      toast("URL webhook disalin");
    } catch {
      toast("Gagal menyalin URL", "err");
    }
  });

  $("#pp-hist-refresh")?.addEventListener("click", () => {
    loadPpHistory();
    loadPpWebhooks();
  });
  $("#pp-hist-from")?.addEventListener("change", () => loadPpHistory());
  $("#pp-hist-to")?.addEventListener("change", () => loadPpHistory());
  $("#pp-hist-limit")?.addEventListener("change", () => loadPpHistory());
  $("#pp-wh-refresh")?.addEventListener("click", () => loadPpWebhooks());

  $("#pp-trx-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    lookupPpTrx($("#pp-trx-id")?.value || "");
  });

  document.body.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pp-trx]");
    if (btn) {
      lookupPpTrx(btn.getAttribute("data-pp-trx") || "");
      return;
    }
    const copy = e.target.closest("[data-copy-trx], [data-copy-val]");
    if (copy) {
      const val = copy.getAttribute("data-copy-val") || copy.getAttribute("data-copy-trx") || "";
      const name = copy.getAttribute("data-copy-name") || "TrxID";
      navigator.clipboard?.writeText(val).then(
        () => toast(`${name} disalin`),
        () => toast("Gagal menyalin", "err"),
      );
    }
  });

  function parseDepositAmount(raw) {
    const digits = String(raw || "").replace(/\D/g, "");
    if (!digits) return 0;
    return Number(digits);
  }

  function formatDepositInput(n) {
    if (!Number.isFinite(n) || n <= 0) return "";
    return n.toLocaleString("id-ID");
  }

  function syncDepositPreview() {
    const input = $("#pp-deposit-amount");
    const preview = $("#pp-dep-preview");
    if (!input || !preview) return;
    const amount = parseDepositAmount(input.value);
    preview.textContent = amount > 0 ? fmtRp(amount) : "Rp 0";
    $$(".pp-dep-chip").forEach((chip) => {
      chip.classList.toggle("is-on", Number(chip.getAttribute("data-amt")) === amount);
    });
  }

  function renderDepositPage() {
    const d = ppStatus;
    const saldoEl = $("#pp-dep-saldo");
    const metaEl = $("#pp-dep-saldo-meta");
    if (!saldoEl) return;
    if (d?.api_ok && d.saldo != null) {
      saldoEl.textContent = fmtRp(d.saldo);
      if (metaEl) metaEl.textContent = `Diperbarui ${fmtAgo(d.checked_at)}`;
    } else {
      saldoEl.textContent = "Rp —";
      if (metaEl) metaEl.textContent = d?.hint || d?.message || "Saldo belum tersedia";
    }
    lucideCreate();
  }

  function renderSendPage() {
    const d = ppStatus;
    const saldoEl = $("#pp-send-saldo");
    const metaEl = $("#pp-send-saldo-meta");
    const sel = $("#pp-send-product");
    if (saldoEl) {
      if (d?.api_ok && d.saldo != null) {
        saldoEl.textContent = fmtRp(d.saldo);
        if (metaEl) metaEl.textContent = `Diperbarui ${fmtAgo(d.checked_at)}`;
      } else {
        saldoEl.textContent = "Rp —";
        if (metaEl) metaEl.textContent = d?.hint || d?.message || "Saldo belum tersedia";
      }
    }
    if (sel && !sel.dataset.ready) {
      const options = Array.isArray(d?.product_options) && d.product_options.length
        ? d.product_options
        : [
            { code: "BCAP", label: "BCA" }, { code: "BRIP", label: "BRI" }, { code: "BNIP", label: "BNI" },
            { code: "MANDIRIP", label: "Mandiri" }, { code: "CIMBP", label: "CIMB" },
            { code: "PERMATAP", label: "Permata" }, { code: "DANAMONP", label: "Danamon" },
            { code: "BSIP", label: "BSI" }, { code: "DANAP", label: "DANA" }, { code: "OVOP", label: "OVO" },
          ];
      sel.innerHTML = `<option value="">Pilih bank…</option>` +
        options.map((o) => `<option value="${esc(o.code)}">${esc(o.label)}</option>`).join("");
      sel.dataset.ready = "1";
    }
    lucideCreate();
  }

  $("#pp-deposit-amount")?.addEventListener("input", (e) => {
    const amount = parseDepositAmount(e.target.value);
    e.target.value = formatDepositInput(amount);
    syncDepositPreview();
  });

  $$(".pp-dep-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const amt = Number(btn.getAttribute("data-amt") || 0);
      if (btn.classList.contains("pp-send-chip")) {
        const input = $("#pp-send-amount");
        if (input) {
          input.value = formatDepositInput(amt);
          $$(".pp-send-chip").forEach((c) => c.classList.toggle("is-on", Number(c.getAttribute("data-amt")) === amt));
          input.focus();
        }
        return;
      }
      const input = $("#pp-deposit-amount");
      if (input) {
        input.value = formatDepositInput(amt);
        syncDepositPreview();
        input.focus();
      }
    });
  });

  $("#pp-send-amount")?.addEventListener("input", (e) => {
    const amount = parseDepositAmount(e.target.value);
    e.target.value = formatDepositInput(amount);
    $$(".pp-send-chip").forEach((c) => c.classList.toggle("is-on", Number(c.getAttribute("data-amt")) === amount));
  });

  $("#pp-send-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const product = ($("#pp-send-product")?.value || "").trim();
    const dest = ($("#pp-send-dest")?.value || "").replace(/\D/g, "");
    const amount = parseDepositAmount($("#pp-send-amount")?.value || 0);
    const ref_id = ($("#pp-send-ref")?.value || "").trim();
    if (!product) { toast("Pilih bank/produk", "err"); return; }
    if (dest.length < 5) { toast("Nomor rekening tidak valid", "err"); return; }
    if (amount < 10000 || amount > 2000000) {
      toast("Nominal harus Rp 10.000 – Rp 2.000.000", "err");
      return;
    }
    const ok = await askConfirm({
      title: "Kirim transfer?",
      message: `${fmtRp(amount)} ke ${ppProductLabel(product)} · ${dest}`,
      note: "Pastikan rekening tujuan sudah benar. Transfer yang sudah terkirim tidak bisa dibatalkan.",
      okLabel: "Ya, kirim",
      icon: "send",
      okIcon: "send",
    });
    if (!ok) return;
    const submit = $("#pp-send-submit");
    $("#pp-send-result")?.classList.add("hidden");
    const bindSendAgain = (reset) => {
      $("#pp-send-again")?.addEventListener("click", () => {
        closeTrxModal();
        if (reset) {
          ["#pp-send-dest", "#pp-send-amount", "#pp-send-ref"].forEach((sel) => { const el = $(sel); if (el) el.value = ""; });
          $$(".pp-send-chip").forEach((c) => c.classList.remove("is-on"));
        }
        $("#pp-send-dest")?.focus();
      });
    };
    try {
      if (submit) submit.disabled = true;
      openTrxModal(
        `<div class="pp-trx-modal-loading"><span class="pp-spinner"></span><strong>Mengirim transfer…</strong><small>Mohon tunggu, jangan tutup halaman ini.</small></div>`
      );
      const data = await api("/api/admin/permatapay/transfer", {
        method: "POST",
        body: JSON.stringify({ product, dest, amount, ref_id, wait: true }),
      });
      openTrxModal(ppTransferReceipt({ data, product, dest, amount }));
      bindSendAgain(true);
      toast(data.status_desc || "Transfer dikirim", Number(data.status) === 20 || [0, 1, 2, 200].includes(Number(data.status)) ? "ok" : "err");
      loadPermataPay(true).catch(() => {});
    } catch (err) {
      toast(err.message || "Transfer gagal", "err");
      if (token) {
        openTrxModal(ppTransferReceipt({ err, product, dest, amount }));
        bindSendAgain(false);
      } else {
        closeTrxModal();
      }
    } finally {
      if (submit) submit.disabled = false;
    }
  });

  $("#pp-deposit-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const amount = parseDepositAmount($("#pp-deposit-amount")?.value || 0);
    if (!Number.isFinite(amount) || amount < 10000) {
      toast("Nominal minimal Rp 10.000", "err");
      return;
    }
    const ok = await askConfirm({
      title: "Buat tiket deposit?",
      message: `Top-up saldo ${fmtRp(amount)}`,
      note: "Transfer harus sesuai instruksi tiket, termasuk kode unik di nominal.",
      okLabel: "Ya, buat tiket",
      icon: "ticket",
      okIcon: "ticket",
    });
    if (!ok) return;
    const submit = $("#pp-deposit-submit");
    $("#pp-deposit-result")?.classList.add("hidden");
    try {
      if (submit) submit.disabled = true;
      openTrxModal(
        `<div class="pp-trx-modal-loading"><span class="pp-spinner"></span><strong>Membuat tiket deposit…</strong><small>Mohon tunggu sebentar.</small></div>`
      );
      const data = await api("/api/admin/permatapay/deposit", {
        method: "POST",
        body: JSON.stringify({ amount }),
      });
      const ticketMsg = data.message || "Ikuti instruksi transfer di pesan tiket.";
      openTrxModal(ppReceiptHtml({
        tone: "ok",
        icon: "ticket",
        title: "Tiket Deposit Dibuat",
        subtitle: data.status_desc || "Tiket siap",
        amount,
        summary: ppDepositInstrSummary(ticketMsg, [
          { label: "Ref tiket", html: ppCopyChip(data.refid, "Ref tiket") },
        ]),
        rows: [
          { label: "Waktu", html: esc(ppNow()) },
        ],
        message: ticketMsg,
        messageLabel: "Instruksi transfer",
        actions: `
          <button type="button" class="ptb-btn ptb-btn-primary ptb-btn-sm" id="pp-copy-ticket"><i data-lucide="copy"></i><span>Salin instruksi</span></button>
          <button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-trx-close><i data-lucide="x"></i><span>Tutup</span></button>`,
      }));
      $("#pp-copy-ticket")?.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(data.message || "");
          toast("Instruksi disalin");
        } catch {
          toast("Gagal menyalin", "err");
        }
      });
      toast("Tiket deposit dibuat");
    } catch (err) {
      toast(err.message || "Gagal buat tiket", "err");
      if (token) {
        openTrxModal(ppReceiptHtml({
          tone: "danger",
          icon: "x-circle",
          title: "Tiket Gagal Dibuat",
          subtitle: "Deposit tidak diproses",
          amount,
          message: err.message || "Tidak bisa membuat tiket deposit.",
          actions: `<button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-trx-close><i data-lucide="x"></i><span>Tutup</span></button>`,
        }));
      } else {
        closeTrxModal();
      }
    } finally {
      if (submit) submit.disabled = false;
    }
  });
  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-confirm-cancel]")) closeConfirm(false);
    if (e.target.closest("[data-trx-close]")) closeTrxModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const confirmRoot = $("#confirm-root");
    if (confirmRoot && !confirmRoot.classList.contains("hidden")) return;
    closeTrxModal();
  });
  $("#confirm-ok")?.addEventListener("click", () => closeConfirm(true));
  document.addEventListener("keydown", (e) => {
    const root = $("#confirm-root");
    if (!root || root.classList.contains("hidden")) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeConfirm(false);
    } else if (e.key === "Enter") {
      e.preventDefault();
      closeConfirm(true);
    }
  });

  $("#btn-refresh")?.addEventListener("click", async () => {
    try { await refreshAll(); toast("Data diperbarui"); }
    catch (e) { toast(e.message, "err"); }
  });

  $("#btn-menu")?.addEventListener("click", () => document.documentElement.classList.toggle("sidebar-open"));
  $("#sidebar-overlay")?.addEventListener("click", () => document.documentElement.classList.remove("sidebar-open"));
  $("#sidebar-collapse-toggle")?.addEventListener("click", () => {
    const collapsed = document.documentElement.classList.toggle("sidebar-collapsed");
    localStorage.setItem(SIDEBAR_KEY, collapsed ? "collapsed" : "expanded");
  });

  $("#clients-search")?.addEventListener("input", (e) => { clientQuery = e.target.value; renderClients(); });
  $("#workers-search")?.addEventListener("input", (e) => { workerQuery = e.target.value; renderWorkers(); });
  $("#workers-filter")?.addEventListener("change", (e) => { workerFilter = e.target.value; renderWorkers(); });
  $("#hist-refresh")?.addEventListener("click", () => loadHistory());
  $("#hist-client")?.addEventListener("change", () => loadHistory());
  $("#hist-status")?.addEventListener("change", () => renderHistoryTable());
  $("#hist-q")?.addEventListener("input", () => renderHistoryTable());
  $("#hist-export")?.addEventListener("click", () => exportHistoryCsv());

  $("#btn-add-client")?.addEventListener("click", () => {
    openModal("Toko baru", clientFormHtml(), "new-client", null, {
      wide: true,
      sub: "Isi kredensial panel admin toko. Telegram opsional. Portal user dibuat otomatis.",
      saveLabel: "Buat toko",
    });
  });

  document.body.addEventListener("click", async (e) => {
    const secretBtn = e.target.closest("[data-secret-toggle]");
    if (secretBtn) {
      const inp = document.getElementById(secretBtn.getAttribute("data-secret-toggle"));
      if (!inp) return;
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      secretBtn.querySelector(".secret-icon-show")?.classList.toggle("hidden", show);
      secretBtn.querySelector(".secret-icon-hide")?.classList.toggle("hidden", !show);
      return;
    }

    const wAct = e.target.closest("[data-worker-start],[data-worker-stop],[data-worker-restart]");
    if (wAct) {
      const id = wAct.dataset.workerStart || wAct.dataset.workerStop || wAct.dataset.workerRestart;
      const action = wAct.dataset.workerStart ? "start" : wAct.dataset.workerStop ? "stop" : "restart";
      try {
        const res = await api(`/api/admin/clients/${id}/worker/${action}`, { method: "POST" });
        if (res.ok === false) throw new Error(res.message || res.error || "Gagal");
        toast(res.message || `Worker ${action}`);
        await refreshAll();
      } catch (ex) {
        toast(ex.message || "Gagal worker", "err");
      }
      return;
    }

    const t = e.target.closest("[data-edit-client],[data-close-modal]");
    if (!t) return;
    if (t.hasAttribute("data-close-modal")) { closeModal(); return; }

    if (t.dataset.editClient) {
      const full = await api(`/api/admin/clients/${t.dataset.editClient}`);
      openModal("Edit toko", clientFormHtml({
        id: full.id,
        name: full.name,
        botId: full.bot_id || "",
        panelUrl: full.panel_login_url || "",
        panelUser: full.panel_username || "",
        panelPass: full.panel_password || "",
        panelNotes: full.panel_notes || "",
        portalUser: full.portal_username || "",
        portalPass: full.portal_password_plain || "",
        poll: String(full.poll_interval_sec || 8),
        active: !!full.active,
        isEdit: true,
      }), "edit-client", full.id, {
        wide: true,
        sub: `${full.panel_host || "—"} · ${full.id}`,
        saveLabel: "Simpan perubahan",
      });
      setTimeout(() => {
        const view = $("#portal-pass-view");
        if (view && full.portal_password_plain) view.type = "password";
        $("#do-rotate")?.addEventListener("click", async () => {
          const row = await api(`/api/admin/clients/${full.id}/rotate-key`, { method: "POST" });
          $("#modal-extra").innerHTML = `<div class="ptb-key-box"><strong>CLIENT_KEY baru</strong><pre class="key-reveal" style="margin-top:8px">${esc(row.client_key)}</pre></div>`;
          $("#modal-extra").classList.remove("hidden");
          toast("CLIENT_KEY di-rotate");
          lucideCreate();
        });
        $("#do-portal-pw")?.addEventListener("click", async () => {
          const row = await api(`/api/admin/clients/${full.id}/reset-portal-password`, { method: "POST" });
          if (view) {
            view.type = "text";
            view.value = row.portal_password || "";
          }
          $("#modal-extra").innerHTML = `<div class="ptb-key-box"><strong>Portal password baru</strong><pre class="key-reveal" style="margin-top:8px">${esc(row.portal_password)}</pre></div>`;
          $("#modal-extra").classList.remove("hidden");
          toast("Portal password di-reset");
          lucideCreate();
        });
      }, 0);
    }
  });

  $("#modal-save")?.addEventListener("click", async () => {
    const body = {};
    $$("#modal-body input, #modal-body select").forEach((el) => {
      if (!el.name) return;
      if (el.name === "telegram_token" && !el.value.trim() && modalMode === "edit-bot") return;
      body[el.name] = el.name === "active" ? el.value === "1" : el.value;
      if (el.name === "poll_interval_sec") body[el.name] = Number(el.value || 8);
      if (el.name === "bot_id" && !String(el.value || "").trim()) body[el.name] = null;
    });
    try {
      if (modalMode === "new-client") {
        const row = await api("/api/admin/clients", { method: "POST", body: JSON.stringify(body) });
        $("#modal-body").innerHTML = `
          <div class="ptb-key-box">
            <div class="ptb-col-head"><i data-lucide="check-circle-2"></i><span>Toko siap</span></div>
            <div class="ptb-field"><label>CLIENT_ID</label><input class="input-style mono" readonly value="${esc(row.id)}" /></div>
            <div class="ptb-field"><label>CLIENT_KEY</label><input class="input-style mono" readonly value="${esc(row.client_key)}" /></div>
            <div class="ptb-field-row" style="margin-top:8px">
              <div class="ptb-field"><label>Portal user</label><input class="input-style mono" readonly value="${esc(row.portal_username)}" /></div>
              <div class="ptb-field"><label>Portal pass</label><input class="input-style mono" readonly value="${esc(row.portal_password)}" /></div>
            </div>
            <p class="ptb-hint">Simpan CLIENT_KEY sekarang — tidak ditampilkan lagi kecuali di-rotate.</p>
          </div>`;
        $("#modal-save").classList.add("hidden");
        $("#modal-title").textContent = "Kredensial toko";
        $("#modal-sub").textContent = "Salin ke .env worker dan berikan akun portal ke pemilik toko";
        toast("Toko dibuat");
        await refreshAll();
        lucideCreate();
        return;
      } else if (modalMode === "edit-client") {
        await api(`/api/admin/clients/${modalId}`, { method: "PATCH", body: JSON.stringify(body) });
        toast("Toko disimpan");
        closeModal();
      }
      await refreshAll();
    } catch (ex) {
      toast(ex.message || "Gagal simpan", "err");
    }
  });

  wireCaptchaDigits();
  boot();
})();
