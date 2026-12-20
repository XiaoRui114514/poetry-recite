import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user: null } }));
  await page.addInitScript(() => localStorage.setItem('hison-poetry-notice-v1', '1'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/index.html');
});

async function openWithPoems(page, target, ids = ['guan-cang-hai', 'guan-ju']) {
  await page.evaluate(selectedIds => {
    PoetryStorage.patch({ stage: '初中', selectedIds });
  }, ids);
  await page.goto('/index.html#/' + target);
  await expect(page.locator('body')).toHaveAttribute('data-view', target);
}

test('@responsive 前进后退分别恢复学段入口、选篇筛选、面板和位置', async ({ page }) => {
  await page.click('[data-stage="初中"]');
  await page.click('[data-filter="grade"][data-value="七年级"]');
  await page.selectOption('#poemSort', 'recent');
  await page.click('[data-poem="guan-cang-hai"]');
  await page.click('#selectedPanel summary');
  const offset = await page.evaluate(() => {
    window.scrollTo(0, 480);
    return window.scrollY;
  });
  expect(offset).toBeGreaterThan(0);
  await page.click('#startBtn');
  await expect(page.locator('#mainNav [aria-current]')).toHaveText('工作台');
  await page.goBack();
  await expect(page.locator('#poemSort')).toHaveValue('recent');
  await expect(page.locator('[data-value="七年级"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#selectedPanel')).toHaveAttribute('open', '');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(offset);
  await page.goBack();
  await expect(page.locator('.stage-card')).toHaveCount(2);
  await page.goForward();
  await page.goForward();
  await expect(page.locator('#mainNav [aria-current]')).toHaveText('工作台');
});

test('@responsive 逐句背和只看重点组合始终有正文，切篇更新地址并可刷新', async ({ page }) => {
  await openWithPoems(page, 'study');
  await expect(page).toHaveURL(/#\/study\?poem=guan-cang-hai$/);
  await page.click('[data-action="toggle-recite"]');
  await page.click('[data-action="toggle-focus"]');
  await page.click('[data-action="reveal-all"]');
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#poemBody .line-item:visible')).toHaveCount(1);
    await expect(page.locator('#poemBody .line-item:visible')).toHaveClass(/is-focus/);
  }
  await page.click('[data-action="next-poem"]');
  await expect(page).toHaveURL(/#\/study\?poem=guan-ju$/);
  await page.reload();
  await expect(page.locator('#studyPoemSelect')).toHaveValue('guan-ju');
  await expect(page).toHaveTitle(/^关雎/);
});

test('@responsive 输入、对照和判分随本轮保留，跳题和返回不会重复计分', async ({ page }) => {
  await openWithPoems(page, 'quiz');
  const cards = page.locator('.quiz-card');
  const first = cards.first();
  await expect(first).toBeInViewport();
  await first.locator('[data-typed]').fill('东临截石');
  await first.locator('[data-typed]').press('Enter');
  await expect(first.locator('[data-diff]')).toContainText('请核对差异');
  await page.click('[data-action="toggle-all"]');
  await page.click('[data-action="toggle-all"]');
  await first.locator('[data-action="mark-wrong"]').click();
  await expect(first.locator('[data-typed]')).toHaveValue('东临截石');
  await page.click('[data-action="next-unanswered"]');
  await expect(cards.nth(1).locator('.btn-eye')).toBeFocused();
  await page.click('[data-action="next-unanswered"]');
  await expect(cards.nth(2).locator('.btn-eye')).toBeFocused();
  await page.click('#mainNav [data-nav="progress"]');
  await expect(page.locator('#heatDay')).toContainText('默写 1 题 · 正确 0 题');
  const days = page.locator('.heatmap button');
  await expect(days).toHaveCount(60);
  await days.last().press('ArrowUp');
  await expect(days.nth(49)).toBeFocused();
  await expect(page.locator('#heatDay')).toHaveText(await days.nth(49).getAttribute('aria-label'));
  await days.nth(0).click();
  await expect(page.locator('.heatmap [tabindex="0"]')).toHaveCount(1);
  await page.click('#mainNav [data-nav="quiz"]');
  await expect(first.locator('[data-typed]')).toHaveValue('东临截石');
  await expect(first.locator('[data-diff]')).toContainText('请核对差异');
  await expect(first.locator('[data-action="mark-right"]')).toBeDisabled();
  if (!await page.locator('#quizOptions').evaluate(el => el.open)) await page.click('#quizOptions summary');
  await page.click('[data-action="generate"]');
  await expect(first.locator('[data-typed]')).toHaveValue('');
  expect(await page.evaluate(() => PoetryStorage.getState().quizStats.total)).toBe(1);
});

test('跨学段互不挤占，分享清单只追加本学段，空清单刷新后保留选篇入口', async ({ page }) => {
  await openWithPoems(page, 'home', ['guan-ju']);
  await page.click('.stage-link');
  await page.click('[data-stage="高中"]');
  await expect(page.locator('#startBtn')).toBeDisabled();
  await page.reload();
  await expect(page.locator('.select-summary')).toHaveText('已选择 0 篇');
  await page.locator('.poem-card').first().click();
  const senior = await page.locator('.poem-card.checked').getAttribute('data-poem');
  await page.click('#startBtn');
  await expect(page.locator('.count-link')).toHaveText('已选 1 篇');
  const code = await page.evaluate(() => PoetryDatabase.all().findIndex(p => p.id === 'jian-jia').toString(36));
  await page.goto('/index.html#/select?list=' + code + '&s=junior');
  await expect(page.locator('.select-summary')).toHaveText('已选择 2 篇');
  await page.goto('/index.html#/select?list=0%25&s=junior');
  await expect(page.locator('.select-summary')).toHaveText('已选择 2 篇');
  await page.click('[data-action="select-none"]');
  expect(await page.evaluate(() => PoetryStorage.getState().selectedIds)).toEqual([senior]);
  await page.goBack();
  await expect(page.locator('#startBtn')).toBeDisabled();
});

test('补下句既能只写缺句，也能检查包含错字的整句', async ({ page }) => {
  await page.evaluate(() => PoetryStorage.updatePrefs({ modes: ['next'] }));
  await openWithPoems(page, 'quiz', ['guan-cang-hai']);
  const card = page.locator('.quiz-card').first();
  const pair = await card.evaluate(el => {
    const q = PoetryQuiz.__internals;
    const poem = PoetryDatabase.byId('guan-cang-hai');
    return q.unitsOf(poem).map(unit => q.buildQuestion(poem, unit, 'next')).find(item => item?.key === el.dataset.key);
  });
  const input = card.locator('[data-typed]');
  const result = card.locator('[data-diff]');
  await input.fill(pair.missing);
  await input.press('Enter');
  await expect(result).toContainText('与当前正文一致');
  await input.fill('错' + pair.answerText.slice(1));
  await input.press('Enter');
  await expect(result.locator('del')).toHaveCount(1);
  await expect(result.locator('ins')).toHaveCount(1);
  await input.fill(pair.answerText);
  await input.press('Enter');
  await expect(result).toContainText('与当前正文一致');
});

test('断网后可刷新并切换到已缓存的背诵页，账号接口不进入缓存', async ({ page, context }) => {
  await openWithPoems(page, 'home');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  const paths = await page.evaluate(async () => {
    const cache = await caches.open('poetry-recite-v' + PoetryMeta.version);
    return (await cache.keys()).map(request => new URL(request.url).pathname);
  });
  expect(paths).toContain('/js/navigation.js');
  expect(paths.some(path => path.startsWith('/api/'))).toBe(false);
  await context.setOffline(true);
  await page.reload();
  await page.click('#mainNav [data-nav="study"]');
  await expect(page.locator('#poemBody')).toContainText('东临碣石');
});

test('顶栏返回父页面后再按浏览器返回，不会多停一次工作台', async ({ page }) => {
  await page.click('[data-stage="初中"]');
  await page.click('[data-poem="guan-cang-hai"]');
  await page.click('#startBtn');
  await page.click('#mainNav [data-nav="study"]');
  await page.click('#headerBack');
  await expect(page.locator('body')).toHaveAttribute('data-view', 'home');
  await page.goBack();
  await expect(page.locator('body')).toHaveAttribute('data-view', 'select');
});

test('黑白双主题在窄屏及横屏保留五个可触达的导航入口', async ({ page }) => {
  await openWithPoems(page, 'home');
  for (const [width, height] of [[320, 568], [375, 667], [844, 390], [1024, 768]]) {
    await page.setViewportSize({ width, height });
    for (const theme of ['light', 'dark']) {
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const result = await page.evaluate(() => {
        const links = Array.from(document.querySelectorAll('#mainNav a'));
        const targets = links.map(link => {
          const { x, y, width, height } = link.getBoundingClientRect();
          return height >= 40 && link.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        });
        const vars = getComputedStyle(document.documentElement);
        const palette = Array.from(vars).filter(key => /^--(color|heat)-/.test(key));
        const colors = palette.map(key => vars.getPropertyValue(key).trim());
        return { targets, colors };
      });
      expect(result.targets).toEqual([true, true, true, true, true]);
      expect(result.colors.length).toBeGreaterThan(15);
      for (const value of result.colors) expect(value).toMatch(/^(#([a-f0-9]{2})\2\2|rgb\(0 0 0 \/ \d+%\))$/i);
      await page.click('#themeToggle');
    }
  }
});
