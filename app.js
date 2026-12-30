const SYMBOLS = [
  { id: 'BTC', name: 'BTC/USDT', base: 64000 },
  { id: 'ETH', name: 'ETH/USDT', base: 3200 },
  { id: 'SOL', name: 'SOL/USDT', base: 150 },
];

const START_CASH = 10000;
let state = load() || {
  cash: START_CASH,
  positions: {},
  orders: [],
  history: [],
  realized: 0,
};

let active = SYMBOLS[0].id;
let prices = {};
let priceHistory = { BTC: [], ETH: [], SOL: [] };
let lastPrices = {};

SYMBOLS.forEach(s => {
  prices[s.id] = s.base;
  lastPrices[s.id] = s.base;
});

function save() { localStorage.setItem('npt-state', JSON.stringify(state)); }
function load() { try { return JSON.parse(localStorage.getItem('npt-state')); } catch { return null; } }

function tickPrices() {
  SYMBOLS.forEach(s => {
    const p = prices[s.id];
    const drift = (Math.random() - 0.5) * 0.004 * p;
    const next = Math.max(0.01, p + drift);
    prices[s.id] = +next.toFixed(2);
    priceHistory[s.id].push(prices[s.id]);
    if (priceHistory[s.id].length > 120) priceHistory[s.id].shift();
  });
  checkLimitOrders();
  render();
}

function buy(symbol, qty, price) {
  const cost = qty * price;
  if (cost > state.cash) return alert('Not enough cash');
  state.cash -= cost;
  const pos = state.positions[symbol] || { qty: 0, avgPrice: 0 };
  const totalQty = pos.qty + qty;
  pos.avgPrice = ((pos.avgPrice * pos.qty) + cost) / totalQty;
  pos.qty = totalQty;
  state.positions[symbol] = pos;
  save(); render();
}

function sell(symbol, qty, price) {
  const pos = state.positions[symbol];
  if (!pos || pos.qty < qty) return alert('Not enough holdings');
  const proceeds = qty * price;
  const pnl = (price - pos.avgPrice) * qty;
  state.cash += proceeds;
  state.realized += pnl;
  pos.qty -= qty;
  if (pos.qty <= 1e-9) delete state.positions[symbol];
  state.history.unshift({
    symbol, side: 'SELL', qty, price, pnl,
    time: Date.now(),
  });
  save(); render();
}

function placeOrder(side) {
  const qty = parseFloat(document.getElementById('qty').value);
  if (!qty || qty <= 0) return alert('Enter valid quantity');
  const type = document.getElementById('orderType').value;

  if (type === 'market') {
    side === 'buy' ? buy(active, qty, prices[active]) : sell(active, qty, prices[active]);
  } else {
    const lp = parseFloat(document.getElementById('limitPrice').value);
    if (!lp || lp <= 0) return alert('Enter valid limit price');
    state.orders.push({ id: Date.now(), symbol: active, side, qty, limitPrice: lp });
    save(); render();
  }
}

function checkLimitOrders() {
  const remaining = [];
  for (const o of state.orders) {
    const p = prices[o.symbol];
    const hit = o.side === 'buy' ? p <= o.limitPrice : p >= o.limitPrice;
    if (hit) {
      o.side === 'buy' ? buy(o.symbol, o.qty, o.limitPrice) : sell(o.symbol, o.qty, o.limitPrice);
    } else remaining.push(o);
  }
  if (remaining.length !== state.orders.length) { state.orders = remaining; save(); }
}

function fmt(n) { return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

let currentTab = 'positions';

function render() {
  const tickerEl = document.getElementById('ticker');
  if (!tickerEl.children.length) {
    SYMBOLS.forEach(s => {
      const b = document.createElement('button');
      b.textContent = s.name;
      b.dataset.id = s.id;
      b.onclick = () => { active = s.id; render(); };
      tickerEl.appendChild(b);
    });
  }
  [...tickerEl.children].forEach(b => b.classList.toggle('active', b.dataset.id === active));

  const price = prices[active];
  const prev = lastPrices[active];
  const priceEl = document.getElementById('price');
  priceEl.textContent = fmt(price);
  priceEl.className = 'price ' + (price > prev ? 'up' : price < prev ? 'down' : '');
  const changePct = ((price - prev) / prev) * 100;
  document.getElementById('change').textContent =
    (changePct >= 0 ? '+' : '') + changePct.toFixed(3) + '% (last tick)';
  lastPrices[active] = price;

  document.getElementById('cash').textContent = fmt(state.cash);

  const posValue = Object.entries(state.positions).reduce(
    (sum, [sym, p]) => sum + p.qty * (prices[sym] || 0), 0
  );
  const equity = state.cash + posValue;
  const unreal = Object.entries(state.positions).reduce(
    (sum, [sym, p]) => sum + (prices[sym] - p.avgPrice) * p.qty, 0
  );
  document.getElementById('equity').textContent = fmt(equity);
  const unrealEl = document.getElementById('unreal');
  unrealEl.textContent = (unreal >= 0 ? '+' : '') + fmt(unreal);
  unrealEl.className = unreal >= 0 ? 'pos' : 'neg';
  document.getElementById('realized').textContent = (state.realized >= 0 ? '+' : '') + fmt(state.realized);

  const closed = state.history;
  const wins = closed.filter(h => h.pnl > 0).length;
  document.getElementById('winrate').textContent =
    closed.length ? ((wins / closed.length) * 100).toFixed(1) + '%' : '—';

  renderTab();
  drawChart();
}

document.querySelectorAll('.tabs button').forEach(b => {
  b.onclick = () => {
    currentTab = b.dataset.tab;
    document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('active', x === b));
    renderTab();
  };
});

function renderTab() {
  const el = document.getElementById('tabContent');
  if (currentTab === 'positions') {
    const entries = Object.entries(state.positions);
    if (!entries.length) return el.innerHTML = '<div class="empty">No open positions</div>';
    el.innerHTML = `<table><tr><th>Symbol</th><th>Qty</th><th>Avg</th><th>Price</th><th>P&L</th></tr>${
      entries.map(([sym, p]) => {
        const cur = prices[sym];
        const pnl = (cur - p.avgPrice) * p.qty;
        return `<tr><td>${sym}</td><td>${p.qty.toFixed(4)}</td><td>${fmt(p.avgPrice)}</td>
          <td>${fmt(cur)}</td><td class="${pnl >= 0 ? 'pos' : 'neg'}">${(pnl >= 0 ? '+' : '') + fmt(pnl)}</td></tr>`;
      }).join('')
    }</table>`;
  } else if (currentTab === 'orders') {
    if (!state.orders.length) return el.innerHTML = '<div class="empty">No pending orders</div>';
    el.innerHTML = `<table><tr><th>Symbol</th><th>Side</th><th>Qty</th><th>Limit</th><th></th></tr>${
      state.orders.map(o => `<tr><td>${o.symbol}</td><td>${o.side}</td><td>${o.qty}</td>
        <td>${fmt(o.limitPrice)}</td>
        <td><button onclick="cancelOrder(${o.id})" style="padding:4px 8px;border-radius:6px;font-size:.75rem;cursor:pointer">Cancel</button></td></tr>`).join('')
    }</table>`;
  } else {
    if (!state.history.length) return el.innerHTML = '<div class="empty">No trade history</div>';
    el.innerHTML = `<table><tr><th>Time</th><th>Symbol</th><th>Qty</th><th>Price</th><th>P&L</th></tr>${
      state.history.slice(0, 20).map(h => `<tr>
        <td>${new Date(h.time).toLocaleTimeString()}</td><td>${h.symbol}</td>
        <td>${h.qty}</td><td>${fmt(h.price)}</td>
        <td class="${h.pnl >= 0 ? 'pos' : 'neg'}">${(h.pnl >= 0 ? '+' : '') + fmt(h.pnl)}</td></tr>`).join('')
    }</table>`;
  }
}

window.cancelOrder = id => {
  state.orders = state.orders.filter(o => o.id !== id);
  save(); render();
};

function drawChart() {
  const canvas = document.getElementById('chart');
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  const data = priceHistory[active];
  if (data.length < 2) return;
  const min = Math.min(...data), max = Math.max(...data);
  const pad = (max - min) * 0.1 || 1;
  const lo = min - pad, hi = max + pad;

  ctx.strokeStyle = '#4f9cf9';
  ctx.lineWidth = 2;
  ctx.beginPath();
  data.forEach((v, i) => {
    const x = (i / (data.length - 1)) * w;
    const y = h - ((v - lo) / (hi - lo)) * h;
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
  ctx.stroke();
}

document.getElementById('orderType').onchange = e => {
  document.getElementById('limitRow').style.display = e.target.value === 'limit' ? 'flex' : 'none';
};
document.getElementById('buyBtn').onclick = () => placeOrder('buy');
document.getElementById('sellBtn').onclick = () => placeOrder('sell');
document.getElementById('resetBtn').onclick = () => {
  if (confirm('Reset account to $10,000?')) {
    state = { cash: START_CASH, positions: {}, orders: [], history: [], realized: 0 };
    save(); render();
  }
};

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
render();
setInterval(tickPrices, 1000);
