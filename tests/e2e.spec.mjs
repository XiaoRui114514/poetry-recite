/* 端到端测试：覆盖“选择学段 → 勾选篇目 → 全文学习 → 默写自测 → 进度持久化”完整流程。
   运行：npx playwright test */
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

// The static regression server does not run Pages Functions. Account workflows
// use their dedicated API mocks; legacy learning tests remain anonymous.
test.beforeEach(async ({ page }) => {
  await page.route('**/api/auth/me', route => route.fulfill({
    contentType: 'application/json', body: JSON.stringify({ user: null }),
  }));
});

const CONSOLE_IGNORE = [/favicon/i];
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

/* 期望值直接从真实数据文件算出来，不写死数字：
   题库更新后测试会跟着变，不会出现“测试还停留在旧数据上却通过”的情况。 */
function sourceCounts() {
  const sandbox = { console: { warn() {} }, window: null };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of ['data/metadata.js', 'data/junior.js', 'data/senior.js']) {
    vm.runInContext(readFileSync(join(root, file), 'utf8'), sandbox, { filename: file });
  }
  const repo = (sandbox.PoetryMeta.brand && sandbox.PoetryMeta.brand.repo) || { url: '', label: '' };
  const junior = sandbox.POETRY_JUNIOR;
  const senior = sandbox.POETRY_SENIOR;
  /* 逐句翻译期望值直接从题库里取，避免测试写死译文后与数据脱节 */
  const guanCangHai = junior.find((poem) => poem.id === 'guan-cang-hai');
  const guanCangHaiTranslation = guanCangHai.translation;
  /* 考试重点 + 中心思想的期望值同样从题库算出来 */
  const guanCangHaiFocus = guanCangHai.examFocus.map((item) => item.index);
  const guanCangHaiSummary = guanCangHai.summary;
  const allPoems = junior.concat(senior);
  const focusCounts = allPoems.map((poem) => poem.examFocus.length);
  const gradesOf = (poem) => (Array.isArray(poem.grades) && poem.grades.length ? poem.grades : [poem.grade]);
  const countGrades = (list, grades) => list.filter((poem) => grades.some((grade) => gradesOf(poem).includes(grade))).length;
  const countQuery = (list, query) => list.filter((poem) => {
    const grades = gradesOf(poem);
    if (query.grade && !query.grade.some((grade) => grades.includes(grade))) return false;
    if (query.genre && !query.genre.includes(poem.genre)) return false;
    if (query.sourceType && !query.sourceType.includes(poem.sourceType)) return false;
    return true;
  }).length;
  return {
    junior: junior.length,
    senior: senior.length,
    juniorRequired: junior.filter((poem) => poem.required).length,
    seniorRequired: senior.filter((poem) => poem.required).length,
    juniorSixGrade: junior.filter((poem) => poem.grade === '六年级').length,
    juniorSevenGrade: countGrades(junior, ['七年级']),
    juniorGrade: (grades) => countGrades(junior, grades),
    seniorModule: (modules) => countGrades(senior, modules),
    juniorGenre: (genres) => countQuery(junior, { genre: genres }),
    juniorSource: (sources) => countQuery(junior, { sourceType: sources }),
    juniorQuery: (query) => countQuery(junior, query),
    juniorSixShanghai: junior.filter((poem) => poem.grade === '六年级' && poem.sourceType === '上海地区').length,
    libaiJuniorTitles: junior.filter((poem) => poem.author === '李白').map((poem) => poem.title),
    firstJuniorId: junior[0].id,
    unselectedJuniorId: junior.find((poem) => poem.id !== 'guan-ju' && poem.id !== 'jian-jia').id,
    guanCangHaiTranslation: guanCangHaiTranslation,
    guanCangHaiFocus: guanCangHaiFocus,
    guanCangHaiSummary: guanCangHaiSummary,
    totalPoems: allPoems.length,
    totalFocus: focusCounts.reduce((sum, n) => sum + n, 0),
    updatedAt: sandbox.PoetryMeta.updatedAt,
    repoUrl: repo.url,
    repoLabel: repo.label,
  };
}
const COUNTS = sourceCounts();
const footerVersion = `v${pkg.version} · 更新于 ${COUNTS.updatedAt} · 题库 ${COUNTS.totalPoems} 篇`;

function watchErrors(page) {
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (CONSOLE_IGNORE.some((re) => re.test(text))) return;
    errors.push('console: ' + text);
  });
  page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
  page.on('requestfailed', (req) => {
    const url = req.url();
    if (CONSOLE_IGNORE.some((re) => re.test(url))) return;
    errors.push('requestfailed: ' + url + ' ' + (req.failure()?.errorText || ''));
  });
  return errors;
}

async function gotoFresh(page, hash = '') {
  await page.goto('/index.html' + hash);
  await page.evaluate(() => {
    localStorage.clear();
    // 默认跳过首次访问的授权弹窗，弹窗本身由专门的用例覆盖
    localStorage.setItem('hison-poetry-notice-v1', '1');
  });
  await page.goto('/index.html' + hash);
}

async function chooseStage(page, stage = '初中') {
  await page.locator(`[data-stage="${stage}"]`).click();
  await expect(page.locator('.section-title').first()).toHaveText('请选择要背诵的篇目');
}

async function selectPoems(page, titles) {
  for (const title of titles) {
    await page.locator('.poem-card', { hasText: title }).first().click();
  }
}

/** 关掉“首次访问授权说明”弹窗（单文件版 file:// 场景下会真实弹出） */
async function dismissLicense(page) {
  const overlay = page.locator('.brand-overlay');
  try {
    await overlay.waitFor({ state: 'visible', timeout: 2500 });
  } catch (err) {
    return; // 没有弹窗（用户已授权过）
  }
  const ok = page.locator('[data-brand="ok"]');
  if (await ok.count()) await ok.click();
  else await page.keyboard.press('Escape');
  await expect(overlay).toHaveCount(0);
}

test('首次打开显示学段选择页，且控制台无报错', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);

  await expect(page.locator('.app-title')).toHaveText('上海初高古诗文背诵');
  await expect(page.locator('.stage-card')).toHaveCount(2);
  await expect(page.locator('[data-stage="初中"]')).toContainText(`共 ${COUNTS.junior} 篇`);
  await expect(page.locator('[data-stage="高中"]')).toContainText(`共 ${COUNTS.senior} 篇`);
  await expect(page.locator('.bf-brand')).toContainText('Hison');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('首页不再出现“题库 184 篇 / 6 种默写题型”这类标签墙与步骤说明', async ({ page }) => {
  await gotoFresh(page);
  await expect(page.locator('.hero-title')).toHaveText('选好篇目，一句一句背下来');
  await expect(page.locator('.hero-chips')).toHaveCount(0);
  await expect(page.locator('.hero-flow')).toHaveCount(0);
  await expect(page.locator('#viewRoot')).not.toContainText('1 选学段');
  await expect(page.locator('#viewRoot')).not.toContainText('6 种默写题型');
  // 学段卡片本身仍有数量信息，信息不丢
  await expect(page.locator('.stage-card').first()).toContainText(`共 ${COUNTS.junior} 篇`);
});

test('初中：搜索、筛选、多选、全选与取消全选', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');

  // 搜索作者
  await page.fill('#poemSearch', '李白');
  const libaiWorks = COUNTS.libaiJuniorTitles;
  await expect(page.locator('.poem-card')).toHaveCount(libaiWorks.length);
  const titles = await page.locator('.poem-card .poem-title').allInnerTexts();
  expect(titles.every((t) => libaiWorks.includes(t))).toBe(true);

  // 清空搜索 + 年级筛选
  await page.click('[data-action="clear-search"]');
  await page.click('[data-filter="grade"][data-value="六年级"]');
  await expect(page.locator('.poem-card')).toHaveCount(COUNTS.juniorSixGrade);

  // 回到全部并多选
  await page.click('[data-filter="grade"][data-value=""]');
  await selectPoems(page, ['关雎', '蒹葭', '观沧海']);
  await expect(page.locator('.select-summary')).toHaveText('已选择 3 篇');
  await expect(page.locator('.selected-chip')).toHaveCount(3);

  // 取消其中一篇
  await page.locator('.poem-card', { hasText: '蒹葭' }).first().click();
  await expect(page.locator('.select-summary')).toHaveText('已选择 2 篇');

  // 取消全选
  await page.click('[data-action="select-none"]');
  await expect(page.locator('.select-summary')).toHaveText('已选择 0 篇');

  // 全选当前结果（六年级 6 篇）
  await page.click('[data-filter="grade"][data-value="六年级"]');
  await page.click('[data-action="select-all"]');
  await expect(page.locator('.select-summary')).toHaveText(`已选择 ${COUNTS.juniorSixGrade} 篇`);

  // 只选课标必背（60 篇）
  await page.click('[data-filter="grade"][data-value=""]');
  await page.click('[data-action="select-none"]');
  await page.click('[data-action="select-required"]');
  await expect(page.locator('.select-summary')).toHaveText(`已选择 ${COUNTS.juniorRequired} 篇`);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('进入学习后可返回，且选择与进度在刷新后保留', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '高中');
  await page.click('[data-action="select-required"]');
  await page.click('[data-action="start"]');

  await expect(page.locator('.section-title', { hasText: '高中背诵工作台' }).first()).toContainText('高中背诵工作台');
  await expect(page.locator('.stat-box').first()).toContainText(`0 / ${COUNTS.seniorRequired}`);

  await page.reload();
  await expect(page.locator('.section-title', { hasText: '高中背诵工作台' }).first()).toContainText('高中背诵工作台');
  await expect(page.locator('.header-meta')).toContainText(`已选 ${COUNTS.seniorRequired} 篇`);

  // 返回选择页
  await page.click('#headerBack');
  await expect(page.locator('.section-title').first()).toHaveText('请选择要背诵的篇目');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('全文学习：逐句隐藏/显示、关键词隐藏、上一句下一句', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="study"]');

  await expect(page.locator('.poem-head h2')).toHaveText('观沧海');
  await expect(page.locator('.poem-byline')).toContainText('曹操');
  const lines = page.locator('.line-item');
  await expect(lines).toHaveCount(6);
  await expect(lines.first()).toContainText('东临碣石，以观沧海。');

  // 点击句子 → 隐藏
  await lines.first().click();
  await expect(lines.first()).toContainText('□□□□，□□□□。');
  await lines.first().click();
  await expect(lines.first()).toContainText('东临碣石，以观沧海。');

  // 逐句隐藏 + 关键词隐藏
  await page.click('[data-action="hide-all"]');
  await expect(page.locator('.line-item.is-hidden')).toHaveCount(6);
  await page.click('[data-action="toggle-keyword"]');
  await expect(page.locator('.line-item').first()).toContainText('东□□□，以□□□。');

  // 显示全部
  await page.click('[data-action="reveal-all"]');
  await expect(page.locator('.line-item.is-hidden')).toHaveCount(0);

  // 上一句 / 下一句
  await page.click('[data-action="next-line"]');
  await page.click('[data-action="next-line"]');
  await expect(page.locator('.line-item.is-active')).toContainText('水何澹澹，山岛竦峙。');
  await page.click('[data-action="prev-line"]');
  await expect(page.locator('.line-item.is-active')).toContainText('东临碣石，以观沧海。');

  // 已学习标记
  await expect(page.locator('.badge', { hasText: '已学习' })).toHaveCount(1);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('全文学习：逐句翻译与原文显隐严格同步，且隐藏时不改变布局高度', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="study"]');

  const lines = page.locator('.line-item');
  const zh = page.locator('.line-item .line-zh');
  await expect(lines).toHaveCount(6);
  await expect(zh).toHaveCount(6);

  // 1. 默认（显示全部）：每句下面都有对应翻译
  const firstLine = lines.first();
  await expect(firstLine).toContainText('东临碣石，以观沧海。');
  await expect(firstLine.locator('.line-zh')).toHaveText(COUNTS.guanCangHaiTranslation[0]);
  await expect(lines.nth(1).locator('.line-zh')).toHaveText(COUNTS.guanCangHaiTranslation[1]);
  const texts = await zh.allTextContents();
  expect(texts.every((text) => text.trim().length > 0), JSON.stringify(texts)).toBe(true);
  const visibleCount = await page.locator('.line-zh:not(.is-off)').count();
  expect(visibleCount).toBe(6);

  // 记录原始高度与滚动位置：之后每次操作都必须保持一致
  const heights = async () => page.evaluate(() => ({
    body: document.getElementById('poemBody').getBoundingClientRect().height,
    scroll: window.scrollY,
    doc: document.documentElement.scrollHeight,
  }));
  const before = await heights();

  // 2. 点击某一句 → 原文与翻译一起隐藏（翻译仍在 DOM 里，只是 visibility 收起）
  await firstLine.click();
  await expect(firstLine).toContainText('□□□□，□□□□。');
  await expect(firstLine.locator('.line-zh')).toHaveClass(/is-off/);
  await expect(firstLine.locator('.line-zh')).toBeHidden();
  await expect(page.locator('.line-zh:not(.is-off)')).toHaveCount(5);
  let now = await heights();
  expect(now.body, '逐句隐藏后 poemBody 高度不应变化').toBeCloseTo(before.body, 0);
  expect(now.doc, '逐句隐藏后文档总高度不应变化').toBe(before.doc);

  // 3. 再点一次 → 原文与翻译一起恢复
  await firstLine.click();
  await expect(firstLine).toContainText('东临碣石，以观沧海。');
  await expect(firstLine.locator('.line-zh')).not.toHaveClass(/is-off/);
  await expect(page.locator('.line-zh:not(.is-off)')).toHaveCount(6);
  now = await heights();
  expect(now.body).toBeCloseTo(before.body, 0);

  // 4. 逐句隐藏 → 全部翻译隐藏，但高度不变
  await page.click('[data-action="hide-all"]');
  await expect(page.locator('.line-item.is-hidden')).toHaveCount(6);
  await expect(page.locator('.line-zh:not(.is-off)')).toHaveCount(0);
  now = await heights();
  expect(now.body, '逐句隐藏后 poemBody 高度不应变化').toBeCloseTo(before.body, 0);
  expect(now.doc, '逐句隐藏后文档总高度不应变化').toBe(before.doc);

  // 5. 显示全部 → 原文与翻译一起恢复
  await page.click('[data-action="reveal-all"]');
  await expect(page.locator('.line-item.is-hidden')).toHaveCount(0);
  await expect(page.locator('.line-zh:not(.is-off)')).toHaveCount(6);
  now = await heights();
  expect(now.body).toBeCloseTo(before.body, 0);
  expect(now.doc).toBe(before.doc);

  // 6. 关键词隐藏 → 全部翻译隐藏；再点一次恢复（关键词隐藏是开关）
  await page.click('[data-action="toggle-keyword"]');
  await expect(lines.first()).toContainText('东□□□，以□□□。');
  await expect(page.locator('.line-zh:not(.is-off)')).toHaveCount(0);
  now = await heights();
  expect(now.body, '关键词隐藏后 poemBody 高度不应变化').toBeCloseTo(before.body, 0);
  expect(now.doc, '关键词隐藏后文档总高度不应变化').toBe(before.doc);

  await page.click('[data-action="toggle-keyword"]');
  // 再点一次只是退出“关键词隐藏”，句子仍是隐藏状态（整句挖空），翻译继续隐藏
  await expect(lines.first()).toContainText('□□□□，□□□□。');
  await expect(page.locator('.line-zh:not(.is-off)')).toHaveCount(0);
  await page.click('[data-action="reveal-all"]');
  await expect(page.locator('.line-zh:not(.is-off)')).toHaveCount(6);

  // 7. 上一句 / 下一句：原文与翻译的状态保持一致
  await page.click('[data-action="next-line"]');
  await expect(page.locator('.line-item.is-active').locator('.line-zh')).not.toHaveClass(/is-off/);
  await page.click('[data-action="next-line"]');
  await expect(page.locator('.line-item.is-active')).toContainText('水何澹澹，山岛竦峙。');
  await expect(page.locator('.line-item.is-active .line-zh')).toHaveText(COUNTS.guanCangHaiTranslation[1]);

  // 8. 反复切换不应改变文档高度（布局稳定）
  for (let i = 0; i < 4; i += 1) {
    await page.click('[data-action="hide-all"]');
    await page.click('[data-action="reveal-all"]');
  }
  now = await heights();
  expect(now.doc, '反复隐藏 / 显示后文档总高度不应漂移').toBe(before.doc);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('全文学习：长文言文每句都有翻译且不出现横向溢出', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '高中');
  await page.click('[data-action="select-none"]');
  await page.fill('#poemSearch', '滕王阁序');
  await page.locator('.poem-card', { hasText: '滕王阁序' }).first().click();
  await page.click('[data-action="start"]');
  await page.click('[data-action="study"]');

  const lines = page.locator('.line-item');
  const total = await lines.count();
  expect(total).toBeGreaterThan(40);
  await expect(page.locator('.line-zh')).toHaveCount(total);
  const texts = await page.locator('.line-zh').allTextContents();
  expect(texts.filter((text) => !text.trim()).length, '不应有空白翻译').toBe(0);

  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return Math.max(doc.scrollWidth - doc.clientWidth, document.body.scrollWidth - doc.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(1);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('默写自测：生成题目、展开答案、判分、错题本、换一批', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['关雎', '蒹葭', '观沧海', '次北固山下']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="quiz"]');

  const cards = page.locator('.quiz-card');
  await expect(cards).toHaveCount(10);
  await expect(cards.first().locator('.answer-wrapper')).not.toHaveClass(/show/);

  // 单题展开 / 收起
  await cards.first().locator('.btn-eye').click();
  await expect(cards.first().locator('.answer-wrapper')).toHaveClass(/show/);
  await cards.first().locator('.btn-eye').click();
  await expect(cards.first().locator('.answer-wrapper')).not.toHaveClass(/show/);

  // 显示全部 / 隐藏全部
  await page.click('[data-action="toggle-all"]');
  await expect(page.locator('.answer-wrapper.show')).toHaveCount(10);
  await page.click('[data-action="toggle-all"]');
  await expect(page.locator('.answer-wrapper.show')).toHaveCount(0);

  // 判分：答对 1 题
  await cards.first().locator('[data-action="mark-right"]').click();
  await expect(page.locator('#quizCounter')).toContainText('已作答 1 题');
  await expect(cards.first().locator('.badge', { hasText: '答对' })).toHaveCount(1);

  // 答错 → 进错题本
  await cards.nth(1).locator('[data-action="mark-wrong"]').click();
  await page.click('#headerBack');
  await page.click('[data-action="progress"]');
  await expect(page.locator('.progress-item', { hasText: '错 ' })).toHaveCount(1);
  await expect(page.locator('.stat-box').nth(1)).toContainText('2');

  // 错题再练
  await page.click('[data-practice]');
  await expect(page.locator('#quizList .quiz-card')).not.toHaveCount(0);

  // 换一批题目：用 data-key 比较（题干文字可能重名，key 才是真实身份）
  const firstKeys = await page.locator('.quiz-card').evaluateAll((cards) => cards.map((card) => card.getAttribute('data-key')));
  await page.click('[data-action="generate"]');
  await expect(page.locator('.quiz-card')).toHaveCount(10);
  const afterKeys = await page.locator('.quiz-card').evaluateAll((cards) => cards.map((card) => card.getAttribute('data-key')));
  expect(afterKeys.length).toBe(10);
  expect(afterKeys.some((key) => firstKeys.includes(key))).toBe(false);

  expect(errors, errors.join('\n')).toEqual([]);
});

test('题型开关：只保留“整句默写”时全部为该题型', async ({ page }) => {
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海', '天净沙·秋思']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="quiz"]');

  for (const key of ['blank-full', 'next', 'prev', 'keyword', 'mixed']) {
    await page.uncheck(`[data-mode="${key}"]`);
  }
  await page.check('[data-mode="full"]');
  await page.click('[data-action="generate"]');
  const modeLabels = await page.locator('.quiz-card .mode-badge').allInnerTexts();
  expect(modeLabels.length).toBeGreaterThan(0);
  expect(modeLabels.every((t) => t === '整句默写')).toBe(true);
});

test('练习题量切换与清空本轮', async ({ page }) => {
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-required"]');
  await page.click('[data-action="start"]');
  await page.click('[data-action="quiz"]');

  await page.click('[data-count="5"]');
  await page.click('[data-action="generate"]');
  await expect(page.locator('.quiz-card')).toHaveCount(5);

  await page.click('[data-count="20"]');
  await page.click('[data-action="generate"]');
  await expect(page.locator('.quiz-card')).toHaveCount(20);

  await page.click('[data-action="clear"]');
  await expect(page.locator('.quiz-card')).toHaveCount(0);
  await expect(page.locator('#quizList')).toContainText('还没有题目');
});

test('只选一篇也能正常学习与出题', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '高中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['静女']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="quiz"]');
  const singleCards = page.locator('.quiz-card');
  const singleCount = await singleCards.count();
  expect(singleCount).toBeGreaterThanOrEqual(6);
  const texts = await singleCards.allInnerTexts();
  expect(texts.every((t) => t.includes('《静女》'))).toBe(true);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('长文言文（滕王阁序）不出错且题目可读', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '高中');
  await page.click('[data-action="select-none"]');
  await page.fill('#poemSearch', '滕王阁序');
  await selectPoems(page, ['滕王阁序']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="study"]');
  await expect(page.locator('.line-item')).not.toHaveCount(0);
  await page.click('[data-action="hide-all"]');
  await expect(page.locator('.line-item.is-hidden')).not.toHaveCount(0);
  await page.click('[data-action="reveal-all"]');
  await expect(page.locator('.poem-body')).toContainText('落霞与孤鹜齐飞，秋水共长天一色。');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('篇名含括号、词牌名与特殊标点显示正常', async ({ page }) => {
  await gotoFresh(page);
  await chooseStage(page, '高中');
  await page.click('[data-action="select-none"]');
  await page.fill('#poemSearch', '论语');
  await selectPoems(page, ['《论语》十二章']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="study"]');
  await expect(page.locator('.poem-head h2')).toHaveText('《论语》十二章');
  await page.click('[data-action="toggle-keyword"]');
  await expect(page.locator('.poem-body')).toContainText('《诗》');
  await expect(page.locator('.line-item').first()).toContainText('子□');

  await page.click('#headerBack');
  await page.click('[data-action="to-select"]');
  await expect(page.locator('.section-title').first()).toHaveText('请选择要背诵的篇目');
  await page.click('#headerBack');
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await page.fill('#poemSearch', '水调歌头');
  await selectPoems(page, ['水调歌头（明月几时有）']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="study"]');
  await expect(page.locator('.poem-head h2')).toHaveText('水调歌头（明月几时有）');
  await expect(page.locator('.poem-body')).toContainText('但愿人长久，千里共婵娟。');
});

test('localStorage 被清空 / 数据异常时页面仍能打开', async ({ page }) => {
  const errors = watchErrors(page);
  const KEY = 'ruishao-poetry-study-v1';

  await page.goto('/index.html');
  await page.evaluate((key) => localStorage.setItem(key, '{"broken": tru'), KEY);
  await page.reload();
  await expect(page.locator('.stage-card')).toHaveCount(2);

  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('.stage-card')).toHaveCount(2);

  await page.evaluate(
    (key) => localStorage.setItem(key, JSON.stringify({ selectedIds: {}, quizStats: 'x', wrongBook: 'oops', stage: 42, prefs: 'nope' })),
    KEY,
  );
  await page.reload();
  await expect(page.locator('.stage-card')).toHaveCount(2);
  await expect(page.locator('.header-meta')).toBeEmpty();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('清空本地数据后刷新不会卡在空的学习页', async ({ page }) => {
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="quiz"]');
  await expect(page.locator('.quiz-card')).not.toHaveCount(0);

  // 模拟用户手动清空浏览器数据后刷新
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('.stage-card')).toHaveCount(2);
});

test('题库为空时给出提示且不报错', async ({ page }) => {
  await page.route('**/data/junior.js', (route) => route.fulfill({ contentType: 'text/javascript', body: 'window.POETRY_JUNIOR = [];' }));
  await page.route('**/data/senior.js', (route) => route.fulfill({ contentType: 'text/javascript', body: 'window.POETRY_SENIOR = [];' }));
  const errors = watchErrors(page);
  await page.goto('/index.html');
  await expect(page.locator('#viewRoot')).toContainText('题库为空');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('重置本地数据会清空选择与错题', async ({ page }) => {
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="quiz"]');
  await page.locator('.quiz-card').first().locator('[data-action="mark-wrong"]').click();
  await page.click('#headerBack');
  await page.click('[data-action="progress"]');
  page.once('dialog', (dialog) => dialog.accept());
  await page.click('[data-action="reset"]');
  await expect(page.locator('.stage-card')).toHaveCount(2);
  await chooseStage(page, '初中');
  await expect(page.locator('.select-summary')).toHaveText('已选择 0 篇');
});

test('单文件版（dist）可直接用 file:// 打开', async ({ page }) => {
  const errors = watchErrors(page);
  const fileUrl = new URL('../dist/上海初高古诗文背诵.html', import.meta.url).href;
  await page.goto(fileUrl);
  await expect(page.locator('.app-title')).toHaveText('上海初高古诗文背诵');
  await dismissLicense(page);
  await expect(page.locator('.bf-ver')).toHaveText(footerVersion);
  await page.locator('[data-stage="初中"]').click();
  await expect(page.locator('.poem-card')).not.toHaveCount(0);
  await page.locator('.poem-card').first().click();
  await page.click('[data-action="start"]');
  await expect(page.locator('.section-title', { hasText: '初中背诵工作台' }).first()).toContainText('初中背诵工作台');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('模块化版本也能直接用 file:// 打开（无需服务器）', async ({ page }) => {
  const errors = watchErrors(page);
  const fileUrl = new URL('../index.html', import.meta.url).href;
  await page.goto(fileUrl);
  await expect(page.locator('.app-title')).toHaveText('上海初高古诗文背诵');
  await expect(page.locator('.stage-card')).toHaveCount(2);
  await dismissLicense(page);
  await page.locator('[data-stage="高中"]').click();
  await expect(page.locator('.poem-card')).not.toHaveCount(0);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('所有页面按钮都有明确功能，没有“死按钮”', async ({ page }) => {
  const known = [
    '#headerBack',
    '#themeToggle',
    // Shared account controls have direct listeners and dedicated workflow tests.
    '.learning-cloud-entry',
    '.learning-cloud-dialog',
    '[data-brand]',
    '[data-action]',
    '[data-stage]',
    '[data-poem]',
    '[data-remove]',
    '[data-filter]',
    '[data-study]',
    '[data-practice]',
    '[data-remove-wrong]',
    '[data-safe]',
    '[data-line]',
    '[data-hint]',
    '[data-mode]',
    '[data-count]',
    '[data-scope]',
    '[data-question-filter]',
  ];

  async function collectDeadButtons(label) {
    const dead = await page.evaluate((selectors) => {
      const buttons = [...document.querySelectorAll('button')];
      return buttons
        .filter((btn) => {
          if (btn.hidden || btn.disabled) return false;
          return !selectors.some((selector) => btn.matches(selector) || btn.closest(selector));
        })
        .map((btn) => (btn.textContent || '').trim().slice(0, 20));
    }, known);
    expect(dead, `${label} 存在没有绑定功能的按钮：` + dead.join(' / ')).toEqual([]);
  }

  await gotoFresh(page);
  await collectDeadButtons('学习阶段页');

  await chooseStage(page, '初中');
  await collectDeadButtons('篇目选择页');
  await page.click('[data-action="select-required"]');
  await collectDeadButtons('篇目选择页（有选中）');

  await page.click('[data-action="start"]');
  await collectDeadButtons('工作台');

  await page.click('[data-action="study"]');
  await collectDeadButtons('全文学习');

  await page.click('#headerBack');
  await page.click('[data-action="quiz"]');
  await collectDeadButtons('默写自测');

  await page.click('#headerBack');
  await page.click('[data-action="progress"]');
  await collectDeadButtons('我的进度');
});

test('页面中文编码正确，标题与正文没有乱码', async ({ page }) => {
  await gotoFresh(page);
  await expect(page.locator('.app-title')).toHaveText('上海初高古诗文背诵');
  const charset = await page.evaluate(() => document.characterSet);
  expect(charset.toLowerCase()).toBe('utf-8');

  await chooseStage(page, '初中');
  await page.fill('#poemSearch', '观沧海');
  await selectPoems(page, ['观沧海']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="study"]');
  await expect(page.locator('.poem-body')).toContainText('东临碣石，以观沧海。');
  await expect(page.locator('.poem-body')).toContainText('水何澹澹，山岛竦峙。');
  await expect(page.locator('.poem-body')).not.toContainText('�');
});

test('深色模式：跟随系统、手动切换并记住选择', async ({ page }) => {
  const errors = watchErrors(page);

  // 跟随系统（无本地记录时）
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/index.html');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('#themeToggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#themeToggle .sun')).toBeVisible();
  await expect(page.locator('#themeToggle .moon')).toBeHidden();

  await dismissLicense(page);
  // 手动切回浅色并刷新，选择要保留
  await page.click('#themeToggle');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  // 再切到深色，刷新后仍然生效
  await page.click('#themeToggle');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('#themeToggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#themeToggle .sun')).toBeVisible();
  await expect(page.locator('#themeToggle .moon')).toBeHidden();

  // 深色模式下关键流程仍然可用
  await page.locator('[data-stage="初中"]').click();
  await page.locator('.poem-card', { hasText: '观沧海' }).first().click();
  await page.click('[data-action="start"]');
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent').toBe(true);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('作者品牌层：页脚署名、印章账号与首次授权弹窗', async ({ page }) => {
  const errors = watchErrors(page);

  // 首次访问：自动弹出授权说明
  await page.goto('/index.html');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  const overlay = page.locator('.brand-overlay');
  await expect(overlay).toBeVisible();
  await expect(overlay.locator('[data-brand="ok"]')).toBeFocused();
  await expect(overlay).toContainText('Hison 制作');
  await expect(overlay).toContainText('XRuiiiiii');
  await expect(overlay).toContainText('xiaoruiaaa520');
  await page.click('[data-brand="ok"]');
  await expect(overlay).toHaveCount(0);

  // 页脚署名
  await expect(page.locator('.bf-brand')).toContainText('Hison');
  await expect(page.locator('.bf-brand')).toContainText('XRuiiiiii');
  await expect(page.locator('.bf-ver')).toHaveText(footerVersion);

  // 版本号下方有 GitHub 开源仓库链接（新窗口打开、带 rel 保护）
  const repoLink = page.locator('.bf-repo a');
  await expect(repoLink).toHaveText(COUNTS.repoLabel);
  await expect(repoLink).toHaveAttribute('href', COUNTS.repoUrl);
  await expect(repoLink).toHaveAttribute('target', '_blank');
  await expect(repoLink).toHaveAttribute('rel', /noopener/);
  const verBox = await page.locator('.bf-ver').boundingBox();
  const repoBox = await page.locator('.bf-repo').boundingBox();
  expect(repoBox.y, 'GitHub 链接应在版本号下面').toBeGreaterThan(verBox.y);

  // 首页品牌标签（点击可打开授权说明）
  await expect(page.locator('.brand-chip')).toContainText('Hison');

  // 右下角印章：点击展开账号
  await page.click('[data-brand="seal"] .bs-face');
  await expect(page.locator('[data-brand="seal"]')).toHaveClass(/on/);
  await expect(page.locator('[data-brand="seal"]')).toContainText('抖音');
  await expect(page.locator('[data-brand="seal"]')).toContainText('小红书');
  await page.click('.hero-title');
  await expect(page.locator('[data-brand="seal"]')).not.toHaveClass(/on/);

  // 鼠标移到右下角水印上：胶囊原地展开成署名卡片（无图标）；移开自动收起
  const viewport = page.viewportSize();
  const seal = page.locator('[data-brand="seal"]');
  await page.mouse.move(10, 10); // 先离开水印，等收起动画结束再测量
  await expect.poll(async () => (await seal.boundingBox()).height, '水印应先收回成小胶囊').toBeLessThan(60);
  const before = await seal.boundingBox();
  expect(before.width).toBeGreaterThan(before.height); // 默认是小胶囊
  await expect(page.locator('[data-brand="seal"] .bs-stamp')).toHaveCount(0); // 不再有图标
  await page.hover('[data-brand="seal"]');
  await expect(page.locator('[data-brand="seal"] .bs-panel')).toBeVisible();
  await expect(page.locator('[data-brand="seal"] .bs-panel')).toContainText('XRuiiiiii');
  await expect.poll(async () => (await seal.boundingBox()).width, '悬停后应展开成卡片').toBeGreaterThanOrEqual(150);
  const after = await seal.boundingBox();
  expect(after.height).toBeGreaterThan(before.height + 20);
  await expect(page.locator('[data-brand="seal"] .bs-face')).toContainText('by Hison');
  // 卡片仍然贴着右下角（留 24px 容差）
  expect(viewport.width - (after.x + after.width)).toBeLessThanOrEqual(24);
  expect(viewport.height - (after.y + after.height)).toBeLessThanOrEqual(24);
  await page.hover('.hero-title');
  await expect(page.locator('[data-brand="seal"] .bs-panel')).toBeHidden();
  await expect
    .poll(async () => {
      const box = await seal.boundingBox();
      return box.width < 120;
    }, '移开鼠标后应恢复成小胶囊')
    .toBe(true);

  // 再次访问不再自动弹窗
  await page.reload();
  await expect(page.locator('.brand-overlay')).toHaveCount(0);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('正文带有作者隐形指纹，可在复制文本中反查', async ({ page }) => {
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="study"]');

  const decoded = await page.evaluate(() => {
    const text = document.getElementById('poemBody').textContent;
    return {
      hasZeroWidth: text.indexOf('\u2060') !== -1,
      decoded: window.PoetryBrand.inspect(text),
      identity: window.PoetryBrand.identity(),
    };
  });
  expect(decoded.hasZeroWidth).toBe(true);
  expect(decoded.decoded).toContain('Hison');
  expect(decoded.decoded).toContain('XRuiiiiii');
  expect(decoded.identity.tag).toBe('Hison 制作');

  // 默写答案里同样带有指纹
  await page.click('#headerBack');
  await page.click('[data-action="quiz"]');
  const answerDecoded = await page.evaluate(() => {
    const el = document.querySelector('.answer-text');
    return window.PoetryBrand.inspect(el.textContent);
  });
  expect(answerDecoded).toContain('xiaoruiaaa520');
});

test('错题「再练一次」只练该篇，且不会虚增错误次数', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海', '关雎']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="quiz"]');

  // 先答错一题，让它进错题本
  await page.locator('.quiz-card').first().locator('[data-action="mark-wrong"]').click();
  await page.click('#headerBack');
  await page.click('[data-action="progress"]');
  const wrongRow = page.locator('.progress-item', { hasText: '错 ' });
  await expect(wrongRow).toContainText('错 1 次');
  const wrongTitle = (await wrongRow.locator('.pi-main > div').first().innerText()).trim();

  // 再练一次 → 只出这一篇的题
  await page.click('[data-practice]');
  await expect(page.locator('[data-scope="focus"]')).toHaveClass(/active/);
  const poems = await page.locator('.quiz-card .badge-primary').allInnerTexts();
  expect(poems.length).toBeGreaterThan(0);
  expect(new Set(poems).size).toBe(1);
  expect(poems[0]).toContain(wrongTitle);

  // 打开练习本身不算答错：错误次数保持 1
  await page.click('#headerBack');
  await page.click('[data-action="progress"]');
  await expect(page.locator('.progress-item', { hasText: '错 ' })).toContainText('错 1 次');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('同一题重复判分不会重复计分', async ({ page }) => {
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="quiz"]');

  const card = page.locator('.quiz-card').first();
  await card.locator('[data-action="mark-right"]').click();
  await expect(card.locator('[data-action="mark-right"]')).toBeDisabled();
  await expect(card.locator('[data-action="mark-wrong"]')).toBeDisabled();
  // 绕过 disabled 再触发一次，统计仍然只记一次
  await card.locator('[data-action="mark-right"]').dispatchEvent('click');
  await expect(page.locator('#quizCounter')).toContainText('已作答 1 题');

  await page.click('#headerBack');
  await page.click('[data-action="progress"]');
  await expect(page.locator('.stat-box').nth(1).locator('.stat-num')).toHaveText('1');
  await expect(page.locator('.stat-box').nth(3).locator('.stat-num')).toHaveText('1');
});

test('「整句默写」只给篇目与句序，不泄露挖空提示', async ({ page }) => {
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="quiz"]');

  for (const key of ['blank-full', 'next', 'prev', 'keyword', 'mixed']) {
    await page.uncheck(`[data-mode="${key}"]`);
  }
  await page.check('[data-mode="full"]');
  await page.click('[data-action="generate"]');

  const question = page.locator('.quiz-card .question-text').first();
  await expect(question).toContainText('请默写本篇第');
  await expect(question).not.toContainText('□');
  await page.locator('.quiz-card').first().locator('.btn-eye').click();
  await expect(page.locator('.answer-text').first()).not.toBeEmpty();
});

test('畸形链接与不存在的篇目不会让页面崩溃', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海']);
  await page.click('[data-action="start"]');

  await page.goto('/index.html#/study?poem=%');
  await expect(page.locator('#viewRoot')).not.toContainText('页面渲染出现异常');
  await expect(page.locator('.poem-head h2')).toHaveText('观沧海');

  await page.goto('/index.html#/study?poem=' + encodeURIComponent('不存在的篇目'));
  await expect(page.locator('#viewRoot')).not.toContainText('页面渲染出现异常');
  await expect(page.locator('.poem-head h2')).toHaveText('观沧海');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('学习页边界：空 poem / 未选中 / 跨学段 / 非法编码都落到已选篇目，且不会误标记已学习', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['关雎']);
  await page.click('[data-action="start"]');

  const cases = [
    '#/study',
    '#/study?poem=',
    '#/study?poem=' + encodeURIComponent(COUNTS.unselectedJuniorId),
    '#/study?poem=jing-nv',
    '#/study?poem=%',
    '#/study?poem=' + encodeURIComponent('不存在的篇目'),
  ];
  for (const hash of cases) {
    await page.goto('/index.html' + hash);
    await page.reload();
    await expect(page.locator('.poem-head h2'), hash).toHaveText('关雎');
    const learned = await page.evaluate(() => Object.keys(window.PoetryStorage.getState().learnedIds).sort());
    expect(learned, `${hash}: 只能把已选中的篇目标记为已学习`).toEqual(['guan-ju']);
  }
  expect(errors, errors.join('\n')).toEqual([]);
});

test('切换页面后回到顶部，不会停在上一页的滚动位置', async ({ page }) => {
  await gotoFresh(page);
  await chooseStage(page, '高中');
  await page.click('[data-action="select-none"]');
  await page.fill('#poemSearch', '滕王阁序');
  await selectPoems(page, ['滕王阁序']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="study"]');

  await page.evaluate(() => window.scrollTo(0, 1500));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(1500);
  await page.click('#headerBack');
  await expect(page.locator('.section-title', { hasText: '高中背诵工作台' }).first()).toContainText('高中背诵工作台');
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

/* ================= 第二轮审计新增用例 ================= */

test('无效的“只练这一篇”链接（不存在 / 非法转义 / 未选中 / 跨学段）都会回到全部已选篇目', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['关雎', '蒹葭']);
  await page.click('[data-action="start"]');

  const selectedTitles = ['关雎', '蒹葭'];

  async function expectFallbackToAll(label, hash) {
    // 每次都整页重新加载：hash 相同文档导航不会重新挂载视图，直接 goto 会读到上一个用例的状态
    await page.goto('/index.html' + hash);
    await page.reload();
    const state = await page.evaluate(() => window.PoetryQuiz.currentState());
    expect(state.focusPoemId, `${label}: focusPoemId 必须清空`).toBe('');
    expect(state.scope, `${label}: scope 必须回退 all`).toBe('all');
    await expect(page.locator('[data-scope="all"]'), `${label}: “全部已选篇目”应处于选中态`).toHaveClass(/active/);
    await expect(page.locator('[data-scope="focus"]')).toHaveCount(0);
    const badges = await page.locator('.quiz-card .badge-primary').allInnerTexts();
    expect(badges.length, label).toBeGreaterThan(0);
    expect(badges.every((text) => selectedTitles.some((title) => text.includes(title))), label).toBe(true);
  }

  await expectFallbackToAll('不存在的篇目', '#/quiz?poem=' + encodeURIComponent('不存在的篇目'));
  await expectFallbackToAll('非法 URI 转义', '#/quiz?poem=%');
  await expectFallbackToAll('未选中的有效篇目', '#/quiz?poem=' + encodeURIComponent(COUNTS.unselectedJuniorId));
  await expectFallbackToAll('跨学段的篇目', '#/quiz?poem=jing-nv');

  // 选中范围内的篇目仍然可以正常聚焦
  await page.goto('/index.html#/quiz?poem=' + encodeURIComponent('guan-ju'));
  await page.reload();
  const focused = await page.evaluate(() => window.PoetryQuiz.currentState());
  expect(focused.focusPoemId).toBe('guan-ju');
  expect(focused.scope).toBe('focus');
  await expect(page.locator('[data-scope="focus"]')).toHaveClass(/active/);

  // 同一个视图内直接改地址栏（不刷新页面）也必须重新校验 focus
  await page.goto('/index.html#/quiz?poem=' + encodeURIComponent(COUNTS.unselectedJuniorId));
  const changed = await page.evaluate(() => window.PoetryQuiz.currentState());
  expect(changed.focusPoemId).toBe('');
  expect(changed.scope).toBe('all');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('素材不足时如实提示“最多可生成 X 题”，不再假装生成用户要求的数量', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="quiz"]');

  // 只保留“整句默写”并要求 30 题：观沧海只有 6 句
  for (const key of ['blank-full', 'next', 'prev', 'keyword', 'mixed']) {
    await page.uncheck(`[data-mode="${key}"]`);
  }
  await page.check('[data-mode="full"]');
  const sentences = await page.evaluate(() => window.PoetryUtils.splitSentences(window.PoetryDatabase.byId('guan-cang-hai').text).length);
  await page.click('[data-count="30"]');
  await page.click('[data-action="generate"]');

  await expect(page.locator('.quiz-card')).toHaveCount(sentences);
  await expect(page.locator('#quizNotice')).toContainText(`当前条件最多可生成 ${sentences} 题`);
  await expect(page.locator('#quizNotice')).toContainText(`本次生成 ${sentences} / 30 题`);
  await expect(page.locator('#quizCounter')).toContainText(`本轮 ${sentences} 题`);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('localStorage 里的幽灵 ID 会被自动清理，进度显示按当前有效篇目计算', async ({ page }) => {
  const errors = watchErrors(page);
  const KEY = 'ruishao-poetry-study-v1';
  await page.goto('/index.html');
  await page.evaluate(
    ({ key, poemId, otherId }) => {
      localStorage.clear();
      localStorage.setItem('hison-poetry-notice-v1', '1');
      localStorage.setItem(
        key,
        JSON.stringify({
          version: 1,
          stage: '初中',
          selectedIds: [poemId, 'ghost-999'],
          // 另一个 id 是题库里真实存在、但当前没被选中的篇目：不该计入“已学习”显示
          learnedIds: { 'ghost-999': 1, [poemId]: 2, [otherId]: 3 },
          recents: [{ id: 'ghost-999', time: 1 }, { id: poemId, time: 2 }],
          quizStats: { total: 1, correct: 1, wrong: 0, byPoem: { 'ghost-999': { total: 1, correct: 1, wrong: 0, lastTime: 1 } } },
          wrongBook: [{ id: 'ghost-999', time: 1, count: 3, mode: 'next' }],
          daily: { '2026-09-12': { quiz: 4, correct: 2 } },
          prefs: { quizCount: 10, modes: ['full'], autoNext: false, hideKeywords: false },
        }),
      );
    },
    { key: KEY, poemId: COUNTS.firstJuniorId, otherId: COUNTS.unselectedJuniorId },
  );
  await page.reload();

  await expect(page.locator('.header-meta')).toContainText('已选 1 篇');
  const state = await page.evaluate(() => window.PoetryStorage.getState());
  expect(state.selectedIds).toEqual([COUNTS.firstJuniorId]);
  expect(state.wrongBook).toEqual([]);
  expect(Object.keys(state.quizStats.byPoem)).toEqual([]);
  expect(state.recents.map((item) => item.id)).toEqual([COUNTS.firstJuniorId]);
  expect(state.learnedIds['ghost-999']).toBeUndefined();
  expect(state.learnedIds[COUNTS.unselectedJuniorId]).toBe(3);

  // 页面不崩溃：工作台 → 进度页仍然可用
  await page.click('[data-action="progress"]');
  await expect(page.locator('.section-title').first()).toHaveText('我的进度');
  // 已学习计数只统计“当前已选中的有效篇目”，不统计未选中 / 幽灵篇目
  await expect(page.locator('.stat-box').first()).toContainText(`1 / 1`);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('损坏的统计（correct 大于 total）会被自动修正，正确率不会超过 100%', async ({ page }) => {
  const errors = watchErrors(page);
  const KEY = 'ruishao-poetry-study-v1';
  await page.goto('/index.html');
  await page.evaluate(
    ({ key, poemId }) => {
      localStorage.clear();
      localStorage.setItem('hison-poetry-notice-v1', '1');
      localStorage.setItem(
        key,
        JSON.stringify({
          version: 1,
          stage: '初中',
          selectedIds: [poemId],
          learnedIds: { [poemId]: 1 },
          recents: [{ id: poemId, time: 1 }],
          quizStats: { total: 1, correct: 5, wrong: 0, byPoem: { [poemId]: { total: 1, correct: 9, wrong: 0, lastTime: 1 } } },
          wrongBook: [],
          daily: { '2026-01-01': { quiz: 2, correct: 9 } },
          prefs: { quizCount: 10, modes: [], autoNext: false, hideKeywords: false },
        }),
      );
    },
    { key: KEY, poemId: COUNTS.firstJuniorId },
  );
  await page.reload();

  const state = await page.evaluate(() => window.PoetryStorage.getState());
  expect(state.quizStats.correct + state.quizStats.wrong).toBe(state.quizStats.total);
  expect(state.quizStats.correct / state.quizStats.total).toBeLessThanOrEqual(1);
  expect(state.daily['2026-01-01'].correct).toBeLessThanOrEqual(state.daily['2026-01-01'].quiz);

  await page.click('[data-action="progress"]');
  const accuracy = await page.locator('.stat-box').nth(2).locator('.stat-num').innerText();
  expect(accuracy).toBe('100%');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('快速连续点击：换一批、展开答案、判分、切换篇目都不会重复计分或状态错乱', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海', '关雎']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="quiz"]');

  // 连续点击“换一批”三次：题目数量必须还是一次生成的数量
  await page.evaluate(() => {
    const button = document.querySelector('[data-action="generate"]');
    button.click();
    button.click();
    button.click();
  });
  await expect(page.locator('.quiz-card')).toHaveCount(10);
  const keys = await page.locator('.quiz-card').evaluateAll((cards) => cards.map((card) => card.getAttribute('data-key')));
  expect(new Set(keys).size).toBe(10);

  // 连续点击 6 次眼睛按钮：偶数次后答案应回到隐藏状态
  await page.evaluate(() => {
    const eye = document.querySelector('.quiz-card .btn-eye');
    for (let i = 0; i < 6; i += 1) eye.click();
  });
  await expect(page.locator('.quiz-card').first().locator('.answer-wrapper')).not.toHaveClass(/show/);

  // 连续两次判分（第二次点击发生在 disabled 之后，统计只能 +1）
  const card = page.locator('.quiz-card').first();
  await card.locator('[data-action="mark-right"]').click();
  await card.locator('[data-action="mark-right"]').dispatchEvent('click');
  await expect(page.locator('#quizCounter')).toContainText('已作答 1 题');

  // 快速切换篇目选择 5 次：状态与 localStorage 保持一致
  await page.click('#headerBack');
  await page.click('[data-action="to-select"]');
  await page.evaluate(() => {
    for (let i = 0; i < 5; i += 1) {
      const element = [...document.querySelectorAll('.poem-card')].find((card) => card.textContent.includes('观沧海'));
      if (element) element.click();
    }
  });
  const selected = await page.evaluate(() => window.PoetryStorage.getState().selectedIds);
  expect(selected).not.toContain('guan-cang-hai');
  expect(selected).toContain('guan-ju');
  expect(new Set(selected).size).toBe(selected.length);
  await expect(page.locator('.select-summary')).toHaveText('已选择 1 篇');

  // 快速输入搜索：结果数量必须和数据库真实命中数一致（防抖不能丢最后一次输入）
  const expected = await page.evaluate(() => window.PoetryDatabase.query({ stage: '初中', keyword: '李白' }).length);
  await page.locator('#poemSearch').pressSequentially('李白', { delay: 5 });
  await expect(page.locator('.poem-card')).toHaveCount(expected);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('主题：localStorage 记录损坏时跟随系统，theme-color 同步更新', async ({ page }) => {
  const errors = watchErrors(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/index.html');
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('hison-poetry-notice-v1', '1');
    localStorage.setItem('hison-poetry-theme', 'purple');
  });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#101010');
  await expect(page.locator('#themeToggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#themeToggle .sun')).toBeVisible();
  await expect(page.locator('#themeToggle .moon')).toBeHidden();

  await page.click('#themeToggle');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#ffffff');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#ffffff');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('错题本完整生命周期：连续答错累加、答对后移除、从链接直接进入', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海', '关雎']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="quiz"]');

  await page.locator('.quiz-card').first().locator('[data-action="mark-wrong"]').click();
  await page.click('#headerBack');
  await page.click('[data-action="progress"]');
  const row = page.locator('.progress-item', { hasText: '错 ' });
  await expect(row).toContainText('错 1 次');
  const wrongTitle = (await row.locator('.pi-main > div').first().innerText()).trim();

  // 再练一次 → 只出该篇 → 再答错一次，次数累加
  await page.click('[data-practice]');
  await expect(page.locator('.quiz-card .badge-primary').first()).toContainText(wrongTitle);
  await page.locator('.quiz-card').first().locator('[data-action="mark-wrong"]').click();
  await page.click('#headerBack');
  await page.click('[data-action="progress"]');
  await expect(page.locator('.progress-item', { hasText: '错 ' })).toContainText('错 2 次');

  // 移除整篇错题（题目级记录仍按篇目汇总展示）
  await page.click('[data-remove-wrong]');
  await expect(page.locator('.progress-item', { hasText: '错 ' })).toHaveCount(0);
  await expect(page.locator('.section-title', { hasText: '错题本（0 篇）' })).toHaveCount(1);

  // 直接通过链接进入错误篇目，同样只出该篇
  await page.goto('/index.html#/quiz?poem=guan-ju');
  const focusState = await page.evaluate(() => window.PoetryQuiz.currentState());
  expect(focusState.focusPoemId).toBe('guan-ju');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('题目级错题：从“只练这句”进入，答对后只移除该句', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海', '关雎']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="quiz"]');
  await page.locator('.quiz-card').first().locator('[data-action="mark-wrong"]').click();
  await page.click('#headerBack');
  await page.click('[data-action="progress"]');

  const wrongItem = await page.evaluate(() => {
    const item = window.PoetryStorage.getState().wrongItems[0];
    return { key: item.key, poemId: item.poemId };
  });
  expect(wrongItem.key.length).toBeGreaterThan(0);
  await page.click('.wrong-details summary');
  await page.click('[data-practice-item]');
  await expect(page.locator('.quiz-card')).toHaveCount(1);
  await expect(page.locator('.quiz-card').first()).toHaveAttribute('data-key', wrongItem.key);
  await page.locator('.quiz-card').first().locator('[data-action="mark-right"]').click();
  await page.click('#headerBack');
  await page.click('[data-action="progress"]');
  await expect(page.locator('.progress-item', { hasText: '错 ' })).toHaveCount(0);
  await expect(page.locator('.section-title', { hasText: '错题本（0 篇）' })).toHaveCount(1);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('只练这句不受后来更改的题型偏好限制', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await page.evaluate(() => {
    const store = window.PoetryStorage;
    store.patch({ stage: '初中', selectedIds: ['guan-cang-hai'] });
    store.recordQuiz('guan-cang-hai', false, 'full', {
      key: 'guan-cang-hai|full|0|s', index: 0, pairIndex: null,
    });
    store.updatePrefs({ modes: ['translation'] });
  });
  await page.goto('/index.html#/progress');
  await page.click('.wrong-details summary');
  await page.click('[data-practice-item]');
  await expect(page.locator('.quiz-card')).toHaveCount(1);
  await expect(page.locator('.quiz-card')).toHaveAttribute('data-key', 'guan-cang-hai|full|0|s');
  expect(await page.evaluate(() => window.PoetryStorage.getState().prefs.modes)).toEqual(['translation']);

  // 主动修改题型后回到普通练习，仍能生成用户选择的题型。
  await page.check('[data-mode="next"]');
  await page.click('[data-action="generate"]');
  const keys = await page.locator('.quiz-card').evaluateAll((cards) => cards.map((card) => card.dataset.key));
  expect(keys.length).toBeGreaterThan(1);
  expect(keys.every((key) => /\|(translation|next)\|/.test(key))).toBe(true);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('初中年级筛选：只保留六年级~九年级且可多选，跨年级篇目两个年级都能筛到', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');

  const gradeChips = await page.locator('[data-filter="grade"]').allInnerTexts();
  expect(gradeChips).toEqual(['全部年级', '六年级', '七年级', '八年级', '九年级']);
  expect(gradeChips.some((text) => /初中|高中|七~九年级|八~九年级/.test(text))).toBe(false);

  // 单选 + 多选累加 + 再点一次取消
  await page.click('[data-filter="grade"][data-value="六年级"]');
  await expect(page.locator('.poem-card')).toHaveCount(COUNTS.juniorSixGrade);
  await page.click('[data-filter="grade"][data-value="七年级"]');
  await expect(page.locator('.poem-card')).toHaveCount(COUNTS.juniorGrade(['六年级', '七年级']));
  await expect(page.locator('[data-filter="grade"][data-value="六年级"]')).toHaveClass(/active/);
  await page.click('[data-filter="grade"][data-value="六年级"]');
  await expect(page.locator('.poem-card')).toHaveCount(COUNTS.juniorGrade(['七年级']));

  // 跨年级篇目（《孟子》三则）在八年级、九年级都能筛到
  await page.click('[data-filter="grade"][data-value=""]');
  await page.fill('#poemSearch', '孟子');
  await page.click('[data-filter="grade"][data-value="八年级"]');
  await expect(page.locator('.poem-card .poem-title')).toContainText('《孟子》三则');
  await page.click('[data-filter="grade"][data-value="九年级"]');
  await expect(page.locator('.poem-card .poem-title')).toContainText('《孟子》三则');
  await expect(page.locator('.poem-card')).toHaveCount(1); // 多选时也不会重复出现两次
  expect(errors, errors.join('\n')).toEqual([]);
});

test('高中课程模块筛选：只有必修 / 选择性必修 / 选修，不再出现诗词曲与高一高二高三', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '高中');

  const label = await page.locator('.filter-group', { hasText: '课程模块' }).first().innerText();
  expect(label).toContain('课程模块（可多选）');
  const moduleChips = await page.locator('[data-filter="grade"]').allInnerTexts();
  expect(moduleChips).toEqual(['全部模块', '必修', '选择性必修', '选修']);
  expect(moduleChips.some((text) => /高一|高二|高三|诗词曲/.test(text))).toBe(false);

  await page.click('[data-filter="grade"][data-value="必修"]');
  await expect(page.locator('.poem-card')).toHaveCount(COUNTS.seniorModule(['必修']));
  await page.click('[data-filter="grade"][data-value="选修"]');
  await expect(page.locator('.poem-card')).toHaveCount(COUNTS.seniorModule(['必修', '选修']));
  await page.click('[data-filter="grade"][data-value="选择性必修"]');
  await expect(page.locator('.poem-card')).toHaveCount(COUNTS.senior);

  // 学习页徽章显示课程模块，而不是“高一”
  await page.click('[data-action="select-all"]');
  await page.click('[data-action="start"]');
  await page.click('[data-action="study"]');
  const badges = await page.locator('.poem-tags .badge-primary').first().innerText();
  expect(/必修|选择性必修|选修/.test(badges)).toBe(true);
  expect(/高一|高二|高三/.test(badges)).toBe(false);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('来源筛选分区已移除，体裁筛选仍支持多选', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');

  const genreChips = await page.locator('[data-filter="genre"]').allInnerTexts();
  expect(genreChips).toEqual(['全部体裁', '诗', '词', '曲', '文言文']);
  await expect(page.locator('[data-filter="sourceType"]')).toHaveCount(0);

  // 体裁：诗 + 词（两者不重叠）
  await page.click('[data-filter="genre"][data-value="诗"]');
  await expect(page.locator('.poem-card')).toHaveCount(COUNTS.juniorGenre(['诗']));
  await page.click('[data-filter="genre"][data-value="词"]');
  await expect(page.locator('.poem-card')).toHaveCount(COUNTS.juniorGenre(['诗', '词']));
  await expect(page.locator('[data-filter="genre"][data-value="诗"]')).toHaveClass(/active/);
  await page.click('[data-filter="genre"][data-value="诗"]');
  await expect(page.locator('.poem-card')).toHaveCount(COUNTS.juniorGenre(['词']));

  // 体裁筛选与年级筛选可以叠加
  await page.click('[data-filter="genre"][data-value=""]');
  await page.click('[data-filter="genre"][data-value="文言文"]');
  await expect(page.locator('.poem-card')).toHaveCount(COUNTS.juniorQuery({ genre: ['文言文'] }));
  await page.click('[data-filter="grade"][data-value="七年级"]');
  await expect(page.locator('.poem-card')).toHaveCount(
    COUNTS.juniorQuery({ genre: ['文言文'], grade: ['七年级'] }),
  );
  expect(errors, errors.join('\n')).toEqual([]);
});

/** 直接进入某篇的全文学习页 */
async function openStudy(page, stage, title) {
  await gotoFresh(page);
  await chooseStage(page, stage);
  await page.click('[data-action="select-none"]');
  await selectPoems(page, [title]);
  await page.click('[data-action="start"]');
  await page.click('[data-action="study"]');
  await expect(page.locator('.line-item').first()).toBeVisible();
}

/**
 * 采集 marker 与原文的几何信息。
 * 关键指标：
 *   - textLeft：每一句原文左边缘（必须在任何状态下完全一致）
 *   - starOnFirstLine：★ 是否和原文的**第一行**在同一视觉行上（长句换行时不能在第二行）
 *   - markerWidth：marker 列宽（必须恒定，星标显隐都不变）
 */
async function markerMetrics(page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll('#poemBody .line-item')];
    const info = rows.map((row) => {
      const marker = row.querySelector('.line-marker');
      const text = row.querySelector('.line-text');
      const mRect = marker.getBoundingClientRect();
      const tRect = text.getBoundingClientRect();
      const lineHeight = parseFloat(getComputedStyle(text).lineHeight) || 24;
      return {
        star: marker.textContent,
        visibility: getComputedStyle(marker).visibility,
        textLeft: Math.round(tRect.left * 100) / 100,
        markerWidth: Math.round(mRect.width * 100) / 100,
        hasBox: mRect.width > 0,
        // ★ 的竖直中心若落在第一行行盒内，说明和第一行对齐
        starOnFirstLine: mRect.width > 0 && Math.abs(mRect.top + mRect.height / 2 - (tRect.top + lineHeight / 2)) <= lineHeight,
      };
    });
    const markers = [...document.querySelectorAll('#poemBody .line-marker')];
    return {
      info,
      markerCount: markers.length,
      markersWithStar: markers.filter((m) => m.textContent === '★').length,
      markersStarVisible: markers.filter((m) => m.textContent === '★' && getComputedStyle(m).visibility !== 'hidden').length,
      emptyMarkers: markers.filter((m) => !m.textContent).length,
      // 同一个 marker 在被挖空后必须仍然存在且仍然占宽
      minMarkerWidth: Math.min(...markers.map((m) => m.getBoundingClientRect().width)),
      bodyHeight: Math.round(document.getElementById('poemBody').getBoundingClientRect().height),
      docHeight: document.documentElement.scrollHeight,
      overflow: Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, 0),
      starInText: [...document.querySelectorAll('.line-text')].some((t) => t.textContent.includes('★')),
    };
  });
}

test('全文学习：考试重点 ★ 独立于正文，marker 固定占位，星标随显隐同步', async ({ page }) => {
  const errors = watchErrors(page);
  await openStudy(page, '初中', '观沧海');

  const lines = page.locator('#poemBody .line-item');
  await expect(lines).toHaveCount(6);

  const focus = COUNTS.guanCangHaiFocus.slice().sort((a, b) => a - b);
  expect(focus.length, '观沧海应有重点句').toBeGreaterThan(0);

  /* 1. 显示全部：★ 只出现在 examFocus 指定的那几句上，正文里绝不能有 ★ */
  const base = await markerMetrics(page);
  expect(base.markerCount, '每一句都要有 marker 元素（有没有星都要占位）').toBe(6);
  expect(base.starInText, '原文文本里绝不能出现 ★').toBe(false);

  const starLines = base.info.map((x, i) => (x.star === '★' ? i : -1)).filter((i) => i >= 0);
  expect(starLines, '★ 必须落在 examFocus 指定的句子上').toEqual(focus);
  focus.forEach((i) => expect(base.info[i].star, `第 ${i} 句应有 ★`).toBe('★'));
  expect(base.markersStarVisible).toBe(focus.length);

  /* 2. 原文左边缘完全一致（有星 / 无星都一样），marker 列宽恒定 */
  const lefts = base.info.map((x) => x.textLeft);
  expect(new Set(lefts).size, `原文左边缘必须完全一致，实际 ${JSON.stringify(lefts)}`).toBe(1);
  expect(new Set(base.info.map((x) => x.markerWidth)).size, '所有 marker 列宽必须恒定').toBe(1);
  expect(base.minMarkerWidth, 'marker 必须有固定占位宽度').toBeGreaterThan(10);
  // 长句换行时 ★ 也必须贴在第一行，不能掉到第二行
  base.info.forEach((x, i) => {
    if (x.star !== '★') return;
    expect(x.starOnFirstLine, `★ 应与原文第一行对齐（第 ${i} 句）`).toBe(true);
  });

  const stable = async (label) => {
    const m = await markerMetrics(page);
    expect(m.bodyHeight, `${label}：poemBody 高度不应变化`).toBe(base.bodyHeight);
    expect(m.docHeight, `${label}：文档总高度不应变化`).toBe(base.docHeight);
    expect(m.overflow, `${label}：不应出现横向溢出`).toBe(0);
    expect(m.markerCount, `${label}：marker 数量不应变化`).toBe(6);
    expect(new Set(m.info.map((x) => x.textLeft)).size, `${label}：原文左边缘不应移动`).toBe(1);
    expect(m.info[0].textLeft, `${label}：原文左边缘位置应回到原值`).toBe(base.info[0].textLeft);
    expect(new Set(m.info.map((x) => x.markerWidth)).size, `${label}：marker 列宽不应变化`).toBe(1);
    expect(m.info[0].markerWidth, `${label}：marker 列宽应回到原值`).toBe(base.info[0].markerWidth);
    expect(m.info.every((x) => x.hasBox), `${label}：marker 占位不应消失`).toBe(true);
    return m;
  };

  /* 3. 点击“有星”的句子 → ★ 视觉上消失，但 marker 仍在 DOM、仍占宽 */
  const starIndex = focus[0];
  await lines.nth(starIndex).click();
  await expect(lines.nth(starIndex)).toHaveClass(/is-hidden/);
  let now = await stable('隐藏重点句');
  expect(now.info[starIndex].star, '★ 字符仍保留在 marker 里（只做视觉隐藏）').toBe('★');
  expect(now.info[starIndex].visibility, '星标应被隐藏').toBe('hidden');
  expect(now.markersStarVisible, '隐藏重点句后可见 ★ 少一个').toBe(focus.length - 1);

  /* 4. 再点一次 → ★ 恢复，位置不变 */
  await lines.nth(starIndex).click();
  now = await stable('恢复重点句');
  expect(now.info[starIndex].visibility).toBe('visible');
  expect(now.markersStarVisible).toBe(focus.length);

  /* 5. 点击“无星”的句子 → 星标不受影响，marker 继续占位 */
  const plainIndex = [0, 1, 2, 3, 4, 5].find((i) => !focus.includes(i));
  await lines.nth(plainIndex).click();
  now = await stable('隐藏普通句');
  expect(now.info[plainIndex].star, '普通句的 marker 里本来就没有 ★').toBe('');
  expect(now.markersStarVisible, '隐藏普通句不应影响别的星标').toBe(focus.length);
  await lines.nth(plainIndex).click();
  await stable('恢复普通句');

  /* 6. 逐句隐藏 → 所有 ★ 隐藏，所有翻译隐藏，marker 占位全部保留 */
  await page.click('[data-action="hide-all"]');
  await expect(page.locator('#poemBody .line-item.is-hidden')).toHaveCount(6);
  now = await stable('逐句隐藏');
  expect(now.markersStarVisible, '逐句隐藏时所有 ★ 都必须隐藏').toBe(0);
  expect(now.markersWithStar, '★ 字符仍在 DOM 里，只是被 visibility 收起').toBe(focus.length);
  expect(now.emptyMarkers).toBe(6 - focus.length);
  await expect(page.locator('.line-zh:not(.is-off)')).toHaveCount(0);

  /* 7. 显示全部 → ★ 与翻译都恢复 */
  await page.click('[data-action="reveal-all"]');
  now = await stable('显示全部');
  expect(now.markersStarVisible).toBe(focus.length);
  await expect(page.locator('.line-zh:not(.is-off)')).toHaveCount(6);

  /* 8. 关键词隐藏 → 星标必须一起隐藏（不能出现「★ 先□□」这种情况） */
  await page.click('[data-action="toggle-keyword"]');
  now = await stable('关键词隐藏');
  expect(now.markersStarVisible, '关键词隐藏时 ★ 也必须隐藏').toBe(0);
  expect(now.markersWithStar).toBe(focus.length);
  await expect(page.locator('.line-zh:not(.is-off)')).toHaveCount(0);

  /* 9. 恢复后再反复切换，布局不许漂移 */
  await page.click('[data-action="reveal-all"]');
  await stable('关键词后恢复');
  for (let i = 0; i < 4; i += 1) {
    await page.click('[data-action="hide-all"]');
    await page.click('[data-action="reveal-all"]');
  }
  now = await stable('反复切换 x4');
  expect(now.markersStarVisible).toBe(focus.length);

  /* 10. 上一句 / 下一句时星标状态保持正确 */
  await page.click('[data-action="next-line"]');
  await stable('下一句');

  expect(errors, errors.join('\n')).toEqual([]);
});

test('全文学习：中心思想 / 主旨作为文章级信息出现在诗文之后，且不重复渲染', async ({ page }) => {
  const errors = watchErrors(page);
  await openStudy(page, '初中', '观沧海');

  const summary = page.locator('.poem-summary');
  await expect(summary).toHaveCount(1);
  await expect(summary.locator('.poem-summary-label')).toHaveText('主旨');
  await expect(summary.locator('.poem-summary-text')).toHaveText(COUNTS.guanCangHaiSummary);

  // 属于文章级信息：必须排在所有句子之后，不能塞进任何句子
  const order = await page.evaluate(() => {
    const body = document.getElementById('poemBody');
    const block = document.querySelector('.poem-summary');
    const rows = [...document.querySelectorAll('#poemBody .line-item')];
    return {
      afterBody: !!(body.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING),
      lastRowBefore: rows.length ? !!(rows[rows.length - 1].compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING) : false,
      insideLine: [...document.querySelectorAll('.line-item')].some((r) => r.contains(block)),
      countInBody: body.querySelectorAll('.poem-summary').length,
    };
  });
  expect(order.afterBody, '中心思想必须排在诗文内容之后').toBe(true);
  expect(order.lastRowBefore, '中心思想必须在最后一句之后').toBe(true);
  expect(order.insideLine, '中心思想不能被塞进某一句里重复几十次').toBe(false);
  expect(order.countInBody).toBe(0);

  // 正文长度不变：中心思想不应改变任何句子的横向位置
  const before = await markerMetrics(page);
  await page.click('[data-action="hide-all"]');
  await page.click('[data-action="reveal-all"]');
  const after = await markerMetrics(page);
  expect(after.docHeight, '隐藏 / 显示后文档高度（含中心思想区域）不应变化').toBe(before.docHeight);

  expect(errors, errors.join('\n')).toEqual([]);
});

test('全文学习：文言文用「中心思想」标签，长篇文言文每句都有 marker 且不溢出', async ({ page }) => {
  const errors = watchErrors(page);
  await openStudy(page, '初中', '岳阳楼记');

  const lines = page.locator('#poemBody .line-item');
  const count = await lines.count();
  expect(count, '岳阳楼记应有 22 句').toBe(22);

  // 每一句都必须有 marker（无论有没有 ★），翻译齐全
  const m = await markerMetrics(page);
  expect(m.markerCount).toBe(count);
  expect(m.info.every((x) => x.hasBox)).toBe(true);
  expect(new Set(m.info.map((x) => x.textLeft)).size).toBe(1);
  expect(m.overflow).toBe(0);
  await expect(page.locator('#poemBody .line-zh')).toHaveCount(count);

  // 文言文的标签是「中心思想」
  await expect(page.locator('.poem-summary-label')).toHaveText('中心思想');
  const text = await page.locator('.poem-summary-text').textContent();
  expect(text.trim().length).toBeGreaterThan(20);

  // ★ 数量要与数据一致，且正文里没有 ★
  const focusCount = await page.evaluate(() => window.PoetryDatabase.byId('yue-yang-lou-ji').examFocus.length);
  expect(m.markersStarVisible).toBe(focusCount);
  expect(m.starInText).toBe(false);

  // 关键词隐藏后星标全灭、marker 仍占位
  await page.click('[data-action="toggle-keyword"]');
  const k = await markerMetrics(page);
  expect(k.markersStarVisible).toBe(0);
  expect(k.markerCount).toBe(count);
  expect(k.info.every((x) => x.hasBox)).toBe(true);
  expect(new Set(k.info.map((x) => x.textLeft)).size).toBe(1);
  expect(k.overflow).toBe(0);

  expect(errors, errors.join('\n')).toEqual([]);
});

/* ================= v1.5 新功能 ================= */

test('默写：看译文写原文，重点句 / 名句范围可切换', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="quiz"]');

  for (const key of ['blank-full', 'next', 'prev', 'keyword', 'mixed', 'full']) {
    await page.uncheck(`[data-mode="${key}"]`);
  }
  await page.check('[data-mode="translation"]');
  await page.click('[data-action="generate"]');
  const cards = page.locator('.quiz-card');
  expect(await cards.count()).toBeGreaterThan(0);
  const labels = await page.locator('.quiz-card .mode-badge').allInnerTexts();
  expect(labels.every((text) => text === '看译文写原文')).toBe(true);
  const prompt = (await cards.first().locator('.translation-prompt').innerText()).trim();
  expect(COUNTS.guanCangHaiTranslation.map((line) => line.trim())).toContain(prompt);

  await page.click('[data-question-filter="exam"]');
  await page.click('[data-action="generate"]');
  await expect(cards).toHaveCount(COUNTS.guanCangHaiFocus.length);
  expect(await page.locator('#quizNotice').innerText()).toContain('最多可生成');

  await page.click('[data-question-filter="name"]');
  await page.click('[data-action="generate"]');
  expect(await cards.count()).toBeGreaterThan(0);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('全文学习：逐句背、只看重点、译文、字号与专注模式', async ({ page }) => {
  const errors = watchErrors(page);
  await openStudy(page, '初中', '观沧海');
  const visibleLines = page.locator('#poemBody .line-item:visible');
  await expect(visibleLines).toHaveCount(6);

  await page.click('[data-action="toggle-recite"]');
  await expect(visibleLines).toHaveCount(1);
  await expect(page.locator('#poemBody .line-item.is-active')).toHaveCount(1);
  await page.click('[data-action="next-line"]');
  await expect(page.locator('#poemBody .line-item.is-active')).toContainText('水何澹澹');
  await expect(visibleLines).toHaveCount(1);
  await page.click('[data-action="toggle-recite"]');
  await expect(visibleLines).toHaveCount(6);

  await page.click('[data-action="toggle-focus"]');
  await expect(visibleLines).toHaveCount(COUNTS.guanCangHaiFocus.length);
  await page.click('[data-action="toggle-focus"]');
  await expect(visibleLines).toHaveCount(6);

  await page.click('[data-action="toggle-translation"]');
  await expect(page.locator('#poemBody .line-zh:visible')).toHaveCount(0);
  await page.click('[data-action="toggle-translation"]');
  await expect(page.locator('#poemBody .line-zh:visible')).toHaveCount(6);

  await page.click('[data-action="font-up"]');
  await expect(page.locator('body')).toHaveClass(/font-lg/);
  await page.click('[data-action="font-down"]');
  await page.click('[data-action="font-down"]');
  await expect(page.locator('body')).toHaveClass(/font-sm/);

  await page.click('[data-action="toggle-focusmode"]');
  await expect(page.locator('body')).toHaveClass(/focus-reading/);
  await expect(page.locator('.app-header')).toBeHidden();
  await page.click('[data-action="toggle-focusmode"]');
  await expect(page.locator('body')).not.toHaveClass(/focus-reading/);

  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#poemBody .line-item.is-active')).toHaveCount(1);
  await page.keyboard.press(' ');
  await expect(page.locator('#poemBody .line-item.is-active')).toHaveClass(/is-hidden/);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('打印默写纸：题目、答案页、重点句与题型切换', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="print"]');

  await expect(page.locator('.print-sheet')).toBeVisible();
  const sentenceCount = await page.evaluate(() => window.PoetryUtils.splitSentences(window.PoetryDatabase.byId('guan-cang-hai').text).length);
  await expect(page.locator('.ws-question')).toHaveCount(sentenceCount);
  await expect(page.locator('.ws-answers')).toHaveCount(1);
  // 打印纸用下划线填空，而不是方框；整句挖空带上一句 / 下一句语境
  expect(await page.locator('.ws-q-prompt .ws-blank').count()).toBeGreaterThan(0);
  expect(await page.locator('.ws-q-prompt').first().innerText()).not.toContain('□');
  expect(await page.locator('.ws-context').count()).toBeGreaterThan(0);

  await page.uncheck('#printAnswers');
  await expect(page.locator('.ws-answers')).toHaveCount(0);

  await page.selectOption('#printMode', 'translation');
  await expect(page.locator('.ws-q-prompt .translation-prompt').first()).toBeVisible();
  await page.check('#printFocus');
  await expect(page.locator('.ws-question')).toHaveCount(COUNTS.guanCangHaiFocus.length);
  const printState = await page.evaluate(() => window.PoetryWorksheet.currentState());
  expect(printState.focusOnly).toBe(true);
  expect(printState.mode).toBe('translation');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('打印按钮打开只含练习纸的干净窗口，不带上页面插件与导航', async ({ page }) => {
  const errors = watchErrors(page);
  // 让新窗口里的 print() 不真的弹打印对话框，方便断言窗口内容
  await page.context().addInitScript(() => {
    window.print = function () {};
  });
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="print"]');

  const popupPromise = page.waitForEvent('popup');
  await page.click('[data-print-action="print"]');
  const popup = await popupPromise;
  await expect(popup.locator('.print-sheet')).toBeVisible();
  await expect(popup.locator('.app-header')).toHaveCount(0);
  await expect(popup.locator('.print-toolbar')).toHaveCount(0);
  await expect(popup.locator('.ws-blank').first()).toBeVisible();
  await expect(popup.locator('.ws-context').first()).toBeVisible();
  await popup.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('今日复习：到期篇目进入复习范围；分享链接恢复篇目', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-action="select-none"]');
  await selectPoems(page, ['观沧海', '关雎']);
  await page.click('[data-action="start"]');

  await page.evaluate(() => {
    const today = window.PoetryUtils.todayKey();
    window.PoetryStorage.patch({
      review: { 'guan-ju': { level: 0, due: today, lastTime: Date.now() } },
    });
  });
  await page.reload();
  await expect(page.locator('[data-action="quiz-review"]')).toContainText('1 篇');
  await page.click('[data-action="quiz-review"]');
  await expect(page.locator('[data-scope="review"]')).toHaveClass(/active/);
  const badges = await page.locator('.quiz-card .badge-primary').allInnerTexts();
  expect(badges.length).toBeGreaterThan(0);
  expect(badges.every((text) => text.includes('关雎'))).toBe(true);

  const url = await page.evaluate(() => window.PoetryApp.buildShareUrl());
  expect(url).toContain('#/select?list=');
  await page.evaluate(() => localStorage.removeItem('ruishao-poetry-study-v1'));
  await page.goto(url);
  await expect(page.locator('.select-summary')).toContainText('已选择 2 篇');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('浏览器返回键可用，顶栏返回仍然按层级上行', async ({ page }) => {
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await selectPoems(page, ['观沧海']);
  await page.click('[data-action="start"]');
  await page.goBack();
  await expect(page.locator('.section-title').first()).toHaveText('请选择要背诵的篇目');
  await page.goForward();
  await expect(page.locator('.section-title', { hasText: '初中背诵工作台' })).toHaveCount(1);
});

test('篇目选择：勾选局部更新、搜索高亮、掌握度筛选与排序', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await selectPoems(page, ['观沧海', '关雎']);
  await page.click('.selected-panel summary');
  await page.locator('.poem-card', { hasText: '蒹葭' }).first().click();
  await expect(page.locator('.selected-panel')).toHaveAttribute('open', '');
  await expect(page.locator('.selected-chip')).toHaveCount(3);

  await page.fill('#poemSearch', '李白');
  await expect(page.locator('.poem-match mark').first()).toHaveText('李白');
  await page.click('[data-action="clear-search"]');
  await page.fill('#poemSearch', '碣石');
  await expect(page.locator('.poem-match').first()).toContainText('正文：');
  await expect(page.locator('.poem-match mark').first()).toHaveText('碣石');
  await page.click('[data-action="clear-search"]');

  await page.evaluate(() => {
    window.PoetryStorage.patch({
      quizStats: {
        total: 4,
        correct: 1,
        wrong: 3,
        byPoem: { 'guan-cang-hai': { total: 4, correct: 1, wrong: 3, lastTime: Date.now() } },
        byMode: {},
      },
    });
    window.PoetryStorage.addWrongItem({
      key: 'guan-cang-hai|full|0|s',
      poemId: 'guan-cang-hai',
      mode: 'full',
      index: 0,
      pairIndex: null,
    });
  });
  await page.reload();
  await page.click('[data-filter="progress"][data-value="wrong"]');
  await expect(page.locator('.poem-card')).toHaveCount(1);
  await expect(page.locator('.poem-card .poem-title').first()).toHaveText('观沧海');
  await page.click('[data-filter="progress"][data-value=""]');
  await page.selectOption('#poemSort', 'mastery');
  await expect(page.locator('.poem-card .poem-title').first()).toHaveText('观沧海');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('PWA：manifest 与 service worker 可用', async ({ page }) => {
  await page.goto('/index.html');
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
  const response = await page.request.get('/manifest.webmanifest');
  expect(response.ok()).toBe(true);
  const manifest = await response.json();
  expect(manifest.display).toBe('standalone');
  expect(manifest.icons.length).toBe(3);
  await expect.poll(async () => page.evaluate(async () => {
    if (!navigator.serviceWorker) return 'no-sw';
    const reg = await navigator.serviceWorker.getRegistration();
    return reg ? (reg.active ? 'active' : 'registered') : 'none';
  })).not.toBe('none');
});

test('数据管理：导出 JSON 与导入恢复', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await selectPoems(page, ['观沧海']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="quiz"]');
  await page.locator('.quiz-card').first().locator('[data-action="mark-wrong"]').click();
  await page.click('#headerBack');
  await page.click('[data-action="progress"]');

  const downloadPromise = page.waitForEvent('download');
  await page.click('[data-action="export-data"]');
  const download = await downloadPromise;
  const filePath = await download.path();
  const exported = JSON.parse(readFileSync(filePath, 'utf8'));
  expect(exported.app).toBe('hison-poetry-recite');
  expect(exported.schema).toBe(3);
  expect(exported.state.selectedIds).toEqual(['guan-cang-hai']);
  expect(exported.state.wrongItems.length).toBeGreaterThan(0);

  page.on('dialog', (dialog) => dialog.accept());
  const beforeInvalidImport = await page.evaluate(() => JSON.stringify(window.PoetryStorage.getState()));
  await page.setInputFiles('#importFile', {
    name: 'unrelated.json', mimeType: 'application/json', buffer: Buffer.from('{}'),
  });
  await expect(page.locator('#toast')).toContainText('没有可识别的学习数据');
  expect(await page.evaluate(() => JSON.stringify(window.PoetryStorage.getState()))).toBe(beforeInvalidImport);

  const importedState = {
    version: 2,
    stage: '初中',
    selectedIds: ['guan-ju'],
    learnedIds: {},
    recents: [],
    quizStats: { total: 0, correct: 0, wrong: 0, byPoem: {}, byMode: {} },
    wrongItems: [],
    wrongBook: [],
    review: {},
    daily: {},
    prefs: { quizCount: 10, modes: [], autoNext: false, hideKeywords: false, fontScale: 1, showTranslation: true, focusMode: false },
  };
  await page.setInputFiles('#importFile', {
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ app: 'hison-poetry-recite', schema: 2, state: importedState })),
  });
  await expect(page.locator('.header-meta')).toContainText('已选 1 篇');
  const after = await page.evaluate(() => window.PoetryStorage.getState());
  expect(after.selectedIds).toEqual(['guan-ju']);
  expect(after.wrongItems).toEqual([]);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('导入跨学段备份后清除旧筛选状态', async ({ page }) => {
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await page.click('[data-filter="grade"][data-value="六年级"]');
  await page.click('[data-action="select-all"]');
  await page.click('[data-action="start"]');
  await page.click('[data-action="progress"]');
  page.on('dialog', (dialog) => dialog.accept());
  const backup = await page.evaluate(() => {
    const state = window.PoetryStorage.defaults();
    state.stage = '高中';
    state.selectedIds = [window.PoetryDatabase.byStage('高中')[0].id];
    return { app: 'hison-poetry-recite', schema: 2, state };
  });
  await page.setInputFiles('#importFile', {
    name: 'senior.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)),
  });
  await expect(page.locator('.section-title', { hasText: '高中背诵工作台' })).toHaveCount(1);
  await page.click('#headerBack');
  await expect(page.locator('.poem-card')).toHaveCount(COUNTS.senior);
  await expect(page.locator('[data-filter="grade"][data-value=""]')).toHaveClass(/active/);
});

test('导入合法空白备份后恢复到学段选择状态', async ({ page }) => {
  await gotoFresh(page);
  await chooseStage(page, '初中');
  await selectPoems(page, ['观沧海']);
  await page.click('[data-action="start"]');
  await page.click('[data-action="progress"]');
  page.on('dialog', (dialog) => dialog.accept());
  const backup = await page.evaluate(() => ({
    app: 'hison-poetry-recite', schema: 2, state: window.PoetryStorage.defaults(),
  }));
  await page.setInputFiles('#importFile', {
    name: 'empty.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)),
  });
  await expect(page.locator('.section-title').first()).toHaveText('请选择学习阶段');
  await page.reload();
  await expect(page.locator('.section-title').first()).toHaveText('请选择学习阶段');
});

test('无障碍：换页后焦点在标题，viewRoot 不再整页 aria-live', async ({ page }) => {
  await gotoFresh(page);
  await expect(page.locator('#viewRoot')).not.toHaveAttribute('aria-live', 'polite');
  await chooseStage(page, '初中');
  const active = await page.evaluate(() => ({
    tag: document.activeElement ? document.activeElement.tagName : '',
    text: document.activeElement ? document.activeElement.textContent.trim() : '',
  }));
  expect(active.tag).toBe('H2');
  expect(active.text).toContain('请选择要背诵的篇目');
});


test('输入式默写可对照错字，保存失败提示与重试可恢复',async({page})=>{
 await gotoFresh(page);await chooseStage(page);await selectPoems(page,['关雎']);
 await page.click('[data-action="start"]');
 await page.click('[data-action="quiz"]');
 const card=page.locator('.quiz-card').first();await expect(card).toBeVisible();
 await card.locator('[data-typed]').fill('错误输入');
 await card.locator('[data-action="compare-input"]').click();
 await expect(card.locator('[data-diff]')).toContainText('请核对差异');
 await expect(card.locator('[data-diff] ins').first()).toBeVisible();
 await page.evaluate(()=>{window.__write=Storage.prototype.setItem;Storage.prototype.setItem=function(){throw new DOMException('quota','QuotaExceededError');};PoetryStorage.save();});
 await expect(page.locator('#storageFailure')).toContainText('仅在此页面有效');
 await page.evaluate(()=>{Storage.prototype.setItem=window.__write;});
 await page.getByText('重试保存',{exact:true}).click();
 await expect(page.locator('#storageFailure')).toHaveCount(0);
});
