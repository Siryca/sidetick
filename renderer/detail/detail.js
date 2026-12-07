import { $, applyTheme, fmtPrice, fmtPct, toneOf as tone } from '../shared/core.js';

const st = window.sideTick;

window.addEventListener('error', (e) => { window.__err = `${e.message} @${e.filename}:${e.lineno}`; });
window.addEventListener('unhandledrejection', (e) => { window.__err = String(e.reason && e.reason.message ? e.reason.message : e.reason); });

const state = {
  item: null,
  bounds: { x: 0, y: 0, width: 420, height: 540 },
  period: 'trend',
  indicator: 'MACD',
  overlay: null,
  trend: null,
  bars: null,
  chart: null,
  frame: null,
  config: null,
  indicators: { ma: [5, 10, 20, 60], macd: [12, 26, 9], kdj: [9, 3, 3], rsi: [6, 12, 24], boll: [20, 2], vol: [5, 10] },
  requestKey: ''
};

const MARKETS = { stock: 'A股', index: '指数', board: '板块', futures: '期货' };

/* ---------------- 头部 ---------------- */
function paintQuote(q) {
  if (!q) return;
  const t = tone(q.changePct);
  $('d-price').textContent = fmtPrice(q.price, state.item?.market);
  $('d-price').className = `big num ${t}`;
  $('d-change').textContent = Number.isFinite(q.change) ? `${q.change >= 0 ? '+' : ''}${q.change.toFixed(2)}` : '—';
  $('d-change').className = `num ${t}`;
  $('d-pct').textContent = fmtPct(q.changePct);
  $('d-pct').className = `num ${t}`;
  $('d-high').textContent = `高 ${fmtPrice(q.high, state.item?.market)}`;
  $('d-low').textContent = `低 ${fmtPrice(q.low, state.item?.market)}`;
  const amount = q.amount || 0;
  $('d-amount').textContent = `额 ${amount >= 1e8 ? (amount / 1e8).toFixed(1) + '亿' : amount >= 1e4 ? (amount / 1e4).toFixed(0) + '万' : amount ? amount.toFixed(0) : '—'}`;
}

async function refreshHeader() {
  if (!state.item) return;
  $('d-name').textContent = state.item.name || state.item.code;
  $('d-code').textContent = `${state.item.code} · ${MARKETS[state.item.market] || ''}`;
  const snap = await st.getSnapshot();
  const q = (snap || []).find((x) => x.id === state.item.id);
  paintQuote(q);
}

/* ---------------- 指标计算 ---------------- */
function ema(values, n) {
  const k = 2 / (n + 1);
  const out = [];
  let prev = values[0] || 0;
  for (let i = 0; i < values.length; i++) {
    prev = i === 0 ? values[0] : values[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

function macdSeries(prices, fast = 12, slow = 26, signal = 9) {
  const ef = ema(prices, fast);
  const es = ema(prices, slow);
  const dif = prices.map((_, i) => ef[i] - es[i]);
  const dea = ema(dif, signal);
  const hist = dif.map((v, i) => v - dea[i]);
  return { dif, dea, hist };
}

/* ---------------- 分时图 ---------------- */
/** 明暗主题下的辅助色，canvas 绘制与 klinecharts 样式共用 */
function themeInk() {
  const light = document.documentElement.dataset.theme === 'light';
  return {
    light,
    grid: light ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.05)',
    gridSoft: light ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.05)',
    axis: light ? 'rgba(0,0,0,0.16)' : 'rgba(255,255,255,0.10)',
    dashed: light ? 'rgba(0,0,0,0.32)' : 'rgba(255,255,255,0.18)',
    avg: light ? 'rgba(0,0,0,0.42)' : 'rgba(255,255,255,0.30)',
    zero: light ? 'rgba(0,0,0,0.18)' : 'rgba(255,255,255,0.12)',
    label: light ? '#5C626C' : '#6B7178',
    sep: light ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.06)',
    cross: light ? 'rgba(0,0,0,0.30)' : 'rgba(255,255,255,0.25)',
    tipBg: light ? '#EDEEF1' : '#22262C',
    tipText: light ? '#1B1D21' : '#E8EAED'
  };
}

function setupCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = Math.max(1, Math.round(w * dpr));
  canvas.height = Math.max(1, Math.round(h * dpr));
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function drawTrend(data) {
  const canvas = $('trend-canvas');
  const { ctx, w, h } = setupCanvas(canvas);
  const ink = themeInk();
  const pts = data.points || [];
  if (pts.length < 2) {
    ctx.fillStyle = ink.label;
    ctx.font = '11px "Microsoft YaHei UI"';
    ctx.textAlign = 'center';
    ctx.fillText('暂无分时数据', w / 2, h / 2);
    return;
  }

  const pad = { l: 4, r: 46, t: 10, b: 15 };
  const preClose = data.preClose || pts[0].price;
  const prices = pts.map((p) => p.price);
  const max = Math.max(...prices, preClose);
  const min = Math.min(...prices, preClose);
  const span = max - min || 1;
  const y = (v) => pad.t + ((max - v) / span) * (h - pad.t - pad.b);
  const x = (i) => pad.l + (i / (pts.length - 1)) * (w - pad.l - pad.r);

  // 网格
  ctx.strokeStyle = ink.grid;
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const gy = pad.t + (i / 4) * (h - pad.t - pad.b);
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(w - pad.r, gy);
    ctx.stroke();
  }

  // 五日分时：每跨一个交易日画一条淡淡的竖线，并在底部标日期
  if (data.fiveDay) {
    ctx.font = '8px Consolas, monospace';
    ctx.fillStyle = ink.label;
    ctx.textAlign = 'left';
    let prevDay = '';
    pts.forEach((p, i) => {
      const day = String(p.time || '').slice(0, 5);
      if (day && prevDay && day !== prevDay) {
        ctx.strokeStyle = ink.sep;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x(i), pad.t);
        ctx.lineTo(x(i), h - pad.b);
        ctx.stroke();
        if (i < pts.length - 8) ctx.fillText(day, x(i) + 3, h - 16);
      }
      if (day) prevDay = day;
    });
  }

  // 昨收线
  ctx.strokeStyle = ink.dashed;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(0, y(preClose));
  ctx.lineTo(w - pad.r, y(preClose));
  ctx.stroke();
  ctx.setLineDash([]);

  const last = prices[prices.length - 1];
  const up = last >= preClose;
  const lineColor = up ? '#F0565C' : '#2FA36B';
  const areaColor = up ? 'rgba(240,86,92,0.12)' : 'rgba(47,163,107,0.12)';

  // 面积
  const grad = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
  grad.addColorStop(0, areaColor);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(x(0), h - pad.b);
  pts.forEach((p, i) => ctx.lineTo(x(i), y(p.price)));
  ctx.lineTo(x(pts.length - 1), h - pad.b);
  ctx.closePath();
  ctx.fill();

  // 价格线
  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  pts.forEach((p, i) => {
    if (i === 0) ctx.moveTo(x(i), y(p.price));
    else ctx.lineTo(x(i), y(p.price));
  });
  ctx.stroke();

  // 均价线（累计成交均价，平滑无毛刺）
  const avgs = [];
  let acc = 0;
  pts.forEach((p, i) => {
    acc += p.price;
    avgs.push(acc / (i + 1));
  });
  ctx.strokeStyle = ink.avg;
  ctx.lineWidth = 1;
  ctx.beginPath();
  avgs.forEach((v, i) => {
    if (i === 0) ctx.moveTo(x(i), y(v));
    else ctx.lineTo(x(i), y(v));
  });
  ctx.stroke();

  // 右侧刻度
  ctx.fillStyle = ink.label;
  ctx.font = '8px Consolas, monospace';
  ctx.textAlign = 'left';
  [[max, pad.t + 8], [preClose, y(preClose)], [min, h - pad.b]].forEach(([v, py]) => {
    ctx.fillText(fmtPrice(v, state.item?.market), w - pad.r + 6, py + 3);
  });

  // 底部时间
  ctx.font = '9px Consolas, monospace';
  const first = pts[0].time || '';
  const lastT = pts[pts.length - 1].time || '';
  ctx.textAlign = 'left';
  ctx.fillText(first, pad.l, h - 3);
  ctx.textAlign = 'right';
  ctx.fillText(lastT, w - pad.r, h - 3);
}

/* ---------------- 副图 ---------------- */
function drawSubMacd(points) {
  const canvas = $('sub-canvas');
  const { ctx, w, h } = setupCanvas(canvas);
  const ink = themeInk();
  if (!points || points.length < 2) return;

  const prices = points.map((p) => p.price);
  const [f, s, sig] = state.indicators.macd || [12, 26, 9];
  const { dif, dea, hist } = macdSeries(prices, f, s, sig);
  const maxAbs = Math.max(
    1e-6,
    ...hist.map(Math.abs),
    ...dif.map(Math.abs),
    ...dea.map(Math.abs),
  );
  const mid = h / 2 + 4;
  const amp = h / 2 - 8;
  const step = (w - 46) / points.length;

  // 零轴
  ctx.strokeStyle = ink.zero;
  ctx.beginPath();
  ctx.moveTo(0, mid);
  ctx.lineTo(w - 46, mid);
  ctx.stroke();

  // 柱
  hist.forEach((v, i) => {
    const bh = (Math.abs(v) / maxAbs) * amp;
    ctx.fillStyle = v >= 0 ? 'rgba(240,86,92,0.55)' : 'rgba(47,163,107,0.55)';
    const bw = Math.max(1.5, step - 1.6);
    ctx.fillRect(i * step + 2, v >= 0 ? mid - bh : mid, bw, bh);
  });

  // DIF / DEA
  const yOf = (v) => mid - (v / maxAbs) * amp * 0.9;
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#D9B26A';
  ctx.beginPath();
  dif.forEach((v, i) => {
    if (i === 0) ctx.moveTo(i * step + 2, yOf(v));
    else ctx.lineTo(i * step + 2, yOf(v));
  });
  ctx.stroke();

  ctx.strokeStyle = '#7FA9F0';
  ctx.beginPath();
  dea.forEach((v, i) => {
    if (i === 0) ctx.moveTo(i * step + 2, yOf(v));
    else ctx.lineTo(i * step + 2, yOf(v));
  });
  ctx.stroke();

  const lastIdx = dif.length - 1;
  $('sub-val').textContent = `DIF ${dif[lastIdx].toFixed(2)}  DEA ${dea[lastIdx].toFixed(2)}  MACD ${hist[lastIdx].toFixed(2)}`;
}

function drawSubVol(points) {
  const canvas = $('sub-canvas');
  const { ctx, w, h } = setupCanvas(canvas);
  if (!points || points.length < 2) return;
  const vols = points.map((p) => p.volume || 0);
  const max = Math.max(...vols, 1);
  const step = (w - 46) / points.length;
  const baseY = h - 8;
  vols.forEach((v, i) => {
    const bh = (v / max) * (h - 16);
    ctx.fillStyle = 'rgba(139,145,152,0.55)';
    const bw = Math.max(1.5, step - 1.6);
    ctx.fillRect(i * step + 2, baseY - bh, bw, bh);
  });
  $('sub-val').textContent = `VOL ${(vols[vols.length - 1] || 0).toLocaleString()}`;
}

function drawSubKdj(points) {
  const canvas = $('sub-canvas');
  const { ctx, w, h } = setupCanvas(canvas);
  const ink = themeInk();
  if (!points || points.length < 2) return;
  const prices = points.map((p) => p.price);
  const [n, kn, dn] = state.indicators.kdj || [9, 3, 3];
  const k = [];
  const d = [];
  let prevK = 50;
  let prevD = 50;
  for (let i = 0; i < prices.length; i++) {
    const win = prices.slice(Math.max(0, i - n + 1), i + 1);
    const hi = Math.max(...win);
    const lo = Math.min(...win);
    const rsv = hi === lo ? 50 : ((prices[i] - lo) / (hi - lo)) * 100;
    prevK = ((kn - 1) / kn) * prevK + (1 / kn) * rsv;
    prevD = ((dn - 1) / dn) * prevD + (1 / dn) * prevK;
    k.push(prevK);
    d.push(prevD);
  }
  const step = (w - 46) / points.length;
  const yOf = (v) => h - 8 - (v / 100) * (h - 16);
  [20, 50, 80].forEach((v) => {
    ctx.strokeStyle = ink.gridSoft;
    ctx.beginPath();
    ctx.moveTo(0, yOf(v));
    ctx.lineTo(w - 46, yOf(v));
    ctx.stroke();
  });
  ctx.strokeStyle = '#D9B26A';
  ctx.beginPath();
  k.forEach((v, i) => {
    if (i === 0) ctx.moveTo(i * step + 2, yOf(v));
    else ctx.lineTo(i * step + 2, yOf(v));
  });
  ctx.stroke();
  ctx.strokeStyle = '#7FA9F0';
  ctx.beginPath();
  d.forEach((v, i) => {
    if (i === 0) ctx.moveTo(i * step + 2, yOf(v));
    else ctx.lineTo(i * step + 2, yOf(v));
  });
  ctx.stroke();
  $('sub-val').textContent = `K ${k[k.length - 1].toFixed(1)}  D ${d[d.length - 1].toFixed(1)}`;
}

/** RSI(n…)，Wilder 平滑；设置里可以填多条，这里一条一条画 */
function drawSubRsi(points) {
  const canvas = $('sub-canvas');
  const { ctx, w, h } = setupCanvas(canvas);
  const ink = themeInk();
  const params = (state.indicators.rsi || [6, 12, 24]).slice(0, 3);
  const maxN = Math.max(...params);
  if (!points || points.length < maxN + 1) {
    $('sub-val').textContent = 'RSI 数据不足';
    return;
  }
  const prices = points.map((p) => p.price);
  const step = (w - 46) / prices.length;
  const yOf = (v) => h - 8 - (v / 100) * (h - 16);
  ctx.lineWidth = 1;
  ctx.strokeStyle = ink.gridSoft;
  [30, 50, 70].forEach((v) => {
    ctx.beginPath();
    ctx.moveTo(0, yOf(v));
    ctx.lineTo(w - 46, yOf(v));
    ctx.stroke();
  });

  const colors = ['#D9B26A', '#7FA9F0', '#C77DBB'];
  const labels = [];
  params.forEach((n, idx) => {
    let gain = 0;
    let loss = 0;
    const series = new Array(prices.length).fill(null);
    for (let i = 1; i < prices.length; i++) {
      const ch = prices[i] - prices[i - 1];
      const up = ch > 0 ? ch : 0;
      const dn = ch < 0 ? -ch : 0;
      if (i <= n) {
        gain += up;
        loss += dn;
      } else {
        gain = (gain * (n - 1) + up) / n;
        loss = (loss * (n - 1) + dn) / n;
      }
      if (i >= n) series[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    }
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = colors[idx % colors.length];
    ctx.beginPath();
    let started = false;
    series.forEach((v, i) => {
      if (v == null) return;
      const x = i * step + 2;
      const y = yOf(v);
      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    const last = series.filter((v) => v != null).pop();
    labels.push(`RSI${n} ${last ? last.toFixed(0) : '—'}`);
  });
  $('sub-val').textContent = labels.join('  ');
}

/* ---------------- K 线 ---------------- */
function chartStyles() {  const ink = themeInk();
  const mono = 'Consolas, monospace';
  return {
    grid: {
      horizontal: { color: ink.grid, size: 1, style: 'solid' },
      vertical: { color: ink.grid, size: 1, style: 'solid' }
    },
    candle: {
      type: 'candle_solid',
      bar: {
        upColor: '#F0565C', downColor: '#2FA36B',
        upBorderColor: '#F0565C', downBorderColor: '#2FA36B',
        upWickColor: '#F0565C', downWickColor: '#2FA36B'
      },
      priceMark: {
        high: { color: ink.label, text: { size: 8, family: mono } },
        low: { color: ink.label, text: { size: 8, family: mono } },
        last: { upColor: '#F0565C', downColor: '#2FA36B', text: { color: '#FFFFFF', size: 9, family: mono } }
      },
      tooltip: { showRule: 'none', text: { color: ink.tipText, size: 9, family: mono } }
    },
    indicator: {
      lastValueMark: { show: false },
      tooltip: { showRule: 'none' },
      bars: [{
        style: 'fill',
        upColor: '#F0565C',
        downColor: '#2FA36B',
        noChangeColor: '#8B9198',
        borderColor: '#F0565C'
      }],
      lines: [
        { color: ink.light ? 'rgba(176,132,48,0.75)' : 'rgba(217,178,106,0.72)', size: 1 },
        { color: ink.light ? 'rgba(66,118,205,0.75)' : 'rgba(127,169,240,0.72)', size: 1 },
        { color: ink.light ? 'rgba(120,96,180,0.75)' : 'rgba(156,136,208,0.72)', size: 1 },
        { color: ink.light ? 'rgba(110,116,126,0.60)' : 'rgba(140,146,155,0.55)', size: 1 }
      ],
      macd: {
        bar: { upColor: '#F0565C', downColor: '#2FA36B', noChangeColor: '#8B9198' },
        line: { dif: { color: '#D9B26A' }, dea: { color: '#7FA9F0' } }
      },
      kdj: {
        k: { color: '#D9B26A' }, d: { color: '#7FA9F0' }, j: { color: '#C77DBB' }
      },
      vol: {
        bar: { upColor: 'rgba(240,86,92,0.6)', downColor: 'rgba(47,163,107,0.6)', noChangeColor: '#8B9198' }
      }
    },
    xAxis: {
      axisLine: { color: ink.axis },
      tickLine: { color: ink.axis },
      tickText: { color: ink.label, size: 8, family: mono }
    },
    yAxis: {
      axisLine: { color: ink.axis },
      tickLine: { color: ink.axis },
      tickText: { color: ink.label, size: 8, family: mono }
    },
    separator: { color: ink.sep, size: 1 },
    crosshair: {
      horizontal: {
        line: { color: ink.cross },
        text: { backgroundColor: ink.tipBg, color: ink.tipText, size: 9, family: mono }
      },
      vertical: {
        line: { color: ink.cross },
        text: { backgroundColor: ink.tipBg, color: ink.tipText, size: 9, family: mono }
      }
    }
  };
}

function buildChart(bars, indicator) {
  const dom = $('kline-wrap');
  if (state.chart) {
    try { window.klinecharts.dispose(state.chart); } catch (e) { /* ignore */ }
    state.chart = null;
  }
  dom.innerHTML = '';
  state.chart = window.klinecharts.init(dom, { styles: chartStyles(), timezone: 'Asia/Shanghai' });
  state.chart.applyNewData(bars);
  // 固定柱宽，避免副图 MACD 柱在根数多时细成虚线
  try { state.chart.setBarSpace(11); } catch (e) { /* ignore */ }
  const ind = state.indicators;
  // 均线画在主图，条数与周期完全由设置决定
  const ma = (ind.ma && ind.ma.length ? ind.ma : [5, 10, 20, 60]).slice(0, 8);
  state.chart.createIndicator('MA', false, { id: 'candle_pane', calcParams: ma });
  // BOLL 叠加在主图（布林带），不占副图
  if (state.overlay === 'BOLL') {
    try { state.chart.createIndicator('BOLL', true, { calcParams: ind.boll || [20, 2] }); } catch (e) { /* ignore */ }
  }
  if (indicator === 'RSI') {
    state.chart.createIndicator('RSI', false, { id: 'pane_sub', height: 96, calcParams: ind.rsi || [6, 12, 24] });
  } else if (indicator === 'VOL') {
    state.chart.createIndicator('VOL', false, { id: 'pane_sub', height: 96, calcParams: ind.vol || [5, 10] });
  } else if (indicator === 'MACD') {
    state.chart.createIndicator('MACD', false, { id: 'pane_sub', height: 96, calcParams: ind.macd || [12, 26, 9] });
  } else if (indicator === 'KDJ') {
    state.chart.createIndicator('KDJ', false, { id: 'pane_sub', height: 96, calcParams: ind.kdj || [9, 3, 3] });
  } else {
    state.chart.createIndicator(indicator, false, { id: 'pane_sub', height: 96 });
  }

  const last = bars[bars.length - 1];
  if (last) {
    $('sub-val').textContent = `${indicator} · ${bars.length} 根`;
  }
}

/* ---------------- 模式切换 ---------------- */
function setMode(mode) {
  const content = document.querySelector('.content');
  content.classList.toggle('kline-mode', mode === 'kline');
  $('trend-wrap').hidden = mode === 'kline';
  $('kline-wrap').hidden = mode !== 'kline';
  // KDJ 在分时下用价格序列近似也能算，不再禁用；BOLL 是 K 线主图指标，分时不可用
  $('sub-head').querySelector('[data-ind="BOLL"]').disabled = mode !== 'kline';
}

/* ---------------- 数据 ---------------- */
function showLoading(v) {
  $('loading').hidden = !v;
}

function load(period) {
  if (!state.item) return;
  const key = `${state.item.id}:${period}`;
  if (state.requestKey === key) return;
  state.requestKey = key;
  state.period = period;
  showLoading(true);
  st.requestDetail({ item: state.item, period });
}

function handleData(data) {
  if (!state.item || data.id !== state.item.id) return;
  if (data.period && data.period !== state.period) return;
  showLoading(false);

  window.__lastPeriod = data.period;
  window.__lastErr = data.type === 'error' ? (data.message || 'error') : null;
  window.__lastBars = data.type === 'trend'
    ? (data.points || []).length
    : (data.bars || []).length;

  if (data.type === 'error') {
    // 整块不支持（品种不在当前源里）才锁全部按钮；
    // 单个周期不支持（如五日分时）只锁那个 tab，别把日 K 也一起锁死
    const onlyPeriod = data.code === 'UNSUPPORTED' && data.period === 'fiveday';
    showNotice(data.message || '数据加载失败');
    if (onlyPeriod) {
      const btn = $('tabs').querySelector('[data-period="fiveday"]');
      if (btn) btn.disabled = true;
      clearCharts();
    } else {
      setPeriodLock(data.code === 'UNSUPPORTED');
      if (data.code === 'UNSUPPORTED') clearCharts();
    }
    state.requestKey = '';
    return;
  }

  setPeriodLock(false);
  showNotice(data.note || (data.type === 'trend' && data.granularity === '5m'
    ? '当前数据源为新浪：分时按 5 分钟粒度绘制'
    : ''));

  if (data.type === 'trend') {
    state.trend = data;
    setMode('trend');
    drawTrend(data);
    drawSub(data.points);
    return;
  }

  state.bars = data.bars || [];
  setMode('kline');
  if (!state.bars.length) return;
  requestAnimationFrame(() => buildChart(state.bars, state.indicator));
}

/** 图表区的提示条：传空串即隐藏 */
function showNotice(text) {
  const el = $('notice');
  // 只写纯文本：错误信息里可能带远端返回的名字，不能当 HTML 解析
  el.textContent = text || '';
  el.hidden = !text;
}

/** 数据源不支持时，周期/指标按钮一并禁用 */
function setPeriodLock(locked) {
  document.querySelectorAll('[data-period]').forEach((b) => { b.disabled = locked; });
  document.querySelectorAll('[data-ind]').forEach((b) => { b.disabled = locked; });
}

/** 把图表清空：K 线实例销毁、两张 canvas 抹掉，配合"不支持"提示用 */
function clearCharts() {
  if (state.chart) {
    try { window.klinecharts.dispose(state.chart); } catch (e) { /* ignore */ }
    state.chart = null;
  }
  $('kline-wrap').innerHTML = '';
  $('trend-wrap').hidden = true;
  $('kline-wrap').hidden = true;
  for (const id of ['trend-canvas', 'sub-canvas']) {
    const c = $(id);
    if (c) {
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, c.width, c.height);
    }
  }
  $('sub-val').textContent = '';
}

function drawSub(points) {
  if (!points || points.length < 2) return;
  if (state.indicator === 'MACD') drawSubMacd(points);
  else if (state.indicator === 'KDJ') drawSubKdj(points);
  else if (state.indicator === 'RSI') drawSubRsi(points);
  else drawSubVol(points);
}

/* ---------------- 背景与外观 ---------------- */
/* 与面板同一套模糊度：0 = 实时透明不铺图，> 0 才用抓屏做磨砂 */
function paintFrame() {
  const bg = $('bg');
  const f = state.frame;
  const blur = ((state.config?.appearance?.blur ?? 0) / 100) * 40;
  if (!f || blur < 1.5) {
    bg.style.backgroundImage = 'none';
    return;
  }
  bg.style.backgroundImage = `url(${f.dataUrl})`;
  bg.style.backgroundSize = `${f.displayWidth}px ${f.displayHeight}px`;
  bg.style.backgroundPosition = `${-state.bounds.x + 32}px ${-state.bounds.y + 32}px`;
}

/* ---------------- 抓屏帧 ---------------- */
function deliverFrame(frame) {
  state.frame = frame;
  paintFrame();
}

function applyAppearance(cfg) {
  state.config = cfg;
  const a = cfg.appearance || {};
  const nextInd = cfg.indicators || state.indicators;
  const indChanged = JSON.stringify(nextInd) !== JSON.stringify(state.indicators);
  state.indicators = nextInd;
  const root = document.documentElement;
  // 主题（dark|light）与涨跌配色（red-up|green-up）由公共工具统一写到 <html>
  const before = root.dataset.theme;
  const themeChanged = applyTheme(cfg) !== before;
  // 透明度：0 = 不透明，100 = 完全透明；模糊度：0 = 不模糊（实时透明），100 = 全模糊（满格 40px）
  root.style.setProperty('--tint-alpha', String(1 - (a.opacity ?? 45) / 100));
  root.style.setProperty('--blur', `${(((a.blur ?? 0) / 100) * 40).toFixed(1)}px`);

  // 主题或指标参数变了要重画，否则网格/刻度/均线条数还是旧的
  if (themeChanged || indChanged) {
    if ((state.period === 'trend' || state.period === 'fiveday') && state.trend) {
      drawTrend(state.trend);
      drawSub(state.trend.points);
    } else if (state.bars?.length) {
      requestAnimationFrame(() => buildChart(state.bars, state.indicator));
    }
  }
}

/* ---------------- 事件 ---------------- */
function bind() {
  $('d-close').addEventListener('click', () => st.closeDetail());

  $('tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-period]');
    if (!btn) return;
    $('tabs').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === btn));
    load(btn.dataset.period);
  });

  $('sub-head').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-ind]');
    if (!btn || btn.disabled) return;
    const ind = btn.dataset.ind;
    // BOLL 是主图叠加指标，单独开关，不影响副图
    if (ind === 'BOLL') {
      state.overlay = state.overlay === 'BOLL' ? null : 'BOLL';
      btn.classList.toggle('on', state.overlay === 'BOLL');
      if (state.bars) buildChart(state.bars, state.indicator);
      return;
    }
    $('sub-head').querySelectorAll('button[data-ind]').forEach((b) => {
      if (b.dataset.ind !== 'BOLL') b.classList.toggle('on', b === btn);
    });
    state.indicator = ind;
    if (state.period === 'trend' && state.trend) drawSub(state.trend.points);
    else if (state.bars) buildChart(state.bars, state.indicator);
  });

  window.addEventListener('resize', () => {
    if (state.period === 'trend' && state.trend) {
      drawTrend(state.trend);
      drawSub(state.trend.points);
    } else if (state.chart) {
      state.chart.resize();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') st.closeDetail();
  });
}

async function init() {
  window.__probe = JSON.stringify({ hasSt: !!st, keys: st ? Object.keys(st) : [] });
  const cfg = await st.getConfig();
  applyAppearance(cfg);

  const ctx = await st.getDetailContext();
  window.__ctx = ctx;
  if (ctx) {
    state.item = ctx.item;
    state.bounds = ctx.bounds;
  }
  window.__item = state.item;
  bind();
  setMode('trend');
  await refreshHeader();
  if (state.item) load('trend');

  st.onDetailInit((payload) => {
    state.item = payload.item;
    state.bounds = payload.bounds || state.bounds;
    state.requestKey = '';
    refreshHeader();
    load('trend');
    $('tabs').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.period === 'trend'));
  });

  st.onDetailData(handleData);

  st.onQuotes((list) => {
    if (!Array.isArray(list) || !state.item) return;
    const q = list.find((x) => x.id === state.item.id);
    if (q) paintQuote(q);
  });

  st.onFrame((f) => deliverFrame(f));

  const last = await st.getLastFrame();
  if (last) {
    deliverFrame(last);
  }

  st.onConfig((c) => applyAppearance(c));

  st.onPanelState(({ bounds }) => {
    if (bounds) state.bounds = bounds;
  });
}

init();
