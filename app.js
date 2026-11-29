/* 세무패스 — 앱 로직
 * 100% 브라우저 안에서만 동작합니다. fetch/XHR/외부 스크립트 없음.
 * 개인사업자 / 법인사업자는 데이터·규칙·질문·계산·내보내기가 모두 분리되어 있습니다.
 */
'use strict';

const STORE_KEY = 'taxpass.v2';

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
  filter: { personal: 'all', corporate: 'all' }
};

function emptyBook() {
  return { loaded: false, meta: null, rows: [], answers: {} };
}

const $ = sel => document.querySelector(sel);
const $$ = sel => Array.from(document.querySelectorAll(sel));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ── 분류 ─────────────────────────────────────────────────── */
function classify(row, mode) {
  const isIn = row.in > 0;
  for (const r of RULES[mode]) {
    if (r.dir && r.dir !== (isIn ? 'in' : 'out')) continue;
    if (!r.re.test(row.desc)) continue;
    if (r.q) return { q: r.q, rule: r.id };
    return { auto: true, rule: r.id, code: r.code, vat: r.vat, evidence: r.evidence || '', memo: r.memo || '', risks: r.risks || [] };
  }
  return { q: 'unknown', rule: 'fallback' };
}

function itemView(row, mode) {
  const c = classify(row, mode);
  const q = c.q ? QUESTIONS[mode][c.q] : null;
  const ansId = state.data[mode].answers[row.id];
  const opt = q && ansId ? q.options.find(o => o.id === ansId) : null;
  let resolved = null;
  if (c.auto) {
    resolved = {
      code: c.code, vat: c.vat, evidence: c.evidence, memo: c.memo, risks: c.risks,
      bucket: row.in > 0 ? 'revenue' : 'expense', auto: true, label: ''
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
  $('#simState').textContent = p.total ? `이번 달 거래 ${p.total}건 기준` : '샘플로 먼저 확인해 보세요';
}

/* ── 렌더: 자료(대장) ─────────────────────────────────────── */
function renderLedger() {
  const m = state.mode;
  const book = state.data[m];
  const items = modeItems(m);
  const p = progressOf(m);
  const filter = state.filter[m];

  $('#ledgerMeta').innerHTML = book.loaded
    ? `<span class="meta-strong">${esc(book.meta.company)}</span><span class="dot"></span><span>${esc(periodLabel(book.meta.period))}</span><span class="dot"></span><span>${esc(book.meta.label)}</span>`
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
        <p class="empty-title">가상 샘플로 1분 만에 확인해 보세요</p>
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
          <span class="c-acc">${acc ? `<b>${esc(acc.name)}</b><em>${esc(acc.code === 'X' ? '경비 제외' : acc.code)}</em>` : '<b class="muted">미정</b><em>확인 후 결정</em>'}</span>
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
      <p class="alldone-sub">모두 자동으로 분류됐습니다. 4번에서 바로 내려받으세요.</p></div>`;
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
    return `<article class="card review ${q.kind === 'risk' ? 'is-risk' : ''}" data-id="${esc(it.row.id)}">
      <div class="rv-head">
        <div class="rv-who">
          <i class="pill ${q.kind === 'risk' ? 'warn' : 'info'}">${esc(q.tag)}</i>
          <span class="rv-date">${esc(shortDate(it.row.ts))}</span>
        </div>
        <span class="rv-amt num">${esc(won(it.total))}</span>
      </div>
      <h3 class="rv-title">${esc(q.title)}</h3>
      <p class="rv-ask">${q.ask(Object.assign({}, it.row, { total: it.total }))}</p>
      <p class="rv-why">${esc(q.why)}</p>
      <div class="opts" role="group" aria-label="${esc(q.title)} 선택">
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
  const files = isCorp
    ? [
        { key: 'journal', title: '분개장 CSV', sub: '더존·세무사랑 호환 · UTF-8 BOM', icon: 'csv', primary: true },
        { key: 'mapping', title: '계정과목 매핑표', sub: '코드·과목명·유형 대조표', icon: 'csv' },
        { key: 'report', title: '결산조정 의뢰 리포트', sub: '가지급금·불공제·미확인 체크', icon: 'doc', primary: true }
      ]
    : [
        { key: 'book', title: '간편장부 요약 CSV', sub: '국세청 간편장부 열 구성 · 수입/경비', icon: 'csv', primary: true },
        { key: 'excluded', title: '가사경비 제외 내역', sub: '생활비로 뺀 항목과 합계', icon: 'csv' },
        { key: 'report', title: '부가세·종소세 신고 요약', sub: '매입세액·증빙·신고 일정', icon: 'doc', primary: true }
      ];

  $('#expFiles').innerHTML = files.map(f => `
    <div class="file ${f.primary ? 'primary' : ''}">
      <span class="file-ico ${f.icon}" aria-hidden="true"></span>
      <span class="file-txt"><b>${esc(f.title)}</b><em>${esc(f.sub)}</em></span>
      <span class="file-act">
        ${f.key === 'report'
          ? `<button class="btn ghost sm" data-preview ${disabled ? 'disabled' : ''}>미리보기</button>
             <button class="btn dark sm" data-download="report" ${disabled ? 'disabled' : ''}>HTML 저장</button>`
          : `<button class="btn ${f.primary ? 'dark' : 'ghost'} sm" data-download="${f.key}" ${disabled ? 'disabled' : ''}>내려받기</button>`}
      </span>
    </div>`).join('');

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
  if (!book.loaded) {
    book.loaded = true;
    book.meta = { company: opts.name || (m === 'corporate' ? '내 법인' : '내 사업'), owner: m === 'corporate' ? '대표' : '사업자', period: parsed.period || guessPeriod(parsed.rows), label: opts.label || '올린 자료', source: 'upload' };
  }
  const start = book.rows.length;
  parsed.rows.forEach((r, i) => {
    book.rows.push({
      id: `u_${m}_${Date.now()}_${++seq}_${i}`,
      ts: r.ts, desc: r.desc, out: r.out, in: r.in, ch,
      src: 'upload'
    });
  });
  book.meta.period = book.meta.period || guessPeriod(parsed.rows);
  state.filter[m] = 'all';
  persist();
  renderChrome();
  toast(`${parsed.rows.length}건을 추가했습니다 · ${start} → ${book.rows.length}건`);
  document.getElementById('queue').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function guessPeriod(rows) {
  for (const r of rows) {
    const mm = String(r.ts).match(/(\d{4})[-.](\d{2})/);
    if (mm) return `${mm[1]}-${mm[2]}`;
  }
  return '2026-11';
}

/* CSV/TSV 파서 (따옴표 지원) */
function parseTable(text) {
  const src = String(text).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  const lines = src.split('\n').filter(l => l.trim() !== '');
  if (lines.length < 2) return null;

  const pick = l => {
    const t = l.split('\t').length, c = splitLine(l, ',').length;
    return t >= c ? '\t' : ',';
  };
  const delim = pick(lines[0]);
  const table = lines.map(l => delim === '\t' ? l.split('\t').map(s => s.trim()) : splitLine(l, ','));
  const header = table.shift().map(h => normHeader(h));

  const idx = {};
  const find = (...names) => {
    for (const n of names) {
      const i = header.findIndex(h => h === n || h.includes(n));
      if (i >= 0) return i;
    }
    return -1;
  };
  idx.date = find('거래일시', '거래일자', '거래일', '사용일자', '승인일시', '승인일자', '날짜', '일자');
  idx.desc = find('적요', '가맹점명', '이용가맹점', '가맹점', '거래내용', '내용', '상호', '사용처');
  idx.out = find('출금액', '출금', '지출', '사용금액', '승인금액');
  idx.in = find('입금액', '입금', '수입금액');
  idx.amt = find('거래금액', '승인금액', '금액');
  idx.dir = find('거래구분', '구분', '입출구분');
  if (idx.date < 0 || idx.desc < 0) return { error: '거래일시·적요 열을 찾지 못했습니다' };
  if (idx.out < 0 && idx.in < 0 && idx.amt < 0) return { error: '출금액·입금액 열을 찾지 못했습니다' };

  const rows = [];
  for (const cells of table) {
    if (!cells || cells.length < 2) continue;
    const desc = (cells[idx.desc] || '').replace(/^"|"$/g, '').trim();
    if (!desc) continue;
    let out = 0, inn = 0;
    if (idx.out >= 0) out = amount(cells[idx.out]);
    if (idx.in >= 0) inn = amount(cells[idx.in]);
    if (idx.out < 0 && idx.amt >= 0) {
      const v = amount(cells[idx.amt]);
      if (v < 0) out = -v; else inn = v;
    }
    if (idx.dir >= 0 && inn === 0 && out === 0) {
      const d = (cells[idx.dir] || '');
      const v = amount(cells[idx.amt] >= 0 ? cells[idx.amt] : '0');
      if (/입금|수입/.test(d)) inn = Math.abs(v); else if (/출금|지출/.test(d)) out = Math.abs(v);
    }
    if (!out && !inn) continue;
    rows.push({ ts: normalizeTs(cells[idx.date] || ''), desc, out: Math.abs(out), in: Math.abs(inn) });
  }
  if (!rows.length) return { error: '읽을 수 있는 거래 행이 없습니다' };
  return { rows };
}

function splitLine(line, delim) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}
function normHeader(h) {
  return String(h || '').replace(/^\ufeff/, '').replace(/["'\s()\[\]]/g, '').replace(/원$/, '');
}
function amount(v) {
  let s = String(v == null ? '' : v).replace(/[₩원,\s]/g, '');
  if (!s) return 0;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  const n = Number(s.replace(/[^0-9.\-]/g, ''));
  if (!isFinite(n)) return 0;
  return neg ? -Math.abs(n) : n;
}
function normalizeTs(v) {
  const s = String(v || '').trim().replace(/^"|"$/g, '');
  const m = s.match(/(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})[ T]?(\d{1,2}:?\d{2})?/);
  if (m) {
    const hhmm = m[4] ? (m[4].includes(':') ? m[4] : m[4].slice(0, 2) + ':' + m[4].slice(2)) : '00:00';
    return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')} ${hhmm}`;
  }
  return s;
}

/* ── 내보내기: 공통 ───────────────────────────────────────── */
function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function csvText(rows) {
  return rows.map(r => r.map(csvCell).join(',')).join('\r\n');
}
function download(filename, text, mime) {
  const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast(filename + ' 저장됨');
}
function fileBase(mode) {
  const book = state.data[mode];
  const per = (book.meta && book.meta.period) || '2026-11';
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
  const m = String(p || '').match(/(\d{4})-(\d{2})/);
  return m ? `${m[1]}년 ${Number(m[2])}월` : String(p || '');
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
    if (r.bucket === 'revenue' || r.code === '401') {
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
    const v = vatSplit(total);
    o.rev = v.supply; o.vat = v.vat;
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

/* ── 리포트 (화면/인쇄/HTML 저장 공용) ───────────────────── */
function reportData(mode) {
  const p = progressOf(mode);
  const items = modeItems(mode);
  const book = state.data[mode];
  const sum = fn => items.reduce((a, it) => a + (fn(it) || 0), 0);
  if (mode === 'corporate') {
    const revenue = sum(it => it.resolved && it.resolved.bucket === 'revenue' ? vatSplit(it.total).supply : 0);
    const revenueVat = sum(it => it.resolved && it.resolved.bucket === 'revenue' ? vatSplit(it.total).vat : 0);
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
  const revenue = sum(it => it.resolved && it.resolved.bucket === 'revenue' ? vatSplit(it.total).supply : 0);
  const revenueVat = sum(it => it.resolved && it.resolved.bucket === 'revenue' ? vatSplit(it.total).vat : 0);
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
        <div class="rp-bar"><i style="width:${p.pct}%"></i></div>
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
      mode: state.mode, data: state.data, settings: state.settings, filter: state.filter
    }));
  } catch (e) { /* 저장 실패는 조용히 무시 (사생활 모드 등) */ }
}
function restore() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return;
    const s = JSON.parse(raw);
    if (!s || !s.data) return;
    if (s.mode === 'personal' || s.mode === 'corporate') state.mode = s.mode;
    ['personal', 'corporate'].forEach(m => {
      if (s.data[m]) state.data[m] = Object.assign(emptyBook(), s.data[m]);
      if (s.settings && s.settings[m]) state.settings[m] = Object.assign({}, FEE_DEFAULTS[m], s.settings[m]);
      if (s.filter && s.filter[m]) state.filter[m] = s.filter[m];
    });
  } catch (e) { /* 손상된 저장값은 무시 */ }
}

/* ── 토스트 ───────────────────────────────────────────────── */
let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('is-on'), 2600);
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

  // 파일
  $('#fileInput').addEventListener('change', e => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    if (f.size > 8 * 1024 * 1024) { toast('8MB 이하 파일만 읽습니다'); e.target.value = ''; return; }
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseTable(String(reader.result || ''));
      if (!parsed || parsed.error) { toast('읽지 못했습니다 · ' + ((parsed && parsed.error) || '형식 확인')); return; }
      addParsedRows(parsed, { channel: $('#channelSel').value, name: f.name, label: f.name });
    };
    reader.readAsText(f, 'utf-8');
    e.target.value = '';
  });

  // 붙여넣기
  $('#pasteBtn').addEventListener('click', () => {
    const text = $('#pasteArea').value;
    if (!text.trim()) { toast('붙여넣은 내용이 없습니다'); return; }
    const parsed = parseTable(text);
    if (!parsed || parsed.error) { toast('읽지 못했습니다 · ' + ((parsed && parsed.error) || '형식 확인')); return; }
    addParsedRows(parsed, { channel: $('#channelSel').value, label: '붙여넣기 자료' });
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
      armTimer = setTimeout(() => { armed = false; btn.textContent = '이번 달 비우기'; btn.classList.remove('is-armed'); }, 3200);
      return;
    }
    clearTimeout(armTimer);
    armed = false;
    btn.textContent = '이번 달 비우기';
    btn.classList.remove('is-armed');
    state.data[state.mode] = emptyBook();
    state.filter[state.mode] = 'all';
    persist();
    renderChrome();
    toast('이번 달 자료를 비웠습니다');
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
}

document.addEventListener('DOMContentLoaded', init);
