/* ===========================================================
   18b-ai-organize.js  ―  Claude が家計簿を整理する（Claude 版だけ）
   -----------------------------------------------------------
   「Claude と話す」で「整理して」と送る（または「整理して」のボタンを押す）と動きます。

   しくみ:
     ① 記録を、名前を入れない形の文にする（buildOrganizeRequest）
          口座 … 「A1」「A2」の記号（種類・締め日・支払日は渡す）
          お店 … 「店ab12cd」の記号（同じお店は同じ記号。記号から名前はもどせない）
          メモ … 渡さない
        アプリが見つけた「二重かも」「入れ方がちがうかも」の候補もそえる
     ② Claude が、直し方の一覧（JSON）を返す
     ③ アプリが1つずつ確かめる（planOrganizeActions）
          番号がない・送ったあとに変わった記録・アプリが作った記録の書きかえ・金額を変えるもの などは直さない
     ④ 確認を出さずに直す（applyOrganizePlans）。直す前の形を profile.organize に覚える
        （家計簿と一緒に保存する。暗号化ロックがオンなら暗号化される）
     ⑤ 「元に戻す」で、直す前に戻す（undoOrganizeChanges）。そのあと自分で直した記録は、そのままにする

   【2026-12-10 に利用者と決めたこと】
     ・「整理して」のときだけ、記録1件ずつ（日付・種類・金額・カテゴリ・記号）を Claude に渡してよい。
       口座の名前・お店の名前・メモは渡さない（「店○○は食費に」のように利用者が書いたことばは、そのまま渡す）。
     ・確認を出さずに直す（消すものも）。そのかわり、直したものの一覧と「元に戻す」を必ず出す。
   =========================================================== */

const ORGANIZE_MAX_ACTIONS = 60;      // 1回の整理で直す、いちばん多い数（多いと、元に戻すための記録が大きくなる）
const ORGANIZE_LOG_BYTES = 60000;     // 元に戻すために覚える形の大きさの上限（バイト。設定と一緒に保存するので、Claude 版の保存の上限 256KB をこえないように）
const ORGANIZE_RECORD_BYTES = 170000; // Claude に渡す記録の大きさの上限（バイト。Claude に渡せるのは全部で 256KB まで）
const ORGANIZE_HINT_LIMIT = 120;      // 「二重かも」などの候補を、種類ごとに渡すいちばん多い数
const ORGANIZE_NEAR_DAYS = 3;         // 手入力と取り込みを「同じ買い物かも」とみる、日付のずれ（日）
const ORGANIZE_WORDS = /整理|直して|なおして|消して|けして|削除/; // 「整理して」として受けることば
const NOT_ORGANIZE_WORDS = /会話|チャット|予算|目標|設定|パスフレーズ|ロック|口座/; // 記録の整理ではないお願い（「会話を消して」など。整理は記録しか直さない）
const UNSORTED_SUBS = ['未分類', '雑費', '使途不明金', '']; // 「まだ分けていない」とみなす中項目
const ORGANIZE_TYPE_WORDS = { expense: '支出', income: '収入', transfer: '振替', adjust: '残高修正' };


/* ===========================================================
   1. Claude に渡す文を作る（名前を入れない）
   =========================================================== */

/**
 * 「Claude と話す」に書いた文が、整理のお願いか。
 * 「整理して」「二重を消して」などのことばがあり、質問（？）でなく、短い文なら整理のお願いとみる。
 * 「会話を消して」「予算を直して」のような、記録のことでないお願いは、ふつうの会話にする（確認なしで記録を直すので、取りちがえない）。
 */
function isOrganizeRequest(text) {
  const plain = String(text || '');
  return ORGANIZE_WORDS.test(plain) && !NOT_ORGANIZE_WORDS.test(plain) && !/[?？]/.test(plain) && plain.length <= 80;
}

/** 口座の記号（A1・A2…。名前のかわり）。返す形: Map（口座の id → 記号） */
function organizeAccountCodes(accounts) {
  const codes = new Map();
  for (let index = 0; index < accounts.length; index++) {
    codes.set(accounts[index].id, 'A' + (index + 1));
  }
  return codes;
}

/** 取り込みの番号（同じ取り込みで入った記録は同じ番号。古い取り込みから 1・2…）。返す形: Map（importId → 番号） */
function organizeImportNumbers(transactions) {
  const firstTime = new Map();
  for (const transaction of transactions) {
    if (!transaction.importId) {
      continue;
    }
    const created = Number(transaction.createdAt) || 0;
    if (!firstTime.has(transaction.importId) || created < firstTime.get(transaction.importId)) {
      firstTime.set(transaction.importId, created);
    }
  }
  const ordered = [...firstTime.keys()].sort((a, b) => firstTime.get(a) - firstTime.get(b));
  const numbers = new Map();
  for (let index = 0; index < ordered.length; index++) {
    numbers.set(ordered[index], index + 1);
  }
  return numbers;
}

/** まだ分けていない記録か（カテゴリがない・「その他」の未分類・雑費など） */
function isUnsortedRecord(transaction) {
  if (transaction.type !== 'expense' && transaction.type !== 'income') {
    return false;
  }
  if (!transaction.category || !CATEGORY_BY_ID[transaction.category]) {
    return true;
  }
  if (transaction.category === 'other' || transaction.category === 'otherIn') {
    return UNSORTED_SUBS.includes(transaction.sub || '');
  }
  return false;
}

/** アプリが作った記録か（カードの「仮」・引き落とし・手数料）。これは消すだけにして、書きかえない */
function isAppMadeRecord(transaction) {
  return Boolean(transaction.manualBill || transaction.billMonth || transaction.paidCard);
}

/** 記録の「内容」の欄（お店は記号。アプリが作った記録は、何の記録かを書く） */
function organizeContentWord(transaction) {
  if (transaction.manualBill) {
    return '仮(' + transaction.billMonth + '払い)';
  }
  if (transaction.billMonth && transaction.type === 'transfer') {
    return 'カード引落(' + transaction.billMonth + '請求)';
  }
  if (transaction.billMonth && transaction.paidCard) {
    return 'カード手数料(' + transaction.billMonth + '請求)';
  }
  const text = normalizeText(transaction.description);
  return text === '' ? '-' : '店' + shortFingerprint(text);
}

/** 記録の「印」の欄（取り込み・毎月・合計に入れない・支払い方法・アプリの自動分類） */
function organizeMarks(transaction, importNumbers) {
  const marks = [];
  if (transaction.importId) {
    marks.push('取込' + (importNumbers.get(transaction.importId) || '?'));
  }
  if (transaction.recurringId) {
    marks.push('毎月');
  }
  if (transaction.include === false) {
    marks.push('集計外');
  }
  if (transaction.type === 'expense' && transaction.payMethod && transaction.payMethod !== 'once' && PAYMENT_METHODS[transaction.payMethod]) {
    let word = PAYMENT_METHODS[transaction.payMethod].short;
    if (transaction.payMethod === 'installment') {
      word += (Number(transaction.installments) || 3) + '回';
    }
    if (transaction.payMethod === 'skip') {
      word += (Number(transaction.skipMonths) || 1) + 'か月';
    }
    marks.push(word);
  }
  if (transaction.type === 'expense' && !isAppMadeRecord(transaction) && looksLikePaymentText(transaction.description)) {
    marks.push('引落の言葉');
  }
  if (isUnsortedRecord(transaction) && !isAppMadeRecord(transaction)) {
    const auto = findAutoCategory(transaction.description, transaction.type);
    if (auto && CATEGORY_BY_ID[auto.category] && auto.category !== transaction.category) {
      marks.push('自動:' + auto.category + '/' + (auto.sub || ''));
    }
  }
  return marks;
}

/** 記録1件の行。番号|日付|種類|金額|口座（振替は 元>先）|カテゴリ/中項目|内容|印 */
function organizeRecordLine(ref, transaction, codes, importNumbers) {
  const from = codes.get(transaction.account) || '?';
  const accountText = transaction.type === 'transfer' ? from + '>' + (codes.get(transaction.toAccount) || '?') : from;
  const categoryText = transaction.category ? transaction.category + '/' + (transaction.sub || '') : '-';
  return [ref, transaction.date, transaction.type, transaction.amount, accountText, categoryText,
    organizeContentWord(transaction), organizeMarks(transaction, importNumbers).join(',')].join('|');
}

/** 文字の大きさ（バイト。日本語は1文字3バイト） */
function utf8Size(text) {
  return new TextEncoder().encode(text).length;
}

/**
 * 渡す記録を選ぶ: 新しい月から順に、大きさの上限まで（月の途中では切らない）。
 * 同じ id の写しは1つだけにする。返す形: 古い順の記録の一覧
 */
function chooseOrganizeRecords(codes, importNumbers) {
  const seen = new Set();
  const groups = []; // [{ month, items }]（allTransactions は新しい順なので、月も新しい順に並ぶ）
  for (const transaction of allTransactions) {
    if (seen.has(transaction.id)) {
      continue;
    }
    seen.add(transaction.id);
    const month = monthOfDate(transaction.date);
    if (groups.length === 0 || groups[groups.length - 1].month !== month) {
      groups.push({ month: month, items: [] });
    }
    groups[groups.length - 1].items.push(transaction);
  }
  const chosen = [];
  let used = 0;
  for (const group of groups) {
    let size = 0;
    for (const transaction of group.items) {
      size += utf8Size(organizeRecordLine('r0000', transaction, codes, importNumbers)) + 1;
    }
    if (chosen.length > 0 && used + size > ORGANIZE_RECORD_BYTES) {
      break;
    }
    used += size;
    for (const transaction of group.items) {
      chosen.push(transaction);
    }
  }
  chosen.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0)));
  return chosen;
}

/**
 * 利用者のことばに出てくるお店を、記号で教える（「セブンは食費に」と書かれたら、「セブン」をふくむお店の記号）。
 * お店の名前そのものは渡さない（利用者が書いたことばと、記号の組だけ）。
 * 返す形: ['「セブン」をふくむお店: 店ab12cd・店cd34ef', ...]
 */
function storeMentionsForOrganize(userText, transactions) {
  const words = normalizeText(userText);
  if (words === '') {
    return [];
  }
  const tokensByWord = new Map();
  const checked = new Set();
  for (const transaction of transactions) {
    if (isAppMadeRecord(transaction)) {
      continue;
    }
    const name = normalizeText(transaction.description);
    if (name === '' || checked.has(name)) {
      continue;
    }
    checked.add(name);
    const common = longestCommonText(words, name);
    const isKanjiPair = common.length === 2 && /^[一-鿿]{2}$/.test(common);
    if (common.length < 3 && !isKanjiPair) {
      continue;
    }
    if (!tokensByWord.has(common)) {
      tokensByWord.set(common, []);
    }
    tokensByWord.get(common).push('店' + shortFingerprint(name));
  }
  const lines = [];
  for (const [word, tokens] of tokensByWord) {
    if (lines.length >= 10) {
      break;
    }
    lines.push('「' + word + '」をふくむお店: ' + tokens.slice(0, 30).join('・') + (tokens.length > 30 ? ' ほか' + (tokens.length - 30) : ''));
  }
  return lines;
}

/** 2つの文に共通する、いちばん長いひと続きの文字 */
function longestCommonText(textA, textB) {
  let best = '';
  let previous = new Array(textB.length + 1).fill(0);
  for (let a = 1; a <= textA.length; a++) {
    const row = new Array(textB.length + 1).fill(0);
    for (let b = 1; b <= textB.length; b++) {
      if (textA[a - 1] === textB[b - 1]) {
        row[b] = previous[b - 1] + 1;
        if (row[b] > best.length) {
          best = textA.slice(a - row[b], a);
        }
      }
    }
    previous = row;
  }
  return best.trim();
}

/**
 * アプリが見つけた「直すかもしれないもの」（Claude が探しやすいように）。
 *   refOf … 記録の id → 番号（渡す記録だけ）
 * 返す形: 文の一覧
 */
function organizeHints(refOf, codes) {
  const lines = [];
  // 記録の番号の一覧（番号の小さい順 = 日付の古い順）
  const refsOf = (list) => list.map((transaction) => refOf.get(transaction.id)).filter(Boolean)
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const limited = (list) => list.slice(0, ORGANIZE_HINT_LIMIT);

  // ① 「仮」と、同じカード・同じ請求月の明細が両方ある
  for (const item of limited(overlappingManualBills())) {
    const ref = refOf.get(item.entry.id);
    if (ref) {
      lines.push('・仮と明細が両方: ' + ref + '（' + codes.get(item.account.id) + ' ' + item.entry.billMonth + '払いの仮 ' + item.check.manualAmount + '円）/ 同じ請求月の明細 ' +
        item.check.detailAmount + '円（' + item.check.detailCount + '件）');
    }
  }

  // ② 同じ月の「仮」が2つ以上
  for (const account of cardAccounts()) {
    const byMonth = new Map();
    for (const entry of manualBillsOf(account)) {
      if (!byMonth.has(entry.billMonth)) {
        byMonth.set(entry.billMonth, []);
      }
      byMonth.get(entry.billMonth).push(entry);
    }
    for (const [month, entries] of byMonth) {
      const refs = refsOf(entries);
      if (refs.length > 1) {
        lines.push('・同じ月の仮が' + refs.length + 'つ: ' + refs.join(', ') + '（' + codes.get(account.id) + ' ' + month + '払い）');
      }
    }
  }

  // ③ 数字の点検のきまり（カードへの支払いの入れ方・マイナスの金額）
  for (const rule of numberCheckRecordRules()) {
    const refs = refsOf(limited(allTransactions.filter(rule.matches)));
    if (refs.length > 0) {
      lines.push('・' + rule.title + ': ' + refs.join(', '));
    }
  }

  // ④ まったく同じ記録（同じ日・種類・金額・口座・内容）。同じ取り込みどうしだけのものは、本当に2回買ったものなので出さない
  const sameGroups = new Map();
  for (const transaction of allTransactions) {
    if (!refOf.has(transaction.id) || transaction.type === 'adjust') {
      continue;
    }
    const key = [transaction.date, transaction.type, transaction.amount, transaction.account, transaction.toAccount || '', normalizeText(transaction.description)].join('|');
    if (!sameGroups.has(key)) {
      sameGroups.set(key, []);
    }
    sameGroups.get(key).push(transaction);
  }
  const sameLines = [];
  for (const group of sameGroups.values()) {
    if (group.length < 2) {
      continue;
    }
    const importIds = new Set(group.map((transaction) => transaction.importId || 'manual'));
    if (importIds.size === 1 && !importIds.has('manual')) {
      continue;
    }
    sameLines.push('・まったく同じ記録: ' + refsOf(group).join(' = '));
  }
  for (const line of limited(sameLines)) {
    lines.push(line);
  }

  // ⑤ 手入力（毎月の自動記録をふくむ）と取り込みで、同じ口座・種類・金額、日付が近いもの（内容の書き方がちがう同じ買い物かも）
  const importedByKey = new Map();
  for (const transaction of allTransactions) {
    if (transaction.importId && refOf.has(transaction.id) && (transaction.type === 'expense' || transaction.type === 'income')) {
      const key = [transaction.account, transaction.type, transaction.amount].join('|');
      if (!importedByKey.has(key)) {
        importedByKey.set(key, []);
      }
      importedByKey.get(key).push(transaction);
    }
  }
  const pairLines = [];
  const pairedImports = new Set();
  for (const transaction of allTransactions) {
    if (transaction.importId || isAppMadeRecord(transaction) || !refOf.has(transaction.id)) {
      continue;
    }
    const candidates = importedByKey.get([transaction.account, transaction.type, transaction.amount].join('|')) || [];
    let best = null;
    for (const candidate of candidates) {
      const gap = Math.abs(daysBetween(transaction.date, candidate.date));
      if (gap <= ORGANIZE_NEAR_DAYS && !pairedImports.has(candidate.id) && (!best || gap < best.gap)) {
        best = { record: candidate, gap: gap };
      }
    }
    if (best && normalizeText(best.record.description) !== normalizeText(transaction.description)) {
      pairedImports.add(best.record.id);
      pairLines.push('・手入力と取り込みが同じかも: ' + refOf.get(transaction.id) + '（手入力）と ' + refOf.get(best.record.id) + '（取り込み）' +
        (best.gap > 0 ? '（' + best.gap + '日ちがい）' : '（同じ日）'));
    }
  }
  for (const line of limited(pairLines)) {
    lines.push(line);
  }
  return lines;
}

/** カードの請求の行（支払日が、渡す記録の最初の日から2か月先まで）。記号 支払日 合計 引き落としの記録 */
function organizeCardBillLines(codes, fromDate, today) {
  const lines = [];
  const until = addDays(today, 62);
  for (const account of cardAccounts()) {
    for (const bill of buildCardBills(account)) {
      if (bill.payDate < fromDate || bill.payDate > until) {
        continue;
      }
      lines.push(codes.get(account.id) + ' ' + bill.payDate + '払い（' + bill.month + '請求） ' + bill.total + '円 ' + (bill.paid ? '記録済み' : '未記録'));
    }
  }
  return lines;
}

/** カテゴリの一覧（id 名前: 中項目）。「仮」の中項目は Claude に使わせないので入れない */
function organizeCategoryLines() {
  const describe = (category) => category.id + ' ' + category.name + ': ' + category.subs.filter((sub) => sub !== MANUAL_BILL_SUB).join('・');
  return [
    '支出: ' + EXPENSE_CATEGORIES.map(describe).join(' / '),
    '収入: ' + INCOME_CATEGORIES.map(describe).join(' / '),
  ];
}

/**
 * Claude に送る文と、答えを確かめるための早見表を作る。
 *   today    … 今日の日付（テストでは決めて渡す）
 *   userText … 利用者が書いたことば（「整理して」など）
 * 返す形: { prompt: 送る文, refs: Map（番号 → 記録の id）, snapshot: Map（id → 送ったときの記録の JSON）,
 *           codes: Map（口座の記号 → 口座の id）, count: 渡した記録の数, from: 渡した記録の最初の日 }
 */
function buildOrganizeRequest(today, userText) {
  const accounts = appState.profile.accounts;
  const codeOf = organizeAccountCodes(accounts);
  const importNumbers = organizeImportNumbers(allTransactions);
  const records = chooseOrganizeRecords(codeOf, importNumbers);

  const refs = new Map();
  const refOf = new Map();
  const snapshot = new Map();
  const recordLines = [];
  for (let index = 0; index < records.length; index++) {
    const ref = 'r' + (index + 1);
    refs.set(ref, records[index].id);
    refOf.set(records[index].id, ref);
    snapshot.set(records[index].id, JSON.stringify(records[index]));
    recordLines.push(organizeRecordLine(ref, records[index], codeOf, importNumbers));
  }
  const from = records.length > 0 ? records[0].date : today;
  const allCount = new Set(allTransactions.map((transaction) => transaction.id)).size;

  const accountLines = accounts.map((account) => {
    let line = codeOf.get(account.id) + ' ' + ((ACCOUNT_KINDS[account.kind] && ACCOUNT_KINDS[account.kind].label) || account.kind);
    if (account.kind === 'card') {
      const settings = cardSettings(account);
      line += '（' + settings.company.name + '） ' + describeCycle(settings) + ' 引き落とし口座' + (codeOf.get(settings.payFrom) || 'なし');
    }
    return line + ' 基準日' + account.openDate;
  });

  const plainRequest = /^(家計簿を?)?(自動で)?整理(して|する)?(ください|下さい|ね|よろしく)?[。！!]*$/.test(String(userText || '').trim());
  const mentions = plainRequest ? [] : storeMentionsForOrganize(userText, records);

  const prompt = [
    'あなたは家計簿アプリ「まめ帳」の整理係です。下の家計簿を見て、二重に数えている記録や、入れ方のまちがいを直してください。',
    'アプリは、あなたの直し方を確認なしでそのまま行います（利用者はあとで「元に戻す」で戻せます）。まちがいだと強く言えるものだけを直し、迷うものは直さないでください。',
    '',
    '■ 直してよいこと',
    '1. 二重の記録を1つにする',
    ' ・手入力（印に「取込」がない。「毎月」もふくむ）と取り込み（印「取込N」）が同じ買い物なら {"do":"merge","ref":手入力の番号,"into":取り込みの番号}。手入力を消し、カテゴリ（取り込み側が未分類のとき）とメモを取り込み側に移します。口座・種類・金額が同じで、日付が近いものだけ。',
    ' ・まったく同じ記録（同じ日・種類・金額・口座・内容）は、あとから入った方（番号の大きい方）を {"do":"delete","ref":番号}。ただし同じ「取込N」どうしは、本当に2回買ったものなので消さない。',
    ' ・「仮」（カードの1か月分の支払いの合計だけを入れたもの）と、同じカード・同じ請求月の明細が両方あるとき: 明細の合計が仮の半分以上なら、仮を消す（delete）。それより少なければ、取り込みが途中かもしれないので残す。',
    ' ・同じ月の「仮」が2つ以上なら、番号のいちばん大きいものだけ残して、ほかを消す。',
    ' ・カードの引き落とし（振替）が、同じ請求に2つあれば1つ消す。記録済みの請求の引き落としが、銀行などの支出としても入っていたら、その支出を消す。',
    '2. カードへの支払いを振替にする: 銀行などからの支出で、印「引落の言葉」があり、金額がそのカードの未記録の請求とほぼ同じなら {"do":"edit","ref":番号,"type":"transfer","to":カードの口座の記号}。',
    '3. マイナスの金額: 支出でマイナスなら返金なので {"do":"edit","ref":番号,"type":"income","amount":プラスの金額,"category":"otherIn","sub":"その他入金"}。収入でマイナスなら、支出にしてプラスの金額とカテゴリを入れる。',
    '4. カテゴリ: カテゴリが「other」の未分類・雑費・使途不明金か、空の記録だけ直す。同じ記号のお店が、ほかの記録でいつも同じカテゴリなら、それに合わせる。印「自動:」があれば、それを使ってよい。{"do":"edit","ref":番号,"category":"カテゴリのid","sub":"中項目"}',
    '■ してはいけないこと',
    ' ・日付・口座は変えない。金額は、マイナスをプラスにするときだけ変えてよい。',
    ' ・「other」以外のカテゴリは変えない（利用者のことばで頼まれたときはよい）。',
    ' ・残高修正（adjust）にはさわらない。アプリが作った記録（仮・カード引落・カード手数料）は、消すだけにする。',
    ' ・1つの記録に、直し方は1つだけ。多くても' + ORGANIZE_MAX_ACTIONS + '件（大事なものから）。',
    '■ 返す形（この JSON だけを返す）',
    '{"message":"利用者に見せるまとめ。やさしい日本語で2〜4行、「・」で始める。番号や記号（r12・A1・店ab12cd）は書かない","actions":[{"do":"delete","ref":"r12","why":"取り込んだ明細と二重"}]}',
    'why は、なぜ直すかを15字くらいで書く（番号や記号は書かない）。直すものがなければ "actions": [] にする。',
    '',
    // 「整理して」だけのときは、利用者のことばの欄を出さない（null は下で取りのぞく）
    plainRequest ? null : '■ 利用者のことば: 「' + String(userText).slice(0, 200) + '」（これに合う直し方を先にする。上の「してはいけないこと」は守る）',
    mentions.length > 0 ? '（ことばに出てくるお店の記号）\n' + mentions.join('\n') : null,
    plainRequest ? null : '',
    '■ 家計簿のデータ',
    '今日: ' + today + ' / 月の始まり: ' + getStartDay() + '日 / 記録: ' + from + ' から ' + records.length + '件' +
      (records.length < allCount ? '（これより前の ' + (allCount - records.length) + '件は入っていない）' : ''),
    '口座（記号 種類 基準日。カードは会社・締め日・引き落とし口座）:',
    accountLines.join('\n'),
    'カテゴリ（id 名前: 中項目）:',
    organizeCategoryLines().join('\n'),
    'カードの請求（記号 支払日 合計 引き落としの記録）:',
    organizeCardBillLines(codeOf, from, today).join('\n') || 'なし',
    'アプリが見つけた「直すかもしれないもの」（そのまま直さず、記録を見て決める）:',
    organizeHints(refOf, codeOf).join('\n') || 'なし',
    '記録（1行1件。番号|日付|種類|金額|口座（振替は 元>先）|カテゴリ/中項目|内容|印）',
    '種類: expense=支出 income=収入 transfer=振替 adjust=残高修正。内容の「店」+記号はお店（同じ記号は同じお店）。' +
      '印: 取込N=N回目の取り込み（なしは手入力） 毎月=毎月の自動記録 集計外=合計に入れない 引落の言葉=内容に「引き落とし」などのことば 自動:=アプリの自動分類ならこのカテゴリ',
    recordLines.join('\n'),
  ].filter((line) => line !== null).join('\n');

  const codes = new Map();
  for (const [id, code] of codeOf) {
    codes.set(code, id);
  }
  return { prompt: prompt, refs: refs, snapshot: snapshot, codes: codes, count: records.length, from: from };
}


/* ===========================================================
   2. Claude の答えを確かめる（データはまだ変えない）
   =========================================================== */

/** 記録の写し（もとの記録を書きかえないように） */
function organizeClone(record) {
  return JSON.parse(JSON.stringify(record));
}

/** 番号から、直してよい記録を探す。だめなら理由を返す。返す形: { record } か { reason } */
function organizeTargetOf(ref, request, current, touched) {
  const id = request.refs.get(String(ref || ''));
  if (!id) {
    return { reason: 'ない番号' };
  }
  const record = current.get(id);
  if (!record) {
    return { reason: 'もうない記録' };
  }
  if (JSON.stringify(record) !== request.snapshot.get(id)) {
    return { reason: 'Claude に送ったあとに変わった記録' };
  }
  if (touched.has(id)) {
    return { reason: '同じ記録を2回直そうとした' };
  }
  if (record.type === 'adjust') {
    return { reason: '残高修正にはさわらない' };
  }
  return { record: record };
}

/** 銀行からカードへの振替に直すとき、どの請求の引き落としかを探す（支払日が近い、まだ記録していない請求が1つだけのとき） */
function organizeBillMonthFor(card, payment, usedBills) {
  const near = buildCardBills(card).filter((bill) => {
    const gap = daysBetween(bill.payDate, payment.date);
    return !bill.paid && bill.total > 0 && gap >= -3 && gap <= 7 && !usedBills.has(card.id + '|' + bill.month);
  });
  if (near.length !== 1) {
    return '';
  }
  usedBills.add(card.id + '|' + near[0].month);
  return near[0].month;
}

/** 「edit」（書きかえ）を確かめて、書きかえたあとの記録を作る。返す形: { plans } か { reason } */
function planOrganizeEdit(action, record, request, why, usedBills) {
  if (isAppMadeRecord(record)) {
    return { reason: 'アプリが作った記録は消すだけ' };
  }
  const after = organizeClone(record);
  const hasValue = (value) => value !== undefined && value !== null && value !== '';
  const newType = hasValue(action.type) ? String(action.type) : record.type;
  if (!['expense', 'income', 'transfer'].includes(newType)) {
    return { reason: '種類がちがう' };
  }
  after.type = newType;

  // 金額は、マイナスをプラスにするときだけ変えてよい
  if (hasValue(action.amount)) {
    const amount = Number(action.amount);
    if (!Number.isInteger(amount) || amount <= 0 || amount !== Math.abs(record.amount)) {
      return { reason: '金額は変えられない' };
    }
    after.amount = amount;
  }
  if (newType !== record.type && after.amount <= 0) {
    return { reason: '金額がプラスでない' };
  }

  if (newType === 'transfer') {
    const toId = hasValue(action.to) ? request.codes.get(String(action.to)) : record.toAccount;
    if (!toId || !accountById[toId]) {
      return { reason: '振替先の口座がない' };
    }
    if (toId === record.account) {
      return { reason: '振替先が同じ口座' };
    }
    if (after.amount <= 0) {
      return { reason: '金額がプラスでない' };
    }
    after.toAccount = toId;
    for (const key of ['category', 'sub', 'payMethod', 'installments', 'installmentSchedule', 'skipMonths']) {
      delete after[key];
    }
    // カードへの支払いなら、どの請求の引き落としかを書く（カード画面で「記録済み」になる）
    const toAccount = accountById[toId];
    if (record.type !== 'transfer' && toAccount.kind === 'card') {
      const billMonth = organizeBillMonthFor(toAccount, after, usedBills);
      if (billMonth) {
        after.billMonth = billMonth;
      }
    }
  } else {
    delete after.toAccount;
    if (hasValue(action.category) || hasValue(action.sub) || newType !== record.type) {
      const categoryId = hasValue(action.category) ? String(action.category) : record.category;
      const category = CATEGORY_BY_ID[categoryId];
      if (!category || category.type !== newType) {
        return { reason: 'カテゴリが種類と合わない' };
      }
      let sub = hasValue(action.sub) ? String(action.sub) : (categoryId === record.category ? record.sub || '' : '');
      if (!category.subs.includes(sub)) {
        sub = category.subs[0];
      }
      if (sub === MANUAL_BILL_SUB) {
        return { reason: '「仮」の中項目は使えない' };
      }
      after.category = categoryId;
      after.sub = sub;
    }
    if (newType === 'income') {
      for (const key of ['payMethod', 'installments', 'installmentSchedule', 'skipMonths']) {
        delete after[key];
      }
    }
  }
  if (action.include === true || action.include === false) {
    after.include = action.include;
  }
  if (JSON.stringify(after) === JSON.stringify(record)) {
    return { reason: '何も変わらない' };
  }
  return { plans: [{ kind: 'edit', id: record.id, before: record, after: after, why: why }], touch: [record.id] };
}

/** 「merge」（手入力を消して、取り込みの方にまとめる）を確かめる。返す形: { plans, touch } か { reason } */
function planOrganizeMerge(action, record, request, current, touched, why) {
  const into = organizeTargetOf(action.into, request, current, touched);
  if (into.reason) {
    return { reason: '残す方の記録: ' + into.reason };
  }
  const keep = into.record;
  if (keep.id === record.id) {
    return { reason: '同じ記録どうし' };
  }
  if (isAppMadeRecord(record) || isAppMadeRecord(keep)) {
    return { reason: 'アプリが作った記録はまとめない' };
  }
  if (record.type !== 'expense' && record.type !== 'income') {
    return { reason: 'まとめるのは支出と収入だけ' };
  }
  if (record.account !== keep.account || record.type !== keep.type || record.amount !== keep.amount) {
    return { reason: '口座・種類・金額がちがう' };
  }
  if (Math.abs(daysBetween(record.date, keep.date)) > 7) {
    return { reason: '日付がはなれすぎている' };
  }
  const merged = organizeClone(keep);
  if (isUnsortedRecord(keep) && !isUnsortedRecord(record)) {
    merged.category = record.category;
    merged.sub = record.sub || '';
  }
  if (String(keep.memo || '').trim() === '' && String(record.memo || '').trim() !== '') {
    merged.memo = record.memo;
  }
  const plans = [{ kind: 'delete', id: record.id, before: record, after: null, why: why }];
  if (JSON.stringify(merged) !== JSON.stringify(keep)) {
    plans.push({ kind: 'edit', id: keep.id, before: keep, after: merged, why: why });
  }
  return { plans: plans, touch: [record.id, keep.id] };
}

/** 直し方の大きさ（バイト）。元に戻すために覚える「直す前」と「直したあと」の形と、理由の文 */
function organizePlansSize(plans) {
  let size = 0;
  for (const plan of plans) {
    size += utf8Size(JSON.stringify(plan.before) || '') + utf8Size(JSON.stringify(plan.after) || '') + utf8Size(plan.why || '');
  }
  return size;
}

/**
 * Claude の答え（直し方の一覧）を1つずつ確かめて、実際に行う直しの一覧にする（データはまだ変えない）。
 *   answer  … Claude の答え（{ message, actions: [...] }）
 *   request … buildOrganizeRequest の結果
 *   monthly … 今の入出金（appState.monthly）
 * 返す形: { plans: [{ kind: 'delete'|'edit', id, before, after, why }], rejected: [{ action, reason }] }
 */
function planOrganizeActions(answer, request, monthly) {
  let actions = [];
  if (Array.isArray(answer)) {
    actions = answer;
  } else if (answer && Array.isArray(answer.actions)) {
    actions = answer.actions;
  }
  const current = new Map();
  for (const month of Object.keys(monthly)) {
    for (const record of monthly[month] || []) {
      if (record && record.id && !current.has(record.id)) {
        current.set(record.id, record);
      }
    }
  }
  const plans = [];
  const rejected = [];
  const touched = new Set();
  const usedBills = new Set(); // この整理で、引き落としにした請求（同じ請求を2回使わない）
  let acceptedCount = 0;
  let usedBytes = 0;           // 元に戻すために覚える形の大きさ（バイト）
  for (const action of actions) {
    if (acceptedCount >= ORGANIZE_MAX_ACTIONS) {
      rejected.push({ action: action, reason: '1回で直せる数をこえた' });
      continue;
    }
    if (!action || typeof action !== 'object') {
      rejected.push({ action: action, reason: '形がちがう' });
      continue;
    }
    const why = String(action.why || '').slice(0, 80);
    const target = organizeTargetOf(action.ref, request, current, touched);
    let result = target;
    if (!target.reason) {
      if (action.do === 'delete') {
        result = { plans: [{ kind: 'delete', id: target.record.id, before: target.record, after: null, why: why }], touch: [target.record.id] };
      } else if (action.do === 'merge') {
        result = planOrganizeMerge(action, target.record, request, current, touched, why);
      } else if (action.do === 'edit') {
        result = planOrganizeEdit(action, target.record, request, why, usedBills);
      } else {
        result = { reason: '知らない直し方' };
      }
    }
    if (result.reason) {
      rejected.push({ action: action, reason: result.reason });
      continue;
    }
    // 元に戻すために覚える形が大きくなりすぎないように（メモがとても長い記録など）
    const size = organizePlansSize(result.plans);
    if (usedBytes + size > ORGANIZE_LOG_BYTES) {
      rejected.push({ action: action, reason: '1回で直せる数をこえた' });
      continue;
    }
    usedBytes = usedBytes + size;
    acceptedCount = acceptedCount + 1;
    for (const id of result.touch) {
      touched.add(id);
    }
    for (const plan of result.plans) {
      plans.push(plan);
    }
  }
  return { plans: plans, rejected: rejected };
}


/* ===========================================================
   3. 直す・元に戻す（monthly を直接変えて、変えた月のリストを返す。保存と描き直しは呼ぶ側）
   =========================================================== */

/** id の記録を、どの月の箱からも取りのぞく */
function removeRecordById(monthly, id) {
  const changedMonths = [];
  for (const month of Object.keys(monthly)) {
    const list = monthly[month] || [];
    const kept = list.filter((item) => !(item && item.id === id));
    if (kept.length !== list.length) {
      monthly[month] = kept;
      changedMonths.push(month);
    }
  }
  return changedMonths;
}

/** id の記録を探す（なければ null） */
function findRecordIn(monthly, id) {
  for (const month of Object.keys(monthly)) {
    for (const record of monthly[month] || []) {
      if (record && record.id === id) {
        return record;
      }
    }
  }
  return null;
}

/** 確かめた直しを行う。返す値: 変えた月のリスト */
function applyOrganizePlans(monthly, plans) {
  const changedMonths = new Set();
  for (const plan of plans) {
    const months = plan.kind === 'delete' ? removeRecordById(monthly, plan.id) : placeTransaction(monthly, organizeClone(plan.after));
    for (const month of months) {
      changedMonths.add(month);
    }
  }
  return [...changedMonths];
}

/**
 * 整理を元に戻す（あとのものから順に）。
 *   消した記録 … もうないときだけ戻す
 *   書きかえた記録 … 整理したときのままのときだけ戻す（そのあと自分で直したものは、そのまま）
 *   同じ記録の写し（copy） … 記録が残っているときだけ、写しを箱に戻す
 * 返す形: { changedMonths, restored: 戻した数, skipped: 戻さなかった数 }
 */
function undoOrganizeChanges(monthly, changes) {
  const changedMonths = new Set();
  let restored = 0;
  let skipped = 0;
  for (let index = changes.length - 1; index >= 0; index--) {
    const change = changes[index];
    const now = findRecordIn(monthly, change.id);
    let months = null;
    if (change.kind === 'copy') {
      if (now) {
        if (!monthly[change.month]) {
          monthly[change.month] = [];
        }
        monthly[change.month].push(organizeClone(change.before));
        months = [change.month];
      }
    } else if (change.kind === 'delete') {
      if (!now) {
        months = placeTransaction(monthly, organizeClone(change.before));
      }
    } else if (now && JSON.stringify(now) === JSON.stringify(change.after)) {
      months = placeTransaction(monthly, organizeClone(change.before));
    }
    if (months) {
      restored = restored + 1;
      for (const month of months) {
        changedMonths.add(month);
      }
    } else {
      skipped = skipped + 1;
    }
  }
  return { changedMonths: [...changedMonths], restored: restored, skipped: skipped };
}

/** Claude の文の中の記号を、Claude に送ってもよいことばにする（会話は次の質問で Claude に送るので、名前は入れない） */
function organizeSafeText(text, codes) {
  const labels = accountLabelsForCheck(appState.profile.accounts);
  return String(text || '')
    .replace(/店[0-9a-z]{6}/g, 'お店')
    .replace(/\bA\d+\b/g, (code) => (codes.has(code) ? labels.get(codes.get(code)) || '口座' : code))
    .replace(/\br\d+\b/g, '記録');
}

/**
 * Claude の答えを確かめて、直す（確認は出さない）。直したら「元に戻す」ための記録を profile.organize に入れる。
 * 保存と描き直しはしない（呼ぶ側が afterDataChange する）。
 * 返す形: { changedMonths, changes: 行った直しの記録, rejected: 直さなかった数, reply: 会話に出す文 }
 */
function runOrganizeAnswer(answer, request, userText, today, resultPlace) {
  // 同じ id の写し（前の版の不具合で入ったもの）を、先に1つにする
  const copies = [];
  const changedMonths = new Set(removeDuplicateCopies(appState.monthly, copies));
  rebuildIndexes();

  const planned = planOrganizeActions(answer, request, appState.monthly);
  for (const month of applyOrganizePlans(appState.monthly, planned.plans)) {
    changedMonths.add(month);
  }
  rebuildIndexes();

  const changes = [];
  for (const copy of copies) {
    changes.push({ kind: 'copy', id: copy.transaction.id, month: copy.month, before: organizeClone(copy.transaction), after: null, why: '同じ記録が2つ入っていた' });
  }
  for (const plan of planned.plans) {
    changes.push({ kind: plan.kind, id: plan.id, before: organizeClone(plan.before), after: plan.after ? organizeClone(plan.after) : null, why: plan.why });
  }
  if (changes.length > 0) {
    appState.profile.organize = {
      at: today,
      request: String(userText || '').slice(0, 200),
      changes: changes,
      rejected: planned.rejected.length,
      codes: Object.fromEntries(request.codes),
      undone: false,
    };
  }

  const message = answer && typeof answer === 'object' && !Array.isArray(answer) ? String(answer.message || '').slice(0, 600) : '';
  let reply = organizeSafeText(message, request.codes).trim();
  reply += (reply ? '\n' : '') + '→ ' + (changes.length > 0 ? organizeCountWords(changes) + '（' + (resultPlace || '下の「整理の結果」') + 'で見られます。「元に戻す」で戻せます）' : '直したものはありません');
  if (planned.rejected.length > 0) {
    reply += '\n（' + planned.rejected.length + '件は、アプリの決まりに合わないので直しませんでした）';
  }
  return { changedMonths: [...changedMonths], changes: changes, rejected: planned.rejected.length, reply: reply };
}

/** 「消した 3件・直した 5件」のような文 */
function organizeCountWords(changes) {
  let removed = 0;
  let edited = 0;
  for (const change of changes) {
    if (change.kind === 'edit') {
      edited = edited + 1;
    } else {
      removed = removed + 1;
    }
  }
  const parts = [];
  if (removed > 0) {
    parts.push('消した ' + removed + '件');
  }
  if (edited > 0) {
    parts.push('直した ' + edited + '件');
  }
  return parts.join('・');
}


/* ===========================================================
   3b. ホーム画面のアプリ: コピーと貼り付けで整理する（アプリから Claude には送らない）
   -----------------------------------------------------------
   ① 「整理用の文をコピー」で、上と同じ名前なしの文に「確認の番号」をそえてコピーする
   ② 利用者が Claude のアプリに貼り、Claude の答え（JSON）をコピーする
   ③ 「Claude の答えを貼る」に貼ると、確認の番号を確かめてから、上と同じしくみで直す
      （確認の番号は「コピーした日」と「文の指紋」。家計簿がコピーしたときと変わっていたら直さない）
   =========================================================== */

const ORGANIZE_COPY_REQUEST = '家計簿を整理して'; // コピーで整理するときの、利用者のことば（決まった文）

/** 確認の番号（例: 2026-12-30-ab12cd）。コピーした日と、送った文の指紋 */
function organizeCheckCode(prompt, today) {
  return today + '-' + shortFingerprint(prompt);
}

/** Claude のアプリに貼る文（名前なしの家計簿と、確認の番号） */
function organizeCopyText(today) {
  const request = buildOrganizeRequest(today, ORGANIZE_COPY_REQUEST);
  const code = organizeCheckCode(request.prompt, today);
  return request.prompt + '\n\n■ 確認の番号: ' + code + '\n' +
    '返す JSON の "check" に、この番号をそのまま入れてください（例: {"check":"' + code + '","message":"…","actions":[…]}）。' +
    'あなたの答えは、利用者がコピーしてアプリに貼り戻します。JSON のほかは書かないでください。';
}

/** 貼られた Claude の答えから JSON を取り出す（前後の文や ``` があってもよい）。読めなければ null */
function readPastedOrganizeAnswer(text) {
  const plain = String(text || '');
  const start = plain.indexOf('{');
  const end = plain.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return null;
  }
  try {
    const answer = JSON.parse(plain.slice(start, end + 1));
    return answer && typeof answer === 'object' && !Array.isArray(answer) ? answer : null;
  } catch (error) {
    return null;
  }
}

/**
 * 貼られた Claude の答えで直す。
 * 返す形: { ok: false, message: 利用者への文 } か { ok: true, reply, changedMonths }（保存と描き直しは呼ぶ側）
 */
function applyPastedOrganizeAnswer(text) {
  const answer = readPastedOrganizeAnswer(text);
  if (!answer) {
    return { ok: false, message: 'Claude の答えを読み取れませんでした。Claude の答えを全部コピーして貼ってください。' };
  }
  const code = String(answer.check || '');
  const codeParts = code.match(/^(\d{4}-\d{2}-\d{2})-[0-9a-z]{6}$/);
  if (!codeParts) {
    return { ok: false, message: '答えに確認の番号がありません。「整理用の文をコピー」からやり直してください。' };
  }
  const request = buildOrganizeRequest(codeParts[1], ORGANIZE_COPY_REQUEST);
  if (organizeCheckCode(request.prompt, codeParts[1]) !== code) {
    return { ok: false, message: 'コピーしたあとに家計簿が変わったので、直しませんでした。「整理用の文をコピー」からやり直してください。' };
  }
  const result = runOrganizeAnswer(answer, request, ORGANIZE_COPY_REQUEST, todayText(), '「Claude と話す」の「整理の結果」');
  return { ok: true, reply: result.reply, changedMonths: result.changedMonths };
}


/* ===========================================================
   4. 画面とボタン
   =========================================================== */

/** 「整理して」: Claude に直し方を聞いて、確認なしで直す */
async function organizeWithClaude(text) {
  if (!sampleFeature || chatController || !appState.profile || appState.locked) {
    return;
  }
  const profile = appState.profile;
  const userText = String(text || '家計簿を整理して').slice(0, 200);
  profile.chat = trimSavedChat([...(profile.chat || []), { role: 'user', text: userText, at: todayText() }]);
  chatController = new AbortController();
  const signal = chatController.signal;
  isChatClearConfirmOpen = false;
  renderApp();

  // 待っているあいだの吹き出し
  const log = findOne('#chatLog');
  let status = null;
  if (log) {
    log.insertAdjacentHTML('beforeend', chatBubbleHtml('assistant', '家計簿を見ています…（30秒〜2分ほど）'));
    status = log.lastElementChild.querySelector('.chat-text');
    status.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }

  const today = todayText();
  let request = null;
  try {
    request = buildOrganizeRequest(today, userText);
  } catch (error) {
    // 読めない記録があって文が作れなかった（記録の中身は、どこにも書き出さない）
    chatController = null;
    profile.chat = trimSavedChat([...profile.chat, { role: 'assistant', text: '家計簿を読み取れませんでした。設定の「数字の点検」で、こわれた記録がないか見てください。', at: today }]);
    saveProfile();
    return;
  }
  let answer = null;
  let errorText = '';
  try {
    answer = await sampleFeature.json(request.prompt, {
      signal: signal,
      cache: false,
      onText: (update) => {
        if (status) {
          const count = (update.text.match(/"do"\s*:/g) || []).length;
          status.textContent = '直し方をまとめています…' + (count > 0 ? '（' + count + '件）' : '');
        }
      },
    });
  } catch (error) {
    hideAiIfPermanent(error);
    errorText = aiErrorMessage(error);
  } finally {
    chatController = null;
  }

  // 待っているあいだにロックした・別の家計簿を開いたときは、何も直さない
  if (appState.locked || appState.profile !== profile) {
    return;
  }
  let reply = errorText;
  let changedMonths = [];
  if (!errorText) {
    const result = runOrganizeAnswer(answer, request, userText, today);
    reply = result.reply;
    changedMonths = result.changedMonths;
  }
  profile.chat = trimSavedChat([...profile.chat, { role: 'assistant', text: reply, at: today }]);
  afterDataChange(changedMonths, true); // 直した月と、会話・元に戻すための記録を保存して、描き直す
}

/** 数字の点検などの「Claude に整理してもらう」: 「Claude と話す」へ移ってから整理する */
function organizeFromButton() {
  goToChat();
  if (!sampleFeature) {
    openOrganizeCopy(); // ホーム画面のアプリ: コピーして貼るやり方
    return;
  }
  organizeWithClaude('家計簿を整理して');
}

/** ホーム画面のアプリの「整理用の文をコピー」: 名前なしの文を出して、コピーできるようにする */
function openOrganizeCopy() {
  if (!appState.profile || appState.locked) {
    return;
  }
  let text = '';
  try {
    text = organizeCopyText(todayText());
  } catch (error) {
    // 読めない記録があって文が作れなかった（記録の中身は、どこにも書き出さない）
    showToast('家計簿を読み取れませんでした。設定の「数字の点検」で、こわれた記録がないか見てください。');
    return;
  }
  findOne('#textDialogTitle').textContent = '整理用の文';
  findOne('#textDialogHint').textContent = 'コピーして Claude のアプリに貼ってください。Claude の答えをコピーしたら、「Claude の答えを貼る」に貼ります（口座・お店の名前とメモは入っていません）';
  const area = findOne('#textDialogContent');
  area.readOnly = true;
  area.value = text;
  findOne('#textDialog').showModal();
}

/** ホーム画面のアプリの「Claude の答えを貼る」: 貼り付ける欄を出す */
function openOrganizePaste() {
  if (!appState.profile || appState.locked) {
    return;
  }
  findOne('#importTitle').textContent = 'Claude の答えを貼る';
  findOne('#importBody').innerHTML =
    '<p>Claude の答えを、そのまま全部貼ってください。確認なしで直します（あとで「元に戻す」で戻せます）。</p>' +
    '<textarea id="organizeAnswerText" rows="8" placeholder="ここに貼り付け"></textarea>' +
    '<p class="form-error" id="organizePasteMessage" role="alert"></p>' +
    '<div class="row-gap" style="margin-top:12px"><button type="button" class="btn primary" data-action="organize-paste-apply">直す</button>' +
    '<button type="button" class="btn ghost" data-action="close-dialog">やめる</button></div>';
  openImportDialogIfClosed();
}

/** 「直す」: 貼られた答えを確かめて直し、結果を出す */
function applyOrganizePaste() {
  const area = findOne('#organizeAnswerText');
  if (!area || !appState.profile || appState.locked) {
    return;
  }
  const result = applyPastedOrganizeAnswer(area.value);
  if (!result.ok) {
    findOne('#organizePasteMessage').textContent = result.message;
    return;
  }
  afterDataChange(result.changedMonths, true); // 直した月と、元に戻すための記録を保存して、描き直す
  findOne('#importTitle').textContent = '整理しました';
  findOne('#importBody').innerHTML =
    '<p class="organize-reply">' + escapeHtml(result.reply).replace(/\n/g, '<br>') + '</p>' +
    '<div class="row-gap" style="margin-top:12px"><button type="button" class="btn primary" data-action="close-dialog">閉じる</button></div>';
}

/** 「元に戻す」 */
function undoOrganize() {
  const organize = appState.profile && appState.profile.organize;
  if (!organize || organize.undone) {
    return;
  }
  const result = undoOrganizeChanges(appState.monthly, organize.changes);
  organize.undone = true;
  afterDataChange(result.changedMonths, true);
  showToast(result.skipped > 0
    ? '元に戻しました（' + result.skipped + '件は、そのあと変わっていたので、そのままにしました）'
    : '元に戻しました');
}

/** 「閉じる」: 整理の結果を消す（元に戻すことは、できなくなる） */
function closeOrganizeResult() {
  appState.profile.organize = null;
  saveProfile();
}

/** 記録1件の短い説明（この端末の画面にだけ出すので、名前も出す） */
function organizeRecordWords(record) {
  return formatShortDate(record.date) + ' ' + (String(record.description || '').trim() || '（内容なし）') + ' ' + formatYen(record.amount);
}

/** カテゴリの名前（食費・外食） */
function organizeCategoryWords(record) {
  const category = CATEGORY_BY_ID[record.category];
  if (!category) {
    return 'カテゴリなし';
  }
  return category.name + (record.sub ? '・' + record.sub : '');
}

/** 直し1つの説明（この端末の画面にだけ出す） */
function organizeChangeText(change, codes) {
  const before = change.before;
  let text = '';
  if (change.kind === 'copy') {
    text = '写しを1つに: ' + organizeRecordWords(before);
  } else if (change.kind === 'delete') {
    text = '消した: ' + organizeRecordWords(before);
  } else {
    const after = change.after;
    const parts = [];
    if (before.type !== after.type) {
      let word = ORGANIZE_TYPE_WORDS[before.type] + ' → ' + ORGANIZE_TYPE_WORDS[after.type];
      if (after.type === 'transfer') {
        word += '（' + accountName(after.account) + ' → ' + accountName(after.toAccount) + '）';
      }
      parts.push(word);
    }
    if (before.amount !== after.amount) {
      parts.push('金額 ' + formatYen(before.amount) + ' → ' + formatYen(after.amount));
    }
    if (after.type !== 'transfer' && (before.category !== after.category || (before.sub || '') !== (after.sub || ''))) {
      parts.push(organizeCategoryWords(before) + ' → ' + organizeCategoryWords(after));
    }
    if (before.include !== after.include) {
      parts.push(after.include === false ? '合計に入れない' : '合計に入れる');
    }
    if ((before.memo || '') !== (after.memo || '')) {
      parts.push('メモを移した');
    }
    text = '直した: ' + organizeRecordWords(before) + (parts.length > 0 ? '（' + parts.join('・') + '）' : '');
  }
  // 理由（Claude が書いた文。記号が入っていたら、この端末の名前にする）
  const why = String(change.why || '')
    .replace(/店[0-9a-z]{6}/g, 'お店')
    .replace(/\bA\d+\b/g, (code) => (codes && codes[code] ? accountName(codes[code]) : code))
    .replace(/\br\d+\b/g, 'ほかの記録')
    .trim();
  return why ? text + ' ― ' + why : text;
}

/** 「Claude と話す」の中に出す「整理の結果」（元に戻す・閉じる） */
function organizeResultHtml() {
  const organize = appState.profile && appState.profile.organize;
  if (!organize || !Array.isArray(organize.changes) || organize.changes.length === 0) {
    return '';
  }
  const running = chatController !== null;
  let html = '<div class="organize-result">';
  html += '<p class="organize-head"><strong>整理の結果</strong>（' + escapeHtml(formatShortDate(organize.at)) + '）' +
    escapeHtml(organize.undone ? '元に戻しました' : organizeCountWords(organize.changes)) + '</p>';
  if (!organize.undone) {
    html += '<details class="more"><summary>直したものを見る（' + organize.changes.length + '件）</summary><ul class="organize-list">';
    for (const change of organize.changes) {
      html += '<li>' + escapeHtml(organizeChangeText(change, organize.codes)) + '</li>';
    }
    html += '</ul></details>';
  }
  html += '<div class="row-gap">';
  if (!organize.undone) {
    html += '<button type="button" class="btn small" data-action="organize-undo"' + (running ? ' disabled' : '') + '>元に戻す</button>';
  }
  html += '<button type="button" class="btn small ghost" data-action="organize-close"' + (running ? ' disabled' : '') + '>閉じる</button>';
  html += '</div></div>';
  return html;
}
