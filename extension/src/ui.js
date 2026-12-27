// Small building blocks for the helper's windows: elements, dialogs, switches, messages.
(function (root) {
  'use strict';

  function h(tag, props) {
    const el = document.createElement(tag);
    for (const key of Object.keys(props || {})) {
      const v = props[key];
      if (v == null || v === false) continue;
      if (key === 'class') el.className = v;
      else if (key.slice(0, 2) === 'on') el.addEventListener(key.slice(2), root.SquadHelperLog.guard(v, 'A button or switch'));
      else if (key in el && key !== 'list') el[key] = v;
      else el.setAttribute(key, v);
    }
    for (const kid of Array.prototype.slice.call(arguments, 2).flat(3)) {
      if (kid == null || kid === false) continue;
      el.append(kid);
    }
    return el;
  }

  const coins = (n) => Math.round(n).toLocaleString('en-US');

  function button(label, onTap, kind) {
    return h('button', { type: 'button', class: 'sqh-btn' + (kind ? ' sqh-btn-' + kind : ''), onclick: onTap }, label);
  }

  function toggle(label, value, onChange, note) {
    const box = h('input', { type: 'checkbox', checked: value, onchange: () => onChange(box.checked) });
    const el = h('label', { class: 'sqh-toggle' },
      h('span', null, label, note && h('small', null, note)), box, h('i'));
    el.set = (on, off) => { box.checked = on; box.disabled = !!off; el.classList.toggle('sqh-off', !!off); };
    return el;
  }

  function choice(label, options, value, onChange) {
    const row = h('div', { class: 'sqh-choice', role: 'group', 'aria-label': label });
    const paint = (now) => {
      row.replaceChildren.apply(row, options.map((o) => h('button', {
        type: 'button', class: o.value === now ? 'on' : '', 'aria-pressed': String(o.value === now),
        onclick: () => { paint(o.value); onChange(o.value); },
      }, o.label)));
    };
    paint(value);
    return h('div', { class: 'sqh-row' }, h('span', null, label), row);
  }

  function stepper(label, value, min, max, onChange) {
    let now = value;
    const out = h('output', null, String(now));
    const go = (by) => { now = Math.max(min, Math.min(max, now + by)); out.textContent = String(now); onChange(now); };
    const b = (text, by) => h('button', { type: 'button', 'aria-label': (by > 0 ? 'Add ' : 'Take away ') + Math.abs(by), onclick: () => go(by) }, text);
    return h('div', { class: 'sqh-row' }, h('span', null, label),
      h('div', { class: 'sqh-stepper' }, max - min >= 10 && b('-5', -5), b('-1', -1), out, b('+1', 1), max - min >= 10 && b('+5', 5)));
  }

  function range(label, low, high, min, max, onChange) {
    let a = low, b = high;
    const read = (el, back) => { const n = Math.round(Number(el.value)); return Number.isFinite(n) && el.value !== '' ? Math.max(min, Math.min(max, n)) : back; };
    const from = h('input', { type: 'number', min, max, value: a, 'aria-label': label + ' from' });
    const to = h('input', { type: 'number', min, max, value: b, 'aria-label': label + ' to' });
    const save = () => {
      a = read(from, a); b = read(to, b);
      if (a > b) { const t = a; a = b; b = t; }
      from.value = a; to.value = b;
      onChange(a, b);
    };
    from.addEventListener('change', save);
    to.addEventListener('change', save);
    return h('div', { class: 'sqh-row' }, h('span', null, label), h('div', { class: 'sqh-range' }, from, 'to', to));
  }

  // One whole number, with thousands separators once it is typed.
  function number(label, value, min, max, onChange) {
    const box = h('input', { type: 'text', inputMode: 'numeric', value: coins(value), 'aria-label': label });
    let now = value;
    box.addEventListener('change', () => {
      const text = box.value.replace(/[^\d]/g, '');
      now = text ? Math.max(min, Math.min(max, Number(text))) : now;
      box.value = coins(now);
      onChange(now);
    });
    return h('div', { class: 'sqh-row' }, h('span', null, label), h('div', { class: 'sqh-number' }, box));
  }

  const layer = () => {
    let el = document.getElementById('sqh-layer');
    if (!el) { el = h('div', { id: 'sqh-layer' }); document.body.append(el); }
    return el;
  };

  const open = [];

  // A dialog. Returns { close, body, footer }. `onClose(value)` gets what a button passed on.
  function dialog(title, body, buttons, options) {
    const o = options || {};
    root.SquadHelperLog.add('window', title);
    const before = document.activeElement;
    const box = h('section', { class: 'sqh-dialog' + (o.wide ? ' sqh-wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabIndex: -1 });
    const shade = h('div', { class: 'sqh-shade' }, box);
    const me = {
      root: box,
      confirm: null,
      cancel: () => { if (!o.stay) me.close(null); },
      close(value) {
        const at = open.indexOf(me);
        if (at === -1) return;
        open.splice(at, 1);
        shade.remove();
        if (before && before.isConnected && before.focus) before.focus();
        if (o.onClose) o.onClose(value);
      },
    };
    const footer = h('footer', null, (buttons || []).map((b) => {
      const el = button(b.label, () => { if (b.onTap) b.onTap(me); else me.close(b.value); }, b.kind);
      if (b.kind === 'primary') me.confirm = el;
      return el;
    }));
    box.append(h('header', null, h('h2', null, title),
      !o.stay && h('button', { type: 'button', class: 'sqh-x', 'aria-label': 'Close', onclick: () => me.close(null) }, '\u00d7')),
      h('div', { class: 'sqh-body' }, body), footer);
    layer().append(shade);
    open.push(me);
    box.focus();
    return me;
  }

  function ask(title, text, yes, kind) {
    return new Promise((resolve) => {
      dialog(title, h('p', null, text), [
        { label: 'Cancel', value: false },
        { label: yes, value: true, kind: kind || 'primary' },
      ], { onClose: (v) => resolve(v === true) });
    });
  }

  function toast(text, kind) {
    root.SquadHelperLog.add('message', text, kind);
    const el = h('div', { class: 'sqh-toast' + (kind ? ' sqh-' + kind : ''), role: 'status' }, text);
    let box = document.getElementById('sqh-toasts');
    if (!box) { box = h('div', { id: 'sqh-toasts' }); document.body.append(box); }
    box.append(el);
    setTimeout(() => el.remove(), kind === 'bad' ? 9000 : 4500);
  }

  // The "working" window, with a Cancel button when stopping is safe.
  function busy(title, cancellable) {
    let stopped = false;
    const line = h('p', { class: 'sqh-busy-line', role: 'status' }, 'Starting');
    const bar = h('i');
    const box = dialog(title, h('div', null, line, h('div', { class: 'sqh-bar' }, bar)),
      cancellable ? [{ label: 'Cancel', onTap: () => { stopped = true; line.textContent = 'Stopping after this step'; } }] : [],
      { stay: true });
    box.cancel = () => { if (cancellable) stopped = true; };
    return {
      say(text, part) { if (!stopped) line.textContent = text; if (part != null) bar.style.width = Math.round(part * 100) + '%'; },
      stopped: () => stopped,
      done: () => box.close(null),
    };
  }

  const top = () => open[open.length - 1] || null;

  root.SquadHelperUI = { h, coins, button, toggle, choice, stepper, range, number, dialog, ask, toast, busy, top };
})(window);
