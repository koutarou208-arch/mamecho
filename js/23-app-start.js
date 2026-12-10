/* ===========================================================
   23-app-start.js  ―  アプリの「司令塔」
   -----------------------------------------------------------
   いちばん最後に読み込まれるファイルです。
     ・画面の一覧（SCREENS）とメニュー
     ・renderApp … 今の画面を描く（データが変わるたびに呼ばれる）
     ・ACTIONS   … ボタンが押されたときに何をするかの一覧
     ・start     … アプリを起動する

   【ボタンのしくみ】
   HTMLのボタンには data-action="go" のような印が付いています。
   画面のどこかが押されると、その印の名前を ACTIONS から探して実行します。
   新しいボタンを作るときは、
     1. HTML に data-action="好きな名前" を付ける
     2. 下の ACTIONS に同じ名前で「すること」を書く
   の2つだけで動きます。
   =========================================================== */


/* ===========================================================
   1. 画面の一覧とメニュー
   =========================================================== */

// 画面の名前 → 画面ファイルで作った画面
const SCREENS = {
  home: HomeScreen,
  transactions: TransactionsScreen,
  report: ReportScreen,
  budget: BudgetScreen,
  cards: CardsScreen,
  accounts: AccountsScreen,
  takehome: TakeHomeScreen, // 22-take-home-pay.js
  settings: SettingsScreen,
};

// メニューに並べる順番とアイコン（mobile: true はスマホの下のタブにも出す）
const NAV_ITEMS = [
  { screen: 'home', label: 'ホーム', icon: 'home', mobile: true },
  { screen: 'transactions', label: '入出金', icon: 'list', mobile: true },
  { screen: 'report', label: '家計簿', icon: 'book', mobile: true },
  { screen: 'budget', label: '予算', icon: 'target', mobile: true },
  { screen: 'cards', label: 'カード', icon: 'card', mobile: true },
  { screen: 'accounts', label: '口座', icon: 'wallet', mobile: true },
  { screen: 'takehome', label: '手取り計算', icon: 'calc', mobile: false }, // スマホでは上のバーの電卓ボタン
  { screen: 'settings', label: '設定', icon: 'settings', mobile: false },
];

/** メニュー（左側とスマホの下）を作る */
function renderNavigation() {
  const sideNav = findOne('#sideNav');
  const tabBar = findOne('#tabBar');

  // ボタンは最初の1回だけ作る（押すたびに作り直すと、タップした瞬間にチカッと点滅するため）
  if (sideNav.children.length === 0) {
    let sideHtml = '';
    let tabHtml = '';
    for (const item of NAV_ITEMS) {
      sideHtml += '<button type="button" class="nav-item" data-action="go" data-screen="' + item.screen + '">' + iconSvg(item.icon) + item.label + '</button>';
      if (item.mobile) {
        tabHtml += '<button type="button" class="tab-item" data-action="go" data-screen="' + item.screen + '">' + iconSvg(item.icon) + item.label + '</button>';
      }
    }
    sideNav.innerHTML = sideHtml;
    tabBar.innerHTML = tabHtml;
  }

  // 今いる画面のボタンに印を付け替える
  for (const button of findAll('[data-screen]', sideNav).concat(findAll('[data-screen]', tabBar))) {
    if (button.dataset.screen === appState.screen) {
      button.setAttribute('aria-current', 'page');
    } else {
      button.removeAttribute('aria-current');
    }
  }

  // 下のタブの「今いる場所」の印を、選ばれたタブの位置へすべらせる
  // （設定・手取りのように下のタブに無い画面では、印を出さない）
  let tabIndex = -1;
  let mobileIndex = 0;
  for (const item of NAV_ITEMS) {
    if (!item.mobile) {
      continue;
    }
    if (appState.screen === item.screen) {
      tabIndex = mobileIndex;
    }
    mobileIndex += 1;
  }
  tabBar.classList.toggle('no-current', tabIndex === -1);
  if (tabIndex !== -1) {
    tabBar.style.setProperty('--tab-index', tabIndex);
  }
}

/** data-icon="plus" のような印が付いた部品に、アイコンの絵を入れる */
function fillIcons(container) {
  for (const element of findAll('[data-icon]', container)) {
    if (!element.querySelector('svg.icon')) {
      element.insertAdjacentHTML('afterbegin', iconSvg(element.dataset.icon));
    }
  }
}


/* ===========================================================
   2. 画面を描く
   =========================================================== */

function renderApp() {
  manualOverlapCache = null; // 二重の仮は、描くたびに数え直す（カードの設定を変えたときなども正しくなるように。06）
  renderNavigation();
  // スマホの浮かぶ「記録する」ボタンは、家計簿を開いているときだけ出す（ロック中・読み込み中は出さない）
  const canRecord = !appState.locked && Boolean(appState.profile);
  findOne('#fabRecordButton').hidden = !canRecord;
  findOne('#newTransactionButton').hidden = !canRecord;
  renderBanner();
  setSaveStatus(appState.saveStatus);

  const screenArea = findOne('#screen');

  // 暗号化ロック中: 中身は何も出さず、パスフレーズを求める
  if (appState.locked) {
    findOne('#screenTitle').textContent = 'ロック中';
    findOne('#periodBar').hidden = true;
    clearCharts();
    screenArea.innerHTML = lockedScreenHtml();
    return;
  }

  // まだデータを読み込み中
  if (!appState.profile) {
    findOne('#screenTitle').textContent = '読み込み中';
    findOne('#periodBar').hidden = true;
    screenArea.innerHTML = '<section class="card"><p class="empty-note">家計簿を読み込んでいます…<br>総資産、今月の収支、予算の進み具合がここに表示されます。</p></section>';
    return;
  }

  const screen = SCREENS[appState.screen] || HomeScreen;

  // 上のバー
  findOne('#screenTitle').textContent = screen.title;
  findOne('#periodBar').hidden = !screen.usesPeriod;
  findOne('#periodTitle').textContent = periodTitle(appState.period);
  findOne('#periodRange').textContent = periodRangeText(appState.period);
  findOne('#periodTodayButton').hidden = isCurrentPeriod(appState.period);

  // 描き直すと入力中の欄からカーソルが外れてしまうので、覚えておいて戻す
  const active = document.activeElement;
  let focusId = null;
  let selectionStart = null;
  let selectionEnd = null;
  if (active && active.id && screenArea.contains(active)) {
    focusId = active.id;
    selectionStart = active.selectionStart;
    selectionEnd = active.selectionEnd;
  }

  clearCharts();
  screenArea.innerHTML = screen.html();
  screen.afterRender();
  fillIcons(screenArea);

  if (focusId) {
    const element = document.getElementById(focusId);
    if (element) {
      element.focus();
      try {
        element.setSelectionRange(selectionStart, selectionEnd);
      } catch (error) {
        // 選択範囲が使えない部品（selectなど）は何もしない
      }
    }
  }

  // 通帳が開いていれば、そちらも最新にする
  if (findOne('#passbookDialog').open) {
    renderPassbook();
  }
}

/** 画面の上のお知らせ帯 */
function renderBanner() {
  const banner = findOne('#banner');
  if (appState.locked) {
    banner.innerHTML = '';
    return;
  }
  // 20-rules-alerts.js（制度変更のお知らせ）と、21-encryption-lock.js（パスフレーズで開いたあとの「Face ID を使いますか？」）
  // 制度変更のお知らせは、ホームとカードの画面だけに出す（全部の画面の上に出ると、中身が押し下げられて見づらいため）
  const showRuleAlerts = appState.screen === 'home' || appState.screen === 'cards';
  let alertsHtml = biometricOfferHtml() + (showRuleAlerts ? rulesAlertsHtml() : '');
  // 別のタブ・ウィンドウで家計簿が変わったとき（04-state-and-storage.js）: 上書きしないよう、読み込み直しをすすめる
  // 帯は短く（1つ目の行に言いたいこと、2つ目の行に小さく補足）。くわしい説明は書かない
  if (browserStore.changedElsewhere) {
    alertsHtml = '<div class="banner banner-slim"><p><strong>別のタブで家計簿が変わりました</strong><span class="small muted">上書きしないよう、保存を止めています</span></p>' +
      '<button type="button" class="btn primary small" data-action="reload-app">読み込み直す</button></div>' + alertsHtml;
  }
  if (appState.isSample) {
    banner.innerHTML = '<div class="banner banner-slim"><p><strong>サンプル表示中</strong><span class="small muted">さわっても保存されません</span></p>' +
      '<button type="button" class="btn primary small" data-action="start-own">自分の家計簿をはじめる</button></div>' + alertsHtml;
  } else if (appState.storageMode === 'memory') {
    banner.innerHTML = '<div class="banner banner-slim"><p><strong>この環境では保存できません</strong><span class="small muted">閉じると記録が消えます（設定からバックアップできます）</span></p></div>' + alertsHtml;
  } else {
    banner.innerHTML = alertsHtml;
  }
  fillIcons(banner); // お知らせのボタンにもアイコンを入れる
}

/** 別の画面へ移る */
function goToScreen(screenName) {
  if (!SCREENS[screenName]) {
    return;
  }
  appState.screen = screenName;
  resetTemporaryStates();
  try {
    history.replaceState(null, '', '#' + screenName); // URLの最後に #cards などを付ける
  } catch (error) {
    // 使えない環境では何もしない
  }
  renderApp();
  window.scrollTo(0, 0);
}

/**
 * 画面を移ったとき・家計簿を入れかえたときに、開いたままの「確認」や「編集の途中」を元に戻す。
 * （戻さないと、別の画面から帰ってきたときに、前の確認がまだ出ている）
 */
function resetTemporaryStates() {
  appState.budgetDraft = null;      // 予算の編集
  isWipeConfirmOpen = false;        // すべて削除の確認（14）
  isDisableLockConfirmOpen = false; // ロックを外す確認（21）
  deletingRecurringIndex = null;    // 固定費の削除の確認（14）
  recurringFormState = null;        // 固定費の入力欄（14）
  editingRuleKey = null;            // ルールを直している途中（14）
  deletingRuleKey = null;           // ルールの削除の確認（14）
  ruleFormDraft = null;             // ルールの入力欄（14）
  isImportUndoConfirmOpen = false;  // 取り込みの取り消しの確認（14）
  isFlippedListOpen = false;        // 逆に入った明細の一覧（14）
  manualOffsetConfirmId = '';       // 仮の支出を消す確認（12）
  isChatClearConfirmOpen = false;   // 会話を消す確認（18）
  pendingEncryptedBackup = null;    // パスフレーズ待ちのバックアップ（17）
  isNumberCheckOpen = false;        // 数字の点検の結果（14）
  isDuplicateFixConfirmOpen = false; // 同じ記録を1つにする確認（14）
  isAssetChangeOpen = false;        // 総資産の増減の内訳（08）
  earningsYear = null;              // 家計簿の「1年で稼いだお金」で見ている年（10）
  earningsMonth = null;             // 同じカードで、棒を押して選んでいる月（10）
  settingsOpenForms.recurring = false; // 設定の「＋ 追加する」（14）
  settingsOpenForms.rule = false;
}

/**
 * 月を切りかえたとき、画面の中身を横にすべらせる（透明にはしない＝点滅しない）。
 *   direction … 'next' なら右から、'previous' なら左から入ってくる
 */
function playScreenEnter(direction) {
  const screenArea = findOne('#screen');
  screenArea.classList.remove('enter-next', 'enter-previous');
  void screenArea.offsetWidth; // 同じ動きをもう一度させるためのおまじない
  screenArea.classList.add('enter-' + direction);
}

/** 期間を step だけ動かす（ボタンもスワイプもここを通る） */
function movePeriod(step) {
  appState.period = shiftPeriod(appState.period, step);
  appState.filters.date = '';
  renderApp();
  playScreenEnter(step > 0 ? 'next' : 'previous');
}

/**
 * アプリを開いたまま日付が変わったとき（ホーム画面のアプリは、閉じずに何日も残ることがある）:
 * 今月を見ていたなら新しい月に切りかえ、指定日が来た固定費も記録する。
 * アプリに戻ってきたとき（画面が見えるようになったとき）に確かめる。
 */
let lastSeenToday = todayText();
function catchUpWithToday() {
  const today = todayText();
  if (today === lastSeenToday || !appState.profile || appState.locked) {
    return;
  }
  const previousPeriod = periodOf(lastSeenToday);
  const wasShowingCurrentMonth = appState.period &&
    appState.period.year === previousPeriod.year && appState.period.month === previousPeriod.month;
  lastSeenToday = today;
  if (wasShowingCurrentMonth) {
    appState.period = periodOf(today);
  }
  applyRecurringRules(); // 04-state-and-storage.js
  if (recordMonthProjection(today, Date.now())) { // 月が変わったら、その月の見込みをおぼえる（05）
    saveProfile();
  }
  renderApp();
}

/**
 * iPhone で、ボタンを押している間の見た目（style.css の :active）が出るようにする。
 * iPhone の Safari は、どこかで「指が触れた」を受け取る準備がないと :active を使わないため、
 * 何もしない受け取り口を1つだけ置く。
 */
function enablePressedLook() {
  document.addEventListener('touchstart', () => {}, { passive: true });
}

/**
 * 画面を左右になぞって、前の月・次の月へ動かせるようにする（スマホ向け）。
 *   ・なぞっている間は、指に合わせて画面が横に動く
 *   ・十分動かして離す（または素早く払う）と、横に抜けて、次の月がすべり込む。少しだけなら元に戻る
 *   ・明細の行（ボタン）の上から始めてもよい。入力欄・グラフ・横にスクロールする表の上では動かさない
 *   ・縦の動きのほうが大きいときは、ふつうの上下スクロールにまかせる
 *   ・「動きを減らす」設定の人には、指に合わせて動かさず、離したときに月だけ変える
 */
function setupSwipe() {
  const screenArea = findOne('#screen');           // 指に合わせて動かすところ（画面の中身）
  const touchArea = findOne('.main-wrap') || screenArea; // なぞりを受け取るところ（中身の外の余白や、上の月の表示も含む）
  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let mode = 'none'; // 'none'（見ていない）/ 'deciding'（縦か横かまだ分からない）/ 'horizontal'（横になぞっている）

  // 画面の位置を、横に px だけずらす（0 で元の位置）。animate が true なら、なめらかに動かす
  function slideScreen(px, animate) {
    screenArea.style.transition = animate ? 'transform 0.2s ease-out' : 'none';
    screenArea.style.transform = px === 0 ? '' : 'translateX(' + px + 'px)';
  }

  function canSwipeHere() {
    const screen = SCREENS[appState.screen];
    return screen && screen.usesPeriod && !appState.locked && Boolean(appState.profile);
  }

  touchArea.addEventListener('touchstart', (event) => {
    const blocked = event.target.closest('input, select, textarea, .chart, .scroll-x, table, .takehome-slider, .money3d-svg');
    mode = !blocked && event.touches.length === 1 && canSwipeHere() ? 'deciding' : 'none';
    if (mode === 'deciding') {
      startX = event.touches[0].clientX;
      startY = event.touches[0].clientY;
      startTime = Date.now();
    }
  }, { passive: true });

  touchArea.addEventListener('touchmove', (event) => {
    if (mode === 'none') {
      return;
    }
    const dx = event.touches[0].clientX - startX;
    const dy = event.touches[0].clientY - startY;
    if (mode === 'deciding') {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
        return; // まだ、縦か横か分からない
      }
      mode = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'horizontal' : 'none'; // 縦ならふつうのスクロール
      if (mode === 'none') {
        return;
      }
    }
    event.preventDefault(); // 横になぞっている間は、画面を上下にスクロールさせない
    if (!prefersReducedMotion()) {
      slideScreen(dx * 0.85, false);
    }
  }, { passive: false });

  function finishSwipe(event, isCancelled) {
    if (mode !== 'horizontal') {
      mode = 'none';
      return;
    }
    mode = 'none';
    const touch = event.changedTouches[0];
    const dx = touch.clientX - startX;
    const step = isCancelled ? 0 : swipeStepOf(dx, touch.clientY - startY, Date.now() - startTime);
    if (step === 0) {
      slideScreen(0, !prefersReducedMotion()); // 足りなかった: 元の位置に戻す
      return;
    }
    if (prefersReducedMotion()) {
      slideScreen(0, false);
      movePeriod(step);
      return;
    }
    // 横に抜ける → 月を変える → 反対側から少しすべり込む
    const width = screenArea.getBoundingClientRect().width;
    slideScreen(step > 0 ? -width : width, true);
    setTimeout(() => {
      appState.period = shiftPeriod(appState.period, step);
      appState.filters.date = '';
      renderApp();
      slideScreen(step > 0 ? 48 : -48, false);
      void screenArea.offsetWidth; // 位置をいったん反映させてから、元の位置へ動かす
      slideScreen(0, true);
    }, 200);
  }
  touchArea.addEventListener('touchend', (event) => finishSwipe(event, false), { passive: true });
  touchArea.addEventListener('touchcancel', (event) => finishSwipe(event, true), { passive: true });
}

/** 入出金画面の絞り込みを全部外す */
function resetFilters() {
  appState.filters = { account: '', category: '', type: '', search: '', date: '' };
}


/* ===========================================================
   3. ボタンが押されたときにすること
   =========================================================== */

const ACTIONS = {
  // --- 画面の移動と期間 ---
  'go': (button) => goToScreen(button.dataset.screen),
  'change-period': (button) => movePeriod(Number(button.dataset.step)),
  'period-today': () => {
    appState.period = periodOf(todayText());
    appState.filters.date = '';
    renderApp();
  },
  'start-own': () => startOwnLedger(),
  'reload-app': () => location.reload(),
  'copy-transaction': () => copyTransactionFromDialog(), // 15-dialog-transaction.js
  'toggle-tip': (button) => toggleTip(button), // 説明の「？」（03-helpers.js）

  // --- 入出金 ---
  'new-trade': (button) => {
    // 株の売買の損益: 証券口座があればそれを選んでおく
    const securities = appState.profile.accounts.find((account) => account.kind === 'securities');
    const isGain = button.dataset.kind === 'gain';
    openTransactionDialog(null, {
      type: isGain ? 'income' : 'expense',
      category: isGain ? 'trade' : 'tradeLoss',
      account: securities ? securities.id : undefined,
    });
  },
  'new-transaction': (button) => openTransactionDialog(null, { account: button.dataset.account }),
  'edit-transaction': (button) => {
    const transaction = findTransaction(button.dataset.id);
    if (transaction) {
      openTransactionDialog(transaction, null);
    }
  },
  'save-transaction-next': () => saveTransactionFromDialog(true),
  'delete-transaction': () => {
    findOne('#transactionDeleteConfirm').hidden = false;
  },
  'delete-transaction-yes': () => deleteTransactionFromDialog(),
  'delete-transaction-no': () => {
    findOne('#transactionDeleteConfirm').hidden = true;
  },
  'pick-receipt': () => findOne('#receiptFile').click(),

  // --- 絞り込み ---
  'filter-category': (button) => {
    resetFilters();
    appState.filters.category = button.dataset.category;
    goToScreen('transactions');
  },
  'filter-date': (button) => {
    resetFilters();
    appState.filters.date = button.dataset.date;
    goToScreen('transactions');
  },
  'clear-date-filter': () => {
    appState.filters.date = '';
    renderApp();
  },
  'toggle-filters': (button) => {
    isFilterPanelOpen = !isFilterPanelOpen;
    findOne('#filterPanel').hidden = !isFilterPanelOpen;
    button.setAttribute('aria-expanded', isFilterPanelOpen ? 'true' : 'false');
  },
  'filter-type': (button) => {
    appState.filters.type = button.dataset.value;
    for (const other of findAll('[data-action="filter-type"]')) {
      other.setAttribute('aria-pressed', other === button ? 'true' : 'false');
    }
    renderTransactionList();
  },
  'show-breakdown': (button) => showCategoryBreakdown(button.dataset.value),
  'open-next-bill': (button) => openNextBill(button.dataset.id, button.dataset.month),
  'open-sub': (button) => openSubTransactions(button.dataset.category, button.dataset.sub),
  'earnings-month': (button) => selectEarningsMonth(Number(button.dataset.month)),
  'earnings-year': (button) => moveEarningsYear(Number(button.dataset.step)), // 10-screen-report.js
  'report-type': (button) => {
    appState.reportType = button.dataset.value;
    renderApp();
  },

  // --- 予算 ---
  'edit-budget': () => startBudgetEdit(),
  'fill-budget': (button) => fillBudgetDraft(button.dataset.source),
  'save-budget': () => saveBudgetDraft(),
  'cancel-budget': () => {
    appState.budgetDraft = null;
    renderApp();
  },

  // --- 口座とカード ---
  'add-account': (button) => openAccountDialog(null, button.dataset.kind),
  'edit-account': (button) => {
    const account = accountById[button.dataset.id];
    if (account) {
      openAccountDialog(account, null);
    }
  },
  'delete-account': () => askDeleteAccount(),
  'delete-account-yes': () => deleteAccountConfirmed(),
  'delete-account-no': () => {
    findOne('#accountDeleteConfirm').hidden = true;
  },
  'open-passbook': (button) => openPassbook(button.dataset.id),
  'toggle-adjust': () => {
    passbookState.adjustOpen = !passbookState.adjustOpen;
    renderPassbook();
  },
  'save-adjust': () => saveBalanceAdjustment(),
  'passbook-more': () => {
    passbookState.rowsShown = passbookState.rowsShown + 100;
    renderPassbook();
  },
  'record-bill': (button) => recordBillFromButton(button.dataset.id, button.dataset.month),
  'save-manual-bill': (button) => saveManualBillFromForm(button.dataset.id),
  'delete-manual-bill': (button) => askDeleteManualBill(button.dataset.id),
  'delete-manual-bill-yes': (button) => deleteManualBillById(button.dataset.id),
  'delete-manual-bill-no': () => askDeleteManualBill(''),

  // --- 取り込み・書き出し ---
  'open-import': () => openImportDialog(),
  'import-back': () => {
    resetImportSource(); // 17-csv-and-backup.js
    renderImport();
  },
  'import-run': () => runImport(),
  'import-offset-yes': () => deleteOffsetManualBills(), // 17-csv-and-backup.js（取り込みのあと、二重の仮を消す）
  'import-offset-no': () => keepOffsetManualBills(),
  'export-csv': () => exportCsv(),
  'export-backup': () => exportBackup(),
  'show-backup-text': () => showBackupText(),
  'open-paste-restore': () => openPasteRestore(),
  'paste-restore-read': () => askRestoreFromText(findOne('#pasteBackupText').value),
  'restore-backup': () => findOne('#restoreFile').click(),
  'restore-yes': () => restoreBackupConfirmed(),
  'backup-passphrase-open': () => openEncryptedBackupFromForm(),
  // 数字の点検（14）
  'export-check-data': () => exportCheckData(), // 14-screen-settings.js（Claude に見せる点検データ）
  'run-number-check': () => {
    isNumberCheckOpen = true;
    isDuplicateFixConfirmOpen = false;
    renderApp();
  },
  'close-number-check': () => {
    isNumberCheckOpen = false;
    isDuplicateFixConfirmOpen = false;
    renderApp();
  },
  'go-number-check': () => goToNumberCheck(),
  // 総資産の「増えた・減った」の内訳を開く・閉じる（08）
  'toggle-asset-change': () => {
    isAssetChangeOpen = !isAssetChangeOpen;
    renderApp();
  },
  'go-card': (button) => goToCardPanel(button.dataset.id),
  'fix-duplicates': () => {
    isDuplicateFixConfirmOpen = true;
    renderApp();
  },
  'fix-duplicates-no': () => {
    isDuplicateFixConfirmOpen = false;
    renderApp();
  },
  'fix-duplicates-yes': () => {
    isDuplicateFixConfirmOpen = false;
    const count = fixDuplicateRecords(); // 04-state-and-storage.js
    renderApp();
    showToast(count > 0 ? '同じ記録を1つにしました' : '直すものはありませんでした');
  },
  'copy-text': () => copyTextDialogContent(),
  'undo-import': () => {
    isImportUndoConfirmOpen = true;
    renderApp();
  },
  'undo-import-no': () => {
    isImportUndoConfirmOpen = false;
    renderApp();
  },
  'undo-import-yes': () => {
    isImportUndoConfirmOpen = false;
    undoLastImport();
  },
  'show-flipped': () => {
    isFlippedListOpen = true;
    renderApp();
  },
  'hide-flipped': () => {
    isFlippedListOpen = false;
    renderApp();
  },
  'delete-flipped-yes': () => {
    isFlippedListOpen = false;
    deleteFlippedCopies();
  },

  // --- 設定 ---
  'add-rule': () => addRuleFromForm(),
  'save-recurring': () => saveRecurringFromForm(),
  'edit-recurring': (button) => startRecurringEdit(Number(button.dataset.index)),
  'cancel-recurring': () => cancelRecurringEdit(),
  'delete-recurring': (button) => {
    deletingRecurringIndex = Number(button.dataset.index);
    renderApp();
  },
  'delete-recurring-no': () => {
    deletingRecurringIndex = null;
    renderApp();
  },
  'delete-recurring-yes': (button) => deleteRecurringConfirmed(Number(button.dataset.index)),
  'recur-from-found': (button) => startRecurringFromFound(Number(button.dataset.index)),
  'edit-rule': (button) => startRuleEdit(Number(button.dataset.index)),
  'cancel-rule-edit': () => cancelRuleEdit(),
  'delete-rule': (button) => askDeleteRule(Number(button.dataset.index)),
  'delete-rule-yes': () => deleteRuleConfirmed(),
  'delete-rule-no': () => askDeleteRule(-1),
  'wipe': () => {
    isWipeConfirmOpen = true;
    renderApp();
  },
  'wipe-no': () => {
    isWipeConfirmOpen = false;
    renderApp();
  },
  'wipe-yes': () => {
    // 「削除」と入力したときだけ消す（ボタンも、入力するまで押せない）
    const word = findOne('#wipeConfirmWord');
    if (!word || !isDeleteWordTyped(word.value)) {
      return;
    }
    isWipeConfirmOpen = false;
    replaceAllData(createEmptyProfile(), {});
    showToast('すべてのデータを削除しました');
  },

  // --- 制度データのお知らせ・報告 ---
  'dismiss-rule-alerts': () => dismissRuleAlerts(),
  'copy-report': () => copyDiagnostics(),

  // --- 暗号化ロック ---
  'enable-lock': () => enableLockFromForm(),
  'lock-now': () => lockNow(),
  'open-lock-dialog': () => openLockDialog(),
  'disable-lock': () => {
    isDisableLockConfirmOpen = true;
    renderApp();
  },
  'disable-lock-no': () => {
    isDisableLockConfirmOpen = false;
    renderApp();
  },
  'disable-lock-yes': () => disableLockConfirmed(),
  'unlock-biometric': () => unlockWithBiometric(),
  'biometric-check': () => biometricCheckPassphrase(),
  'biometric-register': () => biometricRegister(),
  'biometric-offer-dismiss': () => {
    dismissBiometricOffer();
    renderApp();
    showToast('あとで「設定」→「セキュリティ」からも登録できます');
  },
  'biometric-confirm': () => biometricConfirm(),
  'biometric-cancel': () => {
    forgetBiometricPending();
    renderApp();
  },
  'biometric-forget': () => {
    forgetBiometric();
    renderApp();
    showToast('この端末の Face ID をやめました');
  },
  'forget-lock': () => {
    findOne('#lockForgetConfirm').hidden = false;
    findOne('#lockForgetWord').focus();
  },
  'forget-lock-no': () => resetForgetConfirm(),
  'forget-lock-yes': () => {
    // 「削除」と入力したときだけ消す（ボタンも、入力するまで押せない）
    if (isDeleteWordTyped(findOne('#lockForgetWord').value)) {
      wipeEncryptedData();
    }
  },

  // --- AI ---
  // --- Claude と話す（18-ai-features.js） ---
  'chat-send': () => sendChatFromInput(),
  'chat-ask': (button) => askClaude(button.dataset.text),
  'chat-stop': () => stopClaude(),
  'chat-clear': () => {
    isChatClearConfirmOpen = true;
    renderApp();
  },
  'chat-clear-no': () => {
    isChatClearConfirmOpen = false;
    renderApp();
  },
  'chat-clear-yes': () => clearChatConfirmed(),
  'go-chat': () => goToChat(),
  'open-claude-summary': () => openClaudeSummary(),
  // --- Claude が整理する（18b-ai-organize.js）。確認は出さず、あとで「元に戻す」 ---
  'organize-now': () => organizeFromButton(),
  'organize-undo': () => undoOrganize(),
  'organize-close': () => closeOrganizeResult(),
  'organize-copy-open': () => openOrganizeCopy(),
  'organize-paste-open': () => openOrganizePaste(),
  'organize-paste-apply': () => applyOrganizePaste(),

  // --- ダイアログ ---
  'close-dialog': (button) => button.closest('dialog').close(),
};


/* ===========================================================
   4. 起動
   =========================================================== */

/**
 * アプリ本体のファイルを覚えておく係（sw.js）を登録する。
 * Claude の中で開いているとき（window.claude がある）や、https でないときは何もしない。
 */
function registerServiceWorker() {
  if (window.claude || !('serviceWorker' in navigator)) {
    return;
  }
  const isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (location.protocol !== 'https:' && !isLocal) {
    return;
  }
  navigator.serviceWorker.register('sw.js').catch(() => {
    // 登録できなくても、アプリはふつうに使えるので何もしない
  });
}

function start() {
  // 画面のどこかが押されたら、data-action の名前で ACTIONS を探して実行
  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button || button.disabled) {
      return;
    }
    const action = ACTIONS[button.dataset.action];
    if (action) {
      event.preventDefault();
      action(button, event);
    }
  });

  // ダイアログの外側（暗いところ）を押したら閉じる。ただし、
  //   ・ロック画面は閉じない
  //   ・押し始めがダイアログの中だった（文字を選んで外で指を離した）ときは閉じない
  //   ・入力の途中なら閉じない（うっかり押して、打った内容が消えないように）
  for (const dialog of findAll('dialog')) {
    let pressStartedOutside = false;
    dialog.addEventListener('pointerdown', (event) => {
      pressStartedOutside = event.target === dialog;
    });
    dialog.addEventListener('input', () => {
      dialog.dataset.typed = '1';
    });
    dialog.addEventListener('close', () => {
      delete dialog.dataset.typed;
    });
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog || !pressStartedOutside || dialog.id === 'lockDialog') {
        return;
      }
      if (dialog.dataset.typed) {
        showToast('入力の途中なので閉じません。閉じるときは右上の × を押してください');
        return;
      }
      dialog.close();
    });
  }

  // 画面の幅が変わったら、グラフを描き直す（0.15秒待ってから1回だけ）
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(redrawCharts, 150);
  });

  // バックアップのファイルが選ばれたら読み込む
  findOne('#restoreFile').addEventListener('change', (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) {
      readBackupFile(file);
    }
  });

  setupTransactionDialog();
  setupAccountDialog();
  setupLockDialog();
  setupSwipe();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      catchUpWithToday();
    }
  });
  enablePressedLook();
  setupChartDismiss(); // 07-charts.js
  fillIcons(document);

  // URL の最後が #cards などなら、その画面から始める（あとで変わったときも追いかける）
  const hashScreen = location.hash.replace('#', '');
  if (SCREENS[hashScreen]) {
    appState.screen = hashScreen;
  }
  window.addEventListener('hashchange', () => {
    const screenName = location.hash.replace('#', '');
    if (SCREENS[screenName] && screenName !== appState.screen) {
      goToScreen(screenName);
    }
  });

  registerServiceWorker(); // ホーム画面に追加したアプリを、電波が弱くても開けるようにする
  renderApp();        // まず「読み込み中」を表示
  startStorage();     // データを読み込む（終わったら自動で描き直す）
  connectDownloads(); // ファイル保存の機能を調べる
  connectAiFeatures(); // Claude の機能を調べる
}

start();
