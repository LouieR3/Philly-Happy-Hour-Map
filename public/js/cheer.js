// Small rewards (2026-12-24): the pop on a button, a ticking count, a toast, and one bigger moment.
//
// Everything is drawn in its own layer above open dialogs, so a list that rebuilds itself after a save
// cannot wipe it out, and nothing here ever blocks a tap. With reduced motion on, only color and text.
(function () {
  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  // A popover sits in the browser's top layer, above <dialog>. Older browsers fall back to z-index.
  function layer(id, role) {
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement('div');
      el.id = id;
      if ('popover' in el) el.popover = 'manual';
      if (role) el.setAttribute('role', role);
      document.body.append(el);
    }
    try { if (el.matches(':popover-open')) el.hidePopover(); el.showPopover(); } catch { /* fallback: css z-index */ }
    return el;
  }

  function pieces(box, x, y, n, spread, ms) {
    const colors = ['var(--primary)', 'var(--secondary)', 'var(--tertiary)'];
    for (let i = 0; i < n; i++) {
      const bit = document.createElement('i'), angle = (i / n) * Math.PI * 2 + Math.random() * .5, far = spread * (.6 + Math.random() * .5);
      bit.className = 'mk-bit';
      bit.style.cssText = `left:${x}px;top:${y}px;background:${colors[i % colors.length]}`;
      box.append(bit);
      const dx = Math.cos(angle) * far, dy = Math.sin(angle) * far;
      bit.animate([
        { transform: 'translate(-50%,-50%) scale(.4)', opacity: 1 },
        { transform: `translate(calc(-50% + ${dx}px),calc(-50% + ${dy}px)) scale(1) rotate(${angle * 90}deg)`, opacity: 1, offset: .6 },
        { transform: `translate(calc(-50% + ${dx * 1.1}px),calc(-50% + ${dy * 1.1 + spread * .3}px)) scale(.5) rotate(${angle * 160}deg)`, opacity: 0 },
      ], { duration: ms, easing: 'cubic-bezier(.15,.8,.4,1)' }).finished.then(() => bit.remove(), () => bit.remove());
    }
  }

  // A mark was switched on or off. `el` is the button as it is on screen now.
  function pop(el, on = true) {
    if (!el?.isConnected) return;
    if (calm()) { el.animate([{ opacity: .45 }, { opacity: 1 }], 200); return; }
    el.animate(on ? [{ transform: 'scale(1)' }, { transform: 'scale(1.16)', offset: .45 }, { transform: 'scale(1)' }]
      : [{ transform: 'scale(1)' }, { transform: 'scale(.94)' }, { transform: 'scale(1)' }], { duration: on ? 280 : 180, easing: 'ease-out' });
    if (!on) return;
    navigator.vibrate?.(12);                                 // Android only; iPhones ignore it
    const r = el.getBoundingClientRect();
    pieces(layer('mk-layer'), r.left + r.width / 2, r.top + r.height / 2, 8, Math.max(26, r.width * .45), 420);
  }

  // Did not save: a short shake, so "off again" is not mistaken for a mis-tap.
  function nope(el) {
    if (!el?.isConnected || calm()) return;
    el.animate([0, -5, 5, -3, 0].map(x => ({ transform: `translateX(${x}px)` })), 260);
  }

  function count(el, to) {
    const from = Number(el.textContent) || 0;
    if (from === to) return;
    if (calm() || document.hidden) { el.textContent = to; return; }
    const t0 = performance.now(), run = el._run = {};
    (function tick(now) {
      if (el._run !== run) return;
      const k = Math.min(1, Math.max(0, (now - t0) / 350));
      el.textContent = Math.round(from + (to - from) * k);
      if (k < 1) requestAnimationFrame(tick);
    })(t0);
    if (to > from) el.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.3)' }, { transform: 'scale(1)' }], 300);
  }

  // Rating stars fill from the left. `el` is a .stars strip whose width is set by --fill.
  function fill(el, percent) {
    if (!el || calm()) return;
    el.animate([{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], { duration: 120 + percent * 2.6, easing: 'ease-out' });
  }

  let toastTimer;
  function toast(text) {
    const el = layer('mk-toast', 'status');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.classList.remove('show'); setTimeout(() => { if (!el.classList.contains('show')) try { el.hidePopover(); } catch { /* fallback */ } }, 260); }, 2400);
  }

  // A new level, a finished neighborhood, a bar sent in. Goes away by itself.
  let bigTimer;
  function big({ title, text = '', badge = '' }) {
    const box = layer('mk-layer');
    document.getElementById('mk-big')?.remove();
    const card = document.createElement('div');
    card.id = 'mk-big';
    card.setAttribute('role', 'status');
    for (const [cls, value] of [['mk-badge', badge], ['mk-title', title], ['mk-text', text]]) {
      if (!value) continue;
      const line = document.createElement('div');
      line.className = cls; line.textContent = value; card.append(line);
    }
    box.append(card);
    if (!calm()) {
      card.animate([{ transform: 'translateX(-50%) translateY(24px) scale(.9)', opacity: 0 }, { transform: 'translateX(-50%) scale(1.04)', opacity: 1, offset: .6 }, { transform: 'translateX(-50%)', opacity: 1 }], { duration: 420, easing: 'ease-out' });
      const r = card.getBoundingClientRect();
      pieces(box, r.left + r.width / 2, r.top + r.height / 2, 26, Math.min(260, innerWidth * .45), 1000);
      navigator.vibrate?.([12, 50, 18]);
    }
    clearTimeout(bigTimer);
    bigTimer = setTimeout(() => {
      if (calm()) return card.remove();
      card.animate([{ opacity: 1 }, { opacity: 0 }], 220).finished.then(() => card.remove(), () => card.remove());
    }, 3200);
  }

  const gain = g => (g.type === 'complete'
    ? big({ badge: 'Complete', title: `Every bar in ${g.hood}`, text: `All ${g.n} collected.${g.label ? ` ${g.label} for good.` : ''}` })
    : big({ badge: g.label, title: `${g.hood} ${g.label}`, text: `${g.have} of ${g.n} bars collected.` }));

  window.Cheer = { pop, nope, count, fill, toast, big, gain };
})();
