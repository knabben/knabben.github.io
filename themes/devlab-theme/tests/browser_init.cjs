// Exercise initializer behavior without loading the later, interactive UI bundles.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const [output] = process.argv.slice(2);
const themeSource = fs.readFileSync(path.join(output, 'js/theme-init.js'), 'utf8');
const searchSource = fs.readFileSync(path.join(output, 'js/search-init.js'), 'utf8');

function initializeTheme({ defaultMode = 'system', storedMode = null, systemDark = false,
                           storageUnavailable = false, announcementKey, dismissedKey,
                           matchMediaUnavailable = false } = {}) {
  const root = { dataset: {} };
  if (announcementKey !== undefined) root.dataset.announcementKey = announcementKey;
  const context = vm.createContext({
    document: { documentElement: root, currentScript: { dataset: { defaultMode } } },
    localStorage: {
      getItem(key) {
        if (storageUnavailable) throw new Error('Storage unavailable');
        if (key === 'devlab-theme-color-mode') return storedMode;
        if (key === 'devlab-announcement-dismissed') return dismissedKey;
        return null;
      },
    },
    window: matchMediaUnavailable ? {} : { matchMedia: () => ({ matches: systemDark }) },
  });
  vm.runInContext(themeSource, context);
  return root.dataset;
}

for (const mode of ['light', 'dark', 'system']) {
  for (const systemDark of [false, true]) {
    const result = initializeTheme({ defaultMode: mode, systemDark });
    assert.equal(result.themeDefault, mode);
    assert.equal(result.themeMode, mode);
    assert.equal(result.theme, mode === 'system' ? (systemDark ? 'dark' : 'light') : mode);
  }
}
assert.equal(initializeTheme({ defaultMode: 'light', storedMode: 'dark' }).theme, 'dark');
assert.equal(initializeTheme({ defaultMode: 'dark', storedMode: 'light', systemDark: true }).theme, 'light');
const systemOverride = initializeTheme({ defaultMode: 'dark', storedMode: 'system' });
assert.equal(systemOverride.themeMode, 'system');
assert.equal(systemOverride.theme, 'light');
assert.equal(initializeTheme({ defaultMode: 'dark', storedMode: 'invalid' }).theme, 'dark');
assert.equal(initializeTheme({ defaultMode: 'dark', storageUnavailable: true }).theme, 'dark');
assert.equal(initializeTheme({ matchMediaUnavailable: true }).theme, 'light');
assert.equal(initializeTheme({ announcementKey: 'v2', dismissedKey: 'v2' }).announcementDismissed, 'true');
assert.equal(initializeTheme({ announcementKey: 'v2', dismissedKey: 'v1' }).announcementDismissed, undefined);
assert.equal(initializeTheme({ dismissedKey: 'v2' }).announcementDismissed, undefined);
assert.equal(initializeTheme({ announcementKey: 'v2', storageUnavailable: true }).announcementDismissed, undefined);

function initializeSearch() {
  const sources = ['/elasticlunr.min.js', '/stemmer.js', '/language.js', '/index.js', '/search.js'];
  const listeners = new Map();
  const rootListeners = new Map();
  const retryListeners = new Map();
  const appended = [];
  const dispatched = [];
  const readyEvents = [];
  let focused = 0;
  const attributes = {};
  const root = {
    dataset: { searchState: 'idle' },
    contains: element => element === input || element === retry,
    addEventListener: (type, listener) => rootListeners.set(type, listener),
    dispatchEvent(event) {
      readyEvents.push(event.type);
      rootListeners.get(event.type)?.(event);
    },
  };
  const results = { hidden: true, setAttribute: (name, value) => { attributes[name] = value; } };
  const message = {};
  const status = {};
  const retry = { hidden: true, addEventListener: (type, listener) => retryListeners.set(type, listener) };
  const input = {
    value: '',
    addEventListener() {},
    matches: selector => selector === '[data-search-input]',
    setAttribute: (name, value) => { attributes[name] = value; },
    focus() {
      focused++;
      document.activeElement = input;
      fire('focusin', { target: input });
    },
    blur: () => { document.activeElement = null; },
  };
  const elements = {
    '[data-search]': root, '[data-search-input]': input,
    '[data-search-results]': results, '[data-search-list]': { replaceChildren() {} },
    '[data-search-message]': message, '[data-search-status]': status,
    '[data-search-retry]': retry,
  };
  const document = {
    activeElement: null,
    currentScript: { dataset: { searchSources: JSON.stringify(sources) } },
    head: { appendChild: script => appended.push(script) },
    createElement: tag => {
      assert.equal(tag, 'script');
      return { remove() { this.removed = true; } };
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    dispatchEvent: event => dispatched.push(event.type),
    querySelector: selector => elements[selector] || null,
  };
  const fire = (type, event) => (listeners.get(type) || []).forEach(listener => listener(event));
  const context = vm.createContext({ document, setTimeout, Event: class { constructor(type) { this.type = type; } } });
  vm.runInContext(searchSource, context);
  // document.currentScript is only available during the script's execution.
  document.currentScript = null;
  const complete = () => {
    for (const dependency of appended) {
      if (!dependency.removed && !dependency.completed) {
        dependency.completed = true;
        dependency.onload();
      }
    }
  };
  return { sources, appended, dispatched, input, fire, complete, root, results, message, status,
           retry, readyEvents, retryClick: () => retryListeners.get('click')(), focused: () => focused };
}

const focusSearch = initializeSearch();
assert.equal(focusSearch.appended.length, 0, 'Search must remain lazy');
focusSearch.fire('focusin', { target: { matches: () => false } });
focusSearch.fire('keydown', { key: 'k', ctrlKey: true, altKey: true });
focusSearch.fire('keydown', { key: 'k' });
assert.equal(focusSearch.appended.length, 0, 'Unrelated input must not load search');
focusSearch.fire('focusin', { target: focusSearch.input });
assert.equal(focusSearch.appended.length, 1, 'Only the first dependency loads before onload');
assert.equal(focusSearch.root.dataset.searchState, 'loading');
assert.equal(focusSearch.message.textContent, 'Loading search…');
focusSearch.fire('focusin', { target: focusSearch.input });
assert.equal(focusSearch.appended.length, 1, 'Repeated focus must not duplicate an in-flight request');
focusSearch.complete();
assert.deepEqual(focusSearch.appended.map(script => script.src), focusSearch.sources);
assert.equal(focusSearch.root.dataset.searchState, 'ready');
assert.deepEqual(focusSearch.readyEvents, ['devlab:search-ready']);
assert(focusSearch.appended.every(script => script.async === false), 'Dependency execution must stay ordered');
focusSearch.fire('focusin', { target: focusSearch.input });
focusSearch.fire('keydown', { key: 'k', ctrlKey: true, preventDefault() {} });
assert.equal(focusSearch.appended.length, focusSearch.sources.length, 'Dependencies must load only once');

for (const modifier of ['ctrlKey', 'metaKey']) {
  const search = initializeSearch();
  let prevented = false;
  search.fire('keydown', { key: 'K', [modifier]: true, preventDefault: () => { prevented = true; } });
  assert(prevented);
  assert.equal(search.focused(), 1);
  assert.deepEqual(search.dispatched, ['devlab:search-open']);
  search.complete();
  assert.deepEqual(search.appended.map(script => script.src), search.sources);
}

const recovery = initializeSearch();
recovery.fire('focusin', { target: recovery.input });
recovery.appended[0].completed = true;
recovery.appended[0].onload();
assert.equal(recovery.appended.length, 2);
recovery.appended[1].onerror();
assert.equal(recovery.root.dataset.searchState, 'failed');
assert.equal(recovery.retry.hidden, false);
assert.equal(recovery.message.textContent, 'Search is currently unavailable.');
assert.equal(recovery.appended.length, 2, 'A failed dependency stops downstream loading');
recovery.fire('focusin', { target: recovery.input });
assert.equal(recovery.appended.length, 2, 'Retry requires an explicit action');
recovery.retryClick();
recovery.retryClick();
assert.equal(recovery.appended.length, 3, 'Rapid retry clicks share one attempt');
assert.equal(recovery.appended[2].src, recovery.sources[1]);
recovery.complete();
assert.equal(recovery.root.dataset.searchState, 'ready');
assert.equal(recovery.retry.hidden, true);
assert.equal(recovery.appended.filter(script => script.src === recovery.sources[0]).length, 1);
assert.equal(recovery.appended.filter(script => script.src === recovery.sources.at(-1)).length, 1);

// If a downloaded index is unusable, retry dependencies without installing UI
// listeners a second time. The last source is the UI bundle.
recovery.root.dispatchEvent({ type: 'devlab:search-error' });
recovery.retryClick();
recovery.complete();
assert.equal(recovery.root.dataset.searchState, 'ready');
assert.equal(recovery.appended.filter(script => script.src === recovery.sources.at(-1)).length, 1);
