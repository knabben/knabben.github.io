(function () {
  const disclosures = document.querySelectorAll("[data-docs-nav-disclosure]");
  const storageKey = "devlab-docs-nav-state-v1";
  const groupsByKey = new Map();
  const lastOpenState = new WeakMap();

  let state = {};
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey));
    if (stored && typeof stored === "object" && !Array.isArray(stored)) {
      state = stored;
    }
  } catch (_) {
    // Keep native details behavior when storage is unavailable.
  }

  disclosures.forEach((disclosure) => {
    const groupKey = disclosure.parentElement.dataset.docsNavGroup;
    if (!groupKey) return;

    if (!groupsByKey.has(groupKey)) {
      groupsByKey.set(groupKey, []);
    }

    const matching = groupsByKey.get(groupKey);
    matching.push(disclosure);
    lastOpenState.set(disclosure, disclosure.open);

    disclosure.addEventListener("toggle", () => {
      const open = disclosure.open;
      if (lastOpenState.get(disclosure) === open) return;

      matching.forEach((peer) => {
        lastOpenState.set(peer, open);
        peer.open = open;
      });
      state[groupKey] = open;

      try {
        localStorage.setItem(storageKey, JSON.stringify(state));
      } catch (_) {
        // Keep the in-page state when storage is unavailable.
      }
    });
  });

  function revealCurrentLink(scroller) {
    const current = scroller?.querySelector(".docs-nav-link[aria-current='page']");
    if (!current?.getClientRects().length) return;

    const scrollport = scroller.getBoundingClientRect();
    const link = current.getBoundingClientRect();
    const above = Math.min(0, link.top - scrollport.top);
    const below = Math.max(0, link.bottom - scrollport.bottom);
    scroller.scrollTop += above || below;
  }

  revealCurrentLink(document.querySelector(".docs-sidebar"));

  const menu = document.querySelector("[data-site-menu]");
  const docsPanel = menu?.querySelector("[data-site-menu-panel='docs']");
  if (docsPanel) {
    menu.addEventListener("toggle", (event) => {
      if (event.newState === "open") revealCurrentLink(menu);
    });
    menu.querySelector("[data-site-menu-panel-target='docs']")?.addEventListener("click", () => {
      window.requestAnimationFrame(() => revealCurrentLink(menu));
    });
  }
})();
