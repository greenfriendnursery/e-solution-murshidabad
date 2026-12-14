/* E solution — app logic */
(function () {
  "use strict";

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  var TYPE_LABEL = { block: "ব্লক", municipality: "পৌরসভা", department: "দপ্তর", auto: "নতুন" };
  var TYPE_BN = { block: "ব্লক", municipality: "পৌরসভা", department: "দপ্তর" };
  var STORE_TENDERS = "es_tenders_v1";
  var STORE_SAVED = "es_saved_v1";
  var STORE_DEMO_HIDE = "es_demo_hidden_v1";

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
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    try {
      return d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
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
  function authName(type, code) {
    var list = (window.AUTHORITIES && window.AUTHORITIES[type === "block" ? "blocks" : type === "municipality" ? "municipalities" : "departments"]) || [];
    for (var i = 0; i < list.length; i++) if (list[i][0] === code) return list[i][1];
    return code || "";
  }
  function districtBn(id) {
    var list = window.DISTRICTS || [];
    for (var i = 0; i < list.length; i++) if (list[i][0] === id) return list[i][1];
    return "";
  }
  function districtOf(t) {
    if (t.district) return t.district;
    if (t.auto) return "murshidabad";
    return "murshidabad";
  }
  /* auto tenders come from the portal without a clean type; fix them here */
  function normalizeTender(t) {
    if (t && t.auto && (!t.type || t.type === "auto")) t.type = t.cat || "department";
    if (t && t.auto && !t.type) t.type = "department";
    return t;
  }

  /* ---------- data ---------- */
  var hasLocal = Array.isArray(readJSON(STORE_TENDERS, null));
  var tenders = hasLocal ? readJSON(STORE_TENDERS, []) : (window.DEMO_TENDERS || []).slice();
  tenders = tenders.map(normalizeTender);
  var saved = readJSON(STORE_SAVED, []);
  if (!Array.isArray(saved)) saved = [];

  /* Published lists:
     - tenders.json     -> manually added / edited tenders (admin)
     - auto-tenders.json -> collected automatically from the official portal
     If this device has its own edited copy, that wins. */
  function fetchJson(url) {
    return fetch(url, { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; });
  }
  function asArray(d) {
    if (d && !Array.isArray(d) && typeof d === "object") return [d];
    return Array.isArray(d) ? d : [];
  }
  function refKey(t) {
    var a = String(t.refNo || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    var b = String(t.title || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    return a ? a + "|" + b : b;
  }
  var seenAutoCount = -1;
  function loadPublished() {
    if (hasLocal) return;
    Promise.all([
      fetchJson("tenders.json?v=" + Date.now()),
      fetchJson("auto-tenders.json?v=" + Date.now())
    ]).then(function (res) {
      var manual = asArray(res[0]).filter(function (t) { return t && t.title; }).map(normalizeTender);
      var auto = asArray(res[1]).filter(function (t) { return t && t.title; }).map(normalizeTender);
      var seen = {};
      var out = [];
      manual.forEach(function (t) { var k = refKey(t); if (k) seen[k] = 1; out.push(t); });
      auto.forEach(function (t) {
        var k = refKey(t);
        if (k && seen[k]) return;
        if (k) seen[k] = 1;
        out.push(t);
      });
      if (!out.length) return;
      if (seenAutoCount >= 0 && out.length > seenAutoCount) toast("🆕 নতুন টেন্ডার যোগ হয়েছে");
      seenAutoCount = out.length;
      tenders = out;
      renderStats();
      renderList();
      syncDemoBanner();
    }).catch(function () {});
  }

  var state = { q: "", type: "all", loc: "all", district: "all", sort: "closing", savedOnly: false };

  /* ---------- render: stats ---------- */
  function renderStats() {
    var active = 0, soon = 0;
    var seenDistricts = {};
    tenders.forEach(function (t) {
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
    $("#statAreas").textContent = areas || (window.DISTRICTS || []).length || 21;
  }

  /* ---------- render: district filter ---------- */
  function renderDistricts() {
    var sel = $("#districtFilter");
    if (!sel) return;
    var html = '<option value="all">সব জেলা</option>';
    (window.DISTRICTS || []).forEach(function (d) {
      html += '<option value="' + esc(d[0]) + '">' + esc(d[1]) + "</option>";
    });
    sel.innerHTML = html;
    sel.value = state.district;
  }

  /* ---------- render: location filter ---------- */
  function renderLocations() {
    var sel = $("#locFilter");
    var current = state.loc;
    var html = '<option value="all">সব এলাকা</option>';
    if (window.AUTHORITIES) {
      var groups = [
        ["blocks", "ব্লক"],
        ["municipalities", "পৌরসভা"],
        ["departments", "দপ্তর"]
      ];
      groups.forEach(function (g) {
        var items = window.AUTHORITIES[g[0]] || [];
        if (!items.length) return;
        html += '<optgroup label="' + esc(g[1]) + '">';
        items.forEach(function (it) {
          html += '<option value="' + esc(it[0]) + '">' + esc(it[1]) + "</option>";
        });
        html += "</optgroup>";
      });
    }
    sel.innerHTML = html;
    sel.value = current;
  }

  /* ---------- render: list ---------- */
  function filtered() {
    var q = state.q.trim().toLowerCase();
    var list = tenders.filter(function (t) {
      if (state.savedOnly && saved.indexOf(t.id) === -1) return false;
      if (state.type === "auto") {
        if (!t.auto) return false;
      } else if (state.type !== "all" && t.type !== state.type) return false;
      if (state.district !== "all" && districtOf(t) !== state.district) return false;
      if (state.loc !== "all" && t.location !== state.loc) return false;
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
    var place = districtBn(districtOf(t));
    var loc = t.auto ? place : (authName(t.type, t.location) || place || t.location || "");
    if (place && loc && loc !== place) loc = place + " · " + loc;
    if (!loc) loc = place;
    return '' +
      '<article class="card" data-type="' + esc(t.type) + '"' + (t.auto ? ' data-auto="1"' : '') + ' data-id="' + esc(t.id) + '">' +
        '<div class="card-top">' +
          '<span class="tag">' + esc(TYPE_LABEL[t.type] || t.type) + "</span>" +
          (t.auto ? '<span class="tag auto-tag">🤖 অটো</span>' : "") +
          (t.demo ? '<span class="tag demo-tag">ডেমো</span>' : "") +
          dueBadge(t.closingDate) +
        "</div>" +
        "<h3><button type=\"button\" data-open=\"" + esc(t.id) + "\">" + esc(t.title) + "</button></h3>" +
        '<p class="org">' + esc(loc) + (t.category ? " · " + esc(t.category) : "") + "</p>" +
        '<div class="meta">' +
          "<span>শেষ: <b>" + esc(fmtDate(t.closingDate)) + "</b></span>" +
          "<span>রেফ: <b>" + esc(t.refNo || "—") + "</b></span>" +
        "</div>" +
        '<div class="card-foot">' +
          '<div class="val">' + money(t.value) + "<small>টেন্ডার মূল্য</small></div>" +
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
    box.innerHTML = list.map(cardHTML).join("");
  }

  /* ---------- detail modal ---------- */
  function openDetail(id) {
    var t = null;
    for (var i = 0; i < tenders.length; i++) if (tenders[i].id === id) { t = tenders[i]; break; }
    if (!t) return;
    var isSaved = saved.indexOf(t.id) !== -1;
    var place = districtBn(districtOf(t));
    var loc = t.auto ? place : (authName(t.type, t.location) || place || t.location || "");
    if (place && loc && loc !== place) loc = place + " · " + loc;
    if (!loc) loc = place;
    var source = t.sourceUrl || "https://wbtenders.gov.in/";
    var sheet = $("#sheet");
    sheet.innerHTML = '' +
      '<div class="sheet-head">' +
        "<h2 id=\"mTitle\">" + esc(t.title) + "</h2>" +
        '<button class="close" type="button" data-close aria-label="বন্ধ">✕</button>' +
      "</div>" +
      '<div class="card-top">' +
        '<span class="tag">' + esc(TYPE_LABEL[t.type] || t.type) + "</span>" +
        (t.auto ? '<span class="tag auto-tag">🤖 অটো</span>' : "") +
        (t.demo ? '<span class="tag demo-tag">ডেমো ডেটা</span>' : "") +
        dueBadge(t.closingDate) +
      "</div>" +
      (t.summary && !t.auto ? '<p style="margin:10px 0 0;color:#3D4C63;font-size:13.5px">' + esc(t.summary) + "</p>" : "") +
      (t.auto ? '<p style="margin:8px 0 0;color:#7A5600;background:#FFF6DF;border:1px solid #F3D48A;border-radius:10px;padding:8px 10px;font-size:12px">🤖 স্বয়ংক্রিয়ভাবে সরকারি পোর্টাল থেকে এসেছে। দপ্তর ও টেন্ডার মূল্য এখনো যোগ হয়নি — পোর্টালে গিয়ে দেখুন।</p>' : "") +
      '<div class="detail-grid">' +
        "<div class=\"box\"><small>এলাকা / দপ্তর</small><b>" + esc(loc) + "</b></div>" +
        "<div class=\"box\"><small>রেফারেন্স নং</small><b>" + esc(t.refNo || "—") + "</b></div>" +
        "<div class=\"box\"><small>প্রকাশ</small><b>" + esc(fmtDate(t.publishDate)) + "</b></div>" +
        "<div class=\"box\"><small>জমা দেওয়ার শেষ</small><b>" + esc(fmtDate(t.closingDate)) + "</b></div>" +
        "<div class=\"box\"><small>খোলার তারিখ</small><b>" + esc(fmtDate(t.openingDate)) + "</b></div>" +
        "<div class=\"box\"><small>টেন্ডার মূল্য</small><b>" + money(t.value) + "</b></div>" +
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
    $("#sheet").innerHTML = '' +
      '<div class="sheet-head"><h2 id="mTitle">E solution সম্পর্কে</h2>' +
      '<button class="close" type="button" data-close aria-label="বন্ধ">✕</button></div>' +
      '<p style="font-size:13.5px;color:#3D4C63">E solution পশ্চিমবঙ্গের ২১ জেলার সরকারি টেন্ডার এক জায়গায় দেখায় — জেলা, ব্লক, পৌরসভা ও দপ্তর অনুযায়ী। উদ্দেশ্য — ঠিকাদার ও ব্যবসায়ীদের সময় বাঁচানো।</p>' +
      '<div class="detail-grid">' +
        '<div class="box"><small>কভারেজ</small><b>পশ্চিমবঙ্গের ২১ জেলা</b></div>' +
        '<div class="box"><small>মুর্শিদাবাদ</small><b>২৬ ব্লক · ৭ পৌরসভা</b></div>' +
        '<div class="box"><small>তথ্যের উৎস</small><b>সরকারি পোর্টাল</b></div>' +
        '<div class="box"><small>ভাষা</small><b>বাংলা</b></div>' +
      "</div>" +
      '<div class="detail-actions">' +
        '<a class="btn primary" href="https://wbtenders.gov.in/" target="_blank" rel="noopener">wbtenders.gov.in</a>' +
        '<a class="btn" href="https://tenders.wb.gov.in/" target="_blank" rel="noopener">tenders.wb.gov.in</a>' +
      "</div>" +
      '<p class="note"><b>গুরুত্বপূর্ণ:</b> E solution সরকারি সংস্থা নয়। টেন্ডারের তারিখ, নথি বা শর্ত বদলাতে পারে। চূড়ান্ত তথ্যের জন্য সর্বদা সরকারি পোর্টাল দেখুন।</p>';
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
    if ($("#modal").classList.contains("show")) openDetail(id);
  }

  function shareTender(id) {
    var t = null;
    for (var i = 0; i < tenders.length; i++) if (tenders[i].id === id) { t = tenders[i]; break; }
    if (!t) return;
    var text = t.title + "\nশেষ তারিখ: " + fmtDate(t.closingDate) + "\n" + (t.sourceUrl || "https://wbtenders.gov.in/");
    if (navigator.share) {
      navigator.share({ title: "E solution — টেন্ডার", text: text }).catch(function () {});
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(function () { toast("কপি হয়েছে"); }, function () { toast("কপি করা যায়নি"); });
    } else {
      toast(text);
    }
  }

  var toastTimer = null;
  function toast(msg) {
    var el = $("#toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 2200);
  }

  /* ---------- events ---------- */
  $("#q").addEventListener("input", function (e) {
    state.q = e.target.value;
    renderList();
  });

  $("#typeFilters").addEventListener("click", function (e) {
    var b = e.target.closest("[data-type]");
    if (!b) return;
    state.type = b.getAttribute("data-type");
    $$("#typeFilters .chip").forEach(function (x) { x.classList.toggle("active", x === b); });
    renderList();
  });

  $("#locFilter").addEventListener("change", function (e) {
    state.loc = e.target.value;
    renderList();
  });

  var districtSel = $("#districtFilter");
  if (districtSel) {
    districtSel.addEventListener("change", function (e) {
      state.district = e.target.value;
      /* block / department list only makes sense inside Murshidabad */
      if (state.district !== "all" && state.district !== "murshidabad") {
        state.loc = "all";
        $("#locFilter").value = "all";
      }
      renderList();
    });
  }

  $("#sortBy").addEventListener("change", function (e) {
    state.sort = e.target.value;
    renderList();
  });

  $("#list").addEventListener("click", function (e) {
    var open = e.target.closest("[data-open]");
    if (open) { openDetail(open.getAttribute("data-open")); return; }
    var save = e.target.closest("[data-save]");
    if (save) { toggleSave(save.getAttribute("data-save")); }
  });

  $("#modal").addEventListener("click", function (e) {
    if (e.target === $("#modal")) { closeModal(); return; }
    var close = e.target.closest("[data-close]");
    if (close) { closeModal(); return; }
    var save = e.target.closest("[data-save]");
    if (save) { toggleSave(save.getAttribute("data-save")); return; }
    var share = e.target.closest("[data-share]");
    if (share) { shareTender(share.getAttribute("data-share")); }
  });

  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") closeModal();
  });

  $("#infoBtn").addEventListener("click", openInfo);

  $("#closeDemo").addEventListener("click", function () {
    writeJSON(STORE_DEMO_HIDE, true);
    $("#demoBanner").style.display = "none";
  });
  function syncDemoBanner() {
    var any = tenders.some(function (t) { return !!t.demo; });
    $("#demoBanner").style.display = (!any || readJSON(STORE_DEMO_HIDE, false)) ? "none" : "";
  }

  $$(".bottomnav button").forEach(function (b) {
    b.addEventListener("click", function () {
      var nav = b.getAttribute("data-nav");
      $$(".bottomnav button").forEach(function (x) { x.classList.toggle("active", x === b); });
      if (nav === "home") { window.scrollTo({ top: 0, behavior: "smooth" }); state.savedOnly = false; renderList(); }
      if (nav === "list") { $(".toolbar").scrollIntoView({ behavior: "smooth", block: "start" }); state.savedOnly = false; renderList(); }
      if (nav === "saved") { state.savedOnly = true; $(".toolbar").scrollIntoView({ behavior: "smooth", block: "start" }); renderList(); }
      if (nav === "info") { openInfo(); }
    });
  });

  /* install prompt */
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

  /* init */
  renderStats();
  renderLocations();
  renderDistricts();
  renderList();
  loadPublished();
  syncDemoBanner();

  /* keep an open app fresh: new tenders appear without reloading */
  setInterval(function () { if (!document.hidden) loadPublished(); }, 5 * 60 * 1000);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) loadPublished();
  });

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").catch(function () {});
    });
  }
})();
