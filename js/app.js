/* 古诗文背诵学习系统 —— 应用主控
   职责：统一状态管理、视图路由、选择页 / 主界面 / 进度页 / 打印页渲染。 */
(function (global) {
  'use strict';

  var Utils = global.PoetryUtils;
  var Storage = global.PoetryStorage;
  var DB = global.PoetryDatabase;
  var Meta = global.PoetryMeta;

  var state = {
    view: 'stage',
    stage: '',
    // 年级 / 课程模块、体裁、掌握度支持多选（数组）
    filters: { keyword: '', grade: [], genre: [], progress: [] },
    sort: 'default',
  };

  var els = {};
  var Navigation = global.PoetryNavigation;
  var router;
  var THEME_KEY = 'hison-poetry-theme';

  /* ---------------- 基础工具 ---------------- */

  function toast(message) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.classList.add('show');
    if (toast.timer) clearTimeout(toast.timer);
    toast.timer = setTimeout(function () {
      els.toast.classList.remove('show');
    }, 2200);
  }

  function escapeAttr(value) {
    return String(value == null ? '' : value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  /* ---------------- 深色 / 浅色主题 ---------------- */

  function readTheme() {
    var saved = null;
    try {
      saved = global.localStorage ? global.localStorage.getItem(THEME_KEY) : null;
    } catch (err) {
      saved = null;
    }
    if (saved === 'light' || saved === 'dark') return saved;
    return global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    if (els.themeToggle) {
      els.themeToggle.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
      els.themeToggle.setAttribute('title', theme === 'dark' ? '当前：深色模式（点击切换浅色）' : '当前：浅色模式（点击切换深色）');
    }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#101010' : '#ffffff');
  }

  function toggleTheme() {
    var next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try {
      if (global.localStorage) global.localStorage.setItem(THEME_KEY, next);
    } catch (err) {
      /* 隐私模式下仅本次生效 */
    }
    toast(next === 'dark' ? '已切换到深色模式' : '已切换到浅色模式');
  }

  function selectedPoems() {
    var saved = Storage.getState().selectedIds;
    var list = DB.query({ stage: state.stage, ids: saved });
    return DB.sort(list);
  }

  /* ---------------- 日期 / 复习 / 周报 ---------------- */

  function lastNDays(n) {
    var out = [];
    var today = Utils.todayKey();
    for (var i = n - 1; i >= 0; i -= 1) {
      out.push(Utils.addDaysKey(today, -i));
    }
    return out;
  }

  function heatmapDays(daily) {
    return lastNDays(60).map(function (day) {
      var item = daily[day] || { quiz: 0, correct: 0 };
      return { day: day, count: item.quiz, correct: item.correct };
    });
  }

  function streakDays(daily) {
    var cursor = Utils.todayKey();
    if (!daily[cursor] || !daily[cursor].quiz) cursor = Utils.addDaysKey(cursor, -1);
    var count = 0;
    while (daily[cursor] && daily[cursor].quiz > 0) {
      count += 1;
      cursor = Utils.addDaysKey(cursor, -1);
    }
    return count;
  }

  function weeklySummary(daily, byPoem) {
    var days = lastNDays(7);
    var quiz = 0;
    var correct = 0;
    var active = 0;
    days.forEach(function (day) {
      var item = daily[day];
      if (!item || !item.quiz) return;
      quiz += item.quiz;
      correct += item.correct;
      active += 1;
    });
    var weak = byPoem
      .filter(function (row) {
        return row.item.total >= 3;
      })
      .sort(function (a, b) {
        return a.item.correct / a.item.total - b.item.correct / b.item.total;
      })[0];
    return {
      quiz: quiz,
      correct: correct,
      active: active,
      weakest: weak ? weak.poem : null,
    };
  }

  function progressSummary() {
    var saved = Storage.getState();
    var list = selectedPoems();
    var learned = list.filter(function (poem) {
      return saved.learnedIds[poem.id];
    }).length;
    var stats = saved.quizStats;
    var today = Storage.todayStats();
    var byPoem = list
      .map(function (poem) {
        var item = stats.byPoem[poem.id];
        return { poem: poem, item: item };
      })
      .filter(function (row) {
        return row.item && row.item.total > 0;
      })
      .sort(function (a, b) {
        return (b.item.lastTime || 0) - (a.item.lastTime || 0);
      });

    /* 题目级错题按篇目分组，保留具体句子 / 题型 / 次数 */
    var wrongMap = Object.create(null);
    var allowed = Object.create(null);
    list.forEach(function (poem) {
      allowed[poem.id] = true;
    });
    Utils.toArray(saved.wrongItems).forEach(function (item) {
      if (!allowed[item.poemId]) return;
      var poem = DB.byId(item.poemId);
      if (!poem) return;
      var row = wrongMap[item.poemId];
      if (!row) {
        row = {
          poem: poem,
          entry: { id: item.poemId, time: 0, count: 0, mode: '', items: 0 },
          items: [],
        };
        wrongMap[item.poemId] = row;
      }
      row.entry.count += item.count;
      row.entry.items += 1;
      if (item.time >= row.entry.time) {
        row.entry.time = item.time;
        if (item.mode) row.entry.mode = item.mode;
      }
      row.items.push(item);
    });
    var wrongBook = Object.keys(wrongMap)
      .map(function (id) {
        var row = wrongMap[id];
        row.items.sort(function (a, b) {
          return b.time - a.time;
        });
        return row;
      })
      .sort(function (a, b) {
        return b.entry.time - a.entry.time;
      });

    var dueIds = Storage.duePoemIds();
    var due = list.filter(function (poem) {
      return dueIds.indexOf(poem.id) !== -1;
    });

    var focusTotal = 0;
    var focusLearned = 0;
    list.forEach(function (poem) {
      var count = Utils.toArray(poem.examFocus).length;
      focusTotal += count;
      if (saved.learnedIds[poem.id]) focusLearned += count;
    });

    var weekly = weeklySummary(saved.daily, byPoem);

    return {
      list: list,
      learned: learned,
      today: today,
      stats: stats,
      byPoem: byPoem,
      wrongBook: wrongBook,
      due: due,
      dueCount: due.length,
      focusTotal: focusTotal,
      focusLearned: focusLearned,
      streak: streakDays(saved.daily),
      heatmap: heatmapDays(saved.daily),
      weekly: weekly,
      accuracy: stats.total ? Math.round((stats.correct / stats.total) * 100) : 0,
      recent: saved.recents
        .map(function (item) {
          return { item: item, poem: DB.byId(item.id) };
        })
        .filter(function (row) {
          return !!row.poem && allowed[row.poem.id];
        }),
    };
  }

  /* ---------------- 路由 ---------------- */

  function resetFilters() {
    state.filters = { keyword: '', grade: [], genre: [], progress: [] };
    state.sort = 'default';
    state.moreFilters = false;
  }

  function navigate(view, hashOptions, opts) {
    router.go(view, hashOptions, opts);
  }

  function setupRouter() {
    return Navigation.create({
      stage: function () { return state.stage; },
      resolve: function (view) {
        if (!state.stage) state.stage = Storage.getState().stage;
        return Navigation.resolve(view, state.stage, selectedPoems().length > 0);
      },
      capture: function (view) {
        if (view !== 'select') return null;
        var panel = document.getElementById('selectedPanel');
        return {
          filters: JSON.parse(JSON.stringify(state.filters)), sort: state.sort,
          open: panel && panel.open, more: state.moreFilters,
        };
      },
      restore: function (entry) {
        if (entry.stage && entry.stage !== state.stage) {
          state.stage = entry.stage;
          Storage.patch({ stage: state.stage });
          resetFilters();
        }
        if (entry.context) {
          state.filters = entry.context.filters;
          state.sort = entry.context.sort;
          state.moreFilters = entry.context.more;
        }
      },
      share: applySharedList,
      show: function (view, context) {
        state.view = view;
        render();
        var panel = document.getElementById('selectedPanel');
        if (panel && context && context.open) panel.open = true;
      },
    });
  }

  // 备份导入、重置或云端替换后，清除旧账号的页面上下文和未提交的答题内容。
  function reloadData() {
    state.stage = Storage.getState().stage;
    resetFilters();
    global.PoetryQuiz.clearSession();
    global.PoetryStudy.clearSession();
    router.clear();
    navigate('home', '', { replace: true });
  }

  function hashParam(name) {
    var hash = global.location.hash || '';
    var queryIndex = hash.indexOf('?');
    if (queryIndex === -1) return '';
    var query = hash.slice(queryIndex + 1);
    var pairs = query.split('&');
    for (var i = 0; i < pairs.length; i += 1) {
      var eq = pairs[i].indexOf('=');
      var key = eq === -1 ? pairs[i] : pairs[i].slice(0, eq);
      if (safeDecode(key) === name) return safeDecode(eq === -1 ? '' : pairs[i].slice(eq + 1));
    }
    return '';
  }

  /** 链接可能被截断或含非法转义（如 #/study?poem=%），解码失败时按空值处理 */
  function safeDecode(value) {
    try {
      return decodeURIComponent(value);
    } catch (err) {
      return '';
    }
  }

  /* ---------------- 篇目清单分享 ---------------- */

  function encodeSelection(ids) {
    var all = DB.all();
    var index = Object.create(null);
    all.forEach(function (poem, i) {
      index[poem.id] = i;
    });
    return Utils.unique(Utils.toArray(ids))
      .map(function (id) {
        return index[id];
      })
      .filter(function (i) {
        return typeof i === 'number' && i >= 0;
      })
      .map(function (i) {
        return i.toString(36);
      })
      .join('.');
  }

  function decodeSelection(code) {
    var all = DB.all();
    return String(code || '')
      .split('.')
      .map(function (token) {
        return /^[0-9a-z]+$/i.test(token) ? parseInt(token, 36) : NaN;
      })
      .filter(function (i) {
        return Number.isInteger(i) && i >= 0 && i < all.length;
      })
      .map(function (i) {
        return all[i].id;
      });
  }

  function buildShareUrl() {
    var ids = selectedPoems().map(function (poem) { return poem.id; });
    var stage = state.stage;
    var code = encodeSelection(ids);
    var base = String(global.location.href || '').split('#')[0];
    return base + '#/select?list=' + code + '&s=' + (stage === '高中' ? 'senior' : 'junior');
  }

  /** 打开带 list 参数的链接时，恢复分享者的篇目选择；返回是否命中 */
  function applySharedList() {
    var code = hashParam('list');
    if (!code) return false;
    var ids = decodeSelection(code);
    if (!ids.length) {
      toast('分享清单无法识别，已忽略。');
      return false;
    }
    var stage = hashParam('s') === 'senior' ? '高中' : hashParam('s') === 'junior' ? '初中' : '';
    if (!stage) {
      var first = DB.byId(ids[0]);
      stage = first ? first.stage : '';
    }
    var sameStage = ids.filter(function (id) { return DB.byId(id).stage === stage; });
    if (!sameStage.length) return false;
    // 保留另一学段，分享清单只添加，避免外部链接静默清空本机选择。
    var existing = Storage.getState().selectedIds;
    Storage.patch({ stage: stage, selectedIds: Utils.unique(existing.concat(sameStage)) });
    state.stage = stage;
    resetFilters();
    return true;
  }

  /* ---------------- 视图：阶段选择 ---------------- */

  function landscape() {
    return document.getElementById('river').innerHTML;
  }

  function renderStage(root) {
    var cards = Meta.stages.map(function (stage) {
      var stats = DB.stats(stage.key);
      var junior = stage.key === '初中';
      var count = DB.query({ stage: stage.key, ids: Storage.getState().selectedIds }).length;
      var icon = junior
        ? '<path d="M16 9Q10 5 3 7v18q7-2 13 2 6-4 13-2V7q-7-2-13 2v18M7 12l5 1m-5 4 5 1m13-6-5 1m5 4-5 1"/>'
        : '<path d="M4 8l16-4 9 4-16 4zM4 8v5l9 4 16-4V8M4 16l9 4 16-4v4l-16 4-9-4zM4 23l9 4 16-4M13 12v5m0 3v4"/>';
      return '<button type="button" class="stage-card" data-stage="' + stage.key + '">' +
        '<svg class="sc-ico" viewBox="0 0 32 32" aria-hidden="true">' + icon + '</svg>' +
        '<span class="sc-main"><strong>' + stage.label + '</strong>' +
          '<span>' + (junior ? '六年级至九年级' : '必修、选择性必修与选修') + '</span>' +
          '<span class="stage-stat">共 ' + stats.total + ' 篇 · ' + (count ? '已选 ' + count + ' 篇' : '课标必背 ' + stats.required + ' 篇') + '</span>' +
        '</span><span class="arrow" aria-hidden="true">→</span></button>';
    }).join('');
    var list = selectedPoems();
    root.innerHTML =
      '<section class="hero">' +
        landscape() +
        '<div class="hero-copy"><p class="hero-kicker">上海教材　·　全国课标</p>' +
        '<h2 class="hero-title">选好篇目，<span class="accent">一句一句背下来</span></h2>' +
        '<p class="hero-sub">读原文，藏起诗句试着背。<br>再默写一遍，写错的句子下次再练。</p></div>' +
      '</section>' +
      '<section class="stage-section">' +
        '<div class="section-row"><h2 class="section-title">请选择学习阶段</h2>' +
        (list.length ? '<button type="button" class="text-btn" data-action="continue">继续' + state.stage + '学习 · ' + list.length + ' 篇 →</button>' : '') +
        '</div><div class="stage-grid">' + cards + '</div>' +
      '</section>' +
      '<div class="stage-tail"><details><summary>题库与数据来源</summary>' +
        '<p>' + Utils.escapeHtml(Meta.sources.junior.name) + '</p>' +
        '<p>' + Utils.escapeHtml(Meta.sources.senior.name) + '</p>' +
        '<p>另收录统编教材与上海地区篇目。遇到异文，请以所用教材为准。</p></details>' +
        '<div data-brand-chip></div></div>' +
      '<p class="local-note">无需登录，进度先保存在本机。<label class="file-btn text-link">导入学习备份<input type="file" id="importFile" accept="application/json,.json"></label></p>';
  }

  /* ---------------- 视图：篇目选择 ---------------- */

  function activeFilterCount() {
    var f = state.filters;
    return (f.grade.length ? 1 : 0) + (f.genre.length ? 1 : 0) + (f.progress.length ? 1 : 0);
  }

  function matchesProgress(poem) {
    var picked = state.filters.progress;
    if (!picked.length) return true;
    var saved = Storage.getState();
    return picked.some(function (key) {
      if (key === 'unlearned') return !saved.learnedIds[poem.id];
      if (key === 'wrong') {
        return Utils.toArray(saved.wrongItems).some(function (item) {
          return item.poemId === poem.id;
        });
      }
      if (key === 'weak') {
        var item = saved.quizStats.byPoem[poem.id];
        return !!(item && item.total >= 3 && item.correct / item.total < 0.6);
      }
      return false;
    });
  }

  function masteryScore(poem) {
    var item = Storage.getState().quizStats.byPoem[poem.id];
    if (!item || !item.total) return 0.5;
    return item.correct / item.total;
  }

  function filteredPoems() {
    var list = DB.query({
      stage: state.stage,
      grade: state.filters.grade,
      genre: state.filters.genre,
      keyword: state.filters.keyword,
    }).filter(matchesProgress);
    var sorted = DB.sort(list);
    if (state.sort === 'mastery') {
      sorted.sort(function (a, b) {
        return masteryScore(a) - masteryScore(b) || a.title.localeCompare(b.title, 'zh');
      });
    } else if (state.sort === 'recent') {
      sorted.sort(function (a, b) {
        var ta = (Storage.getState().quizStats.byPoem[a.id] || {}).lastTime || 0;
        var tb = (Storage.getState().quizStats.byPoem[b.id] || {}).lastTime || 0;
        return tb - ta;
      });
    }
    return sorted;
  }

  function highlightSnippet(text, keyword) {
    var src = String(text == null ? '' : text);
    var lower = src.toLowerCase();
    var key = String(keyword || '').toLowerCase();
    var idx = lower.indexOf(key);
    if (idx === -1) return Utils.escapeHtml(src);
    var start = Math.max(0, idx - 10);
    var end = Math.min(src.length, idx + key.length + 18);
    var raw = src.slice(start, end);
    var rawLower = raw.toLowerCase();
    var at = rawLower.indexOf(key);
    var prefix = start > 0 ? '…' : '';
    var suffix = end < src.length ? '…' : '';
    if (at === -1) return Utils.escapeHtml(prefix + raw + suffix);
    return prefix +
      Utils.escapeHtml(raw.slice(0, at)) +
      '<mark>' + Utils.escapeHtml(raw.slice(at, at + key.length)) + '</mark>' +
      Utils.escapeHtml(raw.slice(at + key.length)) +
      suffix;
  }

  function matchSnippet(poem, keyword) {
    var key = String(keyword || '').trim();
    if (!key) return '';
    var lower = key.toLowerCase();
    var fields = [
      ['篇名', poem.title],
      ['作者', poem.author],
      ['朝代', poem.dynasty],
      ['年级', poem.grade],
      ['体裁', poem.genre],
      ['来源', poem.sourceType],
      ['说明', poem.notes],
    ];
    for (var i = 0; i < fields.length; i += 1) {
      if (String(fields[i][1] || '').toLowerCase().indexOf(lower) !== -1) {
        return '<span class="poem-match">' + Utils.escapeHtml(fields[i][0]) + '：' + highlightSnippet(fields[i][1], key) + '</span>';
      }
    }
    var sentences = Utils.splitSentences(poem.text);
    for (var j = 0; j < sentences.length; j += 1) {
      if (sentences[j].toLowerCase().indexOf(lower) !== -1) {
        return '<span class="poem-match">正文：' + highlightSnippet(sentences[j], key) + '</span>';
      }
    }
    return '';
  }

  function selectedChipsHtml(selectedInStage) {
    return selectedInStage
      .map(function (poem) {
        return '<span class="selected-chip">' + Utils.escapeHtml(poem.title) +
          '<button type="button" data-remove="' + Utils.escapeHtml(poem.id) + '" aria-label="移除' + Utils.escapeHtml(poem.title) + '">✕</button></span>';
      })
      .join('');
  }

  function selectedPanelHtml(selectedInStage) {
    if (!selectedInStage.length) return '<span class="select-summary">已选择 0 篇</span>';
    return (
      '<details class="selected-panel" id="selectedPanel">' +
        '<summary><span class="select-summary">已选择 ' + selectedInStage.length + ' 篇</span></summary>' +
        '<div class="selected-list">' + selectedChipsHtml(selectedInStage) + '</div>' +
      '</details>'
    );
  }

  function selectResultsHtml() {
    var stage = state.stage;
    var filtered = filteredPoems();
    var selectedIds = Storage.getState().selectedIds;
    var keyword = state.filters.keyword;
    var groups;
    if (state.sort === 'default') {
      groups = Utils.groupBy(filtered, function (poem) {
        return poem.grade;
      });
      var order = DB.gradeOrder(stage);
      groups.sort(function (a, b) {
        var oa = order.indexOf(a.key);
        var ob = order.indexOf(b.key);
        return (oa === -1 ? 99 : oa) - (ob === -1 ? 99 : ob);
      });
    } else {
      /* 按掌握度 / 最近练习排序时不再按年级分组，否则年级分组会把全局排序切碎 */
      groups = [{
        key: state.sort === 'mastery' ? '按掌握度排序' : '按最近练习排序',
        items: filtered,
      }];
    }

    if (!filtered.length) {
      return '<div class="empty-state">没有找到符合条件的篇目。<br><button type="button" class="text-btn" data-action="reset-filters">清空搜索与筛选</button></div>';
    }
    return groups
      .map(function (group) {
        return (
          '<div class="group-block">' +
            '<div class="group-heading"><span>' + Utils.escapeHtml(group.key) + '</span><span class="muted tiny">' + group.items.length + ' 篇</span><span class="group-line" aria-hidden="true"></span></div>' +
            '<div class="poem-grid">' +
            group.items
              .map(function (poem) {
                var checked = selectedIds.indexOf(poem.id) !== -1;
                var snippet = matchSnippet(poem, keyword);
                return (
                  '<button type="button" class="poem-card' + (checked ? ' checked' : '') + '" data-poem="' + Utils.escapeHtml(poem.id) + '" aria-pressed="' + checked + '">' +
                    '<span class="check" aria-hidden="true">' + (checked ? '✓' : '') + '</span>' +
                    '<span class="poem-main">' +
                      '<span class="poem-title">' + Utils.escapeHtml(poem.title) + '</span>' +
                      '<span class="poem-sub">' + Utils.escapeHtml(poem.author + ' · ' + poem.dynasty) + '</span>' +
                      snippet +
                      '<span class="poem-tags">' +
                        '<span class="badge">' + Utils.escapeHtml(poem.genre) + '</span>' +
                        '<span class="badge' + (poem.required ? ' badge-success' : '') + '">' + Utils.escapeHtml(poem.sourceType) + '</span>' +
                      '</span>' +
                    '</span>' +
                  '</button>'
                );
              })
              .join('') +
            '</div>' +
          '</div>'
        );
      })
      .join('');
  }

  function refreshSelectResults() {
    var box = document.getElementById('selectResults');
    if (!box) return;
    box.innerHTML = selectResultsHtml();
    var total = box.querySelectorAll('.poem-card').length;
    document.getElementById('selectCountLabel').textContent = '共 ' + total + ' 篇';
    document.querySelector('[data-action="select-all"]').disabled = !total;
    document.getElementById('resetFilters').hidden = !(activeFilterCount() || state.filters.keyword);
    document.getElementById('moreLabel').textContent = moreLabel();
  }

  function moreLabel() {
    var count = state.filters.genre.length + state.filters.progress.length;
    return '更多筛选' + (count ? ' · ' + count : '');
  }

  /** 原位更新列表和悬浮确认栏，不重建搜索框或筛选控件。 */
  function updateSelectSelection(changedId) {
    var list = selectedPoems();
    document.getElementById('startBtn').disabled = !list.length;
    document.querySelector('[data-action="print"]').disabled = !list.length;
    var wrap = document.getElementById('selectedPanelWrap');
    var details = wrap.querySelector('details');
    if (list.length && details) {
      details.querySelector('summary span').textContent = '已选择 ' + list.length + ' 篇';
      details.querySelector('.selected-list').innerHTML = selectedChipsHtml(list);
    } else {
      wrap.innerHTML = selectedPanelHtml(list);
    }
    updateHeader();
    if (changedId) {
      var card = document.querySelector('.poem-card[data-poem="' + escapeAttr(changedId) + '"]');
      if (card) {
        var checked = Storage.getState().selectedIds.indexOf(changedId) !== -1;
        card.classList.toggle('checked', checked);
        card.setAttribute('aria-pressed', checked ? 'true' : 'false');
        var check = card.querySelector('.check');
        if (check) check.textContent = checked ? '✓' : '';
      }
    }
  }

  function renderSelect(root) {
    var stage = state.stage;
    var list = selectedPoems();
    var grades = Meta.grades[stage] || [];
    var genres = Meta.genres;

    /** items：字符串或 {key,label}；current：已选中的值数组（空数组 = 全部） */
    var chips = function (items, key, current, emptyLabel) {
      var isActive = function (value) {
        return current.indexOf(value) !== -1;
      };
      return (
        '<button type="button" class="chip' + (current.length ? '' : ' active') + '" aria-pressed="' + !current.length + '" data-filter="' + key + '" data-value="">' + Utils.escapeHtml(emptyLabel || '全部') + '</button>' +
        items
          .map(function (item) {
            var value = typeof item === 'string' ? item : item.key;
            var label = typeof item === 'string' ? item : item.label;
            return '<button type="button" class="chip' + (isActive(value) ? ' active' : '') + '" aria-pressed="' + isActive(value) + '" data-filter="' + key + '" data-value="' + Utils.escapeHtml(value) + '">' + Utils.escapeHtml(label) + '</button>';
          })
          .join('')
      );
    };

    var filteredCount = filteredPoems().length;
    var sortOptions = [
      ['default', stage === '高中' ? '课程顺序' : '年级顺序'],
      ['mastery', '薄弱优先'],
      ['recent', '最近练习'],
    ]
      .map(function (item) {
        return '<option value="' + item[0] + '"' + (state.sort === item[0] ? ' selected' : '') + '>' + item[1] + '</option>';
      })
      .join('');

    root.innerHTML =
      '<section class="library">' +
        '<div class="library-head"><h2 class="section-title">请选择要背诵的篇目</h2>' +
        '<div class="search-box">' +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>' +
          '<input type="search" id="poemSearch" placeholder="搜索篇名、作者或诗句" value="' + Utils.escapeHtml(state.filters.keyword) + '" aria-label="搜索篇目">' +
          '<button type="button" class="search-clear" data-action="clear-search" aria-label="清空搜索">×</button>' +
        '</div></div>' +
        '<div class="library-layout"><aside class="toolbar" aria-label="篇目筛选">' +
          '<div class="filter-group"><span class="filter-label">' + Utils.escapeHtml(Meta.gradeLabels[stage]) + '（可多选）</span><div class="chips">' + chips(grades, 'grade', state.filters.grade, stage === '高中' ? '全部模块' : '全部年级') + '</div></div>' +
          '<button id="moreLabel" type="button" class="text-btn" data-action="more-filters" aria-controls="moreFilters" aria-expanded="' + !!state.moreFilters + '">' + moreLabel() + '</button>' +
          '<div id="moreFilters">' +
          '<div class="filter-group"><span class="filter-label">体裁（可多选）</span><div class="chips">' + chips(genres, 'genre', state.filters.genre, '全部体裁') + '</div></div>' +
          '<div class="filter-group"><span class="filter-label">掌握度（可多选）</span><div class="chips">' + chips([
            { key: 'unlearned', label: '未学习' },
            { key: 'wrong', label: '有错题' },
            { key: 'weak', label: '正确率低' },
          ], 'progress', state.filters.progress, '全部') + '</div></div></div>' +
          '<button type="button" class="text-btn" id="resetFilters" data-action="reset-filters"' + (activeFilterCount() || state.filters.keyword ? '' : ' hidden') + '>清空筛选</button>' +
        '</aside>' +
        '<div id="selectResultsCard"><div class="result-tools">' +
          '<span id="selectCountLabel" role="status">共 ' + filteredCount + ' 篇</span>' +
          '<select id="poemSort" aria-label="排序">' + sortOptions + '</select>' +
          '<button type="button" class="text-btn" data-action="select-all"' + (filteredCount ? '' : ' disabled') + '>全选结果</button>' +
          '<button type="button" class="text-btn" data-action="select-none">清空本学段</button>' +
          '<button type="button" class="text-btn" data-action="select-required">加选必背</button>' +
        '</div><div id="selectResults">' + selectResultsHtml() + '</div></div></div>' +
      '</section>' +
      '<div class="selection-dock"><div class="dock-inner">' +
        '<div id="selectedPanelWrap" aria-live="polite">' + selectedPanelHtml(list) + '</div>' +
        '<button type="button" class="btn" data-action="print"' + (list.length ? '' : ' disabled') + '>打印默写纸</button>' +
        '<button type="button" class="btn btn-primary" id="startBtn" data-action="start"' + (list.length ? '' : ' disabled') + '>进入学习 →</button>' +
      '</div></div>';
  }

  function resumePoem(list) {
    var recents = Storage.getState().recents;
    var ids = list.map(function (poem) { return poem.id; });
    var recent = recents.find(function (item) { return ids.indexOf(item.id) !== -1; });
    return recent ? DB.byId(recent.id) : list[0];
  }

  function quizSessionKey(hash, list) {
    return JSON.stringify([hash, list.map(function (poem) { return poem.id; })]);
  }

  function renderHome(root) {
    var summary = progressSummary();
    var list = summary.list;
    var total = list.length;
    var current = resumePoem(list);
    var quote = Utils.splitSentences(current.text)[0];
    var next = list.filter(function (p) { return p !== current; }).slice(0, 4);
    var due = summary.dueCount;
    var wrong = summary.wrongBook.length;

    function task(action, title, detail) {
      return '<button type="button" class="task" data-action="' + action + '"><span>' + title +
        '</span><small>' + detail + '</small><span aria-hidden="true">→</span></button>';
    }

    root.innerHTML =
      '<section class="home-lead">' + landscape() +
        '<div class="hero-copy"><h2 class="section-title">' + state.stage + '背诵工作台</h2>' +
        '<h3>' + Utils.escapeHtml(current.title) + '</h3>' +
        '<p class="byline">' + Utils.escapeHtml(current.dynasty + ' · ' + current.author) + '</p>' +
        '<p class="home-quote">' + Utils.escapeHtml(quote) + '</p>' +
        '<div class="select-actions"><button type="button" class="btn btn-primary" data-action="study">' +
        (summary.recent.length ? '继续背诵' : '开始背诵') + ' →</button>' +
        (due ? '<button type="button" class="btn" data-action="quiz-review">今日复习 · ' + due + ' 篇</button>' : '') +
        '</div></div>' +
      '</section>' +
      '<section class="stat-row home-stats" aria-label="学习概览">' +
        '<div class="stat-box"><div class="stat-num">' + summary.learned + ' / ' + total + '</div><div class="stat-label">已学篇目</div></div>' +
        '<div class="stat-box"><div class="stat-num">' + summary.today.quiz + '</div><div class="stat-label">今日默写</div></div>' +
        '<div class="stat-box"><div class="stat-num">' + summary.streak + ' 天</div><div class="stat-label">连续练习</div></div>' +
        '<div class="stat-box"><div class="stat-num">' + wrong + '</div><div class="stat-label">错题篇目</div></div>' +
      '</section>' +
      '<div class="desk-columns"><section><h3 class="section-title">今日功课</h3>' +
        (wrong ? task('quiz-wrong', '练习错题', wrong + ' 篇') : '') +
        task('quiz', '默写自测', global.PoetryQuiz.hasDraft(quizSessionKey('#/quiz', list)) ? '继续本轮' : '自由练习') +
        task('progress', '我的进度', due ? '待复习 ' + due + ' 篇' : '错题与复习计划') +
        task('print', '打印默写纸', 'A4 / PDF') +
      '</section><section><div class="section-row"><h3 class="section-title">背诵清单</h3>' +
        '<button class="text-btn" type="button" data-action="to-select">调整篇目 · ' + total + ' 篇</button></div>' +
        (next.length ? next : [current]).map(function (poem) {
          return '<button type="button" class="task" data-study="' + Utils.escapeHtml(poem.id) + '"><span>' +
            Utils.escapeHtml(poem.title) + '</span><small>' + Utils.escapeHtml(poem.author) + '</small><span aria-hidden="true">→</span></button>';
        }).join('') +
      '</section></div>';
  }

  /* ---------------- 视图：进度 ---------------- */

  function wrongItemPreview(item) {
    var poem = DB.byId(item.poemId);
    if (!poem) return '';
    if (item.index == null) return '整篇（旧记录）';
    var sentences = Utils.splitSentences(poem.text);
    var sentence = sentences[item.index] || '';
    return '第 ' + (item.index + 1) + ' 句：' + sentence;
  }

  function renderProgress(root) {
    var summary = progressSummary();
    var rows = summary.byPoem
      .map(function (row) {
        var rate = row.item.total ? Math.round((row.item.correct / row.item.total) * 100) : 0;
        return (
          '<div class="progress-item">' +
            '<div class="pi-main"><div>' + Utils.escapeHtml(row.poem.title) + '</div>' +
            '<div class="pi-sub">' + Utils.escapeHtml(row.poem.author) + ' · 练习 ' + row.item.total + ' 次 · 正确率 ' + rate + '%</div></div>' +
            '<button type="button" class="btn btn-sm" data-study="' + Utils.escapeHtml(row.poem.id) + '">复习</button>' +
          '</div>'
        );
      })
      .join('');

    var heatMax = 1;
    summary.heatmap.forEach(function (day) {
      if (day.count > heatMax) heatMax = day.count;
    });
    function describeDay(day) {
      return day.day + ' · 默写 ' + day.count + ' 题 · 正确 ' + day.correct + ' 题';
    }
    var heatCells = summary.heatmap.map(function (day, index) {
      var level = day.count ? Math.min(4, Math.ceil((day.count / heatMax) * 4)) : 0;
      var today = index === summary.heatmap.length - 1;
      var label = Utils.escapeHtml(describeDay(day));
      return '<button type="button" class="heat-cell" data-action="heat-day" data-level="' + level +
        '" title="' + label + '" aria-label="' + label + '" aria-pressed="' + today +
        '" tabindex="' + (today ? 0 : -1) + '"></button>';
    }).join('');

    var wrongHtml = summary.wrongBook.length
      ? summary.wrongBook
          .map(function (row) {
            var items = row.items
              .map(function (item) {
                var mode = item.mode ? (global.PoetryQuiz ? global.PoetryQuiz.modeLabel(item.mode) : item.mode) : '旧记录';
                return (
                  '<div class="wrong-item">' +
                    '<span class="wrong-preview">' + Utils.escapeHtml(wrongItemPreview(item)) + '</span>' +
                    '<span class="tiny muted">' + Utils.escapeHtml(mode) + ' · 错 ' + item.count + ' 次</span>' +
                    (item.index == null
                      ? ''
                      : '<button type="button" class="btn btn-sm" data-practice-item="' + Utils.escapeHtml(item.key) + '" data-practice-poem="' + Utils.escapeHtml(item.poemId) + '">只练这句</button>') +
                    '<button type="button" class="btn btn-sm" data-remove-wrong-item="' + Utils.escapeHtml(item.key) + '">移除</button>' +
                  '</div>'
                );
              })
              .join('');
            return (
              '<div class="wrong-group">' +
                '<div class="progress-item">' +
                  '<div class="pi-main"><div>' + Utils.escapeHtml(row.poem.title) + '</div>' +
                  '<div class="pi-sub">错 ' + row.entry.count + ' 次 · ' + row.items.length + ' 句 · ' + Utils.escapeHtml(Utils.formatDateTime(row.entry.time)) + '</div></div>' +
                  '<div class="pi-actions">' +
                    '<button type="button" class="btn btn-sm btn-primary" data-practice="' + Utils.escapeHtml(row.poem.id) + '">再练一次</button>' +
                    '<button type="button" class="btn btn-sm" data-remove-wrong="' + Utils.escapeHtml(row.poem.id) + '">移除</button>' +
                  '</div>' +
                '</div>' +
                '<details class="wrong-details"><summary>查看错题句（' + row.items.length + '）</summary><div class="wrong-list">' + items + '</div></details>' +
              '</div>'
            );
          })
          .join('')
      : '<div class="empty-state">这里会收录默写时标记的错句。</div>';

    root.innerHTML =
      '<section class="card">' +
        '<div class="section-row"><h2 class="section-title">我的进度</h2><button class="text-btn" type="button" data-action="manage-data">数据管理 ↓</button></div>' +
        '<div class="stat-row">' +
          '<div class="stat-box"><div class="stat-num">' + summary.learned + ' / ' + summary.list.length + '</div><div class="stat-label">已学习 / 已选择</div></div>' +
          '<div class="stat-box"><div class="stat-num">' + summary.stats.total + '</div><div class="stat-label">累计默写次数</div></div>' +
          '<div class="stat-box"><div class="stat-num">' + summary.accuracy + '%</div><div class="stat-label">整体正确率</div></div>' +
          '<div class="stat-box"><div class="stat-num">' + summary.today.quiz + '</div><div class="stat-label">今日默写</div></div>' +
          '<div class="stat-box"><div class="stat-num">' + summary.streak + '</div><div class="stat-label">连续学习天数</div></div>' +
          '<div class="stat-box"><div class="stat-num">' + summary.focusLearned + ' / ' + summary.focusTotal + '</div><div class="stat-label">已学篇目重点句</div></div>' +
        '</div>' +
        '<p class="tiny muted">学习篇数、重点句和下方错题限于当前已选篇目。默写统计包含两个学段的全部记录。</p>' +
      '</section>' +
      '<section class="card progress-overview">' +
        '<div class="review-summary">' +
          '<h3 class="section-title">近 7 天</h3>' +
          '<p class="section-desc">默写 ' + summary.weekly.quiz + ' 题 · 正确 ' + summary.weekly.correct + ' 题 · 练习 ' + summary.weekly.active + ' 天</p>' +
          '<p>' + (summary.dueCount ? '今天有 ' + summary.dueCount + ' 篇待复习。' : '今天没有到期的复习任务。') + '</p>' +
          (summary.weekly.weakest ? '<button type="button" class="text-btn" data-study="' + Utils.escapeHtml(summary.weekly.weakest.id) + '">建议巩固《' + Utils.escapeHtml(summary.weekly.weakest.title) + '》 →</button>' : '') +
          '<div class="select-actions">' +
            (summary.dueCount ? '<button type="button" class="btn btn-sm btn-primary" data-action="quiz-review">开始今日复习</button>' : '<button type="button" class="btn btn-sm btn-primary" data-action="quiz">默写自测</button>') +
            (summary.wrongBook.length ? '<button type="button" class="btn btn-sm" data-action="quiz-wrong">练习错题</button>' : '') +
          '</div>' +
        '</div>' +
        '<div class="calendar">' +
          '<div class="section-row"><h3 class="section-title">近 60 天</h3>' +
            '<div class="heat-legend" aria-hidden="true"><span>少</span><span class="heat-cell" data-level="0"></span><span class="heat-cell" data-level="1"></span><span class="heat-cell" data-level="2"></span><span class="heat-cell" data-level="3"></span><span class="heat-cell" data-level="4"></span><span>多</span></div>' +
          '</div>' +
          '<div class="heatmap" role="group" aria-label="每日默写量，可用方向键选择日期">' + heatCells + '</div>' +
          '<output class="tiny muted" id="heatDay">' + describeDay(summary.heatmap[summary.heatmap.length - 1]) + '</output>' +
        '</div>' +
      '</section>' +
      '<section class="card">' +
        '<h3 class="section-title" style="font-size:1rem;">错题本（' + summary.wrongBook.length + ' 篇）</h3>' +
        wrongHtml +
      '</section>' +
      '<section class="card">' +
        '<h3 class="section-title" style="font-size:1rem;">练习记录</h3>' +
        (rows || '<div class="empty-state">还没有练习记录，去做一组默写自测吧。</div>') +
      '</section>' +
      '<section class="card">' +
        '<h3 id="dataTitle" tabindex="-1" class="section-title">数据管理</h3>' +
        '<p class="tiny muted">清除浏览器数据前，请先导出两个学段的篇目、进度、错题和复习计划。导入备份会覆盖现有记录。</p>' +
        '<div class="select-actions" style="margin-top:0.7rem;">' +
          '<button type="button" class="btn btn-sm" data-action="export-data">导出学习数据</button>' +
          '<label class="btn btn-sm file-btn">导入学习数据<input type="file" id="importFile" accept="application/json,.json"></label>' +
          '<button type="button" class="btn btn-sm" data-action="copy-share">复制篇目清单链接</button>' +
        '</div>' +
      '</section>' +
      '<section class="card">' +
        '<h3 class="section-title" style="font-size:1rem;">数据来源与说明</h3>' +
        '<p class="tiny muted">初中：' + Utils.escapeHtml(Meta.sources.junior.name) + '（' + Utils.escapeHtml(Meta.sources.junior.detail) + '）</p>' +
        '<p class="tiny muted">高中：' + Utils.escapeHtml(Meta.sources.senior.name) + '（' + Utils.escapeHtml(Meta.sources.senior.detail) + '）</p>' +
        '<p class="tiny muted">题库共 ' + DB.all().length + ' 篇，其中课标推荐 ' + DB.query({ onlyRequired: true }).length + ' 篇。</p>' +
        '<div class="danger-zone">' +
          '<button type="button" class="btn btn-sm" data-action="reset">重置全部本地数据</button>' +
          '<span class="tiny muted" style="margin-left:0.5rem;">选中的篇目、进度、错题都会清空（不可恢复）。</span>' +
        '</div>' +
      '</section>';
  }

  function syncWarning() {
    var cloud = global.PoetryCloud;
    return cloud && cloud.getState().user ? '该变更也会同步到当前账号。' : '';
  }

  /* ---------------- 数据导出 / 导入 / 分享 ---------------- */

  function downloadText(filename, text) {
    try {
      var blob = new Blob([text], { type: 'application/json;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 1000);
      return true;
    } catch (err) {
      return false;
    }
  }

  function handleExport() {
    var payload = Storage.exportData();
    var text = JSON.stringify(payload, null, 2);
    var ok = downloadText('hison-poetry-backup-' + Utils.todayKey().replace(/-/g, '') + '.json', text);
    if (!ok && global.prompt) global.prompt('复制下面的学习数据并保存：', text);
    toast(ok ? '学习数据已导出' : '浏览器不支持直接下载，已打开复制窗口');
  }

  function handleImportFile(input) {
    var file = input && input.files && input.files[0];
    if (!file) return;
    if (!global.FileReader) {
      toast('当前浏览器不支持导入文件');
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var payload = JSON.parse(String(reader.result));
        if (global.confirm && !global.confirm('导入将覆盖两个学段的学习数据。' + syncWarning() + '确定继续吗？')) return;
        var result = Storage.importData(payload);
        if (!result.ok) {
          toast(result.error || '导入失败');
          return;
        }
        reloadData();
        toast('学习数据已导入');
      } catch (err) {
        toast('导入失败：文件不是合法 JSON');
      }
    };
    reader.onerror = function () {
      toast('读取文件失败');
    };
    reader.readAsText(file);
    input.value = '';
  }

  function copyText(text) {
    if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.writeText) {
      return global.navigator.clipboard.writeText(text).then(function () {
        return true;
      }).catch(function () {
        return false;
      });
    }
    return Promise.resolve(false);
  }

  function handleCopyShare() {
    if (!selectedPoems().length) {
      toast('还没有选择篇目');
      return;
    }
    var url = buildShareUrl();
    copyText(url).then(function (ok) {
      if (!ok && global.prompt) global.prompt('复制这篇目清单链接：', url);
      toast(ok ? '已复制篇目清单链接' : '链接已生成，请手动复制');
    });
  }

  /* ---------------- 渲染与事件 ---------------- */

  function updateHeader() {
    var page = Navigation.pages[state.view];
    var list = selectedPoems();
    var landing = state.view === 'stage';
    var title = page.title;
    if (state.view === 'study') {
      var poem = DB.byId(global.PoetryStudy.currentPoemId());
      if (poem) title = poem.title;
    }
    document.title = landing ? Meta.appName : title + ' · ' + Meta.appName;
    document.body.dataset.view = state.view;
    els.subtitle.textContent = page.title;
    els.compact.textContent = landing ? Meta.appName : title;
    els.nav.hidden = landing || !list.length;
    els.nav.querySelectorAll('a').forEach(function (anchor, index) {
      if (anchor.dataset.nav === state.view) {
        anchor.setAttribute('aria-current', 'page');
        els.nav.style.setProperty('--nav-offset', index * 100 + '%');
      } else anchor.removeAttribute('aria-current');
    });
    var dueIds = Storage.duePoemIds();
    var due = list.filter(function (poem) { return dueIds.indexOf(poem.id) !== -1; }).length;
    els.meta.innerHTML = !landing && state.stage
      ? '<a class="stage-link" href="#/stage" data-nav="stage" title="切换学段">' + Utils.escapeHtml(state.stage) + '</a>' +
        '<a class="count-link" href="#/select" data-nav="select">已选 ' + list.length + ' 篇</a>' +
        (due ? '<span class="due-link">待复习 ' + due + '</span>' : '')
      : '';
    els.back.hidden = landing;
    els.back.setAttribute('aria-label', page.parent ? '返回' + Navigation.pages[page.parent].title : '返回');
    syncHeaderHeight();
  }

  function focusView(container) {
    if (!container) return;
    var heading = container.querySelector('h1, h2');
    if (!heading) return;
    heading.setAttribute('tabindex', '-1');
    try {
      heading.focus({ preventScroll: true });
    } catch (err) {
      heading.focus();
    }
  }

  function syncHeaderHeight() {
    var header = document.querySelector('.app-header');
    if (!header) return;
    document.documentElement.style.setProperty('--app-header-height', header.offsetHeight + 'px');
  }

  function render() {
    var container = document.createElement('div');
    /* 入场动画只在真正切换页面时播放；同一页面内的筛选 / 勾选重绘保持静止 */
    var entering = state.view !== render.lastView;
    render.lastView = state.view;
    container.className = entering ? 'view-inner view-inner--enter' : 'view-inner';

    /* 阅读偏好类名只属于学习页：离开学习页时清理，避免专注模式把导航藏到别的页面 */
    document.body.dataset.view = state.view;
    if (document.body) document.body.classList.remove('focus-reading', 'font-sm', 'font-md', 'font-lg');

    try {
      if (!DB.all().length) {
        container.innerHTML = '<section class="card"><div class="empty-state">题库为空：请在 data/junior.js、data/senior.js 中补充篇目数据。</div></section>';
      } else if (state.view === 'stage') renderStage(container);
      else if (state.view === 'select') renderSelect(container);
      else if (state.view === 'home') renderHome(container);
      else if (state.view === 'study') {
        var studyList = selectedPoems();
        var lastPoem = hashParam('poem') || resumePoem(studyList).id;
        var inList = studyList.some(function (poem) {
          return poem.id === lastPoem;
        });
        global.PoetryStudy.mount(container, {
          list: studyList,
          poemId: inList ? lastPoem : '',
          onSwitch: function (id) {
            router.setPoem(id);
            updateHeader();
          },
        });
        router.setPoem(global.PoetryStudy.currentPoemId());
      } else if (state.view === 'quiz') {
        var quizList = selectedPoems();
        var scopeParam = hashParam('scope');
        global.PoetryQuiz.mount(container, {
          list: quizList,
          focusPoemId: hashParam('poem'),
          focusKey: hashParam('item'),
          initialScope: scopeParam,
          sessionKey: quizSessionKey(global.location.hash, quizList),
          onProgress: updateHeader,
        });
      } else if (state.view === 'progress') renderProgress(container);
      else if (state.view === 'print') {
        global.PoetryWorksheet.mount(container, {
          list: selectedPoems(),
        });
      }
    } catch (err) {
      console.error('[渲染失败]', err);
      container.innerHTML =
        '<section class="card"><div class="empty-state">页面加载失败，学习记录仍保存在本机。可以先导出备份，刷新后重试。</div>' +
        '<div style="margin-top:0.9rem;display:flex;gap:0.5rem;justify-content:center;"><button type="button" class="btn btn-sm" data-safe="home">返回首页</button><button type="button" class="btn btn-sm" data-action="export-data">导出学习数据</button></div></section>';
    }

    els.root.innerHTML = '';
    els.root.appendChild(container);
    if (entering) {
      /* 换页时收起上一页的 toast，避免“已生成 10 道题”压在新页面按钮上 */
      if (els.toast) els.toast.classList.remove('show');
      focusView(container);
    }
    updateHeader();
    if (global.PoetryBrand && global.PoetryBrand.refresh) {
      try {
        global.PoetryBrand.refresh();
      } catch (err) {
        /* 品牌层异常不影响主流程 */
      }
    }
  }

  function handleGlobalClick(event) {
    var target = event.target;
    var link = target.closest && target.closest('[data-nav], .skip-link');
    if (link) {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (!link.dataset.nav) document.getElementById('main').focus();
      else if (link.dataset.nav === state.view) {
        global.scrollTo(0, 0);
        focusView(els.root);
      } else navigate(link.dataset.nav);
      return;
    }
    var el = target.closest ? target.closest('[data-stage],[data-action],[data-poem],[data-remove],[data-filter],[data-study],[data-practice],[data-practice-item],[data-remove-wrong],[data-remove-wrong-item],[data-safe]') : null;
    if (!el) return;

    if (el.hasAttribute('data-stage')) {
      state.stage = el.getAttribute('data-stage');
      Storage.patch({ stage: state.stage });
      resetFilters();
      navigate('select');
      return;
    }
    if (el.hasAttribute('data-filter')) {
      var key = el.getAttribute('data-filter');
      var value = el.getAttribute('data-value') || '';
      // 年级 / 课程模块、体裁、掌握度都支持多选：点“全部”清空，点某一项将其加入或移出
      if (!value) {
        state.filters[key] = [];
      } else {
        var picked = state.filters[key].slice();
        var pickedIndex = picked.indexOf(value);
        if (pickedIndex === -1) picked.push(value);
        else picked.splice(pickedIndex, 1);
        state.filters[key] = picked;
      }
      document.querySelectorAll('[data-filter="' + key + '"]').forEach(function (chip) {
        var active = chip.dataset.value ? state.filters[key].indexOf(chip.dataset.value) >= 0 : !state.filters[key].length;
        chip.classList.toggle('active', active);
        chip.setAttribute('aria-pressed', String(active));
      });
      refreshSelectResults();
      return;
    }
    if (el.hasAttribute('data-poem')) {
      var id = el.getAttribute('data-poem');
      var ids = Storage.getState().selectedIds.slice();
      var index = ids.indexOf(id);
      if (index === -1) ids.push(id);
      else ids.splice(index, 1);
      Storage.patch({ selectedIds: ids });
      updateSelectSelection(id);
      return;
    }
    if (el.hasAttribute('data-remove')) {
      var removeId = el.getAttribute('data-remove');
      Storage.patch({
        selectedIds: Storage.getState().selectedIds.filter(function (item) {
          return item !== removeId;
        }),
      });
      updateSelectSelection(removeId);
      var next = document.querySelector('#selectedPanel [data-remove]') || document.getElementById('poemSearch');
      next.focus();
      return;
    }
    if (el.hasAttribute('data-study')) {
      navigate('study', '?poem=' + encodeURIComponent(el.getAttribute('data-study')));
      return;
    }
    if (el.hasAttribute('data-practice-item')) {
      var itemKey = el.getAttribute('data-practice-item');
      var poemId = el.getAttribute('data-practice-poem') || '';
      navigate('quiz', '?poem=' + encodeURIComponent(poemId) + '&item=' + encodeURIComponent(itemKey));
      return;
    }
    if (el.hasAttribute('data-practice')) {
      /* 只练这一篇：错误次数由判分逻辑维护，打开练习本身不算答错 */
      navigate('quiz', '?poem=' + encodeURIComponent(el.getAttribute('data-practice')));
      return;
    }
    if (el.hasAttribute('data-remove-wrong-item')) {
      Storage.removeWrongItem(el.getAttribute('data-remove-wrong-item'));
      toast('已从错题本移除该句');
      render();
      return;
    }
    if (el.hasAttribute('data-remove-wrong')) {
      Storage.removeWrong(el.getAttribute('data-remove-wrong'));
      toast('已从错题本移除');
      render();
      return;
    }
    if (el.hasAttribute('data-safe')) {
      navigate('stage');
      return;
    }

    // data-action
    var action = el.getAttribute('data-action');
    if (action === 'manage-data') {
      var title = document.getElementById('dataTitle');
      title.scrollIntoView();
      title.focus({ preventScroll: true });
    } else if (action === 'heat-day') {
      var previous = el.parentElement.querySelector('[aria-pressed="true"]');
      previous.tabIndex = -1;
      previous.setAttribute('aria-pressed', 'false');
      el.tabIndex = 0;
      el.setAttribute('aria-pressed', 'true');
      document.getElementById('heatDay').textContent = el.getAttribute('aria-label');
    } else if (action === 'continue') {
      var savedStage = Storage.getState().stage;
      if (!savedStage) {
        var first = Storage.getState().selectedIds[0];
        var poem = first ? DB.byId(first) : null;
        savedStage = poem ? poem.stage : '';
      }
      if (!savedStage) return;
      state.stage = savedStage;
      navigate('home');
    } else if (action === 'to-select') {
      navigate('select');
    } else if (action === 'study') {
      navigate('study');
    } else if (action === 'quiz') {
      navigate('quiz');
    } else if (action === 'quiz-wrong') {
      navigate('quiz', '?scope=wrong');
    } else if (action === 'quiz-review') {
      navigate('quiz', '?scope=review');
    } else if (action === 'progress') {
      navigate('progress');
    } else if (action === 'print') {
      navigate('print');
    } else if (action === 'start') {
      if (!selectedPoems().length) {
        toast('请先勾选至少一篇要背诵的篇目');
        return;
      }
      navigate('home');
    } else if (action === 'select-all') {
      var filteredIds = filteredPoems().map(function (poem) { return poem.id; });
      Storage.patch({ selectedIds: Utils.unique(Storage.getState().selectedIds.concat(filteredIds)) });
      updateSelectSelection();
      refreshSelectResults();
    } else if (action === 'select-none') {
      Storage.patch({
        selectedIds: Storage.getState().selectedIds.filter(function (id) {
          return DB.byId(id).stage !== state.stage;
        }),
      });
      updateSelectSelection();
      refreshSelectResults();
    } else if (action === 'select-required') {
      var requiredIds = DB.query({ stage: state.stage, onlyRequired: true }).map(function (poem) { return poem.id; });
      Storage.patch({ selectedIds: Utils.unique(Storage.getState().selectedIds.concat(requiredIds)) });
      updateSelectSelection();
      refreshSelectResults();
      toast('已选中本学段全部 ' + requiredIds.length + ' 篇课标必背篇目');
    } else if (action === 'more-filters') {
      state.moreFilters = !state.moreFilters;
      el.setAttribute('aria-expanded', String(state.moreFilters));
    } else if (action === 'reset-filters') {
      resetFilters();
      render();
      document.getElementById('poemSearch').focus();
    } else if (action === 'clear-search') {
      state.filters.keyword = '';
      var input = document.getElementById('poemSearch');
      if (input) { input.value = ''; input.focus(); }
      refreshSelectResults();
    } else if (action === 'reset') {
      if (global.confirm('将清空两个学段的篇目选择、进度、错题和复习计划，无法撤销。' + syncWarning() + '确定清空吗？')) {
        Storage.reset();
        reloadData();
        toast('本地数据已重置');
      }
    } else if (action === 'export-data') {
      handleExport();
    } else if (action === 'copy-share') {
      handleCopyShare();
    }
  }

  function handleGlobalInput(event) {
    if (event.target && event.target.id === 'poemSearch') {
      state.filters.keyword = event.target.value;
      debouncedSearch();
    }
  }

  function handleGlobalChange(event) {
    var target = event.target;
    if (!target) return;
    if (target.id === 'poemSort') {
      state.sort = target.value;
      refreshSelectResults();
      return;
    }
    if (target.id === 'importFile') {
      handleImportFile(target);
    }
  }

  function handleGlobalKeydown(event) {
    if (event.target.matches && event.target.matches('[data-action="heat-day"]')) {
      // 与日历的十列布局一致，只有当前日期占用一个 Tab 停靠点。
      var delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -10, ArrowDown: 10 }[event.key];
      if (!delta || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      var days = Array.from(event.target.parentElement.children);
      var next = days[days.indexOf(event.target) + delta];
      if (next) {
        next.click();
        next.focus();
      }
      return;
    }
    if (state.view === 'study' && global.PoetryStudy && global.PoetryStudy.handleKey) {
      global.PoetryStudy.handleKey(event);
    }
  }

  var debouncedSearch = Utils.debounce(function () {
    refreshSelectResults();
  }, 120);

  function boot() {
    els.root = document.getElementById('viewRoot');
    els.toast = document.getElementById('toast');
    els.subtitle = document.getElementById('headerSubtitle');
    els.meta = document.getElementById('headerMeta');
    els.back = document.getElementById('headerBack');
    els.nav = document.getElementById('mainNav');
    els.compact = document.getElementById('compactTitle');
    els.themeToggle = document.getElementById('themeToggle');

    var saved = Storage.load();
    state.stage = saved.stage || '';

    applyTheme(readTheme());
    if (els.themeToggle) els.themeToggle.addEventListener('click', toggleTheme);

    if (global.PoetryBrand && global.PoetryBrand.install) {
      try {
        global.PoetryBrand.install();
      } catch (err) {
        console.warn('[品牌层] 初始化失败', err);
      }
    }

    router = setupRouter();
    document.addEventListener('click', handleGlobalClick);
    document.addEventListener('input', handleGlobalInput);
    document.addEventListener('change', handleGlobalChange);
    document.addEventListener('keydown', handleGlobalKeydown);
    if (global.addEventListener) global.addEventListener('resize', syncHeaderHeight);
    if (els.back) els.back.addEventListener('click', router.up);

    router.start();
    var issue = Storage.getLoadIssue();
    if (issue) toast(issue);
    if (global.ResizeObserver) new global.ResizeObserver(syncHeaderHeight).observe(document.querySelector('.app-header'));

    if (DB.problems && DB.problems.length) {
      console.warn('[题库校验]', DB.problems.join('\n'));
    }
  }

  function storageNotice() {
    if (!document.getElementById || !document.createElement || !document.body) return;
    var node=document.getElementById('storageFailure');
    if (Storage.isPersistent()) { if(node)node.remove(); return; }
    if(node)return;
    node=document.createElement('div'); node.id='storageFailure'; node.setAttribute('role','alert');
    node.appendChild(document.createTextNode('保存失败：当前更改仅在此页面有效。请先导出，保留页面后重试。 '));
    var exp=document.createElement('button');exp.textContent='导出当前数据';exp.addEventListener('click',function(){var text=JSON.stringify(Storage.exportData(),null,2);downloadText('poetry-backup.json',text);});
    var retry=document.createElement('button');retry.textContent='重试保存';retry.addEventListener('click',function(){Storage.save();storageNotice();});
    exp.className = 'btn btn-sm btn-primary';
    retry.className = 'btn btn-sm';
    node.appendChild(exp);node.appendChild(retry);document.body.appendChild(node);
  }
  if(global.addEventListener) global.addEventListener('poetry-storage',storageNotice);
  if (document.readyState==='loading') document.addEventListener('DOMContentLoaded',storageNotice); else storageNotice();
  global.PoetryApp = {
    toast: toast,
    navigate: navigate,
    reloadData: reloadData,
    render: render,
    getState: function () {
      return state;
    },
    buildShareUrl: buildShareUrl,
    encodeSelection: encodeSelection,
    decodeSelection: decodeSelection,
    syncHeaderHeight: syncHeaderHeight,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window);
