/* E solution.in — admin panel (Supabase auth + RPCs) */
(function () {
  "use strict";

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  var DISTRICT_BN = {
    "murshidabad": "মুর্শিদাবাদ", "malda": "মালদহ", "nadia": "নদিয়া", "birbhum": "বীরভূম",
    "hooghly": "হুগলি", "howrah": "হাওড়া", "jalpaiguri": "জলপাইগুড়ি", "jhargram": "ঝাড়গ্রাম",
    "north-24-parganas": "উত্তর ২৪ পরগনা", "paschim-bardhaman": "পশ্চিম বর্ধমান",
    "paschim-medinipur": "পশ্চিম মেদিনীপুর", "purba-bardhaman": "পূর্ব বর্ধমান",
    "purba-medinipur": "পূর্ব মেদিনীপুর", "purulia": "পুরুলিয়া", "south-24-parganas": "দক্ষিণ ২৪ পরগনা",
    "uttar-dinajpur": "উত্তর দিনাজপুর", "alipurduar": "আলিপুরদুয়ার", "bankura": "বাঁকুড়া",
    "cooch-behar": "কোচবিহার", "dakshin-dinajpur": "দক্ষিণ দিনাজপুর", "darjeeling": "দার্জিলিং"
  };
  var TYPE_BN = { block: "ব্লক", municipality: "পৌরসভা", department: "দপ্তর" };

  var state = {
    me: null,
    payments: [],
    customers: [],
    documents: [],
    plans: [],
    settings: {},
    tenders: [],
    appStats: null,
    appStatsAt: 0,
    tab: "payments",
    review: null,
    customerQuery: ""
  };

  /* ---------- helpers ---------- */
  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function money(n) {
    if (n == null || n === "" || isNaN(Number(n))) return "—";
    return "₹" + new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Number(n));
  }
  function fmtDate(iso) {
    if (!iso) return "—";
    var isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(String(iso));
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    try {
      return d.toLocaleString("en-IN", isDateOnly
        ? { day: "2-digit", month: "short", year: "numeric" }
        : { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
    } catch (e) { return d.toISOString().slice(0, 16).replace("T", " "); }
  }
  function durationLabel(days) {
    days = Number(days) || 0;
    if (days > 0 && days % 365 === 0) return (days / 365) + " বছর";
    if (days > 0 && days % 30 === 0) return (days / 30) + " মাস";
    return days + " দিন";
  }
  function payStatusBn(s) {
    return ({ pending: "অপেক্ষমাণ", approved: "অনুমোদিত", rejected: "বাতিল" })[s] || s || "—";
  }
  function subStatusBn(s) {
    return ({ pending: "পেন্ডিং", active: "সক্রিয়", expired: "মেয়াদ শেষ", suspended: "স্থগিত" })[s] || s || "—";
  }
  var toastTimer = null;
  function toast(msg, type) {
    var el = $("#toast");
    el.textContent = msg;
    el.className = "toast show" + (type ? " " + type : "");
    el.classList.toggle("long", String(msg || "").length > 60);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = "toast"; }, String(msg || "").length > 60 ? 6000 : 3200);
  }
  function setBusy(btn, busy, text) {
    if (!btn) return;
    if (busy) {
      btn.dataset.label = btn.textContent;
      btn.disabled = true;
      if (text) btn.textContent = text;
    } else {
      btn.disabled = false;
      if (btn.dataset.label) btn.textContent = btn.dataset.label;
    }
  }
  function settingOn(v) {
    var s = String(v == null ? "" : v).trim().toLowerCase();
    return s === "true" || s === "1" || s === "on" || s === "yes";
  }
  function rawError(err) { return String((err && err.message) || err || ""); }
  function isAuthError(err) {
    var m = rawError(err);
    return m === "AUTH_REQUIRED" || m === "NO_REFRESH" || m === "PROFILE_MISSING" ||
      /JWT expired|Invalid Refresh Token|refresh_token|User from sub claim|not authenticated|ADMIN_ONLY/i.test(m);
  }
  function handleErr(err) {
    if (!isAuthError(err)) return false;
    try { Cloud.signOut(); } catch (e) {}
    state.me = null;
    closeModal();
    showGate();
    toast("সেশন শেষ বা অনুমতি নেই — আবার লগইন করুন।", "error");
    return true;
  }
  function customerById(id) {
    for (var i = 0; i < state.customers.length; i++) if (String(state.customers[i].id) === String(id)) return state.customers[i];
    return null;
  }
  function planById(id) {
    if (id == null) return null;
    for (var i = 0; i < state.plans.length; i++) if (String(state.plans[i].id) === String(id)) return state.plans[i];
    return null;
  }
  function effectiveStatus(c) {
    return Cloud.effectiveStatus({ role: "customer", subscription_status: c.subscription_status, subscription_end: c.subscription_end });
  }
  function activePlansList() {
    return state.plans.filter(function (p) { return p.is_active !== false; });
  }
  /* customers whose subscription ends within 7 days, or expired within the last 30 days */
  function renewalInfo() {
    var soon = [], expired = [], now = Date.now();
    (state.customers || []).forEach(function (c) {
      if (c.role === "admin" || !c.subscription_end) return;
      var end = Date.parse(c.subscription_end);
      if (isNaN(end)) return;
      var eff = effectiveStatus(c);
      var fullDays = Math.floor((end - now) / 86400000);
      if (eff === "active" && end - now <= 7 * 86400000) soon.push({ c: c, days: Math.max(0, fullDays), end: end });
      else if (eff === "expired" && now - end <= 30 * 86400000) expired.push({ c: c, days: fullDays, end: end });
    });
    soon.sort(function (a, b) { return a.end - b.end; });
    expired.sort(function (a, b) { return b.end - a.end; });
    return { soon: soon, expired: expired };
  }
  function renewalBadge(x, kind) {
    if (kind === "soon") return '<span class="status-badge status-pending">' + (x.days <= 0 ? "আজ শেষ" : x.days + " দিন বাকি") + "</span>";
    return '<span class="status-badge status-expired">মেয়াদ শেষ</span>';
  }

  /* ---------- modal ---------- */
  function openModal() {
    $("#adminModal").classList.add("show");
    document.body.style.overflow = "hidden";
  }
  function closeModal() {
    $("#adminModal").classList.remove("show");
    document.body.style.overflow = "";
  }

  /* ---------- gate / access ---------- */
  function showGate() {
    $("#gate").classList.remove("hidden");
    $("#notAdmin").classList.add("hidden");
    $("#panel").classList.add("hidden");
    $("#logoutBtn").classList.add("hidden");
  }
  function showNotAdmin() {
    $("#gate").classList.add("hidden");
    $("#notAdmin").classList.remove("hidden");
    $("#panel").classList.add("hidden");
    $("#logoutBtn").classList.remove("hidden");
  }
  function gotMe(profile) {
    state.me = profile;
    if (!profile || profile.role !== "admin") { showNotAdmin(); return; }
    $("#gate").classList.add("hidden");
    $("#notAdmin").classList.add("hidden");
    $("#panel").classList.remove("hidden");
    $("#logoutBtn").classList.remove("hidden");
    $("#adminWho").textContent = (profile.name || "") + (profile.email ? " · " + profile.email : "");
    loadAll();
  }

  /* ---------- data ---------- */
  function loadAll() {
    return Promise.all([
      Cloud.adminListPayments(),
      Cloud.adminListCustomers(),
      Cloud.adminListPlans(),
      Cloud.getBootstrap().catch(function () { return { settings: {} }; }),
      Cloud.listTenders().catch(function () { return []; }),
      Cloud.adminListDocuments().catch(function () { return []; }),
      Cloud.adminAppStats().catch(function () { return null; })
    ]).then(function (res) {
      state.payments = res[0] || [];
      state.customers = res[1] || [];
      state.plans = res[2] || [];
      state.settings = (res[3] && res[3].settings) || {};
      state.tenders = res[4] || [];
      state.documents = res[5] || [];
      state.appStats = res[6] || null;
      state.appStatsAt = Date.now();
      renderStats();
      renderCurrentTab();
      startPayPoll();
    }).catch(function (err) {
      if (handleErr(err)) return;
      toast(Cloud.errorMessage(err), "error");
    });
  }

  function renderStats() {
    var customers = state.customers.filter(function (c) { return c.role !== "admin"; });
    var activeCount = customers.filter(function (c) { return effectiveStatus(c) === "active"; }).length;
    var pending = state.payments.filter(function (p) { return p.status === "pending"; }).length;
    function card(label, value) {
      return '<div class="stat-card"><div class="stat-label">' + esc(label) + '</div><div class="stat-value">' + esc(value) + "</div></div>";
    }
    var st = state.appStats || {};
    $("#adminStats").innerHTML =
      card("মোট কাস্টমার", customers.length) +
      card("সক্রিয় সাবস্ক্রিপশন", activeCount) +
      card("আজ অ্যাপ ব্যবহারকারী", st.active_today != null ? st.active_today : "—") +
      card("মোট ইনস্টল (আনুমানিক)", st.installed_devices != null ? st.installed_devices : "—") +
      card("পেন্ডিং পেমেন্ট", pending) +
      card("মোট টেন্ডার", state.tenders.length);
    var modeBadge = $("#modeBadge");
    if (modeBadge) {
      var freeOn = settingOn(state.settings.free_mode);
      modeBadge.classList.toggle("hidden", !freeOn);
      modeBadge.innerHTML = freeOn ? '<span class="pill-badge">🎁 ফ্রি মোড চালু — লগইন করলেই সব টেন্ডার ফ্রি</span>' : "";
    }
    $("#cntPending").textContent = pending ? String(pending) : "";
    // Update pending pill/bar UI
    var pill = $("#pendingPill");
    var bar = $("#pendingBar");
    var countSpan = $("#pendingBarCount");
    if (pending > 0) {
      if (pill) { pill.classList.remove("hidden"); pill.textContent = "⏳ " + pending; }
      if (bar) { bar.classList.remove("hidden"); countSpan.textContent = pending; }
      document.title = "(" + pending + ") অ্যাডমিন — E solution.in";
    } else {
      if (pill) pill.classList.add("hidden");
      if (bar) bar.classList.add("hidden");
      document.title = "অ্যাডমিন — E solution.in";
    }
    // Subscription expiry reminder bar
    var exp = renewalInfo();
    var expBar = $("#expiryBar");
    var expText = $("#expiryBarText");
    if (exp.soon.length || exp.expired.length) {
      var bits = [];
      if (exp.soon.length) bits.push(exp.soon.length + " জনের সাবস্ক্রিপশন ৭ দিনের মধ্যে শেষ হবে");
      if (exp.expired.length) bits.push(exp.expired.length + " জনের মেয়াদ সম্প্রতি শেষ হয়েছে");
      if (expText) expText.textContent = bits.join(" · ") + " — কাস্টমার তালিকায় দেখুন";
      if (expBar) expBar.classList.remove("hidden");
    } else if (expBar) {
      expBar.classList.add("hidden");
    }
  }

  function renderCurrentTab() {
    $$(".admin-subtab").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-tab") === state.tab);
    });
    var map = { payments: "tabPayments", customers: "tabCustomers", documents: "tabDocuments", usage: "tabUsage", settings: "tabSettings", tenders: "tabTenders" };
    Object.keys(map).forEach(function (k) {
      $("#" + map[k]).classList.toggle("hidden", state.tab !== k);
    });
    if (state.tab === "payments") renderPayments();
    else if (state.tab === "customers") renderCustomers();
    else if (state.tab === "documents") renderDocuments();
    else if (state.tab === "usage") renderUsage();
    else if (state.tab === "settings") renderSettings();
    else if (state.tab === "tenders") renderTenders();
  }

  /* ---------- usage & install analytics ---------- */
  function statTile(label, value, sub) {
    return '<div class="usage-tile"><span>' + esc(label) + "</span><b>" + esc(value) + "</b>" + (sub ? "<small>" + esc(sub) + "</small>" : "") + "</div>";
  }
  function renderUsage() {
    var el = $("#usagePanel");
    if (!el) return;
    var st = state.appStats;
    if (!st) {
      el.innerHTML = '<div class="usage-head"><div><h3>📊 অ্যাপ ব্যবহার ও ইনস্টল</h3></div>' +
        '<button type="button" class="btn sm" data-usage-refresh="1">🔄 রিফ্রেশ</button></div>' +
        '<p class="muted-text">ব্যবহারের তথ্য এখনো লোড হয়নি। রিফ্রেশ চাপুন অথবা কেউ অ্যাপ খুললে এখানে তথ্য আসবে।</p>';
      return;
    }
    var today = st.today ? fmtDate(st.today) : "আজ";
    var series = Array.isArray(st.series) ? st.series : [];
    var maxDev = 1;
    series.forEach(function (d) { if (Number(d.devices) > maxDev) maxDev = Number(d.devices); });
    var bars = series.map(function (d) {
      var n = Number(d.devices) || 0;
      var h = n > 0 ? Math.max(8, Math.round((n / maxDev) * 100)) : 0;
      var dt = new Date(String(d.day) + "T00:00:00");
      var dayLabel = isNaN(dt.getTime()) ? String(d.day).slice(8, 10) : dt.toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
      return '<div class="usage-bar-col" title="' + esc(d.day + " · ডিভাইস " + n + " · ওপেন " + (d.opens || 0)) + '">' +
        '<span class="usage-bar-num">' + (n || "") + "</span>" +
        '<div class="usage-bar-track"><i style="height:' + h + '%"></i></div>' +
        '<span class="usage-bar-day">' + esc(dayLabel) + "</span>" +
      "</div>";
    }).join("");
    var recent = Array.isArray(st.recent) ? st.recent : [];
    var rows = recent.map(function (r) {
      var who = r.name || "—";
      var contact = [r.email, r.phone].filter(Boolean).join(" · ");
      var dev = r.label || r.platform || "ডিভাইস";
      var statusBits = r.installed
        ? '<span class="status-badge status-approved">ইনস্টল</span>'
        : '<span class="status-badge status-pending">ব্রাউজার</span>';
      if (r.standalone_seen_at && !r.installed_at) statusBits += ' <span class="cell-sub">স্ট্যান্ডঅ্যালোন ওপেন</span>';
      return "<tr>" +
        "<td><b>" + esc(who) + "</b>" + (contact ? '<span class="cell-sub">' + esc(contact) + "</span>" : "") + "</td>" +
        "<td>" + esc(dev) + (r.app_version ? '<span class="cell-sub">v' + esc(r.app_version) + "</span>" : "") + "</td>" +
        "<td>" + statusBits + "</td>" +
        "<td>" + esc(fmtDate(r.last_seen_at)) + "</td>" +
        "<td>" + esc(fmtDate(r.first_seen_at)) + "</td>" +
        "<td>" + esc(r.total_opens != null ? r.total_opens : "—") + "</td>" +
      "</tr>";
    }).join("");
    var loadedAt = state.appStatsAt ? fmtDate(new Date(state.appStatsAt).toISOString()) : "";
    el.innerHTML = '' +
      '<div class="usage-head">' +
        '<div><h3>📊 অ্যাপ ব্যবহার ও ইনস্টল</h3>' +
          '<p class="muted-text" style="margin:2px 0 0">ভারতীয় সময় (IST) অনুযায়ী হিসাব · আজ ' + esc(today) + (loadedAt ? " · লোড " + esc(loadedAt) : "") + "</p></div>" +
        '<button type="button" class="btn sm" data-usage-refresh="1">🔄 রিফ্রেশ</button>' +
      "</div>" +
      '<div class="usage-grid">' +
        statTile("ইনস্টল করা ডিভাইস (আনুমানিক)", st.installed_devices != null ? st.installed_devices : "—", "ব্রাউজার ইনস্টল / স্ট্যান্ডঅ্যালোন ওপেন") +
        statTile("আজ অ্যাপ খুলেছেন (ডিভাইস)", st.active_today != null ? st.active_today : "—", "আজ মোট ওপেন " + (st.opens_today != null ? st.opens_today : 0) + " বার") +
        statTile("আজ সক্রিয় ইউজার", st.active_today_users != null ? st.active_today_users : "—", "") +
        statTile("শেষ ৭ দিনে সক্রিয় ডিভাইস", st.active_7d != null ? st.active_7d : "—", "ইউজার " + (st.active_7d_users != null ? st.active_7d_users : 0)) +
        statTile("শেষ ৩০ দিনে সক্রিয় ডিভাইস", st.active_30d != null ? st.active_30d : "—", "ইউজার " + (st.active_30d_users != null ? st.active_30d_users : 0)) +
        statTile("মোট ট্র্যাক করা ডিভাইস", st.total_devices != null ? st.total_devices : "—", "মোট রেজিস্টার্ড কাস্টমার " + (st.registered_users != null ? st.registered_users : 0)) +
      "</div>" +
      '<div class="usage-card">' +
        '<h4>শেষ ১৪ দিনের দৈনিক ব্যবহার <small>(যত ডিভাইস অ্যাপ খুলেছে)</small></h4>' +
        (series.length ? '<div class="usage-bars">' + bars + "</div>" : '<p class="muted-text">এখনো কোনো ব্যবহারের তথ্য নেই।</p>') +
      "</div>" +
      '<div class="usage-card">' +
        '<h4>সাম্প্রতিক ডিভাইস <small>(' + recent.length + "টি দেখানো হচ্ছে)</small></h4>" +
        (recent.length
          ? '<div class="table-wrap"><table><thead><tr><th>কাস্টমার</th><th>ডিভাইস</th><th>অবস্থা</th><th>শেষবার খুলেছেন</th><th>প্রথমবার</th><th>ওপেন</th></tr></thead><tbody>' + rows + "</tbody></table></div>"
          : '<p class="muted-text">এখনো কোনো ডিভাইস থেকে অ্যাপ খোলা হয়নি। কেউ লগইন করে অ্যাপ খুললেই এখানে দেখাবে।</p>') +
      "</div>" +
      '<p class="usage-note">ℹ️ ইনস্টল সংখ্যা আনুমানিক: অ্যান্ড্রয়েড/ডেস্কটপে ব্রাউজারের “ইনস্টল” ইভেন্ট এবং হোম-স্ক্রিন থেকে খোলা (স্ট্যান্ডঅ্যালোন মোড) গণনা করা হয়। আইফোনে Safari থেকে হোম স্ক্রিনে যোগ করে অ্যাপ খুললে তবেই গণনা হয় — শুধু হোম স্ক্রিনে যোগ করলে আলাদা তথ্য পাওয়া যায় না। একই ফোনের ব্রাউজার ও ইনস্টল করা অ্যাপ আলাদা ডিভাইস হিসেবে দেখাতে পারে।</p>';
  }
  function refreshUsage(btn) {
    if (btn) setBusy(btn, true, "রিফ্রেশ হচ্ছে…");
    return Cloud.adminAppStats().then(function (st) {
      state.appStats = st || null;
      state.appStatsAt = Date.now();
      renderStats();
      renderUsage();
      toast("ব্যবহারের তথ্য আপডেট হয়েছে ✅", "success");
    }).catch(function (err) {
      if (handleErr(err)) return;
      toast(Cloud.errorMessage(err), "error");
      if (btn) setBusy(btn, false);
    });
  }

  /* ---------- payments ---------- */
  function renderPayments() {
    var rows = state.payments.slice().sort(function (a, b) {
      if (a.status === "pending" && b.status !== "pending") return -1;
      if (a.status !== "pending" && b.status === "pending") return 1;
      return new Date(b.created_at || 0) - new Date(a.created_at || 0);
    });
    var el = $("#paymentsTable");
    if (!rows.length) {
      el.innerHTML = '<p class="muted-text">এখনো কোনো পেমেন্ট অনুরোধ আসেনি।</p>';
      return;
    }
    el.innerHTML = "<table><thead><tr>" +
      "<th>তারিখ</th><th>কাস্টমার</th><th>প্ল্যান ও মূল্য</th><th>UTR / মাধ্যম</th><th>স্ক্রিনশট</th><th>স্ট্যাটাস</th><th>অ্যাকশন / নোট</th>" +
      "</tr></thead><tbody>" +
      rows.map(function (p) {
        var c = customerById(p.user_id);
        var plan = planById(p.plan_id);
        var action;
        if (p.status === "pending") {
          action = '<div class="action-group">' +
            '<button type="button" class="btn sm success" data-quick-approve="' + esc(p.id) + '" title="নোট ছাড়া সরাসরি অনুমোদন">⚡ দ্রুত অনুমোদন</button>' +
            '<button type="button" class="btn sm" data-pay-review="approved" data-id="' + esc(p.id) + '">✅ অনুমোদন</button>' +
            '<button type="button" class="btn sm danger" data-pay-review="rejected" data-id="' + esc(p.id) + '">✕ বাতিল</button>' +
            "</div>";
        } else {
          action = '<span class="status-badge status-' + esc(p.status) + '">' + esc(payStatusBn(p.status)) + "</span>" +
            (p.admin_note ? '<span class="cell-sub">নোট: ' + esc(p.admin_note) + "</span>" : "") +
            (p.reviewed_at ? '<span class="cell-sub">' + esc(fmtDate(p.reviewed_at)) + "</span>" : "");
        }
        return "<tr>" +
          "<td>" + esc(fmtDate(p.created_at)) + "</td>" +
          "<td><b>" + esc(c ? c.name : "—") + "</b>" +
            (c && c.company_name ? '<span class="cell-sub">' + esc(c.company_name) + "</span>" : "") +
            (c ? '<span class="cell-sub">' + esc(c.phone || "") + " · " + esc(c.email || "") + "</span>" : "") +
          "</td>" +
          "<td>" + esc(plan ? (plan.name_bn || plan.name) : "প্ল্যান #" + p.plan_id) +
            '<span class="cell-sub"><b>' + money(p.amount_inr) + "</b>" + (plan ? " · " + esc(durationLabel(plan.duration_days)) : "") + "</span>" +
          "</td>" +
          "<td><code>" + esc(p.utr_number) + "</code>" +
            (p.payment_method ? '<span class="cell-sub">' + esc(p.payment_method) + "</span>" : "") +
            (p.notes ? '<span class="cell-sub">নোট: ' + esc(p.notes) + "</span>" : "") +
          "</td>" +
          "<td>" + (p.screenshot_path
            ? '<button type="button" class="btn sm" data-shot="' + esc(p.screenshot_path) + '">📷 দেখুন</button>'
            : '<span class="muted-text">নেই</span>') + "</td>" +
          '<td><span class="status-badge status-' + esc(p.status) + '">' + esc(payStatusBn(p.status)) + "</span></td>" +
          "<td>" + action + "</td>" +
        "</tr>";
      }).join("") +
      "</tbody></table>";
  }

  function openReviewModal(reqId, decision) {
    var p = null;
    for (var i = 0; i < state.payments.length; i++) if (String(state.payments[i].id) === String(reqId)) { p = state.payments[i]; break; }
    if (!p) return;
    state.review = { id: p.id, decision: decision };
    var c = customerById(p.user_id);
    var plan = planById(p.plan_id);
    var approve = decision === "approved";
    $("#adminSheet").innerHTML = '' +
      '<div class="sheet-head"><h2 id="adminModalTitle">' + (approve ? "পেমেন্ট অনুমোদন" : "পেমেন্ট বাতিল") + "</h2>" +
      '<button type="button" class="close" data-close aria-label="বন্ধ">✕</button></div>' +
      '<div class="review-sum">' +
        "<div><b>কাস্টমার:</b> " + esc(c ? c.name : (p.user_id || "—")) + (c ? " · " + esc(c.phone || c.email || "") : "") + "</div>" +
        "<div><b>প্ল্যান:</b> " + esc(plan ? (plan.name_bn || plan.name) : "প্ল্যান #" + p.plan_id) + " · <b>মূল্য:</b> " + money(p.amount_inr) + "</div>" +
        "<div><b>UTR:</b> " + esc(p.utr_number) + " · <b>মাধ্যম:</b> " + esc(p.payment_method || "—") + "</div>" +
        (p.notes ? "<div><b>কাস্টমারের নোট:</b> " + esc(p.notes) + "</div>" : "") +
      "</div>" +
      (approve
        ? '<p class="muted-text" style="margin:0 0 10px">অনুমোদন করলে সাবস্ক্রিপশন এখনই সক্রিয় হবে (চলমান মেয়াদ থাকলে তার শেষ থেকে নতুন দিন যোগ হবে)।</p>'
        : '<p class="muted-text" style="margin:0 0 10px">বাতিল করলে এই পেমেন্টে সাবস্ক্রিপশন সক্রিয় হবে না।</p>') +
      '<div class="stack-form">' +
        '<label>অ্যাডমিন নোট (ঐচ্ছিক)<input type="text" id="reviewNote" placeholder="যেমন: UTR মিলেছে / পেমেন্ট পাওয়া যায়নি"></label>' +
        '<div class="action-group">' +
          '<button type="button" class="btn ' + (approve ? "success" : "danger") + '" data-review-confirm="1">' + (approve ? "✅ হ্যাঁ, অনুমোদন করুন" : "✕ হ্যাঁ, বাতিল করুন") + "</button>" +
          '<button type="button" class="btn" data-close>ফিরে যান</button>' +
        "</div>" +
      "</div>";
    openModal();
  }

  function confirmReview(btn) {
    if (!state.review) return;
    var noteEl = $("#reviewNote");
    var note = noteEl ? noteEl.value.trim() : "";
    var r = state.review;
    setBusy(btn, true, "অপেক্ষা করুন…");
    Cloud.adminReviewPayment(r.id, r.decision, note || null).then(function (res) {
      state.review = null;
      closeModal();
      toast((res && res.message) || "সম্পন্ন ✅", "success");
      return loadAll();
    }).catch(function (err) {
      if (handleErr(err)) return;
      toast(Cloud.errorMessage(err), "error");
      setBusy(btn, false);
    });
  }

  function openShotModal(path) {
    $("#adminSheet").innerHTML = '' +
      '<div class="sheet-head"><h2 id="adminModalTitle">পেমেন্ট স্ক্রিনশট</h2>' +
      '<button type="button" class="close" data-close aria-label="বন্ধ">✕</button></div>' +
      '<div id="shotBody"><p class="muted-text">লোড হচ্ছে…</p></div>';
    openModal();
    Cloud.getPaymentScreenshotUrl(path).then(function (url) {
      if (!url) throw new Error("স্ক্রিনশটের লিংক পাওয়া যায়নি");
      var body = $("#shotBody");
      if (!body) return;
      var isPdf = /\.pdf$/i.test(String(path));
      body.innerHTML = '<p class="muted-text" style="margin:0 0 10px"><a href="' + esc(url) + '" target="_blank" rel="noopener">নতুন ট্যাবে খুলুন ↗</a></p>' +
        (isPdf
          ? '<iframe class="shot-frame" src="' + esc(url) + '" title="পেমেন্ট স্ক্রিনশট"></iframe>'
          : '<img class="shot-img" src="' + esc(url) + '" alt="পেমেন্ট স্ক্রিনশট">');
    }).catch(function (err) {
      if (handleErr(err)) return;
      var body = $("#shotBody");
      if (body) body.innerHTML = '<p class="muted-text">স্ক্রিনশট লোড হয়নি: ' + esc(Cloud.errorMessage(err)) + "</p>";
    });
  }

  /* ---------- customer documents (bidder file / work order) ---------- */
  var DOC_TYPE_BN = { bidder_file: "বিডার ফাইল", work_order: "ওয়ার্ক অর্ডার", other: "অন্যান্য" };
  function renderDocuments() {
    var rows = state.documents.slice();
    var el = $("#documentsTable");
    if (!rows.length) {
      el.innerHTML = '<p class="muted-text">এখনো কোনো কাস্টমার ডকুমেন্ট (বিডার ফাইল / ওয়ার্ক অর্ডার) আপলোড করেনি।</p>';
      return;
    }
    el.innerHTML = "<table><thead><tr>" +
      "<th>তারিখ</th><th>কাস্টমার</th><th>ধরন</th><th>শিরোনাম / ফাইল</th><th>নোট</th><th>ফাইল</th>" +
      "</tr></thead><tbody>" +
      rows.map(function (d) {
        var c = customerById(d.user_id);
        return "<tr>" +
          "<td>" + esc(fmtDate(d.created_at)) + "</td>" +
          "<td><b>" + esc(c ? c.name : "—") + "</b>" +
            (c && c.company_name ? '<span class="cell-sub">' + esc(c.company_name) + "</span>" : "") +
            (c ? '<span class="cell-sub">' + esc(c.phone || "") + " · " + esc(c.email || "") + "</span>" : "") +
          "</td>" +
          '<td><span class="status-badge status-approved">' + esc(DOC_TYPE_BN[d.doc_type] || d.doc_type || "ডকুমেন্ট") + "</span></td>" +
          "<td><b>" + esc(d.title || d.file_name || "ডকুমেন্ট") + "</b>" +
            (d.file_name ? '<span class="cell-sub">' + esc(d.file_name) + "</span>" : "") +
            (d.file_size ? '<span class="cell-sub">' + esc(Math.max(1, Math.round(Number(d.file_size) / 1024))) + " KB</span>" : "") +
          "</td>" +
          "<td>" + esc(d.notes || "—") + "</td>" +
          '<td><button type="button" class="btn sm" data-doc-shot="' + esc(d.file_path) + '">📄 দেখুন</button></td>' +
        "</tr>";
      }).join("") +
      "</tbody></table>";
  }

  function openDocModal(path) {
    $("#adminSheet").innerHTML = '' +
      '<div class="sheet-head"><h2 id="adminModalTitle">কাস্টমার ডকুমেন্ট</h2>' +
      '<button type="button" class="close" data-close aria-label="বন্ধ">✕</button></div>' +
      '<div id="shotBody"><p class="muted-text">লোড হচ্ছে…</p></div>';
    openModal();
    Cloud.getCustomerDocumentUrl(path).then(function (url) {
      if (!url) throw new Error("ডকুমেন্টের লিংক পাওয়া যায়নি");
      var body = $("#shotBody");
      if (!body) return;
      var isPdf = /\.pdf$/i.test(String(path));
      body.innerHTML = '<p class="muted-text" style="margin:0 0 10px"><a href="' + esc(url) + '" target="_blank" rel="noopener">নতুন ট্যাবে খুলুন ↗</a></p>' +
        (isPdf
          ? '<iframe class="shot-frame" src="' + esc(url) + '" title="কাস্টমার ডকুমেন্ট"></iframe>'
          : '<img class="shot-img" src="' + esc(url) + '" alt="কাস্টমার ডকুমেন্ট">');
    }).catch(function (err) {
      if (handleErr(err)) return;
      var body = $("#shotBody");
      if (body) body.innerHTML = '<p class="muted-text">ডকুমেন্ট লোড হয়নি: ' + esc(Cloud.errorMessage(err)) + "</p>";
    });
  }

  /* ---------- customers ---------- */
  function renderCustomers() {
    var allRows = state.customers.filter(function (c) { return c.role !== "admin"; });
    var q = String(state.customerQuery || "").trim().toLowerCase();
    var rows = q ? allRows.filter(function (c) {
      var hay = [c.name, c.company_name, c.phone, c.email, c.device_label, c.notes].join(" ").toLowerCase();
      return hay.indexOf(q) !== -1;
    }) : allRows.slice();
    var el = $("#customersTable");
    var noticeEl = $("#expiryNotice");
    var searchCount = $("#customerSearchCount");
    var clearBtn = $("#clearCustomerSearch");
    if (clearBtn) clearBtn.classList.toggle("hidden", !q);
    if (searchCount) searchCount.textContent = q
      ? (rows.length + " / " + allRows.length + " জন পাওয়া গেছে")
      : (allRows.length ? ("মোট " + allRows.length + " জন কাস্টমার") : "");
    var fallbackPlan = activePlansList()[0] ? activePlansList()[0].id : "";
    // Expiry / renewal notice panel
    var exp = renewalInfo();
    if (noticeEl) {
      if (!exp.soon.length && !exp.expired.length) {
        noticeEl.innerHTML = "";
      } else {
        var expRows = [];
        exp.soon.forEach(function (x) {
          expRows.push({ x: x, kind: "soon" });
        });
        exp.expired.slice(0, 8).forEach(function (x) {
          expRows.push({ x: x, kind: "expired" });
        });
        noticeEl.innerHTML = '<div class="expiry-notice">' +
          '<div class="expiry-notice-head"><b>⏰ মেয়াদ শেষের রিমাইন্ডার</b><span class="muted-text">৭ দিনের মধ্যে শেষ / সম্প্রতি শেষ হওয়া সাবস্ক্রিপশন</span></div>' +
          expRows.map(function (r) {
            var c = r.x.c, planId = c.plan_id || fallbackPlan;
            return '<div class="expiry-row">' +
              '<div class="expiry-main"><b>' + esc(c.name || "—") + "</b>" +
                '<span class="cell-sub">' + esc(c.phone || c.email || "") + " · শেষ: " + esc(fmtDate(c.subscription_end)) + "</span></div>" +
              renewalBadge(r.x, r.kind) +
              (planId
                ? '<button type="button" class="btn sm success" data-sub-action="activate" data-days="30" data-uid="' + esc(c.id) + '" data-plan="' + esc(planId) + '">রিনিউ +৩০ দিন</button>'
                : "") +
            "</div>";
          }).join("") +
          "</div>";
      }
    }
    el.innerHTML = "";
    if (!rows.length) {
      el.innerHTML = '<p class="muted-text">' + (q
        ? "এই খোঁজে কোনো কাস্টমার পাওয়া যায়নি। অন্য নাম, নম্বর বা ইমেইল দিয়ে দেখুন।"
        : "এখনো কোনো কাস্টমার রেজিস্ট্রেশন করেনি।") + "</p>";
      return;
    }
    rows.sort(function (a, b) {
      var order = { active: 0, pending: 1, expired: 2, suspended: 3 };
      var oa = order[effectiveStatus(a)], ob = order[effectiveStatus(b)];
      if (oa !== ob) return (oa == null ? 9 : oa) - (ob == null ? 9 : ob);
      return new Date(b.created_at || 0) - new Date(a.created_at || 0);
    });
    el.innerHTML = "<table><thead><tr>" +
      "<th>কাস্টমার</th><th>যোগাযোগ</th><th>ডিভাইস</th><th>স্ট্যাটাস</th><th>প্ল্যান ও মেয়াদ</th><th>নোট</th><th>সাবস্ক্রিপশন অ্যাকশন</th>" +
      "</tr></thead><tbody>" +
      rows.map(function (c) {
        var eff = effectiveStatus(c);
        var plan = planById(c.plan_id);
        var planId = c.plan_id || fallbackPlan;
        return "<tr>" +
          "<td><b>" + esc(c.name || "—") + "</b>" +
            (c.company_name ? '<span class="cell-sub">' + esc(c.company_name) + "</span>" : "") +
            '<span class="cell-sub">যোগদান: ' + esc(fmtDate(c.created_at)) + "</span>" +
          "</td>" +
          "<td>" + esc(c.phone || "—") + '<span class="cell-sub">' + esc(c.email || "") + "</span></td>" +
          "<td>" +
            (c.device_id
              ? '<span class="status-badge status-active">🔒 বাঁধা</span>' +
                (c.device_label ? '<span class="cell-sub">' + esc(c.device_label) + "</span>" : "") +
                (c.device_bound_at ? '<span class="cell-sub">বাঁধা: ' + esc(fmtDate(c.device_bound_at)) + "</span>" : "") +
                '<button type="button" class="btn sm" data-device-reset="' + esc(c.id) + '">ডিভাইস রিসেট</button>'
              : '<span class="muted-text">বাঁধা নেই</span>' +
                (c.device_reset_at ? '<span class="cell-sub">রিসেট: ' + esc(fmtDate(c.device_reset_at)) + "</span>" : "")) +
          "</td>" +
          '<td><span class="status-badge status-' + esc(eff) + '">' + esc(subStatusBn(eff)) + "</span>" +
            (c.role === "admin" ? '<span class="cell-sub">অ্যাডমিন</span>' : "") + "</td>" +
          "<td>" + esc(plan ? (plan.name_bn || plan.name) : "—") +
            (c.subscription_start ? '<span class="cell-sub">শুরু: ' + esc(fmtDate(c.subscription_start)) + "</span>" : "") +
            (c.subscription_end ? '<span class="cell-sub">শেষ: ' + esc(fmtDate(c.subscription_end)) + "</span>" : "") +
          "</td>" +
          "<td>" + (c.notes ? esc(c.notes) : '<span class="muted-text">—</span>') + "</td>" +
          "<td>" +
            '<div class="action-group">' +
              '<button type="button" class="btn sm success" data-sub-action="activate" data-days="30" data-uid="' + esc(c.id) + '" data-plan="' + esc(planId) + '">সক্রিয় +৩০ দিন</button>' +
              '<button type="button" class="btn sm success" data-sub-action="activate" data-days="365" data-uid="' + esc(c.id) + '" data-plan="' + esc(planId) + '">+১ বছর</button>' +
              '<button type="button" class="btn sm" data-sub-action="expire" data-uid="' + esc(c.id) + '">মেয়াদ শেষ</button>' +
              '<button type="button" class="btn sm danger" data-sub-action="suspend" data-uid="' + esc(c.id) + '">স্থগিত</button>' +
              '<button type="button" class="btn sm" data-sub-action="pending" data-uid="' + esc(c.id) + '">পেন্ডিং</button>' +
              '<button type="button" class="btn sm" data-sub-action="note" data-uid="' + esc(c.id) + '">নোট</button>' +
              '<button type="button" class="btn sm" data-password-reset="' + esc(c.id) + '">🔑 পাসওয়ার্ড রিসেট</button>' +
            "</div>" +
          "</td>" +
        "</tr>";
      }).join("") +
      "</tbody></table>";
  }

  function callSetSub(btn, uid, action, planId, days, note) {
    setBusy(btn, true, "অপেক্ষা করুন…");
    Cloud.adminSetSubscription(uid, action, planId ? Number(planId) : null, days ? Number(days) : null, note).then(function (res) {
      toast((res && res.message) || "সেভ হয়েছে ✅", "success");
      return loadAll();
    }).catch(function (err) {
      if (handleErr(err)) return;
      toast(Cloud.errorMessage(err), "error");
      setBusy(btn, false);
    });
  }

  function triggerDeviceReset(btn) {
    var uid = btn.getAttribute("data-device-reset");
    var c = customerById(uid);
    var name = c ? (c.name || c.email || "এই কাস্টমার") : "এই কাস্টমার";
    if (!window.confirm('"' + name + '" এর বাঁধা ডিভাইস রিসেট করবেন? এরপর ওই আইডি নতুন মোবাইলে লগইন করতে পারবে।')) return;
    setBusy(btn, true, "রিসেট হচ্ছে…");
    Cloud.adminResetDevice(uid).then(function (res) {
      toast((res && res.message) || "ডিভাইস রিসেট হয়েছে ✅", "success");
      return loadAll();
    }).catch(function (err) {
      if (handleErr(err)) return;
      toast(Cloud.errorMessage(err), "error");
      setBusy(btn, false);
    });
  }

  /* ---------- password reset (customer) + admin own password ---------- */
  function genTempPassword() {
    var letters = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz";
    var digits = "23456789";
    var out = "Esol@";
    var arr = null;
    try { arr = new Uint32Array(6); if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(arr); } catch (e) {}
    for (var i = 0; i < 6; i++) {
      var r = arr ? arr[i] : Math.floor(Math.random() * 4294967296);
      out += i < 4 ? letters.charAt(r % letters.length) : digits.charAt(r % digits.length);
    }
    return out;
  }
  function openPasswordResetModal(uid) {
    var c = customerById(uid);
    if (!c) return;
    state.passwordReset = { uid: uid };
    $("#adminSheet").innerHTML = '' +
      '<div class="sheet-head"><h2 id="adminModalTitle">🔑 পাসওয়ার্ড রিসেট</h2>' +
        '<button type="button" class="close" data-close aria-label="বন্ধ">✕</button></div>' +
      '<p class="muted-text" style="margin:0 0 8px">কাস্টমার: <b>' + esc(c.name || "—") + "</b> · " + esc(c.email || "") + "</p>" +
      '<form id="adminResetPwForm" class="stack-form">' +
        '<label>নতুন পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর) *' +
          '<div class="pw-gen-row"><input id="adminNewPw" type="text" name="new_password" required minlength="6" maxlength="72" value="' + esc(genTempPassword()) + '" autocomplete="off"></div>' +
        "</label>" +
        '<div class="pw-gen-row"><button type="button" class="btn sm" data-gen-pw="1">🎲 নতুন পাসওয়ার্ড তৈরি করুন</button></div>' +
        '<p class="muted-text" style="margin:0">রিসেট করলে কাস্টমারের পুরোনো লগইন সেশন বন্ধ হয়ে যাবে — নতুন পাসওয়ার্ড দিয়ে আবার লগইন করতে হবে। এই পাসওয়ার্ড কাস্টমারকে জানাতে ভুলবেন না।</p>' +
        '<div class="action-group">' +
          '<button type="submit" class="btn primary">🔑 পাসওয়ার্ড রিসেট করুন</button>' +
          '<button type="button" class="btn" data-close>বাতিল</button>' +
        "</div>" +
      "</form>";
    openModal();
    var inp = $("#adminNewPw");
    if (inp) { try { inp.focus(); inp.select(); } catch (e) {} }
  }
  function submitAdminResetPassword(form) {
    if (!state.passwordReset) return;
    var uid = state.passwordReset.uid;
    var pw = String((new FormData(form)).get("new_password") || "");
    if (pw.length < 6) { toast("পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।", "error"); return; }
    if (pw.length > 72) { toast("পাসওয়ার্ড ৭২ অক্ষরের মধ্যে হতে হবে।", "error"); return; }
    var btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "রিসেট হচ্ছে…");
    Cloud.adminSetPassword(uid, pw).then(function (res) {
      var c = customerById(uid);
      state.passwordReset = null;
      $("#adminSheet").innerHTML = '' +
        '<div class="sheet-head"><h2 id="adminModalTitle">✅ পাসওয়ার্ড রিসেট হয়েছে</h2>' +
          '<button type="button" class="close" data-close aria-label="বন্ধ">✕</button></div>' +
        '<div class="pw-result-box"><small>নতুন পাসওয়ার্ড — কাস্টমারকে জানান</small><code id="resetPwOut">' + esc(pw) + "</code></div>" +
        '<p class="muted-text" style="margin:0 0 6px">কাস্টমার: <b>' + esc(c ? (c.name || "—") : "—") + "</b> · " + esc(c ? (c.email || "") : "") + "</p>" +
        '<p class="muted-text" style="margin:0 0 10px">পুরোনো লগইন সেশন বন্ধ হয়েছে। কাস্টমারকে নতুন পাসওয়ার্ড দিয়ে লগইন করতে বলুন।</p>' +
        '<div class="action-group">' +
          '<button type="button" class="btn primary" data-copy-pw="1">📋 পাসওয়ার্ড কপি করুন</button>' +
          '<button type="button" class="btn" data-close>ঠিক আছে</button>' +
        "</div>";
      toast((res && res.message) || "পাসওয়ার্ড রিসেট হয়েছে ✅", "success");
      loadAll();
    }).catch(function (err) {
      if (handleErr(err)) return;
      toast(Cloud.errorMessage(err), "error");
      setBusy(btn, false);
    });
  }
  function submitAdminOwnPassword(form) {
    var fd = new FormData(form);
    var cur = String(fd.get("current_password") || "");
    var np = String(fd.get("new_password") || "");
    var cp = String(fd.get("confirm_password") || "");
    if (!cur) { toast("বর্তমান পাসওয়ার্ড দিন।", "error"); return; }
    if (np.length < 6) { toast("নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।", "error"); return; }
    if (np.length > 72) { toast("পাসওয়ার্ড ৭২ অক্ষরের মধ্যে হতে হবে।", "error"); return; }
    if (np !== cp) { toast("দুটি নতুন পাসওয়ার্ড মিলছে না।", "error"); return; }
    if (np === cur) { toast("নতুন পাসওয়ার্ড আগেরটির থেকে আলাদা দিন।", "error"); return; }
    if (!state.me || !state.me.email) { toast("অ্যাডমিন ইমেইল পাওয়া যায়নি।", "error"); return; }
    var btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "বদলানো হচ্ছে…");
    Cloud.signIn(String(state.me.email), cur).then(function () {
      return Cloud.updatePassword(np);
    }).then(function () {
      form.reset();
      setBusy(btn, false);
      toast("অ্যাডমিন পাসওয়ার্ড বদলানো হয়েছে ✅ পরের বার নতুন পাসওয়ার্ড দিয়ে লগইন করবেন।", "success");
    }).catch(function (err) {
      if (handleErr(err)) return;
      toast(Cloud.errorMessage(err), "error");
      setBusy(btn, false);
    });
  }

  function triggerSubAction(btn) {
    var action = btn.getAttribute("data-sub-action");
    var uid = btn.getAttribute("data-uid");
    var planId = btn.getAttribute("data-plan") || null;
    var days = btn.getAttribute("data-days") || null;
    if (action === "note") {
      var c = customerById(uid);
      var note = window.prompt("কাস্টমারের জন্য অ্যাডমিন নোট:", (c && c.notes) || "");
      if (note === null) return;
      callSetSub(btn, uid, "note", null, null, note.trim());
      return;
    }
    if (action === "activate") {
      if (!planId) { toast("আগে প্ল্যান সেটিংসে অন্তত একটি প্ল্যান রাখুন।", "error"); return; }
      callSetSub(btn, uid, "activate", planId, days, null);
      return;
    }
    var labels = {
      suspend: "এই কাস্টমারের সাবস্ক্রিপশন স্থগিত করবেন?",
      expire: "সাবস্ক্রিপশনের মেয়াদ এখনই শেষ করবেন?",
      pending: "কাস্টমারকে আবার পেন্ডিং অবস্থায় পাঠাবেন?"
    };
    if (!window.confirm(labels[action] || "নিশ্চিত?")) return;
    callSetSub(btn, uid, action, null, null, null);
  }

  /* ---------- settings & plans ---------- */
  var SETTING_KEYS = ["app_name", "app_subtitle", "support_phone", "support_email", "admin_upi_id", "admin_upi_name", "payment_instructions", "free_mode"];

  function renderSettings() {
    var form = $("#settingsForm");
    SETTING_KEYS.forEach(function (k) {
      var el = form.elements[k];
      if (!el) return;
      if (el.type === "checkbox") el.checked = settingOn(state.settings[k]);
      else el.value = state.settings[k] || "";
    });
    var box = $("#plansEditor");
    if (!state.plans.length) {
      box.innerHTML = '<p class="muted-text">কোনো প্ল্যান নেই। <code>supabase/schema.sql</code> চালালে ডিফল্ট ৩টি প্ল্যান আসবে।</p>';
      return;
    }
    box.innerHTML = state.plans.map(function (p) {
      var feats = Array.isArray(p.features_json) ? p.features_json : [];
      return '<form class="plan-form stack-form" data-plan-form="' + esc(p.id) + '">' +
        '<div class="plan-form-head"><b>' + esc(p.name_bn || p.name) + "</b><small>" + esc(p.code) + " · #" + esc(p.id) + "</small></div>" +
        '<div class="grid-2">' +
          '<label>প্ল্যানের নাম (বাংলা)<input type="text" name="name_bn" required value="' + esc(p.name_bn || "") + '"></label>' +
          '<label>দাম (₹)<input type="number" name="price_inr" min="0" step="1" required value="' + esc(p.price_inr) + '"></label>' +
        "</div>" +
        '<div class="grid-2">' +
          '<label>মেয়াদ (দিন)<input type="number" name="duration_days" min="1" step="1" required value="' + esc(p.duration_days) + '"></label>' +
          '<label>ব্যাজ<input type="text" name="badge" value="' + esc(p.badge || "") + '"></label>' +
        "</div>" +
        '<label>বিবরণ<input type="text" name="description" value="' + esc(p.description || "") + '"></label>' +
        '<label>সুবিধাগুলো (প্রতি লাইনে একটি)<textarea name="features" rows="4">' + esc(feats.join("\n")) + "</textarea></label>" +
        '<label class="check-row"><input type="checkbox" name="is_active"' + (p.is_active !== false ? " checked" : "") + "> অ্যাক্টিভ (ওয়েবসাইটে দেখাবে)</label>" +
        '<button type="submit" class="btn primary sm">সেভ করুন</button>' +
      "</form>";
    }).join("");
  }

  function saveSettings(form) {
    var fd = new FormData(form);
    var vals = {};
    SETTING_KEYS.forEach(function (k) {
      if (k === "free_mode") vals[k] = (form.elements.free_mode && form.elements.free_mode.checked) ? "true" : "false";
      else vals[k] = String(fd.get(k) || "").trim();
    });
    if (!vals.admin_upi_id) { toast("Admin UPI ID দিন।", "error"); return; }
    if (!vals.app_name) vals.app_name = "E solution.in";
    var btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "সেভ হচ্ছে…");
    Cloud.adminUpdateSettings(vals).then(function (res) {
      toast((res && res.message) || "সেটিংস সেভ হয়েছে ✅", "success");
      return loadAll().then(function () { setBusy(btn, false); });
    }).catch(function (err) {
      if (handleErr(err)) return;
      toast(Cloud.errorMessage(err), "error");
      setBusy(btn, false);
    });
  }

  function savePlan(form) {
    var planId = form.getAttribute("data-plan-form");
    var fd = new FormData(form);
    var payload = {
      id: planId,
      name_bn: String(fd.get("name_bn") || "").trim(),
      price_inr: Number(fd.get("price_inr")),
      duration_days: Number(fd.get("duration_days")),
      badge: String(fd.get("badge") || "").trim(),
      description: String(fd.get("description") || "").trim(),
      features: String(fd.get("features") || "").split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean),
      is_active: !!fd.get("is_active")
    };
    if (!payload.name_bn) { toast("প্ল্যানের নাম দিন।", "error"); return; }
    if (isNaN(payload.price_inr) || payload.price_inr < 0) { toast("দাম ঠিক নেই।", "error"); return; }
    if (isNaN(payload.duration_days) || payload.duration_days < 1) { toast("মেয়াদ কমপক্ষে ১ দিন হতে হবে।", "error"); return; }
    var btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "সেভ হচ্ছে…");
    Cloud.adminUpdatePlan(payload).then(function (res) {
      toast((res && res.message) || "প্ল্যান সেভ হয়েছে ✅", "success");
      return loadAll();
    }).catch(function (err) {
      if (handleErr(err)) return;
      toast(Cloud.errorMessage(err), "error");
      setBusy(btn, false);
    });
  }

  /* ---------- tenders (read-only) ---------- */
  function renderTenders() {
    var rows = state.tenders.slice().sort(function (a, b) {
      return new Date(a.closing_date || 0) - new Date(b.closing_date || 0);
    });
    var el = $("#tendersTable");
    if (!rows.length) {
      el.innerHTML = '<p class="muted-text">এখনো Supabase-এ কোনো টেন্ডার আসেনি। GitHub Actions (বা লোকাল টাস্ক) একবার চললে এখানে দেখা যাবে।</p>';
      return;
    }
    el.innerHTML = "<table><thead><tr>" +
      "<th>ধরন</th><th>শিরোনাম ও রেফ</th><th>জেলা</th><th>জমার শেষ</th><th>মূল্য</th>" +
      "</tr></thead><tbody>" +
      rows.slice(0, 300).map(function (t) {
        var tags = '<span class="status-badge status-pending">' + esc(TYPE_BN[t.type] || t.type || "দপ্তর") + "</span>";
        if (t.auto) tags += ' <span class="status-badge status-approved">🤖 অটো</span>';
        if (t.demo) tags += ' <span class="status-badge status-pending">ডেমো</span>';
        if (t.extended) tags += ' <span class="status-badge status-approved">তারিখ বাড়ানো</span>';
        return "<tr>" +
          "<td>" + tags + "</td>" +
          "<td><b>" + esc(t.title || "—") + "</b>" +
            (t.ref_no ? '<span class="cell-sub">রেফ: ' + esc(t.ref_no) + "</span>" : "") +
            (t.org ? '<span class="cell-sub">' + esc(t.org) + "</span>" : "") +
          "</td>" +
          "<td>" + esc(DISTRICT_BN[t.district] || t.district || "—") + "</td>" +
          "<td>" + esc(fmtDate(t.closing_date)) + "</td>" +
          "<td>" + money(t.value) + "</td>" +
        "</tr>";
      }).join("") +
      "</tbody></table>" +
      (rows.length > 300 ? '<p class="muted-text">প্রথম ৩০০টি দেখানো হচ্ছে (মোট ' + rows.length + "টি)।</p>" : "");
  }

  /* ---------- live refresh: new pending payments while panel is open ---------- */
  var payPollTimer = null;
  var knownPendingIds = null;
  function refreshPayments(silent) {
    if (!state.me || state.me.role !== "admin") return;
    Cloud.adminListPayments().then(function (rows) {
      var list = rows || [];
      var pendingIds = list.filter(function (p) { return p.status === "pending"; }).map(function (p) { return String(p.id); });
      if (knownPendingIds) {
        var fresh = pendingIds.filter(function (id) { return knownPendingIds.indexOf(id) === -1; });
        if (fresh.length) {
          toast("🔔 " + fresh.length + "টি নতুন পেমেন্ট অনুরোধ এসেছে — যাচাই করুন!", "success");
        }
      }
      knownPendingIds = pendingIds;
      state.payments = list;
      renderStats();
      if (state.tab === "payments") renderPayments();
    }).catch(function (err) {
      if (!silent) handleErr(err);
    });
  }
  function startPayPoll() {
    if (payPollTimer) clearInterval(payPollTimer);
    knownPendingIds = state.payments.filter(function (p) { return p.status === "pending"; }).map(function (p) { return String(p.id); });
    payPollTimer = setInterval(function () {
      if (!state.me || document.hidden) return;
      refreshPayments(true);
    }, 30000);
  }
  function quickApprove(btn) {
    var id = btn.getAttribute("data-quick-approve");
    if (!id) return;
    var p = null;
    for (var i = 0; i < state.payments.length; i++) if (String(state.payments[i].id) === String(id)) { p = state.payments[i]; break; }
    if (!p) return;
    var c = customerById(p.user_id);
    var msg = "পেমেন্ট দ্রুত অনুমোদন করবেন?\n\n" +
      "কাস্টমার: " + (c ? c.name : "—") + "\n" +
      "UTR: " + (p.utr_number || "—") + " · " + money(p.amount_inr) + "\n\n" +
      "নিশ্চিত হলে OK চাপুন।";
    if (!window.confirm(msg)) return;
    setBusy(btn, true, "অনুমোদন হচ্ছে…");
    Cloud.adminReviewPayment(p.id, "approved", "দ্রুত অনুমোদন").then(function (res) {
      toast((res && res.message) || "অনুমোদিত ✅", "success");
      return loadAll();
    }).catch(function (err) {
      if (handleErr(err)) return;
      toast(Cloud.errorMessage(err), "error");
      setBusy(btn, false);
    });
  }

  /* ---------- events ---------- */
  function bind() {
    $("#loginForm").addEventListener("submit", function (e) {
      e.preventDefault();
      if (!Cloud.configured()) { toast("আগে supabase-config.js-এ URL ও anon key বসান।", "error"); return; }
      var form = e.target;
      var fd = new FormData(form);
      var btn = form.querySelector('button[type="submit"]');
      setBusy(btn, true, "লগইন হচ্ছে…");
      Cloud.signIn(String(fd.get("email") || "").trim(), String(fd.get("password") || "")).then(function () {
        return Cloud.getMe();
      }).then(function (data) {
        form.reset();
        setBusy(btn, false);
        gotMe(data.profile);
      }).catch(function (err) {
        toast(Cloud.errorMessage(err), "error");
        setBusy(btn, false);
      });
    });

    var customerSearch = $("#customerSearch");
    if (customerSearch) {
      customerSearch.addEventListener("input", function () {
        state.customerQuery = customerSearch.value || "";
        renderCustomers();
      });
    }
    var clearCustomerSearch = $("#clearCustomerSearch");
    if (clearCustomerSearch) {
      clearCustomerSearch.addEventListener("click", function () {
        state.customerQuery = "";
        if (customerSearch) { customerSearch.value = ""; customerSearch.focus(); }
        renderCustomers();
      });
    }

    $("#logoutBtn").addEventListener("click", function () {
      if (payPollTimer) { clearInterval(payPollTimer); payPollTimer = null; }
      knownPendingIds = null;
      Cloud.signOut().then(function () {
        state.me = null;
        state.review = null;
        state.customerQuery = "";
        if (customerSearch) customerSearch.value = "";
        closeModal();
        document.title = "অ্যাডমিন — E solution.in";
        showGate();
        toast("লগআউট হয়েছে");
      });
    });

    document.addEventListener("click", function (e) {
      var tabBtn = e.target.closest(".admin-subtab");
      if (tabBtn) { state.tab = tabBtn.getAttribute("data-tab"); renderCurrentTab(); return; }

      if (e.target === $("#adminModal")) { closeModal(); return; }
      var close = e.target.closest("[data-close]");
      if (close) { closeModal(); return; }

      var quick = e.target.closest("[data-quick-approve]");
      if (quick) { quickApprove(quick); return; }

      var review = e.target.closest("[data-pay-review]");
      if (review) {
        openReviewModal(review.getAttribute("data-id"), review.getAttribute("data-pay-review"));
        return;
      }
      var confirm = e.target.closest("[data-review-confirm]");
      if (confirm) { confirmReview(confirm); return; }

      var shot = e.target.closest("[data-shot]");
      if (shot) { openShotModal(shot.getAttribute("data-shot")); return; }

      var docShot = e.target.closest("[data-doc-shot]");
      if (docShot) { openDocModal(docShot.getAttribute("data-doc-shot")); return; }

      var usageRefresh = e.target.closest("[data-usage-refresh]");
      if (usageRefresh) { refreshUsage(usageRefresh); return; }

      var devReset = e.target.closest("[data-device-reset]");
      if (devReset) { triggerDeviceReset(devReset); return; }

      var pwReset = e.target.closest("[data-password-reset]");
      if (pwReset) { openPasswordResetModal(pwReset.getAttribute("data-password-reset")); return; }

      var genPw = e.target.closest("[data-gen-pw]");
      if (genPw) {
        var inp = $("#adminNewPw");
        if (inp) { inp.value = genTempPassword(); inp.focus(); inp.select(); }
        return;
      }
      var copyPw = e.target.closest("[data-copy-pw]");
      if (copyPw) {
        var out = $("#resetPwOut");
        var pwText = out ? out.textContent : "";
        if (!pwText) return;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(pwText).then(function () { toast("পাসওয়ার্ড কপি হয়েছে ✅", "success"); }, function () { toast("পাসওয়ার্ড: " + pwText); });
        } else { toast("পাসওয়ার্ড: " + pwText); }
        return;
      }

      var sub = e.target.closest("[data-sub-action]");
      if (sub) { triggerSubAction(sub); return; }

      // Pending pill / bar click -> switch to payments tab
      var pill = e.target.closest("#pendingPill");
      if (pill) { state.tab = "payments"; renderCurrentTab(); }
      var bar = e.target.closest("#pendingBar");
      if (bar) { state.tab = "payments"; renderCurrentTab(); }
      // Expiry bar click -> switch to customers tab
      var expBar = e.target.closest("#expiryBar");
      if (expBar) { state.tab = "customers"; renderCurrentTab(); }
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeModal();
    });

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && state.me && state.me.role === "admin") refreshPayments(true);
    });

    $("#tabSettings").addEventListener("submit", function (e) {
      var form = e.target;
      if (form.id === "settingsForm") { e.preventDefault(); saveSettings(form); return; }
      if (form.hasAttribute("data-plan-form")) { e.preventDefault(); savePlan(form); return; }
      if (form.id === "adminPasswordForm") { e.preventDefault(); submitAdminOwnPassword(form); return; }
      if (form.id === "adminResetPwForm") { e.preventDefault(); submitAdminResetPassword(form); return; }
    });
    var adminModalEl = $("#adminModal");
    if (adminModalEl) {
      adminModalEl.addEventListener("submit", function (e) {
        if (e.target && e.target.id === "adminResetPwForm") {
          e.preventDefault();
          submitAdminResetPassword(e.target);
        }
      });
    }

    var adminForgot = $("#adminForgotBtn");
    if (adminForgot) {
      adminForgot.addEventListener("click", function () {
        var em = $("#loginForm") ? $("#loginForm").querySelector('input[name="email"]') : null;
        var email = em ? String(em.value || "").trim() : "";
        if (!email || !/^\S+@\S+\.\S+$/.test(email)) {
          toast("আগে ইমেইল বক্সে অ্যাডমিন ইমেইল লিখুন।", "error");
          if (em) { try { em.focus(); } catch (e) {} }
          return;
        }
        Cloud.requestPasswordReset(email, "https://greenfriendnursery.in/").then(function () {
          toast("রিসেট লিংক পাঠানো হয়েছে ✅ ইমেইল দেখুন; লিংক খুলে নতুন পাসওয়ার্ড বসিয়ে অ্যাডমিন প্যানেলে লগইন করুন।", "success");
        }).catch(function (err) {
          toast(Cloud.errorMessage(err), "error");
        });
      });
    }
  }

  function init() {
    Cloud.configure(window.ES_SUPABASE || {});
    $("#configNotice").classList.toggle("hidden", Cloud.configured());
    bind();
    if (Cloud.configured() && Cloud.hasSession()) {
      Cloud.getMe().then(function (data) {
        gotMe(data.profile);
      }).catch(function (err) {
        if (isAuthError(err)) { try { Cloud.signOut(); } catch (e) {} }
        showGate();
      });
    } else {
      showGate();
    }
  }

  init();
})();
