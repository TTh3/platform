/* Keep the native shell registration independent of the application bundle.
 * The update UI owns navigation; registering or activating never reloads a tab.
 * This small first-party script also lets the deployment gate inspect the real
 * registration without tokenizing unrelated minified application code.
 */
(function () {
  window.registerConsoleServiceWorker = function () {
    var path = location.pathname;
    var mount = path === '/app' || path.indexOf('/app/') === 0 ? '/app/' : '/';
    return navigator.serviceWorker.register(mount + 'sw.js', {
      scope: mount,
      updateViaCache: 'none',
    });
  };
})();
