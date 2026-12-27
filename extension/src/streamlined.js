// Streamlined SBCs: the options window, finding the cards that count, and the solution itself.
// main.js shows the preview and hands the cards in, together with every other solution.
(function (root) {
  'use strict';

  const S = root.SquadHelperSolver, Points = root.SquadHelperPoints, Store = root.SquadHelperStore, EA = root.SquadHelperEA, UI = root.SquadHelperUI, Log = root.SquadHelperLog;
  const h = UI.h;
  const MOST_COINS = 15000000;
  const cardsWord = (n) => UI.coins(n) + (n === 1 ? ' card' : ' cards');
  const keyOf = (set, challenge) => (set ? set.id : 0) + ':' + challenge.id;

  // A finished challenge that repeats starts over, so it needs all of its points again.
  function left(challenge) {
    const all = Number(challenge.scoreRequirement) || 0, done = Number(challenge.submittedScore) || 0;
    return done >= all ? all : all - done;
  }

  // ---------------------------------------------------------------- options

  // Start: { set, challenges: [...], repeats }. go(ranges, repeats, choice) begins to solve.
  function openOptions(start, go) {
    const { set, challenges } = start, one = challenges.length === 1 ? challenges[0] : null;
    const key = one ? keyOf(set, one) : 's' + set.id, most = EA.pointsLimit();
    const ranges = Store.ranges.get(key), limits = Store.pointLimits.get(key), kept = () => Store.settings.get('points');
    const run = { multiple: false, repeats: 1 };
    const get = (k) => (k in ranges ? ranges[k] : Store.settings.get(k));
    const set1 = (k, v) => { if (k in ranges) { ranges[k] = v; Store.ranges.set(key, ranges); } else Store.settings.set({ [k]: v }); refresh(); };
    const keep = (change) => { Store.settings.set({ points: Object.assign(kept(), change) }); refresh(); };
    const limit = (change) => { Object.assign(limits, change); Store.pointLimits.set(key, limits); refresh(); };
    const flip = (k, label, note) => UI.toggle(label, get(k), (v) => set1(k, v), note);

    const togo = one ? left(one) : 0;
    const amount = one && UI.number('Points to submit', limits.points > 0 && limits.points < togo ? limits.points : togo, 1, togo, (n) => limit({ points: n < togo ? n : 0 }));
    const max = one && UI.toggle('Max from club', limits.clubMax, (v) => limit({ clubMax: v }), 'As many points as your cards make, if they cannot finish it.');
    const concepts = UI.choice('Concepts', [{ value: 'none', label: 'None' }, { value: 'prefer', label: 'Prefer club' }, { value: 'only', label: 'Only concepts' }], kept().concepts, (v) => keep({ concepts: v }));
    const special = UI.range('Special Rating Range', ranges.specialMinRating, ranges.specialMaxRating, 45, 99, (a, b) => { set1('specialMinRating', a); set1('specialMaxRating', b); });
    const waiting = UI.toggle('Use Unassigned Cards', kept().useWaiting, (v) => keep({ useWaiting: v }));
    const count = UI.stepper('Repeat Count', 1, 1, Math.max(1, start.repeats), (n) => { run.repeats = n; });
    const many = start.repeats > 1 && UI.toggle('Solve Multiple Times', false, (v) => { run.multiple = v; refresh(); });

    const changed = h('small'), more = h('details', { class: 'sqh-more', open: kept().more, ontoggle: (e) => { if (e.target.open !== kept().more) keep({ more: e.target.open }); } });
    const reset = UI.button('Reset', () => {
      Object.assign(ranges, { minRating: 45, maxRating: 99 });
      Store.ranges.set(key, ranges);
      Store.settings.set({ allowExcluded: false, storageFirst: false, solveUsing: 'price' });
      keep({ preference: 'lowToHigh' });
      limit({ min: 1, max: 0, coins: 0 });
      paintMore();
    });
    const paintMore = () => more.replaceChildren(h('summary', null, 'More options ', changed),
      flip('allowExcluded', 'Allow Excluded Leagues, Nations & Clubs'), flip('storageFirst', 'Use Storage First'),
      UI.choice('Solve Using', [{ value: 'price', label: 'Price' }, { value: 'rating', label: 'Rating' }], get('solveUsing'), (v) => set1('solveUsing', v)),
      UI.choice('Preference', [{ value: 'lowToHigh', label: 'Low to high' }, { value: 'mixed', label: 'Mix' }, { value: 'highToLow', label: 'Fewest cards' }], kept().preference, (v) => keep({ preference: v })),
      UI.range('Rating Range', ranges.minRating, ranges.maxRating, 45, 99, (a, b) => { set1('minRating', a); set1('maxRating', b); }),
      UI.range('Number of Players (' + most + ' = no limit)', limits.min, limits.max || most, 1, most, (a, b) => limit({ min: a, max: b < most ? b : 0 })),
      UI.number('Max Coin Price (0 = no limit)', limits.coins, 0, MOST_COINS, (n) => limit({ coins: n })), reset);

    const refresh = () => {
      const all = limits.clubMax && !!one && !run.multiple, n = [get('allowExcluded'), get('storageFirst'), get('solveUsing') !== 'price', kept().preference !== 'lowToHigh',
        ranges.minRating > 45 || ranges.maxRating < 99, limits.min > 1 || limits.max > 0, limits.coins > 0].filter(Boolean).length;
      count.hidden = !run.multiple;
      if (one) { amount.hidden = run.multiple || all; max.hidden = run.multiple; }
      concepts.hidden = all;
      waiting.hidden = !all && kept().concepts === 'only';
      special.hidden = !get('allowSpecial');
      changed.textContent = n ? n + ' changed' : '';
      reset.hidden = !n;
    };
    const buying = one ? Store.shopping.get(one.id) : [];
    const list = buying.length > 0 && h('div', { class: 'sqh-buy' }, h('span', null, h('b', null, 'On your shopping list'), h('small', null, buying.map((b) => b.name).join(', ') + '. The ones you bought go in first.')),
      UI.button('Forget', () => { Store.shopping.set(one.id, []); list.remove(); }));
    paintMore();
    const body = h('div', { class: 'sqh-options' },
      challenges.map((c) => h('p', { class: 'sqh-lead' }, (one ? '' : c.name + ': ') + UI.coins(c.submittedScore || 0) + ' of ' + UI.coins(c.scoreRequirement) + ' points submitted. ' + UI.coins(left(c)) + ' to go.')),
      list, amount, max, concepts, flip('allowTradeable', 'Allow Tradeable Players'), flip('allowSpecial', 'Allow Special Players'), waiting, special, many, count, more);
    refresh();
    UI.dialog(one ? 'Auto Complete' : 'Auto Complete set', body, [{
      label: 'Generate Solution(s)', kind: 'primary', onTap: (box) => {
        const multiple = run.multiple && run.repeats > 1, clubMax = !!one && !multiple && limits.clubMax;
        box.close();
        go(Object.assign({}, ranges), multiple ? run.repeats : 1, Object.assign(choice(), {
          min: limits.min, max: limits.max, coins: limits.coins, clubMax, points: one && !multiple && !clubMax ? limits.points : 0,
        }));
      },
    }]);
  }

  // How points are collected when nobody opened the window, as in Solve Dailies.
  function choice() {
    const p = Store.settings.get('points');
    return { concepts: p.concepts, preference: p.preference, useWaiting: p.useWaiting, min: 1, max: 0, coins: 0, clubMax: false, points: 0 };
  }

  // ---------------------------------------------------------------- solving

  // Why a card that counts is left out, and what would bring it back.
  const HELD = [
    ['exclusions', { allowExcluded: true }, (c, p) => 'Your excluded leagues, clubs and nations hold back ' + c + ' (' + p + ' points).'],
    ['rating', { minRating: 45, maxRating: 99, specialMinRating: 45, specialMaxRating: 99 }, (c, p) => 'Your rating ranges leave out ' + c + ' (' + p + ' points).'],
    ['special', { allowSpecial: true }, (c, p) => '"Allow Special Players" would add ' + c + ' (' + p + ' points).'],
    ['tradeable', { allowTradeable: true }, (c, p) => '"Allow Tradeable Players" would add ' + c + ' (' + p + ' points).'],
    ['active', { excludeActiveSquad: false }, (c, p) => '"Exclude Active Squad Players" in Settings holds back ' + c + ' (' + p + ' points).'],
  ];

  function whyNot(result, need, held, o) {
    if (result.reason === 'stock') return 'Stopped after checking many players on the transfer market. Try again in a few minutes, or widen the options.';
    if (result.reason === 'number') return 'Your cards cannot reach ' + UI.coins(need) + ' points within your Number of Players (More options).';
    if (result.reason === 'coins') return 'The cheapest way costs about ' + UI.coins(result.coins) + ' coins, over your Max Coin Price (More options).';
    const lines = [result.reach > 0 ? 'Your cards that fit these settings add up to ' + UI.coins(result.reach) + ' of the ' + UI.coins(need) + ' points needed.'
      : 'None of your cards fit these settings (' + UI.coins(need) + ' points needed).'];
    Array.from(held.values()).filter((x) => x.count).sort((a, b) => b.points - a.points).slice(0, 2).forEach((x) => lines.push(x.say(cardsWord(x.count), UI.coins(x.points))));
    if (result.note) lines.push(result.note);
    else if (o.concepts === 'none') lines.push('Set Concepts to "Prefer club" to see what you could buy.');
    return lines.join(' ');
  }

  /**
   * One solution. w: { set, challenge }, o: a choice, tools: { all, options, used, busy, stock, inStock, checkPrices, known }
   * `known` keeps the cards of each challenge, so repeats ask EA only once. Returns a result like the
   * squad solver's, with `points: { got, need, complete }`; when it fails, `text` says why.
   */
  async function solve(w, o, tools) {
    const { all, options, used, busy, stock, known } = tools, c = w.challenge;
    if (!known.has(c)) known.set(c, { found: await EA.pointCards(c, all, busy), repeats: 0, buyable: null });
    const info = known.get(c);
    if (busy.stopped()) return { ok: false, reason: 'cancelled' };
    const togo = info.repeats ? Number(c.scoreRequirement) : left(c);
    const wish = o.points > 0 ? Math.min(o.points, togo) : togo;
    const list = new Set(Store.shopping.get(c.id).map((b) => b.def)), free = info.found.filter((x) => !used.has(x.player.id) && !x.player.locked);
    const bought = (x) => list.has(x.player.defId), waits = (x) => x.player.pile === 'unassigned' && !o.useWaiting;
    // When only special cards count here, they are allowed without the switch.
    const needed = info.found.length && !info.found.some((x) => !x.player.special) ? () => true : null;
    const allowed = (x, change) => S.isUsable(x.player, change ? Object.assign({}, options, change) : options, null, needed);
    const own = [], held = new Map(HELD.map(([k, , say]) => [k, { count: 0, points: 0, say }]));
    held.set('squads', { count: 0, points: 0, say: (n, p) => 'Other SBC squads hold ' + n + ' (' + p + ' points).' });
    const hold = (k, x) => { const e = held.get(k); e.count++; e.points += x.points; };
    for (const x of free) {
      if (EA.inOtherSquad(x.player.id)) hold('squads', x);
      else if (bought(x)) own.push({ player: x.player, points: x.points, bought: true });
      else if (waits(x)) continue;
      else if (allowed(x)) own.push(x);
      else { const why = HELD.find(([, change]) => allowed(x, change)); if (why) hold(why[0], x); }
    }
    const how = { options, preference: o.preference, min: o.min > 1 ? o.min : 0, max: o.max, maxCoins: o.coins };
    const need = o.clubMax ? Math.min(wish, Points.reach(own, o.max)) : wish;
    let result = o.concepts === 'only' && !o.clubMax ? { ok: false, reason: 'points', reach: 0 } : need > 0 ? Points.choose(own, need, how) : { ok: false, reason: 'points', reach: 0 };
    if (!result.ok && result.reason !== 'coins' && o.concepts !== 'none' && !o.clubMax) result = await withBuying(o.concepts === 'only' ? own.filter((x) => x.bought) : own, result);
    Log.add('solve', result.ok ? 'Points solved' : 'Points not solved', { id: c.id, need, togo, cards: info.found.length, usable: own.length, picked: result.ok ? result.cards.length : undefined, got: result.points, reason: result.reason, reach: result.reach, choice: o,
      held: Array.from(held).filter(([, x]) => x.count).map(([k, x]) => k + ' ' + x.count + '/' + x.points) });
    if (!result.ok) return Object.assign({ squad: [], results: [], text: whyNot(result, need || wish, held, o) }, result);
    info.repeats++;
    return pack(result.cards, need, togo, how);

    // Players to buy fill what the club cannot. Each is looked up on the market before it is shown.
    async function withBuying(mine, before) {
      if (!info.buyable) {
        busy.say('Finding players you could buy', 0);
        info.buyable = await EA.pointConcepts(c, all, info.found, tools.prices, busy);
      }
      if (!info.buyable.length) return Object.assign({}, before, { note: 'No player to buy was found whose points are known.' });
      for (;;) {
        if (busy.stopped()) return { ok: false, reason: 'cancelled' };
        const shop = info.buyable.filter((x) => !used.has(x.player.id) && allowed(x));
        const next = Points.choose(mine.concat(shop), need, how);
        if (!next.ok) return next;
        const unsure = next.cards.map((x) => x.player).filter((p) => p.concept && !tools.inStock(p)), look = unsure.slice(0, stock.left);
        if (!unsure.length) return next;
        stock.left -= look.length;
        if (!await tools.checkPrices(look, busy)) return { ok: false, reason: 'cancelled' };
        if (look.length < unsure.length) return { ok: false, reason: 'stock' };
      }
    }
  }

  function pack(cards, need, togo, how) {
    const got = cards.reduce((n, x) => n + x.points, 0);
    return { ok: true, results: [], points: { got, need, togo, complete: got >= togo, how },
      squad: cards.map((x, index) => ({ player: x.player, points: x.points, bought: x.bought, slot: { index, pos: x.player.positions[0] } })) };
  }

  // Another card, or a few, in place of one. Null when nothing else reaches the points. Players to buy
  // only stand in when they were already seen on sale.
  function swap(result, spot, tools) {
    const stay = result.squad.filter((e) => e !== spot), how = result.points.how, out = new Set(result.squad.map((e) => e.player.id));
    const need = result.points.need - stay.reduce((n, e) => n + e.points, 0);
    const info = tools.known.get(tools.challenge), own = info.found.concat((info.buyable || []).filter((x) => tools.inStock(x.player))).filter((x) => !out.has(x.player.id) && !tools.used.has(x.player.id) && !EA.inOtherSquad(x.player.id)
      && (x.player.pile !== 'unassigned' || tools.useWaiting) && S.isUsable(x.player, tools.options));
    const max = how.max ? how.max - stay.length : 0, spent = stay.reduce((n, e) => n + S.priceOf(e.player), 0);
    if (how.max && max < 1 || how.maxCoins && spent >= how.maxCoins) return null;
    const next = Points.choose(own, Math.max(1, need), { options: tools.options, preference: 'mixed', max, min: Math.max(0, how.min - stay.length), maxCoins: how.maxCoins ? how.maxCoins - spent : 0 });
    return next.ok ? pack(stay.concat(next.cards), result.points.need, result.points.togo, how) : null;
  }

  root.SquadHelperStreamlined = { openOptions, choice, solve, swap, left };
})(window);
