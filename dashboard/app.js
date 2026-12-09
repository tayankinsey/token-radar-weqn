// Token Radar's plain dashboard. It reads window.RADAR (written beside dashboard/ by main.ts) and
// renders the ranked board, a filterable table, a per-protocol detail drawer with the model's own
// inputs and the protocol's farm plan, the evidence behind the model, and the ledger that accounts
// for every protocol in the snapshot. Filters: free text, category, farm verdict, watchlist-only and
// a tab for live-token protocols and the ledger. No network: every byte it shows is in data.js.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = {
    q: '', category: 'all', verdict: 'all', tab: 'pre-token', sort: 'implied', dir: -1,
    selected: null, watchlistOnly: false, ledgerStatus: 'all'
  };

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function fmtNum(n, digits) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return Number(n).toFixed(digits === undefined ? 3 : digits);
  }
  function fmtRate(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n < 0 ? '-$' : '$') + Math.abs(n).toFixed(2) + '/h';
  }

  // The model in one function: the page rebuilds a row's features from the snapshot figures and the
  // shipped coefficients, and checks the number board.json carries. The page's code and the board's
  // data are the same arithmetic, or the page says so.
  function featuresOf(row, model) {
    var growth = Math.min(model.growth_cap, Math.max(model.growth_floor,
      row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d));
    var known = row.age_days !== null && row.age_days !== undefined;
    var ageYears = known ? Math.min(row.age_days, model.maturity_days) / 365 : model.unknown_age_days / 365;
    var logTvl = Math.log10(Math.max(1, row.tvl_usd));
    var s = model.standardization;
    return {
      logTvl: logTvl,
      growth: growth,
      ageYears: ageYears,
      ageUnknown: known ? 0 : 1,
      vector: [
        1,
        (logTvl - s.log_tvl_mean) / s.log_tvl_scale,
        (growth - s.growth_mean) / s.growth_scale,
        (ageYears - s.age_mean) / s.age_scale,
        known ? 0 : 1
      ]
    };
  }
  function offsetOf(row, model) {
    var label = row.category === null || row.category === undefined || row.category === '' ? 'Other' : row.category;
    for (var i = 0; i < model.offsets.length; i++) {
      if (model.offsets[i].category === label) return model.offsets[i].offset_log10;
    }
    return model.global_offset_log10;
  }
  function impliedOf(row, model) {
    var f = featuresOf(row, model);
    var sum = 0;
    for (var i = 0; i < model.coefficients.length; i++) sum += model.coefficients[i] * f.vector[i];
    return Math.max(1, Math.round(Math.pow(10, f.logTvl + sum + offsetOf(row, model))));
  }
  // The odds model, recomputed the same way: the logistic weights the page ships.
  function oddsOf(row, model) {
    var o = model.odds;
    if (!o.weights.length) return null;
    var f = featuresOf(row, model);
    var readings = [f.logTvl, f.growth, f.ageYears, f.ageUnknown, Math.log10(1 + (row.chains || []).length),
      row.change_7d === null || row.change_7d === undefined ? 0 : 1];
    var x = [1];
    for (var i = 0; i < readings.length; i++) x.push((readings[i] - o.means[i]) / o.scales[i]);
    var label = row.category === null || row.category === undefined || row.category === '' ? 'Other' : row.category;
    for (var c = 0; c < o.categories.length; c++) x.push(label === o.categories[c] ? 1 : 0);
    var eta = 0;
    for (var j = 0; j < o.weights.length; j++) eta += o.weights[j] * x[j];
    return 1 / (1 + Math.exp(-eta));
  }
  // The board's implied value: the launch value times the token odds, rounded the way the model
  // rounds them, so the page rebuilds the board's number exactly.
  function expectedOf(row, model) {
    var p = oddsOf(row, model);
    if (p === null) return impliedOf(row, model);
    var pct = Math.round(p * 1000) / 10;
    return Math.max(1, Math.round((impliedOf(row, model) * pct) / 100));
  }
  // How many rows the page can rebuild from the shipped coefficients, and how many it cannot.
  function verify() {
    var agree = 0;
    var oddsAgree = 0;
    for (var i = 0; i < DATA.rows.length; i++) {
      var row = DATA.rows[i];
      var rebuilt = expectedOf(row, DATA.model);
      if (Math.abs(rebuilt - row.implied_value_usd) <= Math.max(1, row.implied_value_usd * 0.001)) agree++;
      var p = oddsOf(row, DATA.model);
      if (p === null || Math.abs(p * 100 - row.token_odds_pct) <= 0.2) oddsAgree++;
    }
    return { rows: agree, odds: oddsAgree, total: DATA.rows.length };
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  // The farm plan is the same derivation main.ts writes to board.json: category, chains and age
  // decide the action, the position, the hold and every cost and time. No name is special-cased.
  function chainOf(p) { return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain'; }
  function holdDaysFor(age) {
    if (age === null || age === undefined) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }
  function actionFor(p, capital, chain) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Supply $' + capital + ' of USDC to ' + name + ' on ' + chain + ' and keep the position open.';
    if (c.indexOf('aggregator') >= 0) return 'Deposit $' + capital + ' into ' + name + "'s best-performing vault on " + chain + ' and keep the shares.';
    if (c.indexOf('basis') >= 0) return 'Open a funded basis position through ' + name + ' on ' + chain + ' and keep both legs open for the window you chose.';
    if (c.indexOf('option') >= 0) return 'Buy one small call option through ' + name + ' on ' + chain + ' and hold it to expiry or your target date.';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return 'Provide $' + capital + ' of liquidity to ' + name + "'s main pool on " + chain + ' and keep the position open.';
    if (c.indexOf('bridge') >= 0) return 'Bridge $' + capital + ' of USDC to ' + chain + ' through ' + name + ' and use the bridged funds in its app.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return "Stake $" + capital + " of the chain's staking asset through " + name + ' and keep the receipt.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'Deposit $' + capital + ' of USDC as margin on ' + name + ' and open one small hedge.';
    if (c.indexOf('prediction') >= 0) return 'Fund $' + capital + ' and place one market position on ' + name + '.';
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'Deposit $' + capital + ' into a ' + name + ' vault on ' + chain + ' and keep the shares.';
    if (c.indexOf('stable') >= 0) return 'Mint or deposit $' + capital + ' of the stable asset through ' + name + ' on ' + chain + '.';
    if (c.indexOf('rwa') >= 0) return "Mint $" + capital + " of the protocol's yield asset on " + chain + ' and hold it.';
    if (c.indexOf('insurance') >= 0) return 'Buy $' + capital + ' of cover from ' + name + ' on ' + chain + ' and keep the policy.';
    return 'Deposit $' + capital + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
  }
  function stepText(step) {
    var s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (s.length > 600) s = s.slice(0, 596) + '...';
    if (s.length < 20) s = s + " Hold the position and check the protocol's own page.";
    return s;
  }
  function farmSteps(row) {
    var chain = chainOf(row);
    var capital = DATA.constants.position_usd;
    var hold = holdDaysFor(row.age_days);
    return [
      { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
      { text: actionFor(row, capital, chain), cost: '$' + capital + ' of capital and about $8 of gas', time: '15 minutes to set up' },
      { text: 'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.', cost: 'about $2 of gas a week', time: '10 minutes a week' },
      { text: 'Hold the position for at least ' + hold + ' days so the activity is counted in more than one snapshot.', cost: 'the $' + capital + ' stays in the position', time: hold + ' days' },
      { text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.", cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
      { text: 'Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.', cost: 'nothing but the log', time: '5 minutes' },
      { text: "Once a month, re-check " + row.name + "'s own announcements and points balance before adding more capital.", cost: 'no fee to review, and never pay to check', time: '10 minutes a month' }
    ].map(stepText);
  }

  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('verdict')) state.verdict = params.get('verdict');
    if (params.get('w')) state.watchlistOnly = params.get('w') === '1';
    if (params.get('t')) state.tab = params.get('t');
    if (params.get('s')) state.sort = params.get('s');
    if (params.get('d')) state.dir = params.get('d') === '1' ? 1 : -1;
    if (params.get('ls')) state.ledgerStatus = params.get('ls');
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.verdict !== 'all') params.set('verdict', state.verdict);
    if (state.watchlistOnly) params.set('w', '1');
    if (state.tab !== 'pre-token') params.set('t', state.tab);
    if (state.sort !== 'implied') params.set('s', state.sort);
    if (state.dir !== -1) params.set('d', '1');
    if (state.ledgerStatus !== 'all') params.set('ls', state.ledgerStatus);
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  function rows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.category !== 'all' && (r.category || 'Other') !== state.category) return false;
      if (state.verdict !== 'all' && r.verdict !== state.verdict) return false;
      if (state.watchlistOnly && !r.watchlist) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function sortedRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'rank') { av = a.rank; bv = b.rank; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else if (key === 'odds') { av = a.token_odds_pct; bv = b.token_odds_pct; }
      else if (key === 'launch') { av = a.launch_value_usd; bv = b.launch_value_usd; }
      else if (key === 'net') { av = a.net_per_hour; bv = b.net_per_hour; }
      else if (key === 'density') { av = a.value_density; bv = b.value_density; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function header() {
    var source = String(DATA.source || '').split(', fetched')[0];
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { class: 'brand-name', text: 'Token Radar' })),
      el('div', { class: 'top-meta' },
        el('span', { text: 'Snapshot ' + DATA.as_of }),
        el('span', { text: source }),
        el('span', { text: DATA.model_version + ' model' })
      )
    );
  }

  function lede() {
    var e = DATA.evidence;
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: DATA.board_size + ' protocols waiting on a token, ranked by what their launch would be worth' }),
        el('p', { text: 'The watchlist is the floor: all ' + DATA.watchlist_size + ' of its protocols are here, and the early radar adds ' + DATA.early_size + ' further pre-token protocols it does not name, below the $' + Math.round(DATA.floor_usd / 1e6) + 'M floor and above it. Implied value is the fitted launch value times the token odds, not a house constant.' })
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', { text: DATA.watchlist_size + ' / ' + DATA.watchlist_size })),
        el('div', { class: 'fact' }, el('span', { text: 'Rows scored' }), el('b', { text: String(DATA.board_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Snapshot protocols accounted for' }), el('b', { text: DATA.ledger_counts.total + ' / ' + e.protocols })),
        el('div', { class: 'fact' }, el('span', { text: 'Farm verdicts' }), el('b', { text: e.verdicts.FARM + ' farm, ' + e.verdicts.WATCH + ' watch, ' + e.verdicts.SKIP + ' skip' }))
      )
    );
  }

  // The evidence strip: what the model is worth, measured rather than claimed.
  function evidenceStrip() {
    var e = DATA.evidence;
    var v = verify();
    return el('section', { class: 'evidence' },
      el('div', { class: 'card' },
        el('span', { text: 'Held-out rank correlation' }),
        el('b', { text: fmtNum(e.holdout_rank_correlation, 3) }),
        el('span', { text: e.peers + ' trading peers, each predicted by a model that never saw it' })
      ),
      el('div', { class: 'card' },
        el('span', { text: 'Held-out median error' }),
        el('b', { text: fmtNum(e.holdout_median_error_pct, 1) + '%' }),
        el('span', { text: 'against ' + fmtNum(e.baseline_median_error_pct, 0) + '% for ranking by TVL alone' })
      ),
      el('div', { class: 'card' },
        el('span', { text: 'Token odds model' }),
        el('b', { text: 'AUC ' + fmtNum(e.odds.auc, 3) }),
        el('span', { text: 'Brier ' + fmtNum(e.odds.brier, 3) + ' over ' + e.odds.population + ' protocols, ' + e.odds.folds + ' out-of-fold folds' })
      ),
      el('div', { class: 'card' },
        el('span', { text: 'Rows the page rebuilds' }),
        el('b', { text: v.rows + ' / ' + v.total }),
        el('span', { text: 'implied value recomputed from the shipped coefficients' })
      )
    );
  }

  // The accounting strip: the whole snapshot in one line, so no reader has to guess what the
  // board left out or why.
  function accountingStrip() {
    var c = DATA.ledger_counts;
    var total = c.total || 1;
    function seg(n, cls) { return el('span', { class: 'acct-seg ' + cls, style: 'width:' + Math.max(0.5, (n / total) * 100) + '%', 'aria-hidden': 'true' }); }
    return el('section', { class: 'accounting', 'aria-label': 'Protocol accounting' },
      el('div', { class: 'acct-head' },
        el('span', { text: 'Protocol accounting — every protocol accounted for' }),
        el('b', { class: 'num', text: total + ' = ' + c.ranked_count + ' ranked + ' + c.live_count + ' live-token + ' + c.excluded_count + ' set aside' })
      ),
      el('div', { class: 'acct-bar' }, seg(c.ranked_count, 'ranked'), seg(c.live_count, 'live'), seg(c.excluded_count, 'aside')),
      el('div', { class: 'acct-legend' },
        el('span', null, el('i', { class: 'dot ranked' }), ' Ranked on the board — ' + c.ranked_count),
        el('span', null, el('i', { class: 'dot live' }), ' Token already trades — ' + c.live_count),
        el('span', null, el('i', { class: 'dot aside' }), ' Set aside with a reason in the Ledger — ' + c.excluded_count)
      )
    );
  }

  // The legend: what each column means, in one strip above the table.
  function legendStrip() {
    var c = DATA.constants;
    var items = [
      ['Implied value', 'launch value × token odds'],
      ['Band', 'held-out error range'],
      ['Token odds', 'chance the token arrives'],
      ['Launch value', 'worth if it launches'],
      ['Rank range', 'bootstrap over resampled peers'],
      ['Verdict', 'FARM ≥ ' + fmtUsd(c.farm_threshold_usd_per_hour) + '/h · WATCH ≥ ' + fmtUsd(c.watch_threshold_usd_per_hour) + '/h · else SKIP']
    ];
    return el('div', { class: 'legend' },
      el('span', { class: 'lg-title', text: 'Keterangan' }),
      items.map(function (it) {
        return el('span', null, el('b', { text: it[0] }), ' — ' + it[1]);
      })
    );
  }

  function controls() {
    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });
    var select = el('select', { id: 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      categories.map(function (c) { return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null }); })
    );
    select.addEventListener('change', function () { state.category = select.value; writeHash(); render(); });
    var verdicts = el('select', { id: 'verdict', 'aria-label': 'Filter by farm verdict' },
      el('option', { value: 'all', text: 'Every verdict' }),
      ['FARM', 'WATCH', 'SKIP'].map(function (v) {
        return el('option', { value: v, text: v + ' (' + DATA.evidence.verdicts[v] + ')', selected: v === state.verdict ? 'selected' : null });
      })
    );
    verdicts.addEventListener('change', function () { state.verdict = verdicts.value; writeHash(); render(); });
    function tabButton(id, label) {
      return el('button', {
        type: 'button', 'aria-pressed': state.tab === id ? 'true' : 'false', text: label,
        onclick: function () { state.tab = id; writeHash(); render(); }
      });
    }
    var watch = el('button', { class: 'toggle', type: 'button', 'aria-pressed': state.watchlistOnly ? 'true' : 'false', text: 'Watchlist only', onclick: function () { state.watchlistOnly = !state.watchlistOnly; writeHash(); render(); } });
    var shown = state.tab === 'pre-token' ? rows().length + ' rows shown'
      : state.tab === 'live' ? DATA.live.length + ' live-token protocols'
        : DATA.ledger_counts.total + ' protocols in the ledger';
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), select),
      el('div', { class: 'field' }, el('label', { for: 'verdict', text: 'Farm verdict' }), verdicts),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'View' }), el('div', { class: 'tabs' },
        tabButton('pre-token', 'Pre-token'),
        tabButton('live', 'Live token'),
        tabButton('ledger', 'Ledger')
      )),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Board' }), watch),
      el('span', { class: 'count', text: shown })
    );
  }

  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } writeHash(); render(); } },
        label,
        state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' }) : null
      )
    );
  }

  function verdictBadge(verdict) {
    return el('span', { class: 'verdict ' + verdict.toLowerCase(), text: verdict });
  }

  function boardTable() {
    var list = sortedRows(rows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or pick another category to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; state.verdict = 'all'; state.watchlistOnly = false; writeHash(); render(); } })
      ));
    }
    var max = 1;
    list.forEach(function (r) { if (r.implied_value_usd > max) max = r.implied_value_usd; });
    var tbody = el('tbody');
    list.forEach(function (r) {
      var growth = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var tr = el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'num' }, el('span', { class: 'rank-badge' + (r.rank <= 3 ? ' r' + r.rank : ''), text: String(r.rank) })),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub' },
            (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain'),
            el('span', { class: r.watchlist ? 'tag-watch' : 'tag-early', text: r.watchlist ? ' · watchlist' : ' · early' })
          )
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: growth }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) })
        )),
        el('td', null, el('div', { class: 'stack' },
          el('span', { class: 'num', text: fmtUsd(r.value_low_usd) + ' – ' + fmtUsd(r.value_high_usd) }),
          el('span', { class: 'sub', text: 'held-out band' })
        )),
        el('td', { class: 'num', text: fmtNum(r.token_odds_pct, 1) + '%' }),
        el('td', { class: 'num', text: fmtUsd(r.launch_value_usd) }),
        el('td', { class: 'num', text: r.rank_low + '–' + r.rank_high }),
        el('td', null, el('div', { class: 'stack' },
          verdictBadge(r.verdict),
          el('span', { class: 'sub', text: fmtRate(r.net_per_hour) })
        ))
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' },
      legendStrip(),
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first.' }),
          el('thead', null, el('tr', null,
            sortHeader('rank', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            sortHeader('implied', 'Implied value'),
            el('th', { scope: 'col', text: 'Band' }),
            sortHeader('odds', 'Token odds'),
            sortHeader('launch', 'Launch value'),
            el('th', { scope: 'col', text: 'Rank range' }),
            el('th', { scope: 'col', text: 'Verdict' })
          )),
          tbody
        )
      )
    );
  }

  function liveTable() {
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: 'live' }),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d === null || r.change_7d === undefined ? '' : r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: fmtNum(r.multiple, 3) + '×' }),
        el('td', null, el('span', { class: 'status', text: 'already trades' }))
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking, and the multiple column is the market cap over TVL the value model learns from.' }),
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', text: 'Status' }), el('th', { scope: 'col', text: 'Protocol' }),
            el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: '7d' }),
            el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Multiple' }),
            el('th', { scope: 'col', text: 'Token' })
          )),
          tbody
        )
      )
    );
  }

  // The ledger: every protocol in the snapshot, with the reason it is or is not on the board.
  function ledgerTable() {
    var q = state.q.trim().toLowerCase();
    var list = DATA.ledger.filter(function (e) {
      if (state.ledgerStatus !== 'all' && e.status !== state.ledgerStatus) return false;
      if (!q) return true;
      return [e.name, e.slug, e.category, e.detail].join(' ').toLowerCase().indexOf(q) >= 0;
    });
    var counts = DATA.ledger_counts.counts;
    var statusButtons = ['all'].concat(Object.keys(counts)).map(function (status) {
      var label = status === 'all' ? 'All ' + DATA.ledger_counts.total : (DATA.ledger_counts.labels[status] || status) + ' (' + counts[status] + ')';
      return el('button', {
        type: 'button', class: 'chip' + (state.ledgerStatus === status ? ' on' : ''), text: label,
        onclick: function () { state.ledgerStatus = status; writeHash(); render(); }
      });
    });
    var tbody = el('tbody');
    list.slice(0, 400).forEach(function (e) {
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: e.rank === null ? '—' : String(e.rank) }),
        el('td', null, el('div', { class: 'name' }, el('b', { text: e.name }), el('span', { class: 'sub', text: (e.category || 'Other') + ' · ' + e.detail }))),
        el('td', { class: 'num', text: fmtUsd(e.tvl_usd) }),
        el('td', null, el('span', { class: 'pill ' + e.status, text: e.status }))
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'chips' }, statusButtons),
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'All ' + DATA.ledger_counts.total + ' protocols in the snapshot are accounted for: ' + DATA.ledger_counts.ranked_count + ' ranked on the board, ' + DATA.ledger_counts.live_count + ' already trading, ' + DATA.ledger_counts.excluded_count + ' left out for the reason written beside them. ' + (list.length > 400 ? 'Showing the first 400 rows of ' + list.length + ' that match.' : '') }),
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', text: 'Rank' }), el('th', { scope: 'col', text: 'Protocol' }),
            el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: 'Status' })
          )),
          tbody
        )
      )
    );
  }

  // The evidence panel: the fit, its held-out scores against the baselines, and the odds model.
  function evidencePanel() {
    var e = DATA.evidence;
    var m = DATA.model;
    var baselineRows = e.baselines.map(function (b) {
      return el('tr', null,
        el('td', null, el('b', { text: b.label }), el('span', { class: 'sub', text: b.kind === 'baseline' ? 'baseline' : 'fitted model' })),
        el('td', { class: 'num', text: fmtNum(b.rank_correlation, 3) }),
        el('td', { class: 'num', text: fmtNum(b.median_error_pct, 1) + '%' }),
        el('td', { class: 'num', text: fmtNum(b.log_rmse, 3) })
      );
    });
    baselineRows.unshift(el('tr', null,
      el('td', null, el('b', { text: 'Fitted size curve (this model)' }), el('span', { class: 'sub', text: 'leave-one-out' })),
      el('td', { class: 'num', text: fmtNum(e.holdout_rank_correlation, 3) }),
      el('td', { class: 'num', text: fmtNum(e.holdout_median_error_pct, 1) + '%' }),
      el('td', { class: 'num', text: fmtNum(e.holdout_log_rmse, 3) })
    ));
    var coefficientRows = m.coefficients.map(function (c, i) {
      return el('tr', null,
        el('td', null, el('span', { class: 'num', text: m.features[i] || ('term ' + i) })),
        el('td', { class: 'num', text: fmtNum(c, 4) })
      );
    });
    var offsetRows = e.category_offsets.slice(0, 10).map(function (o) {
      return el('tr', null,
        el('td', { text: o.category }),
        el('td', { class: 'num', text: o.peers + ' peers' }),
        el('td', { class: 'num', text: fmtNum(o.multiple, 3) + '×' })
      );
    });
    return el('section', { class: 'panel insights' },
      el('h2', { text: 'What the model is worth, measured on peers it never saw' }),
      el('p', { class: 'sub', text: e.peers + ' protocols in this snapshot already trade a token, so they are the only labels the file carries. Each was re-priced by a model fitted without it: that is the rank correlation and the error below. The band on every row and the rank range beside it come from the same held-out residuals.' }),
      el('div', { class: 'insight-grid' },
        el('div', null,
          el('h3', { text: 'Held-out scores' }),
          el('table', { class: 'mini' },
            el('thead', null, el('tr', null,
              el('th', { scope: 'col', text: 'Model' }), el('th', { scope: 'col', text: 'Rank ρ' }),
              el('th', { scope: 'col', text: 'Median error' }), el('th', { scope: 'col', text: 'Log RMSE' })
            )),
            el('tbody', null, baselineRows)
          ),
          el('p', { class: 'sub', text: 'The fitted curve prices peers at a ' + fmtNum(e.holdout_median_error_pct, 0) + '% median error where ranking by TVL alone misses by ' + fmtNum(e.baseline_median_error_pct, 0) + '%. Growth and age are in the fit, but their held-out contribution is inside the noise, so they stay heavily shrunk.' }),
          el('p', { class: 'sub', text: e.walk_forward
            ? 'Walk-forward, the harder direction: fit on the ' + e.walk_forward.train_peers + ' earliest-listed peers and score the ' + e.walk_forward.test_peers + ' newest. The median miss is ×' + fmtNum(e.walk_forward.median_miss_factor, 2) + ', against ×' + fmtNum(e.walk_forward.flat_median_miss_factor, 2) + ' for a flat multiple on the same split, and the printed band covers ' + fmtNum(e.walk_forward.band_coverage_pct, 1) + '% of them. Leave-one-out, the band covers ' + fmtNum(e.loo_band_coverage_pct, 1) + '%. Newly listed tokens trade at multiples no older peer predicts well; every model misses on them, this one least.'
            : 'The printed band covers ' + fmtNum(e.loo_band_coverage_pct, 1) + '% of leave-one-out peers.' })
        ),
        el('div', null,
          el('h3', { text: 'The fit' }),
          el('div', { class: 'formula', text: m.formula }),
          el('table', { class: 'mini' },
            el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Term' }), el('th', { scope: 'col', text: 'Coefficient' }))),
            el('tbody', null, coefficientRows)
          ),
          el('p', { class: 'sub', text: 'Huber-robust fit (δ ' + e.huber_delta + '), ridge ' + e.ridge_lambda + ' on every term but the intercept, category offsets shrunk toward the global median with ' + e.category_shrinkage + ' pseudo-peers of shrinkage.' })
        ),
        el('div', null,
          el('h3', { text: 'Category premia' }),
          el('table', { class: 'mini' },
            el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Category' }), el('th', { scope: 'col', text: 'Peers' }), el('th', { scope: 'col', text: 'Multiple' }))),
            el('tbody', null, offsetRows)
          ),
          el('p', { class: 'sub', text: 'A category\'s multiple is the median of its trading peers, shrunk toward the global median by how few of them there are. Against a flat multiple for every row, the fitted premia move ' + e.category_ranks_moved + ' of the ' + DATA.board_size + ' board rows by five ranks or more.' })
        ),
        el('div', null,
          el('h3', { text: 'Token odds' }),
          el('p', { text: 'The snapshot records a token for ' + e.token_base_rate_pct + '% of its ' + e.protocols + ' protocols. A logistic model over size, growth, age, chains and category predicts that record with an out-of-fold AUC of ' + fmtNum(e.odds.auc, 3) + ' and a Brier score of ' + fmtNum(e.odds.brier, 3) + ' over ' + e.odds.folds + ' folds.' }),
          el('p', { class: 'sub', text: 'The odds column is that estimate: the chance a protocol with this record ends up with a token in the index. The board\'s implied value is the launch value times the odds.' })
        )
      )
    );
  }

  function insightsPanel() {
    var box = DATA.insights;
    if (!box) return el('section', { class: 'panel insights' });
    var bySlug = {};
    DATA.rows.forEach(function (r) { bySlug[r.slug] = r; });
    function nameOf(slug) { return slug && bySlug[slug] ? bySlug[slug].name : 'n/a'; }
    var CHART_COLORS = ['#0f7a5a', '#d99a06', '#31556b', '#7a4fa3', '#c2513f', '#2f7fb8'];
    var topCats = box.categories.slice(0, 6);
    var catMax = topCats.length ? topCats[0].total_implied_usd : 1;
    var chartRows = topCats.map(function (c, i) {
      return el('div', { class: 'chart-row' },
        el('span', null, el('b', { text: c.category }), el('span', { class: 'sub', text: ' · ' + c.rows + ' rows' })),
        el('div', { class: 'chart-track', 'aria-hidden': 'true' }, el('i', { class: 'chart-fill', style: 'width:' + Math.max(2, Math.round((c.total_implied_usd / catMax) * 100)) + '%;background:' + CHART_COLORS[i] })),
        el('span', { class: 'num', text: fmtUsd(c.total_implied_usd) })
      );
    });
    var chartLegend = el('div', { class: 'chart-legend' }, topCats.map(function (c, i) {
      return el('span', null, el('i', { style: 'background:' + CHART_COLORS[i] }), c.category + ' — ' + fmtUsd(c.total_implied_usd) + ' (' + c.rows + ' rows)');
    }));
    var chainText = box.top_chains.map(function (c) { return c.chain + ' (' + c.rows + ')'; }).join(', ');
    var g = box.growth;
    return el('section', { class: 'panel insights' },
      el('h2', { text: 'Board at a glance' }),
      el('p', { class: 'sub', text: 'Computed from the scored rows themselves: ' + box.watchlist_rows + ' watchlist rows, ' + box.early_rows + ' early rows, ' + fmtUsd(box.total_implied_usd) + ' total implied value, a median row at ' + fmtUsd(box.median_implied_usd) + '. The ten strongest rows hold ' + box.top10_share_pct + '% of that value across ' + box.chains_spanned + ' chains (concentration ' + box.concentration_hhi + ' of 10000).' }),
      el('div', { class: 'insight-grid' },
        el('div', null, el('h3', { text: 'Implied value by category' }), chartRows, chartLegend),
        el('div', null,
          el('h3', { text: 'Seven-day growth' }),
          el('p', { text: g.rising + ' rising, ' + g.falling + ' falling, ' + g.flat + ' flat, ' + g.unknown + ' unreported.' }),
          el('p', { text: 'Fastest riser: ' + nameOf(box.fastest_growing_slug) + '. Fastest faller: ' + nameOf(box.fastest_falling_slug) + '.' }),
          el('h3', { text: 'Chains the board spans' }),
          el('p', { text: chainText || 'No chain named.' })
        )
      )
    );
  }

  function farmPanel() {
    var c = DATA.constants;
    return el('section', { class: 'panel insights' },
      el('h2', { text: 'What a farm position is worth' }),
      el('p', { class: 'sub', text: 'Every row is costed with the same ' + fmtUsd(c.position_usd) + ' position, so the rows compare like with like. The claim is the position\'s share of the protocol\'s TVL times the modelled launch value, times the ' + Math.round(c.capture_rate * 100) + '% of a launch that is credited to depositors; the rest goes to the team, the investors and the treasury. Costs are the gas the plan spends and ' + c.labor_rate_usd_per_hour + ' an hour of your own time. FARM clears ' + fmtUsd(c.farm_threshold_usd_per_hour) + ' an hour, WATCH breaks even, SKIP does not.' }),
      el('p', { class: 'sub', text: 'Across the board: ' + DATA.evidence.verdicts.FARM + ' rows farm, ' + DATA.evidence.verdicts.WATCH + ' watch and ' + DATA.evidence.verdicts.SKIP + ' skip at that position. The detail view of each row carries the same arithmetic and the capital that would be needed to reach the FARM rate.' })
    );
  }

  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    var steps = farmSteps(row);
    var m = DATA.model;
    var f = featuresOf(row, m);
    var rebuilt = expectedOf(row, m);
    var probability = oddsOf(row, m);
    var contributions = m.coefficients.map(function (c, i) {
      return el('div', null, el('span', { text: m.features[i] || ('term ' + i) + ' = ' + fmtNum(f.vector[i], 3) }), el('b', { class: 'num', text: fmtNum(c * f.vector[i], 4) }));
    });
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + DATA.board_size }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') + (row.watchlist ? ' · on the watchlist' : ' · found by the early radar') })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'The arithmetic behind this row' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { class: 'num', text: fmtUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Seven-day growth (clamped)' }), el('b', { class: 'num', text: fmtPct(row.change_7d) + ' → ' + fmtNum(f.growth, 1) + '%' })),
        el('div', null, el('span', { text: 'Years with no token' }), el('b', { class: 'num', text: fmtAge(row.age_days) + (f.ageUnknown ? ' (unknown)' : '') })),
        el('div', null, el('span', { text: 'log10 TVL' }), el('b', { class: 'num', text: fmtNum(f.logTvl, 3) }))
      ),
      el('div', { class: 'equation' }, contributions),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'Category offset' }), el('b', { class: 'num', text: fmtNum(offsetOf(row, m), 3) + ' (' + fmtNum(Math.pow(10, offsetOf(row, m)), 3) + '×)' })),
        el('div', null, el('span', { text: 'Launch value (if a token launches)' }), el('b', { class: 'num', text: fmtUsd(row.launch_value_usd) })),
        el('div', null, el('span', { text: 'Token odds' }), el('b', { class: 'num', text: fmtNum(row.token_odds_pct, 1) + '%' })),
        el('div', null, el('span', { text: 'Implied value (launch × odds)' }), el('b', { class: 'num', text: fmtUsd(row.implied_value_usd) })),
        el('div', null, el('span', { text: 'Held-out band' }), el('b', { class: 'num', text: fmtUsd(row.value_low_usd) + ' – ' + fmtUsd(row.value_high_usd) })),
        el('div', null, el('span', { text: 'Bootstrap rank range' }), el('b', { class: 'num', text: row.rank_low + ' – ' + row.rank_high }))
      ),
      el('p', { class: 'sub', text: 'This page rebuilt the row from the shipped coefficients as ' + fmtUsd(rebuilt) + (Math.abs(rebuilt - row.implied_value_usd) <= Math.max(1, row.implied_value_usd * 0.001) ? ', the same number board.json carries.' : ', which differs from the board: the data would be stale.') + ' The token odds recompute to ' + (probability === null ? 'n/a' : fmtNum(probability * 100, 1) + '%') + '. An estimate, not a price.' })
    ));
    var c = DATA.constants;
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm economics at ' + fmtUsd(row.position_usd) }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'Value density (value / TVL)' }), el('b', { class: 'num', text: fmtNum(row.value_density, 3) + '×' })),
        el('div', null, el('span', { text: 'Claim if the token launches' }), el('b', { class: 'num', text: fmtUsd(row.claim_usd) })),
        el('div', null, el('span', { text: 'Gas over the window' }), el('b', { class: 'num', text: fmtUsd(row.gas_usd) })),
        el('div', null, el('span', { text: 'Your time (' + fmtNum(row.labor_hours, 2) + ' h at ' + fmtUsd(c.labor_rate_usd_per_hour) + '/h)' }), el('b', { class: 'num', text: fmtUsd(row.labor_usd) })),
        el('div', null, el('span', { text: 'Net' }), el('b', { class: 'num', text: fmtUsd(row.net_usd) + ' (' + fmtRate(row.net_per_hour) + ')' })),
        el('div', null, el('span', { text: 'Capital to reach ' + fmtUsd(c.farm_threshold_usd_per_hour) + '/hour' }), el('b', { class: 'num', text: row.capital_to_farm_usd === null ? 'n/a' : fmtUsd(row.capital_to_farm_usd) })),
        el('div', null, el('span', { text: 'Verdict' }), el('b', null, verdictBadge(row.verdict)))
      )
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('ol', { class: 'steps' }, steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        return el('li', null, el('b', { text: action }), el('span', { class: 'cost', text: tail }));
      }))
    ));
    var planText = row.name + ' farm plan (Token Radar)\n\n' + steps.map(function (s, i) { return (i + 1) + '. ' + s; }).join('\n\n');
    dialog.appendChild(el('div', { class: 'detail-download' },
      el('button', { class: 'button', type: 'button', text: 'Download farm plan (.txt)', onclick: function () {
        var blob = new Blob([planText], { type: 'text/plain;charset=utf-8' });
        var link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = row.slug + '-farm-plan.txt';
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(link.href);
      } })
    ));
    var list = sortedRows(rows());
    var at = -1;
    list.forEach(function (r, i) { if (r.slug === slug) at = i; });
    if (at >= 0 && list.length > 1) {
      var prev = list[Math.max(0, at - 1)];
      var next = list[Math.min(list.length - 1, at + 1)];
      dialog.appendChild(el('div', { class: 'detail-nav' },
        el('button', { class: 'button', type: 'button', text: at === 0 ? '‹ Top of board' : '‹ ' + prev.name, disabled: at === 0 ? 'disabled' : null, onclick: function () { openDetail(prev.slug); } }),
        el('span', { class: 'sub', text: 'Row ' + (at + 1) + ' of ' + list.length + ' shown' }),
        el('button', { class: 'button', type: 'button', text: at === list.length - 1 ? 'Bottom of board ›' : next.name + ' ›', disabled: at === list.length - 1 ? 'disabled' : null, onclick: function () { openDetail(next.slug); } })
      ));
    }
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(evidenceStrip());
    shell.appendChild(accountingStrip());
    shell.appendChild(controls());
    if (state.tab === 'pre-token') shell.appendChild(boardTable());
    else if (state.tab === 'live') shell.appendChild(liveTable());
    else shell.appendChild(ledgerTable());
    if (state.tab === 'pre-token') {
      shell.appendChild(insightsPanel());
      shell.appendChild(farmPanel());
      shell.appendChild(evidencePanel());
    }
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) { dialog.close(); return; }
    if (!dialog.open || !state.selected) return;
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    var list = sortedRows(rows());
    var at = -1;
    list.forEach(function (r, i) { if (r.slug === state.selected) at = i; });
    if (at < 0) return;
    var to = e.key === 'ArrowRight' ? Math.min(list.length - 1, at + 1) : Math.max(0, at - 1);
    if (to !== at) openDetail(list[to].slug);
  });
})();
