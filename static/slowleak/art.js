'use strict';

// Slow Leak artwork: original models rendered for funCentral (sources in art/slowleak), packed into one
// sheet. Every string here is built from constants, never from player text, so it is safe as markup.
window.SlowLeakArt = (() => {
  // Sides are numbered clockwise from north; a set of sides is a bitmask, as in src/slowleak/engine.ts.
  const SHAPE = { straight: [5], bend: [3], tee: [7], cross: [15], crossover: [5, 10], doubleBend: [3, 12] };
  const rotate = (ends, turn) => ((ends << turn) | (ends >> (4 - turn))) & 15;
  const channels = (kind, turn) => SHAPE[kind].map((ends) => rotate(ends, turn));

  const sheet = window.SlowLeakSheet;
  const image = new Image();
  image.decoding = 'async';
  image.src = '/slowleak/art/sheet.webp?v=1';

  /** One picture from the sheet, as wide as its container. */
  function sprite(name) {
    const [x, y, w, h] = sheet.at[name];
    const part = (offset, size, whole) => `${((100 * offset) / (whole - size)).toFixed(3)}%`;
    return `<i class="a-sprite" style="aspect-ratio:${w}/${h};background-size:${((100 * sheet.width) / w).toFixed(2)}% ${((100 * sheet.height) / h).toFixed(2)}%;background-position:${part(x, w, sheet.width)} ${part(y, h, sheet.height)}"></i>`;
  }
  const CRACK = '<svg class="a-crack" viewBox="-50 -50 100 100"><path d="M-15-20L-3-7-10 2 5 7-1 14 13 24M-3-7L9-13M5 7L17 2"/><path d="M-15-20L-3-7-10 2 5 7-1 14 13 24M-3-7L9-13M5 7L17 2"/></svg>';

  return {
    sheet, image, channels, sprite,
    isPipe: (kind) => kind in SHAPE,
    /** A pipe on its own. `wet` shows water behind the glass (straight pipes only); `over` adds a burst or a repair plate. */
    pipe: (kind, { cracked = false, wet = false, over = '' } = {}) => `<span class="a-pipe a-${kind}${wet ? ' a-wet' : ''}">${sprite(`pipe-${kind}-0`)}${over ? sprite(over) : ''}${cracked ? CRACK : ''}</span>`,
    tool: (kind) => sprite(`tool-${kind}`),
    well: (state) => sprite(`well-${state}`),
    face: (seat) => sprite(`face-${seat % 10}`),
    /** Crew are a clean drop of water; a saboteur is a cracked one. */
    role: (kind) => sprite(kind === 'saboteur' ? 'mark-saboteur' : 'mark-crew'),
    chains: () => sprite('chains'),
    pointer: () => sprite('pointer'),
  };
})();
