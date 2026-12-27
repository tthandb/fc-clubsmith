// The helper itself: its buttons on EA's screens, its panel, and what each one does.
(function (root) {
  'use strict';
  if (root.SquadHelper) return;

  const S = root.SquadHelperSolver, Store = root.SquadHelperStore, EA = root.SquadHelperEA, UI = root.SquadHelperUI, Prices = root.SquadHelperPrices, Log = root.SquadHelperLog, Layout = root.SquadHelperLayout, Streamlined = root.SquadHelperStreamlined;
  const h = UI.h;
  const MAX_REPEATS = 50;
  let working = false;

  // Runs one job at a time and turns any failure into a message.
  async function job(fn) {
    if (working) return UI.toast('Something is still running. Wait for it to finish.', 'bad');
    working = true;
    try {
      return await fn();
    } catch (e) {
      Log.add('error', 'A job stopped', e);
      console.error('[FC Clubsmith]', e);
      UI.toast(e && e.message ? e.message : 'Something went wrong.', 'bad');
    } finally {
      working = false;
    }
  }

  const loadPlayers = (say) => EA.players({
    locked: Store.locks.list(EA.clubKey()),
    onProgress: (part) => say && say('Loading club players', part),
  });

  // ---------------------------------------------------------------- wording

  const TIER = { 1: 'bronze', 2: 'silver', 3: 'gold' };
  const LEAD = { 0: 'At least', 1: 'At most', 2: 'Exactly' };
  const list = (values, name) => values.map(name).join(' or ');

  function subject(r) {
    const v = r.values;
    switch (r.type) {
      case 'PLAYER_LEVEL': return list(v, (x) => TIER[x] || x) + ' players';
      case 'PLAYER_RARITY': return 'players of type ' + list(v, EA.names.rarity);
      case 'PLAYER_RARITY_GROUP': return 'players from ' + list(v, EA.names.rarityGroup);
      case 'NATION_ID': return 'players from ' + list(v, EA.names.nation);
      case 'LEAGUE_ID': return 'players from ' + list(v, EA.names.league);
      case 'CLUB_ID': return 'players from ' + list(v, EA.names.club);
      case 'PLAYER_MIN_OVR': return 'players rated ' + v[0] + ' or higher';
      case 'PLAYER_MAX_OVR': return 'players rated ' + v[0] + ' or lower';
      case 'PLAYER_EXACT_OVR': return 'players rated ' + v.join(' or ');
      case 'PLAYER_TRADABILITY': return (v[0] === 0 ? 'tradeable' : 'untradeable') + ' players';
      case 'COMBINED': return r.parts.map(subject).join(' and ');
      default: return 'players';
    }
  }

  function ruleText(r) {
    const lead = LEAD[r.scope] || 'At least', v = r.values[0];
    switch (r.type) {
      case 'TEAM_RATING': return lead + ' ' + v + ' team rating';
      case 'CHEMISTRY_POINTS': return lead + ' ' + v + ' chemistry';
      case 'ALL_PLAYERS_CHEMISTRY_POINTS': return lead + ' ' + v + ' chemistry on every player';
      case 'PLAYER_QUALITY': return r.scope === 2 ? 'Only ' + list(r.values, (x) => TIER[x] || x) + ' players'
        : 'Every player ' + list(r.values, (x) => TIER[x] || x) + (r.scope === 1 ? ' or lower' : ' or better');
      case 'SAME_NATION_COUNT': return lead + ' ' + v + ' players from the same nation';
      case 'SAME_LEAGUE_COUNT': return lead + ' ' + v + ' players from the same league';
      case 'SAME_CLUB_COUNT': return lead + ' ' + v + ' players from the same club';
      case 'NATION_COUNT': return lead + ' ' + v + ' nations';
      case 'LEAGUE_COUNT': return lead + ' ' + v + ' leagues';
      case 'CLUB_COUNT': return lead + ' ' + v + ' clubs';
      case 'LEGEND_COUNT': return lead + ' ' + v + ' icons';
      case 'FIRST_OWNER_PLAYERS_COUNT': return lead + ' ' + v + ' first owner players';
      default: return S.isSupported(r) ? lead + ' ' + r.count + ' ' + subject(r) : 'A rule this version does not know (' + r.type + ')';
    }
  }

  function whyNot(result, hint) {
    const s = result.stock;
    if (s && s.gone >= 5 && s.gone === s.checked) return 'The transfer market showed no offers for any of the ' + s.checked + ' players checked. They may be sold out, or EA may be holding back your searches. Look one up by hand, then try again later.';
    if (result.reason === 'stock-limit') return 'Stopped after checking ' + s.checked + ' players on the transfer market, ' + s.gone + ' of them sold out. Try again in a few minutes, or widen the options.';
    if (s && s.gone) hint = (hint || '') + ' ' + playersWord(s.gone) + ' that would fit ' + (s.gone === 1 ? 'is' : 'are') + ' sold out on the transfer market.';
    if (result.reason === 'unsupported') return 'This challenge has a rule this version cannot solve yet: ' + result.unknown.map(ruleText).join('; ');
    if (result.reason === 'too-few') {
      return 'Only ' + result.available + ' of your cards are allowed here and ' + result.needed + ' are needed. Allow tradeable or special players, or widen the rating range.' + (hint || '');
    }
    if (result.tooManySpecial) return 'This needs more special players than the challenge asks for. Switch on "Allow Special Players".' + (hint || '');
    const missed = result.results.filter((r) => !r.met)
      .map((r) => ruleText(r.req) + ' (closest ' + r.actual + ' of ' + r.target + ')');
    return 'No squad found with these options. Not met: ' + missed.join('; ') + '.' + (hint || '');
  }

  // ---------------------------------------------------------------- solving

  // `from` holds the solve options: the usual ones, or the ones kept for Solve Dailies.
  function solveOptions(from) {
    const s = Store.settings.all();
    return Object.assign({
      allowTradeable: s.allowTradeable, allowSpecial: s.allowSpecial, noTotw: s.noTotw, allowExcluded: s.allowExcluded,
      storageFirst: s.storageFirst, minimumRares: s.minimumRares, useUnassigned: s.useUnassigned,
      useTransferDupes: s.useTransferDupes, solveUsing: s.solveUsing, excludeActiveSquad: s.excludeActiveSquad,
      excludedLeagues: s.excludedLeagues, excludedClubs: s.excludedClubs, excludedNations: s.excludedNations,
    }, from);
  }

  const TOGGLES = [
    ['allowTradeable', 'Allow Tradeable Players'],
    ['allowSpecial', 'Allow Special Players', 'Off: only the ones a challenge requires.'],
    ['noTotw', 'No TOTW players'],
    ['allowExcluded', 'Allow Excluded Leagues, Nations & Clubs'],
    ['storageFirst', 'Use Storage First'],
    ['minimumRares', 'Only Use Rares If Required'],
    ['useUnassigned', 'Use Unassigned Duplicates'],
    ['useTransferDupes', 'Use Transfer List Duplicates'],
  ];

  // The switches and ranges every options window shares. get and set decide where they are kept.
  function solveControls(get, set, changed) {
    const toggles = {};
    const between = (label, low, high) => UI.range(label, get(low), get(high), 45, 99, (a, b) => { set(low, a); set(high, b); });
    for (const [k, label, note] of TOGGLES) toggles[k] = UI.toggle(label, get(k), (v) => { set(k, v); refresh(); }, note);
    toggles.noTotw.classList.add('sqh-sub');
    const special = between('Special Rating Range', 'specialMinRating', 'specialMaxRating');
    const refresh = () => {
      toggles.noTotw.hidden = !get('allowSpecial');
      special.hidden = !get('allowSpecial');
      if (changed) changed();
    };
    const parts = {
      toggles: TOGGLES.map(([k]) => toggles[k]),
      rest: [between('Rating Range', 'minRating', 'maxRating'), special,
        UI.choice('Solve Using', [{ value: 'price', label: 'Price' }, { value: 'rating', label: 'Rating' }], get('solveUsing'), (v) => set('solveUsing', v))],
      refresh,
    };
    refresh();
    return parts;
  }

  // Streamlined SBCs have their own window, for one challenge or all that are left in the set.
  function openPoints(ctx) {
    const show = (challenges) => Streamlined.openOptions({ set: ctx.set, challenges, repeats: challenges.length === 1 ? repeatsLeft(ctx.set) : 1 },
      (from, repeats, points) => job(() => solveAndShow(challenges.length === 1 ? { set: ctx.set, challenge: challenges[0] } : { set: ctx.set }, from, repeats, points)));
    if (ctx.challenge) return show([ctx.challenge]);
    job(async () => {
      const list = await EA.challengesOf(ctx.set);
      if (list.length) show(list); else UI.toast('Everything here is already done.');
    });
  }

  // The options window for one open challenge, or for a whole set.
  function openOptions(ctx) {
    if (EA.usesPoints(ctx.challenge || ctx.set)) return openPoints(ctx);
    const key = ctx.challenge ? (ctx.set ? ctx.set.id : 0) + ':' + ctx.challenge.id : 's' + ctx.set.id;
    const ranges = Store.ranges.get(key);
    const run = { repeats: 1, multiple: false };
    const keep = ctx.challenge && UI.toggle('Keep Squad Players, Fill Rest', Store.settings.get('keepSquad'), (v) => Store.settings.set({ keepSquad: v }));
    const max = ctx.challenge ? repeatsLeft(ctx.set) : 1;
    const concepts = UI.toggle('Use Concept Players', Store.settings.get('useConcepts'), (v) => Store.settings.set({ useConcepts: v }),
      'Fills gaps with players you do not own. You buy those yourself.');
    const count = UI.stepper('Repeat Count', 1, 1, Math.max(1, max), (n) => { run.repeats = n; });
    const refresh = () => {
      count.hidden = !run.multiple;
      if (keep) keep.set(run.multiple ? false : Store.settings.get('keepSquad'), run.multiple);
    };
    const many = max > 1 && UI.toggle('Solve Multiple Times', false, (v) => { run.multiple = v; refresh(); });
    const controls = solveControls((k) => (k in ranges ? ranges[k] : Store.settings.get(k)), (k, v) => {
      if (k in ranges) { ranges[k] = v; Store.ranges.set(key, ranges); } else Store.settings.set({ [k]: v });
    }, refresh);
    UI.dialog(ctx.challenge ? 'Auto Complete' : 'Auto Complete set',
      h('div', { class: 'sqh-options' }, controls.toggles, concepts, keep, many, count, controls.rest), [{
        label: 'Generate Solution(s)', kind: 'primary', onTap: (box) => {
          box.close();
          job(() => solveAndShow(ctx, Object.assign({}, ranges), run.multiple ? run.repeats : 1));
        },
      }]);
  }

  // ---------------------------------------------------------------- dailies

  // The SBCs Solve Dailies does: the chosen ones, or everything that refreshes daily.
  function chosenDailies(all) {
    const picked = Store.settings.get('dailySets');
    return all.filter((d) => (picked ? picked.indexOf(d.id) !== -1 : d.everyDay));
  }

  async function loadDailies() {
    const busy = UI.busy('Loading SBCs', false);
    try { return await EA.dailies(); } finally { busy.done(); }
  }

  // One tap: solve every repeat that is left, then show them all together.
  function solveDailies() {
    job(async () => {
      const all = await loadDailies();
      const chosen = chosenDailies(all);
      if (!chosen.length) return UI.toast(all.length ? 'No SBCs selected. Tap "Choose dailies" first.' : 'No eligible daily SBCs found.', 'bad');
      const open = chosen.filter((d) => d.left > 0);
      if (!open.length) return UI.toast('Your dailies are already completed. They come back when EA refreshes them.', 'good');
      return solveAndShow({ dailies: open }, Store.settings.get('daily'), 1);
    });
  }

  function dailyOptions() {
    job(async () => {
      const all = await loadDailies();
      const picked = new Set(chosenDailies(all).map((d) => d.id));
      const lead = h('p', { class: 'sqh-lead' });
      const count = () => { lead.textContent = picked.size ? picked.size + ' selected' : 'No SBCs selected'; };
      const note = (d) => (d.left ? d.left + ' left' : 'Done for now') + (d.points ? ', paid in points' : '') + (d.everyDay ? '' : ', refreshes less often than daily');
      const rows = all.map((d) => {
        return UI.toggle(d.name, picked.has(d.id), (on) => {
          if (on) picked.add(d.id); else picked.delete(d.id);
          Store.settings.set({ dailySets: Array.from(picked) });
          count();
        }, note(d));
      });
      count();
      const controls = solveControls((k) => Store.settings.get('daily')[k],
        (k, v) => Store.settings.set({ daily: Object.assign(Store.settings.get('daily'), { [k]: v }) }));
      UI.dialog('Solve Dailies', h('div', { class: 'sqh-options' },
        h('h3', null, 'Daily SBCs'), lead, rows.length ? rows : h('p', { class: 'sqh-empty' }, 'No eligible daily SBCs found.'),
        h('h3', { class: 'sqh-gap' }, 'Solve options for dailies'), controls.toggles, controls.rest), [
        { label: 'Done', value: null },
        { label: 'Solve Dailies', kind: 'primary', onTap: (box) => { box.close(); solveDailies(); } },
      ]);
    });
  }

  function repeatsLeft(set) {
    if (!set || set.isSingleChallenge === false) return 1;
    const once = typeof set.isRepeatable === 'boolean' ? !set.isRepeatable : set.repeatabilityMode === 'NON_REPEATABLE';
    if (once) return 1;
    const limit = Number(set.repeats) || 0;
    return limit > 0 ? Math.max(1, Math.min(MAX_REPEATS, limit - (Number(set.timesCompleted) || 0))) : MAX_REPEATS;
  }

  // What to solve, in order: [{ set, challenge }]. A challenge that repeats is in there more than once.
  // `skip` hears about a daily that could not be loaded and throws when everything has to stop.
  async function workFor(ctx, repeats, skip, stopped) {
    if (ctx.challenge) return Array.from({ length: repeats }, () => ({ set: ctx.set, challenge: ctx.challenge }));
    if (!ctx.dailies) return (await EA.challengesOf(ctx.set, stopped)).map((challenge) => ({ set: ctx.set, challenge }));
    const work = [];
    for (const d of ctx.dailies) {
      if (stopped()) return [];
      let challenge;
      try {
        challenge = (await EA.challengesOf(d.set, stopped))[0];
        if (!challenge) throw new Error('EA shows nothing left to do in it.');
      } catch (e) {
        if (stopped()) return [];
        skip(d, e);
      }
      if (challenge) for (let i = 0; i < Math.min(MAX_REPEATS, d.left); i++) work.push({ set: d.set, challenge, name: d.name });
    }
    // Points can be made of any cards, so squads choose first.
    return work.sort((a, b) => EA.usesPoints(a.challenge) - EA.usesPoints(b.challenge));
  }

  async function solveAndShow(ctx, from, repeats, points) {
    const busy = UI.busy(ctx.challenge ? 'Finding solutions' : ctx.dailies ? 'Solving your dailies' : 'Solving the set', true);
    const found = [], problems = new Map();
    let wanted = 0;
    const options = solveOptions(from);
    const useConcepts = !ctx.dailies && Store.settings.get('useConcepts');
    const short = new Set(); // challenges the club alone cannot do
    const stock = { left: MOST_STOCK_CHECKS };
    const lookedAt = new Map(); // how many players to buy were found, per challenge
    const buyable = new Map(); // players to buy, by definition
    const known = new Map(); // the cards that count for each Streamlined SBC
    const pointChoice = points || Object.assign(Streamlined.choice(), ctx.dailies && { concepts: 'none' });
    // EA sometimes refuses one SBC while the others work: that one is left out. When it refuses a second
    // one it is about the account, and then everything stops. Returns true to stop.
    const refused = new Set();
    const refusedToo = (set, name, e, key) => {
      Log.add('error', name, e);
      if (e.passing) refused.add(set);
      problems.set(key, name + ': ' + (e.passing ? 'EA refused to load this SBC (code ' + e.code + '), so it was left out. Try it again later.' : e.message));
      return e instanceof EA.LimitError && (!e.passing || refused.size > 1);
    };
    let pool;
    try {
      busy.say('Loading club players', 0);
      const all = await loadPlayers(busy.say);
      pool = all.club.concat(all.storage);
      const owned = new Set(pool.concat(all.unassigned).map((p) => p.defId).concat(all.transferDefs));
      const used = new Set();
      let lost = 0;
      const work = await workFor(ctx, repeats, (d, e) => {
        if (refusedToo(d.set, d.name, e, d.set)) throw e;
        lost += Math.min(MAX_REPEATS, d.left);
      }, busy.stopped);
      if (busy.stopped()) return;
      wanted = work.length + lost;
      if (!wanted) { UI.toast('Everything here is already done.'); return; }
      for (let i = 0; i < work.length && !busy.stopped(); i++) {
        // Once a daily has no solution, its other repeats have none either.
        if (problems.has(work[i].challenge)) continue;
        const name = work[i].name;
        if (EA.usesPoints(work[i].challenge)) {
          const c = work[i].challenge, title = name || c.name || (work[i].set && work[i].set.name) || 'Streamlined SBC';
          busy.say('Solving ' + title + (work.length > 1 ? ' (' + (i + 1) + ' of ' + work.length + ')' : ''), i / work.length);
          let got;
          try {
            got = await Streamlined.solve(work[i], pointChoice, { all, options, used, busy, stock, inStock, checkPrices, known, prices: Store.prices.all(Prices.market()) });
          } catch (e) {
            if (!found.length && !ctx.dailies || e instanceof EA.LimitError && !found.length) throw e;
            Log.add('error', title, e);
            problems.set(c, title + ': ' + e.message);
            if (e instanceof EA.LimitError) break;
            continue;
          }
          if (got.reason === 'cancelled') break;
          if (!got.ok) { problems.set(c, title + ': ' + got.text); continue; }
          got.squad.forEach((e) => used.add(e.player.id));
          found.push({ challenge: c, set: work[i].set, name: title, task: null, result: got, on: true });
          await new Promise((r) => setTimeout(r)); // lets the window draw between many repeats
          continue;
        }
        busy.say('Loading ' + (name || 'the challenge'), i / work.length);
        let challenge;
        try {
          challenge = await EA.open(work[i].challenge, busy.stopped);
        } catch (e) {
          if (busy.stopped()) break;
          if (!ctx.dailies) throw e;
          if (!refusedToo(work[i].set, name, e, work[i].challenge)) continue;
          // Keep what was already solved, but ask EA for nothing more.
          if (!found.length) throw e;
          problems.set(work[i].challenge, name + ': ' + e.message);
          break;
        }
        const task = EA.describe(challenge);
        Log.add('solve', 'Start: ' + (name || task.name || 'challenge'), { id: task.id, cards: pool.length, rules: task.requirements.map(ruleText), anyOf: task.anyOf, options, useConcepts });
        const label = 'Solving ' + (name || task.name || 'challenge') + (work.length > 1 ? ' (' + (i + 1) + ' of ' + work.length + ')' : '');
        busy.say(label, 0);
        const how = {
          exclude: used,
          fixed: ctx.challenge && repeats === 1 && Store.settings.get('keepSquad') ? keptPlayers(task, pool) : undefined,
          seed: 7 + i,
          cancelled: busy.stopped,
          onProgress: (part) => busy.say(label, part),
        };
        let result;
        try {
          result = await solveInStock(task, short.has(challenge) ? pool.concat(Array.from(buyable.values())) : pool, options, how, busy, stock);
          // Own cards first. Only when they are not enough, look for players to buy and try once more.
          if (useConcepts && !short.has(challenge) && (result.reason === 'not-found' || result.reason === 'too-few')) {
            const say = (part) => busy.say('Finding players you could buy', part);
            say(0);
            const more = await EA.concepts(S.wantedConcepts(task, result.squad, options, pool), {
              owned, special: options.allowSpecial, prices: Store.prices.all(Prices.market()), onProgress: say, cancelled: busy.stopped,
            });
            more.forEach((p) => { if (!buyable.has(p.defId)) buyable.set(p.defId, p); });
            lookedAt.set(challenge, more.length);
            if (busy.stopped()) break;
            if (more.length) {
              short.add(challenge);
              result = await solveInStock(task, pool.concat(Array.from(buyable.values())), options, how, busy, stock);
            }
          }
        } catch (e) {
          // Keep what was already solved, but ask EA for nothing more.
          if (!found.length) throw e;
          Log.add('error', name, e);
          problems.set(challenge, (name ? name + ': ' : '') + e.message);
          break;
        }
        Log.add('solve', result.ok ? 'Solved' : 'Not solved', { reason: result.reason || undefined, rating: result.rating, needed: result.needed, available: result.available, toBuy: toBuy(result.squad).length, stock: result.stock,
          missed: (result.results || []).map((r, n) => (r.met ? 0 : n + 1)).filter(Boolean) });
        if (result.reason === 'cancelled') break;
        if (!result.ok) {
          problems.set(challenge, (name ? name + ': ' : '') + whyNot(result, lookedAt.has(challenge) ? ' ' + lookedAt.get(challenge) + ' players you could buy were looked at too.' : ctx.dailies || useConcepts ? '' : ' "Use Concept Players" can fill gaps with players you could buy.'));
          if (ctx.challenge || result.reason === 'stock-limit') break;
          continue;
        }
        result.squad.forEach((e) => used.add(e.player.id));
        found.push({ challenge, set: work[i].set, name: name || task.name || '', task, result, on: true });
      }
    } finally {
      busy.done();
    }
    const problem = Array.from(problems.values());
    if (!found.length) {
      if (problem.length) UI.dialog('No solution', h('div', null, problem.map((t) => h('p', null, t))), [{ label: 'OK', value: true, kind: 'primary' }]);
      return;
    }
    showSolutions({ ctx, found, pool: pool.concat(Array.from(buyable.values())), options, problem, wanted, known, useWaiting: pointChoice.useWaiting });
  }

  function keptPlayers(task, pool) {
    const byId = new Map(pool.map((p) => [String(p.id), p]));
    const fixed = new Map();
    for (const slot of task.slots) {
      const p = slot.placed && byId.get(String(slot.placed.id));
      if (p && !slot.brick) fixed.set(slot.index, p);
    }
    return fixed;
  }

  // ---------------------------------------------------------------- players to buy

  const toBuy = (squad) => squad.map((e) => e.player).filter((p) => p.concept);
  const playersWord = (n) => n + (n === 1 ? ' player' : ' players');

  // A player counts as in stock for a few minutes after someone was seen selling one.
  const STOCK_FRESH = 5 * 60000, MOST_STOCK_CHECKS = 30;
  const inStock = (p) => p.market > 0 && Date.now() - p.checkedAt < STOCK_FRESH;

  // Solves, then looks up every player to buy on the transfer market. Sold-out ones are replaced and the
  // new ones looked up too, until everybody in the squad can really be bought. `stock.left` is how many
  // more players may be looked up.
  async function solveInStock(task, pool, options, how, busy, stock) {
    let result = await S.solve(task, pool, options, how);
    const count = { checked: 0, gone: 0 };
    const none = (reason) => ({ ok: false, reason, squad: [], results: [], stock: count });
    while (result.ok) {
      const unsure = toBuy(result.squad).filter((p) => !p.offMarket && !inStock(p)), look = unsure.slice(0, stock.left);
      stock.left -= look.length;
      if (look.length && !await checkPrices(look, busy)) return none('cancelled');
      count.checked += look.length;
      count.gone += look.filter((p) => p.offMarket).length;
      if (look.length < unsure.length) return none('stock-limit');
      if (!toBuy(result.squad).some((p) => p.offMarket)) return result;
      // Keep everybody else in place first; rebuild the whole squad only if that does not work.
      const stay = new Map(result.squad.filter((e) => !e.player.offMarket).map((e) => [e.slot.index, e.player]));
      let next = await S.solve(task, pool, options, Object.assign({}, how, { fixed: stay, rounds: 2, steps: 9000 }));
      if (!next.ok && next.reason !== 'cancelled') {
        // A sold-out player must not stay in place, or this would go round for ever.
        const fixed = new Map(Array.from(how.fixed || []).filter(([, p]) => !p.offMarket));
        next = await S.solve(task, pool, options, Object.assign({}, how, { fixed }));
      }
      result = next;
    }
    result.stock = count;
    return result;
  }

  // Looks up each player's cheapest price, one at a time. Returns true when all were done.
  async function checkPrices(list, busy) {
    const platform = Prices.market();
    for (let i = 0; i < list.length; i++) {
      if (busy.stopped()) return false;
      busy.say('Checking the transfer market for ' + list[i].name + ' (' + (i + 1) + ' of ' + list.length + ')', i / list.length);
      const price = await EA.lowestPrice(list[i].defId, { manager: list[i].manager });
      EA.setPrice(list[i], price);
      Store.prices.set(platform, list[i].defId, price);
    }
    return true;
  }

  function priceTag(p) {
    if (p.offMarket) return h('span', { class: 'sqh-price', title: 'Nobody was selling this card when it was checked' }, 'Not on sale');
    const [about, title] = p.market > 0 ? ['', 'Cheapest Buy Now found on the transfer market']
      : ['about ', p.average > 0 ? "EA's market average" : 'Estimated from the rating'];
    return h('span', { class: 'sqh-price', title }, about + UI.coins(S.priceOf(p)) + ' coins');
  }

  // Looks up the cards on the screen, on request: every card is a search under the person's account.
  function checkScreen() {
    job(async () => {
      if (Prices.otherPlatform()) return UI.toast(OTHER_PLATFORM(), 'bad');
      const all = Prices.missing(), list = all.slice(0, MOST_STOCK_CHECKS);
      if (!list.length) return UI.toast('Nothing to look up. Every card on this screen was checked already, or there are none.');
      const busy = UI.busy('Checking prices', true);
      try {
        await checkPrices(list, busy);
      } finally {
        busy.done();
        Prices.refresh();
      }
      const rest = all.length - list.filter((p) => p.checkedAt).length;
      UI.toast(playersWord(all.length - rest) + ' checked.' + (rest ? ' ' + rest + ' left, tap again to go on.' : ''), 'good');
    });
  }
  const PLATFORM = { pc: 'PC', console: 'Console' };
  const OTHER_PLATFORM = () => 'Your EA account plays on ' + PLATFORM[Prices.market()] + ', so EA only gives ' + PLATFORM[Prices.market()] + ' prices.';

  // After buying: puts the person's own copies in the places that still hold a concept player.
  function useBought() {
    job(async () => {
      const { challenge } = EA.screen();
      const spots = challenge ? EA.conceptSlots(challenge) : [];
      if (!spots.length) return UI.toast('No concept players in this squad.');
      const busy = UI.busy('Using your bought players', false);
      try {
        const all = await loadPlayers(busy.say);
        const placed = new Set(challenge.squad.getSlots().map((s) => s.item && String(s.item.id)));
        const mine = all.club.concat(all.storage).filter((p) => !p.locked && !placed.has(String(p.id)));
        const swaps = [], left = [], waiting = [];
        for (const slot of spots) {
          const def = slot.item.definitionId, copies = mine.filter((p) => p.defId === def);
          const player = copies.find((p) => !p.tradeable) || copies[0];
          if (player) { swaps.push({ slot, player }); continue; }
          const here = all.unassigned.find((p) => p.defId === def);
          (here ? waiting : left).push(EA.nameOf(slot.item));
        }
        const rest = [waiting.length && 'Send to your club first: ' + waiting.join(', ') + '.', left.length && 'Still to buy: ' + left.join(', ') + '.'].filter(Boolean).join(' ');
        if (!swaps.length) return UI.toast(rest, 'bad');
        busy.say('Saving the squad', 0.8);
        const now = await EA.place(challenge, swaps);
        if (rest) return UI.toast(playersWord(swaps.length) + ' filled in. ' + rest);
        if (now.problem) return UI.toast('All bought players are in. ' + now.problem, 'bad');
        UI.toast('All bought players are in. Check the squad, then submit it yourself.', 'good');
      } finally {
        busy.done();
        refreshPage();
      }
    });
  }

  // ---------------------------------------------------------------- preview

  const tierClass = (p) => (p.special ? 'special' : ['', 'bronze', 'silver', 'gold'][S.quality(p.rating)]);

  // Draws EA's cards only when they scroll into view, keeps them while the window is open.
  function artist() {
    const made = new Map(), waiting = new Map();
    let watch = null;
    const draw = (box) => {
      const { p, slot, key } = waiting.get(box);
      waiting.delete(box);
      if (watch) watch.unobserve(box);
      if (!made.has(key)) made.set(key, EA.cardArt(p.item, slot));
      const art = made.get(key);
      if (art) box.replaceChildren(art.el);
      box.classList.toggle('sqh-art', !!art);
    };
    return {
      // Starts once the window is open; cards within one row of the visible part are drawn ahead.
      start(scroller) {
        watch = new IntersectionObserver((seen) => seen.forEach((s) => { if (s.isIntersecting && waiting.has(s.target)) draw(s.target); }), { root: scroller, rootMargin: '300px' });
        waiting.forEach((v, box) => watch.observe(box));
      },
      box(p, slot, plain) {
        const box = h('div', { class: 'sqh-art' }, plain), key = p.id + ':' + slot.pos;
        waiting.set(box, { p, slot, key });
        if (made.has(key)) draw(box); else if (watch) watch.observe(box);
        return box;
      },
      reset() { if (watch) waiting.forEach((v, box) => watch.unobserve(box)); waiting.clear(); },
      done() { if (watch) watch.disconnect(); waiting.clear(); made.forEach((art) => art && art.done()); made.clear(); },
    };
  }

  function card(p, slot, art, actions, points) {
    const where = EA.names.position(slot.pos), about = [p.name, p.rating + ' ' + where, EA.names.nation(p.nation), EA.names.club(p.club)].join(', ');
    // Shown until EA's card is drawn, and for good if it cannot be.
    const plain = h('div', { class: 'sqh-plain' }, h('b', null, String(p.rating)), h('em', null, where), h('strong', null, p.name),
      h('small', null, EA.names.nation(p.nation)), h('small', null, EA.names.club(p.club)));
    return h('div', { class: 'sqh-card sqh-' + tierClass(p), role: 'group', 'aria-label': about, title: about, 'data-card': p.id },
      art.box(p, slot, plain),
      h('span', { class: 'sqh-tags' }, points ? h('b', { title: 'What this card counts for' }, UI.coins(points) + ' pts') : h('b', { title: 'Place in this squad' }, where),
        p.pile === 'storage' && h('i', null, 'Storage'), p.pile === 'unassigned' && h('i', null, 'Unassigned'),
        (p.dupeUnassigned || p.dupeTransfer) && h('i', { title: 'You own a second copy' }, 'Duplicate'),
        p.concept ? h('i', { class: 'sqh-concept', title: 'You do not own this player' }, 'Concept') : p.tradeable && h('i', null, 'Tradeable')),
      p.concept && priceTag(p), actions);
  }

  function showSolutions(view) {
    const body = h('div', { class: 'sqh-solutions' }), art = artist();
    const several = view.found.length > 1, forPoints = (f) => !!f.result.points;
    const needsSubmit = several || forPoints(view.found[0]);
    let submitToo = needsSubmit;
    const chosenConcepts = () => Array.from(new Set(view.found.filter((f) => f.on).flatMap((f) => toBuy(f.result.squad))));

    const prices = () => job(async () => {
      const busy = UI.busy('Checking prices', true);
      try {
        await checkPrices(chosenConcepts().sort((a, b) => a.checkedAt - b.checkedAt), busy);
      } finally {
        busy.done();
        Prices.refresh();
        paint();
      }
    });
    // With many squads the cards start folded, so the list stays readable.
    if (view.found.length > 3) view.found.forEach((f) => { f.folded = true; });

    // For points any card will do that makes up for the one that leaves.
    const swapPoints = (entry, spot, lock) => {
      if (lock && !Store.locks.has(EA.clubKey(), spot.player.id)) { Store.locks.toggle(EA.clubKey(), spot.player.id); spot.player.locked = true; }
      const used = new Set(view.found.filter((f) => f !== entry).flatMap((f) => f.result.squad.map((e) => e.player.id)));
      const next = Streamlined.swap(entry.result, spot, { known: view.known, challenge: entry.challenge, used, inStock, options: view.options, useWaiting: view.useWaiting });
      if (next) { entry.result = next; UI.toast(lock ? 'Player locked and replaced.' : 'Swapped player.'); }
      else if (lock) { entry.on = false; entry.blocked = true; UI.toast('Player locked. Your other cards do not reach the points, so this solution is switched off.', 'bad'); }
      else UI.toast('No alternative found.', 'bad');
      paint();
    };

    const swap = (entry, spot, lock) => (forPoints(entry) ? swapPoints(entry, spot, lock) : job(async () => {
      const busy = UI.busy('Swapping player', true);
      const gone = spot.player;
      try {
        if (lock && !Store.locks.has(EA.clubKey(), gone.id)) {
          Store.locks.toggle(EA.clubKey(), gone.id);
          gone.locked = true;
        }
        const exclude = new Set([gone.id]);
        view.found.forEach((f) => { if (f !== entry) f.result.squad.forEach((e) => exclude.add(e.player.id)); });
        const fixed = new Map(entry.result.squad.filter((e) => e !== spot).map((e) => [e.slot.index, e.player]));
        const settings = { exclude, cancelled: busy.stopped, onProgress: (p) => busy.say('Finding players', p) };
        const stock = { left: MOST_STOCK_CHECKS };
        let next;
        try {
          next = await solveInStock(entry.task, view.pool, view.options, Object.assign({ fixed, rounds: 2, steps: 9000 }, settings), busy, stock);
          // Nobody fits that one place, so rebuild the squad around the missing card.
          if (!next.ok && next.reason !== 'cancelled') next = await solveInStock(entry.task, view.pool, view.options, settings, busy, stock);
        } catch (e) {
          UI.toast(e.message, 'bad');
          next = { ok: false, reason: lock ? 'failed' : 'cancelled' };
        }
        if (next.ok) {
          entry.result = next;
          UI.toast(lock ? 'Player locked and replaced.' : 'Swapped player.');
        } else if (lock) {
          entry.on = false;
          entry.blocked = true;
          UI.toast('Player locked. No squad works without this card, so this solution is switched off.', 'bad');
        } else if (next.reason !== 'cancelled') {
          UI.toast('No alternative found.', 'bad');
        }
      } finally {
        busy.done();
        Prices.refresh();
      }
      paint();
    }));

    const paint = () => {
      art.reset();
      const chosen = view.found.filter((f) => f.on);
      const buy = chosenConcepts(), ready = chosen.filter((f) => !toBuy(f.result.squad).length).length;
      const cards = chosen.reduce((n, f) => n + f.result.squad.length, 0);
      body.replaceChildren(...[
        h('p', { class: 'sqh-lead' }, chosen.length === 1
          ? 'This solution uses ' + playersWord(cards) + '.'
          : chosen.length + ' solutions will use ' + cards + ' players.'),
        view.problem.length > 0 && h('div', { class: 'sqh-warn' },
          view.found.length < view.wanted && h('b', null, 'Found ' + view.found.length + ' of ' + view.wanted + ' solutions.'),
          view.problem.map((t) => h('div', null, t))),
        buy.length > 0 && h('div', { class: 'sqh-buy' },
          h('span', null, h('b', null, playersWord(buy.length) + ' to buy, ' + (buy.every((p) => p.market > 0) ? '' : 'about ')
            + UI.coins(buy.reduce((n, p) => n + (p.offMarket ? 0 : S.priceOf(p)), 0)) + ' coins'),
          h('small', null, buy.some((p) => p.offMarket) ? 'Swap the ones that are not on sale.'
            : 'All on sale when checked at ' + new Date(Math.min.apply(null, buy.map((p) => p.checkedAt))).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '. Offers and prices can change any moment.')),
          UI.button('Check again', prices)),
        ...view.found.map((f, i) => h('article', { class: f.on ? '' : 'sqh-dim' },
          h('header', null,
            view.found.length > 1 && h('input', { type: 'checkbox', checked: f.on, disabled: !!f.blocked, 'aria-label': 'Use solution ' + (i + 1), onchange: (e) => { f.on = e.target.checked; paint(); } }),
            h('h3', null, view.found.length > 1 ? 'Solution ' + (i + 1) + ': ' + f.name : f.name || 'Solution'),
            h('span', { class: 'sqh-facts' },
              forPoints(f) ? h('span', null, 'Points ', h('b', null, UI.coins(f.result.points.got)), ' of ' + UI.coins(f.result.points.togo) + (f.result.points.complete ? '' : ', not finished yet'))
                : [h('span', null, 'Rating ', h('b', null, String(f.result.rating))), h('span', null, 'Chemistry ', h('b', null, String(f.result.chemistry)))],
              h('span', { title: "EA's market average where the card has one, an estimate from the rating otherwise" }, 'Est. value ', h('b', null, UI.coins(f.result.squad.reduce((n, e) => n + S.priceOf(e.player), 0))))),
            view.found.length > 3 && h('button', { type: 'button', class: 'sqh-fold', 'aria-expanded': String(!f.folded), onclick: () => { f.folded = !f.folded; paint(); } }, f.folded ? 'Show players' : 'Hide players')),
          !f.folded && h('div', { class: 'sqh-cards' }, f.result.squad.map((e) => card(e.player, e.slot, art, h('span', { class: 'sqh-card-actions' },
            h('button', { type: 'button', title: 'Swap player', onclick: () => swap(f, e, false) }, 'Swap'),
            !e.player.concept && h('button', { type: 'button', title: 'Lock player and swap', onclick: () => swap(f, e, true) }, 'Lock')), e.points))),
          !f.folded && f.result.results.length > 0 && h('ul', { class: 'sqh-rules' }, f.result.results.map((r) => h('li', { class: r.met ? 'met' : 'miss' }, ruleText(r.req)))))),
        !needsSubmit && !buy.length && UI.toggle('Submit right after applying', submitToo, (v) => { submitToo = v; },
          'Off: the squad is only placed, and you submit it yourself.'),
        buy.length > 0 && chosen.some((f) => forPoints(f) && toBuy(f.result.squad).length) && h('p', { class: 'sqh-lead' }, 'Cards you still have to buy are kept on a shopping list and nothing of that solution is submitted yet. Buy them, leave them in Unassigned or send them to your club, then tap "Auto Complete" here again.'),
        buy.length > 0 && chosen.some((f) => !forPoints(f) && toBuy(f.result.squad).length) && h('p', { class: 'sqh-lead' }, 'Squads with players to buy are only placed, never submitted. Buy the players and send them to your club, then open the challenge and tap "Use bought players".'),
        needsSubmit && ready > 0 && h('p', { class: 'sqh-warn' }, (several ? 'Applying several solutions also submits them one after another.' : 'These cards are handed in for points.') + ' Submitted players are gone for good.'),
      ].filter(Boolean));
    };
    paint();

    const shown = UI.dialog('Solution Preview', body, [
      { label: 'Not now', value: null },
      {
        label: several ? 'Apply Selected Solutions' : 'Apply', kind: 'primary', onTap: async (box) => {
          const chosen = view.found.filter((f) => f.on);
          if (!chosen.length) return UI.toast('No solutions selected.', 'bad');
          const ready = chosen.filter((f) => !toBuy(f.result.squad).length);
          if (submitToo && ready.length) {
            const n = ready.reduce((t, f) => t + f.result.squad.length, 0);
            const what = ready.every(forPoints) ? 'solution' : 'squad';
            if (!await UI.ask('Submit ' + (ready.length === 1 ? 'this ' + what + '?' : ready.length + ' ' + what + 's?'),
              playersWord(n) + ' will be exchanged for ' + (ready.length === 1 && ready[0].result.points && !ready[0].result.points.complete ? UI.coins(ready[0].result.points.got) + ' points' : 'the reward') + '. This cannot be undone.', 'Submit', 'danger')) return;
          }
          box.close();
          job(() => applySolutions(view.ctx, chosen, submitToo));
        },
      },
    ], { wide: true, onClose: art.done });
    art.start(shown.root.querySelector('.sqh-body'));
  }

  // Dailies go on after one failed squad, as the original does. They still stop when EA limits the
  // account, or when it is unclear whether a squad was taken. Squads with players to buy come last and
  // are only placed, one for each challenge.
  async function applySolutions(ctx, all, submitAll) {
    // Nothing is placed for points: what to buy goes on a list, and the next solve uses those cards first.
    const shop = all.filter((f) => f.result.points && toBuy(f.result.squad).length);
    for (const c of new Set(shop.map((f) => f.challenge))) {
      const list = shop.filter((f) => f.challenge === c).flatMap((f) => toBuy(f.result.squad)).map((p) => ({ def: p.defId, name: p.name }));
      Store.shopping.set(c.id, Store.shopping.get(c.id).filter((b) => !list.some((x) => x.def === b.def)).concat(list));
    }
    all = all.filter((f) => shop.indexOf(f) === -1);
    if (!all.length) return UI.toast('Saved on your shopping list. Buy the cards, then tap "Auto Complete" here again.', 'good');
    const waiting = all.filter((f) => toBuy(f.result.squad).length)
      .filter((f, i, list) => list.findIndex((g) => g.challenge === f.challenge) === i);
    const ready = all.filter((f) => !toBuy(f.result.squad).length), chosen = ready.concat(waiting);
    const busy = UI.busy(ctx.dailies ? 'Completing your dailies' : 'Applying', chosen.length > 1);
    const failed = [];
    let done = 0, handed = null;
    try {
      for (let i = 0; i < chosen.length && !busy.stopped(); i++) {
        const f = chosen[i], name = f.name || 'challenge', part = i / chosen.length;
        const missing = waiting.indexOf(f) !== -1, submitToo = submitAll && !missing;
        if (submitAll && i && i <= ready.length) {
          busy.say('Waiting before the next squad', part);
          await EA.restBeforeNext(f.challenge === chosen[i - 1].challenge, !!ctx.dailies);
          if (busy.stopped()) break;
        }
        try {
          if (f.result.points) {
            handed = await EA.submitPoints(f.challenge, f.set, f.result.squad.map((e) => e.player.id), (at, of) => busy.say('Submitting ' + name + (of > 30 ? ', cards ' + (at + 1) + ' and on of ' + of : ''), part));
            if (handed.completed) Store.shopping.set(f.challenge.id, []);
            done++;
            continue;
          }
          busy.say('Saving ' + name, part);
          const placed = await EA.place(f.challenge, f.result.squad);
          if (placed.rating !== f.result.rating) {
            Log.add('error', 'Rating differs from EA', { mine: f.result.rating, ea: placed.rating });
            console.warn('[FC Clubsmith] rating differs from EA:', f.result.rating, placed.rating);
          }
          if (placed.problem && !missing) throw new Error('The squad for ' + name + ' is placed. ' + placed.problem + ' Nothing was submitted.');
          if (submitToo) {
            busy.say('Submitting ' + name + ' (' + (i + 1) + ' of ' + chosen.length + ')', part);
            await EA.submit(f.challenge, f.set || f.challenge.set);
          }
          done++;
        } catch (e) {
          if (!ctx.dailies || e.unclear || e instanceof EA.LimitError) throw e;
          Log.add('error', name, e);
          console.warn('[FC Clubsmith]', name, e);
          failed.push(name + ': ' + e.message);
        }
      }
      if (failed.length) UI.dialog(done + ' completed, ' + failed.length + ' failed', h('div', null, failed.map((t) => h('p', null, t))), [{ label: 'OK', value: true, kind: 'primary' }]);
      else if (busy.stopped()) UI.toast('Stopped. ' + done + ' of ' + chosen.length + ' done.');
      else {
        const f = chosen[0], partly = chosen.length === 1 && f.result.points && !handed.completed;
        const later = waiting.length && (waiting.length === 1 ? 'Squad placed.' : waiting.length + ' squads placed.') + ' Buy the concept players, then tap "Use bought players" in the challenge.';
        const now = ready.length && (partly ? UI.coins(f.result.points.got) + ' points submitted, ' + UI.coins(Streamlined.left(f.challenge)) + ' to go.' : submitAll ? ready.length + ' completed.' : 'Squad placed. Check it, then submit it yourself.');
        UI.toast([now, later, shop.length && 'The cards to buy are on your shopping list.'].filter(Boolean).join(' '), 'good');
      }
    } catch (e) {
      if (done) UI.toast(done + ' of ' + chosen.length + ' completed before it stopped.');
      throw e;
    } finally {
      busy.done();
      if (chosen.some((f) => f.result.points)) EA.refreshArea(chosen.length === 1 && handed && handed.awards, chosen[0].set);
      refreshPage();
    }
  }

  // ---------------------------------------------------------------- unassigned

  function organise(controller) {
    job(async () => {
      const todo = EA.plan(controller);
      if (!todo.club.length && !todo.transfer.length && !todo.storage.length) return UI.toast('Nothing to organise.');
      const busy = UI.busy('Organising unassigned', false);
      try {
        busy.say('Moving your items', 0.5);
        const sent = await EA.organise(controller);
        const parts = [sent.club && sent.club + ' to club', sent.transfer && sent.transfer + ' to transfer list',
          sent.storage && sent.storage + ' to storage', sent.left && sent.left + ' left in Unassigned'].filter(Boolean);
        UI.toast('Organise complete: ' + parts.join(', ') + '.', 'good');
      } finally {
        busy.done();
      }
    });
  }

  // ---------------------------------------------------------------- the panel

  let panel = null, page = 'home';
  let club = null; // what Locked Players and Club Insights show

  function togglePanel(show) {
    const want = show == null ? !panel : show;
    if (!want) { if (panel) panel.remove(); panel = null; return; }
    if (!panel) {
      panel = h('aside', { id: 'sqh-panel', 'aria-label': 'FC Clubsmith' });
      document.body.append(panel);
    }
    paintPanel();
  }

  function go(to) { page = to; togglePanel(true); }

  function paintPanel() {
    if (!panel) return;
    const pages = { home, locked, insights, settings, log };
    const titles = { home: 'FC Clubsmith', locked: 'Locked Players', insights: 'Club Insights', settings: 'Settings', log: 'Problem Log' };
    panel.replaceChildren(
      h('header', null,
        page !== 'home' && h('button', { type: 'button', class: 'sqh-back', onclick: () => go('home'), 'aria-label': 'Back' }, '\u2039'),
        h('h2', null, titles[page]),
        h('button', { type: 'button', class: 'sqh-x', 'aria-label': 'Close', onclick: () => togglePanel(false) }, '\u00d7')),
      h('div', { class: 'sqh-body' }, pages[page]()));
  }

  function trackerText() {
    const c = Store.tracker.counts(EA.clubKey());
    const s = Math.floor(c.nextMs / 1000), two = (n) => String(n).padStart(2, '0');
    const time = s >= 3600 ? Math.floor(s / 3600) + ':' + two(Math.floor((s % 3600) / 60)) + ':' + two(s % 60) : Math.floor(s / 60) + ':' + two(s % 60);
    return 'Hourly ' + c.hourly + '/' + Store.LIMITS.hourly + ' | Daily ' + c.daily + '/' + Store.LIMITS.daily + (c.nextMs ? ' | Next refresh in ' + time : '');
  }

  function home() {
    const where = EA.screen();
    const tile = (title, text, onTap, extra) => h('button', { type: 'button', class: 'sqh-tile', onclick: onTap },
      h('b', null, title), h('span', null, text), extra && h('small', null, extra));
    const solve = where.kind === 'squad' || where.kind === 'points' ? () => { togglePanel(false); openOptions(where); }
      : where.kind === 'set' ? () => { togglePanel(false); openOptions({ set: where.set }); }
        : () => UI.toast('Open a Squad Building Challenge first.');
    return h('div', { class: 'sqh-tiles' },
      h('div', { class: 'sqh-stat' }, h('b', null, 'EA SBC limit'), h('span', { class: 'sqh-tracker-text' }, trackerText())),
      tile('SBC Solver', where.kind === 'squad' || where.kind === 'points' ? 'Solve ' + (where.challenge.name || 'this challenge')
        : where.kind === 'set' ? 'Solve every challenge in this set' : 'Open a challenge, then tap Auto Complete', solve),
      tile('Solve Dailies', 'Complete every daily SBC you chose in one go', () => { togglePanel(false); solveDailies(); }),
      tile('Card Prices', 'Look up the newest prices for the cards on this screen', () => { togglePanel(false); checkScreen(); },
        playersWord(Prices.missing().length) + ' to look up, ' + PLATFORM[Store.settings.get('platform')] + ' prices'),
      tile('Locked Players', 'Cards the solver never uses', () => go('locked'), Store.locks.list(EA.clubKey()).length + ' locked'),
      tile('Club Insights', 'Breakdown of your club by rating, rarity and leagues', () => go('insights')),
      tile('Settings', 'Exclusions, shortcuts and solver defaults', () => go('settings')),
      tile('Problem Log', 'Something wrong? Save a file that shows what happened', () => go('log')));
  }

  function clubGate(show) {
    if (club) return show();
    return h('div', { class: 'sqh-empty' }, h('p', null, 'Your club has to be loaded once for this.'),
      UI.button('Load my club', () => job(async () => {
        const busy = UI.busy('Loading your club', false);
        try { club = await loadPlayers(busy.say); } finally { busy.done(); }
        paintPanel();
      }), 'primary'));
  }

  // Repaints only a list while the person types, so the search box keeps its place.
  function searchable(placeholder, draw) {
    const out = h('div', { class: 'sqh-list' });
    const box = h('input', { type: 'search', placeholder, 'aria-label': placeholder, oninput: () => paint() });
    const paint = () => out.replaceChildren.apply(out, [].concat(draw(box.value.trim().toLowerCase())).filter(Boolean));
    paint();
    return [box, out, paint];
  }

  function locked() {
    return clubGate(() => {
      const key = EA.clubKey(), all = club.club.concat(club.storage);
      const mine = new Set(all.map((p) => String(p.id)));
      club.unassigned.forEach((p) => mine.add(String(p.id)));
      club.transferIds.forEach((id) => mine.add(id));
      const gone = Store.locks.list(key).filter((id) => !mine.has(id));
      const [box, out, repaint] = searchable('Search your players', (text) => {
        const hits = all.filter((p) => (text ? p.name.toLowerCase().includes(text) : Store.locks.has(key, p.id)))
          .sort((a, b) => b.rating - a.rating);
        if (!hits.length) return h('p', { class: 'sqh-empty' }, text ? 'Nobody by that name.' : 'No locked players yet. Search for a player to lock.');
        return hits.slice(0, 60).map((p) => {
          const on = Store.locks.has(key, p.id);
          return h('div', { class: 'sqh-player' }, h('b', { class: 'sqh-' + tierClass(p) }, String(p.rating)),
            h('span', null, p.name, h('small', null, EA.names.club(p.club) + ', ' + EA.names.league(p.league))),
            UI.button(on ? 'Unlock' : 'Lock', () => { p.locked = Store.locks.toggle(key, p.id); repaint(); count(); }, on ? 'primary' : ''));
        }).concat(hits.length > 60 ? h('p', { class: 'sqh-empty' }, 'Showing 60 of ' + hits.length + '. Type more of the name.') : []);
      });
      const line = h('p', { class: 'sqh-lead' });
      const count = () => { line.textContent = Store.locks.list(key).length + ' locked'; };
      count();
      return h('div', null, line, gone.length > 0 && h('div', { class: 'sqh-row' }, h('span', null, gone.length + ' no longer yours'),
        UI.button('Clean up (' + gone.length + ')', () => { Store.locks.remove(key, gone); paintPanel(); })), box, out);
    });
  }

  // Common and rare cards are split into tiers: "Gold", "Gold Rare". Special cards keep their name.
  const TIER_NAME = { 1: 'Bronze', 2: 'Silver', 3: 'Gold' };
  const rarityLabel = (p) => (p.special ? EA.names.rarity(p.rare)
    : TIER_NAME[S.quality(p.rating)] + (p.rare === 1 ? ' ' + EA.names.rarity(1) : ''));

  const insight = { tab: 'rarity', sort: 'count' };

  function insights() {
    return clubGate(() => {
      const all = club.club.concat(club.storage, club.unassigned);
      const tabs = [['rarity', 'Rarity'], ['rating', 'Rating'], ['league', 'Leagues'], ['nation', 'Nations'], ['club', 'Clubs'], ['pile', 'Piles']];
      const label = {
        rarity: rarityLabel, rating: (p) => String(p.rating), league: (p) => EA.names.league(p.league),
        nation: (p) => EA.names.nation(p.nation), club: (p) => (p.legend ? 'Icons' : EA.names.club(p.club)),
        pile: (p) => ({ club: 'Club', storage: 'Storage', unassigned: 'Unassigned' }[p.pile]),
      }[insight.tab];
      // Piles always show all three, even an empty one.
      const counts = new Map(insight.tab === 'pile' ? [['Club', 0], ['Unassigned', 0], ['Storage', 0]] : []);
      for (const p of all) { const k = label(p); counts.set(k, (counts.get(k) || 0) + 1); }
      const rows = Array.from(counts).sort((a, b) => (insight.sort === 'count' ? b[1] - a[1] : 0)
        || a[0].localeCompare(b[0], undefined, { numeric: true }));
      const most = Math.max.apply(null, rows.map((r) => r[1]).concat(1));
      const open = all.filter((p) => p.tradeable).length;
      const [box, out] = searchable('Search list', (text) => {
        const hits = rows.filter((r) => r[0].toLowerCase().includes(text));
        return hits.length ? hits.map((r) => h('div', { class: 'sqh-count' }, h('span', null, r[0]), h('b', null, String(r[1])),
          h('i', { style: 'width:' + (r[1] / most) * 100 + '%' }))) : h('p', { class: 'sqh-empty' }, 'No data to display');
      });
      const stat = (name, n) => h('div', { class: 'sqh-stat' }, h('span', null, name), h('b', null, UI.coins(n)));
      return h('div', null,
        h('div', { class: 'sqh-stats' }, stat('Total players', all.length), stat('Tradeable', open), stat('Untradeable', all.length - open)),
        h('div', { class: 'sqh-tabs', role: 'tablist' }, tabs.map(([k, t]) => h('button', {
          type: 'button', role: 'tab', 'aria-selected': String(insight.tab === k), class: insight.tab === k ? 'on' : '',
          onclick: () => { insight.tab = k; paintPanel(); },
        }, t))),
        UI.choice('Sort', [{ value: 'count', label: 'Most players' }, { value: 'name', label: 'A to Z' }], insight.sort,
          (v) => { insight.sort = v; paintPanel(); }), box, out);
    });
  }

  function exclusion(title, key, field, name) {
    const chosen = Store.settings.get(key);
    const chips = chosen.map((id) => h('button', {
      type: 'button', class: 'sqh-chip', title: 'Remove ' + name(id),
      onclick: () => { Store.settings.set({ [key]: chosen.filter((x) => x !== id) }); paintPanel(); },
    }, name(id) + ' \u00d7'));
    const pick = () => {
      const ids = Array.from(new Set(club.club.concat(club.storage).map((p) => p[field]).filter((id) => id != null)));
      const now = new Set(Store.settings.get(key));
      const parts = searchable('Search', (text) => ids.map((id) => [id, name(id)])
        .filter((x) => x[1].toLowerCase().includes(text)).sort((a, b) => a[1].localeCompare(b[1])).slice(0, 80)
        .map(([id, label]) => UI.toggle(label, now.has(id), (on) => {
          if (on) now.add(id); else now.delete(id);
          Store.settings.set({ [key]: Array.from(now) });
        })));
      UI.dialog(title, h('div', null, parts[0], parts[1]), [{ label: 'Done', value: true, kind: 'primary' }], { onClose: paintPanel });
    };
    return h('div', { class: 'sqh-exclude' }, h('div', { class: 'sqh-row' }, h('span', null, title), club && UI.button('Select', pick)),
      chips.length ? h('div', { class: 'sqh-chips' }, chips) : h('small', null, 'None'));
  }

  const KEY_NAMES = { back: 'Navigate Back', confirm: 'Confirm/OK', cancel: 'Cancel', panel: 'Open FC Clubsmith' };
  const showKey = (k) => (k === ' ' ? 'Space' : k.replace(/^Alt\+(.)$/, (m, c) => 'Alt + ' + c.toUpperCase()));
  const keyOf = (e) => (e.altKey && e.key !== 'Alt' ? 'Alt+' + e.key.toLowerCase() : e.key.length === 1 ? e.key.toLowerCase() : e.key);
  let binding = null;

  function settings() {
    const s = Store.settings.all();
    const flip = (key, label, note) => UI.toggle(label, s[key], (v) => { Store.settings.set({ [key]: v }); Layout.apply(); refreshPage(); Prices.refresh(); }, note);
    return h('div', { class: 'sqh-settings' },
      h('h3', null, 'SBC'),
      flip('excludeActiveSquad', 'Exclude Active Squad Players'),
      flip('showTracker', 'Show the SBC limit on the SBC screen'),
      h('div', { class: 'sqh-row' }, h('span', null, 'Daily SBCs and their solve options'), UI.button('Choose', dailyOptions)),
      h('h3', null, 'Layout'),
      flip('gridMode', 'Grid', 'Shows your club, transfer list and search results as a grid of cards. Also in EA\'s top bar.'),
      flip('wideMode', 'Wide', 'Uses the full width of your screen. Also in EA\'s top bar.'),
      h('h3', null, 'Card prices'),
      flip('showPrices', 'Show Prices on Cards', "The cheapest offer found, or EA's market average. Untradeable cards show what the same card costs on the market."),
      flip('autoPrices', 'Look Up Prices by Itself', 'Searches the transfer market for the cards on your screen, and again after half an hour: one search every few seconds, ' + Store.LIMITS.prices + ' an hour at most.'),
      UI.choice('Platform', [{ value: 'pc', label: 'PC' }, { value: 'console', label: 'Console' }], s.platform,
        (v) => { Store.settings.set({ platform: v }); Prices.refresh(); paintPanel(); }),
      Prices.otherPlatform() && h('p', { class: 'sqh-warn' }, OTHER_PLATFORM()),
      h('h3', null, 'Solver exclusions'),
      !club && h('div', { class: 'sqh-row' }, h('span', null, 'Load your club to choose from its leagues, clubs and nations.'),
        UI.button('Load', () => job(async () => {
          const busy = UI.busy('Loading your club', false);
          try { club = await loadPlayers(busy.say); } finally { busy.done(); }
          paintPanel();
        }))),
      exclusion('Excluded Leagues', 'excludedLeagues', 'league', EA.names.league),
      exclusion('Excluded Clubs', 'excludedClubs', 'club', EA.names.club),
      exclusion('Excluded Nations', 'excludedNations', 'nation', EA.names.nation),
      h('h3', null, 'Keyboard'),
      flip('shortcuts', 'Enable Keyboard Shortcuts'),
      Object.keys(KEY_NAMES).map((k) => h('div', { class: 'sqh-row' }, h('span', null, KEY_NAMES[k]),
        UI.button(binding === k ? 'Press key to bind' : showKey(s.keys[k]), () => { binding = k; paintPanel(); }))),
      h('p', null, UI.button('Reset Settings', async () => {
        if (!await UI.ask('Reset all settings?', 'Every setting goes back to its default, keyboard shortcuts included. Locked players stay locked.', 'Reset')) return;
        Store.settings.reset();
        Layout.apply();
        Prices.refresh();
        paintPanel();
        refreshPage();
      }, 'danger')));
  }

  // ---------------------------------------------------------------- the problem log

  // How things are at this moment, for the top of the file. No names, account numbers or coins.
  function facts() {
    const safe = (fn) => { try { return fn(); } catch (e) { return 'could not be read: ' + e.message; } };
    return [
      ['EA page ready', safe(() => EA.isReady())],
      ['Open screen', safe(() => EA.screen().kind + ', ' + EA.where())],
      ['Platform', safe(() => 'account ' + EA.homePlatform() + ', chosen ' + Store.settings.get('platform'))],
      ['Automatic prices', safe(() => Prices.state() + ', ' + Store.autoSearches.left() + ' searches left this hour')],
      ['SBC limit', safe(trackerText)],
      ['Settings', safe(() => Store.settings.all())],
      ['Cards on the screen', safe(Prices.report)],
    ];
  }

  function saveLog() {
    const link = h('a', { href: URL.createObjectURL(new Blob([Log.report(facts())], { type: 'text/plain' })), download: Log.fileName() });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    UI.toast('Saved as ' + link.download + ' in your downloads.', 'good');
  }

  async function copyLog() {
    try {
      await navigator.clipboard.writeText(Log.report(facts()));
      UI.toast('Log copied. Paste it into your message.', 'good');
    } catch (e) {
      UI.toast('Your browser did not allow copying. Tap "Save as file" instead.', 'bad');
    }
  }

  function log() {
    const lines = Log.recent(40);
    return h('div', { class: 'sqh-log' },
      h('p', null, 'Save it right after something goes wrong, with the card or challenge still open, and add the file to your message.'),
      h('div', { class: 'sqh-log-buttons' }, UI.button('Save as file', saveLog, 'primary'), UI.button('Copy', copyLog),
        UI.button('Clear', () => { Log.clear(); paintPanel(); })),
      h('p', { class: 'sqh-empty' }, 'It holds the helper\'s steps, its settings and the cards on your screen from the last three days. Your name, e-mail, password and coins are not in it, and it stays in this browser until you share it.'),
      h('h3', null, 'Latest'),
      lines.length ? h('ol', null, lines.map((l) => h('li', { class: /error|fail/.test(l.kind) ? 'bad' : '' }, l.text))) : h('p', { class: 'sqh-empty' }, 'Nothing yet.'));
  }

  // ---------------------------------------------------------------- keyboard

  const typing = (el) => !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);

  function onKey(e) {
    const key = keyOf(e);
    if (binding) {
      if (['Shift', 'Control', 'Alt', 'Meta'].indexOf(e.key) !== -1) return;
      e.preventDefault();
      e.stopPropagation();
      Store.settings.set({ keys: Object.assign(Store.settings.get('keys'), { [binding]: key }) });
      binding = null;
      paintPanel();
      return;
    }
    const s = Store.settings.all();
    if (!s.shortcuts || e.ctrlKey || e.metaKey) return;
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    const mine = UI.top();
    if (mine) {
      if (key === s.keys.cancel) { stop(); mine.cancel(); }
      // Space on a focused button already presses that button.
      else if (key === s.keys.confirm && mine.confirm && document.activeElement === mine.root) { stop(); mine.confirm.click(); }
      return;
    }
    if (key === s.keys.panel) { stop(); return togglePanel(); }
    if (typing(e.target)) return;
    const popup = document.querySelector('.view-modal-container .ea-dialog-view, .view-modal-container.form-modal');
    if (popup) {
      const buttons = Array.from(popup.querySelectorAll('.ut-st-button-group button, button')).filter((b) => b.offsetParent);
      if (key === s.keys.confirm && buttons.length) { stop(); EA.press(buttons.find((b) => b.classList.contains('primary')) || buttons[0]); }
      else if (key === s.keys.cancel && buttons.length > 1) { stop(); EA.press(buttons[buttons.length - 1]); }
      return;
    }
    if (key === s.keys.back) {
      if (panel) { stop(); if (page === 'home') togglePanel(false); else go('home'); }
      else if (EA.goBack()) stop();
    }
  }

  // ---------------------------------------------------------------- buttons on EA's screens

  const visible = (selector) => Array.from(document.querySelectorAll(selector)).find((el) => el.offsetParent) || null;

  function put(parent, key, make, first) {
    if (!parent || parent.querySelector(':scope > [data-sqh="' + key + '"]')) return;
    const el = make();
    el.setAttribute('data-sqh', key);
    if (first) parent.prepend(el); else parent.append(el);
  }

  const eaButton = (label, onTap, extra) => h('button', { type: 'button', class: 'btn-standard ' + (extra || ''), onclick: onTap }, label);

  function refreshPage() {
    if (!EA.isReady()) return;
    EA.watchWorkArea();
    Prices.install();
    Layout.install();
    const bar = document.querySelector('.ut-tab-bar');
    if (bar) {
      const old = document.querySelector('body > [data-sqh="tab"]');
      if (old) old.remove();
      put(bar, 'tab', () => h('button', { type: 'button', class: 'ut-tab-bar-item sqh-tab', onclick: () => togglePanel() }, h('span', null, 'FC Clubsmith')));
    }
    put(visible('.sbc-button-container'), 'solve', () => eaButton('Auto Complete', () => {
      const now = EA.screen();
      if (now.kind === 'squad') openOptions(now); else UI.toast('Could not read this challenge. Open it again.', 'bad');
    }, 'sqh-ea'), true);
    boughtButton(visible('.sbc-button-container'));
    put(visible('.ut-one-click-sbc-work-area-view--toolbar-actions'), 'points', () => eaButton('Auto Complete', () => {
      const now = EA.screen();
      if (now.kind === 'points') openOptions(now); else UI.toast('Could not read this challenge. Open it again.', 'bad');
    }, 'sqh-ea sqh-points'), true);
    put(visible('.ut-sbc-set-info-view'), 'set', () => h('div', { class: 'sqh-ea-row' }, eaButton('Auto Complete set', () => {
      const now = EA.screen();
      if (now.kind === 'set') openOptions({ set: now.set }); else UI.toast('Could not read this set. Open it again.', 'bad');
    }, 'sqh-ea')));
    put(visible('.ut-unassigned-view'), 'organise', () => h('div', { class: 'sqh-ea-row' }, eaButton('Organise', () => {
      const now = EA.screen();
      if (now.kind === 'unassigned') organise(now.controller); else UI.toast('Unassigned view not found.', 'bad');
    }, 'sqh-ea')), true);
    hubExtras();
  }

  // Only there while the open squad holds players the person does not own.
  function boughtButton(box) {
    if (!box) return;
    const now = EA.screen(), old = box.querySelector(':scope > [data-sqh="bought"]');
    if (now.kind === 'squad' && EA.conceptSlots(now.challenge).length) put(box, 'bought', () => eaButton('Use bought players', useBought));
    else if (old) old.remove();
  }

  function hubExtras() {
    const box = visible('.ut-sbc-hub-view .container');
    if (!box) return;
    put(box, 'search', () => h('input', {
      type: 'search', class: 'sqh-search', placeholder: 'Search SBCs...', 'aria-label': 'Search SBCs', oninput: filterTiles,
    }), true);
    put(box, 'dailies', () => h('div', { class: 'sqh-ea-row' }, eaButton('Solve Dailies', solveDailies, 'sqh-ea'), eaButton('Choose dailies', dailyOptions)), true);
    put(box, 'tracker', () => h('div', { class: 'sqh-tracker' }), true);
    const line = box.querySelector(':scope > [data-sqh="tracker"]');
    line.hidden = !Store.settings.get('showTracker');
    line.textContent = 'EA SBC Softban Limit: ' + trackerText();
    filterTiles();
  }

  function filterTiles() {
    const box = document.querySelector('.sqh-search');
    if (!box) return;
    const text = box.value.trim().toLowerCase();
    document.querySelectorAll('.ut-sbc-set-tile-view').forEach((t) => {
      t.classList.toggle('sqh-hide', !!text && !t.textContent.toLowerCase().includes(text));
    });
  }

  let lastScreen = '';
  function start() {
    document.documentElement.setAttribute('data-squad-helper', EA.isReady() ? 'ready' : 'waiting');
    if (EA.isReady() && !root.services.SBC.__squadHelperWatched) {
      EA.watchSubmissions(() => Store.tracker.add(EA.clubKey()));
    }
    // A button that cannot be placed must not stop the prices.
    try { refreshPage(); } catch (e) { Log.add('error', 'Buttons on the page', e); }
    const now = EA.isReady() ? EA.where() : 'not ready';
    if (now !== lastScreen) { lastScreen = now; Log.add('screen', now || 'signed out'); }
    Prices.auto(working);
    const text = panel && panel.querySelector('.sqh-tracker-text');
    if (text) text.textContent = trackerText();
  }

  document.addEventListener('keydown', Log.guard(onKey, 'A key'), true);
  setInterval(Log.guard(start, 'The page watcher'), 700);
  start();

  root.SquadHelper = { openOptions, solveDailies, togglePanel, go, refresh: refreshPage, ruleText };
})(window);
