// Where a card nobody can buy comes from: an SBC, or a reward (objectives, season). EA's page lists
// the rewards of everything running now; what was seen once is remembered, because the cards stay in
// the club long after. For an SBC card it also estimates what doing the SBC costs.
(function (root) {
  'use strict';

  const EA = root.SquadHelperEA, Store = root.SquadHelperStore, Solver = root.SquadHelperSolver, Log = root.SquadHelperLog;
  const HOUR = 3600000;
  const LISTS_AGAIN = 6 * HOUR, FAILED_AGAIN = HOUR / 2;
  const COST_AGAIN = 24 * HOUR; // an SBC's rules do not change, the prices do
  const FODDER_AGAIN = 12 * HOUR, FODDER_CARDS = 3; // ordinary cards looked up per rating
  let failedAt = 0;
  const rules = new Map(); // SBC -> its challenges, or null when EA no longer has it

  // 'sbc', 'reward', 'market' (chosen by the person) or undefined.
  const of = (defId) => Store.origins.get(defId);

  // ------------------------------------------------------------- the lists

  const stale = () => Date.now() - Store.origins.at() > LISTS_AGAIN && Date.now() - failedAt > FAILED_AGAIN && EA.canAskRewards();

  async function gather() {
    failedAt = Date.now(); // until it worked
    const cards = await EA.rewardCards();
    Store.origins.learn(cards);
    failedAt = 0;
    Log.add('origin', 'SBC and reward cards', { sbc: cards.filter((c) => c.kind === 'sbc').length, reward: cards.filter((c) => c.kind === 'reward').length });
  }

  // ------------------------------------------------------------- what an SBC costs

  // An ordinary card of this rating: looked up, or scaled from the nearest rating that was.
  function priceAt(platform) {
    const known = Store.fodder.all(platform), ratings = Object.keys(known).map(Number);
    const usual = (rating) => Solver.estimatedPrice({ rating, rare: 1 });
    return (rating) => {
      if (known[rating]) return known[rating].price;
      if (!ratings.length) return usual(rating);
      const near = ratings.reduce((a, b) => (Math.abs(b - rating) < Math.abs(a - rating) ? b : a));
      return usual(rating) * known[near].price / usual(near);
    };
  }

  // Three figures are as exact as an estimate gets.
  function round(n) {
    const step = Math.pow(10, Math.max(1, Math.floor(Math.log10(Math.max(n, 1))) - 2));
    return Math.round(n / step) * step;
  }

  // Works out the cost with the prices known now. Returns the ratings still worth looking up.
  async function quote(defId, platform) {
    const card = of(defId);
    if (!rules.has(card.set)) rules.set(card.set, await EA.setRules(card.set));
    const challenges = rules.get(card.set);
    if (!challenges || !challenges.length || challenges.some((c) => !c)) {
      Store.origins.cost(defId, platform, { coins: (card.cost && card.cost[platform] && card.cost[platform].coins) || 0, done: true });
      return [];
    }
    const price = priceAt(platform), known = Store.fodder.all(platform), ratings = new Set();
    let coins = 0;
    for (const c of challenges) {
      const squad = Solver.squadCost(c.requirements, price, c.anyOf);
      coins += squad.coins;
      squad.ratings.forEach((r) => ratings.add(r));
    }
    const open = Array.from(ratings).filter((r) => !(known[r] && Date.now() - known[r].at < FODDER_AGAIN) && EA.fodder(r, FODDER_CARDS).length);
    Store.origins.cost(defId, platform, { coins: round(coins), squads: challenges.length, done: !open.length });
    return open;
  }

  const costOf = (defId, platform) => { const c = of(defId); return (c && c.cost && c.cost[platform]) || null; };

  // 'now': no number yet. 'later': a rough number that real prices can make better.
  function needsCost(defId, platform) {
    const card = of(defId);
    if (!card || card.kind !== 'sbc' || !card.set) return '';
    const cost = costOf(defId, platform);
    return !cost ? 'now' : !cost.done || Date.now() - cost.at > COST_AGAIN ? 'later' : '';
  }

  // One rating closer to the real cost.
  async function refine(defId, platform, before) {
    const open = await quote(defId, platform);
    if (!open.length) return;
    let best = 0;
    for (const id of EA.fodder(open[0], FODDER_CARDS)) {
      const price = await EA.lowestPrice(id, { hint: best, before });
      if (price && (!best || price < best)) best = price;
    }
    // Nobody sells any of them: keep the guess, and do not ask again for a while.
    Store.fodder.set(platform, open[0], best || Math.round(priceAt(platform)(open[0])));
    Log.add('origin', 'ordinary card rated ' + open[0] + ': ' + (best || 'no offers'));
    await quote(defId, platform);
  }

  root.SquadHelperOrigins = { of, stale, gather, quote, refine, needsCost, costOf };
})(window);
