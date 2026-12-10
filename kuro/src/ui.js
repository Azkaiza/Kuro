// Piezas de interfaz sin estado de documentos: avisos, paneles, menús, diálogos y paleta.

export const $ = (id) => document.getElementById(id);

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

let toastTimer = null;
export function toast(message) {
  $('ui-toast-text').textContent = message;
  $('ui-toast').classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('ui-toast').classList.remove('is-visible'), 2400);
}

export function showError(error) {
  console.error(error);
  toast(String(error?.message ?? error));
}

/* ---------- Indicadores deslizantes ---------- */
function slide(bar, active, indicator) {
  if (!active) {
    indicator.style.width = '0px';
    return;
  }
  indicator.style.width = active.offsetWidth + 'px';
  indicator.style.transform = `translateX(${active.offsetLeft}px)`;
}

export function updateIndicators() {
  const tabs = $('editor-tabs-bar');
  slide(tabs, tabs.querySelector('.editor-tab.is-current'), $('editor-tab-indicator'));
  const bottom = $('bottom-tabs-bar');
  slide(bottom, bottom.querySelector(`[data-bottom-tab="${bottomTab}"]`), $('bottom-tab-indicator'));
  const rail = document.querySelector(`.rail-btn[data-rail-tab="${railTab}"]`);
  if (rail) $('rail-indicator').style.transform = `translateY(${rail.offsetTop + 4}px)`;
  updateModePill();
}

/* ---------- Paneles ---------- */
const PANELS = {
  left: ['left-dock', 'toggle-left-dock'],
  right: ['right-dock', 'toggle-right-dock'],
  bottom: ['bottom-dock', 'toggle-bottom-dock'],
  split: ['split-pane', 'toggle-split-btn'],
};

export const isPanelOpen = (name) => $(PANELS[name][0]).classList.contains('is-open');

const panelListeners = [];
export const onPanelChange = (listener) => panelListeners.push(listener);

export function setPanel(name, force) {
  const [panelId, buttonId] = PANELS[name];
  const open = $(panelId).classList.toggle('is-open', force);
  const button = $(buttonId);
  button.setAttribute('aria-pressed', String(open));
  button.classList.toggle('bg-surface-subtle', open);
  button.classList.toggle('text-on-surface', open);
  button.classList.toggle('text-slate-ink', !open);
  setTimeout(updateIndicators, 260);
  panelListeners.forEach((listener) => listener(name, open));
  return open;
}

export let railTab = 'explorer';
export function openRail(section, { toggle = false } = {}) {
  if (toggle && isPanelOpen('left') && railTab === section) {
    setPanel('left', false);
    return;
  }
  railTab = section;
  setPanel('left', true);
  for (const name of ['explorer', 'git', 'outline', 'diagnostics', 'search']) {
    $('rail-panel-' + name).classList.toggle('hidden', name !== section);
  }
  $('drawer-title').textContent = section === 'search' ? '01. FIND IN PROJECT' : '01. ' + section.toUpperCase();
  document.querySelectorAll('.rail-btn').forEach((button) => {
    const active = button.dataset.railTab === section;
    button.classList.toggle('is-active', active);
    button.classList.toggle('text-on-surface', active);
    button.classList.toggle('text-slate-ink', !active);
  });
  updateIndicators();
  panelListeners.forEach((listener) => listener('left', true));
}

export let bottomTab = 'terminal';
export function openBottomTab(target) {
  bottomTab = target;
  setPanel('bottom', true);
  document.querySelectorAll('.bottom-tab').forEach((tab) => {
    const active = tab.dataset.bottomTab === target;
    tab.classList.toggle('text-on-surface', active);
    tab.classList.toggle('text-slate-ink', !active);
  });
  for (const name of ['terminal', 'debugger', 'problems']) {
    $('bottom-panel-' + name).classList.toggle('hidden', name !== target);
  }
  $('terminal-sessions').classList.toggle('hidden', target !== 'terminal');
  $('debug-controls').classList.toggle('hidden', target !== 'debugger');
  $('debug-controls').classList.toggle('flex', target === 'debugger');
  requestAnimationFrame(updateIndicators);
  panelListeners.forEach((listener) => listener('bottom', true));
}

/* ---------- Tema y modo ---------- */
export const THEMES = ['light', 'washi', 'blueprint', 'eink', 'dark', 'amber-charcoal', 'midnight-nord', 'forest-olive'];
const DARK_THEMES = new Set(['dark', 'amber-charcoal', 'midnight-nord', 'forest-olive']);
export const theme = () => document.documentElement.getAttribute('data-theme') || 'light';
export const isDarkTheme = (value = theme()) => DARK_THEMES.has(value);
export function setTheme(value) {
  const next = THEMES.includes(value) ? value : 'light';
  document.documentElement.setAttribute('data-theme', next);
  $('theme-icon').textContent = isDarkTheme(next) ? 'light_mode' : 'dark_mode';
}

export let agentMode = 'agent';
export function setAgentMode(mode) {
  agentMode = mode;
  updateModePill();
}

function updateModePill() {
  const track = $('mode-switch');
  const active = track.querySelector(`[data-agent-mode="${agentMode}"]`);
  const thumb = $('mode-pill-thumb');
  thumb.style.width = active.offsetWidth + 'px';
  thumb.style.transform = `translateX(${active.offsetLeft - 2}px)`;
  track.querySelectorAll('[data-agent-mode]').forEach((button) => {
    button.classList.toggle('text-on-primary', button === active);
    button.classList.toggle('text-slate-ink', button !== active);
  });
}

/* ---------- Menús desplegables y contextuales ---------- */
export function fillMenu(container, items, close) {
  container.replaceChildren(
    ...items.map((item) => {
      if (item.divider) return el('div', 'my-1 border-t border-hairline-subtle');
      const button = el('button', 'btn-tactile w-full px-3 py-1.5 text-left flex items-center justify-between gap-4 hover:bg-surface-subtle text-on-surface');
      button.type = 'button';
      button.setAttribute('role', 'menuitem');
      button.disabled = Boolean(item.disabled);
      button.append(el('span', 'font-label text-label-sm', item.label));
      if (item.hint) button.append(el('span', 'font-telemetry text-telemetry text-slate-ink', item.hint));
      // Evita que el menú le quite el foco al editor.
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.addEventListener('click', () => {
        close();
        item.run();
      });
      return button;
    }),
  );
}

export function closeContextMenu() {
  $('context-menu').classList.remove('is-open');
}

export function openContextMenu(x, y, items) {
  const menu = $('context-menu');
  fillMenu(menu, items, closeContextMenu);
  menu.classList.add('is-open');
  menu.style.left = Math.min(x, window.innerWidth - menu.offsetWidth - 8) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - menu.offsetHeight - 8) + 'px';
}

/** Mantiene Tab dentro de un modal. */
export function trapFocus(modal) {
  modal.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const focusables = [...modal.querySelectorAll('button, input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(
      (node) => !node.disabled && node.tabIndex >= 0 && node.offsetParent !== null,
    );
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables.at(-1);
    const inside = modal.contains(document.activeElement);
    if (event.shiftKey && (document.activeElement === first || !inside)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !inside)) {
      event.preventDefault();
      first.focus();
    }
  });
}

/* ---------- Diálogos ---------- */
let dialogQueue = Promise.resolve();
let cancelDialog = null;
export const dismissDialog = () => cancelDialog?.();

/** Muestra un diálogo; resuelve con el `value` del botón, el texto escrito, o null. */
export function dialog({ title, message = '', input, secret = false, safe = false, buttons }) {
  const show = () =>
    new Promise((resolve) => {
      const modal = $('dialog-modal');
      const field = $('dialog-input');
      const previousFocus = document.activeElement;
      $('dialog-title').textContent = title;
      $('dialog-message').textContent = message;
      field.classList.toggle('hidden', input === undefined);
      field.type = secret ? 'password' : 'text';
      field.value = input ?? '';


      const finish = (value) => {
        modal.classList.remove('is-open');

        field.onkeydown = null;
        cancelDialog = null;
        previousFocus?.focus?.();
        resolve(value);
      };
      cancelDialog = () => finish(null);

      const choose = (button) => {
        const typed = field.value.trim();
        if (button.value === 'secret') finish(typed);
        else finish(button.value === 'input' ? typed || null : button.value);
        field.value = '';
      };
      $('dialog-actions').replaceChildren(
        ...buttons.map((spec) => {
          const node = el(
            'button',
            spec.primary
              ? 'btn-tactile px-3.5 py-1 rounded-full bg-primary text-on-primary hover:opacity-90 font-label text-label-sm'
              : 'btn-tactile px-3.5 py-1 rounded-full border border-hairline text-slate-ink hover:border-primary hover:text-on-surface font-label text-label-sm',
            spec.label,
          );
          node.type = 'button';
          node.addEventListener('click', () => choose(spec));
          return node;
        }),
      );
      field.onkeydown = (event) => {
        if (event.key !== 'Enter') return;
        // El foco vuelve al editor: sin esto, el mismo Enter insertaría una línea allí.
        event.preventDefault();
        choose(buttons.find((b) => b.primary));
      };
      modal.classList.add('is-open');
      setTimeout(() => {
        // `safe`: el foco queda en Cancel, para que un Enter suelto no conceda permisos.
        if (input === undefined) $('dialog-actions').querySelector(safe ? 'button' : '.bg-primary')?.focus();
        else {
          field.focus();
          field.select();
        }
      }, 40);
    });
  const result = dialogQueue.then(show);
  dialogQueue = result;
  return result;
}

export const askText = (title, value = '', message = '') =>
  dialog({
    title,
    message,
    input: value,
    buttons: [
      { label: 'Cancel', value: null },
      { label: 'OK', value: 'input', primary: true },
    ],
  });

/** Texto oculto (claves). Devuelve '' si se deja vacío y null si se cancela. */
export const askSecret = async (title, message) => {
  const value = await dialog({
    title,
    message,
    input: '',
    secret: true,
    buttons: [
      { label: 'Cancel', value: null },
      { label: 'Save', value: 'secret', primary: true },
    ],
  });
  return value;
};

export const confirmAction = async (title, message, label = 'Confirm', { safe = false } = {}) =>
  (await dialog({
    title,
    message,
    safe,
    buttons: [
      { label: 'Cancel', value: null },
      { label, value: 'yes', primary: true },
    ],
  })) === 'yes';

/* ---------- Paleta (comandos, archivos, símbolos) ---------- */
let source = () => [];
let results = [];
let selected = 0;

export { fuzzy } from './fuzzy.js';

function renderPalette() {
  const list = $('palette-results');
  results = source($('palette-input').value).slice(0, 80);
  selected = Math.min(selected, Math.max(results.length - 1, 0));
  if (!results.length) {
    list.replaceChildren(el('p', 'px-4 py-2 font-body text-body-sm text-slate-ink', 'No results'));
    return;
  }
  list.replaceChildren(
    ...results.map((item, index) => {
      const row = el('button', 'w-full px-4 py-2 text-left hover:bg-surface-subtle flex items-center justify-between gap-3 transition-colors' + (index === selected ? ' is-selected' : ''));
      row.type = 'button';
      const left = el('span', 'flex items-center gap-2.5 min-w-0');
      left.append(el('span', 'font-telemetry text-telemetry text-slate-ink w-12 shrink-0', item.group), el('span', 'font-body text-body-sm text-on-surface truncate', item.label));
      row.append(left, el('span', 'font-telemetry text-telemetry text-slate-ink shrink-0 max-w-[45%] truncate', item.hint ?? ''));
      row.addEventListener('click', () => pick(index));
      return row;
    }),
  );
  list.children[selected]?.scrollIntoView({ block: 'nearest' });
}

function pick(index) {
  const item = results[index];
  if (!item) return;
  closePalette();
  item.run();
}

let paletteReturn = null;
export function openPalette({ placeholder, items }) {
  if (!isPaletteOpen()) paletteReturn = document.activeElement;
  source = items;
  selected = 0;
  $('palette-input').value = '';
  $('palette-input').placeholder = placeholder;
  $('command-palette-modal').classList.add('is-open');
  renderPalette();
  setTimeout(() => $('palette-input').focus(), 40);
}

/** Repinta la paleta cuando llegan resultados que se pidieron en segundo plano. */
export function refreshPalette() {
  if (isPaletteOpen()) renderPalette();
}

export function closePalette() {
  const modal = $('command-palette-modal');
  const wasOpen = modal.classList.contains('is-open');
  const held = modal.contains(document.activeElement);
  modal.classList.remove('is-open');
  if (wasOpen && held) paletteReturn?.focus?.();
}

export const isPaletteOpen = () => $('command-palette-modal').classList.contains('is-open');

export function initPalette() {
  trapFocus($('dialog-modal'));
  trapFocus($('command-palette-modal'));
  trapFocus($('settings-modal'));
  const input = $('palette-input');
  input.addEventListener('input', () => {
    selected = 0;
    renderPalette();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      selected = (selected + step + results.length) % (results.length || 1);
      renderPalette();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      pick(selected);
    }
  });
  $('command-palette-modal').addEventListener('click', (event) => {
    if (event.target.id === 'command-palette-modal') closePalette();
  });
}
