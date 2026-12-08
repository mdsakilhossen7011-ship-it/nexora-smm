(function () {
  if (location.hostname !== 'nexora-smm.onrender.com') return;
  // App-only styling and native Google button. This file is delivered by the website,
  // so future app UI adjustments can be deployed without rebuilding the APK.
  var style = document.getElementById('nexora-android-header-style');
  if (!style) {
    style = document.createElement('style');
    style.id = 'nexora-android-header-style';
    style.textContent = '.topbar{display:flex!important;align-items:center!important;justify-content:space-between!important;min-height:68px!important;border-bottom:1px solid rgba(177,125,255,.32)!important}.topbar>.brand,.topbar>.menu-toggle,.topbar>.nexora-notification-bell{transform:none!important;align-self:center!important}.topbar>.menu-toggle{width:42px!important;height:42px!important;padding:9px!important;display:flex!important;flex-direction:column!important;justify-content:center!important;align-items:center!important;gap:5px!important;border-radius:11px!important}.topbar>.menu-toggle span{display:flex!important;flex-direction:column!important;gap:5px!important;width:21px!important;height:auto!important;font-size:0!important;line-height:0!important;filter:drop-shadow(0 0 3px #a66bff)!important}.topbar>.menu-toggle span i{display:block!important;width:21px!important;height:2px!important;border-radius:3px!important;background:linear-gradient(90deg,#a855f7 0%,#22d3ee 100%)!important;box-shadow:0 0 7px rgba(34,211,238,.8),0 0 10px rgba(168,85,247,.65)!important}';
    document.head.appendChild(style);
  }
  var menu = document.querySelector('.topbar>.menu-toggle');
  if (menu) {
    menu.style.setProperty('background','rgba(19,12,43,.96)','important');
    menu.style.setProperty('border','1px solid rgba(168,85,247,.65)','important');
    menu.style.setProperty('color','#c084fc','important');
    menu.innerHTML = '<span style="display:flex!important;flex-direction:column!important;gap:5px!important;width:21px!important;height:auto!important"><i style="display:block;width:21px;height:2px;border-radius:3px;background:linear-gradient(90deg,#a855f7,#22d3ee)"></i><i style="display:block;width:21px;height:2px;border-radius:3px;background:linear-gradient(90deg,#a855f7,#22d3ee)"></i><i style="display:block;width:21px;height:2px;border-radius:3px;background:linear-gradient(90deg,#a855f7,#22d3ee)"></i></span>';
  }
  var googleHost = document.getElementById('googleSignInButton');
  if (googleHost && !googleHost.dataset.nexoraNativeObserver) {
    function renderNexoraGoogleButton() {
      googleHost.innerHTML = '<button type="button" id="nexoraNativeGoogleButton" style="width:100%;max-width:340px;min-height:48px;display:flex;align-items:center;justify-content:center;gap:12px;border:1px solid #dadce0;border-radius:8px;background:#fff;color:#202124;font-size:15px;font-weight:600;cursor:pointer;"><svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.01 13.22l7.98 6.19C11.88 13.72 17.48 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.76 7.18l7.73 6C44.42 37.98 46.98 31.81 46.98 24.55z"/><path fill="#FBBC05" d="M9.99 28.59A14.4 14.4 0 0 1 9.2 24c0-1.59.27-3.13.76-4.59l-7.98-6.19A23.9 23.9 0 0 0 0 24c0 3.87.93 7.55 2.58 10.78l7.41-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.91-5.8l-7.73-6c-2.14 1.44-4.89 2.3-8.18 2.3-6.52 0-12.12-4.22-14.01-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg><span>Continue with Google</span></button>';
      var button = document.getElementById('nexoraNativeGoogleButton');
      if (button) button.onclick = function (event) {
        event.preventDefault(); event.stopPropagation();
        var notice = document.getElementById('authNotice');
        if (notice) notice.textContent = 'Google sign-in is starting…';
        button.disabled = true;
        button.querySelector('span').textContent = 'Opening Google…';
        if (window.NexoraNative && typeof window.NexoraNative.signInWithGoogle === 'function') {
          window.NexoraNative.signInWithGoogle();
        } else {
          if (notice) notice.textContent = 'The app sign-in connection is unavailable. Close and reopen the app.';
          button.disabled = false;
          button.querySelector('span').textContent = 'Continue with Google';
        }
      };
    }
    window.nexoraNativeGoogleError = function (message) {
      var notice = document.getElementById('authNotice');
      if (notice) notice.textContent = message || 'Google sign-in failed. Please try again.';
      var button = document.getElementById('nexoraNativeGoogleButton');
      if (button) { button.disabled = false; button.querySelector('span').textContent = 'Continue with Google'; }
    };
    renderNexoraGoogleButton();
    var observer = new MutationObserver(function () {
      if (!document.getElementById('nexoraNativeGoogleButton')) renderNexoraGoogleButton();
    });
    observer.observe(googleHost, { childList: true, subtree: true });
    googleHost.dataset.nexoraNativeObserver = '1';
  }
})();
