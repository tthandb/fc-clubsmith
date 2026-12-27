// Everything the helper remembers, kept in this browser only.
(function (root) {
  'use strict';

  const PREFIX = 'squadHelper.';
  const SETTINGS = {
    // solve options, remembered from the last solve
    allowTradeable: false,
    allowSpecial: false,
    noTotw: false,
    allowExcluded: false,
    storageFirst: false,
    minimumRares: false,
    useUnassigned: false,
    useTransferDupes: false,
    keepSquad: false,
    useConcepts: false, // fill gaps with players the person does not own
    solveUsing: 'price',
    // Solve Dailies: its own solve options, and which SBCs it does (null: every one that refreshes daily)
    daily: {
      allowTradeable: true, allowSpecial: false, noTotw: false, allowExcluded: false, storageFirst: false,
      minimumRares: false, useUnassigned: false, useTransferDupes: false, solveUsing: 'price',
      minRating: 45, maxRating: 99, specialMinRating: 45, specialMaxRating: 99,
    },
    dailySets: null,
    // Streamlined SBCs, paid in points
    points: { concepts: 'none', preference: 'lowToHigh', useWaiting: true, more: false },
    // settings screen
    excludeActiveSquad: true,
    showTracker: true,
    showPrices: true, // price labels on EA's cards
    autoPrices: true, // look up cards without a price while they are on the screen
    platform: 'pc', // whose prices the labels show: 'pc' or 'console'
    gridMode: false, // item lists as a grid of cards
    wideMode: false, // the full screen width
    shortcuts: true,
    excludedLeagues: [],
    excludedClubs: [],
    excludedNations: [],
    keys: { back: 'Escape', confirm: ' ', cancel: 'Escape', panel: 'Alt+q' },
  };

  const HOUR = 3600000, DAY = 86400000;
  const LIMITS = { hourly: 90, daily: 300, prices: 200 };

  function read(key, fallback) {
    try {
      const text = localStorage.getItem(PREFIX + key);
      return text == null ? fallback : JSON.parse(text);
    } catch (e) {
      return fallback;
    }
  }

  function write(key, value) {
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(value));
      return true;
    } catch (e) {
      return false;
    }
  }

  const copy = (v) => JSON.parse(JSON.stringify(v));

  const settings = {
    all() {
      const saved = read('settings', {});
      const out = copy(SETTINGS);
      for (const key of Object.keys(out)) {
        if (typeof saved[key] === typeof out[key]) out[key] = saved[key];
      }
      out.daily = Object.assign(copy(SETTINGS.daily), saved.daily);
      out.points = Object.assign(copy(SETTINGS.points), saved.points);
      out.keys = Object.assign(copy(SETTINGS.keys), saved.keys);
      return out;
    },
    get(key) { return this.all()[key]; },
    set(changes) { write('settings', Object.assign(this.all(), changes)); },
    reset() { write('settings', {}); },
  };

  // Rating ranges are remembered per challenge ("set:challenge") and per whole set ("s" + set).
  const ranges = {
    get(id) {
      return Object.assign({ minRating: 45, maxRating: 99, specialMinRating: 45, specialMaxRating: 99 },
        read('ranges', {})[id]);
    },
    set(id, range) {
      const all = read('ranges', {});
      all[id] = range;
      write('ranges', all);
    },
  };

  // Streamlined SBCs: limits per challenge, and the players the person is going to buy for one.
  const pointLimits = {
    get(id) { return Object.assign({ min: 1, max: 0, coins: 0, points: 0, clubMax: false }, read('pointLimits', {})[id]); },
    set(id, limits) { write('pointLimits', Object.assign(read('pointLimits', {}), { [id]: limits })); },
  };
  const shopping = {
    get(id) { return read('shopping', {})[id] || []; },
    set(id, list) { const all = read('shopping', {}); if (list.length) all[id] = list; else delete all[id]; write('shopping', all); },
  };

  // Locked cards, per club.
  const locks = {
    list(club) { return read('locks', {})[club] || []; },
    has(club, id) { return this.list(club).indexOf(String(id)) !== -1; },
    toggle(club, id) {
      const all = read('locks', {}), list = all[club] || [], key = String(id), at = list.indexOf(key);
      if (at === -1) list.push(key); else list.splice(at, 1);
      all[club] = list;
      write('locks', all);
      return at === -1;
    },
    remove(club, ids) {
      const all = read('locks', {}), gone = new Set(ids.map(String));
      all[club] = (all[club] || []).filter((id) => !gone.has(id));
      write('locks', all);
    },
  };

  // Cheapest prices seen on the transfer market, apart for "pc" and "console" because those markets
  // differ. A price of 0 means nobody was selling. The solver trusts a price for half an hour and
  // "sold out" for ten minutes; the labels on the cards show either for a day.
  const PRICE_KEPT = HOUR / 2, SOLD_OUT_KEPT = HOUR / 6;
  let priceText = null, priceTable = {};
  function priceList() {
    // Read again only when it changed: every card on the page asks for its price.
    const text = localStorage.getItem(PREFIX + 'prices');
    if (text !== priceText) { priceText = text; priceTable = read('prices', {}); }
    return priceTable;
  }
  const newer = (list, age) => Object.fromEntries(Object.entries(list || {}).filter(([, v]) => v.at > Date.now() - age(v)));
  const prices = {
    all: (platform) => newer(priceList()[platform], (v) => (v.price ? PRICE_KEPT : SOLD_OUT_KEPT)),
    seen(platform, defId) {
      const v = (priceList()[platform] || {})[defId];
      return v && v.at > Date.now() - DAY ? v : null;
    },
    set(platform, defId, price) {
      const list = priceList(), out = {};
      for (const p of ['pc', 'console']) out[p] = newer(list[p], () => DAY);
      out[platform][defId] = { price, at: Date.now() };
      write('prices', out);
    },
  };

  // Where cards come from: { at, cards: { definition: { kind, name, set, cost: { pc: { coins, squads, done, at } } } } }.
  // `mine` marks what the person chose; the lists never change that.
  const MOST_ORIGINS = 3000;
  const allOrigins = () => Object.assign({ at: 0, cards: {} }, read('origins', {}));
  const origins = {
    at: () => allOrigins().at,
    get: (defId) => { const c = originCards(); return c[defId]; },
    learn(list) {
      const all = allOrigins();
      for (const { def, kind, name, set } of list) {
        const old = all.cards[def];
        if (old && old.mine) continue;
        delete all.cards[def]; // so the newest come last
        all.cards[def] = Object.assign({ kind, name, set }, old && old.set === set && old.cost ? { cost: old.cost } : null);
      }
      all.cards = Object.fromEntries(Object.entries(all.cards).slice(-MOST_ORIGINS));
      all.at = Date.now();
      write('origins', all);
    },
    cost(defId, platform, cost) {
      const all = allOrigins(), card = all.cards[defId];
      if (!card) return;
      card.cost = Object.assign({}, card.cost, { [platform]: Object.assign({ at: Date.now() }, cost) });
      write('origins', all);
    },
    // kind null: back to what EA's lists say.
    choose(defId, kind) {
      const all = allOrigins(), old = all.cards[defId] || {}, learned = old.mine ? old.learned : old.kind ? old : undefined;
      if (kind) all.cards[defId] = Object.assign({}, kind === (learned && learned.kind) ? learned : { kind }, { mine: true, learned });
      else if (learned) all.cards[defId] = learned;
      else delete all.cards[defId];
      write('origins', all);
    },
  };
  let originText = null, originTable = {};
  function originCards() {
    const text = localStorage.getItem(PREFIX + 'origins');
    if (text !== originText) { originText = text; originTable = allOrigins().cards; }
    return originTable;
  }

  // The cheapest ordinary card per rating, for estimating what an SBC costs.
  const fodder = {
    all: (platform) => newer(read('fodder', {})[platform], () => 7 * DAY),
    set(platform, rating, price) {
      const all = read('fodder', {});
      all[platform] = Object.assign({}, all[platform], { [rating]: { price, at: Date.now() } });
      write('fodder', all);
    },
  };

  // Searches made for the labels in the last hour, so a reload does not start the count again.
  const autoSearches = {
    left: () => LIMITS.prices - read('autoSearches', []).filter((t) => t > Date.now() - HOUR).length,
    add() { write('autoSearches', read('autoSearches', []).filter((t) => t > Date.now() - HOUR).concat(Date.now())); },
  };

  // Submitted challenges in the last hour and day, against EA's limits.
  const tracker = {
    add(club, now) {
      const all = read('submitted', {});
      all[club] = (all[club] || []).filter((t) => t > (now || Date.now()) - DAY).concat(now || Date.now());
      write('submitted', all);
    },
    counts(club, at) {
      const now = at || Date.now();
      const day = (read('submitted', {})[club] || []).filter((t) => t > now - DAY).sort((a, b) => a - b);
      const hour = day.filter((t) => t > now - HOUR);
      const waits = [];
      if (hour.length) waits.push(hour[0] + HOUR - now);
      if (day.length) waits.push(day[0] + DAY - now);
      return { hourly: hour.length, daily: day.length, nextMs: waits.length ? Math.min.apply(null, waits) : 0 };
    },
  };

  root.SquadHelperStore = { settings, ranges, pointLimits, shopping, locks, prices, origins, fodder, autoSearches, tracker, LIMITS, SETTINGS };
})(window);
