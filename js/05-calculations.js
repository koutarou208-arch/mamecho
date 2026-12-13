/* ===========================================================
   05-calculations.js  ―  計算（残高・収支・期間・自動分類）
   -----------------------------------------------------------
   画面には何も出さず、「数字を計算して返す」だけの関数を集めています。
   画面のファイル（08〜13）は、ここの関数を呼んで数字をもらいます。

   用語:
     入出金（transaction）… 1回のお金の出入り。形は下のとおり
       {
         id:          "xxxx",         だれとも重ならない番号
         date:        "2026-09-14",   日付
         type:        "expense",      種類 expense=支出 / income=収入 / transfer=振替 / adjust=残高修正
         amount:      1200,           金額（残高修正だけはマイナスもある）
         account:     "口座のid",      お金が出た（入った）口座
         toAccount:   "口座のid",      振替のときの行き先
         category:    "food",         大項目のid
         sub:         "外食",          中項目
         description: "定食 さくら",   内容（お店の名前など）
         memo:        "",             メモ
         include:     true,           収支の計算に含めるか
         createdAt:   1727900000000,  記録した時刻（並べる順番に使う）
         payMethod:   "once",         カードの支払い方法（カードのときだけ）
         installments: 12,            分割の回数（分割のときだけ）
         skipMonths:  2,              スキップする月数（スキップ払いのときだけ）
         billMonth:   "2026-10",      カードの引き落とし記録のとき、どの月の請求分か
       }
     期間（period）… { year: 2026, month: 10 } のような「何月分」
   =========================================================== */


/* ===========================================================
   1. すぐ探せるように並べなおした一覧
   データが変わるたびに rebuildIndexes() で作り直します。
   =========================================================== */

let allTransactions = []; // すべての入出金（新しい順）
let accountById = {};     // 口座のidから口座を探す早見表
// 「仮」と明細が二重になっている仮の id（06 の overlappingManualBillIds が作って覚える。データが変わったら作り直す）
let manualOverlapCache = null;

function rebuildIndexes() {
  manualOverlapCache = null; // データが変わったので、二重の仮は数え直す
  allTransactions = [];
  for (const month of Object.keys(appState.monthly)) {
    for (const transaction of appState.monthly[month]) {
      if (transaction && transaction.date) {
        allTransactions.push(transaction);
      }
    }
  }
  allTransactions.sort(compareNewestFirst);

  accountById = {};
  if (appState.profile) {
    for (const account of appState.profile.accounts) {
      accountById[account.id] = account;
    }
  }
}

/** 並べかえのルール: 日付が新しい順、同じ日なら記録が新しい順 */
function compareNewestFirst(a, b) {
  if (a.date !== b.date) {
    return a.date < b.date ? 1 : -1;
  }
  return (b.createdAt || 0) - (a.createdAt || 0);
}

/** idから入出金を探す */
function findTransaction(id) {
  for (const transaction of allTransactions) {
    if (transaction.id === id) {
      return transaction;
    }
  }
  return null;
}

/** 口座の名前（消された口座なら「削除された口座」） */
function accountName(accountId) {
  const account = accountById[accountId];
  return account ? account.name : '削除された口座';
}


/* ===========================================================
   2. 期間（「10月分」など）
   1か月の始まりの日（startDay）は設定で変えられます。
   例: startDay = 25 なら「10月度」は 10/25〜11/24
   =========================================================== */

function getStartDay() {
  if (appState.profile && appState.profile.settings.startDay) {
    return appState.profile.settings.startDay;
  }
  return 1;
}

/** ある日付がどの期間に入るか */
function periodOf(dateText) {
  const parts = dateText.split('-').map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (day >= getStartDay()) {
    return { year: year, month: month };
  }
  // 始まりの日より前なら、前の月の期間に入る
  if (month === 1) {
    return { year: year - 1, month: 12 };
  }
  return { year: year, month: month - 1 };
}

/**
 * 期間の最初の日と最後の日。
 *   start … 最初の日
 *   end   … 次の期間の最初の日（この日は含まない）
 *   last  … 最後の日
 */
function periodRange(period) {
  const startDay = getStartDay();
  const startDate = new Date(period.year, period.month - 1, startDay);
  const endDate = new Date(period.year, period.month, startDay);
  const lastDate = new Date(period.year, period.month, startDay - 1);
  return {
    start: dateToText(startDate),
    end: dateToText(endDate),
    last: dateToText(lastDate),
  };
}

/** 期間を前後に動かす。shiftPeriod({2026,10}, -1) → {2026, 9} */
function shiftPeriod(period, count) {
  const total = period.year * 12 + (period.month - 1) + count;
  return { year: Math.floor(total / 12), month: (total % 12) + 1 };
}

function isSamePeriod(a, b) {
  return a.year === b.year && a.month === b.month;
}

/** 今日が入っている期間なら true */
function isCurrentPeriod(period) {
  return isSamePeriod(period, periodOf(todayText()));
}

/** "2026年10月"（始まりの日が1日以外なら "2026年10月度"） */
function periodTitle(period) {
  if (getStartDay() === 1) {
    return period.year + '年' + period.month + '月';
  }
  return period.year + '年' + period.month + '月度';
}

/** "10月" */
function periodShortTitle(period) {
  return period.month + '月';
}

/** "9/25〜10/24" */
function periodRangeText(period) {
  const range = periodRange(period);
  return formatShortDate(range.start) + '〜' + formatShortDate(range.last);
}

/** 期間のうち何割が過ぎたか（0〜1）。過去の期間は1、未来は0 */
function elapsedRatio(period) {
  const range = periodRange(period);
  const today = todayText();
  if (today < range.start) {
    return 0;
  }
  if (today > range.last) {
    return 1;
  }
  const totalDays = daysBetween(range.start, range.end);
  const passedDays = daysBetween(range.start, today) + 1;
  return passedDays / totalDays;
}

/** 期間の「時点」の日付（今の期間なら今日、過去なら最後の日） */
function pointInTimeOf(period) {
  const range = periodRange(period);
  const today = todayText();
  if (today >= range.start && today <= range.last) {
    return today;
  }
  return range.last;
}


/* ===========================================================
   3. 口座の残高
   残高の考え方:
     口座を登録したときの「基準日の朝の残高（opening）」に、
     基準日以降の入出金を足し引きして求めます。
     基準日より前の入出金（あとからCSVで取り込んだ過去の記録など）は
     「すでに opening に含まれている」とみなし、さかのぼって計算します。
   =========================================================== */

/** 1件の入出金が、ある口座の残高をいくら増やす（減らす）か */
function transactionEffect(transaction, accountId) {
  let effect = 0;
  if (transaction.type === 'expense' && transaction.account === accountId) {
    effect = effect - transaction.amount;
  }
  if (transaction.type === 'income' && transaction.account === accountId) {
    effect = effect + transaction.amount;
  }
  if (transaction.type === 'transfer') {
    if (transaction.account === accountId) {
      effect = effect - transaction.amount; // 振替元から出ていく
    }
    if (transaction.toAccount === accountId) {
      effect = effect + transaction.amount; // 振替先に入ってくる
    }
  }
  if (transaction.type === 'adjust' && transaction.account === accountId) {
    effect = effect + transaction.amount; // 残高修正（プラスもマイナスもある）
  }
  return effect;
}

/** ある口座に関係する入出金（古い順） */
function transactionsOfAccount(accountId) {
  const list = allTransactions.filter((item) => item.account === accountId || item.toAccount === accountId);
  list.reverse(); // allTransactions は新しい順なので、反対にして古い順にする
  return list;
}

/**
 * ある日の「終わり」時点の残高。
 * list を渡すと計算が速くなる（transactionsOfAccount の結果）。
 */
function balanceOn(account, dateText, list) {
  const records = list || transactionsOfAccount(account.id);

  // 口座の記録が始まる前の日なら 0 とする
  let firstDate = account.openDate;
  for (const record of records) {
    if (record.date < firstDate) {
      firstDate = record.date;
    }
  }
  if (dateText < firstDate) {
    return 0;
  }

  let balance = Number(account.opening) || 0;
  if (dateText >= account.openDate) {
    // 基準日から dateText までの入出金を足す
    for (const record of records) {
      if (record.date >= account.openDate && record.date <= dateText) {
        balance = balance + transactionEffect(record, account.id);
      }
    }
  } else {
    // 基準日より前の日 → 間の入出金を引いてさかのぼる
    for (const record of records) {
      if (record.date > dateText && record.date < account.openDate) {
        balance = balance - transactionEffect(record, account.id);
      }
    }
  }
  return balance;
}

/** 今の残高（未来の日付で入れた予定もふくむ） */
function currentBalance(account) {
  return balanceOn(account, '9999-12-31');
}

/**
 * ある日の資産の内訳。
 * 返す形: { groups: [{id, name, color, amount}], assets, debts, net }
 *   assets … 資産の合計 / debts … 負債の合計（マイナス）/ net … 純資産
 */
function assetBreakdownOn(dateText) {
  const amountByGroup = {};
  let debts = 0;
  for (const account of appState.profile.accounts) {
    const kind = ACCOUNT_KINDS[account.kind] || ACCOUNT_KINDS.cash;
    const balance = balanceOn(account, dateText);
    if (kind.isDebt) {
      debts = debts + balance;
    } else {
      amountByGroup[kind.group] = (amountByGroup[kind.group] || 0) + balance;
    }
  }

  const groups = [];
  let assets = 0;
  for (const group of ASSET_GROUPS) {
    const amount = amountByGroup[group.id] || 0;
    groups.push({ ...group, amount: amount });
    assets = assets + amount;
  }
  return { groups: groups, assets: assets, debts: debts, net: assets + debts };
}

/**
 * 総資産の「○○から増えた・減った」の、くらべる相手の書き方。
 *   previousPoint … くらべる相手のグラフの点（{ dateText }。previousAssetPoint で選ぶ）
 *   today        … 今日の日付
 * 例: 今月なら "10/31時点から"（先月末から今日まで）。先の月の見込みなら "今日（11/2）から"。
 */
function assetChangeBaseText(previousPoint, today) {
  if (previousPoint.dateText === today) {
    return '今日（' + formatShortDate(today) + '）から';
  }
  return formatShortDate(previousPoint.dateText) + '時点から';
}

/**
 * 総資産をくらべる相手: グラフの点のうち、見ている日（pointDate）より前の、いちばん新しい点。なければ null。
 *   今月を見ているとき → 先月末 / 過去の月 → その前の月末 / 先の月の見込み → 今日
 */
function previousAssetPoint(history, pointDate) {
  let found = null;
  for (const point of history) {
    if (point.dateText < pointDate) {
      found = point;
    }
  }
  return found;
}

/** 先の月（始まりの日が今日より後）か。先の月の総資産は、入れてある予定だけで計算した見込みになる */
function isFuturePeriod(period, today) {
  return periodRange(period).start > today;
}

/**
 * 純資産の移り変わり（グラフ用）。endPeriod から count か月さかのぼる。
 * 返す形: [{ period, dateText, amount }, ...]（古い順）
 */
function assetHistory(endPeriod, count) {
  const accounts = appState.profile.accounts;
  const recordsByAccount = {};
  for (const account of accounts) {
    recordsByAccount[account.id] = transactionsOfAccount(account.id);
  }

  const points = [];
  const today = todayText();
  for (let back = count - 1; back >= 0; back--) {
    const period = shiftPeriod(endPeriod, -back);
    const range = periodRange(period);
    if (range.start > today) {
      continue; // 未来の期間は描かない
    }
    const dateText = pointInTimeOf(period);

    let total = 0;
    let anyAccountExists = false;
    for (const account of accounts) {
      const records = recordsByAccount[account.id];
      let firstDate = account.openDate;
      for (const record of records) {
        if (record.date < firstDate) {
          firstDate = record.date;
        }
      }
      if (dateText >= firstDate) {
        anyAccountExists = true;
      }
      total = total + balanceOn(account, dateText, records);
    }
    if (anyAccountExists) {
      points.push({ period: period, dateText: dateText, amount: total });
    }
  }
  return points;
}

// 総資産の増減の内訳の、分け方と名前（画面に出す順）
const ASSET_CHANGE_PARTS = [
  ['income', '収入'],
  ['otherExpense', '支出（銀行・現金など）'],
  ['cardExpense', '支出（カード払い）'],
  ['manualBill', 'カードの仮の支出（月の支払い金額）'],
  ['excluded', '計算対象外にした入出金'],
  ['adjust', '残高修正・評価額の更新'],
  ['newAccount', '新しく登録した口座の最初の残高'],
  ['transfer', '振替（相手の口座が見つからない分）'],
];

/** 記録1件が、総資産の増減の内訳のどこに入るか（account … その記録で残高が動く口座） */
function assetChangePartOf(transaction, account) {
  if (transaction.type === 'transfer') {
    return 'transfer';
  }
  if (transaction.type === 'adjust') {
    return 'adjust';
  }
  if (transaction.include === false) {
    return 'excluded';
  }
  if (transaction.manualBill) {
    return 'manualBill';
  }
  if (transaction.type === 'income') {
    return 'income';
  }
  const kind = ACCOUNT_KINDS[account.kind] || ACCOUNT_KINDS.cash;
  return kind.isDebt ? 'cardExpense' : 'otherExpense';
}

/**
 * 総資産が fromDate（の終わり）から toDate（の終わり）までに、なぜ増えた・減ったか。
 * 口座ごとに「toDate の残高 − fromDate の残高」を出し、その間の記録を種類ごとに分ける。
 * その間に新しく登録した口座は、最初の残高（カードなら借りている額）も増減に入る。
 * 返す形: {
 *   total    … 増えた額（減ったらマイナス）。総資産の差と同じ
 *   parts    … [{ key, label, amount, count }]（0円でないものだけ。足すと total）
 *   accounts … [{ account, amount }]（増減があった口座。動きの大きい順。足すと total）
 *   records  … [{ transaction, amount }]（総資産を動かした記録。動きの大きい順に10件まで。振替は入らない）
 * }
 */
function assetChangeBreakdown(fromDate, toDate) {
  const sums = {};
  const recordIds = {};
  const effectByRecord = new Map();
  const accountChanges = [];
  let total = 0;
  for (const account of appState.profile.accounts) {
    const list = transactionsOfAccount(account.id);
    const change = balanceOn(account, toDate, list) - balanceOn(account, fromDate, list);
    let recordsEffect = 0;
    for (const transaction of list) {
      if (transaction.date <= fromDate || transaction.date > toDate) {
        continue;
      }
      const effect = transactionEffect(transaction, account.id);
      if (effect === 0) {
        continue;
      }
      const key = assetChangePartOf(transaction, account);
      sums[key] = (sums[key] || 0) + effect;
      recordIds[key] = recordIds[key] || new Set();
      recordIds[key].add(transaction.id);
      effectByRecord.set(transaction, (effectByRecord.get(transaction) || 0) + effect);
      recordsEffect = recordsEffect + effect;
    }
    // 残りは、この間に登録した口座の最初の残高（前からある口座なら0になる）
    const startBalance = change - recordsEffect;
    if (startBalance !== 0) {
      sums.newAccount = (sums.newAccount || 0) + startBalance;
    }
    if (change !== 0) {
      accountChanges.push({ account: account, amount: change });
    }
    total = total + change;
  }
  const parts = [];
  for (const [key, label] of ASSET_CHANGE_PARTS) {
    if (sums[key]) {
      parts.push({ key: key, label: label, amount: sums[key], count: recordIds[key] ? recordIds[key].size : 0 });
    }
  }
  accountChanges.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  const records = [];
  for (const [transaction, amount] of effectByRecord) {
    if (amount !== 0) {
      records.push({ transaction: transaction, amount: amount });
    }
  }
  records.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  return { total: total, parts: parts, accounts: accountChanges, records: records.slice(0, 10) };
}

/* --- 見込みと実際のずれ（月末の総資産の見込みをおぼえておく） --- */

const PROJECTION_MONTHS_KEPT = 24; // 見込みをおぼえておく月数

/**
 * ある月の「月末の総資産の見込み」をおぼえる（projections を直接変える）。記録したら true。
 * その月ではじめての見込みだけを記録する（月のはじめの見込みと、月末の実際をくらべるため）。
 * ただし、設定の「1か月の始まりの日」を変えて月の最後の日が変わったときは、おぼえ直す。
 * 古い月から捨てて、PROJECTION_MONTHS_KEPT か月分だけのこす。
 *   projection … { made: 計算した日, at: 計算した時刻（ミリ秒）, endDate: 月の最後の日, amount: 月末の総資産の見込み }
 */
function rememberMonthProjection(projections, monthKey, projection) {
  const remembered = projections[monthKey];
  if (remembered && remembered.endDate === projection.endDate) {
    return false;
  }
  projections[monthKey] = projection;
  const keys = Object.keys(projections).sort();
  while (keys.length > PROJECTION_MONTHS_KEPT) {
    delete projections[keys.shift()];
  }
  return true;
}

/** 期間の「最後の日の総資産」。先の日付の記録もふくむので、今の月なら月末の見込みになる。返す形: { endDate, amount } */
function monthEndProjection(period) {
  const endDate = periodRange(period).last;
  return { endDate: endDate, amount: assetBreakdownOn(endDate).net };
}

/** 期間を "2026-11" の形の名前にする（見込みをおぼえるときの名前） */
function periodKey(period) {
  return period.year + '-' + pad2(period.month);
}

/**
 * 今の月の「月末の総資産の見込み」を、まだおぼえていなければおぼえる（アプリを開いたとき・日付が変わったとき）。
 * サンプル表示中・ロック中・口座や記録がまだないときは記録しない。おぼえたら true（保存は呼ぶ側でする）。
 *   today … 今日の日付  now … 今の時刻（ミリ秒。あとで「見込みのあとに入れた記録」を見分けるため）
 */
function recordMonthProjection(today, now) {
  if (!appState.profile || appState.isSample || appState.locked || appState.profile.accounts.length === 0 || allTransactions.length === 0) {
    return false;
  }
  const period = periodOf(today);
  const projection = monthEndProjection(period);
  appState.profile.projections = appState.profile.projections || {};
  return rememberMonthProjection(appState.profile.projections, periodKey(period), {
    made: today,
    at: now,
    endDate: projection.endDate,
    amount: projection.amount,
  });
}

/**
 * 見込みを計算したあと（at より後）にふえた記録が、lastDate の総資産をいくら動かしたか。
 * lastDate までの日付の記録だけを数える（前の月の記録をあとから入れても、月末の総資産は変わるため）。
 * 自動で入る記録（固定費・カードの引き落とし）もふくむ。入れたあとで直した・消した分は入らない。
 * 返す形: { count: 件数（総資産を動かしたものだけ。振替は入らない）, total: 総資産への合計 }
 */
function recordsAddedAfter(lastDate, at) {
  const effectByRecord = new Map();
  for (const account of appState.profile.accounts) {
    for (const transaction of transactionsOfAccount(account.id)) {
      if (!(Number(transaction.createdAt) > at) || transaction.date > lastDate) {
        continue;
      }
      if (transaction.date < account.openDate) {
        continue; // 基準日より前の記録は「最初の残高にふくまれている」とみなすので、総資産は動かない
      }
      effectByRecord.set(transaction, (effectByRecord.get(transaction) || 0) + transactionEffect(transaction, account.id));
    }
  }
  let count = 0;
  let total = 0;
  for (const effect of effectByRecord.values()) {
    if (effect !== 0) {
      count = count + 1;
      total = total + effect;
    }
  }
  return { count: count, total: total };
}

/**
 * 見込みと実際のずれの理由の文（ホームの総資産。08 の assetProjectionHtml）。
 *   gap … 実際 − 見込み   added … recordsAddedAfter の結果（見込みのあとにふえた記録）
 */
function projectionGapReasonText(gap, added) {
  if (gap === 0) {
    return '見込みどおりでした。';
  }
  if (added.count === 0) {
    return 'ずれは、見込みのあとの記録や口座の変更（直す・消すなど）のぶんです。';
  }
  const addedText = '見込みのあとにふえた記録 ' + added.count + '件（' + formatYen(added.total, { showPlus: true }) + '）';
  if (added.total === gap) {
    return 'ずれは、' + addedText + 'のぶんです。';
  }
  return 'ずれは、' + addedText + 'と、記録や口座の変更（' + formatYen(gap - added.total, { showPlus: true }) + '）のぶんです。';
}

/**
 * 期間の中で、今日より先の日付の記録の合計（収支には入るが、「今日時点」の総資産にはまだ入らない）。
 * 返す形: { income, expense, count }
 */
function futureCountedTotals(range, today) {
  const totals = { income: 0, expense: 0, count: 0 };
  for (const transaction of allTransactions) {
    if (transaction.date <= today || transaction.date < range.start || transaction.date >= range.end || !isCounted(transaction)) {
      continue;
    }
    if (transaction.type === 'income') {
      totals.income = totals.income + transaction.amount;
    } else {
      totals.expense = totals.expense + transaction.amount;
    }
    totals.count = totals.count + 1;
  }
  return totals;
}


/* ===========================================================
   4. 収入と支出の集計
   =========================================================== */

/** 収支の計算に含める入出金なら true（振替や残高修正は含めない） */
function isCounted(transaction) {
  if (transaction.include === false) {
    return false;
  }
  return transaction.type === 'income' || transaction.type === 'expense';
}

/**
 * ある期間の収入・支出の合計と、カテゴリ別の内訳。
 * 返す形:
 *   {
 *     income: 300000, expense: 180000,
 *     tradeGain: 50000, tradeLoss: 20000, tradeNet: 30000,  … 株式投資の利益・損失・損益（収支にはふくまれる）
 *     spending: 160000,  … 支出から投資の損失をのぞいた「生活費」（予算と比べるのはこちら）
 *     categories: { food: { total: 42000, count: 31, subs: { '外食': 12000, ... } }, ... }
 *   }
 */
function summarizeRange(range) {
  const summary = { income: 0, expense: 0, tradeGain: 0, tradeLoss: 0, tradeNet: 0, spending: 0, categories: {} };
  for (const transaction of allTransactions) {
    if (transaction.date < range.start || transaction.date >= range.end) {
      continue;
    }
    if (!isCounted(transaction)) {
      continue;
    }
    const categoryId = transaction.category || 'other';
    const isInvestment = categoryId === 'trade' || categoryId === 'tradeLoss';
    if (transaction.type === 'income') {
      summary.income = summary.income + transaction.amount;
      if (categoryId === 'trade') {
        summary.tradeGain = summary.tradeGain + transaction.amount;
      }
    } else {
      summary.expense = summary.expense + transaction.amount;
      if (categoryId === 'tradeLoss') {
        summary.tradeLoss = summary.tradeLoss + transaction.amount;
      }
      if (!isInvestment) {
        summary.spending = summary.spending + transaction.amount;
      }
    }

    if (!summary.categories[categoryId]) {
      summary.categories[categoryId] = { total: 0, count: 0, subs: {} };
    }
    const bucket = summary.categories[categoryId];
    bucket.total = bucket.total + transaction.amount;
    bucket.count = bucket.count + 1;
    const subName = transaction.sub || '未分類';
    bucket.subs[subName] = (bucket.subs[subName] || 0) + transaction.amount;
  }
  summary.tradeNet = summary.tradeGain - summary.tradeLoss;
  return summary;
}

/**
 * 期間の中で、あるカテゴリ・中項目に入っている入出金（新しい順）。
 * 家計簿の「カテゴリ別」の中項目から、明細を開いて直すために使う。
 * 数え方は summarizeRange と同じ（カテゴリが空なら「その他」、中項目が空なら「未分類」、計算対象外は入れない）。
 */
function transactionsInSub(range, categoryId, subName) {
  const found = [];
  for (const transaction of allTransactions) {
    if (transaction.date < range.start || transaction.date >= range.end || !isCounted(transaction)) {
      continue;
    }
    if ((transaction.category || 'other') === categoryId && (transaction.sub || '未分類') === subName) {
      found.push(transaction);
    }
  }
  return found;
}

/** 「1年で稼いだお金」で見られる、いちばん先の年（今年か、先の日付の記録があればその年） */
function lastEarningsYear(today) {
  let last = Number(today.slice(0, 4));
  for (const transaction of allTransactions) {
    if (isCounted(transaction)) {
      last = Math.max(last, Number(transaction.date.slice(0, 4)));
    }
  }
  return last;
}

/** 期間の収支をまとめて計算（よく使うので近道を用意） */
function summarizePeriod(period) {
  return summarizeRange(periodRange(period));
}

/**
 * 1年（1月1日〜12月31日。税金や源泉徴収票と同じ区切り）でいくら稼いだか。家計簿の「1年の収入」（10）で使う。
 *   year  … 2026 のような年
 *   today … 今日の日付。今年なら今日までの記録で数え、今日より先の日付の記録（給料・賞与の予定など）は「予定」に分ける
 * 稼いだお金 ＝ 投資以外の収入 ＋ 投資の損益（利益 − 損失）。計算対象外にした記録は入れない。
 * 返す形: {
 *   year, isCurrent（今年か）, earned（稼いだお金）, income（投資以外の収入）, salary, bonus（給与のうち賞与）, tradeNet,
 *   spending（生活費の支出）, saved（稼いだお金 − 生活費＝残ったお金）,
 *   categories: [{ id, name, total }]（投資以外の収入。多い順）, months: [1月〜12月の稼いだお金],
 *   planned: { earned, count }（今日より先の日付の分。今年だけ）
 * }
 */
function yearEarnings(year, today) {
  const start = year + '-01-01';
  const end = (year + 1) + '-01-01';
  const isCurrent = today >= start && today < end;
  const countedEnd = isCurrent ? addDays(today, 1) : end; // 今年は今日の分まで
  const summary = summarizeRange({ start: start, end: countedEnd });
  const result = {
    year: year, isCurrent: isCurrent, isFuture: today < start, // isFuture … 来年より先（入れてある予定だけの見込み）
    earned: 0, income: 0, salary: 0, bonus: 0, tradeNet: summary.tradeNet,
    spending: summary.spending, saved: 0, categories: [], months: [],
    spendingCategories: [], // 何に使ったか（生活費。多い順。足すと spending）
    planned: { earned: 0, count: 0 },
  };
  for (const category of INCOME_CATEGORIES) {
    const bucket = summary.categories[category.id];
    if (category.investment || !bucket || bucket.total === 0) {
      continue;
    }
    result.income = result.income + bucket.total;
    result.categories.push({ id: category.id, name: category.name, total: bucket.total });
  }
  // INCOME_CATEGORIES にないカテゴリの収入（古いデータなど）も、取りこぼさない
  for (const transaction of allTransactions) {
    if (transaction.type === 'income' && isCounted(transaction) && transaction.date >= start && transaction.date < countedEnd &&
      !INCOME_CATEGORIES.some((category) => category.id === (transaction.category || 'other'))) {
      result.income = result.income + transaction.amount;
      let other = result.categories.find((item) => item.id === 'unknownIncome');
      if (!other) {
        other = { id: 'unknownIncome', name: 'そのほかの収入', total: 0 };
        result.categories.push(other);
      }
      other.total = other.total + transaction.amount;
    }
  }
  result.categories.sort((a, b) => b.total - a.total);
  // 何に使ったか（投資をのぞく支出を、カテゴリごとに。summarizeRange の spending と同じ数え方。一覧にないカテゴリは「その他」の名前で出す）
  const spentByCategory = {};
  for (const transaction of allTransactions) {
    const categoryId = transaction.category || 'other';
    if (transaction.type !== 'expense' || !isCounted(transaction) || transaction.date < start || transaction.date >= countedEnd ||
      categoryId === 'trade' || categoryId === 'tradeLoss') {
      continue;
    }
    spentByCategory[categoryId] = (spentByCategory[categoryId] || 0) + transaction.amount;
  }
  for (const categoryId of Object.keys(spentByCategory)) {
    const category = CATEGORY_BY_ID[categoryId];
    result.spendingCategories.push({ id: categoryId, name: category ? category.name : 'その他', total: spentByCategory[categoryId] });
  }
  result.spendingCategories.sort((a, b) => b.total - a.total);
  if (summary.categories.salary) {
    result.salary = summary.categories.salary.total;
    result.bonus = summary.categories.salary.subs['賞与'] || 0;
  }
  result.earned = result.income + result.tradeNet;
  result.saved = result.earned - result.spending;

  for (let month = 1; month <= 12; month++) {
    const monthStart = year + '-' + pad2(month) + '-01';
    const monthEnd = month === 12 ? end : year + '-' + pad2(month + 1) + '-01';
    const monthSummary = summarizeRange({ start: monthStart, end: monthEnd < countedEnd ? monthEnd : countedEnd });
    result.months.push(monthStart >= countedEnd ? 0 : monthSummary.income - monthSummary.tradeLoss);
  }

  if (isCurrent) {
    const future = summarizeRange({ start: countedEnd, end: end });
    result.planned.earned = future.income - future.tradeLoss;
    for (const transaction of allTransactions) {
      if (transaction.date >= countedEnd && transaction.date < end && isCounted(transaction) &&
        (transaction.type === 'income' || transaction.category === 'tradeLoss')) {
        result.planned.count = result.planned.count + 1;
      }
    }
  }
  return result;
}


/* ===========================================================
   カードの利用通知メールを読み取る
   「ご利用日時」「ご利用金額」「ご利用先」「カード名称」のような行から、日付・金額・お店を取り出す。
   メールの文章はこの端末の中だけで読み取り、どこにも送らない。
   =========================================================== */

/** 行の中の「ラベルのあとの値」を返す（【ご利用先】 値 / ご利用先： 値 の両方に対応） */
function noticeValueOf(line) {
  let value = line;
  if (line.trim().startsWith('【')) {
    const closing = line.indexOf('】');
    value = closing === -1 ? line : line.slice(closing + 1);
  } else {
    const colon = line.indexOf(':');
    value = colon === -1 ? line : line.slice(colon + 1);
  }
  return value.replace(/^[\s:：]+/, '').trim();
}

/**
 * カードの利用通知メールの文章から { date, time, amount, merchant, cardName } を取り出す。
 * 読めなければ null。today は日付がなかったとき（と年がないとき）に使う今日の日付。
 */
function parseCardNoticeEmail(text, today) {
  const lines = String(text || '').normalize('NFKC').split(/\r?\n/);
  let amount = null;
  let date = '';
  let time = '';
  let merchant = '';
  let cardName = '';

  for (const line of lines) {
    if (amount === null && /(利用金額|利用額|お支払金額|ご請求額)/.test(line)) {
      const match = line.match(/([\d,]+)\s*円/) || line.match(/[¥￥]\s*([\d,]+)/);
      if (match) {
        amount = Number(match[1].replace(/,/g, ''));
      }
    }
    if (date === '' && /(利用日|取引日)/.test(line)) {
      const full = line.match(/(\d{4})[\/\-年.]\s*(\d{1,2})[\/\-月.]\s*(\d{1,2})/);
      const short = line.match(/(\d{1,2})[\/月]\s*(\d{1,2})日?/);
      if (full) {
        date = full[1] + '-' + pad2(full[2]) + '-' + pad2(full[3]);
      } else if (short) {
        date = today.slice(0, 4) + '-' + pad2(short[1]) + '-' + pad2(short[2]);
        // 年がないとき: 今日より先の日付になったら、去年の買い物（年末の分を年明けに読んだ）
        if (date > today) {
          date = (Number(today.slice(0, 4)) - 1) + date.slice(4);
        }
      }
      const timeMatch = line.match(/(\d{1,2}):(\d{2})/);
      if (timeMatch) {
        time = pad2(timeMatch[1]) + ':' + timeMatch[2];
      }
    }
    if (merchant === '' && /(利用先|加盟店|利用店舗)/.test(line)) {
      merchant = noticeValueOf(line);
    }
    if (cardName === '' && /カード名/.test(line)) {
      cardName = noticeValueOf(line);
    }
  }

  if (amount === null || !Number.isFinite(amount) || amount <= 0) {
    return null;
  }
  if (date === '' || !isValidDateText(date)) {
    date = today;
  }
  return { date: date, time: time, amount: amount, merchant: merchant, cardName: cardName };
}

/** メールのカード名（「JCBカード…」など）に合うカード口座を探す。なければ null */
function findCardAccountForNotice(cardName, accounts) {
  const text = normalizeText(cardName);
  if (text === '') {
    return null;
  }
  for (const company of CARD_COMPANIES) {
    if (company.id === 'custom') {
      continue;
    }
    if (!text.includes(normalizeText(company.name))) {
      continue;
    }
    for (const account of accounts) {
      if (account.kind === 'card' && cardSettings(account).company.id === company.id) {
        return account;
      }
    }
  }
  return null;
}


/**
 * 「株の利益がどれくらいあれば安心か」を計算する（自分の数字だけを使った計算で、投資のおすすめではありません）。
 *   summary … summarizeRange / summarizePeriod の結果
 *   goal    … 毎月の貯金目標（なければ 0 ＝ 赤字にならなければ安心）
 * 返す形:
 *   base       … 投資をのぞいた収支（収入 − 投資の利益 − 生活費の支出）
 *   needed     … 安心ラインに届くために必要な、株の利益（本業だけで足りるなら 0）
 *   remaining  … 今の投資損益（tradeNet）で足りない分（足りていれば 0）
 *   status     … 'safe'（株がなくても安心） / 'covered'（株の利益で安心になった） / 'short'（まだ足りない）
 */
function judgeTradeSafety(summary, goal) {
  const base = summary.income - summary.tradeGain - summary.spending;
  const target = Math.max(0, Number(goal) || 0);
  const needed = Math.max(0, target - base);
  const remaining = Math.max(0, needed - summary.tradeNet);
  let status = 'short';
  if (needed === 0) {
    status = 'safe';
  } else if (remaining === 0) {
    status = 'covered';
  }
  return { base: base, needed: needed, remaining: remaining, status: status };
}

/**
 * 安心ラインを「日ごと」に追った一覧を作る。
 *   range    … 期間（{ start, end }。end はふくまない日）
 *   lastDate … ここまでの日を出す（ふつうは今日。期間の最後を過ぎていれば期間の最後まで）
 *   goal     … 毎月の貯金目標（なければ 0）
 * 返す形: [{ date, base, tradeNet, needed, remaining }, ...]  … 期間の最初の日から、その日までの合計で計算
 */
function dailySafetyRows(range, lastDate, goal) {
  const rows = [];
  let date = range.start;
  while (date < range.end && date <= lastDate) {
    const summary = summarizeRange({ start: range.start, end: addDays(date, 1) });
    const judge = judgeTradeSafety(summary, goal);
    rows.push({ date: date, base: judge.base, tradeNet: summary.tradeNet, needed: judge.needed, remaining: judge.remaining });
    date = addDays(date, 1);
  }
  return rows;
}

/**
 * 「支出が給与でまかなえているか」のルール。まかなえなければ「アウト」（株の利益が出ていても、アウトはアウト）。
 *   salaryNow     … この期間に入った給与
 *   averageSalary … 直近の給与の平均（今月まだ給与が入っていないときに使う）
 *   spending      … この期間の生活費の支出（投資の損失はのぞく）
 * 返す形: { salary, basis, spending, gap, out }
 *   basis … 'now'（今月の給与で見た） / 'average'（直近の平均で見た） / 'none'（給与の記録が全くない＝判定しない）
 *   gap   … 支出 − 給与（プラスなら足りない額）
 */
function judgeSalaryRule(salaryNow, averageSalary, spending) {
  let salary = 0;
  let basis = 'none';
  if (salaryNow > 0) {
    salary = salaryNow;
    basis = 'now';
  } else if (averageSalary > 0) {
    salary = averageSalary;
    basis = 'average';
  }
  const gap = spending - salary;
  const out = basis !== 'none' && spending > salary;
  return { salary: salary, basis: basis, spending: spending, gap: gap, out: out };
}

/** 給与があった月だけで、給与の平均を出す（summaries は summarizeRange の結果の並び） */
function averageSalaryOf(summaries) {
  let total = 0;
  let count = 0;
  for (const summary of summaries) {
    const salary = summary.categories.salary ? summary.categories.salary.total : 0;
    if (salary > 0) {
      total = total + salary;
      count = count + 1;
    }
  }
  if (count === 0) {
    return 0;
  }
  return Math.round(total / count);
}

/**
 * 直近 months か月（今の期間をのぞく）の「投資をのぞいた収支」の平均。
 * 記録が1件もない月は数えない（使いはじめたばかりで、まだ記録のない月まで0円として割らないため）。
 */
function averageBaseBalance(period, months) {
  let total = 0;
  let count = 0;
  for (let back = 1; back <= months; back++) {
    const summary = summarizePeriod(shiftPeriod(period, -back));
    if (summary.income === 0 && summary.expense === 0) {
      continue;
    }
    total = total + (summary.income - summary.tradeGain - summary.spending);
    count = count + 1;
  }
  if (count === 0) {
    return 0;
  }
  return Math.round(total / count);
}


/* ===========================================================
   5. 予算
   =========================================================== */

/** 予算の合計 */
function totalBudget() {
  let total = 0;
  const budgets = appState.profile.budgets;
  for (const categoryId of Object.keys(budgets)) {
    total = total + (Number(budgets[categoryId]) || 0);
  }
  return total;
}

/**
 * 今の予算から、記録した生活費と、これから自動で記録する固定費を引く。
 * 先の日付で入力した生活費も、すでに spending に入っている。
 * 日付の区切り、月末の扱い、重なりの確認は自動記録とそろえる。家計簿には書き込まない。
 */
function dailyBudgetPlan(period, today) {
  const range = periodRange(period);
  const budget = totalBudget();
  if (today < range.start || today >= range.end || budget <= 0) {
    return null;
  }
  const recorded = summarizeRange(range).spending;
  let reserved = 0;
  const items = [];
  for (const rule of appState.profile.recurring || []) {
    const amount = Number(rule.amount);
    if (!accountById[rule.account] || recurringTypeOf(rule) !== 'expense' ||
        rule.category === 'tradeLoss' || rule.category === 'trade' ||
        !Number.isSafeInteger(amount) || amount <= 0) {
      continue;
    }
    for (const due of recurringDueList(rule, range.last)) {
      if (due.date < today || hasSimilarTransaction(appState.monthly[due.month] || [], rule, due.month)) {
        continue;
      }
      items.push({ date: due.date, description: rule.description || '固定費', amount: amount });
      reserved += amount;
    }
  }
  items.sort((a, b) => a.date.localeCompare(b.date));
  const days = daysBetween(today, range.end);
  const left = budget - recorded - reserved;
  return { days, recorded, reserved, items, left, daily: Math.max(0, Math.floor(left / days)) };
}

/** 今日さらに使ったら、明日からいくらずつに分けられるか。最終日は残額だけ返す。 */
function simulateDayBudget(plan, amount) {
  if (!plan || !Number.isSafeInteger(amount) || amount < 0) {
    return null;
  }
  const left = plan.left - amount;
  const daily = plan.days === 1 ? null : Math.max(0, Math.floor(left / (plan.days - 1)));
  return { left, daily };
}


/**
 * 予算の使い具合を3段階で判定する。
 *   'good' … 順調
 *   'warn' … 注意（8割をこえた、または日数のペースより使いすぎ）
 *   'over' … 超過
 *   'none' … 予算なし
 */
function budgetStatus(spent, budget, elapsed) {
  if (!budget || budget <= 0) {
    return 'none';
  }
  const usedRatio = spent / budget;
  if (usedRatio > 1) {
    return 'over';
  }
  if (usedRatio >= 0.8 || usedRatio > elapsed + 0.1) {
    return 'warn';
  }
  return 'good';
}

const STATUS_LABELS = {
  good: { text: '順調', icon: 'check' },
  warn: { text: '注意', icon: 'warn' },
  over: { text: '超過', icon: 'over' },
};

/**
 * 状態を「アイコン＋文字」の小さな札にする（色だけで伝えないため）。
 * text を渡すと、「順調」などの代わりにその文字を出す。
 */
function statusChipHtml(status, text) {
  const label = STATUS_LABELS[status];
  if (!label) {
    return '';
  }
  const shownText = text || label.text;
  return '<span class="status-chip ' + status + '">' + iconSvg(label.icon) + escapeHtml(shownText) + '</span>';
}


/* ===========================================================
   6. 自動分類（お店の名前からカテゴリを当てる）
   =========================================================== */

/**
 * 内容（description）からカテゴリを探す。見つからなければ null。
 * 返す形: { category: 'food', sub: '外食' }
 */
function findAutoCategory(description, type) {
  const text = normalizeText(description);
  if (text === '') {
    return null;
  }

  // 1. 自分で覚えさせたルールを先に見る
  const myRules = appState.profile ? appState.profile.rules : []; // 家計簿を読み込む前は、はじめからのルールだけ
  for (const rule of myRules) {
    if (rule.type === type && text.includes(rule.keyword)) {
      return { category: rule.category, sub: rule.sub };
    }
  }

  // 2. はじめから入っているルール（01-categories.js）
  for (const rule of BUILT_IN_RULES) {
    if (rule.type !== type) {
      continue;
    }
    for (const word of rule.words) {
      if (text.includes(normalizeText(word))) {
        return { category: rule.category, sub: rule.sub };
      }
    }
  }
  return null;
}

/**
 * 「このお店はこのカテゴリ」というルールを覚える。
 * すでに同じお店のルールがあれば上書きする。300件をこえたら古いものから消す。
 */
function rememberCategoryRule(description, type, category, sub) {
  const keyword = normalizeText(description);
  if (keyword === '') {
    return;
  }
  const rules = appState.profile.rules.filter((rule) => !(rule.keyword === keyword && rule.type === type));
  rules.unshift({ keyword: keyword, type: type, category: category, sub: sub });
  appState.profile.rules = rules.slice(0, 300);
}


/**
 * ルールの一覧のうち、index 番目を新しい内容に書きかえた「新しい一覧」を返す（元の一覧は変えない）。
 * 同じキーワード・同じ種類の別のルールがあれば、1つにまとめる。
 */
function replaceRuleAt(rules, index, newRule) {
  const replaced = { keyword: normalizeText(newRule.keyword), type: newRule.type, category: newRule.category, sub: newRule.sub };
  const result = [];
  for (let position = 0; position < rules.length; position++) {
    if (position === index) {
      result.push(replaced);
    } else if (!(rules[position].keyword === replaced.keyword && rules[position].type === replaced.type)) {
      result.push(rules[position]);
    }
  }
  return result;
}


/* ===========================================================
   固定費（家賃など）を毎月自動で記録するための計算
   固定費1件の形:
     { id, description, amount, category, sub, account,
       day（毎月の日。31 は月末）, startMonth（"2026-08"）, generatedUntil（ここまで記録した月。まだなら ""）}
   =========================================================== */

/**
 * 「これから記録する月」の一覧を返す（今日までに指定日が来ている月だけ）。
 *   戻り値: [{ month: "2026-08", date: "2026-08-27" }, ...]（古い月から）
 */
function recurringDueList(rule, today) {
  const list = [];
  let month = rule.generatedUntil ? addMonths(rule.generatedUntil, 1) : rule.startMonth;
  if (rule.startMonth && month < rule.startMonth) {
    month = rule.startMonth;
  }
  const lastMonth = today.slice(0, 7);
  for (let count = 0; count < 120 && month <= lastMonth; count++) {
    const date = dayInMonthText(month, Number(rule.day) || 1);
    if (date > today) {
      break; // まだ指定日が来ていない
    }
    list.push({ month: month, date: date });
    month = addMonths(month, 1);
  }
  return list;
}

/** 毎月の自動記録の種類（'expense' 固定費 か 'income' 給料など）。種類のない古い固定費は支出 */
function recurringTypeOf(rule) {
  return rule.type === 'income' ? 'income' : 'expense';
}

/**
 * 記録をコピーして、新しく記録するときのもと（入出金のダイアログの「コピー」）。
 * 内容・金額・カテゴリ・口座・支払い方法などはそのまま、日付は today。
 * 番号（id）・作った時刻・固定費や取り込み・請求の月の印は引きつがない（別の新しい記録にするため）。
 */
function copyForNewRecord(transaction, today) {
  const copy = { ...transaction, date: today };
  for (const key of ['id', 'createdAt', 'recurringId', 'billMonth', 'imported', 'importId', 'manualBill', 'dateFixed', 'paidCard', 'installmentSchedule']) {
    delete copy[key];
  }
  return copy;
}

/** 固定費から、入出金1件を作る（IDは固定費と月で決まるので、別の端末で作っても重ならない） */
function makeRecurringTransaction(rule, month, date) {
  const type = recurringTypeOf(rule);
  const transaction = {
    id: 'rec-' + rule.id + '-' + month,
    date: date,
    type: type,
    amount: Number(rule.amount),
    account: rule.account,
    category: rule.category,
    sub: rule.sub || '',
    description: rule.description,
    memo: type === 'income' ? '毎月の収入（自動で記録）' : '固定費（毎月自動で記録）',
    include: true,
    createdAt: Date.now(),
    recurringId: rule.id,
  };
  return transaction;
}

/** その月に、同じ内容・同じ金額の支出がもう記録されているか（手で先に入れていた分を二重にしないため） */
function hasSimilarTransaction(monthItems, rule, month) {
  for (const item of monthItems) {
    if (item.type !== recurringTypeOf(rule) || item.date.slice(0, 7) !== month) {
      continue;
    }
    if (item.amount === Number(rule.amount) && normalizeText(item.description) === normalizeText(rule.description)) {
      return true;
    }
  }
  return false;
}


/* ===========================================================
   7. 毎月の固定費・サブスクを見つける
   直近4か月のうち3か月以上、同じ内容・ほぼ同じ金額で出ている支出を探す。
   =========================================================== */

function findRecurringPayments(endPeriod) {
  const ranges = [];
  for (let back = 0; back < 4; back++) {
    ranges.push(periodRange(shiftPeriod(endPeriod, -back)));
  }

  // 内容ごとに、どの月に・いくら出ているかを集める
  const groups = new Map();
  for (const transaction of allTransactions) {
    if (transaction.type !== 'expense') {
      continue;
    }
    let rangeIndex = -1;
    for (let index = 0; index < ranges.length; index++) {
      if (transaction.date >= ranges[index].start && transaction.date < ranges[index].end) {
        rangeIndex = index;
      }
    }
    if (rangeIndex === -1) {
      continue;
    }
    const key = normalizeText(transaction.description);
    if (key === '') {
      continue;
    }
    if (!groups.has(key)) {
      groups.set(key, {
        description: transaction.description,
        category: transaction.category,
        sub: transaction.sub,
        months: new Set(),
        amounts: [],
        days: [],
        lastDate: transaction.date,
      });
    }
    const group = groups.get(key);
    group.months.add(rangeIndex);
    group.amounts.push(transaction.amount);
    group.days.push(Number(transaction.date.slice(8, 10)));
    if (transaction.date > group.lastDate) {
      group.lastDate = transaction.date;
    }
  }

  const results = [];
  for (const group of groups.values()) {
    if (group.months.size < 3) {
      continue; // 3か月未満しか出ていない
    }
    if (group.amounts.length > group.months.size * 1.5) {
      continue; // 月に何回も出ている（スーパーなど）は固定費ではない
    }
    const typicalAmount = median(group.amounts);
    let isStable = true;
    for (const amount of group.amounts) {
      if (Math.abs(amount - typicalAmount) > typicalAmount * 0.15) {
        isStable = false;
      }
    }
    const category = CATEGORY_BY_ID[group.category];
    const isFixedCategory = category && category.fixed;
    if (!isStable && !isFixedCategory) {
      continue; // 金額がばらばらなものは除く（光熱費などの固定費カテゴリは残す）
    }
    results.push({
      description: group.description,
      category: group.category,
      sub: group.sub,
      amount: typicalAmount,
      day: Math.round(median(group.days)),
      lastDate: group.lastDate,
    });
  }
  results.sort((a, b) => b.amount - a.amount);
  return results;
}


/* ===========================================================
   8. 入出金の絞り込み（入出金画面で使う）
   =========================================================== */

/**
 * 条件に合う入出金を返す（新しい順）。
 *   filters.account  … 口座のid（空ならすべて）
 *   filters.category … 大項目のid
 *   filters.type     … 'expense' / 'income' / 'transfer'（振替と残高修正）
 *   filters.search   … 内容・メモにふくまれる言葉
 *   filters.date     … 特定の日だけ（"2026-09-14"）。空なら range の期間
 */
function filterTransactions(filters, range) {
  const searchWord = normalizeText(filters.search);
  const results = [];
  for (const transaction of allTransactions) {
    if (filters.date) {
      if (transaction.date !== filters.date) {
        continue;
      }
    } else if (transaction.date < range.start || transaction.date >= range.end) {
      continue;
    }
    if (filters.account && transaction.account !== filters.account && transaction.toAccount !== filters.account) {
      continue;
    }
    if (filters.category && transaction.category !== filters.category) {
      continue;
    }
    if (filters.type === 'transfer') {
      if (transaction.type !== 'transfer' && transaction.type !== 'adjust') {
        continue;
      }
    } else if (filters.type && transaction.type !== filters.type) {
      continue;
    }
    if (searchWord) {
      const target = normalizeText((transaction.description || '') + ' ' + (transaction.memo || ''));
      if (!target.includes(searchWord)) {
        continue;
      }
    }
    results.push(transaction);
  }
  return results;
}

/**
 * 検索の言葉が、見ている月のほかの月にも当たるかを調べる（入出金の画面の「ほかの月」）。
 * 口座・カテゴリ・種類の絞り込みは、そのまま使う。検索の言葉がないとき・日付で絞り込み中は、空の一覧を返す。
 * 返すもの: 見ている期間の外の入出金（新しい順）
 */
function searchOtherMonths(filters, range) {
  if (!normalizeText(filters.search) || filters.date) {
    return [];
  }
  const everything = filterTransactions(filters, { start: '0000-00-00', end: '9999-99-99' });
  return everything.filter((transaction) => transaction.date < range.start || transaction.date >= range.end);
}

/** 入力の候補に出す「よく使う内容」（新しいものから重複なしで） */
function recentDescriptions(limit) {
  const seen = new Set();
  const results = [];
  for (const transaction of allTransactions) {
    const description = (transaction.description || '').trim();
    if (description && !seen.has(description)) {
      seen.add(description);
      results.push(description);
      if (results.length >= limit) {
        break;
      }
    }
  }
  return results;
}
