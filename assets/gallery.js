/* ============================================================
   GALLERY
   Every photo the booth has uploaded, read straight out of the
   Supabase storage bucket.

   It lists the bucket rather than the `prints` table on purpose.
   The table's row-level security lets the kiosk INSERT and nobody
   else SELECT, so an anon key cannot read it — but the bucket is
   public (that is what makes the guests' QR links open), and anon
   already has a SELECT policy on storage.objects. So the files
   themselves are the index, and this page needs no SQL changes
   and no service key.

   The booth writes one folder per day:

       2026-12-20/190243-k3x9-color.jpg
                  190243-k3x9-bw.jpg
                  190243-k3x9-gif.gif

   so the folder is the date, the leading six digits are the time,
   and the stem groups a guest's three copies into one card.
   ============================================================ */
(function () {
  "use strict";

  const CFG = (window.Settings && window.Settings.load()) || window.CONFIG || {};
  const BUCKET = CFG.PHOTO_BUCKET || "booth-photos";
  const PAGE = 100;                       // storage list() page size

  const KIND_LABEL = { color: "Colour", bw: "Black & white", gif: "Animated", photo: "Photo" };
  const KIND_ORDER = ["color", "bw", "gif", "photo"];

  const $ = id => document.getElementById(id);

  let sb = null;
  let days = [];            // ["2026-12-20", ...] newest first
  let activeDay = null;     // null means every day
  let items = [];           // what the grid is showing
  let openAt = -1;          // index into items, -1 when the lightbox is shut
  let openKind = "color";
  let slideTimer = null, slideAt = 0;
  let loadToken = 0;        // guards against a slow load landing after a newer one

  /* ---------------- plumbing ---------------- */

  function client() {
    /* Same trimming as the booth: the dashboard hands out REST and
       storage endpoints, and supabase-js needs the bare origin. */
    const url = String(CFG.SUPABASE_URL || "").trim()
      .replace(/\/+$/, "")
      .replace(/\/(rest|auth|storage|realtime)\/v\d.*$/i, "")
      .replace(/\/+$/, "");
    if (!url || !CFG.SUPABASE_ANON_KEY || !window.supabase) return null;
    return window.supabase.createClient(url, CFG.SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });
  }

  function publicUrl(path) {
    const { data } = sb.storage.from(BUCKET).getPublicUrl(path);
    return data.publicUrl;
  }

  /** Supabase serves an attachment when asked; no CORS dance needed. */
  function downloadUrl(path, name) {
    return publicUrl(path) + "?download=" + encodeURIComponent(name);
  }

  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove("show"), 2200);
  }

  /* Turn a Supabase error into something the operator can act on —
     the same vocabulary the booth uses when an upload fails. */
  function shortReason(e) {
    const m = (e && (e.message || e.error || e)) + "";
    if (/bucket.*not.*found|not.*found.*bucket/i.test(m)) return 'the "' + BUCKET + '" bucket is missing';
    if (/row-level security|policy|unauthor|permission/i.test(m)) return "the read policy is missing";
    if (/failed to fetch|networkerror|load failed/i.test(m)) return "the network didn't answer";
    if (/invalid.*key|jwt|api key/i.test(m)) return "the key in config.js was rejected";
    return m;
  }

  /* ---------------- reading the bucket ---------------- */

  async function listDays() {
    const { data, error } = await sb.storage.from(BUCKET)
      .list("", { limit: 1000, sortBy: { column: "name", order: "desc" } });
    if (error) throw error;
    return (data || [])
      .filter(e => e && e.id === null && /^\d{4}-\d{2}-\d{2}$/.test(e.name))
      .map(e => e.name)
      .sort().reverse();
  }

  /** Every file in one day folder, paged out in full. */
  async function listDay(day) {
    const out = [];
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await sb.storage.from(BUCKET)
        .list(day, { limit: PAGE, offset: offset, sortBy: { column: "name", order: "desc" } });
      if (error) throw error;
      if (!data || !data.length) break;
      out.push.apply(out, data.filter(f => f && f.id !== null));
      if (data.length < PAGE) break;
    }
    return out;
  }

  /**
   * Fold a day's files into one card per guest session.
   * A name that doesn't match the booth's scheme still gets a card of
   * its own rather than being dropped — older uploads and anything
   * dragged into the bucket by hand should still show up.
   */
  function group(day, files) {
    const by = new Map();
    files.forEach(function (f) {
      const m = /^(.+)-(color|bw|gif)\.([a-z0-9]+)$/i.exec(f.name);
      const stem = m ? m[1] : f.name.replace(/\.[a-z0-9]+$/i, "");
      const kind = m ? m[2].toLowerCase() : "photo";
      let it = by.get(stem);
      if (!it) {
        it = { stem: stem, day: day, at: f.created_at || null, files: {} };
        by.set(stem, it);
      }
      it.files[kind] = { path: day + "/" + f.name, name: f.name };
      if (!it.at && f.created_at) it.at = f.created_at;
    });
    return Array.from(by.values()).sort((a, b) => (a.stem < b.stem ? 1 : -1));
  }

  async function load(day) {
    const token = ++loadToken;
    items = [];
    openAt = -1;
    $("grid").innerHTML = skeletons();
    note("");

    try {
      const wanted = day ? [day] : days;
      const all = [];
      for (const d of wanted) {
        const files = await listDay(d);
        if (token !== loadToken) return;        // a newer load took over
        all.push.apply(all, group(d, files));
        if (!day) {                              // "All days": show as it arrives
          items = all.slice();
          paint();
        }
      }
      if (token !== loadToken) return;
      items = all;
      paint();
    } catch (e) {
      if (token !== loadToken) return;
      $("grid").innerHTML = "";
      note("<strong>Couldn't read the photos</strong>" + shortReason(e));
    }
  }

  /* ---------------- rendering ---------------- */

  function skeletons() {
    const h = [320, 460, 240, 380, 300, 420, 260, 360];
    return h.map(x => '<div class="skel" style="height:' + x + 'px"></div>').join("");
  }

  function note(html) {
    const n = $("note");
    if (!html) { n.hidden = true; n.innerHTML = ""; return; }
    n.hidden = false;
    n.innerHTML = html;
  }

  function dayLabel(d) {
    const dt = new Date(d + "T00:00:00");
    if (isNaN(dt)) return d;
    const today = new Date();
    const ymd = x => x.getFullYear() + "-" +
      String(x.getMonth() + 1).padStart(2, "0") + "-" +
      String(x.getDate()).padStart(2, "0");
    if (ymd(today) === d) return "Today";
    const y = new Date(today.getTime() - 86400000);
    if (ymd(y) === d) return "Yesterday";
    return dt.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  }

  function timeLabel(it) {
    const m = /^(\d{2})(\d{2})(\d{2})/.exec(it.stem);
    if (m) {
      const dt = new Date(it.day + "T" + m[1] + ":" + m[2] + ":" + m[3]);
      if (!isNaN(dt)) return dt.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    }
    if (it.at) {
      const dt = new Date(it.at);
      if (!isNaN(dt)) return dt.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    }
    return "";
  }

  /** The still the grid shows. A GIF is never the thumbnail: a page
      of them all animating at once is unreadable and expensive. */
  function cover(it) {
    return it.files.color || it.files.bw || it.files.photo || it.files.gif;
  }

  function kindsOf(it) {
    return KIND_ORDER.filter(k => it.files[k]);
  }

  function paintDays() {
    const nav = $("days");
    const chips = days.map(d =>
      '<button class="chip' + (activeDay === d ? " on" : "") + '" data-day="' + d + '">' +
      dayLabel(d) + "</button>").join("");
    nav.innerHTML = days.length > 1
      ? '<button class="chip' + (activeDay === null ? " on" : "") + '" data-day="">All days</button>' + chips
      : chips;
  }

  function paint() {
    const grid = $("grid");

    if (!items.length) {
      grid.innerHTML = "";
      note('<strong>Nothing here yet</strong>Photos appear the moment a guest finishes a session ' +
           "with uploads switched on.");
      sub("No photos yet");
      return;
    }
    note("");

    grid.innerHTML = items.map(function (it, i) {
      const c = cover(it);
      const hasGif = !!it.files.gif;
      const when = timeLabel(it);
      return '<button class="card" data-i="' + i + '">' +
        '<img loading="lazy" decoding="async" style="aspect-ratio:576/1481" ' +
             'src="' + publicUrl(c.path) + '" alt="Photo strip from ' + when + '">' +
        (hasGif ? '<span class="tag">GIF</span>' : "") +
        '<span class="meta">' + (activeDay === null ? dayLabel(it.day) + " · " : "") + when + "</span>" +
        "</button>";
    }).join("");

    /* Let the real shape take over once the file is in: the guessed
       ratio is only there to stop the columns jumping while loading. */
    Array.prototype.forEach.call(grid.querySelectorAll("img"), function (img) {
      if (img.complete) img.style.aspectRatio = "";
      else img.addEventListener("load", () => { img.style.aspectRatio = ""; }, { once: true });
    });

    const n = items.length;
    sub(n + (n === 1 ? " session" : " sessions") +
        (activeDay ? " · " + dayLabel(activeDay) : days.length > 1 ? " · all days" : ""));
  }

  function sub(text) { $("sub").textContent = text; }

  /* ---------------- lightbox ---------------- */

  function openLb(i, kind) {
    const it = items[i];
    if (!it) return;
    openAt = i;
    const ks = kindsOf(it);
    openKind = ks.indexOf(kind) >= 0 ? kind : (ks.indexOf(openKind) >= 0 ? openKind : ks[0]);

    const f = it.files[openKind];
    $("lbImg").src = publicUrl(f.path);
    $("lbImg").alt = KIND_LABEL[openKind] + " copy";
    $("lbWhen").textContent = dayLabel(it.day) + " · " + timeLabel(it);
    $("lbPrev").disabled = i <= 0;
    $("lbNext").disabled = i >= items.length - 1;

    $("lbBar").innerHTML =
      ks.map(k => '<button class="btn' + (k === openKind ? " on" : "") + '" data-kind="' + k + '">' +
                  KIND_LABEL[k] + "</button>").join("") +
      '<button class="btn" data-act="download">Download</button>' +
      (navigator.share ? '<button class="btn" data-act="share">Share</button>' : "") +
      '<button class="btn" data-act="copy">Copy link</button>';

    $("lb").hidden = false;
    document.body.style.overflow = "hidden";
  }

  function closeLb() {
    $("lb").hidden = true;
    $("lbImg").src = "";
    document.body.style.overflow = "";
    openAt = -1;
  }

  function step(delta) {
    const i = openAt + delta;
    if (i < 0 || i >= items.length) return;
    openLb(i, openKind);
  }

  async function shareOpen() {
    const it = items[openAt];
    const f = it && it.files[openKind];
    if (!f) return;
    const url = publicUrl(f.path);
    try {
      const res = await fetch(url);
      const blob = await res.blob();
      const file = new File([blob], f.name, { type: blob.type });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file] });
        return;
      }
      await navigator.share({ url: url });
    } catch (e) {
      if (e && e.name === "AbortError") return;      // the guest closed the sheet
      try { await navigator.share({ url: url }); }
      catch (e2) { if (!e2 || e2.name !== "AbortError") toast("Sharing didn't work"); }
    }
  }

  async function copyOpen() {
    const it = items[openAt];
    const f = it && it.files[openKind];
    if (!f) return;
    try {
      await navigator.clipboard.writeText(publicUrl(f.path));
      toast("Link copied");
    } catch (e) {
      toast("Couldn't copy the link");
    }
  }

  /* ---------------- slideshow ---------------- */

  function startSlides() {
    if (!items.length) { toast("Nothing to show yet"); return; }
    slideAt = 0;
    $("ss").hidden = false;
    document.body.style.overflow = "hidden";
    try { document.documentElement.requestFullscreen().catch(() => {}); } catch (e) {}
    showSlide();
    slideTimer = setInterval(showSlide, Math.max(2000, (CFG.GALLERY_SLIDE_MS || 5000)));
  }

  function showSlide() {
    const it = items[slideAt % items.length];
    slideAt++;
    const f = cover(it);
    const img = $("ssImg");
    img.classList.remove("in");
    /* Swap the source only once the fade-out has actually happened,
       otherwise the new photo pops in at full opacity. */
    setTimeout(function () {
      img.src = publicUrl(f.path);
      img.onload = () => img.classList.add("in");
    }, 260);
    $("ssCap").textContent = dayLabel(it.day) + " · " + timeLabel(it);
  }

  function stopSlides() {
    clearInterval(slideTimer);
    slideTimer = null;
    $("ss").hidden = true;
    $("ssImg").src = "";
    document.body.style.overflow = "";
    if (document.fullscreenElement) { try { document.exitFullscreen(); } catch (e) {} }
  }

  /* ---------------- wiring ---------------- */

  function wire() {
    $("grid").addEventListener("click", function (e) {
      const card = e.target.closest(".card");
      if (card) openLb(+card.dataset.i, "color");
    });

    $("days").addEventListener("click", function (e) {
      const chip = e.target.closest(".chip");
      if (!chip) return;
      activeDay = chip.dataset.day || null;
      paintDays();
      load(activeDay);
    });

    $("btnRefresh").addEventListener("click", boot);
    $("btnSlides").addEventListener("click", startSlides);
    $("ssClose").addEventListener("click", stopSlides);
    $("ss").addEventListener("click", function (e) { if (e.target.id === "ss") stopSlides(); });

    $("lbClose").addEventListener("click", closeLb);
    $("lbPrev").addEventListener("click", () => step(-1));
    $("lbNext").addEventListener("click", () => step(1));
    $("lb").addEventListener("click", function (e) {
      if (e.target.classList.contains("stage")) closeLb();
    });

    $("lbBar").addEventListener("click", function (e) {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.kind) { openLb(openAt, b.dataset.kind); return; }
      const it = items[openAt];
      const f = it && it.files[openKind];
      if (b.dataset.act === "download" && f) {
        const a = document.createElement("a");
        a.href = downloadUrl(f.path, f.name);
        a.rel = "noopener";
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      if (b.dataset.act === "share") shareOpen();
      if (b.dataset.act === "copy") copyOpen();
    });

    document.addEventListener("keydown", function (e) {
      if (!$("ss").hidden) { if (e.key === "Escape") stopSlides(); return; }
      if ($("lb").hidden) return;
      if (e.key === "Escape") closeLb();
      if (e.key === "ArrowLeft") step(-1);
      if (e.key === "ArrowRight") step(1);
    });

    /* Swipe between sessions in the lightbox. */
    let x0 = null;
    $("lb").addEventListener("touchstart", e => { x0 = e.touches[0].clientX; }, { passive: true });
    $("lb").addEventListener("touchend", function (e) {
      if (x0 === null) return;
      const dx = e.changedTouches[0].clientX - x0;
      x0 = null;
      if (Math.abs(dx) > 60) step(dx < 0 ? 1 : -1);
    }, { passive: true });
  }

  /* ---------------- start ---------------- */

  async function boot() {
    $("title").textContent = (CFG.EVENT_NAME ? CFG.EVENT_NAME + " · " : "") + "Gallery";
    document.title = (CFG.EVENT_NAME || "Photobooth") + " Gallery";

    sb = client();
    if (!sb) {
      $("grid").innerHTML = "";
      sub("Not connected");
      note("<strong>No Supabase project is configured</strong>" +
           "Set <code>SUPABASE_URL</code> and <code>SUPABASE_ANON_KEY</code> in " +
           "<code>assets/config.js</code>, then reload.");
      return;
    }

    sub("Loading…");
    $("grid").innerHTML = skeletons();

    try {
      days = await listDays();
    } catch (e) {
      $("grid").innerHTML = "";
      note("<strong>Couldn't read the bucket</strong>" + shortReason(e));
      sub("Not loaded");
      return;
    }

    if (!days.length) {
      $("grid").innerHTML = "";
      paintDays();
      note('<strong>Nothing here yet</strong>The <code>' + BUCKET + "</code> bucket is empty. " +
           "Photos appear the moment a guest finishes a session with uploads switched on.");
      sub("No photos yet");
      return;
    }

    /* Newest day first: at an event that is the one being asked for,
       and it keeps the first paint to a few dozen files. */
    if (activeDay === null || days.indexOf(activeDay) < 0) activeDay = days[0];
    paintDays();
    await load(activeDay);
  }

  function gate() {
    const pin = String(CFG.ADMIN_PIN == null ? "" : CFG.ADMIN_PIN);
    if (!CFG.GALLERY_PIN || !pin) { boot(); return; }

    const g = $("gate");
    g.hidden = false;
    const tryPin = function () {
      if ($("gatePin").value === pin) { g.hidden = true; boot(); }
      else { $("gatePin").value = ""; toast("That PIN doesn't match"); $("gatePin").focus(); }
    };
    $("gateGo").addEventListener("click", tryPin);
    $("gatePin").addEventListener("keydown", e => { if (e.key === "Enter") tryPin(); });
    setTimeout(() => $("gatePin").focus(), 80);
  }

  wire();
  gate();
})();
