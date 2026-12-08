const homePage = document.getElementById("homePage");
const authPage = document.getElementById("authPage");
const authForm = document.getElementById("authForm");
const authTitle = document.getElementById("authTitle");
const authSubtitle = document.getElementById("authSubtitle");
const authSubmit = document.getElementById("authSubmit");
const authSwitch = document.getElementById("authSwitch");
const authNotice = document.getElementById("authNotice");
const menuToggle = document.getElementById("menuToggle");
const navLinks = document.getElementById("navLinks");
const publicNav = document.getElementById("publicNav");
const accountNav = document.getElementById("accountNav");
const requestedDestination = new URLSearchParams(window.location.search).get("next");

// Never send a normal customer to an administrator-only page after authentication.
function getPostAuthDestination() {
  if (!requestedDestination || !requestedDestination.startsWith("/") || requestedDestination.startsWith("//")) return "/";
  const normalized = requestedDestination.split(/[?#]/, 1)[0].replace(/\\+/g, "/");
  if (/^\/(?:admin(?:\.html|\/|$)|support-admin(?:\.html|\/|$))/i.test(normalized)) return "/";
  if (/^\/api\/(?:admin|support)(?:\/|$)/i.test(normalized)) return "/";
  return requestedDestination;
}

function setSignedIn(signedIn) {
  publicNav.classList.toggle("hidden", signedIn);
  accountNav.classList.toggle("hidden", !signedIn);
  navLinks.classList.toggle("account-mode", signedIn);
}

async function checkSession() {
  try {
    const response = await fetch((window.NEXORA_API_URL || "/api") + "/me", { credentials: "include" });
    setSignedIn(response.ok);
  } catch {
    setSignedIn(false);
  }
}

function setAuthPage(page) {
  const registering = page === "register";
  homePage.classList.add("hidden");
  authPage.classList.remove("hidden");
  document.getElementById("nameField").classList.toggle("hidden", !registering);
  document.getElementById("emailField").classList.toggle("hidden", !registering);
  document.getElementById("phoneField").classList.toggle("hidden", !registering);
  document.getElementById("referralField").classList.toggle("hidden", !registering);
  const referralFromUrl = new URLSearchParams(location.search).get("ref");
  if (registering && referralFromUrl && !document.getElementById("referralCode").value) document.getElementById("referralCode").value = referralFromUrl.slice(0,32);
  document.getElementById("confirmField").classList.toggle("hidden", !registering);
  document.getElementById("fullName").required = registering;
  document.getElementById("email").required = registering;
  document.getElementById("confirmPassword").required = registering;
  authTitle.textContent = registering ? "Create your account" : "Sign in to your account";
  authSubtitle.textContent = registering ? "Join NEXORA and get started." : "Welcome back. Enter your details to continue.";
  authSubmit.textContent = registering ? "Create Account" : "Login";
  authSwitch.innerHTML = registering
    ? 'Already have an account? <button type="button" data-page="login">Login now</button>'
    : 'Don\'t have an account? <button type="button" data-page="register">Create account</button>';
  authNotice.textContent = registering ? "Username: 3–32 characters; letters, numbers, dot or underscore. Password: 10–72 characters. Email must be valid. Phone and referral code are optional." : "Enter your username or email and password.";
  history.replaceState(null, "", registering ? "#register" : "#login");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function showHome() {
  authPage.classList.add("hidden");
  homePage.classList.remove("hidden");
  history.replaceState(null, "", "#home");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

document.addEventListener("click", (event) => {
  const goButton = event.target.closest("[data-go]");
  if (goButton) { event.preventDefault(); window.location.href = goButton.dataset.go; return; }
  const pageButton = event.target.closest("[data-page]");
  if (pageButton) {
    event.preventDefault();
    setAuthPage(pageButton.dataset.page);
    closeMobileMenu();
  }
  if (event.target.closest('a[href="#home"]')) {
    showHome();
    navLinks.classList.remove("open");
    menuToggle.setAttribute("aria-expanded", "false");
    menuToggle.setAttribute("aria-label", "Open navigation menu");
    menuToggle.querySelector("span").textContent = menuToggle.classList.contains("home-three-dot-toggle") ? "•••" : "☰";
  }
});

function closeMobileMenu(){
  navLinks.classList.remove("open");
  document.getElementById("navBackdrop")?.classList.remove("open");
  document.body.classList.remove("nav-drawer-open");
  menuToggle.setAttribute("aria-expanded","false");
  menuToggle.setAttribute("aria-label","Open navigation menu");
  menuToggle.querySelector("span").textContent="☰";
}
function openMobileMenu(){
  navLinks.classList.add("open");
  document.getElementById("navBackdrop")?.classList.add("open");
  document.body.classList.add("nav-drawer-open");
  menuToggle.setAttribute("aria-expanded","true");
  menuToggle.setAttribute("aria-label","Close navigation menu");
  menuToggle.querySelector("span").textContent="×";
}
menuToggle.addEventListener("click",()=>{
  navLinks.classList.contains("open")?closeMobileMenu():openMobileMenu();
});
document.getElementById("navBackdrop")?.addEventListener("click",closeMobileMenu);
document.addEventListener("keydown",event=>{if(event.key==="Escape")closeMobileMenu();});
navLinks.addEventListener("click",event=>{
  if(event.target.closest("a")||event.target.closest("[data-page]")||event.target.closest("#homeLogoutBtn"))closeMobileMenu();
});

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const registering = !document.getElementById("confirmField").classList.contains("hidden");
  const form = new FormData(authForm);
  const payload = registering
    ? { fullName: form.get("fullName"), username: form.get("username"), email: form.get("email"), phone: form.get("phone"), referralCode: form.get("referralCode"), password: form.get("password") }
    : { login: form.get("username"), password: form.get("password") };
  if (registering && payload.password !== form.get("confirmPassword")) {
    authNotice.textContent = "Passwords do not match.";
    return;
  }
  authSubmit.disabled = true;
  authSubmit.textContent = registering ? "Creating account…" : "Signing in…";
  try {
    const response = await fetch((window.NEXORA_API_URL || "/api") + (registering ? "/auth/register" : "/auth/login"), {
      method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include", body: JSON.stringify(payload)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Request failed.");
    authNotice.textContent = registering ? "Account created successfully." : "Login successful.";
    window.location.href = getPostAuthDestination();
  } catch (error) {
    authNotice.textContent = error.message.includes("Failed to fetch")
      ? "The secure API is not deployed or configured yet. Your details were not saved."
      : error.message;
  } finally {
    authSubmit.disabled = false;
    authSubmit.textContent = registering ? "Create Account" : "Login";
  }
});


async function initializeGoogleSignIn() {
  const host = document.getElementById("googleSignInButton");
  if (!host) return;
  try {
    const configResponse = await fetch((window.NEXORA_API_URL || "/api") + "/auth/google-config", { credentials: "same-origin" });
    const config = await configResponse.json().catch(() => ({}));
    if (!configResponse.ok || !config.clientId) {
      host.textContent = "Google sign-in is temporarily unavailable.";
      return;
    }
    const loadGoogleScript = () => new Promise((resolve, reject) => {
      if (window.google?.accounts?.id) return resolve();
      const existing = document.querySelector('script[data-nexora-google="1"]');
      if (existing) {
        existing.addEventListener("load", resolve, { once: true });
        existing.addEventListener("error", reject, { once: true });
        return;
      }
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      script.dataset.nexoraGoogle = "1";
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });
    await loadGoogleScript();
    window.google.accounts.id.initialize({
      client_id: config.clientId,
      callback: window.handleNexoraGoogleCredential,
      auto_select: false,
      cancel_on_tap_outside: true
    });
    window.google.accounts.id.renderButton(host, {
      type: "standard",
      theme: "outline",
      size: "large",
      text: "continue_with",
      shape: "rectangular",
      width: Math.min(340, Math.max(240, host.clientWidth || 320)),
      logo_alignment: "left"
    });
  } catch (_error) {
    host.textContent = "Google sign-in could not load. Please try again.";
  }
}

window.handleNexoraGoogleCredential = async (googleResponse) => {
  if (!googleResponse?.credential) {
    authNotice.textContent = "Google did not return a sign-in credential. Please try again.";
    return;
  }
  const googleHost = document.getElementById("googleSignInButton");
  if (googleHost) googleHost.classList.add("google-signin-loading");
  authNotice.textContent = "Verifying your Google account…";
  try {
    const response = await fetch((window.NEXORA_API_URL || "/api") + "/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ credential: googleResponse.credential })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Google sign-in failed.");
    authNotice.textContent = result.created ? "Your NEXORA account was created." : "Google sign-in successful.";
    window.location.href = getPostAuthDestination();
  } catch (error) {
    authNotice.textContent = error.message || "Google sign-in failed. Please try again.";
    if (window.google?.accounts?.id) window.google.accounts.id.disableAutoSelect();
  } finally {
    if (googleHost) googleHost.classList.remove("google-signin-loading");
  }
};

initializeGoogleSignIn();

const themeButton = document.createElement("button");
themeButton.type = "button";
themeButton.className = "btn btn-ghost theme-toggle";
themeButton.setAttribute("aria-label", "Switch color theme");
themeButton.textContent = "☼";
themeButton.addEventListener("click", () => {
  document.body.classList.toggle("light-theme");
  themeButton.textContent = document.body.classList.contains("light-theme") ? "☾" : "☼";
});
document.querySelector("#publicNav .nav-actions").prepend(themeButton);

document.getElementById("homeLogoutBtn").addEventListener("click", async () => {
  const button = document.getElementById("homeLogoutBtn");
  button.disabled = true;
  try {
    await fetch((window.NEXORA_API_URL || "/api") + "/auth/logout", {
      method: "POST", credentials: "include"
    });
  } finally {
    setSignedIn(false);
    closeMobileMenu();
    button.disabled = false;
    showHome();
  }
});

checkSession();

document.getElementById("year").textContent = new Date().getFullYear();

if (location.hash === "#login" || location.hash === "#register") {
  setAuthPage(location.hash.slice(1));
}

(async function loadHomepageAnnouncements(){
 const host=document.getElementById("siteAnnouncements");if(!host)return;
 try{const response=await fetch((window.NEXORA_API_URL||"/api")+"/public/announcements",{credentials:"same-origin"});if(!response.ok)return;const data=await response.json();(data.announcements||[]).forEach(item=>{const card=document.createElement("article");card.className="site-announcement";const title=document.createElement("strong");title.textContent=item.title;const body=document.createElement("p");body.textContent=item.body;card.append(title,body);host.append(card)});}catch(_error){}
})();


// Restore the login screen when an admin page sends an unauthenticated visitor here.
if (location.hash === "#login") setAuthPage("login");



// Keep the homepage menu in its familiar three-horizontal-line style.
if (menuToggle && !navLinks.classList.contains("open")) {
  menuToggle.querySelector("span").textContent = "☰";
}

/* NEXORA app-install notification */
(function showNexoraAppInstallNotice(){
  const home = document.getElementById("homePage");
  if (!home || location.hash === "#login" || location.hash === "#register") return;
  // The Android app already is the app; show this prompt only on the website.
  if (window.NexoraNative) return;
  try {
    if (localStorage.getItem("nexora-app-install-dismissed-v1") === "1") return;
  } catch (_error) {}
  const notice = document.createElement("aside");
  notice.className = "nexora-app-install-notice";
  notice.setAttribute("role", "status");
  notice.setAttribute("aria-label", "NEXORA app download");
  notice.innerHTML = '<div class="nexora-app-notice-mark" aria-hidden="true">N</div><div class="nexora-app-notice-copy"><strong>NEXORA</strong><span>GET OUR ANDROID APP</span></div><a class="nexora-app-notice-install" href="https://github.com/mdsakilhossen7011-ship-it/nexora-smm/releases/download/nexora-android-63/app-release.apk" download>↧ INSTALL APP</a><button class="nexora-app-notice-close" type="button" aria-label="Close app download notice">×</button>';
  const style = document.createElement("style");
  style.textContent = '.nexora-app-install-notice{position:fixed;z-index:9998;bottom:calc(env(safe-area-inset-bottom,0px) + 16px);left:50%;transform:translate(-50%,14px);width:min(430px,calc(100vw - 28px));box-sizing:border-box;display:flex;align-items:center;gap:10px;padding:10px 11px;border:1px solid rgba(164,119,255,.55);border-radius:15px;background:linear-gradient(115deg,rgba(18,17,43,.98),rgba(29,20,59,.98) 62%,rgba(15,34,58,.98));box-shadow:0 12px 38px rgba(0,0,0,.42),0 0 20px rgba(137,83,255,.17),inset 0 1px 0 rgba(255,255,255,.08);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);font-family:Inter,system-ui,sans-serif;opacity:0;transition:opacity .25s ease,transform .25s ease}.nexora-app-install-notice.is-visible{opacity:1;transform:translate(-50%,0)}.nexora-app-notice-mark{flex:0 0 35px;width:35px;height:35px;display:grid;place-items:center;border:1px solid rgba(184,143,255,.55);border-radius:10px;background:linear-gradient(145deg,#39236f,#172e58);color:#e2d2ff;font-size:21px;font-weight:900;text-shadow:0 0 12px #a56bff;box-shadow:0 0 13px rgba(139,92,246,.2)}.nexora-app-notice-copy{min-width:0;flex:1;display:grid;gap:3px}.nexora-app-notice-copy strong{color:#fff;font-size:12px;line-height:1.1;letter-spacing:1.2px}.nexora-app-notice-copy span{color:#bcb0df;font-size:9px;line-height:1.2;letter-spacing:.65px;font-weight:700}.nexora-app-notice-install{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;min-height:32px;padding:0 11px;border:1px solid rgba(206,185,255,.4);border-radius:9px;background:linear-gradient(110deg,#8958f5,#5942c8 58%,#236b9b);box-shadow:0 3px 12px rgba(111,77,220,.3);color:#fff;text-decoration:none;font-size:10px;font-weight:900;letter-spacing:.2px;white-space:nowrap}.nexora-app-notice-close{flex:0 0 25px;width:25px;height:25px;padding:0;border:0;border-radius:50%;background:rgba(255,255,255,.08);color:#e9e3ff;font-size:20px;line-height:1;cursor:pointer}.nexora-app-notice-close:active{transform:scale(.92)}@media(max-width:360px){.nexora-app-install-notice{gap:7px;padding:8px}.nexora-app-notice-install{padding:0 8px;font-size:9px}.nexora-app-notice-copy span{font-size:8px}}@media(prefers-reduced-motion:reduce){.nexora-app-install-notice{transition:none}}';
  document.head.appendChild(style);
  document.body.appendChild(notice);
  const close = () => {
    try { localStorage.setItem("nexora-app-install-dismissed-v1","1"); } catch (_error) {}
    notice.classList.remove("is-visible");
    setTimeout(() => { notice.remove(); style.remove(); }, 260);
  };
  notice.querySelector(".nexora-app-notice-close").addEventListener("click", close);
  requestAnimationFrame(() => requestAnimationFrame(() => notice.classList.add("is-visible")));
})();
