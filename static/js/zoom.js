// Click to enlarge for the theme's Mermaid diagrams. The theme draws each one
// into its stage and marks the figure "ready"; this adds an Enlarge button and
// opens a copy in a dialog that can scroll both ways.
(function () {
  let dialog;

  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.className = 'site-zoom';
    dialog.innerHTML =
      '<div class="site-zoom-bar"><span id="site-zoom-title"></span>' +
      '<button type="button" class="site-zoom-button">Close</button></div>' +
      '<div class="site-zoom-stage" tabindex="0" role="region" aria-labelledby="site-zoom-title"></div>';
    dialog.setAttribute('aria-labelledby', 'site-zoom-title');
    dialog.querySelector('button').addEventListener('click', () => dialog.close());
    // A click on the backdrop lands on the dialog element itself.
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    document.body.appendChild(dialog);
    return dialog;
  }

  function open(title, node, width) {
    const box = ensureDialog();
    const stage = box.querySelector('.site-zoom-stage');
    box.querySelector('#site-zoom-title').textContent = title;
    stage.style.setProperty('--site-zoom-width', `${width}px`);
    stage.replaceChildren(node);
    box.showModal();
    stage.scrollTo(0, 0);
  }

  function setUpDiagram(figure) {
    const svg = figure.querySelector('svg.diagram-svg');
    if (!svg || figure.classList.contains('is-zoomable')) return;
    const title = figure.querySelector('.diagram-label').textContent;
    const show = () => {
      const box = svg.viewBox.baseVal;
      // At least readable size; larger when the window has room for it.
      const fit = Math.min((innerWidth * 0.96 - 48) / box.width, (innerHeight * 0.94 - 110) / box.height);
      open(title, svg.cloneNode(true), Math.round(box.width * Math.min(2.4, Math.max(1.6, fit))));
    };
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'site-zoom-button';
    button.textContent = 'Enlarge';
    button.setAttribute('aria-label', `Enlarge diagram: ${title}`);
    button.setAttribute('aria-haspopup', 'dialog');
    button.addEventListener('click', show);
    figure.querySelector('.diagram-caption').appendChild(button);
    figure.querySelector('.diagram-stage').addEventListener('click', show);
    figure.classList.add('is-zoomable');
  }

  document.querySelectorAll('[data-devlab-diagram]').forEach((figure) => {
    const check = () => {
      if (figure.dataset.diagramState === 'ready') setUpDiagram(figure);
    };
    new MutationObserver(check).observe(figure, { attributes: true, attributeFilter: ['data-diagram-state'] });
    check();
  });
})();
