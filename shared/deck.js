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

  function syncSection(section) {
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
      }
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
      deck.on('slidechanged', e => { syncSection(e.previousSlide); here(); });
      deck.on('fragmentshown', here);
      deck.on('fragmenthidden', here);
      deck.on('overviewshown', all);
      deck.on('pdf-ready', () => setTimeout(all, 50));       // the PDF view shows every build at once
      // a control on a slide keeps its own keys: arrows in a menu must not turn the page
      document.querySelectorAll('.fig-ctl').forEach(stopKeys);
      const fontsReady = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
      fontsReady.then(() => { if (/print-pdf/.test(location.search)) all(); else here(); });
      return deck;
    });
  }
  function stopKeys(el) {
    ['keydown', 'keyup', 'keypress'].forEach(t => el.addEventListener(t, e => e.stopPropagation()));
    el.addEventListener('change', e => { if (e.target.tagName === 'SELECT') e.target.blur(); });
  }

  return { chart, figure, init, sectionOf, stopKeys, sync: syncSection };
})();
