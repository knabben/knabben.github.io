// Preselect the first search result, so Enter opens it straight away. The
// theme's search has no option for this, so each time it draws a new list with
// nothing selected, send it the same Down key press a visitor would.
(function () {
  const input = document.querySelector('[data-search-input]');
  const list = document.querySelector('[data-search-list]');
  if (!input || !list) return;
  new MutationObserver(() => {
    if (list.querySelector('.site-search-result') && !list.querySelector('.is-active')) {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    }
  }).observe(list, { childList: true });
})();
