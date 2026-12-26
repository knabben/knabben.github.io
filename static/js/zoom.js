// Click to enlarge, for the theme's Mermaid diagrams and for post images. Adds an
// Enlarge button and opens a copy in a dialog that can scroll both ways. The
// theme draws each diagram into its stage and marks the figure "ready"; images
// get the button only while the page shows them smaller than they are.
(function () {
  let dialog;
  const pt = document.documentElement.lang === 'pt-br';

  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.className = 'site-zoom';
    dialog.innerHTML =
      '<div class="site-zoom-bar"><span id="site-zoom-title"></span>' +
      '<button type="button" class="site-zoom-button">' + (pt ? 'Fechar' : 'Close') + '</button></div>' +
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

  function makeButton(label, show) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'site-zoom-button';
    button.textContent = pt ? 'Ampliar' : 'Enlarge';
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-haspopup', 'dialog');
    button.addEventListener('click', show);
    return button;
  }

  function setUpImage(figure) {
    const img = figure.querySelector('img');
    const caption = figure.querySelector('figcaption');
    if (!img || !caption) return;
    const title = caption.textContent;
    const natural = Number(img.getAttribute('width'));
    const show = () => {
      if (!figure.classList.contains('is-zoomable')) return;
      const copy = new Image();
      copy.src = img.src;
      copy.alt = img.alt;
      open(title, copy, Math.min(natural, Math.max(1600, innerWidth * 0.96 - 48)));
    };
    const button = makeButton(`${pt ? 'Ampliar imagem' : 'Enlarge image'}: ${title}`, show);
    caption.appendChild(button);
    img.addEventListener('click', show);
    const check = () => {
      const smaller = img.clientWidth > 0 && natural > img.clientWidth * 1.15;
      figure.classList.toggle('is-zoomable', smaller);
      button.hidden = !smaller;
    };
    new ResizeObserver(check).observe(img);
    check();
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
    figure.querySelector('.diagram-caption').appendChild(makeButton(`${pt ? 'Ampliar diagrama' : 'Enlarge diagram'}: ${title}`, show));
    figure.querySelector('.diagram-stage').addEventListener('click', show);
    figure.classList.add('is-zoomable');
  }

  document.querySelectorAll('[data-site-figure]').forEach(setUpImage);

  document.querySelectorAll('[data-devlab-diagram]').forEach((figure) => {
    const check = () => {
      if (figure.dataset.diagramState === 'ready') setUpDiagram(figure);
    };
    new MutationObserver(check).observe(figure, { attributes: true, attributeFilter: ['data-diagram-state'] });
    check();
  });
})();
