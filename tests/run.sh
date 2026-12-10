#!/bin/sh
# ===========================================================
# tests/run.sh  ―  自動テストを実行する
# -----------------------------------------------------------
# 使い方: プロジェクトのいちばん上のフォルダで  sh tests/run.sh
#
# しくみ:
#   1. 計算に必要な js ファイルを1つにつなげる（画面を作るファイルは除く）
#   2. テスト用のかんたんな代役（print など）を先頭に足す
#   3. node（Node.js）か jsc（Macに入っているJavaScript実行機）で実行する
#
# 合格なら終了コード 0、不合格なら 1 を返します。
# ===========================================================

cd "$(dirname "$0")/.." || exit 1

BUNDLE="$(mktemp -t mamecho-test.XXXXXX)"

# 0. すべての js ファイルに書き間違い（文法のまちがい）がないかを先に確かめる
#    （画面を作るファイルは下のテストでは読まないので、ここで見ておかないと、アプリが開かなくなる失敗に気づけない）
if command -v node >/dev/null 2>&1; then
  for FILE in js/*.js sw.js; do
    if ! node --check "$FILE" 2>/tmp/mamecho-syntax.txt; then
      echo "書き間違いがあります: $FILE"
      cat /tmp/mamecho-syntax.txt
      rm -f /tmp/mamecho-syntax.txt "$BUNDLE"
      exit 1
    fi
  done
  # ブラウザと同じように全部を1つにつなげても、同じ名前の二重定義などがないか
  ALL_JS="$(mktemp -t mamecho-all.XXXXXX).js"
  cat js/vendor/papaparse.min.js js/[0-9]*.js > "$ALL_JS"
  if ! node --check "$ALL_JS" 2>/tmp/mamecho-syntax.txt; then
    echo "ファイルをつなげると書き間違いになります（同じ名前を2回使っていないか見てください）"
    cat /tmp/mamecho-syntax.txt
    rm -f /tmp/mamecho-syntax.txt "$ALL_JS" "$BUNDLE"
    exit 1
  fi
  rm -f /tmp/mamecho-syntax.txt "$ALL_JS"
fi

# 同じ名前の関数（function）が2つないか（あとから読んだほうが、前のほうを黙って消してしまうため）
#   （テストのファイルも、アプリのファイルとつなげて動かすので、いっしょに調べる）
DUPLICATE_FUNCTIONS="$(cat js/[0-9]*.js tests/tests.js tests/patterns.js tests/finish.js | grep -oE '^(async )?function [A-Za-z0-9_]+' | sed 's/^async //' | sort | uniq -d)"
if [ -n "$DUPLICATE_FUNCTIONS" ]; then
  echo "同じ名前の関数が2つあります（どちらかの名前を変えてください）:"
  echo "$DUPLICATE_FUNCTIONS"
  rm -f "$BUNDLE"
  exit 1
fi

JSC="/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"

# 安全の見張り: 外へ送る部品がないか・CSP が変わっていないか・02 がデータだけか など（くわしくは tests/security-check.js）
if command -v node >/dev/null 2>&1; then
  node tests/security-check.js || { rm -f "$BUNDLE"; exit 1; }
elif [ -x "$JSC" ]; then
  "$JSC" tests/security-check.js || { rm -f "$BUNDLE"; exit 1; }
fi

# 電波がなくても開けるように、sw.js の覚えておくファイルに、すべての js が入っているか
for FILE in js/*.js js/vendor/*.js; do
  if ! grep -q "'./$FILE'" sw.js; then
    echo "sw.js の APP_FILES に $FILE がありません（電波がないと開けなくなります）"
    rm -f "$BUNDLE"
    exit 1
  fi
done

# テストは3つのファイルをつなげて動かす:
#   tests.js（1つずつの例）→ patterns.js（全パターン）→ finish.js（暗号のテストと結果の表示）

# 1行目: node で動かすときの print の代役（jsc には最初から print がある）
{
  echo "if (typeof print === 'undefined') { var print = function (text) { console.log(text); }; }"
  # CSV を読む部品（PapaParse）。node では module.exports に入るので、Papa という名前でも使えるようにする
  cat js/vendor/papaparse.min.js
  echo ""
  echo "if (typeof Papa === 'undefined' && typeof module !== 'undefined') { var Papa = module.exports; }"
  cat js/01-categories.js js/02-card-companies.js js/03-helpers.js js/04-state-and-storage.js \
      js/05-calculations.js js/06-credit-card-billing.js js/07-charts.js js/17-csv-and-backup.js js/17b-pdf-statement.js \
      js/18-ai-features.js js/18b-ai-organize.js js/19-sample-data.js js/21-encryption-lock.js js/22-take-home-pay.js
  cat tests/tests.js tests/patterns.js tests/finish.js
} > "$BUNDLE"

if command -v node >/dev/null 2>&1; then
  node "$BUNDLE"
  STATUS=$?
elif [ -x "$JSC" ]; then
  "$JSC" "$BUNDLE"
  STATUS=$?
else
  echo "node も jsc も見つかりません。Node.js をインストールしてください。"
  STATUS=2
fi

rm -f "$BUNDLE"
exit $STATUS
