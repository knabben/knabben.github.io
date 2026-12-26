(function () {
  var storageKey = "devlab-theme-color-mode";
  var announcementStorageKey = "devlab-announcement-dismissed";
  var root = document.documentElement;
  var script = document.currentScript;
  var defaultMode = (script && script.dataset.defaultMode) || "system";

  function isValidMode(mode) {
    return mode === "light" || mode === "dark" || mode === "system";
  }

  function getSystemTheme() {
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  function resolveTheme(mode) {
    return mode === "system" ? getSystemTheme() : mode;
  }

  function getStoredMode() {
    try {
      return localStorage.getItem(storageKey);
    } catch (_) {
      return null;
    }
  }

  if (!isValidMode(defaultMode)) {
    defaultMode = "system";
  }

  var storedMode = getStoredMode();
  var mode = isValidMode(storedMode) ? storedMode : defaultMode;

  root.dataset.themeDefault = defaultMode;
  root.dataset.themeMode = mode;
  root.dataset.theme = resolveTheme(mode);

  if (root.dataset.announcementKey) {
    try {
      if (localStorage.getItem(announcementStorageKey) === root.dataset.announcementKey) {
        root.dataset.announcementDismissed = "true";
      }
    } catch (_) {
      // Keep the announcement visible when persistent storage is unavailable.
    }
  }

  if (root.dataset.readerWidthDefault) {
    try {
      var storedReaderWidth = localStorage.getItem("devlab-reader-width");
      if (storedReaderWidth === "default" || storedReaderWidth === "wide") {
        root.dataset.readerWidth = storedReaderWidth;
      }
    } catch (_) {
      // Keep the configured default width when storage is unavailable.
    }
  }

  // Resolve the initial selection as the parser finishes the stage, before
  // exposing a preview to the browser or waiting for the controls to initialize.
  if (script && script.dataset.prepareDownloads !== undefined) {
    root.dataset.downloadsPreparing = '';
    const prepareDownloads = new MutationObserver(() => {
      const stageEnd = document.querySelector('[data-dl-stage-end]');
      if (!stageEnd) return;
      prepareDownloads.disconnect();

      const page = stageEnd.closest('[data-downloads-page]');
      const prepareSelection = () => {
        if (!page.hasAttribute('data-downloads-enhanced')) prepareDownloadSelection(page);
      };
      prepareSelection();
      window.addEventListener('hashchange', prepareSelection);
      delete root.dataset.downloadsPreparing;
    });
    prepareDownloads.observe(root, { childList: true, subtree: true });
    document.addEventListener('DOMContentLoaded', () => {
      prepareDownloads.disconnect();
      delete root.dataset.downloadsPreparing;
    }, { once: true });
  }

  function prepareDownloadSelection(page) {
    const params = new URLSearchParams(location.search);
    const editions = Array.from(page.querySelectorAll('[data-edition]'));
    let hash = location.hash.slice(1);
    try { hash = decodeURIComponent(hash); } catch (_) { /* Use the literal fragment. */ }
    const fragmentPanel = document.getElementById(hash)?.closest('[data-de-panel]');
    const section = editions.find(edition => edition.dataset.edition === hash) ||
      fragmentPanel?.closest('[data-edition]') ||
      editions.find(edition => edition.dataset.edition === params.get('edition')) ||
      editions[0];
    if (!section) return;

    editions.forEach(edition => edition.toggleAttribute('data-dl-initial-edition', edition === section));
    const panels = Array.from(section.querySelectorAll('[data-de-panel]'));
    const dePanel = panels.find(panel => panel === fragmentPanel) ||
      panels.find(panel => panel.dataset.dePanel === params.get('de')) || panels[0];
    const archPanels = Array.from((dePanel || section).querySelectorAll('[data-arch-panel]'));
    const archPanel = archPanels.find(panel => panel.dataset.archPanel === params.get('arch')) || archPanels[0];
    const de = dePanel?.dataset.dePanel;
    const arch = archPanel?.dataset.archPanel;
    panels.forEach(panel => panel.toggleAttribute('data-dl-initial-de', panel === dePanel));
    section.querySelectorAll('[data-de-media]').forEach(figure => {
      figure.toggleAttribute('data-dl-initial-media', figure.dataset.deMedia === de);
    });
    section.querySelectorAll('.dl-arch-hint').forEach(note => {
      const selected = note.hasAttribute('data-de-note') ? note.dataset.deNote === de
        : note.hasAttribute('data-de-arch-note') ? note.dataset.deArchNote === de + ':' + arch
        : note.dataset.archNote === arch;
      note.toggleAttribute('data-dl-initial-note', selected);
    });
    page.dataset.dlPrepared = '';
    const figure = section.querySelector('[data-dl-initial-media], .dl-edition-media:not([data-de-media])');
    const preview = figure?.querySelector('template[data-dl-preview]');
    preview?.replaceWith(preview.content);
  }

  // Restore previously opened branches as the parser inserts them. The
  // active branch already has its initial open state in the generated HTML.
  if (script && script.dataset.restoreDocsNav !== undefined) {
    var docsState;
    try {
      docsState = JSON.parse(localStorage.getItem("devlab-docs-nav-state-v1"));
    } catch (_) {
      // Native disclosures still work when storage is unavailable.
    }

    if (docsState && Object.values(docsState).includes(true)) {
      var selector = "[data-docs-nav-disclosure]";
      var restoreOpen = function (disclosure) {
        var group = disclosure.parentElement;
        if (group && docsState[group.dataset.docsNavGroup] === true) {
          disclosure.open = true;
        }
      };
      var observer = new MutationObserver(function (records) {
        records.forEach(function (record) {
          record.addedNodes.forEach(function (node) {
            if (node.nodeType !== 1) return;
            if (node.matches(selector)) restoreOpen(node);
            node.querySelectorAll(selector).forEach(restoreOpen);
          });
        });
      });

      observer.observe(root, { childList: true, subtree: true });
      document.addEventListener("DOMContentLoaded", function () {
        observer.disconnect();
      }, { once: true });
    }
  }
})();
