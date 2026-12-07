// Run: node bank-sms-android/test/parser.test.js
const assert = require('assert');
const P = require('../app/src/main/assets/parser.js');

const D = Date.UTC(2026, 10, 15, 9, 0);
let n = 0;
function sms(a, b) { return { id: ++n, a, b, d: D + n * 3600e3 }; }

const cases = [
  [sms('AlRajhiBank', 'شراء\nبطاقة:4567* ;مدى-ابل باي\nمن:3456*\nمبلغ:SAR 45.50\nلدى:ALDREES 4\nفي:26-11-12 08:45'),
    { type: 'debit', amount: 45.5, account: '3456', card: '4567', merchant: 'ALDREES 4', category: 'fuel' }],
  [sms('AlRajhiBank', 'شراء إنترنت\nبطاقة: 1234;فيزا\nمبلغ: SAR 25.00\nلدى: HUNGERSTATION\nفي: 26-11-12 14:30'),
    { type: 'debit', amount: 25, card: '1234', merchant: 'HUNGERSTATION', category: 'food' }],
  [sms('AlRajhiBank', 'حوالة محلية واردة\nعبر:سريع\nمبلغ:SAR 5,000\nالى:3456*\nمن:محمد عبدالله\nفي:26-11-12 10:00'),
    { type: 'credit', amount: 5000, account: '3456', category: 'transfer_in', merchant: 'محمد عبدالله' }],
  [sms('AlRajhiBank', 'إيداع راتب\nمبلغ: SAR 12,500.00\nالى: 3456*\nفي: 26-11-27'),
    { type: 'credit', amount: 12500, account: '3456', category: 'salary' }],
  [sms('SNB-AlAhli', 'شراء عبر نقاط البيع\nبطاقة مدى: **1234\nمن: **5678\nمبلغ: 35.00 SAR\nلدى: STARBUCKS\nفي: 12/11/26 10:20\nالرصيد: 1,234.56 SAR'),
    { type: 'debit', amount: 35, card: '1234', account: '5678', merchant: 'STARBUCKS', balance: 1234.56, category: 'food' }],
  [sms('RiyadBank', 'تم خصم مبلغ 150.00 ريال من حسابك رقم ***1234 لدى PANDA RETAIL CO في 2026/11/12. الرصيد المتاح 1,200.00 ريال'),
    { type: 'debit', amount: 150, account: '1234', category: 'grocery', balance: 1200 }],
  [sms('RiyadBank', 'تم إيداع مبلغ ٥٠٠٫٠٠ ريال في حسابك رقم ****1234'),
    { type: 'credit', amount: 500, account: '1234', category: 'deposit' }],
  [sms('AlRajhiBank', 'سداد فاتورة\nمفوتر: 001-STC\nفاتورة: 0555xxxx\nمبلغ: SAR 230\nمن: 3456*\nفي: 26-11-10'),
    { type: 'debit', amount: 230, account: '3456', category: 'bills' }],
  [sms('alinma', 'سحب من الصراف الآلي\nمبلغ: 500 ر.س\nبطاقة: ***9876\nمكان السحب: RIYADH OLAYA'),
    { type: 'debit', amount: 500, card: '9876', category: 'cash' }],
  [sms('SAB', 'Purchase\nCard: **4321\nAmount: SAR 89.00\nAt: CAREEM\nBalance: SAR 3,210.00'),
    { type: 'debit', amount: 89, card: '4321', merchant: 'CAREEM', category: 'transport', balance: 3210 }],
  [sms('AlRajhiBank', 'شراء دولي\nبطاقة:1111* ;فيزا\nمبلغ:USD 15.99\nبـ:SAR 60.12\nلدى:NETFLIX.COM\nدولة:USA'),
    { type: 'debit', amount: 60.12, currency: 'SAR', category: 'subs' }],
  [sms('AlRajhiBank', 'استرداد مبلغ عملية شراء\nبطاقة:4567*\nمبلغ:SAR 99\nمن:NOON'),
    { type: 'credit', amount: 99, category: 'refund' }],
  [sms('AlRajhiBank', 'حوالة محلية صادرة\nمن:3456*\nمبلغ:SAR 1,000\nالى:خالد سعد\nالرسوم:SAR 0.5'),
    { type: 'debit', amount: 1000, account: '3456', category: 'transfer_out', merchant: 'خالد سعد' }],
  [sms('BankAlbilad', 'تم سداد مبلغ 320 ريال لفاتورة الكهرباء من حساب 7788'),
    { type: 'debit', amount: 320, account: '7788', category: 'bills' }],
];

const skipCases = [
  sms('AlRajhiBank', 'رمز التحقق: 4455 لعملية شراء بمبلغ 50 SAR لدى AMAZON. لا تشارك الرمز'),
  sms('SNB-AlAhli', 'عملية مرفوضة: رصيد غير كاف. مبلغ 200 SAR لدى JARIR'),
  sms('0555123456', 'مبلغ 500 ريال تحويل'), // not a bank sender
];

let fail = 0;
for (const [s, exp] of cases) {
  const r = P.parseSms(s);
  try {
    assert.ok(r && !r.skipped, 'not parsed: ' + JSON.stringify(r));
    for (const k of Object.keys(exp)) assert.deepStrictEqual(r[k], exp[k], k + ': got ' + JSON.stringify(r[k]) + ' expected ' + JSON.stringify(exp[k]));
  } catch (e) {
    fail++; console.log('FAIL', JSON.stringify(s.b.slice(0, 50)), '\n   ', e.message, '\n   ', JSON.stringify(r));
  }
}
for (const s of skipCases) {
  const r = P.parseSms(s);
  if (r && !r.skipped) { fail++; console.log('FAIL should skip', s.b.slice(0, 40), JSON.stringify(r)); }
}
const all = P.parseAll(cases.map(c => c[0]).concat([cases[0][0]]));
assert.strictEqual(all.transactions.length, cases.length, 'dedupe');

// similar-transaction rules and custom categories
{
  const bill1 = P.parseSms(sms('AlRajhiBank', 'سداد فاتورة\nمفوتر: 090\nمبلغ: SAR 120\nمن: 3456*'));
  const bill2 = P.parseSms(sms('AlRajhiBank', 'سداد فاتورة\nمفوتر: 090\nمبلغ: SAR 95\nمن: 3456*'));
  assert.ok(P.ruleKey(bill1) && P.ruleKey(bill1) === P.ruleKey(bill2), 'bills share a rule key');
  const custom = [{ id: 'c_baqala', name: 'بقالة', icon: '🥫', type: 'debit', kw: ['baqala', 'بقالة'] }];
  const ov = {}; ov[P.ruleKey(bill1)] = 'c_baqala';
  const again = P.parseSms(sms('AlRajhiBank', 'سداد فاتورة\nمفوتر: 090\nمبلغ: SAR 70\nمن: 3456*'), { overrides: ov, custom });
  assert.strictEqual(again.category, 'c_baqala', 'override to custom category');
  const kw = P.parseSms(sms('AlRajhiBank', 'شراء\nبطاقة:4567*\nمبلغ:SAR 12\nلدى:BAQALA AL NOOR'), { custom });
  assert.strictEqual(kw.category, 'c_baqala', 'custom keyword');
  console.log('rules + custom categories ok');
}

console.log(fail ? fail + ' failed' : 'all ' + (cases.length + skipCases.length) + ' passed');
process.exit(fail ? 1 : 0);
