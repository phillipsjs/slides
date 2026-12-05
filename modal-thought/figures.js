/* figures.js — this talk's figures: what each one shows, and how it builds click by click.
 * The chart types live in ../shared/charts.js; the slide markup is index.html.
 * `states[n]` is what changes on click n of that slide (see ../shared/deck.js).
 */
(function () {
  const D = window.TALK_DATA;
  const HEINZ = 1, DANIEL = 13, AHMED = 15;
  const THREE = [HEINZ, DANIEL, AHMED];

  /* ---------- the option space in three dimensions, before it is flattened ---------- */
  Deck.figure('option-space-3d', { type: 'space3d', context: DANIEL });

  /* ---------- 9: value by the order options came to mind ---------- */
  Deck.figure('generation', { type: 'genbox', shape: 'box',     // or 'violin'; trend: true adds the fitted line
    states: [{ caption: 'flattening possibility space a bit…' }, {}, { data: true }] });

  /* ---------- 11–13: what a contextual possibility space looks like ---------- */
  const bare = { type: 'space', frame: false, margin: { l: 34, r: 34, t: 8, b: 46 } };
  /* ---------- the closing slide: ongoing projects, sampled one by one from a possibility space ---------- */
  Deck.figure('futures', { type: 'futures', seed: 23, titleSize: 18, subSize: 14.5, items: [
    { x: 165,  y: 225, title: 'What comes to mind next', sub: ['algorithmic models in finite spaces', '(“name a zoo animal”)'] },
    { x: 480,  y: 195, title: 'Ad hoc categories', sub: ['generating instances of categories', 'made up on the spot'] },
    { x: 795,  y: 225, title: 'Effortful search (fMRI)', sub: ['looking further when what comes', 'to mind is not good enough'] },
    { x: 1110, y: 195, title: 'Across development', sub: ['how open-ended option generation', 'changes as children grow up'] },
    { x: 1040, y: 500, title: 'LLM suggestions shift the space', sub: ['seeing a model’s options changes', 'the modal space, and judgments'] },
    { x: 640,  y: 525, title: 'Generalizing to new contexts', sub: ['an information-theoretic account of', 'carrying options to novel situations'] },
    { x: 225,  y: 505, title: 'Modal alignment in AI', sub: ['do models represent the', 'possibilities people do?'] }],
    states: [{ show: 0 }, { show: 1 }, { show: 2 }, { show: 3 }, { show: 4 }, { show: 5 }, { show: 6 }, { show: 7 }] });
  Deck.figure('valuemap-daniel', { type: 'valuemap', context: DANIEL, states: [{}, { collapse: true }, { grey: true }, { curve: true }] });
  Deck.figure('space-daniel', Object.assign({ context: DANIEL, states: [{}, { hist: true, curve: true }] }, bare));
  Deck.figure('space-heinz',  Object.assign({ context: HEINZ,  states: [{}, { hist: true, curve: true }] }, bare));
  Deck.figure('space-all', { type: 'space', context: 'all', units: true, clipCircle: true, frame: false, xaxis: false,
    margin: { l: 0, r: 0, t: 70, b: 0 }, states: [{ hist: true, curve: true }] });

  /* ---------- 19–23: placing actual actions in the space; modal distance ---------- */
  const panel = { type: 'space', context: DANIEL, yaxis: true, labels: true, selector: true, stripH: 122,
    margin: { l: 62, r: 14, t: 6, b: 50 } };
  const shown = { hist: true, curve: true, labels: true };
  Deck.figure('situate', Object.assign({ states: [{}, { hist: true, curve: true }, { labels: true }] }, panel));
  Deck.figure('situate-all', { type: 'space', context: 'all', y: 'count', bins: 15, light: true, yaxis: true, dots: true, small: true,
    xlabel: 'Disvalue', margin: { l: 50, r: 10, t: 6, b: 34 }, states: [{ hist: true }] });
  Deck.figure('distance-run', Object.assign({ states: [
    Object.assign({ mark: 'run away' }, shown), {},
    { probes: [{ value: 0, y: 64.4, from: 44.4, text: 'recheck his pockets' }] },
    { probes: [{ value: 0, y: 64.4, from: 44.4, text: 'recheck his pockets' }, { value: 53, y: 69.4, from: 41.7, text: 'hand his sister his own ring' }] },
    { probes: [{ value: 0, y: 64.4, from: 44.4, text: 'recheck his pockets' }, { value: 53, y: 69.4, from: 41.7, text: 'hand his sister his own ring' }, { value: 94, y: 74.3, from: 47, accent: true, text: 'panic and alert everyone' }] },
    { shade: true }] }, panel));
  Deck.figure('distance-run-shaded', Object.assign({ states: [Object.assign({ mark: 'run away', shade: true, note: 'value' }, shown)] }, panel));
  Deck.figure('distance-taxi', Object.assign({ states: [Object.assign({ mark: 'call taxi', noline: true }, shown)] }, panel));
  Deck.figure('distance-taxi-shaded', Object.assign({ states: [Object.assign({ mark: 'call taxi', shade: true, note: 'value' }, shown)] }, panel));

  /* ---------- 25–26: modal distance predicts judgments of force ---------- */
  Deck.figure('force-facets', { type: 'facets', kind: 'scatter', contexts: THREE, x: 'modalDistance', y: 'hadTo',
    xdomain: [0.2, 1], ydomain: [-12, 112], ylabel: 'Agreement agent\nwas forced', xlabel: 'Modal distance of actual action',
    states: [{ show: [] }, {}, { show: [DANIEL] }, {}, { show: [HEINZ, DANIEL] }, {}, { show: THREE }] });
  Deck.figure('distance-bars', { type: 'facets', kind: 'bars', contexts: THREE, y: 'modalDistance', color: 'value', tip: ['modalDistance', 'hadTo'],
    ydomain: [0, 1], ylabel: 'Modal distance', xnames: true,
    states: [{ show: [DANIEL] }, {}, {}, { show: [HEINZ, DANIEL] }, {}, { show: THREE }] });
  Deck.figure('force-all', { type: 'scatter', source: 'actions', x: 'modalDistance', y: 'hadTo', xdomain: [0.2, 1], ydomain: [0, 100],
    xlabel: 'Modal distance of actual action', ylabel: 'Agreement agent was forced', yshort: '“had to”', xshort: 'modal distance',
    label: { context: DANIEL, field: 'short', up: ['borrow ring', 'call taxi'] }, rpos: [.06, .9],
    states: [{}, { points: true, fit: true, r: true, labels: true }] });

  /* ---------- 34: the two-stage decision model against real decisions ---------- */
  Deck.figure('decision', { type: 'scatter', source: 'decision', x: 'model', y: 'actual', xdomain: [-0.02, 0.56], ydomain: [-0.02, 0.68],
    xlabel: 'Modeled Decision Likelihood', ylabel: 'Actual Decision Likelihood', xshort: 'model', yshort: 'actual',
    k: 3, kSlider: true, rpos: [.5, .2], states: [{}, { points: true, fit: true, r: true }] });

  /* ---------- 39–42: causal (and moral) judgments ---------- */
  const row = (y, ylabel, color, extra) => Object.assign({ type: 'facets', kind: 'bars', contexts: THREE, y, order: 'modalDistance',
    color, ylabel, margin: { l: 118, r: 8, t: 2, b: 6 }, tip: ['modalDistance', 'cfNecessity', 'necessityStrength'] }, extra);
  Deck.figure('necessity-strength', row('necessityStrength', 'Necessity\nstrength', 'modalDistance',
    { states: [{ show: [] }, {}, {}, {}, { show: [DANIEL] }, {}, {}, { show: [HEINZ, DANIEL] }, {}, {}, { show: THREE }] }));
  Deck.figure('cf-necessity', row('cfNecessity', 'Counterfactual\nnecessity', 'modalDistance',
    { states: [{ show: [] }, {}, { show: [DANIEL] }, {}, {}, {}, { show: [HEINZ, DANIEL] }, {}, {}, { show: THREE }] }));
  Deck.figure('distance-row', row('modalDistance', 'Modal\ndistance', 'value',
    { xnames: true, namesH: 132, ydomain: [0, 1], margin: { l: 118, r: 8, t: 2, b: 6 },
      states: [{ show: [DANIEL] }, {}, {}, {}, {}, { show: [HEINZ, DANIEL] }, {}, {}, { show: THREE }] }));
  Deck.figure('causal-facets', { type: 'facets', kind: 'scatter', contexts: THREE, x: 'necessityStrength', y: 'causal',
    xdomain: [0, 70], ydomain: [-5, 105], ylabel: 'Causal judgment', ybold: true, xlabel: 'Necessity strength', xbold: true,
    states: [{ show: [] }, {}, { show: [DANIEL] }, { show: [DANIEL, AHMED] }, { show: THREE }] });
  Deck.figure('strength-bars', { type: 'facets', kind: 'bars', contexts: THREE, y: 'necessityStrength', order: 'modalDistance',
    color: 'modalDistance', xnames: true, ylabel: 'Necessity strength', tip: ['necessityStrength', 'causal'], states: [{ show: THREE }] });
  const necessity = (y, ylabel, caption, yshort) => ({ type: 'scatter', source: 'actions', x: 'necessityStrength', y,
    xdomain: [0, 90], ydomain: [0, 100], xlabel: 'Necessity strength of the actual action', ylabel, xshort: 'necessity strength', yshort,
    label: y === 'causal' ? { context: DANIEL, field: 'short', up: ['blame maid of honor', 'run away', 'call taxi'] } : null, rpos: [.8, .9],
    states: [{ caption }, { points: true, fit: true, r: true, labels: true }] });
  Deck.figure('causal-all', necessity('causal', 'Agreement that agent caused the outcome',
    'Causal judgments\nbased on domain-general possibility spaces', 'caused'));
  Deck.figure('blame-all', necessity('blame', 'Agreement that the agent should be blamed',
    'Moral judgments\nbased on domain-general possibility spaces', 'blame'));

  /* ---------- numbers quoted in the text come from the data, not from memory ---------- */
  document.querySelectorAll('[data-modal-distance]').forEach(el => {
    const [c, short] = el.dataset.modalDistance.split(':');
    const a = D.actions.find(q => q.context === +c && q.short === short);
    el.textContent = a.modalDistance.toFixed(2).replace(/^0/, '');
  });

  /* ---------- 30–32: the two-stage model of decision-making, drawn as SVG ---------- */
  const NS = 'http://www.w3.org/2000/svg';
  const fills = { blue: 'rgba(0,162,255,.38)', green: 'rgba(97,216,54,.35)', gold: 'rgba(255,200,60,.38)', pink: 'rgba(239,95,167,.34)',
    violet: 'rgba(18,10,227,.34)', moss: 'rgba(58,123,47,.34)', yellow: 'rgba(242,252,83,.5)' };
  document.querySelectorAll('.two-stage').forEach(host => {
    const o = JSON.parse(host.dataset.spec), red = 'var(--diagram-red)';
    const X = p => p * 12.8, Y = p => p * 7.2;
    const parts = [];
    const frag = i => (i == null ? '' : ` class="fragment" data-fragment-index="${i}"`);
    const A = (cx, cy, sub, fill) => `<circle cx="${cx}" cy="${cy}" r="26" fill="${fills[fill]}" stroke="#fff" stroke-width="1.3"/>` +
      `<text x="${cx - (String(sub).length > 1 ? 1 : 3)}" y="${cy + 6}" text-anchor="middle" class="math">A<tspan dy="5" font-size="${String(sub).length > 2 ? 12 : 15}">${sub}</tspan></text>`;
    const label = (x, y, lines, cls = 'lbl') => `<text x="${x}" y="${y}" text-anchor="middle" class="${cls}">` +
      lines.map((s, i) => `<tspan x="${x}" dy="${i ? 25 : 0}">${s}</tspan>`).join('') + '</text>';
    const box = (x, y, w, h) => `<rect x="${X(x)}" y="${Y(y)}" width="${X(w)}" height="${Y(h)}" fill="none" stroke="${red}" stroke-width="3"/>`;
    const arrow = (x1, x2, y) => `<line x1="${X(x1)}" y1="${Y(y)}" x2="${X(x2) - 8}" y2="${Y(y)}" stroke="${red}" stroke-width="3" marker-end="url(#ts-arrow)"/>`;
    const math = (x, y, s) => `<text x="${x}" y="${y}" text-anchor="middle" class="math small">${s}</text>`;
    const cx = o.wide ? X(13.5) : X(10.6), lx = o.wide ? X(1.6) : X(5.4);
    // the four groups, each revealed on the click the slide asks for
    const candidates = o.items.map((it, i) => {
      const cy = Y([35.1, 45.9, 56.9, 67.9, 82.5][i]);
      return `<text x="${lx}" y="${cy + 7}" text-anchor="${o.wide ? 'start' : 'middle'}" class="item">${it}</text>` +
        A(cx, cy, i === 4 ? '1000' : i + 1, ['blue', 'green', 'gold', 'pink', 'violet'][i]);
    }).join('') + `<text x="${cx}" y="${Y(75.2)}" text-anchor="middle" class="lbl">…</text>`;
    parts.push(`<g${frag(o.build.frame)}>${box(1.3, 18.7, 15.5, 69.9)}${label(X(9.05), Y(o.head.length > 2 ? 22.2 : 23.4), o.head)}</g>`);
    parts.push(`<g${frag(o.build.items)}>${candidates}</g>`);
    parts.push(`<g${frag(o.build.construct)}>${arrow(18.1, 35.4, 40.8)}${label(X(27.4), Y(31.2), ['Consideration Set', 'Construction'])}` +
      math(X(26.8), Y(47.6), '<tspan font-style="italic">p</tspan>(<tspan font-style="italic">A<tspan dy="3" font-size="15">i</tspan></tspan><tspan dy="-3"> ∈ </tspan><tspan font-style="italic">CS</tspan>) ∝ <tspan font-style="italic">V̂</tspan>(<tspan font-style="italic">A<tspan dy="3" font-size="15">i</tspan></tspan><tspan dy="-3">)</tspan>') + '</g>');
    parts.push(`<g${frag(o.build.set)}>${box(37.1, 27.4, 22.2, 24.8)}${label(X(48.2), Y(33.2), ['Consideration Set'])}` +
      `<text x="${X(38.1)}" y="${Y(42.3)}" class="math big"><tspan font-style="italic">CS</tspan> = {</text>` +
      A(X(46.9), Y(42.8), 4, 'pink') + A(X(51.3), Y(42.3), 117, 'moss') + A(X(55.7), Y(42.4), 789, 'yellow') +
      `<text x="${X(58.1)}" y="${Y(42.3)}" class="math big">}</text>` + label(X(48.2), Y(49.8), [o.set], 'item') + '</g>');
    parts.push(`<g${frag(o.build.choose)}>${arrow(60.7, 78, 40.8)}${label(X(69.4), Y(33.5), ['Choice'])}` +
      math(X(69.4), Y(47.6), '<tspan font-style="italic">p</tspan>(<tspan font-style="italic">A<tspan dy="3" font-size="15">i</tspan></tspan><tspan dy="-3"> = choice) ∝ </tspan><tspan font-style="italic">V</tspan>(<tspan font-style="italic">A<tspan dy="3" font-size="15">i</tspan></tspan><tspan dy="-3">, </tspan><tspan font-style="italic">C<tspan dy="3" font-size="15">j</tspan></tspan><tspan dy="-3">)</tspan>') + '</g>');
    parts.push(`<g${frag(o.build.chosen)}>${box(79.7, 27.2, 11.9, 24.8)}${label(X(85.6), Y(31.6), ['Chosen', 'Candidate'])}` +
      A(X(85.4), Y(41.4), 4, 'pink') + label(X(85.6), Y(49), [o.chosen], 'item') + '</g>');
    host.innerHTML = `<svg xmlns="${NS}" viewBox="0 0 1280 720" width="1280" height="720">` +
      `<defs><marker id="ts-arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="${red}"/></marker></defs>` +
      parts.join('') + '</svg>';
  });

  Deck.init();
})();
