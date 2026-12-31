const SYMBOLS = [
  { id: 'BTC', name: 'BTC/USDT', base: 64000 },
  { id: 'ETH', name: 'ETH/USDT', base: 3200 },
  { id: 'SOL', name: 'SOL/USDT', base: 150 },
  { id: 'BNB', name: 'BNB/USDT', base: 580 },
  { id: 'XRP', name: 'XRP/USDT', base: 0.62 }
];

const START_CASH = 10000;
const PAGE = document.body.dataset.page || 'dashboard';

const defaultState = () => ({
  cash: START_CASH, initialCash: START_CASH, positions: {}, orders: [],
  history: [], realized: 0, equityCurve: [],
  algo: { running: false, symbol: 'BTC', qty: 0.01, lastSignal: null, logs: [] }
});

let state = loadJSON('npt-state') || defaultState();
if (!state.algo) state.algo = { running: false, symbol: 'BTC', qty: 0.01, lastSignal: null, logs: [] };

let market = loadJSON('npt-market-v3') || initMarket();
let active = sessionStorage.getItem('npt-active') || 'BTC';

function loadJSON(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }
function saveState() { localStorage.setItem('npt-state', JSON.stringify(state)); }
function saveMarket() { localStorage.setItem('npt-market-v3', JSON.stringify(market)); }

function initMarket() {
  const prices = {}, history = {}, last = {};
  SYMBOLS.forEach(s => { prices[s.id] = s.base; last[s.id] = s.base; history[s.id] = [s.base]; });
  return { prices, history, last };
}

function setActive(sym) { active = sym; sessionStorage.setItem('npt-active', sym); }
function fmt(n) { return '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function fmtQty(n) { return Number(n || 0).toFixed(4); }
function setText(id, val) { const el = document.getElementById(id); if (el) el.textContent = val; }

function calcEMA(arr, p) {
  if (!arr || arr.length < 2) return null;
  const k = 2 / (p + 1);
  let ema = arr[0];
  for (let i = 1; i < arr.length; i++) ema = arr[i] * k + ema * (1 - k);
  return ema;
}

function calcRSI(arr, p = 14) {
  if (!arr || arr.length < p + 1) return null;
  let g = 0, l = 0;
  for (let i = arr.length - p; i < arr.length; i++) {
    const d = arr[i] - arr[i - 1];
    if (d >= 0) g += d; else l -= d;
  }
  if (l === 0) return 100;
  return 100 - 100 / (1 + (g / p) / (l / p));
}

function totalEquity() {
  const pv = Object.entries(state.positions).reduce((s, [sym, p]) => s + p.qty * (market.prices[sym] || 0), 0);
  return state.cash + pv;
}

function recordEquity() {
  state.equityCurve.push(+totalEquity().toFixed(2));
  if (state.equityCurve.length > 100) state.equityCurve.shift();
}

function addAlgoLog(msg) {
  state.algo.logs.unshift({ time: Date.now(), msg });
  if (state.algo.logs.length > 30) state.algo.logs.pop();
}

function buy(symbol, qty, price, note = '') {
  const cost = qty * price;
  if (cost > state.cash) return alert('Not enough cash');
  state.cash -= cost;
  const pos = state.positions[symbol] || { qty: 0, avgPrice: 0 };
  const totalQty = pos.qty + qty;
  pos.avgPrice = ((pos.avgPrice * pos.qty) + cost) / totalQty;
  pos.qty = totalQty;
  state.positions[symbol] = pos;
  if (note) addAlgoLog(`${note}: BUY ${fmtQty(qty)} ${symbol} @ ${fmt(price)}`);
  saveState(); renderPage();
}

function sell(symbol, qty, price, note = '') {
  const pos = state.positions[symbol];
  if (!pos || pos.qty < qty) return alert('Not enough holdings');
  const proceeds = qty * price, pnl = (price - pos.avgPrice) * qty;
  state.cash += proceeds; state.realized += pnl; pos.qty -= qty;
  if (pos.qty <= 1e-9) delete state.positions[symbol];
  state.history.unshift({ symbol, side: 'SELL', qty, price, pnl, time: Date.now() });
  if (state.history.length > 100) state.history.pop();
  if (note) addAlgoLog(`${note}: SELL ${fmtQty(qty)} ${symbol} @ ${fmt(price)} (P&L ${fmt(pnl)})`);
  saveState(); renderPage();
}

function placeOrder(side) {
  const qty = parseFloat(document.getElementById('qty')?.value);
  if (!qty || qty <= 0) return alert('Enter valid quantity');
  const type = document.getElementById('orderType')?.value || 'market';
  if (type === 'market') {
    side === 'buy' ? buy(active, qty, market.prices[active]) : sell(active, qty, market.prices[active]);
  } else {
    const lp = parseFloat(document.getElementById('limitPrice')?.value);
    if (!lp || lp <= 0) return alert('Enter valid limit price');
    state.orders.push({ id: Date.now(), symbol: active, side, qty, limitPrice: lp });
    saveState(); renderPage();
  }
}

function checkLimitOrders() {
  if (!state.orders.length) return;
  const rem = [];
  for (const o of state.orders) {
    const p = market.prices[o.symbol];
    const hit = o.side === 'buy' ? p <= o.limitPrice : p >= o.limitPrice;
    if (hit) {
      const pos = state.positions[o.symbol];
      if (o.side === 'buy' && o.qty * o.limitPrice <= state.cash) buy(o.symbol, o.qty, o.limitPrice);
      else if (o.side === 'sell' && pos && pos.qty >= o.qty) sell(o.symbol, o.qty, o.limitPrice);
      else rem.push(o);
    } else rem.push(o);
  }
  if (rem.length !== state.orders.length) { state.orders = rem; saveState(); }
}

window.cancelOrder = id => { state.orders = state.orders.filter(o => o.id !== id); saveState(); renderPage(); };

function runAlgo() {
  if (!state.algo.running) return;
  const sym = state.algo.symbol, arr = market.history[sym];
  if (arr.length < 25) return;
  const e9 = calcEMA(arr, 9), e21 = calcEMA(arr, 21);
  if (!e9 || !e21) return;
  const sig = e9 > e21 ? 'BUY' : 'SELL';
  if (sig !== state.algo.lastSignal) {
    if (sig === 'BUY' && state.algo.qty * market.prices[sym] <= state.cash) {
      buy(sym, state.algo.qty, market.prices[sym], 'Algo EMA9>EMA21');
      state.algo.lastSignal = 'BUY';
    } else if (sig === 'SELL' && state.positions[sym]?.qty >= state.algo.qty) {
      sell(sym, state.algo.qty, market.prices[sym], 'Algo EMA9<EMA21');
      state.algo.lastSignal = 'SELL';
    }
    saveState();
  }
}

let tickCount = 0;
function tickPrices() {
  SYMBOLS.forEach(s => {
    const p = market.prices[s.id];
    const next = Math.max(0.001, +(p + (Math.random() - 0.5) * 0.005 * p).toFixed(s.id === 'XRP' ? 4 : 2));
    market.prices[s.id] = next;
    market.history[s.id].push(next);
    if (market.history[s.id].length > 120) market.history[s.id].shift();
  });
  checkLimitOrders(); runAlgo(); recordEquity();
  tickCount++;
  if (tickCount % 3 === 0) saveMarket();
  if (tickCount % 5 === 0) saveState();
  renderPage();
}

function drawLineChart(id, data, color = '#4f9cf9') {
  const c = document.getElementById(id);
  if (!c || !data || data.length < 2) return;
  const ctx = c.getContext('2d'), dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth, h = c.clientHeight;
  c.width = w * dpr; c.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const min = Math.min(...data), max = Math.max(...data), pad = (max - min) * 0.1 || 1;
  const lo = min - pad, hi = max + pad;
  ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath();
  data.forEach((v, i) => {
    const x = (i / (data.length - 1)) * (w - 4) + 2;
    const y = h - 4 - ((v - lo) / (hi - lo)) * (h - 8);
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
  ctx.stroke();
}

function renderHeader() { setText('cash', fmt(state.cash)); }

function renderSymbolTabs() {
  const el = document.getElementById('ticker');
  if (!el) return;
  if (!el.children.length) {
    SYMBOLS.forEach(s => {
      const b = document.createElement('button');
      b.textContent = s.name; b.dataset.id = s.id;
      b.onclick = () => { setActive(s.id); renderPage(); };
      el.appendChild(b);
    });
  }
  [...el.children].forEach(b => b.classList.toggle('active', b.dataset.id === active));
}

function renderPriceHeader() {
  const el = document.getElementById('price');
  if (!el) return;
  const p = market.prices[active], prev = market.last[active] || p;
  el.textContent = fmt(p);
  el.className = 'price ' + (p > prev ? 'up' : p < prev ? 'down' : '');
  const pct = prev ? ((p - prev) / prev) * 100 : 0;
  setText('change', `${pct >= 0 ? '+' : ''}${pct.toFixed(3)}% (last tick)`);
  market.last[active] = p;
}

function renderStats() {
  const pv = Object.entries(state.positions).reduce((s, [sym, p]) => s + p.qty * (market.prices[sym] || 0), 0);
  const eq = state.cash + pv;
  const un = Object.entries(state.positions).reduce((s, [sym, p]) => s + (market.prices[sym] - p.avgPrice) * p.qty, 0);
  const wins = state.history.filter(h => h.pnl > 0).length;
  setText('equity', fmt(eq)); setText('cashBig', fmt(state.cash)); setText('positionsVal', fmt(pv));
  const u = document.getElementById('unreal');
  if (u) { u.textContent = (un >= 0 ? '+' : '') + fmt(un); u.className = un >= 0 ? 'pos' : 'neg'; }
  const r = document.getElementById('realized');
  if (r) { r.textContent = (state.realized >= 0 ? '+' : '') + fmt(state.realized); r.className = state.realized >= 0 ? 'pos' : 'neg'; }
  setText('winrate', state.history.length ? ((wins / state.history.length) * 100).toFixed(1) + '%' : '—');
}

function renderMiniPositions() {
  const el = document.getElementById('miniPositions');
  if (!el) return;
  const entries = Object.entries(state.positions);
  if (!entries.length) { el.innerHTML = '<div class="empty">No open positions</div>'; return; }
  el.innerHTML = `<table><tr><th>Symbol</th><th>Qty</th><th>Avg</th><th>P&L</th></tr>${entries.map(([sym, p]) => {
    const pnl = (market.prices[sym] - p.avgPrice) * p.qty;
    return `<tr><td>${sym}</td><td>${fmtQty(p.qty)}</td><td>${fmt(p.avgPrice)}</td><td class="${pnl >= 0 ? 'pos' : 'neg'}">${(pnl >= 0 ? '+' : '') + fmt(pnl)}</td></tr>`;
  }).join('')}</table>`;
}

function renderMarkets() {
  renderSymbolTabs(); renderPriceHeader(); drawLineChart('chart', market.history[active]);
  const arr = market.history[active], e9 = calcEMA(arr, 9), e21 = calcEMA(arr, 21), rsi = calcRSI(arr, 14);
  setText('ema9', e9 ? fmt(e9) : '—'); setText('ema21', e21 ? fmt(e21) : '—'); setText('rsiVal', rsi ? rsi.toFixed(1) : '—');
  const sig = document.getElementById('trendSignal');
  if (sig) {
    if (!e9 || !e21) sig.textContent = 'Collecting data...';
    else if (e9 > e21) { sig.textContent = 'Bullish (EMA9 > EMA21)'; sig.className = 'pos'; }
    else { sig.textContent = 'Bearish (EMA9 < EMA21)'; sig.className = 'neg'; }
  }
  const tbl = document.getElementById('marketTable');
  if (tbl) tbl.innerHTML = `<table><tr><th>Pair</th><th>Price</th><th>EMA 9</th><th>EMA 21</th><th>RSI</th></tr>${SYMBOLS.map(s => {
    const h = market.history[s.id], a = calcEMA(h, 9), b = calcEMA(h, 21), c = calcRSI(h, 14);
    return `<tr><td><b>${s.name}</b></td><td>${fmt(market.prices[s.id])}</td><td>${a ? fmt(a) : '—'}</td><td>${b ? fmt(b) : '—'}</td><td>${c ? c.toFixed(1) : '—'}</td></tr>`;
  }).join('')}</table>`;
}

function renderPortfolio() {
  renderStats();
  drawLineChart('equityChart', state.equityCurve.length > 1 ? state.equityCurve : [state.initialCash, totalEquity()], '#26d07c');
  const alloc = document.getElementById('allocation');
  if (alloc) {
    const tot = totalEquity() || 1;
    let html = `<div><div style="display:flex;justify-content:space-between;font-size:.82rem"><span>Cash</span><span>${fmt(state.cash)} (${((state.cash / tot) * 100).toFixed(1)}%)</span></div><div class="bar-wrap"><div class="bar-fill" style="width:${(state.cash / tot) * 100}%"></div></div></div>`;
    Object.entries(state.positions).forEach(([sym, p]) => {
      const val = p.qty * market.prices[sym], pct = (val / tot) * 100;
      html += `<div style="margin-top:10px"><div style="display:flex;justify-content:space-between;font-size:.82rem"><span>${sym}</span><span>${fmt(val)} (${pct.toFixed(1)}%)</span></div><div class="bar-wrap"><div class="bar-fill" style="width:${pct}%;background:var(--green)"></div></div></div>`;
    });
    alloc.innerHTML = html;
  }
  const posEl = document.getElementById('posTable');
  if (posEl) {
    const entries = Object.entries(state.positions);
    posEl.innerHTML = !entries.length ? '<div class="empty">No open positions</div>' :
      `<table><tr><th>Symbol</th><th>Qty</th><th>Avg</th><th>Price</th><th>P&L</th></tr>${entries.map(([sym, p]) => {
        const cur = market.prices[sym], pnl = (cur - p.avgPrice) * p.qty;
        return `<tr><td>${sym}</td><td>${fmtQty(p.qty)}</td><td>${fmt(p.avgPrice)}</td><td>${fmt(cur)}</td><td class="${pnl >= 0 ? 'pos' : 'neg'}">${(pnl >= 0 ? '+' : '') + fmt(pnl)}</td></tr>`;
      }).join('')}</table>`;
  }
  const ordEl = document.getElementById('ordersTable');
  if (ordEl) {
    ordEl.innerHTML = !state.orders.length ? '<div class="empty">No pending limit orders</div>' :
      `<table><tr><th>Symbol</th><th>Side</th><th>Qty</th><th>Limit</th><th></th></tr>${state.orders.map(o =>
        `<tr><td>${o.symbol}</td><td>${o.side}</td><td>${fmtQty(o.qty)}</td><td>${fmt(o.limitPrice)}</td><td><button class="btn-ghost" style="padding:4px 8px;border-radius:6px;font-size:.75rem;cursor:pointer" onclick="cancelOrder(${o.id})">Cancel</button></td></tr>`
      ).join('')}</table>`;
  }
  const histEl = document.getElementById('historyTable');
  if (histEl) {
    histEl.innerHTML = !state.history.length ? '<div class="empty">No trade history</div>' :
      `<table><tr><th>Time</th><th>Symbol</th><th>Qty</th><th>Price</th><th>P&L</th></tr>${state.history.slice(0, 25).map(h =>
        `<tr><td>${new Date(h.time).toLocaleTimeString()}</td><td>${h.symbol}</td><td>${fmtQty(h.qty)}</td><td>${fmt(h.price)}</td><td class="${h.pnl >= 0 ? 'pos' : 'neg'}">${(h.pnl >= 0 ? '+' : '') + fmt(h.pnl)}</td></tr>`
      ).join('')}</table>`;
  }
}

function renderAlgo() {
  const symSel = document.getElementById('algoSymbol');
  if (symSel && !symSel.options.length) {
    SYMBOLS.forEach(s => { const o = document.createElement('option'); o.value = s.id; o.textContent = s.name; symSel.appendChild(o); });
  }
  if (symSel) symSel.value = state.algo.symbol;
  const qtyIn = document.getElementById('algoQty');
  if (qtyIn && document.activeElement !== qtyIn) qtyIn.value = state.algo.qty;
  const st = document.getElementById('algoStatus');
  if (st) { st.textContent = state.algo.running ? 'RUNNING' : 'STOPPED'; st.className = 'badge ' + (state.algo.running ? 'on' : 'off'); }
  const sym = state.algo.symbol, arr = market.history[sym] || [], e9 = calcEMA(arr, 9), e21 = calcEMA(arr, 21);
  setText('algoPrice', fmt(market.prices[sym])); setText('algoEma9', e9 ? fmt(e9) : '—'); setText('algoEma21', e21 ? fmt(e21) : '—');
  const logEl = document.getElementById('algoLogs');
  if (logEl) {
    logEl.innerHTML = !state.algo.logs.length ? '<div class="empty">No bot activity yet</div>' :
      state.algo.logs.map(l => `<div class="log-item"><span style="color:var(--muted)">${new Date(l.time).toLocaleTimeString()}</span> — ${l.msg}</div>`).join('');
  }
  drawLineChart('algoChart', arr, '#f3ba2f');
}

function renderSettings() {
  setText('curStartCash', fmt(state.initialCash));
  const btn = document.getElementById('installBtn');
  if (btn && !deferredPrompt) btn.style.display = 'none';
}

function renderPage() {
  renderHeader();
  if (PAGE === 'dashboard') { renderSymbolTabs(); renderPriceHeader(); renderStats(); drawLineChart('chart', market.history[active]); renderMiniPositions(); }
  else if (PAGE === 'markets') renderMarkets();
  else if (PAGE === 'portfolio') renderPortfolio();
  else if (PAGE === 'algo') renderAlgo();
  else if (PAGE === 'settings') renderSettings();
}

window.placeOrder = placeOrder;
window.toggleAlgo = () => { state.algo.running = !state.algo.running; addAlgoLog(state.algo.running ? 'Algo bot STARTED' : 'Algo bot STOPPED'); saveState(); renderPage(); };
window.updateAlgoConfig = () => {
  state.algo.symbol = document.getElementById('algoSymbol')?.value || 'BTC';
  state.algo.qty = Math.max(0.0001, parseFloat(document.getElementById('algoQty')?.value) || 0.01);
  state.algo.lastSignal = null; saveState();
};
window.resetAccount = preset => {
  const amt = preset ? Number(preset) : Number(prompt('Enter starting virtual cash ($):', state.initialCash));
  if (!amt || amt < 100) return alert('Minimum $100 required');
  if (!confirm(`Reset account with ${fmt(amt)} cash?`)) return;
  state = defaultState(); state.cash = amt; state.initialCash = amt; state.equityCurve = [amt];
  saveState(); renderPage();
};
window.exportCSV = () => {
  if (!state.history.length) return alert('No trade history to export');
  const rows = ['Time,Symbol,Side,Qty,Price,PnL', ...state.history.map(h => `${new Date(h.time).toISOString()},${h.symbol},${h.side},${h.qty},${h.price},${h.pnl.toFixed(2)}`)];
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv' })); a.download = 'niveshpulse-history.csv'; a.click();
};
window.exportBackup = () => {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify({ state, market }, null, 2)], { type: 'application/json' })); a.download = 'niveshpulse-backup.json'; a.click();
};
window.importBackup = ev => {
  const file = ev.target.files[0]; if (!file) return;
  const rd = new FileReader();
  rd.onload = e => {
    try {
      const d = JSON.parse(e.target.result);
      if (d.state) { state = d.state; saveState(); }
      if (d.market) { market = d.market; saveMarket(); }
      alert('Backup restored successfully!'); renderPage();
    } catch { alert('Invalid backup file'); }
  };
  rd.readAsText(file);
};
window.clearCacheReload = async () => {
  if ('serviceWorker' in navigator) { const regs = await navigator.serviceWorker.getRegistrations(); for (const r of regs) await r.unregister(); }
  if ('caches' in window) { const keys = await caches.keys(); await Promise.all(keys.map(k => caches.delete(k))); }
  location.reload();
};

let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); deferredPrompt = e;
  const btn = document.getElementById('installBtn'); if (btn) btn.style.display = 'inline-block';
});
window.installPWA = async () => {
  if (!deferredPrompt) return alert('Use browser menu → Add to Home Screen');
  deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null;
};

document.addEventListener('DOMContentLoaded', () => {
  const typeSel = document.getElementById('orderType');
  if (typeSel) typeSel.onchange = e => { const row = document.getElementById('limitRow'); if (row) row.style.display = e.target.value === 'limit' ? 'flex' : 'none'; };
  const buyBtn = document.getElementById('buyBtn'); if (buyBtn) buyBtn.onclick = () => placeOrder('buy');
  const sellBtn = document.getElementById('sellBtn'); if (sellBtn) sellBtn.onclick = () => placeOrder('sell');
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
  renderPage();
  setInterval(tickPrices, 1000);
});
