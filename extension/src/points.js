// Picks cards for a Streamlined SBC, where cards are handed in for points instead of filling a squad.
// Pure logic: no page access. How FC Touchline, the person's own extension, does it, written anew here.
(function (root) {
  'use strict';

  const S = root.SquadHelperSolver;
  // Around the cut-off, this many cards are weighed against each other exactly.
  const CORE = { before: 40, after: 60, cheapest: 40 };
  const MOST_POINTS = 20000; // of those, so the table stays small
  const FEWEST = 1e8; // what one more card "costs" when as few cards as possible should go in

  // The cheapest cards worth at least `need` points: [{ points, cost }] in, positions out, null when
  // all of them together are not enough. Best value first, then the cards around the cut-off exactly.
  function cheapest(cards, need) {
    if (need <= 0) return [];
    const value = (i) => cards[i].cost / cards[i].points;
    const order = cards.map((c, i) => i).filter((i) => cards[i].points > 0).sort((a, b) => value(a) - value(b) || cards[a].cost - cards[b].cost);
    let sum = 0, cut = 0;
    while (cut < order.length && sum < need) sum += cards[order[cut++]].points;
    if (sum < need) return null;
    let from = cut, goal = need - sum;
    while (from > 0 && cut - from < CORE.before && (from === cut || goal + cards[order[from - 1]].points <= MOST_POINTS)) goal += cards[order[--from]].points;
    const later = order.slice(cut + CORE.after).sort((a, b) => cards[a].cost - cards[b].cost).slice(0, CORE.cheapest);
    const core = order.slice(from, cut + CORE.after).concat(later);
    // least[p]: the cheapest way to p points or more with the cards seen so far.
    const least = new Float64Array(goal + 1).fill(Infinity);
    least[0] = 0;
    const took = core.map((i) => {
      const { points, cost } = cards[i], row = new Uint8Array(goal + 1);
      for (let p = goal; p > 0; p--) {
        const c = least[Math.max(0, p - points)] + cost;
        if (c < least[p]) { least[p] = c; row[p] = 1; }
      }
      return row;
    });
    const picked = order.slice(0, from);
    for (let n = core.length - 1, p = goal; n >= 0 && p > 0; n--) {
      if (took[n][p]) { picked.push(core[n]); p = Math.max(0, p - cards[core[n]].points); }
    }
    return picked;
  }

  // The same with at most `max` cards (0: any number). A growing charge per card trades many small
  // cards for fewer strong ones, until they fit.
  function within(cards, need, max) {
    const free = cheapest(cards, need);
    if (!free || !max || free.length <= max) return free;
    const charged = (extra) => cheapest(cards.map((c) => ({ points: c.points, cost: c.cost + extra })), need);
    let low = 0, high = FEWEST * 100, best = charged(high);
    if (best.length > max) return null;
    for (let i = 0; i < 32 && high - low > 1; i++) {
      const middle = Math.sqrt((low + 1) * (high + 1)) - 1, next = charged(middle);
      if (next.length <= max) { best = next; high = middle; } else low = middle;
    }
    return best;
  }

  const total = (cards, what) => cards.reduce((n, c) => n + what(c), 0);

  // The most points `max` of these cards can bring.
  const reach = (cards, max) => total(max ? cards.slice().sort((a, b) => b.points - a.points).slice(0, max) : cards, (c) => c.points);

  /**
   * cards: [{ player, points, bought }]
   * o: { options, preference: 'lowToHigh' | 'mixed' | 'highToLow', min, max, maxCoins }
   * Returns { ok, cards, points, coins } or { ok: false, reason: 'points' | 'number' | 'coins', reach, coins }.
   */
  function choose(cards, need, o) {
    const worth = (c) => {
      const cost = S.solveCost(c.player, o.options);
      return c.bought ? 0.01 : c.player.pile === 'unassigned' ? cost * 0.3 : cost;
    };
    const shapes = {
      lowToHigh: (c) => worth(c) * c.points, // a card worth more points has to be cheaper per point to go in
      mixed: worth,
      highToLow: (c) => FEWEST + worth(c),
    };
    const coinsOf = (list) => total(list, (c) => S.priceOf(c.player));
    const run = (cost) => {
      const picked = within(cards.map((c) => ({ points: c.points, cost: Math.max(0.001, cost(c)) })), need, o.max || 0);
      return picked && picked.map((i) => cards[i]);
    };
    if (reach(cards, 0) < need) return { ok: false, reason: 'points', reach: reach(cards, 0) };
    let list = run(shapes[o.preference] || shapes.lowToHigh);
    if (!list) return { ok: false, reason: 'number', reach: reach(cards, o.max) };
    // Too few cards: lean harder on small ones, then add the cheapest of the rest.
    for (let power = 2; o.min && list.length < o.min && power < 5; power++) list = run((c) => worth(c) * Math.pow(c.points, power)) || list;
    if (o.min && list.length < o.min) {
      const rest = cards.filter((c) => list.indexOf(c) === -1).sort((a, b) => worth(a) - worth(b));
      list = list.concat(rest.slice(0, o.min - list.length));
      if (list.length < o.min) return { ok: false, reason: 'number', reach: reach(cards, 0) };
    }
    if (o.maxCoins && coinsOf(list) > o.maxCoins) {
      const plain = run((c) => S.priceOf(c.player));
      if (plain && plain.length >= (o.min || 0)) list = plain;
      if (coinsOf(list) > o.maxCoins) return { ok: false, reason: 'coins', coins: coinsOf(list) };
    }
    list.sort((a, b) => a.points - b.points || a.player.rating - b.player.rating);
    return { ok: true, cards: list, points: total(list, (c) => c.points), coins: coinsOf(list) };
  }

  root.SquadHelperPoints = { cheapest, within, choose, reach };
})(window);
