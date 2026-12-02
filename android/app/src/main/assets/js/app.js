/* تطبيق تلفزيون أبو فيصل — التنقل والشاشات */
(function () {
  'use strict';

  var profiles = Storage.load();
  var current = null;          // الاشتراك المفتوح حالياً
  var screenStack = [];        // لتتبع زر الرجوع
  var focus = { list: [], idx: 0, onEnter: null, cols: 1, onMove: null };
  var enterHold = { down: false, longFired: false, timer: null };
  var session = { adultShown: {} };   // إظهار المحتوى المحجوب — لجلسة التشغيل فقط
  var searchCache = {};               // كاش القوائم الكاملة للبحث: key = profileId:kind

  /* ---------- تنظيف لمرة واحدة: حذف قاعدة بيانات "الفهرسة المحلية" (MovieDB/IndexedDB) القديمة ----------
     كانت ميزة فهرسة خلفية للأفلام (IndexedDB لكل اشتراك) أُضيفت 2026-08-14 ثم أُلغيت بالكامل
     2026-08-16 لأنها أثقلت التلفزيون فعلياً أثناء التشغيل. هذا لا يحذف الكود فقط — أي قاعدة
     IndexedDB سبق إنشاؤها على الجهاز تبقى موجودة وتستهلك مساحة/ذاكرة حتى لو حذفنا الكود الذي
     بناها، فنحذفها هنا صراحة (مرة واحدة فقط، بعلامة بالـlocalStorage كي لا نكرر المحاولة كل فتح). */
  (function purgeOldMovieDbOnce() {
    var FLAG = 'aftv_moviedb_purged_v1';
    try {
      if (localStorage.getItem(FLAG) === '1' || !window.indexedDB) return;
      profiles.forEach(function (p) {
        try { indexedDB.deleteDatabase('aftv_moviedb_' + p.id); } catch (e) {}
      });
      localStorage.setItem(FLAG, '1');
    } catch (e) {}
  })();

  /* ---------- أدوات عامة ---------- */
  function $(id) { return document.getElementById(id); }

  function show(id) {
    var screens = document.querySelectorAll('.screen');
    for (var i = 0; i < screens.length; i++) screens[i].classList.add('hidden');
    $(id).classList.remove('hidden');
    // خلفية الصفحة تصبح شفافة فقط في شاشة المشغّل كي تظهر صورة ExoPlayer الحقيقية خلف الويب
    document.body.classList.toggle('in-player', id === 'screen-player');
  }

  function toast(msg, ms) {
    var t = $('toast');
    t.textContent = msg;
    aiNote('toast', msg);
    t.classList.remove('hidden');
    clearTimeout(t._tm);
    t._tm = setTimeout(function () { t.classList.add('hidden'); }, ms || 2500);
  }

  function loader(on) { $('loader').classList.toggle('hidden', !on); }

  function setFocusList(items, onEnter, cols) {
    focus.list = items;
    focus.idx = 0;
    focus.onEnter = onEnter;
    focus.cols = cols || 1;
    focus.onMove = null;
    focus.keyHook = null;   // معالج أسهم خاص بالشاشة (مثل صف «القنوات | اخترنا لكم» في الرئيسية)
    paintFocus();
  }

  function paintFocus() {
    for (var i = 0; i < focus.list.length; i++)
      focus.list[i].classList.toggle('focused', i === focus.idx);
    if (focus.list[focus.idx])
      focus.list[focus.idx].scrollIntoView({ block: 'nearest' });
  }

  function moveFocus(delta) {
    if (!focus.list.length) return;
    var n = focus.idx + delta;
    if (n < 0 || n >= focus.list.length) return;
    focus.idx = n;
    paintFocus();
    if (focus.onMove) focus.onMove(focus.idx);
  }

  function makeItem(html, cls) {
    var d = document.createElement('div');
    d.className = 'item' + (cls ? ' ' + cls : '');
    d.innerHTML = html;
    return d;
  }

  /* تحميل كسول للصور: يؤجل الجلب حتى تقترب الصورة من الظهور — مهم للأداء
     مع شبكات كبيرة تضم مئات البطاقات في اشتراكات مثل World 8K */
  var lazyObserver = (typeof IntersectionObserver !== 'undefined') ? new IntersectionObserver(function (entries) {
    entries.forEach(function (en) {
      if (en.isIntersecting) {
        var img = en.target;
        if (img.dataset.src) { img.src = img.dataset.src; img.removeAttribute('data-src'); }
        lazyObserver.unobserve(img);
      }
    });
  }, { rootMargin: '250px' }) : null;

  function lazyImg(url, cls) {
    var img = document.createElement('img');
    img.className = cls || '';
    img.alt = '';
    if (url) {
      if (lazyObserver) { img.dataset.src = url; lazyObserver.observe(img); }
      else img.src = url;
    } else img.style.visibility = 'hidden';
    img.onerror = function () { img.style.visibility = 'hidden'; };
    return img;
  }

  /* بطاقة شبكة الأفلام/المسلسلات: صورة + اسم + معلومة سريعة (سنة/تقييم/نوع)
     تظهر المعلومة بحركة تكبير بسيطة عند التركيز — فكرة سريعة عن العمل دون الدخول إليه */
  function makeTile(imgUrl, label, meta) {
    var d = document.createElement('div');
    d.className = 'item tile';
    d.appendChild(lazyImg(imgUrl, 'tile-img'));
    var lbl = document.createElement('div');
    lbl.className = 'tile-label';
    lbl.innerHTML = label;
    d.appendChild(lbl);
    var m = document.createElement('div');
    m.className = 'tile-meta';
    m.innerHTML = meta || '';
    d.appendChild(m);
    return d;
  }

  function tileMeta(it) {
    var bits = [];
    var y = (it.name || '').match(/\((19|20)\d\d\)/);
    if (y) bits.push(y[0].replace(/[()]/g, ''));
    var r = parseFloat(it.rating_5based || it.rating || 0);
    if (r > 0) bits.push('⭐'.repeat(Math.max(1, Math.round(r))));
    if (it.genre) bits.push(esc(it.genre));
    return bits.join(' · ');
  }

  /* صف قناة مباشرة: شعار + نقطة خضراء إن دعمت إعادة البث + الاسم */
  function makeChannelItem(it, isFavd, mark) {
    var d = document.createElement('div');
    d.className = 'item channel-row';
    d.appendChild(lazyImg(it.stream_icon, 'channel-logo'));
    var span = document.createElement('span');
    span.className = 'channel-name';
    var dot = it.tv_archive ? '<span class="archive-dot" title="تدعم إعادة البث">●</span>' : '';
    var star = isFavd ? (mark || '⭐') + ' ' : '';
    span.innerHTML = dot + star + esc(it.name);
    d.appendChild(span);
    return d;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  /* المحتوى المحجوب: يُخفى كل اسم يحوي XXX ما لم يُفتح بكلمة المرور */
  function adultHidden() {
    return current && current.adultPinHash && !session.adultShown[current.id];
  }
  function filterNames(list, key) {
    if (!adultHidden()) return list;
    return (list || []).filter(function (x) { return !/xxx/i.test(x[key] || ''); });
  }

  /* ---------- شاشة الاشتراكات ---------- */
  /* رقم الإصدار — ليعرف أبو فيصل أي نسخة تعمل فعلاً على التلفاز */
  function appVersionText() {
    var v = '';
    try { if (typeof AndroidSystem !== 'undefined' && AndroidSystem.appVersion) v = AndroidSystem.appVersion(); } catch (e) {}
    var player = '';
    try {
      if (typeof AndroidSystem !== 'undefined' && AndroidSystem.playerVersion) player = AndroidSystem.playerVersion();
    } catch (e) {}
    return (v ? 'myTv+ ' + v : '') + (player ? '  •  Player+ ' + player : '  •  Player+ غير مثبّت');
  }

  function showProfiles() {
    screenStack = [];
    show('screen-profiles');
    var verEl = $('app-version');
    if (verEl) verEl.textContent = appVersionText();
    var box = $('profiles-list');
    box.innerHTML = '';
    var els = [];
    var shown = visibleProfiles();
    shown.forEach(function (p) {
      // لا نعرض أي رمز قفل هنا كي لا يثير الفضول
      var el = makeItem(esc(p.name));
      box.appendChild(el); els.push(el);
    });
    var settings = makeItem('⚙ إدارة الاشتراكات');
    box.appendChild(settings); els.push(settings);

    setFocusList(els, function (idx) {
      if (idx === shown.length) { openSettings(); return; }
      var p = shown[idx];
      if (p.pinHash) askPin('أدخل كلمة مرور «' + p.name + '»', p.pinHash, function () { openProfile(p); });
      else openProfile(p);
    });
  }

  /* الاشتراكات الظاهرة: ما عُلّم ownerOnly لا يظهر إلا لمستخدم أبي فيصل المخفي */
  function visibleProfiles() {
    return profiles.filter(function (p) { return !p.ownerOnly || UserSync.active(); });
  }

  /* ---------- كلمة المرور ---------- */
  var pin = { value: '', target: null, ok: null };
  var PIN_KEYS = ['1','2','3','4','5','6','7','8','9','مسح','0','موافق'];

  function pinScreen(title, targetHash, ok) {
    pin = { value: '', target: targetHash, ok: ok };
    show('screen-pin');
    $('pin-title').textContent = title;
    renderPinDots();
    var pad = $('pin-pad');
    pad.innerHTML = '';
    var els = PIN_KEYS.map(function (k) { var el = makeItem(k); pad.appendChild(el); return el; });
    setFocusList(els, function (idx) { pinPress(PIN_KEYS[idx]); }, 3);
  }

  function askPin(title, targetHash, ok) {
    screenStack.push(showProfiles);
    pinScreen(title, targetHash, ok);
  }

  function renderPinDots() {
    $('pin-dots').textContent = pin.value ? Array(pin.value.length + 1).join('●') : '−';
  }

  function pinPress(k) {
    if (k === 'مسح') pin.value = pin.value.slice(0, -1);
    else if (k === 'موافق') return pinSubmit();
    else if (pin.value.length < 8) pin.value += k;
    renderPinDots();
  }

  function pinSubmit() {
    if (pin.target === null) { var cb = pin.ok; cb(pin.value); return; }
    if (Storage.hash(pin.value) === pin.target) { var ok = pin.ok; ok(); }
    else { toast('كلمة المرور خاطئة'); pin.value = ''; renderPinDots(); }
  }

  /* ---------- الشاشة الرئيسية ---------- */
  function openProfile(p) {
    aiSwitchProfile(p);
    // الاشتراك المخفي لا يُحفظ «آخر اشتراك»، فالتطبيق يبدأ ضيفاً ولا يفتح عليه
    if (!p.ownerOnly) Storage.setLastProfile(p.id);
    screenStack = [showProfiles];
    homeScreen();
  }

  /* يمسح من ذاكرة الجلسة (searchCache) كل القوائم الكاملة (أفلام/مسلسلات/قنوات) العائدة
     لاشتراكات غير الاشتراك المفتوح حالياً — بدون هذا، فتح أكثر من اشتراك بنفس الجلسة (خصوصاً
     مع مكتبات كبيرة) يراكم كل القوائم الكاملة بالذاكرة للأبد فتُثقّل التطبيق أو تُسبّب تجمّد/كراش
     على الأجهزة الضعيفة (رام 1GB). عند الرجوع لاشتراك سابق تُعاد القائمة من السيرفر فقط عند الحاجة. */
  /* تبديل الاشتراك بلا تغيير الشاشة (يستعمله openProfile والمساعد). قائمة التقليب تخص اشتراكها فتُمسح. */
  function aiSwitchProfile(p) {
    if (current && current.id !== p.id) {
      purgeOtherProfilesCache(p.id);
      if (player) { player.channelList = null; player.channelIndex = -1; }
    }
    current = p;
    loadMaxConns(p);
  }

  function purgeOtherProfilesCache(keepId) {
    Object.keys(searchCache).forEach(function (key) {
      if (key.indexOf(keepId + ':') !== 0) delete searchCache[key];
    });
  }

  function homeScreen() {
    show('screen-home');
    // النقطة الصغيرة آخر العنوان: الوحيدة الدالة على مستخدم أبي فيصل المخفي
    $('home-title').textContent = current.name + '  ·  ' + appVersionText() + (UserSync.active() ? '  •' : '');
    UserSync.refresh(function () { if (!$('screen-home').classList.contains('hidden')) homeScreen(); });
    var box = $('home-menu');
    box.innerHTML = '';
    var entries = [
      ['📺 القنوات المباشرة', function () { openBrowse('live', '📺 القنوات المباشرة'); }],
      ['🎬 الأفلام', function () { openBrowse('vod', '🎬 الأفلام'); }],
      ['📀 المسلسلات', function () { openBrowse('series', '📀 المسلسلات'); }]
    ];
    // بند ظاهر في الشاشة الرئيسية ما دام المشغّل غير مثبّت — أوضح من انتظار نافذة التحديث
    if (!ourPlayerInstalled(true) && typeof AndroidSystem !== 'undefined' && AndroidSystem.checkUpdates) {
      entries.push(['⬇️ تنزيل وتثبيت مشغّل Player+ <span class="sub">للترجمة العربية وإعادة البث والتسجيل</span>',
        function () { AndroidSystem.installPlayer(); }]);
    }
    if (current.adultPinHash) {
      // مدخل تمويهي: اسمه "الإعدادات" ولا يوحي بشيء — كلمة المرور تُظهر المحتوى المحجوب
      entries.push([
        '⚙ الإعدادات',
        function () {
          if (adultHidden()) {
            screenStack.push(homeScreen);
            pinScreen('أدخل كلمة المرور', current.adultPinHash, function () {
              session.adultShown[current.id] = true;
              searchCache = {};
              toast('تم ✓');
              screenStack.pop(); homeScreen();
            });
          } else {
            session.adultShown[current.id] = false;
            searchCache = {};
            toast('تم ✓');
            homeScreen();
          }
        }
      ]);
    }
    if (aiAvailable()) {
      var aiSt = aiState(), aiLast = (aiSt.history || [])[0];
      entries.push(['🤖 المساعد الذكي <span class="sub">' +
        (aiSt.running ? '⏳ يعمل الآن: ' + esc(aiSt.step || '')
          : aiLast ? 'آخر فحص ' + aiWhen(aiLast.t) : 'يدرس أخطاء التطبيق ويعالجها') + '</span>',
        function () { openAi(homeScreen); }]);
    }
    var menuEls = entries.map(function (e) { var el = makeItem(e[0]); box.appendChild(el); return el; });
    var actions = entries.map(function (e) { return e[1]; });
    /* «اخترنا لكم» (الاشتراك الأول): يسار «القنوات المباشرة» في نفس الصف — يُبلغ بالسهم الأيسر */
    var hasPicks = current.id === 'p1';
    var seriesEl = menuEls[2];
    if (hasPicks) {
      var row = document.createElement('div');
      row.className = 'home-row';
      box.insertBefore(row, menuEls[0]);
      row.appendChild(menuEls[0]);
      var picksEl = makeItem('⭐ اخترنا لكم', 'home-picks');
      row.appendChild(picksEl);
      menuEls.splice(1, 0, picksEl);
      actions.splice(1, 0, openPicks);
    }
    // أيقونة تبديل الاشتراك أعلى الشاشة — تعيدنا لقائمة الاشتراكات دون الحاجة لاختياره كل مرة
    var switchBtn = $('switch-profile-btn');
    var els = [switchBtn].concat(menuEls);
    actions = [function () { showProfiles(); }].concat(actions);
    setFocusList(els, function (idx) { actions[idx](); });
    if (hasPicks) {
      // الترتيب: 0 تبديل، 1 القنوات، 2 اخترنا لكم (نفس الصف)، 3 الأفلام…
      focus.keyHook = function (k) {
        var to = -1;
        if (k === 37 && focus.idx === 1) to = 2;        // يسار: من القنوات إلى «اخترنا لكم»
        else if (k === 39 && focus.idx === 2) to = 1;   // يمين: رجوع للقنوات
        else if (k === 40 && focus.idx === 1) to = 3;   // أسفل من القنوات: الأفلام (لا «اخترنا لكم»)
        else if (k === 38 && focus.idx === 3) to = 1;   // أعلى من الأفلام: القنوات
        else if (k === 38 && focus.idx === 2) to = 0;
        if (to < 0) return false;
        focus.idx = to; paintFocus();
        return true;
      };
      /* مستخدم أبي فيصل المخفي: على «المسلسلات» يمين، يمين، يسار — دخولاً أو خروجاً */
      var seriesIdx = els.indexOf(seriesEl), picksHook = focus.keyHook, seq = [];
      focus.keyHook = function (k) {
        if (focus.idx === seriesIdx && (k === 37 || k === 39)) {
          seq.push(k);
          if (seq.length > 3) seq.shift();
          if (seq.join(',') === '39,39,37') { seq = []; toggleOwner(seriesIdx); }
          return true;
        }
        seq = [];
        return picksHook(k);
      };
    }
    focus.idx = 1; paintFocus();
  }

  function toggleOwner(keepIdx) {
    function done(msg) {
      loader(false);
      toast(msg);
      homeScreen();
      focus.idx = keepIdx; paintFocus();
    }
    if (UserSync.active()) {
      UserSync.leave();
      if (current && current.ownerOnly) { toast('تم ✓'); showProfiles(); return; }
      done('تم ✓'); return;
    }
    loader(true);
    UserSync.enter(function () { done('تم ✓'); },
      function (e) { done('تم ✓ — تعذّرت المزامنة: ' + e); });
  }

  /* الجوال بلا أسهم: ثلاث نقرات متتالية (خلال ثانية ونصف) على الزاوية اليسرى السفلية
     تُدخل المستخدم المخفي أو تُخرج منه — في الرئيسية (أي اشتراك) وفي شاشة الاشتراكات */
  (function cornerTaps() {
    var taps = [];
    function onTap(x, y) {
      if (x > window.innerWidth * 0.15 || y < window.innerHeight * 0.85) { taps = []; return; }
      var home = !$('screen-home').classList.contains('hidden');
      if (!home && $('screen-profiles').classList.contains('hidden')) return;
      var now = Date.now();
      taps = taps.filter(function (t) { return now - t < 1500; });
      taps.push(now);
      if (taps.length < 3) return;
      taps = [];
      if (home) { toggleOwner(focus.idx); return; }
      if (UserSync.active()) { UserSync.leave(); toast('تم ✓'); showProfiles(); return; }
      loader(true);
      UserSync.enter(function () { loader(false); toast('تم ✓'); showProfiles(); },
        function (e) { loader(false); toast('تم ✓ — تعذّرت المزامنة: ' + e); showProfiles(); });
    }
    document.addEventListener('touchstart', function (ev) {
      var t = ev.changedTouches && ev.changedTouches[0];
      if (t) onTap(t.clientX, t.clientY);
    }, { passive: true });
  })();

  /* ---------- «اخترنا لكم»: قائمة محفوظة على الجهاز (Storage، معرّف ثابت picks) ----------
     تُبنى مرة واحدة من قائمة القنوات الكاملة (GULF_PICKS)، ثم تُفتح فوراً بلا أي تحميل.
     الإضافة تفتح منتقياً يقرأ كل القنوات، والحذف بالزر الأحمر أو «تحديد للحذف». */
  var PICKS_ID = 'picks';

  function withPicks(cb) {
    if (Storage.hasCustomList(current.id, PICKS_ID)) { cb(Storage.customListItems(current.id, PICKS_ID)); return; }
    var ck = current.id + ':live';
    function seed(all) {
      Storage.setCustomList(current.id, PICKS_ID, 'اخترنا لكم', pickGulfChannels(all || []));
      cb(Storage.customListItems(current.id, PICKS_ID));
    }
    if (searchCache[ck]) { seed(searchCache[ck]); return; }
    loader(true);
    toast('تجهيز «اخترنا لكم» لأول مرة… (مرة واحدة فقط)', 6000);
    Xtream.allLive(current, function (list) {
      loader(false); searchCache[ck] = list || []; seed(list);
    }, function (e) { loader(false); toast(e); });
  }

  function openPicks() {
    withPicks(function (items) {
      if (!items.length) toast('«اخترنا لكم» فارغة — استخدم «➕ أضف قنوات»');
      openBrowse('live', '⭐ اخترنا لكم', items);
    });
  }

  /* ---------- التصفح: بحث أعلى + تصنيفات + عناصر + معاينة ----------
     ثلاث مناطق تنقل (zones): search (شريط البحث) / cats (التصنيفات) / items (المحتوى).
     الأسهم تتحرك داخل المنطقة الحالية، وتنتقل بين المناطق عند الحواف. */
  var GRID_COLS = 4;
  var browse = {
    kind: null, zone: 'cats', catEls: [], itemEls: [], items: [], rawItems: [], catIdx: 0,
    catMap: {}, rawCats: [], mode: 'normal', itemsLayoutCols: 1, searchIdx: 0, itemBarIdx: 0, catFilterText: '', itemFilterText: '', removeMode: false, selectedKeys: {}
  };

  function openBrowse(kind, title, picks) {
    stopPreviewVideo();
    screenStack.push(homeScreen);
    browse = {
      kind: kind, zone: 'cats', catEls: [], itemEls: [], items: [], rawItems: [], catIdx: 0,
      catMap: {}, catCounts: {}, rawCats: [], mode: 'normal', itemsLayoutCols: 1, searchIdx: 0, itemBarIdx: 0, catFilterText: '', itemFilterText: '', removeMode: false, selectedKeys: {}
    };
    show('screen-browse');
    $('browse-title').textContent = title + ' — ' + current.name;
    $('cats-list').innerHTML = '';
    $('items-list').innerHTML = '';
    $('items-list').classList.remove('grid');
    $('preview-panel').classList.toggle('hidden', kind !== 'live');
    $('search-content-box').textContent = '🔍 بحث بالتصفية…';
    $('search-cats-box').textContent = '🔎 بحث في التصنيفات…';
    $('search-items-box').textContent = '🔍 بحث في هذا القسم…';
    // «اخترنا لكم» من الشاشة الرئيسية: نعرض القنوات فوراً، والتصنيفات تصل بالخلفية دون أن تسرق التركيز
    var quick = !!(picks && picks.length);
    if (quick) {
      browse.mode = 'customView'; browse.customListId = PICKS_ID;
      resetItemSearchBox();
      browse.rawItems = picks;
      renderItems(picks, true);
    } else loader(true);
    var fn = kind === 'live' ? Xtream.liveCategories : kind === 'vod' ? Xtream.vodCategories : Xtream.seriesCategories;
    fn(current, function (cats) {
      loader(false);
      cats = filterNames(cats, 'category_name');
      browse.rawCats = cats || [];
      browse.catMap = {};
      browse.rawCats.forEach(function (c) { browse.catMap[c.category_id] = c.category_name || ''; });
      renderCatsList('');
      if (!browse.catEls.length) { toast('لا توجد تصنيفات'); back(); return; }
      if (!quick) focusCats();
      loadCatCounts(kind);
    }, function (e) { loader(false); if (!quick) { toast(e); back(); } });
  }

  /* يجلب كل مواد القسم مرة واحدة لحساب عدد المواد بكل تصنيف — ويُخزَّن بذاكرة الجلسة
     فيُستخدم أيضاً لاحقاً بتصنيف "الكل" والبحث دون طلب مكرر من السيرفر */
  function loadCatCounts(kind) {
    var key = current.id + ':' + kind;
    function apply(all) {
      var counts = {};
      (all || []).forEach(function (it) { var c = it.category_id; counts[c] = (counts[c] || 0) + 1; });
      browse.catCounts = counts;
      if (browse.kind === kind && browse.zone === 'cats') {
        var keepIdx = browse.catIdx;
        renderCatsList(browse.catFilterText || '');
        browse.catIdx = keepIdx;
        focusCats();
      }
    }
    if (searchCache[key]) { apply(searchCache[key]); return; }
    var listFn = kind === 'live' ? Xtream.allLive : kind === 'vod' ? Xtream.allVod : Xtream.allSeries;
    listFn(current, function (all) { searchCache[key] = all || []; apply(all); }, function () {});
  }

  function clearSearchFocus() {
    $('search-content-box').classList.remove('focused');
    $('search-cats-box').classList.remove('focused');
    $('remove-mode-box').classList.remove('focused');
  }
  function paintSearchFocus() {
    $('search-content-box').classList.toggle('focused', browse.searchIdx === 0);
    $('search-cats-box').classList.toggle('focused', browse.searchIdx === 1);
    $('remove-mode-box').classList.toggle('focused', browse.searchIdx === 2);
  }
  /* آخر فهرس صالح لشريط البحث العلوي — 2 (زر التحديد للحذف) فقط إن كان ظاهراً بالقسم الحالي */
  function searchMaxIdx() {
    return $('remove-mode-box').classList.contains('hidden') ? 1 : 2;
  }

  /* "تحديد للحذف": بديل موثوق للضغطة الطويلة على "موافق" (لا تصل بثبات لكل الريموتات الفعلية) —
     بعد تفعيله تظهر مربعات اختيار (⬜/✅) على كل بطاقة، ضغطة "موافق" العادية تُحدِّد/تُلغي تحديد
     البطاقة فقط (بلا حذف فوري)، ثم يتحوّل نفس الزر لـ"تأكيد حذف (N)" بمجرد تحديد عنصر واحد
     فأكثر — ضغطه عندئذٍ ينفّذ الحذف الفعلي لكل المحدَّد دفعة واحدة. */
  function updateRemoveModeBoxLabel() {
    var label;
    if (!browse.removeMode) { label = '🗑 تحديد للحذف'; }
    else {
      var n = Object.keys(browse.selectedKeys || {}).length;
      label = n > 0 ? ('✅ تأكيد حذف (' + n + ')') : '🗑 إلغاء التحديد';
    }
    ['remove-mode-box', 'delete-tile-box'].forEach(function (id) {
      var box = $(id);
      box.classList.toggle('on', browse.removeMode);
      box.textContent = label;
    });
  }

  function toggleSelectAt(idx) {
    var it = browse.items[idx];
    var k = Storage.keyOf(browse.kind, it);
    if (browse.selectedKeys[k]) delete browse.selectedKeys[k];
    else browse.selectedKeys[k] = true;
    var selected = !!browse.selectedKeys[k];
    var el = browse.itemEls[idx];
    if (browse.kind === 'live') {
      var span = el.querySelector('.channel-name');
      var dot = it.tv_archive ? '<span class="archive-dot" title="تدعم إعادة البث">●</span>' : '';
      span.innerHTML = dot + (selected ? '✅' : '⬜') + ' ' + esc(it.name);
    } else {
      var label = el.querySelector('.tile-label');
      label.innerHTML = (selected ? '✅' : '⬜') + ' ' + esc(it.name);
    }
    updateRemoveModeBoxLabel();
  }

  /* ينفّذ الحذف الفعلي لكل العناصر المحدَّدة، بحسب القسم الحالي (مفضلة/مشاهدات أخيرة/قائمة مخصّصة) */
  function confirmDeleteSelected() {
    var removed = 0;
    browse.items.forEach(function (it) {
      var k = Storage.keyOf(browse.kind, it);
      if (!browse.selectedKeys[k]) return;
      if (browse.mode === 'recent') { Storage.removeRecent(current.id, browse.kind, it); removed++; }
      else if (browse.mode === 'fav') { if (Storage.isFav(current.id, browse.kind, it)) { Storage.toggleFav(current.id, browse.kind, it); removed++; } }
      else if (browse.mode === 'customView') { if (Storage.isInCustomList(current.id, browse.customListId, it)) { Storage.toggleCustomListItem(current.id, browse.customListId, it); removed++; } }
    });
    toast(removed ? ('حُذف ' + removed + (removed === 1 ? ' عنصر' : ' عناصر')) : 'لم يُحذف شيء');
    browse.removeMode = false;
    browse.selectedKeys = {};
    updateRemoveModeBoxLabel();
    var fresh = browse.mode === 'recent' ? Storage.recentList(current.id, browse.kind)
      : browse.mode === 'fav' ? Storage.favList(current.id, browse.kind)
      : Storage.customListItems(current.id, browse.customListId);
    browse.rawItems = fresh;
    if (fresh.length) { renderItems(fresh, true); }
    else { $('items-list').innerHTML = ''; browse.itemEls = []; browse.items = []; focusCats(); }
  }

  function toggleRemoveMode() {
    if (!browse.removeMode) {
      browse.removeMode = true;
      browse.selectedKeys = {};
      updateRemoveModeBoxLabel();
      renderItems(browse.items, true);
      toast('اختر البطاقات المطلوب حذفها بـ"موافق"، ثم اضغط هذا الزر مرة أخرى للتأكيد');
      return;
    }
    if (Object.keys(browse.selectedKeys).length) { confirmDeleteSelected(); return; }
    browse.removeMode = false;
    updateRemoveModeBoxLabel();
    renderItems(browse.items, true);
  }
  function clearColFocus() {
    browse.catEls.forEach(function (e) { e.classList.remove('focused'); });
    browse.itemEls.forEach(function (e) { e.classList.remove('focused'); });
    $('search-items-box').classList.remove('focused');
    $('delete-tile-box').classList.remove('focused');
  }
  function clearAllBrowseFocus() { clearSearchFocus(); clearColFocus(); }

  function enterSearchZone() {
    clearAllBrowseFocus();
    browse.zone = 'search';
    paintSearchFocus();
  }

  /* شريط بحث سريع داخل القسم/التصنيف الحالي فقط (يفلتر ما هو محمَّل بلا نداء جديد للسيرفر)،
     وفوقه — بالأقسام القابلة للحذف فقط — زر "تحديد للحذف" مكرَّر هنا أيضاً (بالإضافة لأعلى
     الشاشة) ليكون ظاهراً مباشرة فوق البطاقات ويسهل إيجاده بلا تنقّل بعيد. الترتيب المنطقي
     يتبع الترتيب المرئي الفعلي (زر الحذف إن ظهر يأتي قبل مربع البحث) بدل فهرس ثابت، حتى يبقى
     التنقّل صحيحاً سواء ظهر زر الحذف أو اختفى */
  function itemBarBoxes() {
    var boxes = [];
    if (!$('delete-tile-box').classList.contains('hidden')) boxes.push('delete-tile-box');
    boxes.push('search-items-box');
    return boxes;
  }
  function paintItemBarFocus() {
    var boxes = itemBarBoxes();
    $('search-items-box').classList.toggle('focused', boxes[browse.itemBarIdx] === 'search-items-box');
    $('delete-tile-box').classList.toggle('focused', boxes[browse.itemBarIdx] === 'delete-tile-box');
  }
  function itemBarMaxIdx() {
    return itemBarBoxes().length - 1;
  }
  function focusItemSearch() {
    stopPreviewVideo();
    clearAllBrowseFocus();
    browse.zone = 'itemsearch';
    browse.itemBarIdx = Math.min(browse.itemBarIdx, itemBarMaxIdx());
    paintItemBarFocus();
  }

  function startItemSearch() {
    var host = $('search-items-box');
    promptInput(host, browse.itemFilterText || '', 'ابحث داخل هذا القسم…', function (v) {
      if (v === null) { focusItemSearch(); return; }
      browse.itemFilterText = v;
      host.textContent = v ? ('🔍 ' + v) : '🔍 بحث في هذا القسم…';
      var list = v ? browse.rawItems.filter(function (it) { return has(itemText(it), v); }) : browse.rawItems;
      renderItems(list, true);
    });
  }

  /* تصنيفات قنوات مثبَّتة أعلى القائمة (بعد المفضلة مباشرة) لكل اشتراك — بطلب أبو فيصل 2026-07-26 */
  var LIVE_CAT_PRIORITY = {
    'p1': ['SAUDI ARABIA - السعودية', 'NEWS - أخبار', 'KIDS - أطفال']
  };

  /* ---------- «اخترنا لكم» — قنوات الخليج المختارة (الاشتراك الأول فقط، طلب أبو فيصل 2026-10-26) ----------
     بما أن أسماء القنوات تختلف من مزوّد لآخر، لا نخزّن معرّفات ثابتة بل نطابق الأسماء وقت التشغيل:
     لكل قناة مطلوبة قائمة «need» من مجموعات كلمات — تُقبل القناة إن ورد من كل مجموعة كلمةٌ واحدة على
     الأقل في اسمها (بعد التطبيع). عند تعدّد المطابقات نختار الأقصر اسماً (عادةً القناة الرئيسية لا الفرعية).
     التعديل سهل: أضف/احذف مدخلاً أو كلمةً. القناة غير الموجودة تُتجاهَل بلا خطأ. */
  function normName(s) {
    return String(s == null ? '' : s)
      .toLowerCase()
      .replace(/[ً-ٰٟ]/g, '')          // تشكيل
      .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
      .replace(/[|\-_•●.,:()\[\]"'’”“]/g, ' ')
      .replace(/\b(hd|fhd|uhd|sd|4k|8k|h265|hevc|backup|new|tv)\b/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }
  /* هل يحوي الاسم المطبَّع الكلمةَ؟ الكلمات اللاتينية/الأرقام تُطابَق بحدود كلمة (لئلا يطابق
     sbc كلمة ssbc، أو ktv كلمة jaktv)؛ والعربية تُطابَق كجزء (لا حدود كلمة بسيطة بالعربية). */
  function nameHas(n, kw) {
    kw = normName(kw);
    if (!kw) return false;
    if (/^[a-z0-9 ]+$/.test(kw)) {
      return new RegExp('(^| )' + kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '( |$)').test(n);
    }
    return n.indexOf(kw) >= 0;
  }
  /* كل مدخل: c = علم الدولة، need = مجموعات كلمات (AND بين المجموعات، OR داخلها)،
     pref = كلمات الدولة لتفضيل قناتها الرئيسية عند تعدّد المطابقات */
  var SA = ['saudi', 'ksa', 'السعوديه'], QA = ['qatar', 'قطر', 'qa'], JO = ['jordan', 'الاردن', 'jo'],
      KWp = ['kuwait', 'الكويت', 'kuw'],
      AE = ['uae', 'الامارات', 'ابوظبي', 'دبي', 'عجمان', 'الشارقه', 'abu dhabi', 'dubai', 'ajman', 'sharjah'];
  var GULF_PICKS = [
    // قناة «ذكريات» المقصودة = KSA | Zkrayat HD (نستبعد نسخة Plus)
    { c: '🇸🇦', need: [['zkrayat']], not: ['plus'], pref: SA },
    // ويبقى «ذكريات الزمن القادم» أيضاً (طلب أبو فيصل: لا تحذفه)
    { c: '🇸🇦', need: [['ذكريات', 'zikrayat', 'zekrayat']], pref: SA },
    { c: '🇸🇦', need: [['الاخبارية', 'اخباريه', 'ekhbariya', 'ekhbaria']], pref: SA },
    // العربية للأخبار (طلب أبو فيصل) — نستبعد نسخ Business/برامج/الحدث
    { c: '🇸🇦', need: [['al arabiya']], not: ['business', 'برامج', 'الحدث', 'hadath'], pref: SA },
    { c: '🇸🇦', need: [['السعوديه', 'saudi', 'ksa'], ['24']], pref: SA },
    { c: '🇸🇦', need: [['sbc', 'اس بي سي']], pref: SA },
    // «الأولى» السعودية متوفّرة بنسخة 4K فقط في هذا الاشتراك
    { c: '🇸🇦', need: [['saudi 1', 'السعوديه الاولي', 'saudiya', 'al saudiya']], pref: SA },
    { c: '🇸🇦', need: [['قران', 'quran', 'qoran', 'koran'], ['السعوديه', 'saudi', 'ksa', 'مكه', 'makkah', 'makka']], pref: SA },
    { c: '🇸🇦', need: [['السنه', 'sunnah', 'sunna'], ['السعوديه', 'saudi', 'ksa', 'المدينه', 'نبويه', 'madina', 'medina']], pref: SA },
    { c: '🇶🇦', need: [['قطر', 'qatar'], ['قطر', 'qatar', '1']], pref: QA },
    { c: '🇶🇦', need: [['الريان', 'rayyan']], pref: QA },
    { c: '🇶🇦', need: [['الكاس', 'alkass', 'kass']], pref: QA },
    { c: '🇯🇴', need: [['المملكه', 'mamlaka', 'almamlaka']], pref: JO },
    { c: '🇯🇴', need: [['الاردن', 'jordan', 'jrtv'], ['الاردن', 'jordan', '1']], pref: JO },
    { c: '🇯🇴', need: [['رويا', 'roya', 'rouya']], pref: JO },
    { c: '🇰🇼', need: [['الكويت', 'kuwait', 'kuw'], ['ktv', '1', 'الاولي', 'رئيسيه', 'kuwait', 'الكويت']], pref: KWp },
    { c: '🇦🇪', need: [['ابوظبي', 'ابو ظبي', 'abu dhabi', 'abudhabi']], pref: AE },
    { c: '🇦🇪', need: [['دبي', 'dubai']], pref: AE },
    { c: '🇦🇪', need: [['عجمان', 'ajman']], pref: AE },
    { c: '🇦🇪', need: [['الشارقه', 'sharjah', 'sharjeh']], pref: AE }
  ];
  function pickGulfChannels(all) {
    var used = {}, out = [];
    GULF_PICKS.forEach(function (p) {
      var cands = [];
      for (var i = 0; i < all.length; i++) {
        var ch = all[i];
        if (used[ch.stream_id]) continue;
        var n = normName(ch.name);
        if (!n) continue;
        var ok = p.need.every(function (group) {
          return group.some(function (kw) { return nameHas(n, kw); });
        });
        if (ok && p.not && p.not.some(function (kw) { return nameHas(n, kw); })) ok = false;  // كلمات استبعاد
        if (ok) {
          var prefMiss = p.pref.some(function (w) { return nameHas(n, w); }) ? 0 : 1;
          var isReplay = /\bhours\b/i.test(ch.name) ? 1 : 0;      // قنوات الإعادة (… -6 HOURS) تُؤخَّر
          var is4k = /\b(4k|8k|uhd)\b/i.test(ch.name) ? 1 : 0;    // نتجنّب نسخ 4K/8K (أثقل على هذا التلفاز)
          cands.push({ ch: ch, rank: prefMiss * 1e6 + isReplay * 1e5 + is4k * 1e4 + n.length });
        }
      }
      if (!cands.length) return;
      cands.sort(function (a, b) { return a.rank - b.rank; });
      var best = cands[0].ch;
      used[best.stream_id] = 1;
      var copy = {}; for (var k in best) copy[k] = best[k];   // نسخة بالاسم مسبوقاً بعلم الدولة للتجميع البصري
      copy.name = p.c + ' ' + best.name;
      out.push(copy);
    });
    return out;
  }

  function addCatItem(box, c) {
    var n = browse.catCounts && browse.catCounts[c.category_id];
    var el = makeItem(esc(c.category_name) + (n ? ' <span class="sub">(' + n + ')</span>' : ''));
    el._cat = c;
    box.appendChild(el);
    browse.catEls.push(el);
  }

  /* بناء قائمة التصنيفات — المفضلة والمشاهدات الأخيرة تظهران فقط بلا فلترة نشطة،
     وتصنيفات القنوات المثبَّتة (إن وُجدت لهذا الاشتراك) تُعرض مباشرة بعد المفضلة */
  function renderCatsList(filterText) {
    var box = $('cats-list');
    box.innerHTML = '';
    browse.catEls = [];
    var ft = (filterText || '').trim().toLowerCase();
    var pinned = (!ft && browse.kind === 'live') ? (LIVE_CAT_PRIORITY[current.id] || []) : [];

    /* «اخترنا لكم» — أول عنصر في قنوات الاشتراك الأول: مجموعة قنوات الخليج المختارة */
    if (!ft && browse.kind === 'live' && current.id === 'p1') {
      var curEl = makeItem('⭐ اخترنا لكم <span class="sub">(قنوات الخليج)</span>');
      curEl._mode = 'curated';
      box.appendChild(curEl); browse.catEls.push(curEl);
      var addPicksEl = makeItem('➕ أضف قنوات لـ«اخترنا لكم»');
      addPicksEl._mode = 'customAdd'; addPicksEl._listId = PICKS_ID;
      box.appendChild(addPicksEl); browse.catEls.push(addPicksEl);
    }

    /* أول تصنيف لقسمي الأفلام/المسلسلات: "الكل" — يعرض كل المحتوى بلا تصفية تصنيف */
    if (!ft && (browse.kind === 'vod' || browse.kind === 'series')) {
      var allN = browse.catCounts && Object.keys(browse.catCounts).reduce(function (s, k) { return s + browse.catCounts[k]; }, 0);
      var allEl = makeItem('🗂 الكل' + (allN ? ' <span class="sub">(' + allN + ')</span>' : '')); allEl._mode = 'all';
      box.appendChild(allEl); browse.catEls.push(allEl);
    }

    if (!ft) {
      var favN = Storage.favList(current.id, browse.kind).length;
      var favEl = makeItem('⭐ المفضلة' + (favN ? ' <span class="sub">(' + favN + ')</span>' : '')); favEl._mode = 'fav';
      box.appendChild(favEl); browse.catEls.push(favEl);
    }

    var rest = browse.rawCats.slice();
    if (pinned.length) {
      pinned.forEach(function (name) {
        var idx = rest.findIndex(function (c) { return c.category_name === name; });
        if (idx >= 0) { addCatItem(box, rest[idx]); rest.splice(idx, 1); }
      });
    }

    if (!ft) {
      var recN = Storage.recentList(current.id, browse.kind).length;
      var recEl = makeItem('🕘 المشاهدات الأخيرة' + (recN ? ' <span class="sub">(' + recN + ')</span>' : '')); recEl._mode = 'recent';
      box.appendChild(recEl); browse.catEls.push(recEl);
    }

    /* قوائم مخصّصة للقنوات المباشرة فقط — كل قائمة بشاشتها الخاصة (عرض) + خيار إضافة قنوات إليها */
    if (!ft && browse.kind === 'live') {
      Storage.listAllCustom(current.id).filter(function (l) { return l.id !== PICKS_ID; }).forEach(function (l) {
        var n = Storage.customListItems(current.id, l.id).length;
        var viewEl = makeItem('☰ ' + esc(l.name) + (n ? ' <span class="sub">(' + n + ')</span>' : ''));
        viewEl._mode = 'customView'; viewEl._listId = l.id;
        box.appendChild(viewEl); browse.catEls.push(viewEl);

        var addEl = makeItem('➕ أضف قنوات لـ«' + esc(l.name) + '»');
        addEl._mode = 'customAdd'; addEl._listId = l.id;
        box.appendChild(addEl); browse.catEls.push(addEl);
      });
      var newListEl = makeItem('🆕 إنشاء قائمة جديدة');
      newListEl._mode = 'newlist';
      box.appendChild(newListEl); browse.catEls.push(newListEl);
    }

    var list = ft ? rest.filter(function (c) { return (c.category_name || '').toLowerCase().indexOf(ft) >= 0; }) : rest;
    list.forEach(function (c) { addCatItem(box, c); });

    if (!browse.catEls.length) {
      var none = makeItem('لا توجد نتائج');
      box.appendChild(none);
      browse.catEls.push(none);
    }
  }

  function startCatSearch() {
    var host = $('search-cats-box');
    promptInput(host, browse.catFilterText || '', 'اكتب اسم التصنيف…', function (v) {
      host.textContent = '🔎 بحث في التصنيفات…';
      if (v === null) { enterSearchZone(); return; }
      browse.catFilterText = v;
      browse.catIdx = 0;
      renderCatsList(v);
      focusCats();
    });
  }

  /* يُستدعى عند دخول تصنيف/مفضلة/مشاهدات/الكل جديد: يمسح شريط البحث داخل القسم من المرة السابقة */
  function resetItemSearchBox() {
    browse.itemFilterText = '';
    $('search-items-box').textContent = '🔍 بحث في هذا القسم…';
    browse.removeMode = false;
    browse.selectedKeys = {};
    // زر "تحديد للحذف" مفيد فقط بأقسام تحتوي عناصر يمكن حذفها (مفضلة/مشاهدات أخيرة/قائمة مخصّصة)
    // — يظهر مكرَّراً بمكانين: أعلى الشاشة، وأيضاً مباشرة فوق البطاقات نفسها (أسهل اكتشافاً)
    var supportsDelete = browse.mode === 'fav' || browse.mode === 'recent' || browse.mode === 'customView';
    $('remove-mode-box').classList.toggle('hidden', !supportsDelete);
    $('delete-tile-box').classList.toggle('hidden', !supportsDelete);
    browse.searchIdx = Math.min(browse.searchIdx, searchMaxIdx());
    browse.itemBarIdx = 0;
    updateRemoveModeBoxLabel();
  }

  function focusCats() {
    stopPreviewVideo();
    clearAllBrowseFocus();
    browse.zone = 'cats';
    setFocusList(browse.catEls, function (idx) {
      var el = browse.catEls[idx];
      if (el._mode) {
        browse.catIdx = idx;
        browse.mode = el._mode;
        resetItemSearchBox();
        if (el._mode === 'all') {
          var key = current.id + ':' + browse.kind;
          if (searchCache[key]) { browse.rawItems = searchCache[key]; renderItems(searchCache[key], true); return; }
          loader(true);
          toast('جارٍ تحميل كل المكتبة… قد يستغرق دقيقة أو أكثر مع المكتبات الضخمة', 5000);
          var fn = browse.kind === 'vod' ? Xtream.allVod : Xtream.allSeries;
          fn(current, function (list) {
            loader(false);
            searchCache[key] = list || [];
            browse.rawItems = list || [];
            renderItems(list, true);
          }, function (e) { loader(false); toast(e, 6000); });
          return;
        }
        if (el._mode === 'curated') {
          withPicks(function (items) {
            browse.mode = 'customView'; browse.customListId = PICKS_ID;
            resetItemSearchBox();
            if (!items.length) { toast('«اخترنا لكم» فارغة — استخدم «➕ أضف قنوات»'); return; }
            browse.rawItems = items;
            renderItems(items, true);
          });
          return;
        }
        if (el._mode === 'newlist') {
          promptInput(null, '', 'اسم القائمة الجديدة…', function (name) {
            if (!name) { focusCats(); return; }
            Storage.createCustomList(current.id, name);
            renderCatsList('');
            focusCats();
          });
          return;
        }
        if (el._mode === 'customView') {
          browse.customListId = el._listId;
          var citems = Storage.customListItems(current.id, el._listId);
          if (!citems.length) { toast('القائمة فارغة — استخدم «➕ أضف قنوات» لتعبئتها'); return; }
          browse.rawItems = citems;
          renderItems(citems, true);
          return;
        }
        if (el._mode === 'customAdd') {
          browse.customListId = el._listId;
          browse.mode = 'customPick';
          var pkey = current.id + ':live';
          function showPicker(list) {
            if (el._listId === PICKS_ID && !Storage.hasCustomList(current.id, PICKS_ID))
              Storage.setCustomList(current.id, PICKS_ID, 'اخترنا لكم', pickGulfChannels(list || []));
            browse.rawItems = list || [];
            renderItems(list, true);
            toast('موافق: إضافة/إزالة من القائمة — رجوع للخروج');
          }
          if (searchCache[pkey]) { showPicker(searchCache[pkey]); }
          else {
            loader(true);
            Xtream.allLive(current, function (list) {
              loader(false);
              searchCache[pkey] = list || [];
              showPicker(list);
            }, function (e) { loader(false); toast(e); });
          }
          return;
        }
        var list = el._mode === 'fav'
          ? Storage.favList(current.id, browse.kind)
          : Storage.recentList(current.id, browse.kind);
        if (!list.length) { toast(el._mode === 'fav' ? 'المفضلة فارغة — الزر الأحمر يضيف إليها' : 'لا توجد مشاهدات بعد'); return; }
        browse.rawItems = list;
        renderItems(list, true);
        return;
      }
      if (!el._cat) return;
      browse.catIdx = idx;
      browse.mode = 'normal';
      resetItemSearchBox();
      loadCatItems(idx, true);
    });
    focus.idx = Math.max(0, Math.min(browse.catIdx, browse.catEls.length - 1));
    paintFocus();
  }

  function nameKeyOf(kind) { return 'name'; }

  /* لوحة معاينة القناة (للقنوات المباشرة فقط): تتحدث مع كل تحريك للتركيز */
  /* معاينة فيديو حقيقية مباشرة أثناء تصفح القنوات (طلب صريح 2026-08-27، بعد تحذير من
     مخاطرة تجمّد سابقة مع ExoPlayer المُضمَّن على أجهزة ضعيفة — هذا مختلف تماماً: تشغيل
     داخل WebView نفسه عبر hls.js (موجود أصلاً بالمشروع)، بلا أي محرك أندرويد أصلي مُضمَّن،
     مع تأخير قبل البدء (حتى لا يُحمَّل بث لكل قناة يمر عليها التركيز أثناء التنقل السريع)
     وإيقاف/تحرير فوري وصريح عند أي تغيير تركيز أو مغادرة الشاشة. */
  var previewHls = null;
  var previewTimer = null;

  /* المعاينة الحيّة تفتح اتصال بث حقيقياً بالسيرفر. في اشتراك حدّه اتصال واحد تحجز هي ذلك
     الاتصال (وتبقى جلستها نحو دقيقة بعد إيقافها)، فيُرفض المشغّل بعدها برمز 456/458 أو
     يتنازعان فيتقطع البث — شُخّص على MTC في 2026-11-15 (active_cons صار 1 بمجرد الوقوف على
     قناة في القائمة). لذلك لا تعمل المعاينة إلا إذا أكّد السيرفر (user_info.max_connections)
     أن الاشتراك يسمح بأكثر من اتصال؛ والمجهول يُعامل كاتصال واحد. تبقى لوحة الشعار والاسم. */
  var maxConns = {};
  function loadMaxConns(p) {
    var key = p.id + '|' + p.host + '|' + p.username;
    if (maxConns[key] !== undefined) return;
    maxConns[key] = 0;
    Xtream.account(p, function (info) {
      var n = info && info.user_info ? parseInt(info.user_info.max_connections, 10) : 0;
      maxConns[key] = n > 0 ? n : 0;
    }, function () { delete maxConns[key]; });
  }
  function previewVideoAllowed() {
    return !isSingleConnection();
  }
  /* اشتراك باتصال واحد: بالعلامة الصريحة، أو لأن السيرفر لم يؤكد أكثر من اتصال (المجهول = واحد).
     تُرسل إلى Player+ لينتظر السيرفر صامتاً عند 458/456 بعد التقديم/الإرجاع بدل إظهار الخطأ —
     كانت للاشتراك الثالث وحده، والاشتراكات الثلاثة كلها الآن اتصال واحد (2026-11-20). */
  function isSingleConnection() {
    if (!current || current.singleConnection) return true;
    return !(maxConns[current.id + '|' + current.host + '|' + current.username] > 1);
  }

  function stopPreviewVideo() {
    clearTimeout(previewTimer);
    previewTimer = null;
    var v = $('preview-video');
    try { if (previewHls) { previewHls.destroy(); } } catch (e) {}
    previewHls = null;
    try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) {}
    v.classList.add('hidden');
    $('preview-logo').classList.remove('hidden');
  }

  function startPreviewVideo(idx, it) {
    var v = $('preview-video');
    try {
      var url = Xtream.streamUrl(current, 'live', it.stream_id, null);
      if (window.Hls && Hls.isSupported()) {
        previewHls = new Hls({ maxBufferLength: 8, maxMaxBufferLength: 12, liveSyncDurationCount: 2 });
        previewHls.on(Hls.Events.ERROR, function (ev, data) { if (data && data.fatal) stopPreviewVideo(); });
        previewHls.loadSource(url);
        previewHls.attachMedia(v);
      } else {
        v.src = url;
      }
      v.muted = true;
      v.play().catch(function () {});
      v.classList.remove('hidden');
      $('preview-logo').classList.add('hidden');
    } catch (e) { stopPreviewVideo(); }
  }

  function updatePreview(idx) {
    stopPreviewVideo();
    if (browse.kind !== 'live') return;
    var it = browse.items[idx];
    if (!it) return;
    var img = $('preview-logo');
    if (it.stream_icon) { img.src = it.stream_icon; img.style.visibility = 'visible'; }
    else img.style.visibility = 'hidden';
    $('preview-name').textContent = it.name || '';
    $('preview-cat').textContent = browse.catMap[it.category_id] || '';
    $('preview-archive').textContent = it.tv_archive ? '● تدعم إعادة البث' : '';
    if (!previewVideoAllowed()) return;
    previewTimer = setTimeout(function () {
      if (browse.kind === 'live' && browse.zone === 'items' && browse.items[idx] === it) startPreviewVideo(idx, it);
    }, 600);
  }

  /* أقصى عدد بطاقات تُرسم دفعة واحدة — قوائم بعض الاشتراكات تتجاوز 170 ألف مادة، ورسمها
     كاملة كعناصر DOM يجمّد الجهاز فوراً (خصوصاً برام 1GB). القائمة الكاملة تبقى محمَّلة
     بالذاكرة (browse.items) جاهزة فوراً — البحث داخل القسم يفلترها كلها مباشرة، وزر
     "تحميل المزيد" يرسم الدفعة التالية من نفس القائمة بلا أي طلب جديد من السيرفر.
     العدد قابل للتعديل من الإعدادات (Storage.getPageSize). */
  function PAGE_SIZE() { return Storage.getPageSize(); }

  function renderItems(items, thenFocus) {
    browse.items = filterNames(items || [], nameKeyOf(browse.kind));
    browse.renderedCount = 0;
    browse._moreEl = null;
    var box = $('items-list');
    box.innerHTML = '';
    var isGrid = browse.kind !== 'live';
    box.classList.toggle('grid', isGrid);
    browse.itemsLayoutCols = isGrid ? GRID_COLS : 1;
    $('preview-panel').classList.toggle('hidden', browse.kind !== 'live');
    browse.itemEls = [];

    if (!browse.items.length) { toast('لا توجد نتائج'); return; }
    appendItemsPage();
    if (thenFocus) focusItems();
  }

  /* يرسم الدفعة التالية (PAGE_SIZE) من browse.items المحمَّلة أصلاً بالذاكرة، ويضيف
     بطاقة "تحميل المزيد" في النهاية إن بقي شيء لم يُرسم بعد */
  function appendItemsPage() {
    var box = $('items-list');
    if (browse._moreEl) { browse._moreEl.remove(); browse.itemEls.pop(); browse._moreEl = null; }

    var start = browse.renderedCount;
    var end = Math.min(start + PAGE_SIZE(), browse.items.length);
    for (var i = start; i < end; i++) {
      var it = browse.items[i];
      var el;
      if (browse.removeMode) {
        var selected = !!browse.selectedKeys[Storage.keyOf(browse.kind, it)];
        var mark = selected ? '✅' : '⬜';
        if (browse.kind === 'live') el = makeChannelItem(it, true, mark);
        else el = makeTile(it.stream_icon || it.cover || '', mark + ' ' + esc(it.name), tileMeta(it));
      } else {
        var isFavd = browse.mode === 'customPick'
          ? Storage.isInCustomList(current.id, browse.customListId, it)
          : Storage.isFav(current.id, browse.kind, it);
        if (browse.kind === 'live') {
          el = makeChannelItem(it, isFavd, browse.mode === 'customPick' ? '✅' : '⭐');
        } else {
          var star = isFavd ? '⭐ ' : '';
          el = makeTile(it.stream_icon || it.cover || '', star + esc(it.name), tileMeta(it));
        }
      }
      box.appendChild(el);
      browse.itemEls.push(el);
    }
    browse.renderedCount = end;

    if (browse.renderedCount < browse.items.length) {
      var remaining = browse.items.length - browse.renderedCount;
      var moreEl = makeItem('⬇️ تحميل ' + Math.min(PAGE_SIZE(), remaining) + ' أخرى <span class="sub">(المتبقي ' + remaining + ')</span>');
      moreEl._more = true;
      box.appendChild(moreEl);
      browse.itemEls.push(moreEl);
      browse._moreEl = moreEl;
    }
  }

  function loadCatItems(idx, thenFocus) {
    browse.catIdx = idx;
    browse.mode = 'normal';
    var cat = browse.catEls[idx]._cat;
    loader(true);
    var fn = browse.kind === 'live' ? Xtream.liveStreams : browse.kind === 'vod' ? Xtream.vodStreams : Xtream.seriesList;
    fn(current, cat.category_id, function (items) {
      loader(false);
      browse.rawItems = items || [];
      renderItems(items, thenFocus);
    }, function (e) { loader(false); toast(e); });
  }

  /* ---------- البحث بالتصفية المتعددة ----------
     كل الحقول اختيارية: الاسم، السنة، اللغة، النوع، البطل، المخرج، الشركة المنتجة.
     الاسم/السنة/اللغة تُصفّى فوراً من القائمة. البطل/المخرج/الشركة/النوع للأفلام
     تتطلب جلب تفاصيل كل مرشح، لذا تُطبَّق على أول 80 نتيجة بعد التصفية الأولية. */
  var FILTER_FIELDS = [
    ['الاسم', 'name'], ['السنة', 'year'], ['اللغة (مثال: AR أو عربي)', 'lang'],
    ['النوع (أكشن، دراما…)', 'genre'], ['البطل / ممثل', 'cast'],
    ['المخرج', 'director'], ['الجنسية / الدولة', 'country'],
    ['الشركة المنتجة / الاستوديو', 'company']
  ];

  function startSearch() {
    clearAllBrowseFocus();
    browse.zone = 'items';
    browse.itemsLayoutCols = 1;
    $('items-list').classList.remove('grid');
    $('preview-panel').classList.add('hidden');
    var filters = browse.lastFilters || {};
    var box = $('items-list');

    function render() {
      box.innerHTML = '';
      var els = FILTER_FIELDS.map(function (f) {
        var el = makeItem(f[0] + ': <span class="sub">' + esc(filters[f[1]] || '(بلا شرط)') + '</span>');
        box.appendChild(el);
        return el;
      });
      var go = makeItem('🔍 بدء البحث');
      box.appendChild(go); els.push(go);
      var clear = makeItem('🧹 مسح الشروط');
      box.appendChild(clear); els.push(clear);

      setFocusList(els, function (idx) {
        if (idx < FILTER_FIELDS.length) {
          var f = FILTER_FIELDS[idx];
          promptInput(els[idx], filters[f[1]] || '', f[0], function (val) {
            if (val !== null) filters[f[1]] = val;
            render();
            focus.idx = idx; paintFocus();
          });
        } else if (idx === FILTER_FIELDS.length) {
          browse.lastFilters = filters;
          runSearch(filters);
        } else {
          filters = {};
          browse.lastFilters = {};
          render();
        }
      });
    }
    render();
  }

  function itemText(it) {
    var cat = (browse.catMap && browse.catMap[it.category_id]) || '';
    return ((it.name || '') + ' ' + cat).toLowerCase();
  }

  function itemYear(it) {
    var m = (it.name || '').match(/\((19|20)\d\d\)/);
    var y = m ? m[0] : '';
    return y + ' ' + (it.releaseDate || it.release_date || it.year || '');
  }

  function deepText(obj) {
    if (!obj) return '';
    return ((obj.genre || '') + ' ' + (obj.cast || '') + ' ' + (obj.actors || '') + ' ' +
      (obj.director || '') + ' ' + (obj.plot || '') + ' ' + (obj.description || '') + ' ' +
      (obj.country || '') + ' ' + (obj.studio || '') + ' ' + (obj.o_name || '')).toLowerCase();
  }

  /* مطابقة بكل الكلمات: «bein 1» تطابق كل اسم يحوي bein و1 معاً بأي ترتيب */
  function has(hay, needle) {
    var tokens = needle.toLowerCase().replace(/["'«»]/g, ' ').split(/\s+/).filter(Boolean);
    if (!tokens.length) return true;
    return tokens.every(function (t) { return hay.indexOf(t) >= 0; });
  }

  function runSearch(filters) {
    var f = {};
    FILTER_FIELDS.forEach(function (fd) {
      var v = (filters[fd[1]] || '').trim();
      if (v) f[fd[1]] = v;
    });
    if (!Object.keys(f).length) { toast('حدد شرطاً واحداً على الأقل'); return; }

    var key = current.id + ':' + browse.kind;

    function stage1(all) {
      return (all || []).filter(function (it) {
        if (f.name && !has(itemText(it), f.name)) return false;
        if (f.year && !has(itemText(it) + ' ' + itemYear(it), f.year)) return false;
        if (f.lang && !has(itemText(it), f.lang)) return false;
        // للمسلسلات: البيانات العميقة موجودة في القائمة نفسها
        var deep = deepText(it);
        if (f.genre && deep && !has(deep + ' ' + itemText(it), f.genre)) return false;
        if (f.cast && deep && !has(deep, f.cast)) return false;
        if (f.director && deep && !has(deep, f.director)) return false;
        if (f.country && deep && !has(deep, f.country)) return false;
        if (f.company && deep && !has(deep + ' ' + itemText(it), f.company)) return false;
        return true;
      });
    }

    var needsDeep = (f.genre || f.cast || f.director || f.country || f.company) && browse.kind === 'vod';

    function finish(hits) {
      hits = hits.slice(0, 300);
      renderItems(hits, true);
      toast('عدد النتائج: ' + hits.length + (hits.length === 300 ? '+' : ''));
    }

    function matchesDeep(deep, okkInit) {
      var okk = okkInit === undefined ? true : okkInit;
      if (f.genre && !has(deep, f.genre)) okk = false;
      if (f.cast && !has(deep, f.cast)) okk = false;
      if (f.director && !has(deep, f.director)) okk = false;
      if (f.country && !has(deep, f.country)) okk = false;
      if (f.company && !has(deep, f.company)) okk = false;
      return okk;
    }

    // المرحلة الثانية: تصفية المرشحين بجلب تفاصيلهم من السيرفر (حتى 80 عنصراً كحد أقصى).
    function deepFetchRemaining(cand, matched) {
      if (!cand.length) { finish(matched); return; }
      loader(true);
      toast('جارٍ فحص تفاصيل ' + cand.length + ' فيلماً…', 4000);
      var out = matched.slice(), done = 0, inFlight = 0, next = 0;

      function step() {
        while (inFlight < 6 && next < cand.length) {
          (function (it) {
            inFlight++;
            Xtream.vodInfo(current, it.stream_id, function (info) {
              if (matchesDeep(deepText(info && info.info))) out.push(it);
              tick();
            }, function () { tick(); });
          })(cand[next++]);
        }
      }
      function tick() {
        inFlight--; done++;
        if (done >= cand.length) { loader(false); finish(out); }
        else step();
      }
      step();
    }

    function afterList(all) {
      var hits = stage1(all);
      if (!needsDeep) { finish(hits); return; }
      deepFetchRemaining(hits.slice(0, 80), []);
    }

    if (searchCache[key]) { afterList(searchCache[key]); return; }
    loader(true);
    toast('جارٍ تحميل كل المكتبة للبحث فيها… قد يستغرق دقيقة أو أكثر مع المكتبات الضخمة', 5000);
    var fn = browse.kind === 'live' ? Xtream.allLive : browse.kind === 'vod' ? Xtream.allVod : Xtream.allSeries;
    fn(current, function (all) {
      loader(false);
      searchCache[key] = all || [];
      afterList(all);
    }, function (e) { loader(false); toast(e, 6000); });
  }

  function itemsOnEnter(idx) {
    var el = browse.itemEls[idx];
    if (el && el._more) {
      appendItemsPage();
      setFocusList(browse.itemEls, itemsOnEnter, browse.itemsLayoutCols);
      focus.idx = idx; paintFocus();
      return;
    }
    var it = browse.items[idx];
    if (browse.removeMode) { toggleSelectAt(idx); return; }
    if (browse.mode === 'customPick') { redButton(); return; }
    stopPreviewVideo();
    if (browse.kind === 'live') {
      // القناة المباشرة تُشغَّل فوراً عند الاختيار — فتسجيلها بالمشاهدات الأخيرة هنا صحيح
      Storage.addRecent(current.id, browse.kind, it);
      player.channelList = browse.items.slice(0, browse.renderedCount); // المحمَّل فعلياً فقط — يكفي لقائمة M3U
      player.channelIndex = idx;
      playStream('live', it.stream_id, null, it.name, it);
    }
    // الأفلام/المسلسلات: فتح شاشة المعلومات فقط لا يُحسب مشاهدة — التسجيل بالمشاهدات
    // الأخيرة يحدث عند الضغط الفعلي على "تشغيل" (openInfo) أو اختيار حلقة (openSeriesEpisodes)
    else openInfo(browse.kind, it, idx);
  }

  function focusItems() {
    if (!browse.itemEls.length) return;
    clearAllBrowseFocus();
    browse.zone = 'items';
    setFocusList(browse.itemEls, itemsOnEnter, browse.itemsLayoutCols);
    focus.onMove = (browse.kind === 'live') ? updatePreview : null;
    if (browse.kind === 'live') updatePreview(focus.idx);
  }

  /* التنقل داخل شاشة التصفح: ثلاث مناطق (بحث/تصنيفات/عناصر) بحدود واضحة بينها */
  function handleBrowseKeys(k, ev) {
    if (browse.zone === 'search') {
      switch (k) {
        case 37: ev.preventDefault(); browse.searchIdx = Math.min(searchMaxIdx(), browse.searchIdx + 1); paintSearchFocus(); return;
        case 39: ev.preventDefault(); browse.searchIdx = Math.max(0, browse.searchIdx - 1); paintSearchFocus(); return;
        case 40: ev.preventDefault(); focusCats(); return;
        case 13: ev.preventDefault();
          if (browse.searchIdx === 0) startSearch();
          else if (browse.searchIdx === 1) startCatSearch();
          else toggleRemoveMode();
          return;
        case 10009: case 27: ev.preventDefault(); back(); return;
      }
      return;
    }
    if (browse.zone === 'cats') {
      switch (k) {
        case 38: ev.preventDefault(); if (focus.idx <= 0) enterSearchZone(); else moveFocus(-1); return;
        case 40: ev.preventDefault(); moveFocus(1); return;
        case 37: ev.preventDefault(); if (browse.itemEls.length) focusItems(); return;
        case 39: ev.preventDefault(); return;
        case 13: ev.preventDefault(); if (focus.onEnter) focus.onEnter(focus.idx); return;
        case 10009: case 27: ev.preventDefault(); back(); return;
      }
      return;
    }
    if (browse.zone === 'items') {
      var cols = browse.itemsLayoutCols || 1;
      switch (k) {
        case 38: ev.preventDefault(); if (focus.idx < cols) focusItemSearch(); else moveFocus(-cols); return;
        case 40: ev.preventDefault(); moveFocus(cols); return;
        case 37: ev.preventDefault(); if (cols > 1) moveFocus(1); return;
        case 39: ev.preventDefault();
          if (cols > 1) { if (focus.idx % cols === 0) focusCats(); else moveFocus(-1); }
          else focusCats();
          return;
        case 13: ev.preventDefault(); startEnterHold(); return;
        case 10009: case 27: ev.preventDefault(); back(); return;
        case 403: case 70: redButton(); return;
      }
      return;
    }
    if (browse.zone === 'itemsearch') {
      switch (k) {
        case 40: ev.preventDefault(); focusItems(); return;
        case 38: ev.preventDefault(); return;
        case 37: ev.preventDefault(); browse.itemBarIdx = Math.min(itemBarMaxIdx(), browse.itemBarIdx + 1); paintItemBarFocus(); return;
        case 39: ev.preventDefault(); browse.itemBarIdx = Math.max(0, browse.itemBarIdx - 1); paintItemBarFocus(); return;
        case 13: ev.preventDefault();
          if (itemBarBoxes()[browse.itemBarIdx] === 'search-items-box') startItemSearch(); else toggleRemoveMode();
          return;
        case 10009: case 27: ev.preventDefault(); back(); return;
      }
      return;
    }
  }

  /* الزر الأحمر (أو حرف F): إضافة/إزالة مفضلة، وفي قوائم المفضلة/الأخيرة = حذف */
  function redButton() {
    if ($('screen-browse').classList.contains('hidden')) return;
    if (browse.zone !== 'items' || !browse.items.length) return;
    var it = browse.items[focus.idx];
    if (!it) return;
    var keepIdx = focus.idx;
    if (browse.mode === 'recent') {
      Storage.removeRecent(current.id, browse.kind, it);
      toast('حُذف من المشاهدات الأخيرة');
      var list = Storage.recentList(current.id, browse.kind);
      if (list.length) { renderItems(list, true); focus.idx = Math.min(keepIdx, focus.list.length - 1); paintFocus(); }
      else { $('items-list').innerHTML = ''; browse.itemEls = []; browse.items = []; focusCats(); }
      return;
    }
    if (browse.mode === 'customView') {
      Storage.toggleCustomListItem(current.id, browse.customListId, it);
      toast('أُزيل من القائمة');
      var litems = Storage.customListItems(current.id, browse.customListId);
      if (litems.length) { renderItems(litems, true); focus.idx = Math.min(keepIdx, focus.list.length - 1); paintFocus(); }
      else { $('items-list').innerHTML = ''; browse.itemEls = []; browse.items = []; focusCats(); }
      return;
    }
    if (browse.mode === 'customPick') {
      var addedToList = Storage.toggleCustomListItem(current.id, browse.customListId, it);
      toast(addedToList ? 'أُضيف للقائمة ✓' : 'أُزيل من القائمة');
      var span2 = browse.itemEls[keepIdx].querySelector('.channel-name');
      var dot2 = it.tv_archive ? '<span class="archive-dot" title="تدعم إعادة البث">●</span>' : '';
      span2.innerHTML = dot2 + (addedToList ? '✅ ' : '') + esc(it.name);
      return;
    }
    var added = Storage.toggleFav(current.id, browse.kind, it);
    toast(added ? 'أُضيف إلى المفضلة ⭐' : 'أُزيل من المفضلة');
    if (browse.mode === 'fav') {
      var favs = Storage.favList(current.id, browse.kind);
      if (favs.length) { renderItems(favs, true); focus.idx = Math.min(keepIdx, focus.list.length - 1); paintFocus(); }
      else { $('items-list').innerHTML = ''; browse.itemEls = []; browse.items = []; focusCats(); }
    } else {
      var star = added ? '⭐ ' : '';
      if (browse.kind === 'live') {
        var span = browse.itemEls[keepIdx].querySelector('.channel-name');
        var dot = it.tv_archive ? '<span class="archive-dot" title="تدعم إعادة البث">●</span>' : '';
        span.innerHTML = dot + star + esc(it.name);
      } else {
        var label = browse.itemEls[keepIdx].querySelector('.tile-label');
        label.innerHTML = star + esc(it.name);
      }
    }
  }

  /* ضغطة طويلة على "موافق" (نحو 550ms) داخل قائمة القنوات/الأفلام كبديل موثوق لزر الريموت
     الأحمر — ريموتات كثيرة (بما فيها ريموت TCL الفعلي) ليس فيها زر أحمر حقيقي أصلاً، بل زر
     "123" يفتح قائمة اختيار للأزرار الملوّنة، والنظام أحياناً يعترض الضغطة قبل وصولها للتطبيق
     أصلاً ("هذا الزر لا يعمل في هذه الصفحة"). الضغطة الطويلة تصل دائماً لأنها نفس زر موافق
     العادي المُستخدَم أصلاً للتنقل، فتعمل على أي ريموت بلا استثناء. */
  function startEnterHold() {
    if (enterHold.down) return; // تجاهل تكرار keydown التلقائي أثناء الاستمرار بالضغط
    enterHold.down = true;
    enterHold.longFired = false;
    enterHold.timer = setTimeout(function () {
      enterHold.longFired = true;
      redButton();
    }, 550);
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stopPreviewVideo(); // التطبيق بالخلفية (مثلاً فتح مشغّل خارجي) — لا داعي لمعاينة تعمل بلا فائدة
  });

  document.addEventListener('keyup', function (ev) {
    if (ev.keyCode !== 13 || !enterHold.down) return;
    clearTimeout(enterHold.timer);
    var wasLong = enterHold.longFired;
    enterHold.down = false;
    enterHold.longFired = false;
    if (!wasLong && browse.zone === 'items' && focus.onEnter) focus.onEnter(focus.idx);
  });

  /* ---------- المسلسلات ----------
     مسلسل بأكثر من موسم: تُعرض قائمة المواسم أولاً (بدل تسطيح كل حلقات كل المواسم بقائمة واحدة
     طويلة بلا تمييز) — هذا أيضاً يحل مشكلة كانت تظهر ببعض المسلسلات الطويلة (عشرات المواسم/
     مئات الحلقات): رسم كل الحلقات دفعة واحدة بقائمة مسطّحة كان يُنتج مئات عناصر DOM على شاشة
     واحدة فيُخرّب رسم النص على الأجهزة الضعيفة (نفس فئة مشكلة تجمّد مكتبة الـ177 ألف فيلم
     السابقة) — تقسيمها بالموسم يبقي كل شاشة بعدد حلقات معقول (عادة أقل من 30). */
  function openSeriesEpisodes(series, info) {
    player.seriesMeta = titleMeta(info, series.name || series.title, series);
    var seasons = (info && info.episodes) || {};
    var seasonKeys = Object.keys(seasons).filter(function (s) { return (seasons[s] || []).length; })
      .sort(function (a, b) { return a - b; });
    if (!seasonKeys.length) { toast('لا توجد حلقات'); return; }
    // كل حلقات المسلسل بكل مواسمه، بترتيب متسلسل — تُستخدم فقط عند التشغيل (قائمة التشغيل
    // الخارجية) وليس للعرض، فلا تتعارض مع تقسيم شاشة العرض بالموسم أعلاه
    var allEps = [];
    seasonKeys.forEach(function (s) {
      seasons[s].slice().sort(function (a, b) { return (Number(a.episode_num) || 0) - (Number(b.episode_num) || 0); })
        .forEach(function (ep) { allEps.push(ep); });
    });
    screenStack.push(function () { openInfo('series', series); });
    // مواضع الحلقات من الخادم (للمستخدم المخفي فقط؛ الضيف يأخذ {} فوراً)
    loader(true);
    UserSync.seriesProgress(current.id, series.series_id, function (prog) {
      loader(false);
      epState = { prog: prog, last: lastWatchedEpisode(series, prog) };
      if (seasonKeys.length > 1) renderSeasonsList(series, seasons, seasonKeys, allEps);
      else renderEpisodesList(series, seasons, seasonKeys[0], seasonKeys, allEps);
    });
  }

  /* حالة حلقات المسلسل المفتوح: prog = مواضع Player+ من الخادم، last = آخر حلقة شوهدت {id, season} */
  var epState = { prog: {}, last: null };

  /* آخر حلقة: الأحدث بين ما اختير في myTv+ (Storage) وما رفعه Player+ (قد ينتقل للحلقة التالية وحده) */
  function lastWatchedEpisode(series, prog) {
    var best = Storage.lastEpisode(current.id, series.series_id);
    var bestAt = best ? best.at : 0;
    Object.keys(prog).forEach(function (id) {
      var at = (prog[id].at || 0) * 1000;
      if (at > bestAt) { bestAt = at; best = { id: id, season: prog[id].season, episode: prog[id].episode }; }
    });
    return best;
  }

  function fmtPos(ms) {
    var t = Math.floor(ms / 1000), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
    function two(n) { return (n < 10 ? '0' : '') + n; }
    return (h ? h + ':' + two(m) : m) + ':' + two(sec);
  }

  /* علامة الحلقة: ✓ شوهدت، ⏸ موضع التوقف (ساعات:دقائق:ثوانٍ)، ▶ آخر حلقة */
  function episodeMark(ep) {
    var p = epState.prog[String(ep.id)];
    var isLast = epState.last && String(epState.last.id) === String(ep.id);
    var bits = [];
    if (isLast) bits.push('▶ آخر مشاهدة');
    if (p && p.done) bits.push('✓ شوهدت');
    else if (p && p.pos_ms > 0) bits.push('⏸ ' + fmtPos(p.pos_ms));
    return bits.length ? ' <span class="sub">' + bits.join(' · ') + '</span>' : '';
  }

  function renderSeasonsList(series, seasons, seasonKeys, allEps) {
    show('screen-series');
    $('series-title').textContent = series.name;
    var box = $('episodes-list');
    box.innerHTML = '';
    epState.series = series;
    epState.rerender = function () { renderSeasonsList(series, seasons, seasonKeys, allEps); };
    var lastIdx = -1;
    var els = seasonKeys.map(function (s, i) {
      var doneN = seasons[s].filter(function (ep) { var p = epState.prog[String(ep.id)]; return p && p.done; }).length;
      var hasLast = epState.last && seasons[s].some(function (ep) { return String(ep.id) === String(epState.last.id); });
      if (hasLast) lastIdx = i;
      var el = makeItem('📀 الموسم ' + esc(s) +
        ' <span class="sub">' + seasons[s].length + ' حلقة' +
        (doneN ? ' · ✓ ' + doneN + ' شوهدت' : '') +
        (hasLast ? ' · ▶ آخر مشاهدة: الحلقة ' + esc(epState.last.episode) : '') + '</span>');
      box.appendChild(el);
      return el;
    });
    setFocusList(els, function (idx) {
      screenStack.push(function () { renderSeasonsList(series, seasons, seasonKeys, allEps); });
      renderEpisodesList(series, seasons, seasonKeys[idx], seasonKeys, allEps);
    });
    if (lastIdx > 0) { focus.idx = lastIdx; paintFocus(); }
  }

  /* بعد الرجوع من Player+ إلى شاشة الحلقات: مواضع جديدة (وربما انتقل وحده لحلقة تالية) */
  function refreshEpisodeMarks() {
    if ($('screen-series').classList.contains('hidden') || !epState.series || !epState.rerender) return;
    var series = epState.series, rerender = epState.rerender;
    UserSync.seriesProgress(current.id, series.series_id, function (prog) {
      if (epState.series !== series || $('screen-series').classList.contains('hidden')) return;
      epState.prog = prog;
      epState.last = lastWatchedEpisode(series, prog);
      rerender();
    });
  }

  function renderEpisodesList(series, seasons, seasonKey, seasonKeys, allEps) {
    show('screen-series');
    $('series-title').textContent = series.name +
      (seasonKeys.length > 1 ? ' — الموسم ' + seasonKey : '');
    var box = $('episodes-list');
    box.innerHTML = '';
    var eps = (seasons[seasonKey] || []).slice().sort(function (a, b) {
      return (Number(a.episode_num) || 0) - (Number(b.episode_num) || 0);
    });
    if (!eps.length) { toast('لا توجد حلقات'); back(); return; }
    epState.series = series;
    epState.rerender = function () { renderEpisodesList(series, seasons, seasonKey, seasonKeys, allEps); };
    var lastIdx = -1;
    var els = eps.map(function (ep, i) {
      if (epState.last && String(epState.last.id) === String(ep.id)) lastIdx = i;
      var el = makeItem('الحلقة ' + esc(ep.episode_num) +
        (ep.title ? ' <span class="sub">' + esc(ep.title) + '</span>' : '') + episodeMark(ep));
      box.appendChild(el);
      return el;
    });
    setFocusList(els, function (idx) {
      Storage.addRecent(current.id, 'series', series);
      var ep = eps[idx];
      Storage.setLastEpisode(current.id, series.series_id, ep);
      epState.last = { id: String(ep.id), season: ep.season, episode: ep.episode_num };
      var allIdx = allEps.indexOf(ep);
      playSeriesEpisode(series, allEps, allIdx === -1 ? 0 : allIdx);
    });
    if (lastIdx > 0) { focus.idx = lastIdx; paintFocus(); }
  }

  /* تشغيل حلقة: نسلّم المشغّل الخارجي (VLC/MX) قائمة تشغيل M3U بكل حلقات المسلسل من كل
     مواسمه بترتيبها (بدءاً من الحلقة المختارة) — بنفس أسلوب تبديل القنوات المباشرة، فزر
     "الملف التالي" المدمج أصلاً بـVLC/MX ينقل تلقائياً للحلقة التالية حتى لو كانت بموسم لاحق،
     بلا أي تدخل من تطبيقنا أثناء العرض */
  function playSeriesEpisode(series, allEps, idx) {
    if (floatChCfg().profileId === current.id) floatChStop();
    hdmiMute(true);
    if (effectivePlayer('series') === OUR_PLAYER && playSeriesInOurPlayer(series, allEps, idx)) return;
    if (allEps.length > 1 && playExternalEpisodePlaylist(series, allEps, idx)) return;
    var ep = allEps[idx];
    playStream('series', ep.id, ep.container_extension, series.name + ' — حلقة ' + ep.episode_num);
  }

  function playExternalEpisodePlaylist(series, eps, startIdx) {
    if (typeof AndroidOpen === 'undefined' || !AndroidOpen.playPlaylist) return false;
    var ordered = eps.slice(startIdx).concat(eps.slice(0, startIdx));
    var m3u = '#EXTM3U\n' + ordered.map(function (ep) {
      var label = (series.name + ' — م' + ep.season + ' ح' + ep.episode_num).replace(/[\r\n]/g, ' ');
      return '#EXTINF:-1,' + label + '\n' + Xtream.streamUrl(current, 'series', ep.id, ep.container_extension);
    }).join('\n') + '\n';
    AndroidOpen.playPlaylist(m3u, effectivePlayer('series'));
    return true;
  }

  /* ---------- شاشة معلومات الفيلم/المسلسل: تفاصيل + تفضيل قبل التشغيل ---------- */
  /* يحوّل مدة الفيلم من ثوانٍ (duration_secs) أو نص "HH:MM:SS" (duration) — Xtream يرسل
     أحياناً هذا فقط وأحياناً ذاك حسب مزوّد الاشتراك — إلى صيغة عربية مختصرة "ساعة ودقائق" */
  function formatDuration(secs, text) {
    var total = parseInt(secs, 10);
    if (!total && text && /^\d{1,2}:\d{2}:\d{2}$/.test(text)) {
      var p = text.split(':').map(Number);
      total = p[0] * 3600 + p[1] * 60 + p[2];
    }
    if (!total) return '';
    var h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60);
    return (h ? h + 'س ' : '') + (m || !h ? m + 'د' : '');
  }

  /* ---------- مشروع قاعدة بيانات الممثلين (تسجيل عضوي) — انظر readme.md ----------
     كل مرة يفتح المستخدم تفاصيل فيلم/مسلسل فعلياً (يعني أصلاً يستدعي get_vod_info/
     get_series_info من Xtream)، نرسل نفس الرد لخادمنا أيضاً — بلا أي طلب إضافي على
     سيرفر IPTV إطلاقاً. فشل هذا الإرسال (لا إنترنت للخادم، إلخ) يُتجاهَل بصمت تماماً
     ولا يجب أن يؤثر على تجربة المستخدم بأي شكل. */
  var ACTORS_API_BASE = 'https://amjd.law/apps/ipv/';
  var ACTORS_API_TOKEN = 'mytvplus_actors_7hQ2mZk9Lp4x';

  /* يستنتج لغة الفيلم من بادئة اسمه (مثل "EN - Deep Water" أو "AR - ...") — لا يوجد
     حقل مباشر لهذا بـXtream، وبطلب صريح لا نتجاهل هذه المعلومة رغم كونها استنتاجاً */
  function inferLang(name) {
    var m = (name || '').match(/^([A-Za-z]{2,3})\s*-\s*/);
    return m ? m[1].toUpperCase() : null;
  }

  function reportTitleToActorsDb(kind, item, d) {
    try {
      var xtreamId = kind === 'series' ? item.series_id : item.stream_id;
      if (!xtreamId) return;
      var year = parseInt(d.year || d.releaseDate || d.release_date, 10);
      var rating = parseFloat(d.rating_5based || d.rating);
      var duration = parseInt(d.duration_secs, 10);
      var catName = (browse.catMap && browse.catMap[item.category_id]) || null;
      var payload = {
        token: ACTORS_API_TOKEN,
        subscription_id: current.id,
        kind: kind === 'series' ? 'series' : 'movie',
        xtream_id: xtreamId,
        name: item.name || '',
        year: isNaN(year) ? null : year,
        studio: d.studio || null,
        director: d.director || null,
        rating: isNaN(rating) ? null : rating,
        country: d.country || null,
        lang: inferLang(item.name),
        genre: d.genre || null,
        plot: d.plot || d.description || null,
        duration_secs: isNaN(duration) ? null : duration,
        poster: item.stream_icon || item.cover || d.cover || null,
        container_extension: item.container_extension || null,
        category_id: item.category_id || null,
        category_name: catName,
        cast: d.cast || d.actors || null
      };
      var xhr = new XMLHttpRequest();
      xhr.open('POST', ACTORS_API_BASE + 'ingest.php', true);
      xhr.setRequestHeader('Content-Type', 'text/plain');  // يتجنب طلب OPTIONS المسبق من file://
      xhr.send(JSON.stringify(payload));
    } catch (e) { /* تجاهل — تسجيل ثانوي غير حرج */ }
  }

  function infoMetaLine(fields) {
    var bits = [];
    if (fields.year) bits.push(fields.year);
    if (fields.duration) bits.push(fields.duration);
    var r = parseFloat(fields.rating || 0);
    if (r > 0) bits.push('⭐'.repeat(Math.max(1, Math.round(r / (r > 5 ? 2 : 1)))));
    if (fields.genre) bits.push(fields.genre);
    if (fields.director) bits.push('إخراج: ' + fields.director);
    if (fields.cast) bits.push('تمثيل: ' + fields.cast);
    return bits.join(' · ');
  }

  /* إعلان الفيلم/المسلسل: حقل youtube_trailer من Xtream عادة رقم فيديو يوتيوب فقط، أحياناً رابط كامل */
  function openYoutubeTrailer(trailer) {
    var url = /^https?:\/\//.test(trailer) ? trailer : 'https://www.youtube.com/watch?v=' + trailer;
    try { AndroidOpen.url(url); } catch (e) { window.open(url, '_blank'); }
  }

  /* ترجمة القصة إلى العربية عبر خدمة ترجمة جوجل المجانية (بلا مفتاح API) */
  function translatePlot(text) {
    loader(true);
    var url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ar&dt=t&q=' + encodeURIComponent(text);
    fetch(url).then(function (r) { return r.json(); }).then(function (data) {
      loader(false);
      var out = ((data && data[0]) || []).map(function (seg) { return seg[0]; }).join('');
      $('info-plot').textContent = out || text;
      toast('تُرجمت القصة ✓');
    }).catch(function () { loader(false); toast('تعذّرت الترجمة — تحقق من الإنترنت'); });
  }

  function openInfo(kind, item, returnIdx) {
    screenStack.push(function () {
      show('screen-browse');
      renderItems(browse.items, true);
      // نعيد التركيز لنفس البطاقة التي كانت مفتوحة قبل الدخول لشاشة المعلومات، بدل العودة لأول بطاقة دائماً
      if (returnIdx != null && focus.list.length) {
        focus.idx = Math.min(returnIdx, focus.list.length - 1);
        paintFocus();
      }
    });
    show('screen-info');
    $('info-title').textContent = item.name || item.title || '';
    $('info-meta').textContent = '';
    $('info-plot').textContent = '';
    var poster = $('info-poster');
    var posterUrl = item.stream_icon || item.cover || '';
    if (posterUrl) { poster.src = posterUrl; poster.style.visibility = 'visible'; }
    else poster.style.visibility = 'hidden';

    function renderActions(info) {
      var opts = [];
      opts.push([function () { return (Storage.isFav(current.id, kind, item) ? '⭐ إزالة من المفضلة' : '☆ إضافة إلى المفضلة'); },
        function () {
          Storage.toggleFav(current.id, kind, item);
          renderActions(info);
        }]);
      if (Storage.isInRecent(current.id, kind, item)) {
        opts.push(['🗑 حذف من المشاهدات الأخيرة', function () {
          Storage.removeRecent(current.id, kind, item);
          toast('حُذف من المشاهدات الأخيرة');
          renderActions(info);
        }]);
      }
      if (effectivePlayer(kind === 'vod' ? 'movie' : 'series') === OUR_PLAYER) {
        opts.push([function () {
          return '🌐 ترجمة عربية تلقائية: ' + (Storage.getAutoSubtitles() ? 'تشغيل ✅' : 'إيقاف');
        }, function () {
          Storage.setAutoSubtitles(!Storage.getAutoSubtitles());
          renderActions(info);
        }]);
      }
      if (kind === 'vod') {
        opts.push(['▶ تشغيل الفيلم', function () {
          Storage.addRecent(current.id, 'vod', item);
          player.movieMeta = titleMeta(info, item.name || item.title, item);
          if (typeof AndroidOpen !== 'undefined' && AndroidOpen.saveTitleMeta) {
            var m = metaFields(player.movieMeta);
            m.title = item.name || item.title || player.movieMeta.name || '';
            m.originalName = player.movieMeta.originalName || m.title;
            m.streamId = String(item.stream_id);
            m.kind = 'movie';
            AndroidOpen.saveTitleMeta(String(item.stream_id), JSON.stringify(m));
          }
          playStream('movie', item.stream_id, item.container_extension, item.name);
        }]);
      } else {
        opts.push(['📺 عرض المواسم والحلقات', function () { openSeriesEpisodes(item, info); }]);
      }
      var trailer = info && info.info && info.info.youtube_trailer;
      if (trailer) {
        opts.push(['🎞 مشاهدة الإعلان (يوتيوب)', function () { openYoutubeTrailer(trailer); }]);
      }
      var plotText = info && info.info && (info.info.plot || info.info.description);
      if (plotText && !/[؀-ۿ]/.test(plotText)) {
        opts.push(['🌐 ترجمة القصة للعربية', function () { translatePlot(plotText); }]);
      }
      var box = $('info-actions');
      var keepIdx = Math.min(focus.idx, opts.length - 1);
      box.innerHTML = '';
      var els = opts.map(function (o) {
        var el = makeItem(typeof o[0] === 'function' ? o[0]() : o[0]);
        box.appendChild(el);
        return el;
      });
      setFocusList(els, function (idx) { opts[idx][1](); });
      focus.idx = Math.max(0, keepIdx); paintFocus();
    }

    renderActions(null);
    loader(true);
    var fn = kind === 'vod' ? Xtream.vodInfo : Xtream.seriesInfo;
    var vid = kind === 'vod' ? item.stream_id : item.series_id;
    fn(current, vid, function (info) {
      loader(false);
      var d = (info && info.info) || {};
      $('info-meta').textContent = infoMetaLine({
        year: d.year || d.releaseDate || d.release_date || '',
        duration: formatDuration(d.duration_secs, d.duration),
        rating: d.rating_5based || d.rating || 0,
        genre: d.genre || '',
        director: d.director || '',
        cast: d.cast || d.actors || ''
      });
      $('info-plot').textContent = d.plot || d.description || '';
      if (!posterUrl && d.cover) { poster.src = d.cover; poster.style.visibility = 'visible'; }
      if (kind === 'vod' && typeof AndroidOpen !== 'undefined' && AndroidOpen.saveTitleMeta) {
        var m = titleMeta(info, item.name || item.title, item);
        m.streamId = String(item.stream_id);
        m.kind = 'movie';
        AndroidOpen.saveTitleMeta(String(item.stream_id), JSON.stringify(m));
      }
      renderActions(info);
      reportTitleToActorsDb(kind, item, d); // تسجيل عضوي لمشروع قاعدة بيانات الممثلين — انظر readme.md
    }, function () { loader(false); });
  }


  /* ---------- مشغّل myTv+ الخاص (com.oqod.movie_player) ----------
     بدل رابط مفرد أو قائمة M3U، نرسل له كل ما يحتاجه دفعة واحدة: قائمة القنوات/الحلقات كاملة،
     بيانات الإعادة (tv_archive + بيانات Xtream لرابط timeshift)، ورقم TMDB والسنة للبحث عن الترجمة.
     إن لم يكن مثبّتاً (أو فشل فتحه) نرجع تلقائياً لطريقة VLC/MX المعتادة. */
  var OUR_PLAYER = 'com.oqod.movie_player';
  var ourPlayerInstalledCache = null;
  function ourPlayerInstalled(fresh) {
    if (fresh || ourPlayerInstalledCache === null || ourPlayerInstalledCache === false) {
      try {
        ourPlayerInstalledCache = typeof AndroidOpen !== 'undefined' && !!AndroidOpen.isInstalled &&
          AndroidOpen.isInstalled(OUR_PLAYER);
      } catch (e) { ourPlayerInstalledCache = false; }
    }
    return ourPlayerInstalledCache;
  }
  /* المشغّل الفعلي لكل نوع: إن كان مشغّلنا مثبتاً ولم يختر المستخدم صراحة VLC أو MX، فمشغّلنا هو الافتراضي */
  function effectivePlayer(kind) {
    migrateToOurPlayerOnce();
    var pref = Storage.getPreferredPlayer(kind);
    if (ourPlayerInstalled() && pref !== 'org.videolan.vlc' && pref !== 'com.mxtech.videoplayer.ad') {
      return OUR_PLAYER;
    }
    return pref;
  }

  /* مرة واحدة فقط عند أول تثبيت لمشغّلنا: نجعله المشغّل للقنوات والأفلام والمسلسلات حتى لو كان
     VLC/MX مختاراً سابقاً — ويبقى تغييره متاحاً من الإعدادات بعدها كالمعتاد */
  var OUR_PLAYER_MIGRATION_KEY = 'aftv_our_player_default_v1';
  function migrateToOurPlayerOnce() {
    try {
      if (localStorage.getItem(OUR_PLAYER_MIGRATION_KEY) || !ourPlayerInstalled()) return;
      ['live', 'movie', 'series'].forEach(function (k) { Storage.setPreferredPlayer(k, OUR_PLAYER); });
      localStorage.setItem(OUR_PLAYER_MIGRATION_KEY, '1');
    } catch (e) {}
  }

  /* كل ما يعرفه myTv+ عن العمل يُرسَل للمشغّل: الاسم (لا رقم الملف)، السنة، المدة، الامتداد،
     رقم TMDB، القصة، النوع، الممثلون، المخرج، التقييم، الملصق — ليعرف الذكاء الاصطناعي عمّاذا يبحث */
  function titleMeta(info, fallbackName, item) {
    var d = (info && info.info) || {};
    var md = (info && info.movie_data) || {};
    item = item || {};
    var year = String(d.year || d.releasedate || d.releaseDate || d.release_date || item.year || '').slice(0, 4);
    var secs = parseInt(d.duration_secs, 10);
    if (!secs && /^\d{1,2}:\d{2}:\d{2}$/.test(d.duration || '')) {
      var p = d.duration.split(':').map(Number);
      secs = p[0] * 3600 + p[1] * 60 + p[2];
    }
    return {
      name: String(fallbackName || md.name || d.name || ''),
      tmdbId: String(d.tmdb_id || d.tmdb || item.tmdb || ''),
      imdbId: String(d.imdb_id || ''),
      year: /^\d{4}$/.test(year) ? year : '',
      originalName: String(d.o_name || d.name || fallbackName || ''),
      durationSecs: secs || 0,
      ext: String(md.container_extension || item.container_extension || ''),
      plot: String(d.plot || d.description || ''),
      genre: String(d.genre || ''),
      cast: String(d.cast || d.actors || ''),
      director: String(d.director || ''),
      rating: String(d.rating || ''),
      cover: String(d.cover_big || d.movie_image || d.cover || item.stream_icon || item.cover || '')
    };
  }

  function metaFields(meta) {
    return {
      tmdbId: meta.tmdbId || '', imdbId: meta.imdbId || '', year: meta.year || '',
      originalName: meta.originalName || '', durationSecs: meta.durationSecs || 0, ext: meta.ext || '',
      plot: meta.plot || '', genre: meta.genre || '', cast: meta.cast || '', director: meta.director || '',
      rating: meta.rating || '', cover: meta.cover || ''
    };
  }

  function sendToOurPlayer(items, index, autoSubtitles) {
    if (typeof AndroidOpen === 'undefined' || !AndroidOpen.playInPlayer) return false;
    var payload = {
      items: items,
      index: index,
      autoSubtitles: !!autoSubtitles,
      xtream: { host: current.host, user: current.username, pass: current.password },
      singleConnection: isSingleConnection()
    };
    var sync = UserSync.playerSync(current.id);
    if (sync) payload.sync = sync;
    try { return AndroidOpen.playInPlayer(JSON.stringify(payload)); } catch (e) { return false; }
  }

  function playInOurPlayer(kind, id, ext, name, srcItem) {
    if (kind === 'live') {
      // قائمة جديدة تُرسل للمشغّل: ما بلّغه عن قناته السابقة لم يعد صالحاً
      if (aiAvailable() && AndroidAi.clearPlayerChannel) AndroidAi.clearPlayerChannel();
      var hasList = player.channelList && player.channelList.length;
      var list = hasList ? player.channelList : [srcItem || { stream_id: id, name: name }];
      var idx = hasList ? Math.max(0, player.channelIndex) : 0;
      // حد أعلى لحجم البيانات المرسلة (قيود أندرويد على حجم الـIntent): 600 قناة حول القناة المختارة
      var from = Math.max(0, Math.min(idx - 300, list.length - 600));
      var items = list.slice(from, from + 600).map(function (c) {
        return {
          url: Xtream.streamUrl(current, 'live', c.stream_id, null),
          title: c.name || '',
          kind: 'live',
          streamId: String(c.stream_id),
          archive: Number(c.tv_archive) === 1,
          archiveDays: Number(c.tv_archive_duration) || 0
        };
      });
      return sendToOurPlayer(items, idx - from);
    }
    var meta = (kind === 'movie' ? player.movieMeta : player.seriesMeta) || {};
    var it = metaFields(meta);
    it.url = Xtream.streamUrl(current, kind, id, ext);
    it.title = name || meta.name || meta.originalName || '';
    it.kind = kind;
    it.streamId = String(id);
    if (!it.ext) it.ext = ext || '';
    if (typeof AndroidOpen !== 'undefined' && AndroidOpen.saveTitleMeta) {
      AndroidOpen.saveTitleMeta(String(id), JSON.stringify(it));
    }
    return sendToOurPlayer([it], 0, Storage.getAutoSubtitles());
  }

  function playSeriesInOurPlayer(series, allEps, idx) {
    var meta = player.seriesMeta || {};
    var seriesName = series.name || meta.name || meta.originalName || '';
    var items = allEps.map(function (ep) {
      var it = metaFields(meta);
      var epInfo = ep.info || {};
      it.url = Xtream.streamUrl(current, 'series', ep.id, ep.container_extension);
      it.title = (seriesName + ' — م' + ep.season + ' ح' + ep.episode_num +
        (ep.title && ep.title.indexOf(seriesName) < 0 ? ' — ' + ep.title : '')).replace(/[\r\n]/g, ' ');
      it.kind = 'series';
      it.streamId = String(ep.id);
      it.seriesId = String(series.series_id || '');
      it.season = Number(ep.season) || 0;
      it.episode = Number(ep.episode_num) || 0;
      it.originalName = meta.originalName || seriesName;
      it.ext = ep.container_extension || '';
      it.durationSecs = parseInt(epInfo.duration_secs, 10) || 0;
      if (epInfo.plot) it.plot = String(epInfo.plot);
      if (typeof AndroidOpen !== 'undefined' && AndroidOpen.saveTitleMeta) {
        AndroidOpen.saveTitleMeta(String(ep.id), JSON.stringify(it));
      }
      return it;
    });
    return sendToOurPlayer(items, idx, Storage.getAutoSubtitles());
  }

  /* ---------- المشغّل ----------
     التشغيل الفعلي على أندرويد يتم خارجياً بمشغل مثبَّت أصلاً على الجهاز (VLC/MX Player عادة
     موجودان على أي تلفزيون/بوكس) بدل تضمين محرك فيديو داخل التطبيق — أبسط وأثبت من أي محرك
     مُضمَّن على أجهزة برام محدودة. على تلفزيونات Tizen (لا يوجد AndroidOpen) يبقى المشغّل الداخلي. */
  function playExternally(url, kind, title) {
    if (typeof AndroidOpen !== 'undefined' && AndroidOpen.playVideo) {
      AndroidOpen.playVideo(url, effectivePlayer(kind), title || '');
      return true;
    }
    return false;
  }

  /* قنوات مباشرة فقط: بدل تسليم رابط قناة واحدة، نبني قائمة تشغيل M3U بكل قنوات نفس
     التصنيف/القائمة المخصّصة (القناة المختارة أولاً) — فتصير أزرار التالي/السابق بالريموت
     تنقل بين القنوات داخل VLC/MX نفسه، بلا أي تدخل من تطبيقنا أثناء العرض */
  function playExternalPlaylist(items, startIdx) {
    if (typeof AndroidOpen === 'undefined' || !AndroidOpen.playPlaylist) return false;
    var ordered = items.slice(startIdx).concat(items.slice(0, startIdx));
    var m3u = '#EXTM3U\n' + ordered.map(function (it) {
      return '#EXTINF:-1,' + (it.name || 'قناة').replace(/[\r\n]/g, ' ') + '\n' +
        Xtream.streamUrl(current, 'live', it.stream_id, null);
    }).join('\n') + '\n';
    AndroidOpen.playPlaylist(m3u, effectivePlayer('live'));
    return true;
  }

  var player = { isVod: false, osdTimer: null, tick: null, menuOpen: false, speed: 1, fwdStep: 30, backStep: 10, advanced: false, zoom: 1 };

  function playStream(kind, id, ext, name, srcItem) {
    var url = Xtream.streamUrl(current, kind, id, ext);
    if (kind === 'live' && floatChPlay(url, name)) return;
    if (floatChCfg().profileId === current.id) floatChStop();
    hdmiMute(true);
    if (effectivePlayer(kind) === OUR_PLAYER && playInOurPlayer(kind, id, ext, name, srcItem)) return;
    if (kind === 'live' && player.channelList && player.channelList.length > 1
        && playExternalPlaylist(player.channelList, player.channelIndex)) return;
    if (playExternally(url, kind, name)) return;
    var ret = screenStack[screenStack.length - 1];
    screenStack.push(function () { stopPlayback(); if (ret) ret(); });
    // بيانات الإعادة للقنوات المباشرة
    player.liveItem = (kind === 'live') ? (srcItem || null) : null;
    player.liveId = (kind === 'live') ? id : null;
    if (kind !== 'live') { player.channelList = null; player.channelIndex = -1; }
    player.catchupBack = 0;
    player.isVod = kind !== 'live';
    player.speed = 1;
    player.fwdStep = 30; player.backStep = 10;
    player.advanced = false; player.zoom = 1;
    Player.setZoom(1);
    Subs.off();
    $('subtitle-text').textContent = '';
    $('player-menu').classList.add('hidden');
    player.menuOpen = false;
    show('screen-player');
    $('player-channel-name').textContent = name || '';
    $('osd-progress').classList.toggle('hidden', !player.isVod);
    updateHint();
    Player.onStatus(function (t) { $('player-status').textContent = t; });
    Player.play(url);
    setFocusList([], null);
    showOsd();
    clearInterval(player.tick);
    player.tick = setInterval(updatePlayback, 500);
  }

  function stopPlayback() {
    clearInterval(player.tick);
    if (Player.isRecording()) Player.stopRecording();
    Player.stop();
    Subs.off();
  }

  function fmtTime(s) {
    s = Math.max(0, Math.floor(s || 0));
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), c = s % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (c < 10 ? '0' : '') + c;
  }

  function updatePlayback() {
    var t = Player.time();
    if (player.isVod && t.dur > 0) {
      $('osd-cur').textContent = fmtTime(t.cur);
      $('osd-dur').textContent = fmtTime(t.dur);
      $('osd-fill').style.width = Math.min(100, t.cur / t.dur * 100) + '%';
    }
    $('subtitle-text').textContent = Subs.isActive() ? Subs.textAt(t.cur) : '';
  }

  function showOsd() {
    var osd = $('player-osd');
    osd.classList.add('visible');
    clearTimeout(player.osdTimer);
    player.osdTimer = setTimeout(function () { osd.classList.remove('visible'); }, 4000);
  }

  /* قائمة المشغّل: الوضع المتقدم والزوم والسرعة والترجمة */
  var SPEEDS = [1.0, 1.25, 1.3, 1.5, 1.75, 2.0, 2.5, 3.0];
  var ZOOMS = [1, 1.25, 1.5, 2];

  function updateHint() {
    $('osd-hint').textContent = player.isVod
      ? '◀ تقديم ' + player.fwdStep + 'ث | إرجاع ' + player.backStep + 'ث ▶ | ▲ القائمة | موافق: إيقاف/تشغيل'
      : '▲ القناة السابقة | ▼ القناة التالية | 🔴 القائمة المتقدمة | موافق: إيقاف/تشغيل';
  }

  /* تبديل القناة أثناء العرض المباشر (▲/▼) — يستخدم نفس قائمة القنوات التي جئنا منها */
  function switchChannel(delta) {
    if (!player.channelList || !player.channelList.length) { toast('لا توجد قائمة قنوات لهذا العرض'); return; }
    var n = (player.channelIndex + delta + player.channelList.length) % player.channelList.length;
    player.channelIndex = n;
    var it = player.channelList[n];
    player.liveItem = it;
    player.liveId = it.stream_id;
    player.catchupBack = 0;
    Storage.addRecent(current.id, 'live', it);
    $('player-channel-name').textContent = it.name || '';
    Subs.off();
    $('subtitle-text').textContent = '';
    toast(it.name);
    Player.play(Xtream.streamUrl(current, 'live', it.stream_id, null));
  }

  function openPlayerMenu() {
    var menu = $('player-menu');
    var opts = [];

    // الإعادة للقنوات المباشرة (Catch-up / Time-shift)
    if (!player.isVod && player.liveItem && player.liveItem.tv_archive) {
      var maxMin = (player.liveItem.tv_archive_duration || 3) * 24 * 60; // الأيام إلى دقائق
      [10, 30, 60, 180].forEach(function (m) {
        if (m > maxMin) return;
        var label = m < 60 ? m + ' دقيقة' : (m / 60) + ' ساعة';
        opts.push(['⏪ إعادة ' + label + ' إلى الوراء', function () { catchupSeek(m); }]);
      });
      opts.push(['⌚ إعادة بوقت أكتبه (بالدقائق)…', function () { catchupCustom(); }]);
      if (player.catchupBack > 0) {
        opts.push(['📡 مزامنة إلى البث المباشر الآن', function () { syncToLive(); }]);
      }
    }
    if (player.isVod) {
      opts.push(['⏮ إعادة الفيلم من البداية', function () {
        Player.seekTo(0);
        toast('أُعيد الفيلم من البداية');
        closePlayerMenu();
      }]);
    }
    if (player.isVod) {
      // الوضع المتقدم: الأسهم تتحرك 5 ثوانٍ فقط للضبط الدقيق
      opts.push([player.advanced ? '✓ الأزرار المتقدمة (5 ثوانٍ) — اضغط للإيقاف' : '🎛 الأزرار المتقدمة (تقديم/إرجاع 5 ثوانٍ)', function () {
        player.advanced = !player.advanced;
        if (player.advanced) { player.fwdStep = 5; player.backStep = 5; }
        else { player.fwdStep = 30; player.backStep = 10; }
        updateHint();
        toast(player.advanced ? 'الأسهم الآن: 5 ثوانٍ' : 'عاد الوضع العادي: تقديم 30 / إرجاع 10');
        closePlayerMenu();
      }]);
      opts.push(['⏩ تقديم بعدد ثوانٍ أكتبه…', function () { customSeek(1); }]);
      opts.push(['⏪ إرجاع بعدد ثوانٍ أكتبه…', function () { customSeek(-1); }]);
      opts.push(['⏭ الذهاب إلى الدقيقة…', function () { gotoMinute(); }]);
    }
    // الزوم متاح للقنوات والأفلام معاً
    ZOOMS.forEach(function (z) {
      opts.push([(z === player.zoom ? '✓ ' : '') + '🔍 زوم ' + (z === 1 ? 'عادي' : z + 'x'), function () {
        player.zoom = z;
        var okz = Player.setZoom(z);
        toast(okz ? (z === 1 ? 'زوم عادي' : 'زوم ' + z + 'x') : 'هذا الجهاز لا يدعم الزوم');
        closePlayerMenu();
      }]);
    });
    if (player.isVod) {
      SPEEDS.forEach(function (sp) {
        opts.push([(sp === player.speed ? '✓ ' : '') + '🚀 السرعة ' + sp + 'x', function () {
          var exact = Player.setSpeed(sp);
          player.speed = sp;
          toast(exact ? 'السرعة: ' + sp + 'x' : 'هذا التلفزيون قد لا يدعم السرعات الكسرية');
          closePlayerMenu();
        }]);
      });
    }
    opts.push(['💬 ترجمة من الفلاش (USB)', chooseUsbSubtitle]);
    opts.push(['🌐 ترجمة من رابط إنترنت', chooseUrlSubtitle]);
    opts.push([Player.isRecording() ? '⏹ إيقاف التسجيل على الفلاش' : '⏺ تسجيل البث على الفلاش', function () {
      if (Player.isRecording()) {
        Player.stopRecording();
        toast('أُوقف التسجيل — الملف محفوظ على الفلاش');
        closePlayerMenu();
      } else {
        Player.startRecording($('player-channel-name').textContent, function (bytes) {
          $('player-status').textContent = 'جارٍ التسجيل… ' + (bytes / 1048576).toFixed(1) + ' MB';
        }, function (err) { toast(err); });
        toast('بدأ التسجيل على الفلاش');
        closePlayerMenu();
      }
    }]);
    if (Subs.isActive()) opts.push(['🚫 إيقاف الترجمة', function () {
      Subs.off(); $('subtitle-text').textContent = ''; toast('أُوقفت الترجمة'); closePlayerMenu();
    }]);

    menu.innerHTML = '';
    var els = opts.map(function (o) { var el = makeItem(o[0]); menu.appendChild(el); return el; });
    menu.classList.remove('hidden');
    player.menuOpen = true;
    setFocusList(els, function (idx) { opts[idx][1](); });
  }

  /* الإعادة للقنوات المباشرة: تشغيل نفس القناة من وقت سابق عبر رابط timeshift */
  function catchupSeek(minutesBack) {
    player.catchupBack = minutesBack;
    var start = new Date(Date.now() - minutesBack * 60000);
    var url = Xtream.timeshiftUrl(current, player.liveId, start, minutesBack + 15);
    toast('جارٍ تشغيل الإعادة (' + minutesBack + ' دقيقة)…');
    Player.play(url);
    closePlayerMenu();
  }

  function catchupCustom() {
    var menu = $('player-menu');
    menu.innerHTML = '';
    var host = makeItem('');
    menu.appendChild(host);
    promptInput(host, '', 'عدد الدقائق إلى الوراء…', function (v) {
      var n = parseInt(v, 10);
      if (v !== null && n > 0) catchupSeek(n);
      else closePlayerMenu();
    });
  }

  /* العودة إلى البث المباشر الحقيقي بعد استخدام الإعادة */
  function syncToLive() {
    player.catchupBack = 0;
    toast('العودة إلى البث المباشر…');
    Player.play(Xtream.streamUrl(current, 'live', player.liveId, null));
    closePlayerMenu();
  }

  function customSeek(dir) {
    var menu = $('player-menu');
    menu.innerHTML = '';
    var host = makeItem('');
    menu.appendChild(host);
    promptInput(host, '', 'عدد الثواني…', function (v) {
      var n = parseInt(v, 10);
      if (v !== null && n > 0) {
        Player.seek(dir * n);
        toast((dir > 0 ? 'تقديم ' : 'إرجاع ') + n + ' ثانية');
      }
      closePlayerMenu();
    });
  }

  function gotoMinute() {
    var menu = $('player-menu');
    menu.innerHTML = '';
    var host = makeItem('');
    menu.appendChild(host);
    promptInput(host, '', 'رقم الدقيقة…', function (v) {
      var n = parseFloat(v);
      if (v !== null && n >= 0) {
        Player.seekTo(Math.floor(n * 60));
        toast('الانتقال إلى الدقيقة ' + n);
      }
      closePlayerMenu();
    });
  }

  function closePlayerMenu() {
    $('player-menu').classList.add('hidden');
    player.menuOpen = false;
    setFocusList([], null);
    showOsd();
  }

  function chooseUsbSubtitle() {
    loader(true);
    Subs.listUsbFiles(function (files) {
      loader(false);
      var menu = $('player-menu');
      menu.innerHTML = '';
      var els = files.map(function (f) {
        var el = makeItem('💾 ' + esc(f.name));
        menu.appendChild(el);
        return el;
      });
      setFocusList(els, function (idx) {
        loader(true);
        Subs.loadFromFile(files[idx], function (n) {
          loader(false); toast('حُمّلت الترجمة (' + n + ' سطراً)'); closePlayerMenu();
        }, function (e) { loader(false); toast(e); });
      });
    }, function (e) { loader(false); toast(e); });
  }

  function chooseUrlSubtitle() {
    var menu = $('player-menu');
    menu.innerHTML = '';
    var host = makeItem('');
    menu.appendChild(host);
    promptInput(host, '', 'رابط ملف الترجمة srt…', function (url) {
      if (!url) { closePlayerMenu(); return; }
      loader(true);
      Subs.loadFromUrl(url, function (n) {
        loader(false); toast('حُمّلت الترجمة (' + n + ' سطراً)'); closePlayerMenu();
      }, function (e) { loader(false); toast(e); closePlayerMenu(); });
    });
  }

  /* ---------- الإعدادات ---------- */
  function openSettings() {
    screenStack.push(showProfiles);
    renderSettings();
  }

  /* رسم شاشة الإعدادات بلا لمس screenStack — يُستخدم من openSettings (فتح جديد) ومن
     __onAndroidResume (تحديث حالة "تبديل القنوات بالريموت" فوراً بعد رجوع المستخدم من
     شاشة إتاحة أندرويد، بلا إضافة خطوة رجوع مكرّرة) */
  function renderSettings() {
    show('screen-settings');
    var box = $('settings-list');
    box.innerHTML = '';
    var els = [], actions = [];
    profiles.forEach(function (p, i) {
      if (p.ownerOnly && !UserSync.active()) return;
      var el = makeItem(esc(p.name) + ' <span class="sub">' + esc(p.host) + '</span>');
      box.appendChild(el); els.push(el);
      actions.push(function () { profileActions(p, i); });
    });
    var add = makeItem('➕ إضافة اشتراك جديد');
    box.appendChild(add); els.push(add);
    actions.push(function () { openForm(null); });

    if (aiAvailable()) {
      var aiEl = makeItem('🤖 المساعد الذكي <span class="sub">يدرس أخطاء التطبيق ويعالجها</span>');
      box.appendChild(aiEl); els.push(aiEl);
      actions.push(function () { openAi(renderSettings); });
    }

    var bucketSub = Cloud.hasBucket() ? ' <span class="sub">رمز جهازك: ' + esc(Cloud.getBucketId()) + '</span>' : '';
    var backupEl = makeItem('☁️ نسخ احتياطي أونلاين (مشفّر)' + bucketSub);
    box.appendChild(backupEl); els.push(backupEl);
    actions.push(cloudBackup);

    var restoreEl = makeItem('⬇️ استيراد نسخة احتياطية');
    box.appendChild(restoreEl); els.push(restoreEl);
    actions.push(cloudRestore);

    PLAYER_KIND_ORDER.forEach(function (k) {
      var el = makeItem(PLAYER_KIND_LABELS[k] + ': <span class="sub">' + PLAYER_CHOICE_NAMES[effectivePlayer(k)] + '</span>');
      box.appendChild(el); els.push(el);
      actions.push(function () { cyclePreferredPlayer(k); });
    });

    if (typeof AndroidSystem !== 'undefined' && AndroidSystem.checkUpdates) {
      var ver = '';
      try { ver = AndroidSystem.appVersion(); } catch (e) {}
      var updEl = makeItem('🔄 التحقق من التحديثات وتثبيت Player+' + (ver ? ' <span class="sub">myTv+ ' + esc(ver) + '</span>' : ''));
      box.appendChild(updEl); els.push(updEl);
      actions.push(function () { AndroidSystem.checkUpdates(); });
    }

    var pageSizeEl = makeItem('🔢 عدد البطاقات بالدفعة: <span class="sub">' + Storage.getPageSize() + '</span>');
    box.appendChild(pageSizeEl); els.push(pageSizeEl);
    actions.push(changePageSize);

    var crawlR = Storage.getDailyCrawlRange();
    var crawlEl = makeItem('🕷 طلبات بناء قاعدة الممثلين يومياً: <span class="sub">' +
      (crawlR.max > 0 ? (crawlR.min + ' - ' + crawlR.max) : 'متوقف') + '</span>');
    box.appendChild(crawlEl); els.push(crawlEl);
    actions.push(changeDailyCrawlRange);

    if (typeof AndroidSystem !== 'undefined' && AndroidSystem.openAccessibilitySettings) {
      var zapOn = AndroidSystem.isRemoteZapEnabled();
      var zapEl = makeItem('🔀 تبديل القنوات بسهم فوق/تحت أثناء العرض: <span class="sub">' +
        (zapOn ? 'مفعّلة ✓' : 'غير مفعّلة — اضغط للتفعيل') + '</span>');
      box.appendChild(zapEl); els.push(zapEl);
      actions.push(openRemoteZapSettings);
    }

    if (typeof AndroidHdmi !== 'undefined' && AndroidHdmi.showChannel) {
      var fc = floatChCfg();
      var fcEl = makeItem('🪟 فتح القنوات في نافذة عائمة: <span class="sub">' + (fc.on ? 'نعم' : 'لا') + '</span>');
      box.appendChild(fcEl); els.push(fcEl);
      actions.push(function () {
        fc.on = !fc.on;
        if (!fc.on) { fc.url = ''; fc.title = ''; }
        floatChSave(fc); hdmiKeepFocus = true; renderSettings();
      });
      if (fc.url) {
        var fcStop = makeItem('⏹ إغلاق نافذة القناة: <span class="sub">' + esc(fc.title || '') + '</span>');
        box.appendChild(fcStop); els.push(fcStop);
        actions.push(function () { floatChStop(); hdmiKeepFocus = true; renderSettings(); });
      }
    }

    if (typeof AndroidHdmi !== 'undefined') {
      var hc = hdmiCfg(), hIns = hdmiInputs();
      var hCur = hIns.filter(function (x) { return x.id === hc.input; })[0];
      var hdmiEl = makeItem('📺 نافذة HDMI المصغّرة: <span class="sub">' +
        (hc.on && hCur ? esc(hCur.label) : 'مطفأة') + '</span>');
      box.appendChild(hdmiEl); els.push(hdmiEl);
      actions.push(function () { cycleHdmiInput(); });
      if (hc.on) {
        var cornerEl = makeItem('↔ موضع نافذة HDMI: <span class="sub">' + HDMI_CORNERS[hc.corner] + '</span>');
        box.appendChild(cornerEl); els.push(cornerEl);
        actions.push(function () { hc.corner = (hc.corner + 1) % HDMI_CORNERS.length; hdmiSave(hc); });
        var sizeEl = makeItem('🔍 حجم نافذة HDMI: <span class="sub">' + hdmiSizeName(hc.size) + '</span>');
        box.appendChild(sizeEl); els.push(sizeEl);
        actions.push(function () {
          hc.size = HDMI_SIZES[(HDMI_SIZES.indexOf(hc.size) + 1) % HDMI_SIZES.length]; hdmiSave(hc);
        });
        var sndEl = makeItem('🔊 صوت نافذة HDMI: <span class="sub">' + (hc.sound ? 'مسموع' : 'مكتوم') + '</span>');
        box.appendChild(sndEl); els.push(sndEl);
        actions.push(function () { hc.sound = !hc.sound; hdmiSave(hc); });
        if (!AndroidHdmi.canFloat()) {
          var floatEl = makeItem('🪟 إظهار النافذة فوق المشغّل: <span class="sub">غير مفعّل — اضغط لمنح إذن «الظهور فوق التطبيقات»</span>');
          box.appendChild(floatEl); els.push(floatEl);
          actions.push(function () {
            if (!(AndroidHdmi.openOverlaySettings && AndroidHdmi.openOverlaySettings())) openRemoteZapSettings();
          });
        }
      }
    }

    var keep = focus.idx;
    setFocusList(els, function (idx) { actions[idx](); });
    // بعد تغيير إعداد HDMI تُعاد رسم الشاشة: يبقى التحديد على الزر نفسه لا على أول القائمة
    if (hdmiKeepFocus && keep < els.length) { focus.idx = keep; paintFocus(); }
    hdmiKeepFocus = false;
  }

  /* ---------- نافذة HDMI المصغّرة (HdmiWindow في أندرويد) ---------- */
  var HDMI_KEY = 'hdmiWindow';
  var HDMI_CORNERS = ['أعلى اليمين', 'أعلى اليسار', 'أسفل اليمين', 'أسفل اليسار'];
  var HDMI_SIZES = [25, 33, 50];
  var hdmiKeepFocus = false;

  function hdmiSizeName(n) { return n === 50 ? 'ربع الشاشة' : n === 33 ? 'متوسطة' : 'صغيرة'; }

  function hdmiInputs() {
    try { return JSON.parse(AndroidHdmi.inputs()) || []; } catch (e) { return []; }
  }

  function hdmiCfg() {
    var c = null;
    try { c = JSON.parse(localStorage.getItem(HDMI_KEY)); } catch (e) {}
    c = c || {};
    return {
      on: !!c.on,
      input: c.input || '',
      corner: c.corner >= 0 && c.corner < HDMI_CORNERS.length ? c.corner : 1,
      size: HDMI_SIZES.indexOf(c.size) >= 0 ? c.size : 33,
      sound: c.sound !== false   // مسموعة افتراضياً (طلب أبي فيصل)، وتُكتم حين يعمل المشغّل. كانت مكتومة في 1.7.9-1.7.11: مكتومة افتراضياً: الصوت المسموع (1.7.8) أخرج تلفاز TCL إلى المدخل بملء الشاشة
    };
  }

  /* يطبّق الإعداد المحفوظ: يُنادى عند فتح التطبيق وعند العودة إليه (بعد منح الإذن مثلاً) */
  function hdmiApply() {
    if (typeof AndroidHdmi === 'undefined') return;
    if (kb && kb.winHidden) return;   // مخفية مؤقتاً أثناء الكتابة
    var c = hdmiCfg();
    if (AndroidHdmi.takeOff && AndroidHdmi.takeOff()) {   // أُطفئت من قائمة Player+
      c.on = false;
      try { localStorage.setItem(HDMI_KEY, JSON.stringify(c)); } catch (e) {}
    }
    if (AndroidHdmi.takeOn && AndroidHdmi.takeOn() && c.input) {   // شُغّلت من قائمة Player+
      c.on = true;
      try { localStorage.setItem(HDMI_KEY, JSON.stringify(c)); } catch (e) {}
    }
    if (!(c.on && c.input)) { AndroidHdmi.hide(); return; }
    if (c.input !== 'demo' && AndroidHdmi.resumed && !hdmiGuard(c)) return;
    if (AndroidHdmi.mute) AndroidHdmi.mute(!c.sound);   // قبل التوليف، فالصوت يُضبط عند إنشاء النافذة
    rlog('hdmiApply ' + JSON.stringify(c));
    AndroidHdmi.show(c.input, c.corner, c.size);
  }

  /* حارس HDMI: على تلفاز TCL حوّل التوليفُ التلفازَ كله إلى مدخل HDMI بملء الشاشة وأخرج المستخدم من
     التطبيق (1.7.7)، ولأن النافذة تعود عند كل فتح فقد يُحبس خارج التطبيق. فنضع علامة قبل التوليف
     ولا نمحوها إلا إن بقي التطبيق في الواجهة 6 ثوانٍ بعده. فإن وُجدت العلامة عند التطبيق التالي
     فالتوليف السابق أخرجنا: تُطفأ النافذة. يعيد false إن أطفأها. */
  var HDMI_GUARD = 'hdmiGuard', hdmiGuardTimer = null;

  function rlog(m) {
    try { if (typeof AndroidHdmi !== 'undefined' && AndroidHdmi.log) AndroidHdmi.log(m); } catch (e) {}
  }

  function hdmiGuard(c) {
    var g = null;
    try { g = localStorage.getItem(HDMI_GUARD); } catch (e) {}
    if (hdmiGuardTimer) return true;            // توليف جارٍ لم تمضِ مهلته بعد
    if (g === c.input) {
      try {
        localStorage.removeItem(HDMI_GUARD);
        c.on = false;
        localStorage.setItem(HDMI_KEY, JSON.stringify(c));
      } catch (e) {}
      AndroidHdmi.hide();
      rlog('guard: turned hdmi off (left app after tune) input=' + c.input);
      toast('📺 أُطفئت نافذة HDMI: التلفاز يحوّل الشاشة كلها إلى المدخل ويخرج من التطبيق عند تشغيلها', 9000);
      return false;
    }
    try { localStorage.setItem(HDMI_GUARD, c.input); } catch (e) {}
    hdmiGuardTimer = setTimeout(function () {
      hdmiGuardTimer = null;
      if (AndroidHdmi.resumed()) { try { localStorage.removeItem(HDMI_GUARD); } catch (e) {} }
    }, 6000);
    return true;
  }

  /* صوت نافذة HDMI مسموع حتى يعمل المشغّل الكبير، ويعود عند الرجوع للتطبيق */
  function hdmiMute(m) {
    if (typeof AndroidHdmi === 'undefined' || !AndroidHdmi.mute) return;
    AndroidHdmi.mute(m || !hdmiCfg().sound);
    if (!m) return;
    if (AndroidHdmi.leaving) AndroidHdmi.leaving();
    // نحن من يغادر إلى المشغّل: ليس خروجاً سببه التوليف، فلا يُحسب على الحارس
    if (hdmiGuardTimer) { clearTimeout(hdmiGuardTimer); hdmiGuardTimer = null; }
    try { localStorage.removeItem(HDMI_GUARD); } catch (e) {}
    if (hdmiCfg().on && !AndroidHdmi.canFloat()) {
      toast('📺 نافذة HDMI لا تظهر فوق المشغّل إلا بتفعيل خدمة myTv+ في «الإتاحة» (من الإعدادات)', 6000);
    }
  }

  function hdmiSave(c) {
    try { localStorage.setItem(HDMI_KEY, JSON.stringify(c)); } catch (e) {}
    hdmiApply();
    floatChApply();
    hdmiKeepFocus = true;
    renderSettings();
  }

  /* ---------- نافذة القناة العائمة (ChannelWindow في أندرويد) ----------
     حين يكون الخيار مفعّلاً تُفتح القناة المختارة في نافذة مصغّرة بدل المشغّل، وتبقى فوق التطبيقات
     الأخرى (stc tv مثلاً). تأخذ حجم نافذة HDMI، وتقابلها أفقياً في الموضع حتى لا تتراكبا. */
  var FLOAT_CH_KEY = 'floatChannel';

  function floatChCfg() {
    var c = null;
    try { c = JSON.parse(localStorage.getItem(FLOAT_CH_KEY)); } catch (e) {}
    c = c || {};
    return { on: !!c.on, url: c.url || '', title: c.title || '', profileId: c.profileId || '' };
  }

  function floatChSave(c) {
    try { localStorage.setItem(FLOAT_CH_KEY, JSON.stringify(c)); } catch (e) {}
    floatChApply();
  }

  function floatChApply() {
    if (typeof AndroidHdmi === 'undefined' || !AndroidHdmi.showChannel) return;
    if (kb && kb.winHidden) return;
    var c = floatChCfg(), h = hdmiCfg();
    if (c.on && c.url) AndroidHdmi.showChannel(c.url, c.title, h.on ? h.corner ^ 1 : h.corner, h.size);
    else AndroidHdmi.hideChannel();
  }

  /* يعيد true إن فُتحت القناة في النافذة العائمة (فلا تُرسل للمشغّل) */
  function floatChPlay(url, title) {
    if (typeof AndroidHdmi === 'undefined' || !AndroidHdmi.showChannel) return false;
    var c = floatChCfg();
    if (!c.on) return false;
    c.url = url; c.title = title || ''; c.profileId = current ? current.id : '';
    floatChSave(c);
    toast('🪟 ' + (title || 'القناة') + ' في النافذة العائمة' +
      (AndroidHdmi.canFloat() ? '' : ' (داخل myTv+ فقط — فعّل خدمة الإتاحة لتبقى فوق التطبيقات)'), 5000);
    return true;
  }

  /* النافذة تحجز اتصال الاشتراك الوحيد: تُغلق قبل تشغيل أي شيء آخر من الاشتراك نفسه */
  function floatChStop() {
    var c = floatChCfg();
    if (!c.url) return;
    c.url = ''; c.title = ''; c.profileId = '';
    floatChSave(c);
  }

  /* ضغطة الزر تدور: مطفأة ← المدخل الأول ← الذي يليه ← … ← مطفأة */
  function cycleHdmiInput() {
    var c = hdmiCfg(), ins = hdmiInputs(), i = -1;
    if (c.on) ins.forEach(function (x, k) { if (x.id === c.input) i = k; });
    var next = ins[i + 1];
    c.on = !!next;
    c.input = next ? next.id : '';
    hdmiSave(c);
  }

  /* يفتح شاشة "الإتاحة" الحقيقية بإعدادات أندرويد — التفعيل نفسه يدوي إجبارياً (لا يوجد API
     يفعّل خدمة إتاحة برمجياً لأسباب أمنية)، فقط نوصل المستخدم للمكان الصحيح ونشرح له بالتوست */
  function openRemoteZapSettings() {
    toast('بشاشة الإتاحة التالية: فعّل «myTv+ — تبديل القنوات بالريموت»، ثم ارجع بزر الرجوع', 6000);
    AndroidSystem.openAccessibilitySettings();
  }

  /* ---------- المشغّل المفضل لفتح البث خارجياً — منفصل لكل نوع محتوى ---------- */
  var PLAYER_CHOICES = ['', OUR_PLAYER, 'org.videolan.vlc', 'com.mxtech.videoplayer.ad'];
  var PLAYER_CHOICE_NAMES = {
    '': 'اسأل دائماً',
    'com.oqod.movie_player': 'Player+',
    'org.videolan.vlc': 'VLC',
    'com.mxtech.videoplayer.ad': 'MX Player'
  };
  var PLAYER_KIND_ORDER = ['live', 'movie', 'series'];
  var PLAYER_KIND_LABELS = {
    live: '📡 مشغّل القنوات',
    movie: '🎬 مشغّل الأفلام',
    series: '📺 مشغّل المسلسلات'
  };
  function cyclePreferredPlayer(kind) {
    var cur = effectivePlayer(kind);
    var idx = PLAYER_CHOICES.indexOf(cur);
    var next = PLAYER_CHOICES[(idx + 1) % PLAYER_CHOICES.length];
    Storage.setPreferredPlayer(kind, next);
    toast(PLAYER_KIND_LABELS[kind] + ': ' + PLAYER_CHOICE_NAMES[next]);
    openSettings();
  }

  /* عدد البطاقات المرسومة دفعة واحدة بالقوائم الضخمة — أقل = أخف على الذاكرة، أكثر = تحميل أقل */
  function changePageSize() {
    promptInput(null, String(Storage.getPageSize()), 'عدد البطاقات بالدفعة (20 - 2000)…', function (v) {
      if (v === null) { openSettings(); return; }
      var n = parseInt(v, 10);
      if (!n || n < 20) n = 20;
      if (n > 2000) n = 2000;
      Storage.setPageSize(n);
      toast('عدد البطاقات بالدفعة: ' + n);
      openSettings();
    });
  }

  /* مدى الطلبات اليومية لمشروع قاعدة بيانات الممثلين (زحف خلفي تدريجي — انظر readme.md) —
     العدد الفعلي كل يوم يُختار عشوائياً بين الحدّين بدل رقم ثابت (لا يبدو نمطاً آلياً منتظماً).
     min=max=0 يعني إيقاف كامل. يبدأ منخفضاً عمداً للتصعيد التدريجي الآمن بدل قفزة مباشرة */
  function changeDailyCrawlRange() {
    var cur = Storage.getDailyCrawlRange();
    promptInput(null, cur.min + '-' + cur.max, 'مدى الطلبات اليومية (مثال: 10-20، أو 0-0 للإيقاف)…', function (v) {
      if (v === null) { openSettings(); return; }
      var parts = v.split('-').map(function (s) { return parseInt(s.trim(), 10); });
      var mn = parts[0], mx = parts[1];
      if (isNaN(mn) || mn < 0) mn = 0;
      if (isNaN(mx) || mx < mn) mx = mn;
      if (mx > 200) mx = 200;
      if (mn > mx) mn = mx;
      Storage.setDailyCrawlRange(mn, mx);
      toast('طلبات بناء قاعدة الممثلين يومياً: ' + (mx > 0 ? (mn + ' - ' + mx) : 'متوقف'));
      openSettings();
    });
  }

  /* ---------- النسخ الاحتياطي السحابي (انظر cloud.js) ---------- */
  function cloudBackup() {
    promptInput(null, '', 'كلمة مرور لتشفير النسخة الاحتياطية…', function (pw) {
      if (!pw) { openSettings(); return; }
      loader(true);
      Cloud.backup(pw, function (bucketId) {
        loader(false);
        // الرمز يبقى ظاهراً دائماً تحت خيار النسخ الاحتياطي بشاشة الإعدادات، لا داعي لحفظه فوراً
        toast('تم الحفظ ✓ — الرمز: ' + bucketId, 6000);
        openSettings();
      }, function (err) { loader(false); toast(err); openSettings(); });
    });
  }

  function cloudRestore() {
    function askPasswordAndRestore() {
      promptInput(null, '', 'كلمة مرور النسخة الاحتياطية…', function (pw) {
        if (!pw) { openSettings(); return; }
        loader(true);
        Cloud.restore(pw, function () {
          loader(false);
          profiles = Storage.load();
          toast('تم الاستيراد ✓');
          openSettings();
        }, function (err) { loader(false); toast(err); openSettings(); });
      });
    }
    if (Cloud.hasBucket()) { askPasswordAndRestore(); return; }
    promptInput(null, '', 'رمز النسخة الاحتياطية (من الجهاز الأول)…', function (code) {
      if (!code) { openSettings(); return; }
      Cloud.setBucketId(code);
      askPasswordAndRestore();
    });
  }

  function profileActions(p, i) {
    screenStack.push(openSettings);
    show('screen-settings');
    var box = $('settings-list');
    box.innerHTML = '';
    var opts = [
      ['✏ تعديل البيانات', function () { openForm(p); }],
      [p.pinHash ? '🔓 إزالة كلمة مرور الفتح' : '🔒 وضع كلمة مرور للفتح', function () {
        if (p.pinHash) {
          screenStack.push(function () { profileActions(p, i); });
          pinScreen('أدخل كلمة المرور الحالية', p.pinHash, function () {
            p.pinHash = null; Storage.save(profiles); toast('أُزيلت كلمة المرور'); screenStack.pop(); openSettings();
          });
        } else {
          pinSetNew('كلمة مرور فتح الاشتراك', function (v) {
            p.pinHash = Storage.hash(v); Storage.save(profiles); toast('وُضعت كلمة المرور'); openSettings();
          });
        }
      }],
      [p.adultPinHash ? 'إلغاء تصفية المحتوى' : 'تفعيل تصفية المحتوى', function () {
        if (p.adultPinHash) {
          screenStack.push(function () { profileActions(p, i); });
          pinScreen('أدخل كلمة المرور', p.adultPinHash, function () {
            p.adultPinHash = null; Storage.save(profiles); toast('تم ✓'); screenStack.pop(); openSettings();
          });
        } else {
          pinSetNew('كلمة مرور التصفية', function (v) {
            p.adultPinHash = Storage.hash(v); Storage.save(profiles); toast('تم ✓'); openSettings();
          });
        }
      }],
      ['🗑 حذف الاشتراك', function () {
        profiles.splice(i, 1); Storage.save(profiles); toast('حُذف الاشتراك'); openSettings();
      }]
    ];
    var els = opts.map(function (o) { var el = makeItem(o[0]); box.appendChild(el); return el; });
    setFocusList(els, function (idx) { opts[idx][1](); });
  }

  function pinSetNew(title, ok) {
    screenStack.push(openSettings);
    pin = { value: '', target: null, ok: function (v) {
      if (!v) { toast('كلمة المرور فارغة'); return; }
      screenStack.pop();
      ok(v);
    } };
    show('screen-pin');
    $('pin-title').textContent = title;
    renderPinDots();
    var pad = $('pin-pad');
    pad.innerHTML = '';
    var els = PIN_KEYS.map(function (k) { var el = makeItem(k); pad.appendChild(el); return el; });
    setFocusList(els, function (idx) { pinPress(PIN_KEYS[idx]); }, 3);
  }

  /* ---------- نموذج إضافة/تعديل ---------- */
  function openForm(existing) {
    screenStack.push(openSettings);
    show('screen-form');
    $('form-title').textContent = existing ? 'تعديل الاشتراك' : 'اشتراك جديد';
    var data = existing ? JSON.parse(JSON.stringify(existing)) : { name: '', host: '', username: '', password: '' };
    var fields = [
      ['الاسم', 'name'], ['الرابط (http://...)', 'host'],
      ['اسم المستخدم', 'username'], ['كلمة مرور الاشتراك', 'password']
    ];
    var box = $('form-fields');

    function render() {
      box.innerHTML = '';
      var els = fields.map(function (f) {
        var el = makeItem(f[0] + ': <span class="sub">' + esc(data[f[1]] || '(فارغ)') + '</span>');
        box.appendChild(el);
        return el;
      });
      var saveEl = makeItem('💾 حفظ');
      box.appendChild(saveEl); els.push(saveEl);

      setFocusList(els, function (idx) {
        if (idx < fields.length) {
          promptInput(els[idx], data[fields[idx][1]] || '', fields[idx][0], function (val) {
            if (val !== null) data[fields[idx][1]] = val;
            render();
          });
        } else {
          if (!data.host || !data.username) { toast('الرابط واسم المستخدم مطلوبان'); return; }
          if (!/^https?:\/\//.test(data.host)) data.host = 'http://' + data.host;
          if (!data.name) data.name = data.host.replace(/^https?:\/\//, '');
          if (existing) {
            for (var k in data) existing[k] = data[k];
          } else {
            data.id = Storage.newId(); data.pinHash = null; data.adultPinHash = null;
            profiles.push(data);
          }
          Storage.save(profiles);
          toast('تم الحفظ ✓');
          verifyProfile(existing || data);
          openSettings();
        }
      });
    }
    render();
  }

  /* ---------- لوحة مفاتيح على الشاشة (عربي/إنجليزي) ----------
     بديل عن حقل <input> حقيقي: الريموت/البوكس لا يفتح لوحة مفاتيح النظام دوماً،
     فنكتب بالتنقل بالأسهم واختيار الحرف بموافق، مع زر لتبديل اللغة عربي↔إنجليزي */
  var KB_LETTERS = {
    ar: ['ا', 'ب', 'ت', 'ث', 'ج', 'ح', 'خ', 'د', 'ذ', 'ر', 'ز', 'س', 'ش', 'ص', 'ض',
      'ط', 'ظ', 'ع', 'غ', 'ف', 'ق', 'ك', 'ل', 'م', 'ن', 'ه', 'و', 'ي', 'ة', 'ء', 'ئ', 'ؤ'],
    en: ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p', 'a', 's', 'd', 'f', 'g',
      'h', 'j', 'k', 'l', 'z', 'x', 'c', 'v', 'b', 'n', 'm']
  };
  var KB_DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
  /* رموز الروابط الأكثر استعمالاً — تظهر دائماً مع الإنجليزية (26 حرفاً + 10 أرقام + 4 = أربعة صفوف كاملة) */
  var KB_QUICK = ['.', ':', '/', '-'];
  /* صفحة الرموز الكاملة (زر «رموز») — أُضيفت 2026-11-21: لم يكن في اللوحة نقطة ولا نقطتان ولا شرطة،
     فتعذّرت كتابة رابط اشتراك من التلفاز */
  var KB_SYMBOLS = ['.', ':', '/', '-', '_', '@', '#', '?', '=', '&',
    '%', '+', '!', '*', '(', ')', ',', ';', "'", '"',
    '~', '$', '^', '\\', '|', '<', '>', '[', ']', '{', '}', '`'];
  var KB_COLS = 10;
  var kb = { open: false, value: '', lang: 'ar', upper: false, done: null, prevId: null };

  function promptInput(hostEl, initial, placeholder, done) {
    kb.open = true;
    kb.value = initial || '';
    // حقول الروابط وبيانات الدخول والأرقام تبدأ بالإنجليزية (بحروف صغيرة)، والبحث يبقى عربياً
    kb.lang = (/[A-Za-z]/.test(kb.value) || /http|رابط|مستخدم|مرور|رمز|host|url/i.test(placeholder || '')) ? 'en' : 'ar';
    kb.upper = false;
    kb.done = done;
    kb.prevId = document.querySelector('.screen:not(.hidden)').id;
    $('kb-label').textContent = placeholder || '';
    show('screen-keyboard');
    renderKeyboard();
  }

  function closeKeyboard(result) {
    kb.open = false;
    if (kb.winHidden) { kb.winHidden = false; hdmiApply(); floatChApply(); }   // النوافذ تعود بعد الكتابة
    var cb = kb.done; kb.done = null;
    show(kb.prevId);
    cb(result);
  }

  function renderKeyboard() {
    // <bdi> يعزل اتجاه النص: الرابط اللاتيني يُعرض بترتيبه الصحيح داخل الصندوق العربي الاتجاه
    var pv = $('kb-preview');
    pv.innerHTML = '';
    var bdi = document.createElement('bdi');
    bdi.textContent = kb.value || '‌';
    pv.appendChild(bdi);
    var box = $('kb-grid');
    var keepIdx = focus.idx || 0;
    box.innerHTML = '';

    var keys;
    if (kb.lang === 'sym') keys = KB_SYMBOLS.slice();
    else if (kb.lang === 'en') {
      keys = KB_LETTERS.en.map(function (c) { return kb.upper ? c.toUpperCase() : c; }).concat(KB_DIGITS, KB_QUICK);
    } else keys = KB_LETTERS.ar.concat(KB_DIGITS);
    var els = keys.map(function (ch) {
      var el = makeItem('');
      el.textContent = ch; // لا innerHTML: الرموز < > & تُكتب كما هي
      el.setAttribute('dir', 'ltr');
      box.appendChild(el);
      return el;
    });
    var actions = keys.map(function (ch) {
      return function () { kb.value += ch; renderKeyboard(); };
    });

    function setLang(l) { return function () { kb.lang = l; focus.idx = 0; renderKeyboard(); }; }
    var ctrl = [];
    if (kb.lang !== 'ar') ctrl.push(['🌐 عربي', setLang('ar')]);
    if (kb.lang !== 'en') ctrl.push(['🌐 English', setLang('en')]);
    if (kb.lang !== 'sym') ctrl.push(['#+= رموز', setLang('sym')]);
    if (kb.lang === 'en') ctrl.push([kb.upper ? '⇩ صغيرة abc' : '⇧ كبيرة ABC', function () { kb.upper = !kb.upper; renderKeyboard(); }]);
    // إخفاء النوافذ المصغّرة مؤقتاً أثناء الكتابة حتى لا تغطي اللوحة (طلب أبي فيصل 2026-11-25)
    if (typeof AndroidHdmi !== 'undefined' && (hdmiCfg().on || floatChCfg().url)) {
      ctrl.push([kb.winHidden ? '📺 إظهار النافذة' : '📺 إخفاء النافذة', function () {
        kb.winHidden = !kb.winHidden;
        if (kb.winHidden) { AndroidHdmi.hide(); if (AndroidHdmi.hideChannel) AndroidHdmi.hideChannel(); }
        else { hdmiApply(); floatChApply(); }
        renderKeyboard();
      }]);
    }
    ctrl.push(
      ['␣ مسافة', function () { kb.value += ' '; renderKeyboard(); }],
      ['⌫ حذف', function () { kb.value = kb.value.slice(0, -1); renderKeyboard(); }],
      ['🧹 مسح الكل', function () { kb.value = ''; renderKeyboard(); }],
      ['✔ تم', function () { closeKeyboard(kb.value.trim()); }],
      ['✕ إلغاء', function () { closeKeyboard(null); }]
    );
    ctrl.forEach(function (c) {
      var el = makeItem(c[0], 'kb-ctrl');
      box.appendChild(el);
      els.push(el);
      actions.push(c[1]);
    });

    setFocusList(els, function (idx) { actions[idx](); }, KB_COLS);
    focus.idx = Math.max(0, Math.min(keepIdx, els.length - 1));
    paintFocus();
  }

  function verifyProfile(p) {
    Xtream.account(p, function (info) {
      if (info && info.user_info && info.user_info.auth === 1) toast('الاشتراك «' + p.name + '» يعمل ✓');
      else toast('تنبيه: بيانات «' + p.name + '» غير صحيحة');
    }, function () { toast('تنبيه: تعذر الاتصال بسيرفر «' + p.name + '»'); });
  }

  /* ---------- صندوق تأكيد عام (نعم/لا) ---------- */
  var confirmDialog = { open: false };

  function showConfirm(text, onYes) {
    confirmDialog.open = true;
    $('confirm-text').textContent = text;
    var box = $('confirm-actions');
    box.innerHTML = '';
    // "لا" أولاً لتكون هي التركيز الافتراضي — حماية من خروج بالخطأ
    var opts = [['لا', function () { closeConfirm(); }], ['نعم', function () { closeConfirm(); onYes(); }]];
    var els = opts.map(function (o) { var el = makeItem(o[0]); box.appendChild(el); return el; });
    $('confirm-dialog').classList.remove('hidden');
    setFocusList(els, function (idx) { opts[idx][1](); }, 2);
  }

  function closeConfirm() {
    confirmDialog.open = false;
    $('confirm-dialog').classList.add('hidden');
    homeScreen();
  }

  /* إغلاق التطبيق فعلياً: عبر tizen على التلفزيون، أو جسر أندرويد على البوكسات */
  function exitApp() {
    try { tizen.application.getCurrentApplication().exit(); } catch (e) {}
    try { AndroidExit.exit(); } catch (e) {}
  }

  /* ---------- زر الرجوع ---------- */
  function back() {
    stopPreviewVideo();
    if (kb.open) { closeKeyboard(null); return; }
    if (confirmDialog.open) { closeConfirm(); return; }
    if (player.menuOpen) { closePlayerMenu(); return; }
    // من الشاشة الرئيسية: نسأل عن الخروج بدل الرجوع مباشرة لقائمة الاشتراكات
    if (!$('screen-home').classList.contains('hidden')) { showConfirm('هل تريد الخروج من التطبيق؟', exitApp); return; }
    var fn = screenStack.pop();
    if (fn) fn();
    else exitApp();
  }

  /* ---------- اللمس (الجوال) ----------
     الواجهة مبنية للريموت (تركيز + موافق)، فاللمس يُترجَم لنفس المنطق: النقر على عنصر = تركيزه ثم
     موافق، والضغط المطوّل على بطاقة/قناة في التصفح = الزر الأحمر (مفضلة/حذف). في المشغّل: نقرة تُظهر
     الشريط ونقرة ثانية توقف/تشغّل، سحب أفقي تقديم/إرجاع (فيلم)، سحب عمودي قناة تالية/سابقة (مباشر)،
     وضغط مطوّل يفتح القائمة. زر الرجوع في الجوال يصل كزر الرجوع بالريموت (MainActivity). */
  (function touchInput() {
    var start = null, longTimer = null, swallowClick = false;   // النقرة الناتجة عن ضغط مطوّل/سحب لا تُعدّ نقرة

    function visible(id) { return !$(id).classList.contains('hidden'); }
    function indexIn(list, el) {
      for (var i = 0; i < list.length; i++) if (list[i] && list[i].contains(el)) return i;
      return -1;
    }
    function pick(i) {
      focus.idx = i; paintFocus();
      if (focus.onMove) focus.onMove(i);
    }

    function tapFocusList(target) {
      var i = indexIn(focus.list, target);
      if (i < 0) return;
      pick(i);
      if (focus.onEnter) focus.onEnter(i);
    }

    function tapBrowse(target) {
      var top = ['search-content-box', 'search-cats-box', 'remove-mode-box'];
      for (var s = 0; s < top.length; s++) if ($(top[s]).contains(target)) {
        enterSearchZone(); browse.searchIdx = s; paintSearchFocus();
        if (s === 0) startSearch(); else if (s === 1) startCatSearch(); else toggleRemoveMode();
        return;
      }
      var bar = itemBarBoxes();
      for (var b = 0; b < bar.length; b++) if ($(bar[b]).contains(target)) {
        focusItemSearch(); browse.itemBarIdx = b; paintItemBarFocus();
        if (bar[b] === 'search-items-box') startItemSearch(); else toggleRemoveMode();
        return;
      }
      var ci = indexIn(browse.catEls, target);
      if (ci >= 0) { if (browse.zone !== 'cats') focusCats(); pick(ci); focus.onEnter(ci); return; }
      var ii = indexIn(browse.itemEls, target);
      if (ii >= 0) { if (browse.zone !== 'items') focusItems(); pick(ii); focus.onEnter(ii); }
    }

    function tapPlayer(target) {
      if (player.menuOpen) {
        if ($('player-menu').contains(target)) tapFocusList(target); else closePlayerMenu();
        return;
      }
      var shown = $('player-osd').classList.contains('visible');
      showOsd();
      if (shown) Player.togglePause();
    }

    function inPlayer() { return visible('screen-player') && !kb.open && !confirmDialog.open; }

    document.addEventListener('touchstart', function (ev) {
      document.body.classList.add('touch');   // أول لمسة فعلية فقط — WebView التلفاز قد يدّعي دعم اللمس
      var t = ev.touches[0];
      start = { x: t.clientX, y: t.clientY, target: ev.target };
      swallowClick = false;
      clearTimeout(longTimer);
      longTimer = setTimeout(function () {
        if (!start) return;
        if (inPlayer() && !player.menuOpen) { swallowClick = true; openPlayerMenu(); return; }
        if (!visible('screen-browse') || kb.open) return;
        var ii = indexIn(browse.itemEls, start.target);
        if (ii < 0) return;
        swallowClick = true;
        if (browse.zone !== 'items') focusItems();
        pick(ii);
        redButton();
      }, 550);
    }, { passive: true });

    document.addEventListener('touchmove', function (ev) {
      var t = ev.touches[0];
      if (start && (Math.abs(t.clientX - start.x) > 15 || Math.abs(t.clientY - start.y) > 15)) clearTimeout(longTimer);
    }, { passive: true });

    document.addEventListener('touchend', function (ev) {
      clearTimeout(longTimer);
      var t = ev.changedTouches[0], s = start;
      start = null;
      if (!s || !t || !inPlayer() || player.menuOpen) return;
      var dx = t.clientX - s.x, dy = t.clientY - s.y;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 80) return;
      swallowClick = true;
      showOsd();
      if (Math.abs(dx) > Math.abs(dy)) {
        // RTL كالريموت: السحب لليسار تقديم، ولليمين إرجاع
        if (player.isVod) Player.seek(dx < 0 ? player.fwdStep : -player.backStep);
      } else if (!player.isVod) switchChannel(dy < 0 ? 1 : -1);   // سحب لأعلى: القناة التالية
    }, { passive: true });

    document.addEventListener('click', function (ev) {
      if (swallowClick) { swallowClick = false; return; }
      var target = ev.target;
      if (inPlayer()) tapPlayer(target);
      else if (visible('screen-browse') && !kb.open && !confirmDialog.open) tapBrowse(target);
      else tapFocusList(target);
    });
  })();

  /* ---------- المفاتيح ---------- */
  try {
    ['MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaRewind', 'MediaFastForward', 'ColorF0Red'].forEach(function (k) {
      tizen.tvinputdevice.registerKey(k);
    });
  } catch (e) {}

  document.addEventListener('keydown', function (ev) {
    var k = ev.keyCode;

    // إدخال أرقام مباشرة في شاشة كلمة المرور
    if (!$('screen-pin').classList.contains('hidden') && k >= 48 && k <= 57) {
      pinPress(String(k - 48)); return;
    }

    // شاشة التصفح لها منطق تنقل خاص بثلاث مناطق (بحث/تصنيفات/عناصر)
    if (!$('screen-browse').classList.contains('hidden')) { handleBrowseKeys(k, ev); return; }

    var inPlayer = !$('screen-player').classList.contains('hidden');

    // مفاتيح المشغّل (خارج قائمة المشغّل)
    if (inPlayer && !player.menuOpen) {
      showOsd();
      switch (k) {
        case 37: ev.preventDefault(); if (player.isVod) Player.seek(player.fwdStep); return;    // يسار = تقديم (RTL)
        case 39: ev.preventDefault(); if (player.isVod) Player.seek(-player.backStep); return;  // يمين = إرجاع
        case 417: case 10233: if (player.isVod) Player.seek(player.fwdStep); return;            // FF
        case 412: case 10232: if (player.isVod) Player.seek(-player.backStep); return;          // REW
        case 38: ev.preventDefault(); if (player.isVod) openPlayerMenu(); else switchChannel(-1); return;  // أعلى: قائمة (فيلم) أو قناة سابقة (مباشر)
        case 40: ev.preventDefault(); if (!player.isVod) switchChannel(1); return;                          // أسفل: القناة التالية (مباشر)
        case 13: ev.preventDefault(); Player.togglePause(); return;
        case 10252: case 415: case 19: Player.togglePause(); return;
        case 403: case 70: ev.preventDefault(); openPlayerMenu(); return;    // الزر الأحمر: القائمة المتقدمة (يعمل دوماً)
        case 10009: case 27: ev.preventDefault(); back(); return;
      }
      return;
    }

    if (focus.keyHook && focus.keyHook(k)) { ev.preventDefault(); return; }
    switch (k) {
      case 38: ev.preventDefault(); moveFocus(-focus.cols); break;          // أعلى
      case 40: ev.preventDefault(); moveFocus(focus.cols); break;           // أسفل
      case 37: ev.preventDefault(); if (focus.cols > 1) moveFocus(1); break; // يسار
      case 39: ev.preventDefault(); if (focus.cols > 1) moveFocus(-1); break; // يمين
      case 13: ev.preventDefault();                                          // موافق
        if (focus.onEnter) focus.onEnter(focus.idx);
        break;
      case 10009: case 27: ev.preventDefault(); back(); break;               // رجوع
      case 10252: case 415: case 19: Player.togglePause(); break;            // تشغيل/إيقاف
      case 403: case 70: redButton(); break;                                 // الزر الأحمر أو F: مفضلة/حذف
    }
  });

  /* ---------- المساعد الذكي (AiDoctor في أندرويد) ----------
     الفحص يجري في الخلفية ويملكه أندرويد لا هذه الشاشة: تبدؤه وتغادر، وتعود فتجد التقرير.
     AiTools: ما يقرؤه المساعد من حالة الواجهة وما يُسمح له بتغييره (إعدادات فقط). */

  /* حفظ إعداد نافذة HDMI بلا رسم شاشة الإعدادات (hdmiSave يرسمها): المساعد يعمل في الخلفية
     والمستخدم قد يكون في أي شاشة، فلا تُنتزع منه. تُحدَّث الإعدادات فقط إن كانت هي المعروضة. */
  function aiSaveHdmi(c) {
    try { localStorage.setItem(HDMI_KEY, JSON.stringify(c)); } catch (e) {}
    hdmiApply();
    floatChApply();
    if (!$('screen-settings').classList.contains('hidden')) { hdmiKeepFocus = true; renderSettings(); }
  }

  function aiAvailable() { return typeof AndroidAi !== 'undefined'; }

  function aiState() {
    try { return JSON.parse(AndroidAi.state()); } catch (e) { return { history: [], notes: [] }; }
  }

  function aiNote(tag, msg) {
    try { if (aiAvailable()) AndroidAi.note(tag, String(msg)); } catch (e) {}
  }

  function aiWhen(t) {
    var d = new Date(t);
    function p2(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
  }

  var AI_FIX_NAMES = {
    hdmi_window_off: 'إطفاء نافذة HDMI', hdmi_sound_off: 'كتم صوت نافذة HDMI', hdmi_sound_on: 'إسماع صوت نافذة HDMI',
    float_channel_off: 'إغلاق نافذة القناة العائمة', clear_cache: 'مسح القوائم المخزّنة', reload_ui: 'إعادة تحميل الواجهة',
    check_updates: 'فحص التحديثات', page_size_100: 'عدد البطاقات 100', page_size_200: 'عدد البطاقات 200'
  };

  var AI_TV_NAMES = {
    volume_up: 'رفع الصوت', volume_down: 'خفض الصوت', volume_set: 'ضبط الصوت', mute: 'كتم الصوت', unmute: 'إلغاء الكتم',
    media_play_pause: 'تشغيل/إيقاف', media_next: 'التالي', media_previous: 'السابق', home: 'الشاشة الرئيسية', back: 'رجوع',
    launch_app: 'فتح تطبيق', open_input: 'التحويل إلى مدخل', window_on: 'تشغيل نافذة HDMI', window_off: 'إطفاء نافذة HDMI',
    window_corner: 'موضع نافذة HDMI', window_size: 'حجم نافذة HDMI', open_screen: 'فتح شاشة',
    channel_next: 'القناة التالية', channel_previous: 'القناة السابقة', open_profile: 'فتح اشتراك', play_media: 'تشغيل'
  };

  function aiFixName(a) {
    if (a.indexOf('tv:') === 0) return AI_TV_NAMES[a.substring(3)] || a.substring(3);
    if (AI_FIX_NAMES[a]) return AI_FIX_NAMES[a];
    var m = /^player_(live|movie)_(playerplus|vlc|mx)$/.exec(a);
    if (m) return (m[1] === 'live' ? 'مشغّل القنوات: ' : 'مشغّل الأفلام: ') + { playerplus: 'Player+', vlc: 'VLC', mx: 'MX Player' }[m[2]];
    return a;
  }

  function openAi(backFn) {
    screenStack.push(backFn);
    renderAi();
  }

  var aiChatOpen = false;

  /* إن قلّب المستخدم بالريموت داخل Player+ فقد بلّغنا قناته: يُحدَّث موضعنا في قائمة التقليب منها */
  function aiSyncChannel() {
    var cl = player.channelList, sid = '';
    try { sid = AndroidAi.playerChannel ? AndroidAi.playerChannel() : ''; } catch (e) {}
    if (!sid || !cl) return;
    for (var i = 0; i < cl.length; i++) if (String(cl[i].stream_id) === sid) { player.channelIndex = i; return; }
  }
  var aiCats = {};   // أسماء التصنيفات لبحث المساعد: profileId:kind:cats

  function aiStart(mode, q) {
    var err = AndroidAi.start(mode, q || '');
    if (err) toast(err, 5000);
    else if (mode !== 'chat') toast('🤖 بدأ الفحص في الخلفية — تابع استعمال التطبيق، ويصلك إشعار عند انتهائه', 6000);
  }

  /* مربع الحوار: آخر تبادل أعلى القائمة (سؤالك ثم ردّه) حتى لا يُحتاج تمرير بالريموت */
  function renderChat(keepFocus) {
    aiChatOpen = true;
    show('screen-ai');
    $('ai-title').textContent = '💬 محادثة مع المساعد';
    var st = aiState(), box = $('ai-list');
    box.innerHTML = '';
    var els = [], actions = [];
    function add(html, fn, cls) {
      var el = makeItem(html, cls);
      box.appendChild(el); els.push(el); actions.push(fn || function () {});
    }
    if (st.running) {
      add('⏳ المساعد يكتب ردّه… <span class="sub">' + esc(st.step || '') + ' — يمكنك مغادرة الشاشة والعودة</span>');
    } else {
      add('✍️ اكتب رسالة', function () {
        promptInput(null, '', 'اكتب رسالتك للمساعد…', function (v) {
          if (v) aiStart('chat', v);
          renderChat();
        });
      });
      if (AndroidAi.listen) {
        add('🎤 تكلّم <span class="sub">بميكروفون الريموت، وتُرسل رسالتك فور انتهائك</span>',
          function () { AndroidAi.listen(); });
      }
    }
    var chat = st.chat || [];
    if (chat.length && !st.running) {
      add('🗑 مسح المحادثة <span class="sub">يمسح كل ما دار بينك وبين المساعد من هذا الجهاز، وتبدأ محادثة جديدة</span>',
        function () { AndroidAi.clearChat(); toast('مُسحت المحادثة'); renderChat(); });
    }
    if (!chat.length) add('اكتب أو قل ما تريد: مشكلة تراها، سؤالاً، أو أمراً للتلفاز (مثل: شغّل قناة الإخبارية، القناة التالية، دوّر على فيلم كذا، ارفع الصوت، افتح يوتيوب).', null, 'ai-line ai-q');
    // مجموعات: رسالة المستخدم وما تلاها من ردّ، الأحدث أولاً
    var groups = [];
    chat.forEach(function (t) {
      if (t.role === 'user' || !groups.length) groups.push([]);
      groups[groups.length - 1].push(t);
    });
    groups.reverse().forEach(function (g) {
      g.forEach(function (t) {
        if (t.role === 'user') { add('🧑 ' + esc(t.text), null, 'ai-line ai-me'); return; }
        String(t.error ? '⚠️ ' + t.error : t.text).split('\n').forEach(function (ln, i) {
          if (ln.trim()) add((i === 0 ? '🤖 ' : '') + esc(ln), null, 'ai-line');
        });
        (t.actions || []).forEach(function (a) {
          add((a.action.indexOf('tv:') === 0 ? '📺 أمر للتلفاز: ' : '🔧 طبّق المساعد: ') + esc(aiFixName(a.action)) +
            ' <span class="sub">' + esc(a.result || '') + '</span>', null, 'ai-line');
        });
      });
    });
    var keep = focus.idx;
    setFocusList(els, function (idx) { actions[idx](); });
    if (keepFocus && keep < els.length) { focus.idx = keep; paintFocus(); }
  }

  function renderAi(keepFocus) {
    aiChatOpen = false;
    show('screen-ai');
    $('ai-title').textContent = '🤖 المساعد الذكي';
    var st = aiState(), box = $('ai-list');
    box.innerHTML = '';
    var els = [], actions = [];
    function add(html, fn, cls) {
      var el = makeItem(html, cls);
      box.appendChild(el); els.push(el); actions.push(fn || function () {});
    }
    function start(mode, q) { aiStart(mode, q); renderAi(); }
    function openChat() { screenStack.push(renderAi); renderChat(); }
    if (!st.hasKey) {
      add('⚠️ هذه النسخة بُنيت بلا مفتاح الذكاء الاصطناعي <span class="sub">المساعد لا يعمل فيها</span>');
    } else if (st.running) {
      add('⏳ المساعد يعمل الآن في الخلفية <span class="sub">' + esc(st.step || '') + ' — يمكنك مغادرة هذه الشاشة</span>');
      add('💬 محادثة مع المساعد', openChat);
    } else {
      add('💬 محادثة مع المساعد <span class="sub">اكتب له ما تريد ويردّ عليك، ويذكر ما سبق من الحوار</span>', openChat);
      add('🔍 افحص التطبيق الآن <span class="sub">يدرس السجلّ والشبكة والاشتراك ويكتب تقريراً</span>',
        function () { start('check'); });
    }
    if ((st.chat || []).length && !st.running) {
      add('🗑 مسح المحادثة <span class="sub">يمسح كل ما دار بينك وبين المساعد (' + st.chat.length + ' رسالة)</span>',
        function () { AndroidAi.clearChat(); toast('مُسحت المحادثة'); renderAi(true); });
    }
    add('🔁 الفحص التلقائي عند الأخطاء: <span class="sub">' +
      (st.auto ? 'مفعّل (4 مرات في اليوم على الأكثر)' : 'متوقف') + '</span>',
      function () { AndroidAi.setAuto(!st.auto); renderAi(true); });

    var last = (st.history || [])[0];
    if (last) {
      add('📄 آخر تقرير: <span class="sub">' + aiWhen(last.t) +
        (last.mode === 'auto' ? ' — فحص تلقائي' : last.mode === 'ask' ? ' — سؤال' : ' — فحص يدوي') + '</span>', null, 'ai-head');
      if (last.question) add(esc((last.mode === 'auto' ? 'السبب: ' : 'السؤال: ') + last.question), null, 'ai-line ai-q');
      String(last.error ? '⚠️ ' + last.error : last.report).split('\n').forEach(function (ln) {
        if (ln.trim()) add(esc(ln), null, 'ai-line');
      });
      (last.actions || []).forEach(function (a) {
        add('🔧 طبّق المساعد: ' + esc(aiFixName(a.action)) +
          ' <span class="sub">' + esc(a.reason || '') + ' — ' + esc(a.result || '') + '</span>', null, 'ai-line');
      });
    }
    if ((st.history || []).length > 1) {
      add('🗂 تقارير أقدم (' + (st.history.length - 1) + ')', null, 'ai-head');
      st.history.slice(1).forEach(function (h) {
        var first = String(h.error || h.report || '').split('\n')[0];
        add(esc(aiWhen(h.t) + ' — ' + first), null, 'ai-line');
      });
    }
    if ((st.notes || []).length) {
      add('🧠 ما تعلّمه المساعد عن هذا الجهاز (' + st.notes.length + ') <span class="sub">موافق لمسحه</span>',
        function () { AndroidAi.clearNotes(); toast('مُسحت الدروس'); renderAi(true); }, 'ai-head');
      st.notes.forEach(function (n) { add('• ' + esc(n), null, 'ai-line'); });
    }
    var keep = focus.idx;
    setFocusList(els, function (idx) { actions[idx](); });
    if (keepFocus && keep < els.length) { focus.idx = keep; paintFocus(); }
  }

  /* ينادى من أندرويد كلما تغيّرت حالة المساعد: خطوة جديدة أو انتهاء */
  var aiWasRunning = false;
  window.__onAiState = function () {
    var st = aiState();
    var onAi = !$('screen-ai').classList.contains('hidden');
    var lastChat = (st.chat || [])[(st.chat || []).length - 1];
    if (aiWasRunning && !st.running && lastChat && lastChat.role === 'ai' && Date.now() - lastChat.t < 5000) {
      if (!(onAi && aiChatOpen)) toast(lastChat.error ? '🤖 تعذّر الرد: ' + lastChat.error : '🤖 ردّ المساعد على رسالتك — افتح المحادثة', 7000);
    } else if (aiWasRunning && !st.running) {
      var last = (st.history || [])[0] || {};
      toast(last.error ? '🤖 تعذّر الفحص: ' + last.error
        : '🤖 انتهى المساعد' + ((last.actions || []).length ? ' وطبّق ' + last.actions.length + ' إصلاحاً' : '') +
          (onAi ? '' : ' — التقرير في «المساعد الذكي»'), 7000);
    }
    aiWasRunning = !!st.running;
    if (onAi && !kb.open) { if (aiChatOpen) renderChat(true); else renderAi(true); }
    else if (!$('screen-home').classList.contains('hidden') && !confirmDialog.open && !st.running) homeScreen();
  };

  /* نص سمعه التعرف على الكلام (AndroidAi.listen): يُرسل رسالةً في المحادثة */
  window.__onVoice = function (text, err) {
    if (err) { toast('التعرف على الكلام غير متاح في هذا الجهاز — اكتب رسالتك', 5000); return; }
    if (!text) { toast('لم أسمع شيئاً — حاول مرة أخرى'); return; }
    aiStart('chat', text);
    if (!$('screen-ai').classList.contains('hidden')) renderChat();
  };

  window.AiTools = {
    /* أوامر tv_control التي تُنفَّذ في الواجهة: نافذة HDMI المصغّرة وشاشات myTv+ */
    tv: function (action, value) {
      var hc = (typeof AndroidHdmi !== 'undefined') ? hdmiCfg() : null, n = parseInt(value, 10);
      if (action.indexOf('window_') === 0 && !hc) return 'لم يُنفَّذ: النافذة المصغّرة غير متاحة في هذا الجهاز';
      switch (action) {
        case 'window_off':
          hc.on = false; aiSaveHdmi(hc); return 'أُطفئت نافذة HDMI';
        case 'window_on':
          var ins = hdmiInputs();
          var pick = ins.filter(function (x) { return x.id === value; })[0] ||
            ins.filter(function (x) { return x.id === hc.input; })[0] || ins[0];
          if (!pick) return 'لم يُنفَّذ: لا مداخل في هذا الجهاز';
          hc.on = true; hc.input = pick.id; aiSaveHdmi(hc);
          return 'شُغّلت نافذة HDMI على «' + pick.label + '»';
        case 'window_corner':
          if (!(n >= 0 && n < HDMI_CORNERS.length)) return 'لم يُنفَّذ: الموضع من 0 إلى 3';
          hc.corner = n; aiSaveHdmi(hc); return 'موضع النافذة: ' + HDMI_CORNERS[n];
        case 'window_size':
          if (HDMI_SIZES.indexOf(n) < 0) return 'لم يُنفَّذ: الحجم 25 أو 33 أو 50';
          hc.size = n; aiSaveHdmi(hc); return 'حجم النافذة: ' + hdmiSizeName(n);
        case 'channel_next':
        case 'channel_previous':
          if (!current) return 'لم يُنفَّذ: لا اشتراك مفتوح';
          aiSyncChannel();
          var cl = player.channelList;
          if (!cl || !cl.length) return 'لم يُنفَّذ: لم تُشغَّل قناة في هذه الجلسة بعد؛ شغّل قناة باسمها أولاً (find_media ثم play_media)';
          var ci = (Math.max(0, player.channelIndex) + (action === 'channel_next' ? 1 : -1) + cl.length) % cl.length;
          player.channelIndex = ci;
          Storage.addRecent(current.id, 'live', cl[ci]);
          playStream('live', cl[ci].stream_id, null, cl[ci].name, cl[ci]);
          return 'شُغّلت «' + cl[ci].name + '» (' + (ci + 1) + ' من ' + cl.length + ' في قائمتها)';
        case 'list_profiles':
          return visibleProfiles().map(function (p, i) {
            return (i + 1) + ' | ' + p.name + (current && current.id === p.id ? ' (المفتوح الآن)' : '') + (p.pinHash ? ' (بكلمة مرور)' : '');
          }).join('\n') || 'لا اشتراكات';
        case 'open_profile':
          var vp = visibleProfiles(), want = normName(value);
          var tp = vp[n - 1] && String(n) === String(value).trim() ? vp[n - 1]
            : vp.filter(function (p) { return normName(p.name) === want; })[0] ||
              vp.filter(function (p) { return want && normName(p.name).indexOf(want) >= 0; })[0];
          if (!tp) return 'لم يُنفَّذ: لا اشتراك بهذا الاسم أو الرقم؛ استعمل list_profiles';
          if (tp.pinHash) return 'لم يُنفَّذ: «' + tp.name + '» محمي بكلمة مرور؛ يفتحه المستخدم بنفسه من شاشة الاشتراكات';
          if (kb.open) return 'لم يُنفَّذ: لوحة المفاتيح مفتوحة الآن';
          if (current && current.id === tp.id) return '«' + tp.name + '» هو المفتوح الآن أصلاً';
          if ($('screen-ai').classList.contains('hidden')) openProfile(tp);
          else { aiSwitchProfile(tp); if (!tp.ownerOnly) Storage.setLastProfile(tp.id); }
          return 'فُتح الاشتراك «' + tp.name + '»';
        case 'open_screen':
          if (kb.open) return 'لم يُنفَّذ: لوحة المفاتيح مفتوحة الآن';
          if (value === 'settings') { setTimeout(openSettings, 300); return 'فُتحت الإعدادات'; }
          if (!current) return 'لم يُنفَّذ: لا اشتراك مفتوح؛ يختار المستخدم اشتراكاً أولاً';
          var go = {
            home: function () { screenStack = []; homeScreen(); },
            live: function () { screenStack = []; homeScreen(); openBrowse('live', '📺 القنوات المباشرة'); },
            movies: function () { screenStack = []; homeScreen(); openBrowse('vod', '🎬 الأفلام'); },
            series: function () { screenStack = []; homeScreen(); openBrowse('series', '📀 المسلسلات'); }
          }[value];
          if (!go) return 'لم يُنفَّذ: الشاشة live أو movies أو series أو home أو settings';
          setTimeout(go, 300);
          return 'فُتحت الشاشة: ' + value;
      }
      return 'أمر غير معروف';
    },

    /* البحث في قوائم الاشتراك وتشغيل نتيجته. غير متزامنة (قد تُحمَّل القائمة الكاملة من السيرفر):
       الناتج يعود إلى جافا عبر AndroidAi.toolResult(token, نص). kind: live أو vod أو series. */
    media: function (token, action, a1, a2, a3, a4) {
      var sent = false;
      function done(s) { if (sent) return; sent = true; try { AndroidAi.toolResult(token, String(s)); } catch (e) {} }
      try {
        if (!current) return done('لم يُنفَّذ: لا اشتراك مفتوح؛ يختار المستخدم اشتراكاً أولاً أو استعمل open_profile');
        var prof = current;
        var KN = { live: 'قناة', vod: 'فيلم', series: 'مسلسل' };
        var idOf = function (kind, it) { return String(kind === 'series' ? it.series_id : it.stream_id); };
        // القائمة الكاملة لنوع واحد (من ذاكرة الجلسة إن وُجدت) مع أسماء تصنيفاتها
        var load = function (kind, cb) {
          var key = prof.id + ':' + kind;
          var withCats = function (all) {
            var ck = key + ':cats';
            if (aiCats[ck]) return cb(filterNames(all, 'name'), aiCats[ck]);
            var cf = kind === 'live' ? Xtream.liveCategories : kind === 'vod' ? Xtream.vodCategories : Xtream.seriesCategories;
            cf(prof, function (cats) {
              var m = {};
              (cats || []).forEach(function (c) { m[c.category_id] = c.category_name || ''; });
              aiCats[ck] = m;
              cb(filterNames(all, 'name'), m);
            }, function () { cb(filterNames(all, 'name'), {}); });
          };
          if (searchCache[key]) return withCats(searchCache[key]);
          var fn = kind === 'live' ? Xtream.allLive : kind === 'vod' ? Xtream.allVod : Xtream.allSeries;
          fn(prof, function (all) { searchCache[key] = all || []; withCats(searchCache[key]); },
            function (e) { done('لم يُنفَّذ: تعذّر تحميل قائمة ' + kind + ' من السيرفر: ' + e); });
        };

        if (action === 'find') {
          var tokens = normName(a1).split(' ').filter(Boolean);
          if (!tokens.length) return done('لم يُنفَّذ: نص البحث فارغ');
          var kinds = a2 === 'all' ? ['live', 'vod', 'series'] : [a2], out = [], ki = 0;
          var next = function () {
            if (ki >= kinds.length) return done(out.join('\n') || 'لا نتائج');
            var kind = kinds[ki++];
            load(kind, function (all, cats) {
              var hits = [];
              for (var i = 0; i < all.length; i++) {
                var nm = normName(all[i].name), ok = true;
                for (var t = 0; t < tokens.length && ok; t++) ok = nm.indexOf(tokens[t]) >= 0;
                if (ok) hits.push(all[i]);
              }
              hits.sort(function (x, y) { return String(x.name || '').length - String(y.name || '').length; });
              out.push('— ' + kind + ': ' + hits.length + ' نتيجة' + (hits.length > 20 ? ' (أقصر 20 اسماً)' : ''));
              hits.slice(0, 20).forEach(function (it) {
                out.push(kind + ' | ' + idOf(kind, it) + ' | ' + (it.name || '') + ' | ' + (cats[it.category_id] || ''));
              });
              next();
            });
          };
          return next();
        }

        if (action === 'play') {
          if (kb.open) return done('لم يُنفَّذ: لوحة المفاتيح مفتوحة الآن');
          var kind = a1, id = String(a2);
          if (!KN[kind]) return done('لم يُنفَّذ: النوع live أو vod أو series');
          return load(kind, function (all) {
            var it = all.filter(function (x) { return idOf(kind, x) === id; })[0];
            if (!it) return done('لم يُنفَّذ: لا ' + KN[kind] + ' بهذا المعرّف في الاشتراك المفتوح؛ استعمل find_media');
            if (current !== prof) return done('لم يُنفَّذ: تغيّر الاشتراك المفتوح أثناء التحميل');
            if (kind === 'live') {
              // قائمة التقليب = قنوات تصنيفها، فيعمل ▲▼ في المشغّل وأمر القناة التالية/السابقة
              var list = all.filter(function (x) { return x.category_id === it.category_id; });
              player.channelList = list.slice(0, 2000);
              player.channelIndex = Math.max(0, player.channelList.indexOf(it));
              if (player.channelList[player.channelIndex] !== it) { player.channelList = [it]; player.channelIndex = 0; }
              Storage.addRecent(prof.id, 'live', it);
              playStream('live', it.stream_id, null, it.name, it);
              return done('شُغّلت القناة «' + it.name + '» (' + (player.channelIndex + 1) + ' من ' + player.channelList.length + ' في تصنيفها)');
            }
            if (kind === 'vod') {
              var go = function (info) {
                Storage.addRecent(prof.id, 'vod', it);
                player.movieMeta = titleMeta(info, it.name || it.title, it);
                playStream('movie', it.stream_id, it.container_extension, it.name);
                done('شُغّل الفيلم «' + it.name + '»');
              };
              return Xtream.vodInfo(prof, it.stream_id, go, function () { go(null); });
            }
            Xtream.seriesInfo(prof, it.series_id, function (info) {
              var seasons = (info && info.episodes) || {}, eps = [];
              Object.keys(seasons).sort(function (x, y) { return x - y; }).forEach(function (s) {
                (seasons[s] || []).slice().sort(function (x, y) { return (Number(x.episode_num) || 0) - (Number(y.episode_num) || 0); })
                  .forEach(function (ep) { eps.push(ep); });
              });
              if (!eps.length) return done('لم يُنفَّذ: لا حلقات في «' + it.name + '»');
              var se = parseInt(a3, 10), en = parseInt(a4, 10);
              if (en > 0) {
                var idx = -1;
                eps.forEach(function (ep, i) {
                  if (idx < 0 && Number(ep.episode_num) === en && (!(se > 0) || Number(ep.season) === se)) idx = i;
                });
                if (idx < 0) return done('لم يُنفَّذ: لا حلقة ' + en + (se > 0 ? ' في الموسم ' + se : '') + '. المواسم: ' + Object.keys(seasons).join('، '));
                Storage.addRecent(prof.id, 'series', it);
                player.seriesMeta = titleMeta(info, it.name || it.title, it);
                playSeriesEpisode(it, eps, idx);
                return done('شُغّلت الحلقة ' + en + ' من الموسم ' + eps[idx].season + ' من «' + it.name + '»');
              }
              // بلا رقم حلقة: شاشة المواسم والحلقات (عليها علامة آخر حلقة شوهدت)، والرجوع منها إلى المحادثة
              openSeriesEpisodes(it, info);
              screenStack.pop();
              screenStack.push(function () { renderChat(); });
              done('فُتحت شاشة حلقات «' + it.name + '» (' + eps.length + ' حلقة في ' + Object.keys(seasons).length + ' موسم) ليختار المستخدم الحلقة');
            }, function (e) { done('لم يُنفَّذ: تعذّر جلب حلقات المسلسل: ' + e); });
          });
        }
        done('أمر غير معروف');
      } catch (e) { done('لم يُنفَّذ: خطأ في الواجهة: ' + e); }
    },

    /* لقطة من حالة الواجهة وإعداداتها (بلا بيانات دخول) */
    state: function () {
      aiSyncChannel();
      var vis = document.querySelector('.screen:not(.hidden)');
      var o = {
        screen: vis ? vis.id : '',
        profile: current ? { name: current.name, host: current.host, singleConnection: !!current.singleConnection } : null,
        profilesCount: profiles.length,
        lastChannel: (player.channelList && player.channelList[player.channelIndex] || {}).name || '',
        hiddenUser: UserSync.active(),
        players: {}, pageSize: Storage.getPageSize(), autoSubtitles: Storage.getAutoSubtitles()
      };
      PLAYER_KIND_ORDER.forEach(function (k) { o.players[k] = PLAYER_CHOICE_NAMES[effectivePlayer(k)]; });
      try { o.playerPlusVersion = AndroidSystem.playerVersion() || 'غير مثبّت'; } catch (e) {}
      try { o.remoteZapService = AndroidSystem.isRemoteZapEnabled(); } catch (e) {}
      if (typeof AndroidHdmi !== 'undefined') {
        try {
          o.hdmiWindow = hdmiCfg();
          o.hdmiInputs = hdmiInputs();
          o.windowsCanFloat = AndroidHdmi.canFloat();
          o.overlayPermission = AndroidHdmi.canOverlay();
          var fc = floatChCfg();
          o.floatChannel = { on: fc.on, playing: fc.title || '' };
        } catch (e) {}
      }
      if (!$('screen-browse').classList.contains('hidden')) {
        o.browse = { kind: browse.kind, zone: browse.zone, items: (browse.items || []).length };
      }
      return JSON.stringify(o);
    },

    /* كل ما يجب حجبه عن النموذج: أسماء المستخدمين وكلمات المرور لكل الاشتراكات */
    secrets: function () {
      var out = [];
      profiles.forEach(function (p) {
        [p.username, p.password].forEach(function (v) {
          if (!v) return;
          out.push(String(v));
          if (encodeURIComponent(v) !== String(v)) out.push(encodeURIComponent(v));
        });
      });
      return JSON.stringify(out);
    },

    /* بيانات الاشتراك المفتوح لأداة check_subscription (تبقى في الجهاز ولا تصل النموذج).
       الاشتراك الثالث (ownerOnly) لا يُفحص آلياً أبداً: أمر أبي فيصل 2026-11-15. */
    creds: function () {
      if (!current) return JSON.stringify({ refuse: 'لا اشتراك مفتوح الآن؛ يفتح المستخدم اشتراكاً ثم يُعاد الفحص' });
      if (current.ownerOnly) return JSON.stringify({ refuse: 'هذا الاشتراك مستثنى من الفحص الآلي بأمر صاحبه' });
      return JSON.stringify({ name: current.name, host: current.host, username: current.username, password: current.password });
    },

    /* إصلاح واحد من القائمة المسموحة (AiDoctor.FIXES). يعيد وصف ما حدث. */
    fix: function (action) {
      var hc, pkg;
      switch (action) {
        case 'hdmi_window_off':
          hc = hdmiCfg();
          if (!hc.on) return 'نافذة HDMI مطفأة أصلاً';
          hc.on = false; aiSaveHdmi(hc); return 'أُطفئت نافذة HDMI';
        case 'hdmi_sound_off': case 'hdmi_sound_on':
          hc = hdmiCfg(); hc.sound = action === 'hdmi_sound_on'; aiSaveHdmi(hc);
          return hc.sound ? 'صوت نافذة HDMI مسموع' : 'كُتم صوت نافذة HDMI';
        case 'float_channel_off':
          floatChStop(); floatChApply(); return 'أُغلقت نافذة القناة العائمة';
        case 'page_size_100': case 'page_size_200':
          Storage.setPageSize(action === 'page_size_100' ? 100 : 200); return 'عدد البطاقات: ' + Storage.getPageSize();
        case 'clear_cache':
          searchCache = {}; return 'مُسحت القوائم المخزّنة في الذاكرة';
        case 'reload_ui':
          setTimeout(function () { location.reload(); }, 1500); return 'تُعاد الواجهة بعد ثانية ونصف';
        case 'check_updates':
          AndroidSystem.checkUpdates(); return 'بدأ فحص التحديثات';
      }
      var m = /^player_(live|movie)_(playerplus|vlc|mx)$/.exec(action);
      if (m) {
        pkg = { playerplus: OUR_PLAYER, vlc: 'org.videolan.vlc', mx: 'com.mxtech.videoplayer.ad' }[m[2]];
        if (!AndroidOpen.isInstalled(pkg)) return 'لم يُطبَّق: ' + PLAYER_CHOICE_NAMES[pkg] + ' غير مثبّت على الجهاز';
        Storage.setPreferredPlayer(m[1], pkg);
        return PLAYER_KIND_LABELS[m[1]] + ': ' + PLAYER_CHOICE_NAMES[pkg];
      }
      return 'إصلاح غير معروف';
    }
  };

  // أخطاء الواجهة غير الملتقَطة تدخل السجلّ بوسم jserr فيدرسها المساعد
  window.addEventListener('error', function (ev) {
    var f = String(ev.filename || '');
    aiNote('jserr', (ev.message || 'error') + ' @ ' + f.substring(f.lastIndexOf('/') + 1) + ':' + (ev.lineno || 0));
  });
  window.addEventListener('unhandledrejection', function (ev) {
    aiNote('jserr', 'unhandled rejection: ' + (ev.reason && ev.reason.message ? ev.reason.message : ev.reason));
  });

  /* ---------- البداية ----------
     نفتح مباشرة على آخر اشتراك استُخدم (إن وُجد) بدل إجبار الاختيار في كل مرة؛
     أيقونة "تبديل الاشتراك" أعلى الشاشة الرئيسية تعيد الاختيار متى شاء. */
  (function start() {
    hdmiApply();
    floatChStop();   // نافذة القناة لا تعود وحدها عند فتح التطبيق: لا نحجز اتصال الاشتراك بلا طلب
    var lastId = Storage.getLastProfile();
    var p = lastId && visibleProfiles().filter(function (pp) { return pp.id === lastId; })[0];
    if (!p) { showProfiles(); return; }
    if (p.pinHash) askPin('أدخل كلمة مرور «' + p.name + '»', p.pinHash, function () { openProfile(p); });
    else openProfile(p);
  })();

  // ينادى من MainActivity.onResume (أندرويد فقط) — يحدّث شاشة الإعدادات إن كانت مفتوحة فوراً
  // بعد رجوع المستخدم من شاشة إتاحة أندرويد، بدل ما يبقى يشوف حالة "تبديل القنوات" قديمة
  window.__onAndroidResume = function () {
    hdmiMute(false);
    hdmiApply();
    floatChApply();
    var s = $('screen-settings');
    if (s && !s.classList.contains('hidden')) renderSettings();
    refreshEpisodeMarks();
    UserSync.refresh(function () { if (!$('screen-home').classList.contains('hidden')) homeScreen(); });
  };
})();
