/* =========================================================
   TradeGuard - app.js
   Calculator, journal, KPIs, daily guardrail and freemium logic.
   Everything runs in the browser; data lives in localStorage.
   ========================================================= */
(function () {
  'use strict';

  /* ---------- Constants ---------- */
  var FREE_TRADE_LIMIT = 30;
  var LICENSE_PREFIX = 'TG-PRO-';
  var KEY_TRADES = 'tradeguard_trades';
  var KEY_PRO = 'tradeguard_pro';
  var KEY_LIMIT = 'tradeguard_daily_limit';

  var GUMROAD_PRODUCT_ID = 'HdAfbYILHQTb9H8a8SV9Zw==';
  var GUMROAD_MONTHLY_PRODUCT_ID = 'qDurHj1QNuE6NKDhBr7BTA==';
  var GUMROAD_VERIFY_URL = 'https://tradeguard-verify.rubenpalmargonzalez.workers.dev';
  var TEST_LICENSE_KEY = '';

  /* ---------- Helpers ---------- */
  var $ = function (id) { return document.getElementById(id); };

  function icons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  function storageGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function storageSet(key, value) {
    try { localStorage.setItem(key, value); return true; } catch (e) { return false; }
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toNum(el) {
    var v = parseFloat(el.value);
    return isFinite(v) ? v : NaN;
  }

  var moneyFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  function fmtMoney(n) { return moneyFmt.format(n); }
  function fmtSignedMoney(n) {
    if (n === 0) return fmtMoney(0);
    return (n > 0 ? '+' : '-') + fmtMoney(Math.abs(n));
  }
  function fmtSize(n) {
    var digits = n >= 1000 ? 0 : n >= 1 ? 2 : 4;
    return new Intl.NumberFormat('en-US', { maximumFractionDigits: digits }).format(n);
  }
  function fmtPrice(n) {
    return String(parseFloat(n.toFixed(8)));
  }

  function setColor(el, color) {
    el.classList.remove('text-white', 'text-gain', 'text-loss', 'text-warn', 'text-slate-400');
    el.classList.add(color);
  }

  function setMessage(el, text, type) {
    el.textContent = text || '';
    el.className = 'text-sm ' + (
      type === 'ok' ? 'text-gain' :
      type === 'err' ? 'text-loss' :
      type === 'warn' ? 'text-warn' : 'text-slate-400'
    );
  }

  function dayKey(date) {
    var d = new Date(date);
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  /* ---------- State ---------- */
  var isPro = storageGet(KEY_PRO) === 'true';
  var dailyLimit = parseFloat(storageGet(KEY_LIMIT)) || 0;
  var trades = loadTrades();
  var pendingRisk = null;      // dollar risk carried over from the calculator
  var calcState = null;        // last valid calculator result
  var lastFocus = null;
  var journalTimer = null;

  function loadTrades() {
    try {
      var raw = storageGet(KEY_TRADES);
      var data = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(data)) return [];
      return data
        .filter(function (t) { return t && typeof t === 'object' && t.id; })
        .map(function (t) {
          return {
            id: String(t.id),
            date: t.date || new Date().toISOString(),
            asset: String(t.asset || ''),
            setup: String(t.setup || ''),
            emotion: String(t.emotion || ''),
            outcome: ['Win', 'Loss', 'Breakeven'].indexOf(t.outcome) >= 0 ? t.outcome : 'Breakeven',
            pnl: isFinite(parseFloat(t.pnl)) ? parseFloat(t.pnl) : 0,
            risk: isFinite(parseFloat(t.risk)) && parseFloat(t.risk) > 0 ? parseFloat(t.risk) : null,
            notes: String(t.notes || '')
          };
        });
    } catch (e) {
      return [];
    }
  }

  function saveTrades() {
    return storageSet(KEY_TRADES, JSON.stringify(trades));
  }

  /* =========================================================
     1. MOBILE MENU
     ========================================================= */
  var menuToggle = $('menuToggle');
  var mobileMenu = $('mobileMenu');

  function setMenu(open) {
    mobileMenu.classList.toggle('hidden', !open);
    menuToggle.setAttribute('aria-expanded', String(open));
  }
  menuToggle.addEventListener('click', function () {
    setMenu(mobileMenu.classList.contains('hidden'));
  });
  Array.prototype.forEach.call(document.querySelectorAll('.mobile-link'), function (link) {
    link.addEventListener('click', function () { setMenu(false); });
  });
  window.addEventListener('resize', function () {
    if (window.innerWidth >= 768) setMenu(false);
  });

  /* =========================================================
     2. POSITION & RISK CALCULATOR
     ========================================================= */
  var inBalance = $('balance');
  var inRisk = $('riskPct');
  var inEntry = $('entry');
  var inStop = $('stopLoss');
  var inTp = $('takeProfit');

  var outSize = $('outSize');
  var outRisk = $('outRisk');
  var outRR = $('outRR');
  var outReward = $('outReward');
  var badge = $('directionBadge');
  var warnBox = $('calcWarning');
  var warnText = $('calcWarningText');

  function showWarning(msg) {
    if (msg) {
      warnText.textContent = msg;
      warnBox.classList.remove('hidden');
      warnBox.classList.add('flex');
    } else {
      warnText.textContent = '';
      warnBox.classList.add('hidden');
      warnBox.classList.remove('flex');
    }
  }

  function showBadge(direction) {
    var base = 'items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ';
    if (!direction) {
      badge.className = 'hidden ' + base;
      badge.innerHTML = '';
      return;
    }
    var isLong = direction === 'Long';
    badge.className = 'inline-flex ' + base + (isLong
      ? 'border-gain/40 bg-gain/10 text-gain'
      : 'border-loss/40 bg-loss/10 text-loss');
    badge.innerHTML = '<i data-lucide="' + (isLong ? 'trending-up' : 'trending-down') +
      '" class="h-3.5 w-3.5"></i>' + direction;
    icons();
  }

  function calculate() {
    var balance = toNum(inBalance);
    var riskPct = toNum(inRisk);
    var entry = toNum(inEntry);
    var stop = toNum(inStop);
    var tp = toNum(inTp);

    var warnings = [];
    var direction = null;
    var riskUsd = NaN;
    var size = NaN;
    var rr = NaN;
    var reward = NaN;

    calcState = null;

    var values = [balance, riskPct, entry, stop, tp];
    var hasNegative = values.some(function (v) { return isFinite(v) && v < 0; });
    if (hasNegative) {
      outSize.textContent = '—';
      outRisk.textContent = '—';
      outRR.textContent = '—';
      outReward.textContent = '—';
      showBadge(null);
      showWarning('Values can\u2019t be negative. Check your inputs.');
      return;
    }

    if (isFinite(balance) && balance > 0 && isFinite(riskPct) && riskPct > 0) {
      riskUsd = balance * (riskPct / 100);
      if (riskPct > 100) {
        warnings.push('Risk per trade can\u2019t be above 100%.');
        riskUsd = NaN;
      } else if (riskPct > 5) {
        warnings.push('Risking more than 5% per trade is aggressive.');
      }
    }

    var stopDist = NaN;
    if (isFinite(entry) && isFinite(stop)) {
      if (entry === stop) {
        warnings.push('Stop Loss can\u2019t be the same as Entry Price.');
      } else {
        direction = entry > stop ? 'Long' : 'Short';
        stopDist = Math.abs(entry - stop);
      }
    }

    if (direction && isFinite(tp)) {
      var tpOk = direction === 'Long' ? tp > entry : tp < entry;
      if (!tpOk) {
        warnings.push(direction === 'Long'
          ? 'This is a Long trade, so Take Profit must be above Entry Price. Check that your Stop Loss is on the right side.'
          : 'This is a Short trade, so Take Profit must be below Entry Price. Check that your Stop Loss is on the right side.');
      } else {
        rr = Math.abs(tp - entry) / stopDist;
      }
    }

    if (isFinite(riskUsd) && isFinite(stopDist)) {
      size = riskUsd / stopDist;
      if (isFinite(rr)) reward = size * Math.abs(tp - entry);
    }

    outSize.textContent = isFinite(size) ? fmtSize(size) : '—';
    outRisk.textContent = isFinite(riskUsd) ? fmtMoney(riskUsd) : '—';
    outRR.textContent = isFinite(rr) ? '1:' + rr.toFixed(2) : '—';
    outReward.textContent = isFinite(reward) ? fmtMoney(reward) : '—';

    showBadge(direction);
    showWarning(warnings.join(' '));

    if (isFinite(size) && isFinite(riskUsd) && direction) {
      calcState = {
        direction: direction,
        entry: entry,
        stop: stop,
        tp: isFinite(rr) ? tp : NaN,
        size: size,
        riskUsd: riskUsd,
        rr: rr
      };
    }
  }

  [inBalance, inRisk, inEntry, inStop, inTp].forEach(function (el) {
    el.addEventListener('input', calculate);
  });

  $('resetBtn').addEventListener('click', function () {
    [inBalance, inRisk, inEntry, inStop, inTp].forEach(function (el) { el.value = ''; });
    pendingRisk = null;
    calculate();
    inBalance.focus();
  });

  $('logTradeBtn').addEventListener('click', function () {
    calculate();

    if (!calcState) {
      if (!warnText.textContent) {
        showWarning('Fill in Account Balance, Risk per Trade, Entry Price and Stop Loss to log a trade.');
      }
      return;
    }

    if (!isPro && trades.length >= FREE_TRADE_LIMIT) {
      openProModal('You\u2019ve reached the ' + FREE_TRADE_LIMIT + '-trade limit on the Starter plan. Unlock Pro for an unlimited journal.');
      return;
    }

    var parts = [
      calcState.direction,
      'Entry ' + fmtPrice(calcState.entry),
      'SL ' + fmtPrice(calcState.stop)
    ];
    if (isFinite(calcState.tp)) parts.push('TP ' + fmtPrice(calcState.tp));
    parts.push('Size ' + fmtSize(calcState.size));
    parts.push('Risk ' + fmtMoney(calcState.riskUsd));
    if (isFinite(calcState.rr)) parts.push('R:R 1:' + calcState.rr.toFixed(2));

    $('jNotes').value = parts.join(' | ').slice(0, 200);
    pendingRisk = calcState.riskUsd;

    setMessage($('journalMsg'), 'Trade plan copied. Add the asset and result, then click Add Trade.', 'ok');
    scheduleMessageClear();

    var form = $('journalForm');
    form.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(function () { $('jAsset').focus({ preventScroll: true }); }, 450);
  });

  /* =========================================================
     3. TRADE JOURNAL
     ========================================================= */
  var journalForm = $('journalForm');
  var tbody = $('tradesTableBody');
  var emptyState = $('emptyState');
  var filterSelect = $('filterOutcome');
  var emptyParas = emptyState.querySelectorAll('p');
  var emptyDefault = [
    emptyParas[0] ? emptyParas[0].textContent : '',
    emptyParas[1] ? emptyParas[1].textContent : ''
  ];

  function scheduleMessageClear() {
    clearTimeout(journalTimer);
    journalTimer = setTimeout(function () {
      setMessage($('journalMsg'), '', '');
    }, 7000);
  }

  function rMultiple(t) {
    return t.risk && t.risk > 0 ? t.pnl / t.risk : null;
  }

  journalForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var msg = $('journalMsg');

    var asset = $('jAsset').value.trim();
    if (!asset) {
      setMessage(msg, 'Add the asset or pair to save this trade.', 'err');
      $('jAsset').focus();
      return;
    }

    if (!isPro && trades.length >= FREE_TRADE_LIMIT) {
      openProModal('You\u2019ve reached the ' + FREE_TRADE_LIMIT + '-trade limit on the Starter plan. Unlock Pro for an unlimited journal.');
      return;
    }

    var outcome = $('jOutcome').value;
    var rawPnl = parseFloat($('jPnl').value);
    var pnl = isFinite(rawPnl) ? rawPnl : 0;
    if (outcome === 'Win') pnl = Math.abs(pnl);
    if (outcome === 'Loss') pnl = -Math.abs(pnl);

    var trade = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      date: new Date().toISOString(),
      asset: asset,
      setup: $('jSetup').value.trim(),
      emotion: $('jEmotion').value,
      outcome: outcome,
      pnl: pnl,
      risk: pendingRisk,
      notes: $('jNotes').value.trim()
    };

    trades.unshift(trade);
    var saved = saveTrades();
    pendingRisk = null;

    $('jAsset').value = '';
    $('jSetup').value = '';
    $('jPnl').value = '';
    $('jNotes').value = '';

    render();

    if (!saved) {
      setMessage(msg, 'Trade added, but your browser blocked saving. It will be lost on refresh.', 'warn');
    } else if (isPro && dailyLimit > 0 && dailyLossUsed() >= dailyLimit) {
      setMessage(msg, 'Daily loss limit reached. Stop trading for today and review your plan.', 'warn');
    } else {
      setMessage(msg, 'Trade saved.', 'ok');
    }
    scheduleMessageClear();
  });

  filterSelect.addEventListener('change', renderTable);

  tbody.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-delete-id]');
    if (!btn) return;
    if (!window.confirm('Delete this trade? This can\u2019t be undone.')) return;
    var id = btn.getAttribute('data-delete-id');
    trades = trades.filter(function (t) { return t.id !== id; });
    saveTrades();
    render();
  });

  function outcomeBadge(outcome) {
    var cls = outcome === 'Win'
      ? 'bg-gain/10 text-gain'
      : outcome === 'Loss'
        ? 'bg-loss/10 text-loss'
        : 'bg-slate-500/15 text-slate-300';
    return '<span class="inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ' + cls + '">' +
      escapeHtml(outcome) + '</span>';
  }

  function renderTable() {
    var filter = filterSelect.value;
    var list = trades.filter(function (t) { return filter === 'all' || t.outcome === filter; });

    tbody.innerHTML = list.map(function (t) {
      var pnlClass = t.pnl > 0 ? 'text-gain' : t.pnl < 0 ? 'text-loss' : 'text-slate-300';
      var date = new Date(t.date).toLocaleString('en-US', {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
      });
      return '<tr class="hover:bg-ink-700/50">' +
        '<td class="num whitespace-nowrap px-4 py-3 text-slate-400">' + escapeHtml(date) + '</td>' +
        '<td class="px-4 py-3 font-medium text-white">' + escapeHtml(t.asset) + '</td>' +
        '<td class="px-4 py-3 text-slate-300">' + (escapeHtml(t.setup) || '<span class="text-slate-600">—</span>') + '</td>' +
        '<td class="px-4 py-3 text-slate-300">' + escapeHtml(t.emotion) + '</td>' +
        '<td class="px-4 py-3">' + outcomeBadge(t.outcome) + '</td>' +
        '<td class="num whitespace-nowrap px-4 py-3 text-right font-medium ' + pnlClass + '">' + fmtSignedMoney(t.pnl) + '</td>' +
        '<td class="max-w-[220px] truncate px-4 py-3 text-slate-400" title="' + escapeHtml(t.notes) + '">' +
          (escapeHtml(t.notes) || '<span class="text-slate-600">—</span>') + '</td>' +
        '<td class="px-4 py-3 text-right">' +
          '<button type="button" data-delete-id="' + escapeHtml(t.id) + '" aria-label="Delete trade" ' +
          'class="btn grid h-8 w-8 place-items-center rounded-md text-slate-500 transition-colors hover:bg-loss/10 hover:text-loss">' +
          '<i data-lucide="trash-2" class="h-4 w-4"></i></button></td>' +
        '</tr>';
    }).join('');

    var empty = list.length === 0;
    emptyState.classList.toggle('hidden', !empty);
    if (empty && emptyParas.length >= 2) {
      if (trades.length === 0) {
        emptyParas[0].textContent = emptyDefault[0];
        emptyParas[1].textContent = emptyDefault[1];
      } else {
        emptyParas[0].textContent = 'No trades match this filter';
        emptyParas[1].textContent = 'Choose another outcome to see the rest of your history.';
      }
    }

    icons();
  }

  function renderCount() {
    var counter = $('tradeCount');
    var tail = counter.nextSibling;
    if (isPro) {
      counter.textContent = String(trades.length);
      if (tail && tail.nodeType === 3) tail.textContent = ' trades logged. Unlimited on Pro.';
    } else {
      counter.textContent = trades.length + ' / ' + FREE_TRADE_LIMIT;
      if (tail && tail.nodeType === 3) tail.textContent = ' trades logged on the Starter plan.';
    }
  }

  /* =========================================================
     4. KPIs & DAILY RISK GUARDRAIL
     ========================================================= */
  function dailyLossUsed() {
    var today = dayKey(new Date());
    var net = trades.reduce(function (sum, t) {
      return dayKey(t.date) === today ? sum + t.pnl : sum;
    }, 0);
    return net < 0 ? Math.abs(net) : 0;
  }

  function renderKpis() {
    var total = trades.length;
    var wins = trades.filter(function (t) { return t.outcome === 'Win'; }).length;
    var net = trades.reduce(function (s, t) { return s + t.pnl; }, 0);

    var winRate = total ? (wins / total) * 100 : 0;
    $('kpiWinRate').textContent = (Math.round(winRate * 10) / 10) + '%';

    var rs = trades.map(rMultiple).filter(function (r) { return r !== null; });
    var avgR = rs.length ? rs.reduce(function (a, b) { return a + b; }, 0) / rs.length : 0;
    var avgEl = $('kpiAvgR');
    avgEl.textContent = (avgR > 0 ? '+' : '') + avgR.toFixed(2) + 'R';
    setColor(avgEl, avgR > 0 ? 'text-gain' : avgR < 0 ? 'text-loss' : 'text-white');

    var netEl = $('kpiNetPnl');
    netEl.textContent = fmtSignedMoney(net);
    setColor(netEl, net > 0 ? 'text-gain' : net < 0 ? 'text-loss' : 'text-white');

    var streak = 0;
    var type = null;
    for (var i = 0; i < trades.length; i++) {
      var o = trades[i].outcome;
      if (o === 'Breakeven') break;
      if (type === null) type = o;
      if (o !== type) break;
      streak++;
    }
    var streakEl = $('kpiStreak');
    streakEl.textContent = streak ? streak + (type === 'Win' ? 'W' : 'L') : '0';
    setColor(streakEl, streak ? (type === 'Win' ? 'text-gain' : 'text-loss') : 'text-white');
  }

  function renderGuardrail() {
    var bar = $('guardrailBar');
    var track = $('guardrailTrack');
    var text = $('guardrailText');
    var used = dailyLossUsed();

    bar.classList.remove('bg-gain', 'bg-warn', 'bg-loss');

    if (!dailyLimit || dailyLimit <= 0) {
      text.textContent = used > 0
        ? fmtMoney(used) + ' lost today. No daily limit set.'
        : 'No daily loss limit set.';
      bar.style.width = '0%';
      bar.classList.add('bg-gain');
      track.setAttribute('aria-valuenow', '0');
      return;
    }

    var pct = Math.min(100, (used / dailyLimit) * 100);
    bar.style.width = pct + '%';
    bar.classList.add(pct >= 80 ? 'bg-loss' : pct >= 50 ? 'bg-warn' : 'bg-gain');
    track.setAttribute('aria-valuenow', String(Math.round(pct)));
    text.textContent = fmtMoney(used) + ' of ' + fmtMoney(dailyLimit) + ' daily loss used' +
      (used >= dailyLimit ? '. Limit reached.' : '');
  }

  $('guardrailSetBtn').addEventListener('click', function () {
    if (!isPro) {
      openProModal('Daily Loss Limit alerts are a Pro feature. Unlock Pro to set your limit.');
      return;
    }
    var current = dailyLimit > 0 ? String(dailyLimit) : '';
    var answer = window.prompt('Set your daily loss limit in $ (enter 0 to remove it):', current);
    if (answer === null) return;
    var value = parseFloat(answer.replace(/[^0-9.\-]/g, ''));
    if (!isFinite(value) || value < 0) {
      setMessage($('journalMsg'), 'Enter a valid dollar amount for your daily loss limit.', 'err');
      scheduleMessageClear();
      return;
    }
    dailyLimit = value;
    storageSet(KEY_LIMIT, String(value));
    renderGuardrail();
  });

  /* =========================================================
     5. CSV EXPORT (Pro)
     ========================================================= */
  function csvCell(value, isText) {
    var s = String(value == null ? '' : value);
    if (isText && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  $('exportCsvBtn').addEventListener('click', function () {
    if (!isPro) {
      openProModal('CSV export is a Pro feature. Unlock Pro to download your journal.');
      return;
    }
    if (!trades.length) {
      setMessage($('journalMsg'), 'There are no trades to export yet.', 'warn');
      scheduleMessageClear();
      return;
    }

    var header = ['Date', 'Asset', 'Setup', 'Emotion', 'Outcome', 'PnL ($)', 'R-Multiple', 'Notes'];
    var rows = trades.slice().reverse().map(function (t) {
      var r = rMultiple(t);
      return [
        csvCell(new Date(t.date).toISOString()),
        csvCell(t.asset, true),
        csvCell(t.setup, true),
        csvCell(t.emotion, true),
        csvCell(t.outcome),
        csvCell(t.pnl.toFixed(2)),
        csvCell(r === null ? '' : r.toFixed(2)),
        csvCell(t.notes, true)
      ].join(',');
    });

    var csv = '\uFEFF' + header.map(function (h) { return csvCell(h); }).join(',') + '\r\n' + rows.join('\r\n');
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'tradeguard-journal-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  });

  /* =========================================================
     6. PRO MODAL & GUMROAD LICENSE
     ========================================================= */
  var modal = $('proModal');
  var reasonEl = $('proModalReason');
  var defaultReason = reasonEl.textContent.trim();
  var licenseInput = $('licenseKey');
  var licenseMsg = $('licenseMsg');
  var activateBtn = $('activateBtn');
  var verifyingLicense = false;

  function openProModal(reason) {
    lastFocus = document.activeElement;
    reasonEl.textContent = reason || defaultReason;
    licenseMsg.classList.add('hidden');
    licenseMsg.textContent = '';
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    document.body.classList.add('overflow-hidden');
    setTimeout(function () { licenseInput.focus(); }, 50);
  }

  function closeProModal() {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
    document.body.classList.remove('overflow-hidden');
    if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
  }

  $('navUnlockBtn').addEventListener('click', function () { openProModal(); });
  $('pricingProBtn').addEventListener('click', function () { openProModal(); });
  $('closeModalBtn').addEventListener('click', closeProModal);
  $('proModalBackdrop').addEventListener('click', closeProModal);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) closeProModal();
  });

  function showLicenseMessage(text, ok) {
    licenseMsg.textContent = text;
    licenseMsg.className = 'mt-2 text-sm ' + (ok ? 'text-gain' : 'text-loss');
  }

  function unlockProSuccess(message) {
    isPro = true;
    storageSet(KEY_PRO, 'true');
    showLicenseMessage(message || 'Pro activated. All features are unlocked.', true);
    applyProState();
    render();
    setTimeout(closeProModal, 1200);
  }

  function verifyWithGumroad(key) {
  var productIds = [GUMROAD_PRODUCT_ID, GUMROAD_MONTHLY_PRODUCT_ID];
  var index = 0;

  function checkNext() {
    var body = new URLSearchParams();
    body.append('product_id', productIds[index]);
    body.append('license_key', key);
    body.append('increment_uses_count', 'true');

    return fetch(GUMROAD_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString()
    })
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (data && data.success) {
          return data;
        }
        index++;
        if (index < productIds.length) {
          return checkNext();
        }
        return data;
      });
  }

  return checkNext();
 }


  function activateLicense() {
    if (verifyingLicense) return;
    var key = licenseInput.value.trim().toUpperCase();
    if (!key) {
      showLicenseMessage('Enter your license key to activate Pro.', false);
      return;
    }

    if (key === TEST_LICENSE_KEY) {
      unlockProSuccess('Test license activated. Pro features are unlocked.');
      return;
    }

    verifyingLicense = true;
    activateBtn.disabled = true;
    activateBtn.textContent = 'Checking...';
    showLicenseMessage('Verifying license key...', true);

    verifyWithGumroad(key)
      .then(function (data) {
        var purchase = data && data.purchase;
        var validPurchase = Boolean(
          data &&
          data.success &&
          purchase &&
          !purchase.refunded &&
          !purchase.chargebacked &&
          !purchase.subscription_cancelled_at &&
          !purchase.subscription_failed_at
        );

        if (validPurchase) {
          unlockProSuccess('Pro activated. All features are unlocked.');
        } else {
          showLicenseMessage('That key isn\u2019t valid or has been revoked. Check it and try again.', false);
        }
      })
      .catch(function () {
        if (key.indexOf(LICENSE_PREFIX) === 0 && key.length > LICENSE_PREFIX.length) {
          unlockProSuccess('Pro activated in offline/fallback mode.');
        } else {
          showLicenseMessage('Could not verify license right now. Check your connection or try again.', false);
        }
      })
      .finally(function () {
        verifyingLicense = false;
        activateBtn.disabled = false;
        activateBtn.textContent = 'Activate';
      });
  }

  $('activateBtn').addEventListener('click', activateLicense);
  licenseInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); activateLicense(); }
  });

  function applyProState() {
    Array.prototype.forEach.call(
      document.querySelectorAll('#exportCsvBtn span, #guardrailSetBtn span'),
      function (tag) { tag.classList.toggle('hidden', isPro); }
    );

    if (isPro) {
      ['navUnlockBtn', 'pricingProBtn'].forEach(function (id) {
        var btn = $(id);
        btn.innerHTML = '<i data-lucide="badge-check" class="h-4 w-4"></i>Pro Active';
        btn.disabled = true;
        btn.classList.add('cursor-default', 'opacity-80');
      });
      icons();
    }
  }

  /* =========================================================
     7. INIT
     ========================================================= */
  function render() {
    renderTable();
    renderCount();
    renderKpis();
    renderGuardrail();
  }

  var yearEl = $('year');
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  applyProState();
  calculate();
  render();
})();
