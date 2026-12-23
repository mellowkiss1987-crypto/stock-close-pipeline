(() => {
  'use strict';

  const AGENTS = [
    {
      id: 'scanner',
      code: 'SCANNER',
      step: 1,
      color: '#EA580C', // 오렌지
      title: '장 마감 OHLCV 차트 수집',
      tooltip: 'watchlist.json에 등록된 국내(.KS), 미국 주식, 대표 코인(CRYPTO)의 최근 마감 일봉(OHLCV) 데이터를 수집합니다.',
      node: 'A',
      stageDesc: (sm) => `국내·미국·코인 ${sm.total_count}개 종목의 최근 마감 일봉(OHLCV) 데이터를 확보했습니다.`,
      metric: (sm) => `${sm.total_count}개 수집`,
    },
    {
      id: 'trend',
      code: 'TREND',
      step: 2,
      color: '#2563EB', // 블루
      title: '5/20일선 추세 및 거래량 체크',
      tooltip: '단기 5일 이동평균선이 20일선 위에 있고(정배열), 종가가 20일선 이상이며 거래량이 평균의 0.7배 이상인지 확인합니다.',
      node: 'A',
      stageDesc: (sm) => `이동평균선 정배열·거래량 조건을 ${sm.trend_pass_count} / ${sm.total_count}개 종목이 통과했습니다.`,
      metric: (sm) => `${sm.trend_pass_count}개 통과`,
    },
    {
      id: 'risk',
      code: 'RISK CHECK',
      step: 3,
      color: '#DC2626', // 레드
      title: 'RSI 과열(>70)·변동성 과다 종목 차단',
      tooltip: 'RSI(14)가 70을 초과하거나 최근 20일 일간 변동성이 4.5%를 초과하는 과열/고변동 종목을 안전하게 차단합니다.',
      node: 'A',
      stageDesc: (sm) =>
        sm.risk_blocked_count > 0
          ? `과열·변동성 과다 위험으로 ${sm.risk_blocked_count}개 종목을 차단했습니다.`
          : '과열(RSI>70) 또는 변동성 과다로 차단된 종목이 없습니다.',
      metric: (sm) => `${sm.risk_blocked_count}개 차단`,
    },
    {
      id: 'sizer',
      code: 'SIZER',
      step: 4,
      color: '#4F46E5', // 인디고
      title: '가상 시드머니 기준 종목당 비중 계산',
      tooltip: '가상 시드 10,000,000원 기준으로 후보 종목에 동일 비중을 배분하되, 종목당 최대 25% 상한을 적용하고 나머지는 현금으로 유지합니다.',
      node: 'B',
      stageDesc: (sm) => `가상 배분 비중 ${sm.invested_weight_pct.toFixed(1)}% · 현금 대기 ${sm.cash_weight_pct.toFixed(1)}%로 계산했습니다.`,
      metric: (sm) => `배분 ${sm.invested_weight_pct.toFixed(0)}%`,
    },
    {
      id: 'pick',
      code: 'NEXT-DAY PICK',
      step: 5,
      color: '#16A34A', // 그린
      title: '익일 장 시작 관심 후보 확정',
      tooltip: '모든 조건을 통과한 최종 종목을 다음날 장 시작 시 참고할 조건 충족 후보(Candidate)로 확정합니다.',
      node: 'B',
      stageDesc: (sm) => `다음날 장 시작 참고용 관심 후보 ${sm.candidate_count}개 종목이 확정되었습니다.`,
      metric: (sm) => `${sm.candidate_count}개 확정`,
    },
    {
      id: 'equity',
      code: 'EQUITY & LOG',
      step: 6,
      color: '#0D9488', // 틸
      title: '가상 검증 수익 곡선 및 로그 갱신',
      tooltip: '최근 30거래일 동안 동일한 규칙을 적용한 가상 자산(Paper Test) 곡선과 전 종목 한글 판단 로그를 갱신합니다.',
      node: 'B',
      stageDesc: (sm) => {
        const ret = sm.backtest_stats.total_return_pct;
        return `30거래일 가상 검증 수익률 ${formatSignedPct(ret)} · 전 종목 판단 로그가 갱신되었습니다.`;
      },
      metric: (sm) => formatSignedPct(sm.backtest_stats.total_return_pct),
    },
  ];

  const state = {
    data: null,
    currentMarket: 'ALL',
    pickTab: 'CANDIDATE',
    ledgerFilter: 'ALL',
    filters: {
      wick: true,
      bounce: true,
      regime: true,
    },
    activeStep: 0,
    isPlaying: true,
    replayTimer: null,
    chart: null,
  };

  // DOM References
  const el = {
    playPauseBtn: document.getElementById('playPauseBtn'),
    playIcon: document.getElementById('playIcon'),
    pauseIcon: document.getElementById('pauseIcon'),
    asOfDate: document.getElementById('asOfDate'),
    headerEquity: document.getElementById('headerEquity'),
    headerReturnPct: document.getElementById('headerReturnPct'),
    countTotal: document.getElementById('countTotal'),
    countCandidate: document.getElementById('countCandidate'),
    countCaution: document.getElementById('countCaution'),
    countFiltered: document.getElementById('countFiltered'),
    waveSvgWrap: document.getElementById('waveSvgWrap'),
    wavePixelCanvas: document.getElementById('wavePixelCanvas'),
    waveHeightPill: document.getElementById('waveHeightPill'),
    tidePill: document.getElementById('tidePill'),
    surferPosPill: document.getElementById('surferPosPill'),
    waveMarketBadge: document.getElementById('waveMarketBadge'),
    regimeBadge: document.getElementById('regimeBadge'),
    waveAvgVol: document.getElementById('waveAvgVol'),
    waveAvgRsi: document.getElementById('waveAvgRsi'),
    trendShortCard: document.getElementById('trendShortCard'),
    trendShortLabel: document.getElementById('trendShortLabel'),
    trendShortCount: document.getElementById('trendShortCount'),
    trendMidCard: document.getElementById('trendMidCard'),
    trendMidLabel: document.getElementById('trendMidLabel'),
    trendMidCount: document.getElementById('trendMidCount'),
    trendLongCard: document.getElementById('trendLongCard'),
    trendLongLabel: document.getElementById('trendLongLabel'),
    trendLongCount: document.getElementById('trendLongCount'),
    waveSummaryDot: document.getElementById('waveSummaryDot'),
    waveSummaryText: document.getElementById('waveSummaryText'),
    pickSubLabel: document.getElementById('pickSubLabel'),
    tabCandidateBtn: document.getElementById('tabCandidateBtn'),
    tabCautionBtn: document.getElementById('tabCautionBtn'),
    filterWick: document.getElementById('filter-wick'),
    filterBounce: document.getElementById('filter-bounce'),
    filterRegime: document.getElementById('filter-regime'),
    errorBanner: document.getElementById('errorBanner'),
    errorBannerMsg: document.getElementById('errorBannerMsg'),
    agentSidebar: document.getElementById('agentSidebar'),
    stepStatusBadge: document.getElementById('stepStatusBadge'),
    pipelineFlow: document.getElementById('pipelineFlow'),
    replayStatePill: document.getElementById('replayStatePill'),
    nodeA: document.getElementById('nodeA'),
    nodeB: document.getElementById('nodeB'),
    nodeAStatus: document.getElementById('nodeAStatus'),
    nodeBStatus: document.getElementById('nodeBStatus'),
    nodeATrendCount: document.getElementById('nodeATrendCount'),
    nodeBCandidateCount: document.getElementById('nodeBCandidateCount'),
    activeStagePill: document.getElementById('activeStagePill'),
    activeStageDesc: document.getElementById('activeStageDesc'),
    stepDots: document.getElementById('stepDots'),
    nextDayPickList: document.getElementById('nextDayPickList'),
    pickCashBadge: document.getElementById('pickCashBadge'),
    statTotalReturn: document.getElementById('statTotalReturn'),
    statTotalReturnInline: document.getElementById('statTotalReturnInline'),
    statMdd: document.getElementById('statMdd'),
    statWinRate: document.getElementById('statWinRate'),
    equityChart: document.getElementById('equityChart'),
    ledgerBody: document.getElementById('ledgerBody'),
    disclaimerText: document.getElementById('disclaimerText'),
    generatedAtText: document.getElementById('generatedAtText'),
  };

  function formatKrw(value) {
    return `${Math.round(value).toLocaleString('ko-KR')}원`;
  }

  function formatPrice(value, currency) {
    if (value == null || Number.isNaN(value)) return '-';
    if (currency === 'KRW') {
      return `₩${Math.round(value).toLocaleString('ko-KR')}`;
    }
    const digits = Math.abs(Number(value)) < 2 ? 4 : 2;
    return `$${Number(value).toLocaleString('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    })}`;
  }

  function getMarketBadge(market) {
    if (market === 'KR') {
      return { text: 'KR', cls: 'bg-sky-50 text-sky-700 border-sky-200' };
    }
    if (market === 'CRYPTO') {
      return { text: 'CR', cls: 'bg-amber-50 text-amber-700 border-amber-200' };
    }
    return { text: 'US', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' };
  }

  function formatSignedPct(value) {
    if (value == null || Number.isNaN(value)) return '0.00%';
    const num = Number(value);
    const sign = num > 0 ? '+' : '';
    return `${sign}${num.toFixed(2)}%`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function computeLiveView(market) {
    const baseSummary = state.data.summary[market];
    const allSignals = state.data.signals || [];
    const subset = market === 'ALL' ? allSignals : allSignals.filter((s) => s.market === market);
    const rules = state.data.meta?.rules || {};
    const initialCapital = state.data.meta?.initial_capital_krw || 10000000;
    const maxSingleWeight = Number(rules.max_single_weight_pct ?? 25);
    const bearScale = Number(rules.regime_bear_weight_scale ?? 0.5);
    const maS = Number(rules.ma_short ?? 5);
    const maL = Number(rules.ma_long ?? 20);

    const liveSignals = subset.map((orig) => {
      const item = {
        ...orig,
        badges: Array.isArray(orig.badges) ? [...orig.badges] : [],
        caution_badges: Array.isArray(orig.caution_badges) ? [...orig.caution_badges] : [],
      };
      const isRegimeBear = state.data.market_regime?.[item.market]?.status === 'BEAR';

      // Track A (추세 추종) 실시간 재평가
      const trackAReady = Boolean(item.trend_pass && item.risk_pass);
      const trackAPass = trackAReady && (!state.filters.wick || Boolean(item.candle_close_pass));

      if (trackAPass) {
        const promotedByWickOff = !item.candle_close_pass && !state.filters.wick;
        const regimeReduced = state.filters.regime && isRegimeBear;
        item.status = 'CANDIDATE';
        item.filter_stage = 'PASSED';
        item.strategy_type = 'TREND';
        item.regime_reduced = regimeReduced;
        item.caution_badges = [];

        if (promotedByWickOff || orig.strategy_type !== 'TREND') {
          const topPct = Number(item.close_top_pct ?? 0);
          const volRatio = Number(item.volume_ratio ?? 0);
          const rsiVal = Number(item.rsi ?? 0);
          const badges = [`${maS}/${maL} 정배열`];
          badges.push(volRatio >= 1.2 ? `거래량 활발 ${volRatio.toFixed(2)}x` : `거래량 ${volRatio.toFixed(2)}x`);
          badges.push(promotedByWickOff ? `윗꼬리 해제(${topPct.toFixed(0)}%)` : `종가 상위 ${topPct.toFixed(0)}%`);
          if (regimeReduced) badges.push('지수 약세(비중 50%)');
          item.badges = badges;

          const wickNote = promotedByWickOff
            ? `윗꼬리 필터 해제 적용(종가 상위 ${topPct.toFixed(0)}%)`
            : `캔들 종가위치 상위 ${topPct.toFixed(0)}% 통과`;
          const regimeNote = regimeReduced ? ' · 시장 지수 약세(비중 50%)' : '';
          item.reason_ko = `${maS}일선>${maL}일선 정배열 · ${wickNote} · 거래량 ${volRatio.toFixed(2)}배 · RSI ${rsiVal.toFixed(1)}${regimeNote}`;
        } else {
          // 기존 JSON 후보가 지수 약세 토글만 바뀐 경우 배지/사유 동기화
          item.badges = item.badges.filter((b) => !b.startsWith('지수 약세'));
          if (regimeReduced) item.badges.push('지수 약세(비중 50%)');
        }
      } else if (orig.strategy_type === 'BOUNCE') {
        if (state.filters.bounce) {
          item.status = 'CANDIDATE';
          item.filter_stage = 'PASSED';
          item.strategy_type = 'BOUNCE';
          item.regime_reduced = false;
        } else {
          item.status = 'FILTERED';
          item.filter_stage = 'TREND';
          item.strategy_type = null;
          item.regime_reduced = false;
          item.reason_ko = '저점 반등(Track B) 필터 OFF로 제외';
        }
      } else {
        item.regime_reduced = false;
      }

      item.live_weight = 0;
      item.live_allocated_krw = 0;
      return item;
    });

    // 후보 비중 & 현금 비중 실시간 재계산
    const candidates = liveSignals.filter((s) => s.status === 'CANDIDATE');
    const candCount = candidates.length;
    const baseWeight = candCount > 0 ? Math.min(maxSingleWeight, Math.round((100 / candCount) * 10) / 10) : 0;

    let investedPct = 0;
    candidates.forEach((s) => {
      const w = s.regime_reduced ? Math.round(baseWeight * bearScale * 10) / 10 : baseWeight;
      s.live_weight = w;
      s.live_allocated_krw = Math.round((initialCapital * w) / 100);
      investedPct += w;
    });
    investedPct = Math.round(Math.min(100, investedPct) * 10) / 10;
    const cashPct = Math.round(Math.max(0, 100 - investedPct) * 10) / 10;

    // 정렬 유지: CANDIDATE(TREND -> BOUNCE) -> CAUTION -> FILTERED, KR -> US -> CRYPTO
    const statusRank = { CANDIDATE: 0, CAUTION: 1, FILTERED: 2 };
    const strategyRank = { TREND: 0, BOUNCE: 1 };
    const marketRank = { KR: 0, US: 1, CRYPTO: 2 };
    liveSignals.sort((a, b) => {
      const sr = (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9);
      if (sr !== 0) return sr;
      const str = (strategyRank[a.strategy_type] ?? 2) - (strategyRank[b.strategy_type] ?? 2);
      if (str !== 0) return str;
      const mk = (marketRank[a.market] ?? 3) - (marketRank[b.market] ?? 3);
      if (mk !== 0) return mk;
      return Number(b.volume_ratio || 0) - Number(a.volume_ratio || 0);
    });

    const trendCandCount = candidates.filter((s) => s.strategy_type === 'TREND').length;
    const bounceCandCount = candidates.filter((s) => s.strategy_type === 'BOUNCE').length;
    const cautionCount = liveSignals.filter((s) => s.status === 'CAUTION').length;
    const filteredCount = liveSignals.filter((s) => s.status === 'FILTERED').length;

    const summary = {
      ...baseSummary,
      candidate_count: candCount,
      trend_candidate_count: trendCandCount,
      bounce_candidate_count: bounceCandCount,
      caution_count: cautionCount,
      filtered_count: filteredCount,
      invested_weight_pct: investedPct,
      cash_weight_pct: cashPct,
    };

    return { summary, signals: liveSignals };
  }

  function getCurrentSummary() {
    return computeLiveView(state.currentMarket).summary;
  }

  function getMarketSignals() {
    return computeLiveView(state.currentMarket).signals;
  }

  function getReturnTextColor(value) {
    const num = Number(value);
    if (num > 0) return 'text-emerald-600';
    if (num < 0) return 'text-rose-600';
    return 'text-gray-600';
  }

  function renderHeader() {
    const sm = getCurrentSummary();
    const bt = sm.backtest_stats;

    el.asOfDate.textContent = sm.as_of_date || '-';
    el.headerEquity.textContent = formatKrw(bt.end_equity);
    el.headerReturnPct.textContent = formatSignedPct(bt.total_return_pct);
    el.headerReturnPct.className = `text-[11px] font-bold font-mono-num ${getReturnTextColor(bt.total_return_pct)}`;

    el.countTotal.textContent = String(sm.total_count);
    el.countCandidate.textContent = String(sm.candidate_count);
    if (el.countCaution) el.countCaution.textContent = String(sm.caution_count ?? 0);
    el.countFiltered.textContent = String(sm.filtered_count);

    document.querySelectorAll('.market-btn').forEach((btn) => {
      const isSelected = btn.dataset.market === state.currentMarket;
      btn.classList.toggle('is-selected', isSelected);
      btn.setAttribute('aria-pressed', String(isSelected));
    });
  }

  function renderAgentSidebar() {
    const sm = getCurrentSummary();
    const html = AGENTS.map((agent, idx) => {
      const isActive = idx === state.activeStep;
      return `
        <button
          type="button"
          data-step="${idx}"
          style="--agent-color: ${agent.color};"
          class="agent-card ${isActive ? 'is-active' : ''} rounded-xl p-3 text-left w-full focus:outline-none focus:ring-2 focus:ring-offset-1 focus:ring-gray-300"
        >
          <div class="flex items-center justify-between gap-2 mb-1.5">
            <div class="flex items-center gap-2 min-w-0">
              <span class="step-dot w-2.5 h-2.5 rounded-full shrink-0"></span>
              <span class="text-[11px] font-extrabold font-mono-num tracking-wide agent-accent-text truncate">
                ${agent.step}. ${agent.code}
              </span>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <span class="active-badge px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider text-white" style="background:${agent.color};">
                Active
              </span>
              <span class="tooltip-wrap tooltip-align-right" onclick="event.stopPropagation();">
                <span class="tooltip-trigger" tabindex="0" aria-label="${escapeHtml(agent.code)} 설명">?</span>
                <span class="tooltip-bubble">${escapeHtml(agent.tooltip)}</span>
              </span>
            </div>
          </div>
          <div class="flex items-end justify-between gap-2">
            <p class="text-[12px] font-medium text-gray-700 leading-snug">
              ${escapeHtml(agent.title)}
            </p>
            <span class="agent-accent-bg px-2 py-0.5 rounded-md text-[10px] font-bold font-mono-num shrink-0 whitespace-nowrap">
              ${escapeHtml(agent.metric(sm))}
            </span>
          </div>
        </button>
      `;
    }).join('');

    el.agentSidebar.innerHTML = html;
    el.agentSidebar.querySelectorAll('[data-step]').forEach((card) => {
      card.addEventListener('click', () => {
        state.activeStep = Number(card.dataset.step);
        renderPipelineState();
      });
    });
  }

  function renderPipelineState() {
    const sm = getCurrentSummary();
    const active = AGENTS[state.activeStep];

    el.stepStatusBadge.textContent = `STEP ${active.step} / ${AGENTS.length}`;
    el.stepStatusBadge.style.backgroundColor = active.color;

    // Sidebar active class update without full rebuild
    el.agentSidebar.querySelectorAll('[data-step]').forEach((card) => {
      const idx = Number(card.dataset.step);
      card.classList.toggle('is-active', idx === state.activeStep);
    });

    // Nodes highlight
    const isNodeA = active.node === 'A';
    el.nodeA.classList.toggle('is-lit', isNodeA);
    el.nodeA.style.setProperty('--node-color', isNodeA ? active.color : '#2563EB');
    el.nodeAStatus.textContent = isNodeA ? `● ${active.code}` : 'READY';
    el.nodeAStatus.style.color = isNodeA ? active.color : '#9CA3AF';

    const isNodeB = active.node === 'B';
    el.nodeB.classList.toggle('is-lit', isNodeB);
    el.nodeB.style.setProperty('--node-color', isNodeB ? active.color : '#16A34A');
    el.nodeBStatus.textContent = isNodeB ? `● ${active.code}` : 'READY';
    el.nodeBStatus.style.color = isNodeB ? active.color : '#9CA3AF';

    el.nodeATrendCount.textContent = `${sm.trend_pass_count} / ${sm.total_count}개`;
    el.nodeBCandidateCount.textContent = `${sm.candidate_count}개`;

    // Stage banner
    el.activeStagePill.textContent = active.code;
    el.activeStagePill.style.backgroundColor = active.color;
    el.activeStageDesc.textContent = active.stageDesc(sm);

    // Step indicator dots
    el.stepDots.innerHTML = AGENTS.map((agent, idx) => {
      const current = idx === state.activeStep;
      const done = idx < state.activeStep;
      const bg = current ? agent.color : done ? '#94A3B8' : '#E2E8F0';
      const width = current ? 'w-5' : 'w-2';
      return `<span class="h-2 ${width} rounded-full transition-all duration-200" style="background:${bg};"></span>`;
    }).join('');

    // Play/Pause state visual
    el.pipelineFlow.classList.toggle('is-paused', !state.isPlaying);
    el.playIcon.classList.toggle('hidden', state.isPlaying);
    el.pauseIcon.classList.toggle('hidden', !state.isPlaying);
    el.playPauseBtn.classList.toggle('play-btn-active', state.isPlaying);

    if (state.isPlaying) {
      el.replayStatePill.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200';
      el.replayStatePill.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>리플레이 중';
    } else {
      el.replayStatePill.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-gray-100 text-gray-600 border border-gray-200';
      el.replayStatePill.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-gray-400"></span>일시정지';
    }
  }

  // =========================================================
  // 하이브리드 8비트 파도(코드) & 서퍼(아틀라스) 렌더러 (320x120)
  // =========================================================
  const pixelWave = (() => {
    const W = 320;
    const H = 120;
    const SCROLL_MS = 42;     // ~24 FPS 부드러운 파도 스크롤
    const SPRITE_FPS_MS = 145; // ~6.9 FPS 차분한 스프라이트 프레임 전환

    // 전면 틴트 오버레이 대신 바다·파도 자체 컬러 팔레트 사용
    const TIDE_PALETTES = {
      UP: {
        sky: ['#06111D', '#0A1A2B', '#0E263A', '#133247'],
        farBody: '#0A3342',
        farFoam: '#2DD4BF',
        midBody: '#0D5E6E',
        midLight: '#14B8A6',
        midFoam: '#A5F3FC',
        nearDeep: '#062834',
        nearBody: '#0D7D87',
        nearLight: '#22D3EE',
        nearFoam: '#F0FDFA',
        sparkle: '#67E8F9',
        spray: '#E0F2FE',
      },
      MIXED: {
        sky: ['#070D19', '#0B1426', '#101C34', '#172644'],
        farBody: '#152238',
        farFoam: '#64748B',
        midBody: '#1E3252',
        midLight: '#3B5984',
        midFoam: '#CBD5E1',
        nearDeep: '#0B1424',
        nearBody: '#264166',
        nearLight: '#60A5FA',
        nearFoam: '#F1F5F9',
        sparkle: '#93C5FD',
        spray: '#E2E8F0',
      },
      DOWN: {
        // 딥네이비 바다 본체 + 파도 마루에만 은은한 코랄·노을빛 포인트
        sky: ['#070D19', '#0B1324', '#13182B', '#21182B'],
        farBody: '#141D30',
        farFoam: '#9F6A7B',
        midBody: '#1B2740',
        midLight: '#33415C',
        midFoam: '#FDA4AF',
        nearDeep: '#0A1120',
        nearBody: '#1E2D4A',
        nearLight: '#FB7185',
        nearFoam: '#FFF1F2',
        sparkle: '#FDA4AF',
        spray: '#FFE4E6',
      },
    };

    const WAVE_PARAMS = {
      CALM: {
        farAmp: 2.0,
        midAmp: 3.0,
        nearAmp: 3.5,
        speed: 0.035,
        maxParticles: 6,
      },
      SWELL: {
        farAmp: 3.2,
        midAmp: 5.5,
        nearAmp: 6.5,
        speed: 0.068,
        maxParticles: 16,
      },
      STORM: {
        farAmp: 5.0,
        midAmp: 9.0,
        nearAmp: 10.5,
        speed: 0.125,
        maxParticles: 34,
      },
    };

    const TARGET_X = {
      ENTRY: 84,
      RIDING: 158,
      PEAK: 220,
    };

    const GULL_TRACKS = [
      { x0: 46, y0: 25, speed: 0.32, phase: 0 },
      { x0: 192, y0: 17, speed: 0.24, phase: 6 },
    ];

    let ctx = null;
    let rafId = null;
    let lastScrollTs = 0;
    let lastSpriteTs = 0;
    let animTick = 0;
    let spriteFrameTick = 0;
    let wavePhase = 0;
    let waveHeight = 'SWELL';
    let tideDir = 'MIXED';
    let surferPos = 'RIDING';
    let currentX = 158;
    let particles = [];

    // 아틀라스 상태
    let atlasImg = null;
    let atlasData = null;
    let atlasReady = false;
    let atlasLoading = false;
    let atlasFailed = false;

    function loadAtlas() {
      if (atlasLoading || atlasReady || atlasFailed) return;
      atlasLoading = true;
      fetch('./assets/surfer_atlas.json')
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then((json) => {
          const img = new Image();
          img.onload = () => {
            atlasData = json;
            atlasImg = img;
            atlasReady = true;
            atlasLoading = false;
            renderFrame();
          };
          img.onerror = () => {
            atlasFailed = true;
            atlasLoading = false;
          };
          const fileName = json?.meta?.image || 'surfer_atlas.png';
          img.src = `./assets/${fileName}`;
        })
        .catch(() => {
          atlasFailed = true;
          atlasLoading = false;
        });
    }

    function drawFrame(fr, dx, dy, opts = {}) {
      if (!atlasReady || !fr) return;
      const dw = opts.w ?? fr.w;
      const dh = opts.h ?? fr.h;
      const ix = Math.round(dx);
      const iy = Math.round(dy);

      ctx.save();
      if (opts.alpha != null) ctx.globalAlpha = opts.alpha;
      if (opts.rotate) {
        const cx = ix + dw / 2;
        const cy = iy + dh - 6;
        ctx.translate(Math.round(cx), Math.round(cy));
        ctx.rotate(opts.rotate);
        ctx.drawImage(atlasImg, fr.x, fr.y, fr.w, fr.h, Math.round(-dw / 2), Math.round(-(dh - 6)), dw, dh);
      } else {
        ctx.drawImage(atlasImg, fr.x, fr.y, fr.w, fr.h, ix, iy, dw, dh);
      }
      ctx.restore();
    }

    function getEnvFrame(name, fallbackIdx) {
      const envList = atlasData?.frames?.env || [];
      return envList.find((f) => f.name === name) || envList[fallbackIdx] || null;
    }

    function getSurferMode() {
      if (surferPos === 'PEAK' || (waveHeight === 'STORM' && tideDir === 'DOWN')) {
        return 'WIPEOUT';
      }
      if (surferPos === 'ENTRY') return 'ENTRY';
      return 'RIDING';
    }

    // 2px 계단식 사인파 샘플러
    function sampleWaveRaw(x, baseY, amp, freq, phaseOffset) {
      const w1 = Math.sin(x * freq - phaseOffset);
      const w2 = Math.sin(x * (freq * 1.95) - phaseOffset * 1.4) * 0.28;
      return baseY + (w1 + w2) * amp;
    }

    function sampleWaveStepped(x, baseY, amp, freq, phaseOffset) {
      return Math.round(sampleWaveRaw(x, baseY, amp, freq, phaseOffset) / 2) * 2;
    }

    function drawWaveLayer(baseY, amp, freq, phaseOffset, colors) {
      for (let x = 0; x < W; x += 2) {
        const y = sampleWaveStepped(x, baseY, amp, freq, phaseOffset);
        // 깊은 층
        if (colors.deep) {
          ctx.fillStyle = colors.deep;
          ctx.fillRect(x, y + 14, 2, H - (y + 14));
          ctx.fillStyle = colors.body;
          ctx.fillRect(x, y + 4, 2, 10);
        } else {
          ctx.fillStyle = colors.body;
          ctx.fillRect(x, y + 2, 2, H - (y + 2));
        }

        // 하이라이트 층
        if (colors.light) {
          ctx.fillStyle = colors.light;
          ctx.fillRect(x, y + 2, 2, 2);
        }

        // 마루 2px 흰색/밝은 포말 라인
        ctx.fillStyle = colors.foam;
        ctx.fillRect(x, y, 2, 2);

        // 은은한 디더링 스파클 도트
        if (colors.sparkle && ((x + Math.floor(animTick / 2) * 2) % 18 === 0)) {
          ctx.fillStyle = colors.sparkle;
          ctx.fillRect(x, y + 8, 2, 1);
        }
        if (colors.sparkle && ((x + Math.floor(animTick / 3) * 2) % 26 === 0)) {
          ctx.fillStyle = colors.foam;
          ctx.fillRect(x, y + 16, 1, 1);
        }
      }
    }

    function spawnParticles(cfg, midBaseY, sx, sy, mode) {
      if (particles.length >= cfg.maxParticles) return;

      // 보드 뒤쪽 픽셀 물보라
      if (mode !== 'ENTRY' && Math.random() < (waveHeight === 'STORM' ? 0.65 : 0.35)) {
        particles.push({
          x: sx - 4 - Math.random() * 8,
          y: sy + 1,
          vx: -0.6 - Math.random() * 0.9,
          vy: -0.6 - Math.random() * (waveHeight === 'STORM' ? 1.6 : 0.9),
          life: 14 + Math.floor(Math.random() * 10),
          size: Math.random() < 0.35 ? 2 : 1,
        });
      }

      // 파도 마루 물보라 파티클
      if (particles.length < cfg.maxParticles && Math.random() < (waveHeight === 'STORM' ? 0.7 : 0.22)) {
        const px = 28 + Math.random() * (W - 56);
        const py = sampleWaveStepped(px, midBaseY, cfg.midAmp, 0.042, wavePhase);
        particles.push({
          x: px,
          y: py - 1,
          vx: -0.4 - Math.random() * 0.7,
          vy: -0.5 - Math.random() * (waveHeight === 'STORM' ? 1.7 : 0.8),
          life: 12 + Math.floor(Math.random() * 12),
          size: waveHeight === 'STORM' && Math.random() < 0.4 ? 2 : 1,
        });
      }
    }

    function drawFallbackSurfer(x, y, angle) {
      ctx.save();
      ctx.translate(Math.round(x), Math.round(y));
      ctx.rotate(angle);
      ctx.fillStyle = '#FDE047';
      ctx.fillRect(-13, -3, 26, 4);
      ctx.fillStyle = '#38BDF8';
      ctx.fillRect(-4, -12, 8, 9);
      ctx.fillStyle = '#FBBF24';
      ctx.fillRect(-3, -18, 6, 6);
      ctx.restore();
    }

    function renderFrame() {
      if (!ctx) return;
      ctx.imageSmoothingEnabled = false;

      const pal = TIDE_PALETTES[tideDir] || TIDE_PALETTES.MIXED;
      const cfg = WAVE_PARAMS[waveHeight] || WAVE_PARAMS.SWELL;
      const mode = getSurferMode();
      const isStorm = waveHeight === 'STORM';

      // 상태 업데이트
      animTick += 1;
      wavePhase += cfg.speed;
      const targetX = mode === 'WIPEOUT' ? TARGET_X.PEAK : TARGET_X[surferPos] ?? TARGET_X.RIDING;
      currentX += (targetX - currentX) * 0.1;

      // 1. 깔끔한 4단 계단식 밤하늘 그라데이션 (전면 틴트 오버레이 없음)
      ctx.fillStyle = pal.sky[0];
      ctx.fillRect(0, 0, W, 18);
      ctx.fillStyle = pal.sky[1];
      ctx.fillRect(0, 18, W, 18);
      ctx.fillStyle = pal.sky[2];
      ctx.fillRect(0, 36, W, 18);
      ctx.fillStyle = pal.sky[3];
      ctx.fillRect(0, 54, W, H - 54);

      // 2. 환경 소품 (env 아틀라스: 초승달·별·갈매기 + STORM 시 먹구름·번개)
      if (atlasReady) {
        const moon = getEnvFrame('moon', 8);
        const stars = getEnvFrame('stars', 9);
        if (moon) drawFrame(moon, 252, 8, { w: 20, h: 22 });
        if (stars) {
          const twinkle = 0.6 + 0.4 * Math.abs(Math.sin(animTick * 0.09));
          drawFrame(stars, 114, 7, { w: 22, h: 22, alpha: twinkle });
          drawFrame(stars, 186, 13, { w: 16, h: 16, alpha: 1.0 - twinkle * 0.4 });
        }

        const gullA = getEnvFrame('gulls_color', 6);
        const gullB = getEnvFrame('gulls_silhouette', 7);
        GULL_TRACKS.forEach((g, idx) => {
          const gx = ((g.x0 + animTick * g.speed) % (W + 32)) - 16;
          const gy = g.y0 + Math.round(Math.sin((animTick + g.phase * 4) * 0.08) * 2);
          const gf = (Math.floor((spriteFrameTick + g.phase) / 2) + idx) % 2 === 0 ? gullA : gullB;
          if (gf) drawFrame(gf, gx, gy, { w: 18, h: 14, alpha: 0.9 });
        });

        if (isStorm) {
          const darkCloud = getEnvFrame('dark_cloud', 11);
          const rainCloud = getEnvFrame('rain_cloud', 10);
          const cloudShift = Math.round(Math.sin(animTick * 0.03) * 10);
          if (darkCloud) drawFrame(darkCloud, 62 + cloudShift, 4, { w: 48, h: 32, alpha: 0.92 });
          if (rainCloud) drawFrame(rainCloud, 178 - cloudShift, 3, { w: 50, h: 36, alpha: 0.92 });

          const flashCycle = animTick % 96;
          if (flashCycle === 4 || flashCycle === 9) {
            ctx.fillStyle = 'rgba(248, 250, 252, 0.18)';
            ctx.fillRect(0, 0, W, 76);
            const bolt = flashCycle === 4 ? getEnvFrame('lightning_1', 12) : getEnvFrame('lightning_2', 13);
            if (bolt) drawFrame(bolt, flashCycle === 4 ? 124 : 202, 2, { w: 34, h: 44 });
          }
        }
      } else {
        // 아틀라스 로딩 전 단순 달 픽셀
        ctx.fillStyle = '#FEF9C3';
        ctx.fillRect(256, 12, 8, 8);
        ctx.fillStyle = pal.sky[0];
        ctx.fillRect(260, 12, 6, 7);
      }

      // 3. 원경 파도 (1층)
      const farBaseY = 66;
      drawWaveLayer(farBaseY, cfg.farAmp, 0.031, wavePhase * 0.55 + 1.1, {
        body: pal.farBody,
        foam: pal.farFoam,
      });

      // 4. 중경 파도 (2층) — 서퍼가 실제로 올라타는 기준 수면
      const midBaseY = 76;
      drawWaveLayer(midBaseY, cfg.midAmp, 0.042, wavePhase, {
        body: pal.midBody,
        light: pal.midLight,
        foam: pal.midFoam,
        sparkle: pal.sparkle,
      });

      // 5. 서퍼 & 물보라 (중경 파도 높이 & 기울기 실시간 추적)
      const midY = sampleWaveRaw(currentX, midBaseY, cfg.midAmp, 0.042, wavePhase);
      const yLeft = sampleWaveRaw(currentX - 8, midBaseY, cfg.midAmp, 0.042, wavePhase);
      const yRight = sampleWaveRaw(currentX + 8, midBaseY, cfg.midAmp, 0.042, wavePhase);
      const slopeAngle = Math.atan2(yRight - yLeft, 16);
      const clampedAngle = Math.max(-0.26, Math.min(0.26, slopeAngle));

      if (atlasReady) {
        const frames = atlasData.frames;
        let surferPool = frames.surfer_riding;
        if (mode === 'ENTRY') surferPool = frames.surfer_entry;
        if (mode === 'WIPEOUT') surferPool = frames.surfer_wipeout;

        const sFrame = surferPool[spriteFrameTick % surferPool.length];
        const sx = Math.round(currentX - sFrame.w / 2);
        const sy = Math.round(midY - sFrame.h + 7);

        const splashPool = frames.splash || [];
        if (splashPool.length >= 11) {
          if (mode === 'RIDING') {
            const sp = splashPool[7 + (spriteFrameTick % 4)];
            drawFrame(sp, sx - 16, Math.round(midY - 12), { w: 26, h: 18, alpha: 0.92 });
          } else if (mode === 'WIPEOUT') {
            const sp = splashPool[spriteFrameTick % 4];
            drawFrame(sp, sx + 4, Math.round(midY - 18), { w: 30, h: 26, alpha: 0.92 });
          }
        }

        drawFrame(sFrame, sx, sy, { rotate: clampedAngle });
      } else {
        drawFallbackSurfer(currentX, midY + 2, clampedAngle);
      }

      // 6. 근경 파도 (3층 — 보드 하단을 자연스럽게 감싸는 앞 물결)
      const nearBaseY = 89;
      drawWaveLayer(nearBaseY, cfg.nearAmp, 0.052, wavePhase * 1.35 + 2.4, {
        deep: pal.nearDeep,
        body: pal.nearBody,
        light: pal.nearLight,
        foam: pal.nearFoam,
        sparkle: pal.sparkle,
      });

      // 7. 픽셀 물보라 파티클
      spawnParticles(cfg, midBaseY, currentX, midY, mode);
      particles = particles.filter((p) => {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.08;
        p.life -= 1;
        if (p.life <= 0 || p.y > H) return false;
        ctx.fillStyle = p.life > 6 ? pal.spray : pal.sparkle;
        ctx.fillRect(Math.round(p.x), Math.round(p.y), p.size, p.size);
        return true;
      });

      // 8. 전경 좌·우 야자수 & 작은 바위 (env 아틀라스)
      if (atlasReady) {
        const leftPalm = getEnvFrame('palm_2', 1);
        const rightPalm = getEnvFrame('palm_4', 3);
        const leftRock = getEnvFrame('rock_1', 4);
        const rightRock = getEnvFrame('rock_2', 5);
        const sway = isStorm ? Math.round(Math.sin(animTick * 0.14) * 1.5) : 0;

        if (leftPalm) drawFrame(leftPalm, -6 + sway, H - 54, { w: 42, h: 54 });
        if (rightPalm) drawFrame(rightPalm, W - 36 - sway, H - 54, { w: 42, h: 54 });
        if (leftRock) drawFrame(leftRock, 8, H - 20, { w: 26, h: 17 });
        if (rightRock) drawFrame(rightRock, W - 34, H - 19, { w: 24, h: 16 });
      }
    }

    function loop(ts) {
      if (ts - lastSpriteTs >= SPRITE_FPS_MS) {
        lastSpriteTs = ts;
        spriteFrameTick += 1;
      }
      if (ts - lastScrollTs >= SCROLL_MS) {
        lastScrollTs = ts;
        renderFrame();
      }
      rafId = window.requestAnimationFrame(loop);
    }

    function init(canvas) {
      if (!canvas || ctx) return;
      canvas.width = W;
      canvas.height = H;
      ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      loadAtlas();
      renderFrame();
      rafId = window.requestAnimationFrame(loop);
    }

    function setState(nextHeight, nextTide, nextPos) {
      if (nextHeight) waveHeight = nextHeight;
      if (nextTide) tideDir = nextTide;
      if (nextPos) surferPos = nextPos;
      renderFrame();
    }

    return { init, setState };
  })();

  function applyTrendCardStyle(cardEl, labelEl, countEl, info) {
    const isUp = info.direction === 'UP';
    cardEl.className = isUp
      ? 'rounded-xl border border-teal-200 bg-teal-50/60 px-3 py-2 flex items-center justify-between gap-2'
      : 'rounded-xl border border-rose-200 bg-rose-50/50 px-3 py-2 flex items-center justify-between gap-2';
    labelEl.className = isUp
      ? 'text-xs font-bold text-teal-800 mt-0.5'
      : 'text-xs font-bold text-rose-700 mt-0.5';
    labelEl.textContent = `${isUp ? '▲' : '▼'} ${info.label_ko}`;
    countEl.className = isUp
      ? 'text-[10px] font-bold font-mono-num px-1.5 py-0.5 rounded bg-white border border-teal-200 text-teal-700 whitespace-nowrap'
      : 'text-[10px] font-bold font-mono-num px-1.5 py-0.5 rounded bg-white border border-rose-200 text-rose-700 whitespace-nowrap';
    countEl.textContent = `${info.up_count}/${info.total_count}`;
  }

  function renderMarketWave() {
    const wave = state.data.market_wave?.[state.currentMarket];
    if (!wave) return;

    pixelWave.init(el.wavePixelCanvas);
    pixelWave.setState(wave.wave_height, wave.tide_direction, wave.surfer_position);

    // 하단 상태 알약 (밤바다 다크 톤 배경에 맞춘 고대비 색상)
    el.waveHeightPill.textContent = `파도 · ${wave.wave_height_ko}`;
    const tideColor =
      wave.tide_direction === 'UP'
        ? 'text-cyan-300 border-cyan-500/50'
        : wave.tide_direction === 'DOWN'
        ? 'text-rose-300 border-rose-500/50'
        : 'text-blue-200 border-slate-600/80';
    el.tidePill.className = `px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-950/80 border shadow-sm whitespace-nowrap ${tideColor}`;
    el.tidePill.textContent = `조류 · ${wave.tide_direction_ko}`;

    const surferColor =
      wave.surfer_position === 'PEAK'
        ? 'text-amber-300 border-amber-500/50'
        : wave.surfer_position === 'RIDING'
        ? 'text-teal-300 border-teal-500/50'
        : 'text-sky-300 border-sky-500/50';
    el.surferPosPill.className = `px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-950/80 border shadow-sm whitespace-nowrap ${surferColor}`;
    el.surferPosPill.textContent = wave.surfer_position_ko;

    // 우측 메타 & 배지
    const marketLabel =
      state.currentMarket === 'KR'
        ? 'KR 국내'
        : state.currentMarket === 'US'
        ? 'US 미국'
        : state.currentMarket === 'CRYPTO'
        ? 'CRYPTO 코인'
        : 'ALL 통합';
    el.waveMarketBadge.textContent = marketLabel;

    const regime = state.data.market_regime?.[state.currentMarket];
    if (el.regimeBadge && regime) {
      el.regimeBadge.textContent = regime.label_ko;
      if (regime.status === 'BULL') {
        el.regimeBadge.className = 'px-2 py-0.5 rounded-md text-[10px] font-bold border bg-emerald-50 text-emerald-700 border-emerald-200 whitespace-nowrap';
      } else if (regime.status === 'BEAR') {
        el.regimeBadge.className = 'px-2 py-0.5 rounded-md text-[10px] font-bold border bg-rose-50 text-rose-700 border-rose-200 whitespace-nowrap';
      } else {
        el.regimeBadge.className = 'px-2 py-0.5 rounded-md text-[10px] font-bold border bg-amber-50 text-amber-700 border-amber-200 whitespace-nowrap';
      }
    }

    el.waveAvgVol.textContent = `${Number(wave.avg_volatility_pct).toFixed(2)}%`;
    el.waveAvgRsi.textContent = Number(wave.avg_rsi).toFixed(1);

    applyTrendCardStyle(el.trendShortCard, el.trendShortLabel, el.trendShortCount, wave.trends.short);
    applyTrendCardStyle(el.trendMidCard, el.trendMidLabel, el.trendMidCount, wave.trends.mid);
    applyTrendCardStyle(el.trendLongCard, el.trendLongLabel, el.trendLongCount, wave.trends.long);

    el.waveSummaryDot.className =
      wave.tide_direction === 'UP'
        ? 'w-2 h-2 rounded-full bg-teal-500 shrink-0'
        : wave.tide_direction === 'DOWN'
        ? 'w-2 h-2 rounded-full bg-rose-500 shrink-0'
        : 'w-2 h-2 rounded-full bg-slate-400 shrink-0';
    el.waveSummaryText.textContent = wave.summary_ko;
  }

  function renderNextDayPicks() {
    const sm = getCurrentSummary();
    const marketSignals = getMarketSignals();
    const candidates = marketSignals.filter((s) => s.status === 'CANDIDATE');
    const cautions = marketSignals.filter((s) => s.status === 'CAUTION');

    // 탭 카운트 & 선택 상태 갱신
    el.tabCandidateBtn.textContent = `관심 후보 (${candidates.length})`;
    el.tabCautionBtn.textContent = `매도·주의 점검 (${cautions.length})`;
    el.tabCandidateBtn.classList.toggle('is-selected', state.pickTab === 'CANDIDATE');
    el.tabCautionBtn.classList.toggle('is-selected', state.pickTab === 'CAUTION');
    el.tabCandidateBtn.setAttribute('aria-selected', String(state.pickTab === 'CANDIDATE'));
    el.tabCautionBtn.setAttribute('aria-selected', String(state.pickTab === 'CAUTION'));

    if (state.pickTab === 'CAUTION') {
      el.pickSubLabel.textContent = '보유 시 리스크 점검 참고용 (매도 추천 아님)';
      el.pickCashBadge.textContent = `주의 ${cautions.length}종목`;
      el.pickCashBadge.className = cautions.length > 0
        ? 'px-2 py-1 rounded-lg text-[11px] font-semibold font-mono-num bg-orange-50 text-orange-700 border border-orange-200 shrink-0 whitespace-nowrap'
        : 'px-2 py-1 rounded-lg text-[11px] font-semibold font-mono-num bg-gray-100 text-gray-700 shrink-0 whitespace-nowrap';

      if (cautions.length === 0) {
        el.nextDayPickList.innerHTML = `
          <div class="flex-1 rounded-xl border border-dashed border-gray-300 bg-gray-50/70 p-5 flex flex-col items-center justify-center text-center">
            <p class="text-xs font-bold text-gray-700">현재 주의 점검 대상 종목이 없습니다</p>
            <p class="text-[11px] text-gray-500 mt-1">단기 이탈·RSI 과열·거래량 실린 음봉 하락 조건에 해당하지 않습니다.</p>
          </div>
        `;
        return;
      }

      el.nextDayPickList.innerHTML = cautions
        .map((item) => {
          const mb = getMarketBadge(item.market);
          const cBadges = item.caution_badges || [];
          return `
            <div class="rounded-xl border border-orange-200/90 bg-orange-50/35 p-3 hover:bg-orange-50/65 transition">
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="px-1.5 py-0.5 rounded text-[10px] font-bold border ${mb.cls}">
                      ${mb.text}
                    </span>
                    <span class="text-xs font-bold text-gray-900 truncate">${escapeHtml(item.name)}</span>
                    <span class="text-[11px] font-mono-num text-gray-500">${escapeHtml(item.symbol)}</span>
                  </div>
                  <div class="mt-1.5 flex flex-wrap gap-1">
                    ${cBadges
                      .map(
                        (b) =>
                          `<span class="px-1.5 py-0.5 rounded bg-white border border-orange-200 text-[10px] font-semibold text-orange-700">${escapeHtml(b)}</span>`
                      )
                      .join('')}
                  </div>
                </div>
                <div class="text-right shrink-0">
                  <div class="text-xs font-bold font-mono-num text-gray-900">
                    ${formatPrice(item.close, item.currency)}
                  </div>
                  <div class="text-[11px] font-semibold font-mono-num ${getReturnTextColor(item.daily_change_pct)}">
                    ${formatSignedPct(item.daily_change_pct)}
                  </div>
                </div>
              </div>
              <p class="mt-2 pt-2 border-t border-orange-200/60 text-[11px] text-orange-900/80 leading-snug">
                ${escapeHtml(item.reason_ko)}
              </p>
            </div>
          `;
        })
        .join('');
      return;
    }

    el.pickSubLabel.textContent = '조건 충족 후보(Candidate) · 가상 비중 기준';
    el.pickCashBadge.textContent = `현금 ${sm.cash_weight_pct.toFixed(1)}%`;
    el.pickCashBadge.className = 'px-2 py-1 rounded-lg text-[11px] font-semibold font-mono-num bg-gray-100 text-gray-700 shrink-0 whitespace-nowrap';

    if (candidates.length === 0) {
      el.nextDayPickList.innerHTML = `
        <div class="flex-1 rounded-xl border border-dashed border-gray-300 bg-gray-50/70 p-5 flex flex-col items-center justify-center text-center">
          <div class="w-9 h-9 rounded-full bg-gray-200 text-gray-500 flex items-center justify-center mb-2">
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          <p class="text-xs font-bold text-gray-700">현재 조건 충족 후보가 없습니다</p>
          <p class="text-[11px] text-gray-500 mt-1">가상 자금은 100% 현금 관망 상태로 유지됩니다.</p>
        </div>
      `;
      return;
    }

    el.nextDayPickList.innerHTML = candidates
      .map((item) => {
        const mb = getMarketBadge(item.market);
        const isBounce = item.strategy_type === 'BOUNCE';
        const strategyBadge = isBounce
          ? '<span class="px-1.5 py-0.5 rounded text-[10px] font-bold border bg-purple-50 text-purple-700 border-purple-200">[저점 반등]</span>'
          : '<span class="px-1.5 py-0.5 rounded text-[10px] font-bold border bg-blue-50 text-blue-700 border-blue-200">[추세 추종]</span>';
        const weightPct = item.live_weight ?? item.weights?.[state.currentMarket] ?? 0;
        const allocKrw = item.live_allocated_krw ?? item.allocated_krw?.[state.currentMarket] ?? 0;
        const badges = (item.badges || []).slice(0, 3);
        const cardBorder = isBounce
          ? 'border-purple-200/80 bg-purple-50/25 hover:bg-purple-50/50'
          : 'border-emerald-200/80 bg-emerald-50/30 hover:bg-emerald-50/60';
        const regimeNote = item.regime_reduced
          ? '<span class="ml-1.5 text-[10px] font-semibold text-amber-700">(지수 약세 · 비중 50%)</span>'
          : '';
        return `
          <div class="rounded-xl border ${cardBorder} p-3 transition">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="px-1.5 py-0.5 rounded text-[10px] font-bold border ${mb.cls}">
                    ${mb.text}
                  </span>
                  <span class="text-xs font-bold text-gray-900 truncate">${escapeHtml(item.name)}</span>
                  ${strategyBadge}
                  <span class="text-[11px] font-mono-num text-gray-500">${escapeHtml(item.symbol)}</span>
                </div>
                <div class="mt-1.5 flex flex-wrap gap-1">
                  ${badges
                    .map(
                      (b) =>
                        `<span class="px-1.5 py-0.5 rounded bg-white border border-gray-200 text-[10px] font-medium text-gray-700">${escapeHtml(b)}</span>`
                    )
                    .join('')}
                </div>
              </div>

              <div class="text-right shrink-0">
                <div class="text-xs font-bold font-mono-num text-gray-900">
                  ${formatPrice(item.close, item.currency)}
                </div>
                <div class="text-[11px] font-semibold font-mono-num ${getReturnTextColor(item.daily_change_pct)}">
                  ${formatSignedPct(item.daily_change_pct)}
                </div>
              </div>
            </div>

            <div class="mt-2 pt-2 border-t border-gray-200/60 flex items-center justify-between gap-2 text-[11px]">
              <span class="text-gray-600">가상 배분 비중${regimeNote}</span>
              <span class="font-bold font-mono-num text-indigo-700 shrink-0">
                ${weightPct.toFixed(1)}% (${formatKrw(allocKrw)})
              </span>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderEquityChart() {
    const sm = getCurrentSummary();
    const bt = sm.backtest_stats;
    const curve = state.data.equity_curves[state.currentMarket] || [];
    const startCap = state.data.meta.initial_capital_krw || 10000000;

    el.statTotalReturn.textContent = formatSignedPct(bt.total_return_pct);
    el.statTotalReturn.className = `ml-1.5 font-bold font-mono-num ${getReturnTextColor(bt.total_return_pct)}`;
    if (el.statTotalReturnInline) {
      el.statTotalReturnInline.textContent = formatSignedPct(bt.total_return_pct);
      const inlineTone =
        bt.total_return_pct > 0
          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
          : bt.total_return_pct < 0
          ? 'bg-rose-50 text-rose-700 border-rose-200'
          : 'bg-gray-100 text-gray-700 border-gray-200';
      el.statTotalReturnInline.className = `px-2 py-0.5 rounded-full text-[11px] font-bold font-mono-num border whitespace-nowrap ${inlineTone}`;
    }
    el.statMdd.textContent = formatSignedPct(bt.max_drawdown_pct);
    el.statMdd.className = `ml-1.5 font-bold font-mono-num ${bt.max_drawdown_pct < 0 ? 'text-rose-600' : 'text-gray-700'}`;
    el.statWinRate.textContent = `${Number(bt.win_rate_pct).toFixed(1)}%`;

    const labels = curve.map((pt) => pt.date.slice(5)); // MM-DD
    const fullDates = curve.map((pt) => pt.date);
    const equityValues = curve.map((pt) => pt.equity);
    const baselineValues = curve.map(() => startCap);

    const isPositive = bt.total_return_pct >= 0;
    const lineColor = isPositive ? '#0D9488' : '#DC2626';
    const ctx = el.equityChart.getContext('2d');

    const gradient = ctx.createLinearGradient(0, 0, 0, 260);
    if (isPositive) {
      gradient.addColorStop(0, 'rgba(13, 148, 136, 0.24)');
      gradient.addColorStop(1, 'rgba(13, 148, 136, 0.01)');
    } else {
      gradient.addColorStop(0, 'rgba(220, 38, 38, 0.20)');
      gradient.addColorStop(1, 'rgba(220, 38, 38, 0.01)');
    }

    const allVals = [...equityValues, startCap];
    const minVal = Math.min(...allVals);
    const maxVal = Math.max(...allVals);
    const pad = Math.max((maxVal - minVal) * 0.22, startCap * 0.008);

    if (state.chart) {
      state.chart.data.labels = labels;
      state.chart.data.datasets[0].data = equityValues;
      state.chart.data.datasets[0].borderColor = lineColor;
      state.chart.data.datasets[0].backgroundColor = gradient;
      state.chart.data.datasets[0].pointHoverBackgroundColor = lineColor;
      state.chart.data.datasets[1].data = baselineValues;
      state.chart.options.scales.y.min = Math.floor((minVal - pad) / 10000) * 10000;
      state.chart.options.scales.y.max = Math.ceil((maxVal + pad) / 10000) * 10000;
      state.chart._customMeta = { fullDates, curve, startCap };
      state.chart.update();
      return;
    }

    state.chart = new Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: '가상 검증 자산',
            data: equityValues,
            borderColor: lineColor,
            backgroundColor: gradient,
            borderWidth: 2.5,
            fill: true,
            tension: 0.28,
            pointRadius: 0,
            pointHoverRadius: 5,
            pointHoverBackgroundColor: lineColor,
            pointHoverBorderColor: '#FFFFFF',
            pointHoverBorderWidth: 2,
          },
          {
            label: '시작 기준선 (10,000,000원)',
            data: baselineValues,
            borderColor: '#9CA3AF',
            borderWidth: 1.5,
            borderDash: [5, 5],
            fill: false,
            pointRadius: 0,
            pointHoverRadius: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          mode: 'index',
          intersect: false,
        },
        plugins: {
          legend: {
            display: true,
            position: 'top',
            align: 'end',
            labels: {
              usePointStyle: true,
              boxWidth: 8,
              font: { size: 11, family: 'Pretendard, Inter, sans-serif' },
              color: '#4B5563',
            },
          },
          tooltip: {
            backgroundColor: '#111827',
            titleColor: '#F9FAFB',
            bodyColor: '#F3F4F6',
            padding: 12,
            cornerRadius: 10,
            displayColors: false,
            titleFont: { family: 'JetBrains Mono, monospace', size: 12, weight: 'bold' },
            bodyFont: { family: 'Pretendard, Inter, sans-serif', size: 12 },
            callbacks: {
              title(items) {
                const idx = items[0]?.dataIndex ?? 0;
                const meta = state.chart?._customMeta;
                return meta?.fullDates?.[idx] || items[0]?.label || '';
              },
              label(item) {
                if (item.datasetIndex !== 0) return null;
                const meta = state.chart?._customMeta;
                const pt = meta?.curve?.[item.dataIndex];
                if (!pt) return '';
                return [
                  `가상 자산: ${formatKrw(pt.equity)}`,
                  `기준 대비 수익률: ${formatSignedPct(pt.return_pct)}`,
                  `당일 보유 후보: ${pt.active_count}개 종목`,
                ];
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: {
              color: '#6B7280',
              font: { family: 'JetBrains Mono, monospace', size: 10 },
              maxTicksLimit: window.innerWidth < 640 ? 5 : 8,
            },
          },
          y: {
            min: Math.floor((minVal - pad) / 10000) * 10000,
            max: Math.ceil((maxVal + pad) / 10000) * 10000,
            grid: { color: '#F1F5F9' },
            ticks: {
              color: '#6B7280',
              font: { family: 'JetBrains Mono, monospace', size: 10 },
              callback(val) {
                return `${(Number(val) / 10000).toLocaleString('ko-KR')}만`;
              },
            },
          },
        },
      },
    });
    state.chart._customMeta = { fullDates, curve, startCap };
  }

  function renderLedger() {
    let rows = getMarketSignals();
    if (state.ledgerFilter !== 'ALL') {
      rows = rows.filter((s) => s.status === state.ledgerFilter);
    }

    document.querySelectorAll('.ledger-pill').forEach((btn) => {
      btn.classList.toggle('is-selected', btn.dataset.ledger === state.ledgerFilter);
    });

    if (rows.length === 0) {
      el.ledgerBody.innerHTML = `
        <tr>
          <td colspan="8" class="py-10 text-center text-xs text-gray-500">
            선택한 조건에 해당하는 종목이 없습니다.
          </td>
        </tr>
      `;
      return;
    }

    el.ledgerBody.innerHTML = rows
      .map((item) => {
        const isCandidate = item.status === 'CANDIDATE';
        const isCaution = item.status === 'CAUTION';
        const mb = getMarketBadge(item.market);
        const statusBadge = isCandidate
          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
          : isCaution
          ? 'bg-orange-50 text-orange-700 border-orange-200'
          : item.filter_stage === 'RISK'
          ? 'bg-rose-50 text-rose-700 border-rose-200'
          : 'bg-amber-50 text-amber-700 border-amber-200';

        const tr = item.trends || { short: 'DOWN', mid: 'DOWN', long: 'DOWN' };
        const miniBadge = (label, dir) =>
          dir === 'UP'
            ? `<span class="px-1.5 py-0.5 rounded bg-teal-50 text-teal-700 border border-teal-200 text-[10px] font-bold">${label}↑</span>`
            : `<span class="px-1.5 py-0.5 rounded bg-rose-50 text-rose-600 border border-rose-200 text-[10px] font-bold">${label}↓</span>`;
        const trendMiniHtml = `<div class="inline-flex items-center gap-1">${miniBadge('단', tr.short)}${miniBadge('중', tr.mid)}${miniBadge('장', tr.long)}</div>`;
        const rsiClass =
          item.rsi > 70
            ? 'text-rose-600 font-bold'
            : item.rsi >= 60
            ? 'text-amber-600 font-semibold'
            : 'text-gray-800';
        const volClass =
          item.volume_ratio >= 1.2
            ? 'text-emerald-600 font-bold'
            : item.volume_ratio < 0.7
            ? 'text-rose-600 font-semibold'
            : 'text-gray-700';

        return `
          <tr class="hover:bg-gray-50/90 transition">
            <td class="py-3 px-3">
              <span class="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold border ${mb.cls}">
                ${mb.text}
              </span>
            </td>
            <td class="py-3 px-3">
              <div class="font-bold text-gray-900">${escapeHtml(item.name)}</div>
              <div class="text-[11px] font-mono-num text-gray-500">${escapeHtml(item.symbol)}</div>
            </td>
            <td class="py-3 px-3 text-right font-mono-num">
              <div class="font-bold text-gray-900">${formatPrice(item.close, item.currency)}</div>
              <div class="text-[11px] font-semibold ${getReturnTextColor(item.daily_change_pct)}">
                ${formatSignedPct(item.daily_change_pct)}
              </div>
            </td>
            <td class="py-3 px-3 text-center whitespace-nowrap">
              ${trendMiniHtml}
            </td>
            <td class="py-3 px-3 text-right font-mono-num ${volClass}">
              ${Number(item.volume_ratio).toFixed(2)}x
            </td>
            <td class="py-3 px-3 text-right font-mono-num ${rsiClass}">
              ${Number(item.rsi).toFixed(1)}
            </td>
            <td class="py-3 px-3 text-center">
              <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold font-mono-num border ${statusBadge}">
                ${escapeHtml(item.status)}
              </span>
            </td>
            <td class="py-3 px-3 text-gray-700 leading-relaxed">
              ${isCandidate
                ? item.strategy_type === 'BOUNCE'
                  ? '<span class="inline-flex items-center px-1.5 py-0.5 mr-1.5 rounded text-[10px] font-bold border bg-purple-50 text-purple-700 border-purple-200">[저점반등]</span>'
                  : '<span class="inline-flex items-center px-1.5 py-0.5 mr-1.5 rounded text-[10px] font-bold border bg-blue-50 text-blue-700 border-blue-200">[추세]</span>'
                : ''
              }${escapeHtml(item.reason_ko)}
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function renderAll() {
    renderHeader();
    renderMarketWave();
    renderAgentSidebar();
    renderPipelineState();
    renderNextDayPicks();
    renderEquityChart();
    renderLedger();
  }

  function startReplayTimer() {
    stopReplayTimer();
    state.replayTimer = window.setInterval(() => {
      if (!state.isPlaying || !state.data) return;
      state.activeStep = (state.activeStep + 1) % AGENTS.length;
      renderPipelineState();
    }, 1400);
  }

  function stopReplayTimer() {
    if (state.replayTimer !== null) {
      window.clearInterval(state.replayTimer);
      state.replayTimer = null;
    }
  }

  function setSectionCollapsed(sectionEl, collapsed) {
    if (!sectionEl) return;
    sectionEl.classList.toggle('is-collapsed', collapsed);
    const btn = sectionEl.querySelector('.collapse-toggle-btn');
    if (btn) {
      btn.setAttribute('aria-expanded', String(!collapsed));
      btn.textContent = collapsed ? '펼치기 ▾' : '접기 ▴';
    }
    if (!collapsed && sectionEl.dataset.collapsible === 'equity') {
      window.requestAnimationFrame(() => {
        if (state.chart) {
          state.chart.resize();
          state.chart.update('none');
        }
      });
    }
  }

  function initCollapsibles() {
    const sections = document.querySelectorAll('[data-collapsible]');
    const startCollapsed = window.innerWidth <= 1024;
    sections.forEach((sec) => {
      setSectionCollapsed(sec, startCollapsed);
      const btn = sec.querySelector('.collapse-toggle-btn');
      if (btn) {
        btn.addEventListener('click', () => {
          const isCollapsed = sec.classList.contains('is-collapsed');
          setSectionCollapsed(sec, !isCollapsed);
        });
      }
    });
  }

  function bindEvents() {
    initCollapsibles();
    el.playPauseBtn.addEventListener('click', () => {
      state.isPlaying = !state.isPlaying;
      renderPipelineState();
      if (state.isPlaying) {
        startReplayTimer();
      } else {
        stopReplayTimer();
      }
    });

    document.querySelectorAll('.market-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMarket = btn.dataset.market;
        if (nextMarket === state.currentMarket || !state.data) return;
        state.currentMarket = nextMarket;
        renderAll();
      });
    });

    document.querySelectorAll('.ledger-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.ledgerFilter = btn.dataset.ledger;
        if (!state.data) return;
        renderLedger();
      });
    });

    document.querySelectorAll('.pick-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.pickTab;
        if (!nextTab || nextTab === state.pickTab || !state.data) return;
        state.pickTab = nextTab;
        renderNextDayPicks();
      });
    });

    const onLiveFilterChange = () => {
      state.filters.wick = Boolean(el.filterWick?.checked);
      state.filters.bounce = Boolean(el.filterBounce?.checked);
      state.filters.regime = Boolean(el.filterRegime?.checked);
      if (!state.data) return;
      renderHeader();
      renderAgentSidebar();
      renderPipelineState();
      renderNextDayPicks();
      renderLedger();
    };
    el.filterWick?.addEventListener('change', onLiveFilterChange);
    el.filterBounce?.addEventListener('change', onLiveFilterChange);
    el.filterRegime?.addEventListener('change', onLiveFilterChange);
  }

  function showError(message) {
    el.errorBanner.classList.remove('hidden');
    el.errorBannerMsg.textContent = message;
  }

  async function init() {
    bindEvents();

    try {
      const response = await fetch('./data/market_signals.json');
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} (${response.statusText})`);
      }
      const data = await response.json();
      if (!data || !data.summary || !data.signals) {
        throw new Error('JSON 형식이 올바르지 않습니다.');
      }
      state.data = data;

      if (data.meta?.disclaimer) {
        el.disclaimerText.textContent = `※ ${data.meta.disclaimer}`;
      }
      if (data.meta?.generated_at) {
        el.generatedAtText.textContent = `Updated ${data.meta.generated_at.replace('T', ' ').slice(0, 16)}`;
      }

      renderAll();
      startReplayTimer();
    } catch (err) {
      const isFileProto = window.location.protocol === 'file:';
      const guide = isFileProto
        ? 'index.html을 파일로 직접 열면 브라우저 보안 정책으로 JSON을 읽을 수 없습니다. VS Code에서 index.html을 열고 우측 하단 Go Live(Live Server)로 실행해 주세요.'
        : '먼저 fetch_and_analyze.py를 실행해 ./data/market_signals.json 파일을 생성한 뒤 새로고침해 주세요.';
      showError(`${guide} (원인: ${err.message})`);
    }
  }

  init();
})();
