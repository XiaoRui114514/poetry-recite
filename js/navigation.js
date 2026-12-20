/* 浏览器历史只存条目标识与页名。搜索词、学段和阅读位置只在本次打开的页面内保留。 */
(function (global) {
  'use strict';

  var pages = {
    stage:    { title: '选择学段' },
    select:   { title: '选择篇目', parent: 'stage' },
    home:     { title: '学习工作台', parent: 'select' },
    study:    { title: '全文学习', parent: 'home' },
    quiz:     { title: '默写自测', parent: 'home' },
    progress: { title: '我的进度', parent: 'home' },
    print:    { title: '打印默写纸', parent: 'home' },
  };

  function resolve(view, stage, hasSelection) {
    if (!stage || view === 'stage') return 'stage';
    if (!hasSelection) return 'select';
    return Object.prototype.hasOwnProperty.call(pages, view) ? view : 'home';
  }

  function create(options) {
    var history = global.history;
    var entries = new Map();
    var current;
    var nextId = 0;
    var session = Date.now().toString(36);
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

    function savePosition() {
      if (!current) return;
      current.scroll = global.scrollY;
      current.context = options.capture(current.view);
    }

    function write(entry, replace) {
      var path = entry.hash || global.location.pathname + global.location.search;
      try {
        history[replace ? 'replaceState' : 'pushState'](
          { poetry: entry.id, view: entry.view }, '', path
        );
      } catch (err) {
        if (global.location.hash !== entry.hash) global.location.hash = entry.hash;
      }
    }

    function visit(view, query, settings) {
      var opts = settings || {};
      var target = options.resolve(view);
      var hash = opts.bare ? '' : '#/' + target + (view === target ? query || '' : '');
      if (!opts.replace && current && current.hash === hash && current.stage === options.stage()) return;
      savePosition();
      var previous = current && (opts.replace ? current.previous : current.id);
      current = {
        id: session + '-' + (++nextId), view: target, stage: options.stage(), hash: hash,
        previous: opts.fromLocation ? null : previous,
      };
      entries.set(current.id, current);
      if (entries.size > 100) entries.delete(entries.keys().next().value);
      write(current, !!opts.replace);
      options.show(target);
      global.scrollTo(0, 0);
    }

    function read() {
      var hash = global.location.hash;
      var known = entries.get(history.state && history.state.poetry);
      // 一次浏览器回退会先后触发 popstate、hashchange。
      if (current && current.hash === hash && (!known || known === current)) return;
      if (known && known.hash === hash) {
        savePosition();
        options.restore(known);
        if (options.resolve(known.view) === known.view) {
          current = known;
          options.show(known.view, known.context);
          global.scrollTo(0, known.scroll || 0);
          return;
        }
      }
      var parts = hash.replace(/^#\/?/, '').split('?');
      var shared = options.share();
      visit(shared ? 'select' : parts[0], shared || !parts[1] ? '' : '?' + parts[1], {
        replace: true, bare: !hash, fromLocation: true,
      });
    }

    global.addEventListener('popstate', read);
    global.addEventListener('hashchange', read);
    return {
      start: read,
      go: visit,
      // 如果上一条正好是父页，直接回退，避免在浏览器历史中留下相邻的同页副本。
      up: function () {
        var parent = pages[current.view].parent;
        if (!parent) return;
        var previous = entries.get(current.previous);
        if (previous && previous.view === parent && previous.stage === options.stage() &&
            history.state && history.state.poetry === current.id && options.resolve(parent) === parent) {
          // 顶栏返回工作台从篇目摘要开始，浏览器自带的回退仍按原滚动位置恢复。
          if (parent === 'home') previous.scroll = 0;
          history.back();
        } else {
          visit(parent, '', { replace: true });
        }
      },
      // 切篇不新增历史条目，刷新和回退均能定位到最后阅读的篇目。
      setPoem: function (id) {
        if (!current || current.view !== 'study') return;
        current.hash = '#/study?poem=' + encodeURIComponent(id);
        write(current, true);
      },
      clear: function () {
        current = null;
        entries.clear();
      },
    };
  }

  global.PoetryNavigation = { pages: pages, resolve: resolve, create: create };
})(window);
