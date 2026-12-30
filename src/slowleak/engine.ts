// Slow Leak: an original funCentral game. Pure rules with no Cloudflare APIs.
// Everything in `Game` is private to the server; clients only ever receive gameView().

export type PipeKind = 'straight' | 'bend' | 'tee' | 'cross' | 'crossover' | 'doubleBend';
export type ToolKind = 'padlock' | 'key' | 'rod' | 'wrench' | 'badge';
export type CardKind = PipeKind | ToolKind;
export type Role = 'crew' | 'saboteur';
export type Side = 'crew' | 'saboteurs';

/** `cracked` is known to saboteurs only: a crew member's view never carries it. */
export interface Card { id: number; kind: CardKind; cracked?: true }
export interface Pipe { kind: PipeKind; turn: number; by: string; cracked?: true; burst?: true; fixed?: true }
export interface Well { cell: number; spring: boolean; opened: boolean }
/** What a player privately learned, and what they then told the table (if anything). */
export type Intel =
  | { about: 'well'; well: number; good: boolean; said: boolean | null }
  | { about: 'player'; playerId: string; good: boolean; said: boolean | null };
export interface Member {
  id: string;
  role: Role;
  hand: Card[];
  locked: boolean;
  /** Public, changeable accusation. Worth a point to crew if it is right when the shift ends. */
  pointing: string | null;
  laid: number;
  bursts: number;
  intel: Intel[];
}
export type GameEvent =
  | { t: 'start'; by: string }
  | { t: 'lay'; by: string; cell: number; kind: PipeKind }
  | { t: 'burst'; by: string; cell: number }
  | { t: 'well'; by: string; well: number; spring: boolean }
  | { t: 'lock' | 'unlock' | 'badge'; by: string; target: string }
  | { t: 'rod'; by: string; well: number }
  | { t: 'fix' | 'remove'; by: string; cell: number }
  | { t: 'bin'; by: string; count: number; freed: boolean }
  | { t: 'skip'; by: string }
  | { t: 'say'; by: string; about: 'well'; well: number; good: boolean }
  | { t: 'say'; by: string; about: 'player'; playerId: string; good: boolean }
  | { t: 'dry' }
  | { t: 'end'; winner: Side };
export interface Game {
  id: string;
  phase: 'playing' | 'finished';
  members: Member[];
  /** Index into members. */
  turn: number;
  turnNo: number;
  deck: Card[];
  tankSize: number;
  /** Turns left once the tank is empty; null while cards remain. */
  lastTurns: number | null;
  board: (Pipe | null)[];
  wells: Well[];
  winner: Side | null;
  log: GameEvent[];
}
export type Move =
  | { type: 'lay'; card: unknown; cell: unknown; turn: unknown }
  | { type: 'use'; card: unknown; target: unknown; mode?: unknown }
  | { type: 'bin'; cards: unknown };
/** Uniform integer in [0, bound). Injected by tests and simulations only. */
export type Rng = (bound: number) => number;

export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 10;
export const HAND_SIZE = 5;
export const COLS = 7;
export const ROWS = 7;
export const CELLS = COLS * ROWS;
export const PUMP = 3;
export const WELL_CELLS = [(ROWS - 1) * COLS, (ROWS - 1) * COLS + 3, (ROWS - 1) * COLS + 6] as const;
export const MAX_LOG = 240;
export const CREW_WIN = 2;
export const SABOTEUR_WIN = 3;
export const GOOD_POINT = 1;

/**
 * Per player count: how many saboteurs, and how many cards the tank holds after the deal.
 * Tuned by simulation so that heuristic crews win about half their shifts at every size.
 */
export const TABLE: Record<number, { saboteurs: number; tank: number }> = {
  3: { saboteurs: 1, tank: 42 }, 4: { saboteurs: 1, tank: 36 },
  5: { saboteurs: 2, tank: 54 }, 6: { saboteurs: 2, tank: 40 }, 7: { saboteurs: 2, tank: 37 },
  8: { saboteurs: 3, tank: 44 }, 9: { saboteurs: 3, tank: 38 }, 10: { saboteurs: 3, tank: 36 },
};
/** Share of the pipes that are cracked. Published in the rules so a burst can be weighed. */
export const CRACKED_SHARE = 0.2;
const MIX: Record<CardKind, number> = {
  straight: 17, bend: 17, tee: 17, cross: 7, crossover: 5, doubleBend: 7,
  padlock: 6, key: 6, rod: 6, wrench: 8, badge: 2,
};
/** Badge checks would settle a three- or four-player game outright. */
const BADGE_MIN_PLAYERS = 5;

// Sides of a cell, clockwise from north. A set of sides is a bitmask.
const N = 1, E = 2, S = 4, W = 8;
const PUMP_ENDS = E | S | W;
const STEP = [-COLS, 1, COLS, -1];
/** The ends each pipe joins together before it is turned. */
const SHAPE: Record<PipeKind, readonly number[]> = {
  straight: [N | S], bend: [N | E], tee: [N | E | S], cross: [N | E | S | W],
  crossover: [N | S, E | W], doubleBend: [N | E, S | W],
};
export const isPipe = (kind: CardKind): kind is PipeKind => kind in SHAPE;
const rotate = (ends: number, turn: number) => ((ends << turn) | (ends >> (4 - turn))) & 15;
const opposite = (side: number) => (side + 2) % 4;

type Shaped = { kind: PipeKind; turn: number; burst?: true };
/** Separate channels through a laid pipe. A burst pipe's ends no longer join to each other. */
function channels(pipe: Shaped): number[] {
  const joined = SHAPE[pipe.kind].map(ends => rotate(ends, pipe.turn));
  return pipe.burst ? joined.flatMap(ends => [N, E, S, W].filter(end => ends & end)) : joined;
}
export const endsOf = (pipe: Shaped) => channels(pipe).reduce((all, ends) => all | ends, 0);

/** Quarter turns that give a different pipe, e.g. two for a straight and one for a cross. */
export const TURNS = Object.fromEntries((Object.keys(SHAPE) as PipeKind[]).map(kind => {
  const seen = new Set<string>();
  return [kind, [0, 1, 2, 3].filter(turn => {
    const key = channels({ kind, turn }).sort((a, b) => a - b).join();
    return !seen.has(key) && !!seen.add(key);
  })];
})) as Record<PipeKind, number[]>;

/** The cell on one side of another, or -1 past the edge of the dig site. */
export function neighbour(cell: number, side: number): number {
  const column = cell % COLS;
  if ((side === 1 && column === COLS - 1) || (side === 3 && column === 0)) return -1;
  const next = cell + STEP[side];
  return next >= 0 && next < CELLS ? next : -1;
}
const isWell = (cell: number) => (WELL_CELLS as readonly number[]).includes(cell);
const isFixed = (cell: number) => cell === PUMP || isWell(cell);

/** Water spreading from the pump, nearest pipes first: every channel it enters, in that order, and the wet ends of each cell. */
function spread(board: readonly (Pipe | null)[]): { entered: [cell: number, ends: number][]; wet: number[] } {
  const wet = new Array<number>(CELLS).fill(0);
  wet[PUMP] = PUMP_ENDS;
  const entered: [cell: number, ends: number][] = [[PUMP, PUMP_ENDS]];
  for (const [cell, ends] of entered) { // grows as the water reaches further
    for (let side = 0; side < 4; side++) {
      if (!(ends & (1 << side))) continue;
      const beyond = neighbour(cell, side);
      const pipe = beyond < 0 ? null : board[beyond];
      if (!pipe) continue;
      const channel = channels(pipe).find(c => c & (1 << opposite(side)));
      if (!channel || wet[beyond] & channel) continue;
      wet[beyond] |= channel;
      entered.push([beyond, channel]);
    }
  }
  return { entered, wet };
}
/** Which ends of every cell hold water, as one bitmask per cell. */
export const flow = (board: readonly (Pipe | null)[]): number[] => spread(board).wet;

/** Can this pipe go here? It must join pipe that has water, and every touching side must agree. */
function fits(board: readonly (Pipe | null)[], wet: readonly number[], cell: number, kind: PipeKind, turn: number): boolean {
  if (board[cell] || isFixed(cell)) return false;
  const ends = endsOf({ kind, turn });
  let joined = false;
  for (let side = 0; side < 4; side++) {
    const beyond = neighbour(cell, side);
    if (beyond < 0 || isWell(beyond)) continue; // ends may run off the site or up against a well
    const theirs = beyond === PUMP ? PUMP_ENDS : board[beyond] ? endsOf(board[beyond]!) : null;
    if (theirs === null) continue;
    const facing = 1 << opposite(side);
    const open = !!(ends & (1 << side));
    if (open !== !!(theirs & facing)) return false;
    if (open && wet[beyond] & facing) joined = true;
  }
  return joined;
}

/** Every legal place for a pipe, with the turns allowed there. Never depends on `cracked`. */
export function placements(board: readonly (Pipe | null)[], kind: PipeKind, wet = flow(board)): { cell: number; turns: number[] }[] {
  const spots: { cell: number; turns: number[] }[] = [];
  for (let cell = 0; cell < CELLS; cell++) {
    if (board[cell] || isFixed(cell)) continue;
    const turns = TURNS[kind].filter(turn => fits(board, wet, cell, kind, turn));
    if (turns.length) spots.push({ cell, turns });
  }
  return spots;
}

export function randomBelow(bound: number): number {
  // Rejection sampling avoids modulo bias; the platform generator cannot be predicted from seen cards.
  const limit = Math.floor(0x100000000 / bound) * bound;
  let n: number;
  do { n = crypto.getRandomValues(new Uint32Array(1))[0]; } while (n >= limit);
  return n % bound;
}
function shuffle<T>(values: readonly T[], rng: Rng): T[] {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = rng(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** The whole supply for a table: the same mix at every size, scaled to hands plus tank. */
export function buildSupply(players: number, rng: Rng = randomBelow): Card[] {
  const size = players * HAND_SIZE + TABLE[players].tank;
  const kinds = (Object.keys(MIX) as CardKind[]).filter(kind => kind !== 'badge' || players >= BADGE_MIN_PLAYERS);
  const total = kinds.reduce((sum, kind) => sum + MIX[kind], 0);
  const shares = kinds.map(kind => ({ kind, exact: (MIX[kind] / total) * size }));
  const counts = new Map(shares.map(({ kind, exact }) => [kind, Math.floor(exact)]));
  let left = size - [...counts.values()].reduce((sum, count) => sum + count, 0);
  // Largest remainder, so the counts always add up to exactly `size`.
  for (const { kind } of [...shares].sort((a, b) => (b.exact % 1) - (a.exact % 1))) {
    if (left-- <= 0) break;
    counts.set(kind, counts.get(kind)! + 1);
  }
  const pipes = shuffle([...counts].filter(([kind]) => isPipe(kind)).flatMap(([kind, count]) => Array<CardKind>(count).fill(kind)), rng);
  const tools = [...counts].filter(([kind]) => !isPipe(kind)).flatMap(([kind, count]) => Array<CardKind>(count).fill(kind));
  const cracked = Math.round(pipes.length * CRACKED_SHARE);
  const cards = shuffle([
    ...pipes.map((kind, i): Omit<Card, 'id'> => (i < cracked ? { kind, cracked: true } : { kind })),
    ...tools.map((kind): Omit<Card, 'id'> => ({ kind })),
  ], rng);
  // Numbered after the shuffle, so an id says nothing about the card.
  return cards.map((card, id) => ({ id, ...card }));
}

export function newGame(ids: readonly string[], rng: Rng = randomBelow): Game {
  if (ids.length < MIN_PLAYERS || ids.length > MAX_PLAYERS || new Set(ids).size !== ids.length) {
    throw new Error(`Slow Leak needs ${MIN_PLAYERS}–${MAX_PLAYERS} different players.`);
  }
  const { saboteurs, tank } = TABLE[ids.length];
  const traitors = new Set(shuffle(ids, rng).slice(0, saboteurs));
  const deck = buildSupply(ids.length, rng);
  const members = ids.map((id): Member => ({
    id, role: traitors.has(id) ? 'saboteur' : 'crew', hand: deck.splice(-HAND_SIZE),
    locked: false, pointing: null, laid: 0, bursts: 0, intel: [],
  }));
  const spring = rng(WELL_CELLS.length);
  const turn = rng(ids.length);
  return {
    id: crypto.randomUUID(), phase: 'playing', members, turn, turnNo: 1, deck, tankSize: tank, lastTurns: null,
    board: new Array(CELLS).fill(null), wells: WELL_CELLS.map((cell, i) => ({ cell, spring: i === spring, opened: false })),
    winner: null, log: [{ t: 'start', by: ids[turn] }],
  };
}

function record(game: Game, event: GameEvent): void {
  game.log.push(event);
  if (game.log.length > MAX_LOG) game.log.splice(0, game.log.length - MAX_LOG);
}
export const current = (game: Game) => game.members[game.turn];
function memberOf(game: Game, id: string): Member {
  const member = game.members.find(m => m.id === id);
  if (!member) throw new Error('You are not on this shift.');
  return member;
}

function finish(game: Game, winner: Side): void {
  game.phase = 'finished';
  game.winner = winner;
  record(game, { t: 'end', winner });
}

/** How many neighbours a channel opens onto: the pump, wells and other pipe, whether or not they hold water. */
function connections(board: readonly (Pipe | null)[], cell: number, ends: number): number {
  return [0, 1, 2, 3].filter(side => {
    const beyond = ends & (1 << side) ? neighbour(cell, side) : -1;
    return beyond >= 0 && (isFixed(beyond) || !!board[beyond]);
  }).length;
}

/**
 * Let the water run after the board changes. A cracked pipe looks sound until water has somewhere
 * to go beyond it, then it bursts. The one the water reaches first goes first: whatever it cuts off
 * stays dry, so it neither bursts nor gives its crack away. Bursting only takes water away, so this settles.
 */
function settle(game: Game, by: string): void {
  for (;;) {
    const failing = spread(game.board).entered.find(([cell, ends]) => {
      const pipe = game.board[cell];
      return pipe?.cracked && !pipe.burst && connections(game.board, cell, ends) > 1;
    });
    if (!failing) break;
    const [cell] = failing, pipe = game.board[cell]!;
    pipe.burst = true;
    memberOf(game, pipe.by).bursts++;
    record(game, { t: 'burst', by: pipe.by, cell });
  }
  const wet = flow(game.board);
  game.wells.forEach((well, index) => {
    if (well.opened) return;
    const reached = [0, 1, 2, 3].some(side => {
      const beyond = neighbour(well.cell, side);
      return beyond >= 0 && !!(wet[beyond] & (1 << opposite(side)));
    });
    if (!reached) return;
    well.opened = true;
    record(game, { t: 'well', by, well: index, spring: well.spring });
  });
  if (game.wells.some(well => well.opened && well.spring)) finish(game, 'crew');
}

/** Refill the hand from the tank and pass the turn. The tank running out starts one last lap. */
function endTurn(game: Game): void {
  if (game.phase === 'finished') return;
  const { hand } = current(game);
  while (hand.length < HAND_SIZE && game.deck.length) hand.push(game.deck.pop()!);
  if (game.lastTurns !== null) {
    if (--game.lastTurns === 0) { finish(game, 'saboteurs'); return; }
  } else if (!game.deck.length) {
    game.lastTurns = game.members.length;
    record(game, { t: 'dry' });
  }
  game.turn = (game.turn + 1) % game.members.length;
  game.turnNo++;
}

/** What each tool may be aimed at right now, from the point of view of the player holding it. */
export function targets(game: Game, holder: Member, kind: ToolKind): (number | string)[] {
  switch (kind) {
    case 'padlock': return game.members.filter(m => m.id !== holder.id && !m.locked).map(m => m.id);
    case 'key': return game.members.filter(m => m.locked).map(m => m.id);
    case 'badge': return game.members.filter(m => m.id !== holder.id && !holder.intel.some(i => i.about === 'player' && i.playerId === m.id)).map(m => m.id);
    case 'rod': return game.wells.flatMap((well, i) => well.opened || holder.intel.some(known => known.about === 'well' && known.well === i) ? [] : [i]);
    case 'wrench': return game.board.flatMap((pipe, cell) => (pipe ? [cell] : []));
  }
}

function useTool(game: Game, member: Member, kind: ToolKind, target: unknown, mode: unknown): void {
  const allowed = targets(game, member, kind);
  if (!allowed.includes(target as never)) throw new Error('That tool cannot be used there.');
  switch (kind) {
    case 'padlock':
    case 'key':
      memberOf(game, target as string).locked = kind === 'padlock';
      record(game, { t: kind === 'padlock' ? 'lock' : 'unlock', by: member.id, target: target as string });
      return;
    case 'badge':
      member.intel.push({ about: 'player', playerId: target as string, good: memberOf(game, target as string).role === 'crew', said: null });
      record(game, { t: 'badge', by: member.id, target: target as string });
      return;
    case 'rod':
      member.intel.push({ about: 'well', well: target as number, good: game.wells[target as number].spring, said: null });
      record(game, { t: 'rod', by: member.id, well: target as number });
      return;
    case 'wrench': {
      const cell = target as number;
      const pipe = game.board[cell]!;
      if (mode === 'fix') {
        if (!pipe.burst) throw new Error('Only a burst pipe can be fixed.');
        delete pipe.burst;
        delete pipe.cracked;
        pipe.fixed = true;
      } else if (mode === 'remove') game.board[cell] = null;
      else throw new Error('Choose whether to fix or remove the pipe.');
      record(game, { t: mode, by: member.id, cell });
      settle(game, member.id);
    }
  }
}

/** Plays one whole turn. Throws with a player-facing message and leaves `game` untouched if it is illegal. */
export function applyMove(before: Game, playerId: string, move: Move): Game {
  if (before.phase !== 'playing') throw new Error('This shift is over.');
  const game = structuredClone(before);
  const member = memberOf(game, playerId);
  if (current(game) !== member) throw new Error('It is not your turn.');
  if (move.type === 'bin') {
    const ids = Array.isArray(move.cards) ? move.cards : [];
    if (ids.length < 1 || ids.length > 2 || new Set(ids).size !== ids.length || !ids.every(id => member.hand.some(card => card.id === id))) {
      throw new Error('Bin one or two cards from your hand.');
    }
    member.hand = member.hand.filter(card => !ids.includes(card.id));
    const freed = member.locked && ids.length === 2;
    if (freed) member.locked = false;
    record(game, { t: 'bin', by: member.id, count: ids.length, freed });
    endTurn(game);
    return game;
  }
  const index = member.hand.findIndex(card => card.id === move.card);
  if (index < 0) throw new Error('That card is not in your hand.');
  const [card] = member.hand.splice(index, 1);
  if (move.type === 'lay') {
    if (!isPipe(card.kind)) throw new Error('Only pipes can be laid.');
    if (member.locked) throw new Error('Your toolbox is locked. Use a key, or bin two cards to break the lock.');
    const { cell, turn } = move;
    if (!placements(game.board, card.kind).some(spot => spot.cell === cell && spot.turns.includes(turn as number))) {
      throw new Error('That pipe does not fit there.');
    }
    game.board[cell as number] = { kind: card.kind, turn: turn as number, by: member.id, ...(card.cracked ? { cracked: true as const } : {}) };
    member.laid++;
    record(game, { t: 'lay', by: member.id, cell: cell as number, kind: card.kind });
    settle(game, member.id);
  } else {
    if (isPipe(card.kind)) throw new Error('Lay this pipe on the board instead.');
    useTool(game, member, card.kind, move.target, move.mode);
  }
  endTurn(game);
  return game;
}

/** Moves on without playing. The room decides when a stalled turn may be skipped. */
export function skipTurn(before: Game): Game {
  if (before.phase !== 'playing') throw new Error('This shift is over.');
  const game = structuredClone(before);
  record(game, { t: 'skip', by: current(game).id });
  endTurn(game);
  return game;
}

/** Publicly accuse a player, or put the finger down with null. Allowed at any time during the shift. */
export function point(game: Game, playerId: string, target: unknown): void {
  if (game.phase !== 'playing') throw new Error('This shift is over.');
  const member = memberOf(game, playerId);
  if (target !== null && (target === playerId || !game.members.some(m => m.id === target))) throw new Error('Point at another player on this shift.');
  member.pointing = target as string | null;
}

/** Tell the table what you privately learned. It may be a lie, and it can only be said once. */
export function say(game: Game, playerId: string, index: unknown, good: unknown): void {
  if (game.phase !== 'playing') throw new Error('This shift is over.');
  const { intel: learned } = memberOf(game, playerId);
  const intel = Number.isInteger(index) ? learned[index as number] : undefined;
  if (!intel || typeof good !== 'boolean') throw new Error('There is nothing to report.');
  if (intel.said !== null) throw new Error('You have already told the crew about that.');
  intel.said = good;
  record(game, intel.about === 'well'
    ? { t: 'say', by: playerId, about: 'well', well: intel.well, good }
    : { t: 'say', by: playerId, about: 'player', playerId: intel.playerId, good });
}

/** Points earned this shift. Only meaningful once it has finished. */
export function awards(game: Game): Record<string, { win: number; spot: number }> {
  const saboteurs = new Set(game.members.filter(m => m.role === 'saboteur').map(m => m.id));
  return Object.fromEntries(game.members.map(m => [m.id, m.role === 'crew'
    ? { win: game.winner === 'crew' ? CREW_WIN : 0, spot: m.pointing && saboteurs.has(m.pointing) ? GOOD_POINT : 0 }
    : { win: game.winner === 'saboteurs' ? SABOTEUR_WIN : 0, spot: 0 }]));
}

/** The only projection a client receives. `viewerId` is a seated member, or null for a watcher. */
export function gameView(game: Game, viewerId: string | null) {
  const over = game.phase === 'finished';
  const me = game.members.find(m => m.id === viewerId) ?? null;
  const seesCracks = over || me?.role === 'saboteur';
  const wet = flow(game.board);
  const earned = over ? awards(game) : null;
  const says = game.members.flatMap(m => m.intel.flatMap(i => (i.said === null ? [] : [{ ...i, by: m.id }])));
  return {
    id: game.id, phase: game.phase, winner: game.winner, turnNo: game.turnNo,
    turnId: over ? null : current(game).id,
    tank: game.deck.length, tankSize: game.tankSize, lastTurns: game.lastTurns,
    saboteurs: TABLE[game.members.length].saboteurs,
    cols: COLS, rows: ROWS, pump: PUMP, wet,
    board: game.board.map(pipe => pipe && {
      kind: pipe.kind, turn: pipe.turn, by: pipe.by,
      ...(pipe.burst ? { burst: true } : {}), ...(pipe.fixed ? { fixed: true } : {}),
      ...(seesCracks && pipe.cracked && !pipe.burst ? { cracked: true } : {}),
    }),
    wells: game.wells.map((well, i) => ({
      cell: well.cell, opened: well.opened, spring: well.opened || over ? well.spring : null,
      says: says.flatMap(s => (s.about === 'well' && s.well === i ? [{ by: s.by, good: s.said }] : [])),
    })),
    members: game.members.map(m => ({
      id: m.id, cards: m.hand.length, locked: m.locked, pointing: m.pointing, laid: m.laid, bursts: m.bursts,
      role: over ? m.role : null,
      award: earned?.[m.id] ?? null,
      says: says.flatMap(s => (s.about === 'player' && s.playerId === m.id ? [{ by: s.by, good: s.said }] : [])),
    })),
    log: game.log,
    me: me && {
      role: me.role,
      mates: me.role === 'saboteur' ? game.members.filter(m => m.role === 'saboteur' && m !== me).map(m => m.id) : [],
      intel: me.intel,
      hand: me.hand.map(card => ({
        id: card.id, kind: card.kind,
        ...(seesCracks && card.cracked ? { cracked: true } : {}),
        ...(over ? {} : isPipe(card.kind) ? { spots: placements(game.board, card.kind, wet) } : { targets: targets(game, me, card.kind) }),
      })),
    },
  };
}
