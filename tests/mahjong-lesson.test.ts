import { describe, expect, it } from 'vitest';
import { lesson } from '../src/mahjong/lesson';
import { mahjongRoute } from '../src/mahjong/routes';
import type { Env } from '../src/types';

describe('Opt-in Mahjong lesson', () => {
  for (const rules of [
    { profile: 'sg', minTai: 1, cap: 5 }, { profile: 'sg', minTai: 2, cap: 10 },
    { profile: 'hk', minTai: 3, cap: 13 },
  ] as const) it('uses legal actions and private views for ' + JSON.stringify(rules), async () => {
    const steps = lesson(rules);
    expect(steps.map(s => s.action?.type)).toEqual(['discard','chi','discard','pong','discard','kong','win',undefined]);
    for (const {view,action} of steps) {
      expect(view.rules).toEqual(rules);
      if (action) expect(view.actions).toContainEqual(action);
      expect(view.players.slice(1).every(p => !p.hand)).toBe(true);
      expect(view).not.toHaveProperty('wall');
      expect(view).not.toHaveProperty('responses');
    }
    expect(steps[0].view.hand).toHaveLength(14);
    expect(steps[1].view.lastDiscard).toMatchObject({seat:3,tile:2});
    const end = steps[7].view;
    expect(end.players[0].melds.map(m => m.type)).toEqual(['chi','pong','kong']);
    const hk = rules.profile === 'hk';
    expect(end.players[0].bonus).toEqual(hk ? [34] : [34,42]);
    expect(end.result).toMatchObject({winner:0,from:null,tai:4,deltas:hk ? [24,-8,-8,-8] : [102,-34,-34,-34]});
    const req = new Request('https://local/api/mahjong/lesson?profile=' + rules.profile + '&minTai=' + rules.minTai + '&cap=' + rules.cap);
    const response = await mahjongRoute(req, {} as Env, () => { throw Error('unexpected room'); });
    expect(await response.json()).toEqual(steps);
  });

  it('rejects invalid rules and writes without accessing storage', async () => {
    for (const method of ['GET','POST']) {
      const req = new Request('https://local/api/mahjong/lesson?profile=hk&minTai=1&cap=5', {method});
      expect((await mahjongRoute(req, {} as Env, () => '')).status).toBe(method === 'GET' ? 400 : 404);
    }
  });
});
