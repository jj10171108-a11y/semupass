/* 세무패스 — 파일 읽기 보조
 *   · 엑셀(.xlsx/.xlsm/.xlsb/.xls) — 로컬 번들 vendor/xlsx.full.min.js (SheetJS)만 사용
 *   · HTML 표로 저장된 .xls — DOMParser로 직접 읽기
 *   · CP949(EUC-KR) 자동 디코딩 — UTF-8로 읽어 깨짐(\uFFFD)이 있으면 euc-kr 재디코딩
 *   · 콤마/탭/세미콜론/파이프 구분자 자동 판별 (따옴표·줄바꿈 포함 셀 지원)
 * 외부 요청(fetch/XHR/CDN) 없음. 파일은 브라우저 메모리에서만 읽습니다.
 */
'use strict';

const TPFile = (function () {
  const XLSX = (typeof globalThis !== 'undefined' && globalThis.XLSX) || null;
  const EXCEL_EXT = /\.(xlsx|xlsm|xlsb|xls)$/i;
  /* 대용량·변조 파일 방어 — 상한을 넘는 부분은 읽지 않고 잘라 낸다 */
  const MAX_SHEET_ROWS = 50000;   /* 시트당 읽는 행 */
  const MAX_COLS = 200;           /* 시트당 읽는 열 */
  const MAX_TEXT_ROWS = 100000;   /* 텍스트(CSV/TSV) 파싱 행 */
  const MAX_TABLES = 20;          /* HTML 파일에서 보는 표 개수 */

  function bytesOf(buf) {
    if (buf instanceof Uint8Array) return buf;
    if (buf instanceof ArrayBuffer) return new Uint8Array(buf);
    return new Uint8Array(buf || 0);
  }

  function isExcelName(name) {
    return EXCEL_EXT.test(String(name || '').trim());
  }

  function isZip(b) {
    return b.length > 3 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05);
  }
  function isCfb(b) {
    return b.length > 7 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
  }

  /* ── 인코딩: UTF-8 → CP949(EUC-KR) ─────────────────────── */
  function decodeBytes(buf) {
    const b = bytesOf(buf);
    let text = '';
    let encoding = 'utf-8';
    try { text = new TextDecoder('utf-8', { fatal: false }).decode(b); } catch (e) { text = ''; }

    const broken = (text.match(/\uFFFD/g) || []).length;
    const hangul = (text.match(/[\uAC00-\uD7A3]/g) || []).length;
    if (broken || !hangul) {
      try {
        const alt = new TextDecoder('euc-kr').decode(b);
        const altBroken = (alt.match(/\uFFFD/g) || []).length;
        const altHangul = (alt.match(/[\uAC00-\uD7A3]/g) || []).length;
        if (altBroken < broken || (!hangul && altHangul)) {
          text = alt;
          encoding = 'euc-kr';
        }
      } catch (e) { /* TextDecoder euc-kr 미지원 환경 */ }
    }
    return { text: text.replace(/^\uFEFF/, ''), encoding };
  }

  /* ── 텍스트 → 표(2차원 배열) ───────────────────────────── */
  function countFields(line, delim) {
    // 따옴표 밖 구분자 수 + 1
    let n = 1;
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (q && line[i + 1] === '"') i++;
        else q = !q;
      } else if (!q && ch === delim) n++;
    }
    return n;
  }

  function detectDelimiter(text) {
    const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim() !== '').slice(0, 25);
    if (!lines.length) return ',';
    let best = ',';
    let bestScore = -Infinity;
    [',', '\t', ';', '|'].forEach(d => {
      const counts = lines.map(l => countFields(l, d));
      if (!counts.length) return;
      const freq = new Map();
      counts.forEach(c => freq.set(c, (freq.get(c) || 0) + 1));
      let mode = 0;
      let modeN = 0;
      freq.forEach((n, c) => {
        if (n > modeN || (n === modeN && c > mode)) { mode = c; modeN = n; }
      });
      const score = (modeN / counts.length) * 100 + Math.min(mode, 15) * 3 + (mode > 1 ? 15 : 0);
      if (score > bestScore) { bestScore = score; best = d; }
    });
    return best;
  }

  function splitDelimited(text, delim) {
    const src = String(text == null ? '' : text).replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (q) {
        if (ch === '"') {
          if (src[i + 1] === '"') { cur += '"'; i++; }
          else q = false;
        } else cur += ch;
      } else if (ch === '"') {
        q = true;
      } else if (ch === delim) {
        row.push(cur);
        cur = '';
      } else if (ch === '\n') {
        row.push(cur);
        rows.push(row);
        row = [];
        cur = '';
        if (rows.length >= MAX_TEXT_ROWS) break;   /* 행 폭탄 방어 */
      } else if (ch === '\r') {
        /* skip */
      } else {
        cur += ch;
      }
    }
    if (rows.length < MAX_TEXT_ROWS) {
      row.push(cur);
      rows.push(row);
    }
    return rows
      .filter(r => r.some(c => String(c).trim() !== ''))
      .map(r => r.map(c => String(c).replace(/\u00a0/g, ' ').trim()));
  }

  function gridFromText(text) {
    const src = String(text == null ? '' : text).replace(/^\uFEFF/, '');
    if (!src.trim()) return [];
    return splitDelimited(src, detectDelimiter(src));
  }

  /* ── 엑셀 → 표 ─────────────────────────────────────────── */
  function serialText(v) {
    // 엑셀 날짜 일련번호(1900 체계) → YYYY-MM-DD HH:mm:ss (UTC 기준 달력)
    const ms = Math.round((Number(v) - 25569) * 86400000);
    const d = new Date(ms);
    if (!isFinite(d.getTime())) return String(v);
    const p = n => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ` +
      `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
  }

  function looksDateFmt(z) {
    const f = String(z || '');
    if (!f) return false;
    if (/^[#0.,%\s_-]+$/.test(f)) return false;
    return /[ymd]/i.test(f);
  }

  function cellText(c) {
    if (!c) return '';
    if (c.t === 'd' && c.v instanceof Date) {
      const d = c.v;
      const p = n => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
        `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    }
    if (c.t === 'n' && typeof c.v === 'number') {
      if (looksDateFmt(c.z)) return serialText(c.v);
      return String(c.v);
    }
    if (c.t === 'b') return c.v ? 'TRUE' : 'FALSE';
    if (c.v == null) return '';
    return String(c.v);
  }

  function sheetGrid(ws) {
    if (!ws || !ws['!ref']) return [];
    const range = XLSX.utils.decode_range(ws['!ref']);
    const grid = [];
    const maxRow = Math.min(range.e.r, range.s.r + MAX_SHEET_ROWS);
    const maxCol = Math.min(range.e.c, range.s.c + MAX_COLS);
    for (let R = range.s.r; R <= maxRow; R++) {
      const row = [];
      for (let C = range.s.c; C <= maxCol; C++) {
        const cell = ws[XLSX.utils.encode_cell({ r: R, c: C })];
        row.push(cellText(cell));
      }
      if (row.some(v => String(v).trim() !== '')) grid.push(row);
    }
    return grid;
  }

  function excelGrids(buf) {
    if (!XLSX) throw new Error('엑셀 모듈(vendor/xlsx.full.min.js)을 불러오지 못했습니다');
    const wb = XLSX.read(bytesOf(buf), {
      type: 'array', cellDates: false, cellNF: true, cellStyles: false,
      sheetRows: MAX_SHEET_ROWS        /* 행 폭탄 방어 — 읽는 행 수 상한 */
    });
    const out = [];
    (wb.SheetNames || []).forEach(name => {
      const ws = wb.Sheets[name];
      if (!ws) return;
      const grid = sheetGrid(ws);
      if (grid.length) out.push({ name: name, grid: grid });
    });
    return out;
  }

  /* ── HTML 표(.xls로 저장된 파일) → 표 ─────────────────── */
  function tableGrid(table) {
    const rows = [];
    const trs = table.rows ? Array.from(table.rows) : [];
    trs.forEach(tr => {
      if (rows.length >= MAX_SHEET_ROWS) return;
      const row = [];
      Array.from(tr.cells || []).forEach(td => {
        const span = Math.min(20, Math.max(1, parseInt(td.getAttribute('colspan') || '1', 10) || 1));
        const txt = String(td.textContent || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
        row.push(txt);
        for (let k = 1; k < span; k++) row.push('');
      });
      if (row.some(c => c !== '')) rows.push(row);
    });
    return rows;
  }

  function htmlGrids(text) {
    let doc;
    try {
      doc = new DOMParser().parseFromString(String(text), 'text/html');
    } catch (e) {
      return [];
    }
    const out = [];
    Array.from(doc.querySelectorAll('table')).slice(0, MAX_TABLES).forEach((t, i) => {
      const grid = tableGrid(t);
      if (grid.length >= 2) out.push({ name: 'HTML 표 ' + (i + 1), grid: grid });
    });
    out.sort((a, b) => b.grid.length - a.grid.length);
    return out;
  }

  function looksHtml(text) {
    const head = String(text || '').slice(0, 4096).trimStart();
    if (!/^<(!doctype|html|\?xml|table|meta|head|body)/i.test(head)) return false;
    return /<table[\s>]/i.test(String(text || ''));
  }

  /* ── 파일 읽기 ─────────────────────────────────────────── */
  async function read(file) {
    const buf = await file.arrayBuffer();
    const b = bytesOf(buf);
    const name = file.name || '';
    const dec = decodeBytes(b);

    if (isExcelName(name) || isZip(b) || isCfb(b)) {
      if (looksHtml(dec.text)) {
        const grids = htmlGrids(dec.text);
        if (grids.length) return { kind: 'html', encoding: dec.encoding, grids: grids };
      }
      try {
        const grids = excelGrids(b);
        if (grids.length) return { kind: 'excel', encoding: 'binary', grids: grids };
      } catch (e) {
        if (!isZip(b) && !isCfb(b) && dec.text && dec.text.indexOf('\uFFFD') < 0) {
          return { kind: 'text', encoding: dec.encoding, text: dec.text };
        }
        throw new Error('엑셀 파일을 읽지 못했습니다 · ' + (e && e.message ? e.message : '형식 확인'));
      }
      if (dec.text && dec.text.indexOf('\uFFFD') < 0) return { kind: 'text', encoding: dec.encoding, text: dec.text };
      throw new Error('엑셀 파일에 읽을 시트가 없습니다');
    }

    if (looksHtml(dec.text)) {
      const grids = htmlGrids(dec.text);
      if (grids.length) return { kind: 'html', encoding: dec.encoding, grids: grids };
    }
    return { kind: 'text', encoding: dec.encoding, text: dec.text };
  }

  return {
    read: read,
    isExcelName: isExcelName,
    decodeBytes: decodeBytes,
    gridFromText: gridFromText,
    detectDelimiter: detectDelimiter,
    splitDelimited: splitDelimited,
    norm: norm
  };

  /* 헤더 정규화: BOM·따옴표·공백·괄호·기호 제거, 끝의 '원' 제거 */
  function norm(v) {
    return String(v == null ? '' : v)
      .replace(/^\uFEFF/, '')
      .replace(/["'`\s()\[\]{}<>·:,;/\\|]/g, '')
      .replace(/원$/, '')
      .toLowerCase();
  }
})();
