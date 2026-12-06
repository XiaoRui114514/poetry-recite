/* 校验翻译批次产出：node tools/translations/verify.cjs [--check-runtime]
   逐篇核对 data/translations/in（原文句子）与 data/translations/poems（译文）：
   篇目齐全、顺序对位、translations.length === sentences.length、无空译文 / 占位符 / 换行。
   --check-runtime 还核对网页实际使用的原文和译文。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..', '..');
const inDir = path.join(root, 'data', 'translations', 'in');
const outDir = path.join(root, 'data', 'translations', 'poems');

const checkRuntime = process.argv.includes('--check-runtime');
const bank = new Map();
if (checkRuntime) {
  const sandbox = vm.createContext({ window: {} });
  for (const file of ['js/utils.js', 'data/junior.js', 'data/senior.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), sandbox, { filename: file });
  }
  const { PoetryUtils, POETRY_JUNIOR, POETRY_SENIOR } = sandbox.window;
  for (const poem of [...POETRY_JUNIOR, ...POETRY_SENIOR]) {
    bank.set(poem.id, { sentences: PoetryUtils.splitSentences(poem.text), translation: poem.translation });
  }
}
const checked = new Set();

const files = fs.readdirSync(inDir).filter((f) => /^batch-\d+\.json$/.test(f)).sort();
let totalPoems = 0;
let totalSentences = 0;
const errors = [];
const warns = [];

for (const file of files) {
  const input = JSON.parse(fs.readFileSync(path.join(inDir, file), 'utf8'));
  const outPath = path.join(outDir, file);
  if (!fs.existsSync(outPath)) { errors.push(`${file}: 缺少产出文件`); continue; }
  let output;
  try {
    output = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  } catch (err) {
    errors.push(`${file}: JSON 解析失败 ${err.message}`);
    continue;
  }
  const map = new Map();
  (output.poems || []).forEach((p) => {
    if (!p || typeof p.id !== 'string') { errors.push(`${file}: 存在缺少 id 的条目`); return; }
    if (map.has(p.id)) errors.push(`${file}: id 重复 ${p.id}`);
    map.set(p.id, p.translations);
  });

  for (const poem of input.poems) {
    totalPoems += 1;
    totalSentences += poem.sentences.length;
    if (checked.has(poem.id)) errors.push(`${file}: 原文清单重复收录 ${poem.id}`);
    checked.add(poem.id);
    const live = bank.get(poem.id);
    if (checkRuntime && !live) {
      errors.push(`${file}: 题库里没有 ${poem.id}`);
    } else if (live && (live.sentences.length !== poem.sentences.length ||
      live.sentences.some((line, i) => line !== poem.sentences[i]))) {
      errors.push(`${file}: ${poem.id} 的原文清单和题库切句不一致，请重建 in/`);
    }
    const tr = map.get(poem.id);
    if (!tr) { errors.push(`${file}: 缺少篇目 ${poem.id}（${poem.title}）`); continue; }
    if (!Array.isArray(tr)) { errors.push(`${file}: ${poem.id} translations 不是数组`); continue; }
    if (tr.length !== poem.sentences.length) {
      errors.push(`${file}: ${poem.id}（${poem.title}）句数不匹配 原文 ${poem.sentences.length} / 译文 ${tr.length}`);
      continue;
    }
    if (live && (!Array.isArray(live.translation) || live.translation.length !== tr.length ||
      tr.some((line, i) => line !== live.translation[i]))) {
      errors.push(`${file}: ${poem.id} 的批次译文和题库不一致，请写回题库`);
    }
    tr.forEach((line, i) => {
      const where = `${file}: ${poem.id}[${i}] «${poem.sentences[i]}»`;
      if (typeof line !== 'string' || !line.trim()) { errors.push(`${where} 译文为空`); return; }
      if (/[\r\n\t]/.test(line)) errors.push(`${where} 译文含换行/制表符`);
      if (/[□]/.test(line)) errors.push(`${where} 译文含占位符 □`);
      if (/[A-Za-z]/.test(line)) warns.push(`${where} 译文含拉丁字母`);
      if (line === poem.sentences[i]) errors.push(`${where} 译文与原文完全相同`);
      if (line.length > 120) warns.push(`${where} 译文偏长（${line.length} 字）`);
      if (line.length < 2) warns.push(`${where} 译文过短（${line.length} 字）`);
    });
  }
  const extra = [...map.keys()].filter((id) => !input.poems.some((p) => p.id === id));
  if (extra.length) errors.push(`${file}: 多出篇目 ${extra.join(',')}`);
}

const missing = [...bank.keys()].filter((id) => !checked.has(id));
if (missing.length) errors.push(`批次缺少题库篇目 ${missing.join(',')}`);

console.log(`批次 ${files.length}｜篇目 ${totalPoems}｜句数 ${totalSentences}`);
console.log(`ERROR ${errors.length}｜WARN ${warns.length}`);
errors.slice(0, 40).forEach((m) => console.log('  ✗ ' + m));
warns.slice(0, 20).forEach((m) => console.log('  ⚠ ' + m));
if (errors.length) process.exitCode = 1;
