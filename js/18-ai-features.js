/* ===========================================================
   18-ai-features.js  ―  Claude（AI）を使う機能
   -----------------------------------------------------------
   Claude のアーティファクトとして開いたときだけ使える機能です。
   （ファイルを直接ブラウザで開いたときは、ボタン自体が出ません）

     ・レシートの写真から、日付・お店・金額・カテゴリを読み取る
     ・「Claude と話す」: 月の収支のまとめと、ふつうの言葉での会話

   使うと、見ている人の Claude の利用枠を少し使います（お金は増えません）。
   最初に使うときに「許可しますか？」の確認が出ます。

   【Claude に渡すもの・渡さないもの】（2026-10-27 に利用者と決めた）
     渡す   … 集計した数字（月ごとの収入・支出、カテゴリと中項目の合計、予算、カードの引き落とし予定）
              「数字の点検」で見つかったことの見出し（名前・金額・内容は入れない）
              お店ごとの合計（お店の名前と金額）は、Claude が必要なときに問い合わせたときだけ
     渡さない … メモ・口座の名前・1件ずつの明細。カードは「カード1（JCB）」のように会社名だけ
   【例外】「整理して」のときだけ、記録1件ずつ（日付・金額・カテゴリ。口座とお店は記号）を渡す
           （2026-12-10 に利用者が選んだ。くわしくは 18b-ai-organize.js の先頭）
   =========================================================== */

let sampleFeature = null;     // Claude に質問する機能（使えないときは null）
let canSendImages = false;    // 画像を送れるか
let canUseTools = false;      // Claude がアプリに数字を問い合わせる（ツール）ことができるか

/** アプリ起動時に呼ぶ: Claude の機能が使えるか調べる */
async function connectAiFeatures() {
  if (!window.claude || typeof window.claude.use !== 'function') {
    return;
  }
  try {
    sampleFeature = await window.claude.use('sample');
  } catch (error) {
    sampleFeature = null;
  }
  if (sampleFeature) {
    try {
      const limits = await sampleFeature.limits();
      canSendImages = Boolean(limits && limits.images);
      canUseTools = Boolean(limits && limits.tools);
    } catch (error) {
      canSendImages = false;
      canUseTools = false;
    }
  }
  renderApp(); // ボタンを出すために描き直す
}

/** レシート読み取りが使えるか */
function canReadReceipts() {
  return Boolean(sampleFeature) && canSendImages;
}

/** エラーの種類ごとの、画面に出すことば */
function aiErrorMessage(error) {
  const code = error && error.code;
  const messages = {
    not_granted: 'Claude の利用が許可されませんでした。',
    sampling_disabled: 'このアカウントでは Claude を使えません。',
    rate_limited: '混み合っているか、利用の上限に達しました。少し時間をおいてお試しください。',
    session_expired: 'もう一度サインインしてください。',
    image_rejected: 'この画像は読み取れませんでした。別の写真を選んでください。',
    refused: 'この内容には答えられませんでした。',
    invalid_json: '読み取った結果をうまく解釈できませんでした。もう一度お試しください。',
    empty_completion: '答えが返ってきませんでした。もう一度お試しください。',
    cancelled: '止めました。',
    tools_unavailable: 'この画面では、くわしい数字の問い合わせが使えませんでした。もう一度送ってください。',
    prompt_too_large: '会話が長くなりすぎました。「会話を消す」を押してから聞き直してください。',
  };
  return messages[code] || '通信に失敗しました。もう一度お試しください。';
}

/** 二度と使えない種類のエラーなら、機能を隠す */
function hideAiIfPermanent(error) {
  const permanentCodes = ['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed'];
  if (error && permanentCodes.includes(error.code)) {
    sampleFeature = null;
  }
  if (error && error.code === 'images_unavailable') {
    canSendImages = false;
  }
  if (error && error.code === 'tools_unavailable') {
    canUseTools = false; // 次からは、問い合わせ（ツール）なしで聞く
  }
}


/* ===========================================================
   1. レシートの読み取り
   =========================================================== */

async function readReceiptImage(file) {
  const status = findOne('#receiptStatus');
  const button = findOne('#receiptButton');
  status.textContent = '読み取り中…（10〜40秒ほどかかります）';
  button.disabled = true;

  // カテゴリの一覧を Claude に伝える
  let categoryList = '';
  for (const category of LIVING_EXPENSE_CATEGORIES) {
    categoryList += category.id + ': ' + category.name + '（' + category.subs.join('／') + '）\n';
  }
  const prompt =
    'この画像はお店のレシートまたは領収書です。内容を読み取り、次の形のJSONオブジェクトだけを返してください。\n' +
    '{"date": "YYYY-MM-DD または null", "store": "お店の名前", "total": 支払った合計金額（整数）, "category": "カテゴリID", "sub": "中項目"}\n' +
    '- total は税込の合計金額。お預かりやお釣りの金額ではありません。\n' +
    '- 年が読めないときは ' + new Date().getFullYear() + ' 年とします。\n' +
    '- category と sub は次の一覧から最も近いものを選びます:\n' + categoryList;

  const openCountAtStart = transactionDialog.openCount; // 読み取りを始めたときのダイアログ
  try {
    const result = await sampleFeature.json(prompt, { images: [file] });
    // 結果が届く前にダイアログを閉じた・別の記録を開いたときは、入れない
    if (transactionDialog.openCount !== openCountAtStart || !findOne('#transactionDialog').open) {
      return;
    }
    applyReceiptResult(result);
    status.textContent = '読み取りました。内容を確かめてから保存してください。';
  } catch (error) {
    hideAiIfPermanent(error);
    status.textContent = aiErrorMessage(error);
    if (!canReadReceipts()) {
      findOne('#receiptRow').hidden = true;
    }
  } finally {
    button.disabled = false;
  }
}

/** 読み取った結果を入力欄に入れる（おかしな値は入れない） */
function applyReceiptResult(result) {
  if (!result || typeof result !== 'object') {
    return;
  }
  if (result.date && isValidDateText(String(result.date))) {
    findOne('#transactionDate').value = String(result.date);
  }
  if (result.store) {
    findOne('#transactionDescription').value = String(result.store).slice(0, 60);
  }
  const total = Number(result.total);
  if (Number.isFinite(total) && total > 0) {
    findOne('#transactionAmount').value = String(Math.round(total));
  }
  // カテゴリ（支出のカテゴリだけ受け付ける）
  const category = CATEGORY_BY_ID[result.category];
  if (category && category.type === 'expense') {
    findOne('#transactionForm').elements.transactionType.value = 'expense';
    applyTypeToDialog('expense');
    fillCategorySelect(findOne('#transactionCategory'), 'expense', category.id);
    const sub = category.subs.includes(result.sub) ? result.sub : category.subs[0];
    fillSubcategorySelect(findOne('#transactionSubcategory'), category.id, sub);
    transactionDialog.categoryTouched = true;
  }
  updateAmountHint();
}


/* ===========================================================
   2. Claude と話す（月のまとめと、ふつうの言葉での会話）
   -----------------------------------------------------------
   しくみ:
     ① 利用者が質問を書く（または「○月のまとめ」を押す）
     ② 説明の文（答え方の決まり＋家計簿の数字）と、これまでの会話を Claude に送る
     ③ Claude は、ほかの月の数字やお店ごとの合計が必要なら、アプリに問い合わせる（ツール）
     ④ 答えが少しずつ届くので、画面の吹き出しにそのまま出す
     ⑤ 会話は家計簿のデータ（profile.chat）に保存する（暗号化ロックがオンなら暗号化される）
   =========================================================== */

const CHAT_SEND_LIMIT = 20;   // Claude に送る、これまでの会話の数（古いものは送らない）
const CHAT_SAVE_LIMIT = 30;   // 保存しておく会話の数
const CHAT_TEXT_LIMIT = 2500; // 保存する1つの発言の長さ（文字）
const STORE_LIMIT = 30;       // お店ごとの合計で、多い順に渡す数

let chatController = null;    // 答えを途中で止めるためのもの（答えを待っていないときは null）
let chatDraft = '';           // 入力欄の書きかけ（画面を描き直しても消えないように）
let isChatClearConfirmOpen = false; // 「会話を消す」の確認を出しているか

/** "2026-10" → { year: 2026, month: 10 }。読めなければ null */
function periodFromMonthText(monthText) {
  const match = /^(\d{4})-(\d{1,2})$/.exec(String(monthText || '').trim());
  if (!match) {
    return null;
  }
  const month = Number(match[2]);
  if (month < 1 || month > 12) {
    return null;
  }
  return { year: Number(match[1]), month: month };
}

/** { year, month } → "2026-10" */
function monthTextOfPeriod(period) {
  return period.year + '-' + pad2(period.month);
}

/** その期間に、記録（入出金）が1件でもあるか（記録をつけ始める前の月を「0円」と言わないため） */
function periodHasRecords(period) {
  const range = periodRange(period);
  return allTransactions.some((transaction) => transaction.date >= range.start && transaction.date < range.end);
}

/**
 * Claude に渡す、ある月の数字（集計した数字だけ。お店の名前・メモ・口座の名前は入れない）。
 */
function monthFactsForAi(period) {
  const summary = summarizePeriod(period);
  const previous = summarizePeriod(shiftPeriod(period, -1));
  const budgets = appState.profile.budgets || {};

  // カテゴリごとの合計（多い順）。中項目ごとの合計もつける
  function categoryList(categories) {
    const list = [];
    for (const category of categories) {
      const bucket = summary.categories[category.id];
      if (!bucket) {
        continue;
      }
      const before = previous.categories[category.id] ? previous.categories[category.id].total : 0;
      list.push({ category: category.name, total: bucket.total, lastMonth: before, subs: { ...bucket.subs } });
    }
    list.sort((a, b) => b.total - a.total);
    return list;
  }

  // 予算（決めているカテゴリだけ）
  const budgetList = [];
  for (const category of LIVING_EXPENSE_CATEGORIES) {
    const budget = Number(budgets[category.id]) || 0;
    if (budget === 0) {
      continue;
    }
    const used = summary.categories[category.id] ? summary.categories[category.id].total : 0;
    budgetList.push({ category: category.name, budget: budget, used: used });
  }

  return {
    month: monthTextOfPeriod(period),
    title: periodTitle(period),
    range: periodRangeText(period),
    elapsedPercent: Math.round(elapsedRatio(period) * 100),
    income: summary.income,
    spending: summary.spending,
    balance: summary.income - summary.spending,
    investmentGainLoss: summary.tradeNet,
    lastMonth: { income: previous.income, spending: previous.spending, hasRecords: periodHasRecords(shiftPeriod(period, -1)) },
    expenseByCategory: categoryList(EXPENSE_CATEGORIES),
    incomeByCategory: categoryList(INCOME_CATEGORIES),
    budgets: budgetList,
    savingsGoal: Number(appState.profile.settings.savingsGoal) || 0,
  };
}

/** Claude に渡す、count か月分の収入・支出・収支の流れ（古い順） */
function monthsOverviewForAi(endPeriod, count) {
  const rows = [];
  for (let back = count - 1; back >= 0; back--) {
    const period = shiftPeriod(endPeriod, -back);
    const summary = summarizePeriod(period);
    rows.push({
      month: monthTextOfPeriod(period),
      hasRecords: periodHasRecords(period),
      income: summary.income,
      spending: summary.spending,
      balance: summary.income - summary.spending,
    });
  }
  return rows;
}

const AI_BILL_LIMIT = 24; // カードの予定を1回ずつ書く回数（これより多い分は「ほか○回 ○円」にまとめる）

/**
 * Claude に渡す、カードの引き落とし予定。カードの名前は出さず「カード1（JCB）」のように会社名だけ。
 * 予定は全部（AI_BILL_LIMIT 回より多い分はまとめて）出し、1回ずつの金額を足すと upcomingTotal になるようにする。
 *   today … 今日の日付（省略すると本当の今日。テストでは決めて渡す）
 */
function cardBillsForAi(today) {
  const result = [];
  const cards = cardAccounts();
  const sumOf = (bills, key) => bills.reduce((total, bill) => total + bill[key], 0);
  for (let index = 0; index < cards.length; index++) {
    const summary = cardSummary(cards[index], today);
    const upcoming = summary.upcomingBills;
    const shown = upcoming.slice(0, AI_BILL_LIMIT);
    const rest = upcoming.slice(AI_BILL_LIMIT);
    const minusBills = summary.bills.filter((bill) => !bill.paid && bill.total < 0);
    result.push({
      card: 'カード' + (index + 1) + '（' + summary.settings.company.name + '）',
      upcomingBills: shown.map((bill) => ({ payDate: bill.payDate, total: bill.total, fee: bill.fee })),
      moreBills: rest.length > 0 ? { count: rest.length, total: sumOf(rest, 'total') } : null,
      upcomingCount: upcoming.length,
      upcomingTotal: sumOf(upcoming, 'total'),
      upcomingFee: sumOf(upcoming, 'fee'),
      overdue: summary.overdueBills.length > 0 ? { count: summary.overdueBills.length, total: sumOf(summary.overdueBills, 'total') } : null,
      minusTotal: sumOf(minusBills, 'total'),
    });
  }
  return result;
}

/** 「数字の点検」で見つかったことの見出しだけ（名前・金額・内容は入れない）。Claude に「数字がずれているかも」と伝えるため */
function numberCheckTitlesForAi(today) {
  if (!appState.profile) {
    return [];
  }
  return findNumberProblems(today).problems.map((problem) => problem.title);
}

/**
 * 文の中に入っている口座の名前を隠す（カードは「カード1（JCB）」、ほかは「（口座）」に置きかえる）。
 * カードの手数料の記録のように、内容に口座の名前が自動で入ることがあるため。長い名前から順に置きかえる。
 */
function maskAccountNames(text) {
  const replacements = [];
  const cards = cardAccounts();
  for (const account of appState.profile.accounts) {
    if (!account.name) {
      continue;
    }
    const cardIndex = cards.indexOf(account);
    const label = cardIndex >= 0 ? 'カード' + (cardIndex + 1) + '（' + cardSettings(account).company.name + '）' : '（口座）';
    replacements.push({ name: account.name, label: label });
  }
  replacements.sort((a, b) => b.name.length - a.name.length);
  let masked = String(text || '');
  for (const replacement of replacements) {
    masked = masked.split(replacement.name).join(replacement.label);
  }
  return masked;
}

/**
 * Claude に渡す、ある月のお店ごとの支出の合計（多い順に STORE_LIMIT 件）。
 * Claude が「お店ごと」を知りたいときに問い合わせたときだけ使う（利用者の許可ずみ）。
 *   categoryName … '食費' のようにカテゴリの名前でしぼる（'' ならすべて）
 * お店の名前は入出金の「内容」。メモは入れない。内容に口座の名前が入っていたら隠す。仮の支出（支払い予定の手入力）は入れない。
 */
function storeTotalsForAi(period, categoryName) {
  const range = periodRange(period);
  const groups = new Map();
  for (const transaction of allTransactions) {
    if (transaction.type !== 'expense' || transaction.manualBill || !isCounted(transaction)) {
      continue;
    }
    if (transaction.date < range.start || transaction.date >= range.end) {
      continue;
    }
    const category = CATEGORY_BY_ID[transaction.category || 'other'];
    if (categoryName && (!category || category.name !== categoryName)) {
      continue;
    }
    const storeName = maskAccountNames(transaction.description) || '（内容なし）'; // 口座の名前は隠す
    const key = normalizeText(storeName);
    if (!groups.has(key)) {
      groups.set(key, { store: storeName, total: 0, count: 0 });
    }
    const group = groups.get(key);
    group.total = group.total + transaction.amount;
    group.count = group.count + 1;
  }
  return [...groups.values()].sort((a, b) => b.total - a.total).slice(0, STORE_LIMIT);
}

/**
 * ホーム画面のアプリ用: Claude のアプリに貼って相談するための「まとめの文」。
 * アプリは外と通信しないので、利用者がこの文をコピーして、自分で Claude に貼る。
 * 入れるもの・入れないものは、「Claude と話す」と同じ（お店ごとの合計は入れる。メモ・口座の名前は入れない）。
 */
function claudeSummaryText(period, today) {
  const facts = monthFactsForAi(period);
  const yen = (amount) => formatNumber(amount) + '円';
  const signedYen = (amount) => (amount > 0 ? '+' : '') + formatNumber(amount) + '円';
  const lines = [];

  lines.push('【まめ帳の家計のまとめ】' + facts.title + '（' + facts.range + '。期間の' + facts.elapsedPercent + '%が過ぎたところ）');
  lines.push('次の家計簿のデータをもとに、やさしい日本語で家計の相談にのってください。数字を作らず、分からないことは分からないと言ってください。投資・保険の具体的なおすすめはしないでください。');
  lines.push('');
  lines.push('■ ' + facts.title + 'の収支');
  if (facts.lastMonth.hasRecords) {
    lines.push('収入 ' + yen(facts.income) + '（先月 ' + yen(facts.lastMonth.income) + '）');
    lines.push('支出 ' + yen(facts.spending) + '（先月 ' + yen(facts.lastMonth.spending) + '）');
  } else {
    lines.push('収入 ' + yen(facts.income) + '（先月は記録なし）');
    lines.push('支出 ' + yen(facts.spending) + '（先月は記録なし）');
  }
  lines.push('収支 ' + signedYen(facts.balance));
  if (facts.investmentGainLoss !== 0) {
    lines.push('株などの損益 ' + signedYen(facts.investmentGainLoss));
  }

  lines.push('');
  lines.push('■ 支出のカテゴリ別' + (facts.lastMonth.hasRecords ? '（かっこの中は先月）' : ''));
  for (const row of facts.expenseByCategory) {
    const subs = Object.entries(row.subs).sort((a, b) => b[1] - a[1]).map((entry) => entry[0] + ' ' + yen(entry[1])).join(' / ');
    lines.push('・' + row.category + ' ' + yen(row.total) + (facts.lastMonth.hasRecords ? '（' + yen(row.lastMonth) + '）' : '') + ': ' + subs);
  }
  if (facts.incomeByCategory.length > 0) {
    lines.push('');
    lines.push('■ 収入のカテゴリ別');
    for (const row of facts.incomeByCategory) {
      lines.push('・' + row.category + ' ' + yen(row.total));
    }
  }
  if (facts.budgets.length > 0) {
    lines.push('');
    lines.push('■ 予算');
    for (const row of facts.budgets) {
      lines.push('・' + row.category + ': 予算 ' + yen(row.budget) + ' / 使った額 ' + yen(row.used));
    }
  }
  if (facts.savingsGoal > 0) {
    lines.push('毎月の貯金目標 ' + yen(facts.savingsGoal));
  }

  lines.push('');
  lines.push('■ 直近12か月（月: 収入 / 支出 / 収支）');
  // 記録をつけ始める前の月は「0円」と書かず、まとめて「記録なし」と書く（収入が0円だったと読みちがえないように）
  const months = monthsOverviewForAi(period, 12);
  let firstRecorded = months.findIndex((row) => row.hasRecords);
  if (firstRecorded < 0) {
    lines.push('記録なし');
    firstRecorded = months.length;
  } else if (firstRecorded > 0) {
    lines.push('（' + months[firstRecorded].month + ' より前は記録なし）');
  }
  for (const row of months.slice(firstRecorded)) {
    if (row.hasRecords) {
      lines.push(row.month + ': ' + yen(row.income) + ' / ' + yen(row.spending) + ' / ' + signedYen(row.balance));
    } else {
      lines.push(row.month + ': 記録なし');
    }
  }

  const cards = cardBillsForAi(today);
  if (cards.length > 0) {
    lines.push('');
    lines.push('■ カードの引き落とし予定（金額は手数料こみ）');
    for (const card of cards) {
      if (card.upcomingCount === 0) {
        lines.push('・' + card.card + ': 予定なし');
      } else {
        let text = card.upcomingBills.map((bill) => formatShortDate(bill.payDate) + ' ' + yen(bill.total) + (bill.fee > 0 ? '（うち手数料 ' + yen(bill.fee) + '）' : '')).join('、');
        if (card.moreBills) {
          text = text + '、ほか ' + card.moreBills.count + '回 ' + yen(card.moreBills.total);
        }
        text = text + '（全' + card.upcomingCount + '回）。これから払う合計 ' + yen(card.upcomingTotal) + (card.upcomingFee > 0 ? '（うち手数料 ' + yen(card.upcomingFee) + '）' : '');
        lines.push('・' + card.card + ': ' + text);
      }
      if (card.overdue) {
        lines.push('  支払日を過ぎて、まだ記録していない引き落とし ' + card.overdue.count + '回 ' + yen(card.overdue.total) + '（上の合計には入っていない）');
      }
      if (card.minusTotal < 0) {
        lines.push('  マイナスの請求（返金など） ' + yen(card.minusTotal) + '（上の合計には入っていない）');
      }
    }
  }

  // 数字の点検で気になることがあれば、見出しだけ伝える（名前・金額・内容は入れない）
  const checkTitles = numberCheckTitlesForAi(today);
  if (checkTitles.length > 0) {
    lines.push('');
    lines.push('■ アプリの「数字の点検」で見つかったこと（このため、上の数字がずれているかもしれません）');
    for (const title of checkTitles) {
      lines.push('・' + title);
    }
  }

  const stores = storeTotalsForAi(period, '');
  if (stores.length > 0) {
    lines.push('');
    lines.push('■ お店ごとの支出（多い順' + stores.length + '件）');
    for (const store of stores) {
      lines.push('・' + store.store + ' ' + yen(store.total) + '（' + store.count + '回）');
    }
  }
  return lines.join('\n');
}

/** 「Claude 用のまとめをコピー」: まとめの文を表示して、コピーできるようにする（貼る前に中身を見て、消したいところは消せる） */
function openClaudeSummary() {
  findOne('#textDialogTitle').textContent = 'Claude 用のまとめ';
  findOne('#textDialogHint').textContent = 'コピーして Claude のアプリに貼ると相談できます。見せたくないところは、ここで消せます（メモ・口座の名前は入っていません）';
  const area = findOne('#textDialogContent');
  area.readOnly = false; // まとめは、貼る前に消したり直したりできる
  area.value = claudeSummaryText(appState.period);
  findOne('#textDialog').showModal();
}

/** Claude への説明の文（答え方の決まりと、今の家計簿の数字） */
function chatInstructions() {
  const period = appState.period;
  const data = {
    today: todayText(),
    monthStartsOn: getStartDay() + '日',
    viewingMonth: monthFactsForAi(period),
    last12Months: monthsOverviewForAi(period, 12),
    cardBills: cardBillsForAi(),
    numberCheck: numberCheckTitlesForAi(), // 数字の点検で見つかったことの見出し（あれば、数字がずれているかもしれない）
  };
  return 'あなたは家計簿アプリ「まめ帳」の中で、利用者の家計の相談にのるアシスタントです。\n' +
    '答え方の決まり:\n' +
    '- 日本語で、やさしく短く答える。初めての人にも分かる言葉で。むずかしい言葉は言いかえる。\n' +
    '- 下の「家計簿のデータ」と、ツールで調べた数字だけをもとに答える。分からないことは分からないと言い、数字を作らない。\n' +
    '- マークダウンは使わない（# の見出し・表・** の強調は使わない）。箇条書きは「・」で。\n' +
    '- 金額は「12,345円」のように書く。責めない口調で。\n' +
    '- 投資・金融商品・保険の具体的なおすすめはしない。税金や法律は一般的な話にとどめる。\n' +
    '- numberCheck に何か入っていたら、記録が二重などで数字がずれているかもしれないことを一言そえ、「整理して」と送ると Claude が直せることを伝える。\n' +
    '- 記録を直してほしい（二重を消す・カテゴリを直すなど）と言われたら、この会話では直せないので、「整理して」と送ると直せることを伝える。\n' +
    (canUseTools ? '- ほかの月の詳しい数字は get_month、お店ごとの支出は get_store_totals で調べられる。必要なときだけ使う。\n' : '- お店ごとの支出は分からない（聞かれたら、カテゴリの数字で答えられる範囲で答える）。\n') +
    '\n家計簿のデータ（JSON。金額は円）:\n' + JSON.stringify(data);
}

/** Claude に送る会話を作る: 説明の文（user）＋ 直近 CHAT_SEND_LIMIT 件の会話。最後は利用者の発言 */
function chatTurnsForClaude(instructions, messages) {
  const recent = messages.slice(-CHAT_SEND_LIMIT);
  const turns = [{ role: 'user', content: instructions }];
  for (const message of recent) {
    if (message.text) {
      turns.push({ role: message.role === 'assistant' ? 'assistant' : 'user', content: message.text });
    }
  }
  return turns;
}

/** 保存する会話を、決まった数と長さにおさめる（保存するデータが大きくなりすぎないように） */
function trimSavedChat(messages) {
  return messages.slice(-CHAT_SAVE_LIMIT).map((message) => ({ ...message, text: String(message.text || '').slice(0, CHAT_TEXT_LIMIT) }));
}

/** Claude がアプリに問い合わせられること（ツール）。返すのは集計した数字だけ */
function chatTools() {
  return [
    {
      name: 'get_month',
      description: 'ある月の収入・支出・カテゴリと中項目ごとの合計・予算を返す。家計簿のデータに無い月を知りたいときに使う。',
      inputSchema: { type: 'object', properties: { month: { type: 'string', description: '"2026-10" の形' } }, required: ['month'] },
      execute: (input) => {
        const period = periodFromMonthText(input.month);
        if (!period) {
          throw new Error('month は "2026-10" の形で指定してください');
        }
        return monthFactsForAi(period);
      },
    },
    {
      name: 'get_store_totals',
      description: 'ある月の、お店（入出金の内容）ごとの支出の合計と回数を、多い順に最大30件返す。カテゴリの名前（例: 食費）でしぼれる。',
      inputSchema: { type: 'object', properties: { month: { type: 'string', description: '"2026-10" の形' }, category: { type: 'string', description: 'カテゴリの名前（例: 食費）。しぼらないなら空' } }, required: ['month'] },
      execute: (input) => {
        const period = periodFromMonthText(input.month);
        if (!period) {
          throw new Error('month は "2026-10" の形で指定してください');
        }
        return storeTotalsForAi(period, String(input.category || ''));
      },
    },
  ];
}

/** 家計簿画面に出す「Claude と話す」のカード */
function aiChatCardHtml() {
  let html = '<section class="card span-12" id="aiChatCard">';

  // Claude 版でないとき（ホーム画面のアプリ・ブラウザ）: アプリからは Claude に送れない（送るには有料の鍵が要る）ので、
  // まとめの文をコピーして、利用者が自分で Claude のアプリに貼る。何が入るかは「？」の中
  if (!sampleFeature) {
    html += '<div class="card-head"><h2>Claude と話す</h2>' + tipButtonHtml('tip-claude-summary') +
      tipTextHtml('tip-claude-summary', '入るもの: 収入・支出、カテゴリと中項目、予算、直近12か月、カードの引き落とし予定、お店ごとの合計。入らないもの: メモ・口座の名前。' +
        'コピーする前に中身を見て、消したいところは消せます。このアプリから外へは何も送りません（お金もかかりません）。') + '</div>';
    html += '<p>' + periodShortTitle(appState.period) + 'のまとめをコピーして、Claude のアプリに貼ると相談できます</p>';
    html += '<div class="row-gap" style="margin-top:10px"><button type="button" class="btn primary" data-action="open-claude-summary">Claude 用のまとめをコピー</button></div>';
    // 二重などの整理も、コピーして貼るやり方でできる（18b-ai-organize.js）
    html += '<div class="organize-copy"><div class="card-head"><h3>Claude に整理してもらう</h3>' + tipButtonHtml('tip-organize-copy') +
      tipTextHtml('tip-organize-copy', '①「整理用の文をコピー」を押して、Claude のアプリに貼る ②Claude の答えをコピーして、「Claude の答えを貼る」に貼る。' +
        '二重の記録・カードへの支払いの入れ方・マイナスの金額・未分類を、確認なしで直します。「元に戻す」で戻せます。' +
        '文に入るのは記録1件ずつの日付・金額・カテゴリだけです（口座とお店は記号。メモは入りません）。') + '</div>';
    html += '<p>二重の記録などを、Claude に直してもらえます</p>';
    html += '<div class="row-gap" style="margin-top:10px"><button type="button" class="btn" data-action="organize-copy-open">整理用の文をコピー</button>' +
      '<button type="button" class="btn" data-action="organize-paste-open">Claude の答えを貼る</button></div>';
    html += organizeResultHtml();
    html += '</div>';
    html += '</section>';
    return html;
  }
  // Claude 版: 何を渡すかは「？」の中
  html += '<div class="card-head"><h2>Claude と話す</h2>' + tipButtonHtml('tip-claude-chat') +
    tipTextHtml('tip-claude-chat', 'Claude には集計した数字と、聞かれたときはお店ごとの合計を渡します（メモ・口座の名前は渡しません）。' +
      '「整理して」のときだけ、記録1件ずつ（日付・金額・カテゴリ。口座とお店は記号）を渡し、二重の記録などを確認なしで直します。「元に戻す」で戻せます。' +
      '会話は家計簿と一緒に保存されます。見ている人の Claude の利用枠を使います。') + '</div>';

  const messages = appState.profile.chat || [];
  const running = chatController !== null;
  html += '<div class="chat-log" id="chatLog" aria-live="polite">';
  if (messages.length === 0) {
    html += '<p class="hint">たとえば「先月より食費は増えた？」「12月のカードの引き落としはいくら？」「固定費を減らすなら何から？」のように聞けます。</p>';
  }
  for (const message of messages) {
    html += chatBubbleHtml(message.role, message.text);
  }
  html += '</div>';
  html += organizeResultHtml(); // 「整理して」の結果と「元に戻す」（18b）

  // すぐ聞けるボタン（「整理して」は 18b の isOrganizeRequest で、整理のお願いとして受ける）
  const monthName = periodShortTitle(appState.period);
  html += '<div class="row-gap chat-quick">' +
    '<button type="button" class="btn small" data-action="chat-ask" data-text="' + escapeHtml(monthName + 'の収支をまとめて。良かった点・気になる点・来月できることを教えて。') + '"' + (running ? ' disabled' : '') + '>' + monthName + 'のまとめ</button>' +
    '<button type="button" class="btn small" data-action="chat-ask" data-text="' + escapeHtml(monthName + 'は、先月とくらべて何が変わった？') + '"' + (running ? ' disabled' : '') + '>先月とくらべて</button>' +
    '<button type="button" class="btn small" data-action="chat-ask" data-text="' + escapeHtml('むりなく節約するなら、どこから手をつけるといい？') + '"' + (running ? ' disabled' : '') + '>節約のヒント</button>' +
    '<button type="button" class="btn small" data-action="chat-ask" data-text="家計簿を整理して"' + (running ? ' disabled' : '') + '>整理して</button>' +
    '</div>';

  // 入力欄
  html += '<div class="chat-input">' +
    '<textarea id="chatInput" rows="2" placeholder="ここに質問を書く" aria-label="Claude への質問">' + escapeHtml(chatDraft) + '</textarea>' +
    (running
      ? '<button type="button" class="btn" data-action="chat-stop">止める</button>'
      : '<button type="button" class="btn primary" data-action="chat-send">送る</button>') +
    '</div>';

  if (messages.length > 0 && !running) {
    if (isChatClearConfirmOpen) {
      html += confirmBoxHtml('これまでの会話をすべて消します。家計簿の記録は消えません。', '会話を消す', 'chat-clear-yes', 'chat-clear-no');
    } else {
      html += '<div class="row-gap"><button type="button" class="btn small ghost danger-text" data-action="chat-clear">会話を消す</button></div>';
    }
  }
  html += '</section>';
  return html;
}

/** 吹き出し1つ分 */
function chatBubbleHtml(role, text) {
  const who = role === 'assistant' ? 'Claude' : 'あなた';
  return '<div class="chat-bubble ' + (role === 'assistant' ? 'from-claude' : 'from-me') + '"><span class="chat-who">' + who + '</span>' +
    '<div class="chat-text">' + escapeHtml(text) + '</div></div>';
}

/** 入力欄の書きかけを覚える（家計簿画面を描いたあとに呼ぶ） */
function setupChatInput() {
  const input = findOne('#chatInput');
  if (!input) {
    return;
  }
  input.addEventListener('input', () => {
    chatDraft = input.value;
  });
  // パソコン: Ctrl+Enter（Mac は ⌘+Enter）で送る。ふつうの Enter は改行
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      sendChatFromInput();
    }
  });
}

/** ホームの「Claude に聞く」: 家計簿画面の「Claude と話す」へ移って、入力欄を出す */
function goToChat() {
  goToScreen('report');
  requestAnimationFrame(() => {
    const card = findOne('#aiChatCard');
    if (card) {
      card.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }
  });
}

/** 入力欄の文を送る */
function sendChatFromInput() {
  const input = findOne('#chatInput');
  const text = input ? input.value.trim() : '';
  if (text === '') {
    showToast('質問を書いてください');
    return;
  }
  chatDraft = '';
  askClaude(text);
}

/** Claude に聞く（入力欄からも、「○月のまとめ」などのボタンからも、ここを通る） */
async function askClaude(text) {
  if (!sampleFeature || chatController) {
    return;
  }
  // 「整理して」などは、記録を直すお願い（18b-ai-organize.js）
  if (isOrganizeRequest(text)) {
    organizeWithClaude(text);
    return;
  }
  const profile = appState.profile;
  profile.chat = trimSavedChat([...(profile.chat || []), { role: 'user', text: text, at: todayText() }]);
  chatController = new AbortController();
  isChatClearConfirmOpen = false;
  renderApp();

  // 答えを入れる吹き出しを先に出しておき、届いた分から書きかえる
  const log = findOne('#chatLog');
  let answerText = null;
  if (log) {
    log.insertAdjacentHTML('beforeend', chatBubbleHtml('assistant', '考えています…（10〜60秒ほど）'));
    answerText = log.lastElementChild.querySelector('.chat-text');
    answerText.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }

  let answer = '';
  try {
    const options = {
      signal: chatController.signal,
      cache: false,
      onText: (update) => {
        answer = update.text;
        if (answerText) {
          answerText.textContent = update.text;
        }
      },
    };
    if (canUseTools) {
      options.tools = chatTools();
      delete options.cache; // ツールを使うときは cache を渡さない決まり
    }
    const result = await sampleFeature(chatTurnsForClaude(chatInstructions(), profile.chat), options);
    answer = result.text + (result.truncated ? '\n（途中で切れました。短く聞き直してください）' : '');
  } catch (error) {
    hideAiIfPermanent(error);
    answer = (error && error.text ? error.text + '\n\n' : '') + aiErrorMessage(error);
  } finally {
    chatController = null;
  }
  profile.chat = trimSavedChat([...profile.chat, { role: 'assistant', text: answer, at: todayText() }]);
  saveProfile(); // 会話を保存して、画面を描き直す（サンプル表示中は保存されない）
}

/** 「止める」 */
function stopClaude() {
  if (chatController) {
    chatController.abort();
  }
}

/** 「会話を消す」の確認で「会話を消す」を押したとき */
function clearChatConfirmed() {
  isChatClearConfirmOpen = false;
  appState.profile.chat = [];
  saveProfile();
  showToast('会話を消しました');
}
