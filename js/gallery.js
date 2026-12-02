// Gallery page: two tabs sharing one masonry layout and one lightbox.
//   "Our Photos"       -> window.GALLERY_PHOTOS from gallery/photos.js
//                         [{ thumb, full, w, h, alt }, ...]
//   "From Our Guests"  -> fetched from the Google Apps Script upload endpoint
//                         (data-endpoint on #guest-panel; see tools/google-apps-script/Code.gs)
(function () {
  // ---------- Lightbox (one, shared by both grids) ----------
  var box = document.getElementById("lightbox");
  var boxImg = box.querySelector("img");
  var boxVideo = box.querySelector("iframe");
  var count = box.querySelector(".lb-count");
  var list = [];
  var current = 0;
  var lastFocus = null;

  function show(i) {
    current = (i + list.length) % list.length;
    var p = list[current];
    if (p.video) {
      boxImg.hidden = true;
      boxImg.removeAttribute("src");
      boxVideo.hidden = false;
      boxVideo.src = p.video;
    } else {
      boxVideo.hidden = true;
      boxVideo.removeAttribute("src");
      boxImg.hidden = false;
      boxImg.src = p.full;
      boxImg.alt = p.alt || "";
    }
    count.textContent = (current + 1) + " / " + list.length + (p.by ? " · from " + p.by : "");
    // preload neighbouring photos
    [current + 1, current - 1].forEach(function (n) {
      var q = list[(n + list.length) % list.length];
      if (!q.video) { var pre = new Image(); pre.src = q.full; }
    });
  }

  function open(items, i) {
    list = items;
    lastFocus = document.activeElement;
    show(i);
    box.classList.add("open");
    document.body.style.overflow = "hidden";
    box.querySelector(".lb-close").focus();
  }

  function close() {
    box.classList.remove("open");
    document.body.style.overflow = "";
    boxImg.removeAttribute("src");
    boxVideo.removeAttribute("src");
    if (lastFocus) lastFocus.focus();
  }

  box.querySelector(".lb-close").addEventListener("click", close);
  box.querySelector(".lb-prev").addEventListener("click", function () { show(current - 1); });
  box.querySelector(".lb-next").addEventListener("click", function () { show(current + 1); });
  box.addEventListener("click", function (e) { if (e.target === box) close(); });

  document.addEventListener("keydown", function (e) {
    if (!box.classList.contains("open")) return;
    if (e.key === "Escape") close();
    else if (e.key === "ArrowLeft") show(current - 1);
    else if (e.key === "ArrowRight") show(current + 1);
  });

  var startX = null;
  box.addEventListener("touchstart", function (e) { startX = e.touches[0].clientX; }, { passive: true });
  box.addEventListener("touchend", function (e) {
    if (startX === null) return;
    var dx = e.changedTouches[0].clientX - startX;
    if (Math.abs(dx) > 50) show(current + (dx < 0 ? 1 : -1));
    startX = null;
  });

  // ---------- Masonry grid ----------
  // Each photo goes into the currently shortest column (by aspect ratio), so the
  // order runs across the page rather than down each column.
  // Items without w/h are placed once their thumbnail has loaded (still in order).
  function Grid(el) {
    this.el = el;
    this.items = [];   // placed items, in order: { photo, button, ratio }
    this.cols = [];
    this.heights = [];
    this.colCount = 0;
    var self = this, t;
    window.addEventListener("resize", function () {
      clearTimeout(t);
      t = setTimeout(function () { self.layout(); }, 150);
    });
  }

  Grid.prototype.columnsWanted = function () {
    var w = this.el.clientWidth;
    if (!w) return 0; // hidden tab: lay out when shown
    if (window.innerWidth <= 600) return 2;
    return w < 900 ? 2 : w < 1300 ? 3 : 4;
  };

  Grid.prototype.layout = function () {
    var n = this.columnsWanted();
    if (!n || n === this.colCount) return;
    this.colCount = n;
    this.el.innerHTML = "";
    this.cols = [];
    this.heights = [];
    for (var c = 0; c < n; c++) {
      var col = document.createElement("div");
      col.className = "gallery-col";
      this.el.appendChild(col);
      this.cols.push(col);
      this.heights.push(0);
    }
    var self = this;
    this.items.forEach(function (it) { self.place(it); });
  };

  Grid.prototype.place = function (it) {
    if (!this.cols.length) return;
    var k = this.heights.indexOf(Math.min.apply(null, this.heights));
    this.cols[k].appendChild(it.button);
    this.heights[k] += it.ratio + 0.03;
  };

  Grid.prototype.add = function (it) {
    this.items.push(it);
    this.place(it);
  };

  function tile(label, isVideo, onOpen) {
    var b = document.createElement("button");
    b.type = "button";
    b.setAttribute("aria-label", label);
    if (isVideo) b.className = "is-video";
    b.addEventListener("click", onOpen);
    return b;
  }

  function thumbImg(p) {
    var img = document.createElement("img");
    img.alt = p.alt || "";
    return img;
  }

  // Photos with known sizes: place everything now and let the browser lazy-load.
  function fillKnown(grid, photos) {
    grid.layout();
    photos.forEach(function (p, i) {
      var b = tile("Open photo " + (i + 1) + " of " + photos.length, false, function () { open(photos, i); });
      var img = thumbImg(p);
      img.loading = "lazy";
      img.decoding = "async";
      img.src = p.thumb;
      if (p.w && p.h) { img.width = p.w; img.height = p.h; }
      b.appendChild(img);
      grid.add({ button: b, ratio: p.w && p.h ? p.h / p.w : 1 });
    });
  }

  // Photos with unknown sizes: load thumbnails in parallel, place them in order as
  // they arrive. Thumbnails that fail (e.g. Drive still processing) are skipped;
  // videos without a thumbnail get a placeholder tile.
  // `shown` collects what made it onto the page, which is what the lightbox steps through.
  function fillUnknown(grid, photos, onFirst, onDone) {
    grid.layout();
    var results = new Array(photos.length);
    var next = 0;
    var shown = [];

    function flush() {
      while (next < photos.length && results[next] !== undefined) {
        var r = results[next];
        if (r) {
          shown.push(r.photo);
          grid.add(r);
          if (shown.length === 1) onFirst();
        }
        next++;
      }
      if (next === photos.length) onDone(shown.length);
    }

    function done(i, p, content, ratio) {
      var label = "Open " + (p.video ? "video" : "photo") + (p.by ? " from " + p.by : "");
      var b = tile(label, p.video, function () { open(shown, shown.indexOf(p)); });
      b.appendChild(content);
      results[i] = { photo: p, button: b, ratio: ratio };
      flush();
    }

    photos.forEach(function (p, i) {
      var img = thumbImg(p);
      // Google rejects Drive images requested with some referrers (e.g. localhost)
      img.referrerPolicy = "no-referrer";
      var tries = p.thumbs.slice();
      img.onload = function () { done(i, p, img, img.naturalHeight / img.naturalWidth || 1); };
      img.onerror = function () {
        if (tries.length) { img.src = tries.shift(); return; }
        if (!p.video) { results[i] = null; flush(); return; }
        var ph = document.createElement("span");
        ph.className = "video-placeholder";
        done(i, p, ph, 0.5625);
      };
      img.src = tries.shift();
    });
  }

  // ---------- Our Photos ----------
  var ours = window.GALLERY_PHOTOS || [];
  var ourGrid = new Grid(document.getElementById("gallery"));
  if (ours.length) fillKnown(ourGrid, ours);
  else document.getElementById("gallery-empty").hidden = false;

  // ---------- From Our Guests ----------
  var guestPanel = document.getElementById("guest-panel");
  var guestGrid = new Grid(document.getElementById("guest-gallery"));
  var guestStatus = document.getElementById("guest-status");
  var guestEmpty = document.getElementById("guest-empty");
  var guestLoaded = false;

  function drive(id, size) {
    return [
      "https://lh3.googleusercontent.com/d/" + id + "=w" + size,
      "https://drive.google.com/thumbnail?id=" + id + "&sz=w" + size
    ];
  }

  function loadGuests() {
    if (guestLoaded) return;
    guestLoaded = true;
    var endpoint = guestPanel.getAttribute("data-endpoint");
    guestStatus.textContent = "Loading guest photos…";
    guestStatus.hidden = false;

    fetch(endpoint + "?action=list")
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data || !data.ok || !Array.isArray(data.photos)) throw new Error((data && data.error) || "Bad response");
        var photos = data.photos.map(function (f) {
          var full = drive(f.id, 2000);
          return {
            thumbs: drive(f.id, 700),
            full: full[0],
            video: f.video ? "https://drive.google.com/file/d/" + f.id + "/preview" : null,
            by: f.by || "",
            alt: f.by ? "Photo from " + f.by : "Guest photo"
          };
        });
        if (!photos.length) {
          guestStatus.hidden = true;
          guestEmpty.hidden = false;
          return;
        }
        fillUnknown(guestGrid, photos,
          function () { guestStatus.hidden = true; },
          function (n) { if (!n) { guestStatus.hidden = true; guestEmpty.hidden = false; } });
      })
      .catch(function () {
        guestStatus.textContent = "We couldn’t load guest photos just now. Please try again in a moment.";
        guestLoaded = false;
      });
  }

  // ---------- Tabs ----------
  var tabs = Array.prototype.slice.call(document.querySelectorAll(".gallery-tabs [role=tab]"));

  function select(tab, focus) {
    tabs.forEach(function (t) {
      var on = t === tab;
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
    });
    if (focus) tab.focus();
    var guests = tab.id === "tab-guests";
    history.replaceState(null, "", guests ? "#guests" : location.pathname + location.search);
    if (guests) { guestGrid.layout(); loadGuests(); }
    else ourGrid.layout();
  }

  tabs.forEach(function (t, i) {
    t.addEventListener("click", function () { select(t, false); });
    t.addEventListener("keydown", function (e) {
      var d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (d) { e.preventDefault(); select(tabs[(i + d + tabs.length) % tabs.length], true); }
    });
  });

  if (location.hash === "#guests") select(document.getElementById("tab-guests"), false);
})();
