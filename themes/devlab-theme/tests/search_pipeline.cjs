// Exercise the actual Zola-generated index with the vendored browser plugins.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const [output, language, query, expectedTitle, serializedSources] = process.argv.slice(2);
const sources = JSON.parse(serializedSources);
const listeners = new Map();
const scripts = [];
const document = {
  currentScript: { dataset: { searchSources: serializedSources } },
  addEventListener: (type, listener) => listeners.set(type, listener),
  querySelector: () => null,
  createElement: () => ({}),
  head: { appendChild: script => scripts.push(script) },
};
const context = vm.createContext({ console, document });
context.window = context;
vm.runInContext(fs.readFileSync(path.join(output, 'js/search-init.js'), 'utf8'), context);
document.currentScript = null;
assert.equal(scripts.length, 0, 'Search dependencies loaded before interaction');
listeners.get('focusin')({ target: { matches: () => true } });
// Complete each request before the sequential loader advances to its successor.
for (let index = 0; index < scripts.length; index++) scripts[index].onload?.();
assert.deepEqual(scripts.map(script => script.src), sources);
assert(scripts.every(script => script.async === false));
// The UI bundle needs the browser DOM; the preceding scripts suffice to query
// the real index through the exact pipeline requested by the generated page.
assert(new URL(sources.at(-1)).pathname.endsWith('/js/search.js'));
for (const source of sources.slice(0, -1)) {
  const relative = new URL(source).pathname.replace(/^\/prefix\//, '');
  vm.runInContext(fs.readFileSync(path.join(output, relative), 'utf8'), context);
}
const index = context.elasticlunr.Index.load(context.searchIndex);
const titles = index.search(query).map(result => index.documentStore.getDoc(result.ref).title);
assert(titles.includes(expectedTitle), `${language}: no ${expectedTitle} result for ${query}`);
