(() => {
  const TOKEN_KEY = "awd_portal_token";
  const THEME_KEY = "awd_portal_theme";
  const SIDEBAR_KEY = "awd_portal_sidebar";
  let token = localStorage.getItem(TOKEN_KEY) || "";
  let allRows = [];
  let shopSlug = "toko";
  let currentSection = "dashboard";

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];

  const SECTION_META = {
    dashboard: ["Dashboard", "Ringkasan withdraw"],
    history: ["History WD", "Transaksi & aksi approve/reject"],
    rekap: ["Rekap", "Deposit, pemakaian, dan fee"],
    saldo: ["Saldo", "Saldo transfer toko ini"],
    deposit: ["Deposit", "Tiket top-up saldo"],
    "riwayat-deposit": ["History Deposit", "Tiket top-up dan saldo masuk"],
    kirim: ["Kirim TF", "Transfer dari saldo toko"],
    "riwayat-tf": ["History TF", "Riwayat dan cek TrxID"],
    settings: ["Pengaturan", "Auto WD & password portal"],
  };

  function swapLucide(el, name) {
    if (!el || !name) return;
    const node = document.createElement("i");
    if (el.id) node.id = el.id;
    node.setAttribute("data-lucide", name);
    el.replaceWith(node);
  }

  function lucideCreate(root) {
    if (!window.lucide || typeof window.lucide.createIcons !== "function") return;
    const scope = root && typeof root.querySelector === "function" ? root : document;
    if (!scope.querySelector("i[data-lucide], span[data-lucide]")) return;
    scope.querySelectorAll("svg[data-lucide]").forEach((el) => el.removeAttribute("data-lucide"));
    try {
      window.lucide.createIcons({ root: scope });
    } catch (_) {
      window.lucide.createIcons();
    }
  }

  function esc(v) {
    return String(v ?? "").replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
    );
  }

  function toast(msg, kind = "ok") {
    const host = $("#toast-host");
    if (!host) return;
    const el = document.createElement("div");
    el.className = `toast toast-${kind === "err" ? "err" : "ok"}`;
    el.innerHTML = `<i data-lucide="${kind === "err" ? "alert-circle" : "check"}"></i><span>${esc(msg)}</span>`;
    host.appendChild(el);
    lucideCreate();
    setTimeout(() => el.remove(), 3000);
  }

  const liveSeen = {};

  function takeNew(bucket, scope, keys) {
    const slot = `${bucket}:${scope || "me"}`;
    const clean = keys.map((k) => String(k || "")).filter(Boolean);
    if (!liveSeen[slot]) {
      liveSeen[slot] = new Set(clean);
      return [];
    }
    const prev = liveSeen[slot];
    const fresh = clean.filter((k) => !prev.has(k));
    clean.forEach((k) => prev.add(k));
    return fresh;
  }

  function playNoticeSound(tone) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!playNoticeSound.ctx) playNoticeSound.ctx = new AudioCtx();
    const ctx = playNoticeSound.ctx;
    if (ctx.state === "suspended") {
      ctx.resume().then(() => {
        if (ctx.state === "running") playNoticeSound(tone);
      });
      return;
    }
    if (ctx.state !== "running") return;
    const nowMs = Date.now();
    if (nowMs - (playNoticeSound.at || 0) < 800) return;
    playNoticeSound.at = nowMs;
    const now = ctx.currentTime;
    const notes = tone === "warn" ? [784, 988, 1318] : tone === "ok" ? [659, 880] : [523, 784];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const over = ctx.createOscillator();
      const gain = ctx.createGain();
      const overGain = ctx.createGain();
      osc.type = "triangle";
      over.type = "sine";
      osc.frequency.value = freq;
      over.frequency.value = freq * 2;
      overGain.gain.value = 0.34;
      const start = now + i * 0.13;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.9, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.62);
      osc.connect(gain);
      over.connect(overGain);
      overGain.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      over.start(start);
      osc.stop(start + 0.66);
      over.stop(start + 0.66);
    });
  }

  document.addEventListener("pointerdown", () => {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!playNoticeSound.ctx) playNoticeSound.ctx = new AudioCtx();
    playNoticeSound.ctx.resume();
  }, { passive: true });

  function liveNotice({ title, detail = "", amount = "", tone = "info", icon = "bell", section = "" }) {
    const host = $("#live-host");
    if (!host) return;
    playNoticeSound(tone);
    const el = document.createElement("article");
    el.className = `live-note live-note--${tone}`;
    el.setAttribute("role", "status");
    el.innerHTML = `
      <button type="button" class="live-note-x" data-live-close aria-label="Tutup"><i data-lucide="x"></i></button>
      <span class="live-note-icon"><i data-lucide="${icon}"></i></span>
      <span class="live-note-copy">
        <span class="live-note-top">
          <strong class="live-note-title">${esc(title)}</strong>
          ${amount ? `<span class="live-note-amount">${esc(amount)}</span>` : ""}
        </span>
        ${detail ? `<span class="live-note-detail">${esc(detail)}</span>` : ""}
      </span>
      <span class="live-note-bar" aria-hidden="true"></span>`;
    const dismiss = () => {
      if (el.dataset.out) return;
      el.dataset.out = "1";
      el.classList.add("is-out");
      setTimeout(() => el.remove(), 200);
    };
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-live-close]")) {
        e.preventDefault();
        dismiss();
        return;
      }
      if (section) showSection(section);
      dismiss();
    });
    host.prepend(el);
    while (host.children.length > 3) host.lastElementChild.remove();
    lucideCreate();
    setTimeout(dismiss, 7000);
  }

  function noteWithdrawals(items) {
    const freshKeys = takeNew("wd", "me", (items || []).map((w) => w.txid || w.id));
    if (!freshKeys.length) return;
    const fresh = items.filter((w) => freshKeys.includes(String(w.txid || w.id || "")));
    const pending = fresh.filter((w) => statusKind(w.status) === "pending");
    const focus = pending.length ? pending : fresh;
    const sum = focus.reduce((a, w) => a + parseAmount(w.amount), 0);
    if (focus.length === 1) {
      const w = focus[0];
      liveNotice({
        title: pending.length ? "Withdraw baru" : "History WD berubah",
        detail: w.username || "Member",
        amount: `Rp ${fmtAmount(w.amount)}`,
        tone: pending.length ? "warn" : "info",
        icon: "banknote",
        section: pending.length ? "dashboard" : "history",
      });
      return;
    }
    liveNotice({
      title: `${focus.length} withdraw baru`,
      detail: pending.length ? "Menunggu diproses" : "Masuk ke history",
      amount: `Rp ${fmtAmount(sum)}`,
      tone: pending.length ? "warn" : "info",
      icon: "layers",
      section: pending.length ? "dashboard" : "history",
    });
  }

  function noteSaldo(scope, value) {
    if (value == null || value === "") return;
    const next = Number(value);
    if (!Number.isFinite(next)) return;
    const slot = `saldo:${scope || "me"}`;
    const prev = liveSeen[slot];
    liveSeen[slot] = next;
    if (prev == null || prev === next) return;
    const diff = next - prev;
    liveNotice({
      title: diff > 0 ? "Saldo bertambah" : "Saldo berkurang",
      detail: `${fmtRp(prev)} menjadi ${fmtRp(next)}`,
      amount: `${diff > 0 ? "+" : "−"}${fmtRp(Math.abs(diff))}`,
      tone: diff > 0 ? "ok" : "warn",
      icon: diff > 0 ? "trending-up" : "trending-down",
      section: "saldo",
    });
  }

  function noteDeposits(items) {
    const freshKeys = takeNew("dep", "me", (items || []).map((it) => it.refid));
    if (!freshKeys.length) return;
    const fresh = items.filter((it) => freshKeys.includes(String(it.refid || "")));
    const ok = fresh.filter((it) => Number(it.status) === 20);
    if (fresh.length === 1) {
      const it = fresh[0];
      liveNotice({
        title: Number(it.status) === 20 ? "Deposit masuk" : "Tiket deposit baru",
        detail: it.refid || "Tiket",
        amount: it.amount != null ? fmtRp(it.amount) : "",
        tone: Number(it.status) === 20 ? "ok" : "info",
        icon: "ticket",
        section: "riwayat-deposit",
      });
      return;
    }
    liveNotice({
      title: `${fresh.length} deposit baru`,
      detail: ok.length ? `${ok.length} sukses` : "Tiket baru",
      tone: "ok",
      icon: "tickets",
      section: "riwayat-deposit",
    });
  }

  function noteTransfers(items) {
    const freshKeys = takeNew("tf", "me", (items || []).map((it) => it.kode ?? it.trxid));
    if (!freshKeys.length) return;
    const fresh = items.filter((it) => freshKeys.includes(String(it.kode ?? it.trxid ?? "")));
    const one = fresh[0];
    if (fresh.length === 1 && one) {
      const harga = one.harga != null ? one.harga : one.qty;
      liveNotice({
        title: "Transfer baru",
        detail: ppProductLabel(one.kode_produk || one.product || ""),
        amount: harga != null ? fmtRp(harga) : "",
        tone: Number(one.status) === 20 ? "ok" : "info",
        icon: "send",
        section: "riwayat-tf",
      });
      return;
    }
    liveNotice({
      title: `${fresh.length} transfer baru`,
      detail: "Masuk ke riwayat",
      tone: "info",
      icon: "send",
      section: "riwayat-tf",
    });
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
      swapLucide($("#confirm-icon"), icon);
      swapLucide($("#confirm-ok-icon"), okIcon);
      lucideCreate();
      setTimeout(() => $("#confirm-ok")?.focus(), 40);
    });
  }

  async function api(path, opts = {}) {
    const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = await fetch(path, { ...opts, headers });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.detail || data.error || r.statusText);
    return data;
  }

  function setTheme(theme) {
    const dark = theme === "dark";
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem(THEME_KEY, dark ? "dark" : "light");
    $$(".theme-icon-dark").forEach((el) => el.classList.toggle("hidden", !dark));
    $$(".theme-icon-light").forEach((el) => el.classList.toggle("hidden", dark));
  }

  function setSidebarCollapsed(on) {
    document.documentElement.classList.toggle("sidebar-collapsed", on);
    localStorage.setItem(SIDEBAR_KEY, on ? "collapsed" : "expanded");
    $$(".collapse-icon-expanded").forEach((el) => el.classList.toggle("hidden", on));
    $$(".collapse-icon-collapsed").forEach((el) => el.classList.toggle("hidden", !on));
  }

  function setAuthed(on) {
    document.documentElement.classList.toggle("cb-unauth", !on);
    const login = $("#login-screen");
    if (login) {
      login.classList.toggle("hidden", on);
      login.setAttribute("aria-hidden", on ? "true" : "false");
    }
    $(".app-layout")?.classList.toggle("hidden", !on);
  }

  const SECTION_ALIAS = {
    "pp-deposit": "deposit",
    "pp-deposits": "riwayat-deposit",
    "pp-send": "kirim",
    "pp-riwayat": "riwayat-tf",
    "pp-history": "riwayat-tf",
    permatapay: "saldo",
  };

  function sectionFromLocation(fallback) {
    const raw = decodeURIComponent((location.hash || "").replace(/^#/, "")).trim();
    const name = SECTION_ALIAS[raw] || raw;
    return name && document.getElementById(`sec-${name}`) ? name : fallback;
  }

  function showSection(name) {
    if (!document.getElementById(`sec-${name}`)) name = "dashboard";
    currentSection = name;
    const next = `#${name}`;
    if (location.hash !== next) history.replaceState(null, "", next);
    $$(".sb-item").forEach((el) => el.classList.toggle("is-on", el.dataset.section === name));
    $$(".portal-page").forEach((el) => el.classList.add("hidden"));
    $(`#sec-${name}`)?.classList.remove("hidden");
    const meta = SECTION_META[name] || ["Portal", ""];
    $("#topbar-title").textContent = meta[0];
    $("#topbar-sub").textContent = meta[1];
    document.documentElement.classList.remove("sidebar-open");
    if ((name === "dashboard" || name === "history") && token) {
      loadRows().catch(() => {});
      loadDashSaldo();
    }
    if (name === "rekap" && token) loadRekap();
    if (name === "settings" && token) {
      loadSettings().catch(() => {});
    }
    if ((name === "saldo" || name === "deposit" || name === "kirim" || name === "riwayat-tf" || name === "riwayat-deposit") && token) {
      if (ppState) paintSaldo();
      loadSaldo(false).then(() => {
        if (name === "riwayat-tf") loadPortalHistory();
        if (name === "riwayat-deposit") loadPortalDeposits();
        loadSaldo(true).catch(() => {});
      }).catch(() => {});
    }
    lucideCreate();
  }

  function captchaDigits() {
    return $$("#login-captcha-digits .login-captcha-digit");
  }

  function captchaValue() {
    return captchaDigits().map((el) => el.value.replace(/\D/g, "")).join("");
  }

  async function loadCaptcha() {
    const box = $("#login-captcha-svg");
    try {
      const data = await api("/api/auth/captcha");
      $("#login-captcha-id").value = data.captcha_id || "";
      box.innerHTML = data.svg || "";
      captchaDigits().forEach((el) => { el.value = ""; });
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
    });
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

  function awdBusy(w) {
    if (w?.awd_busy) return true;
    const text = String(w?.action_error || "");
    // Hak panel / double-confirm: TF mungkin sudah sukses — jangan loop "Diproses".
    if (/process denied|double confirm|menolak confirm|confirm manual/i.test(text)) return false;
    if (/^Auto WD:/i.test(text)) return true;
    if (/Timeout menunggu hasil TF|Transfer masih dicek/i.test(text) && statusKind(w?.status) !== "approved") return true;
    return false;
  }

  function rowStatusMeta(w) {
    if (awdBusy(w) && statusKind(w.status) !== "approved" && statusKind(w.status) !== "rejected") {
      return { kind: "processing", label: "Diproses", badge: "badge-info", icon: "loader" };
    }
    return statusMeta(w.status);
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

  function viaMeta(w) {
    if (awdBusy(w) && statusKind(w.status) !== "approved" && statusKind(w.status) !== "rejected") {
      return { key: "auto", label: "Auto WD" };
    }
    if (statusKind(w.status) !== "approved") return null;
    const by = String(w.approved_by || "");
    if (by === "auto") return { key: "auto", label: "Auto WD" };
    if (by === "panel") return { key: "panel", label: "Panel" };
    return { key: "manual", label: "Manual" };
  }

  function viaHtml(w) {
    const via = viaMeta(w);
    if (!via) return "";
    return `<span class="wd-via wd-via--${via.key}">${via.label}</span>`;
  }

  function computeStats(items) {
    const stats = {
      total: items.length, pending: 0, approved: 0, rejected: 0, processing: 0,
      autoAmount: 0, manualAmount: 0, autoCount: 0, manualCount: 0,
    };
    for (const w of items) {
      const kind = awdBusy(w) && statusKind(w.status) !== "approved" && statusKind(w.status) !== "rejected"
        ? "processing"
        : statusKind(w.status);
      const amt = parseAmount(w.amount);
      if (kind === "pending") stats.pending += 1;
      else if (kind === "approved") {
        stats.approved += 1;
        if (String(w.approved_by || "") === "auto") {
          stats.autoAmount += amt;
          stats.autoCount += 1;
        } else {
          stats.manualAmount += amt;
          stats.manualCount += 1;
        }
      }
      else if (kind === "rejected") stats.rejected += 1;
      else if (kind === "processing") stats.processing += 1;
    }
    return stats;
  }

  function renderKpis(items) {
    const st = computeStats(items);
    const cards = [
      { label: "Total WD", value: st.total, icon: "layers", tone: "neutral", hint: "Pending dan yang diproses portal", summary: true },
      { label: "Pending", value: st.pending, icon: "clock", tone: "warn", hint: "Masuk dari panel, belum diproses", summary: true },
      { label: "Rejected", value: st.rejected, icon: "circle-x", tone: "danger", hint: "Ditolak lewat portal", summary: true },
      {
        label: "Total Approve AWD",
        value: st.autoCount,
        icon: "zap",
        tone: "auto",
        hint: `Nominal Rp ${fmtAmount(st.autoAmount)}`,
        wide: true,
      },
      {
        label: "Total Approve manual",
        value: st.manualCount,
        icon: "hand",
        tone: "manual",
        hint: `Nominal Rp ${fmtAmount(st.manualAmount)}`,
        wide: true,
      },
    ];
    const row = $("#kpi-row");
    if (!row) return;
    if (patchKpiRow(row, cards)) return;
    if (setHtml(row, kpiCardsHtml(cards))) lucideCreate(row);
  }

  function kpiCardsHtml(cards) {
    return cards.map((c) => `
      <article class="portal-stat portal-stat--${c.tone}${c.wide ? " portal-stat--wide" : " portal-stat--summary"}">
        <div class="portal-stat-top">
          <div>
            <div class="portal-stat-label">${c.label}</div>
            <div class="portal-stat-value">${Number(c.value).toLocaleString("id-ID")}</div>
          </div>
          <span class="portal-stat-icon"><i data-lucide="${c.icon}"></i></span>
        </div>
        <div class="portal-stat-hint">${c.hint}</div>
      </article>`).join("");
  }

  function patchKpiRow(row, cards) {
    const articles = [...row.children].filter((el) => el.classList.contains("portal-stat"));
    if (articles.length !== cards.length) return false;
    cards.forEach((card, i) => {
      const valueEl = articles[i].querySelector(".portal-stat-value");
      const hintEl = articles[i].querySelector(".portal-stat-hint");
      const text = Number(card.value).toLocaleString("id-ID");
      if (valueEl && valueEl.textContent !== text) valueEl.textContent = text;
      if (hintEl && hintEl.textContent !== card.hint) hintEl.textContent = card.hint;
    });
    return true;
  }

  function rowDay(w) {
    const raw = String(w.requested_at || w.first_seen_at || w.updated_at || "");
    const match = raw.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return "";
    const z = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
  }

  function hasText(hay, q) {
    return !q || String(hay || "").toLowerCase().includes(q);
  }

  function wdWhenKey(w) {
    return String(w.requested_at || w.first_seen_at || w.updated_at || "");
  }

  function isOpenQueue(w) {
    const k = statusKind(w.status);
    return k === "pending" || k === "processing";
  }

  function panelPos(w) {
    const n = Number(w.panel_pos || 0);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function sortLikePanel(rows) {
    return rows.slice().sort((a, b) => {
      const ao = isOpenQueue(a);
      const bo = isOpenQueue(b);
      if (ao !== bo) return ao ? -1 : 1;
      if (ao && bo) {
        const pa = panelPos(a);
        const pb = panelPos(b);
        if (pa && pb && pa !== pb) return pa - pb;
        if (pa && !pb) return -1;
        if (!pa && pb) return 1;
      }
      const ka = wdWhenKey(a);
      const kb = wdWhenKey(b);
      if (ka && kb && ka !== kb) return ka < kb ? -1 : 1;
      if (ka && !kb) return -1;
      if (!ka && kb) return 1;
      return String(a.txid || "").localeCompare(String(b.txid || ""), undefined, { numeric: true });
    });
  }

  // Sort tabel history. dir 0 = urutan default (WD = seperti panel IDN/UG).
  const histSort = {
    wd: { col: "", dir: 0 },
    dep: { col: "", dir: 0 },
    tf: { col: "", dir: 0 },
  };

  function cmpSortVal(a, b) {
    if (a == null && b == null) return 0;
    if (a == null) return 1;
    if (b == null) return -1;
    if (typeof a === "number" && typeof b === "number") {
      if (Number.isNaN(a) && Number.isNaN(b)) return 0;
      if (Number.isNaN(a)) return 1;
      if (Number.isNaN(b)) return -1;
      return a - b;
    }
    return String(a).localeCompare(String(b), "id", { numeric: true, sensitivity: "base" });
  }

  function paintHistSortHeaders(tableKey) {
    $$(`th.th-sortable[data-sort-table="${tableKey}"]`).forEach((th) => {
      const col = th.getAttribute("data-sort") || "";
      const st = histSort[tableKey] || { col: "", dir: 0 };
      const active = st.col === col && st.dir !== 0;
      th.classList.toggle("is-sorted", active);
      th.classList.toggle("is-asc", active && st.dir === 1);
      th.classList.toggle("is-desc", active && st.dir === -1);
      th.setAttribute("aria-sort", active ? (st.dir === 1 ? "ascending" : "descending") : "none");
    });
  }

  function cycleHistSort(tableKey, col) {
    const st = histSort[tableKey];
    if (!st || !col) return;
    if (st.col !== col) {
      st.col = col;
      st.dir = 1;
    } else if (st.dir === 1) {
      st.dir = -1;
    } else {
      st.col = "";
      st.dir = 0;
    }
    paintHistSortHeaders(tableKey);
  }

  function applyHistSort(tableKey, items, getters, defaultSort) {
    const base = defaultSort(items.slice());
    base.forEach((it, i) => {
      it._sortOrd = i;
    });
    const st = histSort[tableKey] || { col: "", dir: 0 };
    if (!st.col || !st.dir) return base;
    const get = getters[st.col];
    if (!get) return base;
    const dir = st.dir;
    return base.slice().sort((a, b) => {
      const cmp = cmpSortVal(get(a), get(b));
      if (cmp) return dir * cmp;
      return (a._sortOrd || 0) - (b._sortOrd || 0);
    });
  }

  const wdSortGetters = {
    when: (w) => wdWhenKey(w),
    member: (w) => String(w.username || ""),
    amount: (w) => parseAmount(w.amount),
    bank: (w) => `${w.bank_code || ""} ${w.account_number || ""} ${w.account_name || ""}`,
    status: (w) => rowStatusMeta(w).label,
    txid: (w) => String(w.txid || ""),
  };

  const depSortGetters = {
    when: (it) => String(it.created_at || ""),
    ref: (it) => String(it.refid || ""),
    amount: (it) => Number(it.amount) || 0,
    saldo: (it) => (it.saldo_after == null ? Number.NaN : Number(it.saldo_after)),
    status: (it) => depositView(it).label,
    note: (it) => String(it.message || ""),
  };

  const tfSortGetters = {
    user: (it) => String(tfParty(it).user || ""),
    dest: (it) => {
      const who = tfParty(it);
      return `${who.account || ""} ${who.name || ""}`;
    },
    when: (it) => String(it.tgl_entri || it.timestamp || ""),
    trx: (it) => String(it.kode ?? it.trxid ?? ""),
    product: (it) => ppProductLabel(String(it.kode_produk || it.product || "")),
    amount: (it) => Number(it.harga != null ? it.harga : it.qty) || 0,
    status: (it) => String(it.statusDesc || it.status_desc || ppStatusLabel(it.status)[0] || ""),
  };

  function sortDepositsDefault(items) {
    return items.slice().sort((a, b) => {
      const ka = String(a.created_at || "");
      const kb = String(b.created_at || "");
      if (ka && kb && ka !== kb) return ka < kb ? 1 : -1;
      return String(b.refid || "").localeCompare(String(a.refid || ""), undefined, { numeric: true });
    });
  }

  function sortTfDefault(items) {
    return items.slice().sort((a, b) => {
      const ka = String(a.tgl_entri || a.timestamp || "");
      const kb = String(b.tgl_entri || b.timestamp || "");
      if (ka && kb && ka !== kb) return ka < kb ? 1 : -1;
      return String(b.kode ?? b.trxid ?? "").localeCompare(String(a.kode ?? a.trxid ?? ""), undefined, { numeric: true });
    });
  }

  let wdBankFilter = "";
  const wdSelected = new Set();

  function bankKey(w) {
    const raw = String(w.bank_code || w.fund_method || "").trim();
    if (!raw || raw === "-" || raw.toLowerCase() === "none") return "LAINNYA";
    const first = raw.split(/[\/|,]/)[0].trim();
    return (first || "LAINNYA").toUpperCase().replace(/\s+/g, " ");
  }

  function baseFilteredRows() {
    const status = $("#filter-status")?.value || "";
    const user = ($("#filter-user")?.value || "").trim().toLowerCase();
    const rek = ($("#filter-rek")?.value || "").replace(/\D/g, "");
    const name = ($("#filter-name")?.value || "").trim().toLowerCase();
    const ref = ($("#filter-ref")?.value || "").trim().toLowerCase();
    const from = $("#filter-from")?.value || "";
    const to = $("#filter-to")?.value || "";
    return allRows.filter((w) => {
      if (status && statusKind(w.status) !== status) return false;
      const day = rowDay(w);
      if (from && (!day || day < from)) return false;
      if (to && (!day || day > to)) return false;
      if (!hasText(w.username, user)) return false;
      if (rek && !String(w.account_number || "").replace(/\D/g, "").includes(rek)) return false;
      if (!hasText(w.account_name, name)) return false;
      if (ref && ![w.txid, w.fund_method].join(" ").toLowerCase().includes(ref)) return false;
      return true;
    });
  }

  function filteredRows() {
    const base = baseFilteredRows();
    const rows = wdBankFilter
      ? base.filter((w) => bankKey(w) === wdBankFilter)
      : base;
    return applyHistSort("wd", rows, wdSortGetters, sortLikePanel);
  }

  function paintBankChips() {
    const box = $("#wd-bank-chips");
    if (!box) return;
    const base = baseFilteredRows();
    const counts = new Map();
    for (const w of base) {
      const key = bankKey(w);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    if (wdBankFilter && !counts.has(wdBankFilter)) wdBankFilter = "";
    const keys = [...counts.keys()].sort((a, b) => {
      const d = (counts.get(b) || 0) - (counts.get(a) || 0);
      return d || a.localeCompare(b);
    });
    const chips = [
      `<button type="button" class="hist-chip hist-bank-chip ${wdBankFilter ? "" : "is-on"}" data-bank="">Semua <small>${base.length}</small></button>`,
      ...keys.map((k) =>
        `<button type="button" class="hist-chip hist-bank-chip ${wdBankFilter === k ? "is-on" : ""}" data-bank="${esc(k)}">${esc(k)} <small>${counts.get(k)}</small></button>`
      ),
    ];
    box.innerHTML = chips.join("") || `<span class="text-faint text-xs">Belum ada bank di filter ini</span>`;
  }

  function syncBulkBar(items) {
    const bar = $("#wd-bulk-bar");
    const countEl = $("#wd-bulk-count");
    const checkAll = $("#wd-check-all");
    const pending = items.filter((w) => statusKind(w.status) === "pending" && !awdBusy(w));
    const pendingIds = pending.map((w) => String(w.txid || "")).filter(Boolean);
    // drop selections that are no longer pending/visible
    for (const id of [...wdSelected]) {
      if (!pendingIds.includes(id)) wdSelected.delete(id);
    }
    const n = wdSelected.size;
    if (bar) bar.classList.toggle("hidden", n === 0);
    if (countEl) countEl.textContent = `${n} dipilih`;
    if (checkAll) {
      checkAll.checked = pendingIds.length > 0 && pendingIds.every((id) => wdSelected.has(id));
      checkAll.indeterminate = n > 0 && !checkAll.checked;
      checkAll.disabled = pendingIds.length === 0;
    }
  }

  function actionButtons(w) {
    const kind = statusKind(w.status);
    const tx = esc(w.txid || "");
    if (awdBusy(w) || kind === "processing") {
      return `<span class="portal-act-wait">${awdBusy(w) ? "Auto WD memproses…" : "Menunggu worker…"}</span>`;
    }
    if (kind === "pending") {
      return `<div class="portal-actions">
        <button type="button" class="portal-act portal-act-ok" data-act="approve" data-txid="${tx}" title="Approve di panel">
          <i data-lucide="check"></i><span>Approve</span>
        </button>
        <button type="button" class="portal-act portal-act-no" data-act="reject" data-txid="${tx}" title="Reject di panel">
          <i data-lucide="x"></i><span>Reject</span>
        </button>
      </div>`;
    }
    return `<span class="portal-act-done">—</span>`;
  }

  function rowHtml(w, { withTrx = true, withCheck = true } = {}) {
    const meta = rowStatusMeta(w);
    const tx = String(w.txid || "");
    const pending = statusKind(w.status) === "pending" && !awdBusy(w);
    const checked = pending && wdSelected.has(tx) ? "checked" : "";
    const checkCell = withCheck
      ? `<td class="td-check">${pending
        ? `<input type="checkbox" class="wd-row-check" data-txid="${esc(tx)}" ${checked} />`
        : ""}</td>`
      : "";
    return `<tr class="${pending && wdSelected.has(tx) ? "is-selected" : ""}">
      ${checkCell}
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
        <div class="portal-status-cell">
          <div class="portal-status">
            <span class="badge badge-with-icon ${meta.badge}">
              <i data-lucide="${meta.icon}"></i><span>${esc(meta.label)}</span>
            </span>
            ${viaHtml(w)}
          </div>
          ${visibleTfError(w) ? `<div class="portal-tf-error">${esc(visibleTfError(w))}</div>` : ""}
        </div>
      </td>
      ${withTrx ? `<td class="mono portal-td-trx">${esc(w.txid || "—")}</td>` : ""}
      <td class="td-actions">${actionButtons(w)}</td>
    </tr>`;
  }

  function emptyRow(cols) {
    return `<tr><td colspan="${cols}" class="portal-empty">
      <div class="portal-empty-inner">
        <i data-lucide="inbox"></i>
        <div>Belum ada data</div>
        <p>History muncul setelah worker menyimpan transaksi.</p>
      </div>
    </td></tr>`;
  }

  let wdFunds = { key: "", fee: null, at: 0 };
  let wdFundsGen = 0;

  function wdFundsRange() {
    ensureRange("wd");
    const from = $("#filter-from")?.value || isoDate(new Date());
    const to = $("#filter-to")?.value || from;
    return { from, to, key: `${from}|${to}` };
  }

  function paintRowsSummary() {
    const items = filteredRows();
    const sum = items.reduce((a, w) => a + parseAmount(w.amount), 0);
    $("#rows-count").textContent = String(items.length);
    const summary = $("#rows-summary");
    if (!summary) return items;
    const note = !allRows.length
      ? "Belum ada history"
      : (items.length ? `${items.length} dari ${allRows.length} data` : "Tidak ada di filter ini");
    const bucket = (kind) => {
      const rows = items.filter((w) => statusKind(w.status) === kind);
      return { n: rows.length, sum: rows.reduce((a, w) => a + parseAmount(w.amount), 0) };
    };
    const pending = bucket("pending");
    const approved = bucket("approved");
    const rejected = bucket("rejected");
    const saldoText = ppState?.api_ok && ppState.saldo != null
      ? fmtRp(ppState.saldo)
      : (ppState?.configured ? "Rp …" : "Rp —");
    summary.innerHTML = `
      <div class="hist-stat hist-stat--money"><span>Saldo TF</span><strong>${esc(saldoText)}</strong><small>Siap transfer</small></div>
      <div class="hist-stat"><span>Pending</span><strong>${pending.n}</strong><small>Rp ${esc(fmtAmount(pending.sum))}</small></div>
      <div class="hist-stat"><span>Approved</span><strong>${approved.n}</strong><small>Rp ${esc(fmtAmount(approved.sum))}</small></div>
      <div class="hist-stat"><span>Rejected</span><strong>${rejected.n}</strong><small>Rp ${esc(fmtAmount(rejected.sum))}</small></div>
      <div class="hist-stat hist-stat--money"><span>Total nominal</span><strong>Rp ${esc(fmtAmount(sum))}</strong><small>${esc(note)}</small></div>`;
    return items;
  }

  async function ensureWdFunds(force = false) {
    if (!ppState?.configured) {
      wdFunds = { key: "", fee: null, at: 0 };
      paintRowsSummary();
      return;
    }
    const { from, to, key } = wdFundsRange();
    if (!force && wdFunds.key === key && wdFunds.fee != null && Date.now() - wdFunds.at < 60000) {
      paintRowsSummary();
      return;
    }
    if (!force && ppLedgerKey === key && ppTodayRaw && Date.now() - ppTodayAt < 60000) {
      const stats = sumSuccess(ppTodayRaw);
      wdFunds = { key, fee: stats.fee, at: Date.now() };
      paintRowsSummary();
      return;
    }
    const gen = ++wdFundsGen;
    try {
      const q = new URLSearchParams({ tgl_awal: from, tgl_akhir: to, limit: "1000" });
      const data = await api(`/api/portal/permatapay/history?${q}`);
      if (gen !== wdFundsGen || data.ok === false) return;
      const items = Array.isArray(data.items) ? data.items : [];
      const stats = sumSuccess(items);
      wdFunds = { key, fee: stats.fee, at: Date.now() };
      if (ppLedgerKey === key) {
        ppTodayRaw = items;
        ppTodayAt = Date.now();
        ppLedgerCapped = items.length >= 1000;
        paintLedger();
      }
      paintRowsSummary();
    } catch {
      if (gen === wdFundsGen) paintRowsSummary();
    }
  }

  function renderTable() {
    paintBankChips();
    const items = paintRowsSummary();
    syncBulkBar(items);
    const rowsHtml = items.map((w) => rowHtml(w)).join("") || emptyRow(8);
    const previewHtml = pendingPreviewHtml();
    const rowsEl = $("#rows");
    const previewEl = $("#preview-rows");
    const rowsChanged = setHtml(rowsEl, rowsHtml);
    const previewChanged = setHtml(previewEl, previewHtml);
    paintHistSortHeaders("wd");
    if (rowsChanged || previewChanged) lucideCreate();
    if (currentSection === "history") ensureWdFunds(false).catch(() => {});
  }

  function pendingPreviewHtml() {
    const pending = sortLikePanel(allRows.filter((w) => statusKind(w.status) === "pending" && !awdBusy(w))).slice(0, 6);
    return pending.map((w) => rowHtml(w, { withTrx: false, withCheck: false })).join("")
      || `<tr><td colspan="6" class="portal-empty"><div class="portal-empty-inner"><i data-lucide="circle-check"></i><div>Tidak ada pending</div></div></td></tr>`;
  }

  function setHtml(el, html) {
    if (!el) return false;
    if (el.dataset.snap === html && el.dataset.snapLive === "1") return false;
    el.dataset.snap = html;
    el.dataset.snapLive = "1";
    el.innerHTML = html;
    return true;
  }

  function holdTable(el, html) {
    if (!el) return;
    el.dataset.snapLive = "0";
    el.innerHTML = html;
  }

  function toCsv(items) {
    const headers = ["Waktu", "Member", "Nominal", "Bank", "No Rek", "Nama Rek", "Status", "Sumber", "Trx", "Metode"];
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
        viaMeta(w)?.label || "",
        w.txid || "",
        w.fund_method || "",
      ].map((v) => `"${String(v).replace(/"/g, '""')}"`);
      lines.push(cells.join(","));
    }
    return "\uFEFF" + lines.join("\r\n");
  }

  function downloadCsv(items, suffix = "all") {
    if (!items.length) {
      toast("Tidak ada data untuk diexport", "err");
      return;
    }
    const blob = new Blob([toCsv(items)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `autowd-${shopSlug}-${suffix}-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast(`Export ${items.length} baris`);
  }

  let rowsStamp = "";

  function withdrawalStamp(items) {
    let out = String(items.length);
    for (let i = 0; i < items.length; i++) {
      const w = items[i];
      out += `|${w.txid || w.id || ""}:${w.status || ""}:${w.updated_at || ""}:${w.action_error || ""}:${w.amount || ""}`;
    }
    return out;
  }

  async function loadRows() {
    // 200 cukup untuk antrian + jejak AWD; 500 membengkak payload tanpa manfaat UX.
    const data = await api("/api/portal/withdrawals?limit=200");
    const items = data.items || [];
    const stamp = withdrawalStamp(items);
    if (stamp === rowsStamp) return;
    rowsStamp = stamp;
    allRows = items;
    renderKpis(allRows);
    renderTable();
    noteWithdrawals(allRows);
    noteTfErrors(allRows);
  }

  function visibleTfError(w) {
    const text = String(w?.action_error || "");
    if (!text) return "";
    if (statusKind(w.status) === "approved" && /masih dicek/i.test(text)) return "";
    return text.replace(/\s*lalu reject jika nomornya tidak valid\.?/i, "").trim();
  }

  function noteTfErrors(items) {
    const rows = (items || []).filter((w) => {
      const text = visibleTfError(w);
      if (!text) return false;
      // Progress Auto WD bukan error — jangan toast sebagai gagal.
      if (awdBusy(w) && (/^Auto WD:/i.test(text) || /Timeout menunggu hasil TF/i.test(text))) return false;
      return true;
    });
    const freshKeys = takeNew(
      "tferr",
      "me",
      rows.map((w) => `${w.txid}:${w.action_error_id || w.action_error}`),
    );
    if (!freshKeys.length) return;
    const fresh = rows.filter((w) => freshKeys.includes(`${w.txid}:${w.action_error_id || w.action_error}`));
    const w = fresh[0];
    liveNotice({
      title: fresh.length === 1 ? "Transfer gagal" : `${fresh.length} transfer gagal`,
      detail: fresh.length === 1
        ? `${w.username || "Member"} · ${w.action_error}`
        : "Lihat alasan di baris withdraw",
      amount: fresh.length === 1 ? `Rp ${fmtAmount(w.amount)}` : "",
      tone: "warn",
      icon: "circle-alert",
      section: "dashboard",
    });
  }

  function digitsOnly(v) {
    return String(v ?? "").replace(/\D/g, "");
  }

  function fmtRpInput(n) {
    const d = digitsOnly(n);
    if (!d) return "";
    return Number(d).toLocaleString("id-ID");
  }

  function fmtRpLabel(n) {
    const d = digitsOnly(n);
    if (!d) return "Rp 0";
    return `Rp ${Number(d).toLocaleString("id-ID")}`;
  }

  function wireRpField(inputId, previewId) {
    const inp = $(inputId);
    const prev = $(previewId);
    if (!inp) return;
    const sync = () => {
      const raw = digitsOnly(inp.value);
      inp.value = raw ? Number(raw).toLocaleString("id-ID") : "";
      if (prev) prev.textContent = fmtRpLabel(raw);
    };
    inp.addEventListener("input", sync);
    inp.addEventListener("blur", sync);
    sync();
  }

  let ppState = null;
  let ppSendRef = "";
  let ppSendKey = "";

  function fmtRp(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return "Rp —";
    return `Rp ${v.toLocaleString("id-ID")}`;
  }

  function parseAmount(raw) {
    const digits = String(raw || "").replace(/\D/g, "");
    return digits ? Number(digits) : 0;
  }

  function paintSaldo() {
    const d = ppState;
    const configured = !!d?.configured;
    const saldoText = d?.api_ok && d.saldo != null ? fmtRp(d.saldo) : configured ? "Memuat…" : "Belum dihubungkan";
    const meta = !configured
      ? "Hubungkan akun saldo toko ini"
      : d?.api_ok
        ? (d.message || "Saldo toko ini")
        : (d?.hint || d?.message || "Saldo belum terbaca");
    const dash = $("#dash-saldo");
    const dashMeta = $("#dash-saldo-meta");
    if (dash) dash.textContent = saldoText;
    if (dashMeta) dashMeta.textContent = meta;
    const banner = dash?.closest(".portal-saldo-banner");
    if (banner) {
      banner.classList.toggle("is-ok", !!(configured && d?.api_ok));
      banner.classList.toggle("is-bad", !!(configured && d && d.api_ok === false));
    }
    $("#portal-pp-empty")?.classList.toggle("hidden", !!configured);
    $("#portal-pp-ready")?.classList.toggle("hidden", !configured);
    $$("[data-pp-locked]").forEach((el) => el.classList.toggle("hidden", configured));
    $$("[data-pp-work]").forEach((el) => el.classList.toggle("hidden", !configured));
    const saldoTextLive = saldoText === "Belum dihubungkan" ? "Rp —" : saldoText;
    const saldoEl = $("#portal-pp-saldo");
    const metaEl = $("#portal-pp-meta");
    if (saldoEl) saldoEl.textContent = saldoTextLive;
    if (metaEl) metaEl.textContent = meta;
    $$(".portal-pp-saldo-live").forEach((el) => { el.textContent = saldoTextLive; });
    $$(".portal-pp-meta-live").forEach((el) => { el.textContent = meta; });
    const account = $("#portal-pp-account");
    const user = d?.username || "—";
    const member = d?.member_id || "—";
    if (account) account.textContent = configured ? `${user} · ${member}` : "";
    const conn = ppStatusMeta(d?.api_status);
    const statusEl = $("#portal-pp-status");
    const pill = $("#portal-pp-status-pill");
    const ready = ppReadyTone(d || {});
    if (statusEl) {
      statusEl.textContent = configured ? conn.label : "Belum dihubungkan";
      statusEl.className = `pp-metric-value pp-metric-value--${configured ? conn.tone : "warn"}`;
    }
    const tfEl = $("#portal-pp-tf");
    if (tfEl) {
      tfEl.textContent = d?.tf_ready ? "Aktif" : "Belum aktif";
      tfEl.className = `pp-metric-value pp-metric-value--${d?.tf_ready ? "ok" : "warn"}`;
    }
    const credEl = $("#portal-pp-cred");
    if (credEl) {
      credEl.textContent = configured ? "Terkonfigurasi" : "Belum lengkap";
      credEl.className = `pp-metric-value pp-metric-value--${configured ? "ok" : "warn"}`;
    }
    if (pill) {
      pill.innerHTML = `<i data-lucide="${ready.icon}"></i>${esc(configured ? ready.label : "Belum dihubungkan")}`;
      pill.className = `pp-pill pp-pill--${configured ? ready.tone : "warn"}`;
    }
    if (metaEl && configured && d?.checked_at && d?.api_ok) metaEl.textContent = `Diperbarui ${fmtAgo(d.checked_at)}`;
    paintPortalActions(d);
    paintLedger();
    if (currentSection === "saldo" || currentSection === "deposit" || currentSection === "kirim") {
      ensureTodayLedger().catch(() => {});
    }
    if ($("#rows-summary")) paintRowsSummary();
    const sel = $("#pp-test-product");
    if (sel && d?.product_options && !sel.dataset.ready) {
      sel.innerHTML = `<option value="">Pilih tujuan…</option>` +
        d.product_options.map((o) => `<option value="${esc(o.code)}">${esc(o.label)}</option>`).join("");
      sel.dataset.ready = "1";
    }
    if (configured) {
      const userInput = $("#pp-username");
      const memberInput = $("#pp-member");
      if (userInput && !userInput.value) userInput.value = d.username || "";
      if (memberInput && !memberInput.value) memberInput.value = d.member_id || "";
    }
    lucideCreate();
  }

  function fmtAgo(iso) {
    if (!iso) return "baru saja";
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return String(iso);
    const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (sec < 60) return `${sec} dtk lalu`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m lalu`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}j lalu`;
    return `${Math.floor(sec / 86400)}h lalu`;
  }

  function ppStatusMeta(st) {
    const s = String(st || "");
    if (s === "ok") return { label: "Terhubung", tone: "ok", icon: "wifi" };
    if (s === "ip_blocked") return { label: "IP diblokir", tone: "warn", icon: "shield-off" };
    if (s === "auth_error") return { label: "Auth gagal", tone: "danger", icon: "key-round" };
    if (s === "not_configured") return { label: "Belum dikonfigurasi", tone: "neutral", icon: "settings-2" };
    if (s === "unreachable") return { label: "Tidak terjangkau", tone: "danger", icon: "unplug" };
    if (s === "error") return { label: "Gagal", tone: "danger", icon: "alert-circle" };
    if (s === "idle") return { label: "Memuat", tone: "neutral", icon: "loader" };
    return { label: "Menunggu", tone: "neutral", icon: "loader" };
  }

  function ppReadyTone(d) {
    if (d?.tf_ready) return { label: "Siap transfer", tone: "ok", icon: "check-circle-2" };
    const meta = ppStatusMeta(d?.api_status);
    if (!d?.api_ok) return { label: meta.label, tone: meta.tone, icon: meta.icon };
    if (!d?.pin_ready) return { label: "PIN belum diisi", tone: "warn", icon: "shield-alert" };
    return { label: "Belum siap", tone: "warn", icon: "alert-circle" };
  }

  function paintPortalActions(d) {
    const box = $("#portal-pp-actions");
    if (!box || !d?.configured) {
      if (box) box.classList.add("hidden");
      return;
    }
    const items = [];
    if (d.api_status === "ip_blocked") {
      items.push({ title: "Whitelist IP server", detail: "Daftarkan IP server ini di akun mitra agar saldo bisa dibaca." });
    } else if (d.api_status === "auth_error") {
      items.push({ title: "Perbaiki akun", detail: "Cek ulang username, API key, dan Member ID." });
    } else if (d.api_status === "unreachable") {
      items.push({ title: "Koneksi gagal", detail: d.message || "Server tidak bisa menghubungi gateway transfer." });
    } else if (!d.api_ok && d.api_status !== "idle") {
      items.push({ title: "Saldo belum bisa dibaca", detail: d.hint || d.message || "Coba refresh beberapa saat lagi." });
    }
    if (!d.pin_ready) {
      items.push({ title: "Isi PIN dan password", detail: "Lengkapi PIN dan password di formulir akun agar top-up dan transfer bisa jalan." });
    }
    if (!items.length) {
      box.className = "pp-actions-panel pp-actions-panel--ok";
      box.innerHTML = `
        <div class="pp-saldo-ready">
          <div class="pp-actions-head">
            <i data-lucide="check-circle-2"></i>
            <div>
              <h2>Semua siap</h2>
              <p>Saldo terbaca dan transfer dapat berjalan.</p>
            </div>
          </div>
          <ul class="pp-saldo-ready-points">
            <li>Saldo terbaca</li>
            <li>Akun terhubung</li>
            <li>Transfer dapat berjalan</li>
          </ul>
        </div>`;
      return;
    }
    box.className = "pp-actions-panel";
    box.innerHTML = `
      <div class="pp-actions-head">
        <i data-lucide="list-checks"></i>
        <div>
          <h2>Perlu ditindaklanjuti</h2>
          <p>Selesaikan agar saldo terbaca dan transfer berjalan.</p>
        </div>
      </div>
      <ol class="pp-actions-list">
        ${items.map((it) => `<li><div><strong>${esc(it.title)}</strong><span>${esc(it.detail)}</span></div></li>`).join("")}
      </ol>`;
  }

  async function loadSaldo(refresh = true) {
    const prev = ppState;
    try {
      const data = await api(`/api/portal/permatapay?refresh=${refresh ? 1 : 0}`);
      if (
        prev && prev.api_ok && prev.saldo != null && data?.configured &&
        (data.saldo == null || data.api_ok === false)
      ) {
        data.saldo = prev.saldo;
        data.api_ok = true;
        if (!data.message || data.message === "Memuat saldo…") data.message = prev.message || "Sukses";
      }
      ppState = data;
      paintSaldo();
      if (data?.api_ok && data.saldo != null) noteSaldo("portal", data.saldo);
    } catch (ex) {
      const dashMeta = $("#dash-saldo-meta");
      if (dashMeta && dashMeta.textContent === "Memuat…") {
        dashMeta.textContent = ex.message || "Saldo belum terbaca";
      }
      throw ex;
    }
    return ppState;
  }

  function loadDashSaldo() {
    loadSaldo(false).then((data) => {
      if (data?.configured && !(data.api_ok && data.saldo != null)) return loadSaldo(true);
    }).catch(() => {});
  }

  function cleanCopy(v) {
    return String(v || "").replace(/PermataPay/gi, "saldo").replace(/permatapay\.com/gi, "").trim();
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
    const opt = Array.isArray(ppState?.product_options)
      ? ppState.product_options.find((o) => String(o.code).toUpperCase() === c)
      : null;
    return opt?.label || c;
  }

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
    const text = cleanCopy(raw || "");
    const amt = text.match(/Rp\.?\s*([\d][\d.,]*)/i);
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
    let s = esc(cleanCopy(raw || ""));
    if (!s || s === "—") return s || "—";
    s = s.replace(/(Rp\.?\s*[\d][\d.,]*)/gi, '<strong class="pp-dep-hl pp-dep-hl--amt">$1</strong>');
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

  function ppReceiptHtml({ tone = "neutral", icon = "info", title, subtitle = "", amount = null, summary = [], rows = [], message = "", messageLabel = "Pesan", messageInDetails = false, detailLabel = "Lihat detail", actions = "" }) {
    const summaryHtml = ppRowsHtml(summary);
    const detailHtml = ppRowsHtml(rows);
    const note = cleanCopy(message);
    const noteHtml = note ? `<div class="pp-receipt-note"><span class="pp-receipt-note-label">${esc(messageLabel)}</span>${ppHighlightDepositMsg(note)}</div>` : "";
    const moreInner = `${detailHtml ? `<dl class="pp-receipt-rows pp-receipt-rows--more">${detailHtml}</dl>` : ""}${messageInDetails ? noteHtml : ""}`;
    const hasMore = !!moreInner.trim();
    return `
      <div class="pp-receipt pp-receipt--${tone}">
        <div class="pp-receipt-hero">
          <div class="pp-receipt-badge"><i data-lucide="${icon}"></i></div>
          <div class="pp-receipt-title">${esc(title)}</div>
          ${subtitle ? `<div class="pp-receipt-sub">${esc(cleanCopy(subtitle))}</div>` : ""}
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

  function ppNow() {
    return new Date().toLocaleString("id-ID", {
      day: "2-digit", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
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

  let ppHistItems = [];

  function tfParty(it) {
    const user = String(it.wd_user || "").trim();
    const name = String(it.wd_name || "").trim();
    const bank = String(it.wd_bank || "").trim() || ppProductLabel(it.kode_produk || it.product || "");
    const account = String(it.wd_account || it.tujuan || "").trim();
    return { user, name, bank: bank === "—" ? "" : bank, account };
  }

  function tfWhoCells(it) {
    const who = tfParty(it);
    const lines = [
      who.name ? `<div class="pp-tf-name">${esc(who.name)}</div>` : "",
      who.bank ? `<div class="pp-tf-bank">${esc(who.bank)}</div>` : "",
      who.account ? `<div class="pp-tf-rek">${esc(who.account)}</div>` : "",
    ].filter(Boolean).join("") || `<div class="pp-tf-name">—</div>`;
    return `<td><div class="pp-tf-user">${esc(who.user || "—")}</div></td><td class="pp-tf-dest">${lines}</td>`;
  }

  function xlsxCol(index) {
    let n = index + 1;
    let out = "";
    while (n > 0) {
      const rem = (n - 1) % 26;
      out = String.fromCharCode(65 + rem) + out;
      n = Math.floor((n - 1) / 26);
    }
    return out;
  }

  function xlsxCrc32(data) {
    let crc = 0xffffffff;
    for (let i = 0; i < data.length; i++) {
      crc ^= data[i];
      for (let bit = 0; bit < 8; bit++) {
        crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function xlsxXml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
    }[ch]));
  }

  function xlsxBlob(sheetName, headers, rows) {
    const enc = new TextEncoder();
    const safeName = String(sheetName || "Riwayat").replace(/[\\/?*[\]:]/g, " ").slice(0, 31) || "Riwayat";
    const head = headers.map((label, i) => `<c r="${xlsxCol(i)}1" t="inlineStr"><is><t>${xlsxXml(label)}</t></is></c>`).join("");
    const body = rows.map((row, ri) => {
      const r = ri + 2;
      const cells = row.map((value, ci) => {
        const ref = `${xlsxCol(ci)}${r}`;
        if (typeof value === "number" && Number.isFinite(value)) return `<c r="${ref}"><v>${value}</v></c>`;
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xlsxXml(value)}</t></is></c>`;
      }).join("");
      return `<row r="${r}">${cells}</row>`;
    }).join("");
    const files = [
      ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`],
      ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xlsxXml(safeName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
      ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`],
      ["xl/worksheets/sheet1.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">${head}</row>${body}</sheetData></worksheet>`],
    ];
    const parts = [];
    const central = [];
    let offset = 0;
    const dosDate = (46 << 9) | (12 << 5) | 12;
    const dosTime = (12 << 11);
    for (const [name, text] of files) {
      const nameBytes = enc.encode(name);
      const data = enc.encode(text);
      const crc = xlsxCrc32(data);
      const local = new Uint8Array(30 + nameBytes.length);
      const view = new DataView(local.buffer);
      view.setUint32(0, 0x04034b50, true);
      view.setUint16(4, 20, true);
      view.setUint16(8, 0, true);
      view.setUint16(10, dosTime, true);
      view.setUint16(12, dosDate, true);
      view.setUint32(14, crc, true);
      view.setUint32(18, data.length, true);
      view.setUint32(22, data.length, true);
      view.setUint16(26, nameBytes.length, true);
      local.set(nameBytes, 30);
      parts.push(local, data);
      const cen = new Uint8Array(46 + nameBytes.length);
      const cenView = new DataView(cen.buffer);
      cenView.setUint32(0, 0x02014b50, true);
      cenView.setUint16(4, 20, true);
      cenView.setUint16(6, 20, true);
      cenView.setUint16(12, dosTime, true);
      cenView.setUint16(14, dosDate, true);
      cenView.setUint32(16, crc, true);
      cenView.setUint32(20, data.length, true);
      cenView.setUint32(24, data.length, true);
      cenView.setUint16(28, nameBytes.length, true);
      cenView.setUint32(42, offset, true);
      cen.set(nameBytes, 46);
      central.push(cen);
      offset += local.length + data.length;
    }
    const centralStart = offset;
    let centralSize = 0;
    central.forEach((part) => { centralSize += part.length; });
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, 0x06054b50, true);
    endView.setUint16(8, files.length, true);
    endView.setUint16(10, files.length, true);
    endView.setUint32(12, centralSize, true);
    endView.setUint32(16, centralStart, true);
    return new Blob([...parts, ...central, end], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
  }

  function exportTfExcel() {
    if (!filteredTfItems().length) {
      toast("Tidak ada data untuk diexport", "err");
      return;
    }
    const headers = ["Username", "Nama", "Bank", "No Rekening", "Waktu", "TrxID", "Produk", "Nominal", "Status"];
    const rows = filteredTfItems().map((it) => {
      const who = tfParty(it);
      const whenRaw = String(it.tgl_entri || it.timestamp || "").replace("T", " ").slice(0, 19);
      const kode = String(it.kode ?? it.trxid ?? "");
      const prodCode = String(it.kode_produk || it.product || "");
      const [label] = ppStatusLabel(it.status);
      const rawAmount = it.harga != null ? it.harga : it.qty;
      const amount = rawAmount != null && rawAmount !== "" && Number.isFinite(Number(rawAmount)) ? Number(rawAmount) : "";
      return [
        who.user,
        who.name,
        who.bank,
        who.account,
        whenRaw,
        ppDisplayTrxId(kode, it.tgl_entri),
        ppProductLabel(prodCode),
        amount,
        String(it.statusDesc || it.status_desc || label || ""),
      ];
    });
    const blob = xlsxBlob("History TF", headers, rows);
    const stamp = new Date().toISOString().slice(0, 10);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `riwayat-tf-${shopSlug}-${stamp}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast(`Excel ${filteredTfItems().length} baris`);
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
        ? `<button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-pp-trx="${esc(trxid)}"><i data-lucide="scan-search"></i><span>Cek status</span></button>`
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

  function isoDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function rangeBounds(key) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const add = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
    if (key === "today") return [today, today];
    if (key === "yesterday") return [add(today, -1), add(today, -1)];
    if (key === "week") {
      const day = today.getDay();
      const monday = add(today, day === 0 ? -6 : 1 - day);
      return [monday, today];
    }
    if (key === "lastweek") {
      const day = today.getDay();
      const monday = add(today, day === 0 ? -6 : 1 - day);
      return [add(monday, -7), add(monday, -1)];
    }
    if (key === "month") return [new Date(today.getFullYear(), today.getMonth(), 1), today];
    if (key === "lastmonth") {
      return [
        new Date(today.getFullYear(), today.getMonth() - 1, 1),
        new Date(today.getFullYear(), today.getMonth(), 0),
      ];
    }
    return null;
  }

  const rangeReady = {};
  function setRange(group, key, reload) {
    const root = document.querySelector(`[data-range-group="${group}"]`);
    if (!root) return;
    root.querySelectorAll("[data-range]").forEach((btn) => btn.classList.toggle("is-on", btn.dataset.range === key));
    document.querySelector(`[data-range-custom="${group}"]`)?.classList.toggle("hidden", key !== "custom");
    const bounds = rangeBounds(key);
    const from = document.querySelector(`[data-range-from="${group}"]`);
    const to = document.querySelector(`[data-range-to="${group}"]`);
    if (bounds && from && to) {
      from.value = isoDate(bounds[0]);
      to.value = isoDate(bounds[1]);
    }
    rangeReady[group] = key;
    if (!reload) return;
    if (group === "wd") {
      renderTable();
      ensureWdFunds(true).catch(() => {});
    }
    if (group === "tf") loadPortalHistory();
    if (group === "saldo") ensureTodayLedger(true);
    if (group === "rekap") loadRekap();
    if (group === "dep") renderDepositTable();
  }

  function ensureRange(group) {
    if (rangeReady[group]) return;
    setRange(group, "today", false);
  }

  function tfParts(it) {
    const qty = Number(it.qty);
    const harga = Number(it.harga);
    const hasQty = Number.isFinite(qty);
    const hasHarga = Number.isFinite(harga);
    const nominal = hasQty ? qty : (hasHarga ? harga : 0);
    const charged = hasHarga ? harga : nominal;
    const fee = hasQty && hasHarga && harga >= qty ? harga - qty : 0;
    return { nominal, charged, fee };
  }

  function sumSuccess(items) {
    return (items || []).reduce((a, it) => {
      if (Number(it.status) !== 20) return a;
      const p = tfParts(it);
      a.nominal += p.nominal;
      a.fee += p.fee;
      a.charged += p.charged;
      a.count += 1;
      return a;
    }, { nominal: 0, fee: 0, charged: 0, count: 0 });
  }

  const LEDGER_WORD = {
    today: "hari ini",
    yesterday: "kemarin",
    week: "minggu ini",
    lastweek: "minggu lalu",
    month: "bulan ini",
    lastmonth: "bulan lalu",
    custom: "rentang dipilih",
  };

  let ppTodayRaw = null;
  let ppTodayAt = 0;
  let ppLedgerKey = "";
  let ppLedgerCapped = false;
  let ppLedgerGen = 0;

  function paintLedger() {
    const stats = ppTodayRaw ? sumSuccess(ppTodayRaw) : null;
    const out = $("#portal-ledger-out");
    const fee = $("#portal-ledger-fee");
    const all = $("#portal-ledger-all");
    const label = $("#portal-ledger-label");
    const note = $("#portal-ledger-note");
    if (label) label.textContent = `Tertransfer ${LEDGER_WORD[rangeReady.saldo] || "hari ini"}`;
    if (!out) return;
    out.textContent = stats ? fmtRp(stats.nominal) : "Rp —";
    if (fee) fee.textContent = stats ? fmtRp(stats.fee) : "Rp —";
    if (all) all.textContent = stats ? fmtRp(stats.charged) : "Rp —";
    if (note) note.textContent = stats && ppLedgerCapped ? "Maks 1.000 transaksi" : "";
  }

  async function ensureTodayLedger(force = false) {
    if (!ppState?.configured) return;
    ensureRange("saldo");
    const from = document.querySelector('[data-range-from="saldo"]')?.value || isoDate(new Date());
    const to = document.querySelector('[data-range-to="saldo"]')?.value || from;
    const key = `${from}|${to}`;
    if (!force && ppTodayRaw && ppLedgerKey === key && Date.now() - ppTodayAt < 60000) {
      paintLedger();
      return;
    }
    const gen = ++ppLedgerGen;
    if (force) {
      const out = $("#portal-ledger-out");
      const fee = $("#portal-ledger-fee");
      const all = $("#portal-ledger-all");
      const note = $("#portal-ledger-note");
      if (out) out.textContent = "Rp …";
      if (fee) fee.textContent = "Rp …";
      if (all) all.textContent = "Rp …";
      if (note) note.textContent = "";
    }
    try {
      const q = new URLSearchParams({ tgl_awal: from, tgl_akhir: to, limit: "1000" });
      const data = await api(`/api/portal/permatapay/history?${q}`);
      if (gen !== ppLedgerGen || data.ok === false) return;
      ppTodayRaw = Array.isArray(data.items) ? data.items : [];
      ppLedgerKey = key;
      ppLedgerCapped = ppTodayRaw.length >= 1000;
      ppTodayAt = Date.now();
      paintLedger();
    } catch {
      if (gen === ppLedgerGen) paintLedger();
    }
  }

  let rekapGen = 0;

  function jakartaDay(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    const d = new Date(s.includes("T") ? s : s.replace(" ", "T"));
    if (Number.isNaN(d.getTime())) return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : "";
    return new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Jakarta",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  }

  function rekapCard(label, value, small) {
    return `<div class="hist-stat hist-stat--money"><span>${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(small)}</small></div>`;
  }

  async function loadRekap() {
    ensureRange("rekap");
    const from = document.querySelector('[data-range-from="rekap"]')?.value || isoDate(new Date());
    const to = document.querySelector('[data-range-to="rekap"]')?.value || from;
    const box = $("#rekap-summary");
    const note = $("#rekap-note");
    const gen = ++rekapGen;
    if (box && !box.dataset.ready) {
      box.innerHTML = rekapCard("Memuat", "…", `${from} – ${to}`);
    }
    try {
      const q = new URLSearchParams({ tgl_awal: from, tgl_akhir: to, limit: "1000" });
      const [deps, hist] = await Promise.all([
        api("/api/portal/deposits?limit=200"),
        api(`/api/portal/permatapay/history?${q}`),
        loadSaldo(false).catch(() => null),
      ]);
      if (gen !== rekapGen) return;
      const stored = Array.isArray(deps.items) ? deps.items : [];
      const inPeriod = stored.filter((it) => {
        const day = jakartaDay(it.created_at);
        return day && day >= from && day <= to;
      });
      const credited = inPeriod.filter((it) => depositView(it).kind === "in");
      const waiting = inPeriod.filter((it) => depositView(it).kind === "wait");
      const sumAmt = (rows) => rows.reduce((a, it) => a + (Number(it.amount) || 0), 0);
      const tfItems = Array.isArray(hist.items) ? hist.items : [];
      const stats = sumSuccess(tfItems);
      const saldo = ppState?.api_ok && ppState.saldo != null ? fmtRp(ppState.saldo) : "Rp —";
      const period = LEDGER_WORD[rangeReady.rekap] || "periode ini";
      if (box) {
        box.dataset.ready = "1";
        box.innerHTML = [
          rekapCard("Saldo sekarang", saldo, "Saldo live toko ini"),
          rekapCard("Deposit masuk", fmtRp(sumAmt(credited)), `${credited.length} tiket ${period}`),
          rekapCard("Menunggu", fmtRp(sumAmt(waiting)), `${waiting.length} tiket belum masuk`),
          rekapCard("Terpakai", fmtRp(stats.nominal), `${stats.count} transfer sukses`),
          rekapCard("Fee", fmtRp(stats.fee), "Dari transfer sukses"),
          rekapCard("Total terpotong", fmtRp(stats.charged), "Terpakai + fee"),
        ].join("");
      }
      const caps = [];
      if (stored.length >= 200) caps.push("deposit memakai 200 tiket terakhir");
      if (tfItems.length >= 1000) caps.push("transfer memakai maks 1.000 data");
      if (note) {
        note.textContent = `Saldo sekarang tidak dihitung dari periode. Deposit masuk hanya tiket yang sudah masuk saldo. Terpakai adalah nominal yang dikirim, fee selisihnya, total terpotong keduanya.${caps.length ? ` ${caps.join(", ")}.` : ""}`;
      }
    } catch (ex) {
      if (gen !== rekapGen) return;
      if (box) box.innerHTML = rekapCard("Rekap", "Gagal", ex.message || "Tidak bisa memuat");
    }
  }

  function depositView(it) {
    const msg = String(it?.message || "");
    const n = Number(it?.status);
    const pinRejected = /pin\s+yang\s+anda\s+masukkan\s+salah/i.test(msg);
    if (pinRejected) return { label: "Gagal", tone: "danger", kind: "fail" };
    const credited =
      it?.saldo_after != null
      || /ditambahkan/i.test(msg)
      || /saldo sudah masuk/i.test(msg);
    if (credited) return { label: "Saldo masuk", tone: "ok", kind: "in" };
    if ([40, 43, 45, 46, 47, 50, 52, 55].includes(n)) return { label: "Gagal", tone: "danger", kind: "fail" };
    if (/kadaluarsa/i.test(msg) && !/sebelum tiket kadaluarsa/i.test(msg)) return { label: "Kadaluarsa", tone: "danger", kind: "fail" };
    return { label: "Menunggu TF", tone: "warn", kind: "wait" };
  }

  function fmtWhen(raw) {
    const s = String(raw || "").trim();
    if (!s) return "—";
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return "—";
    return new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Jakarta",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).format(d);
  }

  let depItems = [];

  function filteredDeposits() {
    const key = rangeReady.dep || "all";
    const status = $("#dep-status")?.value || "";
    const ref = ($("#dep-ref")?.value || "").trim().toLowerCase();
    const from = key === "all" ? "" : (document.querySelector('[data-range-from="dep"]')?.value || "");
    const to = key === "all" ? "" : (document.querySelector('[data-range-to="dep"]')?.value || from);
    const filtered = depItems.filter((it) => {
      const view = depositView(it);
      if (status && view.kind !== status) return false;
      if (ref && !String(it.refid || "").toLowerCase().includes(ref)) return false;
      if (from || to) {
        const day = jakartaDay(it.created_at);
        if (!day || (from && day < from) || (to && day > to)) return false;
      }
      return true;
    });
    return applyHistSort("dep", filtered, depSortGetters, sortDepositsDefault);
  }

  function paintDepositSummary(items) {
    const box = $("#pp-dep-summary");
    if (!box) return;
    const list = items || [];
    const viewed = list.map((it) => ({ it, view: depositView(it) }));
    const credited = viewed.filter((row) => row.view.kind === "in");
    const waiting = viewed.filter((row) => row.view.kind === "wait");
    const failed = viewed.filter((row) => row.view.kind === "fail");
    const sumOf = (rows) => rows.reduce((a, row) => a + (Number(row.it.amount) || 0), 0);
    const cap = depItems.length >= 200 ? "200 tiket terakhir" : "Sesuai filter";
    box.innerHTML = `
      <div class="hist-stat hist-stat--money"><span>Total deposit</span><strong>${esc(fmtRp(sumOf(credited)))}</strong><small>${credited.length} tiket masuk</small></div>
      <div class="hist-stat"><span>Menunggu</span><strong>${waiting.length}</strong><small>Rp ${esc(fmtAmount(sumOf(waiting)))}</small></div>
      <div class="hist-stat"><span>Gagal</span><strong>${failed.length}</strong><small>Rp ${esc(fmtAmount(sumOf(failed)))}</small></div>
      <div class="hist-stat"><span>Tiket</span><strong>${list.length}</strong><small>${esc(cap)}</small></div>`;
  }

  function renderDepositTable() {
    const tbody = $("#pp-dep-hist-rows");
    const items = filteredDeposits();
    paintDepositSummary(items);
    paintHistSortHeaders("dep");
    const countEl = $("#pp-dep-hist-count");
    if (countEl) countEl.textContent = String(items.length);
    if (!tbody) return;
    if (!depItems.length) {
      setHtml(tbody, `<tr><td colspan="6" class="ptb-empty">Belum ada tiket deposit</td></tr>`);
      return;
    }
    if (!items.length) {
      setHtml(tbody, `<tr><td colspan="6" class="ptb-empty">Tidak ada tiket untuk filter ini</td></tr>`);
      return;
    }
    const html = items.map((it) => {
      const view = depositView(it);
      return `<tr>
        <td class="pp-hist-when">${esc(fmtWhen(it.created_at))}</td>
        <td><span class="pp-trx-id"><span>${esc(it.refid || "—")}</span></span></td>
        <td class="pp-num">${esc(it.amount != null ? fmtRp(it.amount) : "—")}</td>
        <td class="pp-num">${esc(it.saldo_after != null ? fmtRp(it.saldo_after) : "—")}</td>
        <td><span class="pp-pill pp-pill--${view.tone}">${esc(view.label)}</span></td>
        <td class="pp-dep-msg">${ppHighlightDepositMsg(it.message || "—")}</td>
      </tr>`;
    }).join("");
    setHtml(tbody, html);
  }

  async function loadPortalDeposits(quiet = false) {
    const tbody = $("#pp-dep-hist-rows");
    if (!tbody) return;
    if (!quiet && tbody.dataset.snapLive !== "1") {
      holdTable(tbody, `<tr><td colspan="6" class="ptb-empty">Memuat riwayat…</td></tr>`);
    }
    try {
      const data = await api("/api/portal/deposits?limit=200");
      depItems = Array.isArray(data.items) ? data.items : [];
      noteDeposits(depItems);
      renderDepositTable();
    } catch (ex) {
      if (!quiet) holdTable(tbody, `<tr><td colspan="6" class="ptb-empty">${esc(ex.message || "Gagal muat riwayat")}</td></tr>`);
    }
  }

  function tfTone(it) {
    const n = Number(it.status);
    if (n === 20) return "ok";
    if ([0, 1, 2, 200].includes(n)) return "process";
    return "fail";
  }

  function filteredTfItems() {
    const status = $("#pp-hist-status")?.value || "";
    const user = ($("#pp-hist-user")?.value || "").trim().toLowerCase();
    const rek = ($("#pp-hist-rek")?.value || "").replace(/\D/g, "");
    const name = ($("#pp-hist-name")?.value || "").trim().toLowerCase();
    const ref = ($("#pp-hist-ref")?.value || "").trim().toLowerCase();
    const filtered = ppHistItems.filter((it) => {
      if (status && tfTone(it) !== status) return false;
      const who = tfParty(it);
      if (!hasText(who.user, user)) return false;
      if (rek && !String(who.account || "").replace(/\D/g, "").includes(rek)) return false;
      if (!hasText(who.name, name)) return false;
      if (ref) {
        const kode = String(it.kode ?? it.trxid ?? "");
        const blob = [kode, ppDisplayTrxId(kode, it.tgl_entri), it.ref_id, it.refid].join(" ").toLowerCase();
        if (!blob.includes(ref)) return false;
      }
      return true;
    });
    return applyHistSort("tf", filtered, tfSortGetters, sortTfDefault);
  }

  function renderTfTable(message) {
    const tbody = $("#pp-hist-rows");
    const items = filteredTfItems();
    paintHistSortHeaders("tf");
    const stats = sumSuccess(items);
    const countEl = $("#pp-hist-count");
    const summary = $("#pp-hist-summary");
    if (countEl) countEl.textContent = String(items.length);
    const saldo = ppState?.api_ok && ppState.saldo != null ? fmtRp(ppState.saldo) : "Rp —";
    if (summary) {
      summary.innerHTML = `
        <div class="hist-stat"><span>Data</span><strong>${items.length}</strong><small>${esc(message || "Sesuai filter")}</small></div>
        <div class="hist-stat hist-stat--money"><span>Tertransfer</span><strong>${esc(fmtRp(stats.nominal))}</strong><small>${stats.count} sukses</small></div>
        <div class="hist-stat hist-stat--money"><span>Total fee</span><strong>${esc(fmtRp(stats.fee))}</strong><small>Dari transfer sukses</small></div>
        <div class="hist-stat hist-stat--money"><span>Saldo transfer</span><strong>${esc(saldo)}</strong><small>Total terpotong ${esc(fmtRp(stats.charged))}</small></div>`;
    }
    if (!tbody) return;
    if (!ppHistItems.length) {
      setHtml(tbody, `<tr><td colspan="8" class="ptb-empty">${esc(message || "Tidak ada transaksi di rentang ini")}</td></tr>`);
      return;
    }
    if (!items.length) {
      setHtml(tbody, `<tr><td colspan="8" class="ptb-empty">Tidak ada data untuk filter ini</td></tr>`);
      return;
    }
    const html = items.map((it) => {
      const [label, tone] = ppStatusLabel(it.status);
      const kode = String(it.kode ?? it.trxid ?? "—");
      const harga = it.harga != null ? fmtRp(it.harga) : (it.qty != null ? fmtRp(it.qty) : "—");
      const whenRaw = String(it.tgl_entri || it.timestamp || "").replace("T", " ").slice(0, 19);
      const tgl = whenRaw.slice(0, 10) || "—";
      const jam = whenRaw.slice(11, 19) || "";
      const prodCode = String(it.kode_produk || it.product || "");
      const prodLabel = ppProductLabel(prodCode);
      return `<tr>
        ${tfWhoCells(it)}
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
        <td class="pp-num">${esc(harga)}</td>
        <td><span class="pp-pill pp-pill--${tone}">${esc(it.statusDesc || it.status_desc || label)}</span></td>
        <td class="th-actions">
          <button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-pp-trx="${esc(kode)}" title="Lihat detail">
            <i data-lucide="eye"></i>
          </button>
        </td>
      </tr>`;
    }).join("");
    if (setHtml(tbody, html)) lucideCreate();
  }

  async function loadPortalHistory(quiet = false) {
    const tbody = $("#pp-hist-rows");
    if (!tbody) return;
    ensureRange("tf");
    if (!ppState?.configured) {
      ppHistItems = [];
      renderTfTable("Akun saldo belum dihubungkan");
      return;
    }
    const from = $("#pp-hist-from")?.value || "";
    const to = $("#pp-hist-to")?.value || "";
    const limit = $("#pp-hist-limit")?.value || "200";
    if (!quiet && tbody.dataset.snapLive !== "1") {
      holdTable(tbody, `<tr><td colspan="8" class="ptb-empty">Memuat riwayat…</td></tr>`);
    }
    try {
      const q = new URLSearchParams({ tgl_awal: from, tgl_akhir: to, limit: String(limit) });
      const data = await api(`/api/portal/permatapay/history?${q}`);
      if (data.ok === false) throw new Error(data.error || "Riwayat tidak bisa dimuat");
      const items = Array.isArray(data.items) ? data.items : [];
      ppHistItems = items;
      noteTransfers(items);
      const cap = items.length >= Number(limit) ? `Maks ${limit} data` : "Sesuai filter";
      renderTfTable(items.length ? cap : "Tidak ada transaksi di rentang ini");
    } catch (ex) {
      if (quiet) return;
      ppHistItems = [];
      renderTfTable(ex.message || "Gagal dimuat");
      holdTable(tbody, `<tr><td colspan="8" class="ptb-empty">${esc(ex.message || "Gagal muat riwayat")}</td></tr>`);
    }
  }

  async function lookupPpTrx(trxid) {
    const id = ppRawTrxId(trxid);
    if (!id) return;
    if ($("#pp-trx-id")) $("#pp-trx-id").value = ppDisplayTrxId(id);
    openTrxModal(
      `<div class="pp-trx-modal-loading"><span class="pp-spinner"></span><strong>Memuat transaksi…</strong><small>${esc(ppDisplayTrxId(id))}</small></div>`
    );
    try {
      const data = await api(`/api/portal/permatapay/trx/${encodeURIComponent(id)}`);
      if (!data.ok && data.error) throw new Error(cleanCopy(data.error));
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
        { label: "Username", html: it.wd_user ? esc(it.wd_user) : "" },
        { label: "Nama", html: (it.wd_name || sn.name) ? esc(it.wd_name || sn.name) : "" },
        { label: "Rekening", html: (it.wd_bank || it.wd_account || it.tujuan) ? `<span class="mono">${esc([it.wd_bank, it.wd_account || it.tujuan].filter(Boolean).join(" · "))}</span>` : "" },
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
        it.wd_user ? `Username    : ${it.wd_user}` : "",
        (it.wd_name || sn.name) ? `Penerima    : ${it.wd_name || sn.name}` : "",
        `Rekening    : ${[it.wd_bank, it.wd_account || it.tujuan].filter(Boolean).join(" · ") || "-"}`,
        nominal != null ? `Nominal     : ${fmtRp(nominal)}` : "",
        fee != null ? `Biaya       : ${fmtRp(fee)}` : "",
        total != null ? `Total       : ${fmtRp(total)}` : "",
        sn.idt ? `ID Bank     : ${sn.idt}` : "",
      ].filter(Boolean).join("\n");
      openTrxModal(ppReceiptHtml({
        tone, icon, title, subtitle: statusText, amount: nominal, summary, rows,
        actions: `
          <button type="button" class="ptb-btn ptb-btn-primary ptb-btn-sm" data-copy-val="${esc(copyText)}" data-copy-name="Bukti transaksi"><i data-lucide="copy"></i><span>Salin bukti</span></button>
          <button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-pp-trx="${esc(id)}"><i data-lucide="refresh-cw"></i><span>Cek ulang</span></button>
          <button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-trx-close><i data-lucide="x"></i><span>Tutup</span></button>`,
      }));
    } catch (ex) {
      openTrxModal(ppReceiptHtml({
        tone: "danger",
        icon: "x-circle",
        title: "Transaksi Tidak Ditemukan",
        subtitle: ppDisplayTrxId(id),
        message: ex.message || "Gagal cek transaksi",
        messageLabel: "Keterangan",
        actions: `<button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-trx-close><i data-lucide="x"></i><span>Tutup</span></button>`,
      }));
      toast(ex.message || "Gagal cek transaksi", "err");
    }
  }

  async function loadSettings() {
    const s = await api("/api/portal/settings");
    $("#auto-wd-enabled").checked = !!s.auto_wd_enabled;
    $("#auto-wd-min").value = s.auto_wd_min ? Number(s.auto_wd_min).toLocaleString("id-ID") : "";
    $("#auto-wd-max").value = s.auto_wd_max ? Number(s.auto_wd_max).toLocaleString("id-ID") : "";
    $("#auto-wd-min-preview").textContent = fmtRpLabel(s.auto_wd_min || 0);
    $("#auto-wd-max-preview").textContent = fmtRpLabel(s.auto_wd_max || 0);
    const payer = String(s.fee_payer || "store").toLowerCase() === "member" ? "member" : "store";
    document.querySelectorAll('input[name="fee-payer"]').forEach((el) => {
      el.checked = el.value === payer;
    });
  }

  async function doAction(txid, action) {
    const isApprove = action === "approve";
    const label = isApprove ? "Approve" : "Reject";
    const ok = await askConfirm({
      title: `${label} withdraw?`,
      message: `Transaksi ${txid} akan dikirim ke worker untuk diproses di panel admin.`,
      note: isApprove
        ? "Pastikan data rekening sudah benar sebelum approve."
        : "Reject akan menolak transaksi di panel. Aksi ini tidak bisa dibatalkan dari portal.",
      okLabel: isApprove ? "Ya, approve" : "Ya, reject",
      cancelLabel: "Batal",
      variant: isApprove ? "ok" : "danger",
      icon: isApprove ? "circle-check" : "circle-x",
      okIcon: isApprove ? "check" : "x",
    });
    if (!ok) return;
    try {
      await api(`/api/portal/withdrawals/${encodeURIComponent(txid)}/action`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      wdSelected.delete(String(txid));
      toast(`${label} dikirim ke worker`);
      await loadRows();
    } catch (ex) {
      toast(ex.message || `Gagal ${label}`, "err");
    }
  }

  async function doBulkAction(action) {
    const ids = [...wdSelected];
    if (!ids.length) {
      toast("Pilih minimal 1 pending dulu", "err");
      return;
    }
    const isApprove = action === "approve";
    const label = isApprove ? "Approve" : "Reject";
    const ok = await askConfirm({
      title: `${label} ${ids.length} withdraw?`,
      message: `${ids.length} transaksi terpilih akan dikirim ke worker dan diproses berurutan.`,
      note: isApprove
        ? "Cek rekening tiap baris sebelum lanjut. Proses multi memakai antrian worker yang sama."
        : "Reject massal tidak bisa dibatalkan dari portal.",
      okLabel: isApprove ? `Ya, approve ${ids.length}` : `Ya, reject ${ids.length}`,
      cancelLabel: "Batal",
      variant: isApprove ? "ok" : "danger",
      icon: isApprove ? "check-check" : "circle-x",
      okIcon: isApprove ? "check" : "x",
    });
    if (!ok) return;
    let okN = 0;
    let failN = 0;
    for (const txid of ids) {
      try {
        await api(`/api/portal/withdrawals/${encodeURIComponent(txid)}/action`, {
          method: "POST",
          body: JSON.stringify({ action }),
        });
        okN += 1;
        wdSelected.delete(String(txid));
      } catch {
        failN += 1;
      }
    }
    if (failN) toast(`${label}: ${okN} masuk antrian, ${failN} gagal`, "err");
    else toast(`${label} ${okN} transaksi dikirim ke worker`);
    await loadRows();
  }

  async function boot() {
    ensureRange("wd");
    ensureRange("tf");
    setTheme(localStorage.getItem(THEME_KEY) || "dark");
    setSidebarCollapsed(localStorage.getItem(SIDEBAR_KEY) === "collapsed");
    if (!token) {
      setAuthed(false);
      await loadCaptcha();
      lucideCreate();
      return;
    }
    try {
      const me = await api("/api/portal/me");
      $("#shop-name").textContent = me.name || "Toko";
      $("#shop-host").textContent = me.panel_host || "—";
      $("#shop-user").textContent = `@${me.portal_username || "—"}`;
      $("#sb-username").textContent = me.portal_username || me.name || "toko";
      $("#sb-user-avatar").textContent = String(me.portal_username || me.name || "T").slice(0, 1).toUpperCase();
      shopSlug = String(me.portal_username || me.name || "toko").toLowerCase().replace(/[^a-z0-9]+/g, "-");
      setAuthed(true);
      showSection(sectionFromLocation("dashboard"));
      lucideCreate();
    } catch {
      token = "";
      localStorage.removeItem(TOKEN_KEY);
      setAuthed(false);
      await loadCaptcha();
      lucideCreate();
      return;
    }
    lucideCreate();
    if (!window.__ppLiveWatch) {
      window.__ppLiveTick = 0;
      // 10s: cukup responsif, kurangi beban render + API saat tab terbuka lama.
      window.__ppLiveWatch = setInterval(pollPortal, 10000);
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) pollPortal();
      });
    }
  }

  function pollPortal() {
    if (document.hidden || !token || !$("#confirm-root")?.classList.contains("hidden")) return;
    const tick = window.__ppLiveTick = (window.__ppLiveTick || 0) + 1;
    const live = tick % 3 === 0;
    const name = currentSection;
    if (name === "dashboard" || name === "history") {
      loadRows().catch(() => {});
      if (live) {
        const have = ppState?.api_ok && ppState.saldo != null;
        loadSaldo(!have).catch(() => {});
      }
      return;
    }
    if (name === "saldo" || name === "deposit" || name === "kirim") {
      loadSaldo(live).catch(() => {});
      return;
    }
    if (name === "riwayat-deposit") {
      // Deposit jarang berubah — poll lebih jarang dari WD.
      if (live) loadPortalDeposits(true).catch(() => {});
      return;
    }
    if (name === "riwayat-tf" && live) loadPortalHistory(true).catch(() => {});
    if (name === "rekap" && live) loadRekap();
  }

  $("#login-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#login-error");
    err.classList.add("hidden");
    try {
      const data = await api("/api/portal/login", {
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
  const toggleTheme = () => setTheme(document.documentElement.classList.contains("dark") ? "light" : "dark");
  $("#login-theme-toggle")?.addEventListener("click", toggleTheme);
  $("#theme-toggle")?.addEventListener("click", toggleTheme);
  $("#login-toggle-pw")?.addEventListener("click", () => {
    const inp = $("#login-password");
    const show = inp.type === "password";
    inp.type = show ? "text" : "password";
    $(".pw-icon-show")?.classList.toggle("hidden", show);
    $(".pw-icon-hide")?.classList.toggle("hidden", !show);
  });

  async function logout() {
    try { await api("/api/portal/logout", { method: "POST" }); } catch {}
    token = "";
    localStorage.removeItem(TOKEN_KEY);
    allRows = [];
    boot();
  }
  $("#btn-logout")?.addEventListener("click", logout);
  $("#sb-logout")?.addEventListener("click", logout);

  $("#btn-refresh")?.addEventListener("click", async () => {
    try {
      const jobs = [loadRows(), loadSaldo(true)];
      if (currentSection === "settings") jobs.push(loadSettings());
      if (currentSection === "riwayat-tf") jobs.push(loadPortalHistory());
      if (currentSection === "riwayat-deposit") jobs.push(loadPortalDeposits());
      if (currentSection === "rekap") jobs.push(loadRekap());
      await Promise.all(jobs);
      toast("Data diperbarui");
    } catch (ex) {
      toast(ex.message || "Gagal refresh", "err");
    }
  });

  $("#filter-status")?.addEventListener("change", () => renderTable());
  $("#filter-from")?.addEventListener("change", () => renderTable());
  $("#filter-to")?.addEventListener("change", () => renderTable());
  ["filter-user", "filter-rek", "filter-name", "filter-ref"].forEach((id) => {
    $("#" + id)?.addEventListener("input", () => renderTable());
  });
  $("#btn-export")?.addEventListener("click", () => downloadCsv(allRows, "all"));
  $("#btn-export-table")?.addEventListener("click", () => downloadCsv(filteredRows(), "filtered"));
  $("#wd-bulk-approve")?.addEventListener("click", () => doBulkAction("approve"));
  $("#wd-bulk-reject")?.addEventListener("click", () => doBulkAction("reject"));
  $("#wd-bulk-clear")?.addEventListener("click", () => {
    wdSelected.clear();
    renderTable();
  });
  $("#wd-check-all")?.addEventListener("change", (e) => {
    const on = !!e.target.checked;
    const pending = filteredRows().filter((w) => statusKind(w.status) === "pending" && !awdBusy(w));
    for (const w of pending) {
      const id = String(w.txid || "");
      if (!id) continue;
      if (on) wdSelected.add(id);
      else wdSelected.delete(id);
    }
    renderTable();
  });

  $$("[data-section]").forEach((btn) => {
    btn.addEventListener("click", () => showSection(btn.dataset.section));
  });
  document.addEventListener("click", (e) => {
    const bankChip = e.target.closest("#wd-bank-chips [data-bank]");
    if (bankChip) {
      wdBankFilter = bankChip.getAttribute("data-bank") || "";
      wdSelected.clear();
      renderTable();
      return;
    }
    const goto = e.target.closest("[data-goto]");
    if (goto) showSection(goto.dataset.goto);
    const act = e.target.closest("[data-act][data-txid]");
    if (act) doAction(act.dataset.txid, act.dataset.act);
  });
  document.addEventListener("change", (e) => {
    const box = e.target.closest(".wd-row-check[data-txid]");
    if (!box) return;
    const id = String(box.dataset.txid || "");
    if (!id) return;
    if (box.checked) wdSelected.add(id);
    else wdSelected.delete(id);
    syncBulkBar(filteredRows());
    const tr = box.closest("tr");
    if (tr) tr.classList.toggle("is-selected", box.checked);
  });

  $("#btn-menu")?.addEventListener("click", () => {
    document.documentElement.classList.toggle("sidebar-open");
  });
  $("#sidebar-overlay")?.addEventListener("click", () => {
    document.documentElement.classList.remove("sidebar-open");
  });
  $("#sidebar-collapse-toggle")?.addEventListener("click", () => {
    setSidebarCollapsed(!document.documentElement.classList.contains("sidebar-collapsed"));
  });

  wireRpField("#auto-wd-min", "#auto-wd-min-preview");
  wireRpField("#auto-wd-max", "#auto-wd-max-preview");

  $("#form-auto-wd")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/portal/settings", {
        method: "PATCH",
        body: JSON.stringify({
          auto_wd_enabled: $("#auto-wd-enabled").checked,
          auto_wd_min: Number(digitsOnly($("#auto-wd-min").value) || 0),
          auto_wd_max: Number(digitsOnly($("#auto-wd-max").value) || 0),
        }),
      });
      toast("Pengaturan Auto WD disimpan");
    } catch (ex) {
      toast(ex.message || "Gagal simpan", "err");
    }
  });

  $("#form-fee")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const picked = document.querySelector('input[name="fee-payer"]:checked');
    try {
      await api("/api/portal/settings", {
        method: "PATCH",
        body: JSON.stringify({ fee_payer: picked ? picked.value : "store" }),
      });
      toast("Fee option disimpan");
    } catch (ex) {
      toast(ex.message || "Gagal simpan", "err");
    }
  });

  $("#form-pp-account")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/portal/permatapay", {
        method: "PUT",
        body: JSON.stringify({
          username: $("#pp-username").value.trim(),
          member_id: $("#pp-member").value.trim(),
          apikey: $("#pp-apikey").value.trim(),
          pin: $("#pp-pin").value.trim(),
          password: $("#pp-password").value,
        }),
      });
      $("#pp-apikey").value = "";
      $("#pp-pin").value = "";
      $("#pp-password").value = "";
      closeAccountModal();
      toast("Akun saldo toko disimpan");
      await loadSaldo(true);
    } catch (ex) {
      toast(ex.message || "Gagal simpan akun", "err");
    }
  });

  function openAccountModal() {
    const root = $("#pp-account-modal");
    if (!root) return;
    root.classList.remove("hidden", "closing");
    root.setAttribute("aria-hidden", "false");
    lucideCreate();
    $("#pp-username")?.focus();
  }

  function closeAccountModal() {
    const root = $("#pp-account-modal");
    if (!root || root.classList.contains("hidden")) return;
    root.classList.add("closing");
    setTimeout(() => {
      root.classList.add("hidden");
      root.classList.remove("closing");
      root.setAttribute("aria-hidden", "true");
    }, 160);
  }

  $("#portal-pp-connect")?.addEventListener("click", openAccountModal);
  $("#portal-pp-edit")?.addEventListener("click", openAccountModal);
  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-pp-account-close]")) closeAccountModal();
  });

  function paintChipAmount(btn) {
    const target = btn.getAttribute("data-pp-target") || "pp-topup-amount";
    const input = document.getElementById(target);
    const amt = Number(btn.getAttribute("data-pp-amt") || 0);
    if (input) input.value = amt ? amt.toLocaleString("id-ID") : "";
    const previewId = btn.getAttribute("data-pp-preview");
    const preview = previewId ? document.getElementById(previewId) : null;
    if (preview) preview.textContent = amt ? fmtRp(amt) : "Rp 0";
    const group = btn.parentElement;
    if (group) group.querySelectorAll(".pp-dep-chip").forEach((el) => el.classList.toggle("is-on", el === btn));
  }

  $$(".pp-dep-chip").forEach((btn) => {
    btn.addEventListener("click", () => paintChipAmount(btn));
  });

  $("#pp-topup-amount")?.addEventListener("input", (e) => {
    const amt = parseAmount(e.target.value);
    e.target.value = amt ? amt.toLocaleString("id-ID") : "";
    const preview = $("#pp-dep-preview");
    if (preview) preview.textContent = amt ? fmtRp(amt) : "Rp 0";
    $$("#sec-deposit .pp-dep-chip").forEach((el) => el.classList.remove("is-on"));
  });
  $("#pp-test-amount")?.addEventListener("input", (e) => {
    const amt = parseAmount(e.target.value);
    e.target.value = amt ? amt.toLocaleString("id-ID") : "";
  });

  $("#form-pp-topup")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const amount = parseAmount($("#pp-topup-amount").value);
    if (amount < 10000) {
      toast("Nominal minimal Rp 10.000", "err");
      return;
    }
    const ok = await askConfirm({
      title: "Buat tiket top-up?",
      message: `Top-up saldo toko ini sebesar ${fmtRp(amount)}.`,
      note: "Transfer harus sesuai instruksi tiket, termasuk kode unik.",
      okLabel: "Ya, buat tiket",
      icon: "ticket",
      okIcon: "ticket",
    });
    if (!ok) return;
    const submit = $("#pp-topup-submit");
    try {
      if (submit) submit.disabled = true;
      openTrxModal(`<div class="pp-trx-modal-loading"><span class="pp-spinner"></span><strong>Membuat tiket deposit…</strong><small>Mohon tunggu sebentar.</small></div>`);
      const data = await api("/api/portal/permatapay/deposit", {
        method: "POST",
        body: JSON.stringify({ amount }),
      });
      if (!data.ok) throw new Error(data.error || data.message || "Gagal buat tiket");
      const ticketMsg = data.message || "Ikuti instruksi transfer di pesan tiket.";
      openTrxModal(ppReceiptHtml({
        tone: "ok",
        icon: "ticket",
        title: "Tiket Deposit Dibuat",
        subtitle: "Menunggu transfer",
        amount,
        summary: ppDepositInstrSummary(ticketMsg, [
          { label: "Ref tiket", html: ppCopyChip(data.refid, "Ref tiket") },
          { label: "Waktu", html: esc(ppNow()) },
        ]),
        message: ticketMsg,
        messageLabel: "Instruksi transfer",
        actions: `
          <button type="button" class="ptb-btn ptb-btn-primary ptb-btn-sm" id="pp-copy-ticket"><i data-lucide="copy"></i><span>Salin instruksi</span></button>
          <button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-trx-close><i data-lucide="x"></i><span>Tutup</span></button>`,
      }));
      $("#pp-copy-ticket")?.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(cleanCopy(data.message || ""));
          toast("Instruksi disalin");
        } catch {
          toast("Gagal menyalin", "err");
        }
      });
      toast("Tiket top-up dibuat");
    } catch (ex) {
      openTrxModal(ppReceiptHtml({
        tone: "danger",
        icon: "x-circle",
        title: "Tiket Gagal Dibuat",
        subtitle: "Deposit tidak diproses",
        amount,
        message: ex.message || "Tidak bisa membuat tiket deposit.",
        actions: `<button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-trx-close><i data-lucide="x"></i><span>Tutup</span></button>`,
      }));
      toast(ex.message || "Gagal buat tiket", "err");
    } finally {
      if (submit) submit.disabled = false;
    }
  });

  $("#form-pp-test")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const product = ($("#pp-test-product").value || "").trim();
    const dest = ($("#pp-test-dest").value || "").replace(/\D/g, "");
    const amount = parseAmount($("#pp-test-amount").value);
    if (!product) { toast("Pilih bank atau e-wallet", "err"); return; }
    if (dest.length < 5) { toast("Nomor tujuan tidak valid", "err"); return; }
    if (amount < 10000 || amount > 2000000) {
      toast("Nominal harus Rp 10.000 – Rp 2.000.000", "err");
      return;
    }
    const label = $("#pp-test-product").selectedOptions[0]?.textContent || product;
    const sendKey = `${product}|${dest}|${amount}`;
    if (!ppSendRef || ppSendKey !== sendKey) {
      ppSendRef = `AWD${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 40);
      ppSendKey = sendKey;
    }
    const ok = await askConfirm({
      title: "Kirim transfer?",
      message: `${fmtRp(amount)} ke ${label}.`,
      note: "Uang terkirim dari saldo toko ini dan tidak bisa dibatalkan.",
      okLabel: "Ya, kirim",
      variant: "danger",
      icon: "send",
      okIcon: "send",
    });
    if (!ok) return;
    const submit = $("#pp-test-submit");
    const bindSendAgain = (reset) => {
      $("#pp-send-again")?.addEventListener("click", () => {
        closeTrxModal();
        if (reset) {
          ["#pp-test-dest", "#pp-test-amount"].forEach((sel) => { const el = $(sel); if (el) el.value = ""; });
          $$("#sec-kirim .pp-dep-chip").forEach((c) => c.classList.remove("is-on"));
          ppSendRef = "";
          ppSendKey = "";
        }
        $("#pp-test-dest")?.focus();
      });
    };
    try {
      if (submit) submit.disabled = true;
      openTrxModal(`<div class="pp-trx-modal-loading"><span class="pp-spinner"></span><strong>Mengirim transfer…</strong><small>Mohon tunggu, jangan tutup halaman ini.</small></div>`);
      const data = await api("/api/portal/permatapay/transfer", {
        method: "POST",
        body: JSON.stringify({ product, dest, amount, ref_id: ppSendRef, wait: true }),
      });
      if (!data.ok) throw new Error(data.error || data.message || "Transfer gagal");
      openTrxModal(ppTransferReceipt({ data, product, dest, amount }));
      bindSendAgain(true);
      ppSendRef = "";
      ppSendKey = "";
      toast("Transfer diproses");
      await loadSaldo(true);
    } catch (ex) {
      openTrxModal(ppTransferReceipt({ err: ex, product, dest, amount }));
      bindSendAgain(false);
      toast(ex.message || "Transfer gagal", "err");
    } finally {
      if (submit) submit.disabled = false;
    }
  });

  document.addEventListener("click", (e) => {
    const th = e.target.closest("th.th-sortable[data-sort-table]");
    if (!th) return;
    const tableKey = th.getAttribute("data-sort-table") || "";
    const col = th.getAttribute("data-sort") || "";
    if (!tableKey || !col || !histSort[tableKey]) return;
    cycleHistSort(tableKey, col);
    if (tableKey === "wd") renderTable();
    else if (tableKey === "dep") renderDepositTable();
    else if (tableKey === "tf") renderTfTable();
  });

  $("#pp-dep-hist-load")?.addEventListener("click", () => loadPortalDeposits());
  $("#pp-hist-load")?.addEventListener("click", () => loadPortalHistory());
  $("#pp-hist-export")?.addEventListener("click", () => exportTfExcel());
  $("#pp-hist-from")?.addEventListener("change", () => loadPortalHistory());
  $("#pp-hist-to")?.addEventListener("change", () => loadPortalHistory());
  $("#pp-hist-limit")?.addEventListener("change", () => loadPortalHistory());
  $("#dep-status")?.addEventListener("change", () => renderDepositTable());
  $("#dep-ref")?.addEventListener("input", () => renderDepositTable());
  $("#pp-hist-status")?.addEventListener("change", () => renderTfTable());
  ["pp-hist-user", "pp-hist-rek", "pp-hist-name", "pp-hist-ref"].forEach((id) => {
    $("#" + id)?.addEventListener("input", () => renderTfTable());
  });
  document.addEventListener("click", (e) => {
    const chip = e.target.closest(".hist-chip[data-range]");
    if (!chip) return;
    const group = chip.closest("[data-range-group]")?.dataset.rangeGroup;
    if (group === "wd" || group === "tf" || group === "saldo" || group === "rekap" || group === "dep") setRange(group, chip.dataset.range, true);
  });
  document.addEventListener("change", (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement)) return;
    const group = el.dataset.rangeFrom || el.dataset.rangeTo;
    if (group === "rekap" && rangeReady.rekap === "custom") {
      loadRekap();
      return;
    }
    if (group === "dep" && rangeReady.dep === "custom") {
      renderDepositTable();
      return;
    }
    if (group !== "saldo" || rangeReady.saldo !== "custom") return;
    ensureTodayLedger(true);
  });
  $("#form-pp-trx")?.addEventListener("submit", (e) => {
    e.preventDefault();
    lookupPpTrx($("#pp-trx-id")?.value || "");
  });
  document.addEventListener("click", (e) => {
    const toggle = e.target.closest("[data-pp-toggle]");
    if (toggle) {
      const receipt = toggle.closest(".pp-receipt");
      if (receipt) {
        const open = receipt.classList.toggle("is-expanded");
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
        const label = toggle.querySelector("span");
        if (label) label.textContent = open ? toggle.dataset.labelClose : toggle.dataset.labelOpen;
      }
      return;
    }
    if (e.target.closest("[data-trx-close]")) {
      closeTrxModal();
      return;
    }
    const trx = e.target.closest("[data-pp-trx]");
    if (trx) {
      lookupPpTrx(trx.getAttribute("data-pp-trx") || "");
      return;
    }
    const copy = e.target.closest("[data-copy-val]");
    if (copy) {
      const val = copy.getAttribute("data-copy-val") || "";
      const name = copy.getAttribute("data-copy-name") || "Teks";
      navigator.clipboard?.writeText(val).then(
        () => toast(`${name} disalin`),
        () => toast("Gagal menyalin", "err"),
      );
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const confirmRoot = $("#confirm-root");
    if (confirmRoot && !confirmRoot.classList.contains("hidden")) return;
    const accountRoot = $("#pp-account-modal");
    if (accountRoot && !accountRoot.classList.contains("hidden")) {
      closeAccountModal();
      return;
    }
    closeTrxModal();
  });

  $("#form-password")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const a = $("#pw-new").value;
    const b = $("#pw-confirm").value;
    if (a !== b) {
      toast("Konfirmasi password tidak sama", "err");
      return;
    }
    try {
      await api("/api/portal/password", {
        method: "POST",
        body: JSON.stringify({
          current_password: $("#pw-current").value,
          new_password: a,
        }),
      });
      $("#form-password").reset();
      toast("Password portal diubah");
    } catch (ex) {
      toast(ex.message || "Gagal ubah password", "err");
    }
  });

  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-confirm-cancel]")) {
      closeConfirm(false);
      return;
    }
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

  wireCaptchaDigits();
  boot();
})();
