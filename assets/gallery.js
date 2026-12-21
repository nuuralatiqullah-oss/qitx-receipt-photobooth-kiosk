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
  let user = null;          // the signed-in Supabase user, or null
  let cancelZip = false;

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
      /* Unlike the kiosk, this page wants a session that survives a
         reload — signing in again on every visit to delete one photo
         would be miserable. Sign out from the account button. */
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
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
      it.files[kind] = {
        path: day + "/" + f.name,
        name: f.name,
        size: (f.metadata && f.metadata.size) || 0
      };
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
      '<button class="btn" data-act="copy">Copy link</button>' +
      (user ? '<button class="btn danger" data-act="delete">Delete</button>' : "");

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

  /* ---------------- sheets ---------------- */

  function sheet(html) {
    $("sheetBox").innerHTML = html;
    $("sheet").hidden = false;
  }
  function shut() {
    $("sheet").hidden = true;
    $("sheetBox").innerHTML = "";
  }

  function bytes(n) {
    if (!n) return "—";
    const u = ["B", "KB", "MB", "GB"];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)) + " " + u[i];
  }

  function slug(s) {
    return String(s || "photobooth").toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "photobooth";
  }

  /* ---------------- signing in ---------------- */

  /* Viewing needs no account — the bucket is public. Deleting does,
     and it has to be a real Supabase session rather than a PIN in the
     page: the publishable key is in a public repo, so a delete policy
     written for the anon role would let anybody empty the bucket. */
  async function authInit() {
    try {
      const { data } = await sb.auth.getSession();
      user = (data && data.session && data.session.user) || null;
    } catch (e) { user = null; }
    paintAccount();
    try {
      sb.auth.onAuthStateChange(function (_evt, session) {
        user = (session && session.user) || null;
        paintAccount();
        if (openAt >= 0) openLb(openAt, openKind);   // Delete appears or goes
      });
    } catch (e) {}
  }

  function paintAccount() {
    const b = $("btnAccount");
    b.classList.toggle("primary", !!user);
    b.title = user ? ("Signed in as " + user.email) : "Sign in to delete photos";
  }

  function openAccount() {
    if (user) {
      sheet('<h3>Signed in</h3>' +
            '<p>' + esc(user.email || "") + '</p>' +
            '<p class="muted">You can delete photos while signed in. Anyone using ' +
            'this browser can too, so sign out when you hand it over.</p>' +
            '<div class="acts2">' +
            '<button class="btn" data-act="shut">Close</button>' +
            '<button class="btn primary" data-act="signout">Sign out</button></div>');
      return;
    }
    sheet('<h3>Sign in</h3>' +
          '<p>Only needed to delete photos. Use the Supabase account you made ' +
          'for this project.</p>' +
          '<input class="field" id="amail" type="email" autocomplete="username" placeholder="Email">' +
          '<input class="field" id="apass" type="password" autocomplete="current-password" placeholder="Password">' +
          '<div class="acts2">' +
          '<button class="btn" data-act="shut">Cancel</button>' +
          '<button class="btn primary" data-act="signin">Sign in</button></div>');
    setTimeout(() => $("amail") && $("amail").focus(), 60);
  }

  async function signIn() {
    const email = ($("amail") || {}).value || "";
    const password = ($("apass") || {}).value || "";
    if (!email || !password) { toast("Email and password, please"); return; }
    const { error } = await sb.auth.signInWithPassword({ email: email, password: password });
    if (error) { toast(/invalid/i.test(error.message) ? "Wrong email or password" : error.message); return; }
    shut();
    toast("Signed in");
  }

  async function signOut() {
    try { await sb.auth.signOut(); } catch (e) {}
    shut();
    toast("Signed out");
  }

  /* ---------------- download a whole day ---------------- */

  function openDownload() {
    if (!items.length) { toast("Nothing to download yet"); return; }

    const tally = {};
    KIND_ORDER.forEach(k => { tally[k] = { n: 0, b: 0 }; });
    items.forEach(it => KIND_ORDER.forEach(function (k) {
      const f = it.files[k];
      if (f) { tally[k].n++; tally[k].b += f.size || 0; }
    }));
    const present = KIND_ORDER.filter(k => tally[k].n);

    const rows = present.map((k, i) =>
      '<label class="row' + (i === 0 ? " first" : "") + '">' +
      '<input type="checkbox" data-kind="' + k + '" checked>' +
      '<span class="grow"><b>' + KIND_LABEL[k] + '</b><br>' +
      '<span class="muted">' + tally[k].n + " files · " + bytes(tally[k].b) + "</span></span>" +
      "</label>").join("");

    sheet('<h3>Download ' + (activeDay ? dayLabel(activeDay) : "everything loaded") + "</h3>" +
          '<p>One zip, straight from the bucket. Leave the tab open while it packs.</p>' +
          rows +
          '<p class="muted" id="dlTotal" style="margin:14px 0 0"></p>' +
          '<div class="acts2">' +
          '<button class="btn" data-act="shut">Cancel</button>' +
          '<button class="btn primary" data-act="zip">Download</button></div>');

    const retotal = function () {
      /* The sheet is reused for sign-in and delete, so this can still
         be called after its content has been swapped out. */
      if (!$("dlTotal")) return;
      let nn = 0, bb = 0;
      Array.prototype.forEach.call($("sheetBox").querySelectorAll("input[data-kind]"), function (c) {
        if (c.checked) { nn += tally[c.dataset.kind].n; bb += tally[c.dataset.kind].b; }
      });
      $("dlTotal").innerHTML = nn
        ? nn + " files · about " + bytes(bb) +
          (bb > 1.2 * 1024 * 1024 * 1024
            ? '<br><span style="color:var(--punch);font-weight:600">That is a lot for a tablet to hold. ' +
              "A laptop will cope better.</span>" : "")
        : "Nothing selected.";
    };
    retotal();
    Array.prototype.forEach.call($("sheetBox").querySelectorAll("input[data-kind]"),
      c => c.addEventListener("change", retotal));
  }

  async function runZip() {
    const kinds = [];
    Array.prototype.forEach.call($("sheetBox").querySelectorAll("input[data-kind]"), function (c) {
      if (c.checked) kinds.push(c.dataset.kind);
    });
    if (!kinds.length) { toast("Pick at least one kind"); return; }

    const picks = [];
    items.forEach(it => kinds.forEach(function (k) {
      const f = it.files[k];
      if (f) picks.push({ path: f.path, when: it.at ? new Date(it.at) : null });
    }));

    cancelZip = false;
    sheet('<h3>Packing…</h3>' +
          '<p class="muted" id="zpWhat">Fetching photo 1 of ' + picks.length + "</p>" +
          '<div class="prog"><i id="zpBar"></i></div>' +
          '<div class="acts2"><button class="btn" data-act="cancelzip">Cancel</button></div>');

    const z = new window.Zip();
    let failed = 0;

    for (let i = 0; i < picks.length; i++) {
      if (cancelZip) { shut(); toast("Download cancelled"); return; }
      const p = picks[i];
      try {
        const res = await fetch(publicUrl(p.path), { cache: "no-store" });
        if (!res.ok) throw new Error(res.status);
        z.add(p.path, await res.arrayBuffer(), p.when);
      } catch (e) {
        failed++;
      }
      const el = $("zpBar");
      if (!el) return;                       // the sheet went away under us
      el.style.width = Math.round(((i + 1) / picks.length) * 100) + "%";
      $("zpWhat").textContent = "Fetching photo " + Math.min(i + 2, picks.length) +
                                " of " + picks.length;
    }

    if (!z.count()) { shut(); toast("Nothing could be fetched"); return; }

    $("zpWhat").textContent = "Writing the zip…";
    let blob;
    try { blob = z.finish(); }
    catch (e) { shut(); toast("Too big for one zip — pick fewer kinds"); return; }

    const name = slug(CFG.EVENT_NAME) + "-" + (activeDay || "all-days") + ".zip";
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);

    shut();
    toast(failed ? (z.count() + " saved · " + failed + " failed") : z.count() + " photos saved");
  }

  /* ---------------- deleting ---------------- */

  function openDelete() {
    const it = items[openAt];
    if (!it) return;
    const files = KIND_ORDER.filter(k => it.files[k]);
    sheet("<h3>Delete this one?</h3>" +
          "<p>" + dayLabel(it.day) + " · " + timeLabel(it) + " — " +
          files.length + (files.length === 1 ? " file" : " files") + " (" +
          files.map(k => KIND_LABEL[k].toLowerCase()).join(", ") + ").</p>" +
          '<p class="warn">This removes them from Supabase for good. ' +
          "Any QR code a guest already scanned stops working.</p>" +
          '<div class="acts2">' +
          '<button class="btn" data-act="shut">Keep it</button>' +
          '<button class="btn danger" data-act="reallydelete">Delete</button></div>');
  }

  async function doDelete() {
    const i = openAt;
    const it = items[i];
    if (!it) return;
    const paths = KIND_ORDER.filter(k => it.files[k]).map(k => it.files[k].path);

    shut();
    toast("Deleting…");

    const { data, error } = await sb.storage.from(BUCKET).remove(paths);
    if (error) { toast("Couldn't delete: " + shortReason(error)); return; }

    /* Storage answers 200 with an empty list when the policy simply
       matched nothing, so a silent no-op looks exactly like success
       unless you check what came back. */
    if (Array.isArray(data) && data.length === 0) {
      toast(user ? "Nothing was deleted — the delete policy is missing"
                 : "Sign in first to delete");
      return;
    }

    /* The booth's row points at the colour copy. Best effort: a row
       left behind is untidy, not broken. */
    const col = it.files.color;
    if (col) {
      try { await sb.from("prints").delete().eq("storage_path", col.path); } catch (e) {}
    }

    items.splice(i, 1);
    if (!items.length) { closeLb(); paint(); toast("Deleted"); return; }
    paint();
    openLb(Math.min(i, items.length - 1), openKind);
    toast("Deleted");
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, c =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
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
    $("btnAccount").addEventListener("click", openAccount);
    $("btnDownload").addEventListener("click", openDownload);

    $("sheet").addEventListener("click", function (e) {
      if (e.target.id === "sheet") { cancelZip = true; shut(); return; }
      const b = e.target.closest("button[data-act]");
      if (!b) return;
      const act = b.dataset.act;
      if (act === "shut") shut();
      if (act === "signin") signIn();
      if (act === "signout") signOut();
      if (act === "zip") runZip();
      if (act === "cancelzip") { cancelZip = true; }
      if (act === "reallydelete") doDelete();
    });

    $("sheet").addEventListener("keydown", function (e) {
      if (e.key === "Enter" && $("apass")) signIn();
    });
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
      if (b.dataset.act === "delete") openDelete();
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

    await authInit();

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
