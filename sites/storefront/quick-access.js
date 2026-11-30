/* Local shortcuts (#862, #882). Store IDs only; URLs always come from the published catalogue. */
(function (root) {
  'use strict';
  var KEY = 'fas:quick-access:v1';
  var valid = function (id) { return typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(id); };
  function ids(value, limit) {
    return Array.isArray(value) ? Array.from(new Set(value.filter(valid))).slice(0, limit) : [];
  }
  function createStore(storage) {
    var state = { favourites: [], recent: [] }, persistent = true;
    function reload() {
      try {
        var raw = storage.getItem(KEY);
        var parsed = raw && raw.length <= 32000 ? JSON.parse(raw) : {};
        state = { favourites: ids(parsed && parsed.favourites, 200), recent: ids(parsed && parsed.recent, 12) };
      } catch (_) { /* Unavailable or damaged storage must not stop browsing. */ }
    }
    function save() {
      try { storage.setItem(KEY, JSON.stringify(state)); persistent = true; }
      catch (_) { persistent = false; }
    }
    reload();
    return {
      snapshot: function () { return { favourites: state.favourites.slice(), recent: state.recent.slice(), persistent: persistent }; },
      reload: reload,
      toggle: function (id) {
        if (!valid(id)) return;
        if (persistent) reload();
        state.favourites = state.favourites.includes(id) ? state.favourites.filter(function (v) { return v !== id; }) : ids(state.favourites.concat(id), 200);
        save();
      },
      opened: function (id) {
        if (!valid(id)) return;
        if (persistent) reload();
        state.recent = ids([id].concat(state.recent), 12); save();
      },
      clearRecent: function () { if (persistent) reload(); state.recent = []; save(); },
    };
  }
  root.FasShortcuts = { createStore: createStore };
  if (!root.document) return;
  var document = root.document;
  var storage = { getItem: function (key) { return root.localStorage.getItem(key); }, setItem: function (key, value) { root.localStorage.setItem(key, value); } };
  var store = createStore(storage), apps = new Map(), controls = [];
  function appData(element) {
    var id = element.dataset.id, name = element.dataset.name;
    var link = element.querySelector('a.app-cta');
    if (!valid(id) || !name || !link) return null;
    try {
      var url = new URL(link.getAttribute('href'));
      if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.freeappstore\.online$/.test(url.hostname) || url.username || url.password || url.port) return null;
      var icon = element.querySelector('.app-emoji');
      return { id: id, name: name, url: url.href, icon: icon ? icon.textContent.trim() : name.charAt(0) };
    } catch (_) { return null; }
  }
  function make(tag, text, className) {
    var el = document.createElement(tag);
    if (text) el.textContent = text;
    if (className) el.className = className;
    return el;
  }
  function star(app) {
    var button = make('button', '', 'shortcut-star');
    button.type = 'button'; button.dataset.favouriteId = app.id;
    controls.push({ button: button, app: app });
    return button;
  }
  document.querySelectorAll('.app-card[data-id], [data-quick-app]').forEach(function (el) {
    var app = appData(el);
    if (!app) return;
    apps.set(app.id, app);
    var host = el.querySelector('.app-body') || el.querySelector('.preview-actions');
    if (host) host.appendChild(star(app));
  });
  // The storefront's Favourites / Recently used filters (#882) ask which apps are in each list.
  root.FasShortcuts.has = function (list, id) {
    var state = store.snapshot();
    return (list === 'favourites' ? state.favourites : state.recent).includes(id);
  };
  function refilter() { if (root.__fasApplyFilter) root.__fasApplyFilter(); }
  root.FasShortcuts.opened = function (id) {
    if (apps.has(id)) { store.opened(id); refilter(); }
  };
  function render() {
    var state = store.snapshot();
    controls.forEach(function (control) {
      var on = state.favourites.includes(control.app.id);
      control.button.textContent = on ? '★' : '☆';
      control.button.setAttribute('aria-pressed', String(on));
      control.button.setAttribute('aria-label', (on ? 'Unfavourite ' : 'Favourite ') + control.app.name);
      control.button.title = (on ? 'Remove from' : 'Add to') + ' favourites';
    });
  }
  ['pointerdown', 'touchstart', 'keydown'].forEach(function (event) {
    document.addEventListener(event, function (e) { if (e.target.closest && e.target.closest('[data-favourite-id]')) e.stopPropagation(); }, true);
  });
  document.addEventListener('click', function (e) {
    var target = e.target.closest && e.target.closest('[data-favourite-id]');
    if (target) {
      e.preventDefault(); e.stopPropagation();
      var id = target.dataset.favouriteId;
      if (apps.has(id)) {
        store.toggle(id); render(); refilter();
        // Unstarring under the Favourites filter hides the card; keep focus on the toolbar.
        var card = target.closest('.app-card');
        if (card && card.hidden) {
          var active = document.querySelector('#categoryFilter .filter-btn.active');
          if (active) active.focus({ preventScroll: true });
        }
      }
      return;
    }
    var link = e.target.closest && e.target.closest('a');
    if (!link) return;
    var app = Array.from(apps.values()).find(function (a) { return a.url === link.href; });
    // Refilter after navigation has started so the clicked link stays in the document.
    if (app) { store.opened(app.id); root.setTimeout(refilter, 0); }
  }, true);
  root.addEventListener('storage', function (e) { if (e.key === KEY || e.key === null) { store.reload(); render(); refilter(); } });
  render();
})(typeof window === 'object' ? window : globalThis);
