/* Light/dark mode for the student portal and the admin (admin passes data-key="sbx-admin-theme").
   Follows the device setting until the student picks a mode with the toggle; that choice is kept in
   localStorage on this device. Loaded in <head> so the page never flashes the wrong theme. */
(function () {
  var KEY = (document.currentScript && document.currentScript.getAttribute("data-key")) || "sbx-portal-theme";
  var root = document.documentElement;
  var mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null;

  function saved() { try { var v = localStorage.getItem(KEY); return v === "light" || v === "dark" ? v : null; } catch (e) { return null; } }
  function system() { return mq && mq.matches ? "light" : "dark"; }
  function current() { return root.getAttribute("data-theme") === "light" ? "light" : "dark"; }

  function sync() {
    var t = current(), next = t === "light" ? "dark" : "light";
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", t === "light" ? "#f5f2ea" : "#10141b");
    var btns = document.querySelectorAll("[data-theme-toggle]");
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute("aria-label", "Switch to " + next + " mode");
      btns[i].setAttribute("title", "Switch to " + next + " mode");
      btns[i].setAttribute("data-mode", t);
    }
  }
  function apply(t) { root.setAttribute("data-theme", t); sync(); }

  apply(saved() || system());
  if (mq) {
    var onChange = function () { if (!saved()) apply(system()); };
    if (mq.addEventListener) mq.addEventListener("change", onChange); else if (mq.addListener) mq.addListener(onChange);
  }
  // another tab changed the choice
  window.addEventListener("storage", function (e) { if (e.key === KEY) apply(saved() || system()); });

  function toggle() {
    var t = current() === "light" ? "dark" : "light";
    try { localStorage.setItem(KEY, t); } catch (e) {}
    root.classList.add("theme-anim");
    apply(t);
    setTimeout(function () { root.classList.remove("theme-anim"); }, 350);
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-theme-toggle]");
    if (b) toggle();
  });
  document.addEventListener("DOMContentLoaded", sync);
  window.SandboxTheme = { toggle: toggle, get: current };
})();
