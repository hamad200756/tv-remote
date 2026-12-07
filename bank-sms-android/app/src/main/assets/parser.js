/* Bank SMS parser: turns raw SMS {a: sender, b: body, d: millis} into transactions.
 * Pure JavaScript so it can be tested with Node (see test/parser.test.js). */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- banks
  // Each entry: display name + regex matched against the SMS sender id.
  var BANKS = [
    { name: 'الراجحي', re: /rajhi/i },
    { name: 'الأهلي SNB', re: /snb|alahli|al-?ahli|ncb/i },
    { name: 'الرياض', re: /riyad/i },
    { name: 'ساب SAB', re: /^sab(b)?\b|sabb|^sab$/i },
    { name: 'العربي الوطني', re: /^anb|arab.?national/i },
    { name: 'الإنماء', re: /inma/i },
    { name: 'البلاد', re: /bilad/i },
    { name: 'الجزيرة', re: /jazira/i },
    { name: 'السعودي للاستثمار', re: /saib/i },
    { name: 'الفرنسي', re: /^bsf|fransi/i },
    { name: 'STC Bank', re: /stc.?(pay|bank)/i },
    { name: 'urpay', re: /urpay/i },
    { name: 'D360', re: /d360/i },
    { name: 'ميم', re: /^meem/i },
    { name: 'الخليج الدولي', re: /^gib|meem/i },
    { name: 'تمارا', re: /tamara/i },
    { name: 'تابي', re: /tabby/i },
    { name: 'بنك الإمارات دبي', re: /emirates.?nbd|enbd/i },
    { name: 'أبوظبي الأول', re: /^fab$|fabank/i },
    { name: 'الكويت الوطني', re: /^nbk/i },
    { name: 'بيت التمويل', re: /kfh/i },
    { name: 'قطر الوطني', re: /^qnb/i },
    { name: 'مسقط', re: /bankmuscat|muscat/i },
    { name: 'البحرين الوطني', re: /^nbb/i },
    { name: 'بنك', re: /bank|بنك|مصرف/i }
  ];

  function bankName(sender, custom) {
    var s = (sender || '').trim();
    if (custom) {
      for (var i = 0; i < custom.length; i++) {
        if (custom[i] && s.toLowerCase() === String(custom[i]).trim().toLowerCase()) {
          return guessBank(s) || s;
        }
      }
    }
    return guessBank(s);
  }

  function guessBank(s) {
    for (var i = 0; i < BANKS.length; i++) {
      if (BANKS[i].re.test(s)) return BANKS[i].name === 'بنك' ? s : BANKS[i].name;
    }
    return null;
  }

  // ---------------------------------------------------------------- text helpers
  function normalize(t) {
    return String(t || '')
      .replace(/[٠-٩]/g, function (c) { return String(c.charCodeAt(0) - 0x0660); })
      .replace(/[۰-۹]/g, function (c) { return String(c.charCodeAt(0) - 0x06F0); })
      .replace(/٫/g, '.')       // Arabic decimal separator
      .replace(/٬/g, ',')       // Arabic thousands separator
      .replace(/[‎‏‪-‮⁦-⁩]/g, '') // bidi marks
      .replace(/\r/g, '\n')
      .replace(/[ \t ]+/g, ' ');
  }

  function num(s) {
    if (!s) return NaN;
    s = s.replace(/\s/g, '');
    // "1.234,50" (European) -> rare; treat comma as thousands unless it is the only separator with 2 decimals.
    if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
    else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');
    else s = s.replace(/,/g, '');
    return parseFloat(s);
  }

  var NUM = '(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:[.,]\\d+)?)';
  var CUR = '(SAR|SR|S\\.R|ر\\.?\\s?س\\.?|ريال(?:\\s*سعودي)?|رس|USD|\\$|EUR|€|GBP|£|AED|درهم|KWD|BHD|QAR|OMR|EGP|JOD|TRY|INR|دولار|يورو)';
  var BAL_LABEL = '(?:الرصيد(?:\\s*(?:المتاح|المتبقي|الحالي|الجديد))?|رصيدك(?:\\s*(?:المتاح|الحالي))?|رصيد|المتاح|Available\\s*Balance|Avail(?:able)?\\.?\\s*Bal(?:ance)?|Balance|Bal\\.?|Available\\s*limit|الحد\\s*المتاح)';

  var CUR_MAP = {
    'sar': 'SAR', 'sr': 'SAR', 's.r': 'SAR', 'رس': 'SAR', 'ريال': 'SAR',
    'usd': 'USD', '$': 'USD', 'دولار': 'USD', 'eur': 'EUR', '€': 'EUR', 'يورو': 'EUR',
    'gbp': 'GBP', '£': 'GBP', 'aed': 'AED', 'درهم': 'AED', 'kwd': 'KWD', 'bhd': 'BHD',
    'qar': 'QAR', 'omr': 'OMR', 'egp': 'EGP', 'jod': 'JOD', 'try': 'TRY', 'inr': 'INR'
  };
  function curCode(c) {
    if (!c) return null;
    var k = c.toLowerCase().replace(/\s+/g, '');
    if (/^ر\.?س\.?$/.test(k) || /^ريال/.test(k)) return 'SAR';
    return CUR_MAP[k] || c.toUpperCase();
  }

  // ---------------------------------------------------------------- filters
  var SKIP = /(رمز\s*(?:التحقق|التفعيل|الدخول|سري|المرور|العملية)|كلمة\s*(?:المرور|السر)|\bOTP\b|one.?time|verification\s*code|passcode|\bcode\b\s*[:is]|لا\s*تشارك|do\s*not\s*share|مرفوض|رفض(?:ت)?\s*(?:العملية|عملية)|declined|rejected|لم\s*تتم|غير\s*ناجح|فشل(?:ت)?|failed|رصيد(?:ك)?\s*غير\s*كا[في]|insufficient|محاولة|attempt|سيتم\s*(?:خصم|سداد)|will\s*be\s*(?:debited|deducted)|تذكير|reminder|مستحق(?:ة)?\s*(?:بتاريخ|في)|due\s*(?:on|date)|عرض|خصم\s*\d+\s*%|\d+\s*%\s*(?:خصم|off)|promo|offer)/i;

  var CREDIT = /(استرداد|إسترداد|استرجاع|إسترجاع|مسترد|مرتجع|refund|reversal|reversed|عكس\s*عملية|حوال[ةه]\s*(?:\S+\s*){0,2}وارد[ةه]|وارد[ةه]|incoming|إيداع|ايداع|أودع|اودع|deposit|راتب|salary|payroll|إضافة|اضافة|أضيف|اضيف|credited|credit\s*(?:transfer|alert)|\bcredit\b|received|استلام|استلمت|تحويل\s*إلى\s*حسابك|تحويل\s*الى\s*حسابك|إلى\s*حسابك|الى\s*حسابك|في\s*حسابك|to\s*your\s*account|cashback|كاش\s*باك)/i;

  var DEBIT = /(شراء|مشتريات|purchase|نقاط\s*البيع|\bPOS\b|سحب|withdraw|خصم|مخصوم|debited|\bdebit\b|سداد|سدد|payment|paid|دفع|مدفوعات|صادر[ةه]|outgoing|حوال[ةه]|تحويل|transfer|sent|أرسلت|ارسلت|اشتراك|subscription|رسوم|fees?|عمول[ةه]|charge|ابل\s*باي|apple\s*pay|mada\s*pay|مدى\s*باي|من\s*حسابك|from\s*your\s*account)/i;

  // ---------------------------------------------------------------- field extraction
  function findBalance(t) {
    var re = new RegExp(BAL_LABEL + '\\s*(?:هو|is|:|=)?\\s*(?:' + CUR + '\\s*)?:?\\s*(-?)\\s*' + NUM + '\\s*(?:' + CUR + ')?', 'i');
    var m = t.match(re);
    if (!m) return { value: null, rest: t };
    var v = num(m[3]);
    if (m[2] === '-') v = -v;
    return { value: isNaN(v) ? null : v, rest: t.replace(m[0], ' ') };
  }

  function findAmount(t) {
    var res = [
      // label + optional currency + number
      new RegExp('(?:مبلغ|بمبلغ|المبلغ|قيمة|بقيمة|القيمة|Amount|Amt|Value|Total|SAR\\s*Amount)\\s*(?:العملية|الشراء|السحب|الإيداع|الايداع|التحويل)?\\s*[:：=]?\\s*' + CUR + '?\\s*' + NUM + '\\s*' + CUR + '?', 'i'),
      new RegExp(CUR + '\\s*[:：]?\\s*' + NUM, 'i'),
      new RegExp(NUM + '\\s*' + CUR, 'i')
    ];
    for (var i = 0; i < res.length; i++) {
      var m = t.match(res[i]);
      if (!m) continue;
      var cur, n;
      if (i === 0) { cur = m[1] || m[3]; n = m[2]; }
      else if (i === 1) { cur = m[1]; n = m[2]; }
      else { cur = m[2]; n = m[1]; }
      var v = num(n);
      if (!isNaN(v) && v > 0) {
        // prefer an SAR amount if the message also has one (foreign purchases)
        var code = curCode(cur) || 'SAR';
        if (code !== 'SAR') {
          var sar = t.match(new RegExp('(?:SAR|SR|ر\\.?\\s?س\\.?|ريال)\\s*[:：]?\\s*' + NUM + '|' + NUM + '\\s*(?:SAR|SR|ر\\.?\\s?س\\.?|ريال)', 'i'));
          if (sar) {
            var sv = num(sar[1] || sar[2]);
            if (!isNaN(sv) && sv > 0) return { value: sv, cur: 'SAR', orig: v, origCur: code };
          }
        }
        return { value: v, cur: code };
      }
    }
    return null;
  }

  // account / card last digits
  function findAccount(t) {
    var acc = null, card = null, m;
    var accRe = /(?:من\s*حساب|الى\s*حساب|إلى\s*حساب|حسابك|حساب(?:\s*رقم)?|الحساب|رقم\s*الحساب|Account(?:\s*No\.?)?|Acc(?:t)?\.?(?:\s*No\.?)?|A\/C|IBAN|آيبان|ايبان)\s*[:：#]?\s*(?:رقم)?\s*[:：]?\s*(?:[*xX•.#\-]+\s*)?(\d{2,})(?:[*xX•]+)?/i;
    var cardRe = /(?:بطاق[ةه](?:\s*(?:مدى|ائتمان(?:ية)?|ائتمانيه|فيزا|ماستركارد|مسبقة\s*الدفع|الصراف))?|البطاق[ةه]|Card(?:\s*No\.?)?|Credit\s*Card|Debit\s*Card|مدى|mada|فيزا|visa|mastercard|ماستر\s*كارد)\s*[:：#]?\s*(?:رقم)?\s*[:：]?\s*(?:[*xX•.#\-]+\s*)?(\d{2,})(?:[*xX•]+)?/i;
    m = t.match(accRe); if (m) acc = m[1];
    m = t.match(cardRe); if (m) card = m[1];
    // Al Rajhi style "من:3456*" / "الى:3456*" (digits followed by star)
    if (!acc) {
      m = t.match(/(?:^|\n|\s)(?:من|الى|إلى|From|To)\s*[:：]\s*[*xX•]*\s*(\d{3,})\s*[*xX•]+/i)
        || t.match(/(?:^|\n|\s)(?:من|الى|إلى|From|To)\s*[:：]\s*[*xX•]+\s*(\d{3,})/i);
      if (m) acc = m[1];
    }
    if (!acc && !card) {
      m = t.match(/[*xX•]{2,}\s*(\d{3,6})\b/) || t.match(/\b(\d{4})\s*[*xX•]{2,}/);
      if (m) acc = m[1];
    }
    function tail(x) { return x ? x.slice(-4) : null; }
    return { account: tail(acc), card: tail(card) };
  }

  var STOP = /\s+(?:في|بتاريخ|يوم|بتاريخ|on|at\s+\d|date|الوقت|الساعة|time|رصيد|الرصيد|balance|bal\b|مبلغ|بمبلغ|amount|من\s*بطاق|من\s*حساب|بواسطة|عبر\s*بطاق|ref|المرجع)\b.*$/i;
  function clean(s) {
    if (!s) return null;
    s = s.split('\n')[0].replace(STOP, '').replace(/[;؛,،|]+.*$/, '');
    s = s.replace(/^[\s:：\-]+|[\s:：\-.]+$/g, '').trim();
    if (!s || /^[\d*xX•\s\-/:.]+$/.test(s)) return null; // just digits/masks
    if (s.length > 40) s = s.slice(0, 40).trim();
    return s;
  }

  function findMerchant(t, type) {
    var labels = [
      /(?:لدى|لدي|عند|التاجر|المتجر|merchant|At|at)\s*[:：]\s*([^\n]+)/,
      /(?:لدى|لدي|عند)\s+([^\n]+)/,
      /(?:مفوتر|المفوتر|الجهة|جهة\s*الدفع|Biller|الخدمة)\s*[:：]?\s*([^\n]+)/i,
      /(?:\bat\b|\bfrom\b\s+(?=[A-Za-z]))\s+([A-Za-z][^\n]+)/,
      /(?:مكان\s*السحب|الموقع|location|ATM)\s*[:：]\s*([^\n]+)/i
    ];
    if (type === 'credit') {
      labels.push(/(?:من|المرسل|المحول|From|Sender)\s*[:：]?\s*([^\n]+)/i);
    } else {
      labels.push(/(?:إلى|الى|المستفيد|لـ|To|Beneficiary)\s*[:：]\s*([^\n]+)/i);
    }
    for (var i = 0; i < labels.length; i++) {
      var m = t.match(labels[i]);
      if (m) {
        var c = clean(m[1]);
        if (c) return c;
      }
    }
    return null;
  }

  function findTitle(t) {
    var first = t.split('\n').map(function (x) { return x.trim(); }).filter(Boolean)[0] || '';
    first = first.replace(/[:：].*$/, '').trim();
    if (first.length > 36) first = first.slice(0, 36) + '…';
    return first;
  }

  // ---------------------------------------------------------------- categories
  var CATEGORIES = [
    { id: 'fuel', name: 'وقود وبنزين', icon: '⛽', re: /(بنزين|وقود|محط[ةه]|fuel|petrol|gas\s*station|aldrees|الدريس|petromin|بترومين|sasco|ساسكو|naft|نفط|sahel|ساهل|aramco|أرامكو|ارامكو|adnoc|enoc|eppco|meeran|ميرا|tasheel|تسهيل|\bbtc\b|car\s*wash|مغسل[ةه]|غسيل\s*سيارات|petrolube|zaitun|خدمات\s*السيار)/i },
    { id: 'food', name: 'مطاعم وكافيهات', icon: '🍔', re: /(مطعم|مطاعم|كافيه|كوفي|قهو[ةه]|بوفي[ةه]|مخبز|حلويات|شاورما|برجر|بيتزا|restaurant|resturant|\brest\b|cafe|café|coffee|kitchen|grill|burger|pizza|shawarma|bakery|sweets|donut|starbucks|ستاربكس|mcdonald|ماكدونالدز|kfc|كنتاكي|albaik|البيك|herfy|هرفي|kudu|كودو|maestro|domino|دومينوز|hardee|هارديز|burger\s*king|subway|dunkin|tim\s*hortons|barn'?s|بارنز|half\s*million|dr\.?\s*cafe|caribou|shake\s*shack|five\s*guys|texas|popeyes|pizza\s*hut|little\s*caesars|baskin|جاهز|jahez|هنقرستيشن|hunger\s*station|hungerstation|talabat|طلبات|mrsool|مرسول|toyou|تويو|chefz|ذا\s*شفز|careem\s*food|keeta|كيتا|nana\s*food|deliveroo|ubereats|zomato|swiggy|food)/i },
    { id: 'grocery', name: 'سوبرماركت وبقالة', icon: '🛒', re: /(بقال[ةه]|تموينات|سوبر\s*ماركت|هايبر|ماركت|supermarket|hypermarket|market|grocery|\bmart\b|panda|بنده|danube|الدانوب|othaim|العثيم|tamimi|التميمي|carrefour|كارفور|lulu|لولو|farm\s*superstores|المزرعة|bin\s*dawood|بن\s*داود|manuel|مانويل|nesto|نستو|hyper|\bnana\b|نعناع|ninja|نينجا|al\s*sadhan|السدحان|\bmeed\b|\bspar\b|aswaq|أسواق|اسواق|baqala|tamween)/i },
    { id: 'bills', name: 'سداد فواتير', icon: '🧾', re: /(سداد|فاتور[ةه]|فواتير|مفوتر|sadad|bill|biller|كهرباء|electric|\bsec\b|السعودية\s*للكهرباء|مياه|المياه|water|\bnwc\b|stc|اس\s*تي\s*سي|الاتصالات|mobily|موبايلي|zain|زين|virgin|فيرجن|lebara|ليبارا|\bsalam\b|redbull\s*mobile|internet|انترنت|إنترنت|fiber|فايبر|gas\s*bill|غاز)/i },
    { id: 'gov', name: 'خدمات حكومية', icon: '🏛️', re: /(أبشر|ابشر|absher|مرور|traffic|مخالف[ةه]|الجوازات|passport|jawazat|وزار[ةه]|ministry|بلدي[ةه]|baladi|momra|حكومي|gov\b|government|efaa|إيفاء|ايفاء|najiz|ناجز|zatca|الزكاة|الضريب[ةه]|تأشير[ةه]|visa\s*fee|iqama|إقام[ةه]|اقام[ةه]|muqeem|مقيم|qiwa|gosi|التأمينات|نفاذ|tawakkalna)/i },
    { id: 'transport', name: 'مواصلات وتنقل', icon: '🚗', re: /(uber|أوبر|اوبر|careem|كريم|bolt|jeeny|جيني|kaiian|taxi|تاكسي|ليموزين|limousine|parking|مواقف|باركن|\bsar\s*train|قطار|train|metro|مترو|حافل[ةه]|bus|saptco|سابتكو|تأجير\s*سيارات|rent\s*a\s*car|yelo|يلو|budget|lumi|لومي|theeb|ذيب|hertz|toll|سالك|salik|darb|درب)/i },
    { id: 'travel', name: 'سفر وفنادق', icon: '✈️', re: /(طيران|airline|airways|\bair\b|saudia|السعودية\s*للطيران|flynas|طيران\s*ناس|flyadeal|أديل|اديل|emirates|qatar\s*airways|etihad|فندق|hotel|resort|منتجع|booking\.com|booking|agoda|airbnb|almosafer|المسافر|tajawal|تجول|expedia|wego|ويقو|gathern|قذرن|marriott|hilton|hyatt|holiday\s*inn|شقق\s*فندقي[ةه]|travel|سفر)/i },
    { id: 'health', name: 'صحة وصيدليات', icon: '💊', re: /(صيدلي[ةه]|pharmacy|pharma|nahdi|النهدي|dawaa|الدواء|whites|وايتس|مستشفى|مستوصف|hospital|clinic|عيادة|عيادات|مجمع\s*طبي|medical|medic|dental|أسنان|اسنان|مختبر|\blab\b|optic|بصريات|نظارات|sulaiman\s*al\s*habib|الحبيب|dallah|دله|mouwasat|المواساة|seha|صحتي|تأمين\s*طبي|bupa|بوبا|tawuniya|التعاونية)/i },
    { id: 'shopping', name: 'تسوق', icon: '🛍️', re: /(amazon|أمازون|امازون|noon|(?:^|\s)نون(?:\s|$)|shein|شي\s*ان|namshi|نمشي|jarir|جرير|extra|اكسترا|إكسترا|ikea|ايكيا|centrepoint|centerpoint|سنتربوينت|\bmax\b|ماكس|h&m|zara|زارا|mango|adidas|nike|sun\s*&?\s*sand|سن\s*اند\s*ساند|virgin\s*megastore|apple\s*store|samsung|saco|ساكو|\bace\b|home\s*centre|redtag|ريدتاق|splash|سبلاش|lc\s*waikiki|وايكيكي|aliexpress|temu|تيمو|trendyol|ترينديول|ounass|golden\s*scent|قولدن|عطور|perfume|عبدالصمد|ajmal|أجمل|arabian\s*oud|العربية\s*للعود|مول|mall|متجر|store|shop|boutique|بوتيك|ملابس|أحذية|احذي[ةه]|مكتب[ةه]|electronics|الكترونيات|إلكترونيات|tamara|تمارا|tabby|تابي)/i },
    { id: 'subs', name: 'اشتراكات وتطبيقات', icon: '📱', re: /(netflix|نتفلكس|نتفليكس|spotify|سبوتيفاي|anghami|أنغامي|انغامي|shahid|شاهد|osn|starz|disney|youtube|يوتيوب|apple\.com|itunes|apple\s*services|google\s*\*|google\s*play|google\s*one|playstation|psn|xbox|steam|nintendo|microsoft|office\s*365|chatgpt|openai|anthropic|claude|icloud|amazon\s*prime|prime\s*video|\btod\b|watch\s*it|snapchat|tiktok|\bmeta\b|facebook|linkedin|canva|adobe|dropbox|zoom|اشتراك|subscription)/i },
    { id: 'edu', name: 'تعليم', icon: '🎓', re: /(مدرس[ةه]|مدارس|school|جامع[ةه]|university|كلي[ةه]|college|academy|أكاديمي[ةه]|اكاديمي[ةه]|معهد|institute|دور[ةه]\s*تدريبي[ةه]|course|udemy|coursera|رياض\s*أطفال|حضان[ةه]|nursery|tuition)/i },
    { id: 'fun', name: 'ترفيه', icon: '🎬', re: /(سينما|cinema|vox|موفي|muvi|amc|empire|ترفيه|entertainment|ملاهي|theme\s*park|boulevard|بوليفارد|موسم|season|webook|وي\s*بوك|ticket|تذاكر|تذكر[ةه]|bowling|بولينج|gym|جيم|fitness|نادي|club|سبا|spa|صالون|salon|حلاق|barber)/i },
    { id: 'cash', name: 'سحب نقدي', icon: '🏧', re: /(سحب\s*(?:نقدي|صراف|من\s*الصراف|من\s*جهاز)|صراف\s*آلي|صراف\s*الي|الصراف|\batm\b|cash\s*withdrawal|withdrawal|سحب\s*نقد)/i },
    { id: 'transfer_out', name: 'حوالات صادرة', icon: '↗️', re: /(حوال[ةه]|تحويل|transfer|sent|أرسلت|ارسلت|سريع|sarie|instant\s*payment|مدفوعات\s*فوري[ةه]|stc\s*pay|urpay|ويسترن|western\s*union|enjaz|إنجاز|انجاز|telemoney|تيلي\s*موني)/i },
    { id: 'fees', name: 'رسوم بنكية', icon: '🏦', re: /(رسوم|عمول[ةه]|fee|fees|charge|commission|ضريب[ةه]\s*القيم[ةه]|vat\s*on|annual\s*fee|اشتراك\s*البطاق[ةه]|فائد[ةه]|interest)/i },
    { id: 'loan', name: 'أقساط وتمويل', icon: '📆', re: /(قسط|أقساط|اقساط|installment|تمويل|finance|loan|قرض|إيجار|ايجار|rent\b|ejar|إيجار|بطاق[ةه]\s*ائتمان.*سداد|سداد\s*بطاق[ةه])/i },
    { id: 'charity', name: 'تبرعات وزكاة', icon: '🤲', re: /(تبرع|donation|صدق[ةه]|زكا[ةه]|zakat|إحسان|احسان|ehsan|جمعي[ةه]|charity|خيري[ةه]|sadaqa)/i },
    { id: 'other', name: 'أخرى', icon: '•', re: null }
  ];

  var CREDIT_CATEGORIES = [
    { id: 'salary', name: 'راتب', icon: '💼', re: /(راتب|رواتب|salary|payroll|مسير)/i },
    { id: 'refund', name: 'استرداد', icon: '↩️', re: /(استرداد|إسترداد|استرجاع|إسترجاع|مسترد|مرتجع|refund|reversal|reversed|عكس|cashback|كاش\s*باك)/i },
    { id: 'transfer_in', name: 'حوالات واردة', icon: '↙️', re: /(حوال[ةه]|تحويل|transfer|وارد|incoming|received|استلام)/i },
    { id: 'deposit', name: 'إيداع', icon: '💵', re: /(إيداع|ايداع|deposit|أودع|اودع|نقد)/i },
    { id: 'income_other', name: 'دخل آخر', icon: '➕', re: null }
  ];

  var ALL_CATEGORIES = CATEGORIES.concat(CREDIT_CATEGORIES);
  var CAT_BY_ID = {};
  ALL_CATEGORIES.forEach(function (c) { CAT_BY_ID[c.id] = c; });

  function merchantKey(m) {
    if (!m) return '';
    return String(m).toLowerCase()
      .replace(/[\d#*\-_.]+/g, ' ')
      .replace(/\b(ksa|sa|riyadh|jeddah|dammam|الرياض|جدة|جده|الدمام|branch|فرع|llc|co|company|شركة|مؤسسة|est)\b/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }

  // Key that groups "similar" transactions so a category chosen for one applies to all of them:
  // the merchant, else the biller (bills often only carry a biller number), else the message title.
  function ruleKey(tx) {
    var m = merchantKey(tx.merchant);
    if (m) return m;
    if (tx.biller) return 'biller:' + tx.biller.toLowerCase().replace(/\s+/g, ' ');
    var t = String(tx.title || '').toLowerCase().replace(/[\d*:#\-_.…]+/g, ' ').replace(/\s+/g, ' ').trim();
    return t ? 'title:' + tx.type + ':' + t : '';
  }

  function customMatch(tx, custom) {
    if (!custom) return null;
    var hay = ((tx.merchant || '') + ' ' + (tx.biller || '') + ' ' + (tx.body || '')).toLowerCase();
    for (var i = 0; i < custom.length; i++) {
      var c = custom[i];
      if (!c || (c.type && c.type !== tx.type) || !c.kw || !c.kw.length) continue;
      for (var j = 0; j < c.kw.length; j++) {
        var k = String(c.kw[j] || '').trim().toLowerCase();
        if (k && hay.indexOf(k) >= 0) return c.id;
      }
    }
    return null;
  }

  function categorize(tx, overrides, custom) {
    var valid = function (id) {
      if (CAT_BY_ID[id]) return true;
      if (custom) for (var i = 0; i < custom.length; i++) if (custom[i] && custom[i].id === id) return true;
      return false;
    };
    var key = ruleKey(tx);
    if (overrides && key && overrides[key] && valid(overrides[key])) return overrides[key];
    var cm = customMatch(tx, custom);
    if (cm) return cm;
    var list = tx.type === 'credit' ? CREDIT_CATEGORIES : CATEGORIES;
    var hay = (tx.merchant || '') + ' \n ' + (tx.biller || '') + ' \n ' + (tx.title || '');
    var body = tx.body || '';
    var i, c;
    // merchant/title first (more specific), then whole body
    for (i = 0; i < list.length; i++) { c = list[i]; if (c.re && c.re.test(hay)) return c.id; }
    for (i = 0; i < list.length; i++) { c = list[i]; if (c.re && c.re.test(body)) return c.id; }
    return list[list.length - 1].id;
  }

  // ---------------------------------------------------------------- main parse
  function parseSms(sms, opts) {
    opts = opts || {};
    var bank = bankName(sms.a, opts.senders);
    if (!bank) return null;
    var t = normalize(sms.b);
    if (SKIP.test(t)) return { skipped: 'filtered', bank: bank };

    var bal = findBalance(t);
    var amt = findAmount(bal.rest);
    if (!amt) return { skipped: 'no-amount', bank: bank };

    var isCredit = CREDIT.test(bal.rest);
    var isDebit = DEBIT.test(bal.rest);
    var type = null;
    if (isCredit && !isDebit) type = 'credit';
    else if (isDebit && !isCredit) type = 'debit';
    else if (isCredit && isDebit) {
      // Strong credit words win (refund of a purchase, incoming transfer...)
      if (/(استرداد|إسترداد|استرجاع|مسترد|مرتجع|refund|reversal|وارد[ةه]|incoming|إيداع|ايداع|deposit|راتب|salary|credited|إلى\s*حسابك|الى\s*حسابك|to\s*your\s*account|cashback)/i.test(bal.rest)
        && !/(صادر[ةه]|outgoing|من\s*حسابك|from\s*your\s*account|debited)/i.test(bal.rest)) type = 'credit';
      else type = 'debit';
    }
    if (!type) return { skipped: 'no-type', bank: bank };

    var acc = findAccount(bal.rest);
    var tx = {
      id: sms.id != null ? String(sms.id) : (sms.d + ':' + t.length),
      date: sms.d,
      sender: sms.a,
      bank: bank,
      account: acc.account,
      card: acc.card,
      type: type,
      amount: Math.round(amt.value * 100) / 100,
      currency: amt.cur,
      origAmount: amt.orig,
      origCurrency: amt.origCur,
      balance: bal.value,
      title: findTitle(t),
      merchant: findMerchant(bal.rest, type),
      body: t.trim()
    };
    var bm = bal.rest.match(/(?:مفوتر|المفوتر|الجهة|Biller)\s*[:：]?\s*([^\n;؛,،]+)/i);
    if (bm) tx.biller = bm[1].trim().slice(0, 40) || null;
    tx.category = categorize(tx, opts.overrides, opts.custom);
    return tx;
  }

  // Groups key: bank + account (falls back to card, then "unknown")
  function accountKey(tx) {
    if (tx.account) return tx.bank + '|A' + tx.account;
    if (tx.card) return tx.bank + '|C' + tx.card;
    return tx.bank + '|?';
  }

  function parseAll(list, opts) {
    var out = [], skipped = [], seen = {};
    for (var i = 0; i < list.length; i++) {
      var r = parseSms(list[i], opts);
      if (!r) continue;
      if (r.skipped) { skipped.push({ sms: list[i], reason: r.skipped, bank: r.bank }); continue; }
      var dk = r.body + '|' + Math.round(r.date / 60000);
      if (seen[dk]) continue; // duplicate SMS
      seen[dk] = 1;
      r.accountKey = accountKey(r);
      out.push(r);
    }
    out.sort(function (a, b) { return b.date - a.date; });
    return { transactions: out, skipped: skipped };
  }

  var api = {
    parseSms: parseSms, parseAll: parseAll, categorize: categorize, merchantKey: merchantKey, ruleKey: ruleKey,
    accountKey: accountKey, bankName: bankName, normalize: normalize,
    CATEGORIES: CATEGORIES, CREDIT_CATEGORIES: CREDIT_CATEGORIES, CAT_BY_ID: CAT_BY_ID
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BankParser = api;
})(this);
