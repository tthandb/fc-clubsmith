// The squad challenge solver. Pure logic: no page access, no network.
//
// A player: { id, defId, person, name, rating, rare, special, groups[], league, club, nation,
//             positions[], tradeable, firstOwner, pile, dupeUnassigned, dupeTransfer, legend, hero, chem, average,
//             concept, market, offMarket }
//   concept: a player the person does not own; market = cheapest Buy Now seen; offMarket = nobody sells it
//   chem (optional) = what the card adds: { club, league, nation, everyLeague, max }
// A slot:   { index, pos, brick }
// A requirement: { type, scope, count, values[], parts? }   scope: 0 at least, 1 at most, 2 exactly
// A challenge:   { slots[], requirements[], anyOf, wholeRating }
(function (root) {
  'use strict';

  const SCOPE = { MIN: 0, MAX: 1, EXACT: 2 };
  const CHEM_STEPS = { club: [2, 4, 7], league: [3, 5, 8], nation: [2, 5, 8] };
  const MAX_PLAYER_CHEM = 3;
  const FIELD_PLAYERS = 11; // EA always divides by 11, blocked slots included
  const RATING_MIN = 45;
  const RATING_MAX = 99;

  const DEFAULT_OPTIONS = {
    allowTradeable: false,
    allowSpecial: false,
    noTotw: false,
    allowExcluded: false,
    storageFirst: false,
    minimumRares: false,
    useUnassigned: false, // spend club cards whose duplicate waits in Unassigned
    useTransferDupes: false, // the same for duplicates sitting unlisted on the transfer list
    excludeActiveSquad: true,
    solveUsing: 'price',
    minRating: RATING_MIN,
    maxRating: RATING_MAX,
    specialMinRating: RATING_MIN,
    specialMaxRating: RATING_MAX,
    excludedLeagues: [],
    excludedClubs: [],
    excludedNations: [],
  };

  const TOTW_RARITY = 3;

  // ---------------------------------------------------------------- rules

  function quality(rating) {
    return rating <= 64 ? 1 : rating <= 74 ? 2 : 3;
  }

  // Players above the team's average pull the team rating up a little extra.
  // `whole` is EA's older variant, which rounds the average down first.
  function teamRatingExact(ratings, whole) {
    let sum = 0;
    for (const r of ratings) sum += r;
    let avg = Math.min(sum / FIELD_PLAYERS, RATING_MAX);
    if (whole) avg = Math.floor(avg);
    let total = sum;
    for (const r of ratings) if (r > avg) total += r - avg;
    return (whole ? total : Math.round(total)) / FIELD_PLAYERS;
  }

  function teamRating(ratings, whole) {
    return Math.max(0, Math.min(RATING_MAX, Math.floor(teamRatingExact(ratings, whole) + 1e-9)));
  }

  function steps(total, limits) {
    let n = 0;
    for (const limit of limits) if (total >= limit) n++;
    return n;
  }

  function inPosition(player, slot) {
    return slot.pos == null || player.positions.indexOf(slot.pos) !== -1;
  }

  const PLAIN = { club: 1, league: 1, nation: 1, everyLeague: 0, max: false };
  const ICON = { club: 0, league: 0, nation: 2, everyLeague: 1, max: true };
  const HERO = { club: 0, league: 2, nation: 1, everyLeague: 0, max: true };

  function chemOf(p) {
    return p.chem || (p.legend ? ICON : p.hero ? HERO : PLAIN);
  }

  // team: [{ player, slot }]. Only players in one of their own positions count.
  function chemistry(team) {
    const clubs = new Map(), leagues = new Map(), nations = new Map();
    let everyLeague = 0;
    const add = (map, key, n) => { if (n > 0 && key != null) map.set(key, (map.get(key) || 0) + n); };
    const placed = team.map((t) => inPosition(t.player, t.slot));
    team.forEach((t, i) => {
      if (!placed[i]) return;
      const p = t.player, c = chemOf(p);
      add(clubs, p.club, c.club);
      add(leagues, p.league, c.league);
      add(nations, p.nation, c.nation);
      everyLeague += c.everyLeague;
    });
    const each = team.map((t, i) => {
      if (!placed[i]) return 0;
      const p = t.player;
      if (chemOf(p).max) return MAX_PLAYER_CHEM;
      const n = steps(clubs.get(p.club) || 0, CHEM_STEPS.club)
        + steps((leagues.get(p.league) || 0) + everyLeague, CHEM_STEPS.league)
        + steps(nations.get(p.nation) || 0, CHEM_STEPS.nation);
      return Math.min(MAX_PLAYER_CHEM, n);
    });
    return { total: each.reduce((a, b) => a + b, 0), each };
  }

  // ---------------------------------------------------------------- requirements

  const has = (list, value) => value != null && list.indexOf(value) !== -1;

  // Requirements that count the players matching something.
  const MATCHERS = {
    PLAYER_QUALITY: (p, v, scope) => qualityFits(p, v, scope),
    PLAYER_LEVEL: (p, v, scope) => qualityFits(p, v, scope),
    PLAYER_RARITY: (p, v) => has(v, p.rare),
    PLAYER_RARITY_GROUP: (p, v) => p.groups.some((g) => has(v, g)),
    NATION_ID: (p, v) => has(v, p.nation),
    LEAGUE_ID: (p, v) => has(v, p.league),
    CLUB_ID: (p, v) => has(v, p.club),
    PLAYER_MIN_OVR: (p, v) => p.rating >= v[0],
    PLAYER_MAX_OVR: (p, v) => p.rating <= v[0],
    PLAYER_EXACT_OVR: (p, v) => has(v, p.rating),
    PLAYER_TRADABILITY: (p, v) => p.tradeable === (v[0] === 0),
    FIRST_OWNER_PLAYERS_COUNT: (p) => p.firstOwner === true,
    LEGEND_COUNT: (p) => p.legend === true,
  };

  function qualityFits(p, values, scope) {
    const q = quality(p.rating);
    if (values.length > 1) return has(values, q);
    if (scope === SCOPE.MIN) return q >= values[0];
    if (scope === SCOPE.MAX) return q <= values[0];
    return q === values[0];
  }

  // Requirements on the most players sharing something, and on how many different ones there are.
  const SAME = { SAME_NATION_COUNT: 'nation', SAME_LEAGUE_COUNT: 'league', SAME_CLUB_COUNT: 'club' };
  const VARIETY = { NATION_COUNT: 'nation', LEAGUE_COUNT: 'league', CLUB_COUNT: 'club' };
  const TEAM = ['TEAM_RATING', 'CHEMISTRY_POINTS', 'ALL_PLAYERS_CHEMISTRY_POINTS', 'PLAYER_COUNT'];
  const COUNT_IN_VALUE = ['FIRST_OWNER_PLAYERS_COUNT', 'LEGEND_COUNT'];

  // Several conditions on the same player, for example "2 players rated 85+ from this league".
  const COMBINABLE = ['NATION_ID', 'LEAGUE_ID', 'CLUB_ID', 'PLAYER_MIN_OVR', 'PLAYER_MAX_OVR',
    'PLAYER_EXACT_OVR', 'PLAYER_TRADABILITY'];
  MATCHERS.COMBINED = (p, v, scope, req) => req.parts.every((part) => MATCHERS[part.type](p, part.values, scope, part));

  function isSupported(req) {
    if (req.type === 'COMBINED') return req.parts.every((part) => COMBINABLE.indexOf(part.type) !== -1);
    return !!(MATCHERS[req.type] || SAME[req.type] || VARIETY[req.type] || TEAM.indexOf(req.type) !== -1);
  }

  // PLAYER_QUALITY is about the whole squad; every other matching rule counts players.
  function appliesToAll(req) {
    return req.type === 'PLAYER_QUALITY';
  }

  function targetOf(req, size) {
    if (COUNT_IN_VALUE.indexOf(req.type) !== -1) return req.values[0];
    if (MATCHERS[req.type]) return appliesToAll(req) ? size : req.count;
    return req.values[0];
  }

  function compareScope(req) {
    return appliesToAll(req) ? SCOPE.MIN : req.scope;
  }

  // "At least 3 gold": the scope is about the 3, so the tier itself is an exact match.
  function matchScope(req) {
    return req.type === 'PLAYER_LEVEL' ? SCOPE.EXACT : req.scope;
  }

  function measure(req, team, chem, whole) {
    if (MATCHERS[req.type]) {
      const match = MATCHERS[req.type], scope = matchScope(req);
      let n = 0;
      for (const t of team) if (match(t.player, req.values, scope, req)) n++;
      return n;
    }
    const key = SAME[req.type] || VARIETY[req.type];
    if (key) {
      const counts = new Map();
      let most = 0;
      for (const t of team) {
        const v = t.player[key];
        if (v == null) continue;
        const n = (counts.get(v) || 0) + 1;
        counts.set(v, n);
        if (n > most) most = n;
      }
      return SAME[req.type] ? most : counts.size;
    }
    if (req.type === 'TEAM_RATING') return teamRatingExact(team.map((t) => t.player.rating), whole);
    if (req.type === 'CHEMISTRY_POINTS') return chem.total;
    if (req.type === 'ALL_PLAYERS_CHEMISTRY_POINTS') return chem.each.length ? Math.min.apply(null, chem.each) : 0;
    return team.length; // PLAYER_COUNT
  }

  // How far a team is from meeting one requirement; 0 means met.
  function shortfall(req, team, chem, whole) {
    let actual = measure(req, team, chem, whole);
    const target = targetOf(req, team.length);
    const scope = compareScope(req);
    if (req.type === 'TEAM_RATING') {
      if (scope === SCOPE.MIN) return Math.max(0, target - actual);
      actual = Math.floor(actual + 1e-9);
    }
    if (req.type === 'ALL_PLAYERS_CHEMISTRY_POINTS' && scope === SCOPE.MIN) {
      let miss = 0;
      for (const c of chem.each) miss += Math.max(0, target - c);
      return miss;
    }
    if (scope === SCOPE.MIN) return Math.max(0, target - actual);
    if (scope === SCOPE.MAX) return Math.max(0, actual - target);
    return Math.abs(actual - target);
  }

  // How far a team is from completing the challenge. "Any of" challenges need one rule only.
  function distance(team, challenge, chem, weigh) {
    let sum = 0, least = Infinity;
    for (const req of challenge.requirements) {
      const s = shortfall(req, team, chem, challenge.wholeRating);
      const m = s > 1e-6 ? (weigh ? (s + 0.4) * (WEIGHT[req.type] || 3) : s) : 0;
      sum += m;
      if (m < least) least = m;
    }
    return challenge.anyOf && challenge.requirements.length ? least : sum;
  }

  function check(team, challenge) {
    const chem = chemistry(team), whole = challenge.wholeRating;
    return challenge.requirements.map((req) => ({
      req,
      met: isSupported(req) && shortfall(req, team, chem, whole) < 1e-6,
      actual: req.type === 'TEAM_RATING'
        ? teamRating(team.map((t) => t.player.rating), whole)
        : isSupported(req) ? measure(req, team, chem, whole) : null,
      target: isSupported(req) ? targetOf(req, team.length) : null,
    }));
  }

  function isComplete(results, challenge) {
    return challenge.anyOf && results.length ? results.some((r) => r.met) : results.every((r) => r.met);
  }

  // ---------------------------------------------------------------- candidates

  // Rough worth of a card by rating, used when EA gives no market average for it.
  function estimatedPrice(p) {
    const r = p.rating;
    let coins;
    if (r < 65) coins = 200;
    else if (r < 75) coins = 300;
    else if (r < 82) coins = 450 + (r - 75) * 30;
    else coins = 700 * Math.pow(1.55, r - 82);
    if (p.rare === 1) coins *= 1.15;
    if (p.special) coins *= 1.6;
    return Math.round(coins);
  }

  function priceOf(p) {
    if (p.market > 0) return p.market;
    return p.average > 0 ? p.average : estimatedPrice(p);
  }

  // Buying costs real coins, so a player the person owns nearly always wins.
  const CONCEPT_EXTRA = 5000, CONCEPT_TIMES = 3;

  function solveCost(p, options) {
    if (p.concept) return priceOf(p) * CONCEPT_TIMES + CONCEPT_EXTRA;
    // By rating: spend as little rating as possible, high cards weighing far more.
    let cost = options.solveUsing === 'rating' ? 100 * Math.pow(1.25, p.rating - 65) : priceOf(p);
    cost = Math.max(cost, 50);
    if (p.special) cost *= 1.5;
    if (p.tradeable) cost *= 1.25;
    if (options.minimumRares && p.rare > 0) cost = cost * 3 + 1500;
    if (options.storageFirst && p.pile === 'storage') cost *= 0.05;
    if ((options.useUnassigned && p.dupeUnassigned) || (options.useTransferDupes && p.dupeTransfer)) cost *= 0.05;
    return cost;
  }

  // Special cards the challenge itself asks for: "No TOTW players" must not make it unsolvable.
  function askedFor(requirements) {
    const rarities = new Set(), groups = new Set();
    for (const req of requirements) {
      if (req.scope === SCOPE.MAX || req.count === 0) continue;
      for (const part of req.type === 'COMBINED' ? req.parts : [req]) {
        if (part.type === 'PLAYER_RARITY') part.values.forEach((v) => rarities.add(v));
        if (part.type === 'PLAYER_RARITY_GROUP') part.values.forEach((v) => groups.add(v));
      }
    }
    return (p) => rarities.has(p.rare) || p.groups.some((g) => groups.has(g));
  }

  // Rules only a special card can meet. "Rare" can be a card group too, so a group counts only when no
  // ordinary card of the person is in it. With "any of" rules a special card is needed only if all ask for one.
  function specialRules(challenge, players) {
    const only = challenge.requirements.filter((req) => req.scope !== SCOPE.MAX && req.count > 0
      && (req.type === 'COMBINED' ? req.parts : [req]).some((part) => (part.type === 'PLAYER_RARITY' ? part.values.every((v) => v > 1)
        : part.type === 'PLAYER_RARITY_GROUP' && !players.some((p) => !p.special && p.groups.some((g) => has(part.values, g))))));
    return challenge.anyOf && only.length < challenge.requirements.length ? [] : only;
  }

  /**
   * About what a squad for these rules costs when every card is bought: the cheapest mix of ratings
   * that reaches the team rating. Chemistry, clubs and leagues are left out; they rarely move the
   * price much. priceAt(rating) is the price of an ordinary card. Returns { coins, ratings }.
   */
  function squadCost(requirements, priceAt, anyOf) {
    if (anyOf && requirements.length > 1) {
      return requirements.map((r) => squadCost([r], priceAt)).reduce((a, b) => (b.coins < a.coins ? b : a));
    }
    const tier = (q) => (q >= 3 ? 75 : q === 2 ? 65 : RATING_MIN);
    const least = new Array(FIELD_PLAYERS).fill(RATING_MIN); // the lowest rating allowed, best player first
    let goal = 0, specials = 0;
    const atLeast = (n, rating) => { for (let i = 0; i < Math.min(n, FIELD_PLAYERS); i++) least[i] = Math.max(least[i], rating); };
    for (const req of requirements) {
      if (req.scope === SCOPE.MAX) continue;
      if (req.type === 'TEAM_RATING') goal = Math.max(goal, req.values[0]);
      if (req.type === 'PLAYER_QUALITY') atLeast(FIELD_PLAYERS, tier(Math.min.apply(null, req.values)));
      for (const part of req.type === 'COMBINED' ? req.parts : [req]) {
        if (part.type === 'PLAYER_LEVEL') atLeast(req.count, tier(Math.min.apply(null, part.values)));
        if (part.type === 'PLAYER_MIN_OVR' || part.type === 'PLAYER_EXACT_OVR') atLeast(req.count, Math.min.apply(null, part.values));
        if (part.type === 'PLAYER_RARITY' && part.values.every((v) => v > 1)) specials = Math.max(specials, req.count);
      }
    }
    const cheapest = new Map(); // from this rating up, the cheapest one: a higher card can cost less
    const pick = (low) => {
      if (!cheapest.has(low)) {
        let best = low;
        for (let r = low + 1; r <= Math.min(RATING_MAX, low + 6); r++) if (priceAt(r) < priceAt(best)) best = r;
        cheapest.set(low, best);
      }
      return cheapest.get(low);
    };
    const total = (ratings) => ratings.reduce((sum, r) => sum + priceAt(r), 0);
    let best = least.map(pick), coins = teamRating(best) >= goal ? total(best) : Infinity;
    if (coins === Infinity) {
      const low = Math.max(RATING_MIN, goal - 5), high = Math.min(RATING_MAX, goal + 6);
      for (let a = high; a >= low; a--) for (let b = a; b >= low; b--) for (let c = b; c >= low; c--) {
        for (let na = 0; na <= FIELD_PLAYERS; na++) for (let nb = 0; nb <= FIELD_PLAYERS - na; nb++) {
          const sum = na * priceAt(a) + nb * priceAt(b) + (FIELD_PLAYERS - na - nb) * priceAt(c);
          if (sum >= coins) continue;
          const squad = least.map((min, i) => Math.max(min, i < na ? a : i < na + nb ? b : c));
          const real = total(squad);
          if (real < coins && teamRating(squad) >= goal) { best = squad; coins = real; }
        }
      }
    }
    // Special cards cost more than ordinary ones of the same rating.
    for (let i = 0; i < specials; i++) { const r = Math.max(best[i] || 0, 81); coins += estimatedPrice({ rating: r, special: true }) / estimatedPrice({ rating: r }) * priceAt(r) - priceAt(best[i]); }
    return { coins, ratings: Array.from(new Set(best)) };
  }

  // `needed` tells which special cards the challenge cannot do without; those are allowed even when
  // special players are switched off.
  function isUsable(p, options, wanted, needed) {
    if (p.locked || p.offMarket) return false;
    if (options.excludeActiveSquad && p.inActiveSquad) return false;
    if (p.tradeable && !p.concept && !options.allowTradeable) return false; // the switch is about cards already owned
    const mustHave = p.special && !options.allowSpecial;
    if (mustHave && !(needed && needed(p))) return false;
    if (p.special && !mustHave) {
      if (options.noTotw && p.rare === TOTW_RARITY && !(wanted && wanted(p))) return false;
      if (p.rating < options.specialMinRating || p.rating > options.specialMaxRating) return false;
    } else if (!(mustHave && p.concept) && (p.rating < options.minRating || p.rating > options.maxRating)) {
      return false;
    }
    if (!options.allowExcluded) {
      if (has(options.excludedLeagues, p.league)) return false;
      if (has(options.excludedClubs, p.club)) return false;
      if (has(options.excludedNations, p.nation)) return false;
    }
    return true;
  }

  // Rules every single player must pass, so the search never wastes time on the others.
  function fitsEveryPlayerRules(p, requirements) {
    for (const req of requirements) {
      const match = MATCHERS[req.type];
      if (!match || COUNT_IN_VALUE.indexOf(req.type) !== -1) continue;
      if (appliesToAll(req)) {
        if (!match(p, req.values, matchScope(req), req)) return false;
      } else if (req.count === 0 && req.scope !== SCOPE.MIN && match(p, req.values, matchScope(req), req)) {
        return false;
      }
    }
    return true;
  }

  // ---------------------------------------------------------------- players to buy

  const LEVELS = { 1: 'bronze', 2: 'silver', 3: 'gold' };
  const MOST_SEARCHES = 6;

  // Which players to look up when the club is not enough: [{ level, low, league, club, nation, rarity }].
  // Level "SP" is every special card; EA cannot be asked for one card group.
  // `low` is the lowest useful rating. `closest` is the best squad the club managed, if any.
  function wantedConcepts(challenge, closest, options, players) {
    const lists = [], seen = new Set(), rules = challenge.requirements, special = specialRules(challenge, players || []);
    const add = (q) => { const key = JSON.stringify(q); if (!seen.has(key)) { seen.add(key); lists.push(q); } };
    const team = Math.max.apply(null, rules.filter((r) => r.type === 'TEAM_RATING' && r.scope !== SCOPE.MAX).map((r) => r.values[0]).concat(0));
    const whole = rules.find((r) => r.type === 'PLAYER_QUALITY');
    const base = { level: whole ? LEVELS[whole.values[0]] : null, low: Math.max(team ? team - 2 : 0, (options && options.minRating) || 0) };
    const missed = closest && closest.length ? new Set(check(closest, challenge).filter((r) => !r.met).map((r) => r.req)) : null;

    for (const req of rules) {
      if (req.scope === SCOPE.MAX || req.count === 0 || (missed && !missed.has(req))) continue;
      const q = Object.assign({}, base), picks = [];
      for (const part of req.type === 'COMBINED' ? req.parts : [req]) {
        const v = part.values;
        if (part.type === 'LEAGUE_ID') picks.push(['league', v]);
        else if (part.type === 'CLUB_ID') picks.push(['club', v]);
        else if (part.type === 'NATION_ID') picks.push(['nation', v]);
        else if (part.type === 'PLAYER_RARITY') picks.push(['rarity', v]);
        else if (part.type === 'PLAYER_RARITY_GROUP' && special.indexOf(req) !== -1) q.level = 'SP';
        else if (part.type === 'PLAYER_LEVEL') q.level = LEVELS[v[0]];
        else if (part.type === 'PLAYER_MIN_OVR' || part.type === 'PLAYER_EXACT_OVR') q.low = Math.max(q.low, v[0]);
        else continue;
        q.direct = true;
      }
      if (!q.direct) continue;
      delete q.direct;
      let all = [q];
      for (const [key, values] of picks) all = all.flatMap((x) => values.slice(0, 3).map((v) => Object.assign({}, x, { [key]: v })));
      all.forEach(add);
    }
    // Chemistry: more team-mates for the biggest groups the closest squad already has.
    const linked = rules.some((r) => (r.type.indexOf('CHEMISTRY') !== -1 || SAME[r.type]) && (!missed || missed.has(r)));
    if (linked && missed) {
      const biggest = (key, n) => Array.from(groupBy(closest.map((t) => t.player), key)).sort((a, b) => b[1].length - a[1].length).slice(0, n).map((x) => x[0]);
      biggest('league', 2).forEach((league) => add(Object.assign({}, base, { league })));
      biggest('nation', 1).forEach((nation) => add(Object.assign({}, base, { nation })));
      if (rules.some((r) => r.type === 'SAME_CLUB_COUNT')) biggest('club', 1).forEach((club) => add(Object.assign({}, base, { club })));
    }
    if (team && (!missed || rules.some((r) => r.type === 'TEAM_RATING' && missed.has(r)))) {
      add(Object.assign({}, base, { low: team }));
      add(Object.assign({}, base, { low: Math.min(RATING_MAX, team + 2) }));
    }
    if (!lists.length || !missed) add(base);
    return lists.slice(0, MOST_SEARCHES);
  }

  // ---------------------------------------------------------------- search

  function random(seed) {
    let s = seed >>> 0;
    return function () {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const pause = () => new Promise((resolve) => setTimeout(resolve, 0));

  const WEIGHT = {
    TEAM_RATING: 9,
    CHEMISTRY_POINTS: 1.2,
    ALL_PLAYERS_CHEMISTRY_POINTS: 1.5,
  };

  function groupBy(list, key) {
    const map = new Map();
    for (const p of list) {
      const k = p[key];
      if (k == null) continue;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(p);
    }
    return map;
  }

  /**
   * Finds the cheapest squad it can that meets every requirement.
   * extra.fixed: Map(slotIndex -> player) stay where they are; extra.exclude: ids to leave out.
   * Returns { ok, squad: [{slot, player}], results, rating, chemistry, price, reason }.
   */
  async function solve(given, players, userOptions, extra) {
    let challenge = given;
    const options = Object.assign({}, DEFAULT_OPTIONS, userOptions);
    const more = extra || {};
    const unknown = challenge.requirements.filter((r) => !isSupported(r));
    if (challenge.anyOf ? unknown.length && unknown.length === challenge.requirements.length : unknown.length) return { ok: false, reason: 'unsupported', unknown, squad: [], results: [] };

    if (unknown.length) {
      challenge = Object.assign({}, challenge, { requirements: challenge.requirements.filter(isSupported) });
    }
    const requirements = challenge.requirements;
    const slots = challenge.slots.filter((s) => !s.brick);
    const fixed = more.fixed || new Map();
    const banned = more.exclude || new Set();
    const free = slots.map((s, i) => i).filter((i) => !fixed.has(slots[i].index));
    const fixedPeople = new Set(Array.from(fixed.values()).map((p) => p.person));

    const wanted = askedFor(requirements), special = specialRules(challenge, players), needed = askedFor(special);
    // With special players switched off, only as many as the challenge asks for (cards that stay put aside).
    const kept = Array.from(fixed.values()).filter((p) => p.special), asked = special.reduce((n, r) => n + r.count, 0);
    const mostSpecial = options.allowSpecial ? Infinity : Math.max(asked, kept.filter(needed).length) + kept.filter((p) => !needed(p)).length;
    const specialsIn = (team) => team.reduce((n, t) => n + (t.player.special ? 1 : 0), 0);
    const pool = players.filter((p) => !banned.has(p.id) && !fixedPeople.has(p.person)
      && isUsable(p, options, wanted, needed) && (challenge.anyOf || fitsEveryPlayerRules(p, requirements)));
    if (new Set(pool.map((p) => p.person)).size < free.length) {
      return { ok: false, reason: 'too-few', available: pool.length, needed: free.length, squad: [], results: [] };
    }

    const cost = new Map();
    for (const p of pool) cost.set(p, solveCost(p, options));
    for (const p of fixed.values()) cost.set(p, 0);
    pool.sort((a, b) => cost.get(a) - cost.get(b) || a.rating - b.rating);

    const byPos = new Map();
    for (const s of slots) {
      if (s.pos != null && !byPos.has(s.pos)) byPos.set(s.pos, pool.filter((p) => p.positions.indexOf(s.pos) !== -1));
    }
    const groups = { club: groupBy(pool, 'club'), league: groupBy(pool, 'league'), nation: groupBy(pool, 'nation') };
    const byRating = groupBy(pool, 'rating');
    const wants = requirements
      .filter((r) => MATCHERS[r.type] && !appliesToAll(r) && r.scope !== SCOPE.MAX)
      .map((r) => ({ req: r, list: pool.filter((p) => MATCHERS[r.type](p, r.values, matchScope(r), r)) }));
    const chemMatters = requirements.some((r) => r.type.indexOf('CHEMISTRY') !== -1);
    const chemKeys = ['club', 'league', 'nation'];
    const scale = Math.max(1, median(pool.slice(0, 200).map((p) => cost.get(p))));

    const rnd = random(more.seed || 7);
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    // Leans towards the front of a list, which is the cheap end.
    const pickCheap = (list) => list[Math.floor(rnd() * rnd() * list.length)];

    function energy(team) {
      const chem = chemMatters ? chemistry(team) : { total: 0, each: [] };
      const miss = distance(team, challenge, chem, true) + Math.max(0, specialsIn(team) - mostSpecial) * 9;
      let price = 0;
      for (const t of team) price += cost.get(t.player);
      return { miss, price, value: miss * 40 + Math.log2(1 + price / scale) * 6 };
    }

    function start() {
      const used = new Set();
      return slots.map((slot) => {
        if (fixed.has(slot.index)) return { slot, player: fixed.get(slot.index) };
        const home = byPos.get(slot.pos);
        for (let i = 0; i < 400; i++) {
          const list = i < 200 && home && home.length ? home : pool;
          const p = pickCheap(list);
          if (!used.has(p.person)) { used.add(p.person); return { slot, player: p }; }
        }
        const p = pool.find((x) => !used.has(x.person));
        used.add(p.person);
        return { slot, player: p };
      });
    }

    function suggest(team, i) {
      const now = team[i].player, roll = rnd();
      if (wants.length && roll < 0.22) {
        const w = pick(wants);
        if (w.list.length) return pickCheap(w.list);
      }
      if (roll < 0.45) {
        const list = byRating.get(now.rating + Math.floor(rnd() * 7) - 3);
        if (list) return pickCheap(list);
      }
      if (roll < 0.75) {
        // Someone who shares a club, league or nation with a team-mate.
        const key = pick(chemKeys), list = groups[key].get(pick(team).player[key]);
        if (list) return pickCheap(list);
      }
      const home = byPos.get(team[i].slot.pos);
      if (home && home.length && rnd() < 0.6) return pickCheap(home);
      return rnd() < 0.7 ? pickCheap(pool) : pick(pool);
    }

    // Rules that pull against each other need more fresh starts to land on a cheap squad.
    const rounds = more.rounds || (requirements.length > 2 ? 28 : 12), stepsEach = more.steps || 26000;
    const deadline = Date.now() + (more.timeLimitMs || 20000);
    let best = null, closest = null;

    for (let round = 0; round < rounds && free.length; round++) {
      let team = start(), e = energy(team);
      for (let step = 0; step < stepsEach; step++) {
        if (step % 1500 === 0) {
          if (more.cancelled && more.cancelled()) return { ok: false, reason: 'cancelled', squad: [], results: [] };
          if (more.onProgress) more.onProgress((round + step / stepsEach) / rounds);
          await pause();
          if (Date.now() > deadline) { round = rounds; break; }
        }
        const heat = 14 * Math.pow(0.004, step / stepsEach);
        const i = pick(free);
        const next = team.slice();
        if (rnd() < 0.2 && free.length > 1) {
          const j = pick(free);
          if (i === j) continue;
          next[i] = { slot: team[i].slot, player: team[j].player };
          next[j] = { slot: team[j].slot, player: team[i].player };
        } else {
          const p = suggest(team, i);
          if (!p || team.some((t) => t.player.person === p.person)) continue;
          next[i] = { slot: team[i].slot, player: p };
        }
        const f = energy(next);
        if (f.value <= e.value || rnd() < Math.exp((e.value - f.value) / heat)) {
          team = next;
          e = f;
          if (e.miss === 0 && (!best || e.price < best.price)) best = { team, price: e.price };
          if (!closest || e.miss < closest.miss) closest = { team, miss: e.miss };
        }
      }
    }
    if (!free.length) {
      const team = start(), e = energy(team);
      closest = { team, miss: e.miss };
      if (e.miss === 0) best = { team, price: e.price };
    }

    const team = tidyPositions((best || closest).team, challenge, fixed);
    const answer = report(team, challenge);
    if (answer.ok && specialsIn(team) > mostSpecial) Object.assign(answer, { ok: false, reason: 'not-found', tooManySpecial: true });
    return answer;
  }

  function median(list) {
    const s = list.slice().sort((a, b) => a - b);
    return s.length ? s[Math.floor(s.length / 2)] : 1;
  }

  // Swaps players into their own positions where that breaks no requirement.
  function tidyPositions(input, challenge, fixed) {
    let team = input;
    const score = (t) => {
      const chem = chemistry(t);
      const miss = distance(t, challenge, chem, false);
      return t.filter((x) => inPosition(x.player, x.slot)).length * 4 + chem.total - miss * 1000;
    };
    let now = score(team), improved = true;
    while (improved) {
      improved = false;
      for (let i = 0; i < team.length; i++) {
        if (fixed.has(team[i].slot.index)) continue;
        for (let j = i + 1; j < team.length; j++) {
          if (fixed.has(team[j].slot.index)) continue;
          const next = team.slice();
          next[i] = { slot: team[i].slot, player: team[j].player };
          next[j] = { slot: team[j].slot, player: team[i].player };
          const s = score(next);
          if (s > now) { team = next; now = s; improved = true; }
        }
      }
    }
    return team;
  }

  function report(team, challenge) {
    const results = check(team, challenge);
    const ok = isComplete(results, challenge);
    return {
      ok,
      reason: ok ? null : 'not-found',
      squad: team.map((t) => ({ slot: t.slot, player: t.player })),
      results,
      rating: teamRating(team.map((t) => t.player.rating), challenge.wholeRating),
      chemistry: chemistry(team).total,
      price: team.reduce((n, t) => n + priceOf(t.player), 0),
    };
  }

  root.SquadHelperSolver = {
    SCOPE, CHEM_STEPS, MAX_PLAYER_CHEM, DEFAULT_OPTIONS, RATING_MIN, RATING_MAX, TOTW_RARITY,
    solve, check, report, chemistry, teamRating, quality, priceOf, solveCost, estimatedPrice, isUsable, isSupported, askedFor, wantedConcepts, squadCost,
  };
})(typeof window !== 'undefined' ? window : globalThis);
