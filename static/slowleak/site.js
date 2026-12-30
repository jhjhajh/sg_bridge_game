'use strict';

// Paints the dig site: pipes, running water, bursts, wells and everything that splashes.
// It draws only what it is told to by slowleak.js, and works out what to animate by comparing one
// scene with the next. The buttons above the canvas are what players and screen readers use.
window.SlowLeakSite = (canvas, Art) => {
  const EDGE = 0.4; // squares of canvas around the site, for shadows and spray
  const WELL = 0.86; // a little under their rendered size, so they stay inside their plots
  const DROP_MS = 260, RUN_MS = 210, STEP_MS = 150, FILL_MS = 1500; // a long run fills faster per pipe, so nobody waits for it
  const WAY = [[0, -0.5], [0.5, 0], [0, 0.5], [-0.5, 0]];
  const ctx = canvas.getContext('2d');
  const under = document.createElement('canvas'), over = document.createElement('canvas');
  let scene = null, unit = 0, frame = 0, last = 0, clock = 0;
  let fills = new Map(), drops = new Map(), booms = new Map(), jets = new Map(), sparks = [], shake = 0, still = true, wheel = 0;

  const middle = (cell) => [EDGE + (cell % scene.cols) + 0.5, EDGE + Math.floor(cell / scene.cols) + 0.5];
  const sidesOf = (ends) => [0, 1, 2, 3].filter((side) => ends & (1 << side));

  /**
   * The course of one channel, starting from the side the water comes in by: straight runs through the
   * middle, and a quarter circle round the corner for bends. In a burst pipe (`short`) the water follows
   * the channel it used to be (`whole`), but only as far as the break. `gap` lets a bridge cross over.
   */
  function course({ ends, from, short = false, whole = ends }, gap = 0) {
    const sides = sidesOf(whole), start = sides.includes(from) ? from : sides[0], rest = sides.filter((side) => side !== start);
    const path = new Path2D(), [x, y] = WAY[start];
    path.moveTo(x, y);
    const bend = rest.length === 1 && rest[0] !== (start + 2) % 4;
    if (short && !bend) { path.lineTo(x * 0.3, y * 0.3); return { path, length: 0.35, at: (t) => [x * (1 - 0.7 * t), y * (1 - 0.7 * t)] }; }
    if (bend) {
      const [cx, cy] = [WAY[start][0] + WAY[rest[0]][0], WAY[start][1] + WAY[rest[0]][1]];
      const a = Math.atan2(y - cy, x - cx), b = Math.atan2(WAY[rest[0]][1] - cy, WAY[rest[0]][0] - cx);
      const turn = Math.atan2(Math.sin(b - a), Math.cos(b - a)) * (short ? 0.42 : 1);
      path.arc(cx, cy, 0.5, a, a + turn, turn < 0);
      return { path, length: Math.abs(turn) / 2, at: (t) => [cx + 0.5 * Math.cos(a + turn * t), cy + 0.5 * Math.sin(a + turn * t)] };
    }
    if (rest.length === 1) {
      const [ex, ey] = WAY[rest[0]];
      if (gap) { path.lineTo(x * gap, y * gap); path.moveTo(ex * gap, ey * gap); }
      path.lineTo(ex, ey);
      return { path, length: 1, at: (t) => [x + (ex - x) * t, y + (ey - y) * t] };
    }
    path.lineTo(0, 0);
    for (const side of rest) { path.moveTo(0, 0); path.lineTo(...WAY[side]); }
    return { path, length: 0.5, at: (t) => [x * (1 - t), y * (1 - t)], hub: true };
  }
  const channelsOf = (pipe) => Art.channels(pipe.kind, pipe.turn);
  const lane = (pipe, run) => channelsOf(pipe).indexOf(run.whole ?? run.ends);
  const crossing = (pipe, index) => (pipe.kind === 'crossover' && index === 1 ? 0.32 : 0);
  /** Where a pipe's glass runs closest to the middle of its square: that is where it cracks, bursts and gets patched. */
  function heart(pipe) {
    if (pipe.kind !== 'bend') return [0, 0];
    const [a, b] = sidesOf(channelsOf(pipe)[0]);
    return [(WAY[a][0] + WAY[b][0]) * 0.29, (WAY[a][1] + WAY[b][1]) * 0.29];
  }

  function stamp(target, name, x, y, { scale = 1, alpha = 1 } = {}) {
    const spot = Art.sheet.at[name];
    if (!spot || !Art.image.complete || !Art.image.naturalWidth) return false;
    const [sx, sy, w, h, squares] = spot, width = squares * scale, height = (squares * h) / w * scale;
    const before = target.globalAlpha;
    target.globalAlpha = before * alpha;
    target.drawImage(Art.image, sx, sy, w, h, x - width / 2, y - height / 2, width, height);
    target.globalAlpha = before;
    return true;
  }
  /** Plain copper, drawn by hand, for the moment before the artwork arrives or if it never does. */
  function plain(target, pipe) {
    target.lineCap = 'butt';
    for (const ends of channelsOf(pipe)) {
      const { path } = course({ ends });
      target.strokeStyle = '#d98a55'; target.lineWidth = 0.36; target.stroke(path);
      // Hollow, so the water painted underneath still shows.
      target.globalCompositeOperation = 'destination-out'; target.lineWidth = 0.25; target.stroke(path);
      target.globalCompositeOperation = 'source-over';
      target.fillStyle = '#f0bd87';
      for (const side of sidesOf(ends)) {
        const [x, y] = WAY[side];
        target.fillRect(x * 0.9 - (x ? 0.05 : 0.22), y * 0.9 - (y ? 0.05 : 0.22), x ? 0.1 : 0.44, y ? 0.1 : 0.44);
      }
    }
  }
  const GROUND = { closed: '#1a0f10', dry: '#9a6a42', spring: '#43cfe6' };
  function mouth(target, state) {
    if (stamp(target, `well-${state}`, 0, 0, { scale: WELL })) return;
    dot(target, 0, 0, 0.42, '#8d7f76'); dot(target, 0, 0, 0.3, GROUND[state]);
  }
  const at = (target, x, y, draw) => { target.save(); target.translate(x, y); draw(target); target.restore(); };
  const bore = (target, pipe) => {
    // Channel 0 of a crossover is the bridge, so it goes down last.
    channelsOf(pipe).map((ends) => course({ ends })).reverse().forEach(({ path }) => {
      target.lineCap = 'butt';
      target.strokeStyle = '#160d10'; target.lineWidth = 0.272; target.stroke(path);
      target.strokeStyle = 'rgba(120, 78, 62, 0.30)'; target.lineWidth = 0.13; target.stroke(path);
    });
  };

  /** Everything that holds still is painted once per change, onto one sheet below the water and one above it. */
  function repaint() {
    if (!scene || !unit) return;
    for (const sheet of [under, over]) { sheet.width = canvas.width; sheet.height = canvas.height; }
    const low = under.getContext('2d'), high = over.getContext('2d');
    low.scale(unit, unit); high.scale(unit, unit);
    const pump = { kind: 'cross', turn: 0 };
    const pipes = [[scene.pump, pump], ...scene.board.flatMap((pipe, cell) => (pipe ? [[cell, pipe]] : []))];
    for (const [cell, pipe] of pipes) at(low, ...middle(cell), () => stamp(low, `pipe-${pipe.kind}-${pipe.turn}-shadow`, 0, 0, { alpha: 0.85 }));
    // Water lights up the soil around it.
    low.save();
    low.shadowColor = 'rgba(64, 214, 240, 0.85)'; low.shadowBlur = unit * 0.3; low.strokeStyle = 'rgba(40, 170, 200, 0.55)'; low.lineWidth = 0.24;
    for (const [cell] of pipes) for (const run of scene.runs[cell]) if (!fills.has(key(cell, run))) at(low, ...middle(cell), () => low.stroke(course(run).path));
    low.restore();
    for (const [cell, pipe] of pipes) at(low, ...middle(cell), () => bore(low, pipe));
    for (const well of scene.wells) if (!booms.has(well.cell)) at(high, ...middle(well.cell), () => mouth(high, well.state));
    for (const [cell, pipe] of pipes) {
      if (drops.has(cell) || booms.has(cell)) continue;
      at(high, ...middle(cell), () => front(high, pipe, cell === scene.pump));
    }
  }
  function front(target, pipe, isPump = false, burst = pipe.burst) {
    if (!stamp(target, isPump ? 'pump' : `pipe-${pipe.kind}-${pipe.turn}`, 0, 0)) plain(target, pipe);
    const [x, y] = heart(pipe);
    if (burst) { ember(target, x, y); stamp(target, 'burst', x, y) || dot(target, x, y, 0.2, '#ff7347'); }
    if (pipe.fixed) stamp(target, 'plate', x, y) || dot(target, x, y, 0.16, '#b7c2cb');
  }
  /** The hot glow that marks a break from across the table. */
  function ember(target, x, y, radius = 0.62) {
    const heat = target.createRadialGradient(x, y, 0.05, x, y, radius);
    heat.addColorStop(0, 'rgba(255, 122, 48, 0.75)'); heat.addColorStop(0.5, 'rgba(255, 78, 28, 0.3)'); heat.addColorStop(1, 'rgba(255, 60, 20, 0)');
    target.fillStyle = heat; target.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  function dot(target, x, y, radius, fill) { target.fillStyle = fill; target.beginPath(); target.arc(x, y, radius, 0, 7); target.fill(); }

  /** Running water: a deep body, a bright core, long glints and small bubbles, all sliding away from the pump. */
  function water(run, gap, done) {
    const { path, length, at: spot, hub } = course(run, gap);
    const dash = (pattern, offset) => { ctx.setLineDash(pattern); ctx.lineDashOffset = offset; };
    const layer = (style, width) => { ctx.strokeStyle = style; ctx.lineWidth = width; ctx.stroke(path); };
    ctx.lineCap = 'butt';
    if (done < 1) dash([length * done, 9], 0); else ctx.setLineDash([]);
    layer('#0a5f7c', 0.238); layer('#159fc0', 0.2); layer('#43cfe6', 0.125);
    if (hub && done >= 1) { dot(ctx, 0, 0, 0.125, '#159fc0'); dot(ctx, 0, 0, 0.09, '#43cfe6'); }
    if (done < 1) {
      const [x, y] = spot(done);
      // A foaming front rather than a clean edge.
      ctx.drawImage(puff(TINT.mist[2]), x - 0.19, y - 0.19, 0.38, 0.38);
      for (let i = 0; i < 6; i++) dot(ctx, x + (Math.random() - 0.5) * 0.19, y + (Math.random() - 0.5) * 0.19, 0.016 + Math.random() * 0.026, 'rgba(248, 255, 255, 0.92)');
      ctx.setLineDash([]);
      return;
    }
    const flow = clock / 1000;
    ctx.lineCap = 'round';
    dash([0.16, 0.34], -flow * 0.62); layer('rgba(190, 247, 255, 0.55)', 0.052);
    dash([0.07, 0.43], -flow * 0.9 - 0.2); layer('rgba(255, 255, 255, 0.75)', 0.026);
    ctx.save();
    ctx.translate(0.045, 0.035);
    dash([0.001, 0.249], -flow * 0.45); layer('rgba(230, 252, 255, 0.7)', 0.034);
    ctx.translate(-0.095, -0.06);
    dash([0.001, 0.333], -flow * 0.74 - 0.1); layer('rgba(230, 252, 255, 0.5)', 0.026);
    ctx.restore();
    ctx.setLineDash([]);
  }

  function crack(pipe, seed) {
    const [x, y] = heart(pipe), glow = 0.65 + 0.35 * Math.sin(clock / 420 + seed);
    ctx.save();
    ctx.translate(x, y);
    ctx.lineJoin = ctx.lineCap = 'round';
    const line = new Path2D('M-.15-.2L-.03-.07-.1.02.05.07-.01.14.13.24M-.03-.07L.09-.13M.05.07L.17.02');
    ctx.shadowColor = `rgba(255, 60, 30, ${glow})`; ctx.shadowBlur = unit * 0.16;
    ctx.strokeStyle = '#3a0703'; ctx.lineWidth = 0.085; ctx.stroke(line);
    ctx.strokeStyle = `rgba(255, ${90 + 60 * glow}, 50, 1)`; ctx.lineWidth = 0.05; ctx.stroke(line);
    ctx.shadowBlur = 0;
    ctx.strokeStyle = `rgba(255, 236, 190, ${glow})`; ctx.lineWidth = 0.018; ctx.stroke(line);
    ctx.restore();
  }

  // ---------- Splashes, dust and sparks ----------
  const TINT = { water: ['#f2feff', '#8fe9f7', '#3fc7e2'], mist: ['210, 247, 255', '140, 226, 244', '240, 253, 255'], dust: ['206, 164, 126', '170, 124, 88', '138, 94, 66'], spark: ['#fff3c4', '#ffc65a', '#ff8a3a'], glass: ['#dffbff', '#a9e6ee', '#f4b07a'] };
  const puffs = {};
  /** A soft-edged cloud, made once per colour. */
  function puff(tint) {
    if (!puffs[tint]) {
      const cloud = puffs[tint] = document.createElement('canvas'), pen = cloud.getContext('2d'), soft = pen.createRadialGradient(32, 32, 0, 32, 32, 32);
      cloud.width = cloud.height = 64;
      soft.addColorStop(0, `rgba(${tint}, 0.9)`); soft.addColorStop(0.45, `rgba(${tint}, 0.42)`); soft.addColorStop(1, `rgba(${tint}, 0)`);
      pen.fillStyle = soft; pen.fillRect(0, 0, 64, 64);
    }
    return puffs[tint];
  }
  function spray(x, y, kind, count, { speed = 2, up = 0, spread = Math.PI * 2, aim = -Math.PI / 2, size = 0.05, life = 700, fall = 6 } = {}) {
    for (let i = 0; i < count && sparks.length < 520; i++) {
      const angle = aim + (Math.random() - 0.5) * spread, force = speed * (0.35 + Math.random() * 0.8);
      sparks.push({ x, y, vx: Math.cos(angle) * force, vy: Math.sin(angle) * force - up, size: size * (0.5 + Math.random()), born: clock, life: life * (0.6 + Math.random() * 0.7), fall, tint: TINT[kind][i % 3], kind });
    }
  }
  function drawSparks(seconds) {
    sparks = sparks.filter((s) => clock - s.born < s.life);
    for (const s of sparks) {
      s.vy += s.fall * seconds; s.x += s.vx * seconds; s.y += s.vy * seconds;
      const age = (clock - s.born) / s.life;
      ctx.globalAlpha = 1 - age * age;
      if (s.kind === 'dust' || s.kind === 'mist') {
        const reach = s.size * (1.6 + age * 3.4);
        ctx.globalAlpha = (1 - age) ** 1.4 * (s.kind === 'dust' ? 0.75 : 0.5);
        ctx.drawImage(puff(s.tint), s.x - reach, s.y - reach, reach * 2, reach * 2);
        continue;
      }
      ctx.strokeStyle = s.tint; ctx.lineWidth = s.size; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(s.x - s.vx * 0.03, s.y - s.vy * 0.03); ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // ---------- Loop ----------
  const key = (cell, run) => `${cell}:${run.ends}`;
  const ease = (t) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;
  function draw(now) {
    if (!scene || !unit) return;
    const seconds = Math.min(0.05, (now - clock) / 1000);
    clock = now;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (shake > 0) { ctx.translate(Math.sin(now / 17) * shake * unit, Math.cos(now / 23) * shake * unit); shake = Math.max(0, shake - seconds * 0.12); }
    ctx.drawImage(under, 0, 0);
    ctx.scale(unit, unit);
    const pipes = [[scene.pump, { kind: 'cross', turn: 0 }], ...scene.board.flatMap((pipe, cell) => (pipe ? [[cell, pipe]] : []))];
    for (const [cell, pipe] of pipes) {
      const runs = [...scene.runs[cell]].sort((a, b) => lane(pipe, b) - lane(pipe, a));
      if (runs.length) at(ctx, ...middle(cell), () => runs.forEach((run) => {
        const start = fills.get(key(cell, run)), boom = booms.get(cell);
        const done = start == null ? 1 : (now - start) / RUN_MS;
        if (done > 0) water(boom && now < boom.when ? { ...run, short: false } : run, crossing(pipe, lane(pipe, run)), done);
      }));
    }
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(over, 0, 0); ctx.restore();
    for (const [cell, start] of drops) {
      const t = ease((now - start) / DROP_MS), pipe = scene.board[cell];
      if (!pipe || booms.has(cell)) continue;
      at(ctx, ...middle(cell), () => { const s = 1.45 - 0.45 * t; ctx.scale(s, s); ctx.globalAlpha = t; front(ctx, pipe); ctx.globalAlpha = 1; });
    }
    for (const [cell, event] of booms) boom(cell, event, now);
    scene.board.forEach((pipe, cell) => { if (pipe?.cracked && !pipe.burst && !drops.has(cell)) at(ctx, ...middle(cell), () => crack(pipe, cell)); });
    if (scene.ghost) at(ctx, ...middle(scene.ghost.cell), () => {
      bore(ctx, scene.ghost);
      ctx.shadowColor = 'rgba(255, 250, 235, 0.95)'; ctx.shadowBlur = unit * (0.13 + 0.05 * Math.sin(clock / 260));
      front(ctx, scene.ghost);
      ctx.shadowBlur = 0;
      if (scene.ghost.cracked) crack(scene.ghost, 0);
    });
    at(ctx, ...middle(scene.pump), () => stamp(ctx, `wheel-${still ? 0 : Math.floor(wheel) % 6}`, 0, 0));
    wheel += seconds * 5;
    if (!still) leaks(seconds);
    drawSparks(seconds);
    settle(now);
  }

  /** The moment a cracked pipe gives way: it strains, then goes. Wells open on the same clock. */
  function boom(cell, event, now) {
    const { when } = event, pipe = scene.board[cell], well = scene.wells.find((w) => w.cell === cell), [x, y] = middle(cell);
    if (now < when) {
      const strain = Math.max(0, 1 - (when - now) / 260) * 0.03;
      at(ctx, x + Math.sin(now / 11) * strain, y + Math.cos(now / 9) * strain, () => (well ? mouth(ctx, 'closed') : front(ctx, { ...pipe, burst: false })));
      return;
    }
    if (!event.splashed) {
      event.splashed = true;
      if (well?.state === 'spring') { jets.set(cell, when + 1500); spray(x, y, 'water', 90, { speed: 4.6, spread: 2.4, size: 0.06, life: 1200 }); spray(x, y, 'mist', 22, { speed: 1.7, size: 0.2, life: 1300, fall: -0.4 }); shake = 0.055; }
      else if (well) spray(x, y, 'dust', 34, { speed: 1.3, size: 0.13, life: 1100, fall: 0.6 });
      else { spray(x, y, 'water', 64, { speed: 3.4, size: 0.05 }); spray(x, y, 'mist', 12, { speed: 1.2, size: 0.16, life: 800, fall: -0.3 }); spray(x, y, 'glass', 22, { speed: 2.8, size: 0.045, life: 800 }); spray(x, y, 'dust', 12, { speed: 1, size: 0.12, fall: 0.5 }); shake = 0.05; }
    }
    const pop = Math.min(1, (now - when) / 320), s = 1 + 0.35 * Math.sin(pop * Math.PI);
    at(ctx, x, y, () => {
      if (well?.state === 'spring') flash(1 - pop);
      if (well) { ctx.scale(s, s); mouth(ctx, well.state); return; }
      front(ctx, pipe, false, false);
      const [hx, hy] = heart(pipe);
      ctx.translate(hx, hy); ctx.scale(s, s);
      ember(ctx, 0, 0, 0.62 + 0.5 * Math.sin(pop * Math.PI));
      stamp(ctx, 'burst', 0, 0) || dot(ctx, 0, 0, 0.2, '#ff7347');
    });
  }

  function flash(strength) {
    const light = ctx.createRadialGradient(0, 0, 0.1, 0, 0, 2.6);
    light.addColorStop(0, `rgba(225, 252, 255, ${0.95 * strength})`); light.addColorStop(0.35, `rgba(90, 222, 245, ${0.5 * strength})`); light.addColorStop(1, 'rgba(60, 200, 235, 0)');
    ctx.fillStyle = light; ctx.fillRect(-2.6, -2.6, 5.2, 5.2);
  }

  /** The spring lets go as a tall jet, bursts that are still being fed keep spraying, and a found spring keeps splashing. */
  function leaks(seconds) {
    for (const [cell, until] of jets) {
      const [x, y] = middle(cell);
      if (clock > until) { jets.delete(cell); continue; }
      spray(x, y - 0.15, 'water', Math.round(seconds * 540), { speed: 7.4, spread: 0.32, size: 0.062, life: 1250, fall: 7.5 });
      if (Math.random() < seconds * 26) spray(x, y - 1.6 * Math.random(), 'mist', 1, { speed: 1, size: 0.24, life: 1200, fall: -0.3 });
    }
    scene.board.forEach((pipe, cell) => {
      if (!pipe?.burst || booms.has(cell) || !scene.runs[cell].length || Math.random() > seconds * 16) return;
      const [x, y] = middle(cell), [hx, hy] = heart(pipe);
      spray(x + hx, y + hy, 'water', 2, { speed: 1.7, size: 0.045, life: 560 });
    });
    for (const well of scene.wells) if (well.state === 'spring' && !booms.has(well.cell) && Math.random() < seconds * 26) {
      const [x, y] = middle(well.cell);
      spray(x, y - 0.1, 'water', 3, { speed: 2.6, spread: 0.9, size: 0.055, life: 800 });
    }
  }

  /** Finished animations go back onto the still sheets. */
  function settle(now) {
    let changed = false;
    for (const [cell, start] of drops) if (now - start > DROP_MS) { drops.delete(cell); changed = true; }
    for (const [id, start] of fills) if (now - start > RUN_MS) { fills.delete(id); changed = true; }
    for (const [cell, { when }] of booms) if (now - when > 330) { booms.delete(cell); changed = true; }
    if (changed) repaint();
  }

  function tick(now) {
    frame = requestAnimationFrame(tick);
    const busy = sparks.length || fills.size || drops.size || booms.size;
    if (!busy && now - last < 32) return; // running water alone is fine at half rate
    last = now;
    draw(now);
  }
  function start() { if (!frame && !still && scene) frame = requestAnimationFrame(tick); }
  function stop() { cancelAnimationFrame(frame); frame = 0; }

  function fit() {
    const width = canvas.clientWidth;
    if (!scene || !width) return;
    const pixels = Math.round(width * Math.min(devicePixelRatio || 1, 2));
    if (canvas.width !== pixels) { canvas.width = pixels; canvas.height = Math.round((pixels * (scene.rows + EDGE * 2)) / (scene.cols + EDGE * 2)); }
    unit = pixels / (scene.cols + EDGE * 2);
  }

  /**
   * Show a new scene, animating whatever changed since the last one of the same shift. Returns how many
   * milliseconds pass before the big moment (a burst or an opened well), so sounds and messages can wait
   * for it. `calm` is for people who prefer reduced motion: one still picture, no loop.
   */
  function show(next, { calm = false } = {}) {
    const before = scene, moving = !calm && before?.id === next.id;
    scene = next;
    still = calm;
    fit();
    const now = performance.now();
    let moment = 0;
    if (!moving) { for (const map of [fills, drops, booms, jets]) map.clear(); sparks = []; }
    else {
      // The next player may take out or mend a pipe while it is still going off.
      for (const cell of booms.keys()) if (!next.board[cell]?.burst && !next.wells.some((well) => well.cell === cell)) booms.delete(cell);
      const laid = next.board.flatMap((pipe, cell) => (pipe && !before.board[cell] ? [cell] : []));
      for (const cell of laid) { drops.set(cell, now); spray(...middle(cell), 'dust', 9, { speed: 1.1, size: 0.09, life: 520, fall: 0.5 }); }
      before.board.forEach((pipe, cell) => { if (pipe && !next.board[cell]) spray(...middle(cell), 'dust', 16, { speed: 1.4, size: 0.1, life: 640, fall: 0.6 }); });
      next.board.forEach((pipe, cell) => { if (pipe?.fixed && before.board[cell]?.burst) spray(...middle(cell), 'spark', 26, { speed: 2.6, size: 0.035, life: 520, fall: 4 }); });
      // A repaired pipe fills again from the break; one that has only just burst was full already.
      const wet = (cell, run) => before.runs[cell].some((old) => (old.ends & run.ends) && (!old.short || run.short));
      const fresh = next.runs.flatMap((runs, cell) => runs.filter((run) => !wet(cell, run)).map((run) => ({ cell, run })));
      const depths = fresh.map(({ run }) => run.depth), first = Math.min(...depths), step = Math.min(STEP_MS, FILL_MS / Math.max(1, Math.max(...depths) - first));
      const begin = now + (laid.length ? DROP_MS * 0.7 : 0);
      for (const { cell, run } of fresh) fills.set(key(cell, run), begin + (run.depth - first) * step);
      const arrival = (cell) => Math.max(begin, ...next.runs[cell].map((run) => fills.get(key(cell, run)) ?? 0)) + RUN_MS + 120;
      next.board.forEach((pipe, cell) => { if (pipe?.burst && !before.board[cell]?.burst) booms.set(cell, { when: arrival(cell) }); });
      const reached = Math.max(begin, ...fills.values()) + RUN_MS;
      for (const well of next.wells) if (before.wells.find((w) => w.cell === well.cell)?.state !== well.state) booms.set(well.cell, { when: reached + 80 });
      moment = booms.size ? Math.max(0, Math.min(...[...booms.values()].map(({ when }) => when)) - now) : 0;
    }
    repaint();
    if (calm || !document.hidden) draw(now);
    if (calm) stop(); else start();
    return moment;
  }

  Art.image.addEventListener('load', () => { repaint(); if (still && scene) draw(performance.now()); });
  new ResizeObserver(() => { fit(); repaint(); if (scene) draw(performance.now()); }).observe(canvas);
  return { show, stop: () => { stop(); scene = null; } };
};
