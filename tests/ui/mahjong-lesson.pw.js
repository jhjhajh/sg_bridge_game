const { test, expect } = require('@playwright/test');
const { startWorker } = require('./live-worker.cjs');
let worker;
test.setTimeout(180000);
test.beforeAll(async () => { worker = await startWorker(4295); });
test.afterAll(async () => { await worker?.stop(); });

for (const profile of ['sg', 'hk']) for (const touch of [false, true]) {
  test(profile + ' optional guided hand and normal practice on ' + (touch ? 'touch' : 'laptop'), async ({browser}) => {
    const context = await browser.newContext(touch
      ? {viewport:{width:390,height:844}, hasTouch:true, isMobile:true}
      : {viewport:{width:1366,height:900}});
    const page = await context.newPage();
    const errors = [], creates = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => { if (r.url().endsWith('/api/mahjong/create')) creates.push(r.postDataJSON()); });
    await page.route('**/*', route => new URL(route.request().url()).origin === worker.origin ? route.continue() : route.abort());
    const press = async (css,key=false) => {
      const target = page.locator(css).first();
      if (touch) await target.tap();
      else if (key) await target.press('Enter');
      else await target.click();
    };
    const lesson = page.locator('#training');
    const pick = id => press('#training .mj-choice[data-tile="' + id + '"]', true);
    const discard = async id => { await pick(id); await press('#training .mj-discard',true); };
    const capture = label => page.screenshot({path:test.info().outputPath(label + '.png'),animations:'disabled'});
    try {
      await page.goto(worker.origin+'/');
      await page.getByRole('link',{name:/Play Mahjong/}).click();
      await page.selectOption('#profile-select',profile);
      await expect(lesson).toBeHidden();
      await expect(page.locator('#create')).toHaveText('Play multiplayer');
      await press('#learn');
      await pick(0);
      await expect(lesson.locator('.mistake')).toContainText('Characters');
      await pick(11);
      await press('#restart-lesson');
      await expect(lesson.locator('h2')).toHaveText('Find 3 Bamboo');
      await press('#leave-lesson');
      await expect(lesson).toBeHidden();
      await press('#learn',true);
      await pick(11);
      await discard(29);
      await expect(lesson.locator('.mistake')).toContainText('North');
      await discard(30);
      await press('#training .mj-pass');
      await expect(lesson.locator('.mistake')).toContainText('chi');
      await press('#training .mj-chi');
      await discard(29);
      await press('#training .mj-pong');
      await discard(26);
      await capture('kong');
      await press('#training .mj-kong');
      await expect(lesson.locator('h2')).toHaveText('Win with a pair');
      await press('#training .mj-win',true);
      await expect(lesson.locator('h2')).toContainText(profile === 'hk' ? '4 faan' : '4 tai');
      await expect(lesson.locator('p')).toContainText(profile === 'hk' ? '24 practice points' : '96 practice points');
      await capture('win');
      expect(creates).toEqual([]);
      if (touch) { await press('#restart-lesson'); await press('#skip-lesson'); }
      else await press('#training .cta');
      await expect(lesson).toBeHidden();
      await expect(page.locator('#table .mj-stage[data-profile="' + profile + '"]')).toBeVisible({timeout:20000});
      expect(creates).toMatchObject([{practice:true,profile}]);
      expect(await worker.db.prepare('SELECT COUNT(*) AS n FROM mahjong_games').first('n')).toBe(0);
      expect(errors).toEqual([]);
    } finally {await context.close();}
  });
}
