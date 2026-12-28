/* E solution.in — tiny Supabase client (Auth + REST + Storage), no external library.
   Everything is protected by Row Level Security on the Supabase side. */
(function (global) {
  "use strict";

  var SESSION_KEY = "es_cloud_session_v1";
  var BUCKET = "payment-screenshots";
  var DOC_BUCKET = "customer-documents";
  var cfg = { url: "", anonKey: "" };

  function configure(c) {
    c = c || {};
    cfg.url = String(c.url || "").replace(/\/+$/, "");
    cfg.anonKey = String(c.anonKey || "");
  }
  function configured() { return !!(cfg.url && cfg.anonKey); }
  function apiUrl(path) { return cfg.url + path; }

  /* ---------- device identity (one user ID, one mobile) ---------- */
  var DEVICE_KEY = "es_device_id_v1";
  function randomDeviceId() {
    var id = "";
    try {
      if (window.crypto && window.crypto.getRandomValues) {
        var arr = new Uint8Array(16);
        window.crypto.getRandomValues(arr);
        for (var i = 0; i < arr.length; i++) id += ("0" + arr[i].toString(16)).slice(-2);
      }
    } catch (e) {}
    if (id.length < 8) {
      id = "";
      for (var j = 0; j < 32; j++) id += Math.floor(Math.random() * 16).toString(16);
    }
    return "d" + id;
  }
  function deviceId() {
    var id = "";
    try { id = localStorage.getItem(DEVICE_KEY) || ""; } catch (e) {}
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) {
      id = randomDeviceId();
      try { localStorage.setItem(DEVICE_KEY, id); } catch (e) {}
    }
    return id;
  }
  function isStandaloneWeb() {
    try {
      return !!((window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
        window.navigator.standalone === true);
    } catch (e) { return false; }
  }
  function deviceLabel() {
    var ua = navigator.userAgent || "";
    var os = "Device";
    if (/Android/i.test(ua)) os = "Android";
    else if (/iPhone|iPad|iPod/i.test(ua)) os = "iPhone/iPad";
    else if (/Windows/i.test(ua)) os = "Windows";
    else if (/Macintosh|Mac OS/i.test(ua)) os = "Mac";
    else if (/Linux/i.test(ua)) os = "Linux";
    var br = "Browser";
    if (/Edg\//i.test(ua)) br = "Edge";
    else if (/OPR\//i.test(ua)) br = "Opera";
    else if (/SamsungBrowser/i.test(ua)) br = "Samsung Internet";
    else if (/Firefox\//i.test(ua)) br = "Firefox";
    else if (/Chrome\//i.test(ua)) br = "Chrome";
    else if (/Safari\//i.test(ua)) br = "Safari";
    return (os + " · " + br + (isStandaloneWeb() ? " · অ্যাপ" : "")).slice(0, 120);
  }

  function CloudError(message, data) {
    var e = new Error(message || "cloud_error");
    e.name = "CloudError";
    e.data = data || null;
    return e;
  }

  function rawMessage(data) {
    if (!data) return "";
    if (typeof data === "string") return data;
    return String(data.message || data.msg || data.error_description || data.error || "");
  }

  function readJson(res) {
    return res.text().then(function (txt) {
      if (!txt) return {};
      try { return JSON.parse(txt); } catch (e) { return { message: txt }; }
    });
  }

  function baseHeaders(token) {
    return {
      apikey: cfg.anonKey,
      Authorization: "Bearer " + (token || cfg.anonKey)
    };
  }

  /* ---------- session ---------- */
  function loadSession() {
    try {
      var raw = localStorage.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function saveSession(data) {
    if (!data || !data.access_token) return null;
    var old = loadSession() || {};
    var session = {
      access_token: data.access_token,
      refresh_token: data.refresh_token || old.refresh_token || "",
      expires_at: Date.now() + ((Number(data.expires_in) || 3600) * 1000),
      user: data.user || old.user || null
    };
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch (e) {}
    return session;
  }
  function clearSession() {
    try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
  }
  function hasSession() { return !!loadSession(); }

  function refreshSession() {
    var s = loadSession();
    if (!s || !s.refresh_token) return Promise.reject(CloudError("AUTH_REQUIRED"));
    return fetch(apiUrl("/auth/v1/token?grant_type=refresh_token"), {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, baseHeaders()),
      body: JSON.stringify({ refresh_token: s.refresh_token })
    }).then(function (res) {
      return readJson(res).then(function (data) {
        if (!res.ok || !data.access_token) {
          clearSession();
          throw CloudError(rawMessage(data) || "AUTH_REQUIRED", data);
        }
        return saveSession(data);
      });
    });
  }

  function getValidSession() {
    var s = loadSession();
    if (!s || !s.access_token) return Promise.resolve(null);
    if (!s.expires_at || s.expires_at < Date.now() + 60000) {
      return refreshSession().catch(function () { return null; });
    }
    return Promise.resolve(s);
  }

  /* ---------- authenticated fetch (auto refresh once on 401) ---------- */
  function authedFetch(path, options) {
    options = options || {};
    return getValidSession().then(function (s) {
      if (!s) throw CloudError("AUTH_REQUIRED");
      function doFetch(token) {
        var headers = Object.assign({}, baseHeaders(token), options.headers || {});
        if (String(path || "").indexOf("/rest/v1/") === 0) headers["x-device-id"] = deviceId();
        return fetch(apiUrl(path), {
          method: options.method || "GET",
          headers: headers,
          body: options.body
        });
      }
      return doFetch(s.access_token).then(function (res) {
        if (res.status !== 401) return res;
        return refreshSession().then(function (fresh) {
          return doFetch(fresh.access_token);
        }).catch(function () {
          clearSession();
          throw CloudError("AUTH_REQUIRED");
        });
      });
    }).then(function (res) {
      if (res.ok) return res;
      return readJson(res).then(function (data) {
        throw CloudError(rawMessage(data) || "cloud_error", data);
      });
    });
  }

  function get(pathAndQuery) {
    return authedFetch("/rest/v1/" + pathAndQuery, {
      headers: { Accept: "application/json" }
    }).then(readJson);
  }

  function postJson(path, body) {
    return authedFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body || {})
    }).then(readJson);
  }

  function rpc(name, args) {
    return postJson("/rest/v1/rpc/" + name, args || {});
  }

  /* ---------- auth ---------- */
  function signUp(payload) {
    var data = {
      name: payload.name,
      company_name: payload.company_name || "",
      phone: payload.phone || "",
      plan_id: payload.plan_id ? Number(payload.plan_id) : null
    };
    return fetch(apiUrl("/auth/v1/signup"), {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, baseHeaders()),
      body: JSON.stringify({
        email: payload.email,
        password: payload.password,
        data: data
      })
    }).then(function (res) {
      return readJson(res).then(function (body) {
        if (!res.ok) throw CloudError(rawMessage(body) || "cloud_error", body);
        if (body && body.access_token) {
          saveSession(body);
          return { needsConfirmation: false, user: body.user };
        }
        return { needsConfirmation: true, user: body.user || body };
      });
    });
  }

  function signIn(email, password) {
    return fetch(apiUrl("/auth/v1/token?grant_type=password"), {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, baseHeaders()),
      body: JSON.stringify({ email: email, password: password })
    }).then(function (res) {
      return readJson(res).then(function (data) {
        if (!res.ok || !data.access_token) throw CloudError(rawMessage(data) || "cloud_error", data);
        var s = saveSession(data);
        var revoke = function () {
          return fetch(apiUrl("/auth/v1/logout"), {
            method: "POST",
            headers: baseHeaders(s.access_token)
          }).catch(function () {});
        };
        return rpc("register_device", { p_device_id: deviceId(), p_device_label: deviceLabel() }).then(function (reg) {
          if (reg && reg.ok === true) return { user: s.user };
          return revoke().then(function () {
            clearSession();
            throw CloudError((reg && reg.error) || "DEVICE_MISMATCH", reg);
          });
        }, function (err) {
          return revoke().then(function () {
            clearSession();
            throw err;
          });
        });
      });
    });
  }

  function signOut() {
    var s = loadSession();
    var done = function () { clearSession(); };
    if (!s || !s.access_token) { done(); return Promise.resolve(); }
    var release = rpc("release_device", { p_device_id: deviceId() }).catch(function () {});
    return release.then(function () {
      return fetch(apiUrl("/auth/v1/logout"), {
        method: "POST",
        headers: baseHeaders(s.access_token)
      }).catch(function () {});
    }).then(done);
  }
  function clearLocalSession() { clearSession(); }

  /* ---------- password reset / recovery links ---------- */
  function parseParamString(str) {
    var out = {};
    String(str || "").replace(/^[?#]/, "").split("&").forEach(function (pair) {
      if (!pair) return;
      var i = pair.indexOf("=");
      var k = i === -1 ? pair : pair.slice(0, i);
      var v = i === -1 ? "" : pair.slice(i + 1);
      try { out[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, " ")); } catch (e) {}
    });
    return out;
  }
  function cleanAuthUrl() {
    try {
      var u = new URL(location.href);
      u.hash = "";
      ["token_hash", "type", "error", "error_code", "error_description", "code"].forEach(function (k) {
        u.searchParams.delete(k);
      });
      history.replaceState(null, "", u.pathname + u.search);
    } catch (e) {}
  }
  /* Reads Supabase auth tokens from the URL after an email link click.
     Returns a Promise<{recovery?:boolean, error?:string}>. */
  function consumeAuthLink() {
    var hashParams = parseParamString(location.hash || "");
    var queryParams = parseParamString(location.search || "");
    var p = Object.assign({}, queryParams, hashParams);
    if (p.error_description || p.error) {
      cleanAuthUrl();
      return Promise.resolve({ error: p.error_description || p.error });
    }
    if (p.access_token && p.refresh_token) {
      saveSession({
        access_token: p.access_token,
        refresh_token: p.refresh_token,
        expires_in: Number(p.expires_in) || 3600,
        user: null
      });
      cleanAuthUrl();
      return Promise.resolve({ recovery: p.type === "recovery" });
    }
    if (p.token_hash && p.type) {
      cleanAuthUrl();
      return fetch(apiUrl("/auth/v1/verify"), {
        method: "POST",
        headers: Object.assign({ "Content-Type": "application/json" }, baseHeaders()),
        body: JSON.stringify({ token_hash: p.token_hash, type: p.type })
      }).then(function (res) {
        return readJson(res).then(function (data) {
          if (!res.ok || !data.access_token) return { error: rawMessage(data) || "verify_failed" };
          saveSession(data);
          return { recovery: p.type === "recovery" };
        });
      }).catch(function (err) { return { error: String((err && err.message) || "verify_failed") }; });
    }
    return Promise.resolve({});
  }
  function revokeSession() {
    var s = loadSession();
    clearSession();
    if (!s || !s.access_token) return Promise.resolve();
    return fetch(apiUrl("/auth/v1/logout"), {
      method: "POST",
      headers: baseHeaders(s.access_token)
    }).catch(function () {});
  }
  function updatePassword(password) {
    return authedFetch("/auth/v1/user", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ password: password })
    }).then(readJson);
  }
  function requestPasswordReset(email, redirectTo) {
    var url = apiUrl("/auth/v1/recover") + (redirectTo ? "?redirect_to=" + encodeURIComponent(redirectTo) : "");
    return fetch(url, {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, baseHeaders()),
      body: JSON.stringify({ email: email })
    }).then(function (res) {
      return readJson(res).then(function (body) {
        if (!res.ok) throw CloudError(rawMessage(body) || "cloud_error", body);
        return { ok: true };
      });
    });
  }
  function verifyPassword(email, password) {
    return fetch(apiUrl("/auth/v1/token?grant_type=password"), {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, baseHeaders()),
      body: JSON.stringify({ email: email, password: password })
    }).then(function (res) {
      return readJson(res).then(function (data) {
        if (!res.ok || !data.access_token) throw CloudError(rawMessage(data) || "Invalid login credentials", data);
        return true;
      });
    });
  }

  /* ---------- profile / session info ---------- */
  function effectiveStatus(profile) {
    if (!profile) return "pending";
    if (profile.role === "admin") return "active";
    if (profile.subscription_status === "active") {
      if (!profile.subscription_end) return "expired";
      var end = Date.parse(profile.subscription_end);
      if (!isNaN(end) && end <= Date.now()) return "expired";
    }
    return profile.subscription_status || "pending";
  }

  function ensureDevice(profile) {
    if (!profile || profile.role === "admin") return Promise.resolve(profile);
    var did = deviceId();
    if (profile.device_id === did) return Promise.resolve(profile);
    if (profile.device_id) {
      clearSession();
      return Promise.reject(CloudError("DEVICE_MISMATCH", profile));
    }
    if (profile.device_reset_at) {
      clearSession();
      return Promise.reject(CloudError("DEVICE_RESET", profile));
    }
    /* legacy profile that was never bound — bind this device once */
    return rpc("register_device", { p_device_id: did, p_device_label: deviceLabel() }).then(function (reg) {
      if (!reg || reg.ok !== true) {
        clearSession();
        throw CloudError((reg && reg.error) || "DEVICE_MISMATCH", reg);
      }
      profile.device_id = did;
      profile.device_label = deviceLabel();
      profile.device_bound_at = new Date().toISOString();
      return profile;
    });
  }

  function checkDevice() {
    return rpc("check_device", { p_device_id: deviceId() }).then(function (ok) { return ok === true; });
  }

  /* ---------- app usage / install analytics (fire-and-forget) ---------- */
  function trackAppOpen(opts) {
    opts = opts || {};
    return rpc("track_app_open", {
      p_device_id: deviceId(),
      p_label: deviceLabel(),
      p_installed: !!opts.installed,
      p_standalone: isStandaloneWeb(),
      p_version: String(opts.version || "")
    }).catch(function () { return null; });
  }

  function getMe() {
    return authedFetch("/auth/v1/user", { headers: { Accept: "application/json" } })
      .then(readJson)
      .then(function (user) {
        return Promise.all([
          get("profiles?id=eq." + encodeURIComponent(user.id) + "&select=*"),
          get("payment_requests?user_id=eq." + encodeURIComponent(user.id) + "&select=*&order=created_at.desc&limit=50")
        ]).then(function (res) {
          var profile = (Array.isArray(res[0]) && res[0][0]) || null;
          if (!profile) throw CloudError("PROFILE_MISSING");
          return ensureDevice(profile).then(function (p) {
            p.subscription_status = effectiveStatus(p);
            return { user: user, profile: p, paymentRequests: res[1] || [] };
          });
        });
      });
  }

  function publicGet(pathAndQuery) {
    return fetch(apiUrl("/rest/v1/" + pathAndQuery), {
      headers: Object.assign({ Accept: "application/json" }, baseHeaders())
    }).then(function (res) {
      return readJson(res).then(function (data) {
        if (res.ok) return data;
        throw CloudError(rawMessage(data) || "cloud_error", data);
      });
    });
  }

  function getBootstrap() {
    return Promise.all([
      publicGet("plans?select=*&order=sort_order.asc,id.asc"),
      publicGet("settings?select=key,value")
    ]).then(function (res) {
      var allPlans = res[0] || [];
      var settings = {};
      (res[1] || []).forEach(function (row) { settings[row.key] = row.value; });
      return {
        plans: allPlans.filter(function (p) { return p.is_active !== false; }),
        allPlans: allPlans,
        settings: settings
      };
    });
  }

  var TENDER_COLS = "id,title,ref_no,org,type,location,district,category,value,publish_date,closing_date,opening_date,source_url,pdf_url,summary,auto,demo,added_at,extended,updated_at";
  function fetchTenderPages(extraFilter) {
    /* Load tenders in pages (PostgREST caps each response around 1000 rows).
       Pages are requested in parallel batches of 10 with a deterministic id order;
       results are de-duplicated by id. Expired tenders are dropped server-side. */
    var PAGE = 1000;
    var BATCH = 10;
    var liveFilter = "&closing_date=gt." + encodeURIComponent(new Date().toISOString());
    var filter = liveFilter + (extraFilter || "");
    var all = [];
    var seen = {};
    var rounds = 0;
    function addRows(rows) {
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (!row || !row.id || seen[row.id]) continue;
        seen[row.id] = true;
        all.push(row);
      }
    }
    function page(off) {
      return get("tenders?select=" + TENDER_COLS + "&order=id.asc&limit=" + PAGE + "&offset=" + off + filter);
    }
    function batch(start) {
      rounds++;
      var jobs = [];
      for (var i = 0; i < BATCH; i++) {
        (function (off) {
          jobs.push(page(off).then(function (rows) {
            return { off: off, rows: rows || [] };
          }));
        })(start + i * PAGE);
      }
      return Promise.all(jobs).then(function (results) {
        results.sort(function (a, b) { return a.off - b.off; });
        var done = false;
        for (var j = 0; j < results.length; j++) {
          addRows(results[j].rows);
          if (results[j].rows.length < PAGE) { done = true; break; }
        }
        if (done || rounds >= 30) return all;
        return batch(start + BATCH * PAGE);
      });
    }
    /* First page alone: incremental syncs usually fit in one small request. */
    return page(0).then(function (first) {
      var firstRows = first || [];
      addRows(firstRows);
      if (firstRows.length < PAGE) return all;
      return batch(PAGE);
    });
  }
  function listTenders() {
    return fetchTenderPages("");
  }
  function listTendersSince(sinceIso) {
    /* Incremental sync: only rows that changed after sinceIso (still live). */
    if (!sinceIso) return listTenders();
    return fetchTenderPages("&updated_at=gt." + encodeURIComponent(String(sinceIso)));
  }

  /* ---------- private storage helpers ---------- */
  function uploadFileToBucket(bucket, file) {
    if (!file) return Promise.resolve(null);
    return getValidSession().then(function (s) {
      if (!s) throw CloudError("AUTH_REQUIRED");
      var uid = (s.user && s.user.id) || "";
      if (!uid) throw CloudError("AUTH_REQUIRED");
      var name = String(file.name || "file.jpg");
      var ext = (name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!ext) ext = "jpg";
      var path = uid + "/" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) + "." + ext;
      var encoded = path.split("/").map(encodeURIComponent).join("/");
      var headers = Object.assign({
        "Content-Type": file.type || "application/octet-stream",
        "x-upsert": "false"
      }, baseHeaders(s.access_token));
      return fetch(apiUrl("/storage/v1/object/" + bucket + "/" + encoded), {
        method: "POST",
        headers: headers,
        body: file
      }).then(function (res) {
        return readJson(res).then(function (data) {
          if (!res.ok) throw CloudError(rawMessage(data) || "cloud_error", data);
          return path;
        });
      });
    });
  }

  function signBucketUrl(bucket, path) {
    if (!path) return Promise.resolve("");
    var encoded = String(path).split("/").map(encodeURIComponent).join("/");
    return postJson("/storage/v1/object/sign/" + bucket + "/" + encoded, { expiresIn: 3600 })
      .then(function (data) {
        var u = data.signedURL || data.signedUrl || "";
        if (!u) return "";
        if (/^https?:\/\//i.test(u)) return u;
        if (u.indexOf("/storage/v1/") === 0) return cfg.url + u;
        if (u.indexOf("/object/") === 0) return cfg.url + "/storage/v1" + u;
        return cfg.url + "/storage/v1/" + u.replace(/^\/+/, "");
      });
  }

  /* ---------- payment requests ---------- */
  function uploadPaymentScreenshot(file) {
    if (!file) return Promise.resolve(null);
    return uploadFileToBucket(BUCKET, file);
  }

  function getPaymentScreenshotUrl(path) {
    return signBucketUrl(BUCKET, path);
  }

  function submitPaymentRequest(payload) {
    return rpc("submit_payment_request", {
      p_plan_id: Number(payload.plan_id),
      p_utr: String(payload.utr_number || "").trim(),
      p_method: String(payload.payment_method || "").trim(),
      p_notes: String(payload.notes || "").trim(),
      p_screenshot_path: payload.screenshot_path || null
    });
  }

  /* ---------- customer document vault (bidder file / work order) ---------- */
  var DOC_CHUNK = 40 * 1024 * 1024; /* Supabase Free single-object cap is 50 MB; split big files into 40 MB parts */

  function docPartCount(path) {
    var m = /\.p(\d+)\.[a-z0-9]+$/i.exec(String(path || ""));
    var n = m ? Number(m[1]) : 1;
    return (n >= 1 && n <= 20) ? n : 1;
  }
  function docPartPaths(path) {
    path = String(path || "");
    var n = docPartCount(path);
    if (!path || n <= 1) return path ? [path] : [];
    var out = [];
    for (var i = 1; i <= n; i++) out.push(path + ".part" + i);
    return out;
  }
  function blobTypeForDocPath(path) {
    var p = String(path || "").toLowerCase();
    if (/\.pdf$/.test(p)) return "application/pdf";
    if (/\.png$/.test(p)) return "image/png";
    if (/\.webp$/.test(p)) return "image/webp";
    if (/\.jpe?g$/.test(p)) return "image/jpeg";
    return "application/octet-stream";
  }
  function deleteStoragePrefixes(token, bucket, prefixes) {
    if (!prefixes || !prefixes.length) return Promise.resolve(true);
    return fetch(apiUrl("/storage/v1/object/" + bucket), {
      method: "DELETE",
      headers: Object.assign({ "Content-Type": "application/json" }, baseHeaders(token)),
      body: JSON.stringify({ prefixes: prefixes })
    }).then(function (res) {
      if (res.ok) return true;
      return readJson(res).then(function (data) { throw CloudError(rawMessage(data) || "cloud_error", data); });
    });
  }
  function uploadBlobToBucket(bucket, path, blob, token, onPartProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      var encoded = String(path).split("/").map(encodeURIComponent).join("/");
      xhr.open("POST", apiUrl("/storage/v1/object/" + bucket + "/" + encoded), true);
      xhr.setRequestHeader("apikey", cfg.anonKey);
      xhr.setRequestHeader("Authorization", "Bearer " + token);
      xhr.setRequestHeader("Content-Type", blob.type || "application/octet-stream");
      xhr.setRequestHeader("x-upsert", "false");
      if (xhr.upload && onPartProgress) {
        xhr.upload.onprogress = function (e) {
          if (e.lengthComputable) onPartProgress(e.loaded, e.total);
        };
      }
      xhr.onload = function () {
        var data = {};
        try { data = xhr.responseText ? JSON.parse(xhr.responseText) : {}; } catch (e) { data = { message: xhr.responseText }; }
        if (xhr.status >= 200 && xhr.status < 300) { resolve(path); return; }
        reject(CloudError(rawMessage(data) || ("HTTP_" + xhr.status), data));
      };
      xhr.onerror = function () { reject(CloudError("UPLOAD_FAILED")); };
      xhr.onabort = function () { reject(CloudError("UPLOAD_FAILED")); };
      xhr.send(blob);
    });
  }

  function uploadCustomerDocument(file, onProgress) {
    if (!file) return Promise.reject(CloudError("FILE_REQUIRED"));
    return getValidSession().then(function (s) {
      if (!s) throw CloudError("AUTH_REQUIRED");
      var uid = (s.user && s.user.id) || "";
      if (!uid) throw CloudError("AUTH_REQUIRED");
      var name = String(file.name || "file.jpg");
      var ext = (name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!ext) ext = "jpg";
      var size = Number(file.size) || 0;
      var count = Math.max(1, Math.ceil(size / DOC_CHUNK));
      var base = uid + "/" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) +
        (count > 1 ? ".p" + count : "") + "." + ext;
      var donePaths = [];
      function next(i) {
        if (i > count) return Promise.resolve(base);
        var start = (i - 1) * DOC_CHUNK;
        var end = Math.min(size, i * DOC_CHUNK);
        var blob = file.slice(start, end, file.type || "application/octet-stream");
        var path = count > 1 ? base + ".part" + i : base;
        return uploadBlobToBucket(DOC_BUCKET, path, blob, s.access_token, function (loaded) {
          if (onProgress) onProgress(Math.min(1, (start + loaded) / (size || 1)));
        }).then(function () {
          donePaths.push(path);
          if (onProgress) onProgress(Math.min(1, end / (size || 1)));
          return next(i + 1);
        }, function (err) {
          var cleanup = count > 1 ? donePaths : [];
          return deleteStoragePrefixes(s.access_token, DOC_BUCKET, cleanup).catch(function () {}).then(function () { throw err; });
        });
      }
      return next(1);
    });
  }

  function getCustomerDocumentUrl(path) {
    var parts = docPartPaths(path);
    if (!parts.length) return Promise.resolve("");
    if (parts.length === 1) return signBucketUrl(DOC_BUCKET, path);
    return Promise.all(parts.map(function (p) { return signBucketUrl(DOC_BUCKET, p); })).then(function (urls) {
      if (urls.some(function (u) { return !u; })) throw CloudError("PART_FETCH_FAILED");
      return Promise.all(urls.map(function (u) {
        return fetch(u).then(function (res) {
          if (!res.ok) throw CloudError("PART_FETCH_FAILED");
          return res.arrayBuffer();
        });
      }));
    }).then(function (bufs) {
      var total = 0;
      bufs.forEach(function (b) { total += b.byteLength; });
      var merged = new Uint8Array(total);
      var off = 0;
      bufs.forEach(function (b) { merged.set(new Uint8Array(b), off); off += b.byteLength; });
      var blob = new Blob([merged], { type: blobTypeForDocPath(path) });
      return URL.createObjectURL(blob);
    });
  }

  function listMyDocuments() {
    return getValidSession().then(function (s) {
      if (!s) throw CloudError("AUTH_REQUIRED");
      var uid = (s.user && s.user.id) || "";
      if (!uid) throw CloudError("AUTH_REQUIRED");
      return get("customer_documents?user_id=eq." + encodeURIComponent(uid) + "&select=*&order=created_at.desc&limit=200");
    });
  }

  function addCustomerDocument(payload) {
    return getValidSession().then(function (s) {
      if (!s) throw CloudError("AUTH_REQUIRED");
      var uid = (s.user && s.user.id) || "";
      if (!uid) throw CloudError("AUTH_REQUIRED");
      return authedFetch("/rest/v1/customer_documents", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", Prefer: "return=representation" },
        body: JSON.stringify({
          user_id: uid,
          doc_type: payload.doc_type || "bidder_file",
          title: payload.title || null,
          file_name: payload.file_name || null,
          file_size: payload.file_size || null,
          file_path: payload.file_path,
          notes: payload.notes || null
        })
      }).then(readJson);
    });
  }

  function deleteCustomerDocument(id, path) {
    return getValidSession().then(function (s) {
      if (!s) throw CloudError("AUTH_REQUIRED");
      var jobs = [];
      if (path) {
        jobs.push(deleteStoragePrefixes(s.access_token, DOC_BUCKET, docPartPaths(path)));
      }
      jobs.push(authedFetch("/rest/v1/customer_documents?id=eq." + encodeURIComponent(id), {
        method: "DELETE",
        headers: { Prefer: "return=minimal" }
      }).then(function () { return true; }));
      return Promise.all(jobs);
    });
  }

  /* ---------- admin ---------- */
  function adminListDocuments() {
    return get("customer_documents?select=*&order=created_at.desc&limit=500");
  }

  function adminListPayments() {
    return get("payment_requests?select=*&order=created_at.desc&limit=300");
  }
  function adminListCustomers() {
    return get("profiles?select=*&order=created_at.desc&limit=500");
  }
  function adminListPlans() {
    return get("plans?select=*&order=sort_order.asc,id.asc");
  }
  function adminReviewPayment(requestId, decision, note) {
    return rpc("admin_review_payment", {
      p_request_id: Number(requestId),
      p_decision: decision,
      p_note: note || null
    });
  }
  function adminSetSubscription(userId, action, planId, days, note) {
    return rpc("admin_set_subscription", {
      p_user_id: userId,
      p_action: action,
      p_plan_id: planId ? Number(planId) : null,
      p_days: days ? Number(days) : null,
      p_note: note || null
    });
  }
  function adminUpdatePlan(plan) {
    return rpc("admin_update_plan", {
      p_id: Number(plan.id),
      p_name_bn: plan.name_bn,
      p_price_inr: Number(plan.price_inr),
      p_duration_days: Number(plan.duration_days),
      p_badge: plan.badge || "",
      p_description: plan.description || "",
      p_features: plan.features || [],
      p_is_active: !!plan.is_active
    });
  }
  function adminUpdateSettings(settings) {
    return rpc("admin_update_settings", { p_settings: settings });
  }
  function adminResetDevice(userId) {
    return rpc("admin_reset_device", { p_user_id: userId });
  }
  function adminSetPassword(userId, password) {
    return rpc("admin_set_password", { p_user_id: userId, p_password: password });
  }
  function adminAppStats() {
    return rpc("admin_app_stats", {});
  }

  /* ---------- friendly errors ---------- */
  function errorMessage(err) {
    var msg = "";
    if (!err) return "কিছু ভুল হয়েছে, আবার চেষ্টা করুন।";
    if (typeof err === "string") msg = err;
    else msg = String(err.message || err.msg || err.error_description || err.error || "");
    var map = {
      AUTH_REQUIRED: "আগে লগইন করুন।",
      NO_REFRESH: "আবার লগইন করুন।",
      PROFILE_MISSING: "প্রোফাইল পাওয়া যায়নি — আবার লগইন করুন।",
      DEVICE_MISMATCH: "🔒 এই আইডি অন্য একটি মোবাইলে লগইন করা আছে। একটি আইডি একসাথে শুধু একটি মোবাইলে চলে। মোবাইল বদলালে অ্যাডমিনকে ডিভাইস রিসেট করতে বলুন।",
      DEVICE_RESET: "🔒 ডিভাইস রিসেট হয়েছে — এখন আবার লগইন করুন।",
      DEVICE_ID_INVALID: "ডিভাইস শনাক্ত করা যায়নি — আবার চেষ্টা করুন।",
      PLAN_NOT_FOUND: "প্ল্যানটি পাওয়া যায়নি।",
      UTR_REQUIRED: "UTR / Transaction ID দিন।",
      UTR_PENDING: "এই UTR আগেই জমা হয়েছে — অনুমোদনের অপেক্ষায় আছে।",
      FILE_REQUIRED: "আগে ফাইল বাছুন।",
      UPLOAD_FAILED: "আপলোড ব্যর্থ হয়েছে — ইন্টারনেট দেখে আবার চেষ্টা করুন।",
      PART_FETCH_FAILED: "ফাইলের অংশ আনতে সমস্যা হয়েছে — আবার চেষ্টা করুন।",
      ADMIN_ONLY: "শুধু অ্যাডমিন এই কাজ করতে পারবেন।",
      REQUEST_NOT_FOUND: "পেমেন্ট অনুরোধ পাওয়া যায়নি।",
      ALREADY_REVIEWED: "এই অনুরোধ আগেই দেখা হয়ে গেছে।",
      BAD_DECISION: "ভুল সিদ্ধান্ত।",
      CUSTOMER_NOT_FOUND: "কাস্টমার পাওয়া যায়নি।",
      PLAN_REQUIRED: "আগে একটি প্ল্যান বাছুন।",
      PASSWORD_TOO_SHORT: "পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।",
      PASSWORD_TOO_LONG: "পাসওয়ার্ড ৭২ অক্ষরের মধ্যে হতে হবে।",
      "Invalid login credentials": "ইমেইল বা পাসওয়ার্ড ভুল।",
      "User already registered": "এই ইমেইল আগে থেকেই নিবন্ধিত। লগইন করুন।",
      "Email not confirmed": "ইমেইল যাচাই করুন, তারপর লগইন করুন।",
      "Email not confirmed.": "ইমেইল যাচাই করুন, তারপর লগইন করুন।",
      "Password should be at least 6 characters.": "পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।",
      "New password should be different from the old password.": "নতুন পাসওয়ার্ড আগেরটির থেকে আলাদা হতে হবে।",
      "Email link is invalid or has expired": "লিংকটির মেয়াদ শেষ বা ভুল — আবার “পাসওয়ার্ড ভুলে গেছেন?” চেষ্টা করুন।",
      "Unable to validate email address: invalid format": "ইমেইল ঠিকানা ঠিক নেই।",
      "over_email_send_rate_limit": "অনেকবার চেষ্টা হয়েছে — কিছুক্ষণ পরে আবার চেষ্টা করুন।",
      "Failed to fetch": "সার্ভারে পৌঁছানো যাচ্ছে না — ইন্টারনেট দেখুন।",
      "Load failed": "সার্ভারে পৌঁছানো যাচ্ছে না — ইন্টারনেট দেখুন।"
    };
    if (map[msg]) return map[msg];
    if (!msg || msg === "cloud_error") return "কিছু ভুল হয়েছে, আবার চেষ্টা করুন।";
    // RPC errors can arrive as "UTR_PENDING" inside a longer message
    var keys = Object.keys(map);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].length > 3 && msg.indexOf(keys[i]) !== -1) return map[keys[i]];
    }
    return msg || "কিছু ভুল হয়েছে, আবার চেষ্টা করুন।";
  }

  global.Cloud = {
    configure: configure,
    configured: configured,
    hasSession: hasSession,
    signUp: signUp,
    signIn: signIn,
    signOut: signOut,
    clearLocalSession: clearLocalSession,
    consumeAuthLink: consumeAuthLink,
    revokeSession: revokeSession,
    updatePassword: updatePassword,
    requestPasswordReset: requestPasswordReset,
    verifyPassword: verifyPassword,
    adminSetPassword: adminSetPassword,
    deviceId: deviceId,
    deviceLabel: deviceLabel,
    checkDevice: checkDevice,
    trackAppOpen: trackAppOpen,
    getMe: getMe,
    getBootstrap: getBootstrap,
    listTenders: listTenders,
    listTendersSince: listTendersSince,
    uploadPaymentScreenshot: uploadPaymentScreenshot,
    getPaymentScreenshotUrl: getPaymentScreenshotUrl,
    submitPaymentRequest: submitPaymentRequest,
    uploadCustomerDocument: uploadCustomerDocument,
    getCustomerDocumentUrl: getCustomerDocumentUrl,
    listMyDocuments: listMyDocuments,
    addCustomerDocument: addCustomerDocument,
    deleteCustomerDocument: deleteCustomerDocument,
    adminListDocuments: adminListDocuments,
    adminListPayments: adminListPayments,
    adminListCustomers: adminListCustomers,
    adminListPlans: adminListPlans,
    adminReviewPayment: adminReviewPayment,
    adminSetSubscription: adminSetSubscription,
    adminUpdatePlan: adminUpdatePlan,
    adminUpdateSettings: adminUpdateSettings,
    adminResetDevice: adminResetDevice,
    adminAppStats: adminAppStats,
    effectiveStatus: effectiveStatus,
    errorMessage: errorMessage
  };
})(window);
