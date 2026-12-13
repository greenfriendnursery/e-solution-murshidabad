/* E solution — admin panel */
(function () {
  "use strict";
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var STORE = "es_tenders_v1";
  var PASS_KEY = "es_admin_pass";
  var DEFAULT_PASS = "esolution";

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function readJSON(k, f) { try { var r = localStorage.getItem(k); return r ? JSON.parse(r) : f; } catch (e) { return f; } }
  function writeJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  var tenders = null;
  function load() {
    var stored = readJSON(STORE, null);
    tenders = Array.isArray(stored) ? stored : (window.DEMO_TENDERS || []).slice();
  }
  function save() { writeJSON(STORE, tenders); }

  /* ---------- gate ---------- */
  function pass() { return localStorage.getItem(PASS_KEY) || DEFAULT_PASS; }
  function unlock() {
    $("#gate").style.display = "none";
    $("#panel").style.display = "block";
    load();
    renderList();
    loadAuto();
  }
  if (sessionStorage.getItem("es_admin_ok") === "1") unlock();
  $("#enter").addEventListener("click", function () {
    if ($("#pass").value === pass()) {
      sessionStorage.setItem("es_admin_ok", "1");
      unlock();
    } else {
      alert("পাসকোড ভুল।");
      $("#pass").value = "";
      $("#pass").focus();
    }
  });
  $("#pass").addEventListener("keydown", function (e) { if (e.key === "Enter") $("#enter").click(); });

  /* ---------- location select ---------- */
  function fillLocations(type, selected) {
    var groups = type === "block" ? "blocks" : type === "municipality" ? "municipalities" : "departments";
    var list = (window.AUTHORITIES && window.AUTHORITIES[groups]) || [];
    var html = "";
    list.forEach(function (it) {
      html += '<option value="' + esc(it[0]) + '">' + esc(it[1]) + "</option>";
    });
    $("#f_loc").innerHTML = html;
    if (selected) $("#f_loc").value = selected;
  }
  $("#f_type").addEventListener("change", function () { fillLocations(this.value); });

  /* ---------- form ---------- */
  function resetForm() {
    $("#tform").reset();
    $("#f_id").value = "";
    $("#f_type").value = "block";
    fillLocations("block");
    $("#formTitle").textContent = "➕ নতুন টেন্ডার যোগ করুন";
    $("#saveBtn").textContent = "সেভ করুন";
  }

  function toLocalInput(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var p = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  function edit(id) {
    var t = null;
    for (var i = 0; i < tenders.length; i++) if (tenders[i].id === id) { t = tenders[i]; break; }
    if (!t) return;
    $("#f_id").value = t.id;
    $("#f_title").value = t.title || "";
    $("#f_ref").value = t.refNo || "";
    $("#f_org").value = t.org || "";
    $("#f_type").value = t.type || "block";
    fillLocations(t.type || "block", t.location);
    $("#f_cat").value = t.category || "";
    $("#f_val").value = t.value || "";
    $("#f_pub").value = t.publishDate || "";
    $("#f_close").value = toLocalInput(t.closingDate);
    $("#f_open").value = toLocalInput(t.openingDate);
    $("#f_src").value = t.sourceUrl || "";
    $("#f_pdf").value = t.pdfUrl || "";
    $("#f_sum").value = t.summary || "";
    $("#formTitle").textContent = "✏️ টেন্ডার সম্পাদনা";
    $("#saveBtn").textContent = "আপডেট করুন";
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  $("#tform").addEventListener("submit", function (e) {
    e.preventDefault();
    var id = $("#f_id").value;
    var obj = {
      id: id || ("t-" + Date.now()),
      title: $("#f_title").value.trim(),
      refNo: $("#f_ref").value.trim(),
      org: $("#f_org").value.trim(),
      type: $("#f_type").value,
      location: $("#f_loc").value,
      category: $("#f_cat").value.trim(),
      value: $("#f_val").value === "" ? null : Number($("#f_val").value),
      publishDate: $("#f_pub").value,
      closingDate: $("#f_close").value,
      openingDate: $("#f_open").value,
      sourceUrl: $("#f_src").value.trim() || "https://wbtenders.gov.in/",
      pdfUrl: $("#f_pdf").value.trim(),
      summary: $("#f_sum").value.trim(),
      demo: false
    };
    if (!obj.title) { alert("টেন্ডারের নাম দিন।"); return; }
    if (!obj.closingDate) { alert("জমার শেষ তারিখ দিন।"); return; }
    if (id) {
      for (var i = 0; i < tenders.length; i++) if (tenders[i].id === id) { tenders[i] = obj; break; }
    } else {
      tenders.unshift(obj);
    }
    save();
    renderList();
    resetForm();
    alert("✅ সেভ হয়েছে।");
  });

  $("#cancelBtn").addEventListener("click", resetForm);

  /* ---------- list ---------- */
  function renderList() {
    $("#total").textContent = tenders.length;
    if (!tenders.length) {
      $("#alist").innerHTML = '<div class="empty" style="padding:20px">কোনো টেন্ডার নেই। উপরে যোগ করুন।</div>';
      return;
    }
    $("#alist").innerHTML = tenders.map(function (t) {
      return '<div class="aitem">' +
        '<div class="txt"><b>' + esc(t.title) + "</b>" +
        "<small>" + esc((t.type === "block" ? "ব্লক" : t.type === "municipality" ? "পৌরসভা" : "দপ্তর")) +
        " · " + esc(t.location) + " · শেষ " + esc(t.closingDate ? t.closingDate.replace("T", " ") : "—") +
        (t.demo ? " · ডেমো" : "") + "</small></div>" +
        '<div class="acts">' +
          '<button class="mini" type="button" data-edit="' + esc(t.id) + '">✏️</button>' +
          '<button class="mini del" type="button" data-del="' + esc(t.id) + '">🗑️</button>' +
        "</div>" +
      "</div>";
    }).join("");
  }

  $("#alist").addEventListener("click", function (e) {
    var ed = e.target.closest("[data-edit]");
    if (ed) { edit(ed.getAttribute("data-edit")); return; }
    var del = e.target.closest("[data-del]");
    if (del) {
      var id = del.getAttribute("data-del");
      if (!confirm("এই টেন্ডারটি মুছে ফেলবেন?")) return;
      tenders = tenders.filter(function (t) { return t.id !== id; });
      save(); renderList();
    }
  });

  /* ---------- auto collected tenders ---------- */
  var autoItems = [];
  function renderAuto() {
    var panel = $("#autoPanel");
    if (!autoItems.length) { panel.style.display = "none"; return; }
    $("#autoTotal").textContent = autoItems.length;
    $("#autolist").innerHTML = autoItems.map(function (t, i) {
      return '<div class="aitem">' +
        '<div class="txt"><b>' + esc(t.title) + "</b>" +
        "<small>শেষ " + esc(t.closingDate ? String(t.closingDate).replace("T", " ") : "—") +
        (t.refNo ? " · " + esc(t.refNo) : "") + "</small></div>" +
        '<div class="acts"><button class="mini" type="button" data-auto="' + i + '">➕ যোগ</button></div>' +
      "</div>";
    }).join("");
    panel.style.display = "block";
  }
  function loadAuto() {
    fetch("auto-tenders.json?v=" + Date.now(), { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        var arr = Array.isArray(d) ? d : (d && typeof d === "object" ? [d] : []);
        autoItems = arr.filter(function (t) { return t && t.title; });
        renderAuto();
      })
      .catch(function () {});
  }

  $("#autolist").addEventListener("click", function (e) {
    var b = e.target.closest("[data-auto]");
    if (!b) return;
    var t = autoItems[Number(b.getAttribute("data-auto"))];
    if (!t) return;
    $("#f_id").value = "";
    $("#f_title").value = t.title || "";
    $("#f_ref").value = t.refNo || "";
    $("#f_org").value = t.org || "";
    $("#f_val").value = t.value || "";
    $("#f_close").value = toLocalInput(t.closingDate);
    $("#f_open").value = toLocalInput(t.openingDate);
    $("#f_src").value = t.sourceUrl || "https://wbtenders.gov.in/";
    $("#f_sum").value = "";
    $("#f_type").value = "department";
    fillLocations("department");
    $("#formTitle").textContent = "➕ নতুন টেন্ডার যোগ করুন";
    $("#saveBtn").textContent = "সেভ করুন";
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  /* ---------- import / export ---------- */
  $("#exportBtn").addEventListener("click", function () {
    var pub = tenders.filter(function (t) { return !t.demo; });
    if (!pub.length) { alert("আসল টেন্ডার নেই। আগে উপরের ফর্মে যোগ করুন।"); return; }
    var msg = pub.length + "টি টেন্ডার ডাউনলোড হবে।" +
      (tenders.length > pub.length ? "\n(" + (tenders.length - pub.length) + "টি ডেমো বাদ যাবে।)" : "") +
      "\n\nএই tenders.json ফাইলটি GitHub-এ আপলোড করলেই সবাই দেখতে পাবে।";
    if (!confirm(msg)) return;
    var blob = new Blob([JSON.stringify(pub, null, 2)], { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "tenders.json";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1500);
  });

  $("#importFile").addEventListener("change", function (e) {
    var f = e.target.files && e.target.files[0];
    if (!f) return;
    var r = new FileReader();
    r.onload = function () {
      try {
        var data = JSON.parse(r.result);
        if (!Array.isArray(data)) throw new Error("array নয়");
        tenders = data;
        save(); renderList();
        alert("✅ " + data.length + "টি টেন্ডার আপলোড হয়েছে।");
      } catch (err) {
        alert("ফাইলটি ঠিক নেই: " + err.message);
      }
      e.target.value = "";
    };
    r.readAsText(f);
  });

  $("#resetBtn").addEventListener("click", function () {
    if (!confirm("সব পরিবর্তন মুছে ডেমো তালিকায় ফিরে যাবেন?")) return;
    localStorage.removeItem(STORE);
    load(); renderList();
    alert("ডেমোতে রিসেট হয়েছে।");
  });

  $("#logoutBtn").addEventListener("click", function () {
    sessionStorage.removeItem("es_admin_ok");
    location.reload();
  });

  fillLocations("block");
})();
