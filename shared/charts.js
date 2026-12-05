/* charts.js — the d3 chart types the talks draw with.
 *
 * Each is registered as Deck.chart(type, (el, spec, api) => ({ update(state) })).
 *   el    the .fig element (already sized, in slide pixels)
 *   spec  the options the talk gave Deck.figure(...)
 *   api   { tip: {show(evt, html), hide()}, section }
 * `update(state)` is called on every build step with the merged state.
 *
 * Colours and fonts come from theme.css (CSS variables), so a figure follows the theme.
 */
(function () {
  const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const T = 320;                                    // ms, the one transition length
  const fmt2 = v => (v == null ? '–' : (Math.abs(v) < 1 ? v.toFixed(2).replace(/^(-?)0\./, '$1.') : v.toFixed(2)));
  const fmt3 = v => v.toFixed(3).replace(/^(-?)0\./, '$1.');
  const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

  /* ggplot's default discrete palette, so context colours match the paper's figures */
  const ctxColor = (i, n = 18) => d3.hcl(15 + 360 * (i - 1) / n, 100, 65).formatHex();

  /* ---------- small statistics ---------- */
  function linreg(pts) {                              // pts: [[x, y], ...]
    const n = pts.length, mx = d3.mean(pts, d => d[0]), my = d3.mean(pts, d => d[1]);
    let sxx = 0, sxy = 0, syy = 0;
    for (const [x, y] of pts) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); syy += (y - my) ** 2; }
    const b = sxy / sxx, a = my - b * mx, r = sxy / Math.sqrt(sxx * syy);
    const s = Math.sqrt(Math.max(0, syy - b * sxy) / Math.max(1, n - 2));
    const df = Math.max(1, n - 2), z = 1.959964;      // t quantile, Cornish–Fisher
    const t = z + (z ** 3 + z) / (4 * df) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df * df);
    return { n, a, b, r, at: x => a + b * x, half: x => t * s * Math.sqrt(1 / n + (x - mx) ** 2 / sxx) };
  }
  function kde(vals, lo, hi, m = 160) {               // R's density(): gaussian, bw.nrd0
    const n = vals.length, sd = d3.deviation(vals), s = vals.slice().sort(d3.ascending);
    const iqr = d3.quantileSorted(s, .75) - d3.quantileSorted(s, .25);
    const bw = 0.9 * Math.min(sd, iqr / 1.34 || sd) * Math.pow(n, -0.2);
    const c = 1 / (n * bw * Math.sqrt(2 * Math.PI));
    return d3.range(m).map(i => {
      const x = lo + (hi - lo) * i / (m - 1);
      let sum = 0; for (let j = 0; j < n; j++) { const u = (x - vals[j]) / bw; sum += Math.exp(-0.5 * u * u); }
      return [x, c * sum];
    });
  }
  function jitter(seed) {                             // repeatable, so a slide looks the same every time
    let a = seed >>> 0;
    return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  function makeSvg(el) {
    const W = el.offsetWidth, H = el.offsetHeight;
    const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('width', W).attr('height', H);
    return { svg, W, H };
  }
  const show = (sel, on, ms = T) => sel.interrupt().transition().duration(ms).style('opacity', on ? 1 : 0)
    .on('end', function () { d3.select(this).style('pointer-events', on ? null : 'none'); });
  function axisText(sel, size) { sel.selectAll('text').attr('font-size', size).attr('fill', css('--chart-text')); sel.selectAll('line,path').attr('stroke', css('--chart-frame')); }
  function control(el, style) {
    const div = d3.select(el).append('div').attr('class', 'fig-ctl').attr('style', style || '');
    Deck.stopKeys(div.node());
    return div;
  }

  /* =====================================================================================
   * space — a contextual possibility space: the generated options for one context (or all),
   * as a histogram + density over "disvalue" (100 − mean of moral/normal/probable ratings),
   * with the six actual actions placed beneath it and modal distance shaded on request.
   *
   * spec:  context (1–18 or 'all'), y: 'density' | 'count', bins, yaxis, frame, labels,
   *        dots (jitter the actual actions under the plot), selector (let the context change),
   *        margin {l,r,t,b}, xlabel, clipCircle
   * state: hist, curve, labels, mark (an action's short label), shade, note ('name'|'value'),
   *        probes [{ value, y, color }]  (a leader from the slide's left edge to a disvalue)
   * ===================================================================================== */
  Deck.chart('space', (el, o, api) => {
    const D = window.TALK_DATA, { svg, W, H } = makeSvg(el);
    const m = Object.assign({ l: o.yaxis ? 62 : 10, r: 10, t: 10, b: o.xaxis === false ? 6 : 46 }, o.margin);
    const stripH = o.labels ? (o.stripH || 74) : (o.dots ? 54 : 0);
    const x0 = m.l, x1 = W - m.r, yTop = m.t, yBase = H - m.b - stripH, yFrame = H - m.b;
    const x = d3.scaleLinear([-5, 105], [x0, x1]);
    const y = d3.scaleLinear().range([yBase, yTop + 6]);
    const mode = o.y || 'density', nb = o.bins || 20;
    let ctx = o.context, state = {}, hover = null, pin = null, model;

    function compute(c) {
      const ids = c === 'all' ? Object.keys(D.possibilities) : [String(c)];
      const rows = [];
      ids.forEach(id => { const p = D.possibilities[id]; p.value.forEach((v, i) => rows.push({ d: 100 - v, text: p.text[i], group: p.group[i], n: p.n[i] })); });
      const vals = rows.map(r => r.d), lo = d3.min(vals), hi = d3.max(vals), w = (hi - lo) / (nb - 1);
      const bins = d3.range(nb).map(i => ({ x0: lo - w / 2 + i * w, x1: lo + w / 2 + i * w, rows: [] }));
      rows.forEach(r => bins[Math.min(nb - 1, Math.max(0, Math.floor((r.d - lo + w / 2) / w)))].rows.push(r));
      bins.forEach(b => { b.v = mode === 'count' ? b.rows.length : b.rows.length / (rows.length * w); });
      const curve = mode === 'density' ? kde(vals, lo, hi) : [];
      const acts = D.actions.filter(a => c === 'all' || a.context === +c)
        .map(a => Object.assign({ d: 100 - a.value, md: d3.mean(vals, v => (v < 100 - a.value ? 1 : 0)) }, a));
      const top = Math.max(d3.max(bins, b => b.v), d3.max(curve, p => p[1]) || 0);
      return { rows, vals, bins, curve, acts, top, lo, hi };
    }

    const defs = svg.append('defs');
    const uid = 'sp' + Math.random().toString(36).slice(2, 8);
    [['a', css('--accent')], ['g', '#b5b5b5']].forEach(([k, c]) => defs.append('marker').attr('id', uid + k)
      .attr('viewBox', '0 0 10 10').attr('refX', 9).attr('refY', 5).attr('markerWidth', 9).attr('markerHeight', 9).attr('orient', 'auto')
      .append('path').attr('d', 'M1,1 L9,5 L1,9').attr('fill', 'none').attr('stroke', c));
    const root = svg.append('g');
    if (o.clipCircle) {
      defs.append('clipPath').attr('id', uid + 'c').append('circle').attr('cx', W / 2).attr('cy', H / 2).attr('r', Math.min(W, H) / 2 - 1);
      root.attr('clip-path', `url(#${uid}c)`);
    }
    if (o.frame !== false && !o.clipCircle)
      svg.append('rect').attr('x', x0).attr('y', yTop).attr('width', x1 - x0).attr('height', yFrame - yTop)
        .attr('fill', 'none').attr('stroke', css('--chart-frame')).attr('pointer-events', 'none');
    const gBars = root.append('g'), gShade = root.append('path').attr('fill', css('--accent')).attr('opacity', 0);
    const gCurve = root.append('path').attr('fill', 'none').attr('stroke', css('--chart-line')).attr('stroke-width', o.clipCircle ? 2.5 : 2);
    const gFill = root.insert('path', () => gCurve.node()).attr('fill', css('--chart-bar')).attr('opacity', 0.55);
    const gLine = root.append('line').attr('stroke', css('--accent')).attr('stroke-dasharray', '2 3').attr('opacity', 0);
    const gNote = svg.append('g').style('opacity', 0), gProbes = svg.append('g');
    const gDots = svg.append('g'), gLabels = svg.append('g'), gHit = root.append('g');
    const gx = svg.append('g').attr('transform', `translate(0,${yFrame})`), gy = svg.append('g').attr('transform', `translate(${x0},0)`);
    if (o.xaxis !== false) {
      gx.call(d3.axisBottom(x).tickValues([0, 25, 50, 75, 100]).tickSize(0).tickPadding(8)).call(axisText, o.small ? 12 : 14).select('.domain').remove();
      svg.append('text').attr('x', (x0 + x1) / 2).attr('y', H - 4).attr('text-anchor', 'middle').attr('font-size', o.small ? 12 : 17)
        .text(o.xlabel || 'Disvalue Score');
    }
    if (o.yaxis) svg.append('text').attr('transform', `translate(16,${(yTop + yBase) / 2}) rotate(-90)`).attr('text-anchor', 'middle')
      .attr('font-size', o.small ? 12 : 17).text(mode === 'count' ? 'Count' : 'Density');

    let sel;
    if (o.selector) {
      sel = control(el, 'right:16px;top:12px;opacity:1').append('select').attr('class', 'label').attr('title', 'Switch scenario');
      D.contexts.forEach(c => sel.append('option').attr('value', c.id).text(c.agent));
      sel.property('value', ctx).on('change', function () { ctx = +this.value; pin = null; hover = null; draw(true); });
    }

    const area = d3.area().x(p => x(p[0])).y0(yBase).y1(p => y(p[1])).curve(d3.curveBasis);
    const line = d3.line().x(p => x(p[0])).y(p => y(p[1])).curve(d3.curveBasis);

    function draw(animate) {
      model = compute(ctx);
      y.domain([0, model.top * 1.04]);
      const t = animate ? T : 0;
      const units = o.units === true || (o.units !== false && model.rows.length <= 1500);      // a dot per option, stacked in its bin (as `valuemap` ends)
      gBars.selectAll('circle').remove();
      if (units) {
        const b0 = model.bins[0], bw = x(b0.x1) - x(b0.x0), perV = mode === 'count' ? 1 : model.rows.length * (b0.x1 - b0.x0);   // options per unit of y
        let C = 2, topV; do { C++; topV = (yBase - yTop - 6) * C * C / (bw * perV); } while (topV < model.top * 1.04);
        const f = Math.min(1.3, topV / (model.top * 1.04));          // whole columns only, so let the rows open up a little to use the height
        y.domain([0, topV / f]);
        const cell = bw / C, pts = [];
        model.bins.forEach(b => b.rows.forEach((r, j) => pts.push([x(b.x0) + (j % C + .5) * cell, yBase - (Math.floor(j / C) + .5) * cell * f, r])));
        model.unitPts = pts; model.unitR = Math.max(.6, cell / 2 - .5);
        gBars.selectAll('rect').remove();
        gBars.selectAll('circle').data(pts).join('circle').attr('cx', q => q[0]).attr('cy', q => q[1]).attr('r', Math.max(.6, cell / 2 - .5))
          .attr('fill', o.light ? css('--chart-bar-light') : '#b5b5b5').attr('stroke', o.light ? css('--chart-frame') : 'none');
      }
      const bars = gBars.selectAll('rect').data(units ? [] : model.bins).join('rect')
        .attr('fill', o.light ? css('--chart-bar-light') : css('--chart-bar')).attr('stroke', o.light ? css('--chart-frame') : 'none');
      bars.transition().duration(t).attr('x', b => x(b.x0)).attr('width', b => x(b.x1) - x(b.x0))
        .attr('y', b => y(b.v)).attr('height', b => yBase - y(b.v));
      gCurve.transition().duration(t).attr('d', line(model.curve));
      gFill.transition().duration(t).attr('d', model.curve.length ? area(model.curve) : null);
      if (o.yaxis) gy.transition().duration(t).call(d3.axisLeft(y).ticks(4).tickSize(0).tickPadding(8)).call(axisText, 12).select('.domain').remove();
      gHit.selectAll('rect').data(model.bins).join('rect').attr('x', b => x(b.x0)).attr('width', b => x(b.x1) - x(b.x0))
        .attr('y', yTop).attr('height', yBase - yTop).attr('fill', 'transparent')
        .on('mousemove', (e, b) => { if (state.hist) api.tip.show(e, binTip(b)); }).on('mouseleave', api.tip.hide);
      layoutLabels();
      render(animate);
    }
    function binTip(b) {
      const lo = Math.max(0, Math.round(b.x0)), hi = Math.min(100, Math.round(b.x1));
      const groups = d3.rollups(b.rows.filter(r => r.group && r.group !== 'other'), v => v.length, r => r.group).sort((a, c) => c[1] - a[1]).slice(0, 4);
      return `<b>${b.rows.length}</b> generated options <span class="k">· disvalue ${lo}–${hi}</span>` +
        (groups.length ? '<ul>' + groups.map(g => `<li>${esc(g[0])} <span class="k">×${g[1]}</span></li>`).join('') + '</ul>' : '');
    }

    function layoutLabels() {
      gLabels.selectAll('*').remove(); gDots.selectAll('*').remove();
      if (o.dots) {
        const rnd = jitter(7);
        gDots.selectAll('circle').data(model.acts).join('circle').attr('cx', a => x(a.d)).attr('cy', () => yBase + 14 + rnd() * (stripH - 24))
          .attr('r', o.small ? 4.2 : 5).attr('fill', '#888').attr('fill-opacity', .35).attr('stroke', '#888').attr('stroke-opacity', .5)
          .on('mousemove', (e, a) => api.tip.show(e, actTip(a))).on('mouseleave', api.tip.hide);
      }
      if (!o.labels) return;
      const rows = [[], [], []], fs = 15.5, pad = 7, h = 25;
      const g = gLabels.selectAll('g').data(model.acts.slice().sort((a, b) => a.d - b.d)).join('g').style('cursor', 'pointer');
      g.append('rect').attr('rx', 2).attr('fill', '#fff');
      g.append('text').attr('font-size', fs).attr('text-anchor', 'middle').attr('dy', '.35em').text(a => clip(a.short, 20));
      g.each(function (a) {
        const w = this.querySelector('text').getComputedTextLength() + pad * 2;
        const cx = Math.min(x1 - w / 2 - 2, Math.max(x0 + w / 2 + 2, x(a.d)));
        const overlap = row => d3.sum(row, q => Math.max(0, (q.w + w) / 2 + 4 - Math.abs(q.cx - cx)));
        const row = [1, 0, 2].reduce((best, r) => (overlap(rows[r]) < overlap(rows[best]) ? r : best), 1);   // middle row first
        rows[row].push({ cx, w });
        a._cx = cx; a._cy = yBase + (stripH > 100 ? stripH * [.26, .52, .78][row] : 14 + row * (h + 3)); a._w = w;
        d3.select(this).attr('transform', `translate(${cx},${a._cy})`);
        d3.select(this).select('rect').attr('x', -w / 2).attr('y', -h / 2).attr('width', w).attr('height', h);
      });
      g.on('mouseenter', (e, a) => { hover = a.short; render(true); api.tip.show(e, actTip(a)); })
        .on('mousemove', (e, a) => api.tip.show(e, actTip(a)))
        .on('mouseleave', () => { hover = null; render(true); api.tip.hide(); })
        .on('click', (e, a) => { pin = pin === a.short ? null : a.short; render(true); });
    }
    function actTip(a) {
      const agent = D.contexts[a.context - 1].agent;
      return `<b>${esc(agent)}: ${esc(a.action)}</b><br><span class="k">disvalue</span> ${(100 - a.value).toFixed(0)}` +
        (a.md != null ? ` &nbsp; <span class="k">modal distance</span> <b>${fmt2(a.md)}</b>` : '');
    }

    function render(animate) {
      const t = animate ? T : 0, acc = css('--accent');
      const live = hover || pin;                            // an action the audience is pointing at wins
      const markName = live || state.mark, shadeOn = live ? true : !!state.shade;
      const a = model.acts.find(q => q.short === markName);
      gBars.transition().duration(t).style('opacity', state.hist ? 1 : 0);
      gCurve.transition().duration(t).style('opacity', state.curve ? 1 : 0);
      gFill.transition().duration(t).style('opacity', state.curve ? .55 : 0);
      gHit.style('pointer-events', state.hist ? null : 'none');
      const lab = !!state.labels;
      gLabels.transition().duration(t).style('opacity', lab ? 1 : 0); gLabels.style('pointer-events', lab ? null : 'none');
      gDots.transition().duration(t).style('opacity', state.hist || !o.dots ? 1 : 0);
      gLabels.selectAll('g').each(function (q) {
        const on = a && q.short === a.short;
        d3.select(this).select('rect').attr('stroke', on ? acc : '#222').attr('stroke-width', on ? 1.4 : 1);
        d3.select(this).select('text').attr('fill', on ? acc : '#111');
      });
      gLine.transition().duration(t).attr('opacity', a && lab && (live || !state.noline) ? .7 : 0);
      if (a) gLine.attr('x1', x(a.d)).attr('x2', x(a.d)).attr('y1', yTop).attr('y2', yBase);
      if (a && shadeOn && model.curve.length) {
        const pts = model.curve.filter(p => p[0] <= a.d);
        const nxt = model.curve.find(p => p[0] > a.d);
        if (nxt && pts.length) { const p = pts[pts.length - 1], f = (a.d - p[0]) / (nxt[0] - p[0]); pts.push([a.d, p[1] + f * (nxt[1] - p[1])]); }
        gShade.attr('d', pts.length > 1 ? area(pts) : null).transition().duration(t).attr('opacity', .28);
      } else gShade.transition().duration(t).attr('opacity', 0);
      // the "Modal distance(…)" callout
      const noteMode = live ? 'value' : state.note;
      gNote.selectAll('*').remove();
      if (a && shadeOn && noteMode) {
        const tx = x(Math.min(62, Math.max(24, a.d * 0.38 + 16))), ty = yTop + (yBase - yTop) * 0.36;
        const ex = x(Math.max(1.5, a.d * 0.55)), ey = y(model.top * 0.07);
        gNote.append('text').attr('x', tx).attr('y', ty - 8).attr('text-anchor', 'middle').attr('font-size', 17).style('fill', acc)
          .text(`Modal distance(${a.short})` + (noteMode === 'value' ? ` = ${fmt2(a.md)}` : ''));
        gNote.append('line').attr('x1', tx).attr('y1', ty).attr('x2', ex).attr('y2', ey).attr('stroke', acc).attr('stroke-opacity', .55)
          .attr('marker-end', `url(#${uid}a)`);
      }
      gNote.transition().duration(t).style('opacity', a && shadeOn && noteMode ? 1 : 0);
      // probes: sample options pointed out from the text at the left of the slide
      const probes = state.probes || [];
      // p.from / p.y are slide percentages. With p.text and a dot per option, the leader runs to THAT option's dot
      const dotOf = p => (p.text && model.unitPts ? model.unitPts.find(q => q[2].text.toLowerCase().includes(p.text.toLowerCase())) : null);
      const ends = probes.map(p => { const q = dotOf(p), sx = p.from * 12.8 - el.offsetLeft, sy = p.y * 7.2 - el.offsetTop;
        if (!q) return { p, sx, sy, ex: x(p.value), ey: sy };
        const L = Math.hypot(q[0] - sx, q[1] - sy), gap = model.unitR + 5; return { p, sx, sy, ex: q[0] - (q[0] - sx) / L * gap, ey: q[1] - (q[1] - sy) / L * gap, q }; });
      gProbes.selectAll('circle').data(ends.filter(e => e.q)).join('circle').attr('cx', e => e.q[0]).attr('cy', e => e.q[1]).attr('r', model.unitR + 2.2)
        .attr('fill', e => (e.p.accent ? acc : '#222')).attr('stroke', '#fff').attr('stroke-width', 1);
      gProbes.selectAll('line').data(ends).join('line').datum(e => Object.assign({}, e.p, e))
        .attr('x1', p => p.sx).attr('x2', p => p.ex).attr('y1', p => p.sy).attr('y2', p => p.ey)
        .attr('stroke', p => (p.accent ? acc : '#b5b5b5')).attr('stroke-width', 1).attr('marker-end', p => `url(#${uid}${p.accent ? 'a' : 'g'})`);
    }

    draw(false);
    return {
      update(s, info) {
        state = s; hover = null; if (!info.first) pin = null;
        if (sel && o.context !== ctx && info.first) sel.property('value', ctx);
        render(!info.first);
      }
    };
  });

  /* =====================================================================================
   * scatter — one point per item, coloured by context, with the least-squares line, its
   * 95 % band and r. Hover a point for what it is; hover / click a context to isolate it.
   *
   * spec:  source: 'actions' | 'decision', x, y (field names), xlabel, ylabel, xdomain, ydomain,
   *        label: { context, field }  (name these points on the plot), legend, rpos [x, y] in 0–1,
   *        kSlider (decision only: choose the consideration-set size)
   * state: points, fit, r, labels, caption (text centred on the empty panel)
   * ===================================================================================== */
  Deck.chart('scatter', (el, o, api) => {
    const D = window.TALK_DATA, { svg, W, H } = makeSvg(el);
    const legendW = o.legend === false ? 0 : 132;
    const m = Object.assign({ l: 82, r: 14 + legendW, t: 12, b: 62 }, o.margin);
    const x0 = m.l, x1 = W - m.r, y0 = H - m.b, y1 = m.t;
    let k = o.k || 3, focus = null, lock = null, state = {};
    const rowsAll = () => (o.source === 'decision' ? D.decision.filter(d => d.k === k) : D.actions)
      .filter(d => d[o.x] != null && d[o.y] != null);
    let rows = rowsAll();
    const x = d3.scaleLinear(o.xdomain || d3.extent(rows, d => d[o.x]), [x0, x1]).nice();
    const y = d3.scaleLinear(o.ydomain || d3.extent(rows, d => d[o.y]), [y0, y1]).nice();
    if (o.xdomain) x.domain(o.xdomain); if (o.ydomain) y.domain(o.ydomain);

    svg.append('rect').attr('x', x0).attr('y', y1).attr('width', x1 - x0).attr('height', y0 - y1).attr('fill', 'none').attr('stroke', css('--chart-frame'));
    svg.append('g').attr('transform', `translate(0,${y0})`).call(d3.axisBottom(x).ticks(5).tickSize(0).tickPadding(8)).call(axisText, 16).select('.domain').remove();
    svg.append('g').attr('transform', `translate(${x0},0)`).call(d3.axisLeft(y).ticks(5).tickSize(0).tickPadding(8)).call(axisText, 16).select('.domain').remove();
    svg.append('text').attr('x', (x0 + x1) / 2).attr('y', H - 10).attr('text-anchor', 'middle').attr('font-size', 22).text(o.xlabel);
    svg.append('text').attr('transform', `translate(24,${(y0 + y1) / 2}) rotate(-90)`).attr('text-anchor', 'middle').attr('font-size', 22).text(o.ylabel);
    svg.append('defs').append('clipPath').attr('id', 'c' + (o.x + o.y + W)).append('rect').attr('x', x0).attr('y', y1).attr('width', x1 - x0).attr('height', y0 - y1);
    const plot = svg.append('g').attr('clip-path', `url(#c${o.x + o.y + W})`);
    const band = plot.append('path').attr('fill', css('--chart-band')).attr('opacity', 0);
    const fit = plot.append('line').attr('stroke', css('--chart-fit')).attr('stroke-width', 2.2).attr('opacity', 0);
    const gPts = plot.append('g'), gLab = svg.append('g').style('opacity', 0);
    const rText = svg.append('text').attr('font-size', 26).attr('font-style', 'italic').style('fill', '#000').style('opacity', 0)
      .attr('x', x0 + (x1 - x0) * (o.rpos ? o.rpos[0] : .08)).attr('y', y1 + (y0 - y1) * (o.rpos ? o.rpos[1] : .9));
    const cap = svg.append('text').attr('x', (x0 + x1) / 2).attr('y', (y0 + y1) / 2).attr('text-anchor', 'middle').attr('font-size', 24).style('fill', '#000');

    const agent = c => D.contexts[c - 1].agent;
    function tipHtml(d) {
      const what = o.source === 'decision' ? d.group : d.action;
      return `<b>${esc(agent(d.context))}</b>: ${esc(what)}<br><span class="k">${esc(o.xshort || o.xlabel)}</span> ${fmt2(d[o.x])}` +
        `<br><span class="k">${esc(o.yshort || o.ylabel)}</span> ${fmt2(d[o.y])}`;
    }
    let gLeg;
    if (legendW) {
      gLeg = svg.append('g').attr('transform', `translate(${x1 + 18},${y1 + 6})`);
      gLeg.append('text').attr('font-size', 15).attr('y', 6).text('context');
      const it = gLeg.selectAll('g').data(D.contexts).join('g').attr('transform', (c, i) => `translate(0,${24 + i * ((y0 - y1 - 40) / 18)})`).style('cursor', 'pointer');
      it.append('rect').attr('x', -6).attr('y', -10).attr('width', legendW).attr('height', 20).attr('fill', 'transparent');
      it.append('circle').attr('r', 4.5).attr('fill', c => ctxColor(c.id));
      it.append('text').attr('x', 12).attr('dy', '.35em').attr('font-size', 14.5).text(c => `${c.id}  ${c.agent}`);
      it.on('mouseenter', (e, c) => { focus = c.id; paint(); }).on('mouseleave', () => { focus = null; paint(); })
        .on('click', (e, c) => { lock = lock === c.id ? null : c.id; paint(); });
    }
    if (o.kSlider) {
      const c = control(el, `right:6px;bottom:6px;`);
      const lab = c.append('span').text(`consideration set k = ${k}`);
      c.append('input').attr('type', 'range').attr('min', 1).attr('max', 10).attr('value', k)
        .on('input', function () { k = +this.value; lab.text(`consideration set k = ${k}`); rows = rowsAll(); place(true); paint(); });
    }

    function place(animate) {
      const key = d => (o.source === 'decision' ? d.context + '|' + d.group : d.context + '|' + d.k);
      gPts.selectAll('circle').data(rows, key).join(
        en => en.append('circle').attr('r', 4.6).attr('cx', d => x(d[o.x])).attr('cy', d => y(d[o.y])).attr('fill', d => ctxColor(d.context))
          .on('mousemove', (e, d) => api.tip.show(e, tipHtml(d))).on('mouseleave', api.tip.hide))
        .transition().duration(animate ? T : 0).attr('cx', d => x(d[o.x])).attr('cy', d => y(d[o.y]));
      gLab.selectAll('*').remove();
      if (o.label) {
        const named = rows.filter(d => d.context === o.label.context);
        const g = gLab.selectAll('g').data(named).join('g');
        // each name goes where it covers the fewest points and no other name
        const placed = [], pts = rows.map(d => [x(d[o.x]), y(d[o.y])]), hh = 24;
        const dirs = [[1, -1], [-1, -1], [1, 1], [-1, 1], [0, -1.5], [0, 1.5], [1.7, -.3], [-1.7, -.3], [1.4, -2], [-1.4, -2], [1.4, 2], [-1.4, 2]];
        g.each(function (d) {
          const px = x(d[o.x]), py = y(d[o.y]), gg = d3.select(this);
          const tx = gg.append('text').attr('font-size', 16).attr('text-anchor', 'middle').attr('dy', '.35em').style('fill', '#000').text(d[o.label.field]);
          const w = tx.node().getComputedTextLength() + 12;
          let best = null;
          dirs.forEach(([dx, dy], i) => {
            const cx = px + dx * (w / 2 + 14), cy = py + dy * 30, r = [cx - w / 2, cy - hh / 2, cx + w / 2, cy + hh / 2];
            const out = r[0] < x0 + 2 || r[2] > x1 - 2 || r[1] < y1 + 2 || r[3] > y0 - 2;
            const hit = placed.some(q => r[0] < q[2] + 4 && r[2] > q[0] - 4 && r[1] < q[3] + 4 && r[3] > q[1] - 4);
            const cover = pts.filter(p => p[0] > r[0] - 4 && p[0] < r[2] + 4 && p[1] > r[1] - 4 && p[1] < r[3] + 4).length;
            const score = (out ? 1e4 : 0) + (hit ? 1e3 : 0) + cover * 10 + i;
            if (!best || score < best.score) best = { score, cx, cy, r };
          });
          placed.push(best.r);
          gg.insert('line', 'text').attr('x1', px).attr('y1', py).attr('x2', best.cx).attr('y2', best.cy).attr('stroke', '#222');
          gg.insert('rect', 'text').attr('x', best.r[0]).attr('y', best.r[1]).attr('width', w).attr('height', hh).attr('fill', '#fff').attr('stroke', '#222').attr('rx', 2);
          tx.attr('x', best.cx).attr('y', best.cy);
        });
      }
    }
    function paint(animate) {
      const sel = lock || focus, t = animate ? T : 120;
      const sub = sel ? rows.filter(d => d.context === sel) : rows;
      gPts.selectAll('circle').transition().duration(t)
        .style('opacity', d => (!state.points ? 0 : sel && d.context !== sel ? .1 : 1)).attr('r', d => (sel && d.context === sel ? 6.5 : 4.6));
      gPts.style('pointer-events', state.points ? null : 'none');
      if (gLeg) gLeg.selectAll('g').style('opacity', c => (sel && c.id !== sel ? .35 : 1)).select('text').attr('font-weight', c => (c.id === lock ? 700 : 400));
      const ok = sub.length > 2, L = ok ? linreg(sub.map(d => [d[o.x], d[o.y]])) : null;
      const showFit = state.fit && ok;
      if (ok) {
        const [a, b] = sel ? d3.extent(sub, d => d[o.x]) : d3.extent(rows, d => d[o.x]);
        const xs = d3.range(41).map(i => a + (b - a) * i / 40);
        // named transitions: the shape and the fade run side by side (unnamed, the fade cancelled the shape
        // and the line was left with no coordinates)
        band.transition('shape').duration(t).attr('d', d3.area().x(v => x(v)).y0(v => y(L.at(v) - L.half(v))).y1(v => y(L.at(v) + L.half(v)))(xs));
        fit.transition('shape').duration(t).attr('x1', x(a)).attr('y1', y(L.at(a))).attr('x2', x(b)).attr('y2', y(L.at(b)));
        rText.text(`r = ${fmt3(L.r)}` + (sel ? `  (${agent(sel)})` : ''));
      }
      band.transition('fade').duration(t).attr('opacity', showFit ? .75 : 0);
      fit.transition('fade').duration(t).attr('opacity', showFit ? 1 : 0);
      rText.transition().duration(t).style('opacity', state.r && ok ? 1 : 0);
      gLab.transition().duration(t).style('opacity', state.points && state.labels && !sel ? 1 : 0);
      cap.selectAll('tspan').remove();
      (state.caption && !state.points ? state.caption.split('\n') : []).forEach((s, i, all) =>
        cap.append('tspan').attr('x', (x0 + x1) / 2).attr('dy', i ? '1.25em' : `${-(all.length - 1) * .6}em`).text(s));
    }
    place(false);
    return { update(s, info) { state = s; if (!info.first) lock = null; paint(!info.first); } };
  });

  /* =====================================================================================
   * facets — one row of small panels, one per context: either bars (one per actual action)
   * or a scatter with its own fitted line. Panels are revealed context by context.
   * Hovering an action lights the same action in every facet figure on the slide.
   *
   * spec:  contexts [ids], kind: 'bars' | 'scatter', y, x (scatter), order (bars: sort key),
   *        color (bars: field mapped dark→light), ylabel, xlabel, ydomain, xdomain,
   *        xnames (bars: write the action names under the bars), strips (default true)
   * state: show [context ids whose data is visible]
   * ===================================================================================== */
  Deck.chart('facets', (el, o, api) => {
    const D = window.TALK_DATA, { svg, W, H } = makeSvg(el);
    const namesH = o.xnames ? (o.namesH || 150) : 0, strip = o.strips === false ? 0 : 22;
    const m = Object.assign({ l: 64, r: 8, t: 4, b: o.kind === 'scatter' ? 46 : 8 }, o.margin);
    m.b += namesH;                                          // the action names hang below the bars
    const n = o.contexts.length, gap = 6, pw = (W - m.l - m.r - gap * (n - 1)) / n;
    const yTop = m.t + strip, yBot = H - m.b;
    const all = D.actions.filter(a => o.contexts.includes(a.context) && a[o.y] != null && (o.kind !== 'scatter' || a[o.x] != null));
    const y = d3.scaleLinear(o.ydomain || [0, d3.max(all, a => a[o.y])], [yBot, yTop + 6]); if (!o.ydomain) y.nice();
    const col = o.color ? d3.scaleLinear(d3.extent(all, a => a[o.color]), o.colorFlip ? [css('--chart-high'), css('--chart-low')] : [css('--chart-low'), css('--chart-high')]) : null;
    const x = o.kind === 'scatter' ? d3.scaleLinear(o.xdomain || d3.extent(all, a => a[o.x]), [10, pw - 10]) : null;
    let state = {};

    svg.append('g').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSize(0).tickPadding(6)).call(axisText, 12).select('.domain').remove();
    if (o.ylabel) {
      const lines = o.ylabel.split('\n');
      const tx = svg.append('text').attr('transform', `translate(${m.l - 46 - (lines.length - 1) * 20},${(yTop + yBot) / 2}) rotate(-90)`).attr('text-anchor', 'middle')
        .attr('font-size', o.ysize || 18).attr('font-weight', o.ybold ? 700 : 400);
      lines.forEach((s, i) => tx.append('tspan').attr('x', 0).attr('dy', i ? '1.15em' : 0).text(s));
    }
    if (o.xlabel) svg.append('text').attr('x', m.l + (W - m.l - m.r) / 2).attr('y', H - 6).attr('text-anchor', 'middle').attr('font-size', 18)
      .attr('font-weight', o.xbold ? 700 : 400).text(o.xlabel);

    const panels = svg.selectAll('g.panel').data(o.contexts).join('g').attr('class', 'panel')
      .attr('transform', (c, i) => `translate(${m.l + i * (pw + gap)},0)`);
    if (strip) {
      panels.append('rect').attr('y', m.t).attr('width', pw).attr('height', strip).attr('fill', '#d9d9d9').attr('stroke', css('--chart-frame'));
      panels.append('text').attr('x', pw / 2).attr('y', m.t + strip / 2).attr('dy', '.35em').attr('text-anchor', 'middle').attr('font-size', 14.5).text(c => D.contexts[c - 1].agent);
    }
    panels.append('rect').attr('y', yTop).attr('width', pw).attr('height', yBot - yTop).attr('fill', 'none').attr('stroke', css('--chart-frame'));
    const inner = panels.append('g').attr('class', 'inner').style('opacity', 0);

    // the hover names only what this figure's study measured: spec `tip` (field names), else its own axes
    const TIPNAME = { modalDistance: 'modal distance', hadTo: '“had to”', cfNecessity: 'counterfactual necessity', necessityStrength: 'necessity strength', causal: 'caused', blame: 'blame', value: 'value' };
    const tipFields = o.tip || [...new Set([o.x, o.y].filter(Boolean))];
    const tipHtml = a => `<b>${esc(D.contexts[a.context - 1].agent)}</b>: ${esc(a.action)}` +
      tipFields.filter(f => a[f] != null).map(f => `<br><span class="k">${TIPNAME[f] || f}</span> ${f === 'modalDistance' ? fmt2(a[f]) : (+a[f]).toFixed(0)}`).join('');
    const say = a => api.section.dispatchEvent(new CustomEvent('fig-hover', { detail: a ? { context: a.context, k: a.k } : null }));

    inner.each(function (c) {
      const g = d3.select(this), rows = all.filter(a => a.context === c);
      if (o.kind === 'scatter') {
        if (rows.length > 2) {
          const L = linreg(rows.map(a => [a[o.x], a[o.y]])), [a0, b0] = d3.extent(rows, a => a[o.x]);
          const xs = d3.range(21).map(i => a0 + (b0 - a0) * i / 20);
          g.append('path').attr('fill', css('--chart-band')).attr('opacity', .75)
            .attr('d', d3.area().x(v => x(v)).y0(v => Math.min(yBot, y(L.at(v) - L.half(v)))).y1(v => Math.max(yTop, y(L.at(v) + L.half(v))))(xs));
          g.append('line').attr('stroke', css('--chart-fit')).attr('stroke-width', 2).attr('x1', x(a0)).attr('y1', y(L.at(a0))).attr('x2', x(b0)).attr('y2', y(L.at(b0)));
        }
        g.selectAll('circle').data(rows).join('circle').attr('class', 'mark').attr('cx', a => x(a[o.x])).attr('cy', a => y(a[o.y])).attr('r', 5).attr('fill', ctxColor(c));
        g.append('g').attr('transform', `translate(0,${yBot})`).call(d3.axisBottom(x).ticks(4).tickSize(0).tickPadding(6)).call(axisText, 12).select('.domain').remove();
      } else {
        const ord = rows.slice().sort((a, b) => a[o.order || o.y] - b[o.order || o.y]);
        const xb = d3.scaleBand(ord.map(a => a.k), [6, pw - 6]).padding(0.06);
        g.selectAll('rect').data(ord).join('rect').attr('class', 'mark').attr('x', a => xb(a.k)).attr('width', xb.bandwidth())
          .attr('y', a => y(a[o.y])).attr('height', a => yBot - y(a[o.y])).attr('fill', a => (col ? col(a[o.color]) : css('--chart-bar')));
        if (o.xnames) g.selectAll('text.nm').data(ord).join('text').attr('class', 'nm').attr('font-size', 12.5).attr('text-anchor', 'end')
          .attr('transform', a => `translate(${xb(a.k) + xb.bandwidth() / 2 + 4},${yBot + 10}) rotate(-52)`).text(a => clip(a.action, 30));
      }
      g.selectAll('.mark').style('cursor', 'default')
        .on('mousemove', (e, a) => { api.tip.show(e, tipHtml(a)); say(a); }).on('mouseleave', () => { api.tip.hide(); say(null); });
    });
    api.section.addEventListener('fig-hover', e => {
      const d = e.detail;
      inner.selectAll('.mark').attr('stroke', a => (d && a.context === d.context && a.k === d.k ? '#000' : 'none')).attr('stroke-width', 2)
        .style('opacity', a => (d && a.context === d.context && a.k !== d.k ? .45 : 1));
    });
    return {
      update(s, info) {
        state = s; const on = new Set(state.show || []);
        inner.transition().duration(info.first ? 0 : T).style('opacity', c => (on.has(c) ? 1 : 0));
        inner.style('pointer-events', c => (on.has(c) ? null : 'none'));
      }
    };
  });

  /* =====================================================================================
   * space3d — every generated option as a point in (normality, morality, probability),
   * coloured by the order it came to mind. Drag to turn it, scroll to zoom, hover for the
   * option's words. Needs vendor/plotly-gl3d.min.js on the page.
   *
   * The slide supplies the furniture, anywhere in the same <section>:
   *   [data-scenario-menu]      becomes the scenario menu (all 18, or all together)
   *   [data-scenario-text]      is filled with the chosen scenario's vignette
   *   [data-generation-chips]   becomes five switches, one per generation number
   * spec:  context (1–18 or 'all'), camera {x,y,z}
   * state: gens [1..5] (which generation numbers are shown; leave out for all)
   * ===================================================================================== */
  Deck.chart('space3d', (el, o, api) => {
    const D = window.TALK_DATA, sec = api.section;
    const COLORS = ['#ff0000', '#ff3300', '#ff6600', '#ff9900', '#ffcc00'];    // first → fifth, as in the original figure
    let ctx = o.context || 'all', shown = new Set([1, 2, 3, 4, 5]);
    const host = d3.select(el).append('div').style('position', 'absolute').style('inset', '0').node();
    if (!window.Plotly) { host.textContent = 'plotly is not loaded'; return { update() {} }; }

    function traces() {
      const ids = ctx === 'all' ? Object.keys(D.possibilities) : [String(ctx)], all = ctx === 'all';
      return [1, 2, 3, 4, 5].map(gen => {
        const t = { type: 'scatter3d', mode: 'markers', name: String(gen), x: [], y: [], z: [], text: [], visible: shown.has(gen),
          hovertemplate: '<b>%{text}</b><br>Normality %{x} · Morality %{y} · Probability %{z}<extra>option ' + gen + '</extra>',
          marker: { color: COLORS[gen - 1], size: all ? 3 : 6.5, opacity: all ? 0.16 : 0.3, line: { width: 0 } } };
        ids.forEach(id => { const p = D.possibilities[id];
          p.n.forEach((n, i) => { if (n === gen) { t.x.push(p.normal[i]); t.y.push(p.moral[i]); t.z.push(p.prob[i]); t.text.push(clip(p.text[i], 70)); } }); });
        return t;
      });
    }
    const axis = title => ({ title: { text: title, font: { size: 18 } }, range: [0, 100], tickvals: [0, 25, 50, 75, 100], tickfont: { size: 12 },
      gridcolor: '#dcdcdc', zerolinecolor: '#dcdcdc', showbackground: false, showspikes: false });
    const layout = { scene: { xaxis: axis('Normal'), yaxis: axis('Moral'), zaxis: axis('Prob'), aspectmode: 'cube',
        camera: { eye: o.camera || { x: -1.95, y: 1.63, z: 0.98 }, center: { x: 0, y: 0, z: -0.12 } } },   // the original's angle, a step back
      margin: { l: 0, r: 0, t: 0, b: 0 }, showlegend: false, paper_bgcolor: 'rgba(0,0,0,0)', uirevision: 'keep',
      font: { family: css('--font'), color: '#333' }, hoverlabel: { font: { family: css('--font'), size: 15 }, bgcolor: '#fff' },
      width: el.offsetWidth, height: el.offsetHeight };
    const draw = () => Plotly.react(host, traces(), layout, { displayModeBar: false, responsive: false, scrollZoom: true });

    const textEl = sec.querySelector('[data-scenario-text]');
    const say = () => { if (textEl) textEl.textContent = ctx === 'all' ? 'All 18 scenarios together: every option anyone generated.' : D.contexts[ctx - 1].text; };
    const menuEl = sec.querySelector('[data-scenario-menu]');
    if (menuEl) {
      const c = d3.select(menuEl).classed('fig-ctl inline', true); Deck.stopKeys(menuEl);
      const s = c.append('select').attr('class', 'label big').attr('title', 'Switch scenario');
      s.append('option').attr('value', 'all').text('All 18 scenarios');
      D.contexts.forEach(k => s.append('option').attr('value', k.id).text(k.agent));
      s.property('value', ctx).on('change', function () { ctx = this.value === 'all' ? 'all' : +this.value; say(); draw(); });
      c.append('span').attr('class', 'caret').text('▾');
    }
    const chipEl = sec.querySelector('[data-generation-chips]');
    let chips;
    if (chipEl) {
      const c = d3.select(chipEl).classed('fig-ctl inline chips', true); Deck.stopKeys(chipEl);
      c.append('span').text('Order generated');
      chips = c.selectAll('button').data([1, 2, 3, 4, 5]).join('button').attr('type', 'button').attr('title', 'Show or hide')
        .html(g => `<i style="background:${COLORS[g - 1]}"></i>${g}`)
        .on('click', (e, g) => { shown.has(g) ? shown.delete(g) : shown.add(g); paintChips(); draw(); e.currentTarget.blur(); });
    }
    const paintChips = () => chips && chips.classed('off', g => !shown.has(g));
    // the slow turn, with its switch beside the generation switches (or over the figure's corner)
    const spin = autoRotate(host, el, sec), spinHost = chipEl ? d3.select(chipEl) : control(el, 'right:6px;bottom:6px;');
    const spinBtn = spinHost.append('button').attr('type', 'button').attr('title', 'Turn the space slowly (drag to turn it yourself)').text('rotate')
      .on('click', e => { spinBtn.classed('on', spin.toggle()); e.currentTarget.blur(); });
    say(); draw().then(() => { spin.set(o.rotate ?? true); spinBtn.classed('on', spin.on); });
    return { update(s) { if (s.gens) { shown = new Set(s.gens); paintChips(); draw(); } if ('rotate' in s) { spin.set(s.rotate); spinBtn.classed('on', spin.on); } spin.start(); } };
  });

  /* =====================================================================================
   * embed — generated options laid out in a 2-D embedding (window.FORAGING, from
   * build-foraging.py): one dot per option, coloured by semantic cluster, with participants'
   * paths through the space drawn step by step in the order the options came to mind.
   *
   * The slide may supply, anywhere in the same <section>:
   *   [data-scenario-menu]   the scenario menu (the scenarios that have an embedding)
   *   [data-scenario-text]   the chosen scenario's vignette
   *   [data-embed-legend]    the cluster list (hover a name to pick the cluster out)
   *   [data-embed-paths]     one switch per participant, and a replay button
   * spec:  scenario (a key of window.FORAGING)
   * state: points (show the dots), clusters (colour them), paths [indices of participants shown]
   * ===================================================================================== */
  Deck.chart('embed', (el, o, api) => {
    const F = window.FORAGING, D = window.TALK_DATA, sec = api.section, { svg, W, H } = makeSvg(el);
    const PATH = ['#111111', '#c00000', '#1f5fbf', '#1a8a4a', '#8a3fb5', '#b36b00'];
    const m = { l: 14, r: 14, t: 14, b: 30 };
    let sc = String(o.scenario), state = {}, on = new Set(), focus = null, model, x, y;
    svg.append('rect').attr('x', m.l).attr('y', m.t).attr('width', W - m.l - m.r).attr('height', H - m.t - m.b).attr('fill', 'none').attr('stroke', css('--chart-frame'));
    svg.append('text').attr('x', W / 2).attr('y', H - 8).attr('text-anchor', 'middle').attr('font-size', 14).style('fill', '#999')
      .text('semantic space: options close together mean similar things (UMAP of sentence embeddings)');
    const defs = svg.append('defs'), gPts = svg.append('g'), gPaths = svg.append('g');
    PATH.forEach((c, i) => defs.append('marker').attr('id', `em-${i}`).attr('viewBox', '0 0 10 10').attr('refX', 9).attr('refY', 5)
      .attr('markerWidth', 7).attr('markerHeight', 7).attr('orient', 'auto').append('path').attr('d', 'M0,1 L10,5 L0,9 z').attr('fill', c));
    const colorOf = p => (p.c < 0 ? '#c4c4c4' : model.clusters[p.c].color);
    const tipOf = p => `<b>${esc(p.text)}</b><br><span class="k">option #${p.gen}` + (p.c >= 0 ? ` · ${esc(clip(model.clusters[p.c].name, 44))}` : ' · unclustered') + '</span>';

    function build() {
      model = F[sc];
      const xs = d3.extent(model.points, p => p.x), ys = d3.extent(model.points, p => p.y);
      // the embedding's axes have no units, so each is stretched to fill the frame
      const sx = d3.scaleLinear(xs, [m.l + 34, W - m.r - 34]), sy = d3.scaleLinear(ys, [H - m.b - 34, m.t + 34]);
      x = v => sx(v); y = v => sy(v);
      gPts.selectAll('circle').data(model.points).join('circle').attr('cx', p => x(p.x)).attr('cy', p => y(p.y)).attr('r', 6.5)
        .attr('stroke', '#fff').attr('stroke-width', 1)
        .on('mousemove', (e, p) => api.tip.show(e, tipOf(p))).on('mouseleave', api.tip.hide);
      gPaths.selectAll('*').remove();
      model.paths.forEach((path, i) => {
        const g = gPaths.append('g').attr('class', 'path').datum(i).style('display', 'none'), c = PATH[i % PATH.length];
        path.slice(1).forEach((p, j) => {
          const a = path[j], dx = x(p.x) - x(a.x), dy = y(p.y) - y(a.y), len = Math.hypot(dx, dy) || 1, r = 13;
          g.append('line').attr('class', 'seg').datum(j).attr('x1', x(a.x) + dx / len * r).attr('y1', y(a.y) + dy / len * r)
            .attr('x2', x(p.x) - dx / len * (r + 2)).attr('y2', y(p.y) - dy / len * (r + 2)).attr('stroke', c).attr('stroke-width', 2.4).attr('marker-end', `url(#em-${i % PATH.length})`);
        });
        const node = g.selectAll('g.node').data(path).join('g').attr('class', 'node').attr('transform', p => `translate(${x(p.x)},${y(p.y)})`)
          .on('mousemove', (e, p) => api.tip.show(e, tipOf(p))).on('mouseleave', api.tip.hide);
        node.append('circle').attr('r', 12).attr('fill', '#fff').attr('stroke', c).attr('stroke-width', 2.4);
        node.append('text').attr('text-anchor', 'middle').attr('dy', '.36em').attr('font-size', 13).attr('font-weight', 600).style('fill', c).text((p, j) => j + 1);
      });
      furniture(); paint(false);
    }
    function play(i) {                                   // draw one participant's path a step at a time
      const g = gPaths.selectAll('g.path').filter(d => d === i).style('display', null);
      g.selectAll('.node').interrupt().style('opacity', 0).transition().delay((p, j) => j * 420).duration(200).style('opacity', 1);
      g.selectAll('.seg').interrupt().style('opacity', 0).transition().delay(j => 220 + j * 420).duration(200).style('opacity', 1);
    }
    function paint(animate, fresh) {
      const t = animate ? T : 0, any = on.size > 0;
      gPts.selectAll('circle').transition().duration(t)
        .attr('fill', p => (state.clusters ? colorOf(p) : '#bdbdbd'))
        .style('opacity', p => (!state.points ? 0 : focus != null ? (p.c === focus ? .95 : .08) : any ? .3 : .8));
      gPts.style('pointer-events', state.points ? null : 'none');
      gPaths.selectAll('g.path').each(function (i) {
        const g = d3.select(this), show = on.has(i);
        if (!show) g.style('display', 'none'); else if (fresh && fresh.includes(i) && animate) play(i);
        else { g.style('display', null); g.selectAll('.node,.seg').interrupt().style('opacity', 1); }
      });
      if (chips) chips.classed('off', i => !on.has(i));
      if (legend) legend.style('opacity', state.clusters ? 1 : 0).selectAll('li').style('opacity', (c, i) => (focus != null && focus !== i ? .35 : 1));
    }
    let chips, legend;
    function furniture() {
      const textEl = sec.querySelector('[data-scenario-text]'); if (textEl) textEl.textContent = D.contexts[+sc - 1].text;
      const lg = sec.querySelector('[data-embed-legend]');
      if (lg) {
        legend = d3.select(lg); legend.selectAll('*').remove();
        legend.append('ul').selectAll('li').data(model.clusters).join('li')
          .html(c => `<i style="background:${c.color}"></i>${esc(clip(c.name, 36))}`)
          .on('mouseenter', (e, c) => { focus = model.clusters.indexOf(c); paint(true); }).on('mouseleave', () => { focus = null; paint(true); });
      }
      const pe = sec.querySelector('[data-embed-paths]');
      if (pe) {
        const c = d3.select(pe).classed('fig-ctl inline chips', true); c.selectAll('*').remove(); Deck.stopKeys(pe);
        c.append('span').text('Participant');
        chips = c.selectAll('button.p').data(d3.range(model.paths.length)).join('button').attr('class', 'p').attr('type', 'button')
          .html(i => `<i style="background:${PATH[i % PATH.length]}"></i>${i + 1}`)
          .on('click', (e, i) => { const add = !on.has(i); add ? on.add(i) : on.delete(i); paint(true, add ? [i] : []); e.currentTarget.blur(); });
        c.append('button').attr('type', 'button').attr('title', 'Draw the shown paths again').text('replay')
          .on('click', e => { [...on].forEach(play); e.currentTarget.blur(); });
      }
    }
    const menuEl = sec.querySelector('[data-scenario-menu]');
    if (menuEl && !menuEl.firstChild) {
      const c = d3.select(menuEl).classed('fig-ctl inline', true); Deck.stopKeys(menuEl);
      const s = c.append('select').attr('class', 'label big').attr('title', 'Switch scenario');
      Object.keys(F).sort((a, b) => a - b).forEach(k => s.append('option').attr('value', k).text(D.contexts[+k - 1].agent));
      s.property('value', sc).on('change', function () { sc = this.value; on = new Set([...on].filter(i => i < F[sc].paths.length)); build(); });
      c.append('span').attr('class', 'caret').text('▾');
    }
    build();
    return { update(s, info) {
      const before = on; state = s; on = new Set(s.paths || []);
      paint(!info.first, [...on].filter(i => !before.has(i)));
    } };
  });

  /* =====================================================================================
   * genbox — the value of an option by the order it came to mind: a violin (or, with
   * shape: 'box', a box) per generation number over a jittered cloud of every response,
   * and (trend: true) the linear trend.
   * state: data (show boxes, cloud and trend), caption (text centred on the empty panel)
   * ===================================================================================== */
  Deck.chart('genbox', (el, o, api) => {
    const D = window.TALK_DATA, { svg, W, H } = makeSvg(el);
    const m = { l: 82, r: 14, t: 50, b: 62 }, x0 = m.l, x1 = W - m.r, y0 = H - m.b, y1 = m.t;
    const rows = [];
    Object.values(D.possibilities).forEach(p => p.value.forEach((v, i) => rows.push({ n: p.n[i], d: 100 - v })));
    const xb = d3.scaleBand([1, 2, 3, 4, 5], [x0, x1]).padding(0.12), y = d3.scaleLinear([-4, 104], [y0, y1]);
    svg.append('rect').attr('x', x0).attr('y', y1).attr('width', x1 - x0).attr('height', y0 - y1).attr('fill', 'none').attr('stroke', css('--chart-frame'));
    svg.append('g').attr('transform', `translate(0,${y0})`).call(d3.axisBottom(xb).tickSize(0).tickPadding(8)).call(axisText, 16).select('.domain').remove();
    svg.append('g').attr('transform', `translate(${x0},0)`).call(d3.axisLeft(y).tickValues([0, 25, 50, 75, 100]).tickSize(0).tickPadding(8)).call(axisText, 16).select('.domain').remove();
    svg.append('text').attr('x', (x0 + x1) / 2).attr('y', H - 10).attr('text-anchor', 'middle').attr('font-size', 22).text('Generation number');
    svg.append('text').attr('transform', `translate(24,${(y0 + y1) / 2}) rotate(-90)`).attr('text-anchor', 'middle').attr('font-size', 22).text('Disvalue of generated option');
    const head = svg.append('g').attr('transform', `translate(${(x0 + x1) / 2},22)`);
    head.append('text').attr('text-anchor', 'middle').attr('font-size', 20).text('Rating:  ▪ Mean(Immorality, Abnormality, Improbability)');
    const g = svg.append('g').style('opacity', 0);
    const rnd = jitter(11);
    g.append('g').selectAll('circle').data(rows).join('circle').attr('r', 2.2).attr('fill', '#888').attr('opacity', .09)
      .attr('cx', r => xb(r.n) + xb.bandwidth() * (.3 + .4 * rnd())).attr('cy', r => y(r.d + (rnd() - .5) * 2));
    const stats = [1, 2, 3, 4, 5].map(n => {
      const v = rows.filter(r => r.n === n).map(r => r.d).sort(d3.ascending);
      const q1 = d3.quantileSorted(v, .25), q2 = d3.quantileSorted(v, .5), q3 = d3.quantileSorted(v, .75), iqr = q3 - q1;
      return { n, q1, q2, q3, lo: d3.min(v.filter(d => d >= q1 - 1.5 * iqr)), hi: d3.max(v.filter(d => d <= q3 + 1.5 * iqr)), mean: d3.mean(v), count: v.length };
    });
    const bx = g.selectAll('g.box').data(stats).join('g').attr('class', 'box');
    const cx = s => xb(s.n) + xb.bandwidth() / 2, bw = xb.bandwidth() * .76;
    if (o.shape === 'box') {
      bx.append('line').attr('x1', cx).attr('x2', cx).attr('y1', s => y(s.lo)).attr('y2', s => y(s.hi)).attr('stroke', '#333');
      bx.append('rect').attr('x', s => cx(s) - bw / 2).attr('width', bw).attr('y', s => y(s.q3)).attr('height', s => y(s.q1) - y(s.q3))
        .attr('fill', css('--chart-bar')).attr('fill-opacity', o.boxOpacity ?? 0.5).attr('stroke', '#333');
      bx.append('line').attr('x1', s => cx(s) - bw / 2).attr('x2', s => cx(s) + bw / 2).attr('y1', s => y(s.q2)).attr('y2', s => y(s.q2)).attr('stroke', '#000').attr('stroke-width', 2);
    } else {
      // violin: the density of responses at each disvalue, mirrored; all five share one width scale
      const dens = stats.map(st => kde(rows.filter(r => r.n === st.n).map(r => r.d), 0, 100, 120));
      const w = d3.scaleLinear([0, d3.max(dens.flat(), p => p[1])], [0, bw / 2]);
      bx.append('path').attr('transform', s => `translate(${cx(s)},0)`)
        .attr('d', (s, i) => d3.area().y(p => y(p[0])).x0(p => -w(p[1])).x1(p => w(p[1])).curve(d3.curveBasis)(dens[i]))
        .attr('fill', css('--chart-bar')).attr('fill-opacity', o.boxOpacity ?? 0.5).attr('stroke', '#333');
      // inside it: the middle half, and the median
      bx.append('line').attr('x1', cx).attr('x2', cx).attr('y1', s => y(s.q1)).attr('y2', s => y(s.q3)).attr('stroke', '#333').attr('stroke-width', 5).attr('stroke-linecap', 'round');
      bx.append('circle').attr('cx', cx).attr('cy', s => y(s.q2)).attr('r', 5.5).attr('fill', '#fff').attr('stroke', '#000').attr('stroke-width', 2);
    }
    bx.on('mousemove', (e, s) => api.tip.show(e, `<b>Option ${s.n}</b> <span class="k">· ${s.count} responses</span><br><span class="k">median disvalue</span> ${s.q2.toFixed(0)} &nbsp; <span class="k">mean</span> ${s.mean.toFixed(1)}<br><span class="k">middle half</span> ${s.q1.toFixed(0)}–${s.q3.toFixed(0)}`))
      .on('mouseleave', api.tip.hide);
    const L = linreg(rows.map(r => [r.n, r.d]));
    if (o.trend) g.append('line').attr('x1', cx({ n: 1 })).attr('x2', cx({ n: 5 })).attr('y1', y(L.at(1))).attr('y2', y(L.at(5))).attr('stroke', '#000').attr('stroke-width', 2.4);
    const cap = svg.append('text').attr('x', (x0 + x1) / 2).attr('y', (y0 + y1) / 2).attr('text-anchor', 'middle').attr('font-size', 24).style('fill', '#000');
    return {
      update(s, info) {
        g.transition().duration(info.first ? 0 : T * 1.6).style('opacity', s.data ? 1 : 0); g.style('pointer-events', s.data ? null : 'none');
        cap.text(s.data ? '' : (s.caption || ''));
      }
    };
  });

  /* =====================================================================================
   * Random walks. ONE set of rules, read by `walks` (the paths) and `steplen` (the
   * distributions), so the two slides are the same simulation.
   * Lengths are in "space units": the option space is drawn SPACE_H units tall.
   *   gaussian  a random direction, a step length |N(0, G_SD)|
   *   brownian  a Gaussian displacement N(0, B_SD) in x and in y (lengths are Rayleigh)
   *   levy      a random direction, a step length from a power law P(l) ~ l^-MU on
   *             [L_MIN, L_MAX]
   * ===================================================================================== */
  const Walk = {
    SPACE_H: 6, G_SD: 0.1, B_SD: 0.07, L_MIN: 0.03, L_MAX: 3, MU: 2,
    names: { gaussian: 'Gaussian walk', brownian: 'Brownian walk', levy: 'Lévy flight', search: 'Structured search' },
    rule: { gaussian: 'step length ~ |N(0, 0.1)|', brownian: 'Gaussian step in x and in y', levy: 'P(length) ~ length⁻²' },
    blurb: { gaussian: 'every step small', brownian: 'every step about the same small size', levy: 'mostly small steps, now and then a long jump', search: 'every step lands on an option: better, or nearby' },
    normal(r) { return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r()); },
    step(kind, r) {
      if (kind === 'brownian') return [Walk.B_SD * Walk.normal(r), Walk.B_SD * Walk.normal(r)];
      let len;
      if (kind === 'gaussian') len = Math.abs(Walk.G_SD * Walk.normal(r));
      else do { len = Walk.L_MIN * Math.pow(1 - r(), -1 / (Walk.MU - 1)); } while (len > Walk.L_MAX);
      const a = 2 * Math.PI * r();
      return [len * Math.cos(a), len * Math.sin(a)];
    },
    lengths(kind, n, seed) { const r = jitter(seed), out = new Float64Array(n); for (let i = 0; i < n; i++) { const s = Walk.step(kind, r); out[i] = Math.hypot(s[0], s[1]); } return out; }
  };

  /* =====================================================================================
   * valuemap — one context's generated options, a dot each, placed by disvalue (x) in a row
   * per KIND of option (the hand-coded category; rows ordered by mean disvalue). Then the rows
   * fall into one dot histogram over disvalue (same bins as `space`), still in the kinds'
   * colours, and last the colour goes: what is left is the distribution `space` draws.
   * spec:  context, titles [rows, stacked, grey]
   * state: collapse (dots stacked by value alone), grey (drop the kinds), curve (the density over them)
   * ===================================================================================== */
  Deck.chart('valuemap', (el, o, api) => {
    const D = window.TALK_DATA, p = D.possibilities[String(o.context)], { svg, W, H } = makeSvg(el);
    const PAL = ['#3969ac', '#11a579', '#7f3c8d', '#f2b701', '#e73f74', '#80ba5a', '#e68310', '#008695', '#cf1c90', '#f97b72',
                 '#4b4b8f', '#855c75', '#d9af6b', '#526a83', '#625377', '#68855c', '#9c9c5e', '#a06177', '#8c785d', '#a5aa99'];
    const rows = p.value.map((v, i) => ({ d: 100 - v, text: p.text[i], group: p.group[i] }));
    const groups = d3.rollups(rows, v => ({ n: v.length, mean: d3.mean(v, r => r.d) }), r => r.group).sort((a, b) => a[1].mean - b[1].mean);
    const rank = new Map(groups.map((g, i) => [g[0], i])), col = g => PAL[rank.get(g) % PAL.length];
    const m = { l: 300, r: 28, t: 66, b: 58 }, x = d3.scaleLinear([-5, 105], [m.l, W - m.r]);
    const rowH = (H - m.t - m.b) / groups.length, yRow = g => m.t + (rank.get(g) + .5) * rowH, base = H - m.b, R = 3.3;
    // rows: a small beeswarm in each row
    groups.forEach(([g]) => {
      const placed = [], lim = rowH / 2 - R - .5;
      rows.filter(r => r.group === g).sort((a, b) => a.d - b.d).forEach(r => {
        const cx = x(r.d); let dy = 0;
        for (let k = 0; k < 40; k++) { dy = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (R * 1.15); if (Math.abs(dy) > lim) { dy = (Math.random() - .5) * 2 * lim; break; }
          if (!placed.some(q => Math.hypot(q[0] - cx, q[1] - dy) < 2 * R + .4)) break; }
        placed.push([cx, dy]); r.rx = cx; r.ry = yRow(g) + dy;
      });
    });
    // stacked: the bins `space` uses, a dot per option, kinds in order from the bottom
    const nb = 20, vals = rows.map(r => r.d), lo = d3.min(vals), hi = d3.max(vals), w = (hi - lo) / (nb - 1), bw = x(w) - x(0);
    const bins = d3.range(nb).map(() => []);
    rows.forEach(r => bins[Math.min(nb - 1, Math.max(0, Math.floor((r.d - lo + w / 2) / w)))].push(r));
    let C = 3; while (Math.ceil(d3.max(bins, b => b.length) / C) * (bw / C) > H - m.t - m.b - 10) C++;
    const cell = bw / C;
    bins.forEach((b, i) => b.sort((a, c) => rank.get(a.group) - rank.get(c.group) || a.d - c.d).forEach((r, j) => {
      r.hx = x(lo - w / 2 + i * w) + (j % C + .5) * cell; r.hy = base - (Math.floor(j / C) + .5) * cell; }));
    const guides = svg.append('g').selectAll('line').data(groups).join('line').attr('x1', m.l).attr('x2', W - m.r)
      .attr('y1', g => yRow(g[0])).attr('y2', g => yRow(g[0])).attr('stroke', '#e9e9e9');
    const labels = svg.append('g').selectAll('text').data(groups).join('text').attr('x', m.l - 16).attr('y', g => yRow(g[0])).attr('dy', '.34em')
      .attr('text-anchor', 'end').attr('font-size', Math.min(19, rowH * .62)).attr('font-weight', 600).style('fill', g => col(g[0])).text(g => clip(g[0], 30));
    const ax = svg.append('g').attr('transform', `translate(0,${base + 4})`).call(d3.axisBottom(x).tickValues([0, 25, 50, 75, 100]).tickSize(5)); axisText(ax, 15); ax.select('.domain').remove();
    svg.append('text').attr('x', (m.l + W - m.r) / 2).attr('y', H - 10).attr('text-anchor', 'middle').attr('font-size', 17).attr('fill', css('--chart-text')).text('Disvalue Score');
    const title = svg.append('text').attr('x', m.l).attr('y', 36).attr('font-size', 30).attr('font-weight', 700);
    const titles = o.titles || ['Each kind of option has its own place in value', 'Stack the same options by value alone…', '…and let go of what kind each one is', 'What is left: a distribution over value'];
    const dots = svg.append('g').selectAll('circle').data(rows).join('circle').attr('r', R).attr('cx', r => r.rx).attr('cy', r => r.ry).attr('fill', r => col(r.group)).attr('fill-opacity', .85)
      .on('mousemove', (e, r) => api.tip.show(e, `<b>${esc(r.text)}</b><br><span class="k">${esc(r.group)}</span>`)).on('mouseleave', api.tip.hide);
    // the density over disvalue, on the dots' own scale (a dot is cell/C high)
    const yD = v => base - v * rows.length * w * cell / C, kd = kde(vals, lo, hi);
    const gFill = svg.append('path').attr('fill', css('--chart-bar')).style('opacity', 0).style('pointer-events', 'none')
      .attr('d', d3.area().x(q => x(q[0])).y0(base).y1(q => yD(q[1])).curve(d3.curveBasis)(kd));
    const gCurve = svg.append('path').attr('fill', 'none').attr('stroke', css('--chart-line')).attr('stroke-width', 2.4).style('opacity', 0).style('pointer-events', 'none')
      .attr('d', d3.line().x(q => x(q[0])).y(q => yD(q[1])).curve(d3.curveBasis)(kd));
    return { update(s, info) {
      const ms = info.first ? 0 : 1100, hist = !!s.collapse, grey = !!s.grey, curve = !!s.curve;
      title.text(titles[curve ? 3 : grey ? 2 : hist ? 1 : 0]);
      gCurve.interrupt().transition().duration(info.first ? 0 : 500).style('opacity', curve ? 1 : 0);
      gFill.interrupt().transition().duration(info.first ? 0 : 500).style('opacity', curve ? .55 : 0);
      dots.interrupt().transition().duration(ms).delay((r, i) => info.first ? 0 : rank.get(r.group) * 25)
        .attr('cx', r => hist ? r.hx : r.rx).attr('cy', r => hist ? r.hy : r.ry).attr('r', hist ? cell / 2 - .5 : R).attr('fill', r => grey ? '#b5b5b5' : col(r.group)).attr('fill-opacity', hist ? 1 : .85);
      guides.interrupt().transition().duration(ms / 2).style('opacity', hist ? 0 : 1);
      labels.interrupt().transition().duration(ms / 2).style('opacity', grey ? 0 : 1);
    } };
  });

  /* =====================================================================================
   * futures — a closing slide drawn as a possibility space: a field of grey dots, and one
   * cluster per ongoing project. Each click "samples" the next one: its dots take colour, a
   * numbered step joins it to the last (as a participant's path does), and its name appears.
   * spec:  items [{ title, sub: [lines], x, y }] (x, y in slide px within the figure), seed
   * state: show (how many are sampled)
   * ===================================================================================== */
  Deck.chart('futures', (el, o, api) => {
    const { svg, W, H } = makeSvg(el), items = o.items, r = jitter(o.seed || 11);
    const PAL = ['#3969ac', '#11a579', '#7f3c8d', '#c9a000', '#e68310', '#e73f74', '#008695'];
    const norm = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
    const dots = [];
    for (let i = 0; i < 260; i++) dots.push({ x: 30 + r() * (W - 60), y: 125 + r() * (H - 150), k: -1 });      // the rest of the space
    items.forEach((it, k) => { for (let i = 0; i < 46; i++) dots.push({ x: it.x + norm() * 40, y: it.y + norm() * 30, k, d: i }); });
    const gBg = svg.append('g'), gPath = svg.append('g'), gLab = svg.append('g');
    const c = gBg.selectAll('circle').data(dots).join('circle').attr('cx', d => d.x).attr('cy', d => d.y).attr('r', d => (d.k < 0 ? 3 : 4)).attr('fill', '#dcdcdc');
    const segs = gPath.selectAll('path').data(items.slice(1)).join('path').attr('fill', 'none').attr('stroke', '#222').attr('stroke-width', 1.6).attr('stroke-dasharray', '5 5')
      .attr('d', (it, i) => { const a = items[i], mx = (a.x + it.x) / 2, my = (a.y + it.y) / 2 - 26; return `M${a.x},${a.y} Q${mx},${my} ${it.x},${it.y}`; }).style('opacity', 0);
    const marks = gPath.selectAll('g').data(items).join('g').attr('transform', it => `translate(${it.x},${it.y})`).style('opacity', 0);
    marks.append('circle').attr('r', 15).attr('fill', (it, k) => PAL[k % PAL.length]).attr('stroke', '#fff').attr('stroke-width', 2.5);
    marks.append('text').attr('text-anchor', 'middle').attr('dy', '.36em').attr('font-size', 17).attr('font-weight', 700).style('fill', '#fff').text((it, k) => k + 1);
    const labs = gLab.selectAll('g').data(items).join('g').attr('transform', it => `translate(${it.x},${it.y + 78})`).style('opacity', 0);
    labs.each(function (it, k) {
      const g = d3.select(this), lines = [it.title].concat(it.sub || []);
      const t = g.append('text').attr('text-anchor', 'middle');
      lines.forEach((ln, j) => t.append('tspan').attr('x', 0).attr('dy', j ? (j === 1 ? 24 : 20) : 0).attr('font-size', j ? (o.subSize || 15.5) : (o.titleSize || 20)).attr('font-weight', j ? 400 : 700)
        .style('fill', j ? '#444' : PAL[k % PAL.length]).text(ln));
      const b = t.node().getBBox();
      g.insert('rect', 'text').attr('x', b.x - 10).attr('y', b.y - 5).attr('width', b.width + 20).attr('height', b.height + 10).attr('rx', 6).attr('fill', '#fff').attr('fill-opacity', .88);
    });
    return { update(s, info) {
      const n = s.show || 0, ms = info.first ? 0 : 1;
      c.interrupt().transition().duration(350 * ms).delay(d => (d.k === n - 1 ? d.d * 14 * ms : 0)).attr('fill', d => (d.k >= 0 && d.k < n ? PAL[d.k % PAL.length] : '#dcdcdc')).attr('fill-opacity', d => (d.k >= 0 && d.k < n ? .8 : 1));
      segs.interrupt().transition().duration(400 * ms).style('opacity', (it, i) => (i + 1 < n ? .7 : 0));
      marks.interrupt().transition().duration(400 * ms).delay((it, k) => (k === n - 1 ? 300 * ms : 0)).style('opacity', (it, k) => (k < n ? 1 : 0));
      labs.interrupt().transition().duration(400 * ms).delay((it, k) => (k === n - 1 ? 500 * ms : 0)).style('opacity', (it, k) => (k < n ? 1 : 0));
    } };
  });

  /* =====================================================================================
   * walks — random walkers foraging through one scenario's option space, a panel per kind
   * of walk. The walker moves through the 2-D embedding; an option it lands next to is
   * "found" and takes its cluster's colour. A walker that would leave the space bounces.
   * options: scenario, kinds (panel order), steps, seed
   * state: show ([kinds] whose panel is visible — a panel starts walking when it appears)
   * ===================================================================================== */
  Deck.chart('walks', (el, o, api) => {
    const F = window.FORAGING, model = F[String(o.scenario)], { svg, W, H } = makeSvg(el);
    const kinds = o.kinds || ['brownian', 'levy'], N = o.steps || 600, REACH = 0.13, gap = 18, top = 62, bottom = 58;
    const pw = (W - gap * (kinds.length - 1)) / kinds.length, ph = H - top - bottom, k = ph / Walk.SPACE_H, UW = pw / k, UH = Walk.SPACE_H;
    const xs = d3.extent(model.points, p => p.x), ys = d3.extent(model.points, p => p.y), pad = 0.35;
    const ux = d3.scaleLinear(xs, [pad, UW - pad]), uy = d3.scaleLinear(ys, [UH - pad, pad]);     // embedding -> space units
    const opts = model.points.map(p => ({ p, u: ux(p.x), v: uy(p.y) }));
    let seed = o.seed || 7, shown = new Set(), timer = null;

    function simulate(kind, s) {
      if (kind === 'search') {                           // precomputed with the fitted model (ratings/simulate_search.py): every step lands on an option
        const R = (window.SEARCH_RUNS || {})[String(o.scenario)] || [[0]], seq = R[s % R.length], foundAt = new Map();
        seq.forEach((j, i) => foundAt.set(j, i));
        return { pts: seq.map(j => [opts[j].u, opts[j].v]), foundAt, N: seq.length - 1 };
      }
      const r = jitter(s), start = opts[o.start ?? 0];
      let u = start.u, v = start.v; const pts = [[u, v]], foundAt = new Map();
      const look = i => opts.forEach((q, j) => { if (!foundAt.has(j) && Math.hypot(q.u - u, q.v - v) < REACH) foundAt.set(j, i); });
      look(0);
      for (let i = 1; i <= N; i++) {
        const d = Walk.step(kind, r); u += d[0]; v += d[1];
        if (u < 0) u = -u; if (u > UW) u = 2 * UW - u; if (v < 0) v = -v; if (v > UH) v = 2 * UH - v;   // bounce off the edge
        u = Math.max(0, Math.min(UW, u)); v = Math.max(0, Math.min(UH, v));
        pts.push([u, v]); look(i);
      }
      return { pts, foundAt, N };
    }
    const panels = kinds.map((kind, i) => {
      const g = svg.append('g').attr('transform', `translate(${i * (pw + gap)},0)`).style('opacity', 0);
      g.append('text').attr('x', pw / 2).attr('y', 26).attr('text-anchor', 'middle').attr('font-size', 30).attr('font-weight', 700).text(Walk.names[kind]);
      g.append('text').attr('x', pw / 2).attr('y', 50).attr('text-anchor', 'middle').attr('font-size', kinds.length > 2 ? 14.5 : 17).style('fill', css('--muted')).text(Walk.blurb[kind]);
      const inner = g.append('g').attr('transform', `translate(0,${top})`);
      inner.append('rect').attr('width', pw).attr('height', ph).attr('fill', '#fff').attr('stroke', css('--chart-frame'));
      const dots = inner.append('g').selectAll('circle').data(opts).join('circle').attr('cx', q => q.u * k).attr('cy', q => q.v * k).attr('r', 4.5).attr('fill', '#d6d6d6')
        .on('mousemove', (e, q) => api.tip.show(e, `<b>${esc(q.p.text)}</b>` + (q.p.c >= 0 ? `<br><span class="k">${esc(clip(model.clusters[q.p.c].name, 44))}</span>` : ''))).on('mouseleave', api.tip.hide);
      const path = inner.append('path').attr('fill', 'none').attr('stroke', '#111').attr('stroke-width', 1.3).attr('stroke-linejoin', 'round').attr('opacity', .75).style('pointer-events', 'none');
      const startDot = inner.append('circle').attr('r', 5).attr('fill', '#fff').attr('stroke', '#111').attr('stroke-width', 2).style('pointer-events', 'none');
      const head = inner.append('circle').attr('r', 6).attr('fill', '#c00000').attr('stroke', '#fff').attr('stroke-width', 1.5).style('pointer-events', 'none');
      const count = g.append('text').attr('x', pw / 2).attr('y', top + ph + 26).attr('text-anchor', 'middle').attr('font-size', 18);
      return { kind, g, dots, path, startDot, head, count, sim: null, at: 0 };
    });
    function draw(P, n) {                               // the walk after n steps
      const S = P.sim; P.at = n;
      let d = ''; for (let i = 0; i <= n; i++) d += (i ? 'L' : 'M') + (S.pts[i][0] * k).toFixed(1) + ',' + (S.pts[i][1] * k).toFixed(1);
      P.path.attr('d', d);
      P.startDot.attr('cx', S.pts[0][0] * k).attr('cy', S.pts[0][1] * k);
      P.head.attr('cx', S.pts[n][0] * k).attr('cy', S.pts[n][1] * k);
      let found = 0; const cl = new Set();
      P.dots.each(function (q, j) {
        const hit = S.foundAt.has(j) && S.foundAt.get(j) <= n;
        if (hit) { found++; if (q.p.c >= 0) cl.add(q.p.c); }
        const want = hit ? (q.p.c >= 0 ? model.clusters[q.p.c].color : '#666') : '#d6d6d6';
        if (this.getAttribute('fill') !== want) d3.select(this).attr('fill', want).attr('r', hit ? 5.5 : 4.5);
      });
      P.count.attr('font-size', kinds.length > 2 ? 16 : 18).text(`${n} steps · ${found} options found · ${cl.size} of ${model.clusters.length} kinds`);
    }
    function run(list, animate) {
      if (timer) { timer.stop(); timer = null; panels.forEach(P => { if (P.sim && P.at < P.sim.N) draw(P, P.sim.N); }); }
      list.forEach(P => { P.sim = simulate(P.kind, seed); draw(P, animate ? 0 : P.sim.N); });
      if (!animate || !list.length) return;
      const ms = o.ms || 9000;
      timer = d3.timer(t => {
        list.forEach(P => { const n = Math.min(P.sim.N, Math.floor(P.sim.N * t / ms)); if (n !== P.at) draw(P, n); });
        if (t >= ms) { list.forEach(P => { if (P.at < P.sim.N) draw(P, P.sim.N); }); timer.stop(); timer = null; }
      });
    }
    const ctl = control(el, 'right:0;bottom:0;');
    ctl.append('button').attr('type', 'button').attr('title', 'The same walkers again').text('replay')
      .on('click', e => { run(panels.filter(P => shown.has(P.kind)), true); e.currentTarget.blur(); });
    ctl.append('button').attr('type', 'button').attr('title', 'New random walkers').text('new walk')
      .on('click', e => { seed = (seed * 7919 + 13) % 100003; run(panels.filter(P => shown.has(P.kind)), true); e.currentTarget.blur(); });
    return { update(s, info) {
      const before = shown; shown = new Set(s.show || []);
      panels.forEach(P => { P.g.interrupt().transition().duration(info.first ? 0 : T).style('opacity', shown.has(P.kind) ? 1 : 0); P.g.style('pointer-events', shown.has(P.kind) ? null : 'none'); });
      const fresh = panels.filter(P => shown.has(P.kind) && !before.has(P.kind));
      const printing = /print-pdf/.test(location.search);
      if (fresh.length) run(fresh, !printing);
    },
    enter() { if (!/print-pdf/.test(location.search)) run(panels.filter(P => shown.has(P.kind)), true); } };   // coming back to the slide walks the shown panels again
  });

  /* =====================================================================================
   * steplen — the distribution of step lengths for each kind of walk (the same rules as
   * `walks`), a histogram per kind on shared axes. A `log–log` button (or state log: true)
   * redraws each as a density on log–log axes, where a power law is a straight line.
   * options: kinds (panel order), n (steps simulated per walk), seed
   * state: show ([kinds] visible), tail (the magnified tail in each panel), log
   * ===================================================================================== */
  Deck.chart('steplen', (el, o, api) => {
    const { svg, W, H } = makeSvg(el), kinds = o.kinds || ['gaussian', 'brownian', 'levy'], n = o.n || 50000;
    const m = { l: 86, r: 14, t: 92, b: 70 }, gap = 16, pw = (W - m.l - m.r - gap * (kinds.length - 1)) / kinds.length, y0 = H - m.b, y1 = m.t;
    const XMAX = Walk.L_MAX, BW = 0.1, nb = Math.round(XMAX / BW);
    let log = !!o.log, tail = false, shown = new Set(), state = {};
    const data = kinds.map((kind, i) => {
      const L = Walk.lengths(kind, n, (o.seed || 3) + i * 101);
      const bins = d3.range(nb).map(b => ({ lo: b * BW, hi: (b + 1) * BW, c: 0 }));
      L.forEach(v => { const b = Math.min(nb - 1, Math.floor(v / BW)); bins[b].c++; });
      bins.forEach(b => { b.pct = 100 * b.c / n; });
      // log-spaced bins for the log–log view: density = share of steps per unit of length
      const edges = d3.range(0, 25).map(j => 0.003 * Math.pow(XMAX / 0.003, j / 24)), lb = [];
      for (let j = 0; j < edges.length - 1; j++) { let c = 0; L.forEach(v => { if (v >= edges[j] && v < edges[j + 1]) c++; }); if (c >= 5) lb.push({ x: Math.sqrt(edges[j] * edges[j + 1]), d: c / n / (edges[j + 1] - edges[j]), c }); }
      return { kind, bins, lb, median: d3.median(L), max: d3.max(L), over1: d3.sum(L, v => v > 1) / n };
    });
    const x = d3.scaleLinear([0, XMAX], [0, pw]), y = d3.scaleLinear([0, Math.ceil(d3.max(data, d => d.bins[0].pct) / 10) * 10], [y0, y1]);
    const lx = d3.scaleLog([0.003, XMAX], [0, pw]), ly = d3.scaleLog([d3.min(data.flatMap(d => d.lb), p => p.d) / 2, d3.max(data.flatMap(d => d.lb), p => p.d) * 60], [y0, y1]);
    svg.append('text').attr('x', m.l + (W - m.l - m.r) / 2).attr('y', 30).attr('text-anchor', 'middle').attr('font-size', 30).attr('font-weight', 700).text('Distribution of step lengths');
    const xl = svg.append('text').attr('x', m.l + (W - m.l - m.r) / 2).attr('y', H - 12).attr('text-anchor', 'middle').attr('font-size', 22).text('Step length');
    const yl = svg.append('text').attr('transform', `translate(24,${(y0 + y1) / 2}) rotate(-90)`).attr('text-anchor', 'middle').attr('font-size', 22);
    const gy = svg.append('g').attr('transform', `translate(${m.l},0)`);
    const sup = e => String(e).replace('-', '⁻').replace(/\d/g, c => '⁰¹²³⁴⁵⁶⁷⁸⁹'[c]);
    const pow = v => { const e = Math.round(Math.log10(v)); return Math.abs(Math.log10(v) - e) < 1e-6 ? (e === 0 ? '1' : e === 1 ? '10' : '10' + sup(e)) : ''; };
    const panels = data.map((d, i) => {
      const g = svg.append('g').attr('transform', `translate(${m.l + i * (pw + gap)},0)`).style('opacity', 0);
      g.append('rect').attr('y', y1 - 34).attr('width', pw).attr('height', 34).attr('fill', '#f1f1f1').attr('stroke', css('--chart-frame'));
      g.append('text').attr('x', pw / 2).attr('y', y1 - 11).attr('text-anchor', 'middle').attr('font-size', 20).attr('font-weight', 600).text(Walk.names[d.kind]);
      g.append('rect').attr('y', y1).attr('width', pw).attr('height', y0 - y1).attr('fill', 'none').attr('stroke', css('--chart-frame'));
      const gx = g.append('g').attr('transform', `translate(0,${y0})`);
      const bars = g.append('g').selectAll('rect').data(d.bins).join('rect').attr('x', b => x(b.lo)).attr('width', x(BW) - x(0)).attr('y', b => y(b.pct)).attr('height', b => y0 - y(b.pct))
        .attr('fill', css('--chart-bar')).attr('stroke', '#333').attr('stroke-width', .8)
        .on('mousemove', (e, b) => api.tip.show(e, `<b>${Walk.names[d.kind]}</b><br><span class="k">steps of length</span> ${b.lo.toFixed(1)}–${b.hi.toFixed(1)}<br>${b.pct >= 0.1 ? b.pct.toFixed(1) : b.pct ? b.pct.toFixed(3) : '0'}% <span class="k">of ${n.toLocaleString()} steps</span>`)).on('mouseleave', api.tip.hide);
      // the tail, magnified: the same bars from TAIL on, on the same x axis, with a y axis that tops out at ZMAX percent
      const TAIL = 0.4, ZMAX = 2, zt = y1 + 96, zb = y0 - 92, zy = d3.scaleLinear([0, ZMAX], [zb, zt]).clamp(true);
      const zoom = g.append('g');
      zoom.append('rect').attr('x', x(TAIL)).attr('y', zt - 30).attr('width', pw - x(TAIL) - 8).attr('height', zb - zt + 30).attr('fill', '#fafafa').attr('stroke', css('--chart-frame')).attr('stroke-dasharray', '4 3');
      zoom.append('text').attr('x', x(TAIL) + 10).attr('y', zt - 10).attr('font-size', 16).attr('font-weight', 600).text('The tail, magnified');
      zoom.append('g').attr('transform', `translate(${x(TAIL)},0)`).call(d3.axisLeft(zy).tickValues([0, 1, 2]).tickFormat(v => v + '%').tickSize(4).tickPadding(4)).call(axisText, 14);
      zoom.append('g').selectAll('rect').data(d.bins.filter(b => b.lo >= TAIL - 1e-9)).join('rect').attr('x', b => x(b.lo)).attr('width', b => Math.min(x(BW) - x(0), pw - 8 - x(b.lo))).attr('y', b => zy(b.pct)).attr('height', b => zb - zy(b.pct))
        .attr('fill', css('--chart-bar')).attr('stroke', '#333').attr('stroke-width', .8)
        .on('mousemove', (e, b) => api.tip.show(e, `<b>${Walk.names[d.kind]}</b><br><span class="k">steps of length</span> ${b.lo.toFixed(1)}–${b.hi.toFixed(1)}<br>${b.pct ? b.pct.toFixed(3) : '0'}% <span class="k">of ${n.toLocaleString()} steps</span>`)).on('mouseleave', api.tip.hide);
      if (!d.bins.some(b => b.lo >= TAIL - 1e-9 && b.c)) zoom.append('text').attr('x', (x(TAIL) + pw - 8) / 2).attr('y', (zt + zb) / 2).attr('text-anchor', 'middle').attr('font-size', 18).style('fill', css('--muted')).text('no steps this long');
      const lg = g.append('g').style('opacity', 0).style('pointer-events', 'none');
      lg.append('path').attr('fill', 'none').attr('stroke', '#333').attr('stroke-width', 1.6).attr('d', d3.line().x(p => lx(p.x)).y(p => ly(p.d))(d.lb));
      lg.selectAll('circle').data(d.lb).join('circle').attr('cx', p => lx(p.x)).attr('cy', p => ly(p.d)).attr('r', 5).attr('fill', css('--chart-bar')).attr('stroke', '#333')
        .on('mousemove', (e, p) => api.tip.show(e, `<b>${Walk.names[d.kind]}</b><br><span class="k">steps of length about</span> ${p.x < 0.1 ? p.x.toFixed(3) : p.x.toFixed(2)}<br>${p.c.toLocaleString()} <span class="k">of ${n.toLocaleString()} steps</span>`)).on('mouseleave', api.tip.hide);
      g.append('text').attr('x', pw - 10).attr('y', y1 + 24).attr('text-anchor', 'end').attr('font-size', 16).style('fill', css('--muted')).text(Walk.rule[d.kind]);
      g.append('text').attr('x', pw - 10).attr('y', y1 + 46).attr('text-anchor', 'end').attr('font-size', 16).style('fill', css('--muted'))
        .text(`longest step ${d.max.toFixed(2)} · ${d.over1 ? (100 * d.over1).toFixed(1) + '%' : 'none'} over 1`);
      return { d, g, gx, bars, lg, zoom };
    });
    function axes(animate) {
      const t = animate ? T : 0;
      yl.text(log ? 'Density (log scale)' : 'Percent of steps'); xl.text(log ? 'Step length (log scale)' : 'Step length');
      gy.call(log ? d3.axisLeft(ly).ticks(6).tickFormat(pow).tickSize(4).tickPadding(6) : d3.axisLeft(y).ticks(7).tickSize(4).tickPadding(6)).call(axisText, 16);
      panels.forEach(P => {
        P.gx.call(log ? d3.axisBottom(lx).tickValues([0.01, 0.1, 1]).tickFormat(v => String(v)).tickSize(4).tickPadding(6) : d3.axisBottom(x).tickValues(d3.range(0, XMAX - .01, 0.5)).tickFormat(v => v.toFixed(1)).tickSize(4).tickPadding(6)).call(axisText, 16);
        P.bars.interrupt().transition().duration(t).style('opacity', log ? 0 : 1); P.bars.style('pointer-events', log ? 'none' : null);
        const z = !log && tail; P.zoom.interrupt().transition().duration(t).style('opacity', z ? 1 : 0); P.zoom.style('pointer-events', z ? null : 'none');
        P.lg.interrupt().transition().duration(t).style('opacity', log ? 1 : 0); P.lg.selectAll('circle').style('pointer-events', log ? 'all' : 'none');
      });
      btn.classed('on', log);
    }
    const ctl = control(el, 'right:14px;top:6px;');
    const btn = ctl.append('button').attr('type', 'button').attr('title', 'On log–log axes a power law is a straight line').text('log–log')
      .on('click', e => { log = !log; axes(true); e.currentTarget.blur(); });
    axes(false);
    return { update(s, info) {
      shown = new Set(s.show || kinds);
      if (('log' in s) && s.log !== state.log) { log = !!s.log; axes(!info.first); }
      if (!!s.tail !== tail) { tail = !!s.tail; axes(!info.first); }
      state = s;
      panels.forEach(P => { P.g.interrupt().transition().duration(info.first ? 0 : T).style('opacity', shown.has(P.d.kind) ? 1 : 0); P.g.style('pointer-events', shown.has(P.d.kind) ? null : 'none'); });
    } };
  });

  /* A Plotly 3-D figure that turns slowly about its vertical axis. It turns only while its slide is showing,
   * waits while the mouse is held (dragging), and picks up from wherever a drag left the camera. */
  function autoRotate(host, el, sec) {
    const printing = /print-pdf/.test(location.search); let on = false, raf = null, held = false;
    const eye = () => host._fullLayout && host._fullLayout.scene && host._fullLayout.scene.camera && host._fullLayout.scene.camera.eye;
    function turn() {
      raf = null; if (!on || held || printing) return;
      const e = eye();
      if (e && el.offsetWidth && sec.classList.contains('present')) { const th = Math.atan2(e.y, e.x) + 0.0035, r = Math.hypot(e.x, e.y); Plotly.relayout(host, { 'scene.camera.eye': { x: r * Math.cos(th), y: r * Math.sin(th), z: e.z } }); }
      raf = requestAnimationFrame(turn);
    }
    const start = () => { if (on && !raf && !held) raf = requestAnimationFrame(turn); };
    const release = () => { if (held) { held = false; setTimeout(start, 1200); } };
    host.addEventListener('mousedown', () => { held = true; }); host.addEventListener('touchstart', () => { held = true; }, { passive: true });
    window.addEventListener('mouseup', release); window.addEventListener('touchend', release); window.addEventListener('touchcancel', release);
    return { set(v) { on = !!v; start(); }, toggle() { on = !on; start(); return on; }, get on() { return on; }, start };
  }

  /* =====================================================================================
   * embed3d — one scenario's options in a 3-D embedding that turns slowly, with
   * participants' paths through it (window.FORAGING6, from build-foraging6.py). Plotly.
   * Drag to turn it yourself; the `rotate` button stops and starts the turning.
   * The slide may supply the same hooks as `embed`: [data-scenario-menu],
   * [data-scenario-text], [data-embed-legend], [data-embed-paths].
   * spec:  scenario (vignette number), featured (how many participants get a switch: 5)
   * state: points, clusters (colour them), paths [which of the featured are drawn], rotate
   * ===================================================================================== */
  Deck.chart('embed3d', (el, o, api) => {
    const F = window[o.source || 'FORAGING6'], D = window.TALK_DATA, sec = api.section;
    const PATH = ['#111111', '#c00000', '#1f5fbf', '#1a8a4a', '#8a3fb5', '#b36b00'], NF = o.featured || 5;
    const who = k => (model.pathLabels ? F.models[model.pathModels[feat[k]]] + ', ' + model.pathLabels[feat[k]] : 'participant ' + (k + 1));
    const host = d3.select(el).append('div').style('position', 'absolute').style('inset', '0').node();
    if (!window.Plotly || !F) { host.textContent = 'plotly or the data is not loaded'; return { update() {} }; }
    const printing = /print-pdf/.test(location.search);
    let sc = String(o.scenario), model, state = {}, on = new Set(), focus = null, feat = [], shownSteps = {}, timers = {};
    let mi = F.models ? (o.model || 0) : null;           // with several sources in the data (models), one is shown at a time
    const mine = p => mi == null || p.m === mi;
    let spin = false, th = -0.9, rad = 1.75, ez = 0.62, raf = null, held = false, drew = false;
    const pick = (seed) => {                              // which participants get a switch
      const idx = d3.range(model.paths.length).filter(i => mi == null || model.pathModels[i] === mi);
      if (seed == null && model.pathLabels) return idx.slice(0, NF);          // runs come ordered so the first few show each model
      const want = o.pathLength || 9;                     // to start with, paths of a readable length
      if (seed == null) return idx.sort((a, b) => Math.abs(model.paths[a].length - want) - Math.abs(model.paths[b].length - want) || a - b).slice(0, NF);
      const r = jitter(seed); return idx.map(i => [r(), i]).sort((a, b) => a[0] - b[0]).slice(0, NF).map(d => d[1]);
    };
    const axis = () => ({ title: { text: '' }, showticklabels: false, range: [-0.04, 1.04], gridcolor: '#e4e4e4', zerolinecolor: '#e4e4e4', showbackground: false, showspikes: false });
    const layout = { scene: { xaxis: axis(), yaxis: axis(), zaxis: axis(), aspectmode: 'cube', camera: { eye: { x: rad * Math.cos(th), y: rad * Math.sin(th), z: ez }, center: { x: 0, y: 0, z: -0.08 } } },
      margin: { l: 0, r: 0, t: 0, b: 0 }, showlegend: false, paper_bgcolor: 'rgba(0,0,0,0)', uirevision: 'keep',
      font: { family: css('--font'), color: '#333' }, hoverlabel: { font: { family: css('--font'), size: 15 }, bgcolor: '#fff' }, width: el.offsetWidth, height: el.offsetHeight };
    // Two stacked plots with one camera: the options underneath, the paths on top. A path grows a step at a time,
    // and redrawing a few path points is cheap — redrawing every option at each step made the turning stutter.
    const hostP = d3.select(el).append('div').style('position', 'absolute').style('inset', '0').style('pointer-events', 'none').node();
    const bare = () => Object.assign(axis(), { showgrid: false, zeroline: false, showline: false });
    const layoutP = Object.assign({}, layout, { scene: { xaxis: bare(), yaxis: bare(), zaxis: bare(), aspectmode: 'cube', camera: { eye: Object.assign({}, layout.scene.camera.eye), center: layout.scene.camera.center } }, hovermode: false });
    const pathOf = k => { const ids = model.paths[feat[k]]; return (o.pathSteps ? ids.slice(0, o.pathSteps) : ids).map(i => model.points[i]); };
    function ptTraces() {
      const any = on.size > 0, out = [];
      d3.range(-1, model.clusters.length).forEach(c => {
        const pts = model.points.filter(p => p.c === c && mine(p)); if (!pts.length) return;
        const dim = !state.points ? 0 : focus != null ? (c === focus ? .95 : .06) : any ? .18 : .8;
        out.push({ type: 'scatter3d', mode: 'markers', x: pts.map(p => p.x), y: pts.map(p => p.y), z: pts.map(p => p.z), text: pts.map(p => clip(p.text, 80)),
          hovertemplate: '<b>%{text}</b><extra>' + (c < 0 ? 'unclustered' : esc(clip(model.clusters[c].name, 40))) + '</extra>', hoverinfo: state.points ? undefined : 'skip',
          marker: { size: o.dot || 4.6, opacity: dim, color: state.clusters && c >= 0 ? model.clusters[c].color : '#b5b5b5', line: { width: 0 } } });
      });
      return out;
    }
    function pathTraces() {
      const out = [];
      feat.forEach((pi, k) => {
        if (!on.has(k)) return;
        const all = pathOf(k), pts = all.slice(0, shownSteps[k] ?? all.length), col = PATH[k % PATH.length];
        out.push({ type: 'scatter3d', mode: 'lines+markers+text', x: pts.map(p => p.x), y: pts.map(p => p.y), z: pts.map(p => p.z), hoverinfo: 'skip',
          text: pts.map((p, j) => String(j + 1)), textposition: 'top center', textfont: { size: 14, color: col },
          line: { color: col, width: 6 }, marker: { size: 6.5, color: '#fff', line: { color: col, width: 3 }, opacity: 1 } });
      });
      if (!out.length) out.push({ type: 'scatter3d', mode: 'markers', x: [0.5], y: [0.5], z: [0.5], hoverinfo: 'skip', marker: { size: 1, opacity: 0 } });   // keeps the scene (and its camera) alive
      return out;
    }
    const CFG = { displayModeBar: false, responsive: false, scrollZoom: true };
    // the latest path written out, top left: its options appear one by one as the path is drawn
    const listEl = d3.select(el).append('div').attr('class', 'path-list'); let lastOn = null, listKey = null, listOff = false;
    function paintList() {
      const k = o.pathList === false || listOff || lastOn == null || !on.has(lastOn) ? null : lastOn;
      if (k == null) { listEl.style('display', 'none'); listKey = null; return; }
      const all = pathOf(k), n = shownSteps[k] ?? all.length, col = PATH[k % PATH.length], key = sc + '|' + mi + '|' + feat[k];
      if (key !== listKey) {
        listKey = key; listEl.style('display', null).classed('long', all.length > 10).selectAll('*').remove();
        const w = who(k); listEl.append('div').attr('class', 'who').style('color', col).text(w[0].toUpperCase() + w.slice(1));
        listEl.append('div').selectAll('div.step').data(all).join('div').attr('class', 'step').html((p, j) => `<span><b style="color:${col}">${j + 1}</b> ${esc(clip(p.text, all.length > 10 ? 50 : 64))}</span>`);
      }
      listEl.selectAll('.step').classed('on', (p, j) => j < n);
    }
    const drawPaths = () => { paintList(); return Plotly.react(hostP, pathTraces(), layoutP, Object.assign({}, CFG, { staticPlot: false, scrollZoom: false })); };
    let wired = false;
    const draw = () => { drew = true; drawPaths();
      return Plotly.react(host, ptTraces(), layout, CFG).then(() => {
        if (wired) return; wired = true;                   // a drag or a zoom on the options moves the paths' camera with it
        const follow = () => { const c = host._fullLayout.scene.camera; layoutP.scene.camera = { eye: Object.assign({}, c.eye), center: Object.assign({}, c.center), up: Object.assign({}, c.up) }; Plotly.relayout(hostP, { 'scene.camera': layoutP.scene.camera }); };
        host.on('plotly_relayouting', follow); host.on('plotly_relayout', ev => { if (!ev || !('scene.camera.eye' in ev)) follow(); });
      }); };
    function play(k) {                                    // draw one path a step at a time
      clearInterval(timers[k]); const n = pathOf(k).length;
      if (printing) { delete shownSteps[k]; return; }
      shownSteps[k] = 1;
      timers[k] = setInterval(() => { shownSteps[k]++; if (shownSteps[k] >= n) { clearInterval(timers[k]); delete shownSteps[k]; } drawPaths(); }, 450);
    }
    let lastT = null;
    function turn(now) {                                  // a steady turn by the clock, so a slow frame does not change the speed
      raf = null; if (!spin || held || printing) { lastT = null; return; }
      if (el.offsetWidth && sec.classList.contains('present')) {
        const dt = lastT == null ? 16 : Math.min(60, now - lastT); lastT = now; th += 0.00021 * dt;
        const eye = { x: rad * Math.cos(th), y: rad * Math.sin(th), z: ez }; layout.scene.camera.eye = eye; layoutP.scene.camera.eye = Object.assign({}, eye);
        Plotly.relayout(host, { 'scene.camera.eye': eye }); Plotly.relayout(hostP, { 'scene.camera.eye': layoutP.scene.camera.eye });
      } else lastT = null;
      raf = requestAnimationFrame(turn);
    }
    const startTurn = () => { if (spin && !raf && !held) { lastT = null; raf = requestAnimationFrame(turn); } };
    const release = () => { if (!held) return; held = false;
      const e = host._fullLayout && host._fullLayout.scene && host._fullLayout.scene.camera.eye;
      if (e) { th = Math.atan2(e.y, e.x); rad = Math.hypot(e.x, e.y); ez = e.z; layout.scene.camera.eye = { x: e.x, y: e.y, z: e.z }; }
      setTimeout(startTurn, 1200); };
    host.addEventListener('mousedown', () => { held = true; }); host.addEventListener('touchstart', () => { held = true; }, { passive: true });
    window.addEventListener('mouseup', release); window.addEventListener('touchend', release); window.addEventListener('touchcancel', release);
    let chips, legend, spinBtn, listBtn;
    function paintFurniture() {
      if (chips) chips.classed('off', k => !on.has(k));
      if (legend) legend.style('opacity', state.clusters ? 1 : 0).selectAll('li').style('opacity', (c, i) => (focus != null && focus !== i ? .35 : 1));
      if (spinBtn) spinBtn.classed('on', spin);
      if (listBtn) listBtn.classed('on', !listOff);
    }
    function furniture() {
      const textEl = sec.querySelector('[data-scenario-text]'); if (textEl) textEl.textContent = D.contexts[+sc - 1].text;
      const lg = sec.querySelector('[data-embed-legend]');
      if (lg) {
        legend = d3.select(lg); legend.selectAll('*').remove();
        legend.append('ul').selectAll('li').data(model.clusters.slice(0, o.legend || 11)).join('li')
          .html(c => `<i style="background:${c.color}"></i>${esc(clip(c.name, 36))}`)
          .on('mouseenter', (e, c) => { focus = model.clusters.indexOf(c); paintFurniture(); draw(); }).on('mouseleave', () => { focus = null; paintFurniture(); draw(); });
      }
      const pe = sec.querySelector('[data-embed-paths]');
      if (pe) {
        const c = d3.select(pe).classed('fig-ctl inline chips', true); c.selectAll('*').remove(); Deck.stopKeys(pe);
        c.append('span').text(model.pathLabels ? 'Run' : 'Participant');
        chips = c.selectAll('button.p').data(d3.range(feat.length)).join('button').attr('class', 'p').attr('type', 'button')
          .attr('title', k => `${who(k)} · ${model.paths[feat[k]].length} options` + (o.pathSteps && model.paths[feat[k]].length > o.pathSteps ? `, the first ${o.pathSteps} drawn` : '')).html(k => `<i style="background:${PATH[k % PATH.length]}"></i>${model.pathLabels ? model.pathLabels[feat[k]] : k + 1}`)
          .on('click', (e, k) => { if (on.has(k)) { on.delete(k); clearInterval(timers[k]); delete shownSteps[k]; if (lastOn === k) lastOn = on.size ? [...on].pop() : null; } else { on.add(k); lastOn = k; play(k); } paintFurniture(); draw(); e.currentTarget.blur(); });
        c.append('button').attr('type', 'button').attr('title', 'Draw the shown paths again').text('replay')
          .on('click', e => { [...on].forEach(play); draw(); e.currentTarget.blur(); });
        c.append('button').attr('type', 'button').attr('title', `Five others (of ${model.paths.length})`).text('others')
          .on('click', e => { shuffle = (shuffle || 0) + 1; Object.values(timers).forEach(clearInterval); shownSteps = {}; feat = pick(shuffle * 31 + +sc); [...on].forEach(play); furniture(); paintFurniture(); draw(); e.currentTarget.blur(); });
        if (o.pathList !== false) listBtn = c.append('button').attr('type', 'button').attr('title', 'Show or hide the written list of the latest path').text('list')
          .on('click', e => { listOff = !listOff; paintFurniture(); paintList(); e.currentTarget.blur(); });
        spinBtn = c.append('button').attr('type', 'button').attr('title', 'Turn the space slowly').text('rotate')
          .on('click', e => { spin = !spin; paintFurniture(); startTurn(); e.currentTarget.blur(); });
      }
    }
    let shuffle = 0;
    function build(replay) { model = F.scen[sc]; Object.values(timers).forEach(clearInterval); shownSteps = {}; shuffle = 0; feat = pick(); furniture(); if (replay) [...on].forEach(play); paintFurniture(); draw(); }
    const modelEl = sec.querySelector('[data-model-toggle]');
    if (modelEl && F.models) {                             // which model's runs are shown
      const c = d3.select(modelEl).classed('fig-ctl inline chips', true); Deck.stopKeys(modelEl);
      const b = c.selectAll('button').data(F.models).join('button').attr('type', 'button').style('padding', '3px 12px').text(d => d)
        .on('click', (e, d) => { mi = F.models.indexOf(d); b.classed('on', (x, i) => i === mi); build(true); e.currentTarget.blur(); });
      b.classed('on', (x, i) => i === mi);
    }
    const menuEl = sec.querySelector('[data-scenario-menu]');
    if (menuEl && !menuEl.firstChild) {
      const c = d3.select(menuEl).classed('fig-ctl inline', true); Deck.stopKeys(menuEl);
      const s = c.append('select').attr('class', 'label big').attr('title', 'Switch scenario');
      (F.menu || F.order).forEach(k => s.append('option').attr('value', k).text(D.contexts[k - 1].agent));
      s.property('value', sc).on('change', function () { sc = this.value; build(); });
      c.append('span').attr('class', 'caret').text('▾');
    }
    model = F.scen[sc]; feat = pick(); furniture();
    return { update(s, info) {
      const before = on; state = s; on = new Set(s.paths || []);
      [...before].filter(k => !on.has(k)).forEach(k => { clearInterval(timers[k]); delete shownSteps[k]; });
      const added = [...on].filter(k => !before.has(k));
      if (added.length) lastOn = added[added.length - 1]; else if (!on.has(lastOn)) lastOn = on.size ? [...on].pop() : null;
      if (!info.first) added.forEach(play);
      if ('rotate' in s) spin = !!s.rotate;
      paintFurniture(); draw(); startTurn();
    } };
  });

  /* =====================================================================================
   * steps6 — what people's own steps through the option space look like: one histogram
   * per scenario (window.FORAGING6 steps) on shared axes.
   * spec:  value 'd' (cosine distance between consecutive options, full embedding) or
   *        'rt' (seconds until the next option), max (x-axis end), bin, title
   * state: show (how many panels are visible), baseline (draw over each panel what the
 *        distances would be with no order: the same person's options shuffled, and any two
 *        options in the scenario — distances only), log (log–log density instead of bars)
   * ===================================================================================== */
  Deck.chart('steps6', (el, o, api) => {
    const F = window.FORAGING6, D = window.TALK_DATA, { svg, W, H } = makeSvg(el), key = o.value || 'd';
    const cols = 3, rows = 2, m = { l: 74, r: 12, t: 84, b: 58 }, gx = 22, gy = 52;
    const pw = (W - m.l - m.r - gx * (cols - 1)) / cols, ph = (H - m.t - m.b - gy * (rows - 1)) / rows;
    const XMAX = o.max || (key === 'd' ? 1.2 : 60), BW = o.bin || (key === 'd' ? 0.05 : 2.5), nb = Math.round(XMAX / BW), LO = key === 'd' ? 0.02 : 0.5;
    let log = false, state = {};
    const SEARCH = '#0b8a5f', WALKC = { brownian: '#8a3fb5', levy: '#d97a00' };
    const rowsOn = ['shuf', 'pool', 'brownian', 'levy', 'search'].filter(k => !(k === 'shuf' && o.shuffled === false) && !(k === 'pool' && (o.pool === false || o.shuffled === false)) && !((k === 'brownian' || k === 'levy') && !o.walkers));
    const LY = {}; rowsOn.forEach((k, i) => { LY[k] = 18 + 18 * i; });
    const data = F.order.map(v => {
      const vals = F.scen[v].steps.map(s => s[key]), n = vals.length;
      const bins = d3.range(nb).map(b => ({ lo: b * BW, hi: (b + 1) * BW, c: 0 }));
      vals.forEach(x => { bins[Math.min(nb - 1, Math.floor(x / BW))].c++; }); bins.forEach(b => { b.pct = 100 * b.c / n; });
      const hi = d3.max(vals) * 1.001, edges = d3.range(0, 15).map(j => LO * Math.pow(hi / LO, j / 14)), lb = [];
      for (let j = 0; j < edges.length - 1; j++) { const c = vals.filter(x => x >= edges[j] && x < edges[j + 1]).length; if (c >= 2) lb.push({ x: Math.sqrt(edges[j] * edges[j + 1]), d: c / n / (edges[j + 1] - edges[j]), c }); }
      return { v, n, bins, lb, median: d3.median(vals), over: vals.filter(x => x > XMAX).length, name: D.contexts[v - 1].agent };
    });
    const x = d3.scaleLinear([0, XMAX], [0, pw]), ymax = Math.ceil(Math.max(d3.max(data.flatMap(d => d.bins), b => b.pct), o.walkers ? d3.max(F.order.flatMap(v => { const B = F.scen[v].base || {}; return (B.brownian || []).concat(B.levy || []); })) || 0 : 0) / 5) * 5, y = d3.scaleLinear([0, ymax], [ph, 0]);
    const all = data.flatMap(d => d.lb), lx = d3.scaleLog([LO, d3.max(all, p => p.x) * 1.3], [0, pw]), ly = d3.scaleLog([d3.min(all, p => p.d) / 2, d3.max(all, p => p.d) * 2], [ph, 0]);
    const unit = key === 'd' ? 'Cosine distance between one option and the next' : 'Seconds until the next option';
    svg.append('text').attr('x', m.l).attr('y', 30).attr('font-size', 30).attr('font-weight', 700).text(o.title || (key === 'd' ? 'Distributions of (semantic) distances' : 'Distributions of time spent thinking'));
    const xl = svg.append('text').attr('x', m.l + (W - m.l - m.r) / 2).attr('y', H - 10).attr('text-anchor', 'middle').attr('font-size', 20);
    const yl = svg.append('text').attr('transform', `translate(22,${m.t + (H - m.t - m.b) / 2}) rotate(-90)`).attr('text-anchor', 'middle').attr('font-size', 20);
    const sup = e => String(e).replace('-', '⁻').replace(/\d/g, c => '⁰¹²³⁴⁵⁶⁷⁸⁹'[c]);
    const pow = v => { const e = Math.round(Math.log10(v)); return Math.abs(Math.log10(v) - e) < 1e-6 ? (e === 0 ? '1' : e === 1 ? '10' : '10' + sup(e)) : ''; };
    const num = v => (key === 'd' ? v.toFixed(2) : v.toFixed(1));
    const panels = data.map((d, i) => {
      const g = svg.append('g').attr('transform', `translate(${m.l + (i % cols) * (pw + gx)},${m.t + Math.floor(i / cols) * (ph + gy)})`).style('opacity', 0);
      g.append('text').attr('x', 0).attr('y', -9).attr('font-size', 19).attr('font-weight', 600).text(d.name);
      g.append('text').attr('x', pw).attr('y', -9).attr('text-anchor', 'end').attr('font-size', 15).style('fill', css('--muted')).text(`${d.n} steps · median ${num(d.median)}`);
      g.append('rect').attr('width', pw).attr('height', ph).attr('fill', 'none').attr('stroke', css('--chart-frame'));
      const ax = g.append('g').attr('transform', `translate(0,${ph})`), ay = g.append('g');
      const bars = g.append('g').selectAll('rect').data(d.bins).join('rect').attr('x', b => x(b.lo)).attr('width', x(BW) - x(0)).attr('y', b => y(b.pct)).attr('height', b => ph - y(b.pct))
        .attr('fill', '#7b93e0').attr('stroke', '#222').attr('stroke-width', .8)
        .on('mousemove', (e, b) => api.tip.show(e, `<b>${esc(d.name)}</b><br><span class="k">${key === 'd' ? 'distance' : 'seconds'}</span> ${num(b.lo)}–${num(b.hi)}${b.hi >= XMAX && d.over ? ' and over' : ''}<br>${b.c} <span class="k">of ${d.n} steps (${b.pct.toFixed(1)}%)</span>`)).on('mouseleave', api.tip.hide);
      // the no-order baselines, as outlines over the bars
      const bl = g.append('g').style('opacity', 0).style('pointer-events', 'none'), B = key === 'd' && F.scen[d.v].base;
      if (B) {
        const outline = arr => { let p = `M${x(0)},${y(0)}`; arr.slice(0, nb).forEach((v, j) => { p += `V${y(v)}H${x((j + 1) * B.bin)}`; }); return p + `V${y(0)}`; };
        bl.append('path').attr('d', outline(B.pool)).attr('fill', 'none').attr('stroke', '#999').attr('stroke-width', 1.6).attr('stroke-dasharray', '5 3');
        bl.append('path').attr('d', outline(B.shuf)).attr('fill', 'none').attr('stroke', '#c00000').attr('stroke-width', 2.2);
        bl.append('text').attr('x', 8).attr('y', 18).attr('font-size', 14).style('fill', '#c00000').text(`shuffled ${num(B.shufMedian)}`);
        bl.append('text').attr('x', 8).attr('y', 36).attr('font-size', 14).style('fill', '#777').text(`any two ${num(B.poolMedian)}`);
        if (o.pool === false) bl.selectAll('path[stroke-dasharray], text:last-of-type').remove();
        if (o.shuffled === false) bl.selectAll('*').remove();
      }
      // what the structured-search model predicts (ratings/simulate_search.py)
      const sg = g.append('g').style('opacity', 0).style('pointer-events', 'none');
      if (B && B.search) {
        let p = `M${x(0)},${y(0)}`; B.search.slice(0, nb).forEach((v, j) => { p += `V${y(v)}H${x((j + 1) * B.bin)}`; });
        sg.append('path').attr('d', p + `V${y(0)}`).attr('fill', 'none').attr('stroke', SEARCH).attr('stroke-width', 2.6);
        sg.append('text').attr('x', 8).attr('y', LY.search).attr('font-size', 14).attr('font-weight', 600).attr('paint-order', 'stroke').attr('stroke', '#fff').attr('stroke-width', 4).style('fill', SEARCH).text(`structured search ${num(B.searchMedian)}`);
      }
      // the two foragers of the simulation slide, walking through this scenario's options
      const wg = {};
      if (B && B.levy) ['brownian', 'levy'].forEach(k => {
        wg[k] = g.append('g').style('opacity', 0).style('pointer-events', 'none');
        let p = `M${x(0)},${y(0)}`; B[k].slice(0, nb).forEach((v, j) => { p += `V${y(v)}H${x((j + 1) * B.bin)}`; });
        wg[k].append('path').attr('d', p + `V${y(0)}`).attr('fill', 'none').attr('stroke', WALKC[k]).attr('stroke-width', 2.2);
        wg[k].append('text').attr('x', 8).attr('y', LY[k]).attr('font-size', 14).attr('font-weight', 600).attr('paint-order', 'stroke').attr('stroke', '#fff').attr('stroke-width', 4).style('fill', WALKC[k]).text(`${k === 'levy' ? 'Lévy flight' : 'Brownian walk'} ${num(B[k + 'Median'])}`);
      });
      const lg = g.append('g').style('opacity', 0);
      lg.append('path').attr('fill', 'none').attr('stroke', '#333').attr('stroke-width', 1.5).attr('d', d3.line().x(p => lx(p.x)).y(p => ly(p.d))(d.lb));
      lg.selectAll('circle').data(d.lb).join('circle').attr('cx', p => lx(p.x)).attr('cy', p => ly(p.d)).attr('r', 4.5).attr('fill', '#7b93e0').attr('stroke', '#222')
        .on('mousemove', (e, p) => api.tip.show(e, `<b>${esc(d.name)}</b><br><span class="k">about</span> ${num(p.x)}<br>${p.c} <span class="k">of ${d.n} steps</span>`)).on('mouseleave', api.tip.hide);
      return { d, g, ax, ay, bars, lg, bl, sg, wg, col: i % cols };
    });
    function axes(animate) {
      const t = animate ? T : 0;
      xl.text(unit + (log ? ' (log scale)' : '')); yl.text(log ? 'Density (log scale)' : 'Percent of steps');
      panels.forEach(P => {
        P.ax.call(log ? d3.axisBottom(lx).ticks(3).tickFormat(pow).tickSize(4).tickPadding(5) : d3.axisBottom(x).ticks(6).tickSize(4).tickPadding(5)).call(axisText, 14);
        P.ay.call((log ? d3.axisLeft(ly).ticks(4).tickFormat(P.col ? () => '' : pow) : d3.axisLeft(y).ticks(5).tickFormat(P.col ? () => '' : v => v)).tickSize(4).tickPadding(5)).call(axisText, 14);
        P.bars.interrupt().transition().duration(t).style('opacity', log ? 0 : 1); P.bars.style('pointer-events', log ? 'none' : null);
        P.lg.interrupt().transition().duration(t).style('opacity', log ? 1 : 0); P.lg.style('pointer-events', log ? null : 'none');
      });
      btn.classed('on', log);
    }
    // the key to the baselines, under the title
    const keyG = svg.append('g').attr('transform', `translate(${m.l},52)`).style('opacity', 0), items = [
      ['bar', 'people: one option to the next'], ['shuf', 'the same person’s options in a random order'], ['pool', 'any two options in the scenario'], ['brownian', 'Brownian walk'], ['levy', 'Lévy flight'], ['search', 'structured search']].filter(d => d[0] === 'bar' || rowsOn.includes(d[0]));
    const keyOf = {};
    let kx = 0;
    items.forEach(([k, label]) => {
      const g = keyG.append('g').attr('transform', `translate(${kx},0)`);
      keyOf[k] = g.style('opacity', 0);
      if (k === 'search' || WALKC[k]) { const c = WALKC[k] || SEARCH; g.append('line').attr('x2', 22).attr('y1', -5).attr('y2', -5).attr('stroke', c).attr('stroke-width', 2.6); const t = g.append('text').attr('x', 28).attr('font-size', 15).attr('font-weight', 600).style('fill', c).text(label); kx += 28 + t.node().getComputedTextLength() + 26; return; }
      if (k === 'bar') g.append('rect').attr('y', -11).attr('width', 20).attr('height', 12).attr('fill', '#7b93e0').attr('stroke', '#222').attr('stroke-width', .8);
      else g.append('line').attr('x2', 22).attr('y1', -5).attr('y2', -5).attr('stroke', k === 'shuf' ? '#c00000' : '#999').attr('stroke-width', k === 'shuf' ? 2.2 : 1.6).attr('stroke-dasharray', k === 'pool' ? '5 3' : null);
      const t = g.append('text').attr('x', 28).attr('font-size', 15).text(label); kx += 28 + t.node().getComputedTextLength() + 26;
    });
    let baseOn = false;
    const paintBase = animate => { const on = baseOn && !log, so = ovl.has('search') && !log, wo = k => ovl.has(k) && !log, any = so || wo('brownian') || wo('levy'), t = animate ? T : 0, vis = (sel, v) => sel.interrupt().transition().duration(t).style('opacity', v ? 1 : 0);
      keyG.style('opacity', 1); Object.entries(keyOf).forEach(([k, g]) => vis(g, k === 'bar' ? on || any : k === 'search' ? so : WALKC[k] ? wo(k) : on));
      panels.forEach(P => { vis(P.bl, on); vis(P.sg, so); Object.keys(P.wg).forEach(k => vis(P.wg[k], wo(k))); }); bbtn.classed('on', baseOn); obtn.classed('on', d => ovl.has(d[0])); };
    let ovl = new Set(), obtn = d3.select(null);
    const ctl = control(el, 'right:12px;top:6px;');
    const bbtn = ctl.append('button').attr('type', 'button').attr('title', 'What the distances would be if order did not matter').text('baseline')
      .style('display', key === 'd' && o.shuffled !== false ? null : 'none').on('click', e => { baseOn = !baseOn; paintBase(true); e.currentTarget.blur(); });
    // one switch per account whose predicted steps this figure can draw
    const accounts = [['brownian', 'Brownian'], ['levy', 'Lévy'], ['search', 'structured search']].filter(d => key === 'd' && rowsOn.includes(d[0]) && (F.scen[F.order[0]].base || {})[d[0]]);
    if (o.walkers) obtn = ctl.selectAll('button.acct').data(accounts).join('button').attr('class', 'acct').attr('type', 'button').attr('title', d => 'Show or hide what this account predicts').text(d => d[1])
      .on('click', (e, d) => { if (ovl.has(d[0])) ovl.delete(d[0]); else ovl.add(d[0]); paintBase(true); e.currentTarget.blur(); });
    const btn = ctl.append('button').attr('type', 'button').attr('title', 'On log–log axes a power law is a straight line').text('log–log')
      .on('click', e => { log = !log; axes(true); paintBase(true); e.currentTarget.blur(); });
    axes(false);
    return { update(s, info) {
      if (!!s.baseline !== baseOn) { baseOn = !!s.baseline; paintBase(!info.first); }
      const want = new Set(s.overlays || [].concat(s.walkers ? ['brownian', 'levy'] : [], s.search ? ['search'] : []));
      if (want.size !== ovl.size || [...want].some(k => !ovl.has(k)) || info.first) { ovl = want; paintBase(!info.first); }
      if (('log' in s) && s.log !== state.log) { log = !!s.log; axes(!info.first); paintBase(!info.first); }
      state = s; const k = s.show ?? panels.length;
      panels.forEach((P, i) => { P.g.interrupt().transition().duration(info.first ? 0 : T).style('opacity', i < k ? 1 : 0); P.g.style('pointer-events', i < k ? null : 'none'); });
    } };
  });

  /* =====================================================================================
   * ordermodel — what predicts the next option.
   * Drawn from the participants' OWN ratings (window.ORDER_HUMAN, ratings/analyze_order_human.py:
   * the options they rated). `full` lays over it the same analysis on every option, with
   * Claude Sonnet's ratings (window.ORDER, ratings/analyze_order.py).
   * Left: value by the order an option came to mind (mean ± 1 SE). Right: the choice model —
   * odds of coming next per SD of value, and per SD of similarity to the last option (95%).
   * A third panel (window.RT, ratings/analyze_rt.py): thinking time against the distance of the jump.
 * state: value (left panel), odds (middle panel), time (third panel), full (the full-dataset overlay)
   * ===================================================================================== */
  /* =====================================================================================
   * lagmodel — does the pull toward similar options come from the LAST option only, or also
   * from the ones before it? (window.LAGS, data/ratings/analyze_lags.py.) One column per
   * "similar to …"; the odds that an option comes next per SD of that similarity.
   * state: alone (each similarity fitted on its own), joint (fitted together with the last option)
   * ===================================================================================== */
  Deck.chart('lagmodel', (el, o, api) => {
    const Lg = window.LAGS, { svg, W, H } = makeSvg(el);
    if (!Lg) { svg.append('text').attr('x', 20).attr('y', 30).text('lags.js not loaded'); return { update() {} }; }
    const model = t => Lg.models.find(M => M.terms.join() === t.join()), ORANGE = '#c9603f', GREY = '#8a8a8a';
    const cols = [{ k: 'last', name: 'the last option' }, { k: 'back2', name: 'the option 2 back' }, { k: 'back3', name: 'the option 3 back' }, { k: 'earlier', name: 'all earlier options' }]
      .map(c => Object.assign(c, { alone: model(['value', c.k]).odds[c.k], joint: c.k === 'last' ? null : model(['value', 'last', c.k]).odds[c.k] }));
    const m = { l: 96, r: 30, t: 54, b: 92 }, x = d3.scaleBand(cols.map(c => c.k), [m.l, W - m.r]).paddingInner(0.1), y = d3.scaleLinear([0.8, 1.65], [H - m.b, m.t]), bw = x.bandwidth();
    svg.append('rect').attr('x', m.l).attr('y', m.t).attr('width', W - m.l - m.r).attr('height', H - m.t - m.b).attr('fill', 'none').attr('stroke', css('--chart-frame'));
    svg.append('g').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).tickValues([0.8, 1, 1.2, 1.4, 1.6]).tickFormat(v => '×' + v.toFixed(1)).tickSize(4).tickPadding(6)).call(axisText, 17);
    svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(1)).attr('y2', y(1)).attr('stroke', '#333').attr('stroke-width', 1.2).attr('stroke-dasharray', '5 4');
    svg.append('text').attr('x', m.l + 10).attr('y', y(1) + 20).attr('font-size', 15).style('fill', css('--muted')).text('×1.0 = no pull');
    svg.append('text').attr('transform', `translate(26,${(m.t + H - m.b) / 2}) rotate(-90)`).attr('text-anchor', 'middle').attr('font-size', 20).text('Odds of coming next, per SD');
    svg.append('text').attr('x', m.l).attr('y', 30).attr('font-size', 21).attr('font-weight', 600).text('How much more likely is an option to come next if it is similar to…');
    cols.forEach(c => { svg.append('text').attr('x', x(c.k) + bw / 2).attr('y', H - m.b + 32).attr('text-anchor', 'middle').attr('font-size', 20).attr('font-weight', 600).text('…' + c.name); });
    svg.append('text').attr('x', W - m.r).attr('y', H - 8).attr('text-anchor', 'end').attr('font-size', 14).style('fill', css('--muted'))
      .text(`Which remaining option comes next, with value in every model · ${Lg.people} participant-scenarios, ${Lg.steps.toLocaleString()} steps · 95% CI, bootstrap over people`);
    const mark = (g, d, cx, col, solid, label) => {
      g.append('line').attr('x1', cx).attr('x2', cx).attr('y1', y(d[1])).attr('y2', y(d[2])).attr('stroke', col).attr('stroke-width', 3);
      g.append('circle').attr('cx', cx).attr('cy', y(d[0])).attr('r', 10).attr('fill', solid ? col : '#fff').attr('stroke', col).attr('stroke-width', 3);
      g.append('text').attr('x', cx).attr('y', y(d[2]) - 12).attr('text-anchor', 'middle').attr('font-size', 21).attr('font-weight', 700).style('fill', col).text('×' + d[0].toFixed(2));
      g.append('rect').attr('x', cx - 46).attr('y', m.t).attr('width', 92).attr('height', H - m.t - m.b).attr('fill', 'transparent')
        .on('mousemove', e => api.tip.show(e, `<b>${label}</b><br>×${d[0].toFixed(2)} <span class="k">[${d[1].toFixed(2)}, ${d[2].toFixed(2)}]</span>`)).on('mouseleave', api.tip.hide);
    };
    const gA = svg.append('g').style('opacity', 0), gJ = svg.append('g').style('opacity', 0);
    cols.forEach(c => {
      const cx = x(c.k) + bw / 2;
      if (c.k === 'last') mark(gA, c.alone, cx, ORANGE, true, 'Similar to the last option');
      else { mark(gA, c.alone, cx - 52, GREY, false, 'Similar to ' + c.name + ', on its own'); mark(gJ, c.joint, cx + 52, ORANGE, true, 'Similar to ' + c.name + ', once the last option is accounted for'); }
    });
    const key = svg.append('g').attr('transform', `translate(${x('back2') + 8},${m.t + 26})`);
    const kA = key.append('g').style('opacity', 0), kJ = key.append('g').attr('transform', 'translate(0,30)').style('opacity', 0);
    kA.append('circle').attr('r', 8).attr('fill', '#fff').attr('stroke', GREY).attr('stroke-width', 3); kA.append('text').attr('x', 18).attr('y', 6).attr('font-size', 18).text('on its own');
    kJ.append('circle').attr('r', 8).attr('fill', ORANGE).attr('stroke', ORANGE).attr('stroke-width', 3); kJ.append('text').attr('x', 18).attr('y', 6).attr('font-size', 18).text('once the last option is accounted for');
    return { update(s, info) { const t = info.first ? 0 : T; show(gA, !!s.alone, t); show(kA, !!s.alone, t); show(gJ, !!s.joint, t); show(kJ, !!s.joint, t); } };
  });

  /* =====================================================================================
   * accounts — Brownian walk, Lévy flight and structured search on the SAME footing
   * (window.ACCOUNTS, data/ratings/compare_accounts.py): each is a rule for which of the
   * person's own remaining options comes next, fitted on the same steps.
   * Left: people's step lengths (bars) and what each fitted rule predicts (lines).
   * Right: how well each rule predicts the next option (held-out log-likelihood over chance).
   * state: brownian, levy (left lines), next (right panel: the walks and value alone), plus (walk + value)
   * ===================================================================================== */
  Deck.chart('accounts', (el, o, api) => {
    const A = window.ACCOUNTS, { svg, W, H } = makeSvg(el);
    if (!A) { svg.append('text').attr('x', 20).attr('y', 30).text('accounts.js not loaded'); return { update() {} }; }
    const M = A.models, COL = { chance: '#8a8a8a', 'value only': '#4a66c9', brownian: '#8a3fb5', levy: '#d97a00', 'brownian + value': '#0b8a5f', 'levy + value': '#0b8a5f' };
    const m = { t: 112, b: 88 }, ph = H - m.t - m.b, lx0 = 74, lw = W * 0.37, rx0 = W * 0.655, rw = W - rx0 - 150;
    svg.append('text').attr('x', lx0 - 44).attr('y', 32).attr('font-size', 30).attr('font-weight', 700).text(o.title || 'Which account moves through the options like people do?');
    // ---- left: step lengths
    const gl = svg.append('g').attr('transform', `translate(${lx0},${m.t})`), BW = A.bin, nb = A.peopleHist.length;
    const x = d3.scaleLinear([0, nb * BW], [0, lw]), ymax = Math.ceil(d3.max(A.peopleHist.concat(M.brownian.hist, M.levy.hist, M.chance.hist)) / 5) * 5, y = d3.scaleLinear([0, ymax], [ph, 0]);
    gl.append('text').attr('x', 0).attr('y', -22).attr('font-size', 22).attr('font-weight', 600).text('How long are the steps?');
    gl.append('g').attr('transform', `translate(0,${ph})`).call(d3.axisBottom(x).ticks(6).tickSize(4)).call(axisText, 16);
    gl.append('g').call(d3.axisLeft(y).ticks(4).tickFormat(v => v + '%').tickSize(4)).call(axisText, 16);
    gl.append('text').attr('x', lw / 2).attr('y', ph + 46).attr('text-anchor', 'middle').attr('font-size', 18).text('Cosine distance between one option and the next');
    gl.selectAll('rect.pp').data(A.peopleHist).join('rect').attr('class', 'pp').attr('x', (d, i) => x(i * BW) + 1).attr('width', x(BW) - 2).attr('y', d => y(d)).attr('height', d => ph - y(d)).attr('fill', '#c9ccd3')
      .on('mousemove', (e, d) => api.tip.show(e, `<b>People</b><br>${d.toFixed(1)}% <span class="k">of ${A.steps.toLocaleString()} steps</span>`)).on('mouseleave', api.tip.hide);
    const line = d3.line().x((d, i) => x((i + 0.5) * BW)).y(d => y(d)).curve(d3.curveMonotoneX), L = {};
    const KEY = [['people', 'People', '#9a9ea8'], ['chance', 'Random order', COL.chance], ['brownian', 'Brownian walk', COL.brownian], ['levy', 'Lévy flight', COL.levy]];
    KEY.forEach(([k, name, col], i) => {
      const g = L[k] = gl.append('g').style('opacity', k === 'people' || k === 'chance' ? 1 : 0);
      if (k !== 'people') g.append('path').attr('d', line(M[k].hist)).attr('fill', 'none').attr('stroke', col).attr('stroke-width', k === 'chance' ? 2.5 : 3.5).attr('stroke-dasharray', k === 'chance' ? '6 5' : null);
      const ky = 10 + 30 * i;
      if (k === 'people') g.append('rect').attr('x', 6).attr('y', ky - 8).attr('width', 26).attr('height', 14).attr('fill', '#c9ccd3');
      else g.append('line').attr('x1', 6).attr('x2', 32).attr('y1', ky).attr('y2', ky).attr('stroke', col).attr('stroke-width', k === 'chance' ? 2.5 : 3.5).attr('stroke-dasharray', k === 'chance' ? '6 5' : null);
      const lab = g.append('text').attr('x', 40).attr('y', ky + 6).attr('font-size', 17).attr('font-weight', 600).style('fill', k === 'people' ? css('--chart-text') : col).text(name);
      if (k !== 'people') lab.append('tspan').attr('dx', 10).attr('font-size', 15).attr('font-weight', 400).style('fill', css('--muted')).text(`off by ${M[k].misfit.toFixed(1)}%`);
    });
    // ---- right: which option comes next
    const gr = svg.append('g').attr('transform', `translate(${rx0},${m.t})`).style('opacity', 0);
    const ROWS = [['value only', 'Value alone'], ['brownian', 'Brownian walk'], ['levy', 'Lévy flight'], ['brownian + value', 'Brownian walk + value', '= structured search'], ['levy + value', 'Lévy flight + value']];
    const yb = d3.scaleBand(ROWS.map(r => r[0]), [0, ph]).paddingInner(0.34).paddingOuter(0.2), xg = d3.scaleLinear([0, 230], [0, rw]), bh = yb.bandwidth();
    gr.append('text').attr('x', -rx0 + lx0 + lw + 64).attr('y', -22).attr('font-size', 22).attr('font-weight', 600).text('Which option comes next?');
    gr.append('g').attr('transform', `translate(0,${ph})`).call(d3.axisBottom(xg).tickValues([0, 50, 100, 150, 200]).tickFormat(v => v ? '+' + v : 'chance').tickSize(4)).call(axisText, 16);
    gr.append('line').attr('y1', 0).attr('y2', ph).attr('stroke', css('--chart-frame'));
    gr.append('text').attr('x', rw / 2).attr('y', ph + 46).attr('text-anchor', 'middle').attr('font-size', 18).text('Better prediction → (held-out log-likelihood over chance)');
    const R = {};
    ROWS.forEach(([k, name, sub]) => {
      const g = R[k] = gr.append('g').attr('transform', `translate(0,${yb(k)})`).style('opacity', 0), d = M[k], c = d.cvGain, col = COL[k];
      g.append('text').attr('x', -12).attr('y', bh / 2 + (sub ? -3 : 6)).attr('text-anchor', 'end').attr('font-size', 18).attr('font-weight', 600).text(name);
      if (sub) g.append('text').attr('x', -12).attr('y', bh / 2 + 17).attr('text-anchor', 'end').attr('font-size', 15.5).attr('font-weight', 600).style('fill', col).text(sub);
      g.append('rect').attr('width', xg(c[0])).attr('height', bh).attr('fill', col).attr('opacity', k === 'levy + value' ? 0.6 : 0.9);
      g.append('line').attr('x1', xg(c[1])).attr('x2', xg(c[2])).attr('y1', bh / 2).attr('y2', bh / 2).attr('stroke', '#222').attr('stroke-width', 2);
      g.append('text').attr('x', xg(c[2]) + 10).attr('y', bh / 2 - 2).attr('font-size', 19).attr('font-weight', 700).style('fill', col).text('+' + Math.round(c[0]));
      g.append('text').attr('x', xg(c[2]) + 10).attr('y', bh / 2 + 16).attr('font-size', 13.5).style('fill', css('--muted')).text(`right ${Math.round(100 * d.top)}% of the time`);
      g.append('rect').attr('x', -200).attr('width', rw + 340).attr('height', bh).attr('fill', 'transparent')
        .on('mousemove', e => api.tip.show(e, `<b>${name}</b><br><span class="k">held-out log-likelihood over chance</span> +${c[0].toFixed(1)} <span class="k">[${c[1].toFixed(0)}, ${c[2].toFixed(0)}]</span><br><span class="k">top candidate is the next option</span> ${(100 * d.top).toFixed(1)}% <span class="k">(chance ${(100 * M.chance.top).toFixed(1)}%)</span><br><span class="k">step lengths off by</span> ${d.misfit.toFixed(1)}%`)).on('mouseleave', api.tip.hide);
    });
    svg.append('text').attr('x', W - 8).attr('y', H - 6).attr('text-anchor', 'end').attr('font-size', 13.5).style('fill', css('--muted'))
      .text(`Each account picks among the person’s own remaining options · ${A.steps.toLocaleString()} steps, ${A.participants} participants · fitted on five scenarios, scored on the sixth · 95% CI over participants`);
    return { update(s, info) {
      const t = info.first ? 0 : T;
      show(L.brownian, !!s.brownian, t); show(L.levy, !!s.levy, t); show(gr, !!s.next, t);
      ['value only', 'brownian', 'levy'].forEach(k => show(R[k], !!s.next, t)); ['brownian + value', 'levy + value'].forEach(k => show(R[k], !!s.plus, t));
    } };
  });

  Deck.chart('ordermodel', (el, o, api) => {
    const O = window.ORDER_HUMAN, A = window.ORDER, { svg, W, H } = makeSvg(el);
    if (!O || !A) { svg.append('text').attr('x', 20).attr('y', 30).text('order_human.js / order.js not loaded'); return { update() {} }; }
    const RTD = window.RT, gap = 46, lw = RTD ? W * 0.385 : (W - 70) * 0.56, rw = RTD ? W * 0.27 : W - 70 - lw, tw = W - lw - rw - 2 * gap, m = { t: 46, b: 96 }, y0 = H - m.b, y1 = m.t, GREY = '#8a8a8a';
    const p3 = p => (p < 0.001 ? 'p < .001' : 'p = ' + p.toFixed(3).replace(/^0/, ''));
    const stat = S => `${S.slope.mean.toFixed(2)} per option, t(${S.slope.df}) = ${S.slope.t.toFixed(2)}, ${p3(S.slope.p)}`;
    // left: value by generation number
    const L = svg.append('g').style('opacity', 0), lx0 = 76, lx1 = lw - 8, G = O.byGen, GA = A.byGen, nH = d3.max(G, d => d.gen), nA = Math.max(nH, d3.max(GA, d => d.gen));   // the Sonnet data reach further: the axis grows to them
    const x = d3.scaleLinear([0.4, nH + 0.6], [lx0, lx1]), y = d3.scaleLinear([38, 95], [y0, y1]);
    L.append('text').attr('x', lx0).attr('y', 26).attr('font-size', 22).attr('font-weight', 600).text('Later options are worse');
    L.append('rect').attr('x', lx0).attr('y', y1).attr('width', lx1 - lx0).attr('height', y0 - y1).attr('fill', 'none').attr('stroke', css('--chart-frame'));
    const gxa = L.append('g').attr('transform', `translate(0,${y0})`);
    L.append('g').attr('transform', `translate(${lx0},0)`).call(d3.axisLeft(y).ticks(5).tickSize(4).tickPadding(6)).call(axisText, 15);
    L.append('text').attr('x', (lx0 + lx1) / 2).attr('y', y0 + 44).attr('text-anchor', 'middle').attr('font-size', 19).text('Order the option came to mind');
    L.append('text').attr('transform', `translate(22,${(y0 + y1) / 2}) rotate(-90)`).attr('text-anchor', 'middle').attr('font-size', 19).text('Value of the option (0–100)');
    const LA = L.append('g').style('opacity', 0).style('pointer-events', 'none');                       // the full dataset, Sonnet's ratings
    const aPath = LA.append('path').attr('fill', 'none').attr('stroke', GREY).attr('stroke-width', 2).attr('stroke-dasharray', '6 4');
    const aDots = LA.selectAll('circle').data(GA).join('circle').attr('cy', d => y(d.value)).attr('r', 4).attr('fill', '#fff').attr('stroke', GREY).attr('stroke-width', 1.6);
    LA.append('text').attr('x', lx0 + 12).attr('y', y0 - 34).attr('font-size', 15).style('fill', '#666').text(`Generalizes to every option (Sonnet’s ratings, ${A.options.toLocaleString()})`);
    LA.append('text').attr('x', lx0 + 12).attr('y', y0 - 13).attr('font-size', 15).attr('font-family', css('--font-mono')).style('fill', '#666').text(stat(A));
    const hPath = L.append('path').attr('fill', 'none').attr('stroke', '#333').attr('stroke-width', 2);
    const pt = L.selectAll('g.pt').data(G).join('g').attr('class', 'pt');
    const hErr = pt.append('line').attr('y1', d => y(d.value - d.se)).attr('y2', d => y(d.value + d.se)).attr('stroke', '#333').attr('stroke-width', 1.5);
    const hDot = pt.append('circle').attr('cy', d => y(d.value)).attr('r', 6).attr('fill', '#7b93e0').attr('stroke', '#222');
    const hHit = pt.append('rect').attr('y', y1).attr('width', 28).attr('height', y0 - y1).attr('fill', 'transparent')
      .on('mousemove', (e, d) => { const a = A.byGen.find(q => q.gen === d.gen);
        api.tip.show(e, `<b>Option ${d.gen}</b><br><span class="k">own rating</span> ${d.value.toFixed(1)} <span class="k">± ${d.se.toFixed(1)} (${d.n} rated)</span>` + (a ? `<br><span class="k">Sonnet, every option</span> ${a.value.toFixed(1)} <span class="k">(${a.n})</span>` : '')); }).on('mouseleave', api.tip.hide);
    L.append('text').attr('x', lx1 - 10).attr('y', y1 + 24).attr('text-anchor', 'end').attr('font-size', 15).attr('font-family', css('--font-mono')).text(stat(O));
    L.append('text').attr('x', lx1 - 10).attr('y', y1 + 46).attr('text-anchor', 'end').attr('font-size', 14).style('fill', css('--muted')).text(`own ratings · ${O.options.toLocaleString()} options · mean ± 1 SE`);
    function layX(n, t) {                               // the x axis runs to option n
      x.domain([0.4, n + 0.6]); const line = d3.line().x(d => x(d.gen)).y(d => y(d.value)), tr = sel => sel.interrupt('x').transition('x').duration(t);
      tr(gxa).call(d3.axisBottom(x).tickValues(d3.range(1, n + 1)).tickFormat(d3.format('d')).tickSize(4).tickPadding(6)).on('end', () => gxa.call(axisText, 15)); gxa.call(axisText, 15);
      tr(hPath).attr('d', line(G)); tr(hErr).attr('x1', d => x(d.gen)).attr('x2', d => x(d.gen)); tr(hDot).attr('cx', d => x(d.gen)); hHit.attr('x', d => x(d.gen) - 14);
      tr(aPath).attr('d', line(GA)); tr(aDots).attr('cx', d => x(d.gen));
    }
    layX(nH, 0);
    // right: the choice model
    const R = svg.append('g').attr('transform', `translate(${lw + gap},0)`).style('opacity', 0), rx0 = 58, rx1 = rw - 4;
    const row = (S, i) => ({ b: S.logit.models.both.b[i], lo: S.logit.ci[i ? 'similarity' : 'value'][0], hi: S.logit.ci[i ? 'similarity' : 'value'][1] });
    const rows = [{ name: 'Its value', sub: '', col: '#7b93e0', ...row(O, 0), all: row(A, 0) }, { name: 'Its similarity', sub: 'to the last option', col: '#e0907b', ...row(O, 1), all: row(A, 1) }];
    const xb = d3.scaleBand(rows.map(r => r.name), [rx0, rx1]).padding(0.3), yo = d3.scaleLinear([1, 1.8], [y0, y1]), E = Math.exp;
    R.append('text').attr('x', rx0).attr('y', 26).attr('font-size', 22).attr('font-weight', 600).text('What comes next');
    R.append('rect').attr('x', rx0).attr('y', y1).attr('width', rx1 - rx0).attr('height', y0 - y1).attr('fill', 'none').attr('stroke', css('--chart-frame'));
    R.append('g').attr('transform', `translate(${rx0},0)`).call(d3.axisLeft(yo).tickValues([1, 1.2, 1.4, 1.6]).tickFormat(v => '×' + v.toFixed(1)).tickSize(4).tickPadding(6)).call(axisText, 15);
    R.append('text').attr('transform', `translate(14,${(y0 + y1) / 2}) rotate(-90)`).attr('text-anchor', 'middle').attr('font-size', 19).text('Odds of coming next, per SD');
    const bar = R.selectAll('g.bar').data(rows).join('g').attr('class', 'bar'), bw = xb.bandwidth() * 0.56, cx = r => xb(r.name) + bw / 2, ax = r => xb(r.name) + bw + 12;
    bar.append('rect').attr('x', r => xb(r.name)).attr('width', bw).attr('y', r => yo(E(r.b))).attr('height', r => y0 - yo(E(r.b))).attr('fill', r => r.col).attr('stroke', '#222')
      .on('mousemove', (e, r) => api.tip.show(e, `<b>${r.name} ${r.sub}</b><br><span class="k">own ratings: odds</span> ×${E(r.b).toFixed(2)} <span class="k">(95% ×${E(r.lo).toFixed(2)}–×${E(r.hi).toFixed(2)})</span><br><span class="k">every option, Sonnet:</span> ×${E(r.all.b).toFixed(2)} <span class="k">(×${E(r.all.lo).toFixed(2)}–×${E(r.all.hi).toFixed(2)})</span>`)).on('mouseleave', api.tip.hide);
    bar.append('line').attr('x1', cx).attr('x2', cx).attr('y1', r => yo(E(r.lo))).attr('y2', r => yo(E(r.hi))).attr('stroke', '#111').attr('stroke-width', 2.2);
    bar.append('text').attr('x', cx).attr('y', r => yo(E(r.hi)) - 26).attr('text-anchor', 'middle').attr('font-size', 22).attr('font-weight', 600).text(r => '×' + E(r.b).toFixed(2));
    bar.append('text').attr('x', cx).attr('y', r => yo(E(r.hi)) - 8).attr('text-anchor', 'middle').attr('font-size', 13).attr('font-family', css('--font-mono')).text(r => `[${E(r.lo).toFixed(2)}, ${E(r.hi).toFixed(2)}]`);
    bar.append('text').attr('x', r => xb(r.name) + xb.bandwidth() / 2).attr('y', y0 + 24).attr('text-anchor', 'middle').attr('font-size', 17).text(r => r.name);
    bar.append('text').attr('x', r => xb(r.name) + xb.bandwidth() / 2).attr('y', y0 + 44).attr('text-anchor', 'middle').attr('font-size', 15).style('fill', css('--muted')).text(r => r.sub);
    const RA = bar.append('g').style('opacity', 0);                                                        // the full dataset, beside each bar
    RA.append('line').attr('x1', ax).attr('x2', ax).attr('y1', r => yo(E(r.all.lo))).attr('y2', r => yo(E(r.all.hi))).attr('stroke', GREY).attr('stroke-width', 2);
    RA.append('circle').attr('cx', ax).attr('cy', r => yo(E(r.all.b))).attr('r', 5).attr('fill', '#fff').attr('stroke', GREY).attr('stroke-width', 2);
    RA.append('text').attr('x', r => ax(r) + 9).attr('y', r => yo(E(r.all.b)) + 5).attr('font-size', 14).attr('font-weight', 600).style('fill', '#666').text(r => '×' + E(r.all.b).toFixed(2));
    // third panel: a longer pause before a longer jump
    const Tm = svg.append('g').attr('transform', `translate(${lw + rw + 2 * gap},0)`).style('opacity', 0);
    if (RTD) {
      const tx0 = 58, tx1 = tw - 4, B = RTD.bins, xt = d3.scaleLinear([0.15, 1.0], [tx0, tx1]), yt = d3.scaleLinear([0.9, 2.1], [y0, y1]);
      Tm.append('text').attr('x', tx0).attr('y', 26).attr('font-size', 22).attr('font-weight', 600).text('Bigger jumps are slower');
      Tm.append('rect').attr('x', tx0).attr('y', y1).attr('width', tx1 - tx0).attr('height', y0 - y1).attr('fill', 'none').attr('stroke', css('--chart-frame'));
      Tm.append('g').attr('transform', `translate(0,${y0})`).call(d3.axisBottom(xt).tickValues([0.2, 0.4, 0.6, 0.8, 1]).tickFormat(d3.format('.1f')).tickSize(4).tickPadding(6)).call(axisText, 15);
      Tm.append('g').attr('transform', `translate(${tx0},0)`).call(d3.axisLeft(yt).tickValues([1, 1.2, 1.4, 1.6, 1.8, 2]).tickFormat(v => v.toFixed(1) + 's').tickSize(4).tickPadding(6)).call(axisText, 15);
      Tm.append('text').attr('x', (tx0 + tx1) / 2).attr('y', y0 + 44).attr('text-anchor', 'middle').attr('font-size', 17).text('Distance from the last option');
      Tm.append('text').attr('transform', `translate(14,${(y0 + y1) / 2}) rotate(-90)`).attr('text-anchor', 'middle').attr('font-size', 19).text('Thinking time');
      Tm.append('path').attr('fill', 'none').attr('stroke', '#333').attr('stroke-width', 2).attr('d', d3.line().x(d => xt(d.x)).y(d => yt(d.sec))(B));
      const tp = Tm.selectAll('g.tp').data(B).join('g').attr('class', 'tp');
      tp.append('line').attr('x1', d => xt(d.x)).attr('x2', d => xt(d.x)).attr('y1', d => yt(d.lo)).attr('y2', d => yt(d.hi)).attr('stroke', '#333').attr('stroke-width', 1.5);
      tp.append('circle').attr('cx', d => xt(d.x)).attr('cy', d => yt(d.sec)).attr('r', 6).attr('fill', '#e0907b').attr('stroke', '#222')
        .on('mousemove', (e, d) => api.tip.show(e, `<b>Jumps of about ${d.x.toFixed(2)}</b><br><span class="k">thinking time</span> ${d.sec.toFixed(2)} s <span class="k">(${d.lo.toFixed(2)}–${d.hi.toFixed(2)})</span><br><span class="k">${d.n} options</span>`)).on('mouseleave', api.tip.hide);
      const sg = v => (v > 0 ? '+' : '') + v;
      Tm.append('text').attr('x', tx0 + 10).attr('y', y1 + 24).attr('font-size', 15).attr('font-family', css('--font-mono')).text(`${sg(RTD.pct)}% per SD [${sg(RTD.ci[0])}, ${sg(RTD.ci[1])}]`);
      Tm.append('text').attr('x', tx0 + 10).attr('y', y1 + 44).attr('font-size', 13).style('fill', css('--muted')).text(`${RTD.n.toLocaleString()} options · within person`);
      Tm.append('text').attr('x', (tx0 + tx1) / 2).attr('y', y0 + 70).attr('text-anchor', 'middle').attr('font-size', 13).style('fill', css('--muted')).text('thinking time = time not spent typing');
    }
    const pc = v => Math.round(100 * v) + '%';
    R.append('text').attr('x', rx1 - 8).attr('y', y1 + 20).attr('text-anchor', 'end').attr('font-size', 13).style('fill', css('--muted')).text(`one model · ${O.logit.n.toLocaleString()} steps · 95%`);
    const note = R.append('text').attr('x', (rx0 + rx1) / 2).attr('y', y0 + 70).attr('text-anchor', 'middle').attr('font-size', 14).style('fill', css('--muted'));
    let wasFull = false;
    return { update(s, info) {
      const t = info.first ? 0 : T * 1.4, f = !!s.full;
      L.transition().duration(t).style('opacity', s.value ? 1 : 0); R.transition().duration(t).style('opacity', s.odds ? 1 : 0);
      L.style('pointer-events', s.value ? null : 'none'); R.style('pointer-events', s.odds ? null : 'none');
      if (f !== wasFull) { wasFull = f; layX(f ? nA : nH, t); }
      Tm.transition().duration(t).style('opacity', s.time ? 1 : 0); Tm.style('pointer-events', s.time ? null : 'none');
      LA.transition().duration(t).style('opacity', f ? 1 : 0); RA.transition().duration(t).style('opacity', f ? 1 : 0);
      note.attr('font-size', 13).text(f ? `○ every option, Sonnet’s ratings (${A.logit.n.toLocaleString()} steps)` : `right ${pc(O.hit.both)} of the time (chance ${pc(O.hit.chance)})`);
    } };
  });

  /* =====================================================================================
   * People and models side by side (window.ORDER_LLM from ratings/analyze_llm.py,
   * window.RETURNS from data/build-llm-space.py). One colour per group everywhere.
   * ===================================================================================== */
  const GROUPS = [['humans', 'People', '#3d5fc4'], ['claude-sonnet-5', 'Claude Sonnet 5', '#d97757'], ['gpt-5.6-terra', 'GPT-5.6 Terra', '#17936f']];
  function groupKey(svg, x, y, show) {
    const g = svg.append('g').attr('transform', `translate(${x},${y})`); let kx = 0;
    GROUPS.filter(d => !show || show.includes(d[0])).forEach(([k, name, col]) => { const i = g.append('g').attr('transform', `translate(${kx},0)`);
      i.append('circle').attr('cx', 7).attr('cy', -5).attr('r', 7).attr('fill', col); const t = i.append('text').attr('x', 21).attr('font-size', 17).text(name); kx += 21 + t.node().getComputedTextLength() + 26; });
    return g;
  }

  /* The switch between the two models that the comparison slides share: fills [data-model-toggle] in the section
   * (or a corner of the figure) and calls back with the chosen model's key. People are always shown. */
  function modelSwitch(el, sec, start, onPick) {
    const models = GROUPS.slice(1), hostEl = sec.querySelector('[data-model-toggle]');
    const c = hostEl ? d3.select(hostEl).classed('fig-ctl inline chips', true) : control(el, 'right:6px;top:0;').classed('chips', true).style('opacity', 1);
    if (hostEl) Deck.stopKeys(hostEl);
    const b = c.selectAll('button.m').data(models).join('button').attr('class', 'm').attr('type', 'button').style('padding', '3px 12px').html(d => `<i style="background:${d[2]}"></i>${d[1]}`)
      .on('click', (e, d) => { b.classed('on', x => x === d); onPick(d[0]); e.currentTarget.blur(); });
    b.classed('on', d => d[0] === start);
  }

  /* llmcompare — the sampling analysis for people and ONE model (a switch picks which; Claude to start),
   * on the three shared scenarios. Left: value by position (mean ± 1 SE). Right: the choice model's two odds (95%).
   * spec: model (key to start on)   state: model (show the model beside people), odds (right panel) */
  Deck.chart('llmcompare', (el, o, api) => {
    const O = window.ORDER_LLM, { svg, W, H } = makeSvg(el);
    if (!O) { svg.append('text').attr('x', 20).attr('y', 30).text('order_llm.js is not loaded'); return { update() {} }; }
    const gap = 64, lw = (W - gap) * 0.52, rw = W - gap - lw, m = { t: 72, b: 70 }, y0 = H - m.b, y1 = m.t, E = Math.exp;
    let mdl = o.model || GROUPS[1][0], st = {};
    const root = svg.append('g');
    function render(animate) {
      root.selectAll('*').remove();
      const G = GROUPS.filter(g => g[0] === 'humans' || g[0] === mdl), t = animate ? T : 0;
      groupKey(root, 76, 22, G.map(g => g[0]));
      const L = root.append('g'), lx0 = 76, lx1 = lw - 6, x = d3.scaleLinear([0.4, 16.6], [lx0, lx1]), y = d3.scaleLinear([30, 95], [y0, y1]);
      L.append('text').attr('x', lx0).attr('y', y1 - 12).attr('font-size', 20).attr('font-weight', 600).text('Both start with their best options');
      L.append('rect').attr('x', lx0).attr('y', y1).attr('width', lx1 - lx0).attr('height', y0 - y1).attr('fill', 'none').attr('stroke', css('--chart-frame'));
      L.append('g').attr('transform', `translate(0,${y0})`).call(d3.axisBottom(x).tickValues(d3.range(1, 17)).tickFormat(d3.format('d')).tickSize(4).tickPadding(6)).call(axisText, 14);
      L.append('g').attr('transform', `translate(${lx0},0)`).call(d3.axisLeft(y).ticks(6).tickSize(4).tickPadding(6)).call(axisText, 14);
      L.append('text').attr('x', (lx0 + lx1) / 2).attr('y', y0 + 42).attr('text-anchor', 'middle').attr('font-size', 18).text('Position in the sequence of options');
      L.append('text').attr('transform', `translate(22,${(y0 + y1) / 2}) rotate(-90)`).attr('text-anchor', 'middle').attr('font-size', 18).text('Value of the option (0–100)');
      G.forEach(([k, name, col], gi) => {
        const on = k === 'humans' || st.model, g = L.append('g').style('opacity', on ? 1 : 0).style('pointer-events', on ? null : 'none'), D = O[k].byPos;
        g.append('path').attr('fill', 'none').attr('stroke', col).attr('stroke-width', 2.4).attr('d', d3.line().x(d => x(d.gen)).y(d => y(d.value))(D));
        g.selectAll('line').data(D).join('line').attr('x1', d => x(d.gen)).attr('x2', d => x(d.gen)).attr('y1', d => y(d.value - d.se)).attr('y2', d => y(d.value + d.se)).attr('stroke', col).attr('stroke-width', 1.4);
        g.selectAll('circle').data(D).join('circle').attr('cx', d => x(d.gen)).attr('cy', d => y(d.value)).attr('r', 5).attr('fill', col).attr('stroke', '#fff')
          .on('mousemove', (e, d) => api.tip.show(e, `<b>${name}</b> <span class="k">· option ${d.gen}</span><br><span class="k">mean value</span> ${d.value.toFixed(1)} <span class="k">± ${d.se.toFixed(1)} (${d.n} sequences)</span>`)).on('mouseleave', api.tip.hide);
        g.append('text').attr('x', lx0 + 12).attr('y', y0 - 12 - (G.length - 1 - gi) * 20).attr('font-size', 14).attr('font-family', css('--font-mono')).style('fill', col)
          .text(`${O[k].slope.mean.toFixed(2)} per option, falls in ${Math.round(100 * O[k].slope.negative)}% of ${O[k].sequences} ${k === 'humans' ? 'people × scenarios' : 'runs'}`);
      });
      const R = root.append('g').attr('transform', `translate(${lw + gap},0)`).style('opacity', st.odds ? 1 : 0).style('pointer-events', st.odds ? null : 'none'), rx0 = 62, rx1 = rw - 4;
      const preds = ['Its value', 'Its similarity to the last option'], xo = d3.scaleBand(preds, [rx0, rx1]).padding(0.2), xi = d3.scaleBand(G.map(g => g[0]), [0, xo.bandwidth()]).padding(0.16), yo = d3.scaleLinear([1, 2], [y0, y1]);
      R.append('text').attr('x', rx0).attr('y', y1 - 12).attr('font-size', 20).attr('font-weight', 600).text('Two pulls on what comes next');
      R.append('rect').attr('x', rx0).attr('y', y1).attr('width', rx1 - rx0).attr('height', y0 - y1).attr('fill', 'none').attr('stroke', css('--chart-frame'));
      R.append('g').attr('transform', `translate(${rx0},0)`).call(d3.axisLeft(yo).tickValues([1, 1.2, 1.4, 1.6, 1.8, 2]).tickFormat(v => '×' + v.toFixed(1)).tickSize(4).tickPadding(6)).call(axisText, 14);
      R.append('text').attr('transform', `translate(14,${(y0 + y1) / 2}) rotate(-90)`).attr('text-anchor', 'middle').attr('font-size', 18).text('Odds of coming next, per SD');
      preds.forEach((p, pi) => {
        R.append('text').attr('x', xo(p) + xo.bandwidth() / 2).attr('y', y0 + 26).attr('text-anchor', 'middle').attr('font-size', 17).text(p);
        G.forEach(([k, name, col]) => {
          const b = O[k].logit.b[pi], c = O[k].logit.ci[pi], bx = xo(p) + xi(k), cx = bx + xi.bandwidth() / 2, cap = v => yo(Math.min(2, E(v)));
          R.append('rect').attr('x', bx).attr('width', xi.bandwidth()).attr('y', cap(b)).attr('height', y0 - cap(b)).attr('fill', col).attr('fill-opacity', .85).attr('stroke', '#222')
            .on('mousemove', e => api.tip.show(e, `<b>${name}</b><br><span class="k">${p}: odds</span> ×${E(b).toFixed(2)} <span class="k">per SD (95% ×${E(c[0]).toFixed(2)}–×${E(c[1]).toFixed(2)})</span><br><span class="k">${O[k].logit.n.toLocaleString()} steps, ${O[k].sequences} sequences</span>`)).on('mouseleave', api.tip.hide);
          R.append('line').attr('x1', cx).attr('x2', cx).attr('y1', cap(c[0])).attr('y2', cap(c[1])).attr('stroke', '#111').attr('stroke-width', 2);
          R.append('text').attr('x', cx).attr('y', cap(c[1]) - 22).attr('text-anchor', 'middle').attr('font-size', 17).attr('font-weight', 600).text('×' + E(b).toFixed(2));
          R.append('text').attr('x', cx).attr('y', cap(c[1]) - 6).attr('text-anchor', 'middle').attr('font-size', 12).attr('font-family', css('--font-mono')).text(`[${E(c[0]).toFixed(2)}, ${E(c[1]).toFixed(2)}]`);
        });
      });
      root.append('text').attr('x', W - 4).attr('y', H - 6).attr('text-anchor', 'end').attr('font-size', 12.5).style('fill', '#999')
        .text(`Brian, Erica and Shania · first 16 options at most · models at ${O.level || 'one'} reasoning effort · value = Claude Sonnet’s ratings of probability, morality and normality for everyone · 95% intervals`);
      if (animate) root.style('opacity', 0).transition().duration(t).style('opacity', 1);
    }
    modelSwitch(el, api.section, mdl, k => { mdl = k; st = Object.assign({}, st, { model: true }); render(true); });
    return { update(s, info) { st = s; render(!info.first); } };
  });

  /* returns — does a sequence come back to a kind of option it has already used? People and ONE model (a switch).
   * Of options 2..N of each sequence: the share that stay in the kind of the option just before, the share that
   * return to a kind used earlier and then left, and how many different kinds the first N options cover.
   * A dashed tick on a bar marks the same sequences in shuffled order. A menu changes how "kinds" are defined.
   * spec: model   state: show (how many of the three panels are visible) */
  Deck.chart('returns', (el, o, api) => {
    const Rt = window.RETURNS, { svg, W, H } = makeSvg(el);
    if (!Rt) { svg.append('text').attr('x', 20).attr('y', 30).text('returns.js is not loaded'); return { update() {} }; }
    const NAMES = { balanced10: '10 kinds, from equal numbers of people’s, Claude’s and GPT’s options', balanced15: '15 kinds, balanced the same way', people10: '10 kinds, defined by people’s options alone',
      k10: '10 kinds, from all options pooled', k6: '6 kinds, pooled', k15: '15 kinds, pooled', k25: '25 kinds, pooled' };
    let cl = Rt.main, mdl = o.model || GROUPS[1][0], k = 3;
    const m = { l: 70, r: 10, t: 78, b: 64 }, gap = 56, pw = (W - m.l - m.r - 2 * gap) / 3, y0 = H - m.b, y1 = m.t, root = svg.append('g');
    function render(animate) {
      root.selectAll('*').remove();
      const G = GROUPS.filter(g => g[0] === 'humans' || g[0] === mdl), B = Rt.by[cl];
      groupKey(root, m.l, 22, G.map(g => g[0]));
      [['stay', 'Stays in the same kind', 'as the option just before', v => Math.round(100 * v) + '%', 0.4, 'shufStay'], ['return', 'Returns to an earlier kind', 'one used before, then left', v => Math.round(100 * v) + '%', 0.4, 'shufReturn'],
        ['distinct', 'Different kinds covered', `in the first ${Rt.match} options`, v => (v * Rt.match).toFixed(1), 1, null]].forEach(([key, title, sub, fmt, max, sk], i) => {
        const g = root.append('g').attr('transform', `translate(${m.l + i * (pw + gap)},0)`).style('opacity', i < k ? 1 : 0).style('pointer-events', i < k ? null : 'none');
        const xb = d3.scaleBand(G.map(d => d[0]), [0, pw]).padding(0.28), y = d3.scaleLinear([0, max], [y0, y1]);
        g.append('text').attr('x', 0).attr('y', y1 - 28).attr('font-size', 20).attr('font-weight', 600).text(title);
        g.append('text').attr('x', 0).attr('y', y1 - 8).attr('font-size', 15).style('fill', css('--muted')).text(sub);
        g.append('rect').attr('y', y1).attr('width', pw).attr('height', y0 - y1).attr('fill', 'none').attr('stroke', css('--chart-frame'));
        g.append('g').call(d3.axisLeft(y).ticks(4).tickFormat(key === 'distinct' ? v => (v * Rt.match).toFixed(0) : d3.format('.0%')).tickSize(4).tickPadding(5)).call(axisText, 14);
        G.forEach(d => { const v = B[d[0]][key], cx = xb(d[0]) + xb.bandwidth() / 2;
          g.append('rect').attr('x', xb(d[0])).attr('width', xb.bandwidth()).attr('y', y(v[0])).attr('height', y0 - y(v[0])).attr('fill', d[2]).attr('fill-opacity', .85).attr('stroke', '#222')
            .on('mousemove', e => api.tip.show(e, `<b>${d[1]}</b><br>${fmt(v[0])} <span class="k">(95% ${fmt(v[1])}–${fmt(v[2])})</span>` + (sk ? `<br><span class="k">shuffled order</span> ${fmt(B[d[0]][sk])}` : '') + `<br><span class="k">${B[d[0]].n} sequences</span>`)).on('mouseleave', api.tip.hide);
          g.append('line').attr('x1', cx).attr('x2', cx).attr('y1', y(v[1])).attr('y2', y(v[2])).attr('stroke', '#111').attr('stroke-width', 2);
          if (sk) g.append('line').attr('x1', xb(d[0]) - 6).attr('x2', xb(d[0]) + xb.bandwidth() + 6).attr('y1', y(B[d[0]][sk])).attr('y2', y(B[d[0]][sk])).attr('stroke', '#000').attr('stroke-width', 2.5).attr('stroke-dasharray', '5 3');
          g.append('text').attr('x', cx).attr('y', y(v[2]) - 8).attr('text-anchor', 'middle').attr('font-size', 18).attr('font-weight', 600).text(fmt(v[0]));
          g.append('text').attr('x', cx).attr('y', y0 + 22).attr('text-anchor', 'middle').attr('font-size', 15).text(d[1]);
        });
      });
      root.append('text').attr('x', m.l).attr('y', H - 8).attr('font-size', 13.5).style('fill', '#777')
        .text(`dashed line: the same options in shuffled order · options 2–${Rt.match} of each sequence · models at ${Rt.level || 'one'} effort · kinds: ${NAMES[cl] || cl}`);
      if (animate) root.style('opacity', 0).transition().duration(T).style('opacity', 1);
    }
    const ctl = control(el, 'right:6px;top:-4px;'); ctl.append('span').text('kinds');
    const sel = ctl.append('select').style('max-width', '330px'); Object.keys(NAMES).filter(n => Rt.by[n]).forEach(n => sel.append('option').attr('value', n).text(NAMES[n]));
    sel.property('value', cl).on('change', function () { cl = this.value; render(true); });
    modelSwitch(el, api.section, mdl, key => { mdl = key; render(true); });
    return { update(s, info) { k = s.show ?? 3; render(false); } };
  });

  /* =====================================================================================
   * jointspace — where in the option space people and the models sample (window.JOINT,
   * from data/build-joint-space.py: people's options and the models' WHOLE lists in one
   * embedding space).
   * Left: a map (2-D UMAP of a balanced sample), a dot per option coloured by who gave it.
   * Right: the kinds of option (clusters), a row each, with the share of each source's
   * options that are of that kind; sorted from "people's" to "the models'".
   * Hover a row to pick its options out on the map; hover a dot for the option.
   * Controls: scenario menu ([data-scenario-menu] in the section), switches for the three
   * sources, and the models' depth (first 16 options / whole list).
   * spec:  scenario   state: sources ([keys] shown), kinds (the right panel), depth ('first' | 'all')
   * ===================================================================================== */
  Deck.chart('jointspace', (el, o, api) => {
    const J = window.JOINT, D = window.TALK_DATA, sec = api.section, { svg, W, H } = makeSvg(el);
    if (!J) { svg.append('text').attr('x', 20).attr('y', 30).text('joint.js is not loaded'); return { update() {} }; }
    const keys = GROUPS.map(g => g[0]), col = Object.fromEntries(GROUPS.map(g => [g[0], g[2]])), nm = Object.fromEntries(GROUPS.map(g => [g[0], g[1]]));
    let sc = String(o.scenario), shown = new Set(keys.slice(0, 2)), depth = 'all', focus = null, showKinds = false, M;
    const mw = W * 0.44, top = 40, bot = 34, mh = H - top - bot;
    const gMap = svg.append('g'), gK = svg.append('g').attr('transform', `translate(${mw + 26},0)`).style('opacity', 0), kw = W - mw - 26;
    gMap.append('rect').attr('x', 2).attr('y', top).attr('width', mw - 4).attr('height', mh).attr('fill', 'none').attr('stroke', css('--chart-frame'));
    const dots = gMap.append('g'), mapNote = gMap.append('text').attr('x', 4).attr('y', H - 10).attr('font-size', 13).style('fill', '#999');
    const x = d3.scaleLinear([0, 1], [20, mw - 20]), y = d3.scaleLinear([0, 1], [top + mh - 18, top + 18]);
    const LBL = 250, bx0 = LBL + 8, bx = d3.scaleLinear([0, 0.3], [bx0, kw - 34]);
    gK.append('text').attr('x', 0).attr('y', 26).attr('font-size', 19).attr('font-weight', 600).text('Share of each one’s options, by kind of option');
    const axG = gK.append('g'), rowsG = gK.append('g'), kNote = gK.append('text').attr('x', 0).attr('y', H - 10).attr('font-size', 13).style('fill', '#999');
    const pct = v => (100 * v).toFixed(v < 0.0995 ? 1 : 0) + '%';
    function build() {
      M = J.scen[sc]; focus = null;
      const textEl = sec.querySelector('[data-scenario-text]'); if (textEl) textEl.textContent = D.contexts[+sc - 1].text;
      dots.selectAll('circle').data(M.map).join('circle').attr('cx', p => x(p.x)).attr('cy', p => y(p.y)).attr('r', 3.6).attr('fill', p => col[keys[p.g]])
        .on('mousemove', (e, p) => api.tip.show(e, `<b>${esc(p.t)}</b><br><span class="k">${nm[keys[p.g]]} · ${esc(clip(M.kinds[p.k].name, 46))}</span>`)).on('mouseleave', api.tip.hide);
      const c = M.counts;
      mapNote.text(`${Math.round(M.map.length / 3)} options from each: all of people’s, a random sample of each model’s`);
      paint(false);
    }
    function paint(animate) {
      const t = animate ? T : 0, sh = k => g => k.share[g === 'humans' ? 'all' : depth][g];
      dots.selectAll('circle').transition().duration(t).style('opacity', p => (!shown.has(keys[p.g]) ? 0 : focus == null ? .62 : p.k === focus ? .95 : .05)).attr('r', p => (focus != null && p.k === focus ? 4.6 : 3.6));
      dots.selectAll('circle').style('pointer-events', p => (shown.has(keys[p.g]) ? null : 'none'));
      const order = d3.range(M.kinds.length).sort((a, b) => { const d = k => (sh(M.kinds[k])(keys[1])[0] + sh(M.kinds[k])(keys[2])[0]) / 2 - sh(M.kinds[k])('humans')[0]; return d(a) - d(b); });
      const rh = Math.min(34, (H - 58 - 36) / M.kinds.length), ry = i => 58 + order.indexOf(i) * rh + rh / 2;
      axG.selectAll('*').remove();
      [0, 0.1, 0.2, 0.3].forEach(v => { axG.append('line').attr('x1', bx(v)).attr('x2', bx(v)).attr('y1', 50).attr('y2', 58 + M.kinds.length * rh).attr('stroke', '#e6e6e6'); axG.append('text').attr('x', bx(v)).attr('y', 46).attr('text-anchor', 'middle').attr('font-size', 13).style('fill', '#777').text(Math.round(100 * v) + '%'); });
      const rows = rowsG.selectAll('g.row').data(d3.range(M.kinds.length), i => sc + ':' + i).join(enter => {
        const g = enter.append('g').attr('class', 'row').attr('transform', i => `translate(0,${ry(i)})`);
        g.append('rect').attr('class', 'hit').attr('x', -4).attr('y', -rh / 2).attr('width', kw + 4).attr('height', rh).attr('fill', 'transparent');
        g.append('text').attr('class', 'name').attr('x', LBL).attr('text-anchor', 'end').attr('dy', '.34em').attr('font-size', 14);
        g.append('line').attr('class', 'span').attr('stroke', '#bbb').attr('stroke-width', 2);
        keys.forEach(k => { g.append('line').attr('class', 'ci ' + k.replace(/\W/g, '')).attr('stroke', col[k]).attr('stroke-width', 2).attr('opacity', .5); g.append('circle').attr('class', 'dot ' + k.replace(/\W/g, '')).attr('r', 6.5).attr('fill', col[k]).attr('stroke', '#fff'); });
        return g;
      });
      rows.transition().duration(t).attr('transform', i => `translate(0,${ry(i)})`);
      rows.select('.name').text(i => clip(M.kinds[i].name, 34)).attr('font-weight', i => (i === focus ? 700 : 400));
      rows.each(function (i) {
        const g = d3.select(this), k = M.kinds[i], vals = keys.filter(s => shown.has(s)).map(s => Math.min(0.3, sh(k)(s)[0]));
        g.select('.span').transition().duration(t).attr('x1', bx(d3.min(vals) ?? 0)).attr('x2', bx(d3.max(vals) ?? 0)).style('opacity', vals.length > 1 ? 1 : 0);
        keys.forEach(s => { const v = sh(k)(s), cls = '.' + s.replace(/\W/g, ''), cl = q => bx(Math.min(0.3, q));
          g.select('.dot' + cls).transition().duration(t).attr('cx', cl(v[0])).style('opacity', shown.has(s) ? 1 : 0);
          g.select('.ci' + cls).transition().duration(t).attr('x1', cl(v[1])).attr('x2', cl(v[2])).style('opacity', shown.has(s) ? .5 : 0); });
      });
      rows.on('mouseenter', (e, i) => { focus = i; paint(true); }).on('mouseleave', () => { focus = null; api.tip.hide(); paint(true); })
        .on('mousemove', (e, i) => { const k = M.kinds[i];
          api.tip.show(e, `<b>${esc(k.name)}</b>` + keys.filter(s => shown.has(s)).map(s => `<br><span style="color:${col[s]}">●</span> ${nm[s]}: ${pct(sh(k)(s)[0])}` + (k.examples[s][0] ? ` <span class="k">· e.g. ${esc(clip(k.examples[s][0], 60))}</span>` : '')).join('')); });
      const cv = M.coverage, f = depth === 'first' ? ':first' : '';
      kNote.text(`no person’s option nearby: Claude ${pct(cv['claude-sonnet-5>humans' + f])}, GPT ${pct(cv['gpt-5.6-terra>humans' + f])} · no model option nearby: ${pct(Math.max(cv['humans>claude-sonnet-5'], cv['humans>gpt-5.6-terra']))} of people’s`);
      chips.classed('off', s => !shown.has(s)); dBtn.classed('on', d => d[0] === depth);
    }
    const ctl = control(el, 'left:2px;top:2px;'); ctl.style('opacity', 1).classed('chips', true).style('font-size', '15px');
    const chips = ctl.selectAll('button.s').data(keys).join('button').attr('class', 's').attr('type', 'button').html(s => `<i style="background:${col[s]}"></i>${nm[s]}`)
      .on('click', (e, s) => { shown.has(s) ? shown.delete(s) : shown.add(s); paint(true); e.currentTarget.blur(); });
    const ctl2 = control(el, 'right:0;top:-30px;'); ctl2.style('opacity', 1).classed('chips', true).style('font-size', '14px'); ctl2.append('span').text('models’ lists:');
    const dBtn = ctl2.selectAll('button').data([['first', `first ${J.first}`], ['all', 'whole list']]).join('button').attr('type', 'button').style('padding', '2px 10px').text(d => d[1])
      .on('click', (e, d) => { depth = d[0]; paint(true); e.currentTarget.blur(); });
    ctl2.style('display', 'none');
    const menuEl = sec.querySelector('[data-scenario-menu]');
    if (menuEl && !menuEl.firstChild) {
      const c = d3.select(menuEl).classed('fig-ctl inline', true); Deck.stopKeys(menuEl);
      const s = c.append('select').attr('class', 'label big').attr('title', 'Switch scenario');
      J.order.forEach(k => s.append('option').attr('value', k).text(D.contexts[k - 1].agent));
      s.property('value', sc).on('change', function () { sc = this.value; build(); });
      c.append('span').attr('class', 'caret').text('▾');
    }
    build();
    return { update(s, info) {
      if (s.sources) shown = new Set(s.sources); if (s.depth) depth = s.depth; showKinds = !!s.kinds;
      gK.transition().duration(info.first ? 0 : T).style('opacity', showKinds ? 1 : 0); gK.style('pointer-events', showKinds ? null : 'none'); ctl2.style('display', showKinds ? null : 'none');
      paint(!info.first);
    } };
  });
})();
