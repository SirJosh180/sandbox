/* Small interface helpers shared by the public site, the student portal, the admin and the mentor portal.
   - Every password field gets a "Show" button, so people can check what they typed (handy on phones).
   - A note appears under a password field while Caps Lock is on.
   Fields added later (forms that open on demand) are picked up too. */
(function () {
  function enhance(input) {
    if (input.dataset.pwUi) return;
    input.dataset.pwUi = '1';
    const box = document.createElement('div');
    box.className = 'pw-box';
    input.parentNode.insertBefore(box, input);
    box.appendChild(input);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pw-toggle';
    btn.textContent = 'Show';
    btn.setAttribute('aria-label', 'Show password');
    btn.setAttribute('aria-pressed', 'false');
    if (input.id) btn.setAttribute('aria-controls', input.id);
    box.appendChild(btn);
    const set = (show) => {
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Hide' : 'Show';
      btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      btn.setAttribute('aria-pressed', String(show));
    };
    btn.addEventListener('click', () => { set(input.type === 'password'); input.focus(); });
    const caps = document.createElement('span');
    caps.className = 'pw-caps';
    caps.textContent = 'Caps Lock is on';
    caps.hidden = true;
    caps.setAttribute('aria-live', 'polite');
    box.after(caps);
    const check = (e) => { if (e.getModifierState) caps.hidden = !e.getModifierState('CapsLock'); };
    input.addEventListener('keydown', check);
    input.addEventListener('keyup', check);
    input.addEventListener('blur', () => { caps.hidden = true; });
    // hide what was typed again once the form is sent
    if (input.form) input.form.addEventListener('submit', () => set(false));
  }
  const scan = (root) => root.querySelectorAll && root.querySelectorAll('input[type="password"]').forEach(enhance);
  // "Skip to content": focus the main area that's showing. Done in script because the admin and mentor
  // portals use the URL #hash for their own navigation.
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('[data-skip]');
    if (!a) return;
    const target = [...document.querySelectorAll('[data-skip-target], main')].find((el) => !el.hidden && el.getClientRects().length);
    if (!target) return;
    e.preventDefault();
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus();
    target.scrollIntoView({ block: 'start' });
  });
  const start = () => {
    scan(document);
    new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => n.nodeType === 1 && (n.matches('input[type="password"]') ? enhance(n) : scan(n)))))
      .observe(document.body, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
