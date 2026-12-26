// Neutral style for terminal output. Blocks marked ```text are labelled
// "Terminal" when they contain a prompt, "Output" when they do not, and "Config"
// when they have a file name. Typed commands stand out; output stays grey.
// Logs with very long lines wrap, and very tall blocks start folded.
(function () {
  const PROMPT = /^\s*(\$ |❯|> |PS [A-Z]:\\|[\w.-]+@[\w.-]+:?[^ ]*[$#] |[\w~][\w~/.-]*\$ |bash-[\d.]+# |virsh # |#\s+(ip|crictl|tshark|curl|kubectl|nsenter|ipset)\b|r[12]> )/;
  const COMMAND = /^\s*(sudo |kubectl |istioctl |RUST_LOG=)/;
  const LONG_LINE = 240;
  const pt = document.documentElement.lang === 'pt-br';
  const FOLD_AT = 34;
  const FOLD_AT_CODE = 70;

  document.querySelectorAll('.content .code-block').forEach((block) => {
    const pre = block.querySelector('pre');
    const label = block.querySelector('.code-block-language');
    const lines = [...pre.querySelectorAll('.giallo-l')];
    const plain = block.dataset.language === 'plain';

    if (plain && block.dataset.name) {
      label.textContent = 'Config';
      block.classList.add('is-output');
    } else if (plain) {
      let commands = 0;
      let continues = false;
      lines.forEach((line, index) => {
        const text = line.textContent;
        if (continues || PROMPT.test(text) || (index === 0 && COMMAND.test(text))) {
          line.classList.add('is-command');
          commands += 1;
          continues = text.trimEnd().endsWith('\\');
        }
      });
      label.textContent = commands ? 'Terminal' : pt ? 'Saída' : 'Output';
      block.classList.add('is-output');
    }

    if (lines.some((line) => line.textContent.trimEnd().length > LONG_LINE)) block.classList.add('is-wrapped');

    if (lines.length > (plain ? FOLD_AT : FOLD_AT_CODE)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'site-unfold';
      const update = (folded) => {
        block.classList.toggle('is-folded', folded);
        button.setAttribute('aria-expanded', String(!folded));
        button.textContent = folded
          ? pt ? `Mostrar as ${lines.length} linhas` : `Show all ${lines.length} lines`
          : pt ? 'Mostrar menos' : 'Show less';
      };
      button.addEventListener('click', () => {
        const fold = !block.classList.contains('is-folded');
        update(fold);
        if (fold) block.scrollIntoView({ block: 'nearest' });
      });
      block.appendChild(button);
      update(true);
    }
  });
})();
