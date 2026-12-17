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
  let histStamp = "";
  let histStampClient = "";
  let ppStatus = null;
  let ppStores = [];
  let ppClientId = sessionStorage.getItem("awd_admin_pp_client") || "";
  let adminSection = "clients";
  const WORKER_ONLINE_MS = 90_000;

  const $ = (sel, root = document) => root.querySelector(sel);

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

  function uiBusy() {
    return !$("#confirm-root")?.classList.contains("hidden") || !$("#modal-root")?.classList.contains("hidden");
  }
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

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

  function noteWithdrawals(scope, items) {
    const freshKeys = takeNew("wd", scope, (items || []).map((w) => w.txid || w.id));
    if (!freshKeys.length) return;
    const fresh = items.filter((w) => freshKeys.includes(String(w.txid || w.id || "")));
    const pending = fresh.filter((w) => statusKind(w.status) === "pending");
    const focus = pending.length ? pending : fresh;
    const sum = focus.reduce((a, w) => a + parseAmount(w.amount), 0);
    const shop = clients.find((c) => c.id === scope);
    if (focus.length === 1) {
      const w = focus[0];
      liveNotice({
        title: pending.length ? "Withdraw baru" : "History WD berubah",
        detail: [shop?.name, w.username].filter(Boolean).join(" · ") || "Member",
        amount: fmtRp(parseAmount(w.amount)),
        tone: pending.length ? "warn" : "info",
        icon: "banknote",
        section: "history",
      });
      return;
    }
    liveNotice({
      title: `${focus.length} withdraw baru`,
      detail: shop?.name || (pending.length ? "Menunggu diproses" : "Masuk ke history"),
      amount: fmtRp(sum),
      tone: pending.length ? "warn" : "info",
      icon: "layers",
      section: "history",
    });
  }

  function visibleTfError(w) {
    const text = String(w?.action_error || "");
    if (!text) return "";
    if (statusKind(w.status) === "approved" && /masih dicek/i.test(text)) return "";
    return text.replace(/\s*lalu reject jika nomornya tidak valid\.?/i, "").trim();
  }

  function noteTfErrors(scope, items) {
    const rows = (items || []).filter((w) => visibleTfError(w));
    const freshKeys = takeNew(
      "tferr",
      scope,
      rows.map((w) => `${w.txid}:${w.action_error_id || w.action_error}`),
    );
    if (!freshKeys.length) return;
    const fresh = rows.filter((w) => freshKeys.includes(`${w.txid}:${w.action_error_id || w.action_error}`));
    const w = fresh[0];
    const shop = clients.find((c) => c.id === scope);
    liveNotice({
      title: fresh.length === 1 ? "Transfer gagal" : `${fresh.length} transfer gagal`,
      detail: fresh.length === 1
        ? [shop?.name, w.username, w.action_error].filter(Boolean).join(" · ")
        : (shop?.name || "Lihat alasan di history"),
      amount: fresh.length === 1 ? fmtRp(parseAmount(w.amount)) : "",
      tone: "warn",
      icon: "circle-alert",
      section: "history",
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
    const shop = clients.find((c) => c.id === scope);
    liveNotice({
      title: diff > 0 ? "Saldo bertambah" : "Saldo berkurang",
      detail: shop?.name ? `${shop.name} · ${fmtRp(prev)} menjadi ${fmtRp(next)}` : `${fmtRp(prev)} menjadi ${fmtRp(next)}`,
      amount: `${diff > 0 ? "+" : "−"}${fmtRp(Math.abs(diff))}`,
      tone: diff > 0 ? "ok" : "warn",
      icon: diff > 0 ? "trending-up" : "trending-down",
      section: "saldo",
    });
  }

  function noteDeposits(scope, items) {
    const freshKeys = takeNew("dep", scope, (items || []).map((it) => it.refid));
    if (!freshKeys.length) return;
    const fresh = items.filter((it) => freshKeys.includes(String(it.refid || "")));
    const ok = fresh.filter((it) => Number(it.status) === 20);
    const shop = clients.find((c) => c.id === scope);
    if (fresh.length === 1) {
      const it = fresh[0];
      liveNotice({
        title: Number(it.status) === 20 ? "Deposit masuk" : "Tiket deposit baru",
        detail: [shop?.name, it.refid].filter(Boolean).join(" · "),
        amount: it.amount != null ? fmtRp(it.amount) : "",
        tone: Number(it.status) === 20 ? "ok" : "info",
        icon: "ticket",
        section: "riwayat-deposit",
      });
      return;
    }
    liveNotice({
      title: `${fresh.length} deposit baru`,
      detail: shop?.name || (ok.length ? `${ok.length} sukses` : "Tiket baru"),
      tone: "ok",
      icon: "tickets",
      section: "riwayat-deposit",
    });
  }

  function noteTransfers(scope, items) {
    const freshKeys = takeNew("tf", scope, (items || []).map((it) => it.kode ?? it.trxid));
    if (!freshKeys.length) return;
    const fresh = items.filter((it) => freshKeys.includes(String(it.kode ?? it.trxid ?? "")));
    const one = fresh[0];
    const shop = clients.find((c) => c.id === scope);
    if (fresh.length === 1 && one) {
      const harga = one.harga != null ? one.harga : one.qty;
      liveNotice({
        title: "Transfer baru",
        detail: [shop?.name, ppProductLabel(one.kode_produk || one.product || "")].filter(Boolean).join(" · "),
        amount: harga != null ? fmtRp(harga) : "",
        tone: Number(one.status) === 20 ? "ok" : "info",
        icon: "send",
        section: "riwayat-tf",
      });
      return;
    }
    liveNotice({
      title: `${fresh.length} transfer baru`,
      detail: shop?.name || "Masuk ke riwayat",
      tone: "info",
      icon: "send",
      section: "riwayat-tf",
    });
  }

  function noteWorkers(list) {
    const snap = (list || []).map((c) => `${c.id}:${workerStatus(c).kind}`).join("|");
    if (liveSeen.workers == null) {
      liveSeen.workers = snap;
      return;
    }
    if (liveSeen.workers === snap) return;
    const prev = new Map(String(liveSeen.workers).split("|").filter(Boolean).map((s) => {
      const i = s.lastIndexOf(":");
      return [s.slice(0, i), s.slice(i + 1)];
    }));
    liveSeen.workers = snap;
    const changed = (list || []).filter((c) => prev.has(c.id) && prev.get(c.id) !== workerStatus(c).kind);
    if (!changed.length) return;
    const c = changed[0];
    const st = workerStatus(c);
    liveNotice({
      title: changed.length === 1 ? `Worker ${st.label.toLowerCase()}` : `${changed.length} worker berubah`,
      detail: changed.length === 1 ? (c.name || c.id) : "Status worker diperbarui",
      tone: st.kind === "online" ? "ok" : "warn",
      icon: st.kind === "online" ? "wifi" : "wifi-off",
      section: "workers",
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
    return name && document.getElementById(`section-${name}`) ? name : fallback;
  }

  function showSection(name) {
    if (!document.getElementById(`section-${name}`)) name = "clients";
    adminSection = name;
    const next = `#${name}`;
    if (location.hash !== next) history.replaceState(null, "", next);
    $$(".section").forEach((s) => s.classList.add("hidden"));
    $(`#section-${name}`)?.classList.remove("hidden");
    $$(".sb-item").forEach((b) => b.classList.toggle("is-on", b.dataset.section === name));
    const titles = {
      clients: ["Toko", "Kelola toko & portal WD"],
      saldo: ["Saldo", "Saldo transfer per toko"],
      kirim: ["Kirim TF", "Transfer dari saldo toko"],
      "riwayat-tf": ["History TF", "Riwayat transfer toko yang dipilih"],
      deposit: ["Deposit", "Top-up saldo toko yang dipilih"],
      "riwayat-deposit": ["History Deposit", "Tiket top-up toko yang dipilih"],
      workers: ["Workers", "Status worker per toko"],
      history: ["History WD", "Riwayat withdraw per toko"],
      howto: ["Cara pakai", "Alur setup JAMURAWD"],
    };
    const [t, s] = titles[name] || ["JAMURAWD", ""];
    $("#topbar-title").textContent = t;
    $("#topbar-sub").textContent = s;
    if (name === "history") {
      ensureRange("awd");
      loadHistory();
    }
    if (name === "workers") renderWorkers();
    if (name === "saldo") loadPermataPay(true);
    if (name === "riwayat-tf") {
      ensureRange("atf");
      loadPermataPay(true).then(() => {
        loadPpHistory();
        loadPpWebhooks();
      });
    }
    if (name === "kirim") {
      loadPermataPay(true).then(() => renderSendPage());
    }
    if (name === "deposit") {
      loadPermataPay(true).then(() => renderDepositPage());
      syncDepositPreview();
    }
    if (name === "riwayat-deposit") {
      loadPermataPay(false).then(() => loadAdminDeposits());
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
      items.push({ title: "Hubungkan akun toko", detail: "Isi akun saldo dari portal toko ini. Setiap toko punya saldo sendiri." });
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
      items.push({ title: "Isi PIN & password", detail: "Lengkapi PIN dan password di portal toko agar top-up dan transfer bisa jalan." });
    }
    return items;
  }

  function setPpClient(id) {
    ppClientId = id || "";
    sessionStorage.setItem("awd_admin_pp_client", ppClientId);
    $$(".pp-store-select").forEach((sel) => {
      sel.value = ppClientId;
    });
  }

  function fillStoreSelects() {
    const html = ppStores.length
      ? ppStores.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}${s.configured ? "" : " · belum dihubungkan"}</option>`).join("")
      : `<option value="">Belum ada toko</option>`;
    $$(".pp-store-select").forEach((sel) => {
      sel.innerHTML = html;
      if (ppClientId) sel.value = ppClientId;
    });
  }

  function renderPermataPayDash() {
    const host = $("#pp-dash-card");
    if (!host) return;
    if (!ppStores.length && !ppStatus) {
      host.innerHTML = `
        <div class="pp-dash-loading">
          <i data-lucide="loader" class="spin"></i>
          <span>Memuat saldo per toko…</span>
        </div>`;
      lucideCreate();
      return;
    }
    const cards = ppStores.map((s) => {
      const saldo = s.api_ok && s.saldo != null ? fmtRp(s.saldo) : (s.configured ? "Memuat…" : "Rp —");
      let note = "Belum dihubungkan";
      let tone = "neutral";
      if (s.api_ok) {
        note = "Terhubung";
        tone = "ok";
      } else if (s.configured && (s.api_status === "idle" || s.api_status === "unknown" || !s.api_status)) {
        note = "Memuat…";
        tone = "neutral";
      } else if (s.configured && s.api_status === "ip_blocked") {
        note = "IP belum diizinkan";
        tone = "warn";
      } else if (s.configured && s.api_status === "auth_error") {
        note = "Akun ditolak";
        tone = "danger";
      } else if (s.configured) {
        note = "Saldo belum terbaca";
        tone = "warn";
      }
      return `
        <button type="button" class="pp-store-card" data-pp-client="${esc(s.id)}">
          <span class="portal-saldo-mark" aria-hidden="true"><i data-lucide="wallet"></i></span>
          <span class="pp-store-copy">
            <span class="pp-store-name">${esc(s.name)}</span>
            <strong>${esc(saldo)}</strong>
          </span>
          <span class="pp-pill pp-pill--${tone}">${esc(note)}</span>
          <i data-lucide="chevron-right" class="pp-store-go" aria-hidden="true"></i>
        </button>`;
    }).join("");
    host.innerHTML = `
      <div class="pp-dash pp-dash--stores">
        <div class="pp-dash-kpi-top">
          <div class="pp-dash-kpi-label">
            <span class="pp-dash-mark"><i data-lucide="wallet"></i></span>
            <span>Saldo per toko</span>
          </div>
          <button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" id="pp-dash-refresh" title="Refresh">
            <i data-lucide="refresh-cw"></i>
          </button>
        </div>
        <div class="pp-store-grid">${cards || `<div class="pp-dash-sub">Belum ada toko</div>`}</div>
      </div>`;
    lucideCreate();
    $("#pp-dash-refresh")?.addEventListener("click", () => loadPermataPay(true));
    $$("[data-pp-client]").forEach((btn) => {
      btn.addEventListener("click", () => {
        setPpClient(btn.dataset.ppClient);
        showSection("saldo");
      });
    });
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
    const account = [d.username, d.member_id].filter(Boolean).join(" · ") || d.client_name || "—";
    hero.classList.add("pp-saldo-board");
    hero.innerHTML = `
      <div class="pp-hero-glow" aria-hidden="true"></div>
      <div class="pp-saldo-main">
        <span class="portal-saldo-mark" aria-hidden="true"><i data-lucide="wallet"></i></span>
        <div class="pp-hero-balance">
          <div class="pp-hero-kicker">Saldo ${esc(d.client_name || "toko ini")}</div>
          <div class="pp-hero-saldo">${esc(saldo)}</div>
          <div class="pp-hero-foot">
            <span class="pp-pill pp-pill--${ready.tone}"><i data-lucide="${ready.icon}"></i>${esc(ready.label)}</span>
            <span class="pp-hero-meta">Diperbarui ${esc(fmtAgo(d.checked_at))}</span>
          </div>
        </div>
      </div>
      <aside class="pp-saldo-side">
        <div class="pp-saldo-side-top">
          <div>
            <div class="pp-metric-label">Akun toko</div>
            <div class="pp-saldo-account">${esc(account)}</div>
          </div>
        </div>
        <div class="pp-saldo-facts">
          <div class="pp-saldo-fact">
            <span class="pp-saldo-fact-icon" aria-hidden="true"><i data-lucide="wifi"></i></span>
            <span>
              <span class="pp-metric-label">Koneksi</span>
              <strong class="pp-metric-value pp-metric-value--${meta.tone}">${esc(meta.label)}</strong>
            </span>
          </div>
          <div class="pp-saldo-fact">
            <span class="pp-saldo-fact-icon" aria-hidden="true"><i data-lucide="send"></i></span>
            <span>
              <span class="pp-metric-label">Transfer Auto WD</span>
              <strong class="pp-metric-value pp-metric-value--${d.tf_ready ? "ok" : "warn"}">${d.tf_ready ? "Aktif" : "Belum aktif"}</strong>
            </span>
          </div>
          <div class="pp-saldo-fact">
            <span class="pp-saldo-fact-icon" aria-hidden="true"><i data-lucide="key-round"></i></span>
            <span>
              <span class="pp-metric-label">Kredensial</span>
              <strong class="pp-metric-value pp-metric-value--${d.configured ? "ok" : "warn"}">${d.configured ? "Terkonfigurasi" : "Belum lengkap"}</strong>
            </span>
          </div>
        </div>
      </aside>
      <div class="pp-ledger-block">
        <div class="hist-range" data-range-group="asaldo">
          <span class="hist-range-label"><i data-lucide="calendar"></i><span>Tanggal</span></span>
          <button type="button" class="hist-chip" data-range="today">Hari ini</button>
          <button type="button" class="hist-chip" data-range="yesterday">Kemarin</button>
          <button type="button" class="hist-chip" data-range="week">Minggu ini</button>
          <button type="button" class="hist-chip" data-range="lastweek">Minggu lalu</button>
          <button type="button" class="hist-chip" data-range="month">Bulan ini</button>
          <button type="button" class="hist-chip" data-range="lastmonth">Bulan lalu</button>
          <button type="button" class="hist-chip" data-range="custom">Rentang</button>
        </div>
        <div class="hist-custom hidden" data-range-custom="asaldo">
          <input data-range-from="asaldo" class="input-style" type="date" title="Dari tanggal" />
          <span>sampai</span>
          <input data-range-to="asaldo" class="input-style" type="date" title="Sampai tanggal" />
        </div>
        <div class="pp-ledger">
          <div class="pp-ledger-item"><span id="pp-ledger-label">Tertransfer hari ini</span><strong id="pp-ledger-out">Rp —</strong></div>
          <div class="pp-ledger-item"><span>Total fee</span><strong id="pp-ledger-fee">Rp —</strong></div>
          <div class="pp-ledger-item"><span>Total</span><strong id="pp-ledger-all">Rp —</strong><small id="pp-ledger-note"></small></div>
        </div>
      </div>`;

    if (metrics) metrics.innerHTML = "";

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
          <div class="pp-saldo-ready">
            <div class="pp-actions-head">
              <i data-lucide="check-circle-2"></i>
              <div>
                <h2>Semua siap</h2>
                <p>Saldo terbaca dan transfer Auto WD dapat berjalan otomatis.</p>
              </div>
            </div>
            <ul class="pp-saldo-ready-points">
              <li>Saldo terbaca</li>
              <li>Akun terhubung</li>
              <li>Transfer dapat berjalan</li>
            </ul>
          </div>`;
      }
    }

    const wh = $("#pp-webhook-url");
    if (wh) wh.textContent = `${location.origin}${d.webhook_path || "/api/h2h/webhook"}`;
    const saldoKey = rangeReady.asaldo || "today";
    setRange("asaldo", saldoKey, false);
    if (saldoKey === "custom" && asaldoSpan[0]) {
      const from = document.querySelector('[data-range-from="asaldo"]');
      const to = document.querySelector('[data-range-to="asaldo"]');
      if (from) from.value = asaldoSpan[0];
      if (to) to.value = asaldoSpan[1] || asaldoSpan[0];
    }
    paintLedger();
    ensureTodayLedger().catch(() => {});
    lucideCreate();
  }

  function keepKnownSaldo(prev, next) {
    if (!next) return prev || null;
    if (next.api_ok && next.saldo != null) return next;
    const hard = next.configured === false
      || next.api_status === "not_configured"
      || next.api_status === "auth_error"
      || next.api_status === "ip_blocked";
    if (!hard && prev && prev.api_ok && prev.saldo != null) {
      return {
        ...next,
        saldo: prev.saldo,
        api_ok: true,
        api_status: "ok",
        message: prev.message || "Sukses",
        checked_at: prev.checked_at || next.checked_at,
        tf_ready: prev.tf_ready,
        pin_ready: next.pin_ready != null ? next.pin_ready : prev.pin_ready,
      };
    }
    return next;
  }

  let ppLoadGen = 0;

  async function loadPermataPay(refresh = true) {
    const gen = ++ppLoadGen;
    let listed = null;
    try {
      listed = await api(`/api/admin/permatapay/stores?refresh=${refresh ? 1 : 0}`);
    } catch (e) {
      if (gen !== ppLoadGen) return;
      if (!ppStores.length) toast(e.message || "Gagal muat saldo toko", "err");
    }
    if (gen !== ppLoadGen) return;
    if (listed && Array.isArray(listed.items)) {
      const prev = new Map(ppStores.map((s) => [s.id, s]));
      ppStores = listed.items.map((s) => keepKnownSaldo(prev.get(s.id), s));
    }
    if (!ppStores.some((s) => s.id === ppClientId)) {
      const pick = ppStores.find((s) => s.configured) || ppStores[0];
      ppClientId = pick?.id || "";
      sessionStorage.setItem("awd_admin_pp_client", ppClientId);
    }
    fillStoreSelects();
    if (!ppClientId) {
      ppStatus = {
        configured: false,
        api_ok: false,
        api_status: "not_configured",
        message: "Belum ada toko",
        checked_at: new Date().toISOString(),
      };
    } else {
      try {
        const data = await api(`/api/admin/permatapay?client_id=${encodeURIComponent(ppClientId)}&refresh=${refresh ? 1 : 0}`);
        if (gen !== ppLoadGen) return;
        const prevStatus = ppStatus && ppStatus.client_id === ppClientId ? ppStatus : null;
        ppStatus = keepKnownSaldo(prevStatus, data);
      } catch (e) {
        if (gen !== ppLoadGen) return;
        if (!ppStatus || ppStatus.client_id !== ppClientId) {
          ppStatus = {
            configured: true,
            api_ok: false,
            api_status: "error",
            message: e.message || "Gagal muat saldo",
            client_id: ppClientId,
            checked_at: new Date().toISOString(),
          };
        }
      }
      ppStores = ppStores.map((s) => {
        if (s.id !== ppClientId || !ppStatus || ppStatus.saldo == null || !ppStatus.api_ok) return s;
        if (s.api_ok && s.saldo != null) return s;
        return { ...s, saldo: ppStatus.saldo, api_ok: true, api_status: "ok", message: ppStatus.message || s.message, checked_at: ppStatus.checked_at || s.checked_at };
      });
    }
    renderPermataPayDash();
    renderPermataPayPage();
    if ($("#pp-dep-saldo")) renderDepositPage();
    if ($("#pp-send-saldo")) renderSendPage();
    if (ppStatus?.api_ok && ppStatus.saldo != null) noteSaldo(ppClientId, ppStatus.saldo);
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
    if (group === "asaldo" && bounds) {
      asaldoSpan = [isoDate(bounds[0]), isoDate(bounds[1])];
    }
    if (!reload) return;
    if (group === "awd") {
      renderHistoryTable();
      ensureWdFunds(true).catch(() => {});
    }
    if (group === "atf") loadPpHistory();
    if (group === "asaldo") ensureTodayLedger(true);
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
  let ppTodayClient = "";
  let ppLedgerKey = "";
  let ppLedgerCapped = false;
  let ppLedgerGen = 0;
  let asaldoSpan = ["", ""];

  function paintLedger() {
    const stats = ppTodayRaw && ppTodayClient === ppClientId ? sumSuccess(ppTodayRaw) : null;
    const out = $("#pp-ledger-out");
    const fee = $("#pp-ledger-fee");
    const all = $("#pp-ledger-all");
    const label = $("#pp-ledger-label");
    const note = $("#pp-ledger-note");
    if (label) label.textContent = `Tertransfer ${LEDGER_WORD[rangeReady.asaldo] || "hari ini"}`;
    if (!out) return;
    out.textContent = stats ? fmtRp(stats.nominal) : "Rp —";
    if (fee) fee.textContent = stats ? fmtRp(stats.fee) : "Rp —";
    if (all) all.textContent = stats ? fmtRp(stats.charged) : "Rp —";
    if (note) note.textContent = stats && ppLedgerCapped ? "Maks 1.000 transaksi" : "";
  }

  async function ensureTodayLedger(force = false) {
    if (!ppStatus?.configured || !ppClientId) return;
    ensureRange("asaldo");
    const from = document.querySelector('[data-range-from="asaldo"]')?.value || isoDate(new Date());
    const to = document.querySelector('[data-range-to="asaldo"]')?.value || from;
    const client = ppClientId;
    const key = `${client}|${from}|${to}`;
    if (!force && ppTodayRaw && ppLedgerKey === key && Date.now() - ppTodayAt < 60000) {
      paintLedger();
      return;
    }
    const gen = ++ppLedgerGen;
    if (force) {
      const out = $("#pp-ledger-out");
      const fee = $("#pp-ledger-fee");
      const all = $("#pp-ledger-all");
      const note = $("#pp-ledger-note");
      if (out) out.textContent = "Rp …";
      if (fee) fee.textContent = "Rp …";
      if (all) all.textContent = "Rp …";
      if (note) note.textContent = "";
    }
    try {
      const q = new URLSearchParams({ client_id: client, tgl_awal: from, tgl_akhir: to, limit: "1000" });
      const data = await api(`/api/admin/permatapay/history?${q}`);
      if (gen !== ppLedgerGen || data.ok === false || client !== ppClientId) return;
      ppTodayRaw = Array.isArray(data.items) ? data.items : [];
      ppTodayClient = client;
      ppLedgerKey = key;
      ppLedgerCapped = ppTodayRaw.length >= 1000;
      ppTodayAt = Date.now();
      paintLedger();
    } catch {
      if (gen === ppLedgerGen) paintLedger();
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
    let s = esc(String(raw || "").trim());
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
        ? `<button type="button" class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-pp-trx="${esc(trxid)}" data-section-jump="riwayat-tf"><i data-lucide="scan-search"></i><span>Cek status</span></button>`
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

  let depItems = [];

  function depDay(raw) {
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

  function filteredDeposits() {
    const key = rangeReady.dep || "all";
    const status = $("#dep-status")?.value || "";
    const ref = ($("#dep-ref")?.value || "").trim().toLowerCase();
    const from = key === "all" ? "" : (document.querySelector('[data-range-from="dep"]')?.value || "");
    const to = key === "all" ? "" : (document.querySelector('[data-range-to="dep"]')?.value || from);
    return depItems.filter((it) => {
      const view = depositView(it);
      if (status && view.kind !== status) return false;
      if (ref && !String(it.refid || "").toLowerCase().includes(ref)) return false;
      if (from || to) {
        const day = depDay(it.created_at);
        if (!day || (from && day < from) || (to && day > to)) return false;
      }
      return true;
    });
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
    const cap = !ppClientId ? "Pilih toko" : (depItems.length >= 200 ? "200 tiket terakhir" : "Sesuai filter");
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
    const countEl = $("#pp-dep-hist-count");
    if (countEl) countEl.textContent = String(items.length);
    if (!tbody) return;
    if (!ppClientId) {
      setHtml(tbody, `<tr><td colspan="6" class="ptb-empty">Pilih toko</td></tr>`);
      return;
    }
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
        <td class="pp-hist-when">${esc(fmtWhen(it.created_at) || "—")}</td>
        <td><span class="pp-trx-id"><span>${esc(it.refid || "—")}</span></span></td>
        <td class="pp-num">${esc(it.amount != null ? fmtRp(it.amount) : "—")}</td>
        <td class="pp-num">${esc(it.saldo_after != null ? fmtRp(it.saldo_after) : "—")}</td>
        <td><span class="pp-pill pp-pill--${view.tone}">${esc(view.label)}</span></td>
        <td>${esc(it.message || "—")}</td>
      </tr>`;
    }).join("");
    if (setHtml(tbody, html)) lucideCreate();
  }

  async function loadAdminDeposits(quiet = false) {
    const tbody = $("#pp-dep-hist-rows");
    if (!tbody) return;
    if (!ppClientId) {
      depItems = [];
      renderDepositTable();
      return;
    }
    if (!quiet && tbody.dataset.snapLive !== "1") {
      holdTable(tbody, `<tr><td colspan="6" class="ptb-empty">Memuat riwayat…</td></tr>`);
    }
    try {
      const data = await api(`/api/admin/deposits?client_id=${encodeURIComponent(ppClientId)}&limit=200`);
      depItems = Array.isArray(data.items) ? data.items : [];
      noteDeposits(ppClientId, depItems);
      renderDepositTable();
    } catch (e) {
      if (!quiet) holdTable(tbody, `<tr><td colspan="6" class="ptb-empty">${esc(e.message || "Gagal muat riwayat")}</td></tr>`);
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
    return ppHistItems.filter((it) => {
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
  }

  function renderTfTable(message) {
    const tbody = $("#pp-hist-tbody");
    const items = filteredTfItems();
    const stats = sumSuccess(items);
    const count = $("#pp-hist-count");
    const summary = $("#pp-hist-summary");
    if (count) count.textContent = String(items.length);
    const saldo = ppStatus?.api_ok && ppStatus.saldo != null ? fmtRp(ppStatus.saldo) : "Rp —";
    if (summary) {
      summary.innerHTML = `
        <div class="hist-stat"><span>Data</span><strong>${items.length}</strong><small>${esc(message || "Sesuai filter")}</small></div>
        <div class="hist-stat hist-stat--money"><span>Tertransfer</span><strong>${esc(fmtRp(stats.nominal))}</strong><small>${stats.count} sukses</small></div>
        <div class="hist-stat hist-stat--money"><span>Total fee</span><strong>${esc(fmtRp(stats.fee))}</strong><small>Dari transfer sukses</small></div>
        <div class="hist-stat hist-stat--money"><span>Saldo transfer</span><strong>${esc(saldo)}</strong><small>Total terpotong ${esc(fmtRp(stats.charged))}</small></div>`;
    }
    if (!tbody) return;
    if (!ppClientId) {
      setHtml(tbody, `<tr><td colspan="8" class="ptb-empty">Pilih toko</td></tr>`);
      return;
    }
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

  async function loadPpHistory(quiet = false) {
    const tbody = $("#pp-hist-tbody");
    if (!tbody) return;
    ensureRange("atf");
    if (!ppClientId) {
      ppHistItems = [];
      renderTfTable("Pilih toko");
      return;
    }
    const from = $("#pp-hist-from")?.value || "";
    const to = $("#pp-hist-to")?.value || "";
    const limit = $("#pp-hist-limit")?.value || "200";
    if (!quiet && tbody.dataset.snapLive !== "1") {
      holdTable(tbody, `<tr><td colspan="8" class="ptb-empty">Memuat riwayat…</td></tr>`);
    }
    try {
      const q = new URLSearchParams({
        client_id: ppClientId,
        tgl_awal: from,
        tgl_akhir: to,
        limit: String(limit),
      });
      const data = await api(`/api/admin/permatapay/history?${q}`);
      if (!data.ok && data.error) throw new Error(data.error);
      const items = Array.isArray(data.items) ? data.items : [];
      ppHistItems = items;
      noteTransfers(ppClientId, items);
      const cap = items.length >= Number(limit) ? `Maks ${limit} data` : "Sesuai filter";
      renderTfTable(items.length ? cap : "Tidak ada transaksi di rentang ini");
    } catch (e) {
      if (quiet) return;
      ppHistItems = [];
      renderTfTable(e.message || "Gagal dimuat");
      holdTable(tbody, `<tr><td colspan="8" class="ptb-empty">${esc(e.message || "Gagal muat riwayat")}</td></tr>`);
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
    const shop = ($("#pp-store-history")?.selectedOptions?.[0]?.textContent || "toko")
      .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "toko";
    const blob = xlsxBlob("History TF", headers, rows);
    const stamp = new Date().toISOString().slice(0, 10);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `riwayat-tf-${shop}-${stamp}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast(`Excel ${filteredTfItems().length} baris`);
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
      const data = await api(`/api/admin/permatapay/trx/${encodeURIComponent(id)}?client_id=${encodeURIComponent(ppClientId)}`);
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

  function panelSession(c) {
    const s = String(c.panel_session || "");
    const msg = c.panel_session_msg || "";
    if (s === "ok") return { kind: "ok", label: "Masuk", badge: "badge-ok", icon: "shield-check", msg: msg || "Session panel aktif" };
    if (s === "need_otp") return { kind: "need_otp", label: "Butuh OTP", badge: "badge-warn", icon: "key-round", msg: msg || "Isi OTP dari email agen" };
    if (s === "need_pin") return { kind: "need_pin", label: "Butuh PIN", badge: "badge-warn", icon: "key-round", msg: msg || "Isi PIN panel" };
    if (s === "logged_out") return { kind: "logged_out", label: "Logout", badge: "badge-danger", icon: "log-out", msg: msg || "Session putus, worker login ulang" };
    if (s === "error") return { kind: "error", label: "Gagal login", badge: "badge-danger", icon: "circle-alert", msg };
    return { kind: "unknown", label: "Belum lapor", badge: "badge-info", icon: "info", msg: "Menunggu laporan worker" };
  }

  function panelChallengeHtml(c, sess) {
    if (sess.kind !== "need_otp" && sess.kind !== "need_pin") return "";
    const kind = sess.kind === "need_otp" ? "otp" : "pin";
    const ph = kind === "otp" ? "OTP 6 digit" : "PIN";
    const max = kind === "otp" ? 6 : 8;
    const pending = c.panel_challenge_pending ? `<div class="panel-session-msg">Kode sudah dikirim, menunggu worker.</div>` : "";
    return `<form class="panel-challenge" data-challenge="${esc(c.id)}" data-kind="${kind}">
      <input type="text" inputmode="numeric" maxlength="${max}" placeholder="${ph}" autocomplete="off" />
      <button type="submit" class="ptb-btn ptb-btn-primary ptb-btn-sm">Kirim</button>
    </form>${pending}`;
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
      { label: "Total WD", value: st.withdrawals || 0, icon: "layers", tone: "neutral", hint: "Pending dan yang diproses portal", summary: true },
      { label: "Pending", value: st.withdrawals_pending || 0, icon: "clock", tone: "warn", hint: "Masuk dari panel, belum diproses", summary: true },
      { label: "Rejected", value: st.withdrawals_rejected || 0, icon: "circle-x", tone: "danger", hint: "Ditolak lewat portal", summary: true },
      {
        label: "Total Approve AWD",
        value: st.withdrawals_auto_count || 0,
        icon: "zap",
        tone: "auto",
        hint: `Nominal Rp ${Number(st.withdrawals_auto_amount || 0).toLocaleString("id-ID")}`,
        wide: true,
      },
      {
        label: "Total Approve manual",
        value: st.withdrawals_manual_count || 0,
        icon: "hand",
        tone: "manual",
        hint: `Nominal Rp ${Number(st.withdrawals_manual_amount || 0).toLocaleString("id-ID")}`,
        wide: true,
      },
    ];
    const row = $("#kpi-row");
    if (!row) return;
    if (patchKpiRow(row, items)) return;
    if (setHtml(row, kpiCardsHtml(items))) lucideCreate(row);
  }

  function kpiCardsHtml(cards) {
    return cards.map((it) => `
      <article class="portal-stat portal-stat--${it.tone}${it.wide ? " portal-stat--wide" : " portal-stat--summary"}">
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
    const html = rows.map((c) => {
      const w = workerStatus(c);
      return `
      <tr>
        <td>
          <div class="font-semibold">${esc(c.name)}</div>
          <div class="text-xs text-faint mono">${esc(c.id)}</div>
        </td>
        <td>
          <div>${esc(c.panel_host || "—")}</div>
          <div class="text-xs text-faint">${esc([vendorLabel(c.panel_vendor), c.panel_username].filter(Boolean).join(" · "))}</div>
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
    if (setHtml($("#clients-tbody"), html)) lucideCreate();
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
    const typingChallenge = document.activeElement && document.activeElement.closest(".panel-challenge");
    $("#workers-count").textContent = String(rows.length);
    $("#workers-foot").textContent = `Menampilkan ${rows.length} data · Online ${online} · Offline ${offline}`;
    if (!typingChallenge) $("#workers-tbody").innerHTML = rows.map((c) => {
      const w = workerStatus(c);
      const sess = panelSession(c);
      return `<tr>
        <td>
          <div class="font-semibold">${esc(c.name)}</div>
          <div class="text-xs text-faint mono">${esc(c.id)}</div>
        </td>
        <td>
          <div>${esc(c.panel_host || "—")}</div>
          <div class="text-xs text-faint">${esc([vendorLabel(c.panel_vendor), c.panel_username].filter(Boolean).join(" · "))}</div>
        </td>
        <td class="mono">${esc(c.last_device || c.device_name || "—")}</td>
        <td>${esc(fmtAgo(c.last_seen_at))}</td>
        <td>
          <span class="badge ${w.badge} badge-with-icon">
            <i data-lucide="${w.icon}"></i>
            <span>${w.label}</span>
          </span>
        </td>
        <td>
          <div class="panel-session">
            <span class="badge ${sess.badge} badge-with-icon">
              <i data-lucide="${sess.icon}"></i>
              <span>${esc(sess.label)}</span>
            </span>
            ${panelChallengeHtml(c, sess)}
            <div class="panel-session-msg">${esc(sess.msg || "")}</div>
          </div>
        </td>
        <td class="td-actions">
          ${w.kind === "online"
            ? `<button class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-worker-stop="${esc(c.id)}" title="Stop worker"><i data-lucide="square"></i></button>`
            : `<button class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-worker-start="${esc(c.id)}" title="Start worker"><i data-lucide="play"></i></button>`}
          <button class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-worker-restart="${esc(c.id)}" title="Restart worker"><i data-lucide="refresh-cw"></i></button>
          <button class="ptb-btn ptb-btn-ghost ptb-btn-sm" data-edit-client="${esc(c.id)}" title="Edit toko"><i data-lucide="pencil"></i></button>
        </td>
      </tr>`;
    }).join("") || `<tr><td colspan="7" class="text-faint">Belum ada worker / toko</td></tr>`;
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

  function viaMeta(w) {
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

  function parseAmount(v) {
    const digits = String(v ?? "").replace(/\D/g, "");
    return digits ? Number(digits) : 0;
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

  let histBankFilter = "";

  function bankKey(w) {
    const raw = String(w.bank_code || w.fund_method || "").trim();
    if (!raw || raw === "-" || raw.toLowerCase() === "none") return "LAINNYA";
    const first = raw.split(/[\/|,]/)[0].trim();
    return (first || "LAINNYA").toUpperCase().replace(/\s+/g, " ");
  }

  function baseFilteredHistory() {
    const status = $("#hist-status")?.value || "";
    const user = ($("#hist-user")?.value || "").trim().toLowerCase();
    const rek = ($("#hist-rek")?.value || "").replace(/\D/g, "");
    const name = ($("#hist-name")?.value || "").trim().toLowerCase();
    const ref = ($("#hist-ref")?.value || "").trim().toLowerCase();
    const from = $("#hist-from")?.value || "";
    const to = $("#hist-to")?.value || "";
    return histRows.filter((w) => {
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

  function filteredHistory() {
    const base = baseFilteredHistory();
    const rows = histBankFilter
      ? base.filter((w) => bankKey(w) === histBankFilter)
      : base;
    return sortLikePanel(rows);
  }

  function paintHistBankChips() {
    const box = $("#hist-bank-chips");
    if (!box) return;
    const base = baseFilteredHistory();
    const counts = new Map();
    for (const w of base) {
      const key = bankKey(w);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    if (histBankFilter && !counts.has(histBankFilter)) histBankFilter = "";
    const keys = [...counts.keys()].sort((a, b) => {
      const d = (counts.get(b) || 0) - (counts.get(a) || 0);
      return d || a.localeCompare(b);
    });
    box.innerHTML = [
      `<button type="button" class="hist-chip hist-bank-chip ${histBankFilter ? "" : "is-on"}" data-bank="">Semua <small>${base.length}</small></button>`,
      ...keys.map((k) =>
        `<button type="button" class="hist-chip hist-bank-chip ${histBankFilter === k ? "is-on" : ""}" data-bank="${esc(k)}">${esc(k)} <small>${counts.get(k)}</small></button>`
      ),
    ].join("") || `<span class="text-faint text-xs">Belum ada bank di filter ini</span>`;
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

  let wdFunds = { client: "", key: "", fee: null, saldo: null, configured: false, at: 0 };
  let wdFundsGen = 0;

  function wdFundsRange() {
    ensureRange("awd");
    const from = $("#hist-from")?.value || isoDate(new Date());
    const to = $("#hist-to")?.value || from;
    return { from, to, key: `${from}|${to}` };
  }

  function paintHistSummary() {
    const items = filteredHistory();
    const sum = items.reduce((a, w) => a + parseAmount(w.amount), 0);
    const countEl = $("#hist-count");
    const summary = $("#hist-summary");
    if (countEl) countEl.textContent = String(items.length);
    if (!summary) return items;
    const clientId = $("#hist-client")?.value || "";
    const note = !clientId
      ? "Pilih toko"
      : (!histRows.length
        ? "Belum ada history"
        : (items.length ? `${items.length} dari ${histRows.length} data` : "Tidak ada di filter ini"));
    const bucket = (kind) => {
      const rows = items.filter((w) => statusKind(w.status) === kind);
      return { n: rows.length, sum: rows.reduce((a, w) => a + parseAmount(w.amount), 0) };
    };
    const pending = bucket("pending");
    const approved = bucket("approved");
    const rejected = bucket("rejected");
    const { key } = wdFundsRange();
    const same = wdFunds.client === clientId && wdFunds.key === key;
    const saldoText = !clientId
      ? "Rp —"
      : (same && wdFunds.saldo != null
        ? fmtRp(wdFunds.saldo)
        : (same && wdFunds.configured ? "Rp …" : (ppStatus?.client_id === clientId && ppStatus?.api_ok && ppStatus.saldo != null ? fmtRp(ppStatus.saldo) : "Rp …")));
    summary.innerHTML = `
      <div class="hist-stat hist-stat--money"><span>Saldo TF</span><strong>${esc(saldoText)}</strong><small>Siap transfer</small></div>
      <div class="hist-stat"><span>Pending</span><strong>${pending.n}</strong><small>Rp ${esc(fmtAmount(pending.sum))}</small></div>
      <div class="hist-stat"><span>Approved</span><strong>${approved.n}</strong><small>Rp ${esc(fmtAmount(approved.sum))}</small></div>
      <div class="hist-stat"><span>Rejected</span><strong>${rejected.n}</strong><small>Rp ${esc(fmtAmount(rejected.sum))}</small></div>
      <div class="hist-stat hist-stat--money"><span>Total nominal</span><strong>Rp ${esc(fmtAmount(sum))}</strong><small>${esc(note)}</small></div>`;
    return items;
  }

  async function ensureWdFunds(force = false) {
    const clientId = $("#hist-client")?.value || "";
    if (!clientId) {
      wdFunds = { client: "", key: "", fee: null, saldo: null, configured: false, at: 0 };
      paintHistSummary();
      return;
    }
    const { from, to, key } = wdFundsRange();
    if (!force && wdFunds.client === clientId && wdFunds.key === key && wdFunds.fee != null && Date.now() - wdFunds.at < 60000) {
      paintHistSummary();
      return;
    }
      if (
      !force
      && ppTodayClient === clientId
      && ppLedgerKey === `${clientId}|${key}`
      && ppTodayRaw
      && Date.now() - ppTodayAt < 60000
    ) {
      const stats = sumSuccess(ppTodayRaw);
      const saldo = ppStatus?.client_id === clientId && ppStatus?.api_ok ? ppStatus.saldo : wdFunds.saldo;
      wdFunds = {
        client: clientId,
        key,
        fee: stats.fee,
        saldo: saldo != null ? saldo : null,
        configured: true,
        at: Date.now(),
      };
      paintHistSummary();
      return;
    }
    const gen = ++wdFundsGen;
    try {
      const [status, hist] = await Promise.all([
        api(`/api/admin/permatapay?client_id=${encodeURIComponent(clientId)}&refresh=0`),
        api(`/api/admin/permatapay/history?${new URLSearchParams({
          client_id: clientId,
          tgl_awal: from,
          tgl_akhir: to,
          limit: "1000",
        })}`),
      ]);
      if (gen !== wdFundsGen || ($("#hist-client")?.value || "") !== clientId) return;
      const configured = !!status?.configured;
      const stats = sumSuccess(Array.isArray(hist.items) ? hist.items : []);
      wdFunds = {
        client: clientId,
        key,
        fee: configured ? stats.fee : null,
        saldo: status?.api_ok && status.saldo != null ? status.saldo : null,
        configured,
        at: Date.now(),
      };
      paintHistSummary();
    } catch {
      if (gen === wdFundsGen) paintHistSummary();
    }
  }

  function renderHistoryTable() {
    paintHistBankChips();
    const items = paintHistSummary();
    const tbody = $("#hist-tbody");
    if (!tbody) return;
    const html = !histRows.length
      ? histEmpty(
        $("#hist-client")?.value ? "Belum ada data" : "Pilih toko",
        "History muncul setelah worker menyimpan transaksi."
      )
      : (items.map(histRowHtml).join("") || histEmpty("Tidak ada data", "Coba ubah filter atau kata kunci."));
    if (setHtml(tbody, html)) lucideCreate();
    ensureWdFunds(false).catch(() => {});
  }

  async function loadHistory(quiet = false) {
    const id = $("#hist-client")?.value;
    if (!quiet) histBankFilter = "";
    if (!id) {
      histRows = [];
      histStamp = "";
      histStampClient = "";
      renderHistoryTable();
      return;
    }
    try {
      const data = await api(`/api/admin/clients/${id}/withdrawals?limit=500`);
      const items = data.items || [];
      const stamp = withdrawalStamp(items);
      const same = quiet && stamp === histStamp && histStampClient === id;
      histRows = items;
      histStamp = stamp;
      histStampClient = id;
      if (!same) renderHistoryTable();
      ensureWdFunds(!quiet).catch(() => {});
      noteWithdrawals(id, histRows);
      noteTfErrors(id, histRows);
    } catch (e) {
      if (quiet) return;
      histRows = [];
      histStamp = "";
      renderHistoryTable();
      toast(e.message || "Gagal muat history", "err");
    }
  }

  function withdrawalStamp(items) {
    let out = String(items.length);
    for (let i = 0; i < items.length; i++) {
      const w = items[i];
      out += `|${w.txid || w.id || ""}:${w.status || ""}:${w.updated_at || ""}:${w.action_error || ""}:${w.amount || ""}`;
    }
    return out;
  }

  function exportHistoryCsv() {
    const items = filteredHistory();
    if (!items.length) {
      toast("Tidak ada data untuk diexport", "err");
      return;
    }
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
    // Boot/refresh daftar toko: jangan hit balance API semua toko sekaligus.
    loadPermataPay(false).catch(() => {});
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

  function vendorLabel(v) {
    const x = String(v || "").toLowerCase();
    if (x === "idn" || x === "idnpaito" || x === "agwl" || x === "monaco") return "IDN";
    if (x === "ggengine" || x === "gg") return "GG Engine";
    if (x === "ug" || x === "ultimate" || x === "ultimategaming") return "UG";
    return "";
  }

  function clientFormHtml({ id = "", name = "", botId = "", panelUrl = "", panelUser = "", panelPass = "", panelNotes = "", panelVendor = "", portalUser = "", portalPass = "", poll = "8", active = true, isEdit = false } = {}) {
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
          ${selectField("panel_vendor", "Jenis panel", `
            <option value="" ${panelVendor ? "" : "selected"}>Otomatis dari URL</option>
            <option value="idn" ${panelVendor === "idn" ? "selected" : ""}>IDN</option>
            <option value="ggengine" ${panelVendor === "ggengine" ? "selected" : ""}>GG Engine</option>
            <option value="ug" ${panelVendor === "ug" ? "selected" : ""}>UG</option>`)}
          ${field("panel_login_url", "URL login panel", panelUrl, "text", "", "https://…/?passkey=…")}
          ${field("panel_username", "Username panel", panelUser)}
          ${secretField("panel_password", "Password panel", panelPass)}
          ${field("panel_notes", "PIN / catatan", panelNotes, "text", "", "PIN 888888")}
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
      showSection(sectionFromLocation("clients"));
    } catch {
      token = "";
      localStorage.removeItem(TOKEN_KEY);
      setAuthed(false);
      await loadCaptcha();
    }
    lucideCreate();
    if (!window.__adminLiveWatch) {
      window.__adminLiveTick = 0;
      window.__adminLiveWatch = setInterval(pollAdmin, 10000);
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) pollAdmin();
      });
    }
  }

  function pollAdmin() {
    if (document.hidden || !token || uiBusy()) return;
    const tick = window.__adminLiveTick = (window.__adminLiveTick || 0) + 1;
    const live = tick % 3 === 0;
    const name = adminSection;
    if (name === "clients" || name === "workers") {
      // Daftar toko/worker: cukup tiap ~30s, bukan tiap 10s.
      if (live) refreshLists().catch(() => {});
      return;
    }
    if (name === "history") {
      if ($("#hist-client")?.value) loadHistory(true).catch(() => {});
      return;
    }
    if (name === "saldo" || name === "kirim" || name === "deposit") {
      loadPermataPay(live).catch(() => {});
      return;
    }
    if (name === "riwayat-deposit") {
      if (live) loadAdminDeposits(true).catch(() => {});
      return;
    }
    if (name === "riwayat-tf" && live) {
      loadPpHistory(true).catch(() => {});
      // Webhook log jarang dipakai — jangan tarik tiap siklus history.
      if (tick % 6 === 0) loadPpWebhooks().catch(() => {});
    }
  }

  async function refreshLists() {
    const [st, c] = await Promise.all([
      api("/api/admin/stats"),
      api("/api/admin/clients"),
    ]);
    clients = c.items || [];
    renderKpis(st);
    renderClients();
    renderWorkers();
    renderHistSelect();
    noteWorkers(clients);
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

  $("#pp-dep-hist-refresh")?.addEventListener("click", () => loadAdminDeposits());
  $("#pp-dep-hist-settle")?.addEventListener("click", async () => {
    if (!ppClientId) {
      toast("Pilih toko dulu", "err");
      return;
    }
    const waiting = depItems.filter((it) => depositView(it).kind === "wait");
    if (!waiting.length) {
      toast("Tidak ada tiket menunggu TF");
      return;
    }
    const ok = await askConfirm({
      title: "Tandai Saldo masuk?",
      message: `${waiting.length} tiket menunggu TF akan ditandai Saldo masuk.`,
      note: "Pakai ini untuk tiket yang sudah ditransfer manual karena gangguan PermataPay.",
      okLabel: "Ya, tandai masuk",
      icon: "badge-check",
      okIcon: "check",
    });
    if (!ok) return;
    try {
      const data = await api("/api/admin/deposits/settle-waiting", {
        method: "POST",
        body: JSON.stringify({ client_id: ppClientId }),
      });
      const n = Number(data.updated || 0);
      toast(n ? `${n} tiket ditandai Saldo masuk` : "Tidak ada tiket yang diubah");
      await loadAdminDeposits();
    } catch (e) {
      toast(e.message || "Gagal menandai deposit", "err");
    }
  });
  $("#pp-hist-refresh")?.addEventListener("click", () => {
    loadPpHistory();
    loadPpWebhooks();
  });
  $("#pp-hist-export")?.addEventListener("click", () => exportTfExcel());
  $("#pp-hist-from")?.addEventListener("change", () => loadPpHistory());
  $("#pp-hist-to")?.addEventListener("change", () => loadPpHistory());
  $("#pp-hist-limit")?.addEventListener("change", () => loadPpHistory());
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
    if (group === "awd" || group === "atf" || group === "asaldo" || group === "dep") setRange(group, chip.dataset.range, true);
  });
  document.addEventListener("change", (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement)) return;
    const group = el.dataset.rangeFrom || el.dataset.rangeTo;
    if (group === "dep" && rangeReady.dep === "custom") {
      renderDepositTable();
      return;
    }
    if (group !== "asaldo" || rangeReady.asaldo !== "custom") return;
    asaldoSpan = [
      document.querySelector('[data-range-from="asaldo"]')?.value || "",
      document.querySelector('[data-range-to="asaldo"]')?.value || "",
    ];
    ensureTodayLedger(true);
  });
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
    let ref_id = ($("#pp-send-ref")?.value || "").trim();
    if (!ref_id) {
      ref_id = `AWD${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 40);
      const refInput = $("#pp-send-ref");
      if (refInput) refInput.value = ref_id;
    }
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
        body: JSON.stringify({ client_id: ppClientId, product, dest, amount, ref_id, wait: true }),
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
        body: JSON.stringify({ client_id: ppClientId, amount }),
      });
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

  document.addEventListener("change", async (e) => {
    if (!e.target.classList?.contains("pp-store-select")) return;
    setPpClient(e.target.value);
    await loadPermataPay(true);
    if (!$("#section-riwayat-tf")?.classList.contains("hidden")) {
      loadPpHistory();
      loadPpWebhooks();
    }
    if (!$("#section-riwayat-deposit")?.classList.contains("hidden")) loadAdminDeposits();
  });

  $("#btn-menu")?.addEventListener("click", () => document.documentElement.classList.toggle("sidebar-open"));
  $("#sidebar-overlay")?.addEventListener("click", () => document.documentElement.classList.remove("sidebar-open"));
  $("#sidebar-collapse-toggle")?.addEventListener("click", () => {
    const collapsed = document.documentElement.classList.toggle("sidebar-collapsed");
    localStorage.setItem(SIDEBAR_KEY, collapsed ? "collapsed" : "expanded");
  });

  $("#clients-search")?.addEventListener("input", (e) => { clientQuery = e.target.value; renderClients(); });
  $("#workers-search")?.addEventListener("input", (e) => { workerQuery = e.target.value; renderWorkers(); });
  document.addEventListener("submit", async (e) => {
    const form = e.target.closest?.(".panel-challenge");
    if (!form) return;
    e.preventDefault();
    const id = form.getAttribute("data-challenge");
    const kind = form.getAttribute("data-kind") || "otp";
    const code = (form.querySelector("input")?.value || "").replace(/\D/g, "");
    if (!id || !code) return;
    const btn = form.querySelector("button");
    if (btn) btn.disabled = true;
    try {
      await api(`/api/admin/clients/${encodeURIComponent(id)}/panel-challenge`, {
        method: "POST",
        body: JSON.stringify({ kind, code }),
      });
      toast(kind === "otp" ? "OTP dikirim ke worker" : "PIN dikirim ke worker");
      form.reset();
      await refreshLists();
    } catch (ex) {
      toast(ex.message || "Gagal kirim kode", "err");
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  $("#workers-filter")?.addEventListener("change", (e) => { workerFilter = e.target.value; renderWorkers(); });
  $("#hist-refresh")?.addEventListener("click", () => loadHistory());
  $("#hist-client")?.addEventListener("change", () => loadHistory());
  $("#hist-status")?.addEventListener("change", () => renderHistoryTable());
  $("#hist-from")?.addEventListener("change", () => renderHistoryTable());
  $("#hist-to")?.addEventListener("change", () => renderHistoryTable());
  ["hist-user", "hist-rek", "hist-name", "hist-ref"].forEach((id) => {
    $("#" + id)?.addEventListener("input", () => renderHistoryTable());
  });
  $("#hist-export")?.addEventListener("click", () => exportHistoryCsv());
  document.addEventListener("click", (e) => {
    const bankChip = e.target.closest("#hist-bank-chips [data-bank]");
    if (!bankChip) return;
    histBankFilter = bankChip.getAttribute("data-bank") || "";
    renderHistoryTable();
  });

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
        panelVendor: full.panel_vendor || "",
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
