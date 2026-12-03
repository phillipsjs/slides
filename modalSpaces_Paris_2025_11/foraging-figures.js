/* foraging-figures.js — the "foraging through the space of options" figures.
 * Loaded before figures.js (which starts the deck). Data: data/foraging.js. */
(function () {
  const HEINZ = 1, BRAD = 6;
  const all = [0, 1, 2, 3, 4];
  // the option space in 3-D, turning (data/foraging6.js); type 'embed' is the flat 2-D version of the same slides
  Deck.figure('forage-space-heinz', { type: 'embed3d', scenario: HEINZ,
    states: [{ points: true, rotate: true }, { clusters: true }] });
  // one path is drawn by the build; the numbered switches add more
  Deck.figure('forage-paths-heinz', { type: 'embed3d', scenario: HEINZ,
    states: [{ points: true, clusters: true, paths: [], rotate: true }, { paths: [0] }] });
  Deck.figure('forage-brad', { type: 'embed3d', scenario: BRAD,
    states: [{ points: true, rotate: true }, { clusters: true }, { paths: [0] }] });
  // people's own steps: distance between consecutive options, full embedding space, a panel per scenario
  Deck.figure('forage-distances', { type: 'steps6', value: 'd',
    states: [{ show: 1 }, { show: 2 }, { show: 3 }, { show: 6 }, { baseline: true }] });
  // the two kinds of forager, walking through Heinz's options; then how long their steps are
  Deck.figure('forage-walks', { type: 'walks', scenario: HEINZ, kinds: ['brownian', 'levy'], steps: 600, seed: 55446,
    states: [{ show: [] }, { show: ['levy'] }, { show: ['brownian', 'levy'] }] });
  Deck.figure('forage-steplen', { type: 'steplen', kinds: ['brownian', 'levy'],
    states: [{ show: ['levy'] }, { show: ['brownian', 'levy'] }, { tail: true }] });
  // what predicts the next option: value by order, then the choice model's two odds
  Deck.figure('forage-order', { type: 'ordermodel', states: [{}, { value: true }, { odds: true }, { time: true }, { full: true }] });
  // ---- the LLM section
  Deck.figure('llm-space', { type: 'embed3d', source: 'FORAGING_LLM', scenario: 11, legend: 10, pathSteps: 16, dot: 3.8,   // whole lists as dots; a run's first 16 steps as its path
    states: [{ points: true, rotate: true }, { clusters: true }, { paths: [0] }] });
  Deck.figure('llm-compare', { type: 'llmcompare', states: [{}, { model: true }, { odds: true }] });
  Deck.figure('llm-returns', { type: 'returns', states: [{ show: 1 }, { show: 2 }, { show: 3 }] });
  Deck.figure('llm-joint', { type: 'jointspace', scenario: 11,
    states: [{ sources: ['humans'] }, { sources: ['humans', 'claude-sonnet-5'] }, { kinds: true }] });
})();
