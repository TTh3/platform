/**
 * FreeAppStore storefront interactions:
 *   - category filter bar
 *   - sort tabs (Newest / Most popular)
 *   - pinned mobile toolbar: results restart under it when the query changes
 *   - vote buttons (heart pill on each card)
 *   - split-pane preview with device mode (desktop / tablet / mobile)
 *   - ?app=<id> deep link
 *
 * Vendored — each store ships its own copy. Don't depend across stores.
 */
(function () {
  function voteStatus(message) {
    var status = document.getElementById('vote-status');
    if (status) {
      status.textContent = message;
      status.hidden = !message;
    }
  }

  function updateAppsCount(shown) {
    var count = document.getElementById('apps-count');
    var grid = document.getElementById('apps-grid');
    if (!count || !grid) return;
    var total = grid.querySelectorAll('.app-card').length;
    var label = shown === total ? total + ' apps' : shown + ' of ' + total + ' apps';
    count.textContent = label;
    var modalCount = document.getElementById('filterModalCount');
    if (modalCount) modalCount.textContent = label;
  }

  function syncFilterModalState() {
    var openBtn = document.getElementById('filterModalBtn');
    var badge = document.getElementById('filterModalBadge');
    var resetBtn = document.getElementById('filterModalReset');
    if (!openBtn && !badge && !resetBtn) return;

    var filterBar = document.getElementById('categoryFilter');
    var sortBar = document.getElementById('sortBar');
    var activeCatBtn = filterBar && filterBar.querySelector ? filterBar.querySelector('.filter-btn.active') : null;
    var activeSortBtn = sortBar && sortBar.querySelector ? sortBar.querySelector('.filter-btn.active') : null;
    var activeCat = (activeCatBtn && activeCatBtn.dataset && activeCatBtn.dataset.category) || 'all';
    var activeSort = (activeSortBtn && activeSortBtn.dataset && activeSortBtn.dataset.sort) || 'newest';
    var activeCount = (activeCat !== 'all' ? 1 : 0) + (activeSort !== 'newest' ? 1 : 0);

    if (openBtn) {
      openBtn.classList.toggle('has-active', activeCount > 0);
      openBtn.setAttribute('aria-label', activeCount > 0 ? 'Filters (' + activeCount + ' active)' : 'Filters');
    }
    if (badge) {
      badge.textContent = activeCount > 0 ? String(activeCount) : '';
      badge.hidden = activeCount === 0;
    }
    if (resetBtn) {
      resetBtn.hidden = activeCount === 0;
    }
  }

  // "favourites" / "recent" are browser-local lists kept by quick-access.js (#882).
  function categoryMatch(card, active) {
    if (active === 'all') return true;
    if (active === 'favourites' || active === 'recent') {
      return !!window.FasShortcuts && window.FasShortcuts.has(active, card.dataset.id);
    }
    return (card.getAttribute('data-category') || '').toLowerCase() === active.toLowerCase();
  }

  // ---------- Category filter ----------
  (function () {
    var filterBar = document.getElementById('categoryFilter');
    if (!filterBar) return;
    var activeCategory = 'all';

    filterBar.addEventListener('click', function (e) {
      var btn = e.target.closest('.filter-btn');
      if (!btn) return;
      filterBar.querySelectorAll('.filter-btn').forEach(function (b) {
        b.classList.remove('active');
        b.setAttribute('aria-pressed', 'false');
      });
      btn.classList.add('active');
      btn.setAttribute('aria-pressed', 'true');
      activeCategory = btn.dataset.category || 'all';
      applyFilter();
      syncFilterModalState();
    });

    var EMPTY_TEXT = {
      favourites: 'No favourites match. Tap ☆ on any app to add it here.',
      recent: 'No recently used apps match. Apps you open or preview show up here.',
    };
    function applyFilter() {
      var cards = document.querySelectorAll('#apps-grid .app-card');
      var shown = 0;
      cards.forEach(function (card) {
        var match = categoryMatch(card, activeCategory);
        var searchHidden = card.dataset.searchHidden === '1';
        card.hidden = !match || searchHidden;
        if (!card.hidden) shown++;
      });
      var empty = document.getElementById('search-empty');
      if (empty) {
        empty.textContent = EMPTY_TEXT[activeCategory] || 'No apps match your search here.';
        empty.hidden = shown > 0;
      }
      updateAppsCount(shown);
    }
    // search.js (after typing) and quick-access.js (when favourites or recent
    // change) re-apply the filter. The first run picks up a ?q= search.js already marked.
    window.__fasApplyFilter = applyFilter;
    applyFilter();
  })();

  // ---------- Sort ----------
  (function () {
    var sortBar = document.getElementById('sortBar');
    if (!sortBar) return;
    var grid = document.getElementById('apps-grid');
    if (!grid) return;

    var activeSort = 'newest';

    function applySort(sort) {
      activeSort = sort;

      // Update active pill.
      sortBar.querySelectorAll('.filter-btn').forEach(function (b) {
        b.classList.toggle('active', b.dataset.sort === sort);
        b.setAttribute('aria-pressed', String(b.dataset.sort === sort));
      });
      syncFilterModalState();

      // Reflect in URL (same replaceState pattern as search.js).
      try {
        var u = new URL(window.location.href);
        u.searchParams.set('sort', sort);
        window.history.replaceState(null, '', u.toString());
      } catch (e) {}

      // Reorder DOM nodes by moving them in the grid (DOM order, not CSS order).
      // Cards with missing data sort last for determinism.
      var cards = Array.from(grid.querySelectorAll('.app-card'));
      if (sort === 'newest') {
        cards.sort(function (a, b) {
          var pa = a.getAttribute('data-published') || '';
          var pb = b.getAttribute('data-published') || '';
          if (pa === pb) {
            // Tie-break by data-id alphabetically for determinism.
            return (a.getAttribute('data-id') || '').localeCompare(b.getAttribute('data-id') || '');
          }
          // Descending: larger ISO string first (more recent).
          return pa < pb ? 1 : -1;
        });
        cards.forEach(function (card) { grid.appendChild(card); });
      } else if (sort === 'popular') {
        cards.sort(function (a, b) {
          var va = parseInt(a.dataset.votes || '0', 10) || 0;
          var vb = parseInt(b.dataset.votes || '0', 10) || 0;
          if (va !== vb) return vb - va; // descending by votes
          // Tie-break by data-id alphabetically for determinism.
          return (a.getAttribute('data-id') || '').localeCompare(b.getAttribute('data-id') || '');
        });
        cards.forEach(function (card) { grid.appendChild(card); });
      } else if (sort === 'az') {
        cards.sort(function (a, b) {
          var na = a.getAttribute('data-name') || a.getAttribute('data-id') || '';
          var nb = b.getAttribute('data-name') || b.getAttribute('data-id') || '';
          var cmp = na.localeCompare(nb, undefined, { sensitivity: 'base', numeric: true });
          if (cmp !== 0) return cmp;
          // Tie-break by data-id for determinism.
          return (a.getAttribute('data-id') || '').localeCompare(b.getAttribute('data-id') || '');
        });
        cards.forEach(function (card) { grid.appendChild(card); });
      }
    }

    sortBar.addEventListener('click', function (e) {
      var btn = e.target.closest('.filter-btn');
      if (!btn) return;
      var sort = btn.dataset.sort;
      if (!sort) return;
      applySort(sort);
    });

    // Expose so category filter and search can re-trigger sort after reordering.
    window.__fasActiveSort = function () { return activeSort; };
    window.__fasApplySort = applySort;

    // Apply sort on load — honour ?sort= URL param, default to newest.
    try {
      var initialSort = new URL(window.location.href).searchParams.get('sort') || 'newest';
      applySort(initialSort);
    } catch (e) {
      applySort('newest');
    }
  })();

  // ---------- Pinned mobile toolbar (#610) ----------
  // On mobile the search/sort/category toolbar is position: sticky. When it is
  // pinned and the person searches, sorts or filters, bring the list back to
  // its first result instead of leaving them deep in a list that just changed.
  (function () {
    var toolbar = document.querySelector('.apps-toolbar');
    var section = document.getElementById('apps');
    if (!toolbar || !section) return;
    function restartList() {
      if (getComputedStyle(toolbar).position !== 'sticky') return;
      if (section.getBoundingClientRect().top < 0) section.scrollIntoView({ block: 'start' });
    }
    toolbar.addEventListener('input', restartList);
    toolbar.addEventListener('click', function (e) {
      if (e.target.closest('.filter-btn')) restartList();
    });
  })();

  // ---------- Responsive filter modal (smaller screens < 768px) ----------
  (function () {
    var modal = document.getElementById('filterModal');
    var openBtn = document.getElementById('filterModalBtn');
    var panel = document.getElementById('filterModalPanel');
    if (!modal || !openBtn || !panel) return;

    var toolbar = document.querySelector('.apps-toolbar');
    var backdrop = document.getElementById('filterModalBackdrop');
    var closeBtn = document.getElementById('filterModalClose');
    var doneBtn = document.getElementById('filterModalDone');
    var resetBtn = document.getElementById('filterModalReset');
    var isOpen = false;

    function getFocusable() {
      return Array.from(panel.querySelectorAll('button:not([hidden]):not([disabled]), [tabindex]:not([tabindex="-1"])'));
    }

    function openModal() {
      if (isOpen) return;
      isOpen = true;
      modal.classList.add('open');
      if (toolbar) toolbar.classList.add('modal-open');
      if (document.body) document.body.classList.add('filter-modal-open');
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-modal', 'true');
      openBtn.setAttribute('aria-expanded', 'true');
      syncFilterModalState();
      if (closeBtn && typeof closeBtn.focus === 'function') {
        closeBtn.focus();
      } else if (typeof panel.focus === 'function') {
        panel.focus();
      }
    }

    function closeModal(restoreFocus) {
      if (!isOpen) return;
      isOpen = false;
      modal.classList.remove('open');
      if (toolbar) toolbar.classList.remove('modal-open');
      if (document.body) document.body.classList.remove('filter-modal-open');
      panel.removeAttribute('role');
      panel.removeAttribute('aria-modal');
      openBtn.setAttribute('aria-expanded', 'false');
      if (restoreFocus !== false && typeof openBtn.focus === 'function') {
        openBtn.focus();
      }
    }

    openBtn.addEventListener('click', function () {
      if (isOpen) closeModal(true);
      else openModal();
    });
    if (backdrop) backdrop.addEventListener('click', function () { closeModal(true); });
    if (closeBtn) closeBtn.addEventListener('click', function () { closeModal(true); });
    if (doneBtn) doneBtn.addEventListener('click', function () { closeModal(true); });

    if (resetBtn) {
      resetBtn.addEventListener('click', function () {
        var filterBar = document.getElementById('categoryFilter');
        var allBtn = filterBar && filterBar.querySelector ? filterBar.querySelector('.filter-btn[data-category="all"]') : null;
        if (allBtn) allBtn.click();
        if (typeof window.__fasApplySort === 'function') window.__fasApplySort('newest');
        syncFilterModalState();
      });
    }

    document.addEventListener('keydown', function (e) {
      if (!isOpen) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal(true);
        return;
      }
      if (e.key === 'Tab') {
        var focusable = getFocusable();
        if (!focusable.length) return;
        var first = focusable[0];
        var last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    });

    if (typeof window.matchMedia === 'function') {
      var desktopQuery = window.matchMedia('(min-width: 768px)');
      var onMediaChange = function (e) {
        if (e.matches) closeModal(false);
      };
      if (typeof desktopQuery.addEventListener === 'function') {
        desktopQuery.addEventListener('change', onMediaChange);
      } else if (typeof desktopQuery.addListener === 'function') {
        desktopQuery.addListener(onMediaChange);
      }
    }

    syncFilterModalState();
  })();

  // ---------- Vote counts (load on page open, populate data-votes + counts) ----------
  (function () {
    var API = 'https://api.freeappstore.online';
    // This state is shared with the click handler below. It is hydrated from
    // the authenticated aggregate request, never persisted in localStorage.
    var votedSet = window.__fasVotedApps = {};
    var voteMutations = window.__fasVoteMutations = {};

    // Populate data-votes on all cards and update visible vote-count spans.
    function applyVoteCounts(votes, mutationSnapshot) {
      document.querySelectorAll('.vote-btn[data-app-id]').forEach(function (btn) {
        var appId = btn.dataset.appId;
        if (voteMutations[appId] !== mutationSnapshot[appId]) return;
        var count = votes[appId] || 0;
        var card = btn.closest('.app-card');
        if (!card) return;
        card.dataset.votes = String(count);
        var span = btn.querySelector('.vote-count');
        if (span) span.textContent = count > 0 ? String(count) : '0';
        delete btn.dataset.voteUnavailable;
        btn.removeAttribute('title');
        if (span) span.removeAttribute('aria-label');
      });
    }

    function applyVoteStates(voted, mutationSnapshot) {
      document.querySelectorAll('.vote-btn[data-app-id]').forEach(function (btn) {
        var appId = btn.dataset.appId;
        // Do not let a slow hydration response undo a click that happened
        // while it was in flight (or after the click has completed).
        if (!appId || voteMutations[appId] !== mutationSnapshot[appId]) return;
        var isVoted = !!(voted && voted[appId] === true);
        if (isVoted) votedSet[appId] = true;
        else delete votedSet[appId];
        btn.setAttribute('aria-pressed', isVoted ? 'true' : 'false');
        btn.classList.toggle('voted', isVoted);
      });
    }

    function getToken() {
      try {
        var raw = localStorage.getItem('fas:session');
        if (!raw) return null;
        var parsed = JSON.parse(raw);
        return (parsed && typeof parsed.token === 'string') ? parsed.token : null;
      } catch (e) { return null; }
    }

    function showVoteCountsUnavailable(mutationSnapshot) {
      document.querySelectorAll('.vote-btn').forEach(function (btn) {
        if (voteMutations[btn.dataset.appId] !== mutationSnapshot[btn.dataset.appId]) return;
        btn.dataset.voteUnavailable = '1';
        btn.title = 'Vote count unavailable. You can still vote.';
        var span = btn.querySelector('.vote-count');
        if (span) {
          span.textContent = 'Unavailable';
          span.setAttribute('aria-label', 'Vote count unavailable');
        }
      });
    }

    var requestVersion = 0;
    var lastToken;
    function loadVoteCounts() {
      var authToken = getToken();
      lastToken = authToken;
      var version = ++requestVersion;
      var mutationSnapshot = Object.assign({}, voteMutations);
      fetch(API + '/v1/store/votes', authToken ? { headers: { Authorization: 'Bearer ' + authToken } } : {})
        .then(function (r) {
          // Public counts must survive a stale session. Keep the API's private
          // caller-state endpoint strict; retry only the public read anonymously.
          if (r.status === 401 && authToken) return fetch(API + '/v1/store/votes');
          return r;
        })
        .then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); })
        .then(function (data) {
          if (version !== requestVersion) return;
          if (!data || !data.votes || typeof data.votes !== 'object') throw new Error('Invalid vote response');
          applyVoteCounts(data.votes, mutationSnapshot);
          applyVoteStates(data.voted, mutationSnapshot);
          // If the current sort is 'popular', re-apply so counts are reflected.
          // Call the sort directly: a synthetic click would also reach the
          // pinned-toolbar handler and scroll the list back to the top (#770).
          if (typeof window.__fasActiveSort === 'function' && window.__fasActiveSort() === 'popular') {
            window.__fasApplySort('popular');
          }
        })
        .catch(function () {
          if (version === requestVersion) showVoteCountsUnavailable(mutationSnapshot);
        });
    }
    loadVoteCounts();
    // OAuth callback validation finishes asynchronously in auth.js.
    if (typeof window.addEventListener === 'function') window.addEventListener('fas:auth-ready', function () {
      if (getToken() !== lastToken) loadVoteCounts();
    });
  })();

  // ---------- Vote button click handler ----------
  (function () {
    var API = 'https://api.freeappstore.online';
    var votedSet = window.__fasVotedApps || (window.__fasVotedApps = {});
    var voteMutations = window.__fasVoteMutations || (window.__fasVoteMutations = {});
    var inFlight = {};

    function getToken() {
      try {
        var raw = localStorage.getItem('fas:session');
        if (!raw) return null;
        var parsed = JSON.parse(raw);
        return (parsed && typeof parsed.token === 'string') ? parsed.token : null;
      } catch (e) { return null; }
    }

    function triggerSignIn() {
      window.fasSignIn(); // auth.js
    }

    function voteButtonFor(target) {
      return target && typeof target.closest === 'function' ? target.closest('.vote-btn') : null;
    }

    // Stop pointer/touch interactions at capture phase. Do not cancel their
    // default action: browsers synthesize the accessible native button click
    // from these events, and that click is what performs the vote below.
    function shieldVotePointerInteraction(e) {
      if (voteButtonFor(e.target)) e.stopPropagation();
    }
    document.addEventListener('pointerdown', shieldVotePointerInteraction, true);
    document.addEventListener('touchstart', shieldVotePointerInteraction, true);

    // This must be capture-phase. Card activation is registered directly on
    // each card, so a document bubble listener would run after it.
    document.addEventListener('click', function (e) {
      var btn = voteButtonFor(e.target);
      if (!btn) return;
      // A vote control is not card activation: keep it out of the split-pane
      // and prevent any browser/card default action before it reaches the card.
      e.preventDefault();
      e.stopPropagation();

      var appId = btn.dataset.appId;
      if (!appId) return;
      if (inFlight[appId]) return;

      var token = getToken();
      if (!token) {
        triggerSignIn();
        return;
      }

      var alreadyVoted = !!votedSet[appId];
      var method = alreadyVoted ? 'DELETE' : 'POST';
      voteMutations[appId] = (voteMutations[appId] || 0) + 1;
      inFlight[appId] = true;

      // Optimistic update.
      var countSpan = btn.querySelector('.vote-count');
      var countUnavailable = btn.dataset.voteUnavailable === '1';
      var current = parseInt(btn.closest('.app-card').dataset.votes || '0', 10) || 0;
      var optimistic = countUnavailable ? null : (alreadyVoted ? Math.max(0, current - 1) : current + 1);
      if (countSpan && optimistic !== null) countSpan.textContent = String(optimistic);
      if (optimistic !== null) btn.closest('.app-card').dataset.votes = String(optimistic);
      btn.setAttribute('aria-pressed', alreadyVoted ? 'false' : 'true');
      btn.classList.toggle('voted', !alreadyVoted);
      btn.disabled = true;
      voteStatus('Saving vote…');

      fetch(API + '/v1/store/apps/' + encodeURIComponent(appId) + '/vote', {
        method: method,
        headers: { Authorization: 'Bearer ' + token },
      })
        .then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); })
        .then(function (data) {
          // Confirm with server count.
          var confirmed = typeof data.count === 'number' ? data.count : optimistic;
          if (countSpan) countSpan.textContent = String(confirmed);
          btn.closest('.app-card').dataset.votes = String(confirmed);
          delete btn.dataset.voteUnavailable;
          btn.removeAttribute('title');
          if (countSpan) countSpan.removeAttribute('aria-label');
          if (data.voted) {
            votedSet[appId] = true;
          } else {
            delete votedSet[appId];
          }
          btn.setAttribute('aria-pressed', data.voted ? 'true' : 'false');
          btn.classList.toggle('voted', !!data.voted);
          voteStatus(data.voted ? 'Vote recorded.' : 'Vote removed.');
        })
        .catch(function (status) {
          // Roll back optimistic update on error.
          if (countSpan && !countUnavailable) countSpan.textContent = String(current);
          if (!countUnavailable) btn.closest('.app-card').dataset.votes = String(current);
          btn.setAttribute('aria-pressed', alreadyVoted ? 'true' : 'false');
          btn.classList.toggle('voted', alreadyVoted);
          if (status === 401) {
            // Do not leave the rejected cached session hiding the OAuth
            // callback on return. Never clear a newer session from another tab.
            if (getToken() === token) {
              try { localStorage.removeItem('fas:session'); } catch (e) {}
            }
            voteStatus('Please sign in again to vote.');
            triggerSignIn();
          } else {
            voteStatus(status === 429 ? 'Too many votes at once. Please wait a minute and try again.' : 'Could not save your vote. Please try again.');
          }
        })
        .finally(function () {
          delete inFlight[appId];
          btn.disabled = false;
        });
    }, true);
  })();

  // ---------- Split-pane preview ----------
  (function () {
    var pane = document.getElementById('previewPane');
    if (!pane) return;
    var SPLIT_MQ = window.matchMedia('(min-width: 1024px)');
    var frame = document.getElementById('previewFrame');
    var empty = document.getElementById('previewEmpty');
    var title = document.getElementById('previewTitle');
    var btnNewTab = document.getElementById('previewNewTab');
    var btnAbout = document.getElementById('previewAbout');
    var btnClose = document.getElementById('previewClose');
    var modeBar = document.getElementById('previewModeBar');
    var layout = pane.parentElement;
    var selectedCard = null;
    var current = null; // { id, name, url, aboutUrl }
    var loadTimeout = null;
    var loadToken = 0; // bumped on each loadInPane so stale fetches/timeouts no-op

    // Capture the original empty-state text so we can restore it after an error.
    var emptyTitleEl = empty && empty.querySelector('.empty-title');
    var emptyTipEl = empty && empty.querySelector('.empty-tip');
    var ORIGINAL_EMPTY_TITLE = emptyTitleEl ? emptyTitleEl.textContent : '';
    var ORIGINAL_EMPTY_TIP_HTML = emptyTipEl ? emptyTipEl.innerHTML : '';

    /* SECURITY: the iframe loads app URLs under *.freeappstore.online — all
     * first-party today. Sandbox allows same-origin + scripts because apps need
     * their own cookies / localStorage / fetch to function. Before opening
     * third-party app submissions, revisit this: an untrusted app inside the
     * iframe can currently use its same-origin scope freely. Tightening options
     * include dropping allow-same-origin (breaks stateful apps) or adding
     * `credentialless` once browser support is universal. */
    function restoreEmpty() {
      if (emptyTitleEl) emptyTitleEl.textContent = ORIGINAL_EMPTY_TITLE;
      if (emptyTipEl) emptyTipEl.innerHTML = ORIGINAL_EMPTY_TIP_HTML;
      if (empty) empty.classList.remove('is-error');
    }

    function showLoadError(meta) {
      if (loadTimeout) { clearTimeout(loadTimeout); loadTimeout = null; }
      pane.classList.remove('is-loading');
      frame.hidden = true;
      if (empty) {
        empty.hidden = false;
        empty.classList.add('is-error');
        if (emptyTitleEl) emptyTitleEl.textContent = (meta.name || 'This app') + " can't embed here";
        if (emptyTipEl) emptyTipEl.innerHTML = 'It blocks iframes. Click <strong>↗ New tab</strong> to launch it normally.';
      }
    }

    function activate(card) {
      document.querySelectorAll('.app-card.compact.is-active').forEach(function (c) {
        c.classList.remove('is-active');
      });
      if (card) card.classList.add('is-active');
    }

    function setTitle(name, url) {
      var host = '';
      try { host = url ? new URL(url).host : ''; } catch (e) {}
      title.innerHTML = '';
      title.appendChild(document.createTextNode(name || 'No app selected'));
      if (host) {
        var hs = document.createElement('span');
        hs.className = 'preview-host';
        hs.textContent = host;
        title.appendChild(hs);
      }
    }

    function setUrlParam(value) {
      try {
        var u = new URL(window.location.href);
        if (value) u.searchParams.set('app', value);
        else u.searchParams.delete('app');
        history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
      } catch (e) {}
    }

    function showAuthRequired(meta) {
      if (loadTimeout) { clearTimeout(loadTimeout); loadTimeout = null; }
      pane.classList.remove('is-loading');
      frame.hidden = true;
      if (modeBar) modeBar.hidden = true;
      if (empty) {
        empty.hidden = false;
        empty.classList.remove('is-error');
        if (emptyTitleEl) emptyTitleEl.textContent = meta.name + ' requires sign-in';
        if (emptyTipEl) emptyTipEl.innerHTML = 'This app needs you to log in, which can’t work inside a preview. <strong>Open it in a new tab</strong> to use it.';
      }
    }

    function loadInPane(meta, card) {
      current = meta;
      selectedCard = card;
      var token = ++loadToken;
      if (loadTimeout) { clearTimeout(loadTimeout); loadTimeout = null; }
      frame.removeAttribute('src');
      if (layout) {
        layout.classList.add('has-preview');
        layout.scrollIntoView({ block: 'start' });
        if (card) card.scrollIntoView({ block: 'nearest' });
      }
      restoreEmpty();
      btnNewTab.hidden = false;
      if (btnAbout) btnAbout.hidden = !meta.aboutUrl;
      btnClose.hidden = false;
      setTitle(meta.name, meta.url);
      activate(card);
      setUrlParam(meta.id);
      // Previewing an app counts as opening it for Recently used (#884).
      if (window.FasShortcuts && window.FasShortcuts.opened) window.FasShortcuts.opened(meta.id);

      if (meta.requiresAuth) {
        showAuthRequired(meta);
        return;
      }

      pane.classList.add('is-loading');
      frame.hidden = false;
      empty.hidden = true;
      if (modeBar) modeBar.hidden = false;

      fetch(meta.url, { method: 'GET', mode: 'no-cors', cache: 'no-store', credentials: 'omit' })
        .then(function () {
          if (token !== loadToken) return;
          frame.src = meta.url;
          if (loadTimeout) clearTimeout(loadTimeout);
          loadTimeout = setTimeout(function () { showLoadError(meta); }, 10000);
          frame.addEventListener('load', function once() {
            frame.removeEventListener('load', once);
            if (token !== loadToken) return;
            pane.classList.remove('is-loading');
            if (loadTimeout) { clearTimeout(loadTimeout); loadTimeout = null; }
          });
        })
        .catch(function () {
          if (token !== loadToken) return;
          showLoadError(meta);
        });
    }

    function clearPane() {
      current = null;
      loadToken++;
      if (loadTimeout) { clearTimeout(loadTimeout); loadTimeout = null; }
      frame.removeAttribute('src');
      frame.hidden = true;
      frame.classList.remove('preview-tablet', 'preview-mobile');
      empty.hidden = false;
      restoreEmpty();
      btnNewTab.hidden = true;
      if (btnAbout) btnAbout.hidden = true;
      btnClose.hidden = true;
      if (modeBar) modeBar.hidden = true;
      setTitle(null, '');
      activate(null);
      pane.classList.remove('is-loading');
      if (layout) layout.classList.remove('has-preview');
      setUrlParam(null);
      if (selectedCard) {
        selectedCard.focus({ preventScroll: true });
        selectedCard.scrollIntoView({ block: 'nearest' });
        selectedCard = null;
      }
    }

    function cardMeta(card) {
      var cta = card.querySelector('.app-cta');
      return {
        id: card.dataset.id || '',
        name: card.dataset.name || 'App',
        url: cta ? cta.getAttribute('href') : null,
        aboutUrl: card.dataset.about || null,
        requiresAuth: card.dataset.requiresAuth === '1',
      };
    }

    document.querySelectorAll('#apps-grid .app-card.compact').forEach(function (card) {
      var aboutUrl = card.dataset.about;
      card.classList.add('storefront-card-interactive');
      card.addEventListener('click', function (e) {
        // Defense in depth for any synthetic or future listener which bypasses
        // the document capture guard above.
        if (e.target.closest('.vote-btn')) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        // Quality-report links keep their own destination.
        if (e.target.closest('a:not(.app-cta)')) return;
        var onCta = !!e.target.closest('.app-cta');
        if (SPLIT_MQ.matches) {
          e.preventDefault();
          loadInPane(cardMeta(card), card);
          return;
        }
        // Single-column: card body → about, CTA → app URL via default <a target="_blank">
        if (!onCta && aboutUrl) window.location.href = aboutUrl;
      });
      card.addEventListener('keydown', function (e) {
        // The card itself is a keyboard trigger. Its nested buttons and link
        // retain their native keyboard behavior.
        if (e.target !== card || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        card.click();
      });
    });

    if (btnNewTab) btnNewTab.addEventListener('click', function () {
      if (current && current.url) window.open(current.url, '_blank', 'noopener');
    });
    if (btnAbout) btnAbout.addEventListener('click', function () {
      if (current && current.aboutUrl) window.location.href = current.aboutUrl;
    });
    if (btnClose) btnClose.addEventListener('click', clearPane);

    // Preview mode: desktop / tablet / mobile
    if (modeBar) {
      modeBar.addEventListener('click', function (e) {
        var btn = e.target.closest('.preview-mode-btn');
        if (!btn) return;
        modeBar.querySelectorAll('.preview-mode-btn').forEach(function (b) {
          b.classList.remove('active');
        });
        btn.classList.add('active');
        var mode = btn.dataset.preview;
        frame.classList.remove('preview-tablet', 'preview-mobile');
        if (mode === 'tablet') frame.classList.add('preview-tablet');
        else if (mode === 'mobile') frame.classList.add('preview-mobile');
      });
    }

    // Deep link: ?app=<id>
    try {
      var wantId = new URLSearchParams(window.location.search).get('app');
      if (wantId && SPLIT_MQ.matches) {
        var match = document.querySelector('#apps-grid .app-card.compact[data-id="' + CSS.escape(wantId) + '"]');
        if (match) loadInPane(cardMeta(match), match);
      }
    } catch (e) {}

    // Viewport shrinks below split breakpoint → clear active state.
    if (SPLIT_MQ.addEventListener) {
      SPLIT_MQ.addEventListener('change', function (e) {
        if (!e.matches && current) clearPane();
      });
    }
  })();
})();
