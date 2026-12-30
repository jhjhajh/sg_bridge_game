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
    // Observe real audio nodes; the browser still enforces its gesture policy.
    await page.addInitScript(() => {
      window.pulses = 0;
      const create = AudioContext.prototype.createOscillator;
      AudioContext.prototype.createOscillator = function() {
        window.lastAudio = this;
        window.pulses++;
        return create.call(this);
      };
    });
    const confirm = async (selector, accept) => {
      const result = page.waitForEvent('dialog').then(async d => {
        expect(d.message()).toContain('Abandon game?');
        if (accept) await d.accept(); else await d.dismiss();
      });
      await press(selector);
      await result;
    };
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
      await confirm('#leave-lesson',false);
      await expect(lesson).toBeVisible();
      await confirm('#leave-lesson',true);
      await expect(lesson).toBeHidden();
      expect(await page.evaluate(() => window.pulses)).toBe(0);
      await press('#learn',true);
      await press('#lesson-audio');
      await expect(page.locator('#lesson-audio')).toHaveAttribute('aria-pressed','true');
      await pick(11);
      await discard(29);
      await expect(lesson.locator('.mistake')).toContainText('North');
      await pick(30);
      const submit = lesson.locator('.mj-discard');
      await expect(submit).toHaveAccessibleName('Discard North wind');
      if (touch) {
        for (const [width,height] of [[320,568],[568,320],[667,375],[844,390],[390,844]]) {
          await page.setViewportSize({width,height});
          await expect.poll(() => lesson.evaluate(dialog => {
            const targets = [...dialog.querySelectorAll('.mj-choice,.mj-discard')];
            return dialog.scrollWidth <= innerWidth && targets.length === 15 && targets.every(button => {
              const r = button.getBoundingClientRect();
              return r.width >= 34 && r.height >= 44 && r.left >= 0 && r.right <= innerWidth + 1 &&
                r.bottom <= innerHeight + 1 && button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
            });
          })).toBe(true);
        }
      }
      await press('#training .mj-discard',true);
      await expect(lesson.locator('.mj-context strong')).toHaveText('3 Characters');
      await expect(lesson.locator('.mj-tip')).toHaveText('North discarded');
      await expect.poll(() => page.evaluate(() => window.lastAudio?.state)).toBe('running');
      expect(await page.evaluate(() => window.pulses)).toBe(2);
      await page.evaluate(() => window.lastAudio.suspend());
      await press('#training .mj-pass');
      await expect(lesson.locator('.mistake')).toContainText('chi');
      await press('#training .mj-chi');
      await expect.poll(() => page.evaluate(() => window.lastAudio.state)).toBe('running');
      await discard(29);
      await press('#training .mj-pong');
      await discard(26);
      await capture('kong');
      await press('#training .mj-kong');
      await expect(lesson.locator('h2')).toHaveText('Win with a pair');
      await press('#training .mj-win',true);
      await expect(lesson.locator('h2')).toContainText(profile === 'hk' ? '4 faan' : '4 tai');
      await expect(lesson.locator('p')).toContainText(profile === 'hk' ? '24 practice points' : '102 practice points');
      await capture('win');
      expect(await page.evaluate(() => window.pulses)).toBeGreaterThanOrEqual(10);
      expect(creates).toEqual([]);
      if (touch) { await press('#restart-lesson'); await press('#skip-lesson'); }
      else await press('#training .cta');
      await expect(lesson).toBeHidden();
      await expect(page.locator('#table .mj-stage[data-profile="' + profile + '"]')).toBeVisible({timeout:20000});
      expect(creates).toMatchObject([{practice:true,profile}]);
      await expect(page.locator('#mj-sound')).toBeChecked();
      await expect(page.locator('#nudge')).toBeHidden();
      const audio = page.locator('#table-audio');
      await expect(audio).toHaveAttribute('aria-pressed','true');
      await press('#table-audio',true);
      await expect(page.locator('#mj-sound')).not.toBeChecked();
      await press('#table-audio');
      await press('#guide');
      await press('#mj-contrast');
      await press('#mj-no-labels');
      await press('#mj-sound');
      await press('#help .close');
      await page.reload();
      await expect(page.locator('#mj-sound')).not.toBeChecked();
      await expect(audio).toHaveAttribute('aria-pressed','false');
      await expect(page.locator('html')).toHaveClass(/mj-contrast/);
      await expect(page.locator('#table .mj-choice svg text').first()).toBeHidden();
      await expect(page.locator('#table .mj-choice')).toHaveCount(14);
      await confirm('#reset',false);
      await expect(page.locator('#table .mj-choice')).toHaveCount(14);
      const code = new URL(page.url()).hash.slice(1);
      await confirm('#reset',true);
      await expect(page.locator('#home')).toBeVisible();
      expect(await page.evaluate(code => sessionStorage.getItem('mahjong-'+code), code)).toBeNull();
      await press('#practice');
      await expect(page.locator('#table .mj-choice')).toHaveCount(14);
      await expect(lesson).toBeHidden();
      await press('#table .mj-choice');
      await press('#table .mj-discard');
      await expect(page.locator('#table .mj-choice')).toHaveCount(13);
      expect(await page.evaluate(() => window.pulses)).toBe(0);
      expect(await worker.db.prepare('SELECT COUNT(*) AS n FROM mahjong_games').first('n')).toBe(0);
      expect(errors).toEqual([]);
    } finally {await context.close();}
  });
}
