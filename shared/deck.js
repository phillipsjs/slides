/* deck.js — what every talk shares: starting reveal.js, and tying figures to builds.
 *
 * A figure is a <div class="fig" data-fig="some-id"> on a slide. The talk describes it once:
 *
 *   Deck.figure('some-id', { type: 'scatter', ...options, states: [ {...}, {...}, {...} ] });
 *
 * `states` is the figure's build: states[0] is how it looks when the slide opens, states[1]
 * after the first click on that slide, and so on. Each state only lists what CHANGES, so
 * the figure at click n is states[0..n] merged. Every click on the slide counts (a bullet
 * that appears is a click too), so a figure that should hold still through a click repeats
 * nothing: just give it an empty {} for that click, or stop listing states and it stays put.
 * A click that only advances a figure is <span class="fragment step-only"></span>.
 *
 * Chart types are registered with Deck.chart(name, factory) — see charts.js.
 */
window.Deck = (function () {
  const types = {};
  const specs = {};
  const live = new Map();          // element -> { update(state), step }

  const chart = (name, factory) => { types[name] = factory; };
  const figure = (id, spec) => { specs[id] = spec; };

  /* how many clicks this slide has had */
  function stepOf(section) {
    let max = -1;
    section.querySelectorAll('.fragment.visible').forEach(f => {
      const i = +f.getAttribute('data-fragment-index');
      if (i > max) max = i;
    });
    return max + 1;
  }
  function stateAt(spec, step) {
    const states = spec.states || [{}];
    const out = {};
    for (let i = 0; i <= Math.min(step, states.length - 1); i++) Object.assign(out, states[i]);
    return out;
  }
  function sectionOf(el) { return el.closest('section'); }

  function syncSection(section, arrived) {
    if (!section) return;
    const step = stepOf(section);
    section.querySelectorAll('.fig[data-fig]').forEach(el => {
      const spec = specs[el.dataset.fig];
      if (!spec) { console.warn('no figure spec for', el.dataset.fig); return; }
      let inst = live.get(el);
      if (!inst) {
        if (!el.offsetWidth) return;                       // not laid out yet: build when shown
        const make = types[spec.type];
        if (!make) { console.warn('no chart type', spec.type); return; }
        inst = make(el, spec, { tip: tipFor(section), section });
        inst.step = -1;
        live.set(el, inst);
      }
      if (inst.step !== step) {
        const first = inst.step === -1;
        inst.step = step;
        inst.update(stateAt(spec, step), { first, step });
      } else if (arrived && inst.enter) inst.enter();      // back on a slide whose figure is already in this state
    });
  }

  /* one tooltip per slide, positioned in slide pixels (so it scales with the slide) */
  function tipFor(section) {
    let div = section.querySelector(':scope > .fig-tip');
    if (!div) { div = document.createElement('div'); div.className = 'fig-tip'; section.appendChild(div); }
    return {
      show(evt, html) {
        div.innerHTML = html;
        const r = section.getBoundingClientRect(), k = r.width / 1280;
        let x = (evt.clientX - r.left) / k + 16, y = (evt.clientY - r.top) / k + 16;
        const w = div.offsetWidth, h = div.offsetHeight;
        if (x + w > 1270) x = x - w - 32;
        if (y + h > 710) y = y - h - 32;
        div.style.left = Math.max(4, x) + 'px'; div.style.top = Math.max(4, y) + 'px';
        div.classList.add('on');
      },
      hide() { div.classList.remove('on'); }
    };
  }

  function init(options) {
    const g = new URLSearchParams(location.search).get('g');
    if (g != null) return Promise.resolve(graphPage(g));       // ?g=<figure id>: that graph alone, laid out for a phone
    const deck = Reveal;
    return deck.initialize(Object.assign({
      width: 1280, height: 720, margin: 0, minScale: 0.1, maxScale: 4,
      center: false, hash: true, history: false,
      controls: false, progress: false, slideNumber: false,
      transition: 'none', backgroundTransition: 'none',
      pdfSeparateFragments: false, pdfMaxPagesPerSlide: 1,
      plugins: window.RevealNotes ? [RevealNotes] : []
    }, options || {})).then(() => {
      const all = () => deck.getSlides().forEach(syncSection);
      const here = () => { syncSection(deck.getCurrentSlide()); };
      deck.on('slidechanged', e => { syncSection(e.previousSlide); syncSection(deck.getCurrentSlide(), true); });
      deck.on('fragmentshown', here);
      deck.on('fragmenthidden', here);
      deck.on('overviewshown', all);
      deck.on('pdf-ready', () => setTimeout(all, 50));       // the PDF view shows every build at once
      typing(deck);
      graphLinks(deck);
      // the overview (Esc) scrolls with a trackpad or wheel: reveal lays it out with transforms, so a scroll moves the selection
      let wheelAcc = 0;
      window.addEventListener('wheel', e => {
        if (!deck.isOverview()) return;
        e.preventDefault();
        wheelAcc += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        const STEP = 70, n = Math.trunc(wheelAcc / STEP);            // px of scroll per slide
        if (!n) return;
        wheelAcc -= n * STEP;
        const i = deck.getIndices().h, to = Math.max(0, Math.min(deck.getTotalSlides() - 1, i + n));
        if (to !== i) deck.slide(to, 0);
      }, { passive: false });
      // a control on a slide keeps its own keys: arrows in a menu must not turn the page
      document.querySelectorAll('.fig-ctl').forEach(stopKeys);
      const fontsReady = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
      fontsReady.then(() => { if (/print-pdf/.test(location.search)) all(); else here(); });
      return deck;
    });
  }
  /* Typed text. <span class="fragment typed" id="t1">words</span> is typed in letter by letter on its click;
   * <div class="after-typed" data-after="t1"> appears when that typing is done. Arriving any other way (going
   * back, jumping to the slide, printing) shows the finished state at once. */
  function typing(deck) {
    const timers = new Map(), printing = /print-pdf/.test(location.search);
    const full = el => { if (el.dataset.text == null) el.dataset.text = el.textContent; return el.dataset.text; };
    const after = el => (el.id ? document.querySelectorAll('.after-typed[data-after="' + el.id + '"]') : []);
    const stop = el => { clearInterval(timers.get(el)); timers.delete(el); };
    const settle = el => { stop(el); el.textContent = full(el); const on = printing || el.classList.contains('visible'); after(el).forEach(a => a.classList.toggle('on', on)); };
    const all = () => document.querySelectorAll('.fragment.typed').forEach(settle);
    deck.on('fragmentshown', e => {
      const typed = (e.fragments || [e.fragment]).filter(f => f.classList.contains('typed'));
      all();                                             // anything still typing finishes at once
      typed.forEach(el => {
        const text = full(el); let n = 0; el.textContent = ''; after(el).forEach(a => a.classList.remove('on'));
        timers.set(el, setInterval(() => { el.textContent = text.slice(0, ++n); if (n >= text.length) settle(el); }, +el.dataset.speed || 32));
      });
    });
    deck.on('fragmenthidden', all); deck.on('slidechanged', all); all();
  }
  function stopKeys(el) {
    // …except a clicker's keys (Page Down / Page Up), which always turn the page: a menu left focused must not swallow them
    const clicker = e => e.key === 'PageDown' || e.key === 'PageUp';
    ['keydown', 'keyup', 'keypress'].forEach(t => el.addEventListener(t, e => {
      if (clicker(e)) { if (t === 'keydown') { e.preventDefault(); if (document.activeElement && el.contains(document.activeElement)) document.activeElement.blur(); } return; }
      e.stopPropagation(); }));
    el.addEventListener('change', e => { if (e.target.tagName === 'SELECT') e.target.blur(); });
    el.addEventListener('mouseleave', () => { const a = document.activeElement; if (a && a.tagName === 'SELECT' && el.contains(a)) a.blur(); });   // a menu opened and closed unchanged
  }

  /* ---------- a graph on its own page ------------------------------------------------------------------
   * Every slide with a figure has a small QR code (qr.js, written by ../make-qr.py) that opens
   * index.html?g=<the slide's first figure id>: the same page, but showing only that slide's figures with
   * their menus and switches, sized for the screen it is on. <section data-graph="A title"> names the page;
   * data-graph="off" leaves a slide out; data-qr="x,y" (percent of the slide) moves the code on the slide.
   * On the slide a click on the code (or the Q key) enlarges it for the room to scan. */
  const graphSections = () => Array.from(document.querySelectorAll('.reveal .slides > section'))
    .map((sec, i) => ({ sec, i, figs: Array.from(sec.querySelectorAll('.fig[data-fig]')) }))
    .filter(g => g.figs.length && g.sec.dataset.graph !== 'off')
    .map(g => Object.assign(g, { id: g.figs[0].dataset.fig,
      title: g.sec.dataset.graph || (g.sec.querySelector('h2') ? g.sec.querySelector('h2').textContent.trim() : g.figs[0].dataset.fig) }));

  function graphLinks(deck) {
    const Q = window.GRAPH_QR || {}, base = Q.base || '';
    const close = () => document.querySelectorAll('.graph-qr.big').forEach(a => a.classList.remove('big'));
    graphSections().forEach(g => {
      const q = Q.codes && Q.codes[g.id], a = document.createElement('div');
      a.className = 'graph-qr'; a.title = 'This graph on its own page — click (or press Q) to enlarge the code';
      a.innerHTML = (q ? `<svg viewBox="0 0 ${q.n} ${q.n}" shape-rendering="crispEdges"><rect width="${q.n}" height="${q.n}" fill="#fff"/><path d="${q.d}" fill="#111"/></svg>` : '') +
        `<span class="small">try it</span><span class="large">Explore this graph on your phone<br><a href="?g=${g.id}" target="_blank" rel="noopener">${(base || '').replace(/^https?:\/\//, '')}?g=${g.id}</a></span>`;
      const p = (g.sec.dataset.qr || '').split(',');
      if (p.length === 2) { a.style.left = p[0] + '%'; a.style.top = p[1] + '%'; a.style.right = 'auto'; a.style.bottom = 'auto'; }
      a.addEventListener('click', e => { if (e.target.tagName === 'A') return; const on = a.classList.contains('big'); close(); a.classList.toggle('big', !on); });
      g.sec.appendChild(a);
    });
    deck.addKeyBinding({ keyCode: 81, key: 'Q', description: 'Enlarge the QR code for this slide’s graph' }, () => {
      const a = deck.getCurrentSlide().querySelector('.graph-qr'); if (!a) return; const on = a.classList.contains('big'); close(); a.classList.toggle('big', !on); });
    deck.on('slidechanged', close);
  }

  const PHONE = { scatter: [680, 690], space: [640, 640] };     // chart types that draw well in a phone-shaped box [w, h]
  function graphPage(id) {
    const root = document.documentElement; root.classList.add('graph-page');
    const all = graphSections(), at = all.findIndex(g => g.figs.some(f => f.dataset.fig === id)), G = all[at];
    const talk = document.title.split(' — ')[0];
    const main = document.createElement('main'); main.className = 'gp present';
    const esc = t => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const reveal = document.querySelector('.reveal');
    if (!G) {                                                   // ?g= with no (or an unknown) id: the list of graphs
      main.innerHTML = `<p class="gp-talk"><a href="./">${esc(talk)}</a></p><h1>The graphs in this talk</h1><ul class="gp-list">` +
        all.map(g => `<li><a href="?g=${g.id}">${esc(g.title)}</a></li>`).join('') + '</ul>';
      document.body.insertBefore(main, reveal); reveal.remove(); document.title = 'Graphs — ' + talk; return null;
    }
    document.title = G.title + ' — ' + talk;
    const sec = G.sec, take = sel => Array.from(sec.querySelectorAll(sel));
    const add = (tag, cls, html) => { const d = document.createElement(tag); if (cls) d.className = cls; if (html != null) d.innerHTML = html; main.appendChild(d); return d; };
    add('p', 'gp-talk', `<a href="./#/${G.i}">← ${esc(talk)}</a>`);
    add('h1', '', esc(G.title));
    const bare = el => { el.removeAttribute('style'); return el; };
    const ctl = add('div', 'gp-ctl');
    take('[data-scenario-menu], [data-model-toggle], [data-generation-chips]').forEach(el => ctl.appendChild(bare(el)));
    take('[data-scenario-text]').forEach(el => { bare(el).className = 'gp-text'; main.appendChild(el); });
    const vh = window.innerHeight;
    document.body.insertBefore(main, reveal);
    const vw = main.clientWidth - parseFloat(getComputedStyle(main).paddingLeft) - parseFloat(getComputedStyle(main).paddingRight), narrow = vw < 700;
    let wide = false;
    const stages = G.figs.map(src => {
      const spec = specs[src.dataset.fig] || {}, st = src.style;
      const sw = st.getPropertyValue('--w') ? +st.getPropertyValue('--w') * 12.8 : parseFloat(st.width) || 1100;
      const sh = st.getPropertyValue('--h') ? +st.getPropertyValue('--h') * 7.2 : parseFloat(st.height) || 600;
      let dw, dh, k = 1;
      if (spec.type === 'embed3d' || spec.type === 'space3d') {          // WebGL: drawn at the screen's own size, never scaled
        dw = Math.round(vw); dh = Math.round(narrow ? Math.min(vw * 1.08, vh * 0.66) : Math.min(vh * 0.86, vw * 0.66));
      } else if (narrow && (spec.phone || PHONE[spec.type])) { [dw, dh] = spec.phone || PHONE[spec.type]; k = vw / dw; }   // one panel: redrawn in a tall box
      else {
        dw = Math.round(sw); dh = Math.round(sh); k = Math.min(vw / dw, 1.25);
        if (narrow && k < 0.5) { k = Math.min(0.6, vh * 0.72 / dh); wide = true; }             // too wide for the screen: it scrolls sideways
        else if (dh * k > vh * 0.94) k = Math.max(vh * 0.94 / dh, Math.min(k, 0.6));
      }
      const stage = add('div', 'gp-stage'), box = document.createElement('div'), el = document.createElement('div');
      box.className = 'gp-box'; box.style.width = Math.round(dw * k) + 'px'; box.style.height = Math.round(dh * k) + 'px';
      el.className = 'fig'; el.dataset.fig = src.dataset.fig;
      el.style.cssText = `left:0;top:0;width:${dw}px;height:${dh}px;transform:scale(${k});transform-origin:0 0`;
      box.appendChild(el); stage.appendChild(box);
      return { el, spec };
    });
    if (wide) add('p', 'gp-hint', 'Scroll the graph sideways, or turn your phone on its side.');
    take('[data-embed-paths]').forEach(el => main.appendChild(bare(el)));
    const stepper = add('div', 'gp-steps');
    take('[data-embed-legend]').forEach(el => main.appendChild(bare(el)));
    // the slide's own words about the figure: its caption, and any plain paragraph
    Array.from(sec.querySelectorAll('.abs.tb.fragment p, p.abs')).filter(p => p.textContent.trim().length >= 12 && !p.closest('.fig') && !(p.closest('.fragment') && p.closest('.fragment').querySelector('.fig')))
      .forEach(p => { const c = p.cloneNode(true); c.removeAttribute('style'); c.className = 'gp-note'; main.appendChild(c); });
    const prev = all[at - 1], next = all[at + 1];
    add('p', 'gp-nav', (prev ? `<a href="?g=${prev.id}">‹ ${esc(prev.title)}</a>` : '<span></span>') + '<a href="?g=">All graphs</a>' + (next ? `<a href="?g=${next.id}">${esc(next.title)} ›</a>` : '<span></span>'));
    reveal.remove();

    const tipDiv = add('div', 'fig-tip');
    const tip = {
      show(evt, html) {
        tipDiv.innerHTML = html; const w = tipDiv.offsetWidth, h = tipDiv.offsetHeight, W = window.innerWidth, H = window.innerHeight;
        let x = evt.clientX + 14, y = evt.clientY + 14;
        if (x + w > W - 6) x = Math.max(6, Math.min(W - w - 6, evt.clientX - w - 14));
        if (y + h > H - 6) y = Math.max(6, evt.clientY - h - 14);
        tipDiv.style.left = x + 'px'; tipDiv.style.top = y + 'px'; tipDiv.classList.add('on');
      },
      hide() { tipDiv.classList.remove('on'); }
    };
    document.addEventListener('touchstart', e => { if (!e.target.closest || !e.target.closest('.fig')) tip.hide(); }, { passive: true });
    window.addEventListener('scroll', tip.hide, { passive: true });

    const last = Math.max(0, ...stages.map(s => (s.spec.states || [{}]).length - 1));
    let step = last;
    const draw = () => stages.forEach(s => {
      const make = types[s.spec.type]; if (!make) return;
      if (!s.inst) { s.inst = make(s.el, s.spec, { tip, section: main }); s.at = -1; }
      if (s.at !== step) { const first = s.at === -1; s.at = step; s.inst.update(stateAt(s.spec, step), { first, step }); }
    });
    if (last > 0) {
      stepper.innerHTML = '<button type="button" data-d="-1" aria-label="Previous step">‹</button><span></span><button type="button" data-d="1" aria-label="Next step">›</button>';
      const paint = () => { stepper.querySelector('span').textContent = `Build ${step + 1} of ${last + 1}`;
        stepper.querySelector('[data-d="-1"]').disabled = step === 0; stepper.querySelector('[data-d="1"]').disabled = step === last; };
      stepper.addEventListener('click', e => { const d = +(e.target.dataset && e.target.dataset.d); if (!d) return; step = Math.max(0, Math.min(last, step + d)); paint(); draw(); });
      paint();
    } else stepper.remove();
    const fontsReady = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
    fontsReady.then(() => { draw();
      // a 3-D figure writes a path out over itself: on this page the list goes under the figure instead
      const paths = main.querySelector('[data-embed-paths]');
      stages.forEach(s => {
        s.el.querySelectorAll('.path-list').forEach(l => (paths || s.el.closest('.gp-stage')).after(l));
        // a slider drawn small in the figure's corner becomes a full-size control under it
        s.el.querySelectorAll(':scope > .fig-ctl').forEach(c => { if (c.querySelector('input[type=range]')) { c.removeAttribute('style'); c.classList.add('gp-slider'); s.el.closest('.gp-stage').after(c); } });
      }); });
    // a figure is drawn for the box it was given: a turned phone gets the page again
    let w0 = window.innerWidth, timer = null;
    window.addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(() => { if (Math.abs(window.innerWidth - w0) > 40) location.reload(); }, 250); });
    return null;
  }

  return { chart, figure, init, sectionOf, stopKeys, sync: syncSection };
})();
