/* E solution.in — app logic (Supabase auth + premium subscription gate) */
(function () {
  "use strict";

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  var TYPE_LABEL = { block: "ব্লক", municipality: "পৌরসভা", department: "দপ্তর", auto: "নতুন" };
  var TYPE_BN = { block: "ব্লক", municipality: "পৌরসভা", department: "দপ্তর" };
  var LEVEL_LABEL = { all: "সব", district: "জেলা", block: "ব্লক", panchayat: "পঞ্চায়েত", municipality: "পৌরসভা", department: "দপ্তর" };
  var STORE_SAVED = "es_saved_v1";
  var STORE_DEMO_HIDE = "es_demo_hidden_v1";
  var STORE_ALERTS = "es_alerts_v1";
  var STORE_INSTALL_HIDE = "es_install_hide_v1";
  var STORE_AREA = "es_my_area_v1";
  var STORE_SEARCHES = "es_saved_searches_v1";
  var savedAreaMeta = {};
  var idbName = "es_tenders_cache_v1";
  var idbPromise = null;
  var syncMeta = null;
  var lastAlertMsg = "";
  var lastAlertAt = 0;
  var OVERLAP_MS = 5 * 60 * 1000;
  var FULL_SYNC_MS = 60 * 60 * 1000;
  var PAGE_SIZE = 60;
  var APP_URL = "https://greenfriendnursery.in/";
  var APP_INSTALL_URL = APP_URL + "?install=1";
  var WB_PORTAL_URL = "https://tenders.wb.gov.in/";
  var WB_SEARCH_URL = "https://tenders.wb.gov.in/nggepnic/#/TenderSearch";

  var installPrompt = null;
  var APP_VERSION = "44";
  var lastTrackAt = 0;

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
    dashAllDistricts: false,
    samples: [],
    q: "", district: "all", block: "all", panchayat: "all", municipality: "all", sort: "closing", savedOnly: false,
    dept: "all", minValue: "", maxValue: ""
  };

  var saved = readJSON(STORE_SAVED, []);
  if (!Array.isArray(saved)) saved = [];

  var savedSearches = readJSON(STORE_SEARCHES, []);
  if (!Array.isArray(savedSearches)) savedSearches = [];
  savedSearches = savedSearches.filter(function (s) {
    return s && typeof s === "object" && typeof s.id === "string" && s.id && typeof s.name === "string" && s.name;
  });

  var alerts = readJSON(STORE_ALERTS, null);
  if (!alerts || typeof alerts !== "object") alerts = {};
  if (typeof alerts.enabled !== "boolean") alerts.enabled = false;
  if (!alerts.deadlineNotified || typeof alerts.deadlineNotified !== "object") alerts.deadlineNotified = {};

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
  /* Only tenders whose closing date/time is still in the future are shown. */
  function isLiveTender(t) {
    if (!t) return false;
    var raw = t.closingDate;
    if (!raw) return false;
    var ms = Date.parse(raw);
    if (isNaN(ms)) return true;
    return ms > Date.now();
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
  var MUNI_DISTRICT_FALLBACK = {
    baranagar: "north-24-parganas",
    bishnupur: "bankura",
    guskara: "purba-bardhaman",
    jainagarmazilpur: "south-24-parganas",
    jynagarmazilpur: "south-24-parganas",
    mekhliganj: "cooch-behar"
  };
  function normKey(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, ""); }
  function cleanPlaceName(s) {
    return String(s || "").replace(/\s+/g, " ").replace(/^[\s\-–—]+|[\s\-–—]+$/g, "").trim();
  }
  function prettyPlace(raw) {
    var n = cleanPlaceName(raw).replace(/\s*[-–—]\s*/g, "-");
    if (!n) return "";
    var roman = /^(i|ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii)$/i;
    return n.split(" ").map(function (w) {
      return w.split("-").map(function (p) {
        if (!p) return "";
        if (roman.test(p)) return p.toUpperCase();
        if (/^[A-Z]{2,3}\.$/.test(p)) return p;
        return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
      }).join("-");
    }).join(" ");
  }
  var MUNI_STOP = /^(at|under|for|of|the|in|to|near|within|and|from|by|on|via|ward|zone|gp|ps|pwd|a|an|no|nos)$/i;
  function extractMuniName(segs, title) {
    for (var i = 0; i < segs.length; i++) {
      if (/^urban\s+local\s+bodies$/i.test(segs[i]) && segs[i + 1]) {
        return cleanPlaceName(segs[i + 1].replace(/\b(municipal\s+corporation|municipality|municipal\s+council|mc)\b\.?/ig, " "));
      }
    }
    var t = String(title || "");
    var m = t.match(/([A-Z][A-Za-z.'-]*(?:\s+[A-Z][A-Za-z.'-]*){0,3})\s+Municipality\b/);
    if (m) {
      var words = m[1].split(/\s+/);
      while (words.length && MUNI_STOP.test(words[0])) words.shift();
      if (words.length) return cleanPlaceName(words.join(" "));
    }
    m = t.match(/\bMunicipality\s+([A-Z][A-Za-z.'-]*)/);
    if (m) return cleanPlaceName(m[1]);
    return "";
  }
  /* place details parsed from the organisation chain (block / panchayat / municipality) */
  function placeInfo(t) {
    if (!t) return { level: "department", blockKey: "", gpKey: "", muniKey: "", blockName: "", gpName: "", muniName: "" };
    if (t._place) return t._place;
    var org = String(t.org || "");
    var segs = [];
    org.split("||").forEach(function (s) { s = s.trim(); if (s) segs.push(s); });
    var info = { level: "department", blockRaw: "", gpRaw: "", muniRaw: "", blockKey: "", gpKey: "", muniKey: "", blockName: "", gpName: "", muniName: "" };
    var i;
    if (/zilla\s*parishad/i.test(org)) {
      if (segs.length >= 5) { info.level = "panchayat"; info.blockRaw = segs[3]; info.gpRaw = segs[4]; }
      else if (segs.length === 4) { info.level = "block"; info.blockRaw = segs[3]; }
      else info.level = "district";
    } else if (t.type === "municipality" || (/municipal\s+corporation|municipal\s+council|municipality|pourasabha|\bWBMAD\b/i.test(org) && !/municipal\s+affairs/i.test(org))) {
      info.level = "municipality";
      info.muniRaw = extractMuniName(segs, t.title);
    } else {
      var psAt = -1, bdoAt = -1;
      for (i = 0; i < segs.length; i++) {
        if (psAt < 0 && /panchayat\s*samit[yi]/i.test(segs[i])) psAt = i;
        if (bdoAt < 0 && /^BDO\b/i.test(segs[i])) bdoAt = i;
      }
      if (psAt >= 0) {
        info.blockRaw = cleanPlaceName(segs[psAt].replace(/\s*panchayat\s*samit[yi]\s*/i, " "));
        if (segs[psAt + 1]) { info.gpRaw = segs[psAt + 1]; info.level = "panchayat"; }
        else info.level = "block";
      } else if (bdoAt >= 0) {
        info.blockRaw = cleanPlaceName(segs[bdoAt].replace(/^BDO\s*[-–—:.]?\s*/i, ""));
        if (segs[bdoAt + 1]) { info.gpRaw = segs[bdoAt + 1]; info.level = "panchayat"; }
        else info.level = "block";
      } else if (/gram\s+panchayat/i.test(org)) {
        info.level = "panchayat";
        for (i = 0; i < segs.length; i++) {
          if (/gram\s+panchayat/i.test(segs[i])) { info.gpRaw = cleanPlaceName(segs[i].replace(/\s*gram\s+panchayat\s*/i, " ")); break; }
        }
      } else if (/district\s*magistrate|\bSDO\b|\bDPO\b|district\s+health/i.test(org)) {
        info.level = "district";
      }
    }
    if (info.blockRaw) { info.blockKey = "b:" + normKey(info.blockRaw); info.blockName = prettyPlace(info.blockRaw); }
    if (info.gpRaw) { info.gpKey = "g:" + info.blockKey + "|" + normKey(info.gpRaw); info.gpName = prettyPlace(info.gpRaw); }
    if (info.muniRaw) { info.muniKey = "m:" + normKey(info.muniRaw); info.muniName = prettyPlace(info.muniRaw); }
    t._place = info;
    return info;
  }
  function normalizeTender(t) {
    if (!t) return t;
    if (!TYPE_BN[t.type]) t.type = "department";
    if (!t.district) {
      var p = placeInfo(t);
      t.district = (p.level === "municipality" && MUNI_DISTRICT_FALLBACK[normKey(p.muniRaw)]) || "";
    }
    return t;
  }
  /* administrative level of a tender (used by filters + card tag) */
  function tenderLevel(t) {
    return placeInfo(t).level;
  }
  function levelLabel(t) {
    return LEVEL_LABEL[tenderLevel(t)] || TYPE_LABEL[t && t.type] || (t && t.type) || "";
  }
  function orgShort(t) {
    var s = String(t.org || "").split("||")[0].trim();
    if (s.length > 60) s = s.slice(0, 57) + "...";
    return s;
  }
  function locLabel(t) {
    var id = districtOf(t);
    var place = districtBn(id);
    var p = placeInfo(t);
    var parts = [];
    if (place) parts.push(place);
    if (p.blockName) parts.push(p.blockName);
    if (p.gpName) parts.push(p.gpName);
    if (p.muniName) parts.push(p.muniName);
    var code = t.location || "";
    var known = findAuth(t.type, code);
    var loc = known || (code && !t.auto && code !== id ? code : "");
    if (loc && loc !== place && parts.indexOf(loc) === -1) parts.push(loc);
    if (parts.length) return parts.join(" · ");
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
  function freeModeOn() {
    var v = String(setting("free_mode", "false") || "").trim().toLowerCase();
    return v === "true" || v === "1" || v === "on" || v === "yes";
  }
  /* Keep logged-out / login-screen copy in sync with the admin free-mode toggle. */
  function syncModeUI() {
    var free = freeModeOn();
    var pill = $("#heroPill");
    if (pill) pill.textContent = free ? "🎁 লগইন করলেই সব টেন্ডার ফ্রি" : "🔒 মেম্বার-অনলি টেন্ডার পোর্টাল";
    var lead = $("#heroLead");
    if (lead) lead.textContent = free
      ? "জেলা, ব্লক, পৌরসভা ও দপ্তর অনুযায়ী টেন্ডার খুঁজুন — শেষ তারিখ, রেফারেন্স নম্বর ও অফিসিয়াল লিংকসহ। এখন লগইন করলেই সব টেন্ডার বিনামূল্যে দেখতে পাবেন।"
      : "জেলা, ব্লক, পৌরসভা ও দপ্তর অনুযায়ী টেন্ডার খুঁজুন — শেষ তারিখ, রেফারেন্স নম্বর ও অফিসিয়াল লিংকসহ। মেম্বারশিপ নিলে সব টেন্ডার আনলক হবে।";
    var h3 = $("#heroHighlight3");
    if (h3) h3.textContent = free ? "✅ লগইন করলেই সব টেন্ডার ফ্রি" : "✅ অ্যাডমিন যাচাইকৃত সাবস্ক্রিপশন";
    var fb = $("#freeGateBox");
    if (fb) fb.classList.toggle("hidden", !free);
    var ps = $("#plansSection");
    if (ps) ps.classList.toggle("hidden", free);
    var pf = $("#registerPlanField");
    if (pf) pf.classList.toggle("hidden", free);
    var rg = $("#registerSecondRow");
    if (rg) rg.classList.toggle("single-col", free);
    var rb = $("#registerSubmitBtn");
    if (rb) rb.textContent = free ? "রেজিস্টার করুন — ফ্রি অ্যাক্সেস নিন" : "রেজিস্ট্রেশন ও পেমেন্ট ধাপে যান";
    var navSub = $("#navSub");
    if (navSub) navSub.innerHTML = "<i>💳</i>" + (free ? "অ্যাকাউন্ট" : "সাবস্ক্রিপশন");
    updateTopbar();
  }
  /* Re-read plans/settings (free mode may have been toggled by admin). */
  function refreshBootstrap() {
    return Cloud.getBootstrap().then(function (b) {
      state.bootstrap = b;
      state.allPlans = b.allPlans || b.plans || [];
      state.settings = b.settings || {};
      renderPublicPlans();
      syncModeUI();
      syncSupportLinks();
      return b;
    }).catch(function () { return null; });
  }

  /* ---------- WhatsApp support link helpers ---------- */
  function waSupportDigits() {
    var raw = String(setting("support_phone", "+91 8918962894") || "");
    var d = raw.replace(/\D/g, "");
    if (d.length === 10) d = "91" + d;
    return d;
  }
  function waSupportUrl(msg) {
    var d = waSupportDigits();
    if (!d) return "";
    return "https://wa.me/" + d + (msg ? "?text=" + encodeURIComponent(msg) : "");
  }
  function waSupportBtnHTML(label, cls) {
    var d = waSupportDigits();
    if (!d) return "";
    var msg = "নমস্কার, E solution.in সম্পর্কে সাহায্য চাই।";
    return '<a class="' + (cls || "btn") + '" href="' + esc(waSupportUrl(msg)) + '" target="_blank" rel="noopener">💬 ' + esc(label || "WhatsApp সাপোর্ট") + "</a>";
  }
  function syncSupportLinks() {
    var msg = "নমস্কার, E solution.in সম্পর্কে সাহায্য চাই।";
    var url = waSupportUrl(msg);
    if (!url) return;
    $$("[data-wa-support]").forEach(function (a) { a.setAttribute("href", url); });
  }
  function appShareText() {
    return "📲 E solution.in — পশ্চিমবঙ্গের সব জেলার সরকারি টেন্ডার এক জায়গায়, বাংলায়।\n" +
      "এই লিংকে ক্লিক করলেই সরাসরি অ্যাপ ইনস্টল করার বাটন পাবেন:\n" +
      APP_INSTALL_URL + "\n" +
      "— E solution.in (সরকারি অ্যাপ নয়)";
  }
  function copyAppLinkResult(ok) {
    if (ok) toast("📋 অ্যাপের ইনস্টল লিংক কপি হয়েছে — বন্ধুকে পাঠিয়ে দিন ✅", "success");
    else toast("লিংকটি কপি করুন: " + APP_INSTALL_URL);
  }
  function copyAppShareText() {
    copyPlainText(appShareText()).then(copyAppLinkResult);
  }
  function nativeShareApp() {
    if (navigator.share) {
      navigator.share({ title: "E solution.in — টেন্ডার অ্যাপ", text: appShareText() }).then(function () {
        toast("শেয়ার সম্পন্ন ✅", "success");
      }).catch(function (err) {
        if (err && err.name === "AbortError") return;
        copyAppShareText();
      });
    } else {
      copyAppShareText();
    }
  }
  function shareApp() {
    var wa = "https://wa.me/?text=" + encodeURIComponent(appShareText());
    $("#sheet").innerHTML = '' +
      '<div class="sheet-head"><div><h2 id="mTitle">📲 অ্যাপ শেয়ার করুন</h2>' +
      '<p class="sheet-sub">বন্ধুদের এই ইনস্টল লিংক পাঠান</p></div>' +
      '<button class="close" type="button" data-close aria-label="বন্ধ">✕</button></div>' +
      '<p style="font-size:13.5px;color:#473930">লিংকটি খুললেই বন্ধুরা সরাসরি ইনস্টল বাটন দেখতে পাবে — তারপর এক ট্যাপে অ্যাপ ইনস্টল হবে।</p>' +
      '<div class="official-id-box">' +
        '<div class="official-id-head"><span>🔗 অ্যাপ ইনস্টল লিংক</span>' +
          '<button type="button" class="copy-id" data-copy-app-link="1">📋 কপি করুন</button></div>' +
        '<b class="official-id">' + esc(APP_INSTALL_URL) + '</b>' +
        '<ol class="official-steps">' +
          '<li>লিংকটি খুলুন → <b>এখনই ইনস্টল করুন</b> বাটনে চাপুন।</li>' +
          '<li>ইনস্টল উইন্ডো না এলে ব্রাউজার মেনু <b>⋮</b> → <b>Install app / Add to Home screen</b> চাপুন।</li>' +
        '</ol>' +
      '</div>' +
      '<div class="detail-actions">' +
        '<a class="btn wa" href="' + esc(wa) + '" target="_blank" rel="noopener">💬 হোয়াটসঅ্যাপে পাঠান</a>' +
        '<button class="btn primary" type="button" data-share-native="1">📤 অন্য অ্যাপে শেয়ার করুন</button>' +
      '</div>' +
      '<p class="note">' + (freeModeOn()
        ? "ইনস্টল করা ফ্রি — লগইন করলেই সব টেন্ডার বিনামূল্যে দেখা যাবে। অ্যাপ নিজে থেকেই আপডেট হয়।"
        : "ইনস্টল করা ফ্রি — টেন্ডার দেখতে সাবস্ক্রিপশন নিতে হবে। অ্যাপ নিজে থেকেই আপডেট হয়।") + "</p>";
    openModal();
  }
  /* Pure paid/admin access (ignores free mode). */
  function isPaidActive() {
    var u = state.user;
    if (!u) return false;
    if (u.role === "admin") return true;
    if (u.subscription_status !== "active") return false;
    if (!u.subscription_end) return false;
    var end = Date.parse(u.subscription_end);
    return !isNaN(end) && end > Date.now();
  }
  /* Free mode: any logged-in customer (suspended excluded) gets access. */
  function freeAccess() {
    var u = state.user;
    if (!u) return false;
    if (!freeModeOn()) return false;
    if (u.role === "admin") return true;
    if (u.subscription_status === "suspended") return false;
    return true;
  }
  function isActive() {
    return isPaidActive() || freeAccess();
  }
  function isFreeOnly() {
    return !!state.user && freeAccess() && !isPaidActive();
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
    syncMeta = null;
    clearTenderCache();
    try { Cloud.signOut(); } catch (e) {}
    route();
    toast("সেশন শেষ — আবার লগইন করুন।", "error");
    return true;
  }
  function isDeviceError(err) {
    var m = rawError(err);
    return m === "DEVICE_MISMATCH" || m === "DEVICE_RESET" || m === "DEVICE_ID_INVALID";
  }
  function handleDeviceLoss(err) {
    if (!isDeviceError(err)) return false;
    state.user = null;
    state.paymentRequests = [];
    state.documents = [];
    state.docsLoaded = false;
    state.view = "tenders";
    state.tendersLoaded = false;
    state.tenders = [];
    syncMeta = null;
    clearTenderCache();
    try { Cloud.clearLocalSession(); } catch (e) {}
    route();
    toast(Cloud.errorMessage(err), "error");
    return true;
  }

  /* ---------- tenders from Supabase (snake_case -> camelCase) ---------- */
  function mapTender(row) {
    var auto = !!row.auto;
    var cat = row.category || "";
    var workDesc = row.work_desc || "";
    // public.tenders stores the portal work description of auto tenders in the
    // category column (auto tenders have no other category).
    if (auto && !workDesc) { workDesc = cat; cat = ""; }
    // Auto rows keep the official Tender ID in summary as "TENDERID:<id>".
    var rawSummary = String(row.summary || "");
    var officialId = "";
    if (auto && rawSummary.indexOf("TENDERID:") === 0) {
      officialId = rawSummary.slice(9).trim();
      if (!/^[A-Za-z0-9_-]+$/.test(officialId)) officialId = "";
    }
    return normalizeTender({
      id: row.id,
      title: row.title || "",
      refNo: row.ref_no || "",
      org: row.org || "",
      type: row.type || "department",
      location: row.location || "",
      district: row.district || "",
      category: auto ? "" : cat,
      workDesc: workDesc,
      value: row.value,
      publishDate: row.publish_date || "",
      closingDate: row.closing_date || "",
      openingDate: row.opening_date || "",
      sourceUrl: row.source_url || WB_PORTAL_URL,
      pdfUrl: row.pdf_url || "",
      summary: rawSummary,
      officialId: officialId,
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
  /* 3 clearly-labelled sample tenders shown on the paywall before activation.
     Dates are shifted relative to today so the preview never looks expired. */
  function sampleTenders() {
    if (state.samples && state.samples.length) return state.samples;
    var base = (window.DEMO_TENDERS || []).slice(0, 3);
    var now = Date.now();
    state.samples = base.map(function (t, i) {
      var copy = {};
      for (var k in t) if (Object.prototype.hasOwnProperty.call(t, k)) copy[k] = t[k];
      copy.demo = true;
      copy.publishDate = new Date(now - (i + 1) * 86400000).toISOString().slice(0, 10);
      copy.closingDate = new Date(now + (i + 2) * 86400000 + 15 * 3600000).toISOString();
      copy.openingDate = "";
      return normalizeTender(copy);
    });
    return state.samples;
  }

  /* ---------- scheme / work name (portal work description) ---------- */
  function compactText(s) {
    return String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9\u0980-\u09FF]/g, "");
  }
  function isRefLikeTitle(t) {
    var title = String((t && t.title) || "").trim();
    var ref = String((t && t.refNo) || "").trim();
    if (!title) return true;
    var cTitle = compactText(title), cRef = compactText(ref);
    if (ref && cTitle && cTitle === cRef) return true;
    if (!/\s/.test(title)) return true;
    var generic = { of: 1, the: 1, and: 1, or: 1, for: 1, to: 1, at: 1, in: 1, on: 1, under: 1, with: 1, nit: 1, niet: 1, enit: 1, eniq: 1, enq: 1, e: 1, tender: 1, tenders: 1, notice: 1, no: 1, dt: 1, date: 1, corrigendum: 1, work: 1 };
    var words = title.split(/\s+/);
    for (var i = 0; i < words.length; i++) {
      var raw = words[i].replace(/^[("'\[\]]+|[)"'\].,:;]+$/g, "");
      if (!raw) continue;
      if (/[\/\\_\-\d]/.test(raw)) continue;
      if (raw === raw.toUpperCase()) continue;
      var low = raw.toLowerCase();
      if (generic[low]) continue;
      if (/^[a-z]{3,}$/i.test(raw)) return false;
    }
    return true;
  }
  function schemeName(t) {
    var wd = String((t && t.workDesc) || "").trim();
    if (!wd) return "";
    var w = compactText(wd);
    if (!w) return "";
    if (w === compactText(t.title) || w === compactText(t.refNo)) return "";
    return wd;
  }
  function displayTitle(t) {
    if (!t) return "";
    var s = schemeName(t);
    if (s && isRefLikeTitle(t)) return s;
    return t.title || s || "";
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
    syncModeUI();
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
    var freeOnly = isFreeOnly();
    if (u.role === "admin") {
      chip.textContent = "👤 " + (u.name || "Admin") + " · অ্যাডমিন";
    } else if (isPaidActive()) {
      var plan = planById(u.plan_id);
      chip.textContent = "👤 " + (u.name || "") + " · " + (plan ? plan.name_bn : "সক্রিয়");
    } else if (freeOnly) {
      chip.textContent = "👤 " + (u.name || "") + " · ফ্রি অ্যাক্সেস";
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
      /* access lost (e.g. free mode turned off) — never keep tenders in memory/cache */
      if (state.tendersLoaded || (state.tenders && state.tenders.length)) {
        state.tenders = [];
        state.tendersLoaded = false;
        syncMeta = null;
        clearTenderCache();
      }
      showPaywall(false);
      return;
    }
    if (state.view === "subscription") {
      if (isFreeOnly()) { state.view = "tenders"; }
      else { showPaywall(true); return; }
    }
    $("#docsView") && $("#docsView").classList.add("hidden");
    $("#authGate").classList.add("hidden");
    $("#paywallView").classList.add("hidden");
    $("#appShell").classList.remove("hidden");
    syncInstallUI();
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

  /* ---------- UPI QR (self-contained encoder: byte mode, ECC M, versions 1-10, mask 0) ---------- */
  function qrEncode(text) {
    function utf8(str) {
      var out = [];
      for (var i = 0; i < str.length; i++) {
        var c = str.charCodeAt(i);
        if (c < 0x80) out.push(c);
        else if (c < 0x800) { out.push(0xC0 | (c >> 6), 0x80 | (c & 63)); }
        else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < str.length) {
          var c2 = str.charCodeAt(++i);
          var cp = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00);
          out.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
        } else { out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
      }
      return out;
    }
    var SPEC = [null,
      { tot: 26, ec: 10, blk: 1 }, { tot: 44, ec: 16, blk: 1 }, { tot: 70, ec: 26, blk: 1 },
      { tot: 100, ec: 36, blk: 2 }, { tot: 134, ec: 48, blk: 2 }, { tot: 172, ec: 64, blk: 4 },
      { tot: 196, ec: 72, blk: 4 }, { tot: 242, ec: 88, blk: 4 }, { tot: 292, ec: 110, blk: 5 },
      { tot: 346, ec: 130, blk: 5 }
    ];
    var bytes = utf8(String(text == null ? "" : text));
    var ver = 0, v;
    for (v = 1; v <= 10; v++) {
      var capBits = (SPEC[v].tot - SPEC[v].ec) * 8 - 4 - (v < 10 ? 8 : 16);
      if (bytes.length * 8 <= capBits) { ver = v; break; }
    }
    if (!ver) return null;
    var spec = SPEC[ver];
    var dataTotal = spec.tot - spec.ec;
    var bits = [];
    function pushBits(val, len) { for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); }
    pushBits(4, 4);
    pushBits(bytes.length, ver < 10 ? 8 : 16);
    for (var bi = 0; bi < bytes.length; bi++) pushBits(bytes[bi], 8);
    var maxBits = dataTotal * 8;
    var term = Math.min(4, maxBits - bits.length);
    for (var t = 0; t < term; t++) bits.push(0);
    while (bits.length % 8) bits.push(0);
    var dataCw = [];
    for (var i = 0; i < bits.length; i += 8) {
      var b8 = 0;
      for (var j = 0; j < 8; j++) b8 = (b8 << 1) | bits[i + j];
      dataCw.push(b8);
    }
    var pads = [0xEC, 0x11], pi = 0;
    while (dataCw.length < dataTotal) dataCw.push(pads[pi++ % 2]);

    // GF(256)
    var EXP = [], LOG = [], x = 1;
    for (var gi = 0; gi < 255; gi++) { EXP[gi] = x; LOG[x] = gi; x <<= 1; if (x & 0x100) x ^= 0x11D; }
    for (gi = 255; gi < 512; gi++) EXP[gi] = EXP[gi - 255];
    function gmul(a, b) { return (a && b) ? EXP[LOG[a] + LOG[b]] : 0; }

    var ecLen = spec.ec / spec.blk;
    var gen = [1];
    for (i = 0; i < ecLen; i++) {
      var next = [];
      for (j = 0; j <= gen.length; j++) next.push(0);
      for (j = 0; j < gen.length; j++) {
        next[j] ^= gen[j];
        next[j + 1] ^= gmul(gen[j], EXP[i]);
      }
      gen = next;
    }
    function rsEc(data) {
      var rem = data.slice();
      for (i = 0; i < ecLen; i++) rem.push(0);
      for (i = 0; i < data.length; i++) {
        var factor = rem[i];
        if (!factor) continue;
        for (j = 1; j <= ecLen; j++) rem[i + j] ^= gmul(gen[j], factor);
      }
      return rem.slice(data.length);
    }

    var blkCount = spec.blk;
    var shortLen = Math.floor(dataTotal / blkCount);
    var numLong = dataTotal % blkCount;
    var blocks = [], ecs = [], off = 0;
    for (var bk = 0; bk < blkCount; bk++) {
      var blen = shortLen + (bk >= blkCount - numLong ? 1 : 0);
      var blkData = dataCw.slice(off, off + blen);
      off += blen;
      blocks.push(blkData);
      ecs.push(rsEc(blkData));
    }
    var cw = [];
    var maxLen = shortLen + (numLong ? 1 : 0);
    for (i = 0; i < maxLen; i++) for (bk = 0; bk < blkCount; bk++) if (i < blocks[bk].length) cw.push(blocks[bk][i]);
    for (i = 0; i < ecLen; i++) for (bk = 0; bk < blkCount; bk++) cw.push(ecs[bk][i]);

    // matrix
    var size = ver * 4 + 17;
    var mat = [], func = [];
    for (var r = 0; r < size; r++) {
      mat.push([]); func.push([]);
      for (var c = 0; c < size; c++) { mat[r].push(0); func[r].push(false); }
    }
    function setF(rr, cc, val) {
      if (rr < 0 || cc < 0 || rr >= size || cc >= size) return;
      mat[rr][cc] = val ? 1 : 0; func[rr][cc] = true;
    }
    // finder patterns + separators
    var fpos = [[0, 0], [0, size - 7], [size - 7, 0]];
    for (var f = 0; f < 3; f++) {
      for (r = -1; r <= 7; r++) for (c = -1; c <= 7; c++) {
        var dark = (r >= 0 && r <= 6 && (c === 0 || c === 6)) || (c >= 0 && c <= 6 && (r === 0 || r === 6)) || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        setF(fpos[f][0] + r, fpos[f][1] + c, dark);
      }
    }
    // timing
    for (r = 8; r < size - 8; r++) { setF(r, 6, r % 2 === 0); setF(6, r, r % 2 === 0); }
    // alignment
    if (ver >= 2) {
      var posCount = Math.floor(ver / 7) + 2;
      var intervals = Math.ceil((size - 13) / (2 * posCount - 2)) * 2;
      var coords = [size - 7];
      for (i = 1; i < posCount - 1; i++) coords[i] = coords[i - 1] - intervals;
      coords.push(6); coords.reverse();
      for (i = 0; i < coords.length; i++) for (j = 0; j < coords.length; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === coords.length - 1) || (i === coords.length - 1 && j === 0)) continue;
        for (r = -2; r <= 2; r++) for (c = -2; c <= 2; c++) {
          setF(coords[i] + r, coords[j] + c, Math.abs(r) === 2 || Math.abs(c) === 2 || (r === 0 && c === 0));
        }
      }
    }
    // format info (ECC M -> ecBits 0, mask 0)
    function bchDigit(d) { var n = 0; while (d) { n++; d >>>= 1; } return n; }
    var d15 = 0 << 10;
    while (bchDigit(d15) - 11 >= 0) d15 ^= (0x537 << (bchDigit(d15) - 11));
    var fmt = ((0 << 10) | d15) ^ 0x5412;
    for (i = 0; i < 15; i++) {
      var fm = ((fmt >> i) & 1) === 1;
      var vr = i < 6 ? i : (i < 8 ? i + 1 : size - 15 + i);
      setF(vr, 8, fm);
      var hc = i < 8 ? size - i - 1 : (i === 8 ? 7 : 14 - i);
      setF(8, hc, fm);
    }
    setF(size - 8, 8, true);
    // version info
    if (ver >= 7) {
      var d18 = ver << 12;
      while (bchDigit(d18) - 13 >= 0) d18 ^= (0x1F25 << (bchDigit(d18) - 13));
      var vbits = (ver << 12) | d18;
      for (i = 0; i < 18; i++) {
        var vm = ((vbits >> i) & 1) === 1;
        var r1 = Math.floor(i / 3), c1 = size - 11 + (i % 3);
        setF(r1, c1, vm);
        setF(c1, r1, vm);
      }
    }
    // data placement (zigzag) + mask 0
    var byteIdx = 0, bitIdx = 7, inc = -1, row = size - 1;
    for (var col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      while (true) {
        for (var cc = 0; cc < 2; cc++) {
          var rr = row, cx = col - cc;
          if (!func[rr][cx]) {
            var bit = 0;
            if (byteIdx < cw.length) bit = (cw[byteIdx] >>> bitIdx) & 1;
            bitIdx--;
            if (bitIdx === -1) { byteIdx++; bitIdx = 7; }
            if (((rr + cx) % 2) === 0) bit ^= 1;
            mat[rr][cx] = bit;
          }
        }
        row += inc;
        if (row < 0 || row >= size) { row -= inc; inc = -inc; break; }
      }
    }
    return { version: ver, size: size, matrix: mat };
  }
  function qrSvg(text, opts) {
    opts = opts || {};
    var q = qrEncode(text);
    if (!q) return "";
    var quiet = opts.quiet == null ? 4 : opts.quiet;
    var n = q.size + quiet * 2;
    var d = [];
    for (var r = 0; r < q.size; r++) {
      var c = 0;
      while (c < q.size) {
        if (q.matrix[r][c]) {
          var start = c;
          while (c < q.size && q.matrix[r][c]) c++;
          d.push("M" + (start + quiet) + " " + (r + quiet) + "h" + (c - start) + "v1h-" + (c - start) + "z");
        } else c++;
      }
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + n + " " + n + '" shape-rendering="crispEdges" role="img" aria-label="UPI QR">' +
      '<rect width="' + n + '" height="' + n + '" fill="#fff"/><path d="' + d.join("") + '" fill="#111"/></svg>';
  }
  function upiPlanById(id) {
    var plans = activePlans();
    for (var i = 0; i < plans.length; i++) if (String(plans[i].id) === String(id)) return plans[i];
    return planById(id);
  }
  function upiPayUri(amount) {
    var pa = setting("admin_upi_id", "yourupi@okaxis");
    var pn = setting("admin_upi_name", "E solution.in");
    var num = Number(amount);
    var am = (amount != null && amount !== "" && isFinite(num) && num > 0) ? String(num) : "";
    return "upi://pay?pa=" + encodeURIComponent(pa) + "&pn=" + encodeURIComponent(pn) +
      (am ? "&am=" + encodeURIComponent(am) : "") + "&cu=INR&tn=" + encodeURIComponent("E solution.in Subscription");
  }
  function updatePayQr() {
    var box = $("#payQrBox");
    if (!box) return;
    var sel = $("#paymentPlanSelect");
    var plan = sel ? upiPlanById(sel.value) : null;
    var amt = plan ? plan.price_inr : null;
    var uri = upiPayUri(amt);
    box.innerHTML = qrSvg(uri);
    var planEl = $("#payQrPlan");
    if (planEl) planEl.textContent = plan ? (plan.name_bn || plan.name) + (plan.duration_days ? " · " + durationLabel(plan.duration_days) : "") : "";
    var amtEl = $("#payQrAmount");
    if (amtEl) amtEl.textContent = amt != null && amt !== "" ? money(amt) : "—";
    var open = $("#payQrOpen");
    if (open) open.setAttribute("href", uri);
  }

  function buildPaywallHTML(manage) {
    var u = state.user;
    /* Free mode is ON but this account is blocked (suspended) — no payment UI. */
    if (!manage && freeModeOn() && !isActive()) {
      return '' +
        '<div class="paywall-card">' +
          '<div class="paywall-header">' +
            '<div>' +
              '<span class="status-badge status-suspended" id="subStatusBadge">স্থগিত</span>' +
              '<h2>অ্যাকাউন্ট সাময়িকভাবে স্থগিত</h2>' +
              '<p id="paywallMessage">আপনার অ্যাকাউন্টটি সাময়িকভাবে স্থগিত করা হয়েছে। বিস্তারিত জানতে বা সমাধানের জন্য WhatsApp সাপোর্টে যোগাযোগ করুন।</p>' +
            '</div>' +
            '<div class="paywall-top-actions">' +
              '<button type="button" class="btn" id="refreshAuthBtn">🔄 স্ট্যাটাস রিফ্রেশ</button>' +
            '</div>' +
          '</div>' +
          '<div class="detail-actions">' +
            waSupportBtnHTML("WhatsApp সাপোর্ট") +
            '<button type="button" class="btn" data-policy="faq">❓ সহায়তা / FAQ</button>' +
          '</div>' +
          '<p class="note">⚠️ E solution.in সরকারি অ্যাপ নয়।</p>' +
          policyLinksHTML(true) +
          policyContactHTML(true) +
        '</div>';
    }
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

    var sampleHtml = samplePreviewHTML();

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
            '<div class="upi-qr-wrap">' +
              '<div class="upi-qr-box" id="payQrBox" aria-label="UPI পেমেন্ট QR কোড"></div>' +
              '<div class="upi-qr-side">' +
                '<span class="upi-qr-label">QR স্ক্যান করে পেমেন্ট করুন</span>' +
                '<div class="upi-qr-plan" id="payQrPlan"></div>' +
                '<div class="upi-qr-amt">পরিমাণ: <b id="payQrAmount">—</b></div>' +
                '<a class="btn sm" id="payQrOpen" href="#">📲 UPI অ্যাপে খুলুন</a>' +
                '<small class="muted-text">PhonePe / GPay / Paytm দিয়ে স্ক্যান করুন। টাকা কাটার পর নিচে UTR ও স্ক্রিনশট জমা দিন।</small>' +
              "</div>" +
            "</div>" +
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
        sampleHtml +
        '<div class="section-block">' +
          "<h3>আমার পেমেন্টের ইতিহাস</h3>" +
          '<div id="myPaymentHistory" class="table-wrap">' + historyHTML(state.paymentRequests) + "</div>" +
        "</div>" +
        '<p class="note">⚠️ E solution.in সরকারি অ্যাপ নয়। টেন্ডারের চূড়ান্ত তথ্যের জন্য সর্বদা <a href="https://wbtenders.gov.in/" target="_blank" rel="noopener">wbtenders.gov.in</a> দেখুন। পেমেন্টের পর অ্যাডমিন যাচাই করতে কিছুটা সময় লাগতে পারে।</p>' +
        policyLinksHTML(true) +
        policyContactHTML(true) +
      "</div>";
  }
  function samplePreviewHTML() {
    var list = sampleTenders();
    if (!list.length) return "";
    return '<div class="section-block sample-preview">' +
      '<div class="section-head">' +
        '<h3>👀 নমুনা টেন্ডার প্রিভিউ <span class="sample-flag">ডেমো</span></h3>' +
        '<p>সাবস্ক্রিপশন সক্রিয় হওয়ার আগে নিচের ৩টি নমুনা টেন্ডার দেখে নিন — এগুলো ডেমো ডেটা, আসল নয়। অ্যাডমিন অনুমোদন করলেই আসল সব টেন্ডার আনলক হবে।</p>' +
      "</div>" +
      '<div class="sample-grid">' +
        list.map(function (t) {
          return '<article class="sample-card">' +
            '<div class="card-top"><span class="tag demo-tag">নমুনা / ডেমো</span>' + dueBadge(t.closingDate) + "</div>" +
            "<h4>" + esc(displayTitle(t)) + "</h4>" +
            '<p class="org">' + esc(locLabel(t)) + (t.category ? " · " + esc(t.category) : "") + "</p>" +
            '<div class="meta"><span>শেষ: <b>' + esc(fmtDate(t.closingDate)) + "</b></span>" +
              (t.value != null && t.value !== "" && !isNaN(Number(t.value)) ? "<span>মূল্য: <b>" + money(t.value) + "</b></span>" : "") +
            "</div>" +
            '<button type="button" class="btn primary sm" data-sample-open="' + esc(t.id) + '">নমুনা বিস্তারিত দেখুন →</button>' +
          "</article>";
        }).join("") +
      "</div>" +
    "</div>";
  }
  function policyLinksHTML(center) {
    return '<div class="policy-links' + (center ? " center" : "") + '">' +
      '<button type="button" class="link-btn" data-policy="faq">❓ সচরাচর প্রশ্ন</button>' +
      '<button type="button" class="link-btn" data-policy="refund">💸 রিফান্ড নীতি</button>' +
      '<button type="button" class="link-btn" data-policy="privacy">🔒 প্রাইভেসি পলিসি</button>' +
      '<button type="button" class="link-btn" data-policy="terms">📜 শর্তাবলি</button>' +
    "</div>";
  }
  function policyContactHTML(center) {
    var phone = setting("support_phone", "+91 8918962894");
    var email = setting("support_email", "");
    var parts = [];
    if (phone) parts.push("📞 " + esc(phone));
    if (email) parts.push("✉️ " + esc(email));
    var wa = waSupportBtnHTML("WhatsApp-এ মেসেজ করুন", "link-btn wa-link");
    return (parts.length
      ? '<p class="policy-contact' + (center ? " center" : "") + '"><b>সাপোর্ট:</b> ' + parts.join(" · ") + "</p>"
      : "") +
      (wa ? '<div class="policy-wa' + (center ? " center" : "") + '">' + wa + "</div>" : "");
  }
  var POLICY_TITLES = {
    faq: "❓ সচরাচর প্রশ্ন (FAQ)",
    refund: "💸 রিফান্ড ও বাতিল নীতি",
    privacy: "🔒 প্রাইভেসি পলিসি",
    terms: "📜 ব্যবহারের শর্তাবলি"
  };
  function openPolicy(kind) {
    if (!POLICY_TITLES[kind]) kind = "faq";
    var body = "";
    if (kind === "faq") {
      var qa = [
        ["E solution.in কী?",
          "E solution.in পশ্চিমবঙ্গের সরকারি দপ্তর, পঞ্চায়েত, পৌরসভা ও সংস্থার সক্রিয় টেন্ডার এক জায়গায় বাংলায় দেখায়। এটি একটি বেসরকারি তথ্যসেবা — সরকারি অ্যাপ নয়।"],
        ["টেন্ডারের তথ্য কোথা থেকে আসে?",
          "মূলত wbtenders.gov.in ও tenders.wb.gov.in-এর মতো সরকারি পোর্টাল থেকে স্বয়ংক্রিয়ভাবে সংগ্রহ করা হয়। তবু তারিখ, মূল্য বা শর্ত বদলাতে পারে — বিডের আগে অবশ্যই সরকারি নোটিশ ও পোর্টাল মিলিয়ে নিন।"],
        ["সাবস্ক্রিপশন কীভাবে সক্রিয় হয়?",
          "UPI বা ব্যাংক পেমেন্টের পর UTR ও স্ক্রিনশট জমা দিলে অ্যাডমিন ম্যানুয়ালি যাচাই করে সাবস্ক্রিপশন সক্রিয় করেন। যাচাই হতে কিছুক্ষণ থেকে কয়েক ঘণ্টা লাগতে পারে।"],
        ["পেমেন্টের পরেও সক্রিয় হচ্ছে না?",
          "পেমেন্ট পেজে “🔄 স্ট্যাটাস রিফ্রেশ” চাপুন। কিছুক্ষণ পরেও না হলে সাপোর্ট নম্বরে UTR ও পেমেন্টের সময় জানান।"],
        ["মেয়াদ বাড়ালে (রিনিউ) কী হয়?",
          "চলমান সাবস্ক্রিপশন থাকলে নতুন দিনগুলো আগের মেয়াদ শেষ হওয়ার পর থেকে যোগ হয়। মেয়াদ শেষ হয়ে গেলে পেমেন্ট অনুমোদনের সময় থেকে নতুন মেয়াদ শুরু হয়।"],
        ["একই অ্যাকাউন্ট একাধিক ফোন বা কম্পিউটারে চলবে?",
          "না — একটি আইডি একসাথে শুধু একটি মোবাইলে চলে। অন্য মোবাইলে লগইন করতে চাইলে আগে পুরোনো মোবাইলে লগআউট করুন, অথবা WhatsApp-এ অ্যাডমিনকে জানিয়ে ডিভাইস রিসেট করান। মোবাইল বদলালে পুরোনো মোবাইলে সেশন নিজেই বন্ধ হয়ে যাবে।"],
        ["ডকুমেন্ট ভল্টে কী আপলোড করা যায়?",
          "বিডার ফাইল (সর্বোচ্চ ১০০ MB) এবং ওয়ার্ক অর্ডার বা অন্যান্য নথি (সর্বোচ্চ ৫ MB)। ফাইলগুলো প্রাইভেট স্টোরেজে থাকে — অন্য কাস্টমার দেখতে পারে না।"],
        ["টেন্ডার ভুল বা পুরোনো মনে হলে?",
          "সরকারি পোর্টালে আসল নোটিশ দেখুন এবং সাপোর্টে টেন্ডারের রেফারেন্স নম্বরসহ জানান।"],
        ["সাহায্য পেতে বা পেমেন্টে সমস্যা হলে কী করব?",
          "পেমেন্ট পেজ, পলিসি উইন্ডো বা অ্যাকাউন্ট মেনুতে “WhatsApp সাপোর্ট” বাটনে ক্লিক করে সরাসরি মেসেজ করুন — UTR ও সমস্যার বিবরণ দিলে দ্রুত সমাধান হবে।"],
        ["AI সহকারী আছে কি?",
          "বর্তমানে নেই। ভবিষ্যতে ফ্রি টিয়ার ও দৈনিক সীমা মেনে যোগ করা হতে পারে।"]
      ];
      if (freeModeOn()) {
        qa.unshift(["এখন কি অ্যাপ ব্যবহার করতে টাকা লাগে?",
          "না — এখন লগইন করা সব ইউজারের জন্য সব টেন্ডার সম্পূর্ণ বিনামূল্যে দেখা যাচ্ছে। কোনো পেমেন্ট বা সাবস্ক্রিপশন লাগবে না। ভবিষ্যতে পেমেন্ট চালু হলে অ্যাডমিন প্যানেল থেকে জানানো হবে।"]);
      }
      body = '<p class="policy-lead">নিচের প্রশ্নগুলোতে ক্লিক করলে উত্তর দেখতে পাবেন।</p>' +
        qa.map(function (x) {
          return '<details class="policy-q"><summary>' + esc(x[0]) + "</summary><p>" + esc(x[1]) + "</p></details>";
        }).join("");
    } else if (kind === "refund") {
      body = '<p class="policy-lead">শেষ আপডেট: ২০ ডিসেম্বর ২০২৬</p>' +
        "<h3>টাকা ফেরত (Refund)</h3>" +
        "<ul>" +
          "<li>ডুপ্লিকেট পেমেন্ট, ভুল প্ল্যানে পেমেন্ট বা টেকনিক্যাল সমস্যার কারণে সাবস্ক্রিপশন না পেলে UTR ও লেনদেনের বিবরণসহ সাপোর্টে জানান। যাচাই করে <b>৫–৭ কার্যদিবসের মধ্যে</b> একই UPI/ব্যাংক অ্যাকাউন্টে টাকা ফেরত দেওয়া হবে।</li>" +
          "<li>সাবস্ক্রিপশন সক্রিয় হয়ে যাওয়ার পর ডিজিটাল সেবা চালু হয়ে যায়, তাই সাধারণত টাকা ফেরত নয়। তবে সেবা প্রযুক্তিগত কারণে কাজ না করলে যাচাই করে মেয়াদ বাড়ানো বা সমন্বয় করা হবে।</li>" +
          "<li>ভুল UPI আইডি বা অন্য কারও অ্যাকাউন্টে পাঠানো টাকার জন্য E solution.in দায়ী থাকবে না; তবে তথ্য দিলে উদ্ধারের চেষ্টা করা হবে।</li>" +
          "<li>মিথ্যা UTR/স্ক্রিনশট বা প্রতারণার চেষ্টা ধরা পড়লে পেমেন্ট বাতিল ও অ্যাকাউন্ট স্থগিত করা হতে পারে।</li>" +
        "</ul>" +
        "<h3>রিফান্ড চাইতে কী পাঠাবেন?</h3>" +
        "<p>UTR, পেমেন্টের তারিখ, পরিমাণ ও স্ক্রিনশট (থাকলে) সাপোর্টে পাঠান। আবেদন যাচাই করে ফলাফল জানানো হবে।</p>";
    } else if (kind === "privacy") {
      body = '<p class="policy-lead">শেষ আপডেট: ২০ ডিসেম্বর ২০২৬</p>' +
        "<h3>আমরা কী তথ্য নিই</h3>" +
        "<ul>" +
          "<li>নাম, মোবাইল নম্বর, ইমেইল, ফার্ম/কোম্পানির নাম ও পাসওয়ার্ড (পাসওয়ার্ড এনক্রিপ্টেড অবস্থায় Supabase Auth-এ থাকে, আমরা দেখতে পাই না)।</li>" +
          "<li>পেমেন্টের UTR, মাধ্যম, নোট ও স্ক্রিনশট — সাবস্ক্রিপশন যাচাইয়ের জন্য।</li>" +
          "<li>আপনার আপলোড করা বিডার ফাইল, ওয়ার্ক অর্ডার বা অন্যান্য নথি — ডকুমেন্ট ভল্ট সেবার জন্য।</li>" +
          "<li>সেভ করা টেন্ডার, পছন্দের এলাকা ও অ্যালার্ট সেটিংস — আপনার ডিভাইসের localStorage-এ থাকে।</li>" +
        "</ul>" +
        "<h3>তথ্য কীভাবে ব্যবহার হয়</h3>" +
        "<ul>" +
          "<li>লগইন, সাবস্ক্রিপশন যাচাই, ডকুমেন্ট ভল্ট ও টেন্ডার অ্যালার্ট চালানোর জন্য।</li>" +
          "<li>আপনার ব্যক্তিগত তথ্য বা ডকুমেন্ট কোনো তৃতীয় পক্ষের কাছে বিক্রি বা ভাড়া দেওয়া হয় না।</li>" +
        "</ul>" +
        "<h3>তথ্য কোথায় রাখা হয়</h3>" +
        "<ul>" +
          "<li>Supabase-এর নিরাপদ ডেটাবেস ও প্রাইভেট স্টোরেজে; Row Level Security (RLS) দিয়ে সুরক্ষিত।</li>" +
          "<li>পেমেন্ট স্ক্রিনশট ও ডকুমেন্ট শুধু আপনি ও অ্যাডমিন দেখতে পারেন — পাবলিক নয়, সরাসরি লিংক কারও সাথে শেয়ার হয় না।</li>" +
          "<li>ব্রাউজারের নোটিফিকেশন শুধু আপনার অনুমতি নিয়ে চালু হয়; কোনো বিজ্ঞাপন ট্র্যাকার নেই।</li>" +
        "</ul>" +
        "<h3>মুছে ফেলা ও সংরক্ষণ</h3>" +
        "<ul>" +
          "<li>ডকুমেন্ট ভল্ট থেকে যেকোনো সময় নিজের ফাইল মুছে ফেলতে পারবেন।</li>" +
          "<li>অ্যাকাউন্ট ও ব্যক্তিগত তথ্য মুছতে চাইলে সাপোর্টে যোগাযোগ করুন। পেমেন্ট ও হিসাবের রেকর্ড আইনি বা বিবাদ নিষ্পত্তির প্রয়োজনে কিছুদিন সংরক্ষণ করা হতে পারে।</li>" +
        "</ul>" +
        "<p>এই সেবা ১৮ বছরের কম বয়সীদের জন্য নয়। নীতি বদলালে এই পেজে জানানো হবে।</p>";
    } else {
      body = '<p class="policy-lead">শেষ আপডেট: ২০ ডিসেম্বর ২০২৬</p>' +
        "<h3>সেবার ধরন</h3>" +
        "<p>E solution.in একটি বেসরকারি টেন্ডার তথ্যসেবা ও PWA অ্যাপ। এটি কোনো সরকারি সংস্থা, দপ্তর বা পোর্টালের সঙ্গে সম্পর্কিত বা তাদের প্রতিনিধি নয়। সরকারি তথ্যের জন্য সর্বদা সংশ্লিষ্ট সরকারি পোর্টাল দেখুন।</p>" +
        "<h3>তথ্যের নির্ভুলতা</h3>" +
        "<ul>" +
          "<li>টেন্ডারের তথ্য সরকারি পোর্টাল থেকে স্বয়ংক্রিয়ভাবে সংগ্রহ করা হয়; ভুল, দেরি, অসম্পূর্ণ বা পুরোনো তথ্য থাকতে পারে।</li>" +
          "<li>বিড করার আগে মূল নোটিশ, তারিখ, EMD, যোগ্যতা ও শর্ত সরকারি পোর্টালে যাচাই করা আপনার দায়িত্ব। E solution.in কোনো টেন্ডার বা পেমেন্টের ফলাফলের দায় নেয় না।</li>" +
        "</ul>" +
        "<h3>সাবস্ক্রিপশন ও অ্যাকাউন্ট</h3>" +
        "<ul>" +
          "<li>সাবস্ক্রিপশন ম্যানুয়াল যাচাইয়ের পর সক্রিয় হয়; প্ল্যানের মূল্য ও মেয়াদ সাইটে দেখানো অনুযায়ী।</li>" +
          "<li>একটি অ্যাকাউন্ট শুধু আপনি ব্যবহার করবেন; লগইন শেয়ার, স্ক্র্যাপিং, অটোমেটেড অপব্যবহার বা সেবার ক্ষতি নিষিদ্ধ।</li>" +
          "<li>নিয়ম ভাঙলে, মিথ্যা পেমেন্ট তথ্য দিলে বা অপব্যবহার করলে অ্যাকাউন্ট স্থগিত বা বাতিল করা হতে পারে।</li>" +
        "</ul>" +
        "<h3>ডকুমেন্ট ভল্ট</h3>" +
        "<ul>" +
          "<li>আপলোড করা ফাইল আপনার নিজের বৈধ নথি হতে হবে; অবৈধ, ম্যালওয়্যারযুক্ত বা অন্যের গোপন তথ্যসম্বলিত ফাইল নয়।</li>" +
          "<li>ফাইলের আকারের সীমা (বিডার ফাইল ১০০ MB, অন্যান্য ৫ MB) মানতে হবে।</li>" +
        "</ul>" +
        "<h3>দায়সীমা ও আইন</h3>" +
        "<ul>" +
          "<li>সেবা বন্ধ, বিলম্ব, ডেটা হারানো বা সিদ্ধান্তের কারণে পরোক্ষ ক্ষতির জন্য E solution.in দায়ী থাকবে না; আমাদের সর্বোচ্চ দায় আপনার পরিশোধিত ফি-এর সমান।</li>" +
          "<li>এই শর্তাবলি ভারতের আইন অনুযায়ী পরিচালিত ও ব্যাখ্যাত হবে; বিরোধ পশ্চিমবঙ্গের উপযুক্ত আদালতের এখতিয়ারে থাকবে।</li>" +
        "</ul>" +
        "<p>শর্তাবলি বা নীতি যেকোনো সময় আপডেট হতে পারে; গুরুত্বপূর্ণ পরিবর্তন এই সাইটে জানানো হবে।</p>";
    }
    $("#sheet").innerHTML = '' +
      '<div class="sheet-head">' +
        '<div class="sheet-title-wrap"><h2 id="mTitle">' + esc(POLICY_TITLES[kind]) + "</h2></div>" +
        '<button class="close" type="button" data-close aria-label="বন্ধ">✕</button>' +
      "</div>" +
      '<div class="policy-body">' + body + "</div>" +
      policyContactHTML() +
      policyLinksHTML(false) +
      '<div class="detail-actions"><button class="btn primary" type="button" data-close>ঠিক আছে</button></div>';
    openModal();
  }
  function bindPaywallCopy() {
    var planSel = $("#paymentPlanSelect");
    if (planSel) {
      planSel.addEventListener("change", updatePayQr);
      updatePayQr();
    }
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
    var freeOnly = !admin && !isPaidActive();
    var days = daysLeft(u.subscription_end);
    var pct = 0;
    if (!admin && !freeOnly && u.subscription_start && u.subscription_end) {
      var s = Date.parse(u.subscription_start), e = Date.parse(u.subscription_end), n = Date.now();
      if (!isNaN(s) && !isNaN(e) && e > s) pct = Math.max(0, Math.min(100, Math.round(((n - s) / (e - s)) * 100)));
    }
    var badgeText = admin ? "অ্যাডমিন অ্যাক্সেস" : (freeOnly ? "ফ্রি অ্যাক্সেস সক্রিয়" : "সাবস্ক্রিপশন সক্রিয়");
    var planLine = admin ? "সব টেন্ডার ও অ্যাডমিন প্যানেল"
      : (freeOnly ? "সব টেন্ডার বিনামূল্যে" : (plan ? (plan.name_bn || plan.name) : "প্ল্যান"));
    var expiryHTML = admin
      ? '<div class="account-expiry"><small>মেয়াদ</small><b>আনলিমিটেড</b></div>'
      : (freeOnly
        ? '<div class="account-expiry"><small>অ্যাক্সেস</small><b>ফ্রি (লগইন)</b></div>'
        : '<div class="account-expiry"><small>মেয়াদ শেষ</small><b>' + esc(fmtDate(u.subscription_end)) + "</b></div>");
    var periodHTML = admin ? ""
      : (freeOnly
        ? '<p class="muted-text" style="margin:6px 0 0">এখন লগইন করা সব ইউজারের জন্য সব টেন্ডার বিনামূল্যে দেখা যাচ্ছে — কোনো পেমেন্ট লাগছে না।</p>'
        : '<div class="sub-progress"><div style="width:' + pct + '%"></div></div>' +
          '<p class="muted-text" style="margin:6px 0 0">বাকি ' + Math.max(0, days == null ? 0 : days) + " দিন · শুরু " + esc(fmtDate(u.subscription_start)) + "</p>");
    var payButtons = freeOnly ? "" :
      '<button type="button" class="btn" data-account-upload="1">📎 পেমেন্ট স্ক্রিনশট আপলোড</button>' +
      '<button type="button" class="btn" data-account-renew="1">💳 প্ল্যান রিনিউ / পেমেন্ট</button>';
    return '' +
      '<div class="sheet-head">' +
        '<div><h2 id="mTitle">আমার অ্যাকাউন্ট</h2><p class="muted-text" style="margin:2px 0 0">' + esc(u.name || "") + " · " + esc(u.email || "") + "</p></div>" +
        '<button class="close" type="button" data-close aria-label="বন্ধ">✕</button>' +
      "</div>" +
      '<div class="account-status' + (freeOnly ? " free-account" : "") + '">' +
        '<div><span class="status-badge status-active">' + badgeText + "</span>" +
          '<div class="account-plan">' + esc(planLine) + "</div></div>" +
        expiryHTML +
      "</div>" +
      periodHTML +
      '<div class="detail-grid">' +
        '<div class="box"><small>নাম</small><b>' + esc(u.name || "—") + "</b></div>" +
        '<div class="box"><small>মোবাইল</small><b>' + esc(u.phone || "—") + "</b></div>" +
        '<div class="box"><small>ফার্ম / কোম্পানি</small><b>' + esc(u.company_name || "—") + "</b></div>" +
        '<div class="box"><small>ইমেইল</small><b>' + esc(u.email || "—") + "</b></div>" +
        (admin ? "" : '<div class="box"><small>🔒 বাঁধা ডিভাইস</small><b>' + esc(u.device_label || "এই মোবাইল") + "</b></div>") +
      "</div>" +
      '<div class="detail-actions">' +
        (admin ? '<a class="btn primary" href="admin.html">⚙️ অ্যাডমিন প্যানেল</a>' : "") +
        '<button type="button" class="btn primary" data-account-docs="1">📁 বিডার ফাইল / ওয়ার্ক অর্ডার আপলোড</button>' +
        payButtons +
        '<button type="button" class="btn" data-account-password="1">🔑 পাসওয়ার্ড বদলান</button>' +
        '<button type="button" class="btn" data-account-refresh="1">🔄 স্ট্যাটাস রিফ্রেশ</button>' +
        '<button type="button" class="btn" data-policy="faq">❓ সহায়তা / FAQ</button>' +
        waSupportBtnHTML("WhatsApp সাপোর্ট") +
        '<button type="button" class="btn" data-share-app="1">📲 অ্যাপ শেয়ার / ইনস্টল লিংক</button>' +
      "</div>" +
      (state.paymentRequests && state.paymentRequests.length
        ? '<div class="section-block"><h3 style="font-size:14px;margin:0 0 8px">সাম্প্রতিক পেমেন্ট</h3><div class="table-wrap">' + historyHTML(state.paymentRequests.slice(0, 5)) + "</div></div>"
        : "") +
      (admin ? "" : '<p class="device-lock-note">🔒 এই আইডি একটি মোবাইলে বাঁধা। অন্য মোবাইলে লগইন করা যাবে না। মোবাইল বদলালে আগে পুরোনো মোবাইলে লগআউট করুন, না হলে অ্যাডমিনকে ডিভাইস রিসেট করতে বলুন।</p>') +
      (freeOnly
        ? '<p class="note">🎁 ফ্রি মোড চালু আছে — লগইন থাকলেই সব টেন্ডার দেখতে পাবেন। ভবিষ্যতে পেমেন্ট চালু হলে এই অ্যাকাউন্ট থেকেই প্ল্যান নেওয়া যাবে।</p>'
        : '<p class="note">মেয়াদ শেষ হওয়ার আগে রিনিউ করলে নতুন দিনগুলো আগের মেয়াদের শেষ থেকে যোগ হবে।</p>');
  }
  function openAccount() {
    if (!state.user || !isActive()) return;
    $("#sheet").innerHTML = accountHTML();
    $("#mTitle").setAttribute("aria-label", "আমার অ্যাকাউন্ট");
    openModal();
  }

  /* ---------- password change / forgot / recovery ---------- */
  function openChangePassword() {
    var email = (state.user && state.user.email) || "";
    $("#sheet").innerHTML = '' +
      '<div class="sheet-head">' +
        '<div><h2 id="mTitle">🔑 পাসওয়ার্ড বদলান</h2>' +
          '<p class="sheet-sub">' + esc(email) + ' — নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের দিন।</p></div>' +
        '<button class="close" type="button" data-close aria-label="বন্ধ">✕</button>' +
      "</div>" +
      '<form id="changePasswordForm" class="stack-form">' +
        '<label>বর্তমান পাসওয়ার্ড *<input type="password" name="current_password" required autocomplete="current-password" placeholder="আগের পাসওয়ার্ড"></label>' +
        '<label>নতুন পাসওয়ার্ড *<input type="password" name="new_password" required minlength="6" maxlength="72" autocomplete="new-password" placeholder="নতুন পাসওয়ার্ড"></label>' +
        '<label>নতুন পাসওয়ার্ড আবার লিখুন *<input type="password" name="confirm_password" required minlength="6" maxlength="72" autocomplete="new-password" placeholder="আবার লিখুন"></label>' +
        '<div class="detail-actions">' +
          '<button type="submit" class="btn primary">💾 পাসওয়ার্ড বদলান</button>' +
          '<button type="button" class="btn" data-close>বাতিল</button>' +
        "</div>" +
      "</form>";
    openModal();
  }
  function submitChangePassword(form) {
    if (!state.user) return;
    var fd = new FormData(form);
    var cur = String(fd.get("current_password") || "");
    var np = String(fd.get("new_password") || "");
    var cp = String(fd.get("confirm_password") || "");
    if (!cur) { toast("বর্তমান পাসওয়ার্ড দিন।", "error"); return; }
    if (np.length < 6) { toast("নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।", "error"); return; }
    if (np.length > 72) { toast("পাসওয়ার্ড ৭২ অক্ষরের মধ্যে হতে হবে।", "error"); return; }
    if (np !== cp) { toast("দুটি নতুন পাসওয়ার্ড মিলছে না।", "error"); return; }
    if (np === cur) { toast("নতুন পাসওয়ার্ড আগেরটির থেকে আলাদা দিন।", "error"); return; }
    var btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "বদলানো হচ্ছে…");
    Cloud.verifyPassword(state.user.email, cur).then(function () {
      return Cloud.updatePassword(np);
    }).then(function () {
      closeModal();
      toast("পাসওয়ার্ড বদলানো হয়েছে ✅ পরের বার নতুন পাসওয়ার্ড দিয়ে লগইন করবেন।", "success");
    }).catch(function (err) {
      if (handleAuthLoss(err)) return;
      toast(Cloud.errorMessage(err), "error");
      setBusy(btn, false);
    });
  }
  function openForgotPassword(prefill) {
    $("#sheet").innerHTML = '' +
      '<div class="sheet-head">' +
        '<div><h2 id="mTitle">🔐 পাসওয়ার্ড ভুলে গেছেন?</h2>' +
          '<p class="sheet-sub">আপনার ইমেইলে একটি রিসেট লিংক পাঠানো হবে — লিংক খুলে নতুন পাসওয়ার্ড বসাতে পারবেন।</p></div>' +
        '<button class="close" type="button" data-close aria-label="বন্ধ">✕</button>' +
      "</div>" +
      '<form id="forgotPasswordForm" class="stack-form">' +
        '<label>ইমেইল আইডি *<input type="email" name="email" required autocomplete="email" value="' + esc(prefill || "") + '" placeholder="যে ইমেইলে অ্যাকাউন্ট খুলেছেন"></label>' +
        '<div class="detail-actions">' +
          '<button type="submit" class="btn primary">📧 রিসেট লিংক পাঠান</button>' +
          '<button type="button" class="btn" data-close>বাতিল</button>' +
        "</div>" +
      "</form>" +
      '<p class="note">ইমেইল না এলে Spam / Promotion ফোল্ডার দেখুন। তবু না এলে অ্যাডমিনকে বলুন — অ্যাডমিন প্যানেল থেকে পাসওয়ার্ড রিসেট করে দেওয়া যাবে।</p>';
    openModal();
    var inp = $("#forgotPasswordForm input[name=email]");
    if (inp) { try { inp.focus(); if (prefill) inp.select(); } catch (e) {} }
  }
  function submitForgotPassword(form) {
    var email = String((new FormData(form)).get("email") || "").trim();
    if (!email || !/^\S+@\S+\.\S+$/.test(email)) { toast("সঠিক ইমেইল আইডি লিখুন।", "error"); return; }
    var btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "পাঠানো হচ্ছে…");
    Cloud.requestPasswordReset(email, APP_URL).then(function () {
      closeModal();
      var em = $("#loginForm") ? $("#loginForm").querySelector('input[name="email"]') : null;
      if (em) em.value = email;
      toast("রিসেট লিংক পাঠানো হয়েছে ✅ ইমেইল (ও Spam ফোল্ডার) দেখুন, লিংক খুলে নতুন পাসওয়ার্ড দিন।", "success");
    }).catch(function (err) {
      toast(Cloud.errorMessage(err), "error");
      setBusy(btn, false);
    });
  }
  function openResetPasswordModal() {
    state.pendingRecovery = true;
    $("#sheet").innerHTML = '' +
      '<div class="sheet-head">' +
        '<div><h2 id="mTitle">🔐 নতুন পাসওয়ার্ড বসান</h2>' +
          '<p class="sheet-sub">ইমেইলের লিংকটি যাচাই হয়েছে। এখন আপনার নতুন পাসওয়ার্ড লিখুন।</p></div>' +
      "</div>" +
      '<form id="resetPasswordForm" class="stack-form">' +
        '<label>নতুন পাসওয়ার্ড *<input type="password" name="new_password" required minlength="6" maxlength="72" autocomplete="new-password" placeholder="কমপক্ষে ৬ অক্ষর"></label>' +
        '<label>নতুন পাসওয়ার্ড আবার লিখুন *<input type="password" name="confirm_password" required minlength="6" maxlength="72" autocomplete="new-password" placeholder="আবার লিখুন"></label>' +
        '<div class="detail-actions">' +
          '<button type="submit" class="btn primary">💾 পাসওয়ার্ড সেভ করুন</button>' +
        "</div>" +
      "</form>";
    openModal();
    var inp = $("#resetPasswordForm input[name=new_password]");
    if (inp) { try { inp.focus(); } catch (e) {} }
  }
  function submitResetPassword(form) {
    var fd = new FormData(form);
    var np = String(fd.get("new_password") || "");
    var cp = String(fd.get("confirm_password") || "");
    if (np.length < 6) { toast("পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।", "error"); return; }
    if (np.length > 72) { toast("পাসওয়ার্ড ৭২ অক্ষরের মধ্যে হতে হবে।", "error"); return; }
    if (np !== cp) { toast("দুটি পাসওয়ার্ড মিলছে না।", "error"); return; }
    var btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "সেভ হচ্ছে…");
    var email = "";
    Cloud.updatePassword(np).then(function (data) {
      email = (data && (data.email || (data.user && data.user.email))) || "";
      return Cloud.revokeSession();
    }).then(function () {
      state.pendingRecovery = false;
      state.user = null;
      closeModal();
      route();
      if (email && $("#loginForm")) {
        var em = $("#loginForm").querySelector('input[name="email"]');
        if (em) em.value = email;
      }
      toast("পাসওয়ার্ড বদলানো হয়েছে ✅ এখন নতুন পাসওয়ার্ড দিয়ে লগইন করুন।", "success");
    }).catch(function (err) {
      toast(Cloud.errorMessage(err) || "লিংকটির মেয়াদ শেষ — আবার পাসওয়ার্ড ভুলে গেছেন? চাপুন।", "error");
      setBusy(btn, false);
    });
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

  /* ---------- share: WhatsApp + calendar (.ics reminder) ---------- */
  function waMessage(t) {
    var lines = [];
    var head = displayTitle(t);
    var scheme = schemeName(t);
    lines.push("📌 " + (head || "সরকারি টেন্ডার"));
    if (scheme && compactText(scheme) !== compactText(head)) lines.push("🛠️ কাজ: " + scheme);
    if (t.org) lines.push("🏢 " + String(t.org).split("||")[0].trim());
    lines.push("📍 " + locLabel(t));
    lines.push("⏳ শেষ তারিখ: " + fmtDate(t.closingDate));
    if (t.value != null && t.value !== "" && !isNaN(Number(t.value))) lines.push("💰 টেন্ডার মূল্য: " + money(t.value));
    var waOid = tenderOfficialId(t);
    if (waOid) lines.push("🆔 টেন্ডার আইডি: " + waOid);
    if (t.refNo) lines.push("🔎 রেফ: " + t.refNo);
    lines.push("🔗 " + officialLinkFor(t));
    lines.push("📲 আরও টেন্ডার দেখুন: " + APP_URL);
    lines.push("— E solution.in (সরকারি অ্যাপ নয়)");
    return lines.join("\n");
  }
  function shareWhatsApp(id) {
    var t = findTender(id);
    if (!t) return;
    var url = "https://wa.me/?text=" + encodeURIComponent(waMessage(t));
    window.open(url, "_blank", "noopener");
  }

  function icsEsc(s) {
    return String(s == null ? "" : s)
      .replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n")
      .replace(/,/g, "\\,").replace(/;/g, "\\;");
  }
  function icsFold(line) {
    line = String(line || "");
    var enc = window.TextEncoder ? new TextEncoder() : null;
    var out = [], cur = "", curLen = 0;
    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);
      var b = enc ? enc.encode(ch).length : 1;
      if (curLen + b > 73 && cur.length) {
        out.push(cur);
        cur = " " + ch;
        curLen = 1 + b;
      } else {
        cur += ch;
        curLen += b;
      }
    }
    if (cur) out.push(cur);
    return out.join("\r\n");
  }
  function icsUtc(d) {
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + "T" +
      p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + "Z";
  }
  function icsDateOnly(d) {
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate());
  }
  function buildTenderIcs(t) {
    var raw = t.closingDate;
    var isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(String(raw || ""));
    var closing = new Date(raw);
    if (isNaN(closing.getTime())) return "";
    var desc = [];
    var head = displayTitle(t) || "সরকারি টেন্ডার";
    var scheme = schemeName(t);
    if (t.org) desc.push("দপ্তর / সংস্থা: " + String(t.org).split("||")[0].trim());
    if (scheme) desc.push("কাজের নাম / স্কিম: " + scheme);
    var icsOid = tenderOfficialId(t);
    if (icsOid) desc.push("টেন্ডার আইডি: " + icsOid);
    if (t.refNo) desc.push("রেফারেন্স নং: " + t.refNo);
    if (t.value != null && t.value !== "" && !isNaN(Number(t.value))) desc.push("টেন্ডার মূল্য: " + money(t.value));
    desc.push("এলাকা: " + locLabel(t));
    var icsLink = officialLinkFor(t);
    if (icsLink) desc.push("সোর্স: " + icsLink);
    desc.push("আরও টেন্ডার দেখুন: " + APP_URL);
    desc.push("E solution.in — সরকারি অ্যাপ নয়, তথ্য যাচাই করে বিড করুন।");
    var now = new Date();
    var lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//E solution.in//Tender Reminder//BN",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "BEGIN:VEVENT",
      "UID:" + icsEsc(String(t.id || Date.now())) + "@esolution.in",
      "DTSTAMP:" + icsUtc(now)
    ];
    if (isDateOnly) {
      var next = new Date(closing.getFullYear(), closing.getMonth(), closing.getDate() + 1);
      lines.push("DTSTART;VALUE=DATE:" + icsDateOnly(closing));
      lines.push("DTEND;VALUE=DATE:" + icsDateOnly(next));
    } else {
      var start = new Date(closing.getTime() - 30 * 60000);
      lines.push("DTSTART:" + icsUtc(start));
      lines.push("DTEND:" + icsUtc(closing));
    }
    lines.push("SUMMARY:" + icsEsc("টেন্ডার জমা দেওয়ার শেষ: " + head));
    lines.push("DESCRIPTION:" + icsEsc(desc.join("\n")));
    if (icsLink) lines.push("URL:" + String(icsLink).replace(/[\r\n]/g, ""));
    lines.push("BEGIN:VALARM");
    lines.push("TRIGGER:-P1D");
    lines.push("ACTION:DISPLAY");
    lines.push("DESCRIPTION:" + icsEsc("আগামীকাল টেন্ডার জমা দেওয়ার শেষ তারিখ: " + head));
    lines.push("END:VALARM");
    if (!isDateOnly) {
      lines.push("BEGIN:VALARM");
      lines.push("TRIGGER:-PT2H");
      lines.push("ACTION:DISPLAY");
      lines.push("DESCRIPTION:" + icsEsc("আর ২ ঘণ্টায় টেন্ডার জমা দেওয়ার শেষ সময়: " + head));
      lines.push("END:VALARM");
    }
    lines.push("END:VEVENT");
    lines.push("END:VCALENDAR");
    return lines.map(icsFold).join("\r\n") + "\r\n";
  }
  function downloadTenderIcs(t) {
    if (!t) return;
    var ics = buildTenderIcs(t);
    if (!ics) { toast("শেষ তারিখ পাওয়া যায়নি — ক্যালেন্ডারে যোগ করা গেল না।", "error"); return; }
    var blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "tender-reminder-" + String(t.id || "es").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) + ".ics";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) {} }, 5000);
    toast("📅 ক্যালেন্ডার ফাইল (.ics) ডাউনলোড হয়েছে — খুলে ইভেন্ট সেভ করুন ✅", "success");
  }

  /* ---------- smart dashboard + alerts ---------- */
  function scopeLabel() {
    if (state.district === "all") return "সব জেলা";
    if (state.district === "statewide") return "রাজ্যব্যাপী / অন্যান্য";
    return districtBn(state.district) || state.district;
  }
  function inDistrictScope(t, scope) {
    if (scope === "all") return true;
    if (scope === "statewide") return districtOf(t) === "";
    return districtOf(t) === scope;
  }
  function fmtCompactMoney(n) {
    n = Number(n) || 0;
    if (n >= 1e7) return "₹" + (n / 1e7).toLocaleString("en-IN", { maximumFractionDigits: 1 }) + " কোটি";
    if (n >= 1e5) return "₹" + (n / 1e5).toLocaleString("en-IN", { maximumFractionDigits: 1 }) + " লক্ষ";
    return money(n);
  }
  function fmtNum(n) { return Number(n || 0).toLocaleString("en-IN"); }
  function alertsSupported() { return !!(window.isSecureContext && "Notification" in window); }
  function alertStatusText() {
    if (!alertsSupported()) return "🔒 সাইট এখনো HTTP-তে চলছে — HTTPS চালু হলেই নতুন টেন্ডার ও ডেডলাইন অ্যালার্ট চালানো যাবে।";
    if (Notification.permission === "denied") return "ব্রাউজারে নোটিফিকেশন ব্লক করা আছে — ঠিকানা বারের সাইট সেটিংস থেকে অনুমতি দিন।";
    if (alerts.enabled && Notification.permission === "granted") return "চালু আছে ✅ সেভ করা সার্চ বা আপনার জেলা/এলাকায় নতুন টেন্ডার এলে, আর সেভ করা টেন্ডারের শেষ তারিখ ঘনিয়ে এলে জানাবে (অ্যাপ চালু থাকলে)।";
    return "নতুন টেন্ডার (সেভ করা সার্চ/এলাকা অনুযায়ী) ও সেভ করা টেন্ডারের শেষ তারিখের রিমাইন্ডার পেতে চালু করুন — ব্রাউজারের অনুমতি লাগবে।";
  }
  function alertBtnLabel() {
    if (!alertsSupported()) return "🔒 অ্যালার্ট চালু করুন";
    if (alerts.enabled && Notification.permission === "granted") return "🔕 বন্ধ করুন";
    return "🔔 অ্যালার্ট চালু করুন";
  }
  function renderDashboard() {
    var el = $("#dashboard");
    if (!el) return;
    var all = state.tenders || [];
    var scope = state.district;
    var now = Date.now(), weekAgo = now - 7 * 86400000;
    var active = 0, soon = 0, week = 0, knownVal = 0, totalVal = 0;
    var upcoming = [];
    all.forEach(function (t) {
      if (!inDistrictScope(t, scope)) return;
      var d = daysLeft(t.closingDate);
      if (d != null && d >= 0) {
        active++;
        if (d <= 7) soon++;
        if (t.value != null && t.value !== "" && !isNaN(Number(t.value))) {
          knownVal++;
          totalVal += Number(t.value);
        }
        upcoming.push({ t: t, d: d });
      }
      var pub = Date.parse(t.publishDate || t.addedAt || "");
      if (!isNaN(pub) && pub >= weekAgo && pub <= now + 86400000) week++;
    });
    upcoming.sort(function (a, b) { return new Date(a.t.closingDate || 0) - new Date(b.t.closingDate || 0); });

    // Saved tenders closing within 7 days — always visible, no notification permission needed
    var savedSoon = [];
    saved.forEach(function (id) {
      var st = findTender(id);
      if (!st) return;
      var sd = daysLeft(st.closingDate);
      if (sd != null && sd >= 0 && sd <= 7) savedSoon.push({ t: st, d: sd });
    });
    savedSoon.sort(function (a, b) { return new Date(a.t.closingDate || 0) - new Date(b.t.closingDate || 0); });
    var savedHtml = "";
    if (savedSoon.length) {
      savedHtml = '<div class="dash-saved-alert" role="note">' +
        '<div class="dash-saved-head"><span>🔖 <b>সেভ করা টেন্ডারের ডেডলাইন</b></span>' +
          '<span class="dash-saved-count">' + savedSoon.length + "টি আগামী ৭ দিনে শেষ</span></div>" +
        '<div class="dash-deadlines">' +
          savedSoon.slice(0, 5).map(function (x) {
            var st = x.t;
            return '<button type="button" class="dash-due-row saved-due-row" data-dash-open="' + esc(st.id) + '">' +
              '<span class="dash-due-main"><b>' + esc(displayTitle(st)) + "</b><small>শেষ: " + esc(fmtDate(st.closingDate)) + " · " + esc(locLabel(st)) + "</small></span>" +
              dueBadge(st.closingDate) +
            "</button>";
          }).join("") +
          (savedSoon.length > 5 ? '<p class="muted-text" style="margin:4px 2px 0">আরও ' + (savedSoon.length - 5) + "টি সেভ করা টেন্ডার শীঘ্রই শেষ হবে — নিচের তালিকায় দেখুন।</p>" : "") +
        "</div>" +
      "</div>";
    }

    var counts = {};
    all.forEach(function (t) {
      var d = daysLeft(t.closingDate);
      if (d == null || d < 0) return;
      var id = districtOf(t);
      if (!id) return;
      counts[id] = (counts[id] || 0) + 1;
    });
    var distList = Object.keys(counts).map(function (id) {
      return { id: id, name: districtBn(id) || id, count: counts[id] };
    }).sort(function (a, b) { return b.count - a.count || a.name.localeCompare(b.name, "bn"); });
    var maxCount = distList.length ? distList[0].count : 1;
    var showDist = state.dashAllDistricts ? distList : distList.slice(0, 10);
    var barsHtml = showDist.map(function (x) {
      var pct = Math.max(4, Math.round((x.count / maxCount) * 100));
      return '<button type="button" class="dash-bar-row' + (scope === x.id ? " active" : "") + '" data-dash-district="' + esc(x.id) + '" title="' + esc(x.name) + ' জেলার টেন্ডার দেখুন">' +
        '<span class="dash-bar-name">' + esc(x.name) + "</span>" +
        '<span class="dash-bar-track"><i style="width:' + pct + '%"></i></span>' +
        "<b>" + fmtNum(x.count) + "</b>" +
      "</button>";
    }).join("");
    if (distList.length > 10) {
      barsHtml += '<button type="button" class="dash-more" data-dash-more="1">' +
        (state.dashAllDistricts ? "▲ কম দেখান" : "▼ আরও " + (distList.length - 10) + "টি জেলা দেখুন") + "</button>";
    }
    if (!barsHtml) barsHtml = '<p class="muted-text">এখনো কোনো চলমান টেন্ডার নেই।</p>';

    var dueHtml = upcoming.slice(0, 5).map(function (x) {
      var t = x.t;
      return '<button type="button" class="dash-due-row" data-dash-open="' + esc(t.id) + '">' +
        '<span class="dash-due-main"><b>' + esc(displayTitle(t)) + "</b><small>" + esc(locLabel(t)) + " · " + esc(fmtDate(t.closingDate)) + "</small></span>" +
        dueBadge(t.closingDate) +
      "</button>";
    }).join("");
    if (!dueHtml) dueHtml = '<p class="muted-text">এই এলাকায় এখন কোনো চলমান টেন্ডার নেই।</p>';

    var kpis = "" +
      '<div class="dash-kpis">' +
        '<div class="dash-kpi"><small>চলমান টেন্ডার · ' + esc(scopeLabel()) + "</small><b>" + fmtNum(active) + "</b></div>" +
        '<div class="dash-kpi warn"><small>আগামী ৭ দিনে শেষ</small><b>' + fmtNum(soon) + "</b></div>" +
        '<div class="dash-kpi"><small>গত ৭ দিনে প্রকাশিত</small><b>' + fmtNum(week) + "</b></div>" +
        '<div class="dash-kpi"><small>মোট মূল্য' + (knownVal ? " (" + fmtNum(knownVal) + "টিতে)" : "") + "</small><b>" + (totalVal ? fmtCompactMoney(totalVal) : "—") + "</b></div>" +
      "</div>";

    el.innerHTML = "" +
      '<div class="dash-head">' +
        "<div>" +
          '<span class="pill-badge dash-pill">📊 স্মার্ট ড্যাশবোর্ড</span>' +
          "<h3>এক নজরে টেন্ডার পরিস্থিতি</h3>" +
          '<p>এলাকা: <b>' + esc(scopeLabel()) + "</b> · জেলার নামে ক্লিক করলে সেই জেলার টেন্ডার দেখাবে।</p>" +
        "</div>" +
        '<div class="dash-actions">' +
          (!isStandalone() ? '<button type="button" class="btn sm" data-install-app="1">📲 অ্যাপ ইনস্টল</button>' : "") +
          '<button type="button" class="btn sm" data-dash-refresh="1">🔄 রিফ্রেশ</button>' +
        "</div>" +
      "</div>" +
      kpis +
      savedHtml +
      '<div class="dash-grid">' +
        '<div class="dash-panel"><h4>🗺️ জেলাভিত্তিক চলমান টেন্ডার</h4><div class="dash-bars">' + barsHtml + "</div></div>" +
        '<div class="dash-panel"><h4>⏳ শেষ হওয়ার পথে (সবচেয়ে আগে)</h4><div class="dash-deadlines">' + dueHtml + "</div></div>" +
      "</div>" +
      '<div class="dash-panel dash-alert">' +
        "<div><h4>🔔 নতুন টেন্ডার ও ডেডলাইন অ্যালার্ট</h4><p>" + esc(alertStatusText()) + "</p></div>" +
        '<button type="button" class="btn ' + (alerts.enabled && alertsSupported() ? "" : "primary") + ' sm" data-alert-toggle="1">' + alertBtnLabel() + "</button>" +
      "</div>";
  }

  function notifyUser(title, body) {
    if (!alertsSupported() || Notification.permission !== "granted") return;
    var opts = {
      body: body || "",
      icon: "icons/icon-192.png",
      badge: "icons/icon-192.png",
      tag: "es-alert-" + Date.now(),
      data: { url: "./" }
    };
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        navigator.serviceWorker.ready.then(function (reg) { return reg.showNotification(title, opts); }).catch(function () {
          try { new Notification(title, opts); } catch (e) {}
        });
      } else {
        new Notification(title, opts);
      }
    } catch (e) {}
  }
  function finishEnableAlerts(perm) {
    if (perm !== "granted") { toast("নোটিফিকেশনের অনুমতি দেওয়া হয়নি।", "error"); return; }
    alerts.enabled = true;
    alerts.lastCheck = Date.now();
    alerts.deadlineNotified = {};
    writeJSON(STORE_ALERTS, alerts);
    renderDashboard();
    notifyUser("🔔 E solution.in অ্যালার্ট চালু", "নতুন টেন্ডার ও সেভ করা টেন্ডারের ডেডলাইন রিমাইন্ডার এখন চালু আছে।");
    toast("🔔 অ্যালার্ট চালু হয়েছে ✅", "success");
  }
  function toggleAlerts() {
    if (!alertsSupported()) {
      toast("🔒 এই ফিচার HTTPS-এ কাজ করে — সাইট এখনো HTTP-তে চলছে, HTTPS চালু হলেই অ্যালার্ট চালানো যাবে।", "error");
      return;
    }
    if (alerts.enabled && Notification.permission === "granted") {
      alerts.enabled = false;
      writeJSON(STORE_ALERTS, alerts);
      renderDashboard();
      toast("🔕 অ্যালার্ট বন্ধ হয়েছে");
      return;
    }
    if (Notification.permission === "denied") {
      toast("ব্রাউজারে নোটিফিকেশন ব্লক করা আছে — ঠিকানা বারের সাইট সেটিংস থেকে অনুমতি দিন।", "error");
      return;
    }
    var ask = Notification.requestPermission();
    if (ask && typeof ask.then === "function") {
      ask.then(function (perm) { finishEnableAlerts(perm); });
    } else {
      Notification.requestPermission(function (perm) { finishEnableAlerts(perm); });
    }
  }
  function savedSearchMatch(t) {
    for (var i = 0; i < savedSearches.length; i++) {
      if (matchesFilters(t, savedSearches[i])) return savedSearches[i];
    }
    return null;
  }
  /* newTenders: freshly synced rows (null on first load -> use publish-date fallback).
     Saved searches are matched first; the rest fall back to the current district scope. */
  function checkAlerts(newTenders, opts) {
    opts = opts || {};
    var now = Date.now();
    var supported = alerts.enabled && alertsSupported() && Notification.permission === "granted";
    var scope = state.district || "all";
    var fresh = [];
    if (Array.isArray(newTenders)) {
      fresh = newTenders.slice();
    } else {
      var last = Number(alerts.lastCheck) || 0;
      if (!last) {
        if (alerts.enabled) { alerts.lastCheck = now; writeJSON(STORE_ALERTS, alerts); }
        return "";
      }
      (state.tenders || []).forEach(function (t) {
        var ts = Date.parse(t.publishDate || "");
        if (!isNaN(ts) && ts > last && ts <= now + 10 * 60000) fresh.push(t);
      });
    }
    fresh.sort(function (a, b) {
      return new Date(b.publishDate || b.addedAt || 0) - new Date(a.publishDate || a.addedAt || 0);
    });

    var searchGroups = [];
    var bySearch = {};
    var areaItems = [];
    var hasSearches = savedSearches.length > 0;
    fresh.forEach(function (t) {
      var s = savedSearchMatch(t);
      if (s) {
        if (!bySearch[s.id]) { bySearch[s.id] = { search: s, items: [] }; searchGroups.push(bySearch[s.id]); }
        bySearch[s.id].items.push(t);
      } else if (inDistrictScope(t, scope) && (scope !== "all" || !hasSearches)) {
        areaItems.push(t);
      }
    });

    var announceMsg = "";
    if (opts.announce) {
      if (searchGroups.length === 1) {
        announceMsg = '🔔 "' + searchGroups[0].search.name + '" সার্চে ' + searchGroups[0].items.length + "টি নতুন টেন্ডার এসেছে";
      } else if (searchGroups.length > 1) {
        var totalMatched = searchGroups.reduce(function (n, g) { return n + g.items.length; }, 0);
        announceMsg = "🔔 সেভ করা সার্চে " + totalMatched + "টি নতুন টেন্ডার এসেছে (" + searchGroups.length + "টি সার্চ)";
      } else if (fresh.length) {
        announceMsg = "🆕 " + fresh.length + "টি নতুন টেন্ডার যোগ হয়েছে";
      }
      if (announceMsg) toast(announceMsg);
    }

    if (supported) {
      searchGroups.forEach(function (g) {
        var titles = g.items.slice(0, 2).map(displayTitle).join(" · ");
        if (g.items.length > 2) titles += " সহ আরও " + (g.items.length - 2) + "টি";
        notifyUser('🆕 "' + g.search.name + '" — ' + g.items.length + "টি নতুন টেন্ডার", titles.slice(0, 220));
      });
      if (areaItems.length) {
        var areaTitles = areaItems.slice(0, 2).map(displayTitle).join(" · ");
        if (areaItems.length > 2) areaTitles += " সহ আরও " + (areaItems.length - 2) + "টি";
        notifyUser("🆕 " + scopeLabel() + " — " + areaItems.length + "টি নতুন টেন্ডার", areaTitles.slice(0, 220));
      }
    }
    if (!supported) return announceMsg;

    var notified = alerts.deadlineNotified || {};
    saved.forEach(function (id) {
      var t = findTender(id);
      if (!t) return;
      var d = daysLeft(t.closingDate);
      if (d == null || d < 0 || d > 2) return;
      var key = id + "|" + (t.closingDate || "");
      if (notified[key]) return;
      notified[key] = now;
      var when = d === 0 ? "আজই শেষ" : d + " দিন বাকি";
      notifyUser("⏳ সেভ করা টেন্ডারের ডেডলাইন ঘনিয়ে এসেছে", displayTitle(t) + " — শেষ: " + fmtDate(t.closingDate) + " (" + when + ")");
    });
    alerts.deadlineNotified = notified;
    alerts.lastCheck = now;
    writeJSON(STORE_ALERTS, alerts);
    return announceMsg;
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
    renderDashboard();
  }

  var placeIdx = { blocks: {}, gps: {}, munis: {} };

  function idxAdd(map, groupKey, key, name) {
    if (!key) return;
    var bucket = map[groupKey] || (map[groupKey] = {});
    if (!bucket[key]) bucket[key] = { key: key, name: name, count: 0 };
    bucket[key].count++;
    if (!bucket[key].name && name) bucket[key].name = name;
  }
  function buildPlaceIndex() {
    placeIdx = { blocks: {}, gps: {}, munis: {} };
    (state.tenders || []).forEach(function (t) {
      var p = placeInfo(t);
      var d = districtOf(t) || "";
      if (p.blockKey) idxAdd(placeIdx.blocks, d, p.blockKey, p.blockName);
      if (p.gpKey) idxAdd(placeIdx.gps, d + "|" + p.blockKey, p.gpKey, p.gpName);
      if (p.muniKey) idxAdd(placeIdx.munis, d, p.muniKey, p.muniName);
    });
  }
  function idxList(bucket) {
    if (!bucket) return [];
    return Object.keys(bucket).map(function (k) { return bucket[k]; }).sort(function (a, b) {
      return a.name.localeCompare(b.name);
    });
  }
  function districtKey(d) { return d === "statewide" ? "" : d; }

  function renderDistricts() {
    var sel = $("#districtFilter");
    if (!sel) return;
    var html = '<option value="all">সব জেলা</option>';
    (window.DISTRICTS || []).forEach(function (d) {
      html += '<option value="' + esc(d[0]) + '">' + esc(d[1]) + "</option>";
    });
    html += '<option value="statewide">রাজ্যব্যাপী / অন্যান্য</option>';
    sel.innerHTML = html;
    sel.value = state.district;
    if (sel.value !== state.district) { sel.value = "all"; state.district = "all"; }
    sel.classList.toggle("on", sel.value !== "all");
  }

  function fillPlaceSelect(sel, allLabel, items, currentVal, resetFn, keep) {
    if (!sel) return;
    var html = '<option value="all">' + esc(allLabel) + "</option>";
    var found = false;
    items.forEach(function (it) {
      if (it.key === currentVal) found = true;
      html += '<option value="' + esc(it.key) + '">' + esc(it.name) + " (" + it.count + ")</option>";
    });
    if (keep && currentVal !== "all" && !found) {
      sel.innerHTML = html + '<option value="' + esc(currentVal) + '">…</option>';
      sel.value = currentVal;
      sel.disabled = true;
      sel.classList.add("on");
      return;
    }
    sel.innerHTML = html;
    sel.disabled = items.length === 0;
    if (items.length && found) sel.value = currentVal;
    else { sel.value = "all"; if (currentVal !== "all") resetFn("all"); }
    sel.classList.toggle("on", sel.value !== "all");
  }

  /* "আমার এলাকা" — remembered location filter (localStorage) */
  function savedArea() {
    var a = readJSON(STORE_AREA, null);
    if (!a || typeof a !== "object" || !a.district || a.district === "all") return null;
    var ok = a.district === "statewide" || (window.DISTRICTS || []).some(function (d) { return d[0] === a.district; });
    if (!ok) return null;
    return {
      district: String(a.district),
      block: a.block && a.block !== "all" ? String(a.block) : "all",
      panchayat: a.panchayat && a.panchayat !== "all" ? String(a.panchayat) : "all",
      municipality: a.municipality && a.municipality !== "all" ? String(a.municipality) : "all",
      names: a.names && typeof a.names === "object" ? a.names : {}
    };
  }
  function restoreArea() {
    var a = savedArea();
    if (!a) return;
    state.district = a.district;
    state.block = a.block;
    state.panchayat = a.panchayat;
    state.municipality = a.municipality;
    savedAreaMeta = a.names;
  }
  function placeNameFromIdx(map, bucketKey, key, fallback) {
    var bucket = map && map[bucketKey];
    if (bucket && bucket[key] && bucket[key].name) return bucket[key].name;
    return fallback || key;
  }
  function syncArea() {
    var bar = $("#myAreaBar");
    if (state.district === "all") {
      try { localStorage.removeItem(STORE_AREA); } catch (e) {}
      savedAreaMeta = {};
      if (bar) { bar.style.display = "none"; bar.innerHTML = ""; }
      return;
    }
    var dk = districtKey(state.district);
    var prev = savedAreaMeta || {};
    var area = {
      district: state.district,
      block: state.block,
      panchayat: state.panchayat,
      municipality: state.municipality,
      names: {
        district: state.district === "statewide" ? "রাজ্যব্যাপী / অন্যান্য" : (districtBn(state.district) || state.district),
        block: state.block === "all" ? "" : placeNameFromIdx(placeIdx.blocks, dk, state.block, prev.block || state.block),
        panchayat: state.panchayat === "all" ? "" : placeNameFromIdx(placeIdx.gps, dk + "|" + state.block, state.panchayat, prev.panchayat || state.panchayat),
        municipality: state.municipality === "all" ? "" : placeNameFromIdx(placeIdx.munis, dk, state.municipality, prev.municipality || state.municipality)
      }
    };
    writeJSON(STORE_AREA, area);
    savedAreaMeta = area.names;
    if (!bar) return;
    var parts = [area.names.district];
    if (state.block !== "all") parts.push(area.names.block);
    if (state.panchayat !== "all") parts.push(area.names.panchayat);
    if (state.municipality !== "all") parts.push(area.names.municipality);
    bar.innerHTML = '<span class="myarea-txt">⭐ আমার এলাকা: <b>' + esc(parts.join(" · ")) + "</b></span>" +
      '<button type="button" class="btn sm" id="clearAreaBtn" data-clear-area="1">✕ মুছুন</button>';
    bar.style.display = "";
  }
  function clearArea() {
    state.district = "all";
    state.block = "all";
    state.panchayat = "all";
    state.municipality = "all";
    renderPlaceFilters();
    resetList();
    renderDashboard();
  }

  /* cascading filters: district -> block -> panchayat, plus municipality (district-level) */
  function renderPlaceFilters() {
    var dsel = $("#districtFilter");
    if (dsel) {
      if (dsel.value !== state.district) dsel.value = state.district;
      if (dsel.value !== state.district) dsel.value = "all";
      if (dsel.value !== state.district) state.district = "all";
      dsel.classList.toggle("on", dsel.value !== "all");
    }
    var keep = !state.tendersLoaded;
    var dk = districtKey(state.district);
    var blocks = state.district === "all" ? [] : idxList(placeIdx.blocks[dk]);
    fillPlaceSelect($("#blockFilter"), "সব ব্লক", blocks, state.block, function (v) { state.block = v; }, keep);
    var gps = (state.district === "all" || state.block === "all") ? [] : idxList(placeIdx.gps[dk + "|" + state.block]);
    fillPlaceSelect($("#panchayatFilter"), "সব পঞ্চায়েত", gps, state.panchayat, function (v) { state.panchayat = v; }, keep);
    var munis = state.district === "all" ? [] : idxList(placeIdx.munis[dk]);
    fillPlaceSelect($("#municipalityFilter"), "সব পৌরসভা", munis, state.municipality, function (v) { state.municipality = v; }, keep);
    renderDeptFilter();
    syncArea();
  }

  function deptOf(t) {
    return String((t && t.org) || "").split("||")[0].trim();
  }
  function numOrNull(v) {
    if (v === null || v === undefined || v === "") return null;
    var n = Number(v);
    return isNaN(n) ? null : n;
  }
  /* Department filter dropdown (live counts from the loaded tenders). */
  function renderDeptFilter() {
    var sel = $("#deptFilter");
    if (!sel) return;
    var counts = {};
    (state.tenders || []).forEach(function (t) {
      if (!isLiveTender(t)) return;
      var d = deptOf(t);
      if (!d) return;
      counts[d] = (counts[d] || 0) + 1;
    });
    var items = Object.keys(counts).map(function (d) { return { key: d, name: d, count: counts[d] }; })
      .sort(function (a, b) { return b.count - a.count || a.name.localeCompare(b.name); });
    var cur = state.dept || "all";
    var html = '<option value="all">সব দপ্তর</option>';
    var found = false;
    items.forEach(function (it) {
      if (it.key === cur) found = true;
      var label = it.name.length > 42 ? it.name.slice(0, 40) + "…" : it.name;
      html += '<option value="' + esc(it.key) + '">' + esc(label) + " (" + it.count + ")</option>";
    });
    if (cur !== "all" && !found) {
      var clabel = cur.length > 42 ? cur.slice(0, 40) + "…" : cur;
      html += '<option value="' + esc(cur) + '">' + esc(clabel) + " (0)</option>";
    }
    sel.innerHTML = html;
    sel.value = cur !== "all" ? cur : "all";
    if (sel.value !== (cur !== "all" ? cur : "all")) { sel.value = "all"; state.dept = "all"; }
    sel.disabled = items.length === 0 && state.dept === "all";
    sel.classList.toggle("on", sel.value !== "all");
  }

  /* Shared by the list filter and saved-search alerts. f = state or a saved search. */
  function matchesFilters(t, f) {
    if (!t) return false;
    f = f || state;
    var p = placeInfo(t);
    var district = f.district || "all";
    if (district === "statewide") {
      if (districtOf(t) !== "") return false;
    } else if (district !== "all" && districtOf(t) !== district) return false;
    var block = f.block || "all";
    if (block !== "all" && p.blockKey !== block) return false;
    var panchayat = f.panchayat || "all";
    if (panchayat !== "all" && p.gpKey !== panchayat) return false;
    var municipality = f.municipality || "all";
    if (municipality !== "all" && p.muniKey !== municipality) return false;
    var dept = f.dept || "all";
    if (dept !== "all" && deptOf(t) !== dept) return false;
    var minV = numOrNull(f.minValue), maxV = numOrNull(f.maxValue);
    if (minV != null || maxV != null) {
      var tv = numOrNull(t.value);
      if (tv == null) return false;
      if (minV != null && tv < minV) return false;
      if (maxV != null && tv > maxV) return false;
    }
    var q = String(f.q || "").trim().toLowerCase();
    if (!q) return true;
    var hay = [t.title, t.workDesc, t.refNo, t.org, t.category, t.location, districtBn(districtOf(t)), authName(t.type, t.location)].join(" ").toLowerCase();
    return hay.indexOf(q) !== -1;
  }

  function filtered() {
    var list = state.tenders.filter(function (t) {
      if (state.savedOnly && saved.indexOf(t.id) === -1) return false;
      return matchesFilters(t, state);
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
          '<span class="tag">' + esc(levelLabel(t)) + "</span>" +
          (t.auto ? '<span class="tag auto-tag">🤖 অটো</span>' : "") +
          (t.extended ? '<span class="tag ext-tag">তারিখ বাড়ানো</span>' : "") +
          (t.demo ? '<span class="tag demo-tag">ডেমো</span>' : "") +
          dueBadge(t.closingDate) +
        "</div>" +
        '<h3><button type="button" data-open="' + esc(t.id) + '">' + esc(displayTitle(t)) + "</button></h3>" +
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
          '<button class="btn share-ico" type="button" data-share="' + esc(t.id) + '" title="শেয়ার করুন" aria-label="শেয়ার করুন">📤</button>' +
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
    renderSavedSearches();
    renderList();
  }

  /* ---------- saved searches (localStorage) ---------- */
  function currentSearchFields() {
    return {
      q: String(state.q || ""),
      district: state.district || "all",
      block: state.block || "all",
      panchayat: state.panchayat || "all",
      municipality: state.municipality || "all",
      dept: state.dept || "all",
      minValue: String(state.minValue == null ? "" : state.minValue).trim(),
      maxValue: String(state.maxValue == null ? "" : state.maxValue).trim()
    };
  }
  function hasAnySearchFilter(f) {
    return !!(f.q.trim() || f.district !== "all" || f.block !== "all" || f.panchayat !== "all" ||
      f.municipality !== "all" || f.dept !== "all" || f.minValue || f.maxValue);
  }
  function optText(selId, val) {
    var sel = $(selId);
    if (!sel || !val || val === "all") return "";
    for (var i = 0; i < sel.options.length; i++) {
      if (sel.options[i].value === val) return String(sel.options[i].textContent || "").replace(/\s*\(\d+\)\s*$/, "").trim();
    }
    return "";
  }
  function searchSummary(f) {
    var parts = [];
    if (String(f.q || "").trim()) parts.push('"' + String(f.q).trim() + '"');
    var d = optText("#districtFilter", f.district); if (d) parts.push(d);
    var bl = optText("#blockFilter", f.block); if (bl) parts.push(bl);
    var gp = optText("#panchayatFilter", f.panchayat); if (gp) parts.push(gp);
    var mu = optText("#municipalityFilter", f.municipality); if (mu) parts.push(mu);
    var dp = optText("#deptFilter", f.dept); if (dp) parts.push("দপ্তর: " + dp);
    if (f.minValue || f.maxValue) {
      parts.push("বাজেট: " + (f.minValue ? "₹" + fmtNum(f.minValue) : "₹0") + " – " + (f.maxValue ? "₹" + fmtNum(f.maxValue) : "সর্বোচ্চ"));
    }
    return parts.join(" · ");
  }
  function autoSearchName() {
    var s = searchSummary(currentSearchFields());
    return (s || "আমার সার্চ").slice(0, 40);
  }
  function sameSavedSearch(s, f) {
    return String(s.q || "").trim().toLowerCase() === String(f.q || "").trim().toLowerCase() &&
      (s.district || "all") === (f.district || "all") &&
      (s.block || "all") === (f.block || "all") &&
      (s.panchayat || "all") === (f.panchayat || "all") &&
      (s.municipality || "all") === (f.municipality || "all") &&
      (s.dept || "all") === (f.dept || "all") &&
      String(s.minValue == null ? "" : s.minValue).trim() === String(f.minValue || "").trim() &&
      String(s.maxValue == null ? "" : s.maxValue).trim() === String(f.maxValue || "").trim();
  }
  function renderSavedSearches() {
    var bar = $("#savedSearchBar");
    if (!bar) return;
    if (!savedSearches.length) {
      bar.style.display = "none";
      bar.innerHTML = "";
      return;
    }
    var cur = currentSearchFields();
    var html = '<span class="savedsearches-label">⭐ সেভ করা সার্চ:</span>';
    savedSearches.forEach(function (s) {
      var active = sameSavedSearch(s, cur);
      html += '<span class="saved-chip' + (active ? " active" : "") + '">' +
        '<button type="button" class="saved-apply" data-apply-search="' + esc(s.id) + '" title="' + esc(s.summary || s.name) + '">' + esc(s.name) + "</button>" +
        '<button type="button" class="saved-del" data-del-search="' + esc(s.id) + '" aria-label="' + esc(s.name) + ' মুছুন" title="মুছুন">✕</button>' +
      "</span>";
    });
    bar.innerHTML = html;
    bar.style.display = "";
  }
  function openSaveSearch() {
    var f = currentSearchFields();
    if (!hasAnySearchFilter(f)) {
      toast("আগে কোনো সার্চ শব্দ বা ফিল্টার বেছে নিন, তারপর সেভ করুন।");
      return;
    }
    var summary = searchSummary(f);
    $("#sheet").innerHTML = '' +
      '<div class="sheet-head">' +
        "<div><h2 id=\"mTitle\">⭐ সার্চ সেভ করুন</h2>" +
        '<p class="sheet-sub">পরে এক ক্লিকে একই সার্চ/ফিল্টার ফিরে পাবেন — সেভ করা সার্চে নতুন টেন্ডার এলে অ্যালার্টও পাবেন।</p></div>' +
        '<button class="close" type="button" data-close aria-label="বন্ধ">✕</button>' +
      "</div>" +
      '<form id="saveSearchForm" class="stack-form">' +
        '<label>সার্চের নাম<input name="name" type="text" maxlength="40" value="' + esc(autoSearchName()) + '" placeholder="যেমন: মুর্শিদাবাদ পৌরসভা" required></label>' +
        '<div class="save-search-summary"><small>সেভ হচ্ছে:</small><b>' + esc(summary) + "</b></div>" +
        '<div class="detail-actions">' +
          '<button class="btn primary" type="submit">💾 সেভ করুন</button>' +
          '<button class="btn" type="button" data-close>বাতিল</button>' +
        "</div>" +
      "</form>";
    openModal();
    var inp = $("#saveSearchForm input[name=name]");
    if (inp) { try { inp.focus(); inp.select(); } catch (e) {} }
  }
  function saveSearchFromForm(form) {
    var f = currentSearchFields();
    if (!hasAnySearchFilter(f)) { toast("আগে কোনো সার্চ শব্দ বা ফিল্টার বেছে নিন।", "error"); return; }
    var name = String((new FormData(form)).get("name") || "").trim().slice(0, 40);
    if (!name) name = autoSearchName();
    var item = {
      id: "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: name,
      q: f.q, district: f.district, block: f.block, panchayat: f.panchayat, municipality: f.municipality,
      dept: f.dept, minValue: f.minValue, maxValue: f.maxValue,
      sort: state.sort || "closing",
      summary: searchSummary(f),
      createdAt: Date.now()
    };
    var next = savedSearches.slice();
    var replaced = false;
    for (var i = 0; i < next.length; i++) {
      if (String(next[i].name).trim() === name) { item.id = next[i].id; next[i] = item; replaced = true; break; }
    }
    if (!replaced) {
      if (next.length >= 20) { toast("সর্বোচ্চ ২০টি সার্চ সেভ করা যায় — আগে কিছু মুছুন।", "error"); return; }
      next.unshift(item);
    }
    savedSearches = next;
    writeJSON(STORE_SEARCHES, savedSearches);
    renderSavedSearches();
    closeModal();
    toast('⭐ সার্চ সেভ হয়েছে: "' + name + '"', "success");
  }
  function applySavedSearch(id) {
    var s = null;
    for (var i = 0; i < savedSearches.length; i++) if (savedSearches[i].id === id) { s = savedSearches[i]; break; }
    if (!s) return;
    state.q = String(s.q || "");
    state.district = s.district || "all";
    state.block = s.block || "all";
    state.panchayat = s.panchayat || "all";
    state.municipality = s.municipality || "all";
    state.dept = s.dept || "all";
    state.minValue = s.minValue == null ? "" : String(s.minValue);
    state.maxValue = s.maxValue == null ? "" : String(s.maxValue);
    state.sort = s.sort || "closing";
    state.savedOnly = false;
    $$(".bottomnav button").forEach(function (x) { x.classList.toggle("active", x.getAttribute("data-nav") === "list"); });
    if ($("#q")) $("#q").value = state.q;
    if ($("#minValue")) { $("#minValue").value = state.minValue; $("#minValue").classList.toggle("on", !!state.minValue); }
    if ($("#maxValue")) { $("#maxValue").value = state.maxValue; $("#maxValue").classList.toggle("on", !!state.maxValue); }
    if ($("#sortBy")) $("#sortBy").value = state.sort;
    renderPlaceFilters();
    resetList();
    renderDashboard();
    toast('⭐ "' + s.name + '" প্রয়োগ হয়েছে — ' + (filtered().length) + "টি টেন্ডার");
  }
  function deleteSavedSearch(id) {
    var name = "";
    savedSearches = savedSearches.filter(function (s) {
      if (s.id === id) { name = s.name; return false; }
      return true;
    });
    writeJSON(STORE_SEARCHES, savedSearches);
    renderSavedSearches();
    toast(name ? ('সেভ করা সার্চ "' + name + '" মুছে ফেলা হয়েছে') : "সেভ করা সার্চ মুছে ফেলা হয়েছে");
  }

  function findTender(id) {
    for (var i = 0; i < state.tenders.length; i++) if (state.tenders[i].id === id) return state.tenders[i];
    var samples = state.samples || [];
    for (var j = 0; j < samples.length; j++) if (samples[j].id === id) return samples[j];
    return null;
  }

  /* ---------- official portal: Tender ID handoff ---------- */
  function tenderOfficialId(t) {
    if (!t) return "";
    var id = String(t.officialId || "").trim();
    if (!id) {
      var sum = String(t.summary || "").trim();
      if (t.auto && sum.indexOf("TENDERID:") === 0) id = sum.slice(9).trim();
    }
    return /^[A-Za-z0-9_-]+$/.test(id) ? id : "";
  }
  function isGenericPortalUrl(u) {
    var s = String(u || "").trim();
    if (!s) return true;
    return /^https?:\/\/(www\.)?(tenders\.wb\.gov\.in|wbtenders\.gov\.in)(\/nggepnic)?\/?(#\/?)?$/i.test(s);
  }
  function officialDirectUrl(t) {
    if (!t || t.demo) return "";
    var u = String(t.sourceUrl || "").trim();
    if (!u || !/^https?:\/\//i.test(u)) return "";
    if (isGenericPortalUrl(u)) return "";
    return u;
  }
  function officialLinkFor(t) {
    var direct = officialDirectUrl(t);
    if (direct) return direct;
    if (t && !t.demo && (t.auto || tenderOfficialId(t) || String(t.refNo || "").trim())) return WB_SEARCH_URL;
    return (t && t.sourceUrl) || WB_PORTAL_URL;
  }
  function legacyCopyPlainText(text) {
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      ta.style.top = "0";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (err) { ok = false; }
      document.body.removeChild(ta);
      return ok;
    } catch (err) { return false; }
  }
  function copyPlainText(text) {
    text = String(text == null ? "" : text);
    if (!text) return Promise.resolve(false);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(
        function () { return true; },
        function () { return legacyCopyPlainText(text); }
      );
    }
    return Promise.resolve(legacyCopyPlainText(text));
  }
  function copyOfficialId(val) {
    val = String(val || "").trim();
    if (!val) return;
    copyPlainText(val).then(function (ok) {
      if (ok) toast("📋 কপি হয়েছে: " + val + " — অফিসিয়াল পোর্টালের Search বক্সে পেস্ট করুন", "success");
      else toast("কপি করা যায়নি — আইডি হাতে লিখে নিন: " + val, "error");
    });
  }
  function openOfficial(id) {
    var t = findTender(id);
    if (!t) return;
    if (t.demo) {
      window.open(t.sourceUrl || WB_PORTAL_URL, "_blank", "noopener");
      return;
    }
    var direct = officialDirectUrl(t);
    if (direct) {
      window.open(direct, "_blank", "noopener");
      return;
    }
    var oid = tenderOfficialId(t);
    var ref = String(t.refNo || "").trim();
    var copyVal = oid || ref;
    // Open synchronously inside the click so popup blockers allow the new tab.
    window.open(WB_SEARCH_URL, "_blank", "noopener");
    if (!copyVal) {
      toast("অফিসিয়াল পোর্টালের Search পেজ খুলেছে — টেন্ডারের নাম বা রেফ দিয়ে খুঁজুন");
      return;
    }
    copyPlainText(copyVal).then(function (ok) {
      if (!ok) {
        toast("অফিসিয়াল পোর্টাল খুলেছে — " + (oid ? "Tender ID: " : "রেফ নং: ") + copyVal, "error");
        return;
      }
      if (oid) {
        toast("✅ টেন্ডার আইডি কপি হয়েছে (" + copyVal + ") — পোর্টালে Tender ID বক্সে পেস্ট করে captcha দিন ও Search চাপুন", "success");
      } else {
        toast("✅ রেফারেন্স নং কপি হয়েছে (" + copyVal + ") — পোর্টালে Tender Ref. No. বক্সে পেস্ট করে captcha দিন ও Search চাপুন", "success");
      }
    });
  }

  /* ---------- detail / info modals ---------- */
  function openDetail(id) {
    var t = findTender(id);
    if (!t) return;
    var isSaved = saved.indexOf(t.id) !== -1;
    var loc = locLabel(t);
    var source = officialLinkFor(t);
    var officialId = tenderOfficialId(t);
    var directUrl = officialDirectUrl(t);
    var isDemo = !!t.demo;
    var refTrim = String(t.refNo || "").trim();
    var officialBox = "";
    var primaryOfficial = "";
    if (isDemo) {
      primaryOfficial = '<a class="btn gold" href="' + esc(source) + '" target="_blank" rel="noopener">🌐 অফিসিয়াল সাইটে দেখুন</a>';
    } else if (directUrl) {
      primaryOfficial = '<a class="btn gold" href="' + esc(directUrl) + '" target="_blank" rel="noopener">🏛️ অফিসিয়াল সাইটে এই টেন্ডার দেখুন</a>';
    } else {
      var copyVal = officialId || refTrim;
      var idLabel = officialId ? "🏛️ অফিসিয়াল টেন্ডার আইডি" : "🔎 অফিসিয়াল রেফারেন্স নং";
      var fieldName = officialId ? "Tender ID" : "Tender Ref. No.";
      var valWord = officialId ? "টেন্ডার আইডি" : "রেফারেন্স নং";
      officialBox = '<div class="official-id-box">' +
        '<div class="official-id-head"><span>' + idLabel + "</span>" +
          (copyVal ? '<button type="button" class="copy-id" data-copy-official="' + esc(copyVal) + '">📋 কপি করুন</button>' : "") +
        "</div>" +
        (copyVal ? '<b class="official-id">' + esc(copyVal) + "</b>" : "") +
        '<ol class="official-steps">' +
          "<li>নিচের সোনালি বাটনে চাপলে " + (copyVal ? valWord + " কপি হয়ে " : "") + "অফিসিয়াল পোর্টালের <b>Search</b> পেজ নতুন ট্যাবে খুলবে।</li>" +
          "<li>" + (copyVal ? "<b>" + fieldName + "</b> বক্সে পেস্ট করুন, " : "") + "captcha দিন ও <b>Search</b> চাপুন।</li>" +
          "<li>তালিকায় এই টেন্ডারটি খুলে <b>View</b> চাপুন — সরকারি পেজে সব তথ্য দেখুন।</li>" +
        "</ol></div>";
      primaryOfficial = '<button class="btn gold" type="button" data-official="' + esc(t.id) + '">🏛️ অফিসিয়াল সাইটে এই টেন্ডার দেখুন</button>';
    }
    var headTitle = displayTitle(t);
    var scheme = schemeName(t);
    var showSchemeBox = !!scheme && compactText(scheme) !== compactText(headTitle);
    var headIsScheme = !!scheme && compactText(headTitle) === compactText(scheme) && compactText(headTitle) !== compactText(t.title);
    var origTitle = "";
    if (compactText(headTitle) !== compactText(t.title) && compactText(t.title) !== compactText(t.refNo)) origTitle = t.title;
    $("#sheet").innerHTML = '' +
      '<div class="sheet-head">' +
        '<div class="sheet-title-wrap">' +
          (headIsScheme ? '<span class="sheet-kicker">কাজের নাম / স্কিম</span>' : "") +
          '<h2 id="mTitle">' + esc(headTitle) + "</h2>" +
          (origTitle ? '<p class="sheet-sub">পোর্টাল শিরোনাম: ' + esc(origTitle) + "</p>" : "") +
        "</div>" +
        '<button class="close" type="button" data-close aria-label="বন্ধ">✕</button>' +
      "</div>" +
      '<div class="card-top">' +
        '<span class="tag">' + esc(levelLabel(t)) + "</span>" +
        (t.auto ? '<span class="tag auto-tag">🤖 অটো</span>' : "") +
        (t.extended ? '<span class="tag ext-tag">তারিখ বাড়ানো</span>' : "") +
        (t.demo ? '<span class="tag demo-tag">ডেমো ডেটা</span>' : "") +
        dueBadge(t.closingDate) +
      "</div>" +
      (t.summary && !t.auto ? '<p style="margin:10px 0 0;color:#473930;font-size:13.5px">' + esc(t.summary) + "</p>" : "") +
      (t.auto ? '<p style="margin:8px 0 0;color:#7A5600;background:#FFF6DF;border:1px solid #F3D48A;border-radius:10px;padding:8px 10px;font-size:12px">🤖 স্বয়ংক্রিয়ভাবে সরকারি পোর্টাল থেকে এসেছে। দপ্তর/সংস্থা ও রেফারেন্স পোর্টাল থেকে নেওয়া; টেন্ডার মূল্য ও বিস্তারিত শর্ত পোর্টালে দেখুন।</p>' : "") +
      '<div class="detail-grid">' +
        (showSchemeBox ? '<div class="box wide scheme-box"><small>কাজের নাম / স্কিম</small><b>' + esc(scheme) + "</b></div>" : "") +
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
      officialBox +
      '<div class="detail-actions">' +
        primaryOfficial +
        (t.pdfUrl
          ? '<a class="btn gold" href="' + esc(t.pdfUrl) + '" target="_blank" rel="noopener">📄 PDF ডাউনলোড</a>'
          : "") +
        '<button class="btn" type="button" data-save="' + esc(t.id) + '">' + (isSaved ? "🔖 সেভড" : "🔖 সেভ করুন") + "</button>" +
        '<button class="btn" type="button" data-share="' + esc(t.id) + '">📤 শেয়ার</button>' +
        '<button class="btn wa" type="button" data-wa="' + esc(t.id) + '">💬 হোয়াটসঅ্যাপে পাঠান</button>' +
        '<button class="btn" type="button" data-ics="' + esc(t.id) + '">📅 ক্যালেন্ডার রিমাইন্ডার (.ics)</button>' +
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
        waSupportBtnHTML("WhatsApp সাপোর্ট") +
        '<button type="button" class="btn" data-share-app="1">📲 অ্যাপ শেয়ার / ইনস্টল লিংক</button>' +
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
    if (isInstallLink() && window.history && history.replaceState) {
      try { history.replaceState(null, "", APP_URL); } catch (e) {}
    }
  }

  /* ---------- actions ---------- */
  function toggleSave(id) {
    var i = saved.indexOf(id);
    if (i === -1) {
      saved.push(id);
      var st = findTender(id);
      toast("🔖 সেভ হয়েছে" + (st && st.closingDate ? " · শেষ তারিখ: " + fmtDate(st.closingDate) : ""));
    } else { saved.splice(i, 1); toast("সেভ থেকে সরানো হয়েছে · ডেডলাইন রিমাইন্ডার বন্ধ হলো"); }
    writeJSON(STORE_SAVED, saved);
    renderList();
    if (state.tendersLoaded) renderDashboard();
    if ($("#modal").classList.contains("show") && findTender(id)) openDetail(id);
  }

  function shareTender(id) {
    var t = findTender(id);
    if (!t) return;
    var head = displayTitle(t);
    var scheme = schemeName(t);
    var shOid = tenderOfficialId(t);
    var text = head + "\n" +
      ((scheme && compactText(scheme) !== compactText(head)) ? "কাজ: " + scheme + "\n" : "") +
      "শেষ তারিখ: " + fmtDate(t.closingDate) + "\n" +
      (shOid ? "টেন্ডার আইডি: " + shOid + "\n" : "") +
      officialLinkFor(t) + "\n" +
      "📲 আরও টেন্ডার দেখুন: " + APP_URL;
    if (navigator.share) {
      navigator.share({ title: "E solution.in — টেন্ডার", text: text }).catch(function () {});
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(function () { toast("টেন্ডারের তথ্য ও লিংক কপি হয়েছে ✅", "success"); }, function () { toast("কপি করা যায়নি"); });
    } else {
      toast(text);
    }
  }

  function syncDemoBanner() {
    var any = state.tenders.some(function (t) { return !!t.demo; });
    $("#demoBanner").style.display = (!any || readJSON(STORE_DEMO_HIDE, false)) ? "none" : "";
  }

  /* ---------- PWA install ---------- */
  function isStandalone() {
    try {
      if (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) return true;
    } catch (e) {}
    return window.navigator.standalone === true;
  }
  function installDismissed() {
    var t = Number(readJSON(STORE_INSTALL_HIDE, 0)) || 0;
    return t > 0 && (Date.now() - t) < 7 * 86400000;
  }
  function hideInstallBanner() {
    var b = $("#installBanner");
    if (b) b.style.display = "none";
  }
  function syncInstallUI() {
    var standalone = isStandalone();
    var shell = $("#appShell");
    var show = !standalone && !installDismissed() && !!shell && !shell.classList.contains("hidden");
    var b = $("#installBanner");
    if (b) b.style.display = show ? "" : "none";
    $$("[data-install-strip]").forEach(function (el) {
      el.classList.toggle("hidden", standalone);
    });
    if (standalone) {
      var hb = $("#installBtn");
      if (hb) hb.classList.remove("show");
    }
    if (state.tendersLoaded) renderDashboard();
  }
  function isInstallLink() {
    try {
      return new URLSearchParams(window.location.search || "").get("install") === "1";
    } catch (e) {
      return /[?&]install=1(?:&|$)/.test(window.location.search || "");
    }
  }
  function installPlatform() {
    var ua = navigator.userAgent || "";
    return {
      ios: /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1),
      android: /Android/i.test(ua),
      inApp: /FBAN|FBAV|FB_IAB|Instagram|Line\/|WhatsApp|Twitter/i.test(ua)
    };
  }
  function installStepsHTML() {
    var p = installPlatform();
    if (p.ios) {
      return '<ol class="install-steps">' +
        "<li>এই সাইটটি <b>Safari</b> ব্রাউজারে খুলুন (Chrome-এ কাজ করবে না)।</li>" +
        "<li>নিচের <b>Share (⬆️)</b> বোতামে চাপ দিন।</li>" +
        "<li><b>Add to Home Screen</b> বেছে নিন।</li>" +
        "<li><b>Add</b> চাপুন — হোম স্ক্রিনে <b>E solution.in</b> আইকন বসে যাবে।</li>" +
        "</ol>";
    }
    if (p.android) {
      return '<ol class="install-steps">' +
        "<li>এই সাইটটি <b>Chrome</b> ব্রাউজারে খুলুন (হোয়াটসঅ্যাপ/ফেসবুকের ভেতরের ব্রাউজারে নয়)।</li>" +
        "<li>উপরে ডানদিকে <b>⋮</b> (তিন ডট) চাপুন।</li>" +
        "<li><b>Install app / অ্যাপ ইনস্টল করুন</b> বেছে নিন — না পেলে <b>Add to Home screen / হোম স্ক্রিনে যোগ করুন</b>।</li>" +
        "<li><b>Install / Add</b> চাপুন — হোম স্ক্রিনে <b>E solution.in</b> আইকন বসে যাবে।</li>" +
        "</ol>";
    }
    return '<ol class="install-steps">' +
      "<li>এই সাইটটি <b>Chrome</b> বা <b>Edge</b> ব্রাউজারে খুলুন।</li>" +
      "<li>অ্যাড্রেস বারের ডানদিকে <b>ইনস্টল আইকন</b> (⊕ / ছোট মনিটর চিহ্ন) চাপুন।</li>" +
      "<li>না পেলে ব্রাউজার মেনু → <b>Install E solution.in</b> / <b>Apps → Install this site as an app</b>।</li>" +
      "<li>ইনস্টল হলে অ্যাপটি আলাদা উইন্ডোতে ফুলস্ক্রিনে খুলবে।</li>" +
      "</ol>";
  }
  function installInAppNote() {
    if (!installPlatform().inApp) return "";
    return '<p class="install-warn">⚠️ আপনি এখন হোয়াটসঅ্যাপ/ফেসবুকের ভেতরের ব্রাউজারে আছেন। উপরে <b>⋮</b> চেপে <b>“Open in Chrome” / “Open in browser”</b> দিন, তারপর আবার ইনস্টল করুন।</p>';
  }
  function chromeIntentUrl() {
    return "intent://greenfriendnursery.in/?install=1#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=" +
      encodeURIComponent(APP_INSTALL_URL) + ";end";
  }
  function openInstallHelp() {
    var p = installPlatform();
    var chromeBtn = (p.android && p.inApp)
      ? '<a class="btn primary" href="' + esc(chromeIntentUrl()) + '">🌐 Chrome-এ খুলুন</a>'
      : "";
    $("#sheet").innerHTML = '' +
      '<div class="sheet-head"><h2 id="mTitle">📲 অ্যাপ ইনস্টল করুন</h2>' +
      '<button class="close" type="button" data-close aria-label="বন্ধ">✕</button></div>' +
      '<p style="margin:0 0 8px;font-size:13px;color:#473930">E solution.in একটি PWA অ্যাপ — কোনো ডাউনলোড বা Play Store লাগবে না। হোম স্ক্রিনে আইকন বসিয়ে অ্যাপের মতো ব্যবহার করুন।</p>' +
      installInAppNote() + installStepsHTML() +
      '<div class="detail-actions">' + chromeBtn +
        '<button class="btn primary" type="button" data-close>ঠিক আছে</button>' +
        '<button class="btn" type="button" data-share-app="1">📲 ইনস্টল লিংক শেয়ার করুন</button>' +
      "</div>" +
      '<p class="note">ইনস্টল করা অ্যাপ নিজে থেকেই আপডেট হয়। ইন্টারনেট থাকলেই নতুন টেন্ডার দেখতে পাবেন।</p>';
    openModal();
  }
  function openInstallLanding() {
    var p = installPlatform();
    var hasPrompt = !!installPrompt;
    var chromeBtn = (p.android && p.inApp)
      ? '<a class="btn primary" href="' + esc(chromeIntentUrl()) + '">🌐 Chrome-এ খুলুন</a>'
      : "";
    $("#sheet").innerHTML = '' +
      '<div class="sheet-head"><div><h2 id="mTitle">📲 E solution.in ইনস্টল করুন</h2>' +
      '<p class="sheet-sub">পশ্চিমবঙ্গের টেন্ডার অ্যাপ · ফ্রি ইনস্টল</p></div>' +
      '<button class="close" type="button" data-close aria-label="বন্ধ">✕</button></div>' +
      '<div class="install-landing">' +
        '<img class="install-app-icon" src="icons/icon-192.png" alt="E solution.in">' +
        '<h3>হোম স্ক্রিনে অ্যাপটি বসান</h3>' +
        '<p>Play Store বা আলাদা ডাউনলোড লাগবে না — এক ট্যাপে অ্যাপের মতো খুলবে।</p>' +
        '<button class="btn primary install-big" type="button" data-install-landing="1">⬇️ এখনই ইনস্টল করুন</button>' +
        '<p class="install-hint" id="installLandingHint"></p>' +
        installInAppNote() +
        '<div id="installLandingSteps">' + installStepsHTML() + '</div>' +
        '<div class="detail-actions">' + chromeBtn +
          '<button class="btn" type="button" data-share-app="1">📲 বন্ধুকে ইনস্টল লিংক পাঠান</button>' +
          '<button class="btn" type="button" data-close>পরে করব</button>' +
        '</div>' +
        '<p class="note">' + (freeModeOn()
          ? "ইনস্টল করা অ্যাপ নিজে থেকেই আপডেট হয়। লগইন করলেই সব টেন্ডার বিনামূল্যে।"
          : "ইনস্টল করা অ্যাপ নিজে থেকেই আপডেট হয়। টেন্ডার দেখতে সাবস্ক্রিপশন লাগবে।") + "</p>" +
      '</div>';
    openModal();
    syncInstallLandingHint();
  }
  function syncInstallLandingHint() {
    var hint = $("#installLandingHint");
    if (!hint) return;
    var p = installPlatform();
    var steps = $("#installLandingSteps");
    var btn = $("#sheet [data-install-landing]");
    if (btn) btn.textContent = installPrompt ? "⬇️ এখনই ইনস্টল করুন" : "📖 ইনস্টল করার ধাপ দেখুন";
    if (installPrompt) {
      hint.textContent = "✅ ব্রাউজারের ইনস্টল উইন্ডো খুলতে প্রস্তুত — উপরের বাটনে চাপুন।";
      if (steps) steps.classList.add("hidden");
    } else {
      hint.textContent = p.inApp
        ? "ভেতরের ব্রাউজারে সরাসরি ইনস্টল হয় না — নিচের ধাপ দেখুন বা Chrome বাটনে চাপুন।"
        : "নিচের ধাপ অনুসরণ করে ইনস্টল করুন — ব্রাউজার মেনু থেকেই সহজে হয়ে যাবে।";
      if (steps) steps.classList.remove("hidden");
    }
  }
  function maybeOpenInstallLanding() {
    if (!isInstallLink() || isStandalone()) return;
    setTimeout(function () {
      if (!isStandalone() && isInstallLink()) openInstallLanding();
    }, 400);
  }
  function startInstall(fromLanding) {
    if (isStandalone()) { toast("অ্যাপ ইতিমধ্যে ইনস্টল করা আছে ✅", "success"); return; }
    if (!installPrompt) {
      if (fromLanding) {
        syncInstallLandingHint();
        var steps = $("#installLandingSteps");
        if (steps) steps.classList.remove("hidden");
        toast(installPlatform().inApp
          ? "আগে Chrome/Safari ব্রাউজারে খুলুন, তারপর ইনস্টল করুন।"
          : "নিচের ধাপ অনুসরণ করে ইনস্টল করুন 👇");
        return;
      }
      openInstallHelp();
      return;
    }
    var p = installPrompt;
    installPrompt = null;
    try { p.prompt(); } catch (e) {
      if (fromLanding) openInstallLanding(); else openInstallHelp();
      return;
    }
    if (p.userChoice && typeof p.userChoice.then === "function") {
      p.userChoice.then(function (res) {
        if (res && res.outcome === "accepted") {
          hideInstallBanner();
          if (fromLanding) closeModal();
          toast("🎉 ইনস্টল শুরু হয়েছে — হোম স্ক্রিনে আইকন দেখুন ✅", "success");
        } else {
          toast("ইনস্টল বাতিল হয়েছে — আবার চেষ্টা করতে পারেন।");
        }
        syncInstallUI();
        syncInstallLandingHint();
      }).catch(function () { syncInstallUI(); syncInstallLandingHint(); });
    } else {
      syncInstallUI();
      syncInstallLandingHint();
    }
  }

  /* ---------- local IndexedDB cache for instant start + incremental sync ---------- */
  function idbOpen() {
    if (!("indexedDB" in window)) return Promise.reject(new Error("no-idb"));
    if (idbPromise) return idbPromise;
    idbPromise = new Promise(function (resolve, reject) {
      var req;
      try { req = window.indexedDB.open(idbName, 1); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains("tenders")) db.createObjectStore("tenders", { keyPath: "id" });
        if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error("idb-open")); };
      req.onblocked = function () { reject(new Error("idb-blocked")); };
    }).catch(function (e) { idbPromise = null; throw e; });
    return idbPromise;
  }
  function cacheRow(t) {
    var o = {};
    for (var k in t) {
      if (Object.prototype.hasOwnProperty.call(t, k) && k !== "_place") o[k] = t[k];
    }
    return o;
  }
  function cacheGetAll() {
    return idbOpen().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(["tenders", "kv"], "readonly");
        var rowsReq = tx.objectStore("tenders").getAll();
        var metaReq = tx.objectStore("kv").get("meta");
        tx.oncomplete = function () { resolve({ rows: rowsReq.result || [], meta: metaReq.result || null }); };
        tx.onerror = function () { reject(tx.error || new Error("idb-read")); };
        tx.onabort = function () { reject(tx.error || new Error("idb-read")); };
      });
    });
  }
  function cacheGetMeta() {
    return idbOpen().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction("kv", "readonly");
        var metaReq = tx.objectStore("kv").get("meta");
        tx.oncomplete = function () { resolve(metaReq.result || null); };
        tx.onerror = function () { reject(tx.error || new Error("idb-meta")); };
        tx.onabort = function () { reject(tx.error || new Error("idb-meta")); };
      });
    });
  }
  function cacheReplace(rows, meta) {
    return idbOpen().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(["tenders", "kv"], "readwrite");
        var st = tx.objectStore("tenders");
        st.clear();
        (rows || []).forEach(function (t) { st.put(cacheRow(t)); });
        tx.objectStore("kv").put(meta, "meta");
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error || new Error("idb-write")); };
        tx.onabort = function () { reject(tx.error || new Error("idb-write")); };
      });
    }).catch(function () { return false; });
  }
  function cacheMerge(upserts, deletes, meta) {
    return idbOpen().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(["tenders", "kv"], "readwrite");
        var st = tx.objectStore("tenders");
        (upserts || []).forEach(function (t) { st.put(cacheRow(t)); });
        (deletes || []).forEach(function (id) { st.delete(id); });
        if (meta) tx.objectStore("kv").put(meta, "meta");
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error || new Error("idb-write")); };
        tx.onabort = function () { reject(tx.error || new Error("idb-write")); };
      });
    }).catch(function () { return false; });
  }
  function clearTenderCache() {
    if (!("indexedDB" in window)) return;
    idbOpen().then(function (db) {
      try {
        var tx = db.transaction(["tenders", "kv"], "readwrite");
        tx.objectStore("tenders").clear();
        tx.objectStore("kv").clear();
      } catch (e) {}
    }).catch(function () {});
  }
  function cacheUid() { return (state.user && state.user.id) ? String(state.user.id) : ""; }
  function renderTenderData() {
    state.shown = PAGE_SIZE;
    renderStats();
    buildPlaceIndex();
    renderPlaceFilters();
    resetList();
    syncDemoBanner();
  }

  /* ---------- app usage analytics (fire-and-forget) ---------- */
  function trackOpen(installedNow) {
    if (!state.user) return;
    lastTrackAt = Date.now();
    try {
      Cloud.trackAppOpen({ installed: !!installedNow, version: APP_VERSION });
    } catch (e) {}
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
    trackOpen();
  }
  function refreshStatus(showToast) {
    return refreshBootstrap().then(refreshMe).then(function () {
      route();
      if (showToast) {
        if (isFreeOnly()) toast("ফ্রি অ্যাক্সেস সক্রিয় ✅ সব টেন্ডার দেখতে পারবেন।", "success");
        else if (isActive()) toast("স্ট্যাটাস আপডেট হয়েছে ✅", "success");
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
    var uid = cacheUid();
    var hadPrev = state.tendersLoaded && state.tenders.length > 0;
    var prevIds = {};
    if (state.tendersLoaded) state.tenders.forEach(function (t) { prevIds[t.id] = 1; });

    var prep;
    if (!state.tendersLoaded) {
      /* First load: show the cached list instantly, then sync in the background. */
      prep = cacheGetAll().then(function (c) {
        if (!c || !c.rows || !c.rows.length) return;
        if (!c.meta || String(c.meta.uid || "") !== uid) return;
        syncMeta = c.meta;
        var live = c.rows.map(function (r) { return normalizeTender(r); }).filter(isLiveTender);
        if (!live.length) return;
        state.tenders = live;
        state.tendersLoaded = true;
        hadPrev = true;
        live.forEach(function (t) { prevIds[t.id] = 1; });
        renderTenderData();
      }).catch(function () {});
    } else if (!syncMeta) {
      prep = cacheGetMeta().then(function (m) {
        if (m && String(m.uid || "") === uid) syncMeta = m;
      }).catch(function () {});
    } else {
      prep = Promise.resolve();
    }

    return prep.then(function () {
      var now = Date.now();
      var canInc = !!(syncMeta && syncMeta.lastSync && syncMeta.fullAt &&
        (now - Number(syncMeta.fullAt)) < FULL_SYNC_MS);
      var sinceIso = canInc ? new Date(Number(syncMeta.lastSync) - OVERLAP_MS).toISOString() : "";
      return (canInc ? Cloud.listTendersSince(sinceIso) : Cloud.listTenders()).then(function (rows) {
        state.tendersLoading = false;
        var prevList = state.tenders || [];
        var incoming = (rows || []).map(mapTender).filter(isLiveTender);
        var mergedMap = {};
        if (canInc) prevList.forEach(function (t) { mergedMap[t.id] = t; });
        incoming.forEach(function (t) { mergedMap[t.id] = t; });
        var list = Object.keys(mergedMap).map(function (k) { return mergedMap[k]; }).filter(isLiveTender);
        var newList = incoming.filter(function (t) { return !prevIds[t.id]; });
        var demoMode = false;
        if (!list.length && !canInc) {
          list = demoFallback();
          demoMode = true;
        }
        var savedAt = Date.now();
        var nextMeta = {
          uid: uid,
          lastSync: savedAt,
          fullAt: (canInc && syncMeta && syncMeta.fullAt) ? Number(syncMeta.fullAt) : savedAt
        };
        if (!demoMode) {
          if (canInc) {
            var liveIds = {};
            list.forEach(function (t) { liveIds[t.id] = 1; });
            var removed = [];
            prevList.forEach(function (t) { if (!liveIds[t.id]) removed.push(t.id); });
            cacheMerge(incoming, removed, nextMeta);
          } else {
            cacheReplace(incoming, nextMeta);
          }
        }
        syncMeta = nextMeta;
        state.tenders = list;
        state.tendersLoaded = true;
        renderTenderData();
        var announce = hadPrev && newList.length > 0;
        var alertMsg = checkAlerts(hadPrev ? newList : null, { announce: announce }) || "";
        lastAlertMsg = announce ? alertMsg : "";
        lastAlertAt = Date.now();
        return list;
      });
    }).catch(function (err) {
      state.tendersLoading = false;
      if (handleAuthLoss(err)) return;
      if (!state.tendersLoaded) {
        state.tenders = demoFallback();
        state.tendersLoaded = true;
        renderTenderData();
        checkAlerts(null, {});
      }
      if (!silent) toast(Cloud.errorMessage(err), "error");
    });
  }
  /* Remove tenders whose closing time just passed, without waiting for network. */
  function pruneExpiredTenders() {
    if (!state.tendersLoaded || !state.tenders || !state.tenders.length) return;
    var removed = [];
    var live = state.tenders.filter(function (t) {
      if (isLiveTender(t)) return true;
      removed.push(t.id);
      return false;
    });
    if (live.length === state.tenders.length) return;
    state.tenders = live;
    if (removed.length) cacheMerge([], removed, null);
    renderStats();
    buildPlaceIndex();
    renderPlaceFilters();
    renderList();
    syncDemoBanner();
  }
  function reloadTenders() {
    if (!state.user) return Promise.resolve();
    /* Refresh settings/plans first so an admin free-mode toggle applies here. */
    return refreshBootstrap().then(function () {
      if (!state.user) return;
      if (!isActive()) {
        if (state.tendersLoaded || (state.tenders && state.tenders.length)) {
          state.tenders = [];
          state.tendersLoaded = false;
          syncMeta = null;
          clearTenderCache();
        }
        if ($("#paywallView").classList.contains("hidden") || state.view === "tenders") route();
        return;
      }
      if (state.view !== "tenders") return;
      if ($("#appShell").classList.contains("hidden")) {
        route();
        if (state.view !== "tenders" || $("#appShell").classList.contains("hidden")) return;
      }
      pruneExpiredTenders();
      return Cloud.checkDevice().then(function (ok) {
        if (!ok) { handleDeviceLoss({ message: "DEVICE_MISMATCH" }); return; }
        loadTenders(true);
      }).catch(function (err) {
        if (handleAuthLoss(err)) return;
        /* network hiccup while checking: keep showing tenders */
        if (isDeviceError(err)) { handleDeviceLoss(err); return; }
        loadTenders(true);
      });
    });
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
        syncMeta = null;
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
          syncMeta = null;
          state.documents = [];
          state.docsLoaded = false;
          onMe(data);
          toast(isActive()
            ? "রেজিস্ট্রেশন সফল — সব টেন্ডার বিনামূল্যে দেখতে পারবেন ✅"
            : "রেজিস্ট্রেশন সফল — এখন পেমেন্ট ধাপ পূরণ করুন ✅", "success");
        });
      }).catch(function (err) {
        toast(Cloud.errorMessage(err), "error");
        setBusy(btn, false);
      });
    });

    $("#paywallView").addEventListener("click", function (e) {
      var sampleBtn = e.target.closest("[data-sample-open]");
      if (sampleBtn) { openDetail(sampleBtn.getAttribute("data-sample-open")); return; }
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
    var forgotBtn = $("#forgotPasswordBtn");
    if (forgotBtn) {
      forgotBtn.addEventListener("click", function () {
        var em = $("#loginForm") ? $("#loginForm").querySelector('input[name="email"]') : null;
        openForgotPassword(em ? em.value.trim() : "");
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
        syncMeta = null;
        clearTenderCache();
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
    var deptSel = $("#deptFilter");
    if (deptSel) {
      deptSel.addEventListener("change", function (e) {
        state.dept = e.target.value || "all";
        e.target.classList.toggle("on", state.dept !== "all");
        resetList();
      });
    }
    function onBudgetInput(which) {
      return function (e) {
        var v = String(e.target.value || "").trim();
        if (v && !isNaN(Number(v)) && Number(v) < 0) v = "0";
        state[which] = v;
        e.target.classList.toggle("on", !!v);
        resetList();
      };
    }
    var minValEl = $("#minValue");
    if (minValEl) minValEl.addEventListener("input", onBudgetInput("minValue"));
    var maxValEl = $("#maxValue");
    if (maxValEl) maxValEl.addEventListener("input", onBudgetInput("maxValue"));
    var saveSearchEl = $("#saveSearchBtn");
    if (saveSearchEl) saveSearchEl.addEventListener("click", function () { openSaveSearch(); });
    var savedBarEl = $("#savedSearchBar");
    if (savedBarEl) {
      savedBarEl.addEventListener("click", function (e) {
        var applyBtn = e.target.closest("[data-apply-search]");
        if (applyBtn) { applySavedSearch(applyBtn.getAttribute("data-apply-search")); return; }
        var delBtn = e.target.closest("[data-del-search]");
        if (delBtn) { deleteSavedSearch(delBtn.getAttribute("data-del-search")); return; }
      });
    }
    var districtSel = $("#districtFilter");
    if (districtSel) {
      districtSel.addEventListener("change", function (e) {
        state.district = e.target.value;
        state.block = "all";
        state.panchayat = "all";
        state.municipality = "all";
        renderPlaceFilters();
        resetList();
        renderDashboard();
      });
    }
    var blockSel = $("#blockFilter");
    if (blockSel) {
      blockSel.addEventListener("change", function (e) {
        state.block = e.target.value;
        state.panchayat = "all";
        if (state.block !== "all") state.municipality = "all";
        renderPlaceFilters();
        resetList();
      });
    }
    var panchayatSel = $("#panchayatFilter");
    if (panchayatSel) {
      panchayatSel.addEventListener("change", function (e) {
        state.panchayat = e.target.value;
        renderPlaceFilters();
        resetList();
      });
    }
    var muniSel = $("#municipalityFilter");
    if (muniSel) {
      muniSel.addEventListener("change", function (e) {
        state.municipality = e.target.value;
        if (state.municipality !== "all") { state.block = "all"; state.panchayat = "all"; }
        renderPlaceFilters();
        resetList();
      });
    }
    var areaBar = $("#myAreaBar");
    if (areaBar) {
      areaBar.addEventListener("click", function (e) {
        if (!e.target.closest("[data-clear-area]")) return;
        clearArea();
        toast("আমার এলাকা ফিল্টার মুছে ফেলা হয়েছে");
      });
    }
    var dashEl = $("#dashboard");
    if (dashEl) {
      dashEl.addEventListener("click", function (e) {
        var dbar = e.target.closest("[data-dash-district]");
        if (dbar) {
          state.district = dbar.getAttribute("data-dash-district");
          state.block = "all";
          state.panchayat = "all";
          state.municipality = "all";
          state.savedOnly = false;
          $$(".bottomnav button").forEach(function (x) { x.classList.toggle("active", x.getAttribute("data-nav") === "list"); });
          renderPlaceFilters();
          resetList();
          renderDashboard();
          var tb = $(".toolbar");
          if (tb) tb.scrollIntoView({ behavior: "smooth", block: "start" });
          return;
        }
        if (e.target.closest("[data-dash-more]")) {
          state.dashAllDistricts = !state.dashAllDistricts;
          renderDashboard();
          return;
        }
        var dop = e.target.closest("[data-dash-open]");
        if (dop) { openDetail(dop.getAttribute("data-dash-open")); return; }
        if (e.target.closest("[data-alert-toggle]")) { toggleAlerts(); return; }
        var refresh = e.target.closest("[data-dash-refresh]");
        if (refresh) {
          if (state.tendersLoading) return;
          toast("🔄 টেন্ডার তালিকা রিফ্রেশ হচ্ছে…");
          loadTenders(true).then(function () {
            renderDashboard();
            if (!state.tendersLoaded) return;
            if (lastAlertMsg && (Date.now() - lastAlertAt) < 4000) {
              toast(lastAlertMsg + " · ✅ মোট " + fmtNum((state.tenders || []).length) + "টি টেন্ডার");
            } else {
              toast("✅ রিফ্রেশ সম্পন্ন — " + fmtNum((state.tenders || []).length) + "টি টেন্ডার আপডেট হয়েছে");
            }
          });
        }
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
      if (save) { toggleSave(save.getAttribute("data-save")); return; }
      var share = e.target.closest("[data-share]");
      if (share) { shareTender(share.getAttribute("data-share")); return; }
    });

    document.addEventListener("click", function (e) {
      var shareAppBtn = e.target.closest("[data-share-app]");
      if (shareAppBtn) { e.preventDefault(); shareApp(); return; }
      var installLandingBtn = e.target.closest("[data-install-landing]");
      if (installLandingBtn) { e.preventDefault(); startInstall(true); return; }
      var installAppBtn = e.target.closest("[data-install-app]");
      if (installAppBtn) { e.preventDefault(); startInstall(); return; }
      var pol = e.target.closest("[data-policy]");
      if (!pol) return;
      e.preventDefault();
      openPolicy(pol.getAttribute("data-policy"));
    });

    $("#modal").addEventListener("submit", function (e) {
      if (!e.target) return;
      if (e.target.id === "saveSearchForm") {
        e.preventDefault();
        saveSearchFromForm(e.target);
      } else if (e.target.id === "changePasswordForm") {
        e.preventDefault();
        submitChangePassword(e.target);
      } else if (e.target.id === "forgotPasswordForm") {
        e.preventDefault();
        submitForgotPassword(e.target);
      } else if (e.target.id === "resetPasswordForm") {
        e.preventDefault();
        submitResetPassword(e.target);
      }
    });

    $("#modal").addEventListener("click", function (e) {
      if (e.target === $("#modal")) {
        if (state.pendingRecovery) { toast("পাসওয়ার্ড সেভ না করে বন্ধ করা যাবে না — নতুন পাসওয়ার্ড বসান।", "error"); return; }
        closeModal();
        return;
      }
      var close = e.target.closest("[data-close]");
      if (close) {
        if (state.pendingRecovery) { toast("পাসওয়ার্ড সেভ না করে বন্ধ করা যাবে না — নতুন পাসওয়ার্ড বসান।", "error"); return; }
        closeModal();
        return;
      }
      var accountPw = e.target.closest("[data-account-password]");
      if (accountPw) { openChangePassword(); return; }
      var copyApp = e.target.closest("[data-copy-app-link]");
      if (copyApp) { copyPlainText(APP_INSTALL_URL).then(copyAppLinkResult); return; }
      var shareNative = e.target.closest("[data-share-native]");
      if (shareNative) { nativeShareApp(); return; }
      var official = e.target.closest("[data-official]");
      if (official) { openOfficial(official.getAttribute("data-official")); return; }
      var copyOfficial = e.target.closest("[data-copy-official]");
      if (copyOfficial) { copyOfficialId(copyOfficial.getAttribute("data-copy-official")); return; }
      var save = e.target.closest("[data-save]");
      if (save) { toggleSave(save.getAttribute("data-save")); return; }
      var share = e.target.closest("[data-share]");
      if (share) { shareTender(share.getAttribute("data-share")); return; }
      var wa = e.target.closest("[data-wa]");
      if (wa) { shareWhatsApp(wa.getAttribute("data-wa")); return; }
      var ics = e.target.closest("[data-ics]");
      if (ics) { downloadTenderIcs(findTender(ics.getAttribute("data-ics"))); return; }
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
      if (e.key === "Escape") {
        if (state.pendingRecovery) { toast("পাসওয়ার্ড সেভ না করে বন্ধ করা যাবে না — নতুন পাসওয়ার্ড বসান।", "error"); return; }
        closeModal();
      }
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

    window.addEventListener("beforeinstallprompt", function (e) {
      e.preventDefault();
      installPrompt = e;
      $("#installBtn").classList.add("show");
      syncInstallUI();
      syncInstallLandingHint();
    });
    $("#installBtn").addEventListener("click", function () { startInstall(); });
    var installBannerBtn = $("#installBannerBtn");
    if (installBannerBtn) installBannerBtn.addEventListener("click", function () { startInstall(); });
    var closeInstall = $("#closeInstallBanner");
    if (closeInstall) {
      closeInstall.addEventListener("click", function () {
        writeJSON(STORE_INSTALL_HIDE, Date.now());
        hideInstallBanner();
      });
    }
    window.addEventListener("appinstalled", function () {
      installPrompt = null;
      $("#installBtn").classList.remove("show");
      hideInstallBanner();
      toast("অ্যাপ ইনস্টল হয়েছে ✅", "success");
      syncInstallUI();
      trackOpen(true);
    });

    document.addEventListener("visibilitychange", function () {
      if (document.hidden) return;
      pruneExpiredTenders();
      reloadTenders();
      if (state.user && (Date.now() - lastTrackAt) > 15 * 60 * 1000) trackOpen();
    });
    setInterval(function () { if (!document.hidden) reloadTenders(); }, 5 * 60 * 1000);
    setInterval(function () { if (!document.hidden) pruneExpiredTenders(); }, 60 * 1000);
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
    syncInstallUI();
    maybeOpenInstallLanding();
    restoreArea();
    renderDistricts();
    buildPlaceIndex();
    renderPlaceFilters();
    renderSavedSearches();
    registerSw();
    renderPublicPlans();
    if (!Cloud.configured()) {
      state.user = null;
      route();
      return;
    }
    Cloud.consumeAuthLink().then(function (link) {
      link = link || {};
      if (link.error) {
        toast("লিংকটির মেয়াদ শেষ বা লিংকটি ভুল — আবার “পাসওয়ার্ড ভুলে গেছেন?” চেষ্টা করুন।", "error");
      }
      return Cloud.getBootstrap().then(function (b) {
        state.bootstrap = b;
        state.allPlans = b.allPlans || b.plans || [];
        state.settings = b.settings || {};
        renderPublicPlans();
        syncModeUI();
        syncSupportLinks();
      }).catch(function () {
        renderPublicPlans();
      }).then(function () {
        if (link.recovery) {
          state.user = null;
          route();
          openResetPasswordModal();
          return;
        }
        if (Cloud.hasSession()) {
          return Cloud.getMe().then(function (data) {
            onMe(data);
          }).catch(function (err) {
            if (handleDeviceLoss(err)) return;
            if (isAuthError(err)) { try { Cloud.signOut(); } catch (e) {} }
            state.user = null;
            route();
          });
        }
        state.user = null;
        route();
      });
    });
  }

  boot();
})();
