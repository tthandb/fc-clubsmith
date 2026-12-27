// The problem log: what the helper did and what went wrong, kept in this browser until the person
// saves it as a file. It is never sent anywhere. Nothing that identifies the account goes in.
(function (root) {
  'use strict';

  const VERSION = '1.8.1'; // must be the same as in manifest.json
  const KEY = 'squadHelper.log';
  const MOST = 800, KEPT = 3 * 86400000, LONGEST = 1500, SAVE_AFTER = 1000;
  const ROOM = 400000; // characters kept in the browser's storage, which EA's page uses too

  // Where the helper's own scripts are, to tell its errors from the page's.
  const HOME = (/(\S*?)src\/log\.js/.exec((new Error().stack || '').replace(/\(/g, ' ')) || ['', ''])[1];

  // Long numbers are account, card or trade numbers; card definitions have nine digits at most.
  const clean = (text) => String(text).split(HOME || '\u0000').join('')
    .replace(/[^\s"'<>@]+@[^\s"'<>@]+\.[a-z]{2,}/gi, '[e-mail]')
    .replace(/(https?:\/\/[^\s"'?#)]+)[?#][^\s"')]*/g, '$1')
    .replace(/\d{10,}/g, '[number]');

  function words(details) {
    if (details == null) return '';
    let text;
    try {
      text = details instanceof Error ? details.name + ': ' + details.message + '\n' + String(details.stack || '').split('\n').slice(1, 9).join('\n')
        : typeof details === 'string' ? details : JSON.stringify(details);
    } catch (e) {
      text = '[cannot be written down]';
    }
    text = clean(text);
    return text.length > LONGEST ? text.slice(0, LONGEST) + ' ...' : text;
  }

  // One line: { t: time, k: kind, s: text, d: details, n: how often in a row }
  let lines = [], timer = null;
  try {
    const kept = JSON.parse(localStorage.getItem(KEY));
    if (Array.isArray(kept)) lines = kept.filter((l) => l && l.t > Date.now() - KEPT);
  } catch (e) { /* starts empty */ }

  function save() {
    clearTimeout(timer);
    timer = null;
    let text = JSON.stringify(lines);
    while (text.length > ROOM) { lines = lines.slice(Math.ceil(lines.length / 4)); text = JSON.stringify(lines); }
    try {
      localStorage.setItem(KEY, text);
    } catch (e) {
      // The browser's storage is full: the settings and prices matter more than old lines.
      lines = lines.slice(-Math.ceil(lines.length / 4));
      try { localStorage.setItem(KEY, JSON.stringify(lines)); } catch (e2) { /* stays in memory */ }
    }
  }

  function add(kind, text, details) {
    const line = { t: Date.now(), k: kind, s: clean(text), d: words(details) }, last = lines[lines.length - 1];
    if (last && last.k === line.k && last.s === line.s && last.d === line.d) { last.n = (last.n || 1) + 1; last.t = line.t; }
    else lines.push(line);
    if (lines.length > MOST) lines = lines.slice(-MOST);
    if (!timer) timer = setTimeout(save, SAVE_AFTER);
  }

  const two = (n) => String(n).padStart(2, '0');
  const day = (d) => d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
  const clock = (t) => { const d = new Date(t); return day(d) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds()); };
  const line = (l) => clock(l.t) + '  ' + l.k.padEnd(7) + ' ' + l.s + (l.n > 1 ? '  (' + l.n + ' times)' : '') + (l.d ? '  ' + l.d.replace(/\n/g, '\n    ') : '');

  // The whole file. facts: [[title, value or list of values]], how things are right now.
  function report(facts) {
    const now = new Date();
    const head = ['FC Clubsmith ' + VERSION + ', problem log', 'Saved: ' + clock(now) + ' (UTC' + (now.getTimezoneOffset() > 0 ? '-' : '+') + Math.abs(now.getTimezoneOffset() / 60) + ')',
      'Browser: ' + navigator.userAgent, 'Window: ' + innerWidth + ' x ' + innerHeight];
    const state = (facts || []).map(([title, value]) => (Array.isArray(value) ? '\n' + title + ' (' + value.length + ')\n' + value.map((v) => '  ' + words(v)).join('\n') : title + ': ' + words(value)));
    return head.concat(state, '\nWhat happened, oldest first (' + lines.length + ')', lines.map(line)).join('\n') + '\n';
  }

  const fileName = () => { const d = new Date(); return 'fc-clubsmith-log-' + day(d) + '-' + two(d.getHours()) + two(d.getMinutes()) + '.txt'; };
  const recent = (n) => lines.slice(-n).reverse().map((l) => ({ kind: l.k, text: line(l) }));
  const errors = () => lines.filter((l) => l.k === 'error').length;
  function clear() { lines = []; save(); }

  // For an error that is passed on: written down once, even if the listeners below see it again.
  const told = new WeakSet();
  function caught(what, e) {
    if (e && typeof e === 'object') { if (told.has(e)) return; told.add(e); }
    add('error', what, e);
  }

  // A button's work, with its failures written down. Browsers can hide them from the listeners below.
  function guard(fn, what) {
    return function () {
      try {
        const answer = fn.apply(this, arguments);
        if (answer && typeof answer.catch === 'function') answer.catch((e) => caught(what, e));
        return answer;
      } catch (e) {
        caught(what, e);
        throw e;
      }
    };
  }

  // Failures nobody caught, but only the helper's own.
  const mine = (e) => !!HOME && String((e && e.stack) || '').indexOf(HOME + 'src/') !== -1;
  root.addEventListener('error', (event) => { if (mine(event.error)) caught('Not caught', event.error); });
  root.addEventListener('unhandledrejection', (event) => { if (mine(event.reason)) caught('Not caught', event.reason); });
  root.addEventListener('pagehide', save);

  add('start', 'FC Clubsmith ' + VERSION + ' loaded');
  root.SquadHelperLog = { VERSION, add, guard, report, fileName, recent, errors, clear, save };
})(window);
