// The only file that touches EA's web app: reads the club and the open challenge, places a
// squad, saves, submits, sorts Unassigned and looks up prices. It never buys, bids, lists or reads
// sign-in data.
(function (root) {
  'use strict';

  const WAIT = {
    betweenSbcActions: 900, saveRetry: 1500, betweenSets: 1000, setRetry: 700, openRetry: 800, answer: 15000, submit: 45000, chemistry: 12000,
    nextChallenge: 1200, nextRepeat: 3500, nextDaily: 2000, // pauses between two submitted squads
    move: 20000, movePerItem: 250, moveMost: 60000,
    betweenPrices: 1000, search: 15000, concepts: 20000, // looking up players and prices
  };
  const PAGE_SIZE = 200;
  const SAVE_TRIES = 3;
  const CONCEPT_PAGE = 91; // concept players per request
  const CONCEPT_REQUESTS = 30; // most requests for one challenge
  const PRICE_TRIES = 3, MARKET_PAGE = 21;
  // Answers that mean "you are going too fast": everything stops at once.
  const LIMIT_CODES = [426, 429, 512, 521];
  // EA also gives these two for a single SBC while everything else works, so loading one is tried again.
  const PASSING_CODES = [512, 521], LOAD_TRIES = 3;
  const HUMAN_CHECK = 458, MARKET_LOCKED = 494;
  const POINT_PAGE = 91, POINT_GAP = 300, POINT_BATCH = 30, POINT_BATCH_GAP = 1250; // cards for Streamlined SBCs
  const SQUAD_REQUIREMENT_KEYS = ['SCOPE', 'PLAYER_COUNT', 'PLAYER_COUNT_COMBINED'];

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const isFn = (o, name) => !!o && typeof o[name] === 'function';

  function attempt(fn, fallback) {
    try {
      const v = fn();
      return v == null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }

  // One line in the problem log per answer: how it went, never what was in it.
  function note(what, answer, asked, extra) {
    const items = attempt(() => answer.response.items, null) || attempt(() => answer.data.items, null);
    const code = Number(answer && (answer.status || (answer.error && answer.error.code))) || undefined;
    root.SquadHelperLog.add(answer && answer.success !== false ? 'ea' : 'ea-fail', what, Object.assign({
      ms: Date.now() - asked, code, items: Array.isArray(items) ? items.length : undefined,
      answer: !answer ? 'none' : answer.timedOut ? 'timed out' : undefined,
    }, extra));
  }

  // EA answers through observables; this waits for one answer. `what` is its name in the problem log.
  function once(observable, ms, what, extra) {
    const asked = Date.now();
    return new Promise((resolve) => {
      if (!isFn(observable, 'observe')) { note(what, null, asked, extra); return resolve(null); }
      const me = {};
      let timer = null, done = false;
      const finish = (answer) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        attempt(() => observable.unobserve(me));
        note(what, answer, asked, extra);
        resolve(answer);
      };
      timer = setTimeout(() => finish({ success: false, timedOut: true }), ms || WAIT.answer);
      observable.observe(me, (sender, answer) => finish(answer || null));
    });
  }

  function listOf(pile) {
    const c = pile && ((pile.items && pile.items._collection) || pile._collection);
    if (c) return Array.isArray(c) ? c : c instanceof Map ? Array.from(c.values()) : Object.values(c);
    return isFn(pile, 'values') ? Array.from(pile.values()) : [];
  }

  const itemRepo = () => root.repositories.Item;

  class LimitError extends Error {}
  class PlainError extends Error {}

  function explain(answer, what) {
    const status = Number(answer && (answer.status || (answer.error && answer.error.code)));
    if (LIMIT_CODES.indexOf(status) !== -1) {
      return new LimitError('EA is limiting your account right now. Everything stopped. Take a break before trying again.');
    }
    if (status === HUMAN_CHECK) return new LimitError('EA wants to check that you are a person. Search the transfer market once by hand, then try again.');
    if (status === MARKET_LOCKED) return new LimitError('The transfer market is still locked for your account, so prices cannot be looked up.');
    if (answer && answer.timedOut) return Object.assign(new PlainError(what + ': EA did not answer. Check the challenge before trying again.'), { unclear: true });
    if (status === 409) return new PlainError(what + ': some of these cards are in another squad, or the squad changed.');
    return new PlainError(what + ': EA refused it' + (status ? ' (code ' + status + ')' : '') + '.');
  }

  // ---------------------------------------------------------------- screens

  function isReady() {
    return !!(root.services && root.services.SBC && root.services.Item && root.services.Club
      && root.repositories && root.repositories.Item && isFn(root, 'getAppMain'));
  }

  function controllers() {
    const top = attempt(() => root.getAppMain().getRootViewController(), null);
    const found = [], queue = [top];
    while (queue.length && found.length < 40) {
      const c = queue.shift();
      if (!c || found.indexOf(c) !== -1) continue;
      found.push(c);
      const kids = c.childViewControllers;
      if (c.currentController) queue.push(c.currentController);
      else if (Array.isArray(kids) && kids.length === 1) queue.push(kids[0]);
      queue.push(c.leftController, c.rightController);
    }
    return found;
  }

  // EA's names for what is open, for the problem log.
  const where = () => controllers().map((c) => (c.constructor && c.constructor.name) || '?').filter((n) => !/^(Object|\?|.{1,2})$/.test(n)).join(' > ');

  // EA's page for a Streamlined SBC says so itself when it opens, however deep it sits in other screens.
  let workArea = null;
  function watchWorkArea() {
    const page = attempt(() => root.UTOneClickSBCWorkAreaViewController.prototype, null);
    if (!page || page.__squadHelperSeen || !isFn(page, 'viewDidAppear')) return;
    const appear = page.viewDidAppear;
    page.viewDidAppear = function () { workArea = this; return appear.apply(this, arguments); };
    page.__squadHelperSeen = true;
  }
  const openArea = () => (attempt(() => workArea.getView().getRootElement().offsetParent && workArea.viewModel.getChallenge(), null) ? workArea : null);

  // What the person is looking at: { kind, set, challenge, controller }
  function screen() {
    const area = openArea();
    if (area) return { kind: 'points', challenge: area.viewModel.getChallenge(), set: area.viewModel.getSet(), controller: area };
    const all = controllers();
    for (const c of all) {
      if (c._challenge && c._challenge.squad) return { kind: 'squad', challenge: c._challenge, set: c._set, controller: c };
    }
    for (const c of all) {
      if (c.sbset && isFn(c.sbset, 'getChallenges')) return { kind: 'set', set: c.sbset, controller: c };
    }
    for (const c of all) {
      if (c.viewmodel && isFn(c.viewmodel, 'getMovableItems')) return { kind: 'unassigned', controller: c };
    }
    return { kind: document.querySelector('.ut-sbc-hub-view') ? 'sbcHub' : 'other' };
  }

  // While the person looks at their own transfer market results, the helper must not search over them.
  function onTransferSearch() {
    const kinds = ['UTMarketSearchResultsViewController', 'UTMarketSearchResultsSplitViewController'].map((n) => root[n]).filter((k) => typeof k === 'function');
    return controllers().some((c) => kinds.some((k) => c instanceof k));
  }

  function clubKey() {
    return String(attempt(() => root.services.User.getUser().getSelectedPersona().id, 'default'));
  }

  // The market the signed-in account trades on: 'pc', 'console', or null when EA does not say.
  function homePlatform() {
    const persona = attempt(() => root.services.Authentication.getUtasSession().user.getSelectedPersona(), null)
      || attempt(() => root.services.User.getUser().getSelectedPersona(), null);
    const name = String(attempt(() => persona.platform, attempt(() => persona._platform, ''))).toUpperCase();
    return name === 'PC' ? 'pc' : ['PSN', 'XBL', 'SWI'].indexOf(name) !== -1 ? 'console' : null;
  }

  function goBack() {
    const button = document.querySelector('.ut-navigation-bar-view .ut-navigation-button-control');
    if (!button || !button.getBoundingClientRect().width) return false;
    press(button);
    return true;
  }

  // EA's own buttons listen to pointer and mouse steps, not to click() alone.
  function press(el) {
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', at));
    el.dispatchEvent(new MouseEvent('mousedown', at));
    el.dispatchEvent(new PointerEvent('pointerup', at));
    el.dispatchEvent(new MouseEvent('mouseup', at));
    el.dispatchEvent(new MouseEvent('click', at));
  }

  // ---------------------------------------------------------------- names

  const words = () => root.services.Localization;
  const util = () => root.UTLocalizationUtil;
  const good = (text) => typeof text === 'string' && text && !/^\*|global\.|search\.|item\.|extendedPlayerInfo/.test(text);

  function named(fn, fallback) {
    const text = attempt(fn, '');
    return good(text) ? text : fallback;
  }

  const names = {
    league: (id) => named(() => util().leagueIdToName(id, words()), 'League ' + id),
    club: (id) => named(() => util().teamIdToAbbr15(id, words()), 'Club ' + id),
    nation: (id) => named(() => util().nationIdToName(id, words()), 'Nation ' + id),
    rarity: (id) => (id === 0 ? 'Common' : id === 1 ? 'Rare'
      : named(() => words().localize('item.raretype' + id), 'Special ' + id)),
    rarityGroup: (id) => named(() => words().localize('item.raregroup' + id), 'card group ' + id),
    position: (id) => named(() => util().positionIdToName(id, words()), '?'),
  };

  // ---------------------------------------------------------------- players

  const linkedClub = (id) => attempt(() => root.repositories.TeamConfig.getLinkedTeam(id), id);

  // How much a card adds to chemistry, from EA's own chemistry profiles when they are loaded.
  function chemistryOf(item) {
    const service = root.services.Chemistry;
    if (!attempt(() => service.isFeatureEnabled(), false)) return null;
    return attempt(() => {
      const ids = root.ChemistryProfileId, params = root.ChemistryParamId;
      const special = service.getRarityProfile(item.rareflag);
      let profile = null;
      if (special && item.getBaseRarity() === item.rareflag) profile = special;
      else if (item.isLegend()) profile = special && special.iconOverride ? special : service.getProfileById(ids.ICON);
      else if (item.isLeagueHeroItem()) profile = special && special.heroOverride ? special : service.getProfileById(ids.HERO);
      else profile = special && special.baseOverride ? special : service.getProfileById(ids.BASE);
      if (!profile) return null;
      const amount = (id) => { const rule = profile.getRuleByParamId(id); return rule ? Number(rule.value()) || 0 : 0; };
      const legend = item.isLegend();
      return {
        club: legend || item.isLeagueHeroItem() ? 0 : amount(params.CLUB),
        // An icon's league amount goes to every league instead of one.
        league: legend ? 0 : amount(params.LEAGUE),
        nation: amount(params.NATION),
        everyLeague: legend ? amount(params.LEAGUE) : 0,
        max: !!profile.maxChem || legend || item.isLeagueHeroItem() || attempt(() => item.isSuperChem(), false),
      };
    }, null);
  }

  function nameOf(item) {
    const s = attempt(() => item.getStaticData(), null) || {};
    return s.name || s.knownAs || [s.firstName, s.lastName].filter(Boolean).join(' ') || 'Player';
  }

  const averageOf = (item) => Math.max(0, Number(attempt(() => item.getMarketAverage(), 0)) || 0);
  const isPlayer = (item) => attempt(() => item.isPlayer(), item.type === 'player');

  const isManager = (item) => attempt(() => item.isManager(), item.type === 'manager');

  function toPlayer(item, pile, about) {
    const rare = Number(item.rareflag) || 0;
    const positions = attempt(() => Array.from(item.possiblePositions), []);
    if (!positions.length && item.preferredPosition != null) positions.push(item.preferredPosition);
    const chem = chemistryOf(item);
    const player = {
      id: item.id,
      defId: item.definitionId,
      person: attempt(() => item.databaseId, item.definitionId),
      name: nameOf(item),
      rating: Number(item.rating) || 0,
      rare,
      special: rare > 1,
      groups: Array.isArray(item.groups) ? item.groups.map(Number) : [],
      league: item.leagueId,
      club: linkedClub(item.teamId),
      nation: item.nationId,
      positions,
      tradeable: item.tradable === true,
      firstOwner: item.owners === 1,
      pile,
      legend: attempt(() => item.isLegend(), false),
      hero: attempt(() => item.isLeagueHeroItem(), false),
      average: averageOf(item),
      locked: about.locked.has(String(item.id)),
      inActiveSquad: about.active.has(String(item.id)),
      dupeUnassigned: about.unassigned.has(item.definitionId),
      dupeTransfer: about.transfer.has(item.definitionId),
      item,
    };
    if (chem) player.chem = chem;
    return player;
  }

  // EA's own drawing of a card, with the player's photo, club, league and flag. EA's page loads the
  // pictures itself, so none are kept here. Returns { el, done } or null when EA cannot draw it.
  function cardArt(item, slot) {
    return attempt(() => {
      const view = root.UTItemViewFactory.createLargeItem(item);
      const done = () => attempt(() => view.dealloc());
      try {
        view.init();
        view.supportSecondaryViews = false; // always the front, whatever the person last looked at
        const el = view.getRootElement();
        const pos = slot ? slot.pos : null;
        view.render(item, { generalPosition: pos, inPossiblePosition: pos != null && Array.from(item.possiblePositions || []).indexOf(pos) !== -1 });
        return el ? { el, done } : null;
      } catch (e) {
        done();
        throw e;
      }
    }, null);
  }

  // EA refuses loan cards, concepts and cards inside an evolution.
  function canBeSpent(item) {
    return item && attempt(() => item.isPlayer(), item.type === 'player')
      && !attempt(() => item.isLimitedUse(), false)
      && !item.concept
      && !attempt(() => item.isEnrolledInAcademy(), false);
  }

  function clubItems() {
    const storage = root.ItemPile && root.ItemPile.STORAGE;
    return listOf(itemRepo().club).filter((i) => i && i.type === 'player' && !(storage != null && i.pile === storage));
  }

  async function activeSquadIds() {
    const ids = new Set();
    const answer = await once(attempt(() => root.services.Squad.requestSquadByType('active'), null), 5000, 'active squad');
    const squad = answer && answer.data && answer.data.squad;
    for (const slot of attempt(() => squad.getPlayers(), [])) {
      const item = attempt(() => slot.item, null);
      if (item && item.id) ids.add(String(item.id));
    }
    return ids;
  }

  // Loads the whole club once; later calls only load what is missing.
  async function loadClub(onProgress) {
    const stats = await once(attempt(() => root.services.Club.getStats(), null), 0, 'club size');
    const rows = attempt(() => (stats.response && stats.response.stats) || stats.stats || stats, []);
    const total = Number(attempt(() => rows.find((r) => r.type === 'players').count, 0));
    if (!total || clubItems().length !== total) {
      for (let page = 0; page === 0 || page * PAGE_SIZE < total; page++) {
        const search = new root.UTSearchCriteriaDTO();
        search.type = root.SearchType ? root.SearchType.PLAYER : 'player';
        search.offset = page * PAGE_SIZE;
        search.start = page * PAGE_SIZE;
        search.count = PAGE_SIZE;
        const answer = await once(root.services.Club.search(search), 0, 'club players', { page });
        if (!answer || answer.success === false) throw explain(answer, 'Could not load your club');
        const got = attempt(() => answer.response.items, []);
        if (onProgress) onProgress(Math.min(1, ((page + 1) * PAGE_SIZE) / Math.max(total, 1)));
        if (!got.length) break;
      }
    }
    await once(attempt(() => root.services.Item.requestUnassignedItems(), null), 0, 'unassigned');
    await once(attempt(() => root.services.Item.searchStorageItems(new root.UTSearchCriteriaDTO()), null), 0, 'storage');
  }

  async function players(options) {
    const o = options || {};
    if (!o.cached) await loadClub(o.onProgress);
    const repo = itemRepo();
    const unlisted = (item) => {
      const auction = item._auction || item.auction;
      return !!auction && (auction._tradeState || auction.tradeState) === 'inactive';
    };
    const ids = (list) => new Set(list.map((i) => i.definitionId));
    const about = {
      locked: new Set(o.locked || []),
      active: o.cached ? new Set() : await activeSquadIds(),
      unassigned: ids(listOf(repo.unassigned)),
      transfer: ids(listOf(repo.transfer).filter(unlisted)),
    };
    const from = (list, pile) => list.filter(canBeSpent).map((i) => toPlayer(i, pile, about));
    return {
      club: from(clubItems(), 'club'),
      storage: from(listOf(repo.storage), 'storage'),
      unassigned: from(listOf(repo.unassigned).filter((i) => i.type === 'player'), 'unassigned'),
      transferIds: new Set(listOf(repo.transfer).map((i) => String(i.id))),
      transferDefs: listOf(repo.transfer).map((i) => i.definitionId),
    };
  }

  // ---------------------------------------------------------------- challenges

  function typeName(key) {
    const known = root.SBCEligibilityKey;
    return (known && typeof known[key] === 'string' && known[key]) || 'RULE_' + key;
  }

  function requirement(entry) {
    const pairs = attempt(() => entry.kvPairs._collection, {}) || {};
    const parts = Object.keys(pairs)
      .map((key) => ({ type: typeName(Number(key)), values: [].concat(pairs[key]).map(Number) }))
      .filter((p) => SQUAD_REQUIREMENT_KEYS.indexOf(p.type) === -1);
    const base = { scope: Number(entry.scope), count: Number(entry.count) };
    const linked = (p) => (p.type === 'CLUB_ID' ? { type: p.type, values: p.values.map(linkedClub) } : p);
    if (parts.length > 1) return Object.assign(base, { type: 'COMBINED', values: [], parts: parts.map(linked) });
    return Object.assign(base, parts.length ? linked(parts[0]) : { type: 'EMPTY', values: [] });
  }

  function describe(challenge) {
    const operation = root.SBCEligibilityOperation;
    return {
      id: challenge.id,
      name: challenge.name,
      slots: challenge.squad.getFieldPlayers().map((slot) => ({
        index: slot.index,
        pos: slot.generalPosition,
        brick: attempt(() => slot.isBrick(), false),
        placed: attempt(() => (slot.item.isValid() && slot.item.id ? slot.item : null), null),
      })),
      requirements: (challenge.eligibilityRequirements || []).map(requirement),
      anyOf: challenge.eligibilityOperation === (operation ? operation.OR : 'OR'),
      wholeRating: !attempt(() => root.services.Configuration.checkFeatureEnabled(
        root.UTServerSettingsRepository.KEY.SQUAD_RATING_FLOAT_CALCULATION_ENABLED), true),
    };
  }

  // Leaves a gap between challenge requests, as the original does.
  let lastAction = 0;
  async function takeTurn(gap) {
    // Takes its place in the row at once, so two jobs side by side never ask at the same moment.
    const now = Date.now(), at = Math.max(now, lastAction + (gap || WAIT.betweenSbcActions));
    lastAction = at;
    if (at > now) await sleep(at - now);
  }

  // Asks for something that only gets loaded, up to three times with a longer pause each time. The error is
  // marked `passing` when EA kept refusing with a code that may be about this one SBC only.
  async function load(ask, what, extra, sorry, gap, rest, stopped) {
    for (let tries = 1; ; tries++) {
      await takeTurn(gap);
      const answer = await once(ask(), 0, what, extra);
      if (answer && answer.success) return answer;
      const code = Number(answer && (answer.status || (answer.error && answer.error.code))), passing = PASSING_CODES.includes(code);
      const again = passing || !answer || answer.timedOut || (code >= 500 && code < 600);
      if (!again || tries >= LOAD_TRIES || (stopped && stopped())) throw Object.assign(explain(answer, sorry), { passing, code });
      await sleep(rest * tries);
    }
  }

  async function open(challenge, stopped) {
    if (challenge.squad) return challenge;
    const answer = await load(() => root.services.SBC.loadChallenge(challenge), 'open challenge', { id: challenge.id }, 'Could not open the challenge', WAIT.betweenSbcActions, WAIT.openRetry, stopped);
    if (!challenge.squad && answer.data) challenge.squad = answer.data.squad;
    if (!challenge.squad) throw new PlainError('Could not open the challenge.');
    return challenge;
  }

  async function challengesOf(set, stopped) {
    let list = set.getChallenges();
    if (!list.length) {
      const answer = await load(() => root.services.SBC.requestChallengesForSet(set), 'challenges of a set', { id: set.id, name: set.name }, 'Could not load the challenges', WAIT.betweenSets, WAIT.setRetry, stopped);
      list = set.getChallenges();
      if (!list.length) list = attempt(() => answer.data.challenges, []);
    }
    return list.filter((c) => !attempt(() => c.isCompleted(), false));
  }

  // Streamlined SBCs: cards are handed in for points instead of filling a squad.
  const usesPoints = (o) => Number(o && o.scoreRequirement) > 0 || (o && o.type) === 'ONE_CLICK_CHALLENGE';

  // The SBCs that come back after a while and have one challenge, as the original picks them.
  async function dailies() {
    const service = root.services.SBC;
    const answer = await once(attempt(() => service.requestSets(), null), 10000, 'all SBCs');
    const sets = attempt(() => service.repository.getSets(), null) || attempt(() => answer.data.sets, []);
    if (!sets.length && answer && answer.success === false) throw explain(answer, 'Could not load the SBCs');
    const refresh = root.SBCRepeatabilityMode ? root.SBCRepeatabilityMode.REFRESH : 'REFRESH';
    return sets.filter((s) => s && s.isSingleChallenge === true && (s.repeatabilityMode === 'REFRESH' || s.repeatabilityMode === refresh)
      && !attempt(() => s.hasExpired(), false)).map((set) => ({
      set, id: String(set.id), name: set.name || 'SBC ' + set.id,
      left: Math.max(0, Number(attempt(() => set.getRepeatsRemaining(), (Number(set.repeats) || 0) - (Number(set.timesCompleted) || 0))) || 0),
      everyDay: set.refreshInterval > 0 && set.refreshInterval <= 86400,
      points: usesPoints(set),
    })).sort((a, b) => a.name.localeCompare(b.name));
  }

  // Puts a solved squad on EA's pitch and saves it. Returns EA's own rating, chemistry and verdict.
  async function place(challenge, squad) {
    await open(challenge);
    const team = challenge.squad, changed = [];
    for (const entry of squad) {
      const slot = team.getSlot(entry.slot.index);
      if (!slot) continue;
      team._addItemToSlot(slot, entry.player.item);
      changed.push(slot);
    }
    attempt(() => {
      team._modified = true;
      team.onDataUpdated.notify({ slots: changed, chemistry: team.getChemistry(), rating: team.getRating(), type: team.getType() });
    });
    let answer = null;
    for (let i = 0; i < SAVE_TRIES; i++) {
      if (i) await sleep(WAIT.saveRetry);
      await takeTurn();
      answer = await once(root.services.SBC.saveChallenge(challenge), 0, 'save squad', { id: challenge.id });
      if (answer && answer.success) {
        return { rating: team.getRating(), chemistry: team.getChemistry(), problem: whyNotSubmit(challenge) };
      }
      if (explain(answer, '') instanceof LimitError) break;
    }
    throw explain(answer, 'Could not save the squad');
  }

  // Why a placed squad must not be submitted, or null. The original's checks, with players to buy named first.
  function whyNotSubmit(challenge) {
    if (challenge.status === 'COMPLETED' || attempt(() => challenge.isCompleted(), false)) return 'This challenge is already completed.';
    if (attempt(() => challenge.hasExpired(), false)) return 'This challenge has expired.';
    if (conceptSlots(challenge).length) return 'This squad has players you do not own yet.';
    if (!attempt(() => challenge.canSubmit(), true)) return 'EA says this squad does not complete the challenge.';
    const banned = attempt(() => challenge.hasUntradeableItems()
      && !root.services.Configuration.getFeatureSetting(root.UTServerSettingsRepository.KEY.SBC_ALLOW_UNTRADEABLE), false);
    if (banned) return 'EA does not accept untradeable players right now.';
    return null;
  }

  // The places on the pitch that hold a player the person does not own.
  const conceptSlots = (challenge) => attempt(() => challenge.squad.getSlots(), [])
    .filter((slot) => slot && slot.item && (slot.item.concept || slot.item.dream));

  // EA checks the chemistry version with every squad, so an old one is replaced first.
  async function refreshChemistry() {
    const service = root.services.Chemistry;
    if (!isFn(service, 'resetCustomProfiles') || !isFn(service, 'requestChemistryProfiles')) return;
    service.resetCustomProfiles();
    const answer = await once(service.requestChemistryProfiles(), WAIT.chemistry, 'chemistry rules');
    if (answer && answer.success === false && !answer.timedOut) throw explain(answer, 'Could not load the chemistry rules, so nothing was submitted');
    if (!(attempt(() => root.repositories.Chemistry.version, 0) > 0)) {
      throw new PlainError('The chemistry rules are out of date, so nothing was submitted. Try again.');
    }
  }

  // Hands the placed squad in. One try only: a second one could spend a second squad.
  async function submit(challenge, set) {
    const problem = whyNotSubmit(challenge);
    if (problem) throw new PlainError(problem + ' Nothing was submitted.');
    await takeTurn();
    const skipCheck = attempt(() => root.services.UserSettings.getSBCValidationSkip(), false);
    const chemistryOn = attempt(() => root.services.Chemistry.isFeatureEnabled(), false);
    if (chemistryOn) await refreshChemistry();
    const answer = await once(root.services.SBC.submitChallenge(challenge, set, skipCheck, chemistryOn), WAIT.submit, 'submit squad', { id: challenge.id });
    if (!answer || !answer.success) throw explain(answer, 'Could not submit the squad');
  }

  // A pause before the next squad: longer when the same challenge is done again.
  const restBeforeNext = (sameChallenge, daily) => sleep(sameChallenge ? WAIT.nextRepeat : daily ? WAIT.nextDaily : WAIT.nextChallenge);

  // Counts every submitted challenge, including the ones handed in by hand.
  function watchSubmissions(onSubmitted) {
    const service = root.services.SBC;
    if (service.__squadHelperWatched) return;
    for (const name of ['submitChallenge', 'submitOneClickChallenge']) {
      if (!isFn(service, name)) continue;
      const original = service[name];
      service[name] = function () {
        const answer = original.apply(this, arguments);
        const me = {};
        attempt(() => answer.observe(me, (sender, result) => {
          attempt(() => answer.unobserve(me));
          if (result && result.success) onSubmitted();
        }));
        return answer;
      };
    }
    service.__squadHelperWatched = true;
  }

  // ---------------------------------------------------------------- Streamlined SBCs

  // What a card counts for. EA puts it on the card itself.
  const pointsOf = (item) => Math.max(0, Math.round(Number(item.sbsScore) || Number(item.gradingScore) || 0));

  // Rules about one attribute of a card, by EA's numbers: which attribute (41), its values (40), upper end (42).
  const ATTRIBUTES = { 1: 'rating', 42: 'nationId', 43: 'teamId', 44: 'leagueId', 45: 'rareflag' };
  function plainRules(challenge) {
    const rules = attempt(() => challenge.eligibilityRequirements, []).map((entry) => {
      const pairs = attempt(() => entry.kvPairs._collection, {}), read = (key) => (pairs[key] == null ? [] : [].concat(pairs[key]).map(Number));
      return { field: ATTRIBUTES[read(41)[0]], values: read(40), top: read(42)[0], scope: Number(entry.scope) };
    });
    return rules.every((r) => r.field && r.values.length) ? rules : null;
  }

  function fitsRules(challenge, rules, item) {
    const met = rules.map(({ field, values, top, scope }) => {
      const v = Number(item[field]);
      if (scope === 0) return v >= values[0];
      if (scope === 1) return v <= values[0];
      return scope !== 2 && Number.isFinite(top) ? v >= values[0] && v <= top : values.indexOf(v) !== -1;
    });
    return !met.length || (challenge.eligibilityOperation === 'OR' ? met.some(Boolean) : met.every(Boolean));
  }

  // The person's cards that count for this challenge: [{ player, points }]. Plain rules are read here;
  // for any other EA is asked which cards fit. `all` is what players() gave.
  async function pointCards(challenge, all, busy) {
    const rules = plainRules(challenge), mine = all.club.concat(all.storage);
    const read = (list) => list.map((player) => ({ player, points: pointsOf(player.item) }));
    if (rules) {
      const fit = (list) => read(list.filter((p) => fitsRules(challenge, rules, p.item))), cards = fit(mine), waiting = fit(all.unassigned).filter((x) => x.points);
      const worth = cards.filter((x) => x.points);
      if (worth.length >= cards.length * 0.9 && (worth.length || waiting.length || !cards.length)) return worth.concat(waiting);
    }
    const points = new Map();
    for (const pile of ['CLUB', 'STORAGE']) {
      for (let start = 0; !busy.stopped();) {
        const q = new root.UTSearchCriteriaDTO();
        q.sort = 'asc';
        q.untradeables = attempt(() => root.SearchUntradeables.DEFAULT, '');
        q.sbcChallengeId = challenge.id;
        q.pileSearchType = attempt(() => root.PileSearchType[pile], pile.toLowerCase());
        q.count = POINT_PAGE;
        q.offset = start;
        await takeTurn(POINT_GAP);
        const answer = await once(root.services.Club.search(q), 0, 'cards that count', { id: challenge.id, pile, start });
        if (!answer || answer.success === false) throw explain(answer, 'Could not load the cards for this challenge');
        const items = attempt(() => answer.response.items, []);
        items.forEach((item) => points.set(String(item.id), pointsOf(item)));
        start += items.length;
        busy.say('Loading eligible cards (' + points.size + ')', null);
        if (!items.length || attempt(() => answer.response.retrievedAll, false)) break;
      }
    }
    const waiting = rules ? read(all.unassigned.filter((p) => fitsRules(challenge, rules, p.item))) : [];
    return mine.map((player) => ({ player, points: points.get(String(player.id)) || 0 })).concat(waiting).filter((x) => x.points);
  }

  // Players to buy for points: [{ player, points }]. EA says what a card counts for; where it does not,
  // it is what every card the person owns of the same rating and rarity counts for.
  async function pointConcepts(challenge, all, counted, prices, busy) {
    const rules = plainRules(challenge);
    if (!rules) return [];
    const table = new Map(), kind = (item) => item.rating + '|' + item.rareflag;
    counted.forEach(({ player, points }) => { const k = kind(player.item); table.set(k, table.has(k) && table.get(k) !== points ? 0 : points); });
    const search = {};
    let low = 45, high = 99;
    if (challenge.eligibilityOperation !== 'OR' || rules.length === 1) {
      for (const r of rules) {
        if (r.field === 'rating') {
          if (r.scope !== 1) low = Math.max(low, Math.min.apply(null, r.values));
          if (r.scope === 1) high = Math.min(high, r.values[0]);
        } else if (r.scope === 2) search[{ nationId: 'nation', teamId: 'club', leagueId: 'league', rareflag: 'rarity' }[r.field]] = r.values[0];
      }
    }
    const lows = Array.from(new Set([low, 75, 82, 84])).filter((n) => n >= low && n <= high);
    const owned = new Set(all.club.concat(all.storage, all.unassigned).map((p) => p.defId));
    const found = await concepts(lows.map((n) => Object.assign({ low: n }, search)), { owned, special: false, prices, cancelled: busy.stopped, onProgress: (part) => busy.say('Finding players you could buy', part) });
    return found.filter((p) => fitsRules(challenge, rules, p.item)).map((player) => ({ player, points: pointsOf(player.item) || table.get(kind(player.item)) || 0 })).filter((x) => x.points);
  }

  const inOtherSquad = (id) => attempt(() => root.services.SBC.isItemInSquad(Number(id)), false) === true;

  // How many cards EA takes in one go.
  function pointsLimit() {
    const n = Number(attempt(() => root.services.Configuration.getFeatureSetting(root.UTServerSettingsRepository.KEY.ONE_CLICK_SBC_SUBMIT_LIMIT), 0));
    return n > 1 ? n : Number(attempt(() => root.UTOneClickSBCWorkAreaViewModel.DEFAULT_PAGE_SIZE, 0)) || POINT_BATCH;
  }

  // After no answer, only EA's own count tells whether the cards were taken: true, false, or null for unknown.
  async function wereTaken(challenge, set, before) {
    await sleep(WAIT.saveRetry);
    const service = root.services.SBC;
    const ask = isFn(service.sbcDAO, 'getChallengesForSet') ? service.sbcDAO.getChallengesForSet(set.id) : service.requestChallengesForSet(set);
    const answer = await once(ask, 0, 'progress of a set', { id: set.id });
    const now = attempt(() => (answer.response || answer.data).challenges, []).find((c) => c.id === challenge.id);
    if (!now) return null;
    const again = Number(now.timesCompleted) > before.times;
    if (!again && !(Number(now.submittedScore) > before.score)) return false;
    Object.assign(challenge, { submittedScore: now.submittedScore, timesCompleted: now.timesCompleted, status: now.status });
    return { challengeCompleted: again };
  }

  // Hands cards in for points, as many at a time as EA takes. The same cards are sent again only when
  // EA surely did not take them. Returns { cards, completed, awards }.
  async function submitPoints(challenge, set, ids, onBatch) {
    const service = root.services.SBC, size = pointsLimit(), done = { cards: 0, completed: false, awards: null };
    const stop = (error) => (done.cards ? Object.assign(error, { message: error.message + ' ' + done.cards + ' of ' + ids.length + ' cards were already submitted.' }) : error);
    for (let at = 0; at < ids.length && !done.completed; at += size) {
      const batch = ids.slice(at, at + size).map(Number);
      if (onBatch) onBatch(at, ids.length);
      let start = attempt(() => challenge.hasNotStarted(), challenge.status === 'NOT_STARTED'), data = null;
      for (let tries = 0; !data; tries++) {
        if (start) {
          await takeTurn();
          const opened = await once(service.initiateOneClickChallenge(challenge), 20000, 'start points challenge', { id: challenge.id });
          if (!opened || !opened.success) throw stop(explain(opened, 'Could not start the challenge'));
        }
        start = false;
        const before = { score: Number(challenge.submittedScore) || 0, times: Number(challenge.timesCompleted) || 0 };
        await takeTurn(POINT_BATCH_GAP);
        const answer = await once(service.submitOneClickChallenge(challenge, set, batch), WAIT.submit, 'submit cards for points', { id: challenge.id, count: batch.length });
        if (answer && answer.success) { data = answer.data || {}; break; }
        const clash = attempt(() => answer.data.itemViolations, null);
        if (clash && clash.length) throw stop(new PlainError('Some of these cards are in another SBC squad' + (clash[0].name ? ' (' + clash.map((x) => x.name).join(', ') + ')' : '') + '. Nothing more was submitted.'));
        const problem = explain(answer, 'Could not submit the cards');
        if (problem instanceof LimitError) throw stop(problem);
        if (problem.unclear) {
          const taken = await wereTaken(challenge, set, before);
          if (taken) { attempt(() => service._evictSubmittedItems(batch)); data = taken; break; }
          if (taken === null || tries) throw stop(problem);
        } else if (Number(answer && (answer.status || (answer.error && answer.error.code))) === 403 && !tries) start = true;
        else throw stop(problem);
      }
      done.cards += batch.length;
      // Full points finish it too when EA sends no reward along.
      if (data.challengeCompleted || Number(challenge.submittedScore) >= Number(challenge.scoreRequirement)) Object.assign(done, { completed: true, awards: data });
    }
    attempt(() => itemRepo().setDirty(root.ItemPile.PURCHASED));
    return done;
  }

  // EA's page after cards went in: a fresh list, and the rewards when `awards` is given.
  function refreshArea(awards, set) {
    const area = openArea(), page = root.UTOneClickSBCReviewViewController;
    if (area) {
      attempt(() => { area.viewModel.clearSelection(); area.viewModel.resetCache(); });
      attempt(() => area._updateProgressBar());
      attempt(() => area.viewModel.loadInitialPage(() => attempt(() => area._refreshCurrentPage())));
    }
    if (!awards || !page) return;
    attempt(() => {
      const first = awards.grantedChallengeAwards || [];
      if (!first.length) return page._presentSetRewards(awards, set);
      const popup = page._createRewardsPopup(first), me = {};
      popup.onExit.observe(me, () => { popup.onExit.unobserve(me); attempt(() => page._presentSetRewards(awards, set)); });
      root.gPopupClickShield.setActivePopup(popup);
    });
  }

  // ---------------------------------------------------------------- players to buy

  const itemsIn = (answer) => attempt(() => answer.response.items, null) || attempt(() => answer.data.items, []);
  const conceptPages = new Map(); // pages already loaded, so a second solve asks for less

  // One page of EA's list of every player, lowest rating first.
  async function conceptPage(search, start) {
    const key = JSON.stringify([search, start]);
    if (conceptPages.has(key)) return conceptPages.get(key);
    const q = new root.UTSearchCriteriaDTO();
    q.type = root.SearchType ? root.SearchType.PLAYER : 'player';
    q.sort = 'asc';
    q.count = CONCEPT_PAGE;
    q.offset = start;
    for (const k of ['level', 'league', 'club', 'nation']) if (search[k] != null) q[k] = search[k];
    if (search.rarities) q.rarities = search.rarities;
    await takeTurn();
    const answer = await once(root.services.Item.searchConceptItems(q), WAIT.concepts, 'concept players', { search, start });
    if (!answer || answer.success === false) throw explain(answer, 'Could not load players to buy');
    const page = itemsIn(answer).filter((i) => i && i.definitionId > 0);
    page.forEach((item) => {
      // EA saves a concept player under its definition number.
      item.concept = true;
      if ('dream' in item) item.dream = true;
      if (!item.id) item.id = item.definitionId;
    });
    conceptPages.set(key, page);
    return page;
  }

  // EA's list cannot be asked for a rating, but it is sorted by it: jump ahead, then close in.
  async function conceptsNear(search, low, load) {
    const last = (page) => page[page.length - 1].rating;
    const first = await load(search, 0);
    const sorted = first.every((item, i) => !i || item.rating >= first[i - 1].rating);
    if (first.length < CONCEPT_PAGE) return first.length;
    if (!sorted || last(first) >= low) { await load(search, CONCEPT_PAGE); return first.length; }
    const far = (page) => !page.length || last(page) >= low;
    let below = 0, at = 4;
    while (!far(await load(search, at * CONCEPT_PAGE))) { below = at; at *= 2; }
    while (at - below > 1) {
      const mid = Math.floor((at + below) / 2);
      if (far(await load(search, mid * CONCEPT_PAGE))) at = mid; else below = mid;
    }
    await load(search, (at + 1) * CONCEPT_PAGE);
    return first.length;
  }

  /**
   * Players the person could buy, for each wanted list from the solver.
   * o: { owned: Set of definition ids, special, prices, onProgress, cancelled }
   */
  async function concepts(wanted, o) {
    const found = new Map(), none = { locked: new Set(), active: new Set(), unassigned: new Set(), transfer: new Set() };
    const stop = {};
    let asked = 0;
    const load = async (search, start) => {
      if (asked >= CONCEPT_REQUESTS || (o.cancelled && o.cancelled())) throw stop;
      if (!conceptPages.has(JSON.stringify([search, start]))) asked++;
      if (o.onProgress) o.onProgress(asked / CONCEPT_REQUESTS);
      const page = await conceptPage(search, start);
      page.forEach((item) => found.set(item.definitionId, item));
      return page;
    };
    try {
      for (const w of wanted) {
        const search = { level: w.level, league: w.league, club: w.club, nation: w.nation };
        if (w.rarity != null) search.rarities = [w.rarity];
        const common = !o.special && w.rarity == null && w.level !== 'SP' && Object.assign({}, search, { rarities: [0, 1] });
        if (!common || !await conceptsNear(common, w.low, load)) await conceptsNear(search, w.low, load);
      }
    } catch (e) {
      if (e !== stop) throw e;
    }
    return Array.from(found.values()).filter((item) => !o.owned.has(item.definitionId) && attempt(() => item.isPlayer(), true)).map((item) => {
      const player = toPlayer(item, 'concept', none), seen = o.prices[item.definitionId];
      Object.assign(player, { id: 'buy' + item.definitionId, concept: true, tradeable: true, firstOwner: false });
      if (seen) setPrice(player, seen.price, seen.at);
      return player;
    });
  }

  function setPrice(player, price, at) {
    player.checkedAt = at || Date.now();
    player.market = price;
    player.offMarket = !price;
  }

  const auctionOf = (item) => attempt(() => item.getAuctionData(), null) || item._auction || {};

  // The cheapest Buy Now on EA's transfer market, 0 when nobody sells it. EA shows 21 offers at a
  // time in no order of price, so it asks again below the best one, three times at most.
  // o: { manager, before, hint } - before() runs ahead of every search. hint is the price last seen:
  // asking for no more than that usually settles it in one search.
  async function lowestPrice(defId, o) {
    let best = 0, hint = (o && o.hint) || 0;
    for (let i = 0; i < PRICE_TRIES; i++) {
      const q = new root.UTSearchCriteriaDTO();
      q.type = o && o.manager ? 'staff' : 'player';
      q.defId = [defId];
      q.count = MARKET_PAGE;
      if (best || hint) q.maxBuy = best || hint;
      if (o && o.before) await o.before();
      attempt(() => root.services.Item.clearTransferMarketCache());
      await takeTurn(WAIT.betweenPrices);
      const answer = await once(root.services.Item.searchTransferMarket(q, 1), WAIT.search, 'market search', { def: defId, type: q.type, maxBuy: q.maxBuy || undefined });
      if (!answer || answer.success === false) throw explain(answer, 'Could not look up prices');
      // An answer without a list is not the same as an empty list: never call that sold out.
      if (!Array.isArray(attempt(() => answer.response.items, null) || attempt(() => answer.data.items, null))) throw new PlainError('EA\'s transfer market gave an answer this version cannot read.');
      const items = itemsIn(answer), offers = items.filter((item) => item.definitionId === defId).map(auctionOf)
        .filter((a) => ['closed', 'expired'].indexOf(a.tradeState || a._tradeState) === -1)
        .map((a) => Number(a.buyNowPrice)).filter((n) => n > 0);
      if (offers.length < items.length) root.SquadHelperLog.add('price', 'some answers were not usable offers', { def: defId, answers: items.length, offers: offers.length, cards: Array.from(new Set(items.map((i) => i.definitionId))).slice(0, 5), states: Array.from(new Set(items.map((i) => auctionOf(i).tradeState || auctionOf(i)._tradeState || 'none'))), prices: items.slice(0, 5).map((i) => auctionOf(i).buyNowPrice) });
      const low = offers.length ? Math.min.apply(null, offers) : 0;
      // Nobody at the old price any more: it went up, so ask again without it.
      if (!low && !best && hint) { hint = 0; continue; }
      const same = !low || low === best;
      if (low && (!best || low < best)) best = low;
      if (same || items.length < MARKET_PAGE - 1) break;
    }
    return best;
  }

  // ---------------------------------------------------------------- where cards come from

  // Asking for the objectives makes EA's page renew its list, so never while it shows them.
  const canAskRewards = () => !/Objective|Campaign|Season|HomeHub|Login|License/.test(where());

  // Every special player inside a list of rewards that can only be earned: an SBC, objective or level.
  function earned(node, add, depth) {
    if (!node || typeof node !== 'object' || depth > 7) return;
    if (Array.isArray(node)) return node.forEach((n) => earned(n, add, depth + 1));
    const item = node.item || node.utItem;
    if (item && item.definitionId > 0) {
      if (node.tradable === false && isPlayer(item) && Number(item.rareflag) > 1 && !attempt(() => item.isLimitedUse(), false)) add(item);
      return;
    }
    if (node._collection) return listOf(node).forEach((n) => earned(n, add, depth + 1));
    for (const key of ['awards', 'rewards', 'rewardSets', 'objectives', 'groups', 'levels', 'premiumLevels']) {
      if (node[key]) earned(node[key], add, depth + 1);
    }
  }

  const anyOfThese = (...lists) => lists.map((fn) => Array.from(attempt(fn, []))).find((list) => list.length) || [];
  let sbcSets = []; // as last seen, for their rules

  // [{ def, kind: 'sbc' or 'reward', name, set }] from everything that runs now.
  async function rewardCards() {
    const out = new Map();
    const from = (kind, name, set) => (item) => { if (!out.has(item.definitionId)) out.set(item.definitionId, { def: item.definitionId, kind, name: String(name || ''), set }); };
    const ask = async (service, method, what) => {
      if (!isFn(service, method)) return null;
      await takeTurn();
      const answer = await once(attempt(() => service[method](), null), WAIT.answer, what);
      const refused = answer && answer.success === false ? explain(answer, 'Could not load ' + what) : null;
      if (refused instanceof LimitError) throw refused;
      return answer;
    };
    const sbc = root.services.SBC, goals = root.services.Objectives;
    const answer = await ask(sbc, 'requestSets', 'all SBCs');
    const sets = anyOfThese(() => sbc.repository.getSets(), () => answer.data.sets);
    sbcSets = sets;
    if (!sets.length) throw explain(answer, 'Could not load the SBCs');
    sets.forEach((set) => { const add = from('sbc', set.name, set.id); earned(set, add, 0); attempt(() => set.getChallenges(), []).forEach((c) => earned(c, add, 0)); });
    // The season first: when it is out of date, EA's page empties the objectives too.
    const season = await ask(goals, 'requestActiveCampaign', 'the season');
    const campaign = attempt(() => season.response.campaign, null) || attempt(() => goals.objectivesRepository.getActiveCampaign(), null);
    earned(campaign, from('reward', attempt(() => campaign.title, 'Season')), 0);
    const groups = await ask(goals, 'requestCategories', 'the objectives');
    const categories = anyOfThese(() => goals.objectivesRepository.getCategories(), () => groups.response.categories);
    categories.forEach((category) => listOf(category.groups).forEach((group) => earned(group, from('reward', group.title || category.name), 0)));
    return Array.from(out.values());
  }

  // The rules of every challenge in an SBC, done or not: [{ requirements, anyOf }]. A challenge paid in
  // points is null, an SBC EA no longer has gives null.
  async function setRules(id) {
    const set = anyOfThese(() => root.services.SBC.repository.getSets(), () => sbcSets).find((s) => s.id === id);
    if (!set) return null;
    if (usesPoints(set)) return [null];
    let list = set.getChallenges();
    if (!list.length) {
      await takeTurn();
      const answer = await once(root.services.SBC.requestChallengesForSet(set), 0, 'challenges of a set', { id });
      if (!answer || !answer.success) throw explain(answer, 'Could not load the challenges');
      list = set.getChallenges();
    }
    const operation = root.SBCEligibilityOperation;
    return list.map((c) => (usesPoints(c) ? null : {
      requirements: (c.eligibilityRequirements || []).map(requirement), anyOf: c.eligibilityOperation === (operation ? operation.OR : 'OR'),
    }));
  }

  // Ordinary cards of one rating from the person's club, as samples of what that rating costs.
  function fodder(rating, most) {
    const cards = new Map();
    clubItems().concat(listOf(itemRepo().storage)).forEach((i) => { if (Number(i.rating) === rating && Number(i.rareflag) <= 1 && !i.upgrades) cards.set(i.definitionId, averageOf(i) || Infinity); });
    return Array.from(cards.entries()).sort((a, b) => a[1] - b[1] || a[0] - b[0]).slice(0, most).map((c) => c[0]);
  }

  // ---------------------------------------------------------------- unassigned

  function room(pile) {
    const repo = itemRepo();
    const size = Number(attempt(() => repo.getPileSize(pile), 0));
    if (!size) return Infinity;
    return Math.max(0, size - Number(attempt(() => repo.numItemsInCache(pile), 0)));
  }

  function plan(controller) {
    const vm = controller.viewmodel;
    const spare = vm.getUntradeableDuplicates();
    return {
      club: vm.getMovableItems(),
      transfer: vm.getTradeableDuplicates(),
      storage: spare.filter((i) => i.isPlayer()),
      leftover: spare.filter((i) => !i.isPlayer()),
    };
  }

  // New cards to the club, tradeable duplicates to the transfer list, the rest to SBC storage.
  async function organise(controller) {
    const todo = plan(controller), pile = root.ItemPile, sent = { club: 0, transfer: 0, storage: 0, left: todo.leftover.length };
    const move = async (items, to, key, extra) => {
      const fits = items.slice(0, Math.min(items.length, room(to)));
      sent.left += items.length - fits.length;
      if (!fits.length) return;
      const answer = await once(root.services.Item.move(fits, to, extra),
        Math.min(WAIT.moveMost, WAIT.move + fits.length * WAIT.movePerItem), 'move items', { to: key, count: fits.length });
      if (!answer || !answer.success) throw explain(answer, 'Could not move the items');
      sent[key] = fits.length;
    };
    await move(todo.club, pile.CLUB, 'club');
    await move(todo.transfer, pile.TRANSFER, 'transfer');
    await move(todo.storage, pile.STORAGE, 'storage', true);
    attempt(() => controller.getUnassignedItems(false));
    return sent;
  }

  root.SquadHelperEA = {
    WAIT, LIMIT_CODES, LimitError, isReady, screen, where, clubKey, goBack, press, names, cardArt, players, toPlayer,
    describe, open, challengesOf, dailies, usesPoints, place, submit, whyNotSubmit, restBeforeNext, watchSubmissions, organise, plan,
    concepts, conceptSlots, lowestPrice, setPrice, nameOf, averageOf, isPlayer, isManager, homePlatform, onTransferSearch,
    pointCards, pointConcepts, pointsLimit, inOtherSquad, submitPoints, refreshArea, watchWorkArea, canAskRewards, rewardCards, setRules, fodder,
  };
})(window);
