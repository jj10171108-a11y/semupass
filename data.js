/* 세무패스 — 데이터 계층
 * 개인사업자 / 법인사업자를 모든 층위에서 분리합니다.
 *  (1) 샘플 데이터  (2) 자동분류 규칙  (3) 사장님 확인 질문  (4) 절감 계산  (5) 내보내기
 * 외부 요청 없음. 모든 계산은 이 파일과 app.js 안에서만 이루어집니다.
 */
'use strict';

/* ── 0. 모드 정의 ────────────────────────────────────────────── */
const MODES = {
  personal: {
    key: 'personal',
    label: '개인사업자',
    short: '개인',
    heroLine: '사업 통장에 섞인 생활비부터 걸러냅니다.',
    heroSub: '부가세·종소세 신고 자료를 정리해 세무사(또는 홈택스)에 바로 넘기세요.',
    who: '온라인 셀러 · 프리랜서 · 1인 소매업',
    privacy: '통장·카드 내역이 서버로 전송되지 않습니다',
    nextLabel: '부가세·종소세'
  },
  corporate: {
    key: 'corporate',
    label: '법인사업자',
    short: '법인',
    heroLine: '대표 계좌 이체와 차량·접대비를 바로잡습니다.',
    heroSub: '1년 치를 복식부기 분개장으로 정리해 결산조정만 남깁니다.',
    who: '1인 법인 · 직원 5인 이하 소규모 법인',
    privacy: '통장·카드 내역이 서버로 전송되지 않습니다',
    nextLabel: '법인세 결산조정'
  }
};

/* ── 1. 계정과목 (표준 3자리 코드) ─────────────────────────────
 * 더존 iCUBE·세무사랑 계열에서 통용되는 3자리 코드를 기준으로 했습니다.
 * 프로그램별 코드·과목명 매핑이 다를 수 있어 '계정과목 매핑표'를 함께 내려받게 했습니다.
 */
const ACCOUNTS = [
  { code: '103', name: '보통예금', type: '자산' },
  { code: '108', name: '외상매출금', type: '자산' },
  { code: '134', name: '가지급금', type: '자산' },
  { code: '135', name: '부가세대급금', type: '자산' },
  { code: '204', name: '미지급금', type: '부채' },
  { code: '208', name: '부가세예수금', type: '부채' },
  { code: '251', name: '예수금', type: '부채' },
  { code: '254', name: '가수금', type: '부채' },
  { code: '331', name: '자본금', type: '자본' },
  { code: '401', name: '매출', type: '수익' },
  { code: '451', name: '상품매입', type: '비용' },
  { code: '801', name: '급여', type: '비용' },
  { code: '802', name: '상여금', type: '비용' },
  { code: '811', name: '복리후생비', type: '비용' },
  { code: '813', name: '접대비', type: '비용' },
  { code: '814', name: '여비교통비', type: '비용' },
  { code: '815', name: '통신비', type: '비용' },
  { code: '822', name: '차량유지비', type: '비용' },
  { code: '823', name: '운반비', type: '비용' },
  { code: '826', name: '지급임차료', type: '비용' },
  { code: '828', name: '소모품비', type: '비용' },
  { code: '833', name: '광고선전비', type: '비용' },
  { code: '834', name: '수도광열비', type: '비용' },
  { code: '835', name: '세금과공과', type: '비용' },
  { code: '837', name: '사무용품비', type: '비용' },
  { code: '841', name: '지급수수료', type: '비용' },
  { code: '851', name: '보험료', type: '비용' },
  { code: '901', name: '이자수익', type: '수익' },
  { code: '999', name: '미확인', type: '미정' }
];
const ACC = Object.fromEntries(ACCOUNTS.map(a => [a.code, a]));
const EXCLUDED = { code: 'X', name: '가사경비', type: '제외' };

function acct(code) {
  if (code === 'X') return EXCLUDED;
  return ACC[code] || { code: code || '999', name: '미확인', type: '미정' };
}

/* ── 2. 가상 샘플 (모드별 완전 분리) ─────────────────────────── */
const SAMPLES = {
  /* 개인사업자: 온라인 셀러. 사업 통장에 생활비가 섞여 있는 상황 */
  personal: {
    mode: 'personal',
    company: '민들레상회',
    owner: '박정우',
    period: '2026-11',
    label: '가상 개인사업자 1개월 샘플',
    note: '온라인 셀러 · 사업 통장에 생활비가 섞인 달',
    rows: [
      { ts: '2026-11-01 09:20', desc: '스마트스토어 정산금', out: 0, in: 3640000, ch: '계좌' },
      { ts: '2026-11-02 10:05', desc: '쿠팡 판매대금 정산', out: 0, in: 1480000, ch: '계좌' },
      { ts: '2026-11-03 08:41', desc: '네이버 검색광고', out: 320000, in: 0, ch: '카드' },
      { ts: '2026-11-04 19:12', desc: '인스타그램 광고', out: 150000, in: 0, ch: '카드' },
      { ts: '2026-11-05 18:30', desc: 'GS칼텍스 주유소', out: 85000, in: 0, ch: '카드' },
      { ts: '2026-11-06 20:14', desc: '이마트 성수점', out: 87400, in: 0, ch: '카드' },
      { ts: '2026-11-07 19:50', desc: '한우식당 마포점', out: 240000, in: 0, ch: '카드' },
      { ts: '2026-11-08 11:02', desc: 'SK텔레콤 통신요금', out: 88000, in: 0, ch: '카드' },
      { ts: '2026-11-09 15:26', desc: 'CJ대한통운 택배비', out: 142000, in: 0, ch: '계좌' },
      { ts: '2026-11-10 13:08', desc: '포장재 구입 - 스마일박스', out: 96000, in: 0, ch: '카드' },
      { ts: '2026-11-11 16:45', desc: '동대문 원단상회 사입', out: 1450000, in: 0, ch: '계좌' },
      { ts: '2026-11-12 09:37', desc: '스타벅스 합정점', out: 5600, in: 0, ch: '카드' },
      { ts: '2026-11-13 07:55', desc: '쿠팡 애즈 광고', out: 210000, in: 0, ch: '카드' },
      { ts: '2026-11-14 10:20', desc: '초등논술 학원비', out: 350000, in: 0, ch: '계좌' },
      { ts: '2026-11-17 09:00', desc: '지역 건강보험료', out: 246000, in: 0, ch: '계좌' },
      { ts: '2026-11-18 10:12', desc: '사무실 월세 - 성수동', out: 550000, in: 0, ch: '계좌' },
      { ts: '2026-11-19 17:33', desc: '김민수 입금', out: 0, in: 500000, ch: '계좌' },
      { ts: '2026-11-21 14:06', desc: '다이소 사무용품', out: 18000, in: 0, ch: '카드' }
    ]
  },

  /* 법인사업자: 1인 법인. 대표 인출·차량·접대비가 걸린 달 */
  corporate: {
    mode: 'corporate',
    company: '(주)그린웍스',
    owner: '박정우',
    period: '2026-11',
    label: '가상 1인 법인 1개월 샘플',
    note: '1인 법인 · 대표 인출과 차량·접대비가 섞인 달',
    rows: [
      { ts: '2026-11-01 09:12', desc: '(주)한빛상사 세금계산서 입금', out: 0, in: 3300000, ch: '법인계좌' },
      { ts: '2026-11-03 11:40', desc: '쿠팡(주) 매출 대금 입금', out: 0, in: 1870000, ch: '법인계좌' },
      { ts: '2026-11-04 08:55', desc: '네이버 검색광고', out: 550000, in: 0, ch: '법인카드' },
      { ts: '2026-11-05 14:20', desc: '박정우 계좌이체', out: 2000000, in: 0, ch: '법인계좌' },
      { ts: '2026-11-06 10:02', desc: 'SK텔레콤 통신요금', out: 88000, in: 0, ch: '법인카드' },
      { ts: '2026-11-07 18:31', desc: 'GS칼텍스 주유소', out: 85000, in: 0, ch: '법인카드' },
      { ts: '2026-11-09 19:44', desc: '한우명가 역삼점', out: 240000, in: 0, ch: '법인카드' },
      { ts: '2026-11-10 09:00', desc: '11월 급여 - 김서연', out: 2400000, in: 0, ch: '법인계좌' },
      { ts: '2026-11-11 15:10', desc: '국민건강보험 4대보험료', out: 268000, in: 0, ch: '법인계좌' },
      { ts: '2026-11-13 16:22', desc: '롯데백화점 선물세트', out: 180000, in: 0, ch: '법인카드' },
      { ts: '2026-11-14 08:47', desc: '스타벅스 강남2호점', out: 4800, in: 0, ch: '법인카드' },
      { ts: '2026-11-15 12:03', desc: 'GS25 역삼점', out: 3200, in: 0, ch: '법인카드' },
      { ts: '2026-11-17 13:36', desc: '한국전력 전기요금', out: 142000, in: 0, ch: '법인계좌' },
      { ts: '2026-11-18 10:15', desc: '(주)빌딩플러스 월세', out: 1200000, in: 0, ch: '법인계좌' },
      { ts: '2026-11-19 22:08', desc: '카카오T 택시', out: 18400, in: 0, ch: '법인카드' },
      { ts: '2026-11-20 07:30', desc: 'Adobe Systems 구독', out: 66000, in: 0, ch: '법인카드' },
      { ts: '2026-11-21 14:52', desc: '알파문구 사무용품', out: 34500, in: 0, ch: '법인카드' },
      { ts: '2026-11-22 11:19', desc: '오토오아시스 엔진오일 교환', out: 320000, in: 0, ch: '법인카드' },
      { ts: '2026-11-23 23:59', desc: '하나은행 수수료', out: 5000, in: 0, ch: '법인계좌' },
      { ts: '2026-11-24 16:40', desc: '김민수 입금', out: 0, in: 500000, ch: '법인계좌' },
      { ts: '2026-11-26 09:25', desc: 'KT 대표 휴대폰 요금', out: 55000, in: 0, ch: '법인카드' }
    ]
  }
};

/* ── 3. 자동분류 규칙 (모드별) ──────────────────────────────────
 * 확실한 것만 자동. 애매한 것은 반드시 사장님 확인 카드로.
 * 위에서부터 먼저 맞는 규칙을 적용합니다.
 */
const RULES = {
  /* 개인사업자 — 가지급금·상여처분 개념을 쓰지 않습니다.
     축: 사업용인가 / 가사경비(생활비)인가 + 부가세 공제 여부 + 증빙 */
  personal: [
    { id: 'sales',     dir: 'in', re: /스마트스토어|쿠팡 판매|쿠팡\(주\)|정산|판매대금|세금계산서|매출/,
      code: '401', vat: 'sales', evidence: '플랫폼 정산내역', memo: '부가세 신고 시 매출로 잡힘' },
    { id: 'ad-overseas', re: /인스타|메타|Meta|페이스북/,
      code: '833', vat: 'none', evidence: '해외결제 영수증', memo: '국외 결제 — 매입세액 없음' },
    { id: 'ad',        re: /네이버|검색광고|쿠팡 애즈|애즈|광고/,
      code: '833', vat: 'deduct', evidence: '세금계산서(전자)', memo: '매입세액 공제' },
    { id: 'delivery',  re: /택배|대한통운|한진|로젠|경동|물류|화물|운송|퀵/,
      code: '823', vat: 'deduct', evidence: '카드전표', memo: '택배·화물·배송 — 매입세액 공제', group: '물류·운반비' },
    { id: 'utility',   re: /한전|한국전력|전기요금|도시가스|가스|수도요금|상하수도|수도/,
      code: '834', vat: 'deduct', evidence: '세금계산서(전자)', memo: '전기·가스·수도 — 매입세액 공제', group: '세금·공과금' },
    { id: 'tax',       re: /국세|지방세|부가세|원천세|세무서|구청|주민세|재산세|자동차세/,
      code: '835', vat: 'none', evidence: '납부확인서·고지서', memo: '면세·공과금 — 예수금 정산 여부 세무사 확인', group: '세금·공과금' },
    { id: 'packing',   re: /포장재|박스|완충재/,
      code: '828', vat: 'deduct', evidence: '카드전표', memo: '매입세액 공제' },
    { id: 'purchase',  re: /사입|원단|도매|매입/,
      code: '451', vat: 'deduct', evidence: '세금계산서 또는 현금영수증', memo: '매입세액 공제' },
    { id: 'vehicle',   re: /주유|정비|엔진오일|타이어/, q: 'vehicle' },
    { id: 'tuition',   re: /학원|논술|교육비/, q: 'tuition' },
    { id: 'living',    re: /이마트|마트|약국|병원|홈플러스|코스트코/, q: 'living' },
    { id: 'meal',      re: /한우|식당|고기|레스토랑|횟집|갈비/, q: 'meal' },
    { id: 'phone',     re: /통신|SKT|SK텔레콤|KT|LGU|휴대폰/, q: 'phone' },
    { id: 'health',    re: /건강보험|국민연금|4대보험/, q: 'health' },
    { id: 'rent',      re: /월세|임대|임차/, q: 'rent' },
    { id: 'coffee',    re: /스타벅스|카페|커피/, q: 'coffee' },
    { id: 'supplies',  re: /사무용품|다이소|문구/,
      code: '837', vat: 'deduct', evidence: '카드전표', memo: '매입세액 공제' },
    { id: 'fee',       re: /수수료/,
      code: '841', vat: 'none', evidence: '은행 거래내역', memo: '면세' },
    { id: 'incoming',  dir: 'in', re: /./, q: 'incoming' },
    { id: 'unknown',   re: /./, q: 'unknown' }
  ],

  /* 법인사업자 — 대표자 인출(급여/가수금/가지급금), 접대비 vs 복리후생, 업무용 승용차 */
  corporate: [
    { id: 'sales',     dir: 'in', re: /세금계산서|매출\s*대금|매출입금|판매대금|정산금/,
      code: '401', vat: 'sales', evidence: '세금계산서 발행분', memo: '부가세 신고 시 매출세액' },
    { id: 'salary',    re: /급여/,
      code: '801', vat: 'none', evidence: '급여대장', memo: '원천세 신고·납부 확인 필요' },
    { id: 'insurance', re: /4대보험|건강보험|국민연금|고용보험|산재보험/,
      code: '851', vat: 'none', evidence: '보험료 납부확인서', memo: '회사 부담분' },
    { id: 'ad',        re: /네이버|검색광고|광고|메타|구글애즈/,
      code: '833', vat: 'deduct', evidence: '세금계산서(전자)', memo: '매입세액 공제' },
    { id: 'logistics', re: /택배|대한통운|한진|로젠|경동|물류|화물|운송|퀵/,
      code: '823', vat: 'deduct', evidence: '세금계산서(전자)·카드전표', memo: '택배·화물·배송 — 매입세액 공제', group: '물류·운반비' },
    { id: 'telecom',   re: /통신|SKT|SK텔레콤|KT|LGU|유플러스|휴대폰|인터넷/,
      code: '815', vat: 'deduct', evidence: '세금계산서(전자)', memo: '업무용 회선' },
    { id: 'vehicle',   re: /주유|주유소|정비|엔진오일|타이어|세차|주차/, q: 'vehicle' },
    { id: 'meal',      re: /한우|식당|고기|레스토랑|횟집|갈비/, q: 'meal' },
    { id: 'gift',      re: /백화점|선물|상품권/, q: 'gift' },
    { id: 'coffee',    re: /스타벅스|카페|커피|투썸|메가커피/, q: 'coffee' },
    { id: 'store',     re: /GS25|CU|편의점|세븐일레븐/, q: 'store' },
    { id: 'utility',   re: /한전|한국전력|전기요금|도시가스|가스|수도요금|상하수도|수도/,
      code: '834', vat: 'deduct', evidence: '세금계산서(전자)', memo: '전기·가스·수도 — 매입세액 공제', group: '세금·공과금' },
    { id: 'tax',       re: /국세|지방세|부가세|원천세|세무서|구청|주민세|재산세|자동차세/,
      code: '835', vat: 'none', evidence: '납부확인서·고지서', memo: '면세·공과금 — 예수금 정산 여부 세무사 확인', group: '세금·공과금' },
    { id: 'rent',      re: /월세|임대|임차/,
      code: '826', vat: 'deduct', evidence: '세금계산서 또는 계약서', memo: '매입세액 공제(사업자 임대인)' },
    { id: 'taxi',      re: /택시|카카오T/,
      code: '814', vat: 'deduct', evidence: '카드전표', memo: '매입세액 공제' },
    { id: 'software',  re: /Adobe|구독|소프트웨어|클라우드|노션|줌/,
      code: '841', vat: 'none', evidence: '해외결제 영수증', memo: '국외 결제 — 매입세액 없음' },
    { id: 'supplies',  re: /문구|사무용품/,
      code: '837', vat: 'deduct', evidence: '카드전표', memo: '매입세액 공제' },
    { id: 'fee',       re: /수수료/,
      code: '841', vat: 'none', evidence: '은행 거래내역', memo: '면세' },
    { id: 'owner',     re: /박정우|대표.*이체|개인계좌/, q: 'owner-transfer' },
    { id: 'incoming',  dir: 'in', re: /./, q: 'incoming-unknown' }
  ]
};

/* ── 4. 사장님 확인 질문 (회계 용어 없이, 모드별) ─────────────── */
/* 선택지: code(계정) · vat(sales|deduct|deductHalf|non|none|excluded)
 *         bucket(revenue|expense|excluded) · evidence · risks[{level,text}] */
const QUESTIONS = {
  personal: {
    vehicle: {
      kind: 'risk', tag: '차량',
      title: '차량 유지비',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.total)}. 이 차는 사업에 쓰는 차인가요?`,
      why: '승용차는 경비로는 인정되지만 부가세는 돌려받지 못합니다. 화물차·경차는 부가세까지 공제됩니다.',
      options: [
        { id: 'sedan', label: '사업용 승용차', bucket: 'expense', hint: '경비 인정 · 부가세 공제 안 됨', code: '822', vat: 'non', evidence: '카드전표', risks: [{ level: 'warn', text: '부가세 불공제' }] },
        { id: 'truck', label: '화물차·경차', bucket: 'expense', hint: '경비 + 부가세 공제', code: '822', vat: 'deduct', evidence: '카드전표', risks: [] },
        { id: 'private', label: '집에서 쓰는 차', bucket: 'excluded', hint: '생활비 — 경비에서 제외', code: 'X', vat: 'excluded', evidence: '—', risks: [] }
      ]
    },
    living: {
      kind: 'check', tag: '생활비 의심',
      title: '마트 결제',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.total)}. 사업에 쓰는 물건인가요, 집에서 쓰는 생활비인가요?`,
      why: '사업 통장으로 결제해도 집에서 쓰는 물건은 경비로 못 넣습니다. 섞여 있으면 나중에 소득이 부풀려집니다.',
      options: [
        { id: 'supplies', label: '사업용 소품·포장', bucket: 'expense', hint: '소모품비로 경비 처리', code: '828', vat: 'deduct', evidence: '카드전표', risks: [] },
        { id: 'staff', label: '사무실 간식·비품', bucket: 'expense', hint: '복리후생비', code: '811', vat: 'deduct', evidence: '카드전표', risks: [] },
        { id: 'private', label: '집 생활비', bucket: 'excluded', hint: '가사경비 — 경비에서 제외', code: 'X', vat: 'excluded', evidence: '—', risks: [] }
      ]
    },
    meal: {
      kind: 'risk', tag: '식사',
      title: '식당 결제',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.total)}. 누구와 드신 자리인가요?`,
      why: '거래처·협력사와의 식사는 접대비(연간 한도 있음), 가족·혼자 먹은 밥은 생활비로 경비에서 빠집니다.',
      options: [
        { id: 'client', label: '거래처·협력사 식사', bucket: 'expense', hint: '접대비 — 연간 한도 적용', code: '813', vat: 'deduct', evidence: '카드전표 + 상대방', risks: [{ level: 'warn', text: '접대비 한도' }] },
        { id: 'staff', label: '직원과 식사', bucket: 'expense', hint: '복리후생비', code: '811', vat: 'deduct', evidence: '카드전표 + 참석자', risks: [] },
        { id: 'private', label: '가족·혼자 먹은 밥', bucket: 'excluded', hint: '생활비 — 경비에서 제외', code: 'X', vat: 'excluded', evidence: '—', risks: [] }
      ]
    },
    phone: {
      kind: 'risk', tag: '통신',
      title: '휴대폰 요금',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.total)}. 이 번호는 사업 전용인가요?`,
      why: '개인 명의 휴대폰은 부가세를 50%만 돌려받습니다. 사업 전용으로 따로 쓰면 전액 공제됩니다.',
      options: [
        { id: 'only', label: '사업 전용 번호', bucket: 'expense', hint: '부가세 전액 공제', code: '815', vat: 'deduct', evidence: '세금계산서(전자)', risks: [] },
        { id: 'mixed', label: '개인·사업 겸용', bucket: 'expense', hint: '부가세 50%만 공제', code: '815', vat: 'deductHalf', evidence: '세금계산서(전자)', risks: [{ level: 'warn', text: '부가세 50% 공제' }] },
        { id: 'private', label: '개인 전용', bucket: 'excluded', hint: '생활비 — 경비에서 제외', code: 'X', vat: 'excluded', evidence: '—', risks: [] }
      ]
    },
    tuition: {
      kind: 'check', tag: '생활비 의심',
      title: '교육비',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.total)}. 사업과 관련된 비용인가요?`,
      why: '자녀 학원비는 대표적인 가사경비입니다. 사업 통장에서 나갔다고 경비가 되지는 않습니다.',
      options: [
        { id: 'private', label: '자녀·가족 학원비', bucket: 'excluded', hint: '가사경비 — 경비에서 제외', code: 'X', vat: 'excluded', evidence: '—', risks: [] },
        { id: 'staff', label: '직원 교육비', bucket: 'expense', hint: '복리후생비', code: '811', vat: 'deduct', evidence: '카드전표 + 대상자', risks: [] }
      ]
    },
    health: {
      kind: 'check', tag: '보험료',
      title: '건강보험료',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.total)}. 사업장으로 낸 보험료인가요?`,
      why: '지역가입자로 개인이 낸 건강보험료는 사업 경비가 아닙니다. 사업장 가입자 회사 부담분만 경비입니다.',
      options: [
        { id: 'private', label: '지역가입자 개인 부담', bucket: 'excluded', hint: '경비 아님 — 소득공제로 처리', code: 'X', vat: 'excluded', evidence: '—', risks: [] },
        { id: 'workplace', label: '사업장 보험료', bucket: 'expense', hint: '보험료로 경비 처리', code: '851', vat: 'none', evidence: '보험료 납부확인서', risks: [] }
      ]
    },
    rent: {
      kind: 'risk', tag: '임차료',
      title: '사무실 월세',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.total)}. 임대인에게서 세금계산서를 받았나요?`,
      why: '세금계산서가 없으면 경비는 인정되지만 부가세는 돌려받지 못합니다. 계약서·계좌이체 내역은 꼭 보관하세요.',
      options: [
        { id: 'invoice', label: '세금계산서 받음', bucket: 'expense', hint: '경비 + 부가세 공제', code: '826', vat: 'deduct', evidence: '세금계산서', risks: [] },
        { id: 'none', label: '세금계산서 없음', bucket: 'expense', hint: '경비만 인정 · 부가세 공제 없음', code: '826', vat: 'none', evidence: '계약서 + 이체내역', risks: [{ level: 'warn', text: '부가세 불공제' }] },
        { id: 'private', label: '집 월세', bucket: 'excluded', hint: '생활비 — 경비에서 제외', code: 'X', vat: 'excluded', evidence: '—', risks: [] }
      ]
    },
    coffee: {
      kind: 'check', tag: '소액',
      title: '카페 소액 결제',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.total)}. 어떤 자리였나요?`,
      why: '금액이 작아도 사업과 상관없는 자리면 경비에서 빼야 합니다. 3만 원 이하 소액은 증빙 부담이 적습니다.',
      options: [
        { id: 'client', label: '거래처·협력사 미팅', bucket: 'expense', hint: '접대비', code: '813', vat: 'deduct', evidence: '카드전표', risks: [{ level: 'warn', text: '접대비 한도' }] },
        { id: 'staff', label: '작업 중 커피', bucket: 'expense', hint: '복리후생비', code: '811', vat: 'deduct', evidence: '카드전표', risks: [] },
        { id: 'private', label: '개인 커피', bucket: 'excluded', hint: '생활비 — 경비에서 제외', code: 'X', vat: 'excluded', evidence: '—', risks: [] }
      ]
    },
    incoming: {
      kind: 'risk', tag: '입금',
      title: '입금 성격 확인',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.in)}이 들어왔어요. 이 돈은 무엇인가요?`,
      why: '판매 대금인데 신고가 안 되면 나중에 부가세·소득세 문제가 됩니다. 내 돈을 옮겼거나 돌려받은 돈이라면 수입이 아닙니다.',
      dense: true,
      options: [
        { id: 'sales', label: '거래처 매출 입금', bucket: 'revenue', hint: '매출·세금계산서 확인', code: '401', vat: 'sales', evidence: '세금계산서·정산내역', risks: [{ level: 'warn', text: '증빙 확인' }] },
        { id: 'receivable', label: '외상매출금 회수', bucket: 'excluded', hint: '이미 판 매출 대금 — 수입 아님', code: '108', vat: 'none', evidence: '세금계산서·거래처 대사', risks: [] },
        { id: 'personal', label: '대표 개인 자금 투입', bucket: 'excluded', hint: '내 돈을 넣음 — 수입 아님', code: 'X', vat: 'excluded', evidence: '이체 내역', risks: [] },
        { id: 'refund', label: '부가세·국세 환급', bucket: 'excluded', hint: '낸 세금 돌려받음 — 수입 아님', code: '135', vat: 'none', evidence: '환급 통지', risks: [] },
        { id: 'interest', label: '이자·기타 수입', bucket: 'revenue', hint: '이자수익 — 부가세 없음', code: '901', vat: 'none', evidence: '이자 계산서', risks: [] }
      ]
    },
    unknown: {
      kind: 'check', tag: '미분류',
      title: '분류가 안 된 거래',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.total)}. 어떤 성격의 지출인가요?`,
      why: '실무에서 자주 쓰는 보기입니다. 가장 가까운 것을 고르면 계정이 잡히고, 애매하면 기타·세무사 확인으로 남깁니다.',
      dense: true,
      options: [
        { id: 'purchase', label: '거래처 매입 · 원재료', bucket: 'expense', hint: '상품매입·원가로 경비 처리', code: '451', vat: 'deduct', evidence: '세금계산서·현금영수증', risks: [] },
        { id: 'logistics', label: '물류 · 운반비', bucket: 'expense', hint: '택배·화물·배송', code: '823', vat: 'deduct', evidence: '세금계산서·카드전표', risks: [] },
        { id: 'tax', label: '세금 · 공과금', bucket: 'expense', hint: '세금과공과·수도광열비 — 한전·가스·국세·지방세·4대보험', code: '835', vat: 'none', evidence: '납부확인서·고지서', risks: [] },
        { id: 'supplies', label: '사무용품 · 소모품', bucket: 'expense', hint: '소모품비 — 사무용품·포장·비품', code: '828', vat: 'deduct', evidence: '카드전표', risks: [] },
        { id: 'staff', label: '직원 복지 · 식비', bucket: 'expense', hint: '복리후생비 — 직원 간식·회식', code: '811', vat: 'deduct', evidence: '카드전표 + 참석자', risks: [] },
        { id: 'labor', label: '급여 · 인건비', bucket: 'expense', hint: '직원 급여 · 인건비(원천세 확인)', code: '801', vat: 'none', evidence: '급여대장·원천세 신고내역', risks: [{ level: 'warn', text: '원천세 신고' }] },
        { id: 'client', label: '거래처 접대', bucket: 'expense', hint: '접대비 — 연간 한도 적용', code: '813', vat: 'deduct', evidence: '카드전표 + 거래처', risks: [{ level: 'warn', text: '접대비 한도' }] },
        { id: 'vehicle', label: '차량 · 유류 · 여비', bucket: 'expense', hint: '차량유지비·여비교통비 — 승용차는 부가세 불공제', code: '822', vat: 'non', evidence: '카드전표', risks: [{ level: 'warn', text: '부가세 불공제' }] },
        { id: 'rentfee', label: '임차 · 통신 · 수수료', bucket: 'expense', hint: '지급임차료·지급수수료·통신비', code: '841', vat: 'none', evidence: '세금계산서·계약서', risks: [] },
        { id: 'private', label: '사업 무관 가사경비', bucket: 'excluded', hint: '경비 제외 — 생활비', code: 'X', vat: 'excluded', evidence: '—', risks: [] },
        { id: 'etc', label: '기타 · 세무사 확인', bucket: 'expense', hint: '미확인(999)으로 남김', code: '999', vat: 'none', evidence: '—', risks: [{ level: 'warn', text: '세무사 확인' }] }
      ]
    }
  },

  corporate: {
    'owner-transfer': {
      kind: 'risk', tag: '대표자 인출',
      title: '대표자 계좌로 이체',
      ask: t => `대표자(${SAMPLES.corporate.owner}) 계좌로 ${won(t.out)}이 이체됐어요. 이 돈은 어떤 성격인가요?`,
      why: '돈의 성격에 따라 세금이 완전히 달라집니다. 그냥 인출로 두면 회사가 대표에게 빌려준 돈(가지급금)으로 잡혀, 인정이자·소득 문제가 생길 수 있어요.',
      options: [
        { id: 'salary', label: '대표 급여·상여', bucket: 'expense', hint: '회사 비용 인정 · 원천세 신고 필요', code: '801', vat: 'none', evidence: '급여대장', risks: [{ level: 'warn', text: '원천세 신고' }] },
        { id: 'repay', label: '빌려준 돈 돌려받음', bucket: 'expense', hint: '가수금 상환 — 비용 아님', code: '254', vat: 'none', evidence: '차입금 상환 내역', risks: [] },
        { id: 'draw', label: '일단 임시로 인출', bucket: 'expense', hint: '가지급금 — 세무사 확인 필요', code: '134', vat: 'none', evidence: '인출 내역', risks: [{ level: 'danger', text: '가지급금 인정이자' }] }
      ]
    },
    vehicle: {
      kind: 'risk', tag: '차량',
      title: '차량 유지비',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.total)}. 이 차는 업무용 승용차인가요?`,
      why: '승용차는 부가세를 돌려받지 못하고, 업무용 승용차 운행기록을 따로 남겨야 합니다. 화물차·경차는 다릅니다.',
      options: [
        { id: 'sedan', label: '승용차 (2,000cc)', bucket: 'expense', hint: '부가세 공제 안 됨 · 운행기록 필요', code: '822', vat: 'non', evidence: '카드전표', risks: [{ level: 'warn', text: '부가세 불공제' }, { level: 'warn', text: '운행기록 필요' }] },
        { id: 'truck', label: '화물차·경차', bucket: 'expense', hint: '부가세 공제 가능', code: '822', vat: 'deduct', evidence: '카드전표', risks: [] },
        { id: 'private', label: '개인용도로 씀', bucket: 'expense', hint: '회사 비용 아님 — 가지급금', code: '134', vat: 'non', evidence: '카드전표', risks: [{ level: 'danger', text: '가지급금' }] }
      ]
    },
    meal: {
      kind: 'risk', tag: '식사',
      title: '식당 결제',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.total)}. 누구와 드신 자리인가요?`,
      why: '거래처 접대는 접대비(연간 한도), 직원 회식은 복리후생비로 비용 처리 방식이 다릅니다.',
      options: [
        { id: 'client', label: '거래처 접대', bucket: 'expense', hint: '접대비 — 연간 한도 적용', code: '813', vat: 'deduct', evidence: '카드전표 + 거래처', risks: [{ level: 'warn', text: '접대비 한도' }] },
        { id: 'staff', label: '직원 회식', bucket: 'expense', hint: '복리후생비 — 한도 없음', code: '811', vat: 'deduct', evidence: '카드전표 + 참석자', risks: [] },
        { id: 'private', label: '대표 개인 식사', bucket: 'expense', hint: '회사 비용 아님 — 가지급금', code: '134', vat: 'non', evidence: '카드전표', risks: [{ level: 'danger', text: '가지급금' }] }
      ]
    },
    gift: {
      kind: 'risk', tag: '선물',
      title: '선물 구입',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.total)}. 누구에게 주는 선물인가요?`,
      why: '거래처 선물은 접대비, 직원 선물은 복리후생비입니다. 접대비는 받은 곳을 적어두어야 인정됩니다.',
      options: [
        { id: 'client', label: '거래처 선물', bucket: 'expense', hint: '접대비 — 받은 곳 기록 필요', code: '813', vat: 'deduct', evidence: '카드전표 + 수령처', risks: [{ level: 'warn', text: '거래처 명시' }] },
        { id: 'staff', label: '직원 선물·명절', bucket: 'expense', hint: '복리후생비', code: '811', vat: 'deduct', evidence: '카드전표 + 인원', risks: [] },
        { id: 'private', label: '대표 개인 사용', bucket: 'expense', hint: '회사 비용 아님 — 가지급금', code: '134', vat: 'non', evidence: '카드전표', risks: [{ level: 'danger', text: '가지급금' }] }
      ]
    },
    coffee: {
      kind: 'check', tag: '소액',
      title: '카페 소액 결제',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.total)}. 어떤 자리였나요?`,
      why: '금액은 작아도 성격에 따라 과목이 갈립니다. 3만 원 이하 소액은 증빙 부담이 적습니다.',
      options: [
        { id: 'staff', label: '직원 커피·간식', bucket: 'expense', hint: '복리후생비', code: '811', vat: 'deduct', evidence: '카드전표', risks: [] },
        { id: 'client', label: '거래처 미팅', bucket: 'expense', hint: '접대비', code: '813', vat: 'deduct', evidence: '카드전표', risks: [{ level: 'warn', text: '접대비 한도' }] },
        { id: 'private', label: '대표 개인 사용', bucket: 'expense', hint: '가지급금', code: '134', vat: 'non', evidence: '카드전표', risks: [{ level: 'danger', text: '가지급금' }] }
      ]
    },
    store: {
      kind: 'check', tag: '소액',
      title: '편의점 소액 결제',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.total)}. 무엇을 사셨나요?`,
      why: '3만 원 이하 소액은 영수증만 있으면 되지만, 사무용품과 간식은 과목이 다릅니다.',
      options: [
        { id: 'supplies', label: '사무용품', bucket: 'expense', hint: '사무용품비', code: '837', vat: 'deduct', evidence: '카드전표', risks: [] },
        { id: 'staff', label: '직원 간식', bucket: 'expense', hint: '복리후생비', code: '811', vat: 'deduct', evidence: '카드전표', risks: [] },
        { id: 'private', label: '대표 개인 사용', bucket: 'expense', hint: '가지급금', code: '134', vat: 'non', evidence: '카드전표', risks: [{ level: 'danger', text: '가지급금' }] }
      ]
    },
    'incoming-unknown': {
      kind: 'risk', tag: '입금',
      title: '입금 성격 확인',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.in)}이 들어왔어요. 이 돈은 무엇인가요?`,
      why: '매출인데 세금계산서를 안 끊었으면 나중에 부가세·법인세 문제가 됩니다. 빌려준 돈을 돌려받았거나 대표가 넣은 돈이라면 매출이 아닙니다.',
      dense: true,
      options: [
        { id: 'sales', label: '거래처 매출 입금', bucket: 'revenue', hint: '매출·세금계산서 확인', code: '401', vat: 'sales', evidence: '세금계산서(확인 필요)', risks: [{ level: 'warn', text: '세금계산서 미발행 확인' }] },
        { id: 'receivable', label: '외상매출금 회수', bucket: 'expense', hint: '이미 판 매출 대금 — 매출 아님', code: '108', vat: 'none', evidence: '세금계산서·거래처 대사', risks: [] },
        { id: 'deposit', label: '대표자 입금 (가수금)', bucket: 'expense', hint: '대표가 넣은 돈 — 돌려줄 돈', code: '254', vat: 'none', evidence: '이체 내역', risks: [] },
        { id: 'recover', label: '빌려준 돈 회수 (가지급금)', bucket: 'expense', hint: '가지급금 회수 — 매출 아님', code: '134', vat: 'none', evidence: '대여·회수 내역', risks: [] },
        { id: 'refund', label: '부가세·국세 환급', bucket: 'expense', hint: '낸 세금 돌려받음 — 매출 아님', code: '135', vat: 'none', evidence: '환급 통지', risks: [] },
        { id: 'interest', label: '이자·기타 수입', bucket: 'revenue', hint: '이자수익 — 부가세 없음', code: '901', vat: 'none', evidence: '이자 계산서', risks: [] }
      ]
    },
    unknown: {
      kind: 'check', tag: '미분류',
      title: '분류가 안 된 거래',
      ask: t => `${cleanMerchant(t.desc)} ${won(t.total)}. 어떤 성격의 지출인가요?`,
      why: '실무에서 자주 쓰는 보기입니다. 가장 가까운 것을 고르면 계정이 잡히고, 애매하면 기타·세무사 확인으로 남깁니다.',
      dense: true,
      options: [
        { id: 'purchase', label: '거래처 매입 · 원재료', bucket: 'expense', hint: '원재료·상품매입으로 경비 처리', code: '451', vat: 'deduct', evidence: '세금계산서·현금영수증', risks: [] },
        { id: 'logistics', label: '물류 · 운반비', bucket: 'expense', hint: '택배·화물·배송', code: '823', vat: 'deduct', evidence: '세금계산서·카드전표', risks: [] },
        { id: 'tax', label: '세금 · 공과금', bucket: 'expense', hint: '세금과공과·수도광열비 — 한전·가스·국세·지방세·4대보험', code: '835', vat: 'none', evidence: '납부확인서·고지서', risks: [] },
        { id: 'supplies', label: '사무용품 · 소모품', bucket: 'expense', hint: '소모품비 — 사무용품·포장·비품', code: '828', vat: 'deduct', evidence: '카드전표', risks: [] },
        { id: 'staff', label: '직원 복지 · 식비', bucket: 'expense', hint: '복리후생비 — 직원 간식·회식', code: '811', vat: 'deduct', evidence: '카드전표 + 참석자', risks: [] },
        { id: 'labor', label: '급여 · 인건비', bucket: 'expense', hint: '급여 · 상여 · 인건비(원천세 확인)', code: '801', vat: 'none', evidence: '급여대장·원천세 신고내역', risks: [{ level: 'warn', text: '원천세 신고' }] },
        { id: 'client', label: '거래처 접대', bucket: 'expense', hint: '접대비 — 연간 한도 적용', code: '813', vat: 'deduct', evidence: '카드전표 + 거래처', risks: [{ level: 'warn', text: '접대비 한도' }] },
        { id: 'vehicle', label: '차량 · 유류 · 여비', bucket: 'expense', hint: '차량유지비·여비교통비 — 승용차는 부가세 불공제', code: '822', vat: 'non', evidence: '카드전표', risks: [{ level: 'warn', text: '부가세 불공제' }] },
        { id: 'rentfee', label: '임차 · 통신 · 수수료', bucket: 'expense', hint: '지급임차료·지급수수료·통신비', code: '841', vat: 'none', evidence: '세금계산서·계약서', risks: [] },
        { id: 'owner', label: '가지급금 · 대표자 정산', bucket: 'expense', hint: '대표 개인 사용 — 세무사 확인 필요', code: '134', vat: 'none', evidence: '인출·사용 내역', risks: [{ level: 'danger', text: '가지급금 인정이자' }] },
        { id: 'etc', label: '기타 · 세무사 확인', bucket: 'expense', hint: '미확인(999)으로 남김', code: '999', vat: 'none', evidence: '—', risks: [{ level: 'warn', text: '세무사 확인' }] }
      ]
    }
  }
};

/* ── 5. 절감 계산 기본값 (모드별로 계산식 자체가 다름) ─────────── */
const FEE_DEFAULTS = {
  personal: { monthly: 10, settlement: 30, agency: 45 },   // 월 기장 / 종소세 조정 / 신고대리
  corporate: { monthly: 15, settlement: 80, markup: 0.2 }  // 월 기장 / 법인세 결산조정 / 가산 20%
};

/* ── 6. 도우미 ──────────────────────────────────────────────── */
function won(n) {
  const v = Math.round(Number(n) || 0);
  return v.toLocaleString('ko-KR') + '원';
}
function manwon(n) {
  const v = Math.round(Number(n) || 0);
  if (Math.abs(v) >= 10000) {
    const m = Math.round(v / 1000) / 10;            // 만원 단위, 소수 1자리
    return (Number.isInteger(m) ? m.toLocaleString('ko-KR') : m.toFixed(1)) + '만원';
  }
  return v.toLocaleString('ko-KR') + '원';
}
function cleanMerchant(desc) {
  return String(desc || '').replace(/\s+/g, ' ').trim();
}
function vatSplit(total) {
  const t = Math.round(Number(total) || 0);
  const vat = Math.round(t / 11);
  return { supply: t - vat, vat, total: t };
}

/* ══════════════════════════════════════════════════════════════
 * 7. 매입·매출 카테고리 — 개인·법인 완전 분리
 *   개인: '사입·포장·플랫폼 수수료' 같은 셀러 언어, 가사경비 축
 *   법인: '원재료·외주가공·운반·접대' 같은 제조/도소매 언어, 대표자 축
 *   카테고리 → 계정과목 코드로 이어져 분개장·간편장부와 같은 기준을 씁니다.
 * ══════════════════════════════════════════════════════════════ */
const BIZ_CATEGORIES = {
  personal: {
    sales: [
      { key: 'p_sales_goods',  label: '매출 · 상품·잡화',      acct: '401', vat: 'sales', note: '플랫폼 정산·소매 판매' },
      { key: 'p_sales_whole',  label: '매출 · 단체·도매 납품', acct: '401', vat: 'sales', note: '사업자 거래처 납품' },
      { key: 'p_sales_etc',    label: '매출 · 기타',           acct: '401', vat: 'sales', note: '분류 확인 필요' }
    ],
    purchase: [
      { key: 'p_buy_goods',    label: '상품 사입',              acct: '451', vat: 'deduct', note: '매입세액 공제' },
      { key: 'p_packing',      label: '포장·부자재',            acct: '828', vat: 'deduct', note: '매입세액 공제' },
      { key: 'p_ad',           label: '광고선전비',             acct: '833', vat: 'deduct', note: '국내 광고 · 매입세액 공제' },
      { key: 'p_ad_overseas',  label: '광고선전비 (해외결제)',  acct: '833', vat: 'none',   note: '매입세액 없음' },
      { key: 'p_platform',     label: '플랫폼 판매수수료',      acct: '841', vat: 'deduct', note: '스마트스토어·쿠팡 수수료' },
      { key: 'p_delivery',     label: '배송·택배',              acct: '823', vat: 'deduct', note: '매입세액 공제' },
      { key: 'p_rent',         label: '임차료',                 acct: '826', vat: 'deduct', note: '사업자 임대인 세금계산서' },
      { key: 'p_telecom',      label: '통신비',                 acct: '815', vat: 'deduct', note: '사업용 회선' },
      { key: 'p_vehicle',      label: '차량유지비',             acct: '822', vat: 'non',    note: '승용차 · 부가세 불공제' },
      { key: 'p_office',       label: '사무용품·소모품',        acct: '837', vat: 'deduct', note: '매입세액 공제' },
      { key: 'p_meal',         label: '접대비',                 acct: '813', vat: 'deduct', note: '연간 한도 적용' },
      { key: 'p_welfare',      label: '복리후생비',             acct: '811', vat: 'deduct', note: '직원 간식·복지' },
      { key: 'p_utility',      label: '수도광열비',             acct: '834', vat: 'deduct', note: '매입세액 공제' },
      { key: 'p_insurance',    label: '보험료',                 acct: '851', vat: 'none',   note: '면세' },
      { key: 'p_tax',          label: '세금과공과',             acct: '835', vat: 'none',   note: '면세·공과금' },
      { key: 'p_fee',          label: '지급수수료',             acct: '841', vat: 'none',   note: '은행·기타 수수료' },
      { key: 'p_other',        label: '기타 매입 (확인 필요)',  acct: '999', vat: 'none',   note: '카테고리를 지정하세요' }
    ]
  },
  corporate: {
    sales: [
      { key: 'c_sales_goods',   label: '매출 · 제품·상품',   acct: '401', vat: 'sales', note: '플랫폼·거래처 판매' },
      { key: 'c_sales_service', label: '매출 · 용역·인쇄물', acct: '401', vat: 'sales', note: '납품·도급' },
      { key: 'c_sales_etc',     label: '매출 · 기타',        acct: '401', vat: 'sales', note: '분류 확인 필요' }
    ],
    purchase: [
      { key: 'c_raw',          label: '원재료 매입',            acct: '451', vat: 'deduct', note: '매입세액 공제' },
      { key: 'c_goods',        label: '상품 매입',              acct: '451', vat: 'deduct', note: '매입세액 공제' },
      { key: 'c_outsourcing',  label: '외주가공비',             acct: '841', vat: 'deduct', note: '매입세액 공제' },
      { key: 'c_freight',      label: '운반비',                 acct: '823', vat: 'deduct', note: '매입세액 공제' },
      { key: 'c_ad',           label: '광고선전비',             acct: '833', vat: 'deduct', note: '매입세액 공제' },
      { key: 'c_rent',         label: '임차료',                 acct: '826', vat: 'deduct', note: '사업자 임대인 세금계산서' },
      { key: 'c_telecom',      label: '통신비',                 acct: '815', vat: 'deduct', note: '업무용 회선' },
      { key: 'c_vehicle',      label: '차량유지비',             acct: '822', vat: 'non',    note: '업무용 승용차 · 불공제' },
      { key: 'c_meal',         label: '접대비',                 acct: '813', vat: 'deduct', note: '연간 한도 적용' },
      { key: 'c_gift',         label: '선물·접대비',            acct: '813', vat: 'deduct', note: '거래처 명시 필요' },
      { key: 'c_welfare',      label: '복리후생비',             acct: '811', vat: 'deduct', note: '직원 복지' },
      { key: 'c_supplies',     label: '사무용품비',             acct: '837', vat: 'deduct', note: '매입세액 공제' },
      { key: 'c_utility',      label: '수도광열비',             acct: '834', vat: 'deduct', note: '매입세액 공제' },
      { key: 'c_insurance',    label: '보험료',                 acct: '851', vat: 'none',   note: '4대보험·면세' },
      { key: 'c_tax',          label: '세금과공과',             acct: '835', vat: 'none',   note: '면세·공과금' },
      { key: 'c_fee',          label: '지급수수료',             acct: '841', vat: 'none',   note: '구독·수수료' },
      { key: 'c_other',        label: '기타 매입 (확인 필요)',  acct: '999', vat: 'none',   note: '카테고리를 지정하세요' }
    ]
  }
};

/* 카테고리 키 → 정의 (모드 안에서만 조회) */
function bizCatDef(mode, key) {
  const set = BIZ_CATEGORIES[mode];
  if (!set) return null;
  for (const dir of ['sales', 'purchase']) {
    const hit = set[dir].find(c => c.key === key);
    if (hit) return Object.assign({ dir }, hit);
  }
  return null;
}
function bizCatLabel(mode, key) {
  const d = bizCatDef(mode, key);
  return d ? d.label : '기타';
}

/* ── 8. 거래처·품목 키워드 자동 분류 (모드별, 위에서 먼저 맞는 규칙) ──
 * 확실한 키워드만 자동. 애매하면 '기타(확인 필요)'로 남기고 사용자가 드롭다운으로 고칩니다.
 */
const BIZ_RULES = {
  personal: {
    sales: [
      { re: /한빛상사|단체|납품|도매|도매상/, cat: 'p_sales_whole' },
      { re: /스마트스토어|쿠팡|오늘의집|정산|판매대금|현금영수증|소매|잡화/, cat: 'p_sales_goods' }
    ],
    purchase: [
      { re: /포장|박스|완충재/, cat: 'p_packing' },
      { re: /인스타|메타|페이스북|구글애즈|해외결제/, cat: 'p_ad_overseas' },
      { re: /수수료|스마트스토어|플랫폼/, cat: 'p_platform' },
      { re: /검색광고|광고|애즈/, cat: 'p_ad' },
      { re: /택배|대한통운|한진|로젠|경동|물류|화물|운송|퀵/, cat: 'p_delivery' },
      { re: /월세|임대|임차/, cat: 'p_rent' },
      { re: /통신|SK텔레콤|KT|LGU|인터넷|휴대폰/, cat: 'p_telecom' },
      { re: /주유|정비|엔진오일|타이어|주차|세차/, cat: 'p_vehicle' },
      { re: /문구|사무용품|다이소|소모품/, cat: 'p_office' },
      { re: /한우|식당|갈비|횟집|레스토랑|접대/, cat: 'p_meal' },
      { re: /간식|커피|복리후생|직원/, cat: 'p_welfare' },
      { re: /한전|한국전력|전기|수도|가스|광열/, cat: 'p_utility' },
      { re: /보험/, cat: 'p_insurance' },
      { re: /국세|지방세|부가세|원천세|4대보험|세금|공과|면허|등록/, cat: 'p_tax' },
      { re: /사입|원단|도매|원재료|부자재|상품/, cat: 'p_buy_goods' }
    ]
  },
  corporate: {
    sales: [
      { re: /한빛상사|대성물산|납품|용역|인쇄/, cat: 'c_sales_service' },
      { re: /쿠팡|스마트스토어|정산|판매|상품/, cat: 'c_sales_goods' }
    ],
    purchase: [
      { re: /용지|제지|원재료|잉크|필름|원단/, cat: 'c_raw' },
      { re: /외주|가공|디자인팩토리|제작/, cat: 'c_outsourcing' },
      { re: /백화점|선물|상품권/, cat: 'c_gift' },
      { re: /한우|식당|갈비|레스토랑|접대/, cat: 'c_meal' },
      { re: /택배|대한통운|한진|로젠|경동|운반|물류|화물|운송|퀵/, cat: 'c_freight' },
      { re: /검색광고|광고|애즈/, cat: 'c_ad' },
      { re: /월세|임대|임차/, cat: 'c_rent' },
      { re: /통신|SK텔레콤|KT|LGU|인터넷/, cat: 'c_telecom' },
      { re: /주유|정비|엔진오일|타이어|주차|세차/, cat: 'c_vehicle' },
      { re: /문구|사무용품/, cat: 'c_supplies' },
      { re: /한전|한국전력|전기|수도|가스|광열/, cat: 'c_utility' },
      { re: /보험/, cat: 'c_insurance' },
      { re: /수수료|구독|소프트웨어|Adobe/, cat: 'c_fee' },
      { re: /국세|지방세|부가세|원천세|4대보험|세금|공과/, cat: 'c_tax' },
      { re: /사입|도매|상품/, cat: 'c_goods' }
    ]
  }
};

function bizDefaultCat(mode, kind) {
  return kind === 'sales'
    ? (mode === 'corporate' ? 'c_sales_etc' : 'p_sales_etc')
    : (mode === 'corporate' ? 'c_other' : 'p_other');
}

function guessBizCat(mode, kind, partner, item) {
  const text = `${partner || ''} ${item || ''}`;
  const rules = (BIZ_RULES[mode] || {})[kind] || [];
  for (const r of rules) if (r.re.test(text)) return r.cat;
  return bizDefaultCat(mode, kind);
}

/* ── 9. 홈택스 3개월 샘플 (전자세금계산서 · 사업용 카드 · 현금영수증) ──
 * 합계금액 = 공급가액 + 세액. 날짜는 2026-09 ~ 2026-11.
 */
const BIZ_SAMPLES = {
  personal: {
    mode: 'personal',
    company: '민들레상회',
    owner: '박정우',
    period: '2026-09 ~ 2026-11',
    label: '가상 개인사업자 3개월 매입·매출',
    note: '온라인 셀러 · 플랫폼 정산 매출과 사입·광고·택배 매입',
    rows: [
      /* 2026-09 매출 */
      { d: '2026-09-02', k: 'sales', src: '전자세금계산서', p: '네이버 스마트스토어', i: '상품 판매 정산', supply: 3240000, vat: 324000 },
      { d: '2026-09-10', k: 'sales', src: '전자세금계산서', p: '쿠팡(주)', i: '판매대금 정산', supply: 2180000, vat: 218000 },
      { d: '2026-09-18', k: 'sales', src: '전자세금계산서', p: '(주)오늘의집', i: '입점 판매대금', supply: 1450000, vat: 145000 },
      { d: '2026-09-25', k: 'sales', src: '현금영수증', p: '현금영수증 매출(소비자)', i: '잡화 소매', supply: 640000, vat: 64000 },
      { d: '2026-09-30', k: 'sales', src: '전자세금계산서', p: '(주)한빛상사', i: '단체 주문 납품', supply: 880000, vat: 88000 },
      /* 2026-09 매입 */
      { d: '2026-09-03', k: 'purchase', src: '전자세금계산서', p: '동대문 원단상회', i: '원단·부자재 사입', supply: 1450000, vat: 145000 },
      { d: '2026-09-05', k: 'purchase', src: '전자세금계산서', p: '스마일박스', i: '포장재·박스', supply: 320000, vat: 32000 },
      { d: '2026-09-08', k: 'purchase', src: '전자세금계산서', p: '네이버(주)', i: '검색광고', supply: 450000, vat: 45000 },
      { d: '2026-09-12', k: 'purchase', src: '전자세금계산서', p: 'CJ대한통운', i: '택배 운송료', supply: 286000, vat: 28600 },
      { d: '2026-09-15', k: 'purchase', src: '전자세금계산서', p: '네이버 스마트스토어', i: '판매 수수료', supply: 412000, vat: 41200 },
      { d: '2026-09-20', k: 'purchase', src: '전자세금계산서', p: '(주)성수빌딩', i: '사무실 월세', supply: 550000, vat: 55000 },
      { d: '2026-09-22', k: 'purchase', src: '사업용카드', p: 'SK텔레콤', i: '통신요금', supply: 88000, vat: 8800 },
      { d: '2026-09-26', k: 'purchase', src: '사업용카드', p: 'GS칼텍스', i: '주유', supply: 120000, vat: 12000 },
      { d: '2026-09-29', k: 'purchase', src: '사업용카드', p: '다이소', i: '사무용품', supply: 34000, vat: 3400 },
      { d: '2026-09-30', k: 'purchase', src: '전자세금계산서', p: '한국전력', i: '전기요금', supply: 96000, vat: 9600 },
      /* 2026-10 매출 */
      { d: '2026-10-05', k: 'sales', src: '전자세금계산서', p: '네이버 스마트스토어', i: '상품 판매 정산', supply: 3980000, vat: 398000 },
      { d: '2026-10-12', k: 'sales', src: '전자세금계산서', p: '쿠팡(주)', i: '판매대금 정산', supply: 2640000, vat: 264000 },
      { d: '2026-10-19', k: 'sales', src: '전자세금계산서', p: '(주)오늘의집', i: '입점 판매대금', supply: 1720000, vat: 172000 },
      { d: '2026-10-24', k: 'sales', src: '현금영수증', p: '현금영수증 매출(소비자)', i: '잡화 소매', supply: 720000, vat: 72000 },
      { d: '2026-10-29', k: 'sales', src: '전자세금계산서', p: '(주)한빛상사', i: '단체 주문 납품', supply: 1100000, vat: 110000 },
      /* 2026-10 매입 */
      { d: '2026-10-02', k: 'purchase', src: '전자세금계산서', p: '동대문 원단상회', i: '원단·부자재 사입', supply: 1980000, vat: 198000 },
      { d: '2026-10-06', k: 'purchase', src: '전자세금계산서', p: '스마일박스', i: '포장재·박스', supply: 410000, vat: 41000 },
      { d: '2026-10-08', k: 'purchase', src: '전자세금계산서', p: '네이버(주)', i: '검색광고', supply: 520000, vat: 52000 },
      { d: '2026-10-13', k: 'purchase', src: '전자세금계산서', p: 'CJ대한통운', i: '택배 운송료', supply: 348000, vat: 34800 },
      { d: '2026-10-15', k: 'purchase', src: '전자세금계산서', p: '네이버 스마트스토어', i: '판매 수수료', supply: 486000, vat: 48600 },
      { d: '2026-10-20', k: 'purchase', src: '전자세금계산서', p: '(주)성수빌딩', i: '사무실 월세', supply: 550000, vat: 55000 },
      { d: '2026-10-22', k: 'purchase', src: '사업용카드', p: 'SK텔레콤', i: '통신요금', supply: 88000, vat: 8800 },
      { d: '2026-10-27', k: 'purchase', src: '사업용카드', p: 'GS칼텍스', i: '주유', supply: 132000, vat: 13200 },
      { d: '2026-10-28', k: 'purchase', src: '사업용카드', p: '다이소', i: '사무용품', supply: 26000, vat: 2600 },
      { d: '2026-10-30', k: 'purchase', src: '전자세금계산서', p: '한국전력', i: '전기요금', supply: 88000, vat: 8800 },
      /* 2026-11 매출 */
      { d: '2026-11-03', k: 'sales', src: '전자세금계산서', p: '네이버 스마트스토어', i: '상품 판매 정산', supply: 5240000, vat: 524000 },
      { d: '2026-11-11', k: 'sales', src: '전자세금계산서', p: '쿠팡(주)', i: '판매대금 정산', supply: 3180000, vat: 318000 },
      { d: '2026-11-18', k: 'sales', src: '전자세금계산서', p: '(주)오늘의집', i: '입점 판매대금', supply: 2050000, vat: 205000 },
      { d: '2026-11-25', k: 'sales', src: '현금영수증', p: '현금영수증 매출(소비자)', i: '잡화 소매', supply: 940000, vat: 94000 },
      { d: '2026-11-28', k: 'sales', src: '전자세금계산서', p: '(주)한빛상사', i: '단체 주문 납품', supply: 1320000, vat: 132000 },
      /* 2026-11 매입 */
      { d: '2026-11-02', k: 'purchase', src: '전자세금계산서', p: '동대문 원단상회', i: '원단·부자재 사입', supply: 2640000, vat: 264000 },
      { d: '2026-11-04', k: 'purchase', src: '전자세금계산서', p: '스마일박스', i: '포장재·박스', supply: 520000, vat: 52000 },
      { d: '2026-11-06', k: 'purchase', src: '전자세금계산서', p: '네이버(주)', i: '검색광고', supply: 860000, vat: 86000 },
      { d: '2026-11-10', k: 'purchase', src: '사업용카드', p: '인스타그램(메타)', i: '해외결제 광고', supply: 320000, vat: 0 },
      { d: '2026-11-12', k: 'purchase', src: '전자세금계산서', p: 'CJ대한통운', i: '택배 운송료', supply: 428000, vat: 42800 },
      { d: '2026-11-15', k: 'purchase', src: '전자세금계산서', p: '네이버 스마트스토어', i: '판매 수수료', supply: 632000, vat: 63200 },
      { d: '2026-11-20', k: 'purchase', src: '전자세금계산서', p: '(주)성수빌딩', i: '사무실 월세', supply: 550000, vat: 55000 },
      { d: '2026-11-22', k: 'purchase', src: '사업용카드', p: 'SK텔레콤', i: '통신요금', supply: 88000, vat: 8800 },
      { d: '2026-11-24', k: 'purchase', src: '사업용카드', p: 'GS칼텍스', i: '주유', supply: 148000, vat: 14800 },
      { d: '2026-11-26', k: 'purchase', src: '사업용카드', p: '오토오아시스', i: '엔진오일 교환', supply: 320000, vat: 32000 },
      { d: '2026-11-27', k: 'purchase', src: '사업용카드', p: '다이소', i: '사무용품', supply: 18000, vat: 1800 },
      { d: '2026-11-30', k: 'purchase', src: '전자세금계산서', p: '한국전력', i: '전기요금', supply: 142000, vat: 14200 }
    ]
  },

  corporate: {
    mode: 'corporate',
    company: '(주)그린웍스',
    owner: '박정우',
    period: '2026-09 ~ 2026-11',
    label: '가상 1인 법인 3개월 매입·매출',
    note: '인쇄·디자인 납품 법인 · 원재료·외주가공·운반 매입',
    rows: [
      /* 2026-09 매출 */
      { d: '2026-09-04', k: 'sales', src: '전자세금계산서', p: '(주)한빛상사', i: '인쇄물 납품', supply: 6600000, vat: 660000 },
      { d: '2026-09-17', k: 'sales', src: '전자세금계산서', p: '쿠팡(주)', i: '상품 매출', supply: 3300000, vat: 330000 },
      { d: '2026-09-28', k: 'sales', src: '전자세금계산서', p: '(주)대성물산', i: '인쇄물 납품', supply: 2200000, vat: 220000 },
      /* 2026-09 매입 */
      { d: '2026-09-02', k: 'purchase', src: '전자세금계산서', p: '한솔제지', i: '원재료(인쇄용지)', supply: 2400000, vat: 240000 },
      { d: '2026-09-06', k: 'purchase', src: '전자세금계산서', p: '(주)디자인팩토리', i: '외주가공', supply: 1650000, vat: 165000 },
      { d: '2026-09-10', k: 'purchase', src: '전자세금계산서', p: '네이버(주)', i: '검색광고', supply: 550000, vat: 55000 },
      { d: '2026-09-14', k: 'purchase', src: '전자세금계산서', p: '(주)빌딩플러스', i: '사무실 월세', supply: 1200000, vat: 120000 },
      { d: '2026-09-18', k: 'purchase', src: '전자세금계산서', p: 'SK텔레콤', i: '통신요금', supply: 132000, vat: 13200 },
      { d: '2026-09-22', k: 'purchase', src: '사업용카드', p: 'GS칼텍스', i: '주유', supply: 180000, vat: 18000 },
      { d: '2026-09-25', k: 'purchase', src: '사업용카드', p: '한우명가', i: '거래처 접대', supply: 240000, vat: 24000 },
      { d: '2026-09-27', k: 'purchase', src: '전자세금계산서', p: 'CJ대한통운', i: '운반비', supply: 385000, vat: 38500 },
      { d: '2026-09-30', k: 'purchase', src: '전자세금계산서', p: '한국전력', i: '전기요금', supply: 268000, vat: 26800 },
      /* 2026-10 매출 */
      { d: '2026-10-06', k: 'sales', src: '전자세금계산서', p: '(주)한빛상사', i: '인쇄물 납품', supply: 7150000, vat: 715000 },
      { d: '2026-10-15', k: 'sales', src: '전자세금계산서', p: '쿠팡(주)', i: '상품 매출', supply: 3850000, vat: 385000 },
      { d: '2026-10-27', k: 'sales', src: '전자세금계산서', p: '(주)대성물산', i: '인쇄물 납품', supply: 2750000, vat: 275000 },
      /* 2026-10 매입 */
      { d: '2026-10-02', k: 'purchase', src: '전자세금계산서', p: '한솔제지', i: '원재료(인쇄용지)', supply: 2860000, vat: 286000 },
      { d: '2026-10-07', k: 'purchase', src: '전자세금계산서', p: '(주)디자인팩토리', i: '외주가공', supply: 1980000, vat: 198000 },
      { d: '2026-10-09', k: 'purchase', src: '전자세금계산서', p: '네이버(주)', i: '검색광고', supply: 620000, vat: 62000 },
      { d: '2026-10-14', k: 'purchase', src: '전자세금계산서', p: '(주)빌딩플러스', i: '사무실 월세', supply: 1200000, vat: 120000 },
      { d: '2026-10-16', k: 'purchase', src: '전자세금계산서', p: 'SK텔레콤', i: '통신요금', supply: 132000, vat: 13200 },
      { d: '2026-10-20', k: 'purchase', src: '사업용카드', p: 'GS칼텍스', i: '주유', supply: 210000, vat: 21000 },
      { d: '2026-10-23', k: 'purchase', src: '사업용카드', p: '한우명가', i: '거래처 접대', supply: 320000, vat: 32000 },
      { d: '2026-10-26', k: 'purchase', src: '전자세금계산서', p: 'CJ대한통운', i: '운반비', supply: 412000, vat: 41200 },
      { d: '2026-10-29', k: 'purchase', src: '전자세금계산서', p: '한국전력', i: '전기요금', supply: 245000, vat: 24500 },
      { d: '2026-10-30', k: 'purchase', src: '사업용카드', p: '알파문구', i: '사무용품', supply: 68000, vat: 6800 },
      /* 2026-11 매출 */
      { d: '2026-11-05', k: 'sales', src: '전자세금계산서', p: '(주)한빛상사', i: '인쇄물 납품', supply: 8250000, vat: 825000 },
      { d: '2026-11-13', k: 'sales', src: '전자세금계산서', p: '쿠팡(주)', i: '상품 매출', supply: 4400000, vat: 440000 },
      { d: '2026-11-24', k: 'sales', src: '전자세금계산서', p: '(주)대성물산', i: '인쇄물 납품', supply: 3300000, vat: 330000 },
      /* 2026-11 매입 */
      { d: '2026-11-03', k: 'purchase', src: '전자세금계산서', p: '한솔제지', i: '원재료(인쇄용지)', supply: 3300000, vat: 330000 },
      { d: '2026-11-05', k: 'purchase', src: '전자세금계산서', p: '(주)디자인팩토리', i: '외주가공', supply: 2310000, vat: 231000 },
      { d: '2026-11-08', k: 'purchase', src: '전자세금계산서', p: '네이버(주)', i: '검색광고', supply: 780000, vat: 78000 },
      { d: '2026-11-14', k: 'purchase', src: '전자세금계산서', p: '(주)빌딩플러스', i: '사무실 월세', supply: 1200000, vat: 120000 },
      { d: '2026-11-17', k: 'purchase', src: '전자세금계산서', p: 'SK텔레콤', i: '통신요금', supply: 132000, vat: 13200 },
      { d: '2026-11-19', k: 'purchase', src: '사업용카드', p: 'GS칼텍스', i: '주유', supply: 240000, vat: 24000 },
      { d: '2026-11-21', k: 'purchase', src: '사업용카드', p: '롯데백화점', i: '거래처 선물세트', supply: 480000, vat: 48000 },
      { d: '2026-11-23', k: 'purchase', src: '사업용카드', p: '한우명가', i: '거래처 접대', supply: 360000, vat: 36000 },
      { d: '2026-11-25', k: 'purchase', src: '전자세금계산서', p: 'CJ대한통운', i: '운반비', supply: 468000, vat: 46800 },
      { d: '2026-11-28', k: 'purchase', src: '전자세금계산서', p: '한국전력', i: '전기요금', supply: 312000, vat: 31200 },
      { d: '2026-11-29', k: 'purchase', src: '사업용카드', p: '알파문구', i: '사무용품', supply: 54000, vat: 5400 }
    ]
  }
};
