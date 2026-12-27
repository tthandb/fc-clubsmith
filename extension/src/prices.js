// The price label on every card EA's page draws. It shows the cheapest offer the helper has seen on
// the transfer market in the last day, or else EA's own market average for the card. Cards on
// the screen are looked up one by one, and again when their price is half an hour old.
(function (root) {
  'use strict';

  const EA = root.SquadHelperEA, Store = root.SquadHelperStore, UI = root.SquadHelperUI, Solver = root.SquadHelperSolver, Log = root.SquadHelperLog, Origins = root.SquadHelperOrigins;
  const itemOf = new WeakMap(); // card on the page -> EA's item

  // EA only gives prices for the platform the person is signed in on.
  const market = () => EA.homePlatform() || Store.settings.get('platform');
  const otherPlatform = () => market() !== Store.settings.get('platform');

  // Untradeable and evolution cards count too: the price is what the original card costs on the market.
  const hasPrice = (item) => !!item && item.definitionId > 0 && (EA.isPlayer(item) || EA.isManager(item));
  // 'market' is the person's own choice: a card that can be bought, whatever the lists say.
  const originOf = (item) => { const from = Origins.of(item.definitionId); return from && from.kind !== 'market' ? from : null; };
  const time = (at) => new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });

  // { text, title, kind } for one card, or null when there is nothing true to show.
  function valueOf(item) {
    const { showPrices, platform } = Store.settings.all();
    if (!showPrices || !hasPrice(item)) return null;
    const seen = Store.prices.seen(platform, item.definitionId), from = originOf(item);
    if (from && (from.mine || !(seen && seen.price))) {
      if (from.kind === 'reward') return { text: 'Rewards', kind: 'reward', title: 'From rewards' + (from.name ? ': ' + from.name : '') + '. It cannot be bought' };
      const cost = Origins.costOf(item.definitionId, platform);
      return { text: cost && cost.coins ? '~' + UI.coins(cost.coins) : 'SBC', kind: 'sbc', title: 'From an SBC' + (from.name ? ': ' + from.name : '')
        + (cost && cost.coins ? '. About what it costs with every card bought' + (cost.squads > 1 ? ', ' + cost.squads + ' squads' : '') + ', estimated ' + time(cost.at) : '. Its cost is not known') };
    }
    if (seen) {
      const usual = EA.averageOf(item);
      return seen.price ? { text: UI.coins(seen.price), kind: 'seen', title: 'Cheapest Buy Now found, ' + time(seen.at) }
        : { text: 'Extinct', kind: 'none', title: 'Nobody was selling this card for Buy Now, ' + time(seen.at) + (usual && !otherPlatform() ? ". EA's market average: " + UI.coins(usual) : '') };
    }
    const average = otherPlatform() ? 0 : EA.averageOf(item);
    return average > 0 ? { text: UI.coins(average), kind: 'average', title: "EA's market average" } : null;
  }

  // ------------------------------------------------------------- looking up by itself

  const PAUSE = [1500, 2800]; // before every search, picked at random in between
  const LIMIT_REST = 3600000, ERROR_REST = 60000, PRICE_AGAIN = 1800000, SOLD_OUT_AGAIN = 3600000;
  const OPENED_AGAIN = 300000; // an opened card without offers
  const TRIES = 3; // most searches for one card
  let running = false, restUntil = 0, restWhy = '';
  const failed = new Map(); // definition -> when its search failed, so one bad card never holds up the rest

  const wanted = () => { const s = Store.settings.all(); return s.showPrices && s.autoPrices && !otherPlatform(); };

  // Why nothing is looked up right now, or ''.
  function pause() {
    if (Date.now() < restUntil) return restWhy + ' Looking up goes on at ' + time(restUntil) + '.';
    return Store.autoSearches.left() < TRIES ? 'The ' + Store.LIMITS.prices + ' searches for this hour are used up. Looking up goes on by itself.' : '';
  }

  // The large card is the one the person opened to look at.
  const isOpened = (card) => card.classList.contains('large');

  const triedLately = (item) => Date.now() - (failed.get(item.definitionId) || 0) < ERROR_REST * 10;

  function needsPrice(card) {
    const item = itemOf.get(card);
    if (!hasPrice(item) || triedLately(item)) return false;
    const seen = Store.prices.seen(market(), item.definitionId);
    if (originOf(item) && !(seen && seen.price)) return false; // nobody can sell it
    return !seen || Date.now() - seen.at > (seen.price ? PRICE_AGAIN : isOpened(card) ? OPENED_AGAIN : SOLD_OUT_AGAIN);
  }

  // The opened card comes first, then cards showing no price, then EA's averages, then old prices;
  // the most valuable first.
  function urgency(card) {
    const item = itemOf.get(card), seen = Store.prices.seen(market(), item.definitionId), average = EA.averageOf(item);
    const rare = Number(item.rareflag) || 0;
    return { group: isOpened(card) ? 0 : seen ? 3 : average ? 2 : 1,
      worth: (seen && seen.price) || average || Solver.estimatedPrice({ rating: Number(item.rating) || 0, rare, special: rare > 1 }) };
  }

  function mostUrgent(list) {
    return itemOf.get(list.map((card) => ({ card, u: urgency(card) })).sort((a, b) => a.u.group - b.u.group || b.u.worth - a.u.worth)[0].card);
  }

  // EA parks the closed Subs and Res rows just below the pitch; opening one sets its `bottom`.
  function inClosedBench(card) {
    const bench = card.closest('.ut-squad-slot-dock-view');
    return !!bench && !bench.style.bottom;
  }

  function onScreen(card) {
    if (!card.offsetParent || card.closest('#sqh-layer') || inClosedBench(card)) return false;
    const r = card.getBoundingClientRect();
    return r.width > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  }

  // Called again and again by the page watcher; does one card at a time and nothing while `busy`.
  function state() {
    return !wanted() ? 'switched off, or another platform' : EA.onTransferSearch() ? 'waiting, transfer market open' : pause() || 'on';
  }

  const before = async () => {
    await new Promise((next) => setTimeout(next, PAUSE[0] + Math.random() * (PAUSE[1] - PAUSE[0])));
    Store.autoSearches.add();
  };

  async function lookUp(item) {
    const old = Store.prices.seen(market(), item.definitionId);
    const price = await EA.lowestPrice(item.definitionId, { manager: EA.isManager(item), hint: old && old.price, before });
    Store.prices.set(market(), item.definitionId, price);
    Log.add('price', EA.nameOf(item) + ': ' + (price || 'no offers'), { def: item.definitionId });
  }

  // The one thing to do now: { what, def, run }, or null. First learn which cards are SBC or reward
  // cards, so nobody searches the market for them; a rough SBC cost comes before the prices, a better
  // one after them.
  function nextTask() {
    const shown = cards().filter(onScreen), waiting = shown.filter(needsPrice);
    if (Origins.stale() && shown.some((card) => { const i = itemOf.get(card); return hasPrice(i) && !i.tradable && Number(i.rareflag) > 1; })) {
      return { what: 'SBC and reward cards', run: Origins.gather };
    }
    const cost = (when) => shown.map((card) => itemOf.get(card)).find((i) => hasPrice(i) && originOf(i) && !triedLately(i) && Origins.needsCost(i.definitionId, market()) === when);
    const rough = cost('now');
    if (rough) return { what: 'SBC cost of ' + EA.nameOf(rough), def: rough.definitionId, run: () => Origins.quote(rough.definitionId, market()) };
    if (waiting.length) {
      const item = mostUrgent(waiting);
      return { what: 'Price of ' + EA.nameOf(item) + ' (' + item.definitionId + ')', def: item.definitionId, run: () => lookUp(item) };
    }
    const better = cost('later');
    return better ? { what: 'SBC cost of ' + EA.nameOf(better), def: better.definitionId, run: () => Origins.refine(better.definitionId, market(), before) } : null;
  }

  let lastState = '';
  async function auto(busy) {
    if (document.hidden) return;
    refresh();
    const now = state();
    if (now !== lastState) { lastState = now; Log.add('price', 'automatic look-up: ' + now); }
    if (running || busy || now !== 'on') return;
    const task = nextTask();
    if (!task) return;
    running = true;
    try {
      await task.run();
    } catch (e) {
      const limit = e instanceof EA.LimitError;
      restUntil = Date.now() + (limit ? LIMIT_REST : ERROR_REST);
      restWhy = e.message || 'The transfer market did not answer.';
      if (!limit && task.def) failed.set(task.def, Date.now());
      Log.add('error', task.what, e);
      console.warn('[FC Clubsmith] prices', e);
      if (limit) UI.toast(e.message + ' Prices are not looked up for an hour.', 'bad');
    } finally {
      running = false;
      refresh();
    }
  }

  // What a card without a price says: on its way, or why not. Nothing where nothing is looked up.
  function status(card) {
    if (!wanted() || EA.onTransferSearch() || !hasPrice(itemOf.get(card)) || !onScreen(card)) return null;
    const why = pause();
    if (why) return { text: 'Paused', kind: 'paused', title: why };
    return needsPrice(card) ? { text: '\u2026', kind: 'wait', title: 'Looking up the price' }
      : { text: 'No answer', kind: 'paused', title: 'EA did not answer for this card. It is tried again in a few minutes.' };
  }

  // The opened card can be set right by hand: EA does not say where a card from a finished SBC came from.
  const CAN_CHANGE = ['none', 'sbc', 'reward'];
  function askOrigin(item) {
    const now = Origins.of(item.definitionId), set = (kind) => (d) => { Store.origins.choose(item.definitionId, kind); Log.add('origin', EA.nameOf(item) + ' set by hand: ' + (kind || 'automatic')); d.close(true); refresh(); };
    UI.dialog('Where is ' + EA.nameOf(item) + ' from?', UI.h('p', null, 'The helper knows the SBCs and objectives that are running, and remembers them. For an older card, choose it here once.'), [
      { label: 'SBC', onTap: set('sbc') }, { label: 'Rewards', onTap: set('reward') }, { label: 'Transfer market', onTap: set('market') },
      now && now.mine && { label: 'Automatic', onTap: set(null) },
    ].filter(Boolean));
  }

  function newTag(card) {
    const mine = () => isOpened(card) && card.querySelector(':scope > .sqh-value-change');
    const hold = (e) => { if (mine()) e.stopPropagation(); }; // EA's page would take it as a tap on the card
    return UI.h('span', { onpointerdown: hold, onmousedown: hold, ontouchstart: hold, onclick: (e) => { if (mine()) { e.stopPropagation(); askOrigin(itemOf.get(card)); } } });
  }

  function label(card, item) {
    const value = valueOf(item) || status(card), change = !!value && isOpened(card) && CAN_CHANGE.indexOf(value.kind) !== -1 && !EA.isManager(item);
    if (change) value.title += '. Click to change where the card is from.';
    let tag = card.querySelector(':scope > .sqh-value');
    card.classList.toggle('sqh-priced', !!value);
    if (!value) { if (tag) tag.remove(); return; }
    if (!tag) { tag = newTag(card); card.append(tag); }
    if (tag.textContent === value.text && tag.title === value.title) return;
    tag.className = 'sqh-value sqh-value-' + value.kind + (change ? ' sqh-value-change' : '');
    tag.textContent = value.text;
    tag.title = value.title;
  }

  const cards = () => Array.from(document.querySelectorAll('.item')).filter((card) => itemOf.has(card));

  function refresh() {
    cards().forEach((card) => label(card, itemOf.get(card)));
  }

  // Cards on the screen whose price was not looked up lately: [{ defId, name, manager }].
  function missing() {
    const known = Store.prices.all(market()), out = new Map();
    for (const card of cards()) {
      const item = itemOf.get(card);
      if (!card.offsetParent || card.closest('#sqh-layer') || inClosedBench(card) || !hasPrice(item) || originOf(item) || known[item.definitionId]) continue;
      out.set(item.definitionId, { defId: item.definitionId, name: EA.nameOf(item), manager: EA.isManager(item) });
    }
    return Array.from(out.values());
  }

  // For the problem log: every card the page shows now and what its label says.
  function report() {
    const all = Array.from(document.querySelectorAll('.item')).filter((card) => card.offsetParent && !card.closest('#sqh-layer'));
    const tell = (card) => {
      const item = itemOf.get(card), tag = card.querySelector(':scope > .sqh-value');
      if (!item) return { unknown: card.className.slice(0, 80) };
      const seen = Store.prices.seen(market(), item.definitionId);
      return { name: EA.nameOf(item), def: item.definitionId, type: item.type, rating: item.rating, rare: item.rareflag, tradeable: !!item.tradable, concept: !!item.concept,
        evolution: !!item.upgrades, opened: isOpened(card), inView: onScreen(card), label: tag ? tag.textContent : 'none', why: tag ? tag.title : '',
        canHavePrice: hasPrice(item), waiting: needsPrice(card), price: seen && seen.price, minutesOld: seen && Math.round((Date.now() - seen.at) / 60000), average: EA.averageOf(item),
        origin: Origins.of(item.definitionId), limits: item.itemPriceLimits || undefined };
    };
    return all.slice(0, 60).map(tell);
  }

  // Every card on EA's page goes through this one drawing step.
  function install() {
    const view = root.UTItemView && root.UTItemView.prototype;
    if (!view || view.__squadHelperPrices || typeof view.render !== 'function') return;
    const draw = view.render;
    view.render = function (item) {
      const answer = draw.apply(this, arguments);
      try {
        const card = this.getRootElement();
        if (card) { itemOf.set(card, item); label(card, item); }
      } catch (e) {
        Log.add('error', 'Price label', e);
        console.warn('[FC Clubsmith] price label', e);
      }
      return answer;
    };
    view.__squadHelperPrices = true;
  }

  root.SquadHelperPrices = { install, refresh, missing, auto, market, otherPlatform, report, state };
})(window);
