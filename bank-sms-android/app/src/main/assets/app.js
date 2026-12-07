/* UI for the bank SMS report. Everything runs on the device; the app has no internet permission. */
(function () {
  'use strict';
  var P = window.BankParser;
  var A = window.Android || null;
  var $app = document.getElementById('app');

  // ---------------------------------------------------------------- storage
  function load(key, def) {
    try {
      var v = A ? A.getPref(key) : localStorage.getItem(key);
      return v == null ? def : JSON.parse(v);
    } catch (e) { return def; }
  }
  function save(key, val) {
    var s = val == null ? null : JSON.stringify(val);
    if (A) A.setPref(key, s);
    else if (s == null) localStorage.removeItem(key); else localStorage.setItem(key, s);
  }

  var S = {
    raw: null, txs: [], skipped: [],
    overrides: load('overrides', {}),   // merchantKey -> category id
    txCat: load('txCat', {}),           // tx id -> category id (single transaction)
    excluded: load('excluded', {}),     // tx id -> 1
    aliases: load('aliases', {}),       // account key -> display name
    merges: load('merges', {}),         // account key -> target account key
    senders: load('senders', []),       // extra sender ids
    deleted: load('deleted', {}),       // account key -> 1 (ignored from now on)
    custom: load('custom', []),         // user categories {id,name,icon,type,kw[]}
    bankNames: load('bankNames', {}),   // detected bank name -> user name
    period: load('period', { id: 'month' }),
    stack: [{ v: 'home' }],
    sheet: null
  };

  // ---------------------------------------------------------------- format
  var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  var DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  function fmt(n, dec) {
    if (n == null || isNaN(n)) return '—';
    var neg = n < 0; n = Math.abs(n);
    var d = dec == null ? (n >= 10000 ? 0 : 2) : dec;
    var s = n.toFixed(d).split('.');
    s[0] = s[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + s.join('.');
  }
  function money(n, dec) { return '<span class="num">' + fmt(n, dec) + '</span><span class="cur">ر.س</span>'; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function dateStr(ms) { var d = new Date(ms); return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear(); }
  function timeStr(ms) { var d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function dayKey(ms) { var d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function monthKey(ms) { var d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1); }
  function isoDate(ms) { return dayKey(ms); }

  // ---------------------------------------------------------------- data
  function loadSms() {
    var list;
    if (A) {
      var json = A.readSms(0);
      var parsed = JSON.parse(json || '[]');
      if (parsed && parsed.error) { A.toast('خطأ في قراءة الرسائل: ' + parsed.error); parsed = []; }
      list = parsed;
    } else {
      list = demoSms();
    }
    S.raw = list;
    reparse();
  }

  function reparse() {
    var r = P.parseAll(S.raw || [], { overrides: S.overrides, senders: S.senders, custom: S.custom });
    r.transactions.forEach(function (t) {
      if (S.txCat[t.id] && catExists(S.txCat[t.id])) t.category = S.txCat[t.id];
      t.key = S.merges[t.accountKey] || t.accountKey;
    });
    S.txs = r.transactions.filter(function (t) { return !S.deleted[t.accountKey] && !S.deleted[t.key]; });
    S.skipped = r.skipped;
  }

  function periodRange(p) {
    var now = new Date(), y = now.getFullYear(), m = now.getMonth();
    switch (p.id) {
      case 'month': return [new Date(y, m, 1).getTime(), Infinity];
      case 'last': return [new Date(y, m - 1, 1).getTime(), new Date(y, m, 1).getTime()];
      case '3m': return [new Date(y, m - 2, 1).getTime(), Infinity];
      case '6m': return [new Date(y, m - 5, 1).getTime(), Infinity];
      case 'year': return [new Date(y, 0, 1).getTime(), Infinity];
      case 'custom': return [p.from || 0, p.to ? p.to + 86400000 : Infinity];
      default: return [0, Infinity];
    }
  }
  var PERIODS = [['month', 'هذا الشهر'], ['last', 'الشهر الماضي'], ['3m', '٣ أشهر'], ['6m', '٦ أشهر'], ['year', 'هذه السنة'], ['all', 'الكل'], ['custom', 'مخصص']];
  function periodLabel() {
    var p = S.period;
    if (p.id === 'custom') return (p.from ? isoDate(p.from) : '…') + ' ← ' + (p.to ? isoDate(p.to) : '…');
    for (var i = 0; i < PERIODS.length; i++) if (PERIODS[i][0] === p.id) return PERIODS[i][1];
    return '';
  }

  function inPeriod(list) {
    var r = periodRange(S.period);
    return list.filter(function (t) { return t.date >= r[0] && t.date < r[1]; });
  }
  function ofAccount(list, key) { return key ? list.filter(function (t) { return t.key === key; }) : list; }

  function totals(list) {
    var o = { inn: 0, out: 0, inCount: 0, outCount: 0 };
    list.forEach(function (t) {
      if (S.excluded[t.id]) return;
      if (t.type === 'credit') { o.inn += t.amount; o.inCount++; } else { o.out += t.amount; o.outCount++; }
    });
    o.net = o.inn - o.out;
    return o;
  }

  function byCategory(list, type) {
    var m = {}, total = 0;
    list.forEach(function (t) {
      if (S.excluded[t.id] || t.type !== type) return;
      var c = m[t.category] || (m[t.category] = { id: t.category, sum: 0, count: 0 });
      c.sum += t.amount; c.count++; total += t.amount;
    });
    var arr = Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) { return b.sum - a.sum; });
    arr.forEach(function (c) { c.pct = total ? c.sum / total * 100 : 0; });
    return { list: arr, total: total };
  }

  function byMonth(list) {
    var m = {};
    list.forEach(function (t) {
      if (S.excluded[t.id]) return;
      var k = monthKey(t.date);
      var o = m[k] || (m[k] = { k: k, inn: 0, out: 0 });
      if (t.type === 'credit') o.inn += t.amount; else o.out += t.amount;
    });
    return Object.keys(m).sort().map(function (k) { return m[k]; });
  }

  function accounts() {
    var m = {};
    S.txs.forEach(function (t) {
      var a = m[t.key] || (m[t.key] = { key: t.key, bank: t.bank, account: t.account, card: t.card, count: 0, balance: null, balanceDate: 0, last: 0 });
      a.count++;
      if (!a.account && t.account) a.account = t.account;
      if (!a.card && t.card) a.card = t.card;
      if (t.balance != null && t.date > a.balanceDate) { a.balance = t.balance; a.balanceDate = t.date; }
      if (t.date > a.last) a.last = t.date;
    });
    return Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) { return b.last - a.last; });
  }
  function accById(key) { var l = accounts(); for (var i = 0; i < l.length; i++) if (l[i].key === key) return l[i]; return null; }
  function bankLabel(b) { return S.bankNames[b] || b; }
  function accName(a) {
    if (!a) return 'كل الحسابات';
    if (S.aliases[a.key]) return S.aliases[a.key];
    return bankLabel(a.bank);
  }
  function accSub(a) {
    var p = [];
    if (S.aliases[a.key]) p.push(bankLabel(a.bank));
    var k = a.key.split('|')[1] || '';
    if (k[0] === 'A') p.push('حساب ••' + k.slice(1));
    else if (k[0] === 'C') p.push('بطاقة ••' + k.slice(1));
    else p.push('رقم غير معروف');
    return p.join(' · ');
  }
  function customCat(id) { for (var i = 0; i < S.custom.length; i++) if (S.custom[i].id === id) return S.custom[i]; return null; }
  function catExists(id) { return !!(P.CAT_BY_ID[id] || customCat(id)); }
  function cat(id) { return customCat(id) || P.CAT_BY_ID[id] || P.CAT_BY_ID.other; }
  function catsFor(type) {
    var base = type === 'credit' ? P.CREDIT_CATEGORIES : P.CATEGORIES;
    var mine = S.custom.filter(function (c) { return (c.type || 'debit') === type; });
    return mine.concat(base);
  }
  // describes which transactions count as "similar" to t
  function similarLabel(t) {
    var k = P.ruleKey(t);
    if (!k) return '';
    if (t.merchant) return t.merchant;
    if (k.indexOf('biller:') === 0) return 'المفوتر ' + t.biller;
    return t.title;
  }
  function countSimilar(t) {
    var k = P.ruleKey(t), n = 0;
    S.txs.forEach(function (x) { if (x.type === t.type && P.ruleKey(x) === k) n++; });
    return n;
  }
  function txTitle(t) { return t.merchant || cat(t.category).name || t.title; }

  // ---------------------------------------------------------------- views
  function cur() { return S.stack[S.stack.length - 1]; }
  function go(v) { S.stack.push(v); render(); window.scrollTo(0, 0); }
  window.goBack = function () {
    if (S.sheet) { closeSheet(); return true; }
    if (S.stack.length > 1) { S.stack.pop(); render(); return true; }
    return false;
  };

  function render() {
    hideTip();
    if (A && !A.hasPermission()) { $app.innerHTML = viewPermission(); return; }
    if (!S.raw) {
      $app.innerHTML = '<div class="spinner"></div><div class="empty" style="padding-top:0">جاري قراءة الرسائل…</div>';
      setTimeout(function () { loadSms(); render(); }, 30);
      return;
    }
    var v = cur(), html;
    if (v.v === 'home') html = viewHome();
    else if (v.v === 'account') html = viewAccount(v);
    else if (v.v === 'settings') html = viewSettings();
    else if (v.v === 'skipped') html = viewSkipped();
    else if (v.v === 'merchants') html = viewMerchants(v);
    else if (v.v === 'cats') html = viewCats();
    $app.innerHTML = html;
  }

  function viewPermission() {
    return '<header class="top"><h1>مصاريفي البنكية</h1></header>' +
      '<div class="section"><div class="card empty"><div class="big">✉️</div>' +
      '<p>عشان يقرأ التطبيق رسائل البنوك ويطلع لك تقرير عن حساباتك، يحتاج إذن قراءة الرسائل النصية.</p>' +
      '<p class="muted">كل شيء يتم على جوالك فقط. التطبيق ما عنده صلاحية إنترنت، فرسائلك ما تطلع من الجهاز.</p>' +
      '<button class="btn" data-act="perm">السماح بقراءة الرسائل</button>' +
      (S.permAsked ? '<div class="card" style="margin-top:16px;text-align:right;background:var(--card2)">' +
      '<b>ما ظهر طلب الإذن أو الخيار رمادي؟</b>' +
      '<p class="muted">أندرويد ١٣ وأحدث يقيّد إذن الرسائل للتطبيقات المثبتة من خارج المتجر. افتح إعدادات التطبيق ثم:</p>' +
      '<ol class="muted" style="padding-inline-start:18px;margin:0">' +
      '<li>اضغط ⋮ (أعلى اليمين/اليسار) واختر <b>السماح بالإعدادات المقيدة</b> (Allow restricted settings).</li>' +
      '<li>ارجع إلى <b>الأذونات ← الرسائل القصيرة SMS</b> واختر <b>سماح</b>.</li>' +
      '<li>ارجع للتطبيق.</li></ol>' +
      '<button class="btn ghost" style="margin-top:12px" data-act="appSettings">فتح إعدادات التطبيق</button></div>' : '') +
      '</div></div>';
  }

  function periodChips() {
    var h = '<div class="chips">';
    PERIODS.forEach(function (p) {
      h += '<button class="chip' + (S.period.id === p[0] ? ' on' : '') + '" data-act="period" data-id="' + p[0] + '">' + p[1] + '</button>';
    });
    h += '</div>';
    if (S.period.id === 'custom') {
      h += '<div class="section" style="margin-top:0"><div class="row">' +
        '<input type="date" data-act="from" value="' + (S.period.from ? isoDate(S.period.from) : '') + '">' +
        '<span class="muted">إلى</span>' +
        '<input type="date" data-act="to" value="' + (S.period.to ? isoDate(S.period.to) : '') + '"></div></div>';
    }
    return h;
  }

  function summaryCard(t, act) {
    return '<div class="card summary' + (act ? ' tap" data-act="' + act : '') + '">' +
      '<div class="kpi"><div class="lbl"><i class="dot in"></i>الإيداع <small>(' + t.inCount + ')</small></div><div class="val">' + money(t.inn) + '</div></div>' +
      '<div class="kpi"><div class="lbl"><i class="dot out"></i>السحب والمصروفات <small>(' + t.outCount + ')</small></div><div class="val">' + money(t.out) + '</div></div>' +
      '<div class="net"><span class="muted">الصافي</span><b>' + money(t.net) + '</b></div></div>';
  }

  function viewHome() {
    var all = inPeriod(S.txs);
    var t = totals(all);
    var accs = accounts();
    var h = '<header class="top"><h1>مصاريفي<span class="sub">' + S.txs.length + ' عملية من ' + accs.length + ' حساب</span></h1>' +
      '<button class="icon-btn" data-act="refresh" aria-label="تحديث">↻</button>' +
      '<button class="icon-btn" data-act="settings" aria-label="الإعدادات">⚙</button></header>';
    h += periodChips();
    if (!S.txs.length) {
      return h + '<div class="section"><div class="card empty"><div class="big">🏦</div>' +
        '<p>ما لقيت رسائل بنكية في جوالك.</p><p class="muted">إذا بنكك يرسل باسم مختلف، أضف اسم المرسل من الإعدادات.</p>' +
        '<button class="btn ghost" data-act="settings">الإعدادات</button></div></div>';
    }
    h += '<div class="section">' + summaryCard(t, 'all') + '</div>';

    h += '<div class="section"><h2>الحسابات <small>' + esc(periodLabel()) + '</small></h2>';
    accs.forEach(function (a) {
      var at = totals(ofAccount(all, a.key));
      h += '<div class="card acc tap" data-act="acc" data-key="' + esc(a.key) + '">' +
        '<div class="logo" style="background:' + bankColor(a.bank) + '">' + esc(initials(accName(a))) + '</div>' +
        '<div class="info"><div class="name">' + esc(accName(a)) + '</div><div class="meta">' + esc(accSub(a)) +
        (a.balance != null ? ' · الرصيد ' + '<span class="num">' + fmt(a.balance) + '</span>' : '') + '</div></div>' +
        '<div class="amts"><div><span class="num">' + fmt(at.inn) + '</span><i class="dot in"></i></div>' +
        '<div><span class="num">' + fmt(at.out) + '</span><i class="dot out"></i></div></div></div>';
    });
    h += '</div>';

    var bc = byCategory(all, 'debit');
    if (bc.list.length) {
      h += '<div class="section"><h2>أين تروح فلوسك <small class="link tap" data-act="all">التقرير الكامل ←</small></h2><div class="card">' +
        catRows(bc.list.slice(0, 6), 'debit', null, null) + '</div></div>';
    }
    return h;
  }

  function catRows(list, type, selId, accKey) {
    var max = list.length ? list[0].sum : 1;
    return list.map(function (c) {
      var k = cat(c.id);
      return '<div class="cat-row tap' + (selId === c.id ? ' sel' : '') + '" data-act="cat" data-id="' + c.id + '" data-type="' + type + '"' + (accKey != null ? ' data-key="' + esc(accKey) + '"' : '') + '>' +
        '<div class="ic">' + k.icon + '</div>' +
        '<div class="nm">' + esc(k.name) + '<small>' + c.count + ' عملية</small></div>' +
        '<div class="am">' + money(c.sum) + '</div>' +
        '<div class="bar"><i style="width:' + Math.max(2, c.sum / max * 100).toFixed(1) + '%;background:' + (type === 'credit' ? 'var(--in)' : 'var(--out)') + '"></i></div>' +
        '<div class="pc num">' + c.pct.toFixed(1) + '%</div></div>';
    }).join('');
  }

  function viewAccount(v) {
    var a = v.key ? accById(v.key) : null;
    if (v.key && !a) { S.stack = [{ v: 'home' }]; return viewHome(); }
    var accTx = ofAccount(S.txs, v.key);
    var list = inPeriod(accTx);
    var t = totals(list);
    var type = v.type || 'debit';
    var h = '<header class="top"><button class="icon-btn" data-act="back" aria-label="رجوع">→</button>' +
      '<h1>' + esc(accName(a)) + '<span class="sub">' + (a ? esc(accSub(a)) + (a.balance != null ? ' · آخر رصيد ' + fmt(a.balance) + ' ر.س' : '') : 'تقرير شامل لكل الحسابات') + '</span></h1>' +
      (a ? '<button class="icon-btn" data-act="rename" data-key="' + esc(a.key) + '" aria-label="تسمية">✎</button>' : '') +
      '<button class="icon-btn" data-act="share" aria-label="مشاركة">⇪</button></header>';
    h += periodChips();
    h += '<div class="section">' + summaryCard(t) + '</div>';

    // monthly trend
    var months = byMonth(list);
    if (months.length >= 2) h += '<div class="section"><h2>حسب الشهر</h2><div class="card">' + trendChart(months) + '</div></div>';

    // categories
    var bc = byCategory(list, type);
    h += '<div class="section"><h2>التصنيفات</h2><div class="seg">' +
      '<button class="' + (type === 'debit' ? 'on' : '') + '" data-act="type" data-type="debit">المصروفات</button>' +
      '<button class="' + (type === 'credit' ? 'on' : '') + '" data-act="type" data-type="credit">الإيداعات</button></div>';
    if (bc.list.length) h += '<div class="card" style="margin-top:10px">' + catRows(bc.list, type, v.cat, null) + '</div>';
    else h += '<div class="card empty" style="margin-top:10px">لا توجد عمليات في هذه الفترة</div>';
    h += '</div>';

    // transactions
    var shown = list.filter(function (x) { return !v.cat || (x.category === v.cat && x.type === type); });
    var title = v.cat ? cat(v.cat).name : 'كل العمليات';
    h += '<div class="section" id="txs"><h2>' + esc(title) + ' <small>' + shown.length + ' عملية' +
      (v.cat ? ' · <span class="link tap" data-act="clearcat">عرض الكل</span>' : '') + '</small></h2>';
    if (v.cat) {
      h += '<div class="card" style="margin-bottom:10px"><span class="link tap" data-act="merchants" data-cat="' + v.cat + '" data-type="' + type + '">عرض أكثر الجهات صرفاً في هذا التصنيف ←</span></div>';
    }
    h += txList(shown, !v.key) + '</div>';
    return h;
  }

  function trendChart(months) {
    var max = 0;
    months = months.slice(-12);
    months.forEach(function (m) { max = Math.max(max, m.inn, m.out); });
    var h = '<div class="legend"><span><i class="dot in"></i>إيداع</span><span><i class="dot out"></i>سحب</span></div><div class="trend" dir="ltr">';
    months.forEach(function (m) {
      var mm = parseInt(m.k.slice(5), 10) - 1;
      var tip = MONTHS[mm] + ' ' + m.k.slice(0, 4) + '|' + fmt(m.inn) + '|' + fmt(m.out);
      h += '<div class="m" data-act="tip" data-tip="' + esc(tip) + '"><div class="bars">' +
        '<i class="in" style="height:' + (max ? m.inn / max * 100 : 0).toFixed(1) + '%"></i>' +
        '<i class="out" style="height:' + (max ? m.out / max * 100 : 0).toFixed(1) + '%"></i></div>' +
        '<div class="lb">' + MONTHS[mm].slice(0, 5) + '</div></div>';
    });
    return h + '</div>';
  }

  function txList(list, showAcc) {
    if (!list.length) return '<div class="card empty">لا توجد عمليات</div>';
    var h = '', lastDay = null, open = false, max = 400;
    list.slice(0, max).forEach(function (t) {
      var dk = dayKey(t.date);
      if (dk !== lastDay) {
        if (open) h += '</div>';
        var d = new Date(t.date);
        h += '<div class="day"><span>' + DAYS[d.getDay()] + ' ' + dateStr(t.date) + '</span></div><div class="txg">';
        open = true; lastDay = dk;
      }
      var k = cat(t.category);
      var a = showAcc ? accById(t.key) : null;
      h += '<div class="tx tap' + (S.excluded[t.id] ? ' excluded' : '') + '" data-act="tx" data-id="' + esc(t.id) + '">' +
        '<div class="ic">' + k.icon + '</div><div class="mid"><div class="t1">' + esc(txTitle(t)) + '</div>' +
        '<div class="t2">' + esc(k.name) + ' · ' + timeStr(t.date) + (a ? ' · ' + esc(accName(a)) : '') + '</div></div>' +
        '<div class="amt ' + (t.type === 'credit' ? 'in' : 'out') + '"><span class="num">' + fmt(t.amount) + '</span></div></div>';
    });
    if (open) h += '</div>';
    if (list.length > max) h += '<p class="muted" style="text-align:center">يتم عرض أحدث ' + max + ' عملية. صدّر الملف لعرض الكل.</p>';
    return h;
  }

  function viewMerchants(v) {
    var list = inPeriod(ofAccount(S.txs, v.key)).filter(function (t) { return t.category === v.cat && t.type === v.type && !S.excluded[t.id]; });
    var m = {};
    list.forEach(function (t) {
      var name = t.merchant || 'غير محدد';
      var k = P.merchantKey(name) || name;
      var o = m[k] || (m[k] = { name: name, sum: 0, count: 0 });
      o.sum += t.amount; o.count++;
    });
    var arr = Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) { return b.sum - a.sum; });
    var h = '<header class="top"><button class="icon-btn" data-act="back">→</button><h1>' + esc(cat(v.cat).name) +
      '<span class="sub">' + esc(periodLabel()) + '</span></h1></header><div class="section"><div class="card"><table class="tbl">' +
      '<tr><th>الجهة</th><th>العمليات</th><th style="text-align:left">المبلغ</th></tr>';
    arr.forEach(function (o) { h += '<tr><td>' + esc(o.name) + '</td><td class="num">' + o.count + '</td><td class="n">' + money(o.sum) + '</td></tr>'; });
    return h + '</table></div></div>';
  }

  function viewSettings() {
    var accs = accounts();
    var h = '<header class="top"><button class="icon-btn" data-act="back">→</button><h1>الإعدادات</h1></header>';
    h += '<div class="section"><h2>الحسابات</h2><div class="card">';
    if (!accs.length) h += '<p class="muted">لا توجد حسابات</p>';
    accs.forEach(function (a) {
      h += '<div class="list-item"><div><div>' + esc(accName(a)) + '</div><div class="muted">' + esc(accSub(a)) + ' · ' + a.count + ' عملية</div></div>' +
        '<button class="link" data-act="rename" data-key="' + esc(a.key) + '">تعديل</button></div>';
    });
    var mergedKeys = Object.keys(S.merges);
    if (mergedKeys.length) h += '<div class="list-item"><span class="muted">' + mergedKeys.length + ' حساب/بطاقة مدموجة</span><button class="link" data-act="unmerge">فك الدمج</button></div>';
    h += '</div><p class="muted" style="margin:8px 4px">بعض البنوك تذكر رقم البطاقة بدل رقم الحساب. من "تعديل" تقدر تدمج البطاقة مع حسابها.</p></div>';

    var delKeys = Object.keys(S.deleted);
    if (delKeys.length) {
      h += '<div class="section"><h2>حسابات محذوفة <small>ما تُقرأ رسائلها</small></h2><div class="card">';
      delKeys.forEach(function (k) {
        var parts = k.split('|'), id = parts[1] || '';
        var lbl = bankLabel(parts[0]) + ' · ' + (id[0] === 'A' ? 'حساب ••' + id.slice(1) : id[0] === 'C' ? 'بطاقة ••' + id.slice(1) : 'رقم غير معروف');
        h += '<div class="list-item"><span>' + esc(S.aliases[k] || lbl) + (S.aliases[k] ? '<div class="muted">' + esc(lbl) + '</div>' : '') + '</span>' +
          '<button class="link" data-act="restoreAcc" data-key="' + esc(k) + '">استرجاع</button></div>';
      });
      h += '</div></div>';
    }
    h += '<div class="section"><h2>التصنيفات</h2><div class="card">' +
      '<div class="list-item tap" data-act="cats"><span>إدارة التصنيفات وإضافة نوع جديد</span><span class="muted">' + S.custom.length + ' خاص ←</span></div></div></div>';

    h += '<div class="section"><h2>مرسلين إضافيين</h2><div class="card">' +
      '<p class="muted" style="margin-top:0">التطبيق يتعرف تلقائياً على البنوك المعروفة. إذا بنكك ما ظهر، اكتب اسم المرسل كما يظهر في الرسائل.</p>' +
      '<div class="row"><input id="newSender" placeholder="مثال: AlRajhiBank"><button class="btn" style="width:auto;padding:10px 16px" data-act="addSender">إضافة</button></div>';
    S.senders.forEach(function (s, i) {
      h += '<div class="list-item"><span>' + esc(s) + '</span><button class="link" style="color:var(--danger)" data-act="delSender" data-i="' + i + '">حذف</button></div>';
    });
    h += '</div></div>';

    var notTx = S.skipped.filter(function (x) { return x.reason !== 'filtered'; });
    h += '<div class="section"><h2>البيانات</h2><div class="card">' +
      '<div class="list-item tap" data-act="skipped"><span>رسائل بنكية لم تُفهم</span><span class="muted">' + notTx.length + ' ←</span></div>' +
      '<div class="list-item tap" data-act="export"><span>تصدير كل العمليات (CSV / Excel)</span><span class="muted">←</span></div>' +
      '<div class="list-item tap" data-act="resetCats"><span>مسح التصنيفات اليدوية</span><span class="muted">' + (Object.keys(S.overrides).length + Object.keys(S.txCat).length) + '</span></div>' +
      '<div class="list-item tap" data-act="resetExcl"><span>إرجاع العمليات المستبعدة</span><span class="muted">' + Object.keys(S.excluded).length + '</span></div>' +
      '</div><p class="muted" style="margin:10px 4px">🔒 التطبيق ما عنده صلاحية إنترنت. كل الرسائل تُقرأ وتُحلل على جوالك فقط.</p></div>';
    return h;
  }

  function viewSkipped() {
    var list = S.skipped.filter(function (x) { return x.reason !== 'filtered'; }).slice(0, 200);
    var why = { 'no-amount': 'ما لقيت المبلغ', 'no-type': 'ما عرفت إذا إيداع أو سحب' };
    var h = '<header class="top"><button class="icon-btn" data-act="back">→</button><h1>رسائل لم تُفهم<span class="sub">رسائل من البنوك ما تحتوي عملية واضحة</span></h1></header><div class="section">';
    if (!list.length) h += '<div class="card empty">لا يوجد 👍</div>';
    list.forEach(function (x) {
      h += '<div class="card"><div class="muted">' + esc(x.sms.a) + ' · ' + dateStr(x.sms.d) + ' · ' + (why[x.reason] || x.reason) + '</div>' +
        '<div class="pre" style="margin-top:8px">' + esc(x.sms.b) + '</div></div>';
    });
    return h + '</div>';
  }

  // ---------------------------------------------------------------- sheets
  function openSheet(html) {
    closeSheet();
    var bg = document.createElement('div');
    bg.className = 'sheet-bg';
    bg.innerHTML = '<div class="sheet"><div class="grab"></div>' + html + '</div>';
    bg.addEventListener('click', function (e) { if (e.target === bg) closeSheet(); });
    document.body.appendChild(bg);
    S.sheet = bg;
  }
  function closeSheet() { if (S.sheet) { S.sheet.remove(); S.sheet = null; } }

  function txSheet(id) {
    var t = S.txs.filter(function (x) { return x.id === id; })[0];
    if (!t) return;
    var a = accById(t.key);
    var cats = catsFor(t.type);
    var h = '<h3>' + esc(txTitle(t)) + '</h3><div class="muted">' + esc(t.title) + '</div>' +
      '<div style="font-size:28px;font-weight:800;margin:12px 0">' + (t.type === 'credit' ? '<span style="color:var(--in)">+</span>' : '<span style="color:var(--out)">−</span>') + money(t.amount) + '</div>' +
      '<div class="kv"><span>التاريخ</span><span>' + DAYS[new Date(t.date).getDay()] + ' ' + dateStr(t.date) + ' ' + timeStr(t.date) + '</span></div>' +
      '<div class="kv"><span>الحساب</span><span>' + esc(accName(a)) + ' · ' + esc(accSub(a)) + '</span></div>' +
      (t.card && t.account ? '<div class="kv"><span>البطاقة</span><span>••' + esc(t.card) + '</span></div>' : '') +
      (t.origCurrency ? '<div class="kv"><span>المبلغ الأصلي</span><span class="num">' + fmt(t.origAmount) + ' ' + esc(t.origCurrency) + '</span></div>' : '') +
      (t.currency && t.currency !== 'SAR' ? '<div class="kv"><span>العملة</span><span>' + esc(t.currency) + '</span></div>' : '') +
      (t.balance != null ? '<div class="kv"><span>الرصيد بعد العملية</span><span>' + money(t.balance) + '</span></div>' : '') +
      '<h3 style="font-size:15px;margin-top:18px">التصنيف</h3><div class="cat-grid">';
    cats.forEach(function (c) {
      h += '<button class="' + (t.category === c.id ? 'on' : '') + '" data-act="setcat" data-id="' + esc(t.id) + '" data-cat="' + c.id + '"><span>' + c.icon + '</span>' + esc(c.name) + '</button>';
    });
    h += '<button data-act="newCat" data-type="' + t.type + '" data-tx="' + esc(t.id) + '"><span>➕</span>نوع جديد</button></div>';
    var sim = similarLabel(t);
    if (sim) h += '<label class="chk"><input type="checkbox" id="applyAll" checked> احفظه لكل العمليات المشابهة "' + esc(sim) + '" (' + countSimilar(t) + ') والجاية بعدها</label>';
    h += '<label class="chk"><input type="checkbox" data-act="exclude" data-id="' + esc(t.id) + '"' + (S.excluded[t.id] ? ' checked' : '') + '> استبعدها من المجاميع (مثل التحويل بين حساباتك)</label>' +
      '<h3 style="font-size:15px;margin-top:18px">نص الرسالة <small class="muted">' + esc(t.sender) + '</small></h3><div class="pre">' + esc(t.body) + '</div>';
    openSheet(h);
  }

  function renameSheet(key) {
    var a = accById(key);
    if (!a) return;
    var others = accounts().filter(function (x) { return x.key !== key; });
    var h = '<h3>تعديل الحساب</h3><div class="muted">' + esc(a.bank) + ' · ' + esc(accSub(a)) + '</div>' +
      '<p class="muted">الاسم الظاهر</p><input id="aliasInput" value="' + esc(S.aliases[key] || '') + '" placeholder="' + esc(a.bank) + '">' +
      '<p class="muted">دمج مع حساب آخر (مثلاً البطاقة مع حسابها)</p><select id="mergeSel"><option value="">— بدون دمج —</option>';
    others.forEach(function (o) { h += '<option value="' + esc(o.key) + '">' + esc(accName(o) + ' · ' + accSub(o)) + '</option>'; });
    h += '</select><p class="muted">اسم البنك (يتغير لكل حسابات ' + esc(a.bank) + ')</p>' +
      '<input id="bankInput" value="' + esc(S.bankNames[a.bank] || '') + '" placeholder="' + esc(a.bank) + '">' +
      '<div style="margin-top:16px"><button class="btn" data-act="saveAcc" data-key="' + esc(key) + '">حفظ</button>' +
      '<button class="btn ghost" style="color:var(--danger)" data-act="delAcc" data-key="' + esc(key) + '">حذف الحساب</button></div>' +
      '<p class="muted">الحذف يخفي الحساب وعملياته، وما يقرأ رسائله مرة ثانية. تقدر تسترجعه من الإعدادات.</p>';
    openSheet(h);
  }

  var ICONS = ['🥫', '🛒', '🍞', '🥩', '☕', '🍕', '🚗', '🔧', '🏠', '💡', '👶', '🐾', '🎁', '👕', '💇', '📚', '⚽', '🎮', '💳', '🏋️', '🕌', '👨‍👩‍👧', '💼', '💰'];

  function viewCats() {
    var h = '<header class="top"><button class="icon-btn" data-act="back">→</button><h1>التصنيفات</h1>' +
      '<button class="icon-btn" data-act="newCat" data-type="debit" aria-label="إضافة">＋</button></header>';
    h += '<div class="section"><h2>تصنيفاتك</h2><div class="card">';
    if (!S.custom.length) h += '<p class="muted" style="margin:0">ما أضفت تصنيفات. اضغط ＋ لإضافة نوع جديد مثل "بقالة".</p>';
    S.custom.forEach(function (c) {
      h += '<div class="list-item tap" data-act="editCat" data-id="' + esc(c.id) + '"><span>' + esc(c.icon) + ' ' + esc(c.name) +
        '<div class="muted">' + (c.type === 'credit' ? 'إيداع' : 'مصروف') + (c.kw && c.kw.length ? ' · كلمات: ' + esc(c.kw.join('، ')) : '') + '</div></span><span class="link">تعديل</span></div>';
    });
    h += '</div><button class="btn" style="margin-top:12px" data-act="newCat" data-type="debit">➕ إضافة نوع جديد</button></div>';
    h += '<div class="section"><h2>التصنيفات الجاهزة</h2><div class="card muted">' +
      P.CATEGORIES.concat(P.CREDIT_CATEGORIES).map(function (c) { return c.icon + ' ' + esc(c.name); }).join(' · ') + '</div></div>';
    return h;
  }

  function catSheet(id, type, txId) {
    var c = id ? customCat(id) : null;
    type = c ? (c.type || 'debit') : (type || 'debit');
    var icon = c ? c.icon : ICONS[0];
    var h = '<h3>' + (c ? 'تعديل التصنيف' : 'نوع جديد') + '</h3>' +
      '<p class="muted">الاسم</p><input id="catName" value="' + esc(c ? c.name : '') + '" placeholder="مثال: بقالة">' +
      '<p class="muted">النوع</p><div class="seg">' +
      '<button class="' + (type === 'debit' ? 'on' : '') + '" data-act="catType" data-type="debit">مصروف</button>' +
      '<button class="' + (type === 'credit' ? 'on' : '') + '" data-act="catType" data-type="credit">إيداع</button></div>' +
      '<p class="muted">الأيقونة</p><input id="catIcon" type="hidden" value="' + esc(icon) + '"><div class="cat-grid" style="grid-template-columns:repeat(6,1fr)">';
    ICONS.forEach(function (ic) { h += '<button class="' + (ic === icon ? 'on' : '') + '" data-act="pickIcon" data-icon="' + ic + '"><span>' + ic + '</span></button>'; });
    h += '</div><p class="muted">كلمات تلقائية (اختياري): أي رسالة فيها هذه الكلمات تدخل هذا التصنيف. افصل بينها بفاصلة.</p>' +
      '<input id="catKw" value="' + esc(c && c.kw ? c.kw.join(', ') : '') + '" placeholder="مثال: بقالة, تموينات, baqala">' +
      '<div style="margin-top:16px"><button class="btn" data-act="saveCat"' + (c ? ' data-id="' + esc(c.id) + '"' : '') + (txId ? ' data-tx="' + esc(txId) + '"' : '') + '>حفظ</button>' +
      (c ? '<button class="btn ghost" style="color:var(--danger)" data-act="delCat" data-id="' + esc(c.id) + '">حذف التصنيف</button>' : '') + '</div>';
    openSheet(h);
  }

  function saveCat(id, txId) {
    var name = document.getElementById('catName').value.trim();
    if (!name) { if (A) A.toast('اكتب اسم التصنيف'); else alert('اكتب اسم التصنيف'); return; }
    var typeBtn = document.querySelector('[data-act="catType"].on');
    var c = {
      id: id || ('c_' + Date.now().toString(36)),
      name: name,
      icon: document.getElementById('catIcon').value || '•',
      type: typeBtn ? typeBtn.getAttribute('data-type') : 'debit',
      kw: document.getElementById('catKw').value.split(/[,،\n]/).map(function (x) { return x.trim(); }).filter(Boolean)
    };
    var i = S.custom.map(function (x) { return x.id; }).indexOf(c.id);
    if (i >= 0) S.custom[i] = c; else S.custom.push(c);
    save('custom', S.custom);
    reparse(); closeSheet(); render();
    if (txId) txSheet(txId); // back to the transaction so the new type can be picked
  }

  // ---------------------------------------------------------------- tooltip
  var tipEl = null;
  function showTip(el) {
    hideTip();
    var p = el.getAttribute('data-tip').split('|');
    var r = el.getBoundingClientRect();
    tipEl = document.createElement('div');
    tipEl.className = 'tip';
    tipEl.innerHTML = '<b>' + esc(p[0]) + '</b><br>إيداع <span class="num">' + p[1] + '</span><br>سحب <span class="num">' + p[2] + '</span>';
    tipEl.style.left = Math.min(Math.max(r.left + r.width / 2 - 60, 8), window.innerWidth - 130) + 'px';
    tipEl.style.top = (r.top + 20) + 'px';
    tipEl.style.transform = 'translateY(-100%)';
    document.body.appendChild(tipEl);
    setTimeout(hideTip, 2500);
  }
  function hideTip() { if (tipEl) { tipEl.remove(); tipEl = null; } }

  // ---------------------------------------------------------------- actions
  function setPeriod(id) {
    S.period = { id: id, from: S.period.from, to: S.period.to };
    if (id === 'custom' && !S.period.from) {
      var n = new Date();
      S.period.from = new Date(n.getFullYear(), n.getMonth(), 1).getTime();
      S.period.to = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
    }
    save('period', S.period);
    render();
  }

  function csv() {
    var rows = [['التاريخ', 'الوقت', 'البنك', 'الحساب', 'البطاقة', 'النوع', 'المبلغ', 'العملة', 'التصنيف', 'الجهة', 'الرصيد', 'مستبعدة', 'نص الرسالة']];
    S.txs.forEach(function (t) {
      var a = accById(t.key);
      rows.push([isoDate(t.date), timeStr(t.date), bankLabel(t.bank), accName(a) + ' ' + accSub(a), t.card || '', t.type === 'credit' ? 'إيداع' : 'سحب',
        t.amount, t.currency, cat(t.category).name, t.merchant || '', t.balance == null ? '' : t.balance, S.excluded[t.id] ? 'نعم' : '', t.body]);
    });
    return rows.map(function (r) {
      return r.map(function (c) { c = String(c); return /[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c; }).join(',');
    }).join('\n');
  }

  function shareReport() {
    var v = cur(), a = v.key ? accById(v.key) : null;
    var list = inPeriod(ofAccount(S.txs, v.key));
    var t = totals(list);
    var lines = ['تقرير ' + accName(a) + (a ? ' (' + accSub(a) + ')' : ''), 'الفترة: ' + periodLabel(), '',
      'الإيداع: ' + fmt(t.inn) + ' ر.س (' + t.inCount + ')', 'السحب: ' + fmt(t.out) + ' ر.س (' + t.outCount + ')', 'الصافي: ' + fmt(t.net) + ' ر.س', '', 'المصروفات حسب التصنيف:'];
    byCategory(list, 'debit').list.forEach(function (c) { lines.push('• ' + cat(c.id).name + ': ' + fmt(c.sum) + ' ر.س (' + c.pct.toFixed(0) + '%)'); });
    var inc = byCategory(list, 'credit').list;
    if (inc.length) { lines.push('', 'الإيداعات حسب النوع:'); inc.forEach(function (c) { lines.push('• ' + cat(c.id).name + ': ' + fmt(c.sum) + ' ر.س'); }); }
    var text = lines.join('\n');
    if (A) A.shareText(text); else alert(text);
  }

  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]');
    if (!el) { hideTip(); return; }
    var act = el.getAttribute('data-act'), d = el.dataset, v = cur();
    switch (act) {
      case 'perm': if (A) A.requestPermission(); S.permAsked = true; break;
      case 'appSettings': if (A) A.openAppSettings(); break;
      case 'refresh': S.raw = null; render(); break;
      case 'settings': go({ v: 'settings' }); break;
      case 'back': window.goBack(); break;
      case 'period': setPeriod(d.id); break;
      case 'all': go({ v: 'account', key: null }); break;
      case 'acc': go({ v: 'account', key: d.key }); break;
      case 'type': v.type = d.type; v.cat = null; render(); break;
      case 'cat':
        if (v.v === 'home') { go({ v: 'account', key: null, type: d.type, cat: d.id }); break; }
        v.cat = v.cat === d.id ? null : d.id; v.type = d.type; render();
        var tx = document.getElementById('txs'); if (tx && v.cat) tx.scrollIntoView({ behavior: 'smooth' });
        break;
      case 'clearcat': v.cat = null; render(); break;
      case 'merchants': go({ v: 'merchants', key: v.key, cat: d.cat, type: d.type }); break;
      case 'tip': showTip(el); break;
      case 'tx': txSheet(d.id); break;
      case 'setcat': {
        var t = S.txs.filter(function (x) { return x.id === d.id; })[0];
        var all = document.getElementById('applyAll');
        var rk = t ? P.ruleKey(t) : '';
        if (t && rk && all && all.checked) {
          S.overrides[rk] = d.cat;
          // clear single overrides for similar transactions so the rule applies to all of them
          S.txs.forEach(function (x) { if (P.ruleKey(x) === rk) delete S.txCat[x.id]; });
          save('overrides', S.overrides);
        } else {
          S.txCat[d.id] = d.cat;
        }
        save('txCat', S.txCat);
        reparse(); closeSheet(); render();
        break;
      }
      case 'exclude':
        if (el.checked) S.excluded[d.id] = 1; else delete S.excluded[d.id];
        save('excluded', S.excluded); render();
        break;
      case 'rename': renameSheet(d.key); break;
      case 'saveAcc': {
        var name = document.getElementById('aliasInput').value.trim();
        var target = document.getElementById('mergeSel').value;
        if (name) S.aliases[d.key] = name; else delete S.aliases[d.key];
        var acc0 = accById(d.key), bn = document.getElementById('bankInput').value.trim();
        if (acc0) { if (bn && bn !== acc0.bank) S.bankNames[acc0.bank] = bn; else delete S.bankNames[acc0.bank]; save('bankNames', S.bankNames); }
        if (target) {
          S.merges[d.key] = target;
          Object.keys(S.merges).forEach(function (k) { if (S.merges[k] === d.key) S.merges[k] = target; });
        }
        save('aliases', S.aliases); save('merges', S.merges);
        reparse(); closeSheet();
        if (target && v.v === 'account' && v.key === d.key) v.key = target;
        render();
        break;
      }
      case 'delAcc': {
        var da = accById(d.key);
        if (!da || !confirm('حذف "' + accName(da) + '"؟ ما راح يقرأ رسائله مرة ثانية.')) break;
        // delete the account and anything merged into it
        S.deleted[d.key] = 1;
        Object.keys(S.merges).forEach(function (k) { if (S.merges[k] === d.key) S.deleted[k] = 1; });
        save('deleted', S.deleted); reparse(); closeSheet();
        S.stack = S.stack.filter(function (x) { return !(x.v === 'account' && x.key === d.key); });
        if (!S.stack.length) S.stack = [{ v: 'home' }];
        render(); if (A) A.toast('تم حذف الحساب');
        break;
      }
      case 'restoreAcc':
        delete S.deleted[d.key];
        Object.keys(S.merges).forEach(function (k) { if (S.merges[k] === d.key) delete S.deleted[k]; });
        save('deleted', S.deleted); reparse(); render();
        break;
      case 'cats': go({ v: 'cats' }); break;
      case 'newCat': catSheet(null, d.type || 'debit', d.tx); break;
      case 'editCat': catSheet(d.id); break;
      case 'pickIcon': {
        var ii = document.getElementById('catIcon'); if (ii) ii.value = d.icon;
        document.querySelectorAll('[data-act="pickIcon"]').forEach(function (b) { b.classList.toggle('on', b === el); });
        break;
      }
      case 'catType':
        document.querySelectorAll('[data-act="catType"]').forEach(function (b) { b.classList.toggle('on', b === el); });
        break;
      case 'saveCat': saveCat(d.id, d.tx); break;
      case 'delCat': {
        var dc = customCat(d.id);
        if (!dc || !confirm('حذف تصنيف "' + dc.name + '"؟ عملياته ترجع لتصنيفها التلقائي.')) break;
        S.custom = S.custom.filter(function (c) { return c.id !== d.id; });
        Object.keys(S.overrides).forEach(function (k) { if (S.overrides[k] === d.id) delete S.overrides[k]; });
        Object.keys(S.txCat).forEach(function (k) { if (S.txCat[k] === d.id) delete S.txCat[k]; });
        save('custom', S.custom); save('overrides', S.overrides); save('txCat', S.txCat);
        reparse(); closeSheet(); render();
        break;
      }
      case 'unmerge': S.merges = {}; save('merges', S.merges); reparse(); render(); break;
      case 'addSender': {
        var inp = document.getElementById('newSender'), s = inp.value.trim();
        if (s && S.senders.indexOf(s) < 0) { S.senders.push(s); save('senders', S.senders); S.raw = null; }
        render(); break;
      }
      case 'delSender': S.senders.splice(+d.i, 1); save('senders', S.senders); S.raw = null; render(); break;
      case 'skipped': go({ v: 'skipped' }); break;
      case 'export':
        if (A) A.saveFile('bank-transactions-' + isoDate(Date.now()) + '.csv', csv());
        else console.log(csv());
        break;
      case 'resetCats':
        if (confirm('مسح كل التصنيفات اليدوية؟')) { S.overrides = {}; S.txCat = {}; save('overrides', {}); save('txCat', {}); reparse(); render(); }
        break;
      case 'resetExcl': S.excluded = {}; save('excluded', {}); render(); break;
      case 'share': shareReport(); break;
    }
  });

  document.addEventListener('change', function (e) {
    var act = e.target.getAttribute('data-act');
    if (act !== 'from' && act !== 'to') return;
    var parts = e.target.value.split('-');
    var ms = parts.length === 3 ? new Date(+parts[0], +parts[1] - 1, +parts[2]).getTime() : null;
    S.period[act] = ms;
    save('period', S.period);
    render();
  });

  window.onPermission = function (ok) { S.permAsked = true; S.raw = null; render(); };
  window.onNewSms = function () { S.raw = null; render(); };
  var lastResume = Date.now();
  window.onResumeApp = function () {
    // re-read the inbox when coming back to the app after a while
    if (Date.now() - lastResume > 60000 && S.raw) { S.raw = null; render(); }
    lastResume = Date.now();
    if (A && A.hasPermission() && !S.raw) render();
  };

  // ---------------------------------------------------------------- misc
  var BANK_COLORS = { 'الراجحي': '#1f4fb4', 'الأهلي SNB': '#0f7a55', 'الرياض': '#2e6db8', 'ساب SAB': '#b8242a', 'الإنماء': '#8a5a2b', 'البلاد': '#b0652a', 'العربي الوطني': '#127a5b', 'الجزيرة': '#2b5a8a', 'الفرنسي': '#2b7a8a', 'STC Bank': '#5b2d90' };
  function bankColor(b) { return BANK_COLORS[b] || '#3a3b41'; }
  function initials(s) {
    s = String(s || '').replace(/^(بنك|مصرف)\s+/, '').replace(/^ال/, '');
    return s.slice(0, 2);
  }

  function demoSms() {
    var out = [], id = 1, now = Date.now(), day = 86400000;
    var shops = [['ALDREES 12', 55], ['STARBUCKS', 24], ['HUNGERSTATION', 68], ['PANDA RETAIL', 240], ['ALBAIK', 41], ['NAHDI PHARMACY', 85], ['CAREEM', 35], ['AMAZON.SA', 180], ['PETROMIN', 60], ['DANUBE', 310], ['NETFLIX.COM', 56], ['JAHEZ', 72]];
    for (var i = 0; i < 120; i++) {
      var dt = now - i * day * 0.9 - (i * 7919 % 36000000);
      var s = shops[i % shops.length], amt = (s[1] * (0.6 + (i * 37 % 80) / 100)).toFixed(2);
      if (i % 3 === 0) out.push({ id: id++, a: 'AlRajhiBank', d: dt, b: 'شراء\nبطاقة:4567* ;مدى-ابل باي\nمن:3456*\nمبلغ:SAR ' + amt + '\nلدى:' + s[0] + '\nفي:' + isoDate(dt) });
      else if (i % 3 === 1) out.push({ id: id++, a: 'SNB-AlAhli', d: dt, b: 'شراء عبر نقاط البيع\nبطاقة مدى: **1234\nمن: **5678\nمبلغ: ' + amt + ' SAR\nلدى: ' + s[0] + '\nالرصيد: ' + (8000 - i * 40).toFixed(2) + ' SAR' });
      else out.push({ id: id++, a: 'RiyadBank', d: dt, b: 'تم خصم مبلغ ' + amt + ' ريال من حسابك رقم ***9012 لدى ' + s[0] + '. الرصيد المتاح ' + (5000 - i * 20) + ' ريال' });
      if (i % 30 === 3) out.push({ id: id++, a: 'AlRajhiBank', d: dt - 3600e3, b: 'إيداع راتب\nمبلغ: SAR 14,500.00\nالى: 3456*' });
      if (i % 11 === 5) out.push({ id: id++, a: 'AlRajhiBank', d: dt - 7200e3, b: 'سداد فاتورة\nمفوتر: 001-STC\nمبلغ: SAR 230\nمن: 3456*' });
      if (i % 17 === 8) out.push({ id: id++, a: 'SNB-AlAhli', d: dt - 5400e3, b: 'حوالة واردة\nمبلغ: 1,500 SAR\nالى: **5678\nمن: سعد محمد' });
      if (i % 23 === 2) out.push({ id: id++, a: 'alinma', d: dt - 9000e3, b: 'سحب من الصراف الآلي\nمبلغ: 500 ر.س\nبطاقة: ***9876' });
    }
    return out;
  }

  render();
})();
