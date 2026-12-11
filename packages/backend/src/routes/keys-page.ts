/** First-party key and app-consent UI; no app receives credentials or console sessions. */
export function renderKeysPage(opts: {
  returnUrl: string;
  provider: string;
  appId: string;
  nonce: string;
}): string {
  const { returnUrl, provider, appId, nonce } = opts;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>API Keys — FreeAppStore</title>
  <style>
    :root { color-scheme: light dark; --accent: #2563eb; --paper: #ffffff; --panel: #f8fafc; --ink: #0f172a; --muted: #64748b; --line: #e2e8f0; --danger: #dc2626; --success: #16a34a; --info-bg: #eff6ff; --info-ink: #1d4ed8; --info-line: #93c5fd; }
    @media (prefers-color-scheme: dark) {
      :root { --paper: #0f172a; --panel: #1e293b; --ink: #f1f5f9; --muted: #94a3b8; --line: #334155; --info-bg: #172554; --info-ink: #bfdbfe; --info-line: #1e40af; }
    }
    *, *::before, *::after { box-sizing: border-box; }
    body { margin: 0; background: var(--paper); color: var(--ink); font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif; font-size: 15px; line-height: 1.5; }
    .wrap { max-width: 32rem; margin: 0 auto; padding: 2rem 1rem; }
    h1 { font-size: 1.5rem; font-weight: 800; margin: 0 0 0.25rem; }
    .sub { color: var(--muted); font-size: 0.85rem; margin-bottom: 1.5rem; }
    .card { background: var(--panel); border: 1px solid var(--line); border-radius: 0.75rem; padding: 1rem; margin-bottom: 0.75rem; }
    .card h3 { margin: 0 0 0.25rem; font-size: 0.95rem; font-weight: 700; }
    .card .meta { font-size: 0.75rem; color: var(--muted); }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
    .badge { display: inline-block; padding: 0.15rem 0.5rem; border-radius: 9999px; font-size: 0.7rem; font-weight: 700; }
    .badge-on { background: #dcfce7; color: var(--success); }
    .badge-off { background: var(--panel); color: var(--muted); border: 1px solid var(--line); }
    input[type="password"], input[type="text"], input[type="email"] { width: 100%; padding: 0.5rem 0.75rem; border: 1px solid var(--line); border-radius: 0.5rem; background: var(--paper); color: var(--ink); font-size: 0.85rem; font-family: inherit; margin: 0.5rem 0; }
    input:focus { outline: none; border-color: var(--accent); }
    .btn { display: inline-block; padding: 0.45rem 1rem; border: none; border-radius: 0.5rem; font-size: 0.85rem; font-weight: 600; cursor: pointer; font-family: inherit; }
    .btn-primary { background: var(--accent); color: #fff; }
    .btn-ghost { background: transparent; color: var(--ink); border: 1px solid var(--line); }
    .btn-danger { background: transparent; color: var(--danger); border: 1px solid var(--danger); }
    .btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .actions { display: flex; gap: 0.5rem; margin-top: 0.5rem; }
    .alert { padding: 0.75rem 1rem; border-radius: 0.5rem; font-size: 0.85rem; margin-bottom: 1rem; }
    .alert-info { background: var(--info-bg); color: var(--info-ink); border: 1px solid var(--info-line); }
    .back { display: inline-block; margin-top: 1.5rem; color: var(--accent); text-decoration: none; font-size: 0.85rem; font-weight: 600; }
    .docs-link { font-size: 0.75rem; color: var(--accent); text-decoration: none; }
    #status { font-size: 0.8rem; color: var(--muted); margin-top: 0.5rem; }
    .hidden { display: none; }
  </style>
</head>
<body>
<div class="wrap">
  <h1>API Keys</h1>
  <p class="sub">Your keys are encrypted and stored on the FreeAppStore platform. Apps never see them — they're injected server-side when apps make API calls through the proxy.</p>

  <div id="auth-gate" class="alert alert-info">Sign in to manage your API keys.</div>
  <div id="account" class="hidden alert alert-info"></div>
  <div id="consent-intro" class="hidden alert alert-info"></div>
  <div id="keys-list" class="hidden"></div>
  <div id="status"></div>

  ${returnUrl ? `<a class="back" href="${escapeAttr(returnUrl)}">Back to ${escapeAttr(appId || 'app')}</a>` : ''}
</div>
<script nonce="${nonce}">
(function() {
  var API = '/v1';
  var token = null;
  var highlightProvider = ${JSON.stringify(provider).replace(/</g, '\\u003c')};
  var appId = ${JSON.stringify(appId).replace(/</g, '\\u003c')};
  var consentApp = null;

  // This page lives on the API origin, so it has its own first-party sign-in
  // (app_id=keys → aud: console, #495) and its own copy of the session under
  // the SDK's storage key.
  var STORAGE_KEY = 'fas:session';
  var CLIENT_STATE_KEY = 'fas:auth-state';
  function getToken() {
    try {
      var stored = localStorage.getItem(STORAGE_KEY);
      if (stored) { var p = JSON.parse(stored); if (p && p.token) return p.token; }
    } catch (_) {}
    return null;
  }

  // #564: only a session this browser asked for. A crafted link must not plant
  // someone else's account here, where the person is about to paste API keys.
  function consumeCallback() {
    var hash = window.location.hash;
    if (hash.indexOf('#fas_session=') !== 0) return;
    history.replaceState(null, '', window.location.pathname + window.location.search);
    var parts = hash.slice('#fas_session='.length).split('&fas_state=');
    var pending = null;
    try { pending = localStorage.getItem(CLIENT_STATE_KEY); } catch (_) {}
    if (!pending || parts[1] !== pending) return;
    try { localStorage.removeItem(CLIENT_STATE_KEY); } catch (_) {}
    var t = '';
    try { t = decodeURIComponent(parts[0]); } catch (_) {}
    if (t) { try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ token: t })); } catch (_) {} }
  }

  function clientState() {
    try {
      var value = localStorage.getItem(CLIENT_STATE_KEY);
      if (!value) {
        var bytes = crypto.getRandomValues(new Uint8Array(24));
        value = Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
        localStorage.setItem(CLIENT_STATE_KEY, value);
      }
      return value;
    } catch (_) { return null; }
  }

  function signInUrl(provider) {
    var here = new URL(window.location.href);
    here.hash = '';
    var u = new URL(API + '/auth/' + provider + '/start', window.location.origin);
    u.searchParams.set('app_id', 'keys');
    u.searchParams.set('return_to', here.toString());
    var state = clientState();
    if (state) u.searchParams.set('client_state', state);
    return u.toString();
  }

  function showSignIn() {
    document.getElementById('keys-list').classList.add('hidden');
    document.getElementById('account').classList.add('hidden');
    document.getElementById('consent-intro').classList.add('hidden');
    var gate = document.getElementById('auth-gate');
    gate.classList.remove('hidden');
    gate.textContent = 'Sign in with the same account and sign-in method you use in the app. ';
    function addProvider(provider, name) {
      var a = document.createElement('a');
      a.href = signInUrl(provider);
      a.textContent = 'Sign in with ' + name;
      a.className = 'btn btn-ghost';
      gate.appendChild(a);
    }
    addProvider('github', 'GitHub');
    addProvider('google', 'Google');
    fetch(API + '/auth/providers').then(function(r) { return r.json(); }).then(function(p) {
      if (p.apple && !token) addProvider('apple', 'Apple');
    }).catch(function() {});
    var form = document.createElement('form');
    var email = document.createElement('input');
    email.type = 'email'; email.required = true;
    email.placeholder = 'Email address'; email.setAttribute('aria-label', 'Email address');
    var submit = document.createElement('button');
    submit.type = 'submit'; submit.className = 'btn btn-ghost';
    submit.textContent = 'Email a sign-in link';
    form.appendChild(email); form.appendChild(submit); gate.appendChild(form);
    form.addEventListener('submit', async function(e) {
      e.preventDefault(); submit.disabled = true;
      var here = new URL(window.location.href); here.hash = '';
      try {
        var res = await fetch(API + '/auth/email/start', { method: 'POST', credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({email: email.value.trim(), appId: 'keys', returnTo: here.toString(), clientState: clientState()}) });
        setStatus(res.ok ? 'Check your inbox for the sign-in link.' : 'Could not send a sign-in link. Try again.');
      } catch (_) { setStatus('Could not send a sign-in link. Try again.'); }
      submit.disabled = false;
    });
  }

  function headers() {
    return { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'Accept': 'application/json' };
  }

  function setStatus(msg) { document.getElementById('status').textContent = msg; }
  function currentSession(session) { return token === session && getToken() === session; }

  async function load() {
    consumeCallback();
    token = getToken();
    if (!token) { showSignIn(); return; }
    var session = token;
    function current() { return token === session && getToken() === session; }
    var me = await fetch(API + '/auth/me', { headers: headers() });
    if (!current()) return;
    var identity = me.ok ? await me.json() : null;
    if (!current()) return;
    if (!identity || identity.aud !== 'console') {
      try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
      token = null;
      showSignIn();
      return;
    }
    var account = document.getElementById('account');
    account.classList.remove('hidden'); account.textContent = 'Signed in as ' + identity.login + '. ';
    var switchAccount = document.createElement('button'); switchAccount.className = 'btn btn-ghost';
    switchAccount.textContent = 'Switch account';
    switchAccount.addEventListener('click', function() {
      try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
      token = null; setStatus(''); showSignIn();
    });
    account.appendChild(switchAccount);
    document.getElementById('auth-gate').classList.add('hidden');
    document.getElementById('keys-list').classList.remove('hidden');

    var [provRes, statusRes] = await Promise.all([
      fetch(API + '/keys/providers', { headers: headers() }),
      fetch(API + '/keys/status' + (appId ? '?app=' + encodeURIComponent(appId) : ''), { headers: headers() }),
    ]);
    var providers = (await provRes.json()).providers || [];
    var statusData = await statusRes.json();
    if (!current()) return;
    consentApp = statusRes.ok && statusData.app ? statusData.app.id : null;
    if (!statusRes.ok && appId) {
      setStatus('That app could not be found. You can still manage your keys; no app permission was changed.');
      var fallback = await fetch(API + '/keys/status', { headers: headers() });
      statusData = fallback.ok ? await fallback.json() : {keys: []};
    }
    if (!current()) return;
    var intro = document.getElementById('consent-intro');
    intro.classList.toggle('hidden', !consentApp);
    if (consentApp) intro.textContent = 'App: ' + consentApp + '. Grant only if you trust this app to make requests using your account and incur provider charges. Saving a key does not grant permission. Use the same account as in the app, then return there and retry.';
    var existing = statusData.keys || [];
    var existingMap = {};
    existing.forEach(function(k) { existingMap[k.provider] = k; });

    var html = '';
    providers.forEach(function(p) {
      var has = !!existingMap[p.id];
      var highlight = p.id === highlightProvider ? ' style="border-color: var(--accent); box-shadow: 0 0 0 2px rgba(37,99,235,0.15);"' : '';
      html += '<div class="card" id="card-' + p.id + '"' + highlight + '>';
      html += '<div class="row"><div>';
      html += '<h3>' + esc(p.name) + '</h3>';
      if (p.docs_url) html += '<a class="docs-link" href="' + esc(p.docs_url) + '" target="_blank" rel="noopener">Get API key &#8599;</a>';
      html += '</div>';
      html += '<span class="badge ' + (has ? 'badge-on' : 'badge-off') + '">' + (has ? 'configured' : 'not set') + '</span>';
      html += '</div>';
      if (has) {
        html += '<p class="meta">Added ' + new Date(existingMap[p.id].createdAt).toLocaleDateString() + '</p>';
        html += '<div class="actions">';
        html += '<button class="btn btn-ghost" data-action="editKey" data-id="'+p.id+'">Update</button>';
        html += '<button class="btn btn-danger" data-action="deleteKey" data-id="'+p.id+'">Remove</button>';
        html += '</div>';
      } else {
        html += '<div class="actions"><button class="btn btn-primary" data-action="editKey" data-id="'+p.id+'">Add key</button></div>';
      }
      if (consentApp && has && existingMap[p.id].consentEligible) {
        var source = existingMap[p.id].grantSource;
        html += '<div class="meta" style="margin-top:0.75rem">';
        if (source === 'owner') html += 'As the app owner, you already have access. An additional grant is not needed.';
        else if (existingMap[p.id].granted) {
          html += esc(consentApp) + ' is allowed to use your ' + esc(p.name) + ' key.';
          html += '<div class="actions"><button class="btn btn-danger" data-action="revokeAccess" data-id="' + p.id + '">Revoke app access</button></div>';
        } else {
          html += 'Your key is saved. Allow this app before it can make requests that may incur provider charges.';
          html += '<div class="actions"><button class="btn btn-primary" data-action="allowAccess" data-id="' + p.id + '">Allow ' + esc(consentApp) + ' to use ' + esc(p.name) + '</button></div>';
        }
        html += '</div>';
      }
      html += '<div id="form-' + p.id + '" class="hidden" style="margin-top:0.75rem">';
      html += '<input type="password" id="input-' + p.id + '" placeholder="Paste your ' + esc(p.name) + ' API key">';
      html += '<div class="actions">';
      html += '<button class="btn btn-primary" data-action="saveKey" data-id="'+p.id+'">Save</button>';
      html += '<button class="btn btn-ghost" data-action="cancelEdit" data-id="'+p.id+'">Cancel</button>';
      html += '</div></div>';
      html += '</div>';
    });
    document.getElementById('keys-list').innerHTML = html;

    if (highlightProvider) {
      var el = document.getElementById('card-' + highlightProvider);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  function esc(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

  window.editKey = function(id) {
    document.getElementById('form-' + id).classList.remove('hidden');
    document.getElementById('input-' + id).focus();
  };
  window.cancelEdit = function(id) {
    document.getElementById('form-' + id).classList.add('hidden');
    document.getElementById('input-' + id).value = '';
  };
  window.saveKey = async function(id) {
    var session = token;
    if (!currentSession(session)) { setStatus('Your account changed. Review this page again.'); await load(); return; }
    var val = document.getElementById('input-' + id).value.trim();
    if (!val) return;
    setStatus('Saving...');
    var res = await fetch(API + '/keys/' + id, { method: 'PUT', headers: headers(), body: JSON.stringify({ value: val }) });
    var data = await res.json();
    if (!currentSession(session)) { setStatus('Your account changed. Review this page again.'); await load(); return; }
    if (data.ok) { setStatus('Saved!'); await load(); }
    else { setStatus('Error: ' + (data.error || 'unknown')); }
  };
  window.deleteKey = async function(id) {
    var session = token;
    if (!currentSession(session)) { setStatus('Your account changed. Review this page again.'); await load(); return; }
    if (!confirm('Remove this API key?')) return;
    if (!currentSession(session)) { setStatus('Your account changed. Review this page again.'); await load(); return; }
    setStatus('Removing...');
    var res = await fetch(API + '/keys/' + id, { method: 'DELETE', headers: headers() });
    var data = await res.json();
    if (!currentSession(session)) { setStatus('Your account changed. Review this page again.'); await load(); return; }
    if (data.ok) { setStatus('Removed.'); await load(); }
    else { setStatus('Error: ' + (data.error || 'unknown')); }
  };

  async function changeAccess(id, allow) {
    if (!consentApp) return;
    if (getToken() !== token) { setStatus('Your account changed. Review this page again.'); await load(); return; }
    if (!allow && !confirm('Revoke app access? This blocks future requests, not a request already sent.')) return;
    var session = token;
    if (!currentSession(session)) { setStatus('Your account changed. Review this page again.'); await load(); return; }
    setStatus(allow ? 'Allowing app access...' : 'Revoking app access...');
    var res = await fetch(API + '/keys/' + encodeURIComponent(id) + '/grants/' + encodeURIComponent(consentApp), {
      method: allow ? 'POST' : 'DELETE', headers: headers(),
      ...(allow ? {body: JSON.stringify({confirm: 'allow_user_key'})} : {})
    });
    if (!currentSession(session)) { setStatus('Your account changed. Review this page again.'); await load(); return; }
    var data = await res.json();
    if (!currentSession(session)) { setStatus('Your account changed. Review this page again.'); await load(); return; }
    if (data.ok) {
      setStatus(allow ? 'App access allowed. Return to your app and retry.' :
        data.grantSource === 'owner' ? 'Explicit permission removed. App-owner access remains.' : 'App access revoked for future requests.');
      await load();
    } else setStatus(data.error === 'no_key' ? 'Add your key first, then explicitly allow the app.' : 'Could not change app access. Please try again.');
  }
  window.allowAccess = function(id) { return changeAccess(id, true); };
  window.revokeAccess = function(id) { return changeAccess(id, false); };

  // One delegated listener instead of inline onclick handlers, which the
  // page's CSP does not allow.
  var actions = { editKey: window.editKey, cancelEdit: window.cancelEdit, saveKey: window.saveKey, deleteKey: window.deleteKey, allowAccess: window.allowAccess, revokeAccess: window.revokeAccess };
  document.getElementById('keys-list').addEventListener('click', function(e) {
    var b = e.target.closest('[data-action]');
    if (b && actions[b.getAttribute('data-action')]) {
      var session = token;
      Promise.resolve(actions[b.getAttribute('data-action')](b.getAttribute('data-id'))).catch(function() {
        if (currentSession(session)) setStatus('Could not confirm that action. Refresh this page before retrying.');
      });
    }
  });

  load().catch(function() { setStatus('Could not load your keys. Refresh this page to try again.'); });
})();
</script>
</body>
</html>`;
}

function escapeAttr(s: string): string {
  return s.replace(/[<>"'&]/g, (c) => `&#${c.charCodeAt(0)};`);
}
