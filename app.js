/* 세무패스 — 앱 로직
 * 100% 브라우저 안에서만 동작합니다. fetch/XHR/외부 스크립트 없음.
 * 개인사업자 / 법인사업자는 데이터·규칙·질문·계산·내보내기가 모두 분리되어 있습니다.
 */
'use strict';

const STORE_KEY = 'taxpass.v2';
const APP_VERSION = '1.0.1';
const BACKUP_KIND = 'taxpass.workbackup';
const BACKUP_SCHEMA = 1;

const state = {
  mode: 'corporate',
  data: {
    personal: emptyBook(),
    corporate: emptyBook()
  },
  settings: {
    personal: Object.assign({}, FEE_DEFAULTS.personal),
    corporate: Object.assign({}, FEE_DEFAULTS.corporate)
  },
  filter: { personal: 'all', corporate: 'all' },
  /* 홈택스 매입·매출(세금계산서·사업용 카드) — 통장 자료와 별도 보관, 모드별 분리 */
  biz: { personal: emptyBizBook(), corporate: emptyBizBook() },
  bizMonth: { personal: 'all', corporate: 'all' },
  bizOpen: false
};

function emptyBook() {
  return { loaded: false, meta: null, rows: [], answers: {} };
}
function emptyBizBook() {
  return { loaded: false, meta: null, rows: [], overrides: {} };
}

const $ = sel => document.querySelector(sel);
const $$ = sel => Array.from(document.querySelectorAll(sel));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ── 보안 유틸 ────────────────────────────────────────────────
 *  1) 위험 키(__proto__·constructor·prototype) 차단 — JSON.parse 리바이버
 *     백업 파일이나 localStorage 값이 프로토타입을 건드리지 못하게 한다.
 *  2) CSV·엑셀 수식 인젝션 무력화 — =,+,-,@,TAB,CR 로 시작하는 '문자열'에
 *     선행 ' 을 붙인다. 단 '-1000' 같은 순수 음수 숫자는 그대로 둔다.
 *  3) 업로드·복원 최대 행 수 제한 — 대용량 파일로 브라우저가 멈추지 않게.
 * ───────────────────────────────────────────────────────────── */
const MAX_ROWS = 50000;
const UNSAFE_KEYS = ['__proto__', 'constructor', 'prototype'];
const PURE_NUMBER = /^[-+]?\d+(?:\.\d+)?$/;

function safeJsonParse(text) {
  return JSON.parse(text, (k, v) => (UNSAFE_KEYS.indexOf(k) >= 0 ? undefined : v));
}

function formulaGuard(s) {
  if (!s) return s;
  if (!/^[=+\-@\t\r]/.test(s)) return s;   // 위험 접두문자 아님
  if (PURE_NUMBER.test(s)) return s;       // -1000 / +1200 같은 순수 숫자는 그대로
  return "'" + s;
}

function guardCell(v) {
  return typeof v === 'string' ? formulaGuard(v) : v;
}

/* ── 분류 ─────────────────────────────────────────────────── */
function classify(row, mode) {
  const isIn = row.in > 0;
  for (const r of RULES[mode]) {
    if (r.dir && r.dir !== (isIn ? 'in' : 'out')) continue;
    if (!r.re.test(row.desc)) continue;
    if (r.q) return { q: r.q, rule: r.id };
    return { auto: true, rule: r.id, code: r.code, vat: r.vat, evidence: r.evidence || '', memo: r.memo || '', risks: r.risks || [], group: r.group || '' };
  }
  return { q: 'unknown', rule: 'fallback' };
}

function itemView(row, mode) {
  const c = classify(row, mode);
  const q = c.q ? QUESTIONS[mode][c.q] : null;
  const answers = state.data[mode].answers || {};
  const ansId = Object.prototype.hasOwnProperty.call(answers, row.id) ? answers[row.id] : null;
  const opt = q && ansId ? q.options.find(o => o.id === ansId) : null;
  let resolved = null;
  if (c.auto) {
    resolved = {
      code: c.code, vat: c.vat, evidence: c.evidence, memo: c.memo, risks: c.risks,
      bucket: row.in > 0 ? 'revenue' : 'expense', auto: true, label: '', group: c.group || ''
    };
  } else if (opt) {
    resolved = {
      code: opt.code, vat: opt.vat, evidence: opt.evidence, risks: opt.risks || [],
      bucket: opt.bucket, auto: false, label: opt.label, hint: opt.hint
    };
  }
  const total = row.out || row.in;
  return {
    row, q, qid: c.q || null, opt, resolved, total,
    status: c.auto ? 'auto' : (opt ? 'done' : 'need')
  };
}

function modeItems(mode) {
  return state.data[mode].rows.map(r => itemView(r, mode));
}

function progressOf(mode) {
  const items = modeItems(mode);
  const total = items.length;
  const auto = items.filter(i => i.status === 'auto').length;
  const done = items.filter(i => i.status === 'done').length;
  const need = items.filter(i => i.status === 'need').length;
  return { total, auto, done, need, ready: auto + done, pct: total ? Math.round((auto + done) / total * 100) : 0 };
}

/* ── 절감 계산 ────────────────────────────────────────────── */
function savings(mode) {
  const s = state.settings[mode];
  const w = v => Math.round(Number(v) || 0) * 10000;
  if (mode === 'corporate') {
    const monthTotal = w(s.monthly) * 12;
    const settle = w(s.settlement);
    const markup = Math.round(settle * 0.2);
    const current = monthTotal + settle;
    const alt = settle + markup;
    return {
      current, alt, saving: current - alt,
      pct: current ? (current - alt) / current : 0,
      currentLines: [
        { label: '월 기장료', detail: `${s.monthly}만원 × 12개월`, amount: monthTotal },
        { label: '법인세 결산조정', detail: '연 1회', amount: settle }
      ],
      altLines: [
        { label: '연 1회 결산조정', detail: '월 기장 해지', amount: settle },
        { label: '연말 집중 가산 20%', detail: '결산 시 보정', amount: markup }
      ],
      rangeNote: '업계 통상 범위(결산조정 50~80만원)로는 연 164~170만원 절감',
      currentLabel: '지금 (매달 기장)',
      altLabel: '세무패스 (결산만)'
    };
  }
  const monthTotal = w(s.monthly) * 12;
  const settle = w(s.settlement);
  const agency = w(s.agency);
  const current = monthTotal + settle;
  const alt = agency;
  return {
    current, alt, saving: current - alt,
    pct: current ? (current - alt) / current : 0,
    currentLines: [
      { label: '월 기장료', detail: `${s.monthly}만원 × 12개월`, amount: monthTotal },
      { label: '종합소득세 조정', detail: '연 1회', amount: settle }
    ],
    altLines: [
      { label: '부가세 신고 2회', detail: '1월 · 7월', amount: Math.round(agency * 0.6) },
      { label: '종소세 신고대리', detail: '5월', amount: agency - Math.round(agency * 0.6) }
    ],
    rangeNote: '신고대리 30~45만원 기준 연 75~105만원 절감 · 셀프 신고 시 그만큼 더',
    currentLabel: '지금 (매달 기장)',
    altLabel: '세무패스 (정리 후 신고만)'
  };
}

/* ── 렌더: 모드 크롬 ──────────────────────────────────────── */
function renderChrome() {
  const m = state.mode;
  const info = MODES[m];
  document.body.dataset.mode = m;
  $('#modeNote').textContent = info.heroSub;
  $('#heroLine').textContent = info.heroLine;
  $('#heroWho').textContent = info.who;
  $$('[data-mode]').forEach(b => {
    if (b.classList.contains('mode-btn')) {
      const on = b.dataset.mode === m;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  });
  renderSim();
  renderSummary();
  renderLedger();
  renderBiz();
  renderQueue();
  renderExport();
  renderDock();
}

/* ── 렌더: 절감 계산 ──────────────────────────────────────── */
function renderSim() {
  const m = state.mode;
  const s = state.settings[m];
  const isCorp = m === 'corporate';
  $('#simTitle').textContent = isCorp ? '법인사업자 기장료, 연 1회로 바꾸면?' : '개인사업자 기장료, 신고만 맡기면?';
  $('#simBadge').textContent = isCorp ? '법인' : '개인';

  const fields = isCorp
    ? [
        { key: 'monthly', label: '월 기장료', unit: '만원', value: s.monthly },
        { key: 'settlement', label: '법인세 결산조정', unit: '만원', value: s.settlement }
      ]
    : [
        { key: 'monthly', label: '월 기장료', unit: '만원', value: s.monthly },
        { key: 'settlement', label: '종합소득세 조정', unit: '만원', value: s.settlement },
        { key: 'agency', label: '신고대리 (부가세 2회+종소세)', unit: '만원', value: s.agency }
      ];

  $('#simFields').innerHTML = fields.map(f => `
    <label class="field">
      <span class="field-label">${esc(f.label)}</span>
      <span class="field-box"><input type="number" min="0" max="999" step="1" inputmode="numeric"
        data-fee="${f.key}" value="${esc(f.value)}" aria-label="${esc(f.label)} ${esc(f.unit)}"><em>${esc(f.unit)}</em></span>
    </label>`).join('');

  $('#simHint').textContent = isCorp
    ? '결산조정 수수료는 통상 50~80만원, 연 1회 결산은 여기에 20% 가산이 붙습니다.'
    : '신고대리 수수료는 부가세 2회와 종합소득세를 함께 맡길 때 기준입니다. 셀프 신고하면 0원.';

  updateSim();
}

function updateSim() {
  const m = state.mode;
  const r = savings(m);
  const saveMan = Math.round(r.saving / 10000);
  $('#simSaving').textContent = saveMan.toLocaleString('ko-KR') + '만원';
  $('#simSavingPct').textContent = Math.round(r.pct * 100) + '%';
  $('#simCurrent').textContent = manwon(r.current);
  $('#simAlt').textContent = manwon(r.alt);
  $('#simCurLabel').textContent = r.currentLabel;
  $('#simAltLabel').textContent = r.altLabel;
  $('#simRange').textContent = r.rangeNote;
  $('#barCur').style.width = '100%';
  $('#barAlt').style.width = Math.max(2, Math.min(100, r.alt / (r.current || 1) * 100)) + '%';
  $('#simLines').innerHTML = r.currentLines.map(l => `
    <li><span class="ln-label">${esc(l.label)}<em>${esc(l.detail)}</em></span><b>${esc(manwon(l.amount))}</b></li>`).join('');
  $('#simAltLines').innerHTML = r.altLines.map(l => `
    <li><span class="ln-label">${esc(l.label)}<em>${esc(l.detail)}</em></span><b>${esc(manwon(l.amount))}</b></li>`).join('');

  // 배지: 확인이 끝난 뒤에는 실제 '정리 완료' 상태를 강조
  const p = progressOf(m);
  $('#simState').textContent = p.total ? `불러온 거래 ${p.total}건 기준` : '예시 자료로 먼저 확인해 보세요';
}

/* ── 렌더: 자료(대장) ─────────────────────────────────────── */
function renderLedger() {
  const m = state.mode;
  const book = state.data[m];
  const items = modeItems(m);
  const p = progressOf(m);
  const filter = state.filter[m];
  const meta = book.meta || {};   /* 백업·저장값에 meta가 없어도 화면이 죽지 않게 */

  $('#ledgerMeta').innerHTML = book.loaded
    ? `<span class="meta-strong">${esc(meta.company)}</span><span class="dot"></span><span>${esc(periodLabel(meta.period))}</span><span class="dot"></span><span>${esc(meta.label)}</span>${meta.note ? `<span class="dot"></span><span>${esc(meta.note)}</span>` : ''}`
    : '<span class="muted">아직 불러온 자료가 없습니다</span>';

  const counts = {
    all: items.length,
    need: p.need,
    done: p.done,
    auto: p.auto
  };
  $('#ledgerFilters').innerHTML = [
    ['all', '전체'], ['need', '확인 필요'], ['done', '확인 완료'], ['auto', '자동 분류']
  ].map(([k, label]) => `
    <button class="fchip${filter === k ? ' is-on' : ''}" data-filter="${k}">
      ${label}<b>${counts[k]}</b></button>`).join('');

  if (!book.loaded) {
    $('#ledgerBody').innerHTML = `
      <div class="empty">
        <p class="empty-title">예시 자료로 1분 만에 둘러보세요</p>
        <p class="empty-sub">실제 정산 자료는 아래에서 올리면 됩니다. 어떤 파일도 이 브라우저를 떠나지 않습니다.</p>
      </div>`;
    return;
  }

  const list = items.filter(it => filter === 'all' ? true : it.status === filter);
  if (!list.length) {
    $('#ledgerBody').innerHTML = `<div class="empty"><p class="empty-sub">해당하는 거래가 없습니다.</p></div>`;
    return;
  }

  $('#ledgerBody').innerHTML = `
    <div class="tbl-head">
      <span>일자</span><span>적요</span><span class="num">금액</span><span>분류</span><span>상태</span>
    </div>
    <ul class="tbl-body">
      ${list.map(it => {
        const acc = it.resolved ? acct(it.resolved.code) : null;
        const s = it.status;
        const cls = s === 'auto' ? 'auto' : s === 'done' ? 'done' : 'need';
        const label = s === 'auto' ? '자동' : s === 'done' ? '확인 완료' : '확인 필요';
        return `<li class="trow ${cls}" data-row="${esc(it.row.id)}">
          <span class="c-date">${esc(shortDate(it.row.ts))}</span>
          <span class="c-desc">${esc(it.row.desc)}<em>${esc(it.row.ch)}</em></span>
          <span class="c-amt num">${esc(won(it.total))}</span>
          <span class="c-acc">${acc ? `<b>${esc(acc.name)}</b><em>${esc(acc.code === 'X' ? '경비 제외' : (it.resolved && it.resolved.group ? acc.code + ' · ' + it.resolved.group : acc.code))}</em>` : '<b class="muted">미정</b><em>확인 후 결정</em>'}</span>
          <span class="c-state"><i class="pill ${cls}">${label}</i></span>
        </li>`;
      }).join('')}
    </ul>`;
}

/* ── 렌더: 상단 요약 스트립 ───────────────────────────────── */
function renderSummary() {
  const m = state.mode;
  const r = savings(m);
  const p = progressOf(m);
  const s = state.settings[m];
  const isCorp = m === 'corporate';
  const sv = $('#sumSaving');
  if (!sv) return;
  sv.textContent = Math.round(r.saving / 10000).toLocaleString('ko-KR') + '만원';
  $('#sumSavingNote').textContent = `${isCorp ? '법인' : '개인'} 기준 · 월 ${s.monthly}만`;
  $('#sumRows').textContent = p.total ? p.total + '건' : '0건';
  $('#sumRowsNote').textContent = p.total
    ? ((state.data[m].meta && state.data[m].meta.source === 'sample') ? '가상 샘플' : '올린 자료')
    : '샘플로 먼저 확인';
  const need = $('#sumNeed');
  need.textContent = p.total ? p.need + '건' : '0건';
  need.parentElement.classList.toggle('hot', !!p.need);
  $('#sumReady').textContent = p.total ? p.pct + '%' : '0%';
}

/* ── 렌더: 확인 카드 ──────────────────────────────────────── */
function renderQueue() {
  const m = state.mode;
  const p = progressOf(m);
  const items = modeItems(m).filter(i => i.q);
  const unanswered = items.filter(i => i.status === 'need');
  const answered = items.filter(i => i.status === 'done');
  const order = items; // 원래 순서 유지 — 답할 때 카드가 아래로 튀지 않게

  $('#qCount').textContent = p.total ? `${p.need}건 남음` : '대기';
  $('#qCount').className = 'qcount' + (p.need ? ' is-hot' : '');
  $('#qBar').style.width = (p.total ? Math.round(p.ready / p.total * 100) : 0) + '%';
  $('#qReady').textContent = p.total ? `${p.ready}/${p.total}` : '0/0';
  $('#qHelp').textContent = !p.total
    ? '자료를 불러오면 확인할 항목만 골라서 보여드립니다.'
    : (p.need ? `자동으로 분류된 ${p.auto}건은 건드릴 필요 없습니다. 아래 ${p.need}건만 골라주세요.`
             : `확인할 항목을 모두 정리했습니다. 이제 세무사에게 넘기면 됩니다.`);

  const barWrap = document.querySelector('.qbar-wrap');
  if (barWrap) barWrap.hidden = !p.total;
  if (!p.total) {
    $('#queueList').innerHTML = `<div class="empty">
      <p class="empty-title">아직 확인할 항목이 없습니다</p>
      <p class="empty-sub">02에서 샘플이나 내 통장 내역을 불러오면, 애매한 거래만 카드로 나타납니다.</p></div>`;
    return;
  }
  if (!order.length) {
    $('#queueList').innerHTML = `<div class="alldone">
      <div class="alldone-mark" aria-hidden="true">✓</div>
      <p class="alldone-title">확인할 항목이 없습니다</p>
      <p class="alldone-sub">모두 자동으로 분류됐습니다. 5번에서 바로 내려받으세요.</p></div>`;
    return;
  }

  $('#queueList').innerHTML = order.map(it => {
    const q = it.q;
    const st = it.status;
    if (st === 'done') {
      const acc = acct(it.resolved.code);
      const vatTxt0 = vatLabel(it.resolved.vat);
      const dup = vatTxt0 && it.resolved.risks.some(r => r.text === vatTxt0);
      const vatTxt = dup ? '' : vatTxt0;
      const codeTxt = acc.code === 'X' ? '' : `<b>${esc(acc.code)}</b> `;
      return `<article class="card review done" data-id="${esc(it.row.id)}">
        <div class="rv-head">
          <div class="rv-who"><i class="pill ok">확인 완료</i><span class="rv-desc">${esc(it.row.desc)}</span></div>
          <span class="rv-amt num">${esc(won(it.total))}</span>
        </div>
        <div class="rv-result">
          <span class="rv-choice">${esc(it.opt.label)}</span>
          <span class="rv-map">${codeTxt}${esc(acc.name)}${vatTxt ? ` · ${esc(vatTxt)}` : ''}</span>
          <button class="link" data-undo="${esc(it.row.id)}" type="button">다시 선택</button>
        </div>
        ${it.resolved.risks.length ? `<div class="rv-risks">${it.resolved.risks.map(r => `<span class="risk ${esc(r.level)}">${esc(r.text)}</span>`).join('')}</div>` : ''}
      </article>`;
    }
    const dense = q.dense || q.options.length > 4;
    return `<article class="card review ${q.kind === 'risk' ? 'is-risk' : ''}${dense ? ' is-dense' : ''}" data-id="${esc(it.row.id)}">
      <div class="rv-head">
        <div class="rv-who">
          <i class="pill ${q.kind === 'risk' ? 'warn' : 'info'}">${esc(q.tag)}</i>
          <span class="rv-date">${esc(shortDate(it.row.ts))}</span>
        </div>
        <span class="rv-amt num">${esc(won(it.total))}</span>
      </div>
      <h3 class="rv-title">${esc(q.title)}</h3>
      <p class="rv-ask">${esc(q.ask(Object.assign({}, it.row, { total: it.total })))}</p>
      <p class="rv-why">${esc(q.why)}</p>
      <div class="opts${dense ? ' two-col compact' : ''}${dense && q.options.length % 2 ? ' odd-last' : ''}" role="group" aria-label="${esc(q.title)} 선택">
        ${q.options.map((o, i) => `
          <button type="button" class="opt${o.risks && o.risks.some(r => r.level === 'danger') ? ' is-danger' : ''}"
            data-id="${esc(it.row.id)}" data-opt="${esc(o.id)}">
            <span class="opt-mark">${Math.abs(i + 1)}</span>
            <span class="opt-txt"><b>${esc(o.label)}</b><em>${esc(o.hint)}</em></span>
          </button>`).join('')}
      </div>
    </article>`;
  }).join('');
}

/* ── 렌더: 내보내기 ───────────────────────────────────────── */
function renderExport() {
  const m = state.mode;
  const p = progressOf(m);
  const book = state.data[m];
  const isCorp = m === 'corporate';
  $('#expPercent').textContent = p.total ? p.pct + '%' : '0%';
  $('#expRing').style.setProperty('--p', p.total ? p.pct : 0);
  $('#expReady').textContent = p.total
    ? (p.need ? `${p.ready}/${p.total} 정리 · 남은 확인 ${p.need}건` : `${p.total}건 모두 정리 완료`)
    : '자료를 불러오면 준비도가 계산됩니다';
  $('#expTitle').textContent = isCorp ? '법인 결산조정 의뢰 패키지' : '개인사업자 신고 자료 패키지';
  $('#expDesc').textContent = isCorp
    ? '복식부기 분개장과 결산 체크리스트를 세무사에게 그대로 전달하세요.'
    : '간편장부 요약과 가사경비 제외 내역을 신고 자료로 쓰세요.';
  $('#expWarn').hidden = !(p.total && p.need);

  const disabled = !book.loaded;
  const bizLoaded = !!state.biz[m].loaded;
  const monthly = { key: 'monthly', title: '월별 매입·매출 요약 CSV', sub: '부가세 차액 · 카테고리 비중', icon: 'csv', needsBiz: true };
  const xlsxRep = { key: 'xlsx', title: '대표님 보고용 정산 엑셀', sub: '요약·월별·카테고리·상세 4시트 (.xlsx)', icon: 'doc', primary: true };
  const files = isCorp
    ? [
        xlsxRep,
        { key: 'journal', title: '분개장 CSV', sub: '더존·세무사랑 호환 · UTF-8 BOM', icon: 'csv', primary: true },
        { key: 'mapping', title: '계정과목 매핑표', sub: '코드·과목명·유형 대조표', icon: 'csv' },
        monthly,
        { key: 'report', title: '결산조정 의뢰 리포트', sub: '가지급금·불공제·미확인 체크', icon: 'doc', primary: true }
      ]
    : [
        xlsxRep,
        { key: 'book', title: '간편장부 요약 CSV', sub: '국세청 간편장부 열 구성 · 수입/경비', icon: 'csv', primary: true },
        { key: 'excluded', title: '가사경비 제외 내역', sub: '생활비로 뺀 항목과 합계', icon: 'csv' },
        monthly,
        { key: 'report', title: '부가세·종소세 신고 요약', sub: '매입세액·증빙·신고 일정', icon: 'doc', primary: true }
      ];

  $('#expFiles').innerHTML = files.map(f => {
    const off = f.needsBiz ? !bizLoaded : disabled;
    return `
    <div class="file ${f.primary ? 'primary' : ''}">
      <span class="file-ico ${f.icon}" aria-hidden="true"></span>
      <span class="file-txt"><b>${esc(f.title)}</b><em>${esc(f.sub)}</em></span>
      <span class="file-act">
        ${f.key === 'report'
          ? `<button class="btn ghost sm" data-preview ${off ? 'disabled' : ''}>미리보기</button>
             <button class="btn dark sm" data-download="report" ${off ? 'disabled' : ''}>HTML 저장</button>`
          : `<button class="btn ${f.primary ? 'dark' : 'ghost'} sm" data-download="${f.key}" ${off ? 'disabled' : ''}>${f.key === 'xlsx' ? '엑셀 내려받기' : '내려받기'}</button>`}
      </span>
    </div>`;
  }).join('');

  $('#expCheck').innerHTML = (isCorp ? [
    '전표 단위 복식부기 분개 (차변=대변 자동 검증)',
    '부가세 공제/불공제 구분과 매입세액 합계',
    '대표자 인출 → 급여·가수금·가지급금 구분',
    '업무용 승용차 불공제·운행기록 필요 표시',
    '확인 못 한 건은 ‘미확인(999)’으로 남김 — 숨기지 않음'
  ] : [
    '수입·필요경비·가사경비(제외) 3단 구분',
    '부가세 공제/불공제와 매입세액 합계',
    '휴대폰 겸용 50% 공제 등 부분 공제 반영',
    '증빙 없는 항목 따로 표시',
    '확인 못 한 건은 ‘미확인’으로 남김 — 숨기지 않음'
  ]).map(txt => `<li class="on"><span class="tick" aria-hidden="true">✓</span>${esc(txt)}</li>`).join('');

  $('#expNote').textContent = isCorp
    ? '더존·세무사랑에서 계정코드 매핑만 확인하면 바로 업로드할 수 있습니다. 프로그램 버전에 따라 코드표가 다를 수 있어 매핑표를 함께 넣었습니다.'
    : '간편장부는 국세청 서식의 열 구성을 따랐습니다. 홈택스 장부 작성이나 세무사 전달 자료로 쓰세요.';
}

/* ── 렌더: 모바일 독 ─────────────────────────────────────── */
function renderDock() {
  const m = state.mode;
  const p = progressOf(m);
  const dock = $('#dock');
  dock.hidden = !p.total;
  if (!p.total) return;
  $('#dockText').textContent = p.need ? `확인 ${p.need}건 남음` : '정리 완료';
  $('#dockPct').textContent = p.pct + '%';
  $('#dockBar').style.width = p.pct + '%';
}

/* ══════════════════════════════════════════════════════════
 * 홈택스 매입·매출 — 월별 요약 · 카테고리 집계
 * 전자세금계산서 / 사업용 카드 / 현금영수증 CSV를 브라우저에서만 파싱합니다.
 * ══════════════════════════════════════════════════════════ */
function bizRowCat(mode, row) {
  const ov = state.biz[mode].overrides[row.id];
  if (ov && bizCatDef(mode, ov)) return ov;
  return bizCatDef(mode, row.cat) ? row.cat : bizDefaultCat(mode, row.kind);
}

function bizMonthOf(row) {
  const m = String(row.d || '').match(/^(\d{4})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}` : '';
}

function bizMonths(mode) {
  const set = new Set();
  state.biz[mode].rows.forEach(r => { const m = bizMonthOf(r); if (m) set.add(m); });
  return Array.from(set).sort();
}

function bizTotals(mode, month) {
  const rows = state.biz[mode].rows.filter(r => !month || month === 'all' || bizMonthOf(r) === month);
  const t = { salesCount: 0, salesSupply: 0, salesVat: 0, purchaseCount: 0, purchaseSupply: 0, purchaseVat: 0, count: rows.length };
  rows.forEach(r => {
    if (r.kind === 'sales') {
      t.salesCount++; t.salesSupply += r.supply; t.salesVat += r.vat;
    } else {
      t.purchaseCount++; t.purchaseSupply += r.supply; t.purchaseVat += r.vat;
    }
  });
  t.vatDiff = t.salesVat - t.purchaseVat;
  t.margin = t.salesSupply - t.purchaseSupply;
  t.marginPct = t.salesSupply ? t.margin / t.salesSupply : 0;
  return t;
}

function bizMonthly(mode) {
  return bizMonths(mode).map(month => Object.assign({ month }, bizTotals(mode, month)));
}

/* 카테고리별 집계 — 매출/매입을 따로 묶고, 비중은 같은 방향 합계 대비 */
function bizCatSummary(mode, month) {
  const rows = state.biz[mode].rows.filter(r => !month || month === 'all' || bizMonthOf(r) === month);
  const out = { sales: [], purchase: [], salesTotal: 0, purchaseTotal: 0 };
  ['sales', 'purchase'].forEach(kind => {
    const map = new Map();
    rows.filter(r => r.kind === kind).forEach(r => {
      const key = bizRowCat(mode, r);
      const def = bizCatDef(mode, key) || { label: '기타', vat: 'none', acct: '999' };
      if (!map.has(key)) map.set(key, { key, label: def.label, vat: def.vat, acct: def.acct, count: 0, supply: 0, vat: 0, total: 0 });
      const c = map.get(key);
      c.count++; c.supply += r.supply; c.vat += r.vat; c.total += r.supply + r.vat;
    });
    const list = Array.from(map.values()).sort((a, b) => b.total - a.total);
    const sum = list.reduce((a, c) => a + c.total, 0);
    list.forEach(c => { c.share = sum ? c.total / sum : 0; });
    out[kind] = list;
    out[kind + 'Total'] = sum;
  });
  return out;
}

function bizMonthLabel(month) {
  return month === 'all' ? '전체 기간' : periodLabel(month);
}

function bizPct(v) {
  return (Math.round(v * 1000) / 10).toFixed(1) + '%';
}

/* ── 매입·매출 집계: 화면 ─────────────────────────────────── */
function bizCatOptions(mode, kind, current) {
  const list = BIZ_CATEGORIES[mode][kind] || [];
  return list.map(c => `<option value="${esc(c.key)}"${c.key === current ? ' selected' : ''}>${esc(c.label)}</option>`).join('');
}

function bizCatTag(def) {
  if (!def || def.vat !== 'non') return '';
  return '<i class="mini warn">불공제</i>';
}

function renderBiz() {
  const m = state.mode;
  const book = state.biz[m];
  const body = $('#bizBody');
  if (!body) return;
  const dl = $('#bizDownload');
  if (dl) dl.disabled = !book.loaded;

  const months = bizMonths(m);
  if (state.bizMonth[m] !== 'all' && !months.includes(state.bizMonth[m])) state.bizMonth[m] = 'all';
  const month = state.bizMonth[m];

  const stateEl = $('#bizState');
  if (stateEl) {
    stateEl.textContent = book.loaded
      ? `${book.rows.length}건 · ${months.length}개월`
      : '샘플로 먼저 확인';
  }

  if (!book.loaded) {
    body.innerHTML = `
      <div class="empty biz-empty">
        <p class="empty-title">3개월 치 샘플로 월별 부가세 차액부터 보세요</p>
        <p class="empty-sub">홈택스에서 내려받은 전자세금계산서(매출·매입)와 사업용 카드·현금영수증 CSV를 그대로 넣으면 됩니다. 파일은 이 브라우저를 떠나지 않습니다.</p>
      </div>`;
    return;
  }

  const t = bizTotals(m, month);
  const monthlies = bizMonthly(m);
  const cats = bizCatSummary(m, month);
  const meta = book.meta || {};
  const range = months.length ? `${months[0]} ~ ${months[months.length - 1]}` : '—';

  const kpi = [
    { label: '매출 공급가', value: won(t.salesSupply), sub: `${t.salesCount}건 · 세액 ${won(t.salesVat)}`, hot: false },
    { label: '매입 공급가', value: won(t.purchaseSupply), sub: `${t.purchaseCount}건 · 세액 ${won(t.purchaseVat)}`, hot: false },
    { label: '예상 부가세 차액', value: won(t.vatDiff), sub: t.vatDiff < 0 ? '환급 예상 (매출세액 − 매입세액)' : '납부 예상 (매출세액 − 매입세액)', tone: t.vatDiff < 0 ? 'refund' : 'pay' },
    { label: '월 차익', value: won(t.margin), sub: `매출 − 매입 공급가 · 이익률 ${bizPct(t.marginPct)}`, tone: t.margin < 0 ? 'neg' : '' }
  ];

  const monthRow = r => `
    <div class="bt-row${r.month === month ? ' is-on' : ''}${r.month === 'total' ? ' total' : ''}" role="row" tabindex="0" data-biz-month="${esc(r.month)}" aria-label="${esc(bizMonthLabel(r.month))} 집계 보기">
      <span class="c-month" role="cell"><b>${esc(r.month === 'total' ? '합계' : r.month)}</b><em>${esc(r.month === 'total' ? bizMonthLabel(month) : Number(r.month.slice(5, 7)) + '월')}</em></span>
      <span class="n" role="cell" data-l="매출 공급가">${esc(won(r.salesSupply))}<em>${r.salesCount}건</em></span>
      <span class="n" role="cell" data-l="매출 세액">${esc(won(r.salesVat))}</span>
      <span class="n" role="cell" data-l="매입 공급가">${esc(won(r.purchaseSupply))}<em>${r.purchaseCount}건</em></span>
      <span class="n" role="cell" data-l="매입 세액">${esc(won(r.purchaseVat))}</span>
      <span class="n ${r.vatDiff < 0 ? 'refund' : 'pay'}" role="cell" data-l="예상 부가세 차액">${esc(won(r.vatDiff))}</span>
      <span class="n" role="cell" data-l="월 차익">${esc(won(r.margin))}</span>
    </div>`;

  const catBlock = (kind, title) => {
    const list = cats[kind];
    const total = cats[kind + 'Total'];
    const head = `
      <div class="bt-head" role="row">
        <span role="columnheader">${title}</span>
        <span class="n" role="columnheader">건수</span>
        <span class="n" role="columnheader">공급가액</span>
        <span class="n" role="columnheader">세액</span>
        <span class="n" role="columnheader">합계</span>
        <span class="n" role="columnheader">비중</span>
      </div>`;
    const rows = list.length ? list.map(c => `
      <div class="bt-row" role="row">
        <span class="c-cat" role="cell" data-l="${title}"><b>${esc(c.label)}</b>${bizCatTag(c)}<em>${esc(c.acct === '999' ? '계정 확인 필요' : c.acct + ' ' + acct(c.acct).name)}</em></span>
        <span class="n" role="cell" data-l="건수">${c.count}건</span>
        <span class="n" role="cell" data-l="공급가액">${esc(won(c.supply))}</span>
        <span class="n" role="cell" data-l="세액">${esc(won(c.vat))}</span>
        <span class="n" role="cell" data-l="합계">${esc(won(c.total))}</span>
        <span class="n share" role="cell" data-l="비중">${bizPct(c.share)}</span>
      </div>`).join('')
      : `<div class="bt-row empty-row"><span class="muted">이 기간에 해당하는 ${title}이 없습니다</span></div>`;
    return `<div class="bt cat" role="table" aria-label="${title} 집계">${head}${rows}
      <div class="bt-row sub" role="row">
        <span role="cell">${title} 소계</span>
        <span class="n" role="cell" data-l="건수">${list.reduce((a, c) => a + c.count, 0)}건</span>
        <span class="n" role="cell" data-l="공급가액">${esc(won(list.reduce((a, c) => a + c.supply, 0)))}</span>
        <span class="n" role="cell" data-l="세액">${esc(won(list.reduce((a, c) => a + c.vat, 0)))}</span>
        <span class="n" role="cell" data-l="합계">${esc(won(total))}</span>
        <span class="n share" role="cell" data-l="비중">${total ? '100.0%' : '—'}</span>
      </div>
    </div>`;
  };

  const detailRows = book.rows.slice().sort((a, b) => String(b.d).localeCompare(String(a.d)) || String(a.id).localeCompare(String(b.id)));
  const adjCount = book.rows.filter(r => r.adj || r.supply < 0 || r.supply + r.vat < 0).length;
  const detail = detailRows.map(r => {
    const net = r.supply + r.vat;
    const adj = r.adj || r.supply < 0 || net < 0;
    return `
    <div class="bd-row${adj ? ' adj' : ''}" data-biz-row="${esc(r.id)}">
      <span class="bd-date">${esc(r.d)}</span>
      <span class="bd-kind ${r.kind}">${r.kind === 'sales' ? '매출' : '매입'}</span>
      <span class="bd-name"><b>${esc(r.p)}${adj ? '<i class="mini adj">수정·차감</i>' : ''}</b><em>${esc(r.i || '—')} · ${esc(r.src)}</em></span>
      <span class="bd-amt num${net < 0 ? ' neg' : ''}">${esc(won(net))}</span>
      <select class="bd-sel" data-cat-row="${esc(r.id)}" aria-label="${esc(r.p)} 카테고리">
        ${bizCatOptions(m, r.kind, bizRowCat(m, r))}
      </select>
    </div>`;
  }).join('');

  body.innerHTML = `
    <div class="biz-meta">
      <span class="meta-strong">${esc(meta.company || (m === 'corporate' ? '내 법인' : '내 사업'))}</span>
      <span class="dot"></span><span>${esc(range)}</span>
      <span class="dot"></span><span>${esc(meta.label || '올린 자료')}</span>
      ${meta.note ? `<span class="biz-meta-note">${esc(meta.note)}</span>` : ''}
      ${adjCount ? `<span class="biz-meta-note adj">수정·취소 세금계산서 ${adjCount}건 반영 (음수로 차감)</span>` : ''}
    </div>

    <div class="biz-kpis">
      ${kpi.map(k => `<div class="bk ${k.tone || ''}"><span>${esc(k.label)}</span><b>${esc(k.value)}</b><em>${esc(k.sub)}</em></div>`).join('')}
    </div>

    <div class="biz-scope">집계 기준 <b>${esc(bizMonthLabel(month))}</b> · 월별 표에서 달을 누르면 그 달 기준으로 바뀝니다</div>

    <div class="bt-wrap">
      <div class="bt-title"><h3>월별 요약</h3><p>예상 부가세 차액 = 매출세액 − 매입세액 (음수는 환급)</p></div>
      <div class="bt monthly" role="table" aria-label="월별 매입·매출 요약">
        <div class="bt-head" role="row">
          <span role="columnheader">월</span>
          <span class="n" role="columnheader">매출 공급가</span>
          <span class="n" role="columnheader">매출 세액</span>
          <span class="n" role="columnheader">매입 공급가</span>
          <span class="n" role="columnheader">매입 세액</span>
          <span class="n" role="columnheader">예상 부가세 차액</span>
          <span class="n" role="columnheader">월 차익</span>
        </div>
        ${monthlies.map(monthRow).join('')}
        ${monthRow(Object.assign({ month: 'total' }, t))}
      </div>
    </div>

    <div class="bt-wrap">
      <div class="bt-title cat-head">
        <div><h3>카테고리별 집계</h3><p>거래처·품목 키워드로 자동 배정 · 비중은 같은 방향 합계 기준</p></div>
        <label class="sel biz-monthsel"><span>기준 월</span>
          <select id="bizCatMonth" aria-label="카테고리 집계 기준 월">
            <option value="all"${month === 'all' ? ' selected' : ''}>전체 기간</option>
            ${months.map(mo => `<option value="${esc(mo)}"${mo === month ? ' selected' : ''}>${esc(periodLabel(mo))}</option>`).join('')}
          </select>
        </label>
      </div>
      ${catBlock('sales', '매출 카테고리')}
      ${catBlock('purchase', '매입 카테고리')}
    </div>

    <details class="biz-detail" id="bizDetailBox"${state.bizOpen ? ' open' : ''}>
      <summary><span>거래별 카테고리</span><b id="bizDetailCount">${book.rows.length}건</b><em>드롭다운을 바꾸면 집계가 바로 다시 계산됩니다${adjCount ? ` · 수정·차감 ${adjCount}건은 음수로 더해집니다` : ''}</em></summary>
      <div class="bd-list" id="bizDetail">${detail}</div>
    </details>`;

  const box = $('#bizDetailBox');
  if (box) box.addEventListener('toggle', () => { state.bizOpen = box.open; });
}

/* ── 매입·매출: 샘플 · 업로드 · 내려받기 ───────────────────── */
function loadBizSample(mode) {
  const s = BIZ_SAMPLES[mode];
  state.biz[mode] = {
    loaded: true,
    meta: { company: s.company, owner: s.owner, period: s.period, label: s.label, note: s.note, source: 'sample' },
    rows: s.rows.map((r, i) => ({
      id: `b_${mode}_${Date.now()}_${i}`,
      d: r.d, kind: r.k, src: r.src, p: r.p, i: r.i,
      supply: r.supply, vat: r.vat,
      cat: guessBizCat(mode, r.k, r.p, r.i)
    })),
    overrides: {}
  };
  state.bizMonth[mode] = 'all';
  if (state.mode !== mode) state.mode = mode;
  persist();
  renderChrome();
  toast(`${s.label}을 불러왔습니다 · ${s.rows.length}건`);
  const sec = document.getElementById('biz');
  if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ── 매입·매출 표 파서 — 홈택스 전자세금계산서 · 사업용 카드 · 현금영수증
 *   텍스트(CSV/TSV/;·|)와 엑셀 시트를 같은 표(2차원 배열) 파서로 읽습니다.
 *   위쪽 1~30줄에서 헤더 행을 자동 탐지하고, 홈택스 목록처럼 '상호'가
 *   공급자·공급받는자에 두 번 나오면 매출/매입 방향에 맞는 쪽을 거래처로 씁니다.
 */
const BIZ_ALIAS = {
  date: ['작성일자', '작성일', '거래일자', '거래일', '거래일시', '승인일자', '승인일', '승인일시',
    '이용일시', '이용일자', '이용일', '사용일시', '사용일자', '사용일', '발행일자', '발행일', '매출일자',
    '계산서일자', '결제일자', '결제일', '일자', '날짜'],
  kind: ['매출매입구분', '매입매출구분', '전자세금계산서분류', '전자세금계산서종류', '세금계산서종류',
    '거래구분', '매출입구분', '사업자구분', '구분', '종류'],
  partner: ['거래처명', '거래처', '상호명', '상호', '가맹점명', '가맹점', '매출처명', '매출처', '매입처명', '매입처',
    '사용처명', '사용처', '의뢰인', '받는분', '받는사람', '공급받는자', '공급자', '업체명', '판매처'],
  item: ['품목명', '품목', '품명', '업종', '항목', '상품명', '거래내용', '내용', '품목명칭'],
  supply: ['공급가액', '공급금액', '공급가격', '공급가', '과세표준'],
  vat: ['부가세액', '부가세', '부가가치세', '세액', 'vat'],
  total: ['합계금액', '합계', '총액', '승인금액', '결제금액', '거래금액', '청구금액', '이용금액', '금액']
};

const H = v => TPFile.norm(v);

function findCol(cells, names, opts) {
  const opt = opts || {};
  const used = opt.used;
  const bad = h => (opt.exclude || []).some(x => h.includes(H(x)));
  const free = i => i >= 0 && !(used && used.has(i)) && !bad(cells[i]);
  for (const n of names) {
    const k = H(n);
    const i = cells.findIndex((h, j) => free(j) && h === k);
    if (i >= 0) { if (used) used.add(i); return i; }
  }
  for (const n of names) {
    const k = H(n);
    const i = cells.findIndex((h, j) => free(j) && h.startsWith(k));
    if (i >= 0) { if (used) used.add(i); return i; }
  }
  for (const n of names) {
    const k = H(n);
    if (k.length < 2) continue;
    const i = cells.findIndex((h, j) => free(j) && h.includes(k));
    if (i >= 0) { if (used) used.add(i); return i; }
  }
  return -1;
}

function colList(cells) {
  const names = (cells || []).map(c => String(c == null ? '' : c).replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!names.length) return '열 이름 없음';
  const shown = names.slice(0, 8).map(n => (n.length > 16 ? n.slice(0, 16) + '…' : n));
  return shown.join(' · ') + (names.length > 8 ? ` 외 ${names.length - 8}개` : '');
}

function bizCols(cells, docKind) {
  const used = new Set();
  const idx = {};
  idx.date = findCol(cells, BIZ_ALIAS.date, { used });
  idx.kind = findCol(cells, BIZ_ALIAS.kind, { used, exclude: ['번호'] });

  /* 홈택스 전자세금계산서: 공급자·공급받는자 양쪽에 '상호'가 있어 방향으로 고른다 */
  const buyerAt = cells.findIndex(h => h.includes('공급받는자') && /번호$/.test(h));
  const sellerAt = cells.findIndex(h => h.startsWith('공급자') && /번호$/.test(h));
  let partner = -1;
  if (buyerAt >= 0 || sellerAt >= 0) {
    const start = (docKind === 'sales' ? buyerAt : sellerAt);
    const from = start >= 0 ? start : Math.max(buyerAt, sellerAt);
    for (let i = from + 1; i < cells.length; i++) {
      if (/^(상호|상호명|법인명|업체명)$/.test(cells[i])) { partner = i; break; }
    }
    if (partner < 0) {
      for (let i = 0; i < cells.length; i++) if (/^(상호|상호명|법인명|업체명)$/.test(cells[i])) { partner = i; break; }
    }
    if (partner >= 0) used.add(partner);
  }
  idx.partner = partner >= 0
    ? partner
    : findCol(cells, BIZ_ALIAS.partner, { used, exclude: ['등록번호', '사업자번호', '승인번호', '이메일', '주소', '비고'] });
  idx.item = findCol(cells, BIZ_ALIAS.item, { used });
  idx.supply = findCol(cells, BIZ_ALIAS.supply, { used });
  idx.vat = findCol(cells, BIZ_ALIAS.vat, { used });
  idx.total = findCol(cells, BIZ_ALIAS.total, { used, exclude: ['잔액', '한도', '공급가액', '세액', '부가세', '증권', '수표', '할인', '수수료', '건수'] });
  return idx;
}

function findBizHeader(g) {
  let best = null;
  const max = Math.min(g.length, 30);
  for (let i = 0; i < max; i++) {
    const raw = g[i] || [];
    const cells = raw.map(H);
    if (cells.filter(Boolean).length < 3) continue;
    const idx = bizCols(cells, null);
    if (idx.date < 0 || (idx.supply < 0 && idx.total < 0)) continue;
    let score = 4;
    if (idx.partner >= 0) score += 2;
    if (idx.item >= 0) score += 1;
    if (idx.supply >= 0) score += 2;
    if (idx.vat >= 0) score += 1;
    if (idx.total >= 0) score += 2;
    if (idx.kind >= 0) score += 1;
    if (!best || score > best.score) best = { row: i, cells: cells, idx: idx, score: score };
  }
  return best;
}

function kindHintFromText(txt) {
  const s = String(txt || '');
  const sales = /매출/.test(s);
  const purchase = /매입/.test(s);
  if (sales && !purchase) return 'sales';
  if (purchase && !sales) return 'purchase';
  return null;
}

function bizDocKind(g, headerRow, nameHint) {
  const lines = [];
  for (let i = 0; i < Math.min(headerRow, g.length); i++) lines.push((g[i] || []).join(' '));
  const fromTitle = kindHintFromText(lines.join(' '));
  if (fromTitle) return fromTitle;
  return kindHintFromText(nameHint || '');
}

function bizMetaCompany(g, headerRow) {
  for (let i = 0; i < Math.min(headerRow, g.length); i++) {
    const row = g[i] || [];
    for (let c = 0; c < row.length - 1; c++) {
      if (H(row[c]) === '상호' && String(row[c + 1] || '').trim()) return String(row[c + 1]).trim();
    }
  }
  return '';
}

/* CSV/TSV 파서 — 홈택스 세금계산서·카드·현금영수증 내보내기 형식 */
function parseBizTable(text, mode, forcedKind, nameHint) {
  return parseBizGrid(TPFile.gridFromText(text), mode, forcedKind, nameHint);
}

function parseBizGrid(grid, mode, forcedKind, nameHint) {
  const g = (grid || []).map(r => (r || []).map(v => String(v == null ? '' : v)));
  if (!g.length) return { error: '내용이 비어 있습니다' };
  const head = findBizHeader(g);
  const found = head ? g[head.row] : null;
  if (!head) {
    const peek = g.slice(0, 3).map(r => r.filter(Boolean).slice(0, 6).join(' · ')).filter(Boolean).join(' / ');
    return { error: '헤더 행을 찾지 못했습니다 — 위쪽 30줄에서 작성일자·거래처명·공급가액(또는 합계금액) 열을 찾지 못했습니다' + (peek ? ` (읽은 내용: ${peek})` : '') };
  }
  const docKind = forcedKind || bizDocKind(g, head.row, nameHint);
  const idx = bizCols(head.cells, docKind);
  if (idx.date < 0) return { error: `작성일자·거래일자 열을 찾지 못했습니다 (헤더: ${colList(found)})` };
  if (idx.partner < 0 && idx.item < 0) {
    return { error: `거래처명·상호·가맹점명 열을 찾지 못했습니다 (헤더: ${colList(found)})` };
  }
  if (idx.supply < 0 && idx.total < 0) {
    return { error: `공급가액·합계금액 열을 찾지 못했습니다 (헤더: ${colList(found)})` };
  }

  const rows = [];
  let capped = false;
  for (let r = head.row + 1; r < g.length; r++) {
    if (rows.length >= MAX_ROWS) { capped = true; break; }
    const cells = g[r] || [];
    if (cells.filter(c => String(c).trim()).length < 3) continue;
    const p = cleanText(idx.partner >= 0 ? cells[idx.partner] : '');
    const item = cleanText(idx.item >= 0 ? cells[idx.item] : '');
    if (!p && !item) continue;
    if (/^(합계|총계|소계|계)$/.test(p) || /^(합계|총계|소계|계)$/.test(item)) continue;
    if (/^총\s*[\d,]+\s*건$/.test(p) || /^총\s*[\d,]+\s*건$/.test(item)) continue;

    /* 수정·취소 세금계산서는 금액이 음수로 내려온다.
     * 부호를 지우면 매출·매입이 부풀려지므로, 값은 절댓값으로 계산하되
     * 한 행의 부호(음수)는 공급가액·세액에 그대로 되살려 집계에서 차감되게 한다. */
    const rawSupply = idx.supply >= 0 ? amount(cells[idx.supply]) : 0;
    const rawVat = idx.vat >= 0 ? amount(cells[idx.vat]) : null;
    const rawTotal = idx.total >= 0 ? amount(cells[idx.total]) : null;
    const negRow = rawSupply < 0 || (rawVat != null && rawVat < 0) || (rawTotal != null && rawTotal < 0);
    let supply = Math.abs(rawSupply);
    let vat = rawVat == null ? null : Math.abs(rawVat);
    let total = rawTotal == null ? null : Math.abs(rawTotal);
    if (!supply && total == null) continue;
    if (supply && (vat == null || vat === 0) && total != null && total > supply) vat = total - supply;
    if (supply && vat == null) vat = Math.round(supply * 0.1);
    if (supply && total == null) total = supply + vat;
    if (!supply && total != null) {
      if (vat == null) vat = Math.round(total / 11);
      supply = Math.max(0, total - vat);
    }
    if (!supply && !total) continue;
    if (negRow) { supply = -supply; vat = -vat; }

    let kind = docKind || 'purchase';
    if (idx.kind >= 0) {
      const raw = String(cells[idx.kind] || '');
      if (/매출|판매|수입/.test(raw)) kind = 'sales';
      else if (/매입|구매|지출|카드|현금영수증/.test(raw)) kind = 'purchase';
    }

    const d = dateOf(normalizeTs(cells[idx.date]));
    const cat = guessBizCat(mode, kind, p, item);
    rows.push({
      id: `b_${mode}_${Date.now()}_${rows.length}`,
      d: d, kind: kind, src: '올린 자료', p: p || item, i: item,
      supply: Math.round(supply), vat: Math.round(vat), cat: cat, adj: negRow
    });
  }
  if (!rows.length) return { error: '읽을 수 있는 거래 행이 없습니다' + (idx.supply < 0 && idx.total < 0 ? ' · 공급가액 열 확인' : '') };
  return { rows: rows, meta: { company: bizMetaCompany(g, head.row) }, hasPartner: idx.partner >= 0, docKind: docKind, capped: capped };
}

function addBizRows(parsed, opts) {
  const m = state.mode;
  const book = state.biz[m];
  const meta = parsed.meta || {};
  if (!book.loaded) {
    book.loaded = true;
    book.meta = {
      company: meta.company || opts.name || (m === 'corporate' ? '내 법인' : '내 사업'),
      owner: m === 'corporate' ? '대표' : '사업자',
      period: '',
      label: opts.label || '올린 자료', source: 'upload'
    };
  }
  book.rows.push(...parsed.rows);
  const ms = bizMonths(m);
  book.meta.period = ms.length ? `${ms[0]} ~ ${ms[ms.length - 1]}` : '';
  state.bizMonth[m] = 'all';
  persist();
  renderChrome();
  const failTxt = opts.fails && opts.fails.length ? ` · 실패 ${opts.fails.length}개(${opts.fails.join(', ')})` : '';
  const capTxt = opts.capped ? ` · 최대 ${MAX_ROWS.toLocaleString('ko-KR')}행까지만 반영` : '';
  if ((opts.files && opts.files > 1) || (opts.fails && opts.fails.length)) {
    const sc = parsed.rows.filter(r => r.kind === 'sales').length;
    const pc = parsed.rows.filter(r => r.kind === 'purchase').length;
    const parts = [];
    if (sc) parts.push(`매출 ${sc}건`);
    if (pc) parts.push(`매입 ${pc}건`);
    toast(`${opts.files}개 파일 반영 (${(parts.join(' · ') || parsed.rows.length + '건')} 추가) · 총 ${book.rows.length}건${failTxt}${capTxt}`);
  } else {
    toast(`${parsed.rows.length}건을 집계에 추가했습니다 · 총 ${book.rows.length}건${failTxt}${capTxt}`);
  }
  const sec = document.getElementById('biz');
  if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function bizFileBase(mode) {
  return `세무패스_${mode === 'corporate' ? '법인' : '개인'}_월별매입매출_카테고리요약`;
}

function buildBizSummaryCsv(mode) {
  const book = state.biz[mode];
  const months = bizMonths(mode);
  const sel = state.bizMonth[mode] || 'all';
  const all = bizTotals(mode, 'all');
  const rows = [
    ['세무패스 월별 매입·매출 · 카테고리 요약'],
    ['사업자 구분', mode === 'corporate' ? '법인사업자' : '개인사업자'],
    ['상호', book.meta ? book.meta.company : ''],
    ['집계 기간', months.length ? `${months[0]} ~ ${months[months.length - 1]}` : ''],
    ['작성일', today()],
    ['자료', book.meta ? book.meta.label : '올린 자료'],
    [],
    ['[월별 요약]'],
    ['월', '매출 건수', '매출 공급가액', '매출 세액', '매입 건수', '매입 공급가액', '매입 세액', '예상 부가세 차액', '월 차익']
  ];
  bizMonthly(mode).forEach(r => rows.push([
    r.month, r.salesCount, r.salesSupply, r.salesVat,
    r.purchaseCount, r.purchaseSupply, r.purchaseVat, r.vatDiff, r.margin
  ]));
  rows.push(['합계', all.salesCount, all.salesSupply, all.salesVat, all.purchaseCount, all.purchaseSupply, all.purchaseVat, all.vatDiff, all.margin]);

  const blocks = [['all', bizCatSummary(mode, 'all')]];
  if (sel !== 'all') blocks.push([sel, bizCatSummary(mode, sel)]);
  blocks.forEach(([scope, cats]) => {
    rows.push([]);
    rows.push([`[카테고리 요약 — ${bizMonthLabel(scope)}]`]);
    rows.push(['구분', '카테고리', '건수', '공급가액', '세액', '합계', '비중(%)']);
    [['매출', 'sales'], ['매입', 'purchase']].forEach(([label, kind]) => {
      cats[kind].forEach(c => rows.push([label, c.label, c.count, c.supply, c.vat, c.total, bizPct(c.share).replace('%', '')]));
      rows.push([`${label} 합계`, '', cats[kind].reduce((a, c) => a + c.count, 0),
        cats[kind].reduce((a, c) => a + c.supply, 0), cats[kind].reduce((a, c) => a + c.vat, 0),
        cats[kind + 'Total'], cats[kind + 'Total'] ? '100.0' : '0']);
    });
  });
  return '\ufeff' + csvText(rows);
}

/* ── 이벤트: 모드 ─────────────────────────────────────────── */
function setMode(mode) {
  if (!MODES[mode] || mode === state.mode) return;
  state.mode = mode;
  persist();
  renderChrome();
  const active = document.querySelector('.mode-btn.is-on');
  if (active) active.focus({ preventScroll: true });
}

/* ── 이벤트: 샘플 ─────────────────────────────────────────── */
let seq = 0;
function loadSample(mode) {
  const s = SAMPLES[mode];
  state.data[mode] = {
    loaded: true,
    meta: { company: s.company, owner: s.owner, period: s.period, label: s.label, source: 'sample', note: s.note },
    rows: s.rows.map(r => Object.assign({}, r, { id: `s_${mode}_${++seq}`, src: 'sample' })),
    answers: {}
  };
  state.filter[mode] = 'all';
  if (state.mode !== mode) state.mode = mode;
  persist();
  renderChrome();
  toast(`${s.label}을 불러왔습니다 · ${s.rows.length}건`);
  document.getElementById('ledger').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ── 이벤트: 파일/붙여넣기 ───────────────────────────────── */
function addParsedRows(parsed, opts) {
  const m = state.mode;
  const book = state.data[m];
  const ch = opts.channel;
  const meta = parsed.meta || {};
  if (!book.loaded) {
    book.loaded = true;
    book.meta = {
      company: meta.owner || opts.name || (m === 'corporate' ? '내 법인' : '내 사업'),
      owner: m === 'corporate' ? '대표' : '사업자',
      period: parsed.period || periodOfRows(parsed.rows),
      label: opts.label || '올린 자료',
      note: meta.account ? `계좌 ****${String(meta.account).slice(-4)}` : '',
      source: 'upload'
    };
  }
  const start = book.rows.length;
  parsed.rows.forEach((r, i) => {
    book.rows.push({
      id: `u_${m}_${Date.now()}_${++seq}_${i}`,
      ts: r.ts, desc: r.desc, out: r.out, in: r.in, ch,
      src: 'upload'
    });
  });
  book.meta.period = book.meta.period || periodOfRows(parsed.rows);
  state.filter[m] = 'all';
  persist();
  renderChrome();
  const extra = [opts.extra, opts.fails && opts.fails.length ? `실패 ${opts.fails.length}개(${opts.fails.join(', ')})` : ''].filter(Boolean).join(' · ');
  const extraTxt = extra ? ' · ' + extra : '';
  if ((opts.files && opts.files > 1) || (opts.fails && opts.fails.length)) {
    toast(`${opts.files}개 파일 반영 · ${parsed.rows.length}건 추가${extraTxt} · ${start} → ${book.rows.length}건`);
  } else {
    toast(`${parsed.rows.length}건을 추가했습니다${extraTxt} · ${start} → ${book.rows.length}건`);
  }
  document.getElementById('queue').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function guessPeriod(rows) {
  for (const r of rows) {
    const mm = String(r.ts).match(/(\d{4})[-.](\d{2})/);
    if (mm) return `${mm[1]}-${mm[2]}`;
  }
  return '2026-11';
}

/* ── 통장·카드 표 파서 — 국민·신한·기업·우리·하나·농협·카카오뱅크·토스 및 홈택스
 *   열 이름 별칭을 폭넓게 잡고, 위쪽 1~30줄에서 헤더 행을 자동 탐지합니다.
 *   같은 표(2차원 배열) 파서를 텍스트(CSV/TSV)와 엑셀 시트가 함께 씁니다.
 */
const STMT_ALIAS = {
  date: ['거래일시', '거래일자', '거래일', '거래시각', '승인일시', '승인일자', '승인일',
    '이용일시', '이용일자', '이용일', '사용일시', '사용일자', '사용일', '매출일자', '결제일자', '결제일',
    '입금일시', '출금일시', '작성일자', '작성일', '일시', '날짜', '일자'],
  time: ['거래시간', '거래시각', '승인시간', '이용시간', '사용시간', '시간'],
  desc: ['기재내용', '거래내용', '거래내역', '거래메모', '입금내역', '출금내역', '내역', '내용',
    '상호명', '상호', '가맹점명', '가맹점', '이용가맹점', '이용내역', '사용처', '거래처명', '거래처',
    '의뢰인', '받는분', '받으신분', '받는사람', '수취인', '송금인', '입금자', '보낸분', '예금주', '적요'],
  jeokyo: ['적요'],
  memo: ['메모', '비고', '참고', '취급점', '영업점', '점포명', '이용점'],
  out: ['출금액', '출금금액', '출금', '지급액', '지급금액', '지급', '찾으신금액', '찾으신',
    '인출액', '인출금액', '인출', '사용금액', '이용금액', '승인금액', '결제금액', '카드사용액',
    '이체금액', '보낸금액', '보내신금액', '송금액', '지출액', '지출', '납부액', '현금인출'],
  in: ['입금액', '입금금액', '입금', '맡기신금액', '맡기신', '예입액', '예입',
    '수입금액', '수입', '받으신금액', '받으신', '회수금액', '환급금액', '충전금액', '입금받은금액'],
  amt: ['거래금액', '이용금액', '승인금액', '결제금액', '사용금액', '청구금액', '거래액', '금액', '합계', '총액'],
  balance: ['거래후잔액', '잔액', '통장잔액', '최종잔액', '잔여액', '현재잔액', '거래잔액'],
  dir: ['거래구분', '입출구분', '출입구분', '입출금구분', '거래유형', '유형', '구분', '매출매입구분', '종류']
};

const STMT_AMT_EXCLUDE = ['잔액', '한도', '가능', '누계', '합계', '총', '잔여'];

function stmtCols(cells) {
  const used = new Set();
  const idx = {};
  idx.date = findCol(cells, STMT_ALIAS.date, { used: used });
  idx.time = findCol(cells, STMT_ALIAS.time, { used: used });
  idx.desc = findCol(cells, STMT_ALIAS.desc, { used: used });
  idx.memo = findCol(cells, STMT_ALIAS.memo, { used: used });
  idx.jeokyo = findCol(cells, STMT_ALIAS.jeokyo, { used: used });
  idx.out = findCol(cells, STMT_ALIAS.out, { used: used, exclude: STMT_AMT_EXCLUDE });
  idx.in = findCol(cells, STMT_ALIAS.in, { used: used, exclude: STMT_AMT_EXCLUDE });
  idx.amt = findCol(cells, STMT_ALIAS.amt, { used: used, exclude: STMT_AMT_EXCLUDE.concat(['세액', '공급가액', '증권', '수표']) });
  idx.balance = findCol(cells, STMT_ALIAS.balance, { used: used });
  idx.dir = findCol(cells, STMT_ALIAS.dir, { used: used, exclude: ['번호'] });
  return idx;
}

function findStmtHeader(g) {
  let best = null;
  const max = Math.min(g.length, 30);
  for (let i = 0; i < max; i++) {
    const raw = g[i] || [];
    const cells = raw.map(H);
    if (cells.filter(Boolean).length < 3) continue;
    const idx = stmtCols(cells);
    if (idx.date < 0) continue;
    if (idx.out < 0 && idx.in < 0 && idx.amt < 0) continue;
    let score = 5;
    if (idx.desc >= 0) score += 2;
    if (idx.out >= 0) score += 2;
    if (idx.in >= 0) score += 2;
    if (idx.amt >= 0) score += 1;
    if (idx.balance >= 0) score += 1;
    if (!best || score > best.score) best = { row: i, cells: cells, idx: idx, score: score };
  }
  return best;
}

function cleanText(v) {
  return String(v == null ? '' : v).replace(/^"|"$/g, '').replace(/\s+/g, ' ').trim();
}

function periodOfRows(rows) {
  const months = (rows || [])
    .map(r => (String(r.ts).match(/^(\d{4})-(\d{2})/) || [])[0])
    .filter(Boolean)
    .sort();
  if (!months.length) return '';
  const a = months[0];
  const b = months[months.length - 1];
  return a === b ? a : `${a} ~ ${b}`;
}

function readStatementMeta(g, headRow) {
  const meta = { account: '', owner: '', from: '', to: '' };
  for (let i = 0; i < Math.min(headRow, g.length); i++) {
    const parts = [];
    const seen = new Set();
    (g[i] || []).forEach(c => {
      const t = String(c || '').trim();
      if (!t || seen.has(t)) return;
      seen.add(t);
      parts.push(t);
    });
    const line = parts.join(' ').slice(0, 500);   /* 머리말 줄만 본다 — 긴 문자열 역추적 방어 */
    if (!line) continue;
    let m = line.match(/계좌번호\s*[:：]?\s*([0-9][0-9-]{5,})/);
    if (m && !meta.account) meta.account = m[1];
    m = line.match(/(?:예금주|예금주명|고객명|성명|계좌명의)\s*[:：]?\s*(.+)$/);
    if (m && !meta.owner) meta.owner = m[1].replace(/\s+/g, ' ').trim();
    m = line.match(/(?:조회기간|거래기간)\s*[:：]?\s*(\d{4})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})\s*[~～-]\s*(\d{4})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})/);
    if (m && !meta.from) {
      meta.from = `${m[1]}-${String(m[2]).padStart(2, '0')}`;
      meta.to = `${m[4]}-${String(m[5]).padStart(2, '0')}`;
    }
  }
  return meta;
}

/* CSV/TSV 파서 (따옴표 지원) */
function parseTable(text) {
  return parseStatementGrid(TPFile.gridFromText(text));
}

function parseStatementGrid(grid) {
  const g = (grid || []).map(r => (r || []).map(v => String(v == null ? '' : v)));
  if (!g.length) return { error: '내용이 비어 있습니다' };
  const head = findStmtHeader(g);
  if (!head) {
    const peek = g.slice(0, 3).map(r => r.filter(Boolean).slice(0, 6).join(' · ')).filter(Boolean).join(' / ');
    return { error: '헤더 행을 찾지 못했습니다 — 위쪽 30줄에서 거래일시·출금·입금(지급·맡기신금액) 열을 찾지 못했습니다' + (peek ? ` (읽은 내용: ${peek})` : '') };
  }
  const rawHeader = g[head.row];
  const idx = head.idx;
  if (idx.date < 0) return { error: `거래일시·거래일자 열을 찾지 못했습니다 (헤더: ${colList(rawHeader)})` };
  if (idx.out < 0 && idx.in < 0 && idx.amt < 0) {
    return { error: `출금·입금(지급·맡기신금액) 열을 찾지 못했습니다 (헤더: ${colList(rawHeader)})` };
  }
  if (head.cells.includes(H('공급가액')) && head.cells.includes(H('세액'))) {
    return { error: '전자세금계산서(매입·매출) 목록입니다 · 03 매입·매출 집계에 올려 주세요' };
  }

  const meta = readStatementMeta(g, head.row);
  const rows = [];
  const zeroRows = [];
  let capped = false;

  for (let r = head.row + 1; r < g.length; r++) {
    if (rows.length >= MAX_ROWS) { capped = true; break; }
    const cells = g[r];
    if (!cells || !cells.some(c => String(c).trim() !== '')) continue;
    const dateCell = idx.date >= 0 ? cells[idx.date] : '';
    let ts = normalizeTs(dateCell);
    if (idx.time >= 0 && cells[idx.time] && !/[:]/.test(String(dateCell))) ts = normalizeTs(`${dateCell} ${cells[idx.time]}`);
    if (!/^\d{4}-\d{2}-\d{2}/.test(ts)) continue;

    let desc = idx.desc >= 0 ? cleanText(cells[idx.desc]) : '';
    const memo = idx.memo >= 0 ? cleanText(cells[idx.memo]) : '';
    const jeokyo = idx.jeokyo >= 0 ? cleanText(cells[idx.jeokyo]) : '';
    if (!desc) desc = memo || jeokyo;

    let out = 0;
    let inn = 0;
    if (idx.out >= 0) out = Math.abs(amount(cells[idx.out]));
    if (idx.in >= 0) inn = Math.abs(amount(cells[idx.in]));
    if (!out && !inn && idx.amt >= 0) {
      const v = amount(cells[idx.amt]);
      const dirRaw = idx.dir >= 0 ? String(cells[idx.dir] || '') : '';
      if (/입금|수입|매출|충전|환급/.test(dirRaw)) inn = Math.abs(v);
      else if (/출금|지출|매입|결제|승인|인출|사용/.test(dirRaw)) out = Math.abs(v);
      else if (v < 0) out = Math.abs(v);
      else inn = Math.abs(v);
    }

    if (/^(합계|총계|소계|누계|계)$/.test(desc)) continue;
    if (!out && !inn) {
      if (desc) zeroRows.push({ ts: ts, desc: desc });
      continue;
    }
    rows.push({ ts: ts, desc: desc || '(내용 없음)', out: out, in: inn });
  }

  if (!rows.length) {
    return { error: '읽을 수 있는 거래 행이 없습니다' + (zeroRows.length ? ` · 0원 ${zeroRows.length}건만 있습니다` : '') };
  }
  const period = meta.from ? (meta.from === meta.to ? meta.from : `${meta.from} ~ ${meta.to}`) : periodOfRows(rows);
  return { rows: rows, zeroRows: zeroRows, period: period, meta: meta, capped: capped };
}

/* 파일 읽기 결과(텍스트 또는 엑셀 시트들) → 통장·카드 거래 */
function parseStatementAny(loaded) {
  if (loaded.text != null) return parseTable(loaded.text);
  let best = null;
  const errs = [];
  (loaded.grids || []).forEach(sh => {
    const p = parseStatementGrid(sh.grid);
    if (p && p.rows && p.rows.length) {
      if (!best || p.rows.length > best.rows.length) { best = p; best.sheet = sh.name; }
    } else {
      errs.push(`${sh.name}: ${(p && p.error) || '읽을 수 있는 거래 행이 없습니다'}`);
    }
  });
  if (best) return best;
  const g0 = loaded.grids && loaded.grids[0];
  if (g0) {
    const b = parseBizGrid(g0.grid, state.mode, null, '');
    if (b && b.rows && b.rows.length) return { error: '매입·매출(전자세금계산서) 파일로 보입니다 · 03 매입·매출 집계에 올려 주세요' };
  }
  return { error: errs.length ? errs[0] : '시트에서 표를 찾지 못했습니다' };
}

/* 파일 읽기 결과 → 매입·매출 집계 */
function parseBizAny(loaded, mode, forcedKind, nameHint) {
  if (loaded.text != null) return parseBizTable(loaded.text, mode, forcedKind, nameHint);
  let best = null;
  const errs = [];
  let bankLike = false;
  (loaded.grids || []).forEach(sh => {
    const p = parseBizGrid(sh.grid, mode, forcedKind, nameHint);
    if (p && p.rows && p.rows.length) {
      const score = p.rows.length * 10 + (p.hasPartner ? 5 : 0) + (p.meta && p.meta.company ? 1 : 0);
      if (!best || score > best.score) { best = p; best.score = score; best.sheet = sh.name; }
    } else {
      errs.push(`${sh.name}: ${(p && p.error) || '읽을 수 있는 거래 행이 없습니다'}`);
      const s = parseStatementGrid(sh.grid);
      if (s && s.rows && s.rows.length) bankLike = true;
    }
  });
  if (best) return best;
  if (bankLike) return { error: '통장 거래내역 파일로 보입니다 · 02 자료(통장·카드)에 올려 주세요' };
  return { error: errs.length ? errs[0] : '시트에서 표를 찾지 못했습니다' };
}

/* 금액 문자열 → 숫자. 부호를 살린다(수정·취소 세금계산서의 음수 금액).
 *   -800,006 / −800,006(유니코드 마이너스) / 800,006- (회계 표기) / (800,006) / △800,006 ▲80,000 : 모두 음수
 * 02 통장·카드처럼 방향(출금/입금)을 따로 보는 곳은 이 결과에 Math.abs를 씌워 쓴다. */
function amount(v) {
  if (typeof v === 'number') return isFinite(v) ? v : 0;
  let s = String(v == null ? '' : v).trim();
  if (!s) return 0;
  let neg = false;
  if (/\(.*\)/.test(s)) { neg = true; s = s.replace(/[()]/g, ''); }
  if (/[△▲]/.test(s)) { neg = true; s = s.replace(/[△▲]/g, ''); }
  s = s.replace(/[₩원,\s]/g, '').replace(/[−–—﹣－]/g, '-');
  const dashes = (s.match(/-/g) || []).length;
  if (dashes) { if (dashes % 2) neg = !neg; s = s.replace(/-/g, ''); }
  const n = Number(s.replace(/[^0-9.]/g, ''));
  if (!isFinite(n)) return 0;
  return neg ? -n : n;
}
function normalizeTs(v) {
  const s = String(v == null ? '' : v).trim().replace(/^"|"$/g, '');
  let m = s.match(/(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/);
  if (!m) {
    m = s.match(/^(\d{4})(\d{2})(\d{2})/);
  }
  if (!m) {
    const m2 = s.match(/^(\d{2})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})/);
    if (m2) m = [m2[0], '20' + m2[1], m2[2], m2[3]];
  }
  if (m) {
    const time = s.match(/(\d{1,2}):(\d{2})/);
    const hh = time ? String(time[1]).padStart(2, '0') : '00';
    const mi = time ? time[2] : '00';
    return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')} ${hh}:${mi}`;
  }
  return s;
}

/* ── 내보내기: 공통 ───────────────────────────────────────── */
function csvCell(v) {
  let s = String(v == null ? '' : v);
  s = formulaGuard(s);            // =,+,-,@,TAB,CR 로 시작하는 문자열 무력화
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function csvText(rows) {
  return rows.map(r => r.map(csvCell).join(',')).join('\r\n');
}
function download(filename, text, mime) {
  const name = String(filename || 'download').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
  const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast(name + ' 저장됨');
}
function fileBase(mode) {
  const book = state.data[mode];
  const per = String((book.meta && book.meta.period) || '2026-11').replace(/\s*~\s*/g, '-');
  return `세무패스_${mode === 'corporate' ? '법인' : '개인'}_${per}`;
}
function dateOf(ts) {
  const m = String(ts).match(/(\d{4})[-.](\d{1,2})[-.](\d{1,2})/);
  return m ? `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}` : String(ts);
}
function shortDate(ts) {
  const full = String(ts).match(/(\d{4})[-.](\d{1,2})[-.](\d{1,2})/);
  if (full) return `${Number(full[2])}.${String(full[3]).padStart(2, '0')}`;
  const m = String(ts).match(/(\d{1,2})[-.](\d{1,2})/);
  return m ? `${Number(m[1])}.${String(m[2]).padStart(2, '0')}` : String(ts);
}
function periodLabel(p) {
  const fmt = t => {
    const m = String(t || '').match(/(\d{4})-(\d{2})/);
    return m ? `${m[1]}년 ${Number(m[2])}월` : '';
  };
  const parts = String(p || '').split('~').map(s => s.trim()).filter(Boolean);
  if (parts.length > 1) {
    const a = fmt(parts[0]);
    const b = fmt(parts[1]);
    if (a && b) return `${a} ~ ${b}`;
  }
  return fmt(p) || String(p || '');
}
function vatLabel(v) {
  return { sales: '매출세액', deduct: '부가세 공제', deductHalf: '부가세 50% 공제', non: '부가세 불공제', none: '', excluded: '경비 제외' }[v] || '';
}

/* ── 내보내기: 법인 분개장 ────────────────────────────────── */
function postingsOf(it) {
  const total = it.total;
  const isIn = it.row.in > 0;
  const counter = /카드/.test(it.row.ch) ? '204' : '103';
  const r = it.resolved;
  if (!r) return [{ code: '999', dr: total, cr: 0 }, { code: counter, dr: 0, cr: total }];
  if (isIn) {
    if (r.vat === 'sales') {
      const v = vatSplit(total);
      return [{ code: '103', dr: total, cr: 0 }, { code: '401', dr: 0, cr: v.supply }, { code: '208', dr: 0, cr: v.vat }];
    }
    return [{ code: '103', dr: total, cr: 0 }, { code: r.code, dr: 0, cr: total }];
  }
  if (r.vat === 'deduct') {
    const v = vatSplit(total);
    return [{ code: r.code, dr: v.supply, cr: 0 }, { code: '135', dr: v.vat, cr: 0 }, { code: counter, dr: 0, cr: total }];
  }
  if (r.vat === 'deductHalf') {
    const v = vatSplit(total);
    const half = Math.round(v.vat / 2);
    return [{ code: r.code, dr: total - half, cr: 0 }, { code: '135', dr: half, cr: 0 }, { code: counter, dr: 0, cr: total }];
  }
  return [{ code: r.code, dr: total, cr: 0 }, { code: counter, dr: 0, cr: total }];
}

function buildJournalCsv() {
  const m = 'corporate';
  const items = modeItems(m).slice().sort((a, b) => String(a.row.ts).localeCompare(String(b.row.ts)));
  const rows = [['일자', '전표번호', '계정코드', '계정과목', '차변', '대변', '거래처', '적요', '증빙', '부가세', '비고']];
  items.forEach((it, i) => {
    const vno = `${String(it.row.ts).slice(0, 7).replace('-', '')}-${String(i + 1).padStart(4, '0')}`;
    const r = it.resolved;
    const code = r ? r.code : '999';
    const name = acct(code).name;
    const vlabel = r ? vatLabel(r.vat) : '미확인';
    const entries = postingsOf(it);
    entries.forEach((e, k) => {
      rows.push([
        dateOf(it.row.ts), vno, e.code, acct(e.code).name,
        e.dr ? Math.round(e.dr) : '', e.cr ? Math.round(e.cr) : '',
        cleanMerchant(it.row.desc), `${it.row.desc}${r && r.label ? ' / ' + r.label : ''}`,
        r ? r.evidence : '미확인', vlabel,
        k === 0 ? (r ? (r.memo || '') : '사장님 확인 전 — 세무사 확인 필요') : ''
      ]);
    });
  });
  return '\ufeff' + csvText(rows);
}

function buildMappingCsv() {
  const rows = [['계정코드', '계정과목', '유형', '이 파일에서 쓰임', '비고']];
  const used = new Set();
  modeItems('corporate').forEach(it => postingsOf(it).forEach(e => used.add(e.code)));
  ACCOUNTS.forEach(a => {
    rows.push([a.code, a.name, a.type, used.has(a.code) ? '사용' : '', '']);
  });
  rows.push(['X', '가사경비(경비 제외)', '제외', '', '개인사업자 모드 전용']);
  return '\ufeff' + csvText(rows);
}

/* ── 내보내기: 개인 간편장부 ──────────────────────────────── */
function personalRow(it) {
  const r = it.resolved;
  const total = it.total;
  const o = { rev: 0, exp: 0, excl: 0, unk: 0, vat: 0, acct: '', note: '' };
  if (!r) { o.unk = total; o.note = '미확인 — 사장님 확인 필요'; return o; }
  const ae = acct(r.code);
  o.acct = r.code === 'X' ? '가사경비' : `${r.code} ${ae.name}`;
  if (r.bucket === 'revenue') {
    if (r.vat === 'sales') {
      const v = vatSplit(total);
      o.rev = v.supply; o.vat = v.vat;
    } else {
      o.rev = total;            // 이자수익처럼 부가세가 없는 수입
    }
  } else if (r.bucket === 'excluded') {
    o.excl = total;
  } else {
    o.exp = total;
    if (r.vat === 'deduct') o.vat = vatSplit(total).vat;
    else if (r.vat === 'deductHalf') o.vat = Math.round(vatSplit(total).vat / 2);
  }
  if (r.risks && r.risks.length) o.note = r.risks.map(x => x.text).join(' · ');
  return o;
}

function buildLedgerCsv() {
  const items = modeItems('personal').slice().sort((a, b) => String(a.row.ts).localeCompare(String(b.row.ts)));
  const rows = [['일자', '적요', '거래처', '수입금액', '필요경비', '제외금액', '미확인금액', '과목', '부가세', '증빙', '비고']];
  items.forEach(it => {
    const o = personalRow(it);
    rows.push([
      dateOf(it.row.ts), it.row.desc, cleanMerchant(it.row.desc),
      o.rev || '', o.exp || '', o.excl || '', o.unk || '',
      o.acct, o.vat || '', it.resolved ? it.resolved.evidence : '미확인',
      [o.note, it.row.ch].filter(Boolean).join(' · ')
    ]);
  });
  return '\ufeff' + csvText(rows);
}

function buildExcludedCsv() {
  const items = modeItems('personal').filter(it => it.resolved && it.resolved.bucket === 'excluded');
  const rows = [['일자', '적요', '금액', '판단', '사유', '증빙']];
  let sum = 0;
  items.forEach(it => {
    const total = it.total; sum += total;
    rows.push([
      dateOf(it.row.ts), it.row.desc, total,
      it.resolved.label || it.opt && it.opt.label || '경비 제외',
      it.resolved.code === 'X' ? '사업과 무관한 생활비(가사경비)' : '수입 아님',
      it.resolved.evidence
    ]);
  });
  rows.push([]);
  rows.push(['', `합계 (${items.length}건)`, sum, '', '', '']);
  return '\ufeff' + csvText(rows);
}

/* ══════════════════════════════════════════════════════════
 * 대표님 보고용 정산 엑셀 (.xlsx) — 4시트
 *   1 요약 보고 · 2 월별 매입·매출 · 3 카테고리·계정별 집계 · 4 상세 내역
 *   SheetJS는 vendor/에 함께 들어 있는 로컬 사본만 씁니다(외부 요청 없음).
 * ══════════════════════════════════════════════════════════ */
function xlsxSheet(aoa, widths) {
  /* 셀 값이 '='로 시작하면 SheetJS가 수식으로 바꿔 저장할 수 있다.
   * 문자열 위험 접두문자는 미리 무력화하고, 수식 자동 변환도 꺼 둔다. */
  const safe = aoa.map(row => (Array.isArray(row) ? row.map(guardCell) : row));
  const ws = XLSX.utils.aoa_to_sheet(safe, { cellFormula: false });
  if (widths) ws['!cols'] = widths.map(w => ({ wch: w }));
  return ws;
}

function statusLabel(it) {
  return it.status === 'auto' ? '자동 분류' : it.status === 'done' ? '확인 완료' : '확인 필요(999)';
}

function buildReportWorkbook(mode) {
  if (typeof XLSX === 'undefined' || !XLSX.utils) return null;
  const isCorp = mode === 'corporate';
  const book = state.data[mode];
  const bizBook = state.biz[mode];
  const items = modeItems(mode);
  const p = progressOf(mode);
  const meta = book.meta || {};
  const tAll = bizBook.loaded ? bizTotals(mode, 'all') : null;
  const inSum = items.reduce((a, it) => a + (it.row.in || 0), 0);
  const outSum = items.reduce((a, it) => a + (it.row.out || 0), 0);
  const excludedSum = items.reduce((a, it) => a + (it.resolved && it.resolved.bucket === 'excluded' ? it.total : 0), 0);
  const bizPeriod = bizMonths(mode);
  const bizRange = bizPeriod.length ? `${bizPeriod[0]} ~ ${bizPeriod[bizPeriod.length - 1]}` : '';

  /* ── 시트 1: 요약 보고 ──────────────────────────────── */
  const s1 = [
    ['세무패스 정산 보고서'],
    [],
    ['사업자 구분', isCorp ? '법인사업자' : '개인사업자'],
    ['상호', meta.company || (isCorp ? '내 법인' : '내 사업')],
    ['통장·카드 기간', periodLabel(meta.period || '') || '—'],
    ['매입·매출 기간', bizRange ? periodLabel(bizRange) : '—'],
    ['자료', meta.label || '—'],
    ['작성일', today()],
    [],
    ['[매출·매입 — 홈택스·사업용 카드·현금영수증]'],
    ['항목', '금액(원)', '건수'],
    ['매출 공급가액', tAll ? tAll.salesSupply : 0, tAll ? tAll.salesCount : 0],
    ['매출 세액', tAll ? tAll.salesVat : 0, ''],
    ['매입 공급가액', tAll ? tAll.purchaseSupply : 0, tAll ? tAll.purchaseCount : 0],
    ['매입 세액', tAll ? tAll.purchaseVat : 0, ''],
    ['예상 부가세 차액 (매출세액 − 매입세액)', tAll ? tAll.vatDiff : 0, ''],
    ['월 차익 (매출 − 매입 공급가)', tAll ? tAll.margin : 0, ''],
    ['비고', tAll ? (tAll.vatDiff < 0 ? '환급 예상' : '납부 예상') : '매입·매출 자료 없음'],
    [],
    ['[통장·카드 — 분류·확인 상태]'],
    ['항목', '금액/건수'],
    ['거래 건수', items.length],
    ['입금 합계', inSum],
    ['출금 합계', outSum],
    ['자동 분류', p.auto],
    ['확인 완료', p.done],
    ['세무사 확인 필요 (999 미확인)', p.need],
    ['전달 준비도', p.total ? p.pct + '%' : '0%']
  ];
  if (!isCorp) s1.push(['가사경비(경비 제외) 합계', excludedSum]);
  s1.push(
    [],
    ['[참고]'],
    ['· 금액 단위는 원이며, 부가세 차액 음수는 환급 예상입니다.'],
    ['· 계정 분류·부가세 공제는 예상치이고, 최종 신고 판단과 책임은 사업자 또는 세무사에게 있습니다.'],
    ['· 모든 계산은 브라우저 안에서만 이루어졌습니다 (외부 서버 전송 없음).']
  );

  /* ── 시트 2: 월별 매입·매출 ───────────────────────────── */
  const s2 = [['월', '매출 건수', '매출 공급가액', '매출 세액', '매입 건수', '매입 공급가액', '매입 세액', '예상 부가세 차액', '월 차익']];
  if (bizBook.loaded) {
    bizMonthly(mode).forEach(r => s2.push([r.month, r.salesCount, r.salesSupply, r.salesVat, r.purchaseCount, r.purchaseSupply, r.purchaseVat, r.vatDiff, r.margin]));
    s2.push(['합계', tAll.salesCount, tAll.salesSupply, tAll.salesVat, tAll.purchaseCount, tAll.purchaseSupply, tAll.purchaseVat, tAll.vatDiff, tAll.margin]);
    s2.push([]);
    s2.push(['예상 부가세 차액 = 매출세액 − 매입세액 (음수는 환급) · 월 차익 = 매출 − 매입 공급가']);
  } else {
    s2.push(['매입·매출 자료를 불러오지 않았습니다']);
  }

  /* ── 시트 3: 카테고리·계정별 집계 ────────────────────── */
  const s3 = [['[매출·매입 카테고리별]'], ['구분', '카테고리', '건수', '공급가액', '세액', '합계', '비중(%)']];
  if (bizBook.loaded) {
    const cats = bizCatSummary(mode, 'all');
    [['매출', 'sales'], ['매입', 'purchase']].forEach(([label, kind]) => {
      cats[kind].forEach(c => s3.push([label, c.label, c.count, c.supply, c.vat, c.total, Number(bizPct(c.share).replace('%', ''))]));
      s3.push([`${label} 합계`, '', cats[kind].reduce((a, c) => a + c.count, 0),
        cats[kind].reduce((a, c) => a + c.supply, 0), cats[kind].reduce((a, c) => a + c.vat, 0),
        cats[kind + 'Total'], '']);
    });
  } else {
    s3.push(['매입·매출 자료를 불러오지 않았습니다']);
  }
  s3.push([], ['[계정과목별 — 통장·카드]'], ['코드', '과목', '유형', '건수', '금액', '부가세 공제']);
  const accounts = accountSummary(items, isCorp);
  if (accounts.length) {
    accounts.forEach(a => {
      s3.push([a.code, a.name, a.code === 'X' ? '가사경비' : acct(a.code).type, a.count, a.amount, a.vat || '']);
    });
    s3.push(['합계', '', '', accounts.reduce((a, b) => a + b.count, 0), accounts.reduce((a, b) => a + b.amount, 0), accounts.reduce((a, b) => a + b.vat, 0)]);
  } else {
    s3.push(['분류된 거래가 없습니다']);
  }

  /* ── 시트 4: 상세 내역 ────────────────────────────────── */
  const s4 = [['[통장·카드 분류 내역]'], ['일자', '적요', '채널', '출금', '입금', '분류(계정)', '상태', '부가세', '증빙']];
  items.slice().sort((a, b) => String(a.row.ts).localeCompare(String(b.row.ts))).forEach(it => {
    const r = it.resolved;
    s4.push([
      dateOf(it.row.ts), it.row.desc, it.row.ch || '',
      it.row.out || '', it.row.in || '',
      r ? (r.code === 'X' ? '가사경비(경비 제외)' : `${r.code} ${acct(r.code).name}`) : '미확인(999)',
      statusLabel(it), r ? vatLabel(r.vat) : '', r ? r.evidence : '미확인'
    ]);
  });
  s4.push([], ['[매입·매출 상세]'], ['일자', '구분', '거래처', '품목', '공급가액', '세액', '합계', '카테고리', '수정·차감']);
  if (bizBook.loaded) {
    bizBook.rows.slice().sort((a, b) => String(a.d).localeCompare(String(b.d))).forEach(r => {
      const def = bizCatDef(mode, bizRowCat(mode, r));
      s4.push([
        r.d, r.kind === 'sales' ? '매출' : '매입', r.p, r.i || '', r.supply, r.vat, r.supply + r.vat,
        def ? def.label : '기타', (r.adj || r.supply < 0) ? '수정·차감' : ''
      ]);
    });
  } else {
    s4.push(['매입·매출 자료를 불러오지 않았습니다']);
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, xlsxSheet(s1, [36, 22, 12]), '요약 보고');
  XLSX.utils.book_append_sheet(wb, xlsxSheet(s2, [11, 11, 16, 14, 11, 16, 14, 18, 16]), '월별 매입·매출');
  XLSX.utils.book_append_sheet(wb, xlsxSheet(s3, [10, 26, 12, 14, 16, 14, 20]), '카테고리·계정별 집계');
  XLSX.utils.book_append_sheet(wb, xlsxSheet(s4, [12, 30, 10, 14, 14, 22, 16, 14, 12]), '상세 내역');
  return wb;
}

function downloadXlsxReport(mode) {
  const wb = buildReportWorkbook(mode);
  if (!wb) { toast('엑셀 내보내기를 준비하지 못했습니다 · 페이지를 새로고침해 주세요', 4000); return; }
  let out;
  try {
    out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  } catch (e) {
    toast('엑셀 파일을 만들지 못했습니다 · 다시 시도해 주세요', 4000);
    return;
  }
  const name = `세무패스_${mode === 'corporate' ? '법인' : '개인'}_정산보고서_${ymd()}.xlsx`;
  downloadBlob(name, new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  toast('정산 엑셀을 저장했습니다 · 4시트 (요약·월별·집계·상세)', 3400);
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/* ── 리포트 (화면/인쇄/HTML 저장 공용) ───────────────────── */
function reportData(mode) {
  const p = progressOf(mode);
  const items = modeItems(mode);
  const book = state.data[mode];
  const sum = fn => items.reduce((a, it) => a + (fn(it) || 0), 0);
  if (mode === 'corporate') {
    const revenue = sum(it => it.resolved && it.resolved.bucket === 'revenue' ? (it.resolved.vat === 'sales' ? vatSplit(it.total).supply : it.total) : 0);
    const revenueVat = sum(it => it.resolved && it.resolved.bucket === 'revenue' && it.resolved.vat === 'sales' ? vatSplit(it.total).vat : 0);
    const expItems = items.filter(it => it.resolved && it.row.out > 0 && acct(it.resolved.code).type === '비용');
    const expense = expItems.reduce((a, it) => a + it.total, 0);
    const vatDeduct = sum(it => it.resolved && (it.resolved.vat === 'deduct' || it.resolved.vat === 'non' || it.resolved.vat === 'deductHalf') && it.row.out > 0
      ? (it.resolved.vat === 'deduct' ? vatSplit(it.total).vat : it.resolved.vat === 'deductHalf' ? Math.round(vatSplit(it.total).vat / 2) : 0) : 0);
    const vatNon = sum(it => it.resolved && it.resolved.vat === 'non' && it.row.out > 0 ? vatSplit(it.total).vat : 0);
    const advance = sum(it => it.resolved && it.resolved.code === '134' && it.row.out > 0 ? it.total : 0);
    const advanceRecover = sum(it => it.resolved && it.resolved.code === '134' && it.row.in > 0 ? it.total : 0);
    const deposits = sum(it => it.resolved && it.resolved.code === '254' ? it.total : 0);
    const entertainment = sum(it => it.resolved && it.resolved.code === '813' ? it.total : 0);
    return {
      mode, p, book,
      kpis: [
        { label: '매출 (공급가)', value: manwon(revenue), sub: `부가세 ${manwon(revenueVat)}` },
        { label: '비용 합계', value: manwon(expense), sub: `판관비 ${new Set(expItems.map(i => i.resolved.code)).size}종` },
        { label: '가지급금 잔액', value: manwon(advance - advanceRecover), sub: '인정이자 검토 대상', tone: advance - advanceRecover > 0 ? 'warn' : '' },
        { label: '부가세 불공제', value: manwon(vatNon), sub: '비용엔 반영 · 공제 불가', tone: vatNon ? 'warn' : '' }
      ],
      accounts: accountSummary(items, true),
      checks: [
        ['가지급금', advance - advanceRecover > 0 ? `${manwon(advance - advanceRecover)} — 인정이자·상환계획 확인` : '없음', advance - advanceRecover > 0],
        ['가수금', deposits ? `${manwon(deposits)} — 상환 시점 확인` : '없음', deposits > 0],
        ['접대비', entertainment ? `${manwon(entertainment)} — 연간 한도·증빙 확인` : '없음', entertainment > 0],
        ['증빙', proofMissing(items) ? `${proofMissing(items)}건 — 증빙 확인 필요` : '없음', proofMissing(items) > 0],
        ['부가세 불공제', vatNon ? `${manwon(vatNon)} — 승용차·개인성 항목` : '없음', vatNon > 0],
        ['미확인', p.need ? `${p.need}건 — 사장님 확인 필요` : '없음', p.need > 0]
      ],
      checklist: [
        '업무용 승용차 운행기록(연간) 제출 여부',
        '대표자 급여·상여 원천세 신고 내역',
        '가지급금 인정이자 계산 및 상환 계획',
        '접대비 한도 초과분 손금불산입 여부',
        '카드 미지급금 잔액과 결제 내역 대사',
        '4대보험·퇴직급여 충당금 확인'
      ],
      title: '법인 결산조정 의뢰 요약',
      sub: '복식부기 분개장과 함께 전달하는 체크리스트'
    };
  }
  const revenue = sum(it => it.resolved && it.resolved.bucket === 'revenue' ? (it.resolved.vat === 'sales' ? vatSplit(it.total).supply : it.total) : 0);
  const revenueVat = sum(it => it.resolved && it.resolved.bucket === 'revenue' && it.resolved.vat === 'sales' ? vatSplit(it.total).vat : 0);
  const expense = sum(it => it.resolved && it.resolved.bucket === 'expense' && it.row.out > 0 ? it.total : 0);
  const excluded = sum(it => it.resolved && it.resolved.bucket === 'excluded' && it.row.out > 0 ? it.total : 0);
  const vatDeduct = sum(it => {
    if (!it.resolved || it.row.out <= 0) return 0;
    if (it.resolved.vat === 'deduct') return vatSplit(it.total).vat;
    if (it.resolved.vat === 'deductHalf') return Math.round(vatSplit(it.total).vat / 2);
    return 0;
  });
  return {
    mode, p, book,
    kpis: [
      { label: '사업 수입 (공급가)', value: manwon(revenue), sub: `부가세 ${manwon(revenueVat)}` },
      { label: '필요경비', value: manwon(expense), sub: `제외 ${manwon(excluded)}` },
      { label: '소득금액 (장부)', value: manwon(revenue - expense), sub: '수입 − 필요경비' },
      { label: '부가세 예상 납부', value: manwon(Math.max(0, revenueVat - vatDeduct)), sub: `매출 ${manwon(revenueVat)} − 매입 ${manwon(vatDeduct)}` }
    ],
    accounts: accountSummary(items, false),
    checks: [
      ['가사경비 제외', excluded ? `${manwon(excluded)} — 사업 경비에서 제외` : '없음', excluded > 0],
      ['부가세 공제', vatDeduct ? `${manwon(vatDeduct)} — 매입세액 공제` : '없음', false],
      ['증빙 확인', proofMissing(items) ? `${proofMissing(items)}건 — 세금계산서·현금영수증 필요` : '없음', proofMissing(items) > 0],
      ['미확인', p.need ? `${p.need}건 — 사장님 확인 필요` : '없음', p.need > 0]
    ],
    checklist: [
      '부가세 신고: 1기 1월 25일 · 2기 7월 25일',
      '종합소득세 신고: 5월 31일 (성실신고 6월 30일)',
      '간편장부 대상 여부와 복식부기 의무 확인',
      '사업용 계좌·카드 분리 사용 권장',
      '노란우산공제·연금계좌 등 소득공제 자료',
      '현금영수증·세금계산서 발급 내역 대사'
    ],
    title: '개인사업자 부가세·종소세 신고 요약',
    sub: '간편장부 요약과 함께 전달하는 자료'
  };
}

function proofMissing(items) {
  return items.filter(it => {
    if (!it.resolved || it.resolved.bucket !== 'expense') return false;
    const ev = it.resolved.evidence || '';
    return !ev || ev === '—' || /미확인|없음|확인 필요/.test(ev) || (it.resolved.risks || []).some(r => /증빙/.test(r.text));
  }).length;
}

function accountSummary(items, corporate) {
  const map = new Map();
  items.forEach(it => {
    if (!it.resolved) return;
    const code = it.resolved.code;
    if (code === '401') return;
    const key = code;
    if (!map.has(key)) map.set(key, { code, name: acct(code).name, amount: 0, count: 0, vat: 0 });
    const e = map.get(key);
    const t = acct(code).type;
    if (corporate && (t === '자산' || t === '부채')) {
      // 자산·부채는 총액이 아니라 잔액(증감)으로 집계 — 가지급금 200만 인출/50만 회수 = 잔액 150만
      e.amount += t === '자산' ? (it.row.out - it.row.in) : (it.row.in - it.row.out);
    } else {
      e.amount += it.total;
    }
    e.count++;
    if (it.resolved.vat === 'deduct') e.vat += vatSplit(it.total).vat;
    if (it.resolved.vat === 'deductHalf') e.vat += Math.round(vatSplit(it.total).vat / 2);
  });
  return Array.from(map.values()).sort((a, b) => b.amount - a.amount);
}

function reportHtml(mode, standalone) {
  const d = reportData(mode);
  const p = d.p;
  const body = `
  <div class="rp">
    <header class="rp-head">
      <div>
        <p class="rp-kicker">${mode === 'corporate' ? '법인사업자 · 결산조정' : '개인사업자 · 부가세/종소세'}</p>
        <h1>${esc(d.title)}</h1>
        <p class="rp-sub">${esc(d.sub)}</p>
      </div>
      <div class="rp-meta">
        <b>${esc(d.book.meta ? d.book.meta.company : '—')}</b>
        <span>${esc(periodLabel(d.book.meta ? d.book.meta.period : ''))}</span>
        <span>작성 ${today()}</span>
      </div>
    </header>
    <section class="rp-kpis">
      ${d.kpis.map(k => `<div class="rp-kpi ${k.tone || ''}"><span>${esc(k.label)}</span><b>${esc(k.value)}</b><em>${esc(k.sub)}</em></div>`).join('')}
    </section>
    <section class="rp-sec">
      <h2>정리 상태</h2>
      <div class="rp-progress">
        <div class="rp-bar"><i data-w="${p.pct}"${standalone ? ` style="width:${p.pct}%"` : ''}></i></div>
        <b>${p.pct}%</b>
        <span>${p.ready}/${p.total}건 정리 · 확인 필요 ${p.need}건 · 자동분류 ${p.auto}건</span>
      </div>
    </section>
    <section class="rp-sec">
      <h2>계정과목별 집계</h2>
      <table class="rp-table">
        <thead><tr><th>코드</th><th>과목</th><th class="n">건수</th><th class="n">금액</th><th class="n">부가세 공제</th></tr></thead>
        <tbody>
          ${d.accounts.length ? d.accounts.map(a => `<tr><td>${esc(a.code === 'X' ? '—' : a.code)}</td><td>${esc(a.name)}</td><td class="n">${a.count}</td><td class="n">${esc(won(a.amount))}</td><td class="n">${a.vat ? esc(won(a.vat)) : '—'}</td></tr>`).join('')
            : '<tr><td colspan="5" class="muted">집계할 항목이 없습니다</td></tr>'}
        </tbody>
      </table>
    </section>
    <section class="rp-sec">
      <h2>세무사가 먼저 볼 항목</h2>
      <ul class="rp-checks">
        ${d.checks.map(([k, v, hot]) => `<li class="${hot ? 'hot' : ''}"><b>${esc(k)}</b><span>${esc(v)}</span></li>`).join('')}
      </ul>
    </section>
    <section class="rp-sec">
      <h2>${mode === 'corporate' ? '결산조정 체크리스트' : '신고 일정·준비물'}</h2>
      <ul class="rp-list">
        ${d.checklist.map(c => `<li>${esc(c)}</li>`).join('')}
      </ul>
    </section>
    <section class="rp-sec rp-unconfirmed">
      <h2>확인하지 못한 거래</h2>
      ${p.need ? `<table class="rp-table"><thead><tr><th>일자</th><th>적요</th><th class="n">금액</th><th>상태</th></tr></thead><tbody>
        ${modeItems(mode).filter(i => i.status === 'need').map(i => `<tr><td>${esc(dateOf(i.row.ts))}</td><td>${esc(i.row.desc)}</td><td class="n">${esc(won(i.total))}</td><td>미확인</td></tr>`).join('')}
      </tbody></table>` : '<p class="muted">없습니다 — 전부 정리됐습니다.</p>'}
    </section>
    <footer class="rp-foot">
      <p>이 리포트는 사장님이 입력한 통장·카드 내역을 브라우저에서만 정리한 것입니다. 세무 신고의 최종 판단과 책임은 세무사(또는 신고자)에게 있습니다.</p>
      <p>세무패스 · ${today()} · 서버 전송 없음</p>
    </footer>
  </div>`;

  if (!standalone) return body;
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${esc(d.title)} · ${esc(d.book.meta ? d.book.meta.company : '세무패스')}</title>
<style>
  :root{--ink:#14201c;--sub:#5b6b64;--line:#e3e7e2;--accent:${mode === 'corporate' ? '#0e7c5a' : '#0b5fa5'};--warn:#b25e00;--soft:#f4f6f3}
  *{box-sizing:border-box}
  body{margin:0;background:#fff;color:var(--ink);font-family:"Pretendard","Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",system-ui,sans-serif;font-size:12.5px;line-height:1.55}
  .rp{max-width:820px;margin:0 auto;padding:36px 40px 48px}
  .rp-head{display:flex;justify-content:space-between;gap:24px;border-bottom:2px solid var(--ink);padding-bottom:18px}
  .rp-kicker{margin:0 0 6px;font-size:11px;letter-spacing:.08em;color:var(--accent);font-weight:700}
  .rp h1{margin:0;font-size:24px;letter-spacing:-.02em}
  .rp-sub{margin:6px 0 0;color:var(--sub)}
  .rp-meta{text-align:right;font-size:11.5px;color:var(--sub);display:flex;flex-direction:column;gap:2px}
  .rp-meta b{color:var(--ink);font-size:13px}
  .rp-kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:22px 0 8px}
  .rp-kpi{border:1px solid var(--line);border-radius:10px;padding:12px 13px;background:var(--soft)}
  .rp-kpi span{display:block;font-size:11px;color:var(--sub)}
  .rp-kpi b{display:block;font-size:17px;margin:3px 0 2px;letter-spacing:-.02em}
  .rp-kpi em{font-style:normal;font-size:10.5px;color:var(--sub)}
  .rp-kpi.warn{border-color:#f0cfae;background:#fff8ee}
  .rp-sec{margin-top:26px}
  .rp-sec h2{font-size:13px;letter-spacing:.02em;margin:0 0 10px;padding-bottom:6px;border-bottom:1px solid var(--line)}
  .rp-progress{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
  .rp-bar{flex:1;min-width:160px;height:8px;border-radius:99px;background:var(--line);overflow:hidden}
  .rp-bar i{display:block;height:100%;background:var(--accent)}
  .rp-progress span{font-size:11px;color:var(--sub)}
  .rp-table{width:100%;border-collapse:collapse;font-size:11.5px}
  .rp-table th,.rp-table td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}
  .rp-table th{color:var(--sub);font-weight:600;background:var(--soft)}
  .rp-table .n{text-align:right;font-variant-numeric:tabular-nums}
  .rp-checks{list-style:none;margin:0;padding:0;display:grid;gap:6px}
  .rp-checks li{display:flex;gap:10px;justify-content:space-between;border:1px solid var(--line);border-radius:8px;padding:8px 10px}
  .rp-checks li.hot{border-color:#f0cfae;background:#fff8ee}
  .rp-checks span{color:var(--sub)}
  .rp-list{margin:0;padding-left:18px;color:#2c3a34}
  .rp-list li{margin:3px 0}
  .rp-unconfirmed .muted{color:var(--sub)}
  .rp-foot{margin-top:32px;border-top:1px solid var(--line);padding-top:12px;color:var(--sub);font-size:10.5px}
  .rp-foot p{margin:3px 0}
  @media print{@page{size:A4;margin:12mm}body{font-size:11px}.rp{padding:0;max-width:none}}
</style></head><body>${body}</body></html>`;
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

/* ── 리포트 오버레이 ─────────────────────────────────────── */
function openReport() {
  const mode = state.mode;
  if (!state.data[mode].loaded) return;
  $('#reportSheet').innerHTML = reportHtml(mode, false);
  /* CSP(style-src 'self') 아래에서는 인라인 style 속성이 막히므로
   * 리포트 진행 바 폭은 CSSOM으로 지정한다. */
  const bar = $('#reportSheet .rp-bar > i');
  if (bar) bar.style.width = (bar.getAttribute('data-w') || '0') + '%';
  $('#reportOverlay').hidden = false;
  document.body.classList.add('report-open');
  $('#reportOverlay').setAttribute('aria-hidden', 'false');
  $('#reportClose').focus();
}
function closeReport() {
  $('#reportOverlay').hidden = true;
  document.body.classList.remove('report-open');
  $('#reportOverlay').setAttribute('aria-hidden', 'true');
}

/* ── 저장 ─────────────────────────────────────────────────── */
function persist() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      mode: state.mode, data: state.data, settings: state.settings, filter: state.filter,
      biz: state.biz, bizMonth: state.bizMonth
    }));
  } catch (e) { /* 저장 실패는 조용히 무시 (사생활 모드 등) */ }
}
function restore() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return;
    const s = safeJsonParse(raw);
    if (!s || !s.data) return;
    if (s.mode === 'personal' || s.mode === 'corporate') state.mode = s.mode;
    ['personal', 'corporate'].forEach(m => {
      if (s.data && s.data[m]) state.data[m] = normLedgerBook(s.data[m]);
      if (s.settings && s.settings[m]) state.settings[m] = normSettings(s.settings[m], m);
      const f = s.filter && s.filter[m];
      state.filter[m] = (f === 'need' || f === 'done' || f === 'auto') ? f : state.filter[m];
      if (s.biz && s.biz[m]) state.biz[m] = normBizBook(s.biz[m]);
      const bm = s.bizMonth && s.bizMonth[m];
      if (typeof bm === 'string' && /^(all|\d{4}-\d{2})$/.test(bm)) state.bizMonth[m] = bm;
    });
  } catch (e) { /* 손상된 저장값은 무시 */ }
}

/* ══════════════════════════════════════════════════════════
 * 작업 백업 — 파일 하나로 저장하고, 다른 브라우저·PC에서 복원
 * 파일은 브라우저에서만 만들어지고 읽힙니다(서버 전송 없음).
 * ══════════════════════════════════════════════════════════ */
let undoSnapshot = null;

function pad2(n) { return String(n).padStart(2, '0'); }
function ymd(d) {
  const t = d || new Date();
  return `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}`;
}
function hhmm(d) {
  const t = d || new Date();
  return `${pad2(t.getHours())}:${pad2(t.getMinutes())}`;
}
function numOr(v, dflt) {
  const n = Number(v);
  return isFinite(n) ? n : dflt;
}

function workCounts(s) {
  const st = s || state;
  const rows = st.data.personal.rows.length + st.data.corporate.rows.length;
  const bizRows = st.biz.personal.rows.length + st.biz.corporate.rows.length;
  const answers = Object.keys(st.data.personal.answers || {}).length + Object.keys(st.data.corporate.answers || {}).length;
  return { rows: rows, bizRows: bizRows, answers: answers };
}

function buildBackup() {
  const now = new Date();
  return {
    app: '세무패스',
    kind: BACKUP_KIND,
    schema: BACKUP_SCHEMA,
    version: `v${APP_VERSION.split('.').slice(0, 2).join('.')}`,
    savedAt: now.toISOString(),
    savedAtLabel: `${ymd(now)} ${hhmm(now)}`,
    counts: workCounts(),
    mode: state.mode,
    data: state.data,
    settings: state.settings,
    filter: state.filter,
    biz: state.biz,
    bizMonth: state.bizMonth
  };
}

function setBackupStatus(text, ok) {
  const el = $('#backupStatus');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('is-ok', !!ok);
}

function saveBackup() {
  const c = workCounts();
  if (!c.rows && !c.bizRows) {
    toast('아직 저장할 작업이 없습니다 · 자료를 먼저 불러오세요', 3400);
    return;
  }
  const payload = buildBackup();
  const name = `세무패스_작업백업_${ymd()}.json`;
  download(name, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
  setBackupStatus(`마지막 백업 ${payload.savedAtLabel} · 거래 ${c.rows}건 · 매입·매출 ${c.bizRows}건`, true);
  toast(`작업 백업을 저장했습니다 · 거래 ${c.rows}건 · 매입·매출 ${c.bizRows}건`, 3400);
}

/* 스키마 검증 — 문제가 있으면 사장님이 읽을 수 있는 한 줄, 없으면 '' */
function backupIssue(o) {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) return 'JSON 개체가 아닙니다';
  if (o.kind !== BACKUP_KIND) {
    if (o.kind) return '세무패스 작업 백업이 아닌 다른 종류의 파일입니다';
    return '세무패스 작업 백업 파일이 아닙니다 (.json) — 다른 프로그램에서 만든 파일로 보입니다';
  }
  if (numOr(o.schema, 1) > BACKUP_SCHEMA) {
    return `${o.version || '더 새로운 버전'}에서 만든 백업입니다 — 세무패스를 새로고침한 뒤 다시 불러와 주세요`;
  }
  if (!o.data || typeof o.data !== 'object' || Array.isArray(o.data)) return '백업 파일에 작업 내용(data)이 없습니다';
  for (const m of ['personal', 'corporate']) {
    const label = m === 'personal' ? '개인' : '법인';
    const book = o.data[m];
    if (book != null) {
      if (typeof book !== 'object' || Array.isArray(book)) return `${label} 대장(Book) 형식이 올바르지 않습니다`;
      if (book.rows != null && !Array.isArray(book.rows)) return `${label} 거래 목록(rows)이 배열 형식이 아닙니다`;
      if (Array.isArray(book.rows) && book.rows.some(r => !r || typeof r !== 'object' || Array.isArray(r))) return `${label} 02 대장에 잘못된 거래 행이 있습니다`;
      if (Array.isArray(book.rows) && book.rows.length > MAX_ROWS) return `${label} 02 대장이 너무 큽니다 (${book.rows.length.toLocaleString()}행 · 최대 ${MAX_ROWS.toLocaleString()}행)`;
      if (book.answers != null && (typeof book.answers !== 'object' || Array.isArray(book.answers))) return `${label} 확인 답변(answers) 형식이 올바르지 않습니다`;
    }
    const biz = o.biz && o.biz[m];
    if (biz != null) {
      if (typeof biz !== 'object' || Array.isArray(biz)) return `${label} 매입·매출 집계 형식이 올바르지 않습니다`;
      if (biz.rows != null && !Array.isArray(biz.rows)) return `${label} 매입·매출 거래 목록(rows)이 배열 형식이 아닙니다`;
      if (Array.isArray(biz.rows) && biz.rows.some(r => !r || typeof r !== 'object' || Array.isArray(r))) return `${label} 매입·매출 거래에 잘못된 행이 있습니다`;
      if (Array.isArray(biz.rows) && biz.rows.length > MAX_ROWS) return `${label} 매입·매출 거래가 너무 많습니다 (${biz.rows.length.toLocaleString()}행 · 최대 ${MAX_ROWS.toLocaleString()}행)`;
    }
  }
  if (o.settings != null && (typeof o.settings !== 'object' || Array.isArray(o.settings))) return '기장료 설정(settings) 형식이 올바르지 않습니다';
  return '';
}

/* 백업 JSON → 앱이 쓰는 형태로 정리 (모르는 값은 기본값으로)
 *   · 위험 키(__proto__ 등)는 safeJsonParse에서 이미 제거된 상태로 들어온다.
 *   · meta는 화면에 쓰는 문자열 필드만 추려(길이 200자) 새 객체로 복사한다.
 *   · 거래 행은 MAX_ROWS를 넘으면 잘라 낸다(대용량·변조 파일 방어). */
function normMeta(src) {
  if (!src || typeof src !== 'object' || Array.isArray(src)) return null;
  const pick = k => (src[k] == null ? '' : String(src[k]).slice(0, 200));
  return { company: pick('company'), owner: pick('owner'), period: pick('period'),
    label: pick('label'), note: pick('note'), source: pick('source') };
}

function normLedgerBook(src) {
  const s = (src && typeof src === 'object') ? src : {};
  const rows = (Array.isArray(s.rows) ? s.rows.slice(0, MAX_ROWS) : [])
    .filter(r => r && typeof r === 'object')
    .map((r, i) => ({
      id: String(r.id != null && r.id !== '' ? r.id : `r_${Date.now()}_${i}`),
      ts: String(r.ts == null ? '' : r.ts),
      desc: String(r.desc == null ? '' : r.desc),
      out: Math.abs(Math.round(numOr(r.out, 0))),
      in: Math.abs(Math.round(numOr(r.in, 0))),
      ch: String(r.ch || '계좌'),
      src: String(r.src || 'upload')
    }))
    .filter(r => r.ts && (r.out || r.in));
  const answers = {};
  if (s.answers && typeof s.answers === 'object' && !Array.isArray(s.answers)) {
    Object.keys(s.answers).forEach(k => {
      if (typeof s.answers[k] === 'string' && s.answers[k]) answers[k] = s.answers[k];
    });
  }
  return {
    loaded: !!s.loaded || rows.length > 0,
    meta: normMeta(s.meta),
    rows: rows,
    answers: answers
  };
}

function normBizBook(src) {
  const s = (src && typeof src === 'object') ? src : {};
  const rows = (Array.isArray(s.rows) ? s.rows.slice(0, MAX_ROWS) : [])
    .filter(r => r && typeof r === 'object')
    .map((r, i) => ({
      id: String(r.id != null && r.id !== '' ? r.id : `b_${Date.now()}_${i}`),
      d: String(r.d == null ? '' : r.d),
      kind: r.kind === 'sales' ? 'sales' : 'purchase',
      src: String(r.src || '올린 자료'),
      p: String(r.p == null ? '' : r.p),
      i: String(r.i == null ? '' : r.i),
      supply: Math.round(numOr(r.supply, 0)),
      vat: Math.round(numOr(r.vat, 0)),
      cat: String(r.cat || ''),
      adj: !!r.adj
    }))
    .filter(r => r.d);
  const overrides = {};
  if (s.overrides && typeof s.overrides === 'object' && !Array.isArray(s.overrides)) {
    Object.keys(s.overrides).forEach(k => {
      if (typeof s.overrides[k] === 'string' && s.overrides[k]) overrides[k] = s.overrides[k];
    });
  }
  return {
    loaded: !!s.loaded || rows.length > 0,
    meta: normMeta(s.meta),
    rows: rows,
    overrides: overrides
  };
}

function normSettings(src, mode) {
  const out = Object.assign({}, FEE_DEFAULTS[mode]);
  if (src && typeof src === 'object') {
    Object.keys(out).forEach(k => {
      const n = Number(src[k]);
      if (isFinite(n) && n >= 0) out[k] = Math.min(999, Math.round(n));
    });
  }
  return out;
}

function applyBackup(o) {
  const before = JSON.parse(JSON.stringify({
    mode: state.mode, data: state.data, settings: state.settings, filter: state.filter,
    biz: state.biz, bizMonth: state.bizMonth
  }));
  const prevCounts = workCounts();

  state.mode = (o.mode === 'personal' || o.mode === 'corporate') ? o.mode : 'corporate';
  ['personal', 'corporate'].forEach(m => {
    state.data[m] = normLedgerBook(o.data && o.data[m]);
    state.biz[m] = normBizBook(o.biz && o.biz[m]);
    state.settings[m] = normSettings(o.settings && o.settings[m], m);
    const f = o.filter && o.filter[m];
    state.filter[m] = (f === 'need' || f === 'done' || f === 'auto') ? f : 'all';
    const bm = o.bizMonth && o.bizMonth[m];
    state.bizMonth[m] = (typeof bm === 'string' && /^(all|\d{4}-\d{2})$/.test(bm)) ? bm : 'all';
  });

  persist();
  renderChrome();

  /* 지금 화면을 되돌릴 수 있게 한 단계 보관 (백업이 엉뚱한 파일이어도 작업을 잃지 않도록) */
  undoSnapshot = prevCounts.rows || prevCounts.bizRows ? before : null;
  const undoBtn = $('#backupUndo');
  if (undoBtn) undoBtn.hidden = !undoSnapshot;

  const c = workCounts();
  const when = o.savedAtLabel || (o.savedAt ? String(o.savedAt).slice(0, 16).replace('T', ' ') : '백업 파일');
  const parts = [
    `개인 ${state.data.personal.rows.length}건`,
    `법인 ${state.data.corporate.rows.length}건`,
    `매입·매출 ${c.bizRows}건`
  ];
  if (c.answers) parts.push(`확인 답변 ${c.answers}건`);
  setBackupStatus(`백업 복원 ${when} 기준 · ${parts.join(' · ')}`, true);
  toast(`백업을 불러왔습니다 · ${parts.join(' · ')}`, 3800);

  const sec = document.getElementById('ledger');
  if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function undoBackupRestore() {
  if (!undoSnapshot) return;
  const snap = undoSnapshot;
  state.mode = snap.mode;
  state.data = snap.data;
  state.settings = snap.settings;
  state.filter = snap.filter;
  state.biz = snap.biz;
  state.bizMonth = snap.bizMonth;
  undoSnapshot = null;
  const undoBtn = $('#backupUndo');
  if (undoBtn) undoBtn.hidden = true;
  persist();
  renderChrome();
  setBackupStatus('불러오기를 되돌렸습니다 · 이전 작업 내용으로 돌아왔습니다', true);
  toast('불러오기를 되돌렸습니다 · 이전 작업 내용으로 돌아왔습니다', 3400);
}

async function loadBackupFile(file) {
  if (!file) return;
  if (file.size > 24 * 1024 * 1024) {
    toast('백업 파일이 너무 큽니다 · 24MB 이하 파일을 선택해 주세요', 4200);
    return;
  }
  let text = '';
  try {
    text = await file.text();
  } catch (e) {
    toast('파일을 읽지 못했습니다 · 다시 선택해 주세요', 4000);
    return;
  }
  text = String(text).replace(/^\uFEFF/, '');
  let obj;
  try {
    obj = safeJsonParse(text);
  } catch (e) {
    toast('불러오지 못했습니다 · 세무패스 작업 백업(.json)이 아니거나 파일이 손상되었습니다', 4600);
    return;
  }
  const issue = backupIssue(obj);
  if (issue) {
    toast(`불러오지 못했습니다 · ${issue}`, 5200);
    return;
  }
  applyBackup(obj);
}

/* ── 토스트 ───────────────────────────────────────────────── */
let toastTimer = null;
function toast(msg, ms) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('is-on'), ms || 2600);
}

/* 카드 하나를 답한 뒤: 스크롤·포커스를 잃지 않도록 필요한 영역만 갱신 */
function afterAnswer() {
  persist();
  renderQueue();
  renderLedger();
  renderSummary();
  renderDock();
  renderExport();
  updateSim();
  const next = document.querySelector('.review .opt');
  if (next) next.focus({ preventScroll: true });
}

/* ── 초기화 / 이벤트 바인딩 ───────────────────────────────── */
function init() {
  restore();
  renderChrome();

  // 모드 전환
  $$('.mode-btn').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));

  /* ── 화면 이동 탭 (스크롤 위치에 따라 활성 표시) ─────────── */
  const navLinks = $$('.navchip');
  const secIds = ['sim', 'ledger', 'biz', 'queue', 'export'];
  const syncNav = () => {
    const y = window.scrollY + 150;
    let current = '';
    secIds.forEach(id => {
      const el = document.getElementById(id);
      if (el && el.offsetTop <= y) current = id;
    });
    navLinks.forEach(a => a.classList.toggle('is-on', a.getAttribute('href') === '#' + current));
  };
  navLinks.forEach(a => a.addEventListener('click', e => {
    const id = (a.getAttribute('href') || '').replace('#', '');
    const el = document.getElementById(id);
    if (!el) return;
    e.preventDefault();
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    navLinks.forEach(x => x.classList.toggle('is-on', x === a));
  }));
  window.addEventListener('scroll', syncNav, { passive: true });
  syncNav();

  // 절감 계산 입력
  $('#simFields').addEventListener('input', e => {
    const el = e.target.closest('input[data-fee]');
    if (!el) return;
    const key = el.dataset.fee;
    const v = Math.max(0, Math.min(999, Number(el.value) || 0));
    state.settings[state.mode][key] = v;
    updateSim();
    persist();
  });

  // 샘플
  $$('[data-sample]').forEach(b => b.addEventListener('click', () => loadSample(b.dataset.sample)));

  /* ── 작업 백업 (저장 / 불러오기 / 되돌리기) ───────────── */
  $('#backupSave').addEventListener('click', saveBackup);
  $('#backupInput').addEventListener('change', async e => {
    const f = (e.target.files || [])[0];
    e.target.value = '';
    await loadBackupFile(f);
  });
  $('#backupUndo').addEventListener('click', undoBackupRestore);

  /* ── 매입·매출 집계 ────────────────────────────────────── */
  $$('[data-biz-sample]').forEach(b => b.addEventListener('click', () => loadBizSample(b.dataset.bizSample)));

  $('#bizFileInput').addEventListener('change', async e => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    const forced = $('#bizKindSel').value === 'auto' ? null : $('#bizKindSel').value;
    const ok = [];
    const fails = [];
    for (const f of files) {
      if (f.size > 8 * 1024 * 1024) { fails.push(`${f.name}(8MB 초과)`); continue; }
      try {
        const loaded = await TPFile.read(f);
        const parsed = parseBizAny(loaded, state.mode, forced, f.name);
        if (!parsed || parsed.error) { fails.push(`${f.name}(${(parsed && parsed.error) || '형식 확인'})`); continue; }
        ok.push({ parsed, name: f.name });
      } catch (err) {
        fails.push(`${f.name}(${(err && err.message) || '형식 확인'})`);
      }
    }
    if (!ok.length) { toast('읽지 못했습니다 · ' + fails.join(' · ')); return; }
    const rows = ok.reduce((a, p) => a.concat(p.parsed.rows), []);
    const first = ok[0];
    const name = (first.parsed.meta && first.parsed.meta.company) || first.name.replace(/\.[^.]+$/, '');
    addBizRows({ rows: rows, meta: first.parsed.meta || {} }, {
      name: name,
      label: ok.length > 1 ? `${ok.length}개 파일` : first.name,
      files: ok.length,
      fails: fails,
      capped: ok.some(p => p.parsed && p.parsed.capped)
    });
  });

  $('#bizPasteBtn').addEventListener('click', () => {
    const text = $('#bizPasteArea').value;
    if (!text.trim()) { toast('붙여넣은 내용이 없습니다'); return; }
    const forced = $('#bizKindSel').value === 'auto' ? null : $('#bizKindSel').value;
    const parsed = parseBizTable(text, state.mode, forced);
    if (!parsed || parsed.error) { toast('읽지 못했습니다 · ' + ((parsed && parsed.error) || '형식 확인')); return; }
    addBizRows(parsed, { label: '붙여넣기 자료' });
    $('#bizPasteArea').value = '';
  });
  $('#bizPasteToggle').addEventListener('click', () => {
    const box = $('#bizPasteBox');
    box.hidden = !box.hidden;
    $('#bizPasteToggle').setAttribute('aria-expanded', box.hidden ? 'false' : 'true');
    if (!box.hidden) $('#bizPasteArea').focus();
  });

  /* 월 선택 · 카테고리 변경 (본문은 다시 그려지므로 위임) */
  $('#bizBody').addEventListener('click', e => {
    const row = e.target.closest('[data-biz-month]');
    if (!row) return;
    const v = row.dataset.bizMonth === 'total' ? 'all' : row.dataset.bizMonth;
    state.bizMonth[state.mode] = v;
    persist();
    renderBiz();
  });
  $('#bizBody').addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest('[data-biz-month]');
    if (!row) return;
    e.preventDefault();
    row.click();
  });
  $('#bizBody').addEventListener('change', e => {
    const sel = e.target.closest('[data-cat-row]');
    if (sel) {
      const id = sel.dataset.catRow;
      const book = state.biz[state.mode];
      const row = book.rows.find(r => r.id === id);
      if (!row) return;
      const before = bizRowCat(state.mode, row);
      const after = sel.value;
      if (before === after) return;
      book.overrides[id] = after;
      persist();
      renderBiz();
      const next = Array.from(document.querySelectorAll('[data-cat-row]')).find(el => el.dataset.catRow === id);
      if (next) next.focus({ preventScroll: true });
      toast(`카테고리를 ‘${bizCatLabel(state.mode, after)}’(으)로 바꿨습니다 · 집계 갱신`);
      return;
    }
    const mo = e.target.closest('#bizCatMonth');
    if (mo) {
      state.bizMonth[state.mode] = mo.value;
      persist();
      renderBiz();
    }
  });
  $('#bizDownload').addEventListener('click', () => {
    if (!state.biz[state.mode].loaded) { toast('먼저 매입·매출 자료를 불러오세요'); return; }
    handleDownload('monthly');
  });
  $('#expFiles').addEventListener('click', e => {
    const dl = e.target.closest('[data-download="monthly"]');
    if (dl && dl.disabled) { toast('03에서 매입·매출 자료를 먼저 불러오세요'); }
  });

  // 파일 (CSV·TSV·TXT·엑셀 .xlsx/.xls)
  $('#fileInput').addEventListener('change', async e => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    const ok = [];
    const fails = [];
    const bits = new Set();
    for (const f of files) {
      if (f.size > 8 * 1024 * 1024) { fails.push(`${f.name}(8MB 초과)`); continue; }
      try {
        const loaded = await TPFile.read(f);
        const parsed = parseStatementAny(loaded);
        if (!parsed || parsed.error) { fails.push(`${f.name}(${(parsed && parsed.error) || '형식 확인'})`); continue; }
        if (loaded.encoding === 'euc-kr') bits.add('CP949 자동 변환');
        if (parsed.zeroRows && parsed.zeroRows.length) bits.add(`0원 ${parsed.zeroRows.length}건 제외`);
        if (parsed.capped) bits.add(`최대 ${MAX_ROWS.toLocaleString('ko-KR')}행까지만 반영`);
        ok.push({ parsed, name: f.name });
      } catch (err) {
        fails.push(`${f.name}(${(err && err.message) || '파일 형식 확인'})`);
      }
    }
    if (!ok.length) { toast('읽지 못했습니다 · ' + fails.join(' · ')); return; }
    const rows = ok.reduce((a, p) => a.concat(p.parsed.rows), []);
    const first = ok[0];
    const merged = { rows: rows, meta: first.parsed.meta || {}, period: first.parsed.period || periodOfRows(rows) };
    addParsedRows(merged, {
      channel: $('#channelSel').value,
      name: ok.length > 1 ? `${ok.length}개 파일` : first.name,
      label: ok.length > 1 ? `${ok.length}개 파일` : first.name,
      extra: Array.from(bits).join(' · '),
      files: ok.length,
      fails: fails
    });
  });

  // 붙여넣기
  $('#pasteBtn').addEventListener('click', () => {
    const text = $('#pasteArea').value;
    if (!text.trim()) { toast('붙여넣은 내용이 없습니다'); return; }
    const parsed = parseTable(text);
    if (!parsed || parsed.error) { toast('읽지 못했습니다 · ' + ((parsed && parsed.error) || '형식 확인')); return; }
    addParsedRows(parsed, { channel: $('#channelSel').value, label: '붙여넣기 자료',
      extra: parsed.capped ? `최대 ${MAX_ROWS.toLocaleString('ko-KR')}행까지만 반영` : '' });
    $('#pasteArea').value = '';
  });
  $('#pasteToggle').addEventListener('click', () => {
    const box = $('#pasteBox');
    box.hidden = !box.hidden;
    $('#pasteToggle').setAttribute('aria-expanded', box.hidden ? 'false' : 'true');
    if (!box.hidden) $('#pasteArea').focus();
  });

  // 필터
  $('#ledgerFilters').addEventListener('click', e => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    state.filter[state.mode] = b.dataset.filter;
    persist();
    renderLedger();
  });

  // 확인 카드 응답 / 되돌리기 (위임)
  $('#queueList').addEventListener('click', e => {
    const opt = e.target.closest('[data-opt]');
    if (opt) {
      state.data[state.mode].answers[opt.dataset.id] = opt.dataset.opt;
      afterAnswer();
      const p = progressOf(state.mode);
      toast(p.need ? `저장했습니다 · 남은 확인 ${p.need}건` : '전부 정리됐습니다 · 내보내기 가능');
      return;
    }
    const undo = e.target.closest('[data-undo]');
    if (undo) {
      delete state.data[state.mode].answers[undo.dataset.undo];
      afterAnswer();
    }
  });

  // 내려받기 / 미리보기 (위임)
  $('#expFiles').addEventListener('click', e => {
    const dl = e.target.closest('[data-download]');
    if (dl) { handleDownload(dl.dataset.download); return; }
    if (e.target.closest('[data-preview]')) openReport();
  });

  // 리포트 오버레이
  $('#reportClose').addEventListener('click', closeReport);
  $('#reportPrint').addEventListener('click', () => window.print());
  $('#reportSave').addEventListener('click', () => {
    const m = state.mode;
    download(`${fileBase(m)}_${m === 'corporate' ? '결산조정패키지' : '신고요약'}.html`,
      reportHtml(m, true), 'text/html;charset=utf-8');
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('#reportOverlay').hidden) closeReport();
  });

  // 초기화 (2단계 확인)
  let armed = false, armTimer = null;
  $('#resetBtn').addEventListener('click', () => {
    const btn = $('#resetBtn');
    if (!armed) {
      armed = true;
      btn.textContent = '한 번 더 누르면 지웁니다';
      btn.classList.add('is-armed');
      armTimer = setTimeout(() => { armed = false; btn.textContent = '작업 비우기'; btn.classList.remove('is-armed'); }, 3200);
      return;
    }
    clearTimeout(armTimer);
    armed = false;
    btn.textContent = '작업 비우기';
    btn.classList.remove('is-armed');
    const wasMode = state.mode === 'corporate' ? '법인' : '개인';
    state.data[state.mode] = emptyBook();
    state.biz[state.mode] = emptyBizBook();
    state.bizMonth[state.mode] = 'all';
    state.filter[state.mode] = 'all';
    undoSnapshot = null;
    const undoBtn = $('#backupUndo');
    if (undoBtn) undoBtn.hidden = true;
    persist();
    renderChrome();
    setBackupStatus('작업 내용은 이 브라우저에만 저장됩니다 — 백업 파일로 옮겨 두세요.');
    toast(`${wasMode} 작업을 비웠습니다 · 다른 사업자 유형 자료는 그대로입니다`, 3200);
    document.getElementById('ledger').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // 모바일 독
  $('#dockGo').addEventListener('click', () => {
    const target = progressOf(state.mode).need ? 'queue' : 'export';
    document.getElementById(target).scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

function handleDownload(key) {
  const m = state.mode;
  const base = fileBase(m);
  if (key === 'journal') return download(`${base}_분개장.csv`, buildJournalCsv(), 'text/csv;charset=utf-8');
  if (key === 'mapping') return download('세무패스_계정과목_매핑표.csv', buildMappingCsv(), 'text/csv;charset=utf-8');
  if (key === 'book') return download(`${base}_간편장부.csv`, buildLedgerCsv(), 'text/csv;charset=utf-8');
  if (key === 'excluded') return download(`${base}_가사경비제외.csv`, buildExcludedCsv(), 'text/csv;charset=utf-8');
  if (key === 'report') return download(`${base}_${m === 'corporate' ? '결산조정패키지' : '신고요약'}.html`, reportHtml(m, true), 'text/html;charset=utf-8');
  if (key === 'monthly') return download(`${bizFileBase(m)}.csv`, buildBizSummaryCsv(m), 'text/csv;charset=utf-8');
  if (key === 'xlsx') return downloadXlsxReport(m);
}

document.addEventListener('DOMContentLoaded', init);
