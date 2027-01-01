/* المصحف مع التلاوة — Telegram Mini App (static, no backend) */
(function () {
  'use strict';

  var tg = window.Telegram && window.Telegram.WebApp;
  if (tg) {
    try { tg.ready(); tg.expand(); } catch (e) {}
  }

  var RECITERS = {
    hassan: { name: 'الشيخ حسن صالح (مرتل)', mode: 'surah', base: 'https://cdn.mp3quran.net/audio/hassan-saleh/r1/' },
    minshawi: { name: 'الشيخ محمد صديق المنشاوي (مجوّد)', mode: 'ayah', base: 'https://everyayah.com/data/Minshawy_Mujawwad_64kbps/', basmala: true },
    husary: { name: 'الشيخ محمود خليل الحصري (مجوّد)', mode: 'ayah', base: 'https://everyayah.com/data/Husary_Mujawwad_64kbps/', basmala: false },
    abdulbasit: { name: 'الشيخ عبد الباسط عبد الصمد (مجوّد)', mode: 'ayah', base: 'https://everyayah.com/data/Abdul_Basit_Mujawwad_128kbps/', basmala: true },
    ayyub: { name: 'الشيخ محمد أيوب (مرتل)', mode: 'ayah', base: 'https://everyayah.com/data/Muhammad_Ayyoub_128kbps/', basmala: true }
  };
  var RECITER_ORDER = ['hassan', 'minshawi', 'husary', 'abdulbasit', 'ayyub'];
  var PAGE_IMG = 'https://files.quran.app/hafs/madani/width_1920/page';
  var PAGE_IMG_FALLBACK = 'https://cdn.jsdelivr.net/gh/QuranHub/quran-pages-images@main/kfgqpc/hafs-wasat/';
  var BASMALA = 'بِسْمِ ٱللَّهِ ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ';
  var STORE_KEY = 'mushafApp.v1';
  var FONT_STEPS = [21, 24, 27, 30, 34, 38, 42];

  var $ = function (id) { return document.getElementById(id); };
  var audio = $('audioA');
  var spare = $('audioB'); // used only to warm the browser cache for the next ayah

  var D = null;           // mushaf data
  var HT = null;          // hassan timings
  var pageOfAyah = {};    // "s:a" -> page
  var order = [];         // global ayah order [{s,a}]
  var orderIdx = {};

  var S = {
    page: 1,
    surah: 1,
    ayah: 1,
    reciter: 'hassan',
    theme: 'paper',
    fontIdx: 2,
    view: 'text',
    hizbStop: false,
    playing: false,     // user intends playback
    clip: null,         // current clip descriptor
    token: 0,           // increments on every new clip / stop to ignore stale events
    hassanSurah: 0,
    pendingSeek: null,
    finished: false
  };

  // ---------------------------------------------------------------- utils
  var AR = '٠١٢٣٤٥٦٧٨٩';
  function ar(n) { return String(n).replace(/[0-9]/g, function (d) { return AR[+d]; }); }
  function pad3(n) { return String(n).padStart(3, '0'); }
  function key(s, a) { return s + ':' + a; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function surahInfo(s) { return D.surahs[s - 1]; }
  function surahName(s) { return surahInfo(s)[1]; }
  function ayahCount(s) { return surahInfo(s)[3]; }
  function pageAyahs(p) { return D.pages[p - 1]; }
  function pageOf(s, a) { return pageOfAyah[key(s, a)]; }

  function nextAyah(s, a) {
    var i = orderIdx[key(s, a)];
    return i + 1 < order.length ? order[i + 1] : null;
  }
  function prevAyah(s, a) {
    var i = orderIdx[key(s, a)];
    return i > 0 ? order[i - 1] : null;
  }
  function cmp(s1, a1, s2, a2) { return orderIdx[key(s1, a1)] - orderIdx[key(s2, a2)]; }

  function juzOf(s, a) {
    var j = 1;
    for (var i = 0; i < D.juz.length; i++) {
      if (cmp(s, a, D.juz[i][0], D.juz[i][1]) >= 0) j = i + 1; else break;
    }
    return j;
  }
  function hizbOf(s, a) {
    for (var i = D.hizbs.length - 1; i >= 0; i--) {
      var h = D.hizbs[i];
      if (cmp(s, a, h[2], h[3]) >= 0) return h[0];
    }
    return 1;
  }
  function hizbEndsAt(s, a) {
    for (var i = 0; i < D.hizbs.length; i++) {
      if (D.hizbs[i][4] === s && D.hizbs[i][5] === a) return D.hizbs[i][0];
    }
    return 0;
  }
  function isLastOnPage(s, a) {
    var list = pageAyahs(pageOf(s, a));
    var last = list[list.length - 1];
    return last[0] === s && last[1] === a;
  }
  function hasBasmalaFile(s) {
    return RECITERS[S.reciter].basmala && s !== 1 && s !== 9;
  }

  var toastTimer = null;
  function toast(msg, ms) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, ms || 3200);
  }

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        page: S.page, surah: S.surah, ayah: S.ayah, reciter: S.reciter,
        theme: S.theme, fontIdx: S.fontIdx, view: S.view, hizbStop: S.hizbStop
      }));
    } catch (e) {}
  }
  function loadSaved() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { return null; }
  }

  // ---------------------------------------------------------------- wake lock
  var wakeLock = null;
  function acquireWake() {
    if (!('wakeLock' in navigator) || wakeLock) return;
    try {
      navigator.wakeLock.request('screen').then(function (w) {
        wakeLock = w;
        w.addEventListener('release', function () { wakeLock = null; });
      }).catch(function () {});
    } catch (e) {}
  }
  function releaseWake() {
    if (wakeLock) { try { wakeLock.release(); } catch (e) {} wakeLock = null; }
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && S.playing) acquireWake();
  });

  // ---------------------------------------------------------------- rendering
  function applyTheme() {
    document.body.classList.toggle('theme-night', S.theme === 'night');
    document.body.classList.toggle('theme-paper', S.theme !== 'night');
    $('btnTheme').textContent = S.theme === 'night' ? '☀️' : '🌙';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', S.theme === 'night' ? '#141619' : '#FBF6EC');
    if (tg) {
      try {
        var c = S.theme === 'night' ? '#141619' : '#FBF6EC';
        tg.setHeaderColor && tg.setHeaderColor(c);
        tg.setBackgroundColor && tg.setBackgroundColor(c);
      } catch (e) {}
    }
  }
  function applyFont() {
    document.documentElement.style.setProperty('--fs', FONT_STEPS[S.fontIdx] + 'px');
  }
  function measureBars() {
    var top = document.querySelector('.topbar').offsetHeight;
    var pl = document.querySelector('.player').offsetHeight;
    document.documentElement.style.setProperty('--top-h', top + 'px');
    document.documentElement.style.setProperty('--player-h', pl + 'px');
  }
  window.addEventListener('resize', measureBars);

  function applyView() {
    var img = S.view === 'image';
    $('textView').classList.toggle('hidden', img);
    $('imageView').classList.toggle('hidden', !img);
    $('btnView').textContent = img ? '🔤 نص المصحف' : '🖼️ صورة المصحف';
    document.body.classList.toggle('view-image', img);
    measureBars();
    $('btnFontUp').disabled = img;
    $('btnFontDown').disabled = img;
    if (img) loadPageImage(S.page);
  }

  function loadPageImage(p) {
    var im = $('pageImg');
    var src = PAGE_IMG + pad3(p) + '.png';
    im.onerror = function () {
      im.onerror = null;
      im.src = PAGE_IMG_FALLBACK + p + '.jpg';
    };
    im.src = src;
    // warm next page image
    if (p < 604) { var n = new Image(); n.src = PAGE_IMG + pad3(p + 1) + '.png'; }
  }

  function renderPage() {
    var list = pageAyahs(S.page);
    var box = $('pageText');
    var html = '';
    var para = [];
    function flush() {
      if (para.length) { html += '<p class="para" style="margin:0">' + para.join(' ') + '</p>'; para = []; }
    }
    list.forEach(function (row) {
      var s = row[0], a = row[1], txt = row[2];
      if (a === 1) {
        flush();
        html += '<span class="surah-banner">' + escapeHtml(surahName(s)) + '</span>';
        if (s !== 1 && s !== 9) {
          html += '<span class="basmala" data-basmala="' + s + '">' + BASMALA + '</span>';
        }
      }
      para.push('<span class="ayah" data-s="' + s + '" data-a="' + a + '">' + escapeHtml(txt) +
        ' <span class="num">﴿' + ar(a) + '﴾</span></span>');
    });
    flush();
    box.innerHTML = html;
    $('pageFoot').textContent = '﴿ ' + ar(S.page) + ' ﴾';
    renderHeader();
    if (S.view === 'image') loadPageImage(S.page);
    updateHighlight(false);
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function renderHeader() {
    var list = pageAyahs(S.page);
    var names = [];
    list.forEach(function (r) { if (names.indexOf(r[0]) < 0) names.push(r[0]); });
    $('surahTitle').textContent = names.map(surahName).join(' • ');
    var ref = currentRef();
    $('juzLabel').textContent = 'الجزء ' + ar(juzOf(ref.s, ref.a));
    $('hizbLabel').textContent = 'الحزب ' + ar(hizbOf(ref.s, ref.a));
    $('pageLabel').textContent = 'صفحة ' + ar(S.page) + ' / ' + ar(604);
  }

  function currentRef() {
    // the ayah that defines juz/hizb: current recitation ayah if on this page, else first ayah of page
    if (pageOf(S.surah, S.ayah) === S.page) return { s: S.surah, a: S.ayah };
    var f = pageAyahs(S.page)[0];
    return { s: f[0], a: f[1] };
  }

  function updateHighlight(scroll) {
    var clip = S.clip;
    var activeAyah = null, activeBasmala = 0;
    if (clip && clip.kind === 'basmala') activeBasmala = clip.s;
    else if (clip && clip.kind === 'ayah') activeAyah = clip;
    else if (clip && clip.kind === 'intro') activeAyah = null;

    document.querySelectorAll('.ayah.active').forEach(function (el) { el.classList.remove('active'); });
    document.querySelectorAll('.basmala.active').forEach(function (el) { el.classList.remove('active'); });
    var target = null;
    if (activeAyah) {
      target = document.querySelector('.ayah[data-s="' + activeAyah.s + '"][data-a="' + activeAyah.a + '"]');
    } else if (activeBasmala) {
      target = document.querySelector('.basmala[data-basmala="' + activeBasmala + '"]');
    }
    if (target) {
      target.classList.add('active');
      if (scroll && S.view === 'text') {
        var r = target.getBoundingClientRect();
        var topLimit = document.querySelector('.topbar').offsetHeight + 8;
        var bottomLimit = window.innerHeight - document.querySelector('.player').offsetHeight - 8;
        if (r.top < topLimit || r.bottom > bottomLimit) {
          try { target.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { target.scrollIntoView(); }
        }
      }
    }
    renderLiveAyah();
    if (S.view === 'image') measureBars();
    renderNow();
    renderHeader();
  }

  function ayahText(s, a) {
    var list = pageAyahs(pageOf(s, a));
    for (var i = 0; i < list.length; i++) if (list[i][0] === s && list[i][1] === a) return list[i][2];
    return '';
  }

  function renderLiveAyah() {
    var el = $('liveAyah');
    el.classList.toggle('hidden', S.view !== 'image');
    var c = S.clip;
    if (c && c.kind === 'basmala') { el.textContent = BASMALA; return; }
    if (c && c.kind === 'ayah') {
      el.innerHTML = escapeHtml(ayahText(c.s, c.a)) + ' <span class="num">﴿' + ar(c.a) + '﴾</span>';
      return;
    }
    var ref = currentRef();
    el.innerHTML = escapeHtml(ayahText(ref.s, ref.a)) + ' <span class="num">﴿' + ar(ref.a) + '﴾</span>';
  }

  function renderNow() {
    var c = S.clip;
    var label;
    if (c && c.kind === 'basmala') label = 'البسملة — ' + surahName(c.s);
    else if (c && c.kind === 'ayah') label = surahName(c.s) + ' — الآية ' + ar(c.a);
    else label = surahName(S.surah) + ' — الآية ' + ar(S.ayah) + (S.playing ? '' : ' (متوقفة)');
    if (S.finished) label = 'تمت ختمة المصحف كاملة 🤍 تقبّل الله';
    $('nowLabel').textContent = label;
    $('btnPlay').textContent = S.playing ? '⏸️' : '▶️';
  }

  // ---------------------------------------------------------------- navigation
  function setPage(p, opts) {
    opts = opts || {};
    p = clamp(p, 1, 604);
    var changed = p !== S.page;
    S.page = p;
    if (changed || opts.force) {
      renderPage();
      if (!opts.keepScroll) window.scrollTo({ top: 0, behavior: 'auto' });
    }
    save();
  }

  function goToAyah(s, a, play) {
    S.finished = false;
    S.surah = s; S.ayah = a;
    setPage(pageOf(s, a));
    if (play) startAt(s, a, { basmala: a === 1 });
    else { stopClip(); S.clip = null; updateHighlight(true); }
    save();
  }

  function manualPage(p) {
    p = clamp(p, 1, 604);
    if (p === S.page) return;
    var f = pageAyahs(p)[0];
    var wasPlaying = S.playing;
    S.surah = f[0]; S.ayah = f[1];
    S.finished = false;
    setPage(p);
    if (wasPlaying) startAt(f[0], f[1], { basmala: f[1] === 1 });
    else { stopClip(); S.clip = null; updateHighlight(false); }
  }

  // ---------------------------------------------------------------- audio engine
  function ayahUrl(s, a) { return RECITERS[S.reciter].base + pad3(s) + pad3(a) + '.mp3'; }
  function basmalaUrl(s) { return RECITERS[S.reciter].base + pad3(s) + '000.mp3'; }
  function surahUrl(s) { return RECITERS[S.reciter].base + pad3(s) + '.mp3'; }

  function warm(url) {
    if (!url) return;
    try { spare.preload = 'auto'; spare.src = url; spare.load(); } catch (e) {}
    try { fetch(url, { mode: 'cors', cache: 'force-cache' }).catch(function () {}); } catch (e) {}
  }

  function stopClip() {
    S.token++;
    try { audio.pause(); } catch (e) {}
  }

  function playElement(token) {
    var p;
    try { p = audio.play(); } catch (e) { p = Promise.reject(e); }
    if (p && p.catch) {
      p.catch(function (err) {
        if (token !== S.token) return;
        if (err && err.name === 'AbortError') return;
        S.playing = false;
        releaseWake();
        renderNow();
        if (err && err.name === 'NotAllowedError') toast('دوسي ▶️ علشان تبدأي التلاوة');
      });
    }
  }

  function setSrc(url) {
    if (audio.getAttribute('data-src') !== url) {
      audio.src = url;
      audio.setAttribute('data-src', url);
    }
  }

  /** Start reciting from ayah (s, a). */
  function startAt(s, a, opts) {
    opts = opts || {};
    S.playing = true;
    S.finished = false;
    S.surah = s; S.ayah = a;
    acquireWake();
    if (RECITERS[S.reciter].mode === 'surah') {
      var fromBeginning = opts.basmala && a === 1;
      playHassan(s, a, fromBeginning);
    } else {
      if (opts.basmala && a === 1 && hasBasmalaFile(s)) playAyahClip({ kind: 'basmala', s: s, a: 1 });
      else playAyahClip({ kind: 'ayah', s: s, a: a });
    }
    renderNow();
  }

  function playAyahClip(clip) {
    var token = ++S.token;
    S.clip = clip;
    var url = clip.kind === 'basmala' ? basmalaUrl(clip.s) : ayahUrl(clip.s, clip.a);
    if (clip.kind === 'ayah') { S.surah = clip.s; S.ayah = clip.a; }
    setSrc(url);
    try { audio.currentTime = 0; } catch (e) {}
    audio.playbackRate = 1;
    playElement(token);
    updateHighlight(true);
    save();
    // warm the next clip
    var nxt;
    if (clip.kind === 'basmala') nxt = ayahUrl(clip.s, 1);
    else {
      var n = nextAyah(clip.s, clip.a);
      if (n) nxt = (n[1] === 1 && hasBasmalaFile(n[0])) ? basmalaUrl(n[0]) : ayahUrl(n[0], n[1]);
    }
    warm(nxt);
  }

  function playHassan(s, a, fromBeginning) {
    var token = ++S.token;
    var rows = HT[String(s)];
    var row = null;
    for (var i = 0; i < rows.length; i++) if (rows[i][0] === a) row = rows[i];
    var seek = fromBeginning ? 0 : (row ? row[1] / 1000 : 0);
    if (fromBeginning && s !== 1) {
      S.clip = { kind: 'basmala', s: s };
    } else {
      S.clip = { kind: 'ayah', s: s, a: a };
    }
    S.surah = s; S.ayah = a;
    var url = surahUrl(s);
    if (S.hassanSurah !== s || audio.getAttribute('data-src') !== url) {
      setSrc(url);
      S.hassanSurah = s;
      S.pendingSeek = seek;
      if (audio.readyState >= 1) { applyPendingSeek(); }
    } else {
      S.pendingSeek = null;
      try { audio.currentTime = seek; } catch (e) { S.pendingSeek = seek; }
    }
    playElement(token);
    updateHighlight(true);
    save();
    if (s < 114) warm(surahUrl(s + 1));
  }

  function applyPendingSeek() {
    if (S.pendingSeek == null) return;
    try { audio.currentTime = S.pendingSeek; S.pendingSeek = null; } catch (e) {}
  }

  function pausePlayback() {
    S.playing = false;
    try { audio.pause(); } catch (e) {}
    releaseWake();
    renderNow();
  }

  function resumePlayback() {
    if (S.finished) { S.finished = false; goToAyah(1, 1, true); return; }
    if (S.clip && audio.getAttribute('data-src') && !audio.ended) {
      S.playing = true;
      acquireWake();
      playElement(S.token);
      renderNow();
      return;
    }
    startAt(S.surah, S.ayah, { basmala: S.ayah === 1 });
  }

  /** Called when an ayah finished (ayah-mode: clip ended; surah-mode: time passed ayah end). */
  function afterAyahFinished(s, a) {
    var hz = hizbEndsAt(s, a);
    var n = nextAyah(s, a);
    if (!n) {
      finishMushaf();
      return false;
    }
    if (hz) {
      if (S.hizbStop) {
        toast('انتهى الحزب ' + ar(hz) + ' 🤍', 4500);
        S.playing = false;
        S.clip = null;
        var nx = n;
        S.surah = nx[0]; S.ayah = nx[1];
        setPage(pageOf(nx[0], nx[1]));
        releaseWake();
        updateHighlight(true);
        return false;
      }
      toast('انتهى الحزب ' + ar(hz) + ' — والتلاوة مستمرة 🤍');
    }
    return true;
  }

  function finishMushaf() {
    S.playing = false;
    S.finished = true;
    S.clip = null;
    releaseWake();
    updateHighlight(false);
    toast('تمت ختمة المصحف كاملة 🤍 تقبّل الله منكِ', 6000);
  }

  function onAyahModeEnded() {
    var clip = S.clip;
    if (!clip || !S.playing) return;
    if (clip.kind === 'basmala') {
      playAyahClip({ kind: 'ayah', s: clip.s, a: 1 });
      return;
    }
    var s = clip.s, a = clip.a;
    if (!afterAyahFinished(s, a)) return;
    var n = nextAyah(s, a);
    // auto page turn when the finished ayah was the last on the displayed page
    if (isLastOnPage(s, a) && pageOf(n[0], n[1]) !== S.page) {
      setPage(pageOf(n[0], n[1]));
    } else if (pageOf(n[0], n[1]) !== S.page) {
      setPage(pageOf(n[0], n[1]));
    }
    if (n[1] === 1 && hasBasmalaFile(n[0])) playAyahClip({ kind: 'basmala', s: n[0], a: 1 });
    else playAyahClip({ kind: 'ayah', s: n[0], a: n[1] });
  }

  // Hassan: follow the surah timeline
  var hassanLastAyah = null;
  function hassanLocate(s, ms) {
    var rows = HT[String(s)];
    if (!rows || !rows.length) return null;
    if (ms < rows[0][1]) return { kind: s === 1 ? 'ayah' : 'basmala', s: s, a: rows[0][0] };
    var found = rows[0];
    for (var i = 0; i < rows.length; i++) {
      if (rows[i][1] <= ms) found = rows[i]; else break;
    }
    return { kind: 'ayah', s: s, a: found[0] };
  }

  function onHassanTime() {
    if (!S.playing || RECITERS[S.reciter].mode !== 'surah') return;
    var s = S.hassanSurah;
    if (!s || S.pendingSeek != null) return;
    var ms = audio.currentTime * 1000;
    var loc = hassanLocate(s, ms);
    if (!loc) return;
    var c = S.clip;
    var same = c && c.kind === loc.kind && c.s === loc.s && (loc.kind !== 'ayah' || c.a === loc.a);
    if (!same) {
      // did we cross the end of an ayah that ends a hizb?
      if (c && c.kind === 'ayah') {
        var hz = hizbEndsAt(c.s, c.a);
        if (hz && S.hizbStop && !(loc.kind === 'ayah' && loc.s === c.s && loc.a === c.a)) {
          var n = nextAyah(c.s, c.a);
          try { audio.pause(); } catch (e) {}
          S.playing = false;
          S.clip = null;
          releaseWake();
          if (n) { S.surah = n[0]; S.ayah = n[1]; setPage(pageOf(n[0], n[1])); }
          toast('انتهى الحزب ' + ar(hz) + ' 🤍', 4500);
          updateHighlight(true);
          return;
        }
        if (hz) toast('انتهى الحزب ' + ar(hz) + ' — والتلاوة مستمرة 🤍');
      }
      S.clip = loc;
      if (loc.kind === 'ayah') {
        S.surah = loc.s; S.ayah = loc.a;
        var p = pageOf(loc.s, loc.a);
        if (p !== S.page) setPage(p);
      } else {
        // basmala of surah s: show the page where the surah starts
        var pb = pageOf(s, 1);
        S.surah = s; S.ayah = 1;
        if (pb !== S.page) setPage(pb);
      }
      updateHighlight(true);
      save();
    }
    if (audio.duration) $('progressBar').style.width = (audio.currentTime / audio.duration * 100) + '%';
  }

  function onHassanEnded() {
    if (!S.playing) return;
    var s = S.hassanSurah;
    var last = ayahCount(s);
    if (!afterAyahFinished(s, last)) return;
    if (s >= 114) { finishMushaf(); return; }
    var ns = s + 1;
    var p = pageOf(ns, 1);
    if (p !== S.page) setPage(p);
    playHassan(ns, 1, true);
  }

  audio.addEventListener('loadedmetadata', applyPendingSeek);
  audio.addEventListener('canplay', applyPendingSeek);
  audio.addEventListener('timeupdate', function () {
    if (RECITERS[S.reciter].mode === 'surah') onHassanTime();
    else if (audio.duration) $('progressBar').style.width = (audio.currentTime / audio.duration * 100) + '%';
  });
  audio.addEventListener('ended', function () {
    if (RECITERS[S.reciter].mode === 'surah') onHassanEnded();
    else onAyahModeEnded();
  });
  audio.addEventListener('error', function () {
    if (!S.playing || !audio.getAttribute('data-src')) return;
    toast('تعذّر تحميل صوت التلاوة، اتأكدي من الإنترنت وجربي تاني');
    S.playing = false;
    releaseWake();
    renderNow();
  });
  audio.addEventListener('pause', function () {
    // system pause (e.g. headphones unplugged)
    if (S.playing && !audio.ended && audio.currentTime > 0 && audio.paused) {
      // ignore transient pauses caused by src changes
    }
  });

  // ---------------------------------------------------------------- controls
  function bindControls() {
    $('btnPlay').addEventListener('click', function () {
      if (S.playing) pausePlayback(); else resumePlayback();
    });
    $('btnNextPage').addEventListener('click', function () { manualPage(S.page + 1); });
    $('btnPrevPage').addEventListener('click', function () { manualPage(S.page - 1); });
    $('btnNextAyah').addEventListener('click', function () {
      var ref = (S.clip && S.clip.kind === 'ayah') ? S.clip : { s: S.surah, a: S.ayah };
      if (S.clip && S.clip.kind === 'basmala') { startAt(S.clip.s, 1, {}); return; }
      var n = nextAyah(ref.s, ref.a);
      if (!n) { toast('دي آخر آية في المصحف'); return; }
      goToAyah(n[0], n[1], S.playing || true);
    });
    $('btnPrevAyah').addEventListener('click', function () {
      var ref = (S.clip && S.clip.kind === 'ayah') ? S.clip : { s: S.surah, a: S.ayah };
      var p = prevAyah(ref.s, ref.a);
      if (!p) { startAt(ref.s, ref.a, { basmala: true }); return; }
      goToAyah(p[0], p[1], true);
    });

    $('pageText').addEventListener('click', function (ev) {
      var el = ev.target.closest('.ayah');
      if (!el) return;
      var s = +el.getAttribute('data-s'), a = +el.getAttribute('data-a');
      S.surah = s; S.ayah = a; S.finished = false;
      startAt(s, a, { basmala: a === 1 });
    });

    $('btnTheme').addEventListener('click', function () {
      S.theme = S.theme === 'night' ? 'paper' : 'night';
      applyTheme(); save();
    });
    $('btnFontUp').addEventListener('click', function () {
      S.fontIdx = clamp(S.fontIdx + 1, 0, FONT_STEPS.length - 1); applyFont(); save();
    });
    $('btnFontDown').addEventListener('click', function () {
      S.fontIdx = clamp(S.fontIdx - 1, 0, FONT_STEPS.length - 1); applyFont(); save();
    });
    $('btnView').addEventListener('click', function () {
      S.view = S.view === 'image' ? 'text' : 'image';
      applyView(); updateHighlight(false); save();
    });

    var sel = $('reciterSel');
    RECITER_ORDER.forEach(function (k) {
      var o = document.createElement('option');
      o.value = k; o.textContent = RECITERS[k].name;
      sel.appendChild(o);
    });
    sel.addEventListener('change', function () {
      var wasPlaying = S.playing;
      var ref = (S.clip && S.clip.kind === 'ayah') ? { s: S.clip.s, a: S.clip.a } : { s: S.surah, a: S.ayah };
      stopClip();
      S.reciter = sel.value;
      S.hassanSurah = 0;
      audio.removeAttribute('data-src');
      S.clip = null;
      save();
      if (wasPlaying) startAt(ref.s, ref.a, { basmala: ref.a === 1 });
      else { S.surah = ref.s; S.ayah = ref.a; updateHighlight(false); }
      toast('القارئ: ' + RECITERS[S.reciter].name);
    });

    // drawer
    $('btnNav').addEventListener('click', openDrawer);
    $('btnCloseNav').addEventListener('click', closeDrawer);
    $('drawer').addEventListener('click', function (e) { if (e.target === $('drawer')) closeDrawer(); });
    document.querySelectorAll('.tab').forEach(function (t) {
      t.addEventListener('click', function () {
        document.querySelectorAll('.tab').forEach(function (x) { x.classList.remove('active'); });
        t.classList.add('active');
        ['surah', 'juz', 'hizb', 'page'].forEach(function (name) {
          $('tab' + name.charAt(0).toUpperCase() + name.slice(1)).classList.toggle('hidden', name !== t.getAttribute('data-tab'));
        });
      });
    });
    $('btnGoPage').addEventListener('click', function () {
      var v = $('pageInput').value.replace(/[٠-٩]/g, function (d) { return String(AR.indexOf(d)); });
      var p = parseInt(v, 10);
      if (!(p >= 1 && p <= 604)) { toast('اكتبي رقم صفحة من ١ لـ ٦٠٤'); return; }
      closeDrawer();
      manualPageJump(p);
    });
    $('chkHizbStop').addEventListener('change', function () {
      S.hizbStop = $('chkHizbStop').checked; save();
    });

    // swipe between pages (RTL: swipe left -> previous, swipe right -> next)
    var sx = null, sy = null;
    $('stage').addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) return;
      sx = e.touches[0].clientX; sy = e.touches[0].clientY;
    }, { passive: true });
    $('stage').addEventListener('touchend', function (e) {
      if (sx == null) return;
      var dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
      sx = null;
      if (Math.abs(dx) > 70 && Math.abs(dy) < 50) {
        if (dx > 0) manualPage(S.page + 1); else manualPage(S.page - 1);
      }
    }, { passive: true });
  }

  function manualPageJump(p) {
    if (p === S.page) return;
    manualPage(p);
  }

  function openDrawer() {
    buildDrawerLists();
    $('chkHizbStop').checked = S.hizbStop;
    $('drawer').classList.remove('hidden');
  }
  function closeDrawer() { $('drawer').classList.add('hidden'); }

  function buildDrawerLists() {
    var ref = currentRef();
    var sg = $('surahGrid');
    if (!sg.childElementCount) {
      D.surahs.forEach(function (su) {
        var b = document.createElement('button');
        b.textContent = ar(su[0]) + '. ' + su[2];
        b.setAttribute('data-s', su[0]);
        b.addEventListener('click', function () { closeDrawer(); jumpTo(su[0], 1); });
        sg.appendChild(b);
      });
      D.juz.forEach(function (jz, i) {
        var b = document.createElement('button');
        b.textContent = ar(i + 1);
        b.addEventListener('click', function () { closeDrawer(); jumpTo(jz[0], jz[1]); });
        $('juzGrid').appendChild(b);
      });
      D.hizbs.forEach(function (h) {
        var b = document.createElement('button');
        b.textContent = ar(h[0]);
        b.title = 'الحزب ' + h[0];
        b.addEventListener('click', function () { closeDrawer(); jumpTo(h[2], h[3]); });
        $('hizbGrid').appendChild(b);
      });
    }
    sg.querySelectorAll('button').forEach(function (b) {
      b.classList.toggle('current', +b.getAttribute('data-s') === ref.s);
    });
  }

  function jumpTo(s, a) {
    var wasPlaying = S.playing;
    goToAyah(s, a, wasPlaying);
    if (!wasPlaying) toast(surahName(s) + ' — الآية ' + ar(a) + ' • دوسي ▶️ للتشغيل');
  }

  // ---------------------------------------------------------------- init
  function parseParams() {
    var q = new URLSearchParams(location.search);
    var out = {};
    ['page', 'hizb', 'surah', 'ayah', 'juz'].forEach(function (k) {
      if (q.has(k) && /^\d+$/.test(q.get(k))) out[k] = parseInt(q.get(k), 10);
    });
    if (q.has('reciter') && RECITERS[q.get('reciter')]) out.reciter = q.get('reciter');
    if (q.has('view') && (q.get('view') === 'image' || q.get('view') === 'text')) out.view = q.get('view');
    return out;
  }

  function init() {
    Promise.all([
      fetch('data/mushaf.json').then(function (r) { return r.json(); }),
      fetch('data/hassan_timings.json').then(function (r) { return r.json(); })
    ]).then(function (res) {
      D = res[0]; HT = res[1];
      D.pages.forEach(function (list, pi) {
        list.forEach(function (row) {
          pageOfAyah[key(row[0], row[1])] = pi + 1;
          orderIdx[key(row[0], row[1])] = order.length;
          order.push([row[0], row[1]]);
        });
      });
      var saved = loadSaved() || {};
      if (saved.theme) S.theme = saved.theme;
      if (typeof saved.fontIdx === 'number') S.fontIdx = clamp(saved.fontIdx, 0, FONT_STEPS.length - 1);
      if (saved.view) S.view = saved.view;
      if (saved.reciter && RECITERS[saved.reciter]) S.reciter = saved.reciter;
      S.hizbStop = !!saved.hizbStop;

      var startS = 1, startA = 1;
      if (saved.surah && saved.ayah && pageOfAyah[key(saved.surah, saved.ayah)]) {
        startS = saved.surah; startA = saved.ayah;
      }
      var p = parseParams();
      if (p.reciter) S.reciter = p.reciter;
      if (p.view) S.view = p.view;
      if (p.hizb && p.hizb >= 1 && p.hizb <= 60) {
        var h = D.hizbs[p.hizb - 1];
        startS = h[2]; startA = h[3];
        if (p.page && p.page >= h[6] && p.page <= h[7] && p.page !== h[6]) {
          var f = pageAyahs(p.page)[0]; startS = f[0]; startA = f[1];
        }
      } else if (p.surah && p.surah >= 1 && p.surah <= 114) {
        startS = p.surah;
        startA = (p.ayah && p.ayah >= 1 && p.ayah <= ayahCount(p.surah)) ? p.ayah : 1;
      } else if (p.juz && p.juz >= 1 && p.juz <= 30) {
        startS = D.juz[p.juz - 1][0]; startA = D.juz[p.juz - 1][1];
      } else if (p.page && p.page >= 1 && p.page <= 604) {
        var fp = pageAyahs(p.page)[0]; startS = fp[0]; startA = fp[1];
      }

      S.surah = startS; S.ayah = startA; S.page = pageOf(startS, startA);
      $('reciterSel').value = S.reciter;
      applyTheme(); applyFont();
      $('loading').classList.add('hidden');
      renderPage();
      applyView();
      bindControls();
      $('reciterSel').value = S.reciter;
      updateHighlight(true);
      window.__mushaf = { S: S, startAt: startAt, pageOf: pageOf, audio: audio, HT: HT, D: D };
    }).catch(function (err) {
      $('loading').textContent = 'حصل خطأ في تحميل بيانات المصحف، جرّبي تحدّثي الصفحة.';
      console.error(err);
    });
  }

  init();
})();
