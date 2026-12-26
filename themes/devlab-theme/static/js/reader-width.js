(function () {
  "use strict";

  var storageKey = "devlab-reader-width";
  var root = document.documentElement;
  var buttons = document.querySelectorAll("[data-reader-width-toggle]");

  if (!root || buttons.length === 0) {
    return;
  }

  function currentWidth() {
    if (root.dataset.readerWidth === "wide") {
      return "wide";
    }
    if (root.dataset.readerWidthDefault === "wide" && root.dataset.readerWidth !== "default") {
      return "wide";
    }
    return "default";
  }

  function applyWidth(width) {
    root.dataset.readerWidth = width;
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute("aria-pressed", String(width === "wide"));
    }
  }

  applyWidth(currentWidth());

  for (var i = 0; i < buttons.length; i++) {
    var button = buttons[i];
    button.hidden = false;
    button.addEventListener("click", function () {
      var nextWidth = currentWidth() === "wide" ? "default" : "wide";
      applyWidth(nextWidth);
      try {
        localStorage.setItem(storageKey, nextWidth);
      } catch (_) {
        // Keep the active in-memory width when persistent storage is unavailable.
      }
    });
  }
})();
