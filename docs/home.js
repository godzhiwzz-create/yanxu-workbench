// Keep previously shared section links pointing to their full articles.
if (document.body.classList.contains('overview-page')) {
  const movedSections = new Map([
    ['#work', 'agents.html'],
    ['#library', 'knowledge.html#obsidian'],
    ['#case', 'case.html#case'],
  ]);
  const target = movedSections.get(location.hash);
  if (target) location.replace(target);
}

const dossierTabs = document.querySelector('.dossier-tabs');
if (dossierTabs) {
  const stages = Array.from(dossierTabs.querySelectorAll('[data-sheet]'), link => ({
    link,
    panel: document.getElementById(link.dataset.sheet),
  }));
  // The links open the full case until the tab controls are ready.
  dossierTabs.setAttribute('role', 'tablist');
  const selectStage = selected => {
    for (const stage of stages) {
      const active = stage === selected;
      stage.link.setAttribute('aria-selected', String(active));
      stage.link.tabIndex = active ? 0 : -1;
      stage.panel.hidden = !active;
    }
  };
  stages.forEach((stage, index) => {
    const {link, panel} = stage;
    link.setAttribute('role', 'tab');
    link.setAttribute('aria-controls', panel.id);
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', link.id);
    panel.tabIndex = 0;
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      selectStage(stage);
    });
    link.addEventListener('keydown', event => {
      const count = stages.length;
      const positions = {
        ArrowLeft: (index + count - 1) % count,
        ArrowRight: (index + 1) % count,
        Home: 0,
        End: count - 1,
        ' ': index,
      };
      if (!Object.hasOwn(positions, event.key)) return;
      event.preventDefault();
      const next = stages[positions[event.key]];
      selectStage(next);
      next.link.focus();
    });
  });
  selectStage(stages[0]);
}

const zoomDialog = document.getElementById('zoom');
const zoomImage = document.getElementById('zoom-img');
let openedFrom;

if (typeof zoomDialog?.showModal === 'function') {
  document.querySelectorAll('[data-zoom]').forEach(link => {
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      openedFrom = link;
      zoomImage.src = link.href;
      zoomImage.alt = link.querySelector('img')?.alt || link.dataset.title;
      document.getElementById('zoom-title').textContent = link.dataset.title;
      document.getElementById('zoom-source').href = link.href;
      zoomDialog.showModal();
      zoomDialog.querySelector('.zoom-scroll').scrollTo(0, 0);
    });
  });
  zoomDialog.addEventListener('click', event => {
    if (event.target !== zoomDialog) return;
    const {left, right, top, bottom} = zoomDialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) zoomDialog.close();
  });
  zoomDialog.addEventListener('close', () => openedFrom?.focus({preventScroll: true}));
}

const copyButton = document.getElementById('copy-prompt');
if (copyButton && navigator.clipboard?.writeText) {
  copyButton.hidden = false;
  copyButton.addEventListener('click', async () => {
    const status = document.getElementById('copy-status');
    try {
      await navigator.clipboard.writeText(document.getElementById('prompt-text').textContent);
      status.textContent = '提问已复制';
      copyButton.textContent = '已复制';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(document.getElementById('prompt-text'));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      status.textContent = '已选中提问，可以手动复制';
      copyButton.textContent = '已选中提问';
    }
  });
}

const contents = document.querySelector('.chapter-jumps');
if (contents) {
  const menu = contents.querySelector('.toc-menu');
  const header = document.querySelector('.site-header');
  const compact = window.matchMedia('(max-width: 940px)');
  const targets = Array.from(contents.querySelectorAll('a[href^="#"]'), link => ({
    link,
    section: document.getElementById(link.hash.slice(1)),
  }));
  contents.classList.add('toc-enhanced');
  const sizeMenu = () => { menu.open = !compact.matches; };
  sizeMenu();
  compact.addEventListener('change', sizeMenu);
  contents.addEventListener('click', event => {
    if (compact.matches && event.target.closest('a')) menu.open = false;
  });
  let active;
  let scheduled = false;
  const syncLocation = () => {
    scheduled = false;
    const threshold = header.offsetHeight + (compact.matches ? contents.querySelector('summary').offsetHeight + 16 : 0) + 24;
    let next = targets[0];
    for (const target of targets) {
      if (target.section.getBoundingClientRect().top > threshold) break;
      next = target;
    }
    if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2) next = targets.at(-1);
    if (active !== next) {
      active?.link.removeAttribute('aria-current');
      next.link.setAttribute('aria-current', 'location');
      active = next;
    }
  };
  const scheduleSync = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(syncLocation);
  };
  new ResizeObserver(() => {
    document.documentElement.style.setProperty('--header-height', header.offsetHeight + 'px');
    scheduleSync();
  }).observe(header);
  document.addEventListener('scroll', scheduleSync, {passive: true});
  window.addEventListener('pageshow', scheduleSync);
  syncLocation();
}
