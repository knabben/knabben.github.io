(function () {
  const menu = document.querySelector("[data-site-menu]");
  const toggle = document.querySelector("[data-site-menu-toggle]");

  if (!menu || !toggle || typeof menu.hidePopover !== "function") {
    return;
  }

  const panelButtons = menu.querySelectorAll("[data-site-menu-panel-target]");
  const panels = menu.querySelectorAll("[data-site-menu-panel]");
  const initialPanel = menu.dataset.siteMenuInitialPanel || "main";
  const mobileQuery = window.matchMedia("(max-width: 760px)");
  const backgroundElements = document.querySelectorAll(
    ".skip-link, .site-announcement, .site-header, .site-main, .site-footer"
  );
  const madeInert = [];
  const focusableSelector = [
    "a[href]",
    "button:not([disabled])",
    "summary",
    "input:not([disabled])",
    "select:not([disabled])",
    "textarea:not([disabled])",
    "[tabindex]:not([tabindex='-1'])",
  ].join(",");

  function focusableElements(container) {
    return Array.from(container.querySelectorAll(focusableSelector)).filter((element) => {
      const closedDisclosure = element.closest("details:not([open])");
      return element.getClientRects().length > 0 &&
        (!closedDisclosure || element.parentElement === closedDisclosure);
    });
  }

  function setPanel(panelName) {
    panels.forEach((panel) => {
      panel.hidden = panel.dataset.siteMenuPanel !== panelName;
    });

    panelButtons.forEach((button) => {
      if (button.hasAttribute("aria-expanded")) {
        button.setAttribute("aria-expanded", String(button.dataset.siteMenuPanelTarget === panelName));
      }
    });
  }

  function setModal(isOpen) {
    toggle.setAttribute("aria-expanded", String(isOpen));

    if (isOpen) {
      menu.setAttribute("aria-modal", "true");
      backgroundElements.forEach((element) => {
        if (!element.inert && !menu.contains(element)) {
          element.inert = true;
          madeInert.push(element);
        }
      });
    } else {
      menu.removeAttribute("aria-modal");
      madeInert.forEach((element) => { element.inert = false; });
      madeInert.length = 0;
    }
  }

  function closeMenu() {
    if (menu.matches(":popover-open")) {
      menu.hidePopover();
    }
  }

  menu.addEventListener("beforetoggle", (event) => {
    const isOpen = event.newState === "open";
    if (isOpen) {
      setPanel(initialPanel);
      panelButtons.forEach((button) => { button.hidden = false; });
    }
    setModal(isOpen);
  });

  // Leave both sets of links usable if someone opens the drawer before this
  // file arrives. The panel controls are ready on their next open.
  if (menu.matches(":popover-open")) {
    toggle.setAttribute("aria-expanded", "true");
  }

  panelButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const panelName = button.dataset.siteMenuPanelTarget;
      setPanel(panelName);
      const panel = Array.from(panels).find((candidate) => candidate.dataset.siteMenuPanel === panelName);
      if (panel) {
        focusableElements(panel)[0]?.focus({ preventScroll: true });
      }
    });
  });

  menu.addEventListener("click", (event) => {
    if (event.target.closest("a[href]")) {
      closeMenu();
    }
  });
  document.addEventListener("devlab:search-open", closeMenu);
  mobileQuery.addEventListener("change", (event) => {
    if (!event.matches) closeMenu();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Tab" || !menu.hasAttribute("aria-modal")) {
      return;
    }

    const controls = focusableElements(menu);
    const first = controls[0];
    const last = controls[controls.length - 1];
    const active = document.activeElement;

    if (first && event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (last && !event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  });
})();
