/* ===========================================================
   tests/tests.js  ―  自動テスト
   -----------------------------------------------------------
   「計算やデータがまちがっていないか」を自動で確かめます。
   実行のしかたは tests/run.sh を見てください（ターミナルで sh tests/run.sh）。
   すべて「OK」と出れば合格、「NG」が1つでもあれば不合格です。

   カードのデータ（js/02-card-companies.js）を毎月書きかえたあとと、
   計算のプログラムを直したあとは、必ずこのテストを通してから公開します。

   【書き方】
     check('テストの名前', 結果)  … 結果が true なら OK
     same('テストの名前', 実際の値, 期待する値)  … 2つが同じなら OK
   =========================================================== */

let failures = 0;
let passes = 0;

function check(name, condition) {
  if (condition) {
    passes = passes + 1;
    print('  OK  ' + name);
  } else {
    failures = failures + 1;
    print('  NG  ' + name);
  }
}

function same(name, actual, expected) {
  if (actual === expected) {
    passes = passes + 1;
    print('  OK  ' + name);
  } else {
    failures = failures + 1;
    print('  NG  ' + name + '   実際: ' + JSON.stringify(actual) + ' / 期待: ' + JSON.stringify(expected));
  }
}

function section(title) {
  print('\n■ ' + title);
}

/** 検証用のカード口座を作る */
function makeCard(companyId, extra) {
  return { id: 'test-card', name: 'テストカード', kind: 'card', opening: 0, openDate: '2026-01-01', card: { company: companyId, cycleIndex: 0, ...(extra || {}) } };
}
function buy(date, amount, extra) {
  return { id: 'b' + date + amount, date: date, type: 'expense', amount: amount, account: 'test-card', category: 'other', sub: '', description: 'テスト', memo: '', include: true, createdAt: 1, ...(extra || {}) };
}


/* ===========================================================
   1. カード会社データの形
   =========================================================== */
section('カード会社データの形');

const knownMethods = Object.keys(PAYMENT_METHODS);
const confidenceKinds = Object.keys(CONFIDENCE_LABELS);
const ids = new Set();
for (const company of CARD_COMPANIES) {
  const name = company.name;
  check(name + ': id が重ならない', !ids.has(company.id));
  ids.add(company.id);

  check(name + ': 締め日・支払日が1〜31', company.cycles.length > 0 && company.cycles.every((c) =>
    c.closingDay >= 1 && c.closingDay <= 31 && c.paymentDay >= 1 && c.paymentDay <= 31 && [0, 1, 2].includes(c.monthsLater)));
  check(name + ': 支払い方法が辞書にある', company.methods.length > 0 && company.methods.every((m) => knownMethods.includes(m)));
  check(name + ': 1回払いが使える', company.methods.includes('once'));
  check(name + ': confidence が正しい', confidenceKinds.includes(company.confidence));
  check(name + ': checkedAt が日付', isValidDateText(company.checkedAt));
  check(name + ': 出典（sources）がある（その他を除く）', company.id === 'custom' || company.sources.length > 0);

  // 手数料率の表
  let ratesOk = true;
  for (const kind of ['installment', 'revolving', 'skip']) {
    const list = company.rates[kind];
    if (!Array.isArray(list)) {
      ratesOk = false;
      continue;
    }
    for (let index = 0; index < list.length; index++) {
      const entry = list[index];
      if (index > 0 && entry.from <= list[index - 1].from) {
        ratesOk = false; // from は古い順
      }
      const values = typeof entry.rate === 'number' ? [entry.rate] : Object.values(entry.rate);
      if (values.length === 0 || values.some((v) => typeof v !== 'number' || v < 0 || v > 25)) {
        ratesOk = false; // 手数料率は0〜25%の数字
      }
    }
  }
  check(name + ': 手数料率の表が正しい', ratesOk);
  check(name + ': 分割・リボが使えるなら率がある',
    (!company.methods.includes('installment') || company.rates.installment.length > 0) &&
    (!company.methods.includes('revolving') || company.rates.revolving.length > 0) &&
    (!company.methods.includes('skip') || company.rates.skip.length > 0));

  if (company.bonus) {
    const monthDayOk = (text) => /^\d{2}-\d{2}$/.test(text);
    check(name + ': ボーナス期間の書き方', monthDayOk(company.bonus.summer.from) && monthDayOk(company.bonus.summer.to) &&
      monthDayOk(company.bonus.winter.from) && monthDayOk(company.bonus.winter.to));
  } else {
    check(name + ': ボーナスなしなら bonus 払いを選べない', !company.methods.includes('bonus') && !company.methods.includes('bonus2'));
  }
}

section('制度変更の履歴');
const changeIds = new Set();
for (const change of RULES_CHANGELOG) {
  check(change.id + ': id が重ならない', !changeIds.has(change.id));
  changeIds.add(change.id);
  check(change.id + ': 日付と出典がある', isValidDateText(change.date) && isValidDateText(change.effective) && /^https?:\/\//.test(change.source));
  check(change.id + ': 対象の会社が存在する', change.company === 'all' || CARD_COMPANIES.some((c) => c.id === change.company));
}
check('データのバージョンと確認日がある', /^\d{4}\.\d{1,2}\.\d+$/.test(RULES_META.dataVersion) && isValidDateText(RULES_META.checkedAt));


/* ===========================================================
   2. 手数料率を日付で引く
   =========================================================== */
section('手数料率を日付で引く');

const jcb = cardSettings(makeCard('jcb'));
same('JCB 分割: 2026-09-30 の買い物は15%', installmentRateFor(jcb, 12, '2026-09-30'), 15.0);
same('JCB 分割: 2026-10-01 の買い物は18%', installmentRateFor(jcb, 12, '2026-10-01'), 18.0);
same('JCB スキップ: 2026-10-01以降は18%', skipRateFor(jcb, '2026-10-05'), 18.0);
const mufg = cardSettings(makeCard('mufg'));
same('三菱UFJ リボ: 10/29 は18%', revolvingRateFor(mufg, '2026-10-29'), 18.0);
same('三菱UFJ リボ: 10/30 は19.8%', revolvingRateFor(mufg, '2026-10-30'), 19.8);
same('三菱UFJ 分割12回: 改定後は19.5%', installmentRateFor(mufg, 12, '2026-11-01'), 19.5);
same('回数の間は高いほうの率（4回→5回の率）', installmentRateFor(mufg, 4, '2026-11-01'), 18.0);
same('回数が表より多いときは最後の率', installmentRateFor(mufg, 36, '2026-11-01'), 19.75);
const view = cardSettings(makeCard('view'));
same('ビュー 分割10回は12%', installmentRateFor(view, 10, '2026-10-03'), 12.0);
same('ビュー 分割12回は15%', installmentRateFor(view, 12, '2026-10-03'), 15.0);
const overridden = cardSettings(makeCard('jcb', { installmentRate: 9.9 }));
same('自分で上書きした率が優先される', installmentRateFor(overridden, 12, '2026-10-03'), 9.9);


/* ===========================================================
   3. 日付の計算（締め日・支払日・ボーナス）
   =========================================================== */
section('日付の計算');

same('JCB 9/15 の買い物は10月分', billingMonthOf('2026-09-15', jcb), '2026-10');
same('JCB 9/16 の買い物は11月分', billingMonthOf('2026-09-16', jcb), '2026-11');
same('JCB 11月の請求の支払日は11/10', paymentDateOf('2026-11', jcb), '2026-11-10');
const rakuten = cardSettings(makeCard('rakuten'));
same('楽天 9/30（月末）の買い物は10月分', billingMonthOf('2026-09-30', rakuten), '2026-10');
same('楽天 10/1 の買い物は11月分', billingMonthOf('2026-10-01', rakuten), '2026-11');
same('2月は月末が28日', paymentDateOf('2027-02', cardSettings(makeCard('rakuten', { paymentDay: 31, cycleIndex: 'custom', closingDay: 31, monthsLater: 1 }))), '2027-02-28');
const viewCard = cardSettings(makeCard('view'));
same('ビュー 9月の買い物は11月払い（翌々月）', billingMonthOf('2026-09-20', viewCard), '2026-11');
same('ビュー 支払日は4日', paymentDateOf('2026-11', viewCard), '2026-11-04');
same('JCB ボーナス: 2026-03-01 は8月払い', bonusMonthOf('2026-03-01', jcb.bonus), '2026-08');
same('JCB ボーナス: 2026-09-01 は翌年1月払い', bonusMonthOf('2026-09-01', jcb.bonus), '2027-01');
same('JCB ボーナス: 2026-12-20 は翌年8月払い', bonusMonthOf('2026-12-20', jcb.bonus), '2027-08');
same('JCB ボーナス: 2026-07-01 は期間外', bonusMonthOf('2026-07-01', jcb.bonus), null);
same('ボーナス2回目は反対のボーナス月', secondBonusMonth('2026-08', jcb.bonus), '2027-01');


/* ===========================================================
   4. 手数料の計算
   =========================================================== */
section('手数料の計算');

same('JCB公式の例: 1万円・3か月・年18% = 450円', skipFee(10000, 3, 18), 450);
same('3万円・1か月・年15% = 375円', skipFee(30000, 1, 15), 375);
for (const count of [3, 6, 10, 12, 24, 36]) {
  const plan = installmentPlan(100000, count, 17.64);
  let principal = 0;
  let fee = 0;
  for (const part of plan) {
    principal = principal + part.principal;
    fee = fee + part.fee;
  }
  same('分割' + count + '回: 元金の合計が元の金額', principal, 100000);
  check('分割' + count + '回: 回数どおり・手数料はプラス', plan.length === count && fee > 0);
}
const noFee = installmentPlan(30000, 3, 0);
same('手数料0%の分割は3等分', noFee.map((part) => part.principal + part.fee).join(','), '10000,10000,10000');


/* ===========================================================
   5. カードの請求（買い物 → 何月にいくら）
   =========================================================== */
section('カードの請求');

function billOf(account, records, month) {
  return buildCardBills(account, records).find((bill) => bill.month === month);
}

// 1回払い
let account = makeCard('jcb');
let bill = billOf(account, [buy('2026-09-10', 5000), buy('2026-09-14', 3000)], '2026-10');
same('1回払い: 同じ締め期間の買い物が合算される', bill && bill.total, 8000);
same('1回払い: 支払日', bill && bill.payDate, '2026-10-10');

// 2回払い
bill = billOf(account, [buy('2026-09-10', 10001, { payMethod: 'twice' })], '2026-10');
same('2回払い: 1回目は半分（端数は2回目）', bill && bill.total, 5000);
same('2回払い: 2回目', billOf(account, [buy('2026-09-10', 10001, { payMethod: 'twice' })], '2026-11').total, 5001);

// スキップ払い（JCB）
const skipped = [buy('2026-10-06', 42000, { payMethod: 'skip', skipMonths: 2 })];
bill = billOf(account, skipped, '2027-01');
same('スキップ払い: 2か月先の月に請求される', bill && bill.principal, 42000);
same('スキップ払い: 手数料（年18%・2か月）', bill && bill.fee, 1260);
check('スキップ払い: 元の月（11月）には請求されない', !billOf(account, skipped, '2026-11'));
const oldSkip = [buy('2026-09-06', 42000, { payMethod: 'skip', skipMonths: 2 })];
same('スキップ払い: 9月の買い物は旧率（年15%）', billOf(account, oldSkip, '2026-12').fee, 1050);

// ボーナス払い
bill = billOf(account, [buy('2026-03-01', 38600, { payMethod: 'bonus' })], '2026-08');
same('ボーナス一括: 8月にまとめて', bill && bill.total, 38600);
bill = billOf(account, [buy('2026-07-01', 38600, { payMethod: 'bonus' })], '2026-08');
check('ボーナス一括: 期間外は1回払い扱いになる', bill && bill.parts.bonus === 0 && bill.parts.once === 38600);

// 分割払い
const split = [buy('2026-10-12', 89800, { payMethod: 'installment', installments: 12 })];
const splitBills = buildCardBills(account, split);
let splitPrincipal = 0;
for (const item of splitBills) {
  splitPrincipal = splitPrincipal + item.principal;
}
same('分割12回: 12か月分の請求になる', splitBills.length, 12);
same('分割12回: 元金の合計', splitPrincipal, 89800);
same('分割12回: 1回目は11月', splitBills[0].month, '2026-11');

// リボ払い
account = makeCard('jcb', { revolvingMonthly: 10000 });
const revolving = buildCardBills(account, [buy('2026-10-03', 148000, { payMethod: 'revolving' })]);
let revolvingPrincipal = 0;
for (const item of revolving) {
  revolvingPrincipal = revolvingPrincipal + item.principal;
}
same('リボ: 元金の合計', revolvingPrincipal, 148000);
same('リボ: 1回目は毎月1万円', revolving[0].principal, 10000);
same('リボ: 1回目は手数料なし（残高がまだ無いため）', revolving[0].fee, 0);
check('リボ: 2回目から手数料がつく', revolving[1].fee > 0);

// 登録型リボ
account = makeCard('jcb', { autoRevolving: true, revolvingMonthly: 20000 });
bill = buildCardBills(account, [buy('2026-10-03', 50000)])[0];
same('登録型リボ: 1回払いでもリボ扱い（1回目は2万円）', bill.principal, 20000);

// 月ごとの手入力
account = makeCard('jcb');
bill = billOf(account, [{ id: 'm1', date: '2026-10-03', type: 'adjust', amount: -150000, account: 'test-card', description: '支払い予定', memo: '', include: true, createdAt: 1, manualBill: true, billMonth: '2027-01' }], '2027-01');
same('手入力: 指定した月に金額が出る', bill && bill.principal, 150000);
same('手入力: 内訳の種類は manual', bill && bill.parts.manual, 150000);

// 月ごとの手入力は「仮の支出」として数える（CSVの明細が届いたら、あとで相殺する）
section('カードの仮の支出（月の支払い金額の手入力）');
account = makeCard('jcb');
const provisional = manualBillRecord(account, '2026-10', 150000, null);
same('仮の支出: 種類は支出', provisional.type, 'expense');
same('仮の支出: 金額はプラスの整数', provisional.amount, 150000);
same('仮の支出: 日付はその請求の締め日（10月払い → 9/15）', provisional.date, '2026-09-15');
same('仮の支出: 先の月の分は先の月に置く（1月払い → 12/15）', manualBillRecord(account, '2027-01', 80000, null).date, '2026-12-15');
same('仮の支出: そのカードの支出になる', provisional.account, 'test-card');
same('仮の支出: カテゴリ', provisional.category + '/' + provisional.sub, 'other/カード引き落とし（仮）');
check('仮の支出: 「仮」の印と請求月が付く', provisional.manualBill === true && provisional.billMonth === '2026-10');
const provisionalAgain = manualBillRecord(account, '2026-10', 160000, provisional);
same('仮の支出: 入れ直すと同じ記録を上書き（id そのまま）', provisionalAgain.id, provisional.id);
same('仮の支出: 入れ直しても日付は同じ（締め日）', provisionalAgain.date, '2026-09-15');
check('仮の支出: 日付は決定済みの印が付く', provisional.dateFixed === true);

// 請求への出方は、新しい形でも古い形でも同じ
bill = billOf(account, [provisional], '2026-10');
same('仮の支出: 請求の「手入力」の欄に出る', bill && bill.parts.manual, 150000);
same('仮の支出: 1回払いの欄には重ねて出ない', bill && bill.parts.once, 0);

// 手入力で選べる月: まだ支払日が来ていない、いちばん早い月から（15日締め・翌月10日払い）
const jcbSettings = cardSettings(account);
same('選べる最初の月: 締め日のあと（10/16）でも、11/10払いがまだなら11月から', firstUnpaidBillMonth('2026-10-16', jcbSettings), '2026-11');
same('選べる最初の月: 支払日の当日（10/10）は10月から', firstUnpaidBillMonth('2026-10-10', jcbSettings), '2026-10');
same('選べる最初の月: 支払日の次の日（10/11）は11月から', firstUnpaidBillMonth('2026-10-11', jcbSettings), '2026-11');
same('選べる最初の月: 月末締め・翌月27日払いなら、10/15は10月から', firstUnpaidBillMonth('2026-10-15', { closingDay: 31, paymentDay: 27, monthsLater: 1 }), '2026-10');
same('選べる最初の月: 年をまたぐ（12/20 → 1月）', firstUnpaidBillMonth('2026-12-20', jcbSettings), '2027-01');

// 古い形（残高修正として保存されたもの）を、支出の形に直す
const legacyManual = { id: 'old1', date: '2026-09-18', type: 'adjust', amount: -150000, account: 'test-card', description: '支払い予定（手入力）2026年10月', memo: '', include: true, createdAt: 1, manualBill: true, billMonth: '2026-10' };
check('古い手入力: 直す対象と判定される', upgradeManualBill(legacyManual) === true);
same('古い手入力: 支出になる', legacyManual.type, 'expense');
same('古い手入力: 金額はプラスになる', legacyManual.amount, 150000);
same('古い手入力: カテゴリが付く', legacyManual.category + '/' + legacyManual.sub, 'other/カード引き落とし（仮）');
same('古い手入力: 形を直しただけでは日付・請求月は変わらない', legacyManual.date + '/' + legacyManual.billMonth, '2026-09-18/2026-10');
check('古い手入力: 2回目は何もしない', upgradeManualBill(legacyManual) === false && legacyManual.amount === 150000);
const ordinaryAdjust = { id: 'adj1', date: '2026-09-18', type: 'adjust', amount: -500, account: 'test-card', description: '残高修正', memo: '', include: true, createdAt: 1 };
check('古い手入力: ふつうの残高修正には手を付けない', upgradeManualBill(ordinaryAdjust) === false && ordinaryAdjust.type === 'adjust' && ordinaryAdjust.amount === -500);
same('古い手入力: 直したあとも請求の金額は同じ', billOf(account, [legacyManual], '2026-10').parts.manual, 150000);
same('古い手入力: カードの残高への効き方も同じ（借金が増える）', transactionEffect(legacyManual, 'test-card'), -150000);

// 日付を締め日に置き直す（1.9.0 で「入力した日」に置かれたものを、先の月へ散らす）
const lateEntry = { id: 'old2', date: '2026-10-05', type: 'adjust', amount: -80000, account: 'test-card', description: '支払い予定（手入力）', memo: '', include: true, createdAt: 1, manualBill: true, billMonth: '2027-01' };
upgradeManualBill(lateEntry);
check('日付の置き直し: 入力した日のままの記録は直す', redateManualBill(lateEntry, account) === true);
same('日付の置き直し: 2027年1月払いは12/15になる', lateEntry.date, '2026-12-15');
check('日付の置き直し: 2回目は何もしない', redateManualBill(lateEntry, account) === false && lateEntry.date === '2026-12-15');
const editedDate = { ...legacyManual, id: 'old3', date: '2026-09-30', dateFixed: true };
check('日付の置き直し: 自分で日付を決めた（印のある）記録には触らない', redateManualBill(editedDate, account) === false && editedDate.date === '2026-09-30');

// 読み込み時に、全部をまとめて直す（月の箱も移る）
const loadedA = { id: 'L1', date: '2026-10-05', type: 'adjust', amount: -150000, account: 'test-card', description: '支払い予定（手入力）', memo: '', include: true, createdAt: 1, manualBill: true, billMonth: '2026-11' };
const loadedB = { id: 'L2', date: '2026-10-05', type: 'adjust', amount: -90000, account: 'test-card', description: '支払い予定（手入力）', memo: '', include: true, createdAt: 2, manualBill: true, billMonth: '2026-12' };
const loadedC = { id: 'L3', date: '2026-10-05', type: 'adjust', amount: -70000, account: 'test-card', description: '支払い予定（手入力）', memo: '', include: true, createdAt: 3, manualBill: true, billMonth: '2027-01' };
const ordinary = { id: 'L4', date: '2026-10-06', type: 'expense', amount: 1200, account: 'test-card', category: 'food', sub: '', description: 'ふつうの買い物', memo: '', include: true, createdAt: 4 };
appState.monthly = { '2026-10': [loadedA, loadedB, loadedC, ordinary] };
appState.profile = { accounts: [account] };
const movedMonths = upgradeAllManualBills().sort();
same('読み込み時の直し: 変わった月', movedMonths.join(','), '2026-10,2026-11,2026-12');
same('読み込み時の直し: 10月に残るのは、今月締めの1件とふつうの買い物', appState.monthly['2026-10'].map((item) => item.id).sort().join(','), 'L1,L4');
same('読み込み時の直し: 12月払いの分は11月へ', appState.monthly['2026-11'].map((item) => item.id).join(','), 'L2');
same('読み込み時の直し: 1月払いの分は12月へ', appState.monthly['2026-12'].map((item) => item.id).join(','), 'L3');
same('読み込み時の直し: 2回目は何も変えない', upgradeAllManualBills().length, 0);
allTransactions = [loadedA, loadedB, loadedC, ordinary];
same('今月（10月）の支出: 今月締めの1件 + 買い物だけ（全部が乗らない）', summarizeRange({ start: '2026-10-01', end: '2026-11-01' }).spending, 151200);
same('11月の支出', summarizeRange({ start: '2026-11-01', end: '2026-12-01' }).spending, 90000);
same('12月の支出', summarizeRange({ start: '2026-12-01', end: '2027-01-01' }).spending, 70000);
allTransactions = [];
appState.monthly = {};
appState.profile = null;

// 支出として集計される
allTransactions = [provisional];
let provisionalSummary = summarizeRange({ start: '2026-09-01', end: '2026-10-01' });
same('仮の支出: 締め日の月（9月）の支出に入る', provisionalSummary.spending, 150000);
same('仮の支出: 「その他」に入る', provisionalSummary.categories.other.total, 150000);
same('仮の支出: 引き落とし月（10月）にはまだ数えない', summarizeRange({ start: '2026-10-01', end: '2026-11-01' }).spending, 0);
allTransactions = [];

// 明細（CSV）が届いたあとの比べ方
const detailRows = [buy('2026-09-10', 100000), buy('2026-09-14', 48320)];
let check1 = manualBillCheck(account, provisional, [provisional, ...detailRows]);
same('相殺の確認: 仮の金額', check1.manualAmount, 150000);
same('相殺の確認: 明細の合計（仮は含めない）', check1.detailAmount, 148320);
same('相殺の確認: 差（仮 − 明細）', check1.difference, 1680);
check('相殺の確認: 明細があると判定される', check1.hasDetail === true);
check1 = manualBillCheck(account, provisional, [provisional]);
check('相殺の確認: 明細がまだ無いと判定される', check1.hasDetail === false && check1.detailAmount === 0);
const otherMonthRows = [buy('2026-08-10', 3000)];
check('相殺の確認: 別の請求月の明細は混ぜない', manualBillCheck(account, provisional, [provisional, ...otherMonthRows]).hasDetail === false);

// CSVを取り込んだあと、仮の入力と比べるよう知らせる対象のカード
accountById = { 'test-card': account };
allTransactions = [provisional, ...detailRows];
same('取り込み後の知らせ: 仮の入力がある月に明細が入ったカードが対象', cardsToOffset(detailRows).length, 1);
same('取り込み後の知らせ: 対象のカード', cardsToOffset(detailRows)[0].id, 'test-card');
allTransactions = [...detailRows];
same('取り込み後の知らせ: 仮の入力が無ければ対象なし', cardsToOffset(detailRows).length, 0);
allTransactions = [provisional, ...otherMonthRows];
same('取り込み後の知らせ: 仮の月と違う明細だけなら対象なし', cardsToOffset(otherMonthRows).length, 0);
allTransactions = [];
accountById = {};

// 仮を消す（相殺）と、請求は明細だけになる
bill = billOf(account, detailRows, '2026-10');
same('相殺したあと: 請求は明細の合計だけ', bill && bill.total, 148320);
same('相殺したあと: 手入力の欄は0', bill && bill.parts.manual, 0);
bill = billOf(account, [provisional, ...detailRows], '2026-10');
same('相殺する前: 仮と明細が両方入って二重になる（だから消す）', bill && bill.total, 298320);

// 引き落としの記録で消し込まれる
const paid = buildCardBills(account, [
  buy('2026-09-10', 5000),
  { id: 'p1', date: '2026-10-10', type: 'transfer', amount: 5000, account: 'bank', toAccount: 'test-card', description: '引き落とし', memo: '', include: true, createdAt: 2, billMonth: '2026-10' },
]).find((item) => item.month === '2026-10');
check('引き落としを記録すると「記録済み」になる', paid && paid.paid === true);


/* ===========================================================
   6. 金額・日付・CSVの読み取り
   =========================================================== */
section('金額・日付・CSV');

same('金額: 1200+380', calculateAmount('1200+380'), 1580);
same('金額: カンマと円記号', calculateAmount('¥1,234'), 1234);
same('金額: カッコと掛け算', calculateAmount('(1+2)*3'), 9);
same('金額: 全角', calculateAmount('１２００＋３８０'), 1580);
check('金額: 読めない文字は NaN', Number.isNaN(calculateAmount('abc')));
same('金額: 空欄は null', calculateAmount(''), null);
check('金額: 危険な文字（関数など）は NaN', Number.isNaN(calculateAmount('alert(1)')));

same('CSV日付: 2026/9/14', parseDateCell('2026/9/14'), '2026-09-14');
same('CSV日付: 2026年9月14日', parseDateCell('2026年9月14日'), '2026-09-14');
same('CSV日付: 20260914', parseDateCell('20260914'), '2026-09-14');
same('CSV日付: R8.9.14', parseDateCell('R8.9.14'), '2026-09-14');
same('CSV日付: 存在しない日付は null', parseDateCell('2026/2/30'), null);
same('CSV金額: △1,200 はマイナス', parseAmountCell('△1,200'), -1200);
same('CSV金額: (1,200) はマイナス', parseAmountCell('(1,200)'), -1200);
same('CSV金額: 1,200円', parseAmountCell('1,200円'), 1200);
same('CSV金額: ¥-1,200 はマイナス（Excelの書き方）', parseAmountCell('¥-1,200'), -1200);
same('CSV金額: \\-1,200 はマイナス（円記号がバックスラッシュ）', parseAmountCell('\\-1,200'), -1200);
same('CSV金額: -1,200円 はマイナス', parseAmountCell('-1,200円'), -1200);
same('CSV金額: ￥1,200 はプラス', parseAmountCell('￥1,200'), 1200);
const csv = parseCsv('日付,内容,金額\n2026/9/1,"店,名",-100\n2026/9/2,"A""B",200\n');
same('CSV: 行の数', csv.length, 3);
same('CSV: カンマをふくむ文字', csv[1][1], '店,名');
same('CSV: " のエスケープ', csv[2][1], 'A"B');

section('CSV取り込み（PapaParse・文字コード・整数の金額・重複・合計）');
// 文字コード: Shift_JIS のバイト（「日付,内容,金額 / 2026/9/1,スーパー,1200」）を Python で作ったもの
const sjisBytes = new Uint8Array([0x93, 0xfa, 0x95, 0x74, 0x2c, 0x93, 0xe0, 0x97, 0x65, 0x2c, 0x8b, 0xe0, 0x8a, 0x7a, 0x0a, 0x32, 0x30, 0x32, 0x36, 0x2f, 0x39, 0x2f, 0x31, 0x2c, 0x83, 0x58, 0x81, 0x5b, 0x83, 0x70, 0x81, 0x5b, 0x2c, 0x31, 0x32, 0x30, 0x30, 0x0a]);
same('文字コード: Shift_JIS を読める', decodeCsvBytes(sjisBytes.buffer), '日付,内容,金額\n2026/9/1,スーパー,1200\n');
const utf8Bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...Array.from(new TextEncoder().encode('日付,内容\n'))]);
same('文字コード: UTF-8（BOMつき）を読める・BOMは消す', decodeCsvBytes(utf8Bytes.buffer), '日付,内容\n');
same('PapaParse: タブ区切りも読める', parseCsv('日付\t内容\t金額\n2026/9/1\tA\t100\n')[1][2], '100');
same('PapaParse: 引用符の中の改行も1つのマスとして読む', parseCsv('日付,内容,金額\n2026/9/1,"1行目\n2行目",100\n')[1][1], '1行目\n2行目');
same('PapaParse: 空の行は飛ばす', parseCsv('日付,金額\n\n2026/9/1,100\n\n').length, 2);

// 金額は文字から整数で読む（小数で計算しない）
same('整数の金額: 1,234', parseAmountCell('1,234'), 1234);
same('整数の金額: ¥ 12,000', parseAmountCell('¥ 12,000'), 12000);
same('整数の金額: 1200.00 は 1200', parseAmountCell('1200.00'), 1200);
same('整数の金額: 小数（1234.5）は取り込まない', parseAmountCell('1234.5'), null);
same('整数の金額: 小数の理由を出す', amountCellProblem('1234.5'), '小数の金額');
same('整数の金額: 後ろのマイナス（1,200-）', parseAmountCell('1,200-'), -1200);
same('整数の金額: 空は null', parseAmountCell(''), null);
same('整数の金額: 大きすぎる数は読まない', parseAmountCell('12345678901234567'), null);

// 取り込みの変換（カードの明細: プラス＝支払い）
const importCardRows = parseCsv([
  '利用日,利用店名,利用金額',
  '2026/9/1,スーパーまるみや,1200',
  '2026/9/3,カフェ,480',
  '2026/9/3,カフェ,480',        // 同じ日・同じ店・同じ金額が2回（本当に2回買った）
  '2026/9/10,返品,-300',         // 返品（マイナス）
  'ご利用合計,,1860',             // 合計の行（日付がない）
  '2026/9/12,外貨の店,10.5',      // 小数
].join('\n'));
function importCardRowsTotal() {
  const result = convertCsvRows(importCardRows, importCardSettings, []);
  return result.totalRows.length > 0 ? result.totalRows[0].amount : null;
}
const importCardSettings = { hasHeader: true, columns: { date: 0, description: 1, amount: 2, out: -1, in: -1, category: -1, sub: -1, memo: -1, account: -1, transfer: -1, include: -1 }, amountMode: 'signed', invert: true, accountId: 'card-a' };
const firstImport = convertCsvRows(importCardRows, importCardSettings, []);
same('取り込み: 4件を取り込む', firstImport.ready.length, 4);
same('取り込み: 同じ明細が2回あれば、2件とも入れる', firstImport.ready.filter((t) => t.description === 'カフェ').length, 2);
same('取り込み: 支出の合計（1円まで）', firstImport.totals.expense, 2160);
same('取り込み: 収入（返品）の合計', firstImport.totals.income, 300);
same('取り込み: 差し引き＝明細の合計', firstImport.totals.expense - firstImport.totals.income, 1860);
check('取り込み: 金額は整数', firstImport.ready.every((t) => Number.isInteger(t.amount)));
same('取り込み: 飛ばした行は2つ', firstImport.skipped.length, 2);
same('取り込み: 合計の行は明細に入れずに飛ばす', firstImport.skipped[0].reason, '合計の行（明細には入れない）');
same('取り込み: 小数の行は理由つきで飛ばす', firstImport.skipped[1].reason, '小数の金額');
same('取り込み: 飛ばした行が何行目か', firstImport.skipped[0].line, 6);

// 重複: 日付＋金額＋摘要（＋口座）。件数で比べる
const secondImport = convertCsvRows(importCardRows, importCardSettings, firstImport.ready);
same('重複: 同じ明細を取り込み直しても増えない', secondImport.ready.length, 0);
same('重複: 4件とも「すでにある」', secondImport.duplicates, 4);
same('重複: ファイルの合計はそのまま出す（照合用）', secondImport.totals.expense, 2160);
const overlapRows = parseCsv('利用日,利用店名,利用金額\n2026/9/3,カフェ,480\n2026/9/3,カフェ,480\n2026/9/3,カフェ,480\n2026/9/20,本屋,1500\n');
const overlapImport = convertCsvRows(overlapRows, importCardSettings, firstImport.ready);
same('重複: 同じ明細が1回ふえていたら、ふえた1件だけ入れる', overlapImport.ready.length, 2);
same('重複: 前と重なる2件は飛ばす', overlapImport.duplicates, 2);
const otherCard = convertCsvRows(importCardRows, { ...importCardSettings, accountId: 'card-b' }, firstImport.ready);
same('重複: ちがうカード（口座）なら別の明細', otherCard.ready.length, 4);
const spacedRows = parseCsv('利用日,利用店名,利用金額\n2026/9/1,ｽｰﾊﾟｰまるみや ,"1,200"\n');
same('重複: 全角半角・前後の空白のちがいは同じとみなす', convertCsvRows(spacedRows, { ...importCardSettings, columns: { ...importCardSettings.columns } }, firstImport.ready).duplicates, 1);

// 見出しの前に説明の行があるCSV（カード会社の明細に多い）
const titledRows = parseCsv('テストカード ご利用明細\nお名前 テスト様\n利用日,利用店名,利用金額\n2026/9/1,A,100\n');
same('見出しさがし: 説明の行のあとの見出しを見つける', findHeaderRow(titledRows).index, 2);
same('見出しさがし: 明細はその次の行から', findHeaderRow(titledRows).dataStart, 3);
const noHeaderRows = parseCsv('明細\n2026/9/1,A,100\n2026/9/2,B,200\n');
same('見出しさがし: 見出しがなければ、日付のある行から', findHeaderRow(noHeaderRows).dataStart, 1);
same('見出しさがし: 見出しがないときは -1', findHeaderRow(noHeaderRows).index, -1);
const offsetImport = convertCsvRows(parseCsv('利用日,利用店名,利用金額\n2026/9/1,A,100\n合計,,100\n'), { ...importCardSettings, lineOffset: 2 }, []);
same('取り込み: 読み飛ばした説明の行の分も数えて、何行目かを出す', offsetImport.skipped[0].line, 5);

// カードの明細かどうか（プラス＝支払い）。返品があっても、見出しがカードらしければカード
same('カードの見分け: 見出しが「利用金額」ならカード（返品があっても）', looksLikeCardStatement(['利用日', '利用店名', '利用金額'], [1200, 480, 480, -300, 12345]), true);
same('カードの見分け: ほとんどプラスならカード', looksLikeCardStatement(['日付', '内容', '金額'], [100, 200, 300, 400]), true);
same('カードの見分け: マネーフォワード ME・このアプリのCSV（支出は最初からマイナス）はカードとして読まない', looksLikeCardStatement(['計算対象', '日付', '内容', '金額（円）', '保有金融機関', '大項目', '中項目'], [1200, 480, 300]), false);
same('カードの見分け: マイナスが多ければ銀行', looksLikeCardStatement(['日付', '内容', '金額'], [-100, -200, 3000, -400]), false);

// 明細の合計行と、計算した合計の照合
same('合計行: 「ご利用合計」の行の金額を見つける', importCardRowsTotal(), 1860);
const totalCheck = convertCsvRows(importCardRows, importCardSettings, []);
same('合計行: 計算した合計と一致すれば match', statementTotalCheck(totalCheck).status, 'match');
const wrongTotal = convertCsvRows(parseCsv('利用日,利用店名,利用金額\n2026/9/1,A,100\n合計,,150\n'), importCardSettings, []);
same('合計行: 一致しなければ差額を出す', statementTotalCheck(wrongTotal).difference, 50);
same('合計行: 合計の行がなければ none', statementTotalCheck(convertCsvRows(parseCsv('利用日,利用店名,利用金額\n2026/9/1,A,100\n'), importCardSettings, [])).status, 'none');

// このアプリで書き出したCSVを取り込み直す（往復しても、向き・費目・件数が変わらない）
accountById['rt-bank'] = { id: 'rt-bank', name: 'テスト銀行', kind: 'bank' };
const roundTripOriginals = [
  { id: 'rt1', date: '2026-09-05', type: 'expense', amount: 1200, account: 'rt-bank', category: 'food', sub: '外食', description: 'テストショウテン', memo: '', include: true, createdAt: 1 },
  { id: 'rt2', date: '2026-09-25', type: 'income', amount: 300000, account: 'rt-bank', category: 'salary', sub: '賞与', description: 'ショウヨ', memo: '', include: true, createdAt: 2 },
];
const roundTripRows = parseCsv(transactionsToCsvText(roundTripOriginals));
const roundTripSettings = { hasHeader: true, columns: { date: 1, description: 2, amount: 3, out: -1, in: -1, account: 4, category: 5, sub: 6, memo: 7, transfer: 8, include: 0 }, amountMode: 'signed', invert: looksLikeCardStatement(roundTripRows[0], [-1200, 300000]), accountId: 'rt-bank' };
same('往復: 書き出したCSVは、プラスを支出として読まない', roundTripSettings.invert, false);
const roundTripFresh = convertCsvRows(roundTripRows, roundTripSettings, [], [accountById['rt-bank']]);
same('往復: 賞与は収入のまま', roundTripFresh.ready[1].type, 'income');
same('往復: 賞与の費目もそのまま', roundTripFresh.ready[1].category + '/' + roundTripFresh.ready[1].sub, 'salary/賞与');
same('往復: 支出は支出のまま', roundTripFresh.ready[0].type, 'expense');
same('往復: 同じデータに取り込み直すと、全部が重複', convertCsvRows(roundTripRows, roundTripSettings, roundTripOriginals, [accountById['rt-bank']]).ready.length, 0);

// 向きが逆になって入ってしまった明細（前の版で、プラスを支出として読んだもの）を見つける
const flippedCopy = { ...roundTripOriginals[1], id: 'bad1', type: 'expense', category: 'other', sub: '未分類', createdAt: 99, importId: 'imp-old' };
const flippedPairs = findFlippedCopies([...roundTripOriginals, flippedCopy]);
same('逆向きの重複: 1組見つかる', flippedPairs.length, 1);
same('逆向きの重複: 消す候補は、あとから入った方', flippedPairs[0].copy.id, 'bad1');
same('逆向きの重複: 元の明細も示す', flippedPairs[0].original.id, 'rt2');
same('逆向きの重複: 金額がちがえば別の明細', findFlippedCopies([...roundTripOriginals, { ...flippedCopy, amount: 299999 }]).length, 0);
same('逆向きの重複: 向きが同じなら対象外（ふつうの重複）', findFlippedCopies([...roundTripOriginals, { ...roundTripOriginals[1], id: 'same1', createdAt: 99 }]).length, 0);
const realBuy = { id: 'buy1', date: '2026-09-10', type: 'expense', amount: 5980, account: 'rt-bank', category: 'daily', sub: '日用品', description: 'AMAZON.CO.JP', include: true, createdAt: 1 };
const realRefund = { ...realBuy, id: 'ref1', type: 'income', category: 'otherIn', sub: 'その他入金', createdAt: 2 };
same('逆向きの重複: 自分で入れた同じ日の買い物と返金は、重複ではない', findFlippedCopies([realBuy, realRefund]).length, 0);
same('逆向きの重複: 同じ取り込みの中の買い物と返金も、重複ではない', findFlippedCopies([{ ...realBuy, importId: 'imp-1' }, { ...realRefund, importId: 'imp-1' }]).length, 0);
same('逆向きの重複: 別の取り込みで逆向きに入ったものは見つける', findFlippedCopies([realBuy, { ...realRefund, importId: 'imp-2' }]).length, 1);

same('日付: 月の足し算（年またぎ）', addMonths('2026-11', 3), '2027-02');
same('日付: 月末の補正', dayInMonthText('2027-02', 31), '2027-02-28');
same('日付: 和暦', toWarekiText('2026-09-14'), 'R8.09.14');
same('金額の表示', formatYen(-1234567), '−¥1,234,567');
same('HTMLの記号を無害にする', escapeHtml('<b>"&'), '&lt;b&gt;&quot;&amp;');

// スマホの横スワイプ（右へ=前の月 / 左へ=次の月 / 縦に動いたら何もしない）
same('スワイプ: 右へ大きく → 前へ(-1)', swipeStepOf(90, 10), -1);
same('スワイプ: 左へ大きく → 次へ(+1)', swipeStepOf(-90, -5), 1);
same('スワイプ: 短い動きは無視', swipeStepOf(30, 0), 0);
same('スワイプ: 縦のほうが大きければ無視', swipeStepOf(80, 90), 0);
same('スワイプ: 短くても、素早く払えば次へ', swipeStepOf(-35, 4, 150), 1);
same('スワイプ: 短くて、ゆっくりなら無視', swipeStepOf(-35, 4, 600), 0);
same('スワイプ: 素早くても、ほんの少しなら無視（タップのぶれ）', swipeStepOf(-12, 0, 80), 0);
same('スワイプ: 時間が分からないときは、今までどおり距離だけで決める', swipeStepOf(-35, 4), 0);


section('株式投資の損益（収支に含める）');
allTransactions = [
  { id: 'a', type: 'income', date: '2026-10-05', amount: 300000, category: 'salary' },
  { id: 'b', type: 'expense', date: '2026-10-06', amount: 100000, category: 'food' },
  { id: 'c', type: 'income', date: '2026-10-10', amount: 50000, category: 'trade' },
  { id: 'd', type: 'expense', date: '2026-10-12', amount: 20000, category: 'tradeLoss' },
];
const tradeSummary = summarizeRange({ start: '2026-10-01', end: '2026-11-01' });
same('投資: 収支は利益・損失をふくむ（収入）', tradeSummary.income, 350000);
same('投資: 収支は利益・損失をふくむ（支出）', tradeSummary.expense, 120000);
same('投資: 利益', tradeSummary.tradeGain, 50000);
same('投資: 損失', tradeSummary.tradeLoss, 20000);
same('投資: 損益の合計', tradeSummary.tradeNet, 30000);
same('投資: 生活費の支出（予算の対象）は損失をのぞく', tradeSummary.spending, 100000);
check('投資: 損失カテゴリは予算の対象外', !LIVING_EXPENSE_CATEGORIES.some((item) => item.id === 'tradeLoss'));
check('投資: 損失カテゴリは支出の選択肢にある', EXPENSE_CATEGORIES.some((item) => item.id === 'tradeLoss'));
check('投資: 利益カテゴリは収入の選択肢にある', INCOME_CATEGORIES.some((item) => item.id === 'trade'));
allTransactions = [];

section('自動分類ルールの修正');
const baseRules = [
  { keyword: 'AAA', type: 'expense', category: 'food', sub: '外食' },
  { keyword: 'BBB', type: 'expense', category: 'daily', sub: '日用品' },
  { keyword: 'CCC', type: 'income', category: 'salary', sub: '給与' },
];
const editedRules = replaceRuleAt(baseRules, 1, { keyword: 'bbb2', type: 'expense', category: 'hobby', sub: 'サブスク' });
same('ルール修正: 件数は変わらない', editedRules.length, 3);
same('ルール修正: 同じ位置が書きかわる', editedRules[1].category, 'hobby');
same('ルール修正: キーワードは正規化される', editedRules[1].keyword, 'BBB2');
same('ルール修正: 元の配列は変えない', baseRules[1].category, 'daily');
const mergedRules = replaceRuleAt(baseRules, 1, { keyword: 'AAA', type: 'expense', category: 'hobby', sub: 'サブスク' });
same('ルール修正: 同じキーワードの別ルールとは1つにまとまる', mergedRules.length, 2);
same('ルール修正: まとまったルールは新しい内容', mergedRules.filter((rule) => rule.keyword === 'AAA')[0].category, 'hobby');

section('株の利益の安心ライン');
// 投資をのぞく収支 = 収入 − 投資の利益 − 生活費の支出
const safeA = judgeTradeSafety({ income: 350000, tradeGain: 50000, tradeNet: 30000, spending: 100000 }, 0);
same('安心ライン: 投資をのぞく収支', safeA.base, 200000);
same('安心ライン: 黒字なら必要な利益は0', safeA.needed, 0);
same('安心ライン: 黒字なら「投資なしで安心」', safeA.status, 'safe');
const safeB = judgeTradeSafety({ income: 250000, tradeGain: 0, tradeNet: 0, spending: 280000 }, 0);
same('安心ライン: 赤字ならその分が必要な利益', safeB.needed, 30000);
same('安心ライン: 利益がまだなければ「不足」', safeB.status, 'short');
same('安心ライン: あと', safeB.remaining, 30000);
const safeC = judgeTradeSafety({ income: 280000, tradeGain: 40000, tradeNet: 40000, spending: 280000 }, 0);
same('安心ライン: 投資をのぞくと赤字（-40000）', safeC.base, -40000);
same('安心ライン: 利益で埋まれば「達成」', safeC.status, 'covered');
same('安心ライン: 達成ならあとは0', safeC.remaining, 0);
const safeD = judgeTradeSafety({ income: 300000, tradeGain: 0, tradeNet: 0, spending: 250000 }, 80000);
same('安心ライン: 貯金目標があれば目標までが必要な利益', safeD.needed, 30000);
const safeE = judgeTradeSafety({ income: 300000, tradeGain: 10000, tradeNet: -5000, spending: 250000 }, 0);
same('安心ライン: 投資で損でも本業が黒字なら安心', safeE.status, 'safe');

section('安心ラインを日ごとに追う');
allTransactions = [
  { id: 'd1', type: 'income', date: '2026-10-01', amount: 200000, category: 'salary' },
  { id: 'd2', type: 'expense', date: '2026-10-02', amount: 230000, category: 'housing' },
  { id: 'd3', type: 'income', date: '2026-10-03', amount: 40000, category: 'trade' },
  { id: 'd4', type: 'expense', date: '2026-10-04', amount: 10000, category: 'tradeLoss' },
];
const dayRows = dailySafetyRows({ start: '2026-10-01', end: '2026-11-01' }, '2026-10-04', 0);
same('日ごと: 今日までの日数ぶんの行', dayRows.length, 4);
same('日ごと: 1日目は黒字なので必要な利益0', dayRows[0].needed, 0);
same('日ごと: 2日目は赤字（-30000）', dayRows[1].base, -30000);
same('日ごと: 2日目に必要な利益', dayRows[1].needed, 30000);
same('日ごと: 3日目の株の損益', dayRows[2].tradeNet, 40000);
same('日ごと: 3日目は株の利益でカバー', dayRows[2].remaining, 0);
same('日ごと: 4日目の株の損益（損失をひく）', dayRows[3].tradeNet, 30000);
same('日ごと: 日付が入る', dayRows[3].date, '2026-10-04');
const dayRowsEarly = dailySafetyRows({ start: '2026-10-01', end: '2026-10-03' }, '2026-12-31', 0);
same('日ごと: 期間の最後の日までで止まる', dayRowsEarly.length, 2);
allTransactions = [];

section('バックアップを文字で受けわたす');
const sampleBackup = { app: 'mamecho', version: 1, profile: { accounts: [{ id: 'a' }] }, monthly: { '2026-10': [{ id: 't' }] } };
const backupText = backupToText(sampleBackup);
check('バックアップの文字: 1行にまとまる（貼り付けやすい）', backupText.indexOf('\n') === -1);
same('バックアップの文字: 読み戻すと口座の数が同じ', parseBackupText(backupText).profile.accounts.length, 1);
same('バックアップの文字: 前後の空白・改行があっても読める', parseBackupText('  \n' + backupText + '\n ').monthly['2026-10'].length, 1);
same('バックアップの文字: 先頭の目に見えない印（BOM）があっても読める', parseBackupText('\uFEFF' + backupText).app, 'mamecho');
same('バックアップの文字: JSONでなければ null', parseBackupText('こんにちは'), null);
same('バックアップの文字: 空なら null', parseBackupText(''), null);
same('バックアップの文字: 口座がない形は null', parseBackupText('{"profile":{},"monthly":{}}'), null);
same('バックアップの文字: 入出金の入れ物がない形は null', parseBackupText('{"profile":{"accounts":[]}}'), null);

section('バックアップの暗号化（形の確認）');
const sampleEnvelope = { app: 'mamecho', version: 2, exportedAt: '2026-10-28T00:00:00.000Z', locked: { salt: 'c2FsdA==', iter: 600000 }, box: { enc: 1, iv: 'aXY=', data: 'ZGF0YQ==' } };
check('暗号化バックアップ: 正しい形なら読める', parseEncryptedBackupText(JSON.stringify(sampleEnvelope)) !== null);
same('暗号化バックアップ: ふつうのバックアップとしては読まない', parseBackupText(JSON.stringify(sampleEnvelope)), null);
same('ふつうのバックアップは、暗号化バックアップとしては読まない', parseEncryptedBackupText(backupText), null);
same('暗号化バックアップ: 計算の回数が大きすぎる（アプリが固まる）ものは読まない', parseEncryptedBackupText(JSON.stringify({ ...sampleEnvelope, locked: { salt: 'c2FsdA==', iter: 999999999 } })), null);
same('暗号化バックアップ: 計算の回数が少なすぎるものは読まない', parseEncryptedBackupText(JSON.stringify({ ...sampleEnvelope, locked: { salt: 'c2FsdA==', iter: 10 } })), null);
same('暗号化バックアップ: まぜもの（salt）がなければ読まない', parseEncryptedBackupText(JSON.stringify({ ...sampleEnvelope, locked: { salt: '', iter: 600000 } })), null);
same('暗号化バックアップ: 暗号文がなければ読まない', parseEncryptedBackupText(JSON.stringify({ ...sampleEnvelope, box: { enc: 1, iv: 'aXY=' } })), null);
same('暗号化バックアップ: ほかのアプリのものは読まない', parseEncryptedBackupText(JSON.stringify({ ...sampleEnvelope, app: 'other' })), null);
check('暗号化したバックアップかどうかを見分ける', isEncryptedBackup(sampleEnvelope) && !isEncryptedBackup(sampleBackup));
lockState.enabled = false;
check('ロックがオフ: 「バックアップは暗号化されない」と説明する', backupSafetyText().includes('暗号化されません'));
lockState.enabled = true;
check('ロックがオン: 「パスフレーズで暗号化する」と説明する', backupSafetyText().includes('パスフレーズで暗号化します'));
lockState.enabled = false;

section('固定費（毎月自動で記録）');
const rentRule = { id: 'r1', description: '家賃', amount: 80000, category: 'housing', sub: '家賃・地代', account: 'bank1', day: 27, startMonth: '2026-08', generatedUntil: '' };
const dueA = recurringDueList(rentRule, '2026-10-03');
same('固定費: まだ来ていない今月分は作らない（件数）', dueA.length, 2);
same('固定費: 開始月から作る', dueA[0].month, '2026-08');
same('固定費: 日付は毎月の指定日', dueA[1].date, '2026-09-27');
same('固定費: 指定日が来たらその月も作る', recurringDueList(rentRule, '2026-10-27').length, 3);
same('固定費: 作った月の次から作る', recurringDueList({ ...rentRule, generatedUntil: '2026-09' }, '2026-10-27')[0].month, '2026-10');
same('固定費: すべて作った後は何も作らない', recurringDueList({ ...rentRule, generatedUntil: '2026-10' }, '2026-10-27').length, 0);
same('固定費: 開始月が先なら何も作らない', recurringDueList({ ...rentRule, startMonth: '2026-12' }, '2026-10-27').length, 0);
const endRule = { ...rentRule, day: 31, startMonth: '2027-02' };
same('固定費: 31日は月末（2月は28日）', recurringDueList(endRule, '2027-02-28')[0].date, '2027-02-28');
same('固定費: 月末はまだ来ていなければ作らない', recurringDueList(endRule, '2027-02-27').length, 0);
const recTx = makeRecurringTransaction(rentRule, '2026-09', '2026-09-27');
same('固定費: 記録のID（別の端末で作っても重ならない）', recTx.id, 'rec-r1-2026-09');
same('固定費: 支出として記録する', recTx.type, 'expense');
same('固定費: 金額', recTx.amount, 80000);
same('固定費: 日付', recTx.date, '2026-09-27');
same('固定費: カテゴリ', recTx.category, 'housing');
same('固定費: 口座', recTx.account, 'bank1');
same('固定費: 名前を内容にする', recTx.description, '家賃');
check('固定費: 元の固定費の印がつく', recTx.recurringId === 'r1');
const monthItems = [{ type: 'expense', date: '2026-09-25', description: '家賃', amount: 80000, account: 'bank1' }];
check('固定費: 同じ月に同じ内容・金額の記録があれば二重にしない', hasSimilarTransaction(monthItems, rentRule, '2026-09'));
check('固定費: 金額がちがえば別の記録', !hasSimilarTransaction([{ ...monthItems[0], amount: 5000 }], rentRule, '2026-09'));
check('固定費: ちがう月なら別の記録', !hasSimilarTransaction(monthItems, rentRule, '2026-10'));
// 毎月の収入（給料など）も自動で記録できる（type: 'income'）
const salaryRule = { id: 'r9', type: 'income', description: '給与', amount: 346000, category: 'salary', sub: '給与', account: 'bank1', day: 25, startMonth: '2026-11', generatedUntil: '' };
const salaryTx = makeRecurringTransaction(salaryRule, '2026-11', '2026-11-25');
same('毎月の収入: 収入として記録する', salaryTx.type + ' ' + salaryTx.amount + ' ' + salaryTx.category, 'income 346000 salary');
check('毎月の収入: メモで自動の記録だと分かる', salaryTx.memo.includes('自動'));
check('毎月の収入: 同じ月に同じ内容・金額の「収入」があれば二重にしない', hasSimilarTransaction([{ type: 'income', date: '2026-11-25', description: '給与', amount: 346000 }], salaryRule, '2026-11'));
check('毎月の収入: 同じ内容・金額でも「支出」なら別の記録', !hasSimilarTransaction([{ type: 'expense', date: '2026-11-25', description: '給与', amount: 346000 }], salaryRule, '2026-11'));
same('毎月の記録: 種類のない古い固定費は支出', recurringTypeOf(rentRule) + ' ' + recurringTypeOf(salaryRule) + ' ' + recurringTypeOf({ type: 'x' }), 'expense income expense');
// 記録のコピー
const copied = copyForNewRecord({ id: 'c1', date: '2026-10-03', type: 'expense', amount: 1200, account: 'bank1', category: 'food', sub: '外食', description: 'ランチ', memo: 'メモ', include: true, createdAt: 5, recurringId: 'r1', billMonth: '2026-11', imported: 'x' }, '2026-11-16');
same('コピー: 内容・金額・カテゴリ・口座はそのまま、日付は今日', [copied.description, copied.amount, copied.category, copied.sub, copied.account, copied.date].join(' '), 'ランチ 1200 food 外食 bank1 2026-11-16');
check('コピー: 番号・作った時刻・固定費や取り込みの印は引きつがない（別の新しい記録になる）', !('id' in copied) && !('createdAt' in copied) && !('recurringId' in copied) && !('billMonth' in copied) && !('imported' in copied));
same('固定費: 保存データに固定費の一覧がなくても空で始まる', normalizeProfile({ accounts: [] }).recurring.length, 0);
same('固定費: 保存データの固定費はそのまま残る', normalizeProfile({ accounts: [], recurring: [rentRule] }).recurring[0].amount, 80000);

section('支出が給与でまかなえなければアウト');
const ruleOk = judgeSalaryRule(300000, 0, 250000);
same('給与ルール: 給与が支出以上ならアウトではない', ruleOk.out, false);
same('給与ルール: 差額（支出−給与）', ruleOk.gap, -50000);
same('給与ルール: 今月の給与で見る', ruleOk.basis, 'now');
const ruleOut = judgeSalaryRule(200000, 0, 250000);
same('給与ルール: 支出が給与をこえたらアウト', ruleOut.out, true);
same('給与ルール: 足りない額', ruleOut.gap, 50000);
const ruleEdge = judgeSalaryRule(250000, 0, 250000);
same('給与ルール: ちょうど同じならアウトではない', ruleEdge.out, false);
const ruleAvg = judgeSalaryRule(0, 300000, 100000);
same('給与ルール: 今月まだ給与がなければ直近の平均で見る', ruleAvg.basis, 'average');
same('給与ルール: 平均の給与を使う', ruleAvg.salary, 300000);
same('給与ルール: 平均で足りていればアウトではない', ruleAvg.out, false);
const ruleAvgOut = judgeSalaryRule(0, 200000, 250000);
same('給与ルール: 平均でも足りなければアウト', ruleAvgOut.out, true);
const ruleUnknown = judgeSalaryRule(0, 0, 50000);
same('給与ルール: 給与の記録が全くなければ判定しない（アウトにしない）', ruleUnknown.out, false);
same('給与ルール: 判定できない印', ruleUnknown.basis, 'none');
same('給与ルール: 支出もなければアウトではない', judgeSalaryRule(0, 0, 0).out, false);

allTransactions = [
  { id: 's1', type: 'income', date: '2026-07-25', amount: 300000, category: 'salary' },
  { id: 's2', type: 'income', date: '2026-08-25', amount: 320000, category: 'salary' },
  { id: 's3', type: 'income', date: '2026-08-26', amount: 50000, category: 'business' },
  { id: 's4', type: 'income', date: '2026-09-25', amount: 0, category: 'salary' },
];
same('給与の平均: 給与があった月だけで平均する', averageSalaryOf([
  summarizeRange({ start: '2026-07-01', end: '2026-08-01' }),
  summarizeRange({ start: '2026-08-01', end: '2026-09-01' }),
  summarizeRange({ start: '2026-09-01', end: '2026-10-01' }),
]), 310000);
same('給与の平均: 給与の記録がなければ0', averageSalaryOf([summarizeRange({ start: '2025-01-01', end: '2025-02-01' })]), 0);
allTransactions = [];

section('カード利用通知メールの読み取り');
const noticeMail = [
  'いつも【ＯＳ】ＪＣＢカードＷ　ｐｌｕｓ　Ｌをご利用いただきありがとうございます。',
  'JCBカードのご利用がありましたのでご連絡します。',
  '',
  'カード名称　：　【ＯＳ】ＪＣＢカードＷ　ｐｌｕｓ　Ｌ',
  '【ご利用日時(日本時間)】　2026/10/04 20:18',
  '【ご利用金額】　1,000円',
  '【ご利用先】　テストショウテン',
  '',
  '▼ご留意点',
].join('\n');
const noticeA = parseCardNoticeEmail(noticeMail, '2026-10-05');
check('メール: 読み取れる', noticeA !== null);
same('メール: 日付', noticeA.date, '2026-10-04');
same('メール: 金額（カンマと「円」を取る）', noticeA.amount, 1000);
same('メール: ご利用先', noticeA.merchant, 'テストショウテン');
check('メール: カード名にJCBがふくまれる', noticeA.cardName.indexOf('JCB') !== -1);
const noticeB = parseCardNoticeEmail('利用日：2026年9月3日\n利用金額：¥12,345\n利用先：サンプル書店', '2026-10-05');
same('メール: 別の書き方の日付（年月日）', noticeB.date, '2026-09-03');
same('メール: 別の書き方の金額（円マーク）', noticeB.amount, 12345);
same('メール: 別の書き方のご利用先', noticeB.merchant, 'サンプル書店');
const noticeC = parseCardNoticeEmail('ご利用日時：10/04 20:18\nご利用金額：500円\nご利用先：テスト', '2026-10-05');
same('メール: 年がなければ今年', noticeC.date, '2026-10-04');
same('メール: 年がない日付が今日より先なら、去年の日付にする（年末の買い物を年明けに読む）', parseCardNoticeEmail('ご利用日時：12/31 20:18\nご利用金額：500円\nご利用先：テスト', '2027-01-02').date, '2026-12-31');
check('メール: 金額がなければ読めない', parseCardNoticeEmail('ご利用日時：2026/10/04\nご利用先：テスト', '2026-10-05') === null);
check('メール: 関係ない文章は読めない', parseCardNoticeEmail('こんにちは。今日はいい天気ですね。', '2026-10-05') === null);
check('メール: 空は読めない', parseCardNoticeEmail('', '2026-10-05') === null);
const noticeD = parseCardNoticeEmail('ご利用金額：800円\nご利用先：テスト', '2026-10-05');
same('メール: 日付がなければ今日', noticeD.date, '2026-10-05');
const noticeAccounts = [
  { id: 'bank1', kind: 'bank', name: '銀行' },
  { id: 'card1', kind: 'card', name: 'メインカード', card: { company: 'jcb' } },
  { id: 'card2', kind: 'card', name: 'サブ', card: { company: 'smbc' } },
];
same('メール: カード名から口座を選ぶ（JCB）', findCardAccountForNotice('【OS】JCBカードW plus L', noticeAccounts).id, 'card1');
check('メール: 合うカードがなければ null', findCardAccountForNotice('どこかのカード', noticeAccounts) === null);

section('安全のための確認');
const secretProfile = { accounts: [], settings: { startDay: 25, mailImport: { url: 'https://script.google.com/macros/s/X/exec', key: 'SECRETKEYSECRETKEY12', lastReceivedAt: 5 } } };
const exported = profileForExport(secretProfile);
check('書き出し: バックアップに合言葉を入れない', JSON.stringify(exported).indexOf('SECRETKEYSECRETKEY12') === -1);
check('書き出し: バックアップに取り込み係のURLを入れない', JSON.stringify(exported).indexOf('script.google.com') === -1);
same('書き出し: ほかの設定はそのまま', exported.settings.startDay, 25);
same('書き出し: 元のデータは変えない', secretProfile.settings.mailImport.key, 'SECRETKEYSECRETKEY12');
same('読み込み: 古い版で保存されたメール取り込みの鍵は捨てる', normalizeProfile({ accounts: [], settings: { startDay: 25, mailImport: { key: 'OLDSECRETOLDSECRET', url: 'https://script.google.com/macros/s/X/exec' } } }).settings.mailImport, undefined);
same('読み込み: ほかの設定は残る', normalizeProfile({ accounts: [], settings: { startDay: 25, mailImport: { key: 'x' } } }).settings.startDay, 25);
same('CSV: = で始まる文字は式にならないようにする', csvTextCell('=HYPERLINK("http://x")'), '"\'=HYPERLINK(""http://x"")"');
same('CSV: + で始まる文字も同じ', csvTextCell('+81'), "'+81");
same('CSV: @ で始まる文字も同じ', csvTextCell('@SUM(1)'), "'@SUM(1)");
same('CSV: ふつうの文字はそのまま', csvTextCell('スーパー'), 'スーパー');
same('CSV: 金額（数字）はそのまま', csvCell(-1200), '-1200');

section('サンプルのデータ');
const sampleForTest = createSampleData();
check('サンプル: 固定費の一覧（空）がある（家計簿・設定の画面が落ちないように）', Array.isArray(sampleForTest.profile.recurring));
check('サンプル: 読み込みの補いを通しても同じ形', Array.isArray(normalizeProfile(sampleForTest.profile).recurring));

section('暗号化ロックのパスフレーズ');
same('パスフレーズ: 前から使っている8文字以上はそのまま使える', MIN_PASSPHRASE_LENGTH, 8);
check('パスフレーズ: 8文字より短いものは使えない', passphraseProblem('neko123') !== '');
same('パスフレーズ: 8文字なら使える（注意は出る）', passphraseProblem('neko1234'), '');
check('パスフレーズ: 12文字未満には注意を出す', passphraseWarning('neko1234') !== '');
check('パスフレーズ: 数字だけには注意を出す', passphraseWarning('123456789012') !== '');
check('パスフレーズ: 同じ文字のくり返しには注意を出す', passphraseWarning('aaaaaaaaaaaaaaaa') !== '');
same('パスフレーズ: 単語をつなげた長いものは注意なし', passphraseWarning('neko-sakura-umi-hoshi'), '');
same('パスフレーズ: 日本語の文も注意なし', passphraseWarning('きょうはねこがよくねむる日'), '');
const candidatesA = passphraseCandidates('ｎｅｋｏ１２３４');
check('パスフレーズ: 全角で打っても、半角の版も試す', candidatesA.indexOf('neko1234') !== -1);
check('パスフレーズ: 打ったままの版も試す（前に全角で決めた人のため）', candidatesA.indexOf('ｎｅｋｏ１２３４') !== -1);
same('パスフレーズ: 同じものは2回試さない', passphraseCandidates('neko1234').length, 1);

section('カレンダーの金額（小さいマスに収める）');
same('カレンダー: 0円は空', calendarAmountShort(0), '');
same('カレンダー（スマホ）: 1000円未満はそのまま', calendarAmountShort(980), '980');
same('カレンダー（スマホ）: 1000円以上は「千」で短く', calendarAmountShort(1262), '1.3千');
same('カレンダー（スマホ）: 1万円以上は「万」で短く', calendarAmountShort(13870), '1.4万');
same('カレンダー（スマホ）: 10万円以上も短く', calendarAmountShort(125000), '12.5万');
same('カレンダー（スマホ）: 9,950円は「10千」ではなく「1万」', calendarAmountShort(9950), '1万');
same('カレンダー（スマホ）: 9,949円は「9.9千」', calendarAmountShort(9949), '9.9千');
same('グラフの目盛り: 15,000円は「1.5万」（四捨五入で2万にしない）', formatYenShort(15000), '1.5万');
same('グラフの目盛り: 25,000円は「2.5万」', formatYenShort(25000), '2.5万');
same('グラフの目盛り: 10,000円は「1万」', formatYenShort(10000), '1万');
same('グラフの目盛り: 1,234,567円は「123.5万」', formatYenShort(1234567), '123.5万');
same('グラフの目盛り: 12,345,678円は「1,235万」', formatYenShort(12345678), '1,235万');
same('グラフの目盛り: 5,000円はそのまま', formatYenShort(5000), '5,000');
same('グラフの目盛り: マイナス', formatYenShort(-25000), '−2.5万');

section('Face ID で開く');
check('Face ID: ホーム画面のアプリ（https・WebAuthnあり）なら使える', biometricEnvironmentOk(true, false, true));
check('Face ID: Claude の中では使わない', !biometricEnvironmentOk(true, true, true));
check('Face ID: WebAuthn がない端末では使えない', !biometricEnvironmentOk(false, false, true));
check('Face ID: https でなければ使えない', !biometricEnvironmentOk(true, false, false));
const bioRecord = { credentialId: 'Y3JlZA==', prfSalt: 'c2FsdA==', iv: 'aXY=', data: 'ZGF0YQ==', lockSalt: 'LOCKSALT' };
check('Face ID: 今のロックと同じ鍵の記録なら使える', biometricRecordUsable(bioRecord, 'LOCKSALT'));
check('Face ID: ロックを作り直したあと（鍵がちがう）は使わない', !biometricRecordUsable(bioRecord, 'NEWSALT'));
check('Face ID: 記録がなければ使わない', !biometricRecordUsable(null, 'LOCKSALT'));
check('Face ID: 記録が欠けていれば使わない', !biometricRecordUsable({ ...bioRecord, data: '' }, 'LOCKSALT'));

section('開くときに自動で Face ID を出す');
const autoBase = { usable: true, locked: true, dialogOpen: true, visible: true, alreadyTried: false, inProgress: false };
check('自動 Face ID: ロック画面が出ていて、この端末に登録ずみなら出す', shouldAutoStartBiometric(autoBase));
check('自動 Face ID: 登録していなければ出さない', !shouldAutoStartBiometric({ ...autoBase, usable: false }));
check('自動 Face ID: アプリが裏にあるときは出さない', !shouldAutoStartBiometric({ ...autoBase, visible: false }));
check('自動 Face ID: 1回やめたら、勝手にくり返さない', !shouldAutoStartBiometric({ ...autoBase, alreadyTried: true }));
check('自動 Face ID: 確認している途中は、重ねて出さない', !shouldAutoStartBiometric({ ...autoBase, inProgress: true }));
check('自動 Face ID: ロックしていないときは出さない', !shouldAutoStartBiometric({ ...autoBase, locked: false }));
check('自動 Face ID: ロック画面が閉じていれば出さない', !shouldAutoStartBiometric({ ...autoBase, dialogOpen: false }));

section('アプリから離れたときのロック（1分）');
const leaveBase = { enabled: true, hasKey: true, locked: false, insideClaude: false, leftAt: 1000000, now: 1000000 + 60 * 1000 };
check('離れて1分たって戻ったら、ロックする', shouldLockAfterLeaving(leaveBase));
check('離れて59秒で戻ったら、ロックしない（LINE を見て戻るくらいなら、そのまま）', !shouldLockAfterLeaving({ ...leaveBase, now: leaveBase.leftAt + 59 * 1000 }));
check('離れていなければ、ロックしない', !shouldLockAfterLeaving({ ...leaveBase, leftAt: 0 }));
check('ロックがオフなら、ロックしない', !shouldLockAfterLeaving({ ...leaveBase, enabled: false }));
check('もうロック中なら、重ねてロックしない', !shouldLockAfterLeaving({ ...leaveBase, locked: true }));
check('開いていない（鍵がない）なら、ロックしない', !shouldLockAfterLeaving({ ...leaveBase, hasKey: false }));
check('Claude の中では、1分のロックはしない（10分のまま）', !shouldLockAfterLeaving({ ...leaveBase, insideClaude: true }));

section('Face ID が出ないときの説明と、登録のおすすめ');
same('Face ID の状態: Claude の中で開いている', biometricStatusOf(true, false, false), 'claude');
same('Face ID の状態: 使えない端末・ブラウザ', biometricStatusOf(false, false, false), 'unsupported');
same('Face ID の状態: 使えるが、まだ登録していない', biometricStatusOf(false, true, false), 'not-registered');
same('Face ID の状態: 使える', biometricStatusOf(false, true, true), 'ready');
check('Face ID の状態: 出ないときは、かならず理由の説明がある', ['claude', 'unsupported', 'not-registered'].every((status) => Boolean(BIOMETRIC_STATUS_HINTS[status])));
const offerBase = { available: true, registered: false, dismissed: false, openedWithBiometric: false };
check('Face ID のおすすめ: パスフレーズで開いて、まだ登録していなければ聞く', shouldOfferBiometric(offerBase));
check('Face ID のおすすめ: 登録ずみなら聞かない', !shouldOfferBiometric({ ...offerBase, registered: true }));
check('Face ID のおすすめ: 「今はしない」を押したら、もう聞かない', !shouldOfferBiometric({ ...offerBase, dismissed: true }));
check('Face ID のおすすめ: 使えない場所では聞かない', !shouldOfferBiometric({ ...offerBase, available: false }));
check('Face ID のおすすめ: Face ID で開いたときは聞かない', !shouldOfferBiometric({ ...offerBase, openedWithBiometric: true }));

section('まちがえて消さないための確認（「削除」と入力）');
check('削除の確認: 「削除」と入れたら押せる', isDeleteWordTyped('削除'));
check('削除の確認: ひらがなの「さくじょ」でも押せる', isDeleteWordTyped('さくじょ'));
check('削除の確認: 前後の空白は気にしない', isDeleteWordTyped(' 削除　'));
check('削除の確認: 空では押せない', !isDeleteWordTyped(''));
check('削除の確認: 途中まででは押せない', !isDeleteWordTyped('さくじ'));
check('削除の確認: ちがう言葉では押せない', !isDeleteWordTyped('はい'));

section('手取り計算（2026年度の料率・税）');
// 期待する値は、協会けんぽの保険料額表（東京・令和8年度）と国税庁の資料をもとに手で計算したもの
same('手取り: 額面の読み取り（ふつうの数字）', takeHomeAmountOf('300,000'), 300000);
same('手取り: 額面の読み取り（30万）', takeHomeAmountOf('30万'), 300000);
same('手取り: 額面の読み取り（全角の３０．５万）', takeHomeAmountOf('３０．５万'), 305000);
same('手取り: 額面の読み取り（30万5000）', takeHomeAmountOf('30万5000'), 305000);
same('手取り: 額面の読み取り（空なら null）', takeHomeAmountOf(''), null);
check('手取り: 額面の読み取り（文字だけなら NaN）', Number.isNaN(takeHomeAmountOf('ねこ')));
same('手取り: 都道府県は47そろっている', TAKE_HOME_RULES.healthRates.length, 47);

same('標準報酬月額: 30万円 → 30万円', standardMonthlyPayOf(300000), 300000);
same('標準報酬月額: 289,999円 → 28万円', standardMonthlyPayOf(289999), 280000);
same('標準報酬月額: 29万円ちょうど → 30万円', standardMonthlyPayOf(290000), 300000);
same('標準報酬月額: 6万円 → いちばん下の5.8万円', standardMonthlyPayOf(60000), 58000);
same('標準報酬月額: 150万円 → いちばん上の139万円', standardMonthlyPayOf(1500000), 1390000);
same('厚生年金の標準報酬月額: 下は8.8万円', pensionStandardPayOf(58000), 88000);
same('厚生年金の標準報酬月額: 上は65万円', pensionStandardPayOf(1390000), 650000);
same('保険料の端数: ちょうど50銭は切り捨て', roundEmployeeShare(5713, 2), 2856);
same('保険料の端数: 50銭より上は切り上げ', roundEmployeeShare(13340000, 200000), 67);

same('給与所得: 74万1千円未満は0', salaryIncomeOf(741000 - 1), 0);
same('給与所得: 200万円 → 126万円（2026年は74万円を引く）', salaryIncomeOf(2000000), 1260000);
same('給与所得: 219万9,999円 → 145万6千円（国税庁の表）', salaryIncomeOf(2199999), 1456000);
same('給与所得: 220万円 → 146万円', salaryIncomeOf(2200000), 1460000);
same('給与所得: 360万円 → 244万円', salaryIncomeOf(3600000), 2440000);
same('給与所得: 360万3,999円 → 244万円（4千円きざみ）', salaryIncomeOf(3603999), 2440000);
same('給与所得: 700万円 → 520万円', salaryIncomeOf(7000000), 5200000);
same('給与所得: 1200万円 → 1005万円（控除は195万円まで）', salaryIncomeOf(12000000), 10050000);
same('所得税の基礎控除: 489万円以下は104万円', incomeTaxBasicDeductionOf(4890000), 1040000);
same('所得税の基礎控除: 489万円をこえると67万円', incomeTaxBasicDeductionOf(4890001), 670000);
same('所得税の基礎控除: 655万円をこえると62万円', incomeTaxBasicDeductionOf(6550001), 620000);
same('所得税の基礎控除: 2500万円をこえると0', incomeTaxBasicDeductionOf(25000001), 0);
same('住民税の基礎控除: 43万円', residentTaxBasicDeductionOf(5000000), 430000);

// 例1: 月30万円・東京・40歳未満・扶養なし・ボーナスなし
const pay30 = calculateTakeHomePay({ monthlyGross: 300000, prefecture: '東京都', ageGroup: 'under40' });
same('手取り（月30万）: 健康保険', pay30.monthly.health, 14775);
same('手取り（月30万）: 介護保険はなし', pay30.monthly.care, 0);
same('手取り（月30万）: 子ども・子育て支援金', pay30.monthly.childSupport, 345);
same('手取り（月30万）: 厚生年金', pay30.monthly.pension, 27450);
same('手取り（月30万）: 雇用保険', pay30.monthly.employment, 1500);
same('手取り（月30万）: 所得税（1年分）', pay30.yearly.incomeTax, 44400);
same('手取り（月30万）: 所得税（月）', pay30.monthly.incomeTax, 3700);
same('手取り（月30万）: 住民税（1年分）', pay30.yearly.residentTax, 150500);
same('手取り（月30万）: 住民税（月）', pay30.monthly.residentTax, 12542);
same('手取り（月30万）: 毎月の手取り', pay30.monthly.takeHome, 239688);
same('手取り（月30万）: 1年の手取り', pay30.yearly.takeHome, 2876260);
same('手取り（月30万）: ボーナスがなければ null', pay30.bonus, null);

// 例2: 月30万円＋ボーナス年60万円・東京・45歳
const pay30bonus = calculateTakeHomePay({ monthlyGross: 300000, bonusYearly: 600000, prefecture: '東京都', ageGroup: 'from40to64' });
same('手取り（40〜64歳）: 健康保険は介護を別にする', pay30bonus.monthly.health, 14775);
same('手取り（40〜64歳）: 介護保険', pay30bonus.monthly.care, 2430);
same('手取り（ボーナス）: 社会保険料（2回分）', pay30bonus.bonus.socialInsurance, 93000);
same('手取り（ボーナス）: 所得税（ボーナスで増える分）', pay30bonus.bonus.incomeTax, 19800);
same('手取り（ボーナス）: ボーナスの手取り', pay30bonus.bonus.takeHome, 487200);
same('手取り（ボーナス）: 所得税（月）', pay30bonus.monthly.incomeTax, 3575);
same('手取り（ボーナス）: 所得税（1年分）', pay30bonus.yearly.incomeTax, 62700);
same('手取り（ボーナス）: 住民税（1年分）', pay30bonus.yearly.residentTax, 186300);
same('手取り（ボーナス）: 1年の手取り', pay30bonus.yearly.takeHome, 3300000);

// 例3: 月100万円（標準報酬月額は98万円、厚生年金は65万円が上限）
const pay100 = calculateTakeHomePay({ monthlyGross: 1000000, prefecture: '東京都', ageGroup: 'under40' });
same('手取り（月100万）: 健康保険', pay100.monthly.health, 48265);
same('手取り（月100万）: 厚生年金は上限', pay100.monthly.pension, 59475);
same('手取り（月100万）: 所得税（1年分・税率23%）', pay100.yearly.incomeTax, 1244000);
same('手取り（月100万）: 住民税（1年分）', pay100.yearly.residentTax, 827700);

// 例4: 月40万円・配偶者と家族1人を扶養（50銭ちょうどの切り捨てもある）
const pay40family = calculateTakeHomePay({ monthlyGross: 400000, prefecture: '東京都', ageGroup: 'under40', spouse: true, dependents: 1 });
same('手取り（扶養あり）: 健康保険（20,192.5円 → 20,192円）', pay40family.monthly.health, 20192);
same('手取り（扶養あり）: 支援金（471.5円 → 471円）', pay40family.monthly.childSupport, 471);
same('手取り（扶養あり）: 所得税（1年分）', pay40family.yearly.incomeTax, 44700);
same('手取り（扶養あり）: 住民税（1年分・調整控除も3人分）', pay40family.yearly.residentTax, 156100);

// 例5: 月9万円（所得税も住民税もかからない）
const pay9 = calculateTakeHomePay({ monthlyGross: 90000, prefecture: '東京都', ageGroup: 'under40' });
same('手取り（月9万）: 社会保険料', pay9.monthly.socialInsurance, 12937);
same('手取り（月9万）: 所得税は0', pay9.yearly.incomeTax, 0);
same('手取り（月9万）: 住民税は0（非課税）', pay9.yearly.residentTax, 0);
same('手取り（月9万）: 毎月の手取り', pay9.monthly.takeHome, 77063);

// その他の条件
const payCommute = calculateTakeHomePay({ monthlyGross: 300000, commute: 15000, prefecture: '東京都', ageGroup: 'under40' });
same('手取り: 交通費（非課税）は社会保険料にはふくめる', payCommute.monthly.health, 14775);
same('手取り: 交通費（非課税）は所得税からは外す', payCommute.yearly.incomeTax, 38000);
same('手取り: 大阪府の健康保険料率（10.13%）', calculateTakeHomePay({ monthlyGross: 300000, prefecture: '大阪府', ageGroup: 'under40' }).monthly.health, 15195);
same('手取り: 65〜69歳は介護保険を給料から引かない', calculateTakeHomePay({ monthlyGross: 300000, prefecture: '東京都', ageGroup: 'from65to69' }).monthly.care, 0);
same('手取り: 70歳からは厚生年金なし', calculateTakeHomePay({ monthlyGross: 300000, prefecture: '東京都', ageGroup: 'from70' }).monthly.pension, 0);
same('手取り: 知らない都道府県なら東京都で計算', calculateTakeHomePay({ monthlyGross: 300000, prefecture: '?', ageGroup: 'under40' }).monthly.health, 14775);
const bigBonus = calculateTakeHomePay({ monthlyGross: 300000, bonusYearly: 4000000, prefecture: '東京都', ageGroup: 'under40' });
same('手取り: ボーナスの厚生年金は1回150万円まで', bigBonus.bonus.pension, 274500);
same('手取り: ボーナスの健康保険（2回分）', bigBonus.bonus.health, 197000);
const hugeBonus = calculateTakeHomePay({ monthlyGross: 300000, bonusYearly: 12000000, prefecture: '東京都', ageGroup: 'under40' });
same('手取り: ボーナスの健康保険は1年573万円まで', hugeBonus.bonus.health, 282202);
same('住民税: 配偶者を扶養していて所得100万円なら非課税', residentTaxForYear(1740000, 0, { spouse: true, dependents: 0 }), 0);
same('住民税: ひとりで所得100万円なら課税', residentTaxForYear(1740000, 0, { spouse: false, dependents: 0 }), 59500);
same('住民税: 所得割は非課税でも均等割だけかかることがある', residentTaxForYear(1790000, 0, { spouse: true, dependents: 0 }), 5000);

section('手取り計算の画面（立体の柱・入力の見やすさ）');
// 金額の入力欄に、打ちながらカンマを入れる（カーソルの位置も保つ）
const typed1 = formatDigitsWithCommas('300000', 6);
same('カンマ: 300000 → 300,000', typed1.text, '300,000');
same('カンマ: カーソルは最後のまま', typed1.caret, 7);
const typed2 = formatDigitsWithCommas('30,0000', 7);
same('カンマ: 打ち足したら付け直す', typed2.text, '300,000');
same('カンマ: 打ち足したあともカーソルは最後', typed2.caret, 7);
same('カンマ: 途中のカーソル位置を保つ', formatDigitsWithCommas('3000', 1).caret, 1);
same('カンマ: 「30万」はそのまま', formatDigitsWithCommas('30万', 3).text, '30万');
same('カンマ: 全角の数字も半角にしてカンマ', formatDigitsWithCommas('３０００', 4).text, '3,000');
same('カンマ: 空はそのまま', formatDigitsWithCommas('', 0).text, '');

// 立体の柱に使う3つ（下から積む順）
const parts30 = takeHomeParts(pay30);
same('3つに分ける: 下から 手取り・社会保険料・税金', parts30.map((part) => part.key).join(','), 'takeHome,insurance,tax');
same('3つに分ける: 手取り', parts30[0].value, 239688);
same('3つに分ける: 社会保険料', parts30[1].value, 44070);
same('3つに分ける: 税金（所得税＋住民税）', parts30[2].value, 16242);
same('3つに分ける: 合計は額面', parts30[0].value + parts30[1].value + parts30[2].value, 300000);
same('3つに分ける: 税金がないときは0', takeHomeParts(pay9)[2].value, 0);
// 31万円は標準報酬月額が1段上がるので、保険料も増える（手で計算した値）
same('額面が1万円増えたときの手取りの増え方', marginalTakeHome({ monthlyGross: 300000, prefecture: '東京都', ageGroup: 'under40' }), 6346);

// 立体の計算（少し上から見た形にする）
const notTurned = project3d(10, 0, 0, 0, 0);
same('立体: 回さず真横から見ると、横の位置はそのまま', notTurned.x, 10);
const turned = project3d(10, 0, 0, Math.PI / 2, 0);
check('立体: 90度回すと、横の位置が奥行きになる', Math.abs(turned.x) < 1e-9 && Math.abs(turned.depth + 10) < 1e-9);
const tallPoint = project3d(0, 100, 0, 0.7, 0.4);
check('立体: 高さはどの向きでも同じ割合で縮む（割合がゆがまない）', Math.abs(tallPoint.y - 100 * Math.cos(0.4)) < 1e-9);
const boxFaces = boxFaces3d({ halfWidth: 10, bottom: 0, top: 50 }, 0.01, 0.4);
const topFace = boxFaces.find((face) => face.side === 'top');
check('立体: 上の面は見える', Boolean(topFace));
check('立体: 手前の面は見える', boxFaces.some((face) => face.side === 'front'));
check('立体: 奥の面は見えない', !boxFaces.some((face) => face.side === 'back'));
check('立体: 見える面は2つか3つ', boxFaces.length >= 2 && boxFaces.length <= 3);
check('立体: 面の明るさは0〜1', boxFaces.every((face) => face.light >= 0 && face.light <= 1));
check('立体: 上の面がいちばん明るい', boxFaces.every((face) => face.light <= topFace.light));
check('立体: 面の角は4つ', boxFaces.every((face) => face.points.length === 4));

section('家計簿の内訳から明細を開く（期間・カテゴリ・中項目で取り出す）');
allTransactions = [
  { id: 's1', date: '2026-10-03', type: 'expense', amount: 1000, account: 'a', category: 'food', sub: '外食', description: 'テストショウテン', include: true },
  { id: 's2', date: '2026-10-20', type: 'expense', amount: 2000, account: 'a', category: 'food', sub: '外食', description: 'テストショウテン2', include: true },
  { id: 's3', date: '2026-10-05', type: 'expense', amount: 500, account: 'a', category: 'food', sub: '食料品', description: 'テストショウテン3', include: true },
  { id: 's4', date: '2026-09-30', type: 'expense', amount: 700, account: 'a', category: 'food', sub: '外食', description: '先月の分', include: true },
  { id: 's5', date: '2026-10-07', type: 'expense', amount: 900, account: 'a', category: 'food', sub: '外食', description: '計算対象外', include: false },
  { id: 's6', date: '2026-10-08', type: 'expense', amount: 300, account: 'a', category: 'food', sub: '', description: '中項目なし', include: true },
  { id: 's7', date: '2026-10-09', type: 'expense', amount: 400, account: 'a', description: 'カテゴリなし', include: true },
];
const octoberRange = { start: '2026-10-01', end: '2026-11-01' };
same('内訳の明細: 期間内・同じ中項目だけ', transactionsInSub(octoberRange, 'food', '外食').map((item) => item.id).join(','), 's1,s2');
same('内訳の明細: 別の中項目は入らない', transactionsInSub(octoberRange, 'food', '食料品').map((item) => item.id).join(','), 's3');
same('内訳の明細: 中項目が空なら「未分類」として出る', transactionsInSub(octoberRange, 'food', '未分類').map((item) => item.id).join(','), 's6');
same('内訳の明細: カテゴリが空なら「その他・未分類」として出る', transactionsInSub(octoberRange, 'other', '未分類').map((item) => item.id).join(','), 's7');
let subTotal = 0;
for (const item of transactionsInSub(octoberRange, 'food', '外食')) {
  subTotal = subTotal + item.amount;
}
same('内訳の明細: 合計が家計簿の中項目の金額と同じ', subTotal, summarizeRange(octoberRange).categories.food.subs['外食']);
allTransactions = [];

section('点検で見つかった計算のまちがい');
// CSVの口座名: ぴったり同じ名前を先に、なければ長い名前を
const nameAccounts = [{ id: 'r1', name: '楽天カード' }, { id: 'r2', name: '楽天' }];
same('口座名: ぴったり同じ名前の口座を選ぶ', accountIdFromName('楽天カード', nameAccounts), 'r1');
same('口座名: ぴったり同じ名前の口座を選ぶ（順番が逆でも）', accountIdFromName('楽天カード', [...nameAccounts].reverse()), 'r1');
same('口座名: 一部が合うときは、いちばん長い名前', accountIdFromName('楽天カード（家族）', nameAccounts), 'r1');
same('口座名: 合う口座がなければ空', accountIdFromName('ゆうちょ', nameAccounts), '');

// カードのポイント: 小数の計算で1ポイント少なくならない
same('ポイント: 11,000円 × 0.7% = 77ポイント', pointsFromUsage(11000, 0.7), 77);
same('ポイント: 10,000円 × 1% = 100ポイント', pointsFromUsage(10000, 1), 100);
same('ポイント: 端数は切り捨て（999円 × 1% = 9）', pointsFromUsage(999, 1), 9);

// ふだんの月の収支の平均: 記録のない月は数えない
allTransactions = [{ id: 'av1', date: '2026-09-25', type: 'income', amount: 100000, account: 'a', category: 'salary', sub: '給与', description: '給与', include: true }];
appState.profile = { settings: { startDay: 1 }, accounts: [] };
same('収支の平均: 記録が1か月分だけなら、その月の収支', averageBaseBalance({ year: 2026, month: 10 }, 3), 100000);
allTransactions = [];
same('収支の平均: 記録がなければ0', averageBaseBalance({ year: 2026, month: 10 }, 3), 0);
appState.profile = null;

// こわれたデータ（null や、リストでない月）があっても止まらない
const brokenMonthly = { '2026-10': [null, { id: 'ok1', date: '2026-10-01', type: 'expense', amount: 100, account: 'a' }, 'へんな値'], '2026-11': {} };
const cleanedMonthly = cleanMonthlyData(brokenMonthly);
same('こわれたデータ: 入出金でないものはのぞく', cleanedMonthly['2026-10'].length, 1);
same('こわれたデータ: リストでない月は空にする', cleanedMonthly['2026-11'].length, 0);
check('バックアップ: 月がリストでなければ読まない', parseBackupText(JSON.stringify({ profile: { accounts: [] }, monthly: { '2026-10': {} } })) === null);
check('バックアップ: ふつうのバックアップは読める', parseBackupText(JSON.stringify({ profile: { accounts: [] }, monthly: { '2026-10': [] } })) !== null);

// 元金がなく手数料だけの請求も、引き落としを記録したら「記録済み」になる
const feeOnlyCard = makeCard('jcb');
const feeOnlyRecords = [
  buy('2026-09-10', 12000, { payMethod: 'installment', installments: 12 }),
  { id: 'feepaid', date: '2026-10-10', type: 'expense', amount: 50, account: 'bank', paidCard: 'test-card', category: 'other', sub: 'カード手数料', description: '手数料', include: true, createdAt: 3, billMonth: '2026-10' },
];
const feeOnlyBill = buildCardBills(feeOnlyCard, feeOnlyRecords).find((item) => item.month === '2026-10');
check('手数料だけの引き落とし: 記録したら「記録済み」', feeOnlyBill && feeOnlyBill.paid === true);

section('記録を月の箱に入れる（二重にしない）');
const placeMonthly = { '2026-09': [{ id: 'p1', date: '2026-09-30', amount: 1 }], '2026-10': [] };
const placeChanged = placeTransaction(placeMonthly, { id: 'p1', date: '2026-10-02', amount: 2 });
same('箱に入れる: 日付を変えても、同じ記録は1つだけ', placeMonthly['2026-09'].length + placeMonthly['2026-10'].length, 1);
same('箱に入れる: 新しい日付の月の箱に入る', placeMonthly['2026-10'][0].amount, 2);
same('箱に入れる: 変えた月（前の箱と新しい箱）', placeChanged.sort().join(','), '2026-09,2026-10');
const strayMonthly = { '2026-08': [{ id: 's1', date: '2026-10-05', amount: 100 }] };
placeTransaction(strayMonthly, { id: 's1', date: '2026-10-05', amount: 150 });
same('箱に入れる: 日付とちがう箱に入っていた記録を直しても、二重にならない', JSON.stringify(strayMonthly), JSON.stringify({ '2026-08': [], '2026-10': [{ id: 's1', date: '2026-10-05', amount: 150 }] }));

section('同じ記録が2つ（二重に数える）を見つけて直す');
const dupRecord = { id: 'd1', date: '2026-10-05', type: 'expense', amount: 140000, account: 'bank', description: 'テスト' };
const dupMonthly = { '2026-09': [{ ...dupRecord }], '2026-10': [dupRecord, { id: 'd2', date: '2026-10-06', amount: 5 }] };
same('同じ記録: 見つける', duplicateRecordGroups(dupMonthly).length, 1);
same('同じ記録: いくつ入っているか', duplicateRecordGroups(dupMonthly)[0].copies.length, 2);
const dupChanged = removeDuplicateCopies(dupMonthly);
same('同じ記録: 1つにする（日付の月の箱のほうを残す）', dupMonthly['2026-10'].length + ':' + dupMonthly['2026-09'].length, '2:0');
same('同じ記録: 変えた月', dupChanged.join(','), '2026-09');
same('同じ記録: 直したあとは見つからない', duplicateRecordGroups(dupMonthly).length, 0);
const twiceSame = { id: 't1', date: '2026-10-01', amount: 1 };
const twiceMonthly = { '2026-10': [twiceSame, twiceSame] };
removeDuplicateCopies(twiceMonthly);
same('同じ記録: 同じ箱に2回入っていても1つにする', twiceMonthly['2026-10'].length, 1);

// 古い「仮」を締め日の月へ移すとき、移す先に同じ記録があっても二重にしない
const moveCard = { id: 'mv-card', name: 'テストカード', kind: 'card', opening: 0, openDate: '2026-01-01', card: { company: 'jcb', cycleIndex: 0 } };
const savedProfileForMove = appState.profile;
const savedMonthlyForMove = appState.monthly;
const moveManual = { id: 'mv1', date: '2026-10-15', dateFixed: true, type: 'expense', amount: 90000, account: 'mv-card', category: 'other', sub: 'カード引き落とし（仮）', description: '支払い予定（仮）', memo: '', include: true, createdAt: 1, manualBill: true, billMonth: '2026-11' };
appState.profile = { settings: { startDay: 1 }, accounts: [moveCard], budgets: {}, rules: [], recurring: [], chat: [] };
appState.monthly = { '2026-09': [{ ...moveManual }], '2026-10': [moveManual] };
upgradeAllManualBills();
same('古い「仮」の引っ越し: 同じ記録を二重にしない', appState.monthly['2026-09'].length + appState.monthly['2026-10'].length, 1);
appState.profile = savedProfileForMove;
appState.monthly = savedMonthlyForMove;

section('返金はカードの請求の「返金」の欄に入る');
const refundCard = makeCard('jcb');
const refundBill = billOf(refundCard, [buy('2026-09-01', 5000), { ...buy('2026-09-02', 2000), id: 'rf', type: 'income' }], '2026-10');
same('返金: 返金の欄', refundBill && refundBill.parts.refund, -2000);
same('返金: 1回払いの欄には入れない', refundBill && refundBill.parts.once, 5000);
same('返金: 合計は差し引き', refundBill && refundBill.total, 3000);

section('数字の点検（二重に数えていないか・数字が合っているか）');
const checkBank = { id: 'chk-bank', name: 'テスト銀行', kind: 'bank', opening: 0, openDate: '2026-01-01' };
const checkJcb = { id: 'chk-jcb', name: 'テストJCB', kind: 'card', opening: 0, openDate: '2026-01-01', card: { company: 'jcb', cycleIndex: 0 } };
const checkEpos = { id: 'chk-epos', name: 'テストエポス', kind: 'card', opening: 0, openDate: '2026-01-01', card: { company: 'epos', cycleIndex: 0 } };
const savedProfileForCheck = appState.profile;
const savedMonthlyForCheck = appState.monthly;
appState.profile = { settings: { startDay: 1 }, accounts: [checkBank, checkJcb, checkEpos], budgets: {}, rules: [], recurring: [], chat: [] };
accountById = { 'chk-bank': checkBank, 'chk-jcb': checkJcb, 'chk-epos': checkEpos };
const eposSettings = cardSettings(checkEpos);
const eposMonth = billingMonthOf('2026-10-20', eposSettings);
const refundMonth = addMonths(eposMonth, 2);
const checkRecords = [
  { ...manualBillRecord(checkJcb, '2026-12', 95000, null), id: 'chk-m1' },
  { ...manualBillRecord(checkJcb, '2026-12', 95000, null), id: 'chk-m2' },
  { id: 'chk-old', date: '2026-09-01', type: 'expense', amount: 3000, account: 'chk-jcb', category: 'food', sub: '外食', description: 'テストショウテン', memo: '', include: true, createdAt: 1 },
  { id: 'chk-paycard', date: '2026-10-10', type: 'expense', amount: 50000, account: 'chk-jcb', category: 'other', sub: '', description: 'JCB 引き落とし', memo: '', include: true, createdAt: 1 },
  { ...manualBillRecord(checkEpos, eposMonth, 55525, null), id: 'chk-m3' },
  { id: 'chk-eposbuy', date: '2026-10-20', type: 'expense', amount: 1000, account: 'chk-epos', category: 'food', sub: '外食', description: 'テストショウテン', memo: '', include: true, createdAt: 1 },
  { id: 'chk-refund', date: '2026-12-20', type: 'income', amount: 46000, account: 'chk-epos', category: 'other_income', sub: '', description: 'エポスカード お支払い', memo: '', include: true, createdAt: 1 },
  { id: 'chk-bankpay', date: '2026-10-05', type: 'expense', amount: 140000, account: 'chk-bank', category: 'other', sub: '未分類', description: 'カード', memo: '', include: true, createdAt: 1 },
  { id: 'chk-minus', date: '2026-10-06', type: 'expense', amount: -500, account: 'chk-bank', category: 'other', sub: '', description: 'テストマイナス', memo: '', include: true, createdAt: 1 },
  { id: 'chk-rent', date: '2026-10-27', type: 'expense', amount: 159000, account: 'chk-bank', category: 'housing', sub: '家賃・地代', description: 'テスト家賃', memo: '', include: true, createdAt: 1 },
  { id: 'chk-fee', date: '2026-10-27', type: 'expense', amount: 1375, account: 'chk-bank', category: 'other', sub: '', description: 'カード年会費', memo: '', include: true, createdAt: 1 },
];
appState.monthly = {};
for (const record of checkRecords) {
  placeTransaction(appState.monthly, record);
}
appState.monthly['2026-09'].push({ ...checkRecords[9] }); // 家賃の記録が、ちがう月の箱にもう1つ入っている
rebuildIndexes();
const checkResult = findNumberProblems('2026-10-28');
const checkKinds = checkResult.problems.map((problem) => problem.kind);
check('点検: 同じ記録が2つ', checkKinds.includes('duplicate'));
check('点検: 同じ月の「仮」が2つ', checkKinds.includes('manual-twice'));
check('点検: 「仮」と明細の両方がある', checkKinds.includes('manual-and-detail'));
check('点検: マイナスの請求', checkKinds.includes('minus-bill'));
check('点検: 支払日を過ぎて未記録の引き落とし', checkKinds.includes('overdue'));
check('点検: 銀行からカードへの引き落としが「支出」', checkKinds.includes('payment-as-bank-expense'));
check('点検: カードへの支払いが、カードの買い物', checkKinds.includes('payment-as-card-expense'));
check('点検: カードへの支払いが「返金」', checkKinds.includes('payment-as-refund'));
check('点検: 金額がマイナス', checkKinds.includes('minus-amount'));
const checkProblem = (kind) => checkResult.problems.find((problem) => problem.kind === kind);
same('点検: 銀行の「カード」140,000円を見つける', checkProblem('payment-as-bank-expense').lines.join('|'), '10/5 カード ¥140,000');
same('点検: 直すときは、その記録を開く', checkProblem('payment-as-card-expense').action.id, 'chk-paycard');
check('点検: ふつうの家賃は、カードの引き落としとまちがえない', !JSON.stringify(checkResult.problems.filter((problem) => problem.kind !== 'duplicate')).includes('テスト家賃'));
check('点検: 小さいカードの年会費は知らせない', !JSON.stringify(checkResult.problems).includes('カード年会費'));
same('点検: 同じ月の「仮」の説明', checkProblem('manual-twice').lines[0], 'テストJCB 2026年12月払い: ¥95,000 と ¥95,000');
const jcbCheck = checkResult.cards.find((item) => item.account.id === 'chk-jcb');
const eposCheck = checkResult.cards.find((item) => item.account.id === 'chk-epos');
const sumRows = (item) => item.rows.reduce((total, row) => total + row.amount, 0);
same('カードの内訳: 足すと合計になる（JCB）', sumRows(jcbCheck), jcbCheck.total);
same('カードの内訳: 足すと合計になる（エポス）', sumRows(eposCheck), eposCheck.total);
const jcbUnpaidTotal = buildCardBills(checkJcb).filter((bill) => !bill.paid).reduce((total, bill) => total + bill.total, 0);
same('カードの内訳: 合計は、まだ記録していない請求をすべて足したもの', jcbCheck.total, jcbUnpaidTotal);
same('カードの内訳: 「仮」の分（2つで二重）', (jcbCheck.rows.find((row) => row.label === '手入力の「仮」') || {}).amount, 190000);
same('カードの内訳: 返金はマイナスで見える', (eposCheck.rows.find((row) => row.label === '返金（マイナス）') || {}).amount, -46000);
// 同じ記録を1つにしたら、もう知らせない
removeDuplicateCopies(appState.monthly);
rebuildIndexes();
check('点検: 1つにしたら「同じ記録」は出ない', !findNumberProblems('2026-10-28').problems.some((problem) => problem.kind === 'duplicate'));
appState.profile = savedProfileForCheck;
appState.monthly = savedMonthlyForCheck;
allTransactions = [];
accountById = {};

section('全パターンのテストで見つかったまちがい（直したもの）');
// 1. アメックスの冬のボーナス払い: 期間の終わりぎりぎり（12/15）に買うと、12/10（買う前）に払う計算になっていた
const amexCard = makeCard('amex');
const amexBills = buildCardBills(amexCard, [buy('2026-12-15', 50000, { payMethod: 'bonus' })]);
same('アメックス 12/15 のボーナス払い: 1回払い（翌月10日）として計算する', amexBills.map((item) => item.payDate + ':' + item.parts.once).join(','), '2027-01-10:50000');
same('アメックス 9/1 のボーナス払い: ふつうに12月のボーナス月', buildCardBills(amexCard, [buy('2026-09-01', 50000, { payMethod: 'bonus' })]).map((item) => item.month + ':' + item.parts.bonus).join(','), '2026-12:50000');
check('入力画面の見通しも同じ（期間外と出す）', describePaymentPreview(amexCard, { date: '2026-12-15', amount: 50000, payMethod: 'bonus' }).includes('期間外'));
// 2. リボ（月1,000円）で使った額が多いと、360か月より先の元金が消えていた
const slowRevolving = makeCard('jcb', { revolvingMonthly: 1000 });
const slowBills = buildCardBills(slowRevolving, [buy('2026-10-01', 1000000, { payMethod: 'revolving' })]);
same('リボ 月1,000円 × 100万円: 元金を全部足すと100万円', slowBills.reduce((total, item) => total + item.principal, 0), 1000000);
same('リボ 月1,000円 × 100万円: 1,000回で返し終わる', slowBills.length, 1000);
// 3. 自分で決めた締め日・支払日で、支払日が締め日より前になる組み合わせを止める
same('当月払い: 15日締め・当月10日払いは止める', cycleProblem(15, 10, 0) !== '', true);
same('当月払い: 28日締め・当月30日払いは止める（2月は同じ日になる）', cycleProblem(28, 30, 0) !== '', true);
same('当月払い: 5日締め・当月27日払いは使える', cycleProblem(5, 27, 0), '');
same('翌月払い: 月末締め・翌月1日払いは使える', cycleProblem(31, 1, 1), '');
// 4. 「.00」が付いた16けたの金額を読んでいた
same('金額: 16けた＋「.00」は大きすぎるので読まない', amountCellProblem('1234567890123456.00'), '金額が大きすぎる');
same('金額: 15けた＋「.00」は読める', parseAmountCell('999999999999999.00'), 999999999999999);

section('数字の点検: 全部の記録で計算を確かめる');
const shapeAccounts = accountById;
accountById = { bank: { id: 'bank', kind: 'bank' } };
same('記録の形: 口座が見つからない記録', recordShapeProblem({ date: '2026-10-01', type: 'expense', amount: 100, account: 'gone' }), '口座が見つからない（消した口座かもしれません）');
same('記録の形: ふつうの記録', recordShapeProblem({ date: '2026-10-01', type: 'expense', amount: 100, account: 'bank' }), '');
same('記録の形: ない日付', recordShapeProblem({ date: '2026-02-30', type: 'expense', amount: 100, account: 'bank' }), '日付が読めない');
same('記録の形: 整数でない金額', recordShapeProblem({ date: '2026-10-01', type: 'expense', amount: 1.5, account: 'bank' }), '金額が整数ではない');
same('記録の形: 振替先がない', recordShapeProblem({ date: '2026-10-01', type: 'transfer', amount: 100, account: 'bank', toAccount: 'gone' }), '振替先の口座が見つからない');
accountById = shapeAccounts;
const goodBill = buildCardBills(makeCard('jcb'), [buy('2026-09-01', 3000)])[0];
same('請求の確かめ: 正しい請求', billConsistencyProblem(goodBill), '');
same('請求の確かめ: 合計がずれた請求を見つける', billConsistencyProblem({ ...goodBill, total: goodBill.total + 1 }), '合計が「元金＋手数料」と合わない');
same('請求の確かめ: 内訳とずれた請求を見つける', billConsistencyProblem({ ...goodBill, parts: { ...goodBill.parts, once: 1 } }), '元金が内訳の合計と合わない');
// 買い物と同じ額の返金で、請求が0円になった月も、振り分けを確かめられる（0円の請求をかくして、まちがいと言わない）
const zeroCard = makeCard('jcb');
const savedForZero = { profile: appState.profile, monthly: appState.monthly };
appState.profile = { settings: { startDay: 1 }, accounts: [zeroCard], budgets: {}, rules: [], recurring: [], chat: [] };
appState.monthly = {};
placeTransaction(appState.monthly, buy('2026-09-01', 5000));
placeTransaction(appState.monthly, { ...buy('2026-09-02', 5000), id: 'zero-refund', type: 'income' });
rebuildIndexes();
same('0円の請求: 計算は合っている', cardCalculationProblems(zeroCard).problems.length, 0);
const zeroCheck = findNumberProblems('2026-10-28');
check('0円の請求: 点検は「計算が合わない」と言わない', !zeroCheck.problems.some((problem) => problem.kind === 'calc-mismatch'));
same('点検: 確かめた記録の数', zeroCheck.verified.records, 2);
check('点検: 確かめた請求と月の数', zeroCheck.verified.bills >= 1 && zeroCheck.verified.periods === 1);
appState.profile = savedForZero.profile;
appState.monthly = savedForZero.monthly;
allTransactions = [];
accountById = {};

section('日付の短い書き方（表のせまい列）');
same('短い日付: 「11/10(火)」の形で、曜日の前だけで折り返す', shortMonthDayHtml('2026-11-10'), '<span class="no-break">11/10</span><wbr><span class="no-break">(火)</span>');
same('長い日付: 「11月10日(火)」の形で、曜日の前だけで折り返す', monthDayHtml('2026-11-10'), '<span class="no-break">11月10日</span><wbr><span class="no-break">(火)</span>');

section('総資産の「前とくらべて」の書き方');
// くらべる相手は「前の月の最後の日」なので、その日付をそのまま書く（「前月の同じ時点」ではない）
same('総資産: くらべる相手の日付を書く（今月なら先月末）', assetChangeBaseText({ dateText: '2026-10-31' }, '2026-11-02'), '10/31時点から');
same('総資産: 過去の月を見ているときも、前の月の最後の日', assetChangeBaseText({ dateText: '2026-09-30' }, '2026-11-02'), '9/30時点から');
same('総資産: 先の月の見込みは、今日とくらべる', assetChangeBaseText({ dateText: '2026-11-02' }, '2026-11-02'), '今日（11/2）から');
// くらべる相手は、見ている日より前の、いちばん新しいグラフの点
const assetPoints = [{ dateText: '2026-09-30' }, { dateText: '2026-10-31' }, { dateText: '2026-11-02' }];
same('くらべる相手: 今月（今日の点）を見ているときは先月末', previousAssetPoint(assetPoints, '2026-11-02').dateText, '2026-10-31');
same('くらべる相手: 先の月（5/31の見込み）を見ているときは今日', previousAssetPoint(assetPoints, '2027-05-31').dateText, '2026-11-02');
same('くらべる相手: 過去の月（10/31）を見ているときは、その前の月末', previousAssetPoint(assetPoints.slice(0, 2), '2026-10-31').dateText, '2026-09-30');
same('くらべる相手: 前の点がなければ null', previousAssetPoint([{ dateText: '2026-10-31' }], '2026-10-31'), null);
check('先の月かどうか: 来月は先の月', isFuturePeriod({ year: 2026, month: 12 }, '2026-11-02'));
check('先の月かどうか: 今月は先の月ではない', !isFuturePeriod({ year: 2026, month: 11 }, '2026-11-02'));

section('番号（id）のない記録に番号を付ける（押しても開かない記録をなくす）');
const noIdMonthly = { '2026-11': [{ date: '2026-11-01', type: 'expense', amount: 138000 }, { id: '', date: '2026-11-02', type: 'expense', amount: 1 }, { id: 'keep', date: '2026-11-03', type: 'expense', amount: 2 }] };
const noIdChanged = assignMissingIds(noIdMonthly);
same('番号を付けた月', noIdChanged.join(','), '2026-11');
check('番号のない記録に、番号が付く', noIdMonthly['2026-11'].every((item) => typeof item.id === 'string' && item.id !== ''));
same('もとからある番号は変えない', noIdMonthly['2026-11'][2].id, 'keep');
check('付けた番号は重ならない', noIdMonthly['2026-11'][0].id !== noIdMonthly['2026-11'][1].id);
same('全部に番号があれば、何もしない', assignMissingIds(noIdMonthly).length, 0);

section('総資産の増減の内訳（なぜ増えた・減ったか）');
const changeBank = { id: 'cb-bank', name: 'テスト銀行', kind: 'bank', opening: 200000, openDate: '2026-10-01' };
const changeCard = { id: 'cb-card', name: 'テストカード', kind: 'card', opening: 0, openDate: '2026-10-01', card: { company: 'jcb', cycleIndex: 0 } };
const changeNewCard = { id: 'cb-new', name: '新しいカード', kind: 'card', opening: -138000, openDate: '2026-11-01', card: { company: 'smbc', cycleIndex: 0 } };
const savedForChange = { profile: appState.profile, monthly: appState.monthly };
appState.profile = { settings: { startDay: 1 }, accounts: [changeBank, changeCard, changeNewCard], budgets: {}, rules: [], recurring: [], chat: [] };
appState.monthly = {};
const changeRecords = [
  { id: 'c1', date: '2026-10-25', type: 'income', amount: 300000, account: 'cb-bank', category: 'salary', sub: '給与', description: '給与', include: true, createdAt: 1 },
  { id: 'c2', date: '2026-11-01', type: 'expense', amount: 159000, account: 'cb-bank', category: 'housing', sub: '家賃・地代', description: '家賃', include: true, createdAt: 2 },
  { id: 'c3', date: '2026-11-01', type: 'expense', amount: 3000, account: 'cb-card', category: 'food', sub: '外食', description: 'テストショウテン', include: true, createdAt: 3 },
  { id: 'c4', date: '2026-11-02', type: 'income', amount: 21000, account: 'cb-bank', category: 'extra', sub: '臨時収入', description: '臨時', include: true, createdAt: 4 },
  { id: 'c5', date: '2026-11-02', type: 'expense', amount: 5000, account: 'cb-bank', category: 'other', sub: '雑費', description: '対象外', include: false, createdAt: 5 },
  { id: 'c6', date: '2026-11-02', type: 'adjust', amount: -1000, account: 'cb-bank', description: '残高修正', include: true, createdAt: 6 },
  { id: 'c7', date: '2026-11-02', type: 'transfer', amount: 10000, account: 'cb-bank', toAccount: 'cb-card', description: '引き落とし', include: true, createdAt: 7 },
  { ...manualBillRecord(changeCard, '2026-12', 50000, null), id: 'c8' },
  { id: 'c9', date: '2026-11-25', type: 'income', amount: 346000, account: 'cb-bank', category: 'salary', sub: '給与', description: '給与', include: true, createdAt: 9 },
  { id: 'c10', date: '2026-11-01', type: 'expense', amount: 999, account: 'cb-gone', category: 'other', sub: '雑費', description: '消した口座', include: true, createdAt: 10 },
];
for (const record of changeRecords) {
  placeTransaction(appState.monthly, record);
}
rebuildIndexes();
const change = assetChangeBreakdown('2026-10-31', '2026-11-02');
const changePart = (key) => (change.parts.find((part) => part.key === key) || { amount: 0 }).amount;
same('増減: 合計（10/31 → 11/2）', change.total, -285000);
same('増減: 総資産の差と同じ', change.total, assetBreakdownOn('2026-11-02').net - assetBreakdownOn('2026-10-31').net);
same('増減の内訳: 収入', changePart('income'), 21000);
same('増減の内訳: 支出（銀行・現金など）', changePart('otherExpense'), -159000);
same('増減の内訳: 支出（カード払い）', changePart('cardExpense'), -3000);
same('増減の内訳: 計算対象外にした入出金', changePart('excluded'), -5000);
same('増減の内訳: 残高修正', changePart('adjust'), -1000);
same('増減の内訳: 新しく登録した口座の最初の残高（借りている額）', changePart('newAccount'), -138000);
check('増減の内訳: 振替は総資産を変えないので出さない', !change.parts.some((part) => part.key === 'transfer'));
check('増減の内訳: 先の日付の記録（11/15 の仮・11/25 の給料）は入らない', changePart('manualBill') === 0 && changePart('income') === 21000);
same('増減の内訳: 内訳を足すと合計', change.parts.reduce((total, part) => total + part.amount, 0), change.total);
same('増減の内訳: 口座ごと（大きい順）', change.accounts.map((item) => item.account.id + ':' + item.amount).join(','), 'cb-bank:-154000,cb-new:-138000,cb-card:7000');
same('増減の内訳: 口座ごとを足すと合計', change.accounts.reduce((total, item) => total + item.amount, 0), change.total);
same('増減の内訳: 大きく動いた記録（振替はのぞく・大きい順）', change.records.map((item) => item.transaction.id + ':' + item.amount).join(','), 'c2:-159000,c4:21000,c5:-5000,c3:-3000,c6:-1000');
same('増減の内訳: カードの仮の支出は、締め日に入る', (assetChangeBreakdown('2026-11-14', '2026-11-15').parts.find((part) => part.key === 'manualBill') || {}).amount, -50000);
const future = futureCountedTotals(periodRange({ year: 2026, month: 11 }), '2026-11-02');
same('今日より先の日付の記録: 収入（11/25 の給料）', future.income, 346000);
same('今日より先の日付の記録: 支出（11/15 の仮）', future.expense, 50000);
same('今日より先の日付の記録: 件数', future.count, 2);
appState.profile = savedForChange.profile;
appState.monthly = savedForChange.monthly;
allTransactions = [];
accountById = {};

section('1年で稼いだお金（1月〜12月）');
const savedForYear = { profile: appState.profile, monthly: appState.monthly };
appState.profile = { settings: { startDay: 25 }, accounts: [{ id: 'yr-bank', name: '銀行', kind: 'bank', opening: 0, openDate: '2025-01-01' }], budgets: {}, rules: [], recurring: [], chat: [] };
appState.monthly = {};
for (const record of [
  { id: 'yr1', date: '2026-01-25', type: 'income', amount: 300000, account: 'yr-bank', category: 'salary', sub: '給与', include: true },
  { id: 'yr2', date: '2026-06-30', type: 'income', amount: 500000, account: 'yr-bank', category: 'salary', sub: '賞与', include: true },
  { id: 'yr3', date: '2026-03-10', type: 'income', amount: 20000, account: 'yr-bank', category: 'trade', sub: '株式の売却益', include: true },
  { id: 'yr4', date: '2026-04-10', type: 'expense', amount: 5000, account: 'yr-bank', category: 'tradeLoss', sub: '株式の売却損', include: true },
  { id: 'yr5', date: '2026-05-01', type: 'income', amount: 9000, account: 'yr-bank', category: 'dividend', sub: '配当', include: true },
  { id: 'yr6', date: '2026-05-02', type: 'income', amount: 7000, account: 'yr-bank', category: 'salary', sub: '給与', include: false },
  { id: 'yr7', date: '2026-02-01', type: 'expense', amount: 100000, account: 'yr-bank', category: 'food', sub: '食料品', include: true },
  { id: 'yr8', date: '2026-12-10', type: 'income', amount: 600000, account: 'yr-bank', category: 'salary', sub: '賞与', include: true },
  { id: 'yr9', date: '2025-12-31', type: 'income', amount: 111, account: 'yr-bank', category: 'salary', sub: '給与', include: true },
  { id: 'yr10', date: '2026-02-03', type: 'transfer', amount: 40000, account: 'yr-bank', toAccount: 'yr-bank', include: true },
]) {
  placeTransaction(appState.monthly, record);
}
rebuildIndexes();
const year2026 = yearEarnings(2026, '2026-11-14');
same('1年: 稼いだお金 = 給与 + 賞与 + 配当 + 投資の損益（計算対象外・振替・前の年・今日より先はのぞく）', year2026.earned, 300000 + 500000 + 9000 + 20000 - 5000);
same('1年: 給与（賞与ふくむ）とうち賞与', year2026.salary + ' / ' + year2026.bonus, '800000 / 500000');
same('1年: 投資の損益', year2026.tradeNet, 15000);
same('1年: 内訳は多い順（投資はのぞく）', year2026.categories.map((item) => item.id + ':' + item.total).join(','), 'salary:800000,dividend:9000');
same('1年: 残ったお金 = 稼いだお金 − 生活費', year2026.saved, 824000 - 100000);
same('1年: 月ごと（1月・3月・6月）', [year2026.months[0], year2026.months[2], year2026.months[5]].join(','), '300000,20000,500000');
same('1年: 何に使ったか（生活費。多い順）', year2026.spendingCategories.map((item) => item.id + ':' + item.total).join(','), 'food:100000');
same('1年: 月ごとを足すと稼いだお金', year2026.months.reduce((sum, amount) => sum + amount, 0), year2026.earned);
same('1年: 今日より先の予定（12月の賞与）', year2026.planned.count + '件 ' + year2026.planned.earned, '1件 600000');
same('1年: 「1か月の始まりの日」が25日でも、1月1日〜12月31日で数える', yearEarnings(2025, '2026-11-14').earned, 111);
same('1年: 終わった年は予定なし・全部数える', yearEarnings(2025, '2026-11-14').isCurrent + ' ' + yearEarnings(2025, '2026-11-14').planned.count, 'false 0');
same('1年: 記録のない年は0', yearEarnings(2024, '2026-11-14').earned, 0);
// 検索を、ほかの月にも（yr1〜yr10 の記録で試す。内容がないので、メモに言葉を入れた記録を足す）
placeTransaction(appState.monthly, { id: 'yr11', date: '2026-03-05', type: 'expense', amount: 800, account: 'yr-bank', category: 'food', sub: '外食', description: 'カフェ まめ', include: true });
placeTransaction(appState.monthly, { id: 'yr12', date: '2026-11-03', type: 'expense', amount: 900, account: 'yr-bank', category: 'food', sub: '外食', description: 'カフェ まめ', include: true });
placeTransaction(appState.monthly, { id: 'yr13', date: '2025-08-09', type: 'expense', amount: 700, account: 'yr-bank', category: 'hobby', sub: '', description: '', memo: 'まめのカフェ', include: true });
rebuildIndexes();
const novemberRange = { start: '2026-11-01', end: '2026-12-01' };
same('ほかの月の検索: 見ている月の外で当たった記録（新しい順・メモも探す）', searchOtherMonths({ search: 'カフェ', account: '', category: '', type: '', date: '' }, novemberRange).map((item) => item.id).join(','), 'yr11,yr13');
same('ほかの月の検索: カテゴリの絞り込みは、そのまま使う', searchOtherMonths({ search: 'カフェ', account: '', category: 'hobby', type: '', date: '' }, novemberRange).map((item) => item.id).join(','), 'yr13');
same('ほかの月の検索: 検索の言葉がなければ出さない', searchOtherMonths({ search: ' ', account: '', category: '', type: '', date: '' }, novemberRange).length, 0);
same('ほかの月の検索: 日付で絞り込み中は出さない', searchOtherMonths({ search: 'カフェ', account: '', category: '', type: '', date: '2026-11-03' }, novemberRange).length, 0);
same('1年: 先の年は「見込み」（入れてある予定を全部数える）', yearEarnings(2026, '2025-06-01').isFuture + ' ' + yearEarnings(2026, '2025-06-01').earned, 'true ' + (824000 + 600000));
same('1年: 見られるいちばん先の年は、予定の記録がある年まで', lastEarningsYear('2025-06-01') + ' ' + lastEarningsYear('2030-01-01'), '2026 2030');
appState.profile = savedForYear.profile;
appState.monthly = savedForYear.monthly;
allTransactions = [];
accountById = {};

section('見込みと実際のずれ（月末の総資産の見込みをおぼえておく）');
const projectionMemo = {};
same('見込みをおぼえる: その月のはじめての見込みは記録する', rememberMonthProjection(projectionMemo, '2026-11', { made: '2026-11-02', at: 1000, endDate: '2026-11-30', amount: 273558 }), true);
same('見込みをおぼえる: 同じ月の2回目は記録しない（月のはじめの見込みをのこす）', rememberMonthProjection(projectionMemo, '2026-11', { made: '2026-11-10', at: 2000, endDate: '2026-11-30', amount: 1 }), false);
same('見込みをおぼえる: のこっているのは最初の見込み', projectionMemo['2026-11'].amount, 273558);
same('見込みをおぼえる: 「1か月の始まりの日」を変えて月の最後の日が変わったら、おぼえ直す', rememberMonthProjection(projectionMemo, '2026-11', { made: '2026-11-12', at: 3000, endDate: '2026-11-24', amount: 250000 }), true);
same('見込みをおぼえる: おぼえ直した見込み', projectionMemo['2026-11'].endDate + ' ' + projectionMemo['2026-11'].amount, '2026-11-24 250000');
for (let count = 0; count < 30; count++) {
  rememberMonthProjection(projectionMemo, addMonths('2024-01', count), { made: addMonths('2024-01', count) + '-01', at: count, endDate: addMonths('2024-01', count) + '-28', amount: count });
}
same('見込みをおぼえる: 24か月分までのこす', Object.keys(projectionMemo).length, 24);
check('見込みをおぼえる: 古い月から捨てる（新しい月はのこる）', !projectionMemo['2024-01'] && Boolean(projectionMemo['2026-11']));

const projectionBank = { id: 'pj-bank', name: '銀行', kind: 'bank', opening: 176375, openDate: '2026-09-01' };
const projectionCard = { id: 'pj-card', name: 'カード', kind: 'card', opening: 0, openDate: '2026-09-01', card: { company: 'jcb', cycleIndex: 0 } };
const savedForProjection = { profile: appState.profile, monthly: appState.monthly, isSample: appState.isSample, locked: appState.locked };
appState.isSample = false;
appState.locked = false;
appState.profile = { settings: { startDay: 1 }, accounts: [projectionBank, projectionCard], budgets: {}, rules: [], recurring: [], chat: [] };
appState.monthly = {};
for (const record of [
  { id: 'pj1', date: '2026-11-01', type: 'expense', amount: 138000, account: 'pj-bank', category: 'housing', sub: '家賃・地代', description: '', include: true, createdAt: 500 },
  { id: 'pj2', date: '2026-11-25', type: 'income', amount: 346000, account: 'pj-bank', category: 'salary', sub: '給与', description: '給与', include: true, createdAt: 600 },
  { id: 'pj3', date: '2026-11-15', type: 'expense', amount: 110817, account: 'pj-card', category: 'other', sub: 'カード引き落とし（仮）', description: '仮', include: true, createdAt: 700 },
]) {
  placeTransaction(appState.monthly, record);
}
rebuildIndexes();
same('月末の見込み: 先の日付の記録もふくめて、月の最後の日の総資産', monthEndProjection({ year: 2026, month: 11 }).amount, 176375 - 138000 + 346000 - 110817);
same('月末の見込み: 月の最後の日', monthEndProjection({ year: 2026, month: 11 }).endDate, '2026-11-30');
same('見込みを記録する: 今の月の見込みを記録する', recordMonthProjection('2026-11-02', 1000), true);
same('見込みを記録する: おぼえた金額', appState.profile.projections['2026-11'].amount, 273558);
same('見込みを記録する: おぼえた日', appState.profile.projections['2026-11'].made, '2026-11-02');
same('見込みを記録する: おぼえた月の最後の日', appState.profile.projections['2026-11'].endDate, '2026-11-30');
same('見込みを記録する: 同じ月はもう記録しない', recordMonthProjection('2026-11-20', 2000), false);
// 見込みのあとにふえた記録（ずれの理由）
for (const record of [
  { id: 'pj4', date: '2026-11-10', type: 'expense', amount: 5000, account: 'pj-bank', category: 'food', sub: '食料品', description: 'スーパー', include: true, createdAt: 1500 },
  { id: 'pj5', date: '2026-11-20', type: 'income', amount: 2000, account: 'pj-bank', category: 'extra', sub: '臨時収入', description: '臨時', include: true, createdAt: 1600 },
  { id: 'pj6', date: '2026-11-21', type: 'transfer', amount: 9000, account: 'pj-bank', toAccount: 'pj-card', description: '振替', include: true, createdAt: 1700 },
  { id: 'pj7', date: '2026-12-01', type: 'expense', amount: 138000, account: 'pj-bank', category: 'housing', sub: '家賃・地代', description: '', include: true, createdAt: 1800 },
  { id: 'pj8', date: '2026-10-20', type: 'expense', amount: 1000, account: 'pj-bank', category: 'food', sub: '外食', description: '前の月', include: true, createdAt: 1900 },
  { id: 'pj9', date: '2026-08-15', type: 'expense', amount: 7000, account: 'pj-bank', category: 'food', sub: '外食', description: '基準日より前', include: true, createdAt: 2000 },
]) {
  placeTransaction(appState.monthly, record);
}
rebuildIndexes();
const addedAfter = recordsAddedAfter('2026-11-30', 1000);
same('見込みのあとにふえた記録: 月の最後の日までの分・前の月の分も数える・振替と基準日より前は数えない（件数）', addedAfter.count, 3);
same('見込みのあとにふえた記録: 総資産への合計', addedAfter.total, -4000);
same('ずれ = 実際 − 見込み = 見込みのあとにふえた記録の合計', monthEndProjection({ year: 2026, month: 11 }).amount - appState.profile.projections['2026-11'].amount, addedAfter.total);
same('ずれの理由: ずれがない', projectionGapReasonText(0, { count: 0, total: 0 }), '見込みどおりでした。');
same('ずれの理由: ふえた記録だけ', projectionGapReasonText(-4000, addedAfter), 'ずれは、見込みのあとにふえた記録 3件（−¥4,000）のぶんです。');
same('ずれの理由: ふえた記録と、ほかの変更', projectionGapReasonText(-6000, addedAfter), 'ずれは、見込みのあとにふえた記録 3件（−¥4,000）と、記録や口座の変更（−¥2,000）のぶんです。');
same('ずれの理由: ふえた記録がない', projectionGapReasonText(1500, { count: 0, total: 0 }), 'ずれは、見込みのあとの記録や口座の変更（直す・消すなど）のぶんです。');
same('文の中の金額をひとまとまりにする（−・+ もいっしょ。ほかの文字は escapeHtml を通す）', textWithWholeAmountsHtml('<b>3件（−¥5,000）と（+¥2,000）'),
  '&lt;b&gt;3件（<span class="no-break">−¥5,000</span>）と（<span class="no-break">+¥2,000</span>）');
appState.profile.accounts = [];
check('見込みを記録する: 口座がまだなければ記録しない', recordMonthProjection('2026-12-01', 3000) === false);
appState.profile = savedForProjection.profile;
appState.monthly = savedForProjection.monthly;
appState.isSample = savedForProjection.isSample;
appState.locked = savedForProjection.locked;
allTransactions = [];
accountById = {};

section('説明の「？」（押したときだけ説明を出す）');
const tipButtonForTest = tipButtonHtml('tip-test');
const tipTextForTest = tipTextHtml('tip-test', '<b>確定</b>＝締め日を過ぎた請求');
check('「？」ボタン: 押すと開く説明の名前（aria-controls）が、説明の id と同じ', tipButtonForTest.includes('aria-controls="tip-test"') && tipTextForTest.includes('id="tip-test"'));
check('「？」ボタン: はじめは閉じている（aria-expanded="false"）・説明は隠れている（hidden）', tipButtonForTest.includes('aria-expanded="false"') && tipTextForTest.includes(' hidden>'));
check('「？」ボタン: 読み上げ用の名前がある（ボタンの中は記号だけのため）', tipButtonForTest.includes('aria-label="説明を見る"'));
check('説明の文: 文字は escapeHtml を通す（< がタグにならない）', tipTextForTest.includes('&lt;b&gt;確定&lt;/b&gt;') && !tipTextForTest.includes('<b>'));
check('説明の名前: 名前の中の記号も escapeHtml を通す', tipButtonHtml('a"b').includes('data-tip="a&quot;b"'));
check('暗号化ロックの説明: いまの決まり（バックアップはロックがオンなら暗号化・CSVはされない・Claude に渡すもの）を書く',
  lockDetailText().includes('ロックがオンなら暗号化') && lockDetailText().includes('CSV の書き出しは暗号化されません') && lockDetailText().includes('お店ごとの合計'));
check('暗号化ロックの説明: 離れたらロックする時間は、本当の設定の数字から書く', lockDetailText().includes(AUTO_LOCK_MINUTES + '分') && lockDetailText().includes(Math.round(LOCK_AFTER_LEAVING_SECONDS / 60) + '分'));

section('PDF の明細書を読む（行の形から明細へ）');
// 見本の行（groupPdfLines と同じ形）を作る道具。cells は [x, 文字] の組（本物の明細書とは関係のない、作った値）
function pdfLineForTest(cells) {
  const lineCells = cells.map((pair) => ({ x: pair[0], text: pair[1] }));
  return { page: 1, y: 0, cells: lineCells, text: lineCells.map((cell) => cell.text).join(' ') };
}
const eposLinesForTest = [
  pdfLineForTest([[307, 'いつもエポスカードをご利用いただき、ありがとうございます。']]),
  pdfLineForTest([[89, 'ご利用代金明細書']]),
  pdfLineForTest([[323, 'お支払日'], [382, '2026年12月27日(お引落し日2026年12月28日)']]),
  pdfLineForTest([[311, 'お支払金額合計'], [506, '7,500円']]),
  pdfLineForTest([[54, '・口座へのご入金は…'], [321, 'カード種類'], [472, 'エポスゴールドカード']]),
  pdfLineForTest([[87, '＜ショッピングご利用分（１回）＞　']]),
  pdfLineForTest([[53, '26'], [65, '11'], [76, '27'], [87, 'ＡＰ／テストストア　　ニホンバシ　'], [320, '1,200'], [346, '１回'], [373, '1'], [413, '1,200']]),
  pdfLineForTest([[53, '26'], [65, '11'], [76, '03'], [87, 'テストショップ　'], [326, '800'], [346, '１回'], [373, '1'], [419, '800']]),
  pdfLineForTest([[87, '＜ショッピングご利用分（分割・ボーナス）＞　']]),
  pdfLineForTest([[53, '26'], [65, '07'], [76, '10'], [87, 'テストジム　'], [320, '3,100'], [346, '分割'], [373, '5'], [419, '500'], [434, '    600円× 1回'], [533, '▲']]),
  pdfLineForTest([[434, '（26年08月）']]),
  pdfLineForTest([[434, '    500円× 5回']]),
  pdfLineForTest([[434, '（26年09月～27年01月）']]),
  pdfLineForTest([[87, '＜キャッシングご利用分＞　']]),
  pdfLineForTest([[53, '26'], [65, '11'], [76, '15'], [87, 'キャッシング　'], [317, '5,000'], [346, '１回'], [373, '1'], [410, '5,000']]),
];
const eposForTest = parseStatementLines(eposLinesForTest);
same('PDF: エポスの明細書と見分ける', eposForTest.company, 'epos');
same('PDF: カードの種類・お支払日・合計', [eposForTest.cardName, eposForTest.payDate, eposForTest.statementTotal].join(' '), 'エポスゴールドカード 2026-12-27 7500');
same('PDF: 明細の件数（キャッシングは取り込まない）', eposForTest.rows.length + '件 / 飛ばした ' + eposForTest.skipped.length + '件', '3件 / 飛ばした 1件');
same('PDF: 1回払いの行（日付・お店・金額・支払い方法）', [eposForTest.rows[0].date, eposForTest.rows[0].description, eposForTest.rows[0].amount, eposForTest.rows[0].method].join(' '), '2026-11-27 AP/テストストア ニホンバシ 1200 once');
same('PDF: 分割の行（ご利用金額・回数・今回のお支払金額）', [eposForTest.rows[2].method, eposForTest.rows[2].amount, eposForTest.rows[2].installments, eposForTest.rows[2].thisPayment].join(' '), 'installment 3100 6 500');
same('PDF: 分割の予定（摘要）を月ごとに読む', eposForTest.rows[2].schedule.map((item) => item.month + ':' + item.amount).join(','),
  '2026-08:600,2026-09:500,2026-10:500,2026-11:500,2026-12:500,2027-01:500');
same('PDF: 明細書の合計と1円まで一致（キャッシングの分も、照合には入れる）', JSON.stringify(pdfStatementCheck(eposForTest)), JSON.stringify({ status: 'match', statementTotal: 7500, computed: 7500, difference: 0 }));
const eposMissing = parseStatementLines(eposLinesForTest.filter((line) => !/テストショップ/.test(line.text)));
same('PDF: 1行でも読みもらすと、合計が合わない（差を出す）', pdfStatementCheck(eposMissing).status + ' ' + pdfStatementCheck(eposMissing).difference, 'mismatch 800');
same('PDF: 予定を読めない形なら null', parsePdfInstallmentSchedule(['600円× 1回', '（26年08月～26年10月）']), null);
same('PDF: 予定は、回数と月の数が合わないと null（読みちがいを使わない）', parsePdfInstallmentSchedule(['500円× 2回', '（26年09月～27年01月）']), null);
const scheduleMismatchLines = eposLinesForTest.map((line) => (/^テストジム/.test(line.cells[3] ? line.cells[3].text : '') ? pdfLineForTest(line.cells.map((cell) => [cell.x, cell.text === '3,100' ? '3,200' : cell.text])) : line));
same('PDF: 予定を足してもご利用金額にならないときは、予定を使わない（アプリの計算にまかせる）', parseStatementLines(scheduleMismatchLines).rows[2].schedule, null);
same('PDF: 支払い方法のことば', ['１回', '２回', '分割', 'リボ', 'ボーナス', 'ボ一括', 'なにか'].map(pdfPayMethodOf).join(','), 'once,twice,installment,revolving,bonus,bonus,');

// PDF の文字の書き方
same('PDF の文字: \\( \\) \\\\ と8進（\\101）をもどす', unescapePdfLiteral('SHOP \\(A\\) B\\\\C \\101'), 'SHOP (A) B\\C A');
const cmapForTest = parseToUnicodeCmap('begincodespacerange <0000> <FFFF> endcodespacerange\n2 beginbfchar <0001> <30C6> <0002> <30B9> endbfchar\n1 beginbfrange <0010> <0012> <0041> endbfrange');
same('PDF の文字: ToUnicode の表（1つずつと、まとめて）', decodePdfString('\u0000\u0001\u0000\u0002\u0000\u0010\u0000\u0012', { kind: 'cmap', cmap: cmapForTest }), 'テスAC');
same('PDF の文字: UCS2 の文字の形は、2バイトずつ Unicode', decodePdfString('0Æ0¹', { kind: 'ucs2', cmap: null }), 'テス');
const itemsForTest = extractPdfTextItems('BT /F1 8 Tf 1 0 0 1 100 700 Tm <30C630B9> Tj 0 -12 Td /F2 8 Tf (abc) Tj ET q 2 0 0 2 10 10 cm BT /F2 8 Tf 1 0 0 1 5 5 Tm [(x) -120 (y)] TJ ET Q',
  new Map([['F1', { kind: 'ucs2', cmap: null }], ['F2', { kind: 'latin', cmap: null }]]));
same('PDF の命令: 文字と位置（Tm・Td・cm で動かした位置）', itemsForTest.map((item) => item.text + '@' + item.x + ',' + item.y).join(' '), 'テス@100,700 abc@100,688 xy@20,20');

// ほかのカード会社の明細書（「日付 お店 金額」の行）
const genericForTest = parseStatementLines([
  pdfLineForTest([[50, 'ご請求額'], [400, '3,234円']]),
  pdfLineForTest([[50, '2026/11/03'], [120, 'テストコンビニ'], [400, '1,234'], [450, '1回']]),
  pdfLineForTest([[50, '26/11/05'], [120, 'テスト書店'], [400, '2,000'], [450, 'リボ']]),
  pdfLineForTest([[50, '2026/11/06'], [120, '説明だけの行']]),
]);
same('PDF（ほかの会社）: 日付・お店・金額の行を読む', genericForTest.rows.map((row) => row.date + ' ' + row.description + ' ' + row.amount + ' ' + row.method).join(' / '),
  '2026-11-03 テストコンビニ 1234 once / 2026-11-05 テスト書店 2000 revolving');
same('PDF（ほかの会社）: 合計と1円まで一致', pdfStatementCheck(genericForTest).status, 'match');

// カードの明細書のカタカナの書き方でも、カテゴリを当てる
same('自動分類: 明細書の書き方（プライム会費・Apple・Amazon・Suica・au の電話料）',
  ['アマゾンプライムカイヒ', 'APPLE COM BILL', 'AMAZON.CO.JP', 'AP/モバイルスイカ(アツプルヴイ)', '10ガツブン エ-ユ-デンワリヨウリヨウ'].map((text) => { const found = findAutoCategory(text, 'expense'); return found ? found.category + '/' + found.sub : 'なし'; }).join(','),
  'hobby/サブスク,hobby/サブスク,daily/日用品,transport/電車,phone/携帯電話');

section('PDF の明細書を取り込む（分割の予定・仮との二重）');
const pdfCard = { id: 'pdf-card', name: 'テストエポス', kind: 'card', opening: 0, openDate: '2026-01-01', card: { company: 'epos', cycleIndex: 0 } };
const pdfBank = { id: 'pdf-bank', name: 'テスト銀行', kind: 'bank', opening: 100000, openDate: '2026-01-01' };
const pdfTable = pdfStatementToImportTable(eposForTest);
same('取り込みの表: 見出し＋3行（おまけの情報も同じ行の番号）', pdfTable.rows.length + ' ' + pdfTable.extras.length, '4 4');
const pdfSettings = { hasHeader: true, columns: { date: 0, description: 1, amount: 2, out: -1, in: -1, category: -1, sub: -1, memo: -1, account: -1, transfer: -1, include: -1 },
  amountMode: 'signed', invert: true, accountId: 'pdf-card', rowExtras: pdfTable.extras };
const pdfConverted = convertCsvRows(pdfTable.rows, pdfSettings, [], [pdfCard, pdfBank]);
same('取り込み: 3件とも支出', pdfConverted.ready.map((item) => item.type + ':' + item.amount).join(','), 'expense:1200,expense:800,expense:3100');
same('取り込み: 1回払いは支払い方法を付けない', pdfConverted.ready[0].payMethod, undefined);
same('取り込み: 分割は回数と予定を付ける', pdfConverted.ready[2].payMethod + ' ' + pdfConverted.ready[2].installments + '回 ' + pdfConverted.ready[2].installmentSchedule.length + 'か月', 'installment 6回 6か月');
same('取り込み: カードでない口座に入れるときは、支払い方法を付けない', convertCsvRows(pdfTable.rows, { ...pdfSettings, accountId: 'pdf-bank' }, [], [pdfCard, pdfBank]).ready[2].payMethod, undefined);
same('取り込み: 同じ明細書を2回取り込んでも、2回目は全部重複で飛ばす', convertCsvRows(pdfTable.rows, pdfSettings, pdfConverted.ready, [pdfCard, pdfBank]).duplicates, 3);

// 明細書の予定どおりの分割（手数料こみの金額を、そのまま毎月の請求に入れる）
const scheduledBuy = pdfConverted.ready[2];
const scheduledBills = buildCardBills(pdfCard, [scheduledBuy]);
same('分割の予定: 毎月の請求に、明細書の金額がそのまま入る（手数料は別に足さない）', scheduledBills.map((bill) => bill.month + ':' + bill.total + '/' + bill.fee).join(','),
  '2026-08:600/0,2026-09:500/0,2026-10:500/0,2026-11:500/0,2026-12:500/0,2027-01:500/0');
check('分割の予定: 使える形なら予定を返す', fixedInstallmentSchedule(scheduledBuy) !== null);
same('分割の予定: 金額を直して予定と合わなくなったら、ふつうの計算にもどる', fixedInstallmentSchedule({ ...scheduledBuy, amount: 3000 }), null);
same('分割の予定: 月がとんでいたら使わない', fixedInstallmentSchedule({ amount: 1000, installmentSchedule: [{ month: '2026-08', amount: 500 }, { month: '2026-10', amount: 500 }] }), null);
same('分割の予定: 整数でない金額は使わない', fixedInstallmentSchedule({ amount: 1000, installmentSchedule: [{ month: '2026-08', amount: 500.5 }, { month: '2026-09', amount: 499.5 }] }), null);
same('分割の予定: ふつうの計算にもどると、手数料をアプリで計算する', buildCardBills(pdfCard, [{ ...scheduledBuy, amount: 3000 }]).some((bill) => bill.fee > 0), true);
same('コピー: 分割の予定は引きつがない（新しい買い物の予定はちがうため）', 'installmentSchedule' in copyForNewRecord(scheduledBuy, '2026-12-10'), false);

// 基準日より前の買い物は、登録時の未払い残高に入っている（請求に入れると二重）
const openedCard = { id: 'opened-card', name: '途中から登録したカード', kind: 'card', opening: -50000, openDate: '2026-10-01', card: { company: 'epos', cycleIndex: 0 } };
const beforeOpen = { id: 'bo1', date: '2026-09-20', type: 'expense', amount: 7000, account: 'opened-card', category: 'food', sub: '外食', description: '登録の前', include: true };
const afterOpen = { id: 'ao1', date: '2026-10-05', type: 'expense', amount: 3000, account: 'opened-card', category: 'food', sub: '外食', description: '登録のあと', include: true };
const openedBills = buildCardBills(openedCard, [beforeOpen, afterOpen]);
same('基準日: 請求は、登録時の未払い残高と、基準日からの買い物だけ（基準日より前の買い物は入れない）', openedBills.map((bill) => bill.month + ':' + bill.total).join(','), '2026-10:50000,2026-11:3000');
same('基準日: 請求の元金の合計 = カードの借金（残高と同じ決まり）', openedBills.reduce((sum, bill) => sum + bill.principal, 0), 50000 + 3000);

// 「仮」と明細の二重を見つける
const savedForOverlap = { profile: appState.profile, monthly: appState.monthly };
appState.profile = { settings: { startDay: 1 }, accounts: [pdfCard, pdfBank], budgets: {}, rules: [], recurring: [], chat: [] };
appState.monthly = {};
const provisionalForTest = manualBillRecord(pdfCard, '2026-12', 40000, null);
placeTransaction(appState.monthly, provisionalForTest);
rebuildIndexes();
same('二重: 明細がまだなければ、二重ではない', overlappingManualBills().length, 0);
placeTransaction(appState.monthly, { ...pdfConverted.ready[0] }); // 11/27 の1回払い → エポス（27日締め）の12月払い
rebuildIndexes();
const overlapForTest = overlappingManualBills();
same('二重: 同じカード・同じ支払い月に明細が入ったら、二重', overlapForTest.length + ' ' + overlapForTest[0].entry.id + ' ' + overlapForTest[0].check.detailAmount, '1 ' + provisionalForTest.id + ' 1200');
check('二重: 札をつけるための id の一覧にも入る', overlappingManualBillIds().has(provisionalForTest.id));
same('二重: 調べるカードをしぼれる（ほかのカードだけなら0）', overlappingManualBills(['pdf-bank']).length, 0);
placeTransaction(appState.monthly, { ...pdfConverted.ready[1], date: '2026-12-01', id: 'next-month-buy' }); // 12/1 は1月払い
rebuildIndexes();
same('二重: ちがう支払い月の明細だけなら、ふえない', overlappingManualBills().length, 1);
appState.profile = savedForOverlap.profile;
appState.monthly = savedForOverlap.monthly;
allTransactions = [];
accountById = {};

section('Claude に見せる点検データ（名前・メモ・お店の名前を入れない）');
const savedForExport = { profile: appState.profile, monthly: appState.monthly };
const exportBank = { id: 'ex-bank', name: 'ヒミツ銀行 ないしょ支店', kind: 'bank', opening: 100000, openDate: '2026-10-01' };
const exportCard = { id: 'ex-card', name: 'わたしのエポス', kind: 'card', opening: -20000, openDate: '2026-10-01', card: { company: 'epos', cycleIndex: 0, payFrom: 'ex-bank' } };
appState.profile = { settings: { startDay: 1 }, accounts: [exportBank, exportCard], budgets: {}, rules: [], recurring: [], chat: [] };
appState.monthly = {};
for (const record of [
  { id: 'ex1', date: '2026-11-03', type: 'expense', amount: 1200, account: 'ex-card', category: 'food', sub: '外食', description: 'ひみつのカフェ', memo: 'だれにも言わないメモ', include: true },
  { id: 'ex2', date: '2026-11-04', type: 'expense', amount: 800, account: 'ex-card', category: 'food', sub: '外食', description: 'ひみつのカフェ', memo: '', include: true },
  { id: 'ex3', date: '2026-11-05', type: 'expense', amount: 30000, account: 'ex-bank', category: 'other', sub: '未分類', description: 'わたしのエポス 引き落とし', memo: '', include: true },
  { id: 'ex4', date: '2026-11-25', type: 'income', amount: 300000, account: 'ex-bank', category: 'salary', sub: '給与', description: '給与 ひみつ商事', memo: '', include: true },
]) {
  placeTransaction(appState.monthly, record);
}
placeTransaction(appState.monthly, manualBillRecord(exportCard, '2026-12', 40000, null));
rebuildIndexes();
const exportTextForTest = checkExportText('2026-12-10');
const exportForTest = JSON.parse(exportTextForTest);
check('点検データ: 口座の名前・メモ・お店の名前・会社の名前が入らない',
  !/ヒミツ銀行|ないしょ|わたしのエポス|ひみつのカフェ|だれにも言わない|ひみつ商事/.test(exportTextForTest));
same('点検データ: 口座は呼び名（カードは会社の名前つき）', exportForTest.accounts.map((account) => account.label).join(','), '銀行1,カード1（エポスカード）');
same('点検データ: カードの締め日・支払日・引き落とし口座', exportForTest.accounts[1].card.cycle + ' / ' + exportForTest.accounts[1].card.payFrom, describeCycle(cardSettings(exportCard)) + ' / 銀行1');
same('点検データ: 記録は全部（日付の順）', exportForTest.records.map((record) => record.date).join(','), '2026-11-03,2026-11-04,2026-11-05,2026-11-25,2026-11-27');
check('点検データ: 同じお店は同じ記号（ちがうお店はちがう記号）', exportForTest.records[0].store === exportForTest.records[1].store && exportForTest.records[0].store !== exportForTest.records[3].store && /^店[0-9a-z]{6}$/.test(exportForTest.records[0].store));
same('点検データ: 「仮」はアプリが作った文で書き、印をつける', exportForTest.records[4].store + ' ' + exportForTest.records[4].manual + ' ' + exportForTest.records[4].billMonth, '支払い予定（仮）2026年12月 true 2026-12');
same('点検データ: 「引き落とし」などのことばがある支出には印', exportForTest.records[2].paymentWords, true);
check('点検データ: 数字の点検の結果も入る（文の中の名前も置きかえる）', exportForTest.check.problems.length > 0 && exportForTest.check.problems.every((problem) => problem.lines.every((line) => !/わたしのエポス|ひみつ|ヒミツ/.test(line))));
check('点検データ: 「仮」と明細の二重も、点検の結果に出る', exportForTest.check.problems.some((problem) => problem.kind === 'manual-and-detail' && /カード1（エポスカード）/.test(problem.lines[0])));
appState.profile = savedForExport.profile;
appState.monthly = savedForExport.monthly;
allTransactions = [];
accountById = {};

section('Claude が整理する（「整理して」: 名前を渡さない・決まりに合う直しだけ・元に戻せる）');
const savedForOrganize = { profile: appState.profile, monthly: appState.monthly };
const organizeBank = { id: 'or-bank', name: 'ヒミツ銀行 ないしょ支店', kind: 'bank', opening: 100000, openDate: '2026-10-01' };
const organizeCard = { id: 'or-card', name: 'わたしのエポス', kind: 'card', opening: 0, openDate: '2026-10-01', card: { company: 'epos', cycleIndex: 0, payFrom: 'or-bank' } };

/** 整理のテスト用の家計簿（手入力と取り込みの二重・別の取り込みの二重・銀行の支出に入った引き落とし・マイナス・仮と明細の二重） */
function installOrganizeLedgerForTest() {
  appState.profile = { settings: { startDay: 1 }, accounts: [organizeBank, organizeCard], budgets: {}, rules: [], recurring: [], chat: [], organize: null };
  appState.monthly = {};
  const onCard = { account: 'or-card', type: 'expense', include: true, memo: '' };
  for (const record of [
    { ...onCard, id: 'o1', date: '2026-11-03', amount: 1200, category: 'food', sub: '外食', description: 'ひみつのカフェ', memo: 'だれにも言わないメモ', createdAt: 1 },
    { ...onCard, id: 'o2', date: '2026-11-03', amount: 1200, category: 'other', sub: '未分類', description: 'ﾋﾐﾂﾉｶﾌｪ ｼﾌﾞﾔ', importId: 'imp-a', createdAt: 10 },
    { ...onCard, id: 'o3', date: '2026-11-04', amount: 800, category: 'other', sub: '未分類', description: 'ひみつのカフェ', importId: 'imp-a', createdAt: 11 },
    { ...onCard, id: 'o4', date: '2026-11-04', amount: 800, category: 'other', sub: '未分類', description: 'ひみつのカフェ', importId: 'imp-a', createdAt: 12 },
    { ...onCard, id: 'o5', date: '2026-11-04', amount: 800, category: 'other', sub: '未分類', description: 'ひみつのカフェ', importId: 'imp-b', createdAt: 20 },
    { id: 'o6', date: '2026-12-28', type: 'expense', amount: 43000, account: 'or-bank', category: 'other', sub: '未分類', description: 'わたしのエポス 引き落とし', memo: '', include: true, createdAt: 30 },
    { id: 'o7', date: '2026-11-25', type: 'income', amount: 300000, account: 'or-bank', category: 'salary', sub: '給与', description: '給与 ひみつ商事', memo: '', include: true, createdAt: 31 },
    { ...onCard, id: 'o8', date: '2026-11-10', amount: -500, category: 'food', sub: '外食', description: 'ひみつのカフェ 返品', createdAt: 32 },
    { id: 'o9', date: '2026-11-01', type: 'adjust', amount: 100, account: 'or-bank', description: '残高修正', memo: '', include: true, createdAt: 33 },
    { ...manualBillRecord(organizeCard, '2026-12', 40000, null), id: 'o10', createdAt: 34 },
  ]) {
    placeTransaction(appState.monthly, record);
  }
  rebuildIndexes();
}

/** 家計簿の全部の記録を、並び順によらない1つの文にする（元に戻ったかを比べる） */
function organizeLedgerTextForTest() {
  const lines = [];
  for (const month of Object.keys(appState.monthly)) {
    for (const record of appState.monthly[month]) {
      lines.push(month + ' ' + JSON.stringify(record));
    }
  }
  return lines.sort().join('\n');
}

/** 記録の id から、Claude に送った番号（r1 など） */
function organizeRefForTest(request, id) {
  for (const [ref, recordId] of request.refs) {
    if (recordId === id) {
      return ref;
    }
  }
  return '';
}

installOrganizeLedgerForTest();
const organizeOriginalForTest = organizeLedgerTextForTest();
const plainRequestForTest = buildOrganizeRequest('2026-12-30', '家計簿を整理して');
const plainPromptForTest = plainRequestForTest.prompt;
const R = (id) => organizeRefForTest(plainRequestForTest, id);
const lineOfForTest = (id) => plainPromptForTest.split('\n').find((line) => line.startsWith(R(id) + '|')) || '';
check('整理: Claude に送る文に、口座の名前・お店の名前・メモが入らない',
  !/ヒミツ銀行|ないしょ|わたしのエポス|ひみつのカフェ|ヒミツノカフェ|ﾋﾐﾂ|だれにも言わない|ひみつ商事/.test(plainPromptForTest));
same('整理: 記録は全部、1行に1件（番号つき）', (plainPromptForTest.match(/^r\d+\|/gm) || []).length, 10);
same('整理: 番号から記録の id がわかる', plainRequestForTest.refs.size + ' ' + plainRequestForTest.codes.get('A2'), '10 or-card');
check('整理: 同じお店は同じ記号', lineOfForTest('o1').split('|')[6] === lineOfForTest('o3').split('|')[6] && /^店[0-9a-z]{6}$/.test(lineOfForTest('o1').split('|')[6]) &&
  lineOfForTest('o1').split('|')[6] !== lineOfForTest('o2').split('|')[6]);
check('整理: 取り込みの番号（なしは手入力）', lineOfForTest('o2').split('|')[7].startsWith('取込1') && lineOfForTest('o5').split('|')[7].startsWith('取込2') && lineOfForTest('o1').split('|')[7] === '');
same('整理: 未分類の記録には、アプリの自動分類をそえる', lineOfForTest('o2').split('|')[7], '取込1,自動:food/カフェ');
check('整理: カードは会社の名前・締め日・引き落とし口座を渡す', /A2 .*（エポスカード） 27日締め・翌月27日払い 引き落とし口座A1/.test(plainPromptForTest));
check('整理: 候補「仮と明細が両方」', plainPromptForTest.includes('・仮と明細が両方: ' + R('o10') + '（A2 2026-12払いの仮 40000円）'));
check('整理: 候補「銀行の支出に入ったカードの引き落とし」', plainPromptForTest.includes('カードの引き落としが「支出」で入っていませんか: ' + R('o6')));
check('整理: 候補「まったく同じ記録」（別の取り込みがまざるとき）', plainPromptForTest.includes('・まったく同じ記録: ' + [R('o3'), R('o4'), R('o5')].join(' = ')));
check('整理: 候補「手入力と取り込みが同じかも」', plainPromptForTest.includes('・手入力と取り込みが同じかも: ' + R('o1') + '（手入力）と ' + R('o2') + '（取り込み）（同じ日）'));
check('整理: 候補「マイナスの金額」', plainPromptForTest.includes('金額がマイナスの記録があります: ' + R('o8')));
check('整理: カードの請求（支払日・合計・記録したか）', plainPromptForTest.includes('A2 2026-12-27払い（2026-12請求） '));
check('整理: 「整理して」だけなら、利用者のことばの欄は出さない', !plainPromptForTest.includes('■ 利用者のことば'));
const mentionRequestForTest = buildOrganizeRequest('2026-12-30', 'ひみつのカフェは食費にして');
check('整理: 利用者のことばに出てくるお店は、記号で教える', mentionRequestForTest.prompt.includes('■ 利用者のことば: 「ひみつのカフェは食費にして」') &&
  mentionRequestForTest.prompt.includes('「ひみつのカフェ」をふくむお店: 店' + shortFingerprint(normalizeText('ひみつのカフェ'))));
check('整理: ことばに出てこない名前は、ことばを足しても入らない', !/ヒミツ銀行|わたしのエポス|ひみつ商事|ﾋﾐﾂ|だれにも言わない/.test(mentionRequestForTest.prompt));
same('整理のお願いか: 「整理して」「二重を消して」は整理、質問やまとめは会話',
  ['整理して', '家計簿を整理して', '二重になってるのを消して', '整理ってどうやるの？', '12月の収支をまとめて。良かった点・気になる点・来月できることを教えて。', 'むりなく節約するなら、どこから手をつけるといい？'].map(isOrganizeRequest).join(','),
  'true,true,true,false,false,false');
same('整理のお願いか: 会話・予算・目標・設定・口座のことは整理にしない（記録を勝手に直さない）',
  ['会話を消して', '予算を直して', '貯金の目標を削除', '設定を直して', '口座を消して', 'セブンは食費に直して'].map(isOrganizeRequest).join(','),
  'false,false,false,false,false,true');

// Claude の答え（決まりに合うものと、合わないもの）
const organizeAnswerForTest = {
  message: '・A2 の店abcdef（r3）を直しました',
  actions: [
    { do: 'merge', ref: R('o1'), into: R('o2'), why: '取り込みと二重' },
    { do: 'delete', ref: R('o5'), why: '<b>別の取り込み</b>' },
    { do: 'edit', ref: R('o6'), type: 'transfer', to: 'A2', why: 'カードの引き落とし' },
    { do: 'edit', ref: R('o8'), type: 'income', amount: 500, category: 'otherIn', sub: 'その他入金', why: '返品' },
    { do: 'delete', ref: R('o10'), why: '明細が届いた' },
    { do: 'edit', ref: R('o3'), category: 'food', sub: 'カフェ', why: '同じお店' },
    // ここから下は、決まりに合わないので直さない
    { do: 'delete', ref: 'r999' },
    { do: 'delete', ref: R('o1') },
    { do: 'delete', ref: R('o9') },
    { do: 'edit', ref: R('o7'), amount: 999999 },
    { do: 'edit', ref: R('o7'), category: 'food' },
    { do: 'edit', ref: R('o4'), type: 'transfer', to: 'A9' },
    { do: 'edit', ref: R('o4'), type: 'transfer', to: 'A2' },
    { do: 'edit', ref: R('o4'), category: 'other', sub: 'カード引き落とし（仮）' },
    { do: 'merge', ref: R('o4'), into: R('o7') },
    { do: 'explode', ref: R('o4') },
    'こわれた答え',
  ],
};
const organizePlanForTest = planOrganizeActions(organizeAnswerForTest, plainRequestForTest, appState.monthly);
same('整理: 決まりに合う直しだけ行う（まとめる・消す・振替・返金・カテゴリ）', organizePlanForTest.plans.map((plan) => plan.kind + ':' + plan.id).join(','),
  'delete:o1,edit:o2,delete:o5,edit:o6,edit:o8,delete:o10,edit:o3');
same('整理: 決まりに合わない直しは、理由をつけてはじく', organizePlanForTest.rejected.map((item) => item.reason).join(' / '),
  'ない番号 / 同じ記録を2回直そうとした / 残高修正にはさわらない / 金額は変えられない / カテゴリが種類と合わない / 振替先の口座がない / 振替先が同じ口座 / 「仮」の中項目は使えない / 口座・種類・金額がちがう / 知らない直し方 / 形がちがう');
check('整理: アプリが作った記録（仮）は書きかえない', planOrganizeActions({ actions: [{ do: 'edit', ref: R('o10'), category: 'food' }] }, plainRequestForTest, appState.monthly).rejected[0].reason === 'アプリが作った記録は消すだけ');
check('整理: 1回で直す数には上限がある', planOrganizeActions({ actions: Array.from({ length: ORGANIZE_MAX_ACTIONS + 5 }, () => ({ do: 'delete', ref: R('o4') })) }, plainRequestForTest, appState.monthly).plans.length === 1);

const organizeResultForTest = runOrganizeAnswer(organizeAnswerForTest, plainRequestForTest, '家計簿を整理して', '2026-12-30');
const o2AfterForTest = findRecordIn(appState.monthly, 'o2');
const o6AfterForTest = findRecordIn(appState.monthly, 'o6');
check('整理: 手入力を消して、カテゴリとメモを取り込み側に移す', !findRecordIn(appState.monthly, 'o1') && o2AfterForTest.category === 'food' && o2AfterForTest.sub === '外食' && o2AfterForTest.memo === 'だれにも言わないメモ');
check('整理: 二重と仮を消す', !findRecordIn(appState.monthly, 'o5') && !findRecordIn(appState.monthly, 'o10') && findRecordIn(appState.monthly, 'o4'));
check('整理: 銀行の支出を、カードへの振替にする（カテゴリはなくなる）', o6AfterForTest.type === 'transfer' && o6AfterForTest.toAccount === 'or-card' && o6AfterForTest.category === undefined);
same('整理: 振替にした引き落としは、近い支払日の請求の分になる（カード画面で記録済み）', o6AfterForTest.billMonth + ' ' + buildCardBills(organizeCard).find((bill) => bill.month === '2026-12').paid, '2026-12 true');
check('整理: マイナスの支出は、プラスの収入（返金）にする', findRecordIn(appState.monthly, 'o8').type === 'income' && findRecordIn(appState.monthly, 'o8').amount === 500);
same('整理: 元に戻すための記録を残す', appState.profile.organize.changes.length + ' ' + appState.profile.organize.undone + ' ' + appState.profile.organize.codes.A1, '7 false or-bank');
same('整理: 会話に出す文（記号と名前を入れない）', organizeResultForTest.reply,
  '・カード1（エポスカード） のお店（記録）を直しました\n→ 消した 3件・直した 4件（下の「整理の結果」で見られます。「元に戻す」で戻せます）\n（11件は、アプリの決まりに合わないので直しませんでした）');
check('整理: 直したあとは、数字の点検の「仮と明細」「銀行の引き落とし」「マイナス」が消える',
  !findNumberProblems('2026-12-30').problems.some((problem) => ['manual-and-detail', 'payment-as-bank-expense', 'minus-amount'].includes(problem.kind)));
const o6ChangeForTest = appState.profile.organize.changes.find((change) => change.id === 'o6');
same('整理の結果: この端末の画面には、名前で何を直したかを出す', organizeChangeText(o6ChangeForTest, appState.profile.organize.codes),
  '直した: 12/28 わたしのエポス 引き落とし ¥43,000（支出 → 振替（ヒミツ銀行 ないしょ支店 → わたしのエポス）） ― カードの引き落とし');
same('整理の結果: まとめた記録は、カテゴリとメモの変化', organizeChangeText(appState.profile.organize.changes.find((change) => change.id === 'o2'), {}),
  '直した: 11/3 ﾋﾐﾂﾉｶﾌｪ ｼﾌﾞﾔ ¥1,200（その他・未分類 → 食費・外食・メモを移した） ― 取り込みと二重');
const organizeHtmlForTest = organizeResultHtml();
check('整理の結果: 「元に戻す」と「閉じる」があり、Claude の文は文字として出す', organizeHtmlForTest.includes('data-action="organize-undo"') && organizeHtmlForTest.includes('data-action="organize-close"') &&
  organizeHtmlForTest.includes('消した 3件・直した 4件') && !organizeHtmlForTest.includes('<b>') && organizeHtmlForTest.includes('&lt;b&gt;'));

// 整理のあとで、利用者が o3 を自分で直した → 元に戻すとき、o3 はそのままにする
placeTransaction(appState.monthly, { ...findRecordIn(appState.monthly, 'o3'), memo: 'あとで書いたメモ' });
const organizeUndoForTest = undoOrganizeChanges(appState.monthly, appState.profile.organize.changes);
same('元に戻す: 戻した数と、そのあと変えたので戻さなかった数', organizeUndoForTest.restored + '/' + organizeUndoForTest.skipped, '6/1');
check('元に戻す: 消した記録が戻る（まとめた手入力・二重・仮）', ['o1', 'o5', 'o10'].every((id) => findRecordIn(appState.monthly, id)));
check('元に戻す: 書きかえた記録は前の形（振替 → 支出、カテゴリも）', findRecordIn(appState.monthly, 'o6').type === 'expense' && findRecordIn(appState.monthly, 'o6').category === 'other' &&
  findRecordIn(appState.monthly, 'o2').memo === '');
same('元に戻す: そのあと自分で直した記録は、そのまま', findRecordIn(appState.monthly, 'o3').memo, 'あとで書いたメモ');

// 整理のあと何も変えていなければ、まったく同じに戻る
installOrganizeLedgerForTest();
runOrganizeAnswer(organizeAnswerForTest, buildOrganizeRequest('2026-12-30', '整理して'), '整理して', '2026-12-30');
check('元に戻す: 整理したあと何も変えていなければ、まったく同じに戻る', organizeLedgerTextForTest() !== organizeOriginalForTest &&
  undoOrganizeChanges(appState.monthly, appState.profile.organize.changes).skipped === 0 && organizeLedgerTextForTest() === organizeOriginalForTest);

// Claude に送ったあとで変わった記録は直さない
installOrganizeLedgerForTest();
const staleRequestForTest = buildOrganizeRequest('2026-12-30', '整理して');
placeTransaction(appState.monthly, { ...findRecordIn(appState.monthly, 'o5'), memo: '送ったあとに書いたメモ' });
rebuildIndexes();
same('整理: Claude に送ったあとに変わった記録は、直さない',
  planOrganizeActions({ actions: [{ do: 'delete', ref: organizeRefForTest(staleRequestForTest, 'o5') }] }, staleRequestForTest, appState.monthly).rejected.map((item) => item.reason).join(),
  'Claude に送ったあとに変わった記録');

// 直すものがないとき: 前の「元に戻す」は残す
installOrganizeLedgerForTest();
appState.profile.organize = { at: '2026-12-01', request: '整理して', changes: [{ kind: 'delete', id: 'x', before: {}, after: null, why: '' }], rejected: 0, codes: {}, undone: false };
const nothingResultForTest = runOrganizeAnswer({ message: '・問題は見つかりませんでした', actions: [] }, buildOrganizeRequest('2026-12-30', '整理して'), '整理して', '2026-12-30');
check('整理: 直すものがなければ「直したものはありません」。前の整理の「元に戻す」は残す', nothingResultForTest.reply === '・問題は見つかりませんでした\n→ 直したものはありません' && appState.profile.organize.at === '2026-12-01');

// 前の版の不具合で入った「同じ id の写し」: Claude には1つだけ渡し、整理のときに1つにする（元に戻せる）
installOrganizeLedgerForTest();
appState.monthly['2026-10'] = [{ ...findRecordIn(appState.monthly, 'o3') }];
rebuildIndexes();
const copyRequestForTest = buildOrganizeRequest('2026-12-30', '整理して');
same('整理: 同じ id の写しは、1つだけ渡す', copyRequestForTest.refs.size, 10);
const copyResultForTest = runOrganizeAnswer({ message: '', actions: [] }, copyRequestForTest, '整理して', '2026-12-30');
same('整理: 同じ id の写しは、Claude の答えがなくても1つにする', duplicateRecordGroups(appState.monthly).length + ' ' + copyResultForTest.changes.map((change) => change.kind).join(), '0 copy');
undoOrganizeChanges(appState.monthly, appState.profile.organize.changes);
same('元に戻す: 写しも戻る', duplicateRecordGroups(appState.monthly).length, 1);

// ホーム画面のアプリ: 整理用の文をコピーして Claude のアプリに貼り、Claude の答えを貼り戻して直す
installOrganizeLedgerForTest();
const copyTextForTest = organizeCopyText('2026-12-30');
const copyCodeForTest = (copyTextForTest.match(/確認の番号: (\S+)/) || [])[1] || '';
check('コピーで整理: 文に口座の名前・お店の名前・メモが入らない',
  !/ヒミツ銀行|ないしょ|わたしのエポス|ひみつのカフェ|ﾋﾐﾂ|だれにも言わない|ひみつ商事/.test(copyTextForTest) && /^2026-12-30-[0-9a-z]{6}$/.test(copyCodeForTest));
const copyRequestRefsForTest = buildOrganizeRequest('2026-12-30', '家計簿を整理して');
const pastedAnswerForTest = 'はい、整理しました。\n```json\n' + JSON.stringify({ check: copyCodeForTest, message: '・二重を消しました', actions: [
  { do: 'delete', ref: organizeRefForTest(copyRequestRefsForTest, 'o5'), why: '同じ記録' },
] }) + '\n```\nほかに気になる点はありません。';
check('コピーで整理: 答えの前後に文があっても読める', readPastedOrganizeAnswer(pastedAnswerForTest) !== null && readPastedOrganizeAnswer('ただの文') === null);
const beforePasteForTest = organizeLedgerTextForTest();
const wrongCodeResultForTest = applyPastedOrganizeAnswer(pastedAnswerForTest.replace(copyCodeForTest, '2026-12-30-zzzzzz'));
check('コピーで整理: 確認の番号がちがえば直さない', !wrongCodeResultForTest.ok && organizeLedgerTextForTest() === beforePasteForTest);
check('コピーで整理: 読めない答えは直さない', !applyPastedOrganizeAnswer('{こわれた').ok && !applyPastedOrganizeAnswer('{"message":"x","actions":[]}').ok);
findRecordIn(appState.monthly, 'o7').amount = 300001;
rebuildIndexes();
check('コピーで整理: コピーしたあとに家計簿が変わったら直さない', !applyPastedOrganizeAnswer(pastedAnswerForTest).ok);
installOrganizeLedgerForTest();
const pasteResultForTest = applyPastedOrganizeAnswer(pastedAnswerForTest);
check('コピーで整理: 番号が合えば、次の日に貼っても直す（元に戻せる）', pasteResultForTest.ok && findRecordIn(appState.monthly, 'o5') === null &&
  appState.profile.organize.changes.length === 1 && pasteResultForTest.reply.startsWith('・二重を消しました\n→ 消した 1件'));
undoOrganizeChanges(appState.monthly, appState.profile.organize.changes);
check('コピーで整理: 元に戻すと同じ', organizeLedgerTextForTest() === beforePasteForTest);

// メモがとても長い記録: 元に戻すために覚える形が大きくなりすぎる直しはしない（設定と一緒に保存できる大きさにする）
installOrganizeLedgerForTest();
findRecordIn(appState.monthly, 'o3').memo = 'ながいメモ'.repeat(5000);
rebuildIndexes();
const longMemoRequestForTest = buildOrganizeRequest('2026-12-30', '整理して');
const longMemoPlanForTest = planOrganizeActions({ actions: [
  { do: 'edit', ref: organizeRefForTest(longMemoRequestForTest, 'o3'), category: 'food', sub: 'カフェ' },
  { do: 'delete', ref: organizeRefForTest(longMemoRequestForTest, 'o5') },
] }, longMemoRequestForTest, appState.monthly);
same('整理: 元に戻すための形が大きすぎる直しはしない（ほかは直す）',
  longMemoPlanForTest.plans.map((plan) => plan.kind + ':' + plan.id).join(',') + ' / ' + longMemoPlanForTest.rejected.map((item) => item.reason).join(','),
  'delete:o5 / 1回で直せる数をこえた');

// 記録がとても多いとき: 新しい月から、Claude に送れる大きさまで（月の途中では切らない）
appState.monthly = {};
for (let number = 0; number < 6000; number++) {
  const record = { id: 'big' + number, date: addDays('2025-01-01', number % 700), type: 'expense', amount: 1000 + number, account: 'or-card', category: 'food', sub: '外食',
    description: 'おみせ' + (number % 300), memo: '', include: true, createdAt: number };
  const month = monthOfDate(record.date);
  appState.monthly[month] = appState.monthly[month] || [];
  appState.monthly[month].push(record);
}
rebuildIndexes();
const bigRequestForTest = buildOrganizeRequest('2026-12-30', '整理して');
check('整理: 記録が多いときは、新しい月から送れる大きさまで', bigRequestForTest.count > 1000 && bigRequestForTest.count < 6000 && utf8Size(bigRequestForTest.prompt) < 240000 &&
  allTransactions.filter((record) => record.date >= bigRequestForTest.from).length === bigRequestForTest.count);
check('整理: 月の途中では切らない', allTransactions.filter((record) => monthOfDate(record.date) === monthOfDate(bigRequestForTest.from) && record.date < bigRequestForTest.from).length === 0 &&
  bigRequestForTest.prompt.includes('（これより前の ' + (6000 - bigRequestForTest.count) + '件は入っていない）'));

appState.profile = savedForOrganize.profile;
appState.monthly = savedForOrganize.monthly;
allTransactions = [];
accountById = {};

section('Claude と話す: Claude に渡すデータ');
const aiCard = { id: 'card1', name: 'ヒミツのカード', kind: 'card', opening: 0, openDate: '2026-01-01', card: { company: 'jcb', cycleIndex: 0 } };
const aiBank = { id: 'bank1', name: 'ヒミツ銀行', kind: 'bank', opening: 0, openDate: '2026-01-01' };
appState.profile = { settings: { startDay: 1, savingsGoal: 30000 }, accounts: [aiBank, aiCard], budgets: { food: 40000 }, rules: [], recurring: [], chat: [] };
accountById = { bank1: aiBank, card1: aiCard };
allTransactions = [
  { id: 'ai1', date: '2026-10-03', type: 'expense', amount: 1200, account: 'card1', category: 'food', sub: '外食', description: 'テストショウテンA', memo: 'ないしょのメモ', include: true },
  { id: 'ai2', date: '2026-10-05', type: 'expense', amount: 800, account: 'card1', category: 'food', sub: '外食', description: 'テストショウテンA', memo: '', include: true },
  { id: 'ai3', date: '2026-10-06', type: 'expense', amount: 3000, account: 'bank1', category: 'daily', sub: '日用品', description: 'テストショウテンB', memo: '', include: true },
  { id: 'ai4', date: '2026-10-25', type: 'income', amount: 250000, account: 'bank1', category: 'salary', sub: '給与', description: 'テスト給与', memo: '', include: true },
  { id: 'ai5', date: '2026-09-10', type: 'expense', amount: 5000, account: 'bank1', category: 'food', sub: '食料品', description: 'テストショウテンC', memo: '', include: true },
  { id: 'ai6', date: '2026-10-15', type: 'expense', amount: 90000, account: 'card1', category: 'other', sub: 'カード引き落とし（仮）', description: '支払い予定（仮）2026年11月', memo: '', include: true, manualBill: true, billMonth: '2026-11' },
];
allTransactions.push({ id: 'ai7', date: '2026-10-10', type: 'expense', amount: 300, account: 'bank1', category: 'other', sub: 'カード手数料', description: 'ヒミツのカード 手数料（2026年10月請求分）', memo: '', include: true });
allTransactions.push({ id: 'ai8', date: '2026-10-11', type: 'expense', amount: 100, account: 'bank1', category: 'other', sub: '雑費', description: 'ヒミツ銀行 ATM手数料', memo: '', include: true });
const aiFacts = monthFactsForAi({ year: 2026, month: 10 });
same('渡すデータ: 収入', aiFacts.income, 250000);
same('渡すデータ: 支出（仮の支出もふくむ）', aiFacts.spending, 95400);
same('渡すデータ: 収支', aiFacts.balance, 154600);
const aiFood = aiFacts.expenseByCategory.find((item) => item.category === '食費');
same('渡すデータ: カテゴリの合計', aiFood && aiFood.total, 2000);
same('渡すデータ: 中項目の合計', aiFood && aiFood.subs['外食'], 2000);
const aiFoodBudget = aiFacts.budgets.find((item) => item.category === '食費');
check('渡すデータ: 予算と使った額', aiFoodBudget && aiFoodBudget.budget === 40000 && aiFoodBudget.used === 2000);
const aiOverview = monthsOverviewForAi({ year: 2026, month: 10 }, 3);
same('12か月の流れ: 古い順に3か月', aiOverview.map((item) => item.month).join(','), '2026-08,2026-09,2026-10');
same('12か月の流れ: 9月の支出', aiOverview[1].spending, 5000);
same('12か月の流れ: 記録がある月か（8月はない・9月はある）', aiOverview.map((item) => item.hasRecords).join(','), 'false,true,true');
same('先月に記録があるか', aiFacts.lastMonth.hasRecords, true);
const aiBills = cardBillsForAi('2026-10-20');
same('カード: 名前は会社名だけ（口座の名前は出さない）', aiBills[0].card, 'カード1（JCB）');
check('カード: 引き落とし予定がある', aiBills[0].upcomingBills.length > 0);
same('カード: 予定を足すと「これから払う合計」になる', aiBills[0].upcomingBills.reduce((total, bill) => total + bill.total, 0) + (aiBills[0].moreBills ? aiBills[0].moreBills.total : 0), aiBills[0].upcomingTotal);
const aiAllText = JSON.stringify(aiFacts) + JSON.stringify(aiOverview) + JSON.stringify(aiBills);
check('渡すデータ: メモは入らない', !aiAllText.includes('ないしょのメモ'));
check('渡すデータ: 口座の名前は入らない', !aiAllText.includes('ヒミツ'));
check('渡すデータ: お店の名前は、ふだんは入らない', !aiAllText.includes('テストショウテン'));

// ホーム画面のアプリ用: Claude のアプリに貼るための「まとめの文」
const summaryText = claudeSummaryText({ year: 2026, month: 10 }, '2026-10-20');
check('まとめの文: はじめに、Claude へのお願いがある', summaryText.startsWith('【まめ帳の家計のまとめ】'));
check('まとめの文: 収入・支出・収支', summaryText.includes('収入 250,000円') && summaryText.includes('支出 95,400円') && summaryText.includes('収支 +154,600円'));
check('まとめの文: カテゴリと中項目', summaryText.includes('食費 2,000円') && summaryText.includes('外食 2,000円'));
check('まとめの文: 予算', summaryText.includes('食費: 予算 40,000円 / 使った額 2,000円'));
check('まとめの文: 直近12か月（記録がある月から）', summaryText.includes('2026-09: ') && summaryText.includes('2026-10: '));
check('まとめの文: 記録をつける前の月は「0円」と書かない', summaryText.includes('2026-09 より前は記録なし') && !summaryText.includes('2025-11: '));
check('まとめの文: カードは「これから払う合計」（足し算が合う形）', summaryText.includes('これから払う合計') && !summaryText.includes('元金の合計'));
check('まとめの文: 点検で見つかったことを知らせる（名前や金額は入れない）', summaryText.includes('「仮」と取り込んだ明細が、両方入っています'));
check('まとめの文: カードは会社名だけ', summaryText.includes('カード1（JCB）') && !summaryText.includes('ヒミツ'));
check('まとめの文: お店ごとの合計が入る（利用者の許可ずみ）', summaryText.includes('テストショウテンB 3,000円（1回）'));
check('まとめの文: メモは入らない', !summaryText.includes('ないしょ'));
check('まとめの文: 仮の支出はお店に入れない', !summaryText.includes('支払い予定（仮）'));

// カードの予定が多いとき（スキップ払いを毎月入れたなど）も、全部出す
const manyBills = [];
for (let count = 0; count < 8; count++) {
  manyBills.push({ ...manualBillRecord(aiCard, addMonths('2026-11', count), 10000 + count, null), id: 'many' + count });
}
const allTransactionsBeforeMany = allTransactions;
allTransactions = allTransactionsBeforeMany.filter((item) => item.id !== 'ai6').concat(manyBills);
const manyAiBills = cardBillsForAi('2026-10-20');
same('カード: 6回より多い予定も全部出す', manyAiBills[0].upcomingBills.length, 8);
same('カード: 全部足すと合計になる', manyAiBills[0].upcomingBills.reduce((total, bill) => total + bill.total, 0), manyAiBills[0].upcomingTotal);
check('まとめの文: 回数が分かる', claudeSummaryText({ year: 2026, month: 10 }, '2026-10-20').includes('（全8回）'));
allTransactions = allTransactionsBeforeMany;
const firstMonthText = claudeSummaryText({ year: 2026, month: 9 }, '2026-10-20');
check('まとめの文: 先月に記録がなければ「先月は記録なし」', firstMonthText.includes('（先月は記録なし）') && !firstMonthText.includes('（先月 0円）'));

const aiStores = storeTotalsForAi({ year: 2026, month: 10 }, '');
same('お店ごと: 多い順', aiStores.slice(0, 2).map((item) => item.store + ':' + item.total).join(','), 'テストショウテンB:3000,テストショウテンA:2000');
same('お店ごと: 回数', aiStores[1].count, 2);
same('お店ごと: カテゴリでしぼれる', storeTotalsForAi({ year: 2026, month: 10 }, '食費').map((item) => item.store).join(','), 'テストショウテンA');
check('お店ごと: 仮の支出（手入力の支払い予定）は入れない', !JSON.stringify(aiStores).includes('支払い予定'));
check('お店ごと: 内容に入っている口座の名前は隠す', !JSON.stringify(aiStores).includes('ヒミツ'));
check('お店ごと: カードの名前は「カード1（JCB）」に置きかえる', JSON.stringify(aiStores).includes('カード1（JCB） 手数料'));
check('お店ごと: 銀行などの名前は「（口座）」に置きかえる', JSON.stringify(aiStores).includes('（口座） ATM手数料'));
check('お店ごと: メモは入らない', !JSON.stringify(aiStores).includes('ないしょ'));
allTransactions = [];
accountById = {};
appState.profile = null;

section('Claude と話す: 会話の形');
const chatHistory = [];
for (let index = 0; index < 25; index++) {
  chatHistory.push({ role: index % 2 === 0 ? 'user' : 'assistant', text: 'メッセージ' + index });
}
const chatTurns = chatTurnsForClaude('説明の文', chatHistory);
same('会話: 最初は説明（user）', chatTurns[0].role + ':' + chatTurns[0].content, 'user:説明の文');
same('会話: 最後は利用者の言葉（user）', chatTurns[chatTurns.length - 1].role + ':' + chatTurns[chatTurns.length - 1].content, 'user:メッセージ24');
same('会話: 古いやりとりは送らない（説明＋直近20件）', chatTurns.length, 21);
const savedChat = trimSavedChat([...chatHistory, ...chatHistory, { role: 'assistant', text: 'あ'.repeat(5000) }]);
same('会話の保存: 30件まで', savedChat.length, 30);
same('会話の保存: 長すぎる答えは切る', savedChat[29].text.length, 2500);

section('削除の確認の箱（confirmBoxHtml）');
const sampleConfirm = confirmBoxHtml('「家賃」を削除します。', '削除する', 'delete-x-yes', 'delete-x-no', { tag: 'li', small: true, data: 'data-index="2"' });
check('確認の箱: 説明の文が入る', sampleConfirm.includes('<p>「家賃」を削除します。</p>'));
check('確認の箱: 消すボタンに印が付く', sampleConfirm.includes('data-action="delete-x-yes" data-index="2">削除する</button>'));
check('確認の箱: 「やめる」ボタンがある', sampleConfirm.includes('data-action="delete-x-no">やめる</button>'));
check('確認の箱: 一覧の中なら li で囲む', sampleConfirm.startsWith('<li class="confirm-box">') && sampleConfirm.endsWith('</li>'));
check('確認の箱: 小さいボタン', sampleConfirm.includes('class="btn danger small"'));
check('確認の箱: ふつうは div で囲む', confirmBoxHtml('x', 'y', 'a', 'b').startsWith('<div class="confirm-box">'));

section('カテゴリのマークの色');
same('食費は「食べる・暮らす」の色', categoryToneClass(CATEGORY_BY_ID.food), ' tone-meal');
same('家賃は「固定費」の色', categoryToneClass(CATEGORY_BY_ID.housing), ' tone-fixed');
same('その他は色なし（灰色）', categoryToneClass(CATEGORY_BY_ID.other), '');
same('カテゴリが無くても止まらない', categoryToneClass(undefined), '');
check('固定費のカテゴリはすべて「固定費」の色', EXPENSE_CATEGORIES.filter((category) => category.fixed).every((category) => category.tone === 'fixed'));
check('使っている色の系統は、すべて説明がある', EXPENSE_CATEGORIES.every((category) => !category.tone || Boolean(CATEGORY_TONES[category.tone])));

/* ===========================================================
   暗号のテスト（node で動かすときだけ。Mac の jsc には暗号の道具がないので飛ばす）
   暗号の計算は「あとで終わる」（async）ので、ほかのテストのあとにまとめて動かす。
   =========================================================== */
/* ===========================================================
   PDF のファイルを読むテスト（見本の PDF をその場で作って、本当に読む）
   読むのは「あとで終わる」（async）ので、暗号のテストと同じように、最後にまとめて動かす。
   =========================================================== */

/** 文字を UTF-16（2バイトずつ）の16進にする（日本語の文字の形 UniJIS-UCS2 で書くため） */
function utf16HexForTest(text) {
  let hex = '';
  for (let index = 0; index < text.length; index++) {
    hex += text.charCodeAt(index).toString(16).padStart(4, '0');
  }
  return hex;
}

/**
 * テスト用の PDF を作る（本物の明細書とは関係のない、作った中身）。
 *   pages … ページごとの文字 [[x, y, 文字], …]。日本語は F1（UniJIS-UCS2）、英数字だけなら F2（Helvetica）で書く
 *   compress … true ならコンテンツを縮める（FlateDecode。縮める関数 deflate を渡す）
 * 返すもの: Uint8Array（PDF のファイルの中身）
 */
async function makePdfForTest(pages, deflate) {
  const objects = [];
  const pageNumbers = pages.map((page, index) => 3 + index * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = '<< /Type /Pages /Kids [' + pageNumbers.map((number) => number + ' 0 R').join(' ') + '] /Count ' + pages.length + ' >>';
  const streams = {};
  for (let index = 0; index < pages.length; index++) {
    let content = 'q\n1 0 0 1 0 0 cm\n';
    for (const [x, y, text] of pages[index]) {
      const isAscii = /^[\x20-\x7e]*$/.test(text);
      const shown = isAscii ? '(' + text.replace(/[()\\]/g, (char) => '\\' + char) + ')' : '<' + utf16HexForTest(text) + '>';
      content += 'BT\n1 0 0 1 ' + x + ' ' + y + ' Tm\n/' + (isAscii ? 'F2' : 'F1') + ' 8 Tf\n' + shown + ' Tj\nET\n';
    }
    content += 'Q\n';
    const pageNumber = pageNumbers[index];
    objects[pageNumber] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 50 0 R /F2 51 0 R >> >> /Contents ' + (pageNumber + 1) + ' 0 R >>';
    streams[pageNumber + 1] = content;
  }
  objects[50] = '<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiKakuGo-W5-UniJIS-UCS2-HW-H /Encoding /UniJIS-UCS2-HW-H /DescendantFonts [52 0 R] >>';
  objects[51] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[52] = '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiKakuGo-W5 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 4 >> >>';
  const chunks = ['%PDF-1.4\n'];
  for (let number = 1; number < 60; number++) {
    if (objects[number]) {
      chunks.push(number + ' 0 obj\n' + objects[number] + '\nendobj\n');
    } else if (streams[number] !== undefined) {
      const raw = new Uint8Array([...streams[number]].map((char) => char.charCodeAt(0)));
      const data = deflate ? await deflate(raw) : raw;
      chunks.push(number + ' 0 obj\n<< /Length ' + data.length + (deflate ? ' /Filter /FlateDecode' : '') + ' >>\nstream\n');
      chunks.push(data);
      chunks.push('\nendstream\nendobj\n');
    }
  }
  chunks.push('trailer\n<< /Root 1 0 R >>\n%%EOF\n');
  const parts = chunks.map((chunk) => (typeof chunk === 'string' ? new Uint8Array([...chunk].map((char) => char.charCodeAt(0))) : chunk));
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset = offset + part.length;
  }
  return bytes;
}

async function runPdfReadingTests() {
  section('PDF のファイルを読む（見本の PDF を作って読む）');
  const pagesForTest = [
    [[89, 778, 'ご利用代金明細書'], [307, 784, 'いつもエポスカードをご利用いただき、ありがとうございます。'],
      [323, 698, 'お支払日'], [382, 698, '2026年12月27日(お引落し日2026年12月28日)'],
      [87, 502, '＜ショッピングご利用分（１回）＞'],
      [53, 491, '26'], [65, 491, '11'], [76, 491, '27'], [87, 491, 'ＡＰ／テスト（カッコ）ストア'], [320, 491, '1,200'], [346, 491, '１回'], [373, 491, '1'], [413, 491, '1,200'],
      [87, 348, '＜ショッピングご利用分（分割・ボーナス）＞'],
      [53, 337, '26'], [65, 337, '07'], [76, 337, '10'], [87, 337, 'テストジム'], [320, 337, '3,100'], [346, 337, '分割'], [373, 337, '5'], [419, 337, '500'], [434, 337, '600円× 1回'],
      [434, 326, '（26年08月）'], [434, 315, '500円× 5回'], [434, 304, '（26年09月～27年01月）']],
    [[274, 103, '今回のお支払合計金額（円）'], [391, 103, '1,700円']],
  ];
  const plain = await readPdfLines(await makePdfForTest(pagesForTest, null), async () => new Uint8Array(0));
  same('PDF のファイル: 読めた（理由なし）', plain.problem, '');
  same('PDF のファイル: 2ページとも読む', [...new Set(plain.lines.map((line) => line.page))].join(','), '1,2');
  const plainStatement = parseStatementLines(plain.lines);
  same('PDF のファイル: 日本語の文字（UCS2）と英数字（Helvetica）を読んで、明細にする', plainStatement.rows.map((row) => row.date + ' ' + row.description + ' ' + row.amount).join(' / '),
    '2026-11-27 AP/テスト(カッコ)ストア 1200 / 2026-07-10 テストジム 3100');
  same('PDF のファイル: 2ページめの合計と1円まで一致', pdfStatementCheck(plainStatement).status, 'match');

  same('PDF のファイル: PDF でなければ理由を返す', (await readPdfLines(new Uint8Array([104, 105]), null)).problem, 'PDF のファイルではありません。');
  const locked = await makePdfForTest(pagesForTest, null);
  const lockedText = pdfBytesToLatin1(locked).replace('trailer\n<< /Root 1 0 R >>', 'trailer\n<< /Root 1 0 R /Encrypt 60 0 R >>');
  check('PDF のファイル: パスワード付きは読まない（理由を返す）', /パスワード付き/.test((await readPdfLines(new Uint8Array([...lockedText].map((char) => char.charCodeAt(0))), null)).problem));

  // 縮めた（FlateDecode）PDF も読める（ブラウザと同じ道具が使える実行機だけ）
  if (typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined') {
    const deflate = async (raw) => new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    const packed = await readPdfLines(await makePdfForTest(pagesForTest, deflate), inflatePdfStream);
    same('PDF のファイル: 縮めた中身も、元にもどして同じように読む', parseStatementLines(packed.lines).rows.map((row) => row.amount).join(','), '1200,3100');
  } else {
    print('（縮めた PDF のテストは、この実行機では飛ばしました）');
  }
}

async function runEncryptionTests() {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    print('\n（暗号のテストは、この実行機では飛ばしました）');
    return;
  }
  section('バックアップの暗号化（本当に暗号化して、元に戻す）');
  const savedLock = { enabled: lockState.enabled, key: lockState.key, salt: lockState.salt, iter: lockState.iter };
  lockState.salt = bytesToBase64(crypto.getRandomValues(new Uint8Array(16)));
  lockState.iter = 100000; // テストを速くするため、本物（60万回）より少なくする（受け付ける最小の回数）
  lockState.key = await deriveKey('テストのパスフレーズ123', lockState.salt, lockState.iter);
  lockState.enabled = true;

  const secretBackup = {
    app: 'mamecho', version: 1, exportedAt: '2026-10-28T00:00:00.000Z',
    profile: { accounts: [{ id: 'a', name: 'テスト銀行' }] },
    monthly: { '2026-10': [{ id: 't', description: 'テストショウテン', amount: 1234 }] },
  };
  const envelope = await encryptBackupForExport(secretBackup);
  const envelopeText = backupToText(envelope);
  check('暗号化: 書き出した文字に、お店の名前が入っていない', !envelopeText.includes('テストショウテン'));
  check('暗号化: 口座の名前も入っていない', !envelopeText.includes('テスト銀行'));
  check('暗号化: 暗号化バックアップとして読める', parseEncryptedBackupText(envelopeText) !== null);
  check('暗号化: 同じパスフレーズの家計簿なら、パスフレーズを聞かずに開ける', canOpenBackupWithCurrentKey(envelope));
  const openedWithKey = await decryptBackup(envelope, null);
  same('暗号化: 今の鍵で元に戻せる', openedWithKey && openedWithKey.monthly['2026-10'][0].description, 'テストショウテン');

  // ここから、ロックのない別のスマホに戻すつもり
  lockState.key = null;
  lockState.enabled = false;
  check('暗号化: 鍵のない端末では、パスフレーズを聞く', !canOpenBackupWithCurrentKey(envelope));
  const openedWithPassphrase = await decryptBackup(parseEncryptedBackupText(envelopeText), 'テストのパスフレーズ123');
  same('暗号化: パスフレーズで元に戻せる', openedWithPassphrase && openedWithPassphrase.monthly['2026-10'][0].amount, 1234);
  check('暗号化: 戻した中身は、ふつうのバックアップの形', backupShapeOk(openedWithPassphrase));
  same('暗号化: 保存した日も戻る', openedWithPassphrase && openedWithPassphrase.exportedAt, '2026-10-28T00:00:00.000Z');
  check('暗号化: 数字が全角になっていても開ける', (await decryptBackup(envelope, 'テストのパスフレーズ１２３')) !== null);
  same('暗号化: パスフレーズがちがえば開けない', await decryptBackup(envelope, 'ちがうパスフレーズ'), null);
  const tampered = JSON.parse(envelopeText);
  tampered.box.data = (tampered.box.data[0] === 'A' ? 'B' : 'A') + tampered.box.data.slice(1);
  same('暗号化: 暗号文を書きかえられたら開けない', await decryptBackup(tampered, 'テストのパスフレーズ123'), null);

  same('ロックがオフ: バックアップはそのまま（暗号化しない）', (await encryptBackupForExport(secretBackup)).version, 1);
  lockState.enabled = true;
  let lockedError = '';
  try {
    await encryptBackupForExport(secretBackup);
  } catch (error) {
    lockedError = error.message;
  }
  same('ロック中（鍵がない）: 暗号化しないまま書き出さず、エラーにする', lockedError, 'locked_no_key');

  lockState.enabled = savedLock.enabled;
  lockState.key = savedLock.key;
  lockState.salt = savedLock.salt;
  lockState.iter = savedLock.iter;
}

/* ===========================================================
   結果
   =========================================================== */
function printResults() {
  print('\n==========================================');
  print('合格 ' + passes + ' 件 / 不合格 ' + failures + ' 件');
  if (failures > 0) {
    print('→ 不合格があります。公開しないでください。');
    if (typeof quit === 'function') {
      quit(1);
    } else if (typeof process !== 'undefined') {
      process.exit(1);
    }
  } else {
    print('→ すべて合格です。');
  }
}

// 実行と結果の表示は tests/finish.js（全パターンのテスト tests/patterns.js のあとに動かすため）

section('固定費を取り置いた1日予算');
{
  const saved = saveGlobalsForTest();
  installLedgerForTest({
    startDay: 25, accounts: [makeCard('test')], records: [
      buy('2026-12-26', 1500),
      buy('2027-01-12', 3500, { description: '通信' }),
      buy('2027-01-13', 6000, { type: 'transfer' }),
      buy('2027-01-15', 8000, { category: 'tradeLoss' }),
      buy('2027-01-16', 2000, { include: false }),
    ],
  });
  const period = { year: 2026, month: 12 };
  const rule = { id: 'rent', description: '家賃', category: 'housing', day: 31, account: 'test-card',
    amount: 40000, startMonth: '2026-12', generatedUntil: '2026-11' };
  appState.profile.recurring = [
    rule, { ...rule, id: 'phone', description: '通信', day: 12, amount: 3500 },
    { ...rule, id: 'next', description: '次の期', day: 25 },
    { ...rule, id: 'pay', day: 9, type: 'income' }, { ...rule, id: 'missing', account: 'deleted' },
    { ...rule, id: 'loss', category: 'tradeLoss' }, { ...rule, id: 'later', startMonth: '2027-02' },
    { ...rule, id: 'done', generatedUntil: '2026-12' },
    { ...rule, id: 'last', description: '月会費', amount: 2000, day: 24 },
  ];
  const today = '2026-12-30';
  same('予算がないときは出さない', dailyBudgetPlan(period, today), null);
  appState.profile.budgets = { food: 27000, housing: 40000 };
  const before = JSON.stringify([appState.monthly, appState.profile]);
  const plan = dailyBudgetPlan(period, today);
  same('25日始まり・年越しで今日と翌月24日を含む', plan.days, 26);
  same('先に記録した通信費は一度だけ。振替と株の損失は除く', plan.recorded, 5000);
  same('未記録の2件だけを日付順に並べる', plan.items.map(item => item.date).join(), '2026-12-31,2027-01-24');
  same('家賃と月会費を確保', plan.reserved, 42000);
  same('残額', plan.left, 20000);
  same('1円未満切り捨て', plan.daily, 769);
  same('今日あと5000円なら明日から600円ずつ', simulateDayBudget(plan, 5000).daily, 600);
  same('予算超過の額', simulateDayBudget(plan, 21000).left, -1000);
  same('負の金額は試算しない', simulateDayBudget(plan, -5), null);
  same('計算しても記録や設定が変わらない', JSON.stringify([appState.monthly, appState.profile]), before);
  same('過去の期間は出さない', dailyBudgetPlan(period, '2027-01-25'), null);
  same('翌月の期間は出さない', dailyBudgetPlan(period, '2026-12-24'), null);
  appState.profile.settings.startDay = 1;
  appState.profile.budgets = { housing: 30000 };
  appState.profile.recurring = [rule];
  const feb = dailyBudgetPlan({ year: 2028, month: 2 }, '2028-02-29');
  same('月末指定はうるう年の最終日', feb.items[0].date, '2028-02-29');
  same('不足額を残す', feb.left, -10000);
  same('日額は負にしない', feb.daily, 0);
  same('最終日には翌日の日額を出さない', simulateDayBudget(feb, 0).daily, null);
  restoreGlobalsForTest(saved);
}
