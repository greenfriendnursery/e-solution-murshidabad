/* E solution.in — app logic (Supabase auth + premium subscription gate) */
(function () {
  "use strict";

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  var TYPE_LABEL = { block: "ব্লক", municipality: "পৌরসভা", department: "দপ্তর", auto: "নতুন" };
  var TYPE_BN = { block: "ব্লক", municipality: "পৌরসভা", department: "দপ্তর" };
  var STORE_SAVED = "es_saved_v1";
  var STORE_DEMO_HIDE = "es_demo_hidden_v1";
  var PAGE_SIZE = 60;

  var state = {
    user: null,
    bootstrap: null,
    settings: {},
    allPlans: [],
    paymentRequests: [],
    documents: [],
    docsLoaded: false,
    docsLoading: false,
    view: "tenders",
    tenders: [],
    tendersLoaded: false,
    tendersLoading: false,
    shown: PAGE_SIZE,
    q: "", type: "all", loc: "all", district: "all", sort: "closing", savedOnly: false
  };

  var saved = readJSON(STORE_SAVED, []);
  if (!Array.isArray(saved)) saved = [];

  /* ---------- small helpers ---------- */
  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function readJSON(key, fallback) {
    try { var raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; }
    catch (e) { return fallback; }
  }
  function writeJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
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
      var opts = isDateOnly
        ? { day: "2-digit", month: "short", year: "numeric" }
        : { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" };
      return d.toLocaleString("en-IN", opts);
    } catch (e) { return d.toISOString().slice(0, 16).replace("T", " "); }
  }
  function daysLeft(iso) {
    if (!iso) return null;
    var d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    return Math.ceil((d.getTime() - Date.now()) / 86400000);
  }
  function dueBadge(iso) {
    var n = daysLeft(iso);
    if (n == null) return "";
    if (n < 0) return '<span class="due-badge">শেষ হয়েছে</span>';
    if (n === 0) return '<span class="due-badge hot">আজ শেষ</span>';
    if (n <= 3) return '<span class="due-badge hot">' + n + " দিন বাকি</span>";
    if (n <= 7) return '<span class="due-badge soon">' + n + " দিন বাকি</span>";
    return '<span class="due-badge">' + n + " দিন বাকি</span>";
  }
  function findAuth(type, code) {
    if (!code) return null;
    var key = type === "block" ? "blocks" : type === "municipality" ? "municipalities" : "departments";
    var list = (window.AUTHORITIES && window.AUTHORITIES[key]) || [];
    for (var i = 0; i < list.length; i++) if (list[i][0] === code) return list[i][1];
    return null;
  }
  function authName(type, code) { return findAuth(type, code) || code || ""; }
  function districtBn(id) {
    var list = window.DISTRICTS || [];
    for (var i = 0; i < list.length; i++) if (list[i][0] === id) return list[i][1];
    return "";
  }
  function districtOf(t) {
    if (t.district) return t.district;
    return "";
  }
  function normalizeTender(t) {
    if (!t) return t;
    if (!TYPE_BN[t.type]) t.type = "department";
    if (!t.district) t.district = "";
    return t;
  }
  function orgShort(t) {
    var s = String(t.org || "").split("||")[0].trim();
    if (s.length > 60) s = s.slice(0, 57) + "...";
    return s;
  }
  function locLabel(t) {
    var id = districtOf(t);
    var place = districtBn(id);
    var code = t.location || "";
    var known = findAuth(t.type, code);
    var loc = known || (code && !t.auto && code !== id ? code : "");
    if (place && loc && loc !== place) loc = place + " · " + loc;
    if (loc) return loc;
    if (place) return place;
    return orgShort(t) || "রাজ্যব্যাপী";
  }
  function planById(id) {
    if (id == null) return null;
    var list = state.allPlans.length ? state.allPlans : ((state.bootstrap && state.bootstrap.plans) || []);
    for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) return list[i];
    return null;
  }
  function activePlans() { return (state.bootstrap && state.bootstrap.plans) || []; }
  function durationLabel(days) {
    days = Number(days) || 0;
    if (days > 0 && days % 365 === 0) return (days / 365) + " বছর";
    if (days > 0 && days % 30 === 0) return (days / 30) + " মাস";
    return days + " দিন";
  }
  function statusBn(s) {
    return ({ pending: "পেন্ডিং", active: "সক্রিয়", expired: "মেয়াদ শেষ", suspended: "স্থগিত" })[s] || s || "—";
  }
  function payStatusBn(s) {
    return ({ pending: "অপেক্ষমাণ", approved: "অনুমোদিত", rejected: "বাতিল" })[s] || s || "—";
  }
  function setting(key, fallback) {
    var s = state.settings || {};
    return s[key] != null && String(s[key]).trim() !== "" ? String(s[key]) : fallback;
  }
  function isActive() {
    var u = state.user;
    if (!u) return false;
    if (u.role === "admin") return true;
    if (u.subscription_status !== "active") return false;
    if (!u.subscription_end) return false;
    var end = Date.parse(u.subscription_end);
    return !isNaN(end) && end > Date.now();
  }

  var toastTimer = null;
  function toast(msg, type) {
    var el = $("#toast");
    if (!el) return;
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
  function rawError(err) { return String((err && err.message) || err || ""); }
  function isAuthError(err) {
    var m = rawError(err);
    return m === "AUTH_REQUIRED" || m === "NO_REFRESH" || m === "PROFILE_MISSING" ||
      /JWT expired|Invalid Refresh Token|refresh_token|User from sub claim|not authenticated/i.test(m);
  }
  function handleAuthLoss(err) {
    if (!isAuthError(err)) return false;
    state.user = null;
    state.paymentRequests = [];
    state.view = "tenders";
    state.tendersLoaded = false;
    state.tenders = [];
    try { Cloud.signOut(); } catch (e) {}
    route();
    toast("সেশন শেষ — আবার লগইন করুন।", "error");
    return true;
  }

  /* ---------- tenders from Supabase (snake_case -> camelCase) ---------- */
  function mapTender(row) {
    return normalizeTender({
      id: row.id,
      title: row.title || "",
      refNo: row.ref_no || "",
      org: row.org || "",
      type: row.type || "department",
      location: row.location || "",
      district: row.district || "",
      category: row.category || "",
      value: row.value,
      publishDate: row.publish_date || "",
      closingDate: row.closing_date || "",
      openingDate: row.opening_date || "",
      sourceUrl: row.source_url || "https://wbtenders.gov.in/",
      pdfUrl: row.pdf_url || "",
      summary: row.summary || "",
      auto: !!row.auto,
      demo: !!row.demo,
      addedAt: row.added_at || "",
      extended: !!row.extended
    });
  }
  function demoFallback() {
    return (window.DEMO_TENDERS || []).slice().map(function (t) {
      t.demo = true;
      return normalizeTender(t);
    });
  }

  /* ---------- render: auth gate ---------- */
  function setAuthTab(tab) {
    $$(".auth-tab-btn").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-auth-tab") === tab);
    });
    $("#loginForm").classList.toggle("hidden", tab !== "login");
    $("#registerForm").classList.toggle("hidden", tab !== "register");
  }
  function planCardHTML(p) {
    var featured = /জনপ্রিয়|popular|best/i.test(String(p.badge || ""));
    var feats = Array.isArray(p.features_json) ? p.features_json : [];
    return '<article class="plan-card' + (featured ? " featured" : "") + '">' +
      '<div class="plan-card-body">' +
        '<div class="plan-top">' +
          (p.badge ? '<span class="plan-badge">' + esc(p.badge) + "</span>" : "") +
          '<span class="plan-for">' + esc(durationLabel(p.duration_days)) + "</span>" +
        "</div>" +
        '<h4 class="plan-name">' + esc(p.name_bn || p.name || "প্ল্যান") + "</h4>" +
        '<div class="plan-price">' + money(p.price_inr) + " <span>/ " + esc(durationLabel(p.duration_days)) + "</span></div>" +
        (p.description ? '<p class="plan-desc">' + esc(p.description) + "</p>" : "") +
        (feats.length ? '<ul class="plan-features">' + feats.map(function (f) {
          return "<li><span>✓</span>" + esc(f) + "</li>";
        }).join("") + "</ul>" : "") +
      "</div>" +
      '<button type="button" class="btn primary btn-full choose-plan-btn" data-plan-id="' + esc(p.id) + '">এই প্ল্যান নিন →</button>' +
    "</article>";
  }
  function renderGateNotice() {
    var box = $("#configNotice");
    if (!box) {
      box = document.createElement("div");
      box.id = "configNotice";
      box.className = "notice";
      var gate = $("#authGate");
      gate.insertBefore(box, gate.firstChild);
    }
    if (!Cloud.configured()) {
      box.innerHTML = "⚙️ <b>সেটআপ বাকি:</b> <code>supabase-config.js</code>-এ Supabase URL ও anon key বসান, তারপর <code>supabase/schema.sql</code> চালান।";
      box.classList.remove("hidden");
    } else {
      box.classList.add("hidden");
    }
  }
  function renderPublicPlans() {
    renderGateNotice();
    var grid = $("#publicPlansGrid");
    var sel = $("#registerPlanSelect");
    var plans = activePlans();
    if (grid) {
      grid.innerHTML = plans.length
        ? plans.map(planCardHTML).join("")
        : '<div class="empty" style="grid-column:1/-1">প্ল্যান লোড হয়নি। ইন্টারনেট বা Supabase সেটআপ দেখুন।</div>';
    }
    if (sel) {
      sel.innerHTML = plans.length
        ? plans.map(function (p) {
            return '<option value="' + esc(p.id) + '">' + esc(p.name_bn || p.name) + " — " + money(p.price_inr) + " (" + esc(durationLabel(p.duration_days)) + ")</option>";
          }).join("")
        : '<option value="">প্ল্যান নেই</option>';
    }
  }

  /* ---------- render: topbar / routing ---------- */
  function updateTopbar() {
    var u = state.user;
    var chip = $("#userChip"), logout = $("#logoutBtn"), adminLink = $("#adminLink");
    if (!u) {
      chip.classList.add("hidden");
      logout.classList.add("hidden");
      adminLink.classList.add("hidden");
      return;
    }
    adminLink.classList.toggle("hidden", u.role !== "admin");
    chip.classList.remove("hidden");
    logout.classList.remove("hidden");
    if (u.role === "admin") {
      chip.textContent = "👤 " + (u.name || "Admin") + " · অ্যাডমিন";
    } else if (isActive()) {
      var plan = planById(u.plan_id);
      chip.textContent = "👤 " + (u.name || "") + " · " + (plan ? plan.name_bn : "সক্রিয়");
    } else {
      chip.textContent = "👤 " + (u.name || "") + " · " + statusBn(u.subscription_status);
    }
  }
  function showGate() {
    updateTopbar();
    $("#authGate").classList.remove("hidden");
    $("#paywallView").classList.add("hidden");
    $("#appShell").classList.add("hidden");
    var dv = $("#docsView"); if (dv) dv.classList.add("hidden");
    renderPublicPlans();
  }
  function showPaywall(manageMode) {
    var u = state.user;
    var html = buildPaywallHTML(manageMode);
    $("#paywallView").innerHTML = html;
    $("#authGate").classList.add("hidden");
    $("#appShell").classList.add("hidden");
    var dv2 = $("#docsView"); if (dv2) dv2.classList.add("hidden");
    $("#paywallView").classList.remove("hidden");
    window.scrollTo(0, 0);
    bindPaywallCopy();
  }
  function route() {
    updateTopbar();
    var u = state.user;
    if (!u) { showGate(); return; }
    if (state.view === "documents") { showDocsView(); return; }
    if (!isActive()) {
      showPaywall(false);
      return;
    }
    if (state.view === "subscription") {
      showPaywall(true);
      return;
    }
    $("#docsView") && $("#docsView").classList.add("hidden");
    $("#authGate").classList.add("hidden");
    $("#paywallView").classList.add("hidden");
    $("#appShell").classList.remove("hidden");
    if (!state.tendersLoaded) loadTenders(false);
  }

  /* ---------- render: paywall / subscription page ---------- */
  function historyHTML(rows) {
    if (!rows || !rows.length) {
      return '<p class="muted-text">এখনো কোনো পেমেন্ট জমা দেওয়া হয়নি।</p>';
    }
    return '<table><thead><tr>' +
      "<th>তারিখ</th><th>প্ল্যান</th><th>মূল্য</th><th>UTR / রেফ</th><th>স্ট্যাটাস</th><th>অ্যাডমিন নোট</th>" +
      "</tr></thead><tbody>" +
      rows.map(function (r) {
        var plan = planById(r.plan_id);
        return "<tr>" +
          "<td>" + esc(fmtDate(r.created_at)) + "</td>" +
          "<td>" + esc(plan ? (plan.name_bn || plan.name) : "প্ল্যান #" + r.plan_id) + "</td>" +
          "<td>" + money(r.amount_inr) + "</td>" +
          "<td><code>" + esc(r.utr_number) + "</code>" + (r.payment_method ? '<br><span class="muted-text">' + esc(r.payment_method) + "</span>" : "") + "</td>" +
          '<td><span class="status-badge status-' + esc(r.status) + '">' + esc(payStatusBn(r.status)) + "</span></td>" +
          "<td>" + esc(r.admin_note || "—") + "</td>" +
          "</tr>";
      }).join("") +
      "</tbody></table>";
  }

  function buildPaywallHTML(manage) {
    var u = state.user;
    var plans = activePlans();
    var upi = setting("admin_upi_id", "yourupi@okaxis");
    var upiName = setting("admin_upi_name", "E solution.in");
    var instructions = setting("payment_instructions", "নিচের UPI ID-তে পেমেন্ট করে UTR / Transaction ID এবং স্ক্রিনশট সাবমিট করুন। অ্যাডমিন যাচাই করে দ্রুত আপনার অ্যাকাউন্ট সক্রিয় করে দেবেন।");
    var hasPending = (state.paymentRequests || []).some(function (r) { return r.status === "pending"; });
    var plan = planById(u.plan_id);
    var badgeClass = "status-" + u.subscription_status, badgeText = statusBn(u.subscription_status);
    var heading = "সাবস্ক্রিপশন সক্রিয় করুন", message = "";

    if (manage) {
      if (u.role === "admin") {
        badgeClass = "status-active"; badgeText = "অ্যাডমিন অ্যাক্সেস";
        heading = "আপনার অ্যাডমিন অ্যাক্সেস সক্রিয়";
        message = "আপনি অ্যাডমিন — সব টেন্ডার ও অ্যাডমিন প্যানেল ব্যবহার করতে পারবেন। চাইলে নিচ থেকে প্ল্যান রিনিউ বা পেমেন্টও করতে পারেন।";
      } else {
        badgeClass = "status-active"; badgeText = "সাবস্ক্রিপশন সক্রিয়";
        heading = "আপনার সাবস্ক্রিপশন সক্রিয় আছে";
        message = "প্ল্যান: " + (plan ? (plan.name_bn || plan.name) : "—") + " · মেয়াদ শেষ: " + fmtDate(u.subscription_end) +
          " · বাকি " + Math.max(0, daysLeft(u.subscription_end) || 0) + " দিন। মেয়াদ বাড়াতে নিচের ফর্মে নতুন পেমেন্ট জমা দিন।";
      }
    } else if (hasPending) {
      heading = "পেমেন্ট যাচাইয়ের অপেক্ষায়";
      badgeClass = "status-pending"; badgeText = "পেন্ডিং";
      message = "আপনার জমা দেওয়া পেমেন্ট অ্যাডমিনের যাচাইয়ের অপেক্ষায় আছে। অনুমোদন হলেই সব টেন্ডার আনলক হবে — উপরে “🔄 স্ট্যাটাস রিফ্রেশ” চাপুন।";
    } else if (u.subscription_status === "expired") {
      heading = "সাবস্ক্রিপশনের মেয়াদ শেষ";
      message = "আপনার সাবস্ক্রিপশনের মেয়াদ শেষ হয়েছে" + (u.subscription_end ? " (" + fmtDate(u.subscription_end) + ")" : "") +
        "। আবার সব টেন্ডার দেখতে নিচের UPI দিয়ে পেমেন্ট করে UTR ও স্ক্রিনশট জমা দিন।";
    } else if (u.subscription_status === "suspended") {
      heading = "সাবস্ক্রিপশন স্থগিত আছে";
      message = "আপনার সাবস্ক্রিপশন সাময়িকভাবে স্থগিত করা হয়েছে। বিস্তারিত জানতে সাপোর্টে যোগাযোগ করুন। চাইলে নিচের ফর্মে নতুন পেমেন্ট জমা দিতে পারেন।";
    } else {
      heading = "সাবস্ক্রিপশন সক্রিয় করুন";
      message = "অ্যাকাউন্ট তৈরি হয়েছে, কিন্তু সাবস্ক্রিপশন এখনো সক্রিয় নয়। নিচে UPI দিয়ে পেমেন্ট করে UTR ও স্ক্রিনশট জমা দিন — অ্যাডমিন যাচাই করে সক্রিয় করবেন।";
    }

    var selectedPlan = u.plan_id && plans.some(function (p) { return String(p.id) === String(u.plan_id); })
      ? String(u.plan_id)
      : (plans.length ? String(plans[0].id) : "");
    var planOptions = plans.map(function (p) {
      return '<option value="' + esc(p.id) + '"' + (String(p.id) === selectedPlan ? " selected" : "") + ">" +
        esc(p.name_bn || p.name) + " — " + money(p.price_inr) + " (" + esc(durationLabel(p.duration_days)) + ")</option>";
    }).join("");
    var miniPlans = plans.map(function (p) {
      return '<div class="mini-plan-row"><span>' + esc(p.name_bn || p.name) + " · " + esc(durationLabel(p.duration_days)) +
        "</span><b>" + money(p.price_inr) + "</b></div>";
    }).join("");

    return '' +
      '<div class="paywall-card">' +
        '<div class="paywall-header">' +
          "<div>" +
            '<span class="status-badge ' + esc(badgeClass) + '" id="subStatusBadge">' + esc(badgeText) + "</span>" +
            "<h2>" + esc(heading) + "</h2>" +
            '<p id="paywallMessage">' + esc(message) + "</p>" +
          "</div>" +
          '<div class="paywall-top-actions">' +
            (manage ? '<button type="button" class="btn" id="backToAppBtn">← অ্যাপে ফিরে যান</button>' : "") +
            '<button type="button" class="btn" id="openDocsBtn">📁 আমার ডকুমেন্ট</button>' +
            '<button type="button" class="btn" id="refreshAuthBtn">🔄 স্ট্যাটাস রিফ্রেশ</button>' +
          "</div>" +
        "</div>" +
        '<div class="paywall-grid">' +
          '<div class="upi-box">' +
            "<h3>১. পেমেন্ট করুন (UPI / Bank)</h3>" +
            '<div class="upi-detail"><span>UPI ID:</span><strong id="payUpiId">' + esc(upi) + '</strong>' +
              '<button type="button" class="btn sm" id="copyUpiBtn" data-copy-upi="1">কপি</button></div>' +
            '<div class="upi-detail"><span>পেমেন্ট নাম:</span><strong id="payUpiName">' + esc(upiName) + "</strong></div>" +
            '<p class="muted-text" id="payInstructions">' + esc(instructions) + "</p>" +
            '<div id="paywallPlansPreview" class="mini-plans">' + (miniPlans || '<p class="muted-text">প্ল্যান লোড হয়নি।</p>') + "</div>" +
          "</div>" +
          '<form id="paymentRequestForm" class="stack-form card-inset">' +
            "<h3>২. পেমেন্টের তথ্য জমা দিন</h3>" +
            '<label>পছন্দের প্ল্যান *<select name="plan_id" id="paymentPlanSelect" required>' + planOptions + "</select></label>" +
            '<label>পেমেন্টের মাধ্যম<select name="payment_method">' +
              '<option value="UPI (PhonePe / GPay / Paytm)">UPI (PhonePe / GPay / Paytm)</option>' +
              '<option value="Bank Transfer (IMPS / NEFT)">Bank Transfer (IMPS / NEFT)</option>' +
              '<option value="Cash / Direct">সরাসরি / অন্যান্য</option>' +
            "</select></label>" +
            '<label>UTR / Transaction ID *<input type="text" name="utr_number" required placeholder="যেমন: 412985003211" autocomplete="off"></label>' +
            '<label class="upload-box">পেমেন্টের স্ক্রিনশট / ডকুমেন্ট (ঐচ্ছিক)<input type="file" name="screenshot" accept="image/*,.pdf"><small class="upload-hint">📎 JPG / PNG / PDF ফাইল · <b>সর্বোচ্চ ৫ MB-এর মধ্যে</b> আপলোড করতে হবে</small></label>' +
            '<label>নোট (ঐচ্ছিক)<input type="text" name="notes" placeholder="কিছু বলার থাকলে লিখুন"></label>' +
            '<button type="submit" class="btn primary btn-full">পেমেন্ট জমা দিন</button>' +
          "</form>" +
        "</div>" +
        '<div class="section-block">' +
          "<h3>আমার পেমেন্টের ইতিহাস</h3>" +
          '<div id="myPaymentHistory" class="table-wrap">' + historyHTML(state.paymentRequests) + "</div>" +
        "</div>" +
        '<p class="note">⚠️ E solution.in সরকারি অ্যাপ নয়। টেন্ডারের চূড়ান্ত তথ্যের জন্য সর্বদা <a href="https://wbtenders.gov.in/" target="_blank" rel="noopener">wbtenders.gov.in</a> দেখুন। পেমেন্টের পর অ্যাডমিন যাচাই করতে কিছুটা সময় লাগতে পারে।</p>' +
      "</div>";
  }
  function bindPaywallCopy() {
    var btn = $("#copyUpiBtn");
    if (!btn) return;
    btn.addEventListener("click", function () {
      var text = setting("admin_upi_id", "yourupi@okaxis");
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { toast("UPI ID কপি হয়েছে ✅", "success"); }, function () { toast(text); });
      } else { toast(text); }
    });
  }

  function submitPayment(form) {
    var fd = new FormData(form);
    var planId = fd.get("plan_id");
    var utr = String(fd.get("utr_number") || "").trim();
    var method = String(fd.get("payment_method") || "");
    var notes = String(fd.get("notes") || "");
    var fileInput = form.querySelector('input[name="screenshot"]');
    var file = fileInput && fileInput.files && fileInput.files[0] ? fileInput.files[0] : null;
    if (!planId) { toast("আগে একটি প্ল্যান বাছুন।", "error"); return; }
    if (!utr) { toast("UTR / Transaction ID দিন।", "error"); return; }
    if (file) {
      if (file.size > 5 * 1024 * 1024) { toast("ফাইল ৫ MB-এর মধ্যে হতে হবে — ছোট ফাইল বেছে নিন।", "error"); return; }
      var ok = /^image\//i.test(file.type) || file.type === "application/pdf" || /\.(jpe?g|png|webp|pdf)$/i.test(file.name || "");
      if (!ok) { toast("শুধু ছবি (JPG/PNG/WebP) বা PDF আপলোড করা যাবে।", "error"); return; }
    }
    if (!Cloud.configured()) { toast("Supabase সেটআপ বাকি — আগে supabase-config.js বসান।", "error"); return; }
    var btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "জমা হচ্ছে…");
    Cloud.uploadPaymentScreenshot(file).then(function (path) {
      return Cloud.submitPaymentRequest({
        plan_id: planId, utr_number: utr, payment_method: method, notes: notes, screenshot_path: path
      });
    }).then(function (res) {
      toast((res && res.message) || "পেমেন্ট তথ্য জমা হয়েছে ✅", "success");
      form.reset();
      return refreshMe().then(function () {
        if (isActive()) { state.view = "tenders"; route(); }
        else { route(); }
      });
    }).catch(function (err) {
      if (handleAuthLoss(err)) return;
      toast(Cloud.errorMessage(err), "error");
      setBusy(btn, false);
    });
  }

  /* ---------- account modal (active members) ---------- */
  function accountHTML() {
    var u = state.user;
    var plan = planById(u.plan_id);
    var admin = u.role === "admin";
    var days = daysLeft(u.subscription_end);
    var pct = 0;
    if (!admin && u.subscription_start && u.subscription_end) {
      var s = Date.parse(u.subscription_start), e = Date.parse(u.subscription_end), n = Date.now();
      if (!isNaN(s) && !isNaN(e) && e > s) pct = Math.max(0, Math.min(100, Math.round(((n - s) / (e - s)) * 100)));
    }
    return '' +
      '<div class="sheet-head">' +
        '<div><h2 id="mTitle">আমার অ্যাকাউন্ট</h2><p class="muted-text" style="margin:2px 0 0">' + esc(u.name || "") + " · " + esc(u.email || "") + "</p></div>" +
        '<button class="close" type="button" data-close aria-label="বন্ধ">✕</button>' +
      "</div>" +
      '<div class="account-status">' +
        '<div><span class="status-badge ' + (admin ? "status-active" : "status-active") + '">' + (admin ? "অ্যাডমিন অ্যাক্সেস" : "সাবস্ক্রিপশন সক্রিয়") + "</span>" +
          '<div class="account-plan">' + esc(admin ? "সব টেন্ডার ও অ্যাডমিন প্যানেল" : (plan ? (plan.name_bn || plan.name) : "প্ল্যান")) + "</div></div>" +
        (admin
          ? '<div class="account-expiry"><small>মেয়াদ</small><b>আনলিমিটেড</b></div>'
          : '<div class="account-expiry"><small>মেয়াদ শেষ</small><b>' + esc(fmtDate(u.subscription_end)) + "</b></div>") +
      "</div>" +
      (admin ? "" :
        '<div class="sub-progress"><div style="width:' + pct + '%"></div></div>' +
        '<p class="muted-text" style="margin:6px 0 0">বাকি ' + Math.max(0, days == null ? 0 : days) + " দিন · শুরু " + esc(fmtDate(u.subscription_start)) + "</p>") +
      '<div class="detail-grid">' +
        '<div class="box"><small>নাম</small><b>' + esc(u.name || "—") + "</b></div>" +
        '<div class="box"><small>মোবাইল</small><b>' + esc(u.phone || "—") + "</b></div>" +
        '<div class="box"><small>ফার্ম / কোম্পানি</small><b>' + esc(u.company_name || "—") + "</b></div>" +
        '<div class="box"><small>ইমেইল</small><b>' + esc(u.email || "—") + "</b></div>" +
      "</div>" +
      '<div class="detail-actions">' +
        (admin ? '<a class="btn primary" href="admin.html">⚙️ অ্যাডমিন প্যানেল</a>' : "") +
        '<button type="button" class="btn primary" data-account-docs="1">📁 বিডার ফাইল / ওয়ার্ক অর্ডার আপলোড</button>' +
        '<button type="button" class="btn" data-account-upload="1">📎 পেমেন্ট স্ক্রিনশট আপলোড</button>' +
        '<button type="button" class="btn" data-account-renew="1">💳 প্ল্যান রিনিউ / পেমেন্ট</button>' +
        '<button type="button" class="btn" data-account-refresh="1">🔄 স্ট্যাটাস রিফ্রেশ</button>' +
      "</div>" +
      (state.paymentRequests && state.paymentRequests.length
        ? '<div class="section-block"><h3 style="font-size:14px;margin:0 0 8px">সাম্প্রতিক পেমেন্ট</h3><div class="table-wrap">' + historyHTML(state.paymentRequests.slice(0, 5)) + "</div></div>"
        : "") +
      '<p class="note">মেয়াদ শেষ হওয়ার আগে রিনিউ করলে নতুন দিনগুলো আগের মেয়াদের শেষ থেকে যোগ হবে।</p>';
  }
  function openAccount() {
    if (!state.user || !isActive()) return;
    $("#sheet").innerHTML = accountHTML();
    $("#mTitle").setAttribute("aria-label", "আমার অ্যাকাউন্ট");
    openModal();
  }

  /* ---------- customer document vault (bidder file / work order) ---------- */
  function docTypeLabel(t) {
    return ({ bidder_file: "বিডার ফাইল", work_order: "ওয়ার্ক অর্ডার", other: "অন্যান্য ডকুমেন্ট" })[t] || "ডকুমেন্ট";
  }
  function fmtFileSize(n) {
    n = Number(n) || 0;
    if (n <= 0) return "";
    if (n >= 1048576) return (n / 1048576).toFixed(1).replace(/\.0$/, "") + " MB";
    return Math.max(1, Math.round(n / 1024)) + " KB";
  }
  function myDocsListHTML() {
    if (state.docsLoading && !state.documents.length) return '<p class="muted-text">ডকুমেন্ট লোড হচ্ছে…</p>';
    if (!state.documents.length) return '<div class="empty">এখনো কোনো ডকুমেন্ট আপলোড করা হয়নি।<br>উপরের ফর্ম থেকে বিডার ফাইল বা ওয়ার্ক অর্ডার আপলোড করুন।</div>';
    return state.documents.map(function (d) {
      var isPdf = /\.pdf$/i.test(String(d.file_path || d.file_name || ""));
      return '<article class="doc-item">' +
        '<div class="doc-ico">' + (isPdf ? "📄" : "🖼️") + "</div>" +
        '<div class="doc-main">' +
          "<b>" + esc(d.title || d.file_name || "ডকুমেন্ট") + "</b>" +
          '<div class="doc-tags">' +
            '<span class="doc-tag">' + esc(docTypeLabel(d.doc_type)) + "</span>" +
            "<span>" + esc(fmtDate(d.created_at)) + "</span>" +
            (d.file_name ? "<span>· " + esc(d.file_name) + "</span>" : "") +
            (d.file_size ? "<span>· " + esc(fmtFileSize(d.file_size)) + "</span>" : "") +
          "</div>" +
          (d.notes ? '<p class="doc-note">নোট: ' + esc(d.notes) + "</p>" : "") +
        "</div>" +
        '<div class="doc-actions">' +
          '<button type="button" class="btn sm" data-doc-view="' + esc(d.id) + '">👁️ দেখুন</button>' +
          '<button type="button" class="btn sm danger" data-doc-del="' + esc(d.id) + '">🗑️ মুছুন</button>' +
        "</div>" +
      "</article>";
    }).join("");
  }
  function renderMyDocs() {
    var list = $("#myDocsList");
    if (list) list.innerHTML = myDocsListHTML();
    var cnt = $("#docsCount");
    if (cnt) cnt.textContent = state.documents.length ? "(" + state.documents.length + "টি)" : "";
  }
  function loadMyDocuments(force) {
    if (!state.user) return Promise.resolve();
    if (state.docsLoading) return Promise.resolve();
    if (state.docsLoaded && !force) { renderMyDocs(); return Promise.resolve(); }
    state.docsLoading = true;
    renderMyDocs();
    return Cloud.listMyDocuments().then(function (rows) {
      state.docsLoading = false;
      state.docsLoaded = true;
      state.documents = rows || [];
      renderMyDocs();
      return state.documents;
    }).catch(function (err) {
      state.docsLoading = false;
      if (handleAuthLoss(err)) return;
      toast(Cloud.errorMessage(err), "error");
      renderMyDocs();
    });
  }
  function buildDocsHTML() {
    return '' +
      '<div class="paywall-card docs-card">' +
        '<div class="paywall-header">' +
          "<div>" +
            '<span class="pill-badge doc-pill">📁 কাস্টমার ডকুমেন্ট</span>' +
            "<h2>বিডার ফাইল ও ওয়ার্ক অর্ডার আপলোড</h2>" +
            '<p>আপনার দরপত্রের বিডার ফাইল ও ওয়ার্ক অর্ডার এখানে আপলোড করে রাখুন। ফাইলগুলো প্রাইভেট — শুধু আপনি ও অ্যাডমিন দেখতে পারবেন।</p>' +
          "</div>" +
          '<div class="paywall-top-actions">' +
            '<button type="button" class="btn" data-docs-back="1">← ফিরে যান</button>' +
            '<button type="button" class="btn" data-docs-refresh="1">🔄 রিফ্রেশ</button>' +
          "</div>" +
        "</div>" +
        '<div class="paywall-grid docs-grid">' +
          '<form id="docUploadForm" class="stack-form card-inset">' +
            "<h3>নতুন ডকুমেন্ট আপলোড করুন</h3>" +
            '<label>ডকুমেন্টের ধরন *<select name="doc_type" required>' +
              '<option value="bidder_file">বিডার ফাইল (দরপত্র / বিডের কাগজপত্র)</option>' +
              '<option value="work_order">ওয়ার্ক অর্ডার</option>' +
              '<option value="other">অন্যান্য ডকুমেন্ট</option>' +
            "</select></label>" +
            '<label>নাম / শিরোনাম (ঐচ্ছিক)<input type="text" name="title" maxlength="120" placeholder="যেমন: মালদা ব্লক — বিডার ফাইল ২০২৬"></label>' +
            '<label class="upload-box">ফাইল বাছুন *<input type="file" name="document" required accept="image/*,.pdf"><small class="upload-hint">📎 JPG / PNG / WebP / PDF ফাইল · <b>বিডার ফাইল সর্বোচ্চ ১০০ MB</b> · ওয়ার্ক অর্ডার / অন্যান্য সর্বোচ্চ ৫ MB</small></label>' +
            '<label>নোট (ঐচ্ছিক)<input type="text" name="notes" maxlength="200" placeholder="যেমন: ওয়ার্ক অর্ডার নম্বর / বিড নম্বর"></label>' +
            '<button type="submit" class="btn primary btn-full">📤 ডকুমেন্ট আপলোড করুন</button>' +
          "</form>" +
          '<div class="card-inset docs-mine">' +
            '<h3>আমার জমা করা ডকুমেন্ট <span id="docsCount" class="docs-count"></span></h3>' +
            '<div id="myDocsList" class="doc-list">' + myDocsListHTML() + "</div>" +
          "</div>" +
        "</div>" +
        '<p class="note">⚠️ E solution.in সরকারি অ্যাপ নয়। শুধু আপনার নিজের বিডার ফাইল / ওয়ার্ক অর্ডার আপলোড করুন। সর্বোচ্চ ১০০ MB (বিডার ফাইল) / ৫ MB (ওয়ার্ক অর্ডার ও অন্যান্য) — JPG / PNG / WebP / PDF।</p>' +
      "</div>";
  }
  function showDocsView() {
    updateTopbar();
    $("#authGate").classList.add("hidden");
    $("#paywallView").classList.add("hidden");
    $("#appShell").classList.add("hidden");
    var el = $("#docsView");
    if (!el) return;
    el.innerHTML = buildDocsHTML();
    el.classList.remove("hidden");
    window.scrollTo(0, 0);
    renderMyDocs();
    loadMyDocuments(false);
  }
  function openDocs() {
    if (!state.user) return;
    closeModal();
    state.view = "documents";
    route();
  }
  function submitDocument(form) {
    var fd = new FormData(form);
    var type = String(fd.get("doc_type") || "bidder_file");
    var title = String(fd.get("title") || "").trim();
    var notes = String(fd.get("notes") || "").trim();
    var input = form.querySelector('input[name="document"]');
    var file = input && input.files && input.files[0] ? input.files[0] : null;
    if (!file) { toast("আগে ফাইল বাছুন।", "error"); return; }
    var isBidder = type === "bidder_file";
    var maxBytes = (isBidder ? 100 : 5) * 1024 * 1024;
    if (file.size > maxBytes) {
      toast(isBidder ? "বিডার ফাইল সর্বোচ্চ ১০০ MB-এর মধ্যে হতে হবে।" : "ফাইল ৫ MB-এর মধ্যে হতে হবে — ছোট ফাইল বেছে নিন।", "error");
      return;
    }
    var ok = /^image\//i.test(file.type) || file.type === "application/pdf" || /\.(jpe?g|png|webp|pdf)$/i.test(file.name || "");
    if (!ok) { toast("শুধু ছবি (JPG/PNG/WebP) বা PDF আপলোড করা যাবে।", "error"); return; }
    if (!Cloud.configured()) { toast("Supabase সেটআপ বাকি — আগে supabase-config.js বসান।", "error"); return; }
    var btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, file.size > 40 * 1024 * 1024 ? "আপলোড হচ্ছে… 0%" : "আপলোড হচ্ছে…");
    Cloud.uploadCustomerDocument(file, function (frac) {
      if (btn) btn.textContent = "আপলোড হচ্ছে… " + Math.max(1, Math.min(100, Math.round(frac * 100))) + "%";
    }).then(function (path) {
      return Cloud.addCustomerDocument({
        doc_type: type,
        title: title || file.name,
        file_name: file.name,
        file_size: file.size,
        file_path: path,
        notes: notes
      });
    }).then(function () {
      toast("ডকুমেন্ট আপলোড হয়েছে ✅", "success");
      form.reset();
      return loadMyDocuments(true);
    }).then(function () {
      setBusy(btn, false);
    }).catch(function (err) {
      if (handleAuthLoss(err)) return;
      toast(Cloud.errorMessage(err), "error");
      setBusy(btn, false);
    });
  }
  function openDocPreview(id) {
    var doc = null;
    for (var i = 0; i < state.documents.length; i++) if (String(state.documents[i].id) === String(id)) { doc = state.documents[i]; break; }
    if (!doc) return;
    $("#sheet").innerHTML = '<div class="sheet-head"><div><h2 id="mTitle">' + esc(doc.title || doc.file_name || "ডকুমেন্ট") + '</h2><p class="muted-text" style="margin:2px 0 0">' + esc(docTypeLabel(doc.doc_type)) + " · " + esc(fmtDate(doc.created_at)) + "</p></div>" +
      '<button class="close" type="button" data-close aria-label="বন্ধ">✕</button></div>' +
      '<div id="docPreviewBody"><p class="muted-text">লোড হচ্ছে…</p></div>';
    openModal();
    Cloud.getCustomerDocumentUrl(doc.file_path).then(function (url) {
      var body = $("#docPreviewBody");
      if (!body) return;
      if (!url) throw new Error("লিংক পাওয়া যায়নি");
      var isPdf = /\.pdf$/i.test(String(doc.file_path || doc.file_name || ""));
      body.innerHTML = '<p class="muted-text" style="margin:0 0 10px"><a href="' + esc(url) + '" target="_blank" rel="noopener">নতুন ট্যাবে খুলুন ↗</a></p>' +
        (isPdf ? '<iframe class="shot-frame" src="' + esc(url) + '" title="ডকুমেন্ট"></iframe>' : '<img class="shot-img" src="' + esc(url) + '" alt="ডকুমেন্ট">');
    }).catch(function (err) {
      var body = $("#docPreviewBody");
      if (body) body.innerHTML = '<p class="muted-text">ডকুমেন্ট লোড হয়নি: ' + esc(Cloud.errorMessage(err)) + "</p>";
    });
  }
  function deleteDoc(id) {
    var doc = null;
    for (var i = 0; i < state.documents.length; i++) if (String(state.documents[i].id) === String(id)) { doc = state.documents[i]; break; }
    if (!doc) return;
    if (!window.confirm("এই ডকুমেন্টটা মুছে ফেলবেন?")) return;
    Cloud.deleteCustomerDocument(doc.id, doc.file_path).then(function () {
      toast("ডকুমেন্ট মুছে ফেলা হয়েছে");
      return loadMyDocuments(true);
    }).catch(function (err) {
      if (handleAuthLoss(err)) return;
      toast(Cloud.errorMessage(err), "error");
    });
  }

  /* ---------- render: stats / filters / list ---------- */
  function renderStats() {
    var active = 0, soon = 0;
    var seenDistricts = {};
    state.tenders.forEach(function (t) {
      var d = daysLeft(t.closingDate);
      if (d == null || d < 0) return;
      active++;
      if (d <= 7) soon++;
      var id = districtOf(t);
      if (id) seenDistricts[id] = 1;
    });
    var areas = Object.keys(seenDistricts).length;
    $("#statActive").textContent = active;
    $("#statSoon").textContent = soon;
    $("#statAreas").textContent = areas || (window.DISTRICTS || []).length || 22;
  }

  function renderDistricts() {
    var sel = $("#districtFilter");
    if (!sel) return;
    var html = '<option value="all">সব জেলা</option>';
    html += '<option value="statewide">রাজ্যব্যাপী / অন্যান্য</option>';
    (window.DISTRICTS || []).forEach(function (d) {
      html += '<option value="' + esc(d[0]) + '">' + esc(d[1]) + "</option>";
    });
    sel.innerHTML = html;
    sel.value = state.district;
  }

  function renderLocations() {
    var sel = $("#locFilter");
    if (!sel) return;
    var current = state.loc;
    var html = '<option value="all">সব ব্লক / দপ্তর</option>';
    // district-scoped blocks / offices collected from the organisation chain
    var scope = state.district;
    var distTokens = {};
    function normName(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9\u0980-\u09FF]/g, ""); }
    (window.DISTRICTS || []).forEach(function (d) {
      distTokens[String(d[0]).toLowerCase()] = true;
      distTokens[String(d[1]).toLowerCase()] = true;
      distTokens[normName(d[0])] = true;
      distTokens[normName(d[1])] = true;
    });
    ["maldah", "hugli", "puruliya", "coochbehar", "burdwan", "midnapore", "uttardinajpur",
      "dakshindinajpur", "paschim bardhaman", "purba bardhaman", "north24parganas",
      "south24parganas", "24parganas", "24pgs"].forEach(function (x) { distTokens[normName(x)] = true; });
    var counts = {};
    (state.tenders || []).forEach(function (t) {
      if (scope === "statewide") { if (districtOf(t) !== "") return; }
      else if (scope !== "all" && districtOf(t) !== scope) return;
      String(t.org || "").split("||").forEach(function (p) {
        var v = p.trim();
        if (v.length < 2) return;
        var lv = v.toLowerCase();
        if (distTokens[lv] || distTokens[normName(v)] || lv === "zilla parishad" || /^\d+$/.test(v)) return;
        counts[v] = (counts[v] || 0) + 1;
      });
    });
    var names = Object.keys(counts).sort(function (a, b) {
      return counts[b] - counts[a] || a.localeCompare(b);
    }).slice(0, 150);
    if (names.length) {
      html += '<optgroup label="ব্লক / অফিস / দপ্তর">';
      names.forEach(function (n) {
        html += '<option value="' + esc(n) + '">' + esc(n) + "</option>";
      });
      html += "</optgroup>";
    }
    sel.innerHTML = html;
    sel.value = current;
    if (sel.value !== current) { sel.value = "all"; state.loc = "all"; }
  }

  function filtered() {
    var q = state.q.trim().toLowerCase();
    var list = state.tenders.filter(function (t) {
      if (state.savedOnly && saved.indexOf(t.id) === -1) return false;
      if (state.type === "auto") {
        if (!t.auto) return false;
      } else if (state.type !== "all" && t.type !== state.type) return false;
      if (state.district === "statewide") {
        if (districtOf(t) !== "") return false;
      } else if (state.district !== "all" && districtOf(t) !== state.district) return false;
      if (state.loc !== "all") {
        var selLoc = String(state.loc).toLowerCase();
        var okLoc = String(t.location || "").toLowerCase() === selLoc;
        if (!okLoc) {
          var orgParts = String(t.org || "").split("||");
          for (var oi = 0; oi < orgParts.length; oi++) {
            if (orgParts[oi].trim().toLowerCase() === selLoc) { okLoc = true; break; }
          }
        }
        if (!okLoc) return false;
      }
      if (!q) return true;
      var hay = [t.title, t.refNo, t.org, t.category, t.location, districtBn(districtOf(t)), authName(t.type, t.location)].join(" ").toLowerCase();
      return hay.indexOf(q) !== -1;
    });
    list.sort(function (a, b) {
      if (state.sort === "publish") return new Date(b.publishDate || 0) - new Date(a.publishDate || 0);
      if (state.sort === "value") return (Number(b.value) || 0) - (Number(a.value) || 0);
      return new Date(a.closingDate || 0) - new Date(b.closingDate || 0);
    });
    return list;
  }

  function cardHTML(t) {
    var isSaved = saved.indexOf(t.id) !== -1;
    var loc = locLabel(t);
    return '' +
      '<article class="card" data-type="' + esc(t.type) + '"' + (t.auto ? ' data-auto="1"' : '') + ' data-id="' + esc(t.id) + '">' +
        '<div class="card-top">' +
          '<span class="tag">' + esc(TYPE_LABEL[t.type] || t.type) + "</span>" +
          (t.auto ? '<span class="tag auto-tag">🤖 অটো</span>' : "") +
          (t.extended ? '<span class="tag ext-tag">তারিখ বাড়ানো</span>' : "") +
          (t.demo ? '<span class="tag demo-tag">ডেমো</span>' : "") +
          dueBadge(t.closingDate) +
        "</div>" +
        '<h3><button type="button" data-open="' + esc(t.id) + '">' + esc(t.title) + "</button></h3>" +
        '<p class="org">' + esc(loc) + (t.category ? " · " + esc(t.category) : "") + "</p>" +
        '<div class="meta">' +
          "<span>শেষ: <b>" + esc(fmtDate(t.closingDate)) + "</b></span>" +
          "<span>রেফ: <b>" + esc(t.refNo || "—") + "</b></span>" +
        "</div>" +
        '<div class="card-foot">' +
          ((t.value == null || t.value === "" || isNaN(Number(t.value)))
            ? '<div class="val"><small>পোর্টালে দেখুন</small></div>'
            : '<div class="val">' + money(t.value) + "<small>টেন্ডার মূল্য</small></div>") +
          '<span class="spacer"></span>' +
          '<button class="btn" type="button" data-save="' + esc(t.id) + '" aria-label="সেভ">' + (isSaved ? "🔖 সেভড" : "🔖 সেভ") + "</button>" +
          '<button class="btn primary" type="button" data-open="' + esc(t.id) + '">বিস্তারিত →</button>' +
        "</div>" +
      "</article>";
  }

  function renderList() {
    var list = filtered();
    var box = $("#list");
    $("#count").textContent = list.length + "টি";
    if (!list.length) {
      box.innerHTML = '<div class="empty">' +
        (state.savedOnly ? "এখনো কোনো টেন্ডার সেভ করা হয়নি।" : "এই ফিল্টারে কোনো টেন্ডার নেই।") +
        "<br><br>অন্য এলাকা বা ফিল্টার বেছে দেখুন।</div>";
      return;
    }
    var shown = Math.min(state.shown, list.length);
    var html = list.slice(0, shown).map(cardHTML).join("");
    if (shown < list.length) {
      html += '<div class="load-more" style="display:flex;justify-content:center;padding:14px 0"><button class="btn primary" type="button" data-load-more="1">আরও দেখুন (' +
        (list.length - shown) + "টি বাকি)</button></div>";
    }
    box.innerHTML = html;
  }
  function resetList() {
    state.shown = PAGE_SIZE;
    renderList();
  }

  function findTender(id) {
    for (var i = 0; i < state.tenders.length; i++) if (state.tenders[i].id === id) return state.tenders[i];
    return null;
  }

  /* ---------- detail / info modals ---------- */
  function openDetail(id) {
    var t = findTender(id);
    if (!t) return;
    var isSaved = saved.indexOf(t.id) !== -1;
    var loc = locLabel(t);
    var source = t.sourceUrl || "https://tenders.wb.gov.in/";
    $("#sheet").innerHTML = '' +
      '<div class="sheet-head">' +
        '<h2 id="mTitle">' + esc(t.title) + "</h2>" +
        '<button class="close" type="button" data-close aria-label="বন্ধ">✕</button>' +
      "</div>" +
      '<div class="card-top">' +
        '<span class="tag">' + esc(TYPE_LABEL[t.type] || t.type) + "</span>" +
        (t.auto ? '<span class="tag auto-tag">🤖 অটো</span>' : "") +
        (t.extended ? '<span class="tag ext-tag">তারিখ বাড়ানো</span>' : "") +
        (t.demo ? '<span class="tag demo-tag">ডেমো ডেটা</span>' : "") +
        dueBadge(t.closingDate) +
      "</div>" +
      (t.summary && !t.auto ? '<p style="margin:10px 0 0;color:#473930;font-size:13.5px">' + esc(t.summary) + "</p>" : "") +
      (t.auto ? '<p style="margin:8px 0 0;color:#7A5600;background:#FFF6DF;border:1px solid #F3D48A;border-radius:10px;padding:8px 10px;font-size:12px">🤖 স্বয়ংক্রিয়ভাবে সরকারি পোর্টাল থেকে এসেছে। দপ্তর/সংস্থা ও রেফারেন্স পোর্টাল থেকে নেওয়া; টেন্ডার মূল্য ও বিস্তারিত শর্ত পোর্টালে দেখুন।</p>' : "") +
      '<div class="detail-grid">' +
        '<div class="box"><small>এলাকা</small><b>' + esc(loc) + "</b></div>" +
        '<div class="box"><small>দপ্তর / সংস্থা</small><b>' + esc(t.org || "—") + "</b></div>" +
        '<div class="box"><small>রেফারেন্স নং</small><b>' + esc(t.refNo || "—") + "</b></div>" +
        '<div class="box"><small>প্রকাশ</small><b>' + esc(fmtDate(t.publishDate)) + "</b></div>" +
        '<div class="box"><small>জমা দেওয়ার শেষ</small><b>' + esc(fmtDate(t.closingDate)) + "</b></div>" +
        '<div class="box"><small>খোলার তারিখ</small><b>' + esc(fmtDate(t.openingDate)) + "</b></div>" +
        ((t.value == null || t.value === "" || isNaN(Number(t.value)))
          ? '<div class="box"><small>টেন্ডার মূল্য</small><b>পোর্টালে দেখুন</b></div>'
          : '<div class="box"><small>টেন্ডার মূল্য</small><b>' + money(t.value) + "</b></div>") +
      "</div>" +
      '<div class="detail-actions">' +
        (t.pdfUrl
          ? '<a class="btn gold" href="' + esc(t.pdfUrl) + '" target="_blank" rel="noopener">📄 PDF ডাউনলোড</a>'
          : '<a class="btn gold" href="' + esc(source) + '" target="_blank" rel="noopener">🌐 অফিসিয়াল সাইটে দেখুন</a>') +
        '<button class="btn" type="button" data-save="' + esc(t.id) + '">' + (isSaved ? "🔖 সেভড" : "🔖 সেভ করুন") + "</button>" +
        '<button class="btn" type="button" data-share="' + esc(t.id) + '">📤 শেয়ার</button>' +
      "</div>" +
      '<p class="note">⚠️ এটি সরকারি অ্যাপ নয়। বিড করার আগে অবশ্যই <a href="' + esc(source) + '" target="_blank" rel="noopener">সরকারি পোর্টালে</a> তথ্য মিলিয়ে নিন।</p>';
    openModal();
  }

  function openInfo() {
    var phone = setting("support_phone", "+91 8918962894");
    var email = setting("support_email", "");
    $("#sheet").innerHTML = '' +
      '<div class="sheet-head"><h2 id="mTitle">E solution.in সম্পর্কে</h2>' +
      '<button class="close" type="button" data-close aria-label="বন্ধ">✕</button></div>' +
      '<p style="font-size:13.5px;color:#473930">E solution.in পশ্চিমবঙ্গের সব সক্রিয় সরকারি টেন্ডার এক জায়গায় দেখায় — জেলা, ব্লক, পৌরসভা ও দপ্তর অনুযায়ী। উদ্দেশ্য — ঠিকাদার ও ব্যবসায়ীদের সময় বাঁচানো।</p>' +
      '<div class="detail-grid">' +
        '<div class="box"><small>কভারেজ</small><b>পশ্চিমবঙ্গ (সব জেলা)</b></div>' +
        '<div class="box"><small>টেন্ডার উৎস</small><b>সব সরকারি দপ্তর ও সংস্থা</b></div>' +
        '<div class="box"><small>তথ্যের উৎস</small><b>সরকারি পোর্টাল</b></div>' +
        '<div class="box"><small>ভাষা</small><b>বাংলা</b></div>' +
        '<div class="box"><small>সাপোর্ট ফোন</small><b>' + esc(phone) + "</b></div>" +
        (email ? '<div class="box"><small>সাপোর্ট ইমেইল</small><b>' + esc(email) + "</b></div>" : '<div class="box"><small>অ্যাক্সেস</small><b>সক্রিয় সাবস্ক্রিপশনে</b></div>') +
      "</div>" +
      '<div class="detail-actions">' +
        '<a class="btn primary" href="https://wbtenders.gov.in/" target="_blank" rel="noopener">wbtenders.gov.in</a>' +
        '<a class="btn" href="https://tenders.wb.gov.in/" target="_blank" rel="noopener">tenders.wb.gov.in</a>' +
      "</div>" +
      '<p class="note"><b>গুরুত্বপূর্ণ:</b> E solution.in সরকারি সংস্থা নয়। টেন্ডারের তারিখ, নথি বা শর্ত বদলাতে পারে। চূড়ান্ত তথ্যের জন্য সর্বদা সরকারি পোর্টাল দেখুন।</p>';
    openModal();
  }

  function openModal() {
    $("#modal").classList.add("show");
    document.body.style.overflow = "hidden";
  }
  function closeModal() {
    $("#modal").classList.remove("show");
    document.body.style.overflow = "";
  }

  /* ---------- actions ---------- */
  function toggleSave(id) {
    var i = saved.indexOf(id);
    if (i === -1) { saved.push(id); toast("🔖 সেভ হয়েছে"); }
    else { saved.splice(i, 1); toast("সেভ থেকে সরানো হয়েছে"); }
    writeJSON(STORE_SAVED, saved);
    renderList();
    if ($("#modal").classList.contains("show") && findTender(id)) openDetail(id);
  }

  function shareTender(id) {
    var t = findTender(id);
    if (!t) return;
    var text = t.title + "\nশেষ তারিখ: " + fmtDate(t.closingDate) + "\n" + (t.sourceUrl || "https://tenders.wb.gov.in/");
    if (navigator.share) {
      navigator.share({ title: "E solution.in — টেন্ডার", text: text }).catch(function () {});
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(function () { toast("কপি হয়েছে"); }, function () { toast("কপি করা যায়নি"); });
    } else {
      toast(text);
    }
  }

  function syncDemoBanner() {
    var any = state.tenders.some(function (t) { return !!t.demo; });
    $("#demoBanner").style.display = (!any || readJSON(STORE_DEMO_HIDE, false)) ? "none" : "";
  }

  /* ---------- data loading ---------- */
  function refreshMe() {
    return Cloud.getMe().then(function (data) {
      state.user = data.profile;
      state.paymentRequests = data.paymentRequests || [];
      updateTopbar();
      return data;
    });
  }
  function onMe(data) {
    state.user = data.profile || null;
    state.paymentRequests = data.paymentRequests || [];
    updateTopbar();
    route();
  }
  function refreshStatus(showToast) {
    return refreshMe().then(function () {
      route();
      if (showToast) {
        if (isActive()) toast("স্ট্যাটাস আপডেট হয়েছে ✅", "success");
        else toast("এখনো সক্রিয় হয়নি — অ্যাডমিন অনুমোদনের অপেক্ষা করুন।");
      }
    }).catch(function (err) {
      if (handleAuthLoss(err)) return;
      toast(Cloud.errorMessage(err), "error");
    });
  }
  function loadTenders(silent) {
    if (!state.user || !isActive()) return Promise.resolve();
    if (state.tendersLoading) return Promise.resolve();
    state.tendersLoading = true;
    return Cloud.listTenders().then(function (rows) {
      state.tendersLoading = false;
      var list = (rows || []).map(mapTender);
      var prevCount = state.tenders.length;
      state.tenders = list.length ? list : demoFallback();
      state.tendersLoaded = true;
      state.shown = PAGE_SIZE;
      renderStats();
      renderLocations();
      renderList();
      syncDemoBanner();
      if (silent && prevCount > 0 && list.length > prevCount) toast("🆕 নতুন টেন্ডার যোগ হয়েছে");
      return list;
    }).catch(function (err) {
      state.tendersLoading = false;
      if (handleAuthLoss(err)) return;
      if (!state.tendersLoaded) {
        state.tenders = demoFallback();
        state.tendersLoaded = true;
        renderStats();
        renderLocations();
        renderList();
        syncDemoBanner();
      }
      if (!silent) toast(Cloud.errorMessage(err), "error");
    });
  }
  function reloadTenders() {
    if (!state.user || !isActive() || state.view !== "tenders") return;
    if ($("#appShell").classList.contains("hidden")) return;
    loadTenders(true);
  }

  /* ---------- events ---------- */
  function bindEvents() {
    $$(".auth-tab-btn").forEach(function (btn) {
      btn.addEventListener("click", function () { setAuthTab(btn.getAttribute("data-auth-tab")); });
    });

    $("#publicPlansGrid").addEventListener("click", function (e) {
      var btn = e.target.closest(".choose-plan-btn");
      if (!btn) return;
      setAuthTab("register");
      var sel = $("#registerPlanSelect");
      if (sel) sel.value = btn.getAttribute("data-plan-id");
      var card = $(".auth-card");
      if (card) card.scrollIntoView({ behavior: "smooth", block: "start" });
      var nameInput = $("#registerForm").querySelector('input[name="name"]');
      if (nameInput) nameInput.focus({ preventScroll: true });
    });

    $("#loginForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var form = e.target;
      var fd = new FormData(form);
      var btn = form.querySelector('button[type="submit"]');
      setBusy(btn, true, "লগইন হচ্ছে…");
      Cloud.signIn(String(fd.get("email") || "").trim(), String(fd.get("password") || "")).then(function () {
        return refreshMe();
      }).then(function (data) {
        form.reset();
        state.view = "tenders";
        state.tendersLoaded = false;
        state.documents = [];
        state.docsLoaded = false;
        onMe(data);
        toast("লগইন সফল ✅", "success");
      }).catch(function (err) {
        toast(Cloud.errorMessage(err), "error");
        setBusy(btn, false);
      });
    });

    $("#registerForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var form = e.target;
      var fd = new FormData(form);
      var payload = {
        name: String(fd.get("name") || "").trim(),
        company_name: String(fd.get("company_name") || "").trim(),
        phone: String(fd.get("phone") || "").trim(),
        email: String(fd.get("email") || "").trim(),
        password: String(fd.get("password") || ""),
        plan_id: fd.get("plan_id") ? Number(fd.get("plan_id")) : null
      };
      if (!payload.name || !payload.phone || !payload.email) { toast("নাম, মোবাইল ও ইমেইল দিন।", "error"); return; }
      if (payload.password.length < 6) { toast("পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।", "error"); return; }
      var btn = form.querySelector('button[type="submit"]');
      setBusy(btn, true, "রেজিস্ট্রেশন হচ্ছে…");
      Cloud.signUp(payload).then(function (res) {
        if (res && res.needsConfirmation) {
          form.reset();
          setBusy(btn, false);
          setAuthTab("login");
          var em = $("#loginForm").querySelector('input[name="email"]');
          if (em) em.value = payload.email;
          toast("ইমেইল যাচাইয়ের লিংক পাঠানো হয়েছে (Spam ফোল্ডারও দেখুন)। যাচাই করে লগইন করুন। ইমেইল আগে থেকে থাকলে সরাসরি লগইন করুন।", "success");
          return;
        }
        return refreshMe().then(function (data) {
          form.reset();
          state.view = "tenders";
          state.tendersLoaded = false;
          state.documents = [];
          state.docsLoaded = false;
          onMe(data);
          toast("রেজিস্ট্রেশন সফল — এখন পেমেন্ট ধাপ পূরণ করুন ✅", "success");
        });
      }).catch(function (err) {
        toast(Cloud.errorMessage(err), "error");
        setBusy(btn, false);
      });
    });

    $("#paywallView").addEventListener("click", function (e) {
      var docsBtn = e.target.closest("#openDocsBtn");
      if (docsBtn) { openDocs(); return; }
      var refreshBtn = e.target.closest("#refreshAuthBtn");
      if (refreshBtn) {
        setBusy(refreshBtn, true, "রিফ্রেশ হচ্ছে…");
        refreshStatus(true).then(function () { setBusy(refreshBtn, false); });
        return;
      }
      var backBtn = e.target.closest("#backToAppBtn");
      if (backBtn) {
        state.view = "tenders";
        route();
        if (!state.tendersLoaded) loadTenders(false);
      }
    });

    $("#paywallView").addEventListener("submit", function (e) {
      if (e.target && e.target.id === "paymentRequestForm") {
        e.preventDefault();
        submitPayment(e.target);
      }
    });

    var docsEl = $("#docsView");
    if (docsEl) {
      docsEl.addEventListener("click", function (e) {
        if (e.target.closest("[data-docs-back]")) {
          state.view = "tenders";
          route();
          if (isActive() && !state.tendersLoaded) loadTenders(false);
          return;
        }
        if (e.target.closest("[data-docs-refresh]")) {
          loadMyDocuments(true);
          return;
        }
        var viewBtn = e.target.closest("[data-doc-view]");
        if (viewBtn) { openDocPreview(viewBtn.getAttribute("data-doc-view")); return; }
        var delBtn = e.target.closest("[data-doc-del]");
        if (delBtn) { deleteDoc(delBtn.getAttribute("data-doc-del")); return; }
      });
      docsEl.addEventListener("submit", function (e) {
        if (e.target && e.target.id === "docUploadForm") {
          e.preventDefault();
          submitDocument(e.target);
        }
      });
    }

    var chip = $("#userChip");
    if (chip) {
      chip.addEventListener("click", function () {
        if (isActive()) openAccount();
        else refreshStatus(true);
      });
    }

    $("#logoutBtn").addEventListener("click", function () {
      Cloud.signOut().then(function () {
        state.user = null;
        state.paymentRequests = [];
        state.documents = [];
        state.docsLoaded = false;
        state.tenders = [];
        state.tendersLoaded = false;
        state.view = "tenders";
        closeModal();
        route();
        toast("লগআউট হয়েছে");
      });
    });

    $("#q").addEventListener("input", function (e) {
      state.q = e.target.value;
      resetList();
    });
    $("#typeFilters").addEventListener("click", function (e) {
      var b = e.target.closest("[data-type]");
      if (!b) return;
      state.type = b.getAttribute("data-type");
      $$("#typeFilters .chip").forEach(function (x) { x.classList.toggle("active", x === b); });
      resetList();
    });
    $("#locFilter").addEventListener("change", function (e) {
      state.loc = e.target.value;
      resetList();
    });
    var districtSel = $("#districtFilter");
    if (districtSel) {
      districtSel.addEventListener("change", function (e) {
        state.district = e.target.value;
        state.loc = "all";
        renderLocations();
        resetList();
      });
    }
    $("#sortBy").addEventListener("change", function (e) {
      state.sort = e.target.value;
      resetList();
    });
    $("#list").addEventListener("click", function (e) {
      var more = e.target.closest("[data-load-more]");
      if (more) { state.shown += PAGE_SIZE; renderList(); return; }
      var open = e.target.closest("[data-open]");
      if (open) { openDetail(open.getAttribute("data-open")); return; }
      var save = e.target.closest("[data-save]");
      if (save) toggleSave(save.getAttribute("data-save"));
    });

    $("#modal").addEventListener("click", function (e) {
      if (e.target === $("#modal")) { closeModal(); return; }
      var close = e.target.closest("[data-close]");
      if (close) { closeModal(); return; }
      var save = e.target.closest("[data-save]");
      if (save) { toggleSave(save.getAttribute("data-save")); return; }
      var share = e.target.closest("[data-share]");
      if (share) { shareTender(share.getAttribute("data-share")); return; }
      var accountDocs = e.target.closest("[data-account-docs]");
      if (accountDocs) {
        openDocs();
        return;
      }
      var renew = e.target.closest("[data-account-renew]");
      if (renew) {
        closeModal();
        state.view = "subscription";
        route();
        window.scrollTo(0, 0);
        return;
      }
      var uploadJump = e.target.closest("[data-account-upload]");
      if (uploadJump) {
        closeModal();
        state.view = "subscription";
        route();
        setTimeout(function () {
          var boxEl = $("#paymentRequestForm .upload-box") || $("#paymentRequestForm input[name='screenshot']");
          if (boxEl) {
            var rb = boxEl.getBoundingClientRect();
            var y = rb.top + window.scrollY - Math.max(0, (window.innerHeight - rb.height) / 2);
            window.scrollTo(0, Math.max(0, y));
            var fi = $("#paymentRequestForm input[name='screenshot']");
            if (fi) { try { fi.focus({ preventScroll: true }); } catch (err) {} }
          }
        }, 180);
        return;
      }
      var arefresh = e.target.closest("[data-account-refresh]");
      if (arefresh) {
        setBusy(arefresh, true, "রিফ্রেশ হচ্ছে…");
        refreshStatus(true).then(function () {
          if ($("#modal").classList.contains("show")) {
            if (isActive()) openAccount(); else closeModal();
          }
        });
      }
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeModal();
    });

    var closeDemo = $("#closeDemo");
    if (closeDemo) {
      closeDemo.addEventListener("click", function () {
        writeJSON(STORE_DEMO_HIDE, true);
        $("#demoBanner").style.display = "none";
      });
    }

    $$(".bottomnav button").forEach(function (b) {
      b.addEventListener("click", function () {
        var nav = b.getAttribute("data-nav");
        if (nav === "sub") { openAccount(); return; }
        if (nav === "info") { openInfo(); return; }
        if (nav === "docs") { openDocs(); return; }
        $$(".bottomnav button").forEach(function (x) { x.classList.toggle("active", x === b); });
        state.savedOnly = nav === "saved";
        resetList();
        if (nav === "home") window.scrollTo({ top: 0, behavior: "smooth" });
        if (nav === "list" || nav === "saved") {
          var tb = $(".toolbar");
          if (tb) tb.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
    });

    var deferredPrompt = null;
    window.addEventListener("beforeinstallprompt", function (e) {
      e.preventDefault();
      deferredPrompt = e;
      $("#installBtn").classList.add("show");
    });
    $("#installBtn").addEventListener("click", function () {
      if (!deferredPrompt) { toast("ব্রাউজার মেনু → Add to Home screen"); return; }
      deferredPrompt.prompt();
      deferredPrompt.userChoice.then(function () { deferredPrompt = null; $("#installBtn").classList.remove("show"); });
    });
    window.addEventListener("appinstalled", function () {
      $("#installBtn").classList.remove("show");
      toast("অ্যাপ ইনস্টল হয়েছে ✅");
    });

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) reloadTenders();
    });
    setInterval(function () { if (!document.hidden) reloadTenders(); }, 5 * 60 * 1000);
  }

  function registerSw() {
    if ("serviceWorker" in navigator) {
      window.addEventListener("load", function () {
        navigator.serviceWorker.register("sw.js").catch(function () {});
      });
    }
  }

  /* ---------- init ---------- */
  function boot() {
    Cloud.configure(window.ES_SUPABASE || {});
    bindEvents();
    renderDistricts();
    renderLocations();
    registerSw();
    renderPublicPlans();
    if (!Cloud.configured()) {
      state.user = null;
      route();
      return;
    }
    Cloud.getBootstrap().then(function (b) {
      state.bootstrap = b;
      state.allPlans = b.allPlans || b.plans || [];
      state.settings = b.settings || {};
      renderPublicPlans();
    }).catch(function () {
      renderPublicPlans();
    }).then(function () {
      if (Cloud.hasSession()) {
        return Cloud.getMe().then(function (data) {
          onMe(data);
        }).catch(function (err) {
          if (isAuthError(err)) { try { Cloud.signOut(); } catch (e) {} }
          state.user = null;
          route();
        });
      }
      state.user = null;
      route();
    });
  }

  boot();
})();
