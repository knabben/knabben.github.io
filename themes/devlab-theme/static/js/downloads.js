(function () {
  var page = document.querySelector('[data-downloads-page]');
  if (!page) {
    return;
  }

  var dropdowns = Array.prototype.slice.call(page.querySelectorAll('details[data-dl-dropdown]'));

  function getVisibleMenuLinks(dropdown) {
    return Array.prototype.slice.call(dropdown.querySelectorAll('a.dl-dropdown-item')).filter(function (link) {
      return !link.closest('[hidden]');
    });
  }

  function closeAllDropdowns(except) {
    dropdowns.forEach(function (dropdown) {
      if (dropdown !== except && dropdown.open) {
        dropdown.open = false;
      }
    });
  }

  function focusMenuLink(dropdown, index) {
    var links = getVisibleMenuLinks(dropdown);
    if (!links.length) {
      return;
    }
    var bounded = ((index % links.length) + links.length) % links.length;
    links[bounded].focus();
  }

  dropdowns.forEach(function (dropdown) {
    dropdown.addEventListener('toggle', function () {
      if (dropdown.open) {
        closeAllDropdowns(dropdown);
      }
    });

    dropdown.addEventListener('keydown', function (event) {
      var summary = dropdown.querySelector('summary');
      var links = getVisibleMenuLinks(dropdown);

      if (event.key === 'ArrowDown') {
        if (document.activeElement === summary) {
          event.preventDefault();
          if (!dropdown.open) {
            dropdown.open = true;
          }
          var activeTab = dropdown.querySelector('[data-arch-tab][aria-selected="true"]');
          if (activeTab) {
            activeTab.focus();
          } else {
            focusMenuLink(dropdown, 0);
          }
          return;
        }
        if (document.activeElement && document.activeElement.hasAttribute('data-arch-tab')) {
          event.preventDefault();
          focusMenuLink(dropdown, 0);
          return;
        }
        var nextIndex = links.indexOf(document.activeElement);
        if (nextIndex !== -1) {
          event.preventDefault();
          focusMenuLink(dropdown, nextIndex + 1);
        }
      } else if (event.key === 'ArrowUp' && dropdown.open) {
        var prevIndex = links.indexOf(document.activeElement);
        if (prevIndex === 0) {
          event.preventDefault();
          var currentArchTab = dropdown.querySelector('[data-arch-tab][aria-selected="true"]');
          if (currentArchTab) {
            currentArchTab.focus();
          } else if (summary) {
            summary.focus();
          }
        } else if (prevIndex > 0) {
          event.preventDefault();
          focusMenuLink(dropdown, prevIndex - 1);
        } else if (document.activeElement && document.activeElement.hasAttribute('data-arch-tab')) {
          event.preventDefault();
          if (summary) summary.focus();
        }
      }
    });
  });

  function closeOutside(event) {
    dropdowns.forEach(function (dropdown) {
      if (dropdown.open && !dropdown.contains(event.target)) {
        dropdown.open = false;
      }
    });
  }

  document.addEventListener('click', closeOutside);
  document.addEventListener('focusin', closeOutside);
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') {
      return;
    }
    dropdowns.forEach(function (dropdown) {
      if (dropdown.open) {
        var contained = dropdown.contains(event.target);
        dropdown.open = false;
        if (contained) {
          var summary = dropdown.querySelector('summary');
          if (summary) summary.focus();
        }
      }
    });
  });

  function getDecodedHash() {
    if (window.location.hash.length <= 1) {
      return '';
    }
    try {
      return decodeURIComponent(window.location.hash.slice(1));
    } catch (_err) {
      return window.location.hash.slice(1);
    }
  }

  function getFragmentDePanel() {
    var target = document.getElementById(getDecodedHash());
    return target ? target.closest('[data-de-panel]') : null;
  }

  function isPlainClick(event) {
    return event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
  }

  var params = new URLSearchParams(window.location.search);
  var requestedDe = params.get('de');
  var requestedArch = params.get('arch');
  var isRtl = document.documentElement.dir === 'rtl';

  function bindTabKeydown(tabs, onSelectIndex, stopProp) {
    tabs.forEach(function (tab, index) {
      tab.addEventListener('keydown', function (event) {
        var next = null;
        if (event.key === ' ' && tab.tagName === 'A') {
          event.preventDefault();
          tab.click();
          return;
        }
        if (event.key === 'ArrowRight') {
          next = (index + (isRtl ? -1 : 1) + tabs.length) % tabs.length;
        } else if (event.key === 'ArrowLeft') {
          next = (index + (isRtl ? 1 : -1) + tabs.length) % tabs.length;
        } else if (event.key === 'Home') {
          next = 0;
        } else if (event.key === 'End') {
          next = tabs.length - 1;
        }
        if (next === null) {
          return;
        }
        event.preventDefault();
        if (stopProp) {
          event.stopPropagation();
        }
        onSelectIndex(next);
      });
    });
  }

  var editionSections = Array.prototype.slice.call(page.querySelectorAll('[data-edition]'));

  function loadEditionPreview(editionSection) {
    var preview = editionSection.querySelector('.dl-edition-media:not([hidden]) > template[data-dl-preview]');
    if (preview) preview.replaceWith(preview.content);
  }

  editionSections.forEach(function (editionSection) {
    var deBar = editionSection.querySelector('[data-dl-de-bar]');
    var mediaWrap = editionSection.querySelector('[data-dl-media-wrap]');
    var mediaFigures = mediaWrap
      ? Array.prototype.slice.call(mediaWrap.querySelectorAll('[data-de-media]'))
      : [];
    var notesWrap = editionSection.querySelector('[data-dl-arch-notes]');
    var deNotes = notesWrap
      ? Array.prototype.slice.call(notesWrap.querySelectorAll('[data-de-note]'))
      : [];
    var deArchNotes = notesWrap
      ? Array.prototype.slice.call(notesWrap.querySelectorAll('[data-de-arch-note]'))
      : [];
    var standaloneArchNotes = notesWrap
      ? Array.prototype.slice.call(notesWrap.querySelectorAll('[data-arch-note]'))
      : [];

    var state = {
      activeDe: null,
      preferredArch: requestedArch || null,
      activeStandaloneArch: null,
      archControllersByDe: {}
    };

    function syncEditionState() {
      if (mediaFigures.length > 0 && state.activeDe !== null) {
        mediaFigures.forEach(function (figure) {
          figure.hidden = figure.getAttribute('data-de-media') !== state.activeDe;
        });
        if (!editionSection.hidden && page.hasAttribute('data-downloads-enhanced')) {
          loadEditionPreview(editionSection);
        }
      }

      if (notesWrap) {
        var hasVisibleNote = false;
        deNotes.forEach(function (note) {
          var active = state.activeDe !== null && note.getAttribute('data-de-note') === state.activeDe;
          note.hidden = !active;
          if (active) hasVisibleNote = true;
        });

        var activeDeArchCtrl = state.activeDe !== null
          ? state.archControllersByDe[state.activeDe]
          : null;
        var activeDeArch = activeDeArchCtrl ? activeDeArchCtrl.getActiveArch() : null;
        var expectedDeArchKey = (state.activeDe !== null && activeDeArch !== null)
          ? state.activeDe + ':' + activeDeArch
          : '';
        deArchNotes.forEach(function (note) {
          var active = expectedDeArchKey !== '' && note.getAttribute('data-de-arch-note') === expectedDeArchKey;
          note.hidden = !active;
          if (active) hasVisibleNote = true;
        });

        standaloneArchNotes.forEach(function (note) {
          var active = state.activeStandaloneArch !== null && note.getAttribute('data-arch-note') === state.activeStandaloneArch;
          note.hidden = !active;
          if (active) hasVisibleNote = true;
        });

        notesWrap.hidden = !hasVisibleNote;
      }
    }

    var archDropdowns = Array.prototype.slice.call(editionSection.querySelectorAll('[data-dl-arch-dropdown]'));
    archDropdowns.forEach(function (dropdown) {
      var bar = dropdown.querySelector('[data-dl-arch-bar]');
      var tabs = Array.prototype.slice.call(dropdown.querySelectorAll('[data-arch-tab]'));
      var panels = Array.prototype.slice.call(dropdown.querySelectorAll('[data-arch-panel]'));
      if (!panels.length) {
        return;
      }

      var parentDe = dropdown.getAttribute('data-dl-parent-de');
      if (!bar || !tabs.length) {
        var soleArch = panels[0].getAttribute('data-arch-panel');
        var soleController = {
          hasArch: function (archId) {
            return archId === soleArch;
          },
          getActiveArch: function () {
            return soleArch;
          },
          selectArch: function () {}
        };
        if (parentDe) {
          state.archControllersByDe[parentDe] = soleController;
        } else {
          state.activeStandaloneArch = soleArch;
        }
        return;
      }

      bar.hidden = false;

      var archIds = tabs.map(function (tab) {
        return tab.getAttribute('data-arch-tab');
      });
      var currentArch = archIds[0];

      function selectArch(archId, moveFocus, rememberPreference) {
        if (archIds.indexOf(archId) === -1) {
          return;
        }
        currentArch = archId;
        if (rememberPreference) {
          state.preferredArch = archId;
        }
        if (!parentDe) {
          state.activeStandaloneArch = archId;
        }

        tabs.forEach(function (tab) {
          var active = tab.getAttribute('data-arch-tab') === archId;
          tab.setAttribute('aria-selected', active ? 'true' : 'false');
          tab.tabIndex = active ? 0 : -1;
          if (active && moveFocus) {
            tab.focus();
          }
        });

        panels.forEach(function (panel) {
          var active = panel.getAttribute('data-arch-panel') === archId;
          panel.hidden = !active;
        });

        syncEditionState();
      }

      var controller = {
        hasArch: function (archId) {
          return archIds.indexOf(archId) !== -1;
        },
        getActiveArch: function () {
          return currentArch;
        },
        selectArch: selectArch
      };

      if (parentDe) {
        state.archControllersByDe[parentDe] = controller;
      }

      var initialArch = archIds[0];
      if (state.preferredArch && controller.hasArch(state.preferredArch)) {
        initialArch = state.preferredArch;
      }
      selectArch(initialArch, false, false);

      tabs.forEach(function (tab) {
        tab.addEventListener('click', function (event) {
          event.stopPropagation();
          selectArch(tab.getAttribute('data-arch-tab'), false, true);
        });
      });

      bindTabKeydown(tabs, function (next) {
        selectArch(tabs[next].getAttribute('data-arch-tab'), true, true);
      }, true);
    });

    var dePanelsWrap = editionSection.querySelector('[data-dl-de-panels]');
    var dePanels = dePanelsWrap
      ? Array.prototype.slice.call(dePanelsWrap.querySelectorAll('[data-de-panel]'))
      : [];

    if (deBar) {
      var deTabs = Array.prototype.slice.call(deBar.querySelectorAll('[data-de-tab]'));
      if (deTabs.length && dePanels.length) {
        deBar.setAttribute('role', 'tablist');
        deTabs.forEach(function (tab) { tab.setAttribute('role', 'tab'); });
        dePanels.forEach(function (panel) { panel.setAttribute('role', 'tabpanel'); });

        var deIds = deTabs.map(function (tab) {
          return tab.getAttribute('data-de-tab');
        });

        var selectDe = function (deId, moveFocus) {
          if (deIds.indexOf(deId) === -1) {
            return;
          }
          state.activeDe = deId;

          deTabs.forEach(function (tab) {
            var active = tab.getAttribute('data-de-tab') === deId;
            tab.setAttribute('aria-selected', active ? 'true' : 'false');
            tab.tabIndex = active ? 0 : -1;
            if (active && moveFocus) {
              tab.focus();
            }
          });

          dePanels.forEach(function (panel) {
            var active = panel.getAttribute('data-de-panel') === deId;
            panel.hidden = !active;
            if (!active) {
              panel.querySelectorAll('details[data-dl-dropdown]').forEach(function (dropdown) {
                if (dropdown.open) {
                  dropdown.open = false;
                }
              });
            }
          });

          var deArchCtrl = state.archControllersByDe[deId];
          if (deArchCtrl && state.preferredArch && deArchCtrl.hasArch(state.preferredArch)) {
            deArchCtrl.selectArch(state.preferredArch, false, false);
          }

          syncEditionState();
        };

        var initialDe = deIds[0];
        var fragmentPanel = getFragmentDePanel();
        if (dePanels.indexOf(fragmentPanel) !== -1) {
          initialDe = fragmentPanel.getAttribute('data-de-panel');
        } else if (requestedDe && deIds.indexOf(requestedDe) !== -1) {
          initialDe = requestedDe;
        }
        selectDe(initialDe, false);

        deTabs.forEach(function (tab) {
          tab.addEventListener('click', function (event) {
            if (!isPlainClick(event)) return;
            event.preventDefault();
            selectDe(tab.getAttribute('data-de-tab'), false);
          });
        });

        bindTabKeydown(deTabs, function (next) {
          selectDe(deTabs[next].getAttribute('data-de-tab'), true);
        }, false);
      }
    } else if (dePanels.length === 1) {
      state.activeDe = dePanels[0].getAttribute('data-de-panel');
    }

    syncEditionState();
  });

  var editionSwitcher = page.querySelector('[data-dl-edition-switcher]');
  var editionTabs = editionSwitcher
    ? Array.prototype.slice.call(editionSwitcher.querySelectorAll('[data-edition-tab]'))
    : [];
  var editionIds = editionSections.map(function (section) {
    return section.getAttribute('data-edition');
  });

  function selectEdition(editionId, options) {
    var opts = options || {};
    if (editionIds.indexOf(editionId) === -1) {
      return;
    }

    editionTabs.forEach(function (tab) {
      var active = tab.getAttribute('data-edition-tab') === editionId;
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
      tab.tabIndex = active ? 0 : -1;
      if (active && opts.moveFocus) {
        tab.focus();
      }
    });

    editionSections.forEach(function (section) {
      var active = section.getAttribute('data-edition') === editionId;
      section.hidden = !active;
      if (active) {
        loadEditionPreview(section);
      } else {
        section.querySelectorAll('details[data-dl-dropdown]').forEach(function (dropdown) {
          if (dropdown.open) {
            dropdown.open = false;
          }
        });
      }
    });

    if (opts.updateHash) {
      try {
        var nextUrl = new URL(window.location.href);
        nextUrl.searchParams.delete('edition');
        nextUrl.hash = editionId;
        if (nextUrl.href !== window.location.href) {
          window.history.pushState(null, '', nextUrl.href);
        }
      } catch (_err) {
        // Ignore history restriction on custom schemes.
      }
    }
  }

  if (editionSwitcher && editionTabs.length > 1 && editionSections.length > 1) {
    var editionBar = editionSwitcher.querySelector('.dl-edition-bar');
    editionBar.setAttribute('role', 'tablist');
    editionBar.setAttribute('aria-label', editionSwitcher.getAttribute('aria-label'));
    editionTabs.forEach(function (tab) { tab.setAttribute('role', 'tab'); });
    editionSections.forEach(function (section) {
      section.setAttribute('role', 'tabpanel');
      section.setAttribute('aria-labelledby', 'dl-edition-tab-' + section.getAttribute('data-edition'));
    });

    editionTabs.forEach(function (tab) {
      tab.addEventListener('click', function (event) {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        selectEdition(tab.getAttribute('data-edition-tab'), { moveFocus: false, updateHash: true });
      });
    });

    bindTabKeydown(editionTabs, function (next) {
      selectEdition(editionTabs[next].getAttribute('data-edition-tab'), { moveFocus: true, updateHash: true });
    }, false);
  }

  function restoreEdition() {
    var currentHash = getDecodedHash();
    if (editionIds.indexOf(currentHash) !== -1) {
      selectEdition(currentHash);
      return;
    }
    var fragmentPanel = getFragmentDePanel();
    var fragmentEdition = fragmentPanel && fragmentPanel.closest('[data-edition]');
    var selected = fragmentEdition
      ? fragmentEdition.getAttribute('data-edition')
      : new URLSearchParams(window.location.search).get('edition');
    selectEdition(editionIds.indexOf(selected) === -1 ? editionIds[0] : selected);
  }

  restoreEdition();
  page.setAttribute('data-downloads-enhanced', 'true');
  window.addEventListener('hashchange', restoreEdition);
  window.addEventListener('popstate', restoreEdition);
  window.addEventListener('beforeprint', function () {
    editionSections.forEach(loadEditionPreview);
  });
})();
