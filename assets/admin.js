/* ============================================================
   ADMIN
   Everything saved here lives on this tablet (localStorage +
   IndexedDB) and overrides the defaults in config.js. Nothing is
   written back to the code, so a reset always gets you home.
   ============================================================ */
(function () {
  "use strict";

  const $ = id => document.getElementById(id);

  /* Which settings each form field maps to, and how to read it. */
  const FIELDS = {
    BOOTH_NAME: "text", EVENT_NAME: "text", TAGLINE: "text",
    START_LABEL: "text", FOOTER_LINE: "text", ADMIN_PIN: "text",
    CAMERA_FACING: "text", DITHER: "text", CUT_MODE: "text", ORIENTATION: "text",
    PRINT_WIDTH_DOTS: "int", FEED_BEFORE_CUT: "int",
    PHOTO_DOT_SIZE: "int", COUNTDOWN_SECONDS: "int",
    AUTO_PRINT_COPIES: "int", IDLE_RESET_SECONDS: "int",
    KEEP_LOCAL_COPIES: "int", CAMERA_IDEAL_WIDTH: "int", MAX_COPIES: "int",
    ASK_COPIES: "bool", AUTO_SEQUENCE: "bool", AUTO_SEQUENCE_GAP: "int",
    REMOTE_SHUTTER: "bool", SHUTTER_MEDIA_KEYS: "bool", SHUTTER_ANY_KEY: "bool",
    SHUTTER_KEYS: "list",
    PRINT_SPEED: "intOrNull", PRINT_DENSITY: "intOrNull",
    PHOTO_GAMMA: "float", PHOTO_LOCAL_CONTRAST: "float", PHOTO_SHARPEN: "float",
    MIRROR_PREVIEW: "bool", PHOTO_AUTO_LEVELS: "bool",
    ALLOW_GUEST_PRINT: "bool", UPLOAD_PHOTOS: "bool", SHOW_QR: "bool"
  };

  /* Trim a pasted REST/auth/storage endpoint down to the project
     origin. Defined locally as well as in settings.js so a stale
     cached copy of that file can't reintroduce a malformed URL. */
  function tidyUrl(raw) {
    let u = String(raw == null ? "" : raw).trim();
    if (!u) return "";
    u = u.replace(/\/+$/, "");
    u = u.replace(/\/(rest|auth|storage|realtime)\/v\d.*$/i, "");
    return u.replace(/\/+$/, "");
  }

  function toast(msg, isError) {
    const t = $("toast");
    t.textContent = msg;
    t.className = "toast show" + (isError ? " err" : "");
    clearTimeout(t._t);
    t._t = setTimeout(() => { t.className = "toast"; }, isError ? 7000 : 3000);
  }

  /* ---------- PIN gate ---------- */

  function unlock() {
    const cfg = window.Settings.load();
    const want = String(cfg.ADMIN_PIN == null ? "" : cfg.ADMIN_PIN);
    if (!want || $("pin").value === want) {
      $("gate").hidden = true;
      $("admin").hidden = false;
      start();
    } else {
      toast("That PIN doesn't match", true);
      $("pin").value = "";
      $("pin").focus();
    }
  }

  /* ---------- form <-> settings ---------- */

  function fill() {
    const cfg = window.Settings.load();
    // read-only: these come from config.js, not the tablet
    $("f_SUPABASE_URL").value = tidyUrl(cfg.SUPABASE_URL);
    $("f_SUPABASE_ANON_KEY").value = String(cfg.SUPABASE_ANON_KEY || "");
    Object.keys(FIELDS).forEach(function (k) {
      const el = $("f_" + k);
      if (!el) return;
      const v = cfg[k];
      if (FIELDS[k] === "list") { el.value = (v || []).join(", "); return; }
      if (FIELDS[k] === "bool") el.checked = !!v;
      else if (v === null || v === undefined) el.value = "";
      else if (k === "SUPABASE_URL") el.value = tidyUrl(v);
      else el.value = String(v);
    });
  }

  function collect() {
    const out = {};
    let bad = null;
    Object.keys(FIELDS).forEach(function (k) {
      const el = $("f_" + k);
      if (!el) return;
      const kind = FIELDS[k];
      if (kind === "bool") { out[k] = el.checked; return; }
      const raw = el.value.trim();
      if (kind === "intOrNull") {
        out[k] = raw === "" ? null : parseInt(raw, 10);
        if (raw !== "" && isNaN(out[k])) bad = bad || k;
        return;
      }
      if (kind === "int") {
        const n = parseInt(raw, 10);
        if (isNaN(n)) { bad = bad || k; return; }
        out[k] = n;
        return;
      }
      if (kind === "list") {
        out[k] = raw.split(",").map(x => x.trim()).filter(Boolean);
        return;
      }
      if (kind === "float") {
        const n = parseFloat(raw);
        if (isNaN(n)) { bad = bad || k; return; }
        out[k] = n;
        return;
      }
      out[k] = raw;
    });
    if (out.SUPABASE_URL) out.SUPABASE_URL = tidyUrl(out.SUPABASE_URL);
    return { values: out, bad: bad };
  }

  function save() {
    const got = collect();
    if (got.bad) {
      toast("Check the " + got.bad.toLowerCase().replace(/_/g, " ") + " field — that isn't a number", true);
      return;
    }
    if (!String(got.values.BOOTH_NAME || "").trim()) {
      toast("The booth needs a name", true);
      return;
    }
    if (window.Settings.save(got.values)) {
      window.Settings.applyOrientation();
      toast("Saved. The booth picks this up on its next load.");
    } else {
      toast("Couldn't save — the tablet may be blocking storage", true);
    }
  }

  /* ---------- layouts ---------- */

  function drawThumb(canvas, frame) {
    const sc = 70 / frame.width;
    canvas.width = Math.round(frame.width * sc);
    canvas.height = Math.round(frame.height * sc);
    const c = canvas.getContext("2d");
    c.fillStyle = "#fff";
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.fillStyle = "#cfc8e8";
    c.strokeStyle = "#1a1626";
    c.lineWidth = 1;
    frame.slots.forEach(function (s) {
      c.fillRect(s.x * sc, s.y * sc, s.w * sc, s.h * sc);
      c.strokeRect(s.x * sc, s.y * sc, s.w * sc, s.h * sc);
    });

    // uploaded artwork sits on top of the slot boxes
    if (frame.overlayLocal) {
      window.Settings.getTemplate(frame.overlayLocal).then(function (blob) {
        if (!blob) return;
        return createImageBitmap(blob).then(function (bmp) {
          c.drawImage(bmp, 0, 0, canvas.width, canvas.height);
        });
      }).catch(function () {});
    }
  }

  /* Friendly names for the layout's text keys. The keys themselves
     are layout structure; these are what an operator reads. */
  const WORD_LABELS = {
    masthead: "Masthead",
    h1: "Headline",
    h2: "Second line",
    bar1: "Banner above the photos",
    bar2: "Banner at the bottom",
    k1: "Between photos",
    k2: "Between photos (2)",
    k3: "Between photos (3)",
    earL: "Top left",
    earC: "Top centre",
    earR: "Top right"
  };

  /** Inline editor for one layout's printed wording. */
  function openWords(f) {
    const wrap = $("tplList");
    const rows = Array.prototype.slice.call(wrap.children);
    const mine = rows.filter(r => r.dataset && r.dataset.frame === f.id)[0];
    if (!mine) return;

    const cur = window.Settings.frameText(f);
    const panel = document.createElement("div");
    panel.className = "box";
    panel.dataset.words = f.id;
    panel.style.cssText = "margin:0 0 12px;padding:12px 14px";

    const h = document.createElement("p");
    h.className = "note";
    h.style.margin = "0 0 10px";
    h.textContent = "Printed on " + f.name + ". Long lines shrink to fit rather than run off the paper.";
    panel.appendChild(h);

    const inputs = {};
    Object.keys(f.text).forEach(function (key) {
      const lab = document.createElement("label");
      const sp = document.createElement("span");
      sp.className = "lb";
      sp.textContent = WORD_LABELS[key] || key;
      const inp = document.createElement("input");
      inp.type = "text";
      inp.value = cur[key] == null ? "" : cur[key];
      inputs[key] = inp;
      lab.appendChild(sp);
      lab.appendChild(inp);
      panel.appendChild(lab);
    });

    const bar = document.createElement("div");
    bar.style.cssText = "display:flex;gap:8px;margin-top:10px";

    const save = document.createElement("button");
    save.className = "btn sm go";
    save.textContent = "Save words";
    save.onclick = function () {
      const patch = {};
      Object.keys(inputs).forEach(k => { patch[k] = inputs[k].value; });
      window.Settings.saveFrameText(f.id, patch);
      renderTemplates();
      toast("Wording saved");
    };

    const undo = document.createElement("button");
    undo.className = "btn sm alt";
    undo.textContent = "Back to default";
    undo.onclick = function () {
      window.Settings.resetFrameText(f.id);
      renderTemplates();
      openWords(f);
      toast("Wording reset");
    };

    bar.appendChild(save);
    bar.appendChild(undo);
    panel.appendChild(bar);
    mine.parentNode.insertBefore(panel, mine.nextSibling);
    panel.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  function renderTemplates() {
    const wrap = $("tplList");
    wrap.innerHTML = "";
    const cfg = window.Settings.load();
    const hidden = cfg.HIDDEN_FRAMES || [];
    const custom = window.Settings.customFrames();
    const all = (window.BUILTIN_FRAMES || []).concat(custom);

    all.forEach(function (f) {
      const isCustom = custom.some(c => c.id === f.id);
      const row = document.createElement("div");
      row.className = "tpl";
      row.dataset.frame = f.id;

      const cv = document.createElement("canvas");
      drawThumb(cv, f);

      const meta = document.createElement("div");
      meta.className = "meta";
      const mm = Math.round(Math.max.apply(null, f.slots.map(s => s.w)) / 203 * 25.4);
      meta.innerHTML = '<div class="nm"></div><div class="sub">' +
        f.shots + ' photo' + (f.shots > 1 ? 's' : '') + ' · ' + mm + 'mm wide' +
        (f.overlayLocal ? ' · <span class="pill">template</span>'
                        : isCustom ? ' · <span class="pill">yours</span>' : '') + '</div>';
      meta.querySelector(".nm").textContent = f.name;

      const acts = document.createElement("div");
      acts.style.cssText = "display:flex;flex-direction:column;gap:6px";

      const off = hidden.indexOf(f.id) !== -1;
      const tog = document.createElement("button");
      tog.className = "btn sm " + (off ? "alt" : "go");
      tog.textContent = off ? "Off" : "On";
      tog.onclick = function () {
        const h = (window.Settings.load().HIDDEN_FRAMES || []).slice();
        const i = h.indexOf(f.id);
        if (i === -1) h.push(f.id); else h.splice(i, 1);
        window.Settings.save({ HIDDEN_FRAMES: h });
        renderTemplates();
      };
      acts.appendChild(tog);

      /* Animation is per layout, so a busy queue can run a still-only
         strip while the premium one moves. */
      const noGif = (cfg.NO_GIF_FRAMES || []).indexOf(f.id) !== -1;
      const animOff = noGif || f.gif === false;
      const gtog = document.createElement("button");
      gtog.className = "btn sm " + (animOff ? "alt" : "blue");
      gtog.textContent = animOff ? "GIF off" : "GIF on";
      gtog.title = "Three-frame animated strip for the QR, save and share";
      gtog.onclick = function () {
        const g = (window.Settings.load().NO_GIF_FRAMES || []).slice();
        const i = g.indexOf(f.id);
        if (i === -1) g.push(f.id); else g.splice(i, 1);
        window.Settings.save({ NO_GIF_FRAMES: g });
        renderTemplates();
      };
      acts.appendChild(gtog);

      // Built-in layouts carry their own wording. Uploaded ones have
      // artwork instead, so there is nothing to type.
      if (f.text) {
        const wtog = document.createElement("button");
        wtog.className = "btn sm alt";
        wtog.textContent = "Words";
        wtog.onclick = function () {
          const open = row.nextSibling && row.nextSibling.dataset &&
                       row.nextSibling.dataset.words === f.id;
          renderTemplates();
          if (!open) openWords(f);
        };
        acts.appendChild(wtog);
      }

      if (isCustom) {
        const del = document.createElement("button");
        del.className = "btn sm warn";
        del.textContent = "Delete";
        del.onclick = function () {
          if (!confirm('Delete the layout "' + f.name + '"?')) return;
          window.Settings.saveCustomFrames(custom.filter(c => c.id !== f.id));
          if (f.overlayLocal) {
            window.Settings.deleteTemplate(f.overlayLocal).catch(() => {});
          }
          renderTemplates();
          toast("Layout deleted");
        };
        acts.appendChild(del);
      }

      row.appendChild(cv);
      row.appendChild(meta);
      row.appendChild(acts);
      wrap.appendChild(row);
    });
  }

  /* Lay slots out across the full printable width. One column for
     1-3 photos, two columns for 4 or more. */
  function buildLayout(name, shots, ratio) {
    const W = 576, M = 16, GAP = 16, TOP = 140, BOTTOM = 130;
    const cols = shots >= 4 ? 2 : 1;
    const rows = Math.ceil(shots / cols);
    const sw = Math.floor((W - M * 2 - (cols - 1) * (cols > 1 ? 8 : 0)) / cols);
    const sh = Math.round(sw / ratio);
    const slots = [];
    for (let i = 0; i < shots; i++) {
      const r = Math.floor(i / cols), c = i % cols;
      slots.push({
        x: M + c * (sw + 8),
        y: TOP + r * (sh + GAP),
        w: sw,
        h: sh
      });
    }
    const height = TOP + rows * sh + (rows - 1) * GAP + BOTTOM;
    return {
      id: "c" + Date.now().toString(36),
      name: name,
      width: W,
      height: height,
      shots: shots,
      header: true,
      slots: slots
    };
  }

  function addPlainLayout() {
    const name = $("t_name").value.trim();
    if (!name) { toast("Give the layout a name", true); return; }
    const shots = parseInt($("t_shots").value, 10);
    const ratio = parseFloat($("t_ratio").value);
    const f = buildLayout(name, shots, ratio);
    const list = window.Settings.customFrames();
    list.push(f);
    if (window.Settings.saveCustomFrames(list)) {
      $("t_name").value = "";
      renderTemplates();
      toast('Added "' + name + '"');
    } else {
      toast("Couldn't save the layout", true);
    }
  }

  /* ---------- uploaded templates ---------- */

  let pending = null;   // { blob, detected, img }

  async function inspectTemplate(file) {
    const report = $("u_report");
    const text = $("u_text");
    const btn = $("btnAddTemplate");
    pending = null;
    btn.disabled = true;

    if (!file) { report.style.display = "none"; return; }

    const cfg = window.Settings.load();
    let bmp;
    try {
      bmp = await createImageBitmap(file);
    } catch (e) {
      report.style.display = "block";
      text.innerHTML = "That file couldn't be opened as an image.";
      return;
    }

    const found = window.Imaging.detectSlots(bmp, cfg.PRINT_WIDTH_DOTS || 576);

    // preview: the artwork over a checkerboard so holes are obvious
    const cv = $("u_prev");
    const pw = 150, ph = Math.round(bmp.height / bmp.width * pw);
    cv.width = pw; cv.height = ph;
    const c = cv.getContext("2d");
    c.clearRect(0, 0, pw, ph);
    c.drawImage(bmp, 0, 0, pw, ph);
    c.strokeStyle = "#ff4d6d";
    c.lineWidth = 2;
    const k = pw / found.width;
    found.slots.forEach(sl => c.strokeRect(sl.x * k, sl.y * k, sl.w * k, sl.h * k));

    report.style.display = "block";

    if (!found.slots.length) {
      text.innerHTML = found.coverage < 0.001
        ? "<b>No see-through areas found.</b> This looks like a flat image. " +
          "Punch holes where the photos go and export as PNG with transparency."
        : "<b>Found transparency, but no usable photo holes.</b> They may be " +
          "too small or an odd shape. Each hole should be a clear rectangle.";
      return;
    }

    const mm = s => Math.round(s / 203 * 25.4);
    const rows = found.slots.map((sl, i) =>
      (i + 1) + ". " + mm(sl.w) + " x " + mm(sl.h) + "mm").join("<br>");
    text.innerHTML = "<b>" + found.slots.length + " photo " +
      (found.slots.length === 1 ? "slot" : "slots") + " found</b><br>" +
      "Strip " + mm(found.width) + "mm wide, " + mm(found.height) + "mm long<br>" +
      "<span style=\"color:var(--ink-soft)\">" + rows + "</span>";

    pending = { blob: file, detected: found };
    btn.disabled = false;
  }

  async function addTemplate() {
    if (!pending) return;
    const name = $("u_name").value.trim() || ($("u_file").files[0] || {}).name || "Template";
    const id = "t" + Date.now().toString(36);
    const d = pending.detected;

    try {
      await window.Settings.saveTemplate(id, pending.blob);
    } catch (e) {
      toast("Couldn't store the template: " + e.message, true);
      return;
    }

    const frame = {
      id: id,
      name: name.replace(/\.(png|webp)$/i, ""),
      width: d.width,
      height: d.height,
      shots: d.slots.length,
      header: false,          // the artwork supplies its own wording
      slots: d.slots,
      overlayLocal: id
    };
    const list = window.Settings.customFrames();
    list.push(frame);
    if (!window.Settings.saveCustomFrames(list)) {
      toast("Couldn't save the layout", true);
      return;
    }
    $("u_name").value = "";
    $("u_file").value = "";
    $("u_report").style.display = "none";
    $("btnAddTemplate").disabled = true;
    pending = null;
    renderTemplates();
    toast('Added "' + frame.name + '" with ' + frame.shots + ' photo slots');
  }

  /* ---------- photos ---------- */

  let urls = [];
  function freeUrls() {
    urls.forEach(u => URL.revokeObjectURL(u));
    urls = [];
  }

  function renderPhotos() {
    const wrap = $("shotList");
    freeUrls();
    wrap.innerHTML = "";
    $("photoNote").textContent = "Loading…";

    window.Settings.listPrints().then(function (rows) {
      const cfg = window.Settings.load();
      $("photoNote").textContent = rows.length
        ? "Kept on this tablet, newest first. The last " + (cfg.KEEP_LOCAL_COPIES || 40) + " are stored."
        : "";
      if (!rows.length) {
        wrap.innerHTML = '<div class="empty">No strips yet.<br>They appear here after the booth prints one.</div>';
        return;
      }
      rows.forEach(function (r) {
        const url = URL.createObjectURL(r.blob);
        urls.push(url);

        const card = document.createElement("div");
        card.className = "shot";

        const img = document.createElement("img");
        img.src = url;
        img.alt = "";
        card.appendChild(img);

        const when = document.createElement("div");
        when.className = "when";
        when.textContent = new Date(r.at).toLocaleString();
        card.appendChild(when);

        const act = document.createElement("div");
        act.className = "act";

        const pr = document.createElement("button");
        pr.className = "btn sm go";
        pr.textContent = "Print";
        pr.onclick = () => reprint(r, pr);
        act.appendChild(pr);

        const sh = document.createElement("button");
        sh.className = "btn sm alt";
        sh.textContent = "Share";
        sh.onclick = () => share(r, url);
        act.appendChild(sh);

        const del = document.createElement("button");
        del.className = "btn sm warn";
        del.textContent = "Delete";
        del.onclick = function () {
          if (!confirm("Delete this strip?")) return;
          window.Settings.deletePrint(r.id).then(renderPhotos);
        };
        act.appendChild(del);

        card.appendChild(act);
        wrap.appendChild(card);
      });
    }).catch(function (e) {
      $("photoNote").textContent = "";
      wrap.innerHTML = '<div class="empty">Can\'t read saved strips on this device.<br>' +
        (e.message || "Storage is unavailable.") + "</div>";
    });
  }

  /* Reprinting needs the printer libraries, which the booth page
     owns. Rather than duplicate them, hand the job to the booth. */
  function reprint(rec, btn) {
    btn.disabled = true;
    try {
      sessionStorage.setItem("kiosk.reprint", rec.id);
      toast("Opening the booth to print this…");
      setTimeout(function () { location.href = "index.html?reprint=" + encodeURIComponent(rec.id); }, 500);
    } catch (e) {
      btn.disabled = false;
      toast("Couldn't start the reprint", true);
    }
  }

  async function share(rec, url) {
    const file = new File([rec.blob], "photobooth.jpg", { type: rec.blob.type || "image/jpeg" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: "Photobooth" });
        window.Settings.updatePrint(rec.id, { shared: true });
        return;
      } catch (e) {
        if (e && e.name === "AbortError") return;
      }
    }
    if (rec.remoteUrl) {
      window.open(rec.remoteUrl, "_blank", "noopener");
      return;
    }
    const a = document.createElement("a");
    a.href = url;
    a.download = "photobooth-" + rec.id + ".jpg";
    a.click();
    toast("Downloaded — share it from your gallery");
  }

  /* ---------- printer tools ---------- */

  function paintPrinter() {
    const el = $("connState");
    if (!el) return;
    if (!window.Printer || !window.Printer.isSupported()) {
      el.textContent = "This browser can't reach USB printers";
      return;
    }
    const on = window.Printer.isConnected();
    // Name and USB IDs when connected — the IDs are what identifies
    // this exact printer model if something needs chasing later.
    el.textContent = on
      ? "Connected \u2014 " + (window.Printer.describe() || "Printer")
      : "Not connected";
    el.style.color = on ? "var(--jade)" : "var(--ink-soft)";
    $("btnConnect").textContent = on ? "Reconnect" : "Connect printer";
  }

  function printOpts() {
    const c = window.Settings.load();
    return {
      bandRows: c.RASTER_BAND_ROWS,
      chunkBytes: c.USB_CHUNK_BYTES,
      cutMode: c.CUT_MODE,
      feedBeforeCut: c.FEED_BEFORE_CUT,
      density: c.PRINT_DENSITY,
      speed: c.PRINT_SPEED
    };
  }

  function needPrinter() {
    if (window.Printer && window.Printer.isConnected()) return true;
    toast("Connect the printer first", true);
    return false;
  }

  /* The settings test needs a real face, so pull one out of the newest
     saved strip rather than making the operator shoot again here. */
  async function newestPhoto() {
    const rows = await window.Settings.listPrints();
    if (!rows.length) return null;
    const rec = rows[0];
    const bmp = await createImageBitmap(rec.blob);

    const frames = (window.BUILTIN_FRAMES || []).concat(window.Settings.customFrames());
    const f = frames.filter(x => String(x.id) === String(rec.frameId))[0];
    if (!f || !f.slots.length) return bmp;

    const k = bmp.width / f.width;
    const s = f.slots[0];
    const c = document.createElement("canvas");
    c.width = Math.round(s.w * k);
    c.height = Math.round(s.h * k);
    c.getContext("2d").drawImage(
      bmp, s.x * k, s.y * k, s.w * k, s.h * k, 0, 0, c.width, c.height);
    return c;
  }

  async function runSettingsTest(btn) {
    if (!needPrinter()) return;
    const cfg = window.Settings.load();
    btn.disabled = true;
    try {
      const photo = await newestPhoto();
      if (!photo) {
        toast("Take a photo in the booth first — the test needs a real one", true);
        return;
      }
      const card = window.Imaging.buildTestCard(photo, cfg.PRINT_WIDTH_DOTS, {
        dither: cfg.DITHER, gamma: cfg.PHOTO_GAMMA, autoLevels: cfg.PHOTO_AUTO_LEVELS
      });
      await window.Printer.print(
        window.Imaging.prepareForPrint(card, { dither: cfg.DITHER }), printOpts());
      toast("Compare A to D, then set Dot size to match the best one");
    } catch (e) {
      toast("Test print failed: " + e.message, true);
    } finally {
      btn.disabled = false;
      paintPrinter();
    }
  }

  async function runDiagnostic(btn) {
    if (!needPrinter()) return;
    const cfg = window.Settings.load();
    btn.disabled = true;
    try {
      const card = window.Imaging.buildDiagnostic(cfg.PRINT_WIDTH_DOTS);
      await window.Printer.print(
        window.Imaging.prepareForPrint(card, {}), printOpts());
      toast("Check the black bars for streaks or fading");
    } catch (e) {
      toast("Diagnostic failed: " + e.message, true);
    } finally {
      btn.disabled = false;
      paintPrinter();
    }
  }

  /* ---------- Supabase check ----------
     Walks the same path the booth takes at print time: create a
     client, upload a tiny file, read its public URL, insert a row.
     Each step reports on its own so a failure says what to fix. */

  async function testSupabase(btn) {
    const el = $("supaState");
    const cfg = window.Settings.load();
    const url = tidyUrl(cfg.SUPABASE_URL);
    const key = String(cfg.SUPABASE_ANON_KEY || "").trim();

    const say = (msg, ok) => {
      el.textContent = msg;
      el.style.color = ok ? "var(--jade)" : "var(--punch)";
    };

    if (!url || !key) { say("No project configured in config.js", false); return; }
    if (!/^https:\/\/.+\.supabase\.co/.test(url)) {
      say("That URL doesn't look like a Supabase project URL", false); return;
    }
    if (/^sb_secret_|^service_role/.test(key)) {
      say("That's the secret key — use the publishable one", false); return;
    }
    // Both libraries ship with the app now, so a miss means a bad
    // deploy or a half-populated cache, not the venue wifi.
    if (!window.supabase) { say("Supabase library didn't load — tap Force update", false); return; }
    if (!window.QRCode) { say("QR library didn't load — tap Force update", false); return; }

    btn.disabled = true;
    say("Testing…", true);
    try {
      const sb = window.supabase.createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
      });

      const path = "connection-test/" + Date.now() + ".txt";
      const up = await sb.storage.from(cfg.PHOTO_BUCKET)
        .upload(path, new Blob(["ok"], { type: "text/plain" }), { contentType: "text/plain" });
      if (up.error) {
        const m = String(up.error.message || "");
        // Name the likely cause rather than echoing a bare API error.
        let hint;
        if (/bucket.*not.*found|not.*found.*bucket/i.test(m)) {
          hint = 'the "' + cfg.PHOTO_BUCKET + '" bucket does not exist — run supabase-setup.sql';
        } else if (/invalid path|not found/i.test(m)) {
          hint = "the project URL looks wrong. Using: " + url;
        } else if (/row-level security|policy|unauthor|permission/i.test(m)) {
          hint = "the upload policy is missing — run supabase-setup.sql";
        } else {
          hint = m;
        }
        say("Upload failed — " + hint, false);
        return;
      }

      const pub = sb.storage.from(cfg.PHOTO_BUCKET).getPublicUrl(path);
      const publicUrl = pub && pub.data && pub.data.publicUrl;
      if (!publicUrl) { say("No public URL — is the bucket public?", false); return; }

      const reach = await fetch(publicUrl, { method: "GET", cache: "no-store" })
        .then(r => r.ok).catch(() => false);

      const ins = await sb.from("prints").insert({
        session_id: "conn-test", frame_id: "test", storage_path: path, copies: 0
      });

      await sb.storage.from(cfg.PHOTO_BUCKET).remove([path]).catch(() => {});

      if (ins.error) {
        say("Storage works, but the prints table doesn't: " + ins.error.message, false);
        return;
      }
      if (!reach) {
        say("Uploads work but the file isn't publicly readable — make the bucket public", false);
        return;
      }
      say("All good — guests will get a QR code", true);
      toast("Supabase is connected. Turn on Upload and Show QR in Camera.");
    } catch (e) {
      say("Couldn't reach Supabase: " + (e.message || "network error"), false);
    } finally {
      btn.disabled = false;
    }
  }

  /* ---------- remote diagnostic ---------- */

  let listening = false;
  let learning = false;
  let lines = 0;

  function logLine(text, strong) {
    const box = $("rlog");
    if (lines === 0) box.textContent = "";
    lines++;
    const row = document.createElement("div");
    const t = new Date().toLocaleTimeString();
    row.textContent = t + "   " + text;
    if (strong) { row.style.color = "var(--jade)"; row.style.fontWeight = "700"; }
    box.appendChild(row);
    box.scrollTop = box.scrollHeight;
    if (lines > 200) { box.removeChild(box.firstChild); lines--; }
  }

  function startListening(btn) {
    if (!window.Remote) { logLine("remote.js didn't load"); return; }
    if (listening) {
      window.Remote.stop();
      listening = false;
      btn.textContent = "Start listening";
      btn.className = "btn go";
      logLine("Stopped.");
      return;
    }
    listening = true;
    btn.textContent = "Stop listening";
    btn.className = "btn warn";
    lines = 0;
    $("rlog").textContent = "";
    logLine("Listening. Press your remote now.");

    window.Remote.enabled = false;          // diagnose, don't shoot
    window.Remote.onEvent = function (kind, detail) {
      if (kind === "key" && learning) {
        const m = /^(.+?)\s+\(code (.+?),/.exec(detail);
        const key = m ? (m[2] && m[2] !== "" ? m[2] : m[1]) : null;
        if (key) {
          learning = false;
          $("btnLearn").textContent = "Use the next press as the shutter";
          $("f_SHUTTER_KEYS").value = key;
          logLine('Learned "' + key + '" — press Save changes to keep it.', true);
          return;
        }
      }
      logLine(kind.toUpperCase() + "   " + detail, kind === "fire");
    };
    window.Remote.start({ keys: [], acceptAnyKey: false, swallow: true });
    window.Remote.startMediaSession();
  }

  /* ---------- tabs ---------- */

  function showPanel(name) {
    document.querySelectorAll(".tab").forEach(t => t.classList.toggle("on", t.dataset.p === name));
    document.querySelectorAll(".panel").forEach(p => p.classList.toggle("on", p.dataset.p === name));
    if (name !== "remote" && listening && window.Remote) {
      window.Remote.stop();
      listening = false;
      $("btnListen").textContent = "Start listening";
      $("btnListen").className = "btn go";
    }
    if (name === "photos") renderPhotos();
    if (name === "tpl") renderTemplates();
  }

  /* ---------- boot ---------- */

  function start() {
    if (window.Settings) window.Settings.applyOrientation();
    fill();
    renderTemplates();

    document.querySelectorAll(".tab").forEach(function (t) {
      t.onclick = () => showPanel(t.dataset.p);
    });

    $("btnSave").onclick = save;
    $("btnKiosk").onclick = () => { location.href = "index.html"; };
    $("btnGallery").onclick = () => { location.href = "gallery.html"; };
    $("btnAddTpl").onclick = addPlainLayout;
    $("u_file").onchange = function () { inspectTemplate(this.files[0]); };
    $("btnAddTemplate").onclick = addTemplate;
    $("btnRefresh").onclick = renderPhotos;
    $("btnClearPhotos").onclick = function () {
      if (!confirm("Delete every strip saved on this tablet?")) return;
      window.Settings.clearPrints().then(function () {
        renderPhotos();
        toast("All strips deleted");
      });
    };
    $("btnConnect").onclick = async function () {
      try {
        await window.Printer.connect();
        toast("Printer connected");
      } catch (e) {
        toast(e.message || "Couldn't connect", true);
      }
      paintPrinter();
    };
    $("btnListen").onclick = function () { startListening(this); };
    $("btnLearn").onclick = function () {
      if (!listening) { toast("Tap Start listening first", true); return; }
      learning = true;
      this.blur();
      this.textContent = "Press the remote now…";
      logLine("Waiting for a key…");
    };
    $("btnClearLog").onclick = function () { lines = 0; $("rlog").textContent = "Cleared."; };

    $("btnTestSupa").onclick = function () { testSupabase(this); };
    $("btnTestCard").onclick = function () { runSettingsTest(this); };
    $("btnDiag").onclick = function () { runDiagnostic(this); };
    $("btnTestSlip").onclick = async function () {
      if (!needPrinter()) return;
      try {
        await window.Printer.printTest(printOpts());
        toast("Test slip sent");
      } catch (e) {
        toast(e.message, true);
      }
    };
    if (window.Printer) {
      window.Printer.onStatus = paintPrinter;
      window.Printer.reconnect().then(paintPrinter);
    }
    paintPrinter();

    $("btnResetAll").onclick = function () {
      if (!confirm("Put every setting back to its default?")) return;
      window.Settings.reset();
      fill();
      renderTemplates();
      toast("Settings reset");
    };

    paintVersion();
    $("btnUpdateApp").onclick = forceUpdate;
  }

  /* ----------------------------------------------------------
     BUILD STAMP
     Two numbers that should agree: the version in the config the
     page actually loaded, and the version of the service worker
     answering its requests. If they differ, or either is behind
     what was deployed, the tablet is on a stale copy.
     ---------------------------------------------------------- */
  function paintVersion() {
    const line = $("verLine");
    if (!line) return;
    const page = (window.CONFIG && window.CONFIG.APP_VERSION) || "?";
    line.textContent = "Build " + page;

    const sw = navigator.serviceWorker;
    if (!sw || !sw.controller) { line.textContent = "Build " + page + " \u00b7 no cache"; return; }

    // MessageChannel so the reply comes straight back to us.
    try {
      const ch = new MessageChannel();
      let answered = false;
      ch.port1.onmessage = function (e) {
        answered = true;
        const got = (e.data && e.data.version) || "?";
        line.textContent = got === page
          ? "Build " + page
          : "Build " + page + " \u00b7 cache " + got + " \u2014 tap Force update";
      };
      // Listen on port1, hand port2 over. Transferring the port you
      // are listening on neuters it and the reply never arrives.
      sw.controller.postMessage({ type: "VERSION" }, [ch.port2]);
      setTimeout(function () {
        if (!answered) line.textContent = "Build " + page + " \u00b7 old cache \u2014 tap Force update";
      }, 1500);
    } catch (e) { /* leave the page version showing */ }
  }

  /* Clears every cache, drops the service worker and reloads from
     the network. The escape hatch for "my fix isn't showing up". */
  async function forceUpdate() {
    const btn = $("btnUpdateApp");
    if (btn) { btn.disabled = true; btn.textContent = "Updating\u2026"; }
    try {
      if (window.caches && caches.keys) {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      }
      if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(r => r.unregister()));
      }
    } catch (e) { /* reload anyway — a fresh load re-registers */ }
    // Cache-bust the navigation itself so Android's HTTP cache
    // cannot hand back the old admin.html either.
    const base = location.href.split("#")[0].split("?")[0];
    location.replace(base + "?u=" + Date.now());
  }

  window.addEventListener("pagehide", freeUrls);

  document.addEventListener("DOMContentLoaded", function () {
    $("btnUnlock").onclick = unlock;
    $("btnLeave").onclick = () => { location.href = "index.html"; };
    $("pin").addEventListener("keydown", e => { if (e.key === "Enter") unlock(); });

    // No PIN set means no gate.
    const cfg = window.Settings.load();
    if (!String(cfg.ADMIN_PIN == null ? "" : cfg.ADMIN_PIN)) {
      $("gate").hidden = true;
      $("admin").hidden = false;
      start();
    } else {
      $("pin").focus();
    }
  });
})();
