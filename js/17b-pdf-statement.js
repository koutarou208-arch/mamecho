/* ===========================================================
   17b-pdf-statement.js  ―  カードの明細書（PDF）を読む
   -----------------------------------------------------------
   カード会社のサイトで保存した「ご利用代金明細書」の PDF から、
   1件ずつの明細（日付・お店・金額・支払い方法）を取り出して、
   CSV と同じ取り込みの画面（17-csv-and-backup.js）に渡します。

   ■ しくみ（よその部品は使わない。この端末の中だけで読む）
     1. PDF の中身は「部品（オブジェクト）」の集まり。ページ・文字の形（フォント）・
        ページに文字を書く命令（コンテンツ）を探す
     2. コンテンツは縮めてある（FlateDecode）ので、ブラウザの道具（DecompressionStream）で元に戻す
     3. 「この位置にこの文字を書く」という命令を読んで、文字と位置（x, y）を集める
     4. 同じ高さ（y）の文字を1行にまとめて、左から並べる → 明細書の表の1行になる
     5. 行の形から、明細の1件（日付・お店・金額・支払い方法・分割の予定）を読み取る

   ■ 読めるもの・読めないもの
     読める   … エポスカードの「ご利用代金明細書」（ほかのカード会社の明細書も、
                「日付 お店 金額」の形の行なら、1回払いとして読む）
     読めない … パスワード付きの PDF、写真（スキャン）の PDF、新しい形でしまってある PDF（ObjStm）
     読めないときは、理由を出して、CSV を使うよう案内する

   画面にさわらない関数（文字を読む・行を読む）はテストがあります（tests/tests.js）。
   =========================================================== */


/* ===========================================================
   1. PDF の部品（オブジェクト）を集める
   =========================================================== */

/** バイトの並び（Uint8Array）を、1バイト1文字の文字にする（PDF の形を読むため。日本語はここでは読まない） */
function pdfBytesToLatin1(bytes) {
  let text = '';
  const chunk = 8192;
  for (let start = 0; start < bytes.length; start += chunk) {
    text += String.fromCharCode.apply(null, bytes.subarray(start, start + chunk));
  }
  return text;
}

/**
 * 「<<」から始まる辞書の、閉じる「>>」の次の位置を返す（入れ子の << >> と、( ) の文字列を数えながら進む）。
 *   text … PDF の文字  start … 「<<」の位置
 */
function pdfDictEnd(text, start) {
  let depth = 0;
  let index = start;
  while (index < text.length) {
    const char = text[index];
    if (char === '(') {
      index = pdfLiteralStringEnd(text, index);
      continue;
    }
    if (char === '<' && text[index + 1] === '<') {
      depth = depth + 1;
      index = index + 2;
      continue;
    }
    if (char === '>' && text[index + 1] === '>') {
      depth = depth - 1;
      index = index + 2;
      if (depth === 0) {
        return index;
      }
      continue;
    }
    index = index + 1;
  }
  return text.length;
}

/** 「(」から始まる文字列の、閉じる「)」の次の位置を返す（\( \) と入れ子のかっこに気をつける） */
function pdfLiteralStringEnd(text, start) {
  let depth = 0;
  let index = start;
  while (index < text.length) {
    const char = text[index];
    if (char === '\\') {
      index = index + 2;
      continue;
    }
    if (char === '(') {
      depth = depth + 1;
    } else if (char === ')') {
      depth = depth - 1;
      if (depth === 0) {
        return index + 1;
      }
    }
    index = index + 1;
  }
  return text.length;
}

/**
 * PDF の中の部品（オブジェクト）をすべて集める。
 * 返す形: Map（番号 → { dict: 辞書の文字（なければ ''）, value: 辞書でない値の文字, streamStart, streamEnd }）
 * 同じ番号が2回あれば、あと（書き足された新しいほう）を使う。
 */
function collectPdfObjects(text) {
  const objects = new Map();
  const pattern = /(\d+)\s+(\d+)\s+obj\b/g;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const number = Number(match[1]);
    let index = match.index + match[0].length;
    while (/\s/.test(text[index] || '')) {
      index = index + 1;
    }
    const object = { dict: '', value: '', streamStart: -1, streamEnd: -1 };
    if (text.startsWith('<<', index)) {
      const dictEnd = pdfDictEnd(text, index);
      object.dict = text.slice(index, dictEnd);
      index = dictEnd;
      while (/\s/.test(text[index] || '')) {
        index = index + 1;
      }
      if (text.startsWith('stream', index)) {
        index = index + 6;
        if (text[index] === '\r') {
          index = index + 1;
        }
        if (text[index] === '\n') {
          index = index + 1;
        }
        object.streamStart = index;
        // 長さはあとで決める（長さが別の部品に書いてあることがあるため）。ひとまず endstream の前まで
        const endStream = text.indexOf('endstream', index);
        object.streamEnd = endStream === -1 ? text.length : endStream;
      }
    } else {
      const endObject = text.indexOf('endobj', index);
      object.value = text.slice(index, endObject === -1 ? index + 50 : endObject).trim();
    }
    objects.set(number, object);
    if (object.streamEnd > 0) {
      pattern.lastIndex = object.streamEnd; // 中身（縮めたデータ）の中は探さない
    }
  }
  // 長さ（/Length）が分かるものは、その長さで切り直す（endstream の文字が中身に入っていても大丈夫なように）
  for (const object of objects.values()) {
    if (object.streamStart < 0) {
      continue;
    }
    const lengthText = pdfDictValue(object.dict, 'Length');
    let length = Number(lengthText);
    const reference = pdfReference(lengthText);
    if (reference !== null && objects.has(reference)) {
      length = Number(objects.get(reference).value);
    }
    if (Number.isInteger(length) && length >= 0 && object.streamStart + length <= text.length) {
      object.streamEnd = object.streamStart + length;
    }
  }
  return objects;
}

/**
 * 辞書の文字から、名前（key）の値を文字で取り出す（なければ ''）。
 * 値が辞書（<<…>>）・配列（[…]）・参照（12 0 R）・名前（/Abc）・数・文字列のどれでも、そのまま返す。
 */
function pdfDictValue(dict, key) {
  const pattern = new RegExp('/' + key + '(?![A-Za-z0-9])');
  let depth = 0;
  // 外側の辞書のすぐ中の名前だけを見る（中の辞書の同じ名前とまちがえないように）
  for (let index = 0; index < dict.length; index++) {
    const char = dict[index];
    if (char === '(') {
      index = pdfLiteralStringEnd(dict, index) - 1;
      continue;
    }
    if (char === '<' && dict[index + 1] === '<') {
      depth = depth + 1;
      index = index + 1;
      continue;
    }
    if (char === '>' && dict[index + 1] === '>') {
      depth = depth - 1;
      index = index + 1;
      continue;
    }
    if (depth === 1 && char === '/' && pattern.test(dict.slice(index, index + key.length + 2))) {
      let start = index + 1 + key.length;
      while (/\s/.test(dict[start] || '')) {
        start = start + 1;
      }
      return pdfValueAt(dict, start);
    }
  }
  return '';
}

/** 文字の start の位置から始まる、値1つ分の文字を返す */
function pdfValueAt(text, start) {
  if (text.startsWith('<<', start)) {
    return text.slice(start, pdfDictEnd(text, start));
  }
  if (text[start] === '[') {
    let depth = 0;
    for (let index = start; index < text.length; index++) {
      if (text[index] === '(') {
        index = pdfLiteralStringEnd(text, index) - 1;
        continue;
      }
      if (text[index] === '[') {
        depth = depth + 1;
      } else if (text[index] === ']') {
        depth = depth - 1;
        if (depth === 0) {
          return text.slice(start, index + 1);
        }
      }
    }
    return text.slice(start);
  }
  if (text[start] === '(') {
    return text.slice(start, pdfLiteralStringEnd(text, start));
  }
  const reference = /^(\d+)\s+(\d+)\s+R/.exec(text.slice(start, start + 30));
  if (reference) {
    return reference[0];
  }
  const simple = /^[^\s/<>\[\]()]*|^\/[^\s/<>\[\]()]*/.exec(text.slice(start));
  if (text[start] === '/') {
    return /^\/[^\s/<>\[\]()]*/.exec(text.slice(start))[0];
  }
  return simple ? simple[0] : '';
}

/** 「12 0 R」の形なら 12 を、ちがえば null を返す */
function pdfReference(valueText) {
  const match = /^(\d+)\s+\d+\s+R$/.exec(String(valueText).trim());
  return match ? Number(match[1]) : null;
}

/** 値が参照なら、その部品の辞書（なければ値）をたどって返す */
function pdfResolve(objects, valueText) {
  const reference = pdfReference(valueText);
  if (reference === null) {
    return valueText;
  }
  const object = objects.get(reference);
  if (!object) {
    return '';
  }
  return object.dict || object.value;
}


/* ===========================================================
   2. ページと文字の形（フォント）
   =========================================================== */

/**
 * ページの部品を、ページの順に返す（Pages の Kids をたどる）。
 * 返す形: [{ number, dict }]
 */
function pdfPagesInOrder(objects) {
  const pages = [];
  let root = null;
  for (const [number, object] of objects) {
    if (/\/Type\s*\/Pages(?![A-Za-z])/.test(object.dict) && !/\/Parent\s/.test(object.dict)) {
      root = number;
    }
  }
  function walk(number, depth) {
    const object = objects.get(number);
    if (!object || depth > 20) {
      return;
    }
    if (/\/Type\s*\/Pages(?![A-Za-z])/.test(object.dict)) {
      const kids = pdfDictValue(object.dict, 'Kids');
      const pattern = /(\d+)\s+\d+\s+R/g;
      let match;
      while ((match = pattern.exec(kids)) !== null) {
        walk(Number(match[1]), depth + 1);
      }
    } else if (/\/Type\s*\/Page(?![A-Za-z])/.test(object.dict)) {
      pages.push({ number: number, dict: object.dict });
    }
  }
  if (root !== null) {
    walk(root, 0);
  }
  // Pages が見つからないときは、出てきた順に Page を集める
  if (pages.length === 0) {
    for (const [number, object] of objects) {
      if (/\/Type\s*\/Page(?![A-Za-z])/.test(object.dict)) {
        pages.push({ number: number, dict: object.dict });
      }
    }
  }
  return pages;
}

/** ページの Resources（文字の形の一覧などが入っている辞書）を探す（親の Pages から受けつぐこともある） */
function pdfPageResources(objects, pageDict) {
  let dict = pageDict;
  for (let depth = 0; depth < 20 && dict; depth++) {
    const resources = pdfDictValue(dict, 'Resources');
    if (resources) {
      return pdfResolve(objects, resources);
    }
    const parent = pdfReference(pdfDictValue(dict, 'Parent'));
    dict = parent !== null && objects.get(parent) ? objects.get(parent).dict : '';
  }
  return '';
}

/**
 * ToUnicode（文字の番号 → Unicode の表）を読む。
 * 返す形: { map: Map（番号 → 文字）, bytes: 1文字が何バイトか（1 か 2） }
 */
function parseToUnicodeCmap(cmapText) {
  const map = new Map();
  let bytes = 1;
  const hexToText = (hex) => {
    let result = '';
    for (let index = 0; index + 4 <= hex.length; index += 4) {
      result += String.fromCharCode(parseInt(hex.slice(index, index + 4), 16));
    }
    return result;
  };
  const codespace = /begincodespacerange\s*<([0-9A-Fa-f]+)>/.exec(cmapText);
  if (codespace && codespace[1].length >= 4) {
    bytes = 2;
  }
  const charBlocks = cmapText.match(/beginbfchar([\s\S]*?)endbfchar/g) || [];
  for (const block of charBlocks) {
    const pattern = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g;
    let match;
    while ((match = pattern.exec(block)) !== null) {
      map.set(parseInt(match[1], 16), hexToText(match[2]));
      if (match[1].length >= 4) {
        bytes = 2;
      }
    }
  }
  const rangeBlocks = cmapText.match(/beginbfrange([\s\S]*?)endbfrange/g) || [];
  for (const block of rangeBlocks) {
    const pattern = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<[0-9A-Fa-f]*>|\[[^\]]*\])/g;
    let match;
    while ((match = pattern.exec(block)) !== null) {
      const first = parseInt(match[1], 16);
      const last = parseInt(match[2], 16);
      if (match[1].length >= 4) {
        bytes = 2;
      }
      if (last - first > 65535) {
        continue;
      }
      if (match[3].startsWith('[')) {
        const items = match[3].match(/<([0-9A-Fa-f]*)>/g) || [];
        for (let offset = 0; offset < items.length && first + offset <= last; offset++) {
          map.set(first + offset, hexToText(items[offset].slice(1, -1)));
        }
      } else {
        const start = match[3].slice(1, -1);
        const baseCode = parseInt(start.slice(-4), 16);
        for (let code = first; code <= last; code++) {
          map.set(code, hexToText(start.slice(0, -4)) + String.fromCharCode(baseCode + (code - first)));
        }
      }
    }
  }
  return { map: map, bytes: bytes };
}

/**
 * 文字の形（フォント）ごとに、文字の番号を Unicode にもどす方法を決める。
 *   'ucs2'  … 日本語の形で、番号がそのまま Unicode（UniJIS-UCS2 など）
 *   'cmap'  … ToUnicode の表で引く
 *   'latin' … 1バイト1文字（英数字）
 * 返す形: Map（ページでの名前 /F1 など → { kind, cmap }）
 */
function pdfFontDecoders(objects, resourcesDict, inflated) {
  const decoders = new Map();
  const fontList = pdfResolve(objects, pdfDictValue(resourcesDict, 'Font'));
  const pattern = /\/([^\s/<>\[\]()]+)\s+(\d+)\s+\d+\s+R/g;
  let match;
  while ((match = pattern.exec(fontList)) !== null) {
    const fontObject = objects.get(Number(match[2]));
    const fontDict = fontObject ? fontObject.dict : '';
    const encoding = pdfDictValue(fontDict, 'Encoding');
    const toUnicode = pdfReference(pdfDictValue(fontDict, 'ToUnicode'));
    if (toUnicode !== null && inflated.has(toUnicode)) {
      decoders.set(match[1], { kind: 'cmap', cmap: parseToUnicodeCmap(inflated.get(toUnicode)) });
    } else if (/UCS2|UTF16/i.test(encoding)) {
      decoders.set(match[1], { kind: 'ucs2', cmap: null });
    } else {
      decoders.set(match[1], { kind: 'latin', cmap: null });
    }
  }
  return decoders;
}

/** 文字列のバイト（1バイト1文字の文字）を、文字の形に合わせて読める文字にする */
function decodePdfString(raw, decoder) {
  const kind = decoder ? decoder.kind : 'latin';
  let result = '';
  if (kind === 'ucs2') {
    for (let index = 0; index + 1 < raw.length; index += 2) {
      result += String.fromCharCode(raw.charCodeAt(index) * 256 + raw.charCodeAt(index + 1));
    }
    return result;
  }
  if (kind === 'cmap') {
    const step = decoder.cmap.bytes;
    for (let index = 0; index + step <= raw.length; index += step) {
      const code = step === 2 ? raw.charCodeAt(index) * 256 + raw.charCodeAt(index + 1) : raw.charCodeAt(index);
      const text = decoder.cmap.map.get(code);
      result += text === undefined ? '' : text;
    }
    return result;
  }
  return raw;
}


/* ===========================================================
   3. ページに文字を書く命令を読む（文字と位置を集める）
   =========================================================== */

/** 文字列の中身（( ) の中）の、\n などの書き方を、元のバイトにもどす */
function unescapePdfLiteral(inner) {
  let result = '';
  for (let index = 0; index < inner.length; index++) {
    const char = inner[index];
    if (char !== '\\') {
      result += char;
      continue;
    }
    index = index + 1;
    const next = inner[index];
    const simple = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' };
    if (next in simple) {
      result += simple[next];
    } else if (/[0-7]/.test(next || '')) {
      let octal = next;
      while (octal.length < 3 && /[0-7]/.test(inner[index + 1] || '')) {
        index = index + 1;
        octal += inner[index];
      }
      result += String.fromCharCode(parseInt(octal, 8) & 255);
    } else if (next === '\r') {
      if (inner[index + 1] === '\n') {
        index = index + 1; // 行の続き（改行は入れない）
      }
    } else if (next !== '\n' && next !== undefined) {
      result += next;
    }
  }
  return result;
}

/** 2つの行列（[a b c d e f]）をかける（first のあとに second） */
function multiplyPdfMatrix(first, second) {
  return [
    first[0] * second[0] + first[1] * second[2],
    first[0] * second[1] + first[1] * second[3],
    first[2] * second[0] + first[3] * second[2],
    first[2] * second[1] + first[3] * second[3],
    first[4] * second[0] + first[5] * second[2] + second[4],
    first[4] * second[1] + first[5] * second[3] + second[5],
  ];
}

/**
 * 1ページ分の命令（コンテンツ）を読んで、書かれた文字と位置を集める。
 *   content  … 元にもどしたコンテンツ（1バイト1文字の文字）
 *   decoders … pdfFontDecoders の結果
 * 返す形: [{ x, y, text }]（y は下から。大きいほど上）
 */
function extractPdfTextItems(content, decoders) {
  const items = [];
  const stack = []; // 値（数・名前・文字列・配列）を、命令が来るまでためる
  let ctm = [1, 0, 0, 1, 0, 0];
  const savedCtm = [];
  let textMatrix = [1, 0, 0, 1, 0, 0];
  let lineMatrix = [1, 0, 0, 1, 0, 0];
  let leading = 0;
  let decoder = null;

  function place(raw) {
    const text = decodePdfString(raw, decoder);
    if (text.trim() === '') {
      return;
    }
    const matrix = multiplyPdfMatrix(textMatrix, ctm);
    items.push({ x: matrix[4], y: matrix[5], text: text });
  }
  function moveLine(tx, ty) {
    lineMatrix = multiplyPdfMatrix([1, 0, 0, 1, tx, ty], lineMatrix);
    textMatrix = lineMatrix.slice();
  }
  function numbers(count) {
    const values = stack.slice(-count).map((value) => Number(value.number));
    return values.length === count && values.every((value) => Number.isFinite(value)) ? values : null;
  }

  let index = 0;
  const length = content.length;
  while (index < length) {
    const char = content[index];
    // すき間
    if (/\s/.test(char)) {
      index = index + 1;
      continue;
    }
    // 注釈（%から行の終わりまで）
    if (char === '%') {
      while (index < length && content[index] !== '\n' && content[index] !== '\r') {
        index = index + 1;
      }
      continue;
    }
    // 文字列 ( … )
    if (char === '(') {
      const end = pdfLiteralStringEnd(content, index);
      stack.push({ string: unescapePdfLiteral(content.slice(index + 1, end - 1)) });
      index = end;
      continue;
    }
    // 辞書 << … >> は読み飛ばす（命令の値として使わない）
    if (char === '<' && content[index + 1] === '<') {
      index = pdfDictEnd(content, index);
      stack.push({ dict: true });
      continue;
    }
    // 16進の文字列 < … >
    if (char === '<') {
      const end = content.indexOf('>', index);
      let hex = content.slice(index + 1, end === -1 ? length : end).replace(/[^0-9A-Fa-f]/g, '');
      if (hex.length % 2 === 1) {
        hex += '0';
      }
      let raw = '';
      for (let position = 0; position < hex.length; position += 2) {
        raw += String.fromCharCode(parseInt(hex.slice(position, position + 2), 16));
      }
      stack.push({ string: raw });
      index = end === -1 ? length : end + 1;
      continue;
    }
    // 配列 [ … ]（TJ で使う）
    if (char === '[') {
      stack.push({ arrayStart: true });
      index = index + 1;
      continue;
    }
    if (char === ']') {
      const parts = [];
      while (stack.length > 0 && !stack[stack.length - 1].arrayStart) {
        parts.unshift(stack.pop());
      }
      stack.pop();
      stack.push({ array: parts });
      index = index + 1;
      continue;
    }
    // 名前 /Abc
    if (char === '/') {
      const match = /^\/[^\s/<>\[\]()%{}]*/.exec(content.slice(index, index + 128));
      stack.push({ name: match[0].slice(1) });
      index = index + match[0].length;
      continue;
    }
    // 数
    const numberMatch = /^[+-]?(\d+\.?\d*|\.\d+)/.exec(content.slice(index, index + 32));
    if (numberMatch) {
      stack.push({ number: numberMatch[0] });
      index = index + numberMatch[0].length;
      continue;
    }
    // 命令（英字・' ・"）
    const operatorMatch = /^[A-Za-z'"*]+/.exec(content.slice(index, index + 16));
    if (!operatorMatch) {
      index = index + 1;
      continue;
    }
    const operator = operatorMatch[0];
    index = index + operator.length;

    if (operator === 'BI') {
      // 文字の中に埋めこまれた小さな絵（インライン画像）は、EI まで飛ばす
      const end = content.indexOf('EI', index);
      index = end === -1 ? length : end + 2;
    } else if (operator === 'q') {
      savedCtm.push(ctm.slice());
    } else if (operator === 'Q') {
      ctm = savedCtm.length > 0 ? savedCtm.pop() : [1, 0, 0, 1, 0, 0];
    } else if (operator === 'cm') {
      const values = numbers(6);
      if (values) {
        ctm = multiplyPdfMatrix(values, ctm);
      }
    } else if (operator === 'BT') {
      textMatrix = [1, 0, 0, 1, 0, 0];
      lineMatrix = [1, 0, 0, 1, 0, 0];
    } else if (operator === 'Tf') {
      const nameItem = stack[stack.length - 2];
      decoder = nameItem && nameItem.name !== undefined ? (decoders.get(nameItem.name) || null) : null;
    } else if (operator === 'Tm') {
      const values = numbers(6);
      if (values) {
        textMatrix = values;
        lineMatrix = values.slice();
      }
    } else if (operator === 'Td' || operator === 'TD') {
      const values = numbers(2);
      if (values) {
        if (operator === 'TD') {
          leading = -values[1];
        }
        moveLine(values[0], values[1]);
      }
    } else if (operator === 'TL') {
      const values = numbers(1);
      if (values) {
        leading = values[0];
      }
    } else if (operator === 'T*') {
      moveLine(0, -leading);
    } else if (operator === 'Tj' || operator === "'" || operator === '"') {
      if (operator !== 'Tj') {
        moveLine(0, -leading);
      }
      const top = stack[stack.length - 1];
      if (top && top.string !== undefined) {
        place(top.string);
      }
    } else if (operator === 'TJ') {
      const top = stack[stack.length - 1];
      if (top && top.array) {
        let raw = '';
        for (const part of top.array) {
          if (part.string !== undefined) {
            raw += part.string;
          }
        }
        place(raw);
      }
    }
    stack.length = 0; // 命令を1つ読んだら、ためた値は使い終わり
  }
  return items;
}

/**
 * 文字を、同じ高さごとに1行にまとめる（上の行から。1行の中は左から）。
 * 返す形: [{ page, y, cells: [{ x, text }], text: 行の文字（すき間は空白1つ） }]
 */
function groupPdfLines(items, page) {
  const sorted = items.slice().sort((a, b) => (b.y - a.y) || (a.x - b.x));
  const lines = [];
  for (const item of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - item.y) <= 2) {
      last.cells.push({ x: item.x, text: item.text });
    } else {
      lines.push({ page: page, y: item.y, cells: [{ x: item.x, text: item.text }] });
    }
  }
  for (const line of lines) {
    line.cells.sort((a, b) => a.x - b.x);
    line.text = line.cells.map((cell) => cell.text.trim()).filter((text) => text !== '').join(' ');
  }
  return lines;
}


/* ===========================================================
   4. PDF のファイルから行を取り出す（ここだけが非同期。縮めたデータを元にもどすため）
   =========================================================== */

/** FlateDecode で縮めたデータを元にもどす（ブラウザの DecompressionStream を使う） */
async function inflatePdfStream(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

/**
 * PDF のバイトから、ページごとの行を取り出す。
 *   bytes   … PDF のファイルの中身（Uint8Array）
 *   inflate … 縮めたデータを元にもどす関数（ふつうは inflatePdfStream。テストでは差しかえる）
 * 返す形: { lines: [...]（groupPdfLines の形。全ページ分）, problem: 読めなかった理由（読めたら ''） }
 */
async function readPdfLines(bytes, inflate) {
  const text = pdfBytesToLatin1(bytes);
  if (!text.startsWith('%PDF')) {
    return { lines: [], problem: 'PDF のファイルではありません。' };
  }
  if (/\/Encrypt\s/.test(text)) {
    return { lines: [], problem: 'パスワード付き（鍵のかかった）PDF は読めません。カード会社のサイトで CSV を保存して取り込んでください。' };
  }
  const objects = collectPdfObjects(text);
  const pages = pdfPagesInOrder(objects);
  if (pages.length === 0) {
    const packed = [...objects.values()].some((object) => /\/Type\s*\/ObjStm/.test(object.dict));
    return { lines: [], problem: packed ? 'この PDF は、まだ読めない形でしまわれています。CSV を使ってください。' : 'PDF のページが見つかりませんでした。' };
  }

  // 縮めたデータを元にもどす（コンテンツと ToUnicode だけ。絵は使わない）
  const inflated = new Map();
  async function streamText(number) {
    if (inflated.has(number)) {
      return inflated.get(number);
    }
    const object = objects.get(number);
    if (!object || object.streamStart < 0) {
      return '';
    }
    const raw = bytes.subarray(object.streamStart, object.streamEnd);
    const filter = pdfDictValue(object.dict, 'Filter');
    let data = raw;
    if (/FlateDecode/.test(filter)) {
      try {
        data = await inflate(raw);
      } catch (error) {
        data = new Uint8Array(0); // こわれていて元にもどせない部品は、読まない
      }
    } else if (filter !== '') {
      data = new Uint8Array(0); // ほかの縮め方（画像用など）は読まない
    }
    const result = pdfBytesToLatin1(data);
    inflated.set(number, result);
    return result;
  }

  const lines = [];
  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const page = pages[pageIndex];
    const resources = pdfPageResources(objects, page.dict);
    // ToUnicode の表を先に元にもどしておく
    const fontList = pdfResolve(objects, pdfDictValue(resources, 'Font'));
    const fontPattern = /(\d+)\s+\d+\s+R/g;
    let fontMatch;
    while ((fontMatch = fontPattern.exec(fontList)) !== null) {
      const fontObject = objects.get(Number(fontMatch[1]));
      const toUnicode = fontObject ? pdfReference(pdfDictValue(fontObject.dict, 'ToUnicode')) : null;
      if (toUnicode !== null) {
        await streamText(toUnicode);
      }
    }
    const decoders = pdfFontDecoders(objects, resources, inflated);
    // コンテンツ（1つの参照か、参照の配列）
    const contents = pdfDictValue(page.dict, 'Contents');
    const references = [];
    const pattern = /(\d+)\s+\d+\s+R/g;
    let match;
    while ((match = pattern.exec(contents)) !== null) {
      references.push(Number(match[1]));
    }
    let content = '';
    for (const number of references) {
      content += (await streamText(number)) + '\n';
    }
    for (const line of groupPdfLines(extractPdfTextItems(content, decoders), pageIndex + 1)) {
      lines.push(line);
    }
  }
  if (!lines.some((line) => /\d/.test(line.text))) {
    return { lines: lines, problem: '文字が読めませんでした（写真やスキャンの PDF かもしれません）。CSV を使ってください。' };
  }
  return { lines: lines, problem: '' };
}


/* ===========================================================
   5. 行から明細を読む
   =========================================================== */

// 支払い方法の書き方 → このアプリの支払い方法（02-card-companies.js の PAYMENT_METHODS の名前）
const PDF_PAY_METHOD_WORDS = [
  { pattern: /分割/, method: 'installment' },
  { pattern: /リボ/, method: 'revolving' },
  { pattern: /ボーナス2回|ボ2/, method: 'bonus2' },
  { pattern: /ボーナス|ボ一括|ボ払/, method: 'bonus' },
  { pattern: /^2回|2回払/, method: 'twice' },
  { pattern: /^1回|1回払/, method: 'once' },
];

/** 「１回」「分割」などの文字から、支払い方法を決める（分からなければ ''） */
function pdfPayMethodOf(text) {
  const normalized = String(text || '').normalize('NFKC').replace(/\s/g, '');
  for (const word of PDF_PAY_METHOD_WORDS) {
    if (word.pattern.test(normalized)) {
      return word.method;
    }
  }
  return '';
}

/** お店の名前を読みやすくする（全角の英数字を半角に、続いた空白を1つに） */
function cleanPdfDescription(text) {
  return String(text || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
}

/** 「2026年12月27日」から日付（2026-12-27）を取り出す（なければ ''） */
function pdfDateInText(text) {
  const match = /(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(String(text || '').normalize('NFKC'));
  return match ? makeDateText(Number(match[1]), Number(match[2]), Number(match[3])) || '' : '';
}

/** 「55,706円」のような金額を、整数の円で返す（読めなければ null） */
function pdfYenInText(text) {
  const match = /(-?[\d,]+)\s*円/.exec(String(text || '').normalize('NFKC'));
  return match ? parseAmountCell(match[1]) : null;
}

/**
 * 分割の予定（摘要の「644円× 1回」「（26年08月）」「642円× 5回」「（26年09月～27年01月）」）を、月ごとの金額の一覧にする。
 *   texts … 予定の行の文字（順番どおり）
 * 返す形: [{ month: '2026-08', amount: 644 }, …]（読めなければ null）
 */
function parsePdfInstallmentSchedule(texts) {
  const schedule = [];
  let pending = null; // 金額と回数を読んで、月を待っている
  for (const raw of texts) {
    const text = String(raw).normalize('NFKC').replace(/\s/g, '');
    const amountMatch = /^([\d,]+)円×(\d+)回$/.exec(text);
    if (amountMatch) {
      pending = { amount: parseAmountCell(amountMatch[1]), count: Number(amountMatch[2]) };
      continue;
    }
    const monthMatch = /^\((\d{2})年(\d{2})月(?:[~〜～](\d{2})年(\d{2})月)?\)$/.exec(text);
    if (monthMatch && pending) {
      let month = makeMonthText(2000 + Number(monthMatch[1]), Number(monthMatch[2]));
      const lastMonth = monthMatch[3] ? makeMonthText(2000 + Number(monthMatch[3]), Number(monthMatch[4])) : month;
      for (let count = 0; count < pending.count; count++) {
        schedule.push({ month: month, amount: pending.amount });
        month = addMonths(month, 1);
      }
      // 書いてある終わりの月と、回数で数えた終わりの月がちがえば、読みちがいとみなす
      if (addMonths(month, -1) !== lastMonth || !(pending.amount > 0)) {
        return null;
      }
      pending = null;
    }
  }
  return schedule.length > 0 && pending === null ? schedule : null;
}

/**
 * エポスカードの「ご利用代金明細書」の行から、明細を読む。
 *   lines … readPdfLines の行
 * 返す形: {
 *   company: 'epos', cardName, payDate（お支払日）, statementTotal（今回のお支払金額合計）,
 *   rows: [{ line, date, description, amount（ご利用金額）, method, installments, schedule, thisPayment（今回のお支払金額） }],
 *   skipped: [{ line, reason, text }], skippedPayment（取り込まない行の、今回のお支払金額の合計。照合に使う）
 * }
 */
function parseEposStatementLines(lines) {
  const result = { company: 'epos', cardName: 'エポスカード', payDate: '', statementTotal: null, rows: [], skipped: [], skippedPayment: 0 };
  let section = '';
  let current = null; // 予定の行を待っている、分割の明細
  const finishCurrent = () => {
    if (current && current.scheduleTexts.length > 0) {
      const schedule = parsePdfInstallmentSchedule(current.scheduleTexts);
      let total = 0;
      for (const item of schedule || []) {
        total = total + item.amount;
      }
      // 予定を足すとご利用金額になるときだけ、その予定を使う（ちがえば、アプリの計算にまかせる）
      if (schedule && total === current.row.amount) {
        current.row.schedule = schedule;
        current.row.installments = schedule.length;
      }
    }
    current = null;
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const cells = line.cells.map((cell) => cell.text.trim()).filter((text) => text !== '');
    const joined = cells.join(' ');

    const cardTypeIndex = cells.indexOf('カード種類');
    if (cardTypeIndex >= 0 && cells[cardTypeIndex + 1]) {
      result.cardName = cells[cardTypeIndex + 1];
    }
    if (/お支払日/.test(cells[0] || '') && !result.payDate) {
      result.payDate = pdfDateInText(joined);
    }
    if (/今回のお支払合計金額|お支払金額合計/.test(joined) && result.statementTotal === null) {
      result.statementTotal = pdfYenInText(cells[cells.length - 1]);
    }
    if (/＜.*ご利用分.*＞|<.*ご利用分.*>/.test(joined)) {
      finishCurrent();
      section = /キャッシング/.test(joined) ? 'cash' : 'shopping';
      continue;
    }

    // 明細の行: 「26 | 11 | 27 | お店 | 金額 | 支払回数 | 今回回数 | お支払金額 | 摘要…」
    const isRow = cells.length >= 5 && /^\d{2}$/.test(cells[0]) && /^\d{2}$/.test(cells[1]) && /^\d{2}$/.test(cells[2]);
    if (isRow) {
      finishCurrent();
      const date = makeDateText(2000 + Number(cells[0]), Number(cells[1]), Number(cells[2]));
      const rest = cells.slice(4);
      const amount = parseAmountCell(rest[0]);
      const methodIndex = rest.findIndex((text) => pdfPayMethodOf(text) !== '');
      const method = methodIndex >= 0 ? pdfPayMethodOf(rest[methodIndex]) : 'once';
      // 今回のお支払金額: 支払回数・今回回数のうしろの金額
      let thisPayment = null;
      for (let position = Math.max(methodIndex + 2, 1); position < rest.length; position++) {
        const value = parseAmountCell(rest[position]);
        if (value !== null && /^-?[\d,]+$/.test(rest[position].normalize('NFKC'))) {
          thisPayment = value;
          break;
        }
      }
      if (!date || amount === null) {
        result.skipped.push({ line: index + 1, reason: '日付か金額が読めない', text: joined.slice(0, 80) });
        continue;
      }
      if (section === 'cash') {
        // 取り込まないが、今回のお支払金額は合計の照合に入れる（明細書の合計にはふくまれているため）
        result.skipped.push({ line: index + 1, reason: 'キャッシング（借りたお金）は取り込みません', text: joined.slice(0, 80) });
        result.skippedPayment = result.skippedPayment + (thisPayment === null ? 0 : thisPayment);
        continue;
      }
      const row = {
        line: index + 1, date: date, description: cleanPdfDescription(cells[3]), amount: amount,
        method: method, installments: 0, schedule: null, thisPayment: thisPayment === null ? 0 : thisPayment,
      };
      result.rows.push(row);
      if (method === 'installment') {
        // 同じ行の摘要（予定の1つめ）と、次の行からの予定を集める
        current = { row: row, scheduleTexts: rest.slice(methodIndex + 3).filter((text) => /円×|年.*月/.test(text.normalize('NFKC'))) };
      }
      continue;
    }

    // 分割の予定の続き（摘要の列だけの行）
    if (current && cells.length === 1 && /円×|^[(（]\s*\d{2}年/.test(cells[0].normalize('NFKC'))) {
      current.scheduleTexts.push(cells[0]);
      continue;
    }
    finishCurrent();
  }
  finishCurrent();
  return result;
}

/**
 * ほかのカード会社の明細書の行から、明細を読む（できるだけ）。
 * 「日付 お店 金額」の形の行を1回払いとして読む。支払い方法の言葉があれば、それも読む。
 * 返す形: parseEposStatementLines と同じ（company は ''）
 */
function parseGenericStatementLines(lines) {
  const result = { company: '', cardName: '', payDate: '', statementTotal: null, rows: [], skipped: [], skippedPayment: 0 };
  for (let index = 0; index < lines.length; index++) {
    const cells = lines[index].cells.map((cell) => cell.text.trim()).filter((text) => text !== '');
    const joined = cells.join(' ');
    if (result.statementTotal === null && /ご請求額|お支払金額合計|お支払合計|今回のお支払/.test(joined)) {
      const lastValue = parseAmountCell(String(cells[cells.length - 1]).replace(/円$/, ''));
      if (lastValue !== null) {
        result.statementTotal = lastValue;
      }
    }
    // 日付: 1つめの文字か、「26 | 11 | 27」のような3つの数
    let date = parseDateCell(cells[0]);
    let start = 1;
    if (!date && cells.length >= 3 && /^\d{2}$/.test(cells[0]) && /^\d{1,2}$/.test(cells[1]) && /^\d{1,2}$/.test(cells[2])) {
      date = makeDateText(2000 + Number(cells[0]), Number(cells[1]), Number(cells[2]));
      start = 3;
    }
    if (!date) {
      const shortDate = /^(\d{2})\/(\d{1,2})\/(\d{1,2})$/.exec(String(cells[0] || '').normalize('NFKC'));
      if (shortDate) {
        date = makeDateText(2000 + Number(shortDate[1]), Number(shortDate[2]), Number(shortDate[3]));
      }
    }
    if (!date) {
      continue;
    }
    const amountIndex = cells.findIndex((text, position) => position > start && /^-?[\d,]+(円)?$/.test(text.normalize('NFKC')) && parseAmountCell(text.replace(/円$/, '')) !== null);
    if (amountIndex === -1) {
      continue;
    }
    const description = cleanPdfDescription(cells.slice(start, amountIndex).join(' '));
    if (description === '') {
      continue;
    }
    const methodCell = cells.slice(amountIndex + 1).find((text) => pdfPayMethodOf(text) !== '');
    result.rows.push({
      line: index + 1, date: date, description: description, amount: parseAmountCell(cells[amountIndex].replace(/円$/, '')),
      method: methodCell ? pdfPayMethodOf(methodCell) : 'once', installments: 0, schedule: null, thisPayment: 0,
    });
  }
  return result;
}

/** 行から明細を読む（エポスカードの明細書ならエポス用、ちがえばほかの会社用） */
function parseStatementLines(lines) {
  const isEpos = lines.some((line) => /エポスカード/.test(line.text)) && lines.some((line) => /ご利用代金明細書/.test(line.text));
  return isEpos ? parseEposStatementLines(lines) : parseGenericStatementLines(lines);
}

/**
 * 明細書の合計と、読んだ明細が1円まで合っているかを確かめる。
 *   エポス … 読んだ明細の「今回のお支払金額」を足すと、「今回のお支払合計金額」になるか（1件でも読みもらすと合わない）
 *   ほか   … 読んだ明細の金額を足すと、明細書の合計になるか
 * 返す形: { status: 'match' / 'mismatch' / 'none', statementTotal, computed, difference }
 */
function pdfStatementCheck(statement) {
  if (statement.statementTotal === null) {
    return { status: 'none', statementTotal: 0, computed: 0, difference: 0 };
  }
  let computed = statement.skippedPayment || 0;
  for (const row of statement.rows) {
    computed = computed + (statement.company === 'epos' ? row.thisPayment : row.amount);
  }
  const difference = Math.abs(statement.statementTotal - computed);
  return { status: difference === 0 ? 'match' : 'mismatch', statementTotal: statement.statementTotal, computed: computed, difference: difference };
}

/**
 * 読んだ明細を、CSV の取り込みと同じ形（表と、1行ずつのおまけの情報）にする。
 * 表: 見出し ['ご利用日', 'ご利用先など', 'ご利用金額'] ＋ 1行ずつ
 * おまけ（rowExtras）: 表の行と同じ番号に { payMethod, installments, installmentSchedule }
 */
function pdfStatementToImportTable(statement) {
  const rows = [['ご利用日', 'ご利用先など', 'ご利用金額']];
  const extras = [null];
  for (const row of statement.rows) {
    rows.push([row.date, row.description, String(row.amount)]);
    const extra = { payMethod: row.method || 'once' };
    if (row.method === 'installment') {
      extra.installments = row.installments || (row.schedule ? row.schedule.length : 0);
      if (row.schedule) {
        extra.installmentSchedule = row.schedule;
      }
    }
    extras.push(extra);
  }
  return { rows: rows, extras: extras };
}


/* ===========================================================
   6. 取り込みの画面につなぐ（17-csv-and-backup.js の importState を使う）
   =========================================================== */

/** カード会社の名前から、登録してあるカードを探す（なければ最初のカード、それもなければ前回の口座） */
function importAccountForCompany(companyId) {
  const cards = cardAccounts();
  const sameCompany = cards.find((account) => (account.card || {}).company === companyId);
  if (sameCompany) {
    return sameCompany.id;
  }
  return cards.length > 0 ? cards[0].id : lastUsedAccountId();
}

/** PDF のファイルを読んで、取り込みの画面（列の対応づけの代わりに、読んだ結果）を出す */
async function readPdfImportFile(file) {
  if (typeof DecompressionStream === 'undefined') {
    showToast('この端末のブラウザでは PDF を読めません（新しい版にしてください）。CSV を使ってください');
    return;
  }
  findOne('#importBody').innerHTML = '<p class="empty-note">PDF を読んでいます…</p>';
  let read;
  try {
    read = await readPdfLines(new Uint8Array(await file.arrayBuffer()), inflatePdfStream);
  } catch (error) {
    read = { lines: [], problem: 'PDF を読めませんでした（こわれているかもしれません）。' };
  }
  const statement = read.problem ? null : parseStatementLines(read.lines);
  if (!statement || statement.rows.length === 0) {
    importState.step = 'choose';
    renderImport();
    findOne('#importBody').insertAdjacentHTML('afterbegin', '<p class="form-error" role="alert">' +
      escapeHtml(read.problem || 'この PDF からは明細が見つかりませんでした。カード会社のサイトで CSV を保存して取り込んでください。') + '</p>');
    return;
  }
  const table = pdfStatementToImportTable(statement);
  importState.source = 'pdf';
  importState.fileName = file.name;
  importState.lineOffset = 0;
  importState.rows = table.rows;
  importState.rowExtras = table.extras;
  importState.hasHeader = true;
  importState.amountMode = 'signed';
  importState.invert = true; // カードの明細: プラスの金額は支出
  importState.columns = { date: 0, description: 1, amount: 2, out: -1, in: -1, category: -1, sub: -1, memo: -1, account: -1, transfer: -1, include: -1 };
  importState.accountId = importAccountForCompany(statement.company);
  importState.pdfStatement = { cardName: statement.cardName, payDate: statement.payDate, company: statement.company, check: pdfStatementCheck(statement), skipped: statement.skipped };
  importState.step = 'map';
  renderImport();
}
