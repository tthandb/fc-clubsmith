// Grid (item lists as a grid of cards) and Wide (the full screen width), brought over from the person's
// own FC Touchline. Both are styles in helper.css that a class on the page switches on; the two
// switches in EA's top bar and the ones in Settings set the same saved choice.
(function (root) {
  'use strict';

  const Store = root.SquadHelperStore, UI = root.SquadHelperUI, Log = root.SquadHelperLog;
  const GRID_PAGE = 90; // as many as EA's club search asks for at a time
  const MODES = {
    grid: { key: 'gridMode', label: 'Grid', title: 'Show item lists as a grid of cards' },
    wide: { key: 'wideMode', label: 'Wide', title: 'Use the full screen width' },
  };
  const names = Object.keys(MODES);

  function apply() {
    const s = Store.settings.all();
    for (const name of names) {
      const on = s[MODES[name].key] === true;
      document.documentElement.classList.toggle('sqh-' + name, on);
      document.querySelectorAll('.sqh-modes [data-mode="' + name + '"]').forEach((b) => b.setAttribute('aria-pressed', String(on)));
    }
  }

  function flip(name) {
    const key = MODES[name].key, on = !Store.settings.get(key);
    Store.settings.set({ [key]: on });
    Log.add('layout', MODES[name].label + (on ? ' on' : ' off'));
    apply();
    root.dispatchEvent(new Event('resize')); // EA's page places the pitch and its cards by the window size
  }

  function switches() {
    const stop = (e) => e.stopPropagation(); // the bar listens to these too
    return UI.h('div', { class: 'sqh-modes', role: 'group', 'aria-label': 'Layout' }, names.map((name) => UI.h('button', {
      type: 'button', title: MODES[name].title, 'data-mode': name, onmouseup: stop, ontouchend: stop, onclick: () => flip(name),
    }, MODES[name].label, UI.h('i'))));
  }

  // Every tab of EA's page has its own top bar, built when the tab is first opened.
  function install() {
    let added = false;
    document.querySelectorAll('.ut-navigation-bar-view .view-navbar-currency').forEach((coins) => {
      if (coins.parentElement.querySelector(':scope > .sqh-modes')) return;
      coins.before(switches());
      added = true;
    });
    if (added) apply();
    biggerPages();
  }

  // EA lists the club 20 cards at a time; a grid has room for far more.
  function biggerPages() {
    const view = root.UTClubSearchResultsViewController && root.UTClubSearchResultsViewController.prototype;
    if (!view || view.__squadHelperPages || typeof view.initWithSearchCriteria !== 'function' || typeof root.UTClubViewModel !== 'function') return;
    const start = view.initWithSearchCriteria;
    view.initWithSearchCriteria = function (criteria) {
      try {
        if (criteria && !this.initialized && Store.settings.get('gridMode')) {
          if (!this.clubViewModel) this.clubViewModel = new root.UTClubViewModel([]);
          this.clubViewModel.numItemsPerPage = GRID_PAGE;
        }
      } catch (e) {
        Log.add('error', 'Grid pages', e);
      }
      return start.apply(this, arguments);
    };
    view.__squadHelperPages = true;
  }

  apply();
  root.SquadHelperLayout = { install, apply, flip };
})(window);
