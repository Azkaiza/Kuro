// Terminales del panel inferior (xterm.js sobre ConPTY).

import { Channel, invoke } from '@tauri-apps/api/core';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { applySettings, rootFor, settings, workspace } from './documents.js';
import { parseSettings } from './settings-helpers.js';
import {
  createLayout, debounce, focusedPane, focusPane, MAX_PANES, removePane, RESIZE_DEBOUNCE, resizeDivider, resolveDefaultProfile, splitPane,
} from './terminal-layout.js';
import { $, bottomTab, confirmAction, el, isDarkTheme, isPanelOpen, openBottomTab, openContextMenu, openPalette, showError, toast, fuzzy } from './ui.js';

// Cada pestaña tiene de uno a tres paneles; cada panel, su xterm y su PTY.
const tabs = [];
let active = null;
let counter = 0;
let opening = 0;
const allPanes = () => tabs.flatMap((tab) => tab.layout.panes);
const activePane = () => (active ? focusedPane(active.layout) : null);

const outputListeners = [];
export const onTerminalOutput = (listener) => outputListeners.push(listener);

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function colors() {
  const dark = isDarkTheme();
  const base = {
    background: css('--bg-paper'),
    foreground: css('--text-code'),
    cursor: css('--text-primary'),
    cursorAccent: css('--bg-paper'),
    selectionBackground: dark ? 'rgba(228,228,231,0.18)' : 'rgba(17,17,17,0.14)',
  };
  // Los amarillos y blancos por defecto no se leen sobre fondo claro.
  return dark
    ? base
    : { ...base, black: '#111111', red: '#B91C1C', green: '#166534', yellow: '#854d0e', blue: '#1d4ed8', magenta: '#7e22ce', cyan: '#0e7490', white: '#475569', brightBlack: '#64748b', brightRed: '#dc2626', brightGreen: '#15803d', brightYellow: '#a16207', brightBlue: '#2563eb', brightMagenta: '#9333ea', brightCyan: '#0891b2', brightWhite: '#1e1e1e' };
}

const shortName = (shell) => (shell === 'powershell' ? 'ps' : shell);
const paneLabel = (pane) => `${shortName(pane.shell)}${pane.exited ? ' · exit' : ''}`;

function barButton(text, title, onClick, className = 'term-chip') {
  const button = el('button', className, text);
  button.type = 'button';
  button.title = title;
  button.setAttribute('aria-label', title);
  button.addEventListener('click', onClick);
  return button;
}

function renderChips() {
  const chips = tabs.map((tab) => {
    const chip = el('span', `term-chip${tab === active ? ' is-current' : ''}`);
    const select = el('button', '', `${tab.number} ${tab.layout.panes.map(paneLabel).join(' | ')}`);
    select.type = 'button';
    select.addEventListener('click', () => activate(tab));
    chip.append(select, barButton('×', `Kill terminal ${tab.number}`, () => closeTab(tab), 'term-chip-close'));
    return chip;
  });
  const add = barButton('+', 'New Terminal (Ctrl+Shift+T)', () => newTerminal().catch(showError));
  const menu = barButton('▾', 'Terminal Profiles', () => openProfileMenu(menu).catch(showError));
  menu.setAttribute('aria-haspopup', 'menu');
  const split = barButton('Split', 'Split Terminal (Ctrl+Shift+5)', () => splitTerminal().catch(showError));
  split.disabled = active !== null && active.layout.panes.length >= MAX_PANES;
  $('terminal-sessions').replaceChildren(...chips, add, menu, split);
}

const isVisible = () => isPanelOpen('bottom') && bottomTab === 'terminal';

function fitPane(pane) {
  if (pane.disposed || !isVisible() || !pane.body.clientHeight || !pane.body.clientWidth) return;
  pane.fit.fit();
}

const fit = () => active?.layout.panes.forEach(fitPane);

/** Reparte el ancho y marca el panel con el foco, sin mover nodos. */
function paintTab(tab) {
  const { panes, sizes, focus } = tab.layout;
  tab.host.classList.toggle('is-split', panes.length > 1);
  panes.forEach((pane, i) => {
    pane.host.style.flex = `${sizes[i]} 1 0`;
    pane.host.classList.toggle('is-focused', i === focus);
  });
}

function divider(tab, index) {
  const node = el('div', 'term-divider');
  node.tabIndex = 0;
  node.setAttribute('role', 'separator');
  node.setAttribute('aria-orientation', 'vertical');
  node.setAttribute('aria-label', 'Resize terminal panes');
  const move = (from, delta) => {
    tab.layout = { ...tab.layout, sizes: resizeDivider(from, index, delta).sizes };
    paintTab(tab);
  };
  node.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    node.setPointerCapture(event.pointerId);
    const from = tab.layout;
    const startX = event.clientX;
    const width = tab.host.clientWidth || 1;
    const drag = (next) => move(from, (next.clientX - startX) / width);
    node.addEventListener('pointermove', drag);
    node.addEventListener('lostpointercapture', () => node.removeEventListener('pointermove', drag), { once: true });
  });
  node.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: -0.05, ArrowRight: 0.05 }[event.key];
    if (!step) return;
    event.preventDefault();
    move(tab.layout, step);
  });
  return node;
}

function layoutTab(tab) {
  tab.host.replaceChildren(...tab.layout.panes.flatMap((pane, i) => (i ? [divider(tab, i - 1), pane.host] : [pane.host])));
  paintTab(tab);
}

function setFocus(pane) {
  const layout = focusPane(pane.tab.layout, pane);
  if (layout === pane.tab.layout) return;
  pane.tab.layout = layout;
  paintTab(pane.tab);
  renderChips();
}

function activate(tab) {
  active = tab;
  for (const other of tabs) other.host.classList.toggle('hidden', other !== tab);
  renderChips();
  requestAnimationFrame(() => {
    if (active !== tab) return;
    fit();
    activePane()?.term.focus();
  });
}

/** Cierra el PTY y suelta todo lo del panel; la pestaña se va con su último panel. */
function closePane(pane) {
  if (pane.disposed) return;
  pane.disposed = true;
  if (!pane.exited && pane.id !== null) invoke('term_close', { id: pane.id }).catch(() => {});
  pane.task?.resolve(1);
  pane.task = null;
  pane.observer.disconnect();
  pane.refit.cancel();
  pane.term.dispose();
  pane.host.remove();

  const tab = pane.tab;
  const layout = removePane(tab.layout, pane);
  if (layout) {
    tab.layout = layout;
    layoutTab(tab);
    renderChips();
    if (tab === active) activePane().term.focus();
    return;
  }
  tab.host.remove();
  tabs.splice(tabs.indexOf(tab), 1);
  if (active === tab) {
    active = null;
    if (tabs.length) activate(tabs.at(-1));
  }
  renderChips();
}

const closeTab = (tab) => [...tab.layout.panes].forEach(closePane);

export function closeActivePane() {
  const pane = activePane();
  if (pane) closePane(pane);
}

export function focusNextPane() {
  if (!active) return;
  const { panes, focus } = active.layout;
  const next = panes[(focus + 1) % panes.length];
  setFocus(next);
  next.term.focus();
}

/* ---------- Perfiles ---------- */
const profileRoot = () => workspace.roots[0]?.path ?? null;
const listProfiles = () => invoke('terminal_list_profiles', { root: profileRoot() });
const declined = new Set();

/**
 * Identificador con el que abrir. Un perfil de `.kuro/settings.json` pide confiar antes;
 * devuelve `null` si el usuario pidió ese perfil y no confía.
 */
async function chooseProfile(choice) {
  if (choice === 'auto') return choice;
  const profiles = await listProfiles();
  const id = choice ?? resolveDefaultProfile(profiles, settings);
  const profile = profiles.find((item) => item.id === id);
  if (!profile || profile.trusted) return id;
  const root = profileRoot();
  if (choice || !declined.has(root)) {
    const yes = await confirmAction(
      'Run a terminal profile from this project?',
      `"${profile.name}" runs ${profile.path} ${profile.args.join(' ')}. Trusting the folder also allows its language servers and debugger. Only allow it for folders you trust: ${root}`,
      'Trust and Run',
      { safe: true },
    );
    if (yes) {
      await invoke('lsp_trust', { root });
      window.dispatchEvent(new Event('kuro:trust'));
      return id;
    }
    declined.add(root);
  }
  return choice ? null : resolveDefaultProfile(profiles.filter((item) => item.trusted), { terminalShell: settings.terminalShell });
}

async function setDefaultProfile(id) {
  const key = 'terminal.defaultProfile';
  const raw = await invoke('read_config', { name: 'settings.json' });
  let user = {};
  try {
    if (raw) user = JSON.parse(raw);
  } catch {
    return toast('INVALID JSON IN SETTINGS');
  }
  await invoke('write_config', { name: 'settings.json', text: JSON.stringify({ ...user, [key]: id }, null, 2) + '\n' });
  const root = profileRoot();
  const project = root
    ? await invoke('read_file', { path: `${root}\\.kuro\\settings.json` }).then((file) => parseSettings(file.text, { project: true }), () => ({})).catch(() => ({}))
    : {};
  if (project[key]) return toast('SAVED · THIS PROJECT OVERRIDES THE DEFAULT PROFILE');
  applySettings({ [key]: id });
  toast(`DEFAULT TERMINAL · ${id.toUpperCase()}`);
}

export async function pickDefaultProfile() {
  const profiles = await listProfiles();
  const current = resolveDefaultProfile(profiles, settings);
  openPalette({
    placeholder: 'Default terminal profile...',
    items: (query) =>
      profiles
        .filter((profile) => fuzzy(profile.name, query) !== null)
        .map((profile) => ({
          group: profile.source.toUpperCase(),
          label: profile.name,
          hint: profile.id === current ? 'current' : '',
          run: () => setDefaultProfile(profile.id).catch(showError),
        })),
  });
}

async function openProfileMenu(anchor) {
  const profiles = await listProfiles();
  const current = resolveDefaultProfile(profiles, settings);
  const box = anchor.getBoundingClientRect();
  openContextMenu(box.left, box.bottom + 4, [
    ...profiles.map((profile) => ({
      label: profile.name,
      hint: [profile.id === current && 'DEFAULT', profile.source === 'project' && 'PROJECT'].filter(Boolean).join(' · '),
      run: () => newTerminal({ choice: profile.id }).catch(showError),
    })),
    { divider: true },
    { label: 'Set Default Profile...', run: () => pickDefaultProfile().catch(showError) },
  ]);
}

function clipboardKeys(term) {
  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown' || !event.ctrlKey || event.altKey) return true;
    const key = event.key.toLowerCase();
    if (key === 'c' && term.hasSelection()) {
      invoke('clipboard_write', { text: term.getSelection() }).catch(showError);
      term.clearSelection();
      event.preventDefault();
      return false;
    }
    // Con false, el navegador pega y xterm recibe el evento de pegado.
    return key !== 'v';
  });
}

function createPane(tab, choice, cwd) {
  const host = el('div', 'term-pane');
  const body = el('div', 'term-host');
  const term = new Terminal({
    fontFamily: "'Source Code Pro', monospace",
    fontSize: settings.fontSize,
    lineHeight: 1.2,
    scrollback: settings.terminalScrollback ?? 50000,
    theme: colors(),
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  const pane = { id: null, tab, choice, cwd, shell: 'shell', term, fit: fitAddon, host, body, exited: false, disposed: false, task: null, tail: '' };
  host.append(body, barButton('×', 'Close Pane', () => closePane(pane), 'term-pane-close'));
  pane.refit = debounce(() => fitPane(pane), RESIZE_DEBOUNCE);
  pane.observer = new ResizeObserver(pane.refit);
  pane.observer.observe(body);
  host.addEventListener('focusin', () => setFocus(pane));
  host.addEventListener('pointerdown', () => setFocus(pane));
  return pane;
}

/** Arranca el PTY de un panel que ya está en el documento. */
async function connect(pane) {
  const { term } = pane;
  const onData = new Channel();
  const decoder = new TextDecoder();
  onData.onmessage = (data) => {
    if (pane.disposed) return;
    const bytes = new Uint8Array(data);
    term.write(bytes);
    if (pane.task) watchTask(pane, decoder.decode(bytes, { stream: true }));
    outputListeners.forEach((listener) => listener());
  };
  const onExit = new Channel();
  onExit.onmessage = (code) => {
    pane.exited = true;
    pane.task?.resolve(code);
    pane.task = null;
    if (pane.disposed) return;
    term.write(`\r\n[process exited with code ${code}]\r\n`);
    renderChips();
  };

  try {
    const opened = await invoke('term_open', {
      cwd: pane.cwd,
      cols: term.cols,
      rows: term.rows,
      onData,
      onExit,
      choice: pane.choice,
      profile: settings.terminalProfile !== false,
      root: profileRoot(),
    });
    // Se cerró mientras arrancaba: que no quede el proceso huérfano.
    if (pane.disposed) {
      await invoke('term_close', { id: opened.id });
      return;
    }
    pane.id = opened.id;
    pane.shell = opened.shell;
  } catch (error) {
    closePane(pane);
    throw error;
  }
  term.onData((data) => {
    if (!pane.exited) invoke('term_write', { id: pane.id, data }).catch(showError);
  });
  term.onResize(({ cols, rows }) => invoke('term_resize', { id: pane.id, cols, rows }).catch(() => {}));
  invoke('term_resize', { id: pane.id, cols: term.cols, rows: term.rows }).catch(() => {});

  pane.body.addEventListener('contextmenu', async (event) => {
    event.preventDefault();
    if (term.hasSelection()) {
      await invoke('clipboard_write', { text: term.getSelection() });
      term.clearSelection();
    } else {
      term.paste(await invoke('clipboard_read'));
    }
  });
  renderChips();
}

/** xterm solo se abre dentro de un nodo ya colocado. */
function mount(pane) {
  pane.term.open(pane.body);
  clipboardKeys(pane.term);
}

export async function newTerminal({ choice, cwd = rootFor() } = {}) {
  opening += 1;
  try {
    const id = await chooseProfile(choice);
    if (id === null) return null;
    const tab = { number: ++counter, host: el('div', 'term-tab'), layout: null };
    const pane = createPane(tab, id, cwd);
    tab.layout = createLayout(pane);
    $('terminal-hosts').append(tab.host);
    layoutTab(tab);
    mount(pane);
    // Se registra antes de abrir el panel para que este no cree otra terminal.
    tabs.push(tab);
    openBottomTab('terminal');
    activate(tab);
    // El panel se abre con una animación: esperar a que tenga su tamaño.
    await new Promise((resolve) => setTimeout(resolve, 280));
    fitPane(pane);
    await connect(pane);
    return pane;
  } finally {
    opening -= 1;
  }
}

/** Panel nuevo a la derecha del que tiene el foco, con su mismo perfil y carpeta. */
export async function splitTerminal() {
  if (!active) return newTerminal();
  const tab = active;
  const source = focusedPane(tab.layout);
  openBottomTab('terminal');
  if (tab.layout.panes.length >= MAX_PANES) return toast(`MAXIMUM ${MAX_PANES} PANES`);
  const pane = createPane(tab, source.choice, source.cwd);
  tab.layout = splitPane(tab.layout, pane);
  layoutTab(tab);
  mount(pane);
  renderChips();
  fitPane(pane);
  pane.term.focus();
  await connect(pane);
  return pane;
}

/** La marca final se escribe en la salida; el eco de la orden no coincide con ella. */
function watchTask(session, chunk) {
  // eslint-disable-next-line no-control-regex
  session.tail = (session.tail + chunk).replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g, '').slice(-600);
  const match = session.tail.match(new RegExp(`\\[task ${session.task.id} exit (-?\\d+)\\]`));
  if (!match) return;
  session.task.resolve(Number(match[1]));
  session.task = null;
}

let taskPane = null;
let taskCounter = 0;
const quote = (text) => `'${text.replaceAll("'", "''")}'`;

/**
 * Ejecuta una orden en la terminal de tareas (reutilizada si está libre) y
 * resuelve con su código de salida.
 */
export async function runInTerminal(command, cwd = rootFor()) {
  let pane = taskPane;
  if (!pane || pane.disposed || pane.exited || pane.task || pane.id === null) {
    pane = await newTerminal({ choice: 'auto', cwd });
    taskPane = pane;
  } else {
    openBottomTab('terminal');
    activate(pane.tab);
    setFocus(pane);
  }
  const id = ++taskCounter;
  const finished = new Promise((resolve) => {
    pane.task = { id, resolve };
  });
  pane.tail = '';
  const move = cwd ? `Set-Location -LiteralPath ${quote(cwd)}; ` : '';
  const report = `$ok = $?; Write-Host "[task ${id} exit $(if ($ok) { 0 } elseif ($LASTEXITCODE) { $LASTEXITCODE } else { 1 })]"`;
  await invoke('term_write', { id: pane.id, data: `${move}$global:LASTEXITCODE = 0; ${command}; ${report}\r` });
  return finished;
}

/** Últimas líneas de la terminal activa, para adjuntarlas al agente. */
export function terminalText(lines = 120) {
  const pane = activePane();
  if (!pane) return '';
  const buffer = pane.term.buffer.active;
  const out = [];
  for (let i = Math.max(0, buffer.length - lines); i < buffer.length; i += 1) out.push(buffer.getLine(i)?.translateToString(true) ?? '');
  return out.join('\n').trim();
}

/** Al mostrar el panel: crea la primera terminal o ajusta la activa. */
export function showTerminal() {
  if (!isPanelOpen('bottom') || bottomTab !== 'terminal') return;
  if (tabs.length) setTimeout(fit, 280);
  else if (!opening) newTerminal().catch(showError);
}

export const dockHeight = () => parseInt(css('--dock-height'), 10) || 220;
export function setDockHeight(value) {
  const height = Math.min(Math.max(Math.round(value), 80), Math.round(window.innerHeight * 0.7));
  document.documentElement.style.setProperty('--dock-height', `${height}px`);
}

export function initTerminal() {
  renderChips();
  window.addEventListener('kuro:settings', () => {
    for (const pane of allPanes()) {
      pane.term.options.fontSize = settings.fontSize;
      pane.term.options.scrollback = settings.terminalScrollback ?? 50000;
    }
    fit();
  });
  new MutationObserver(() => {
    for (const pane of allPanes()) pane.term.options.theme = colors();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  // Borde superior del panel arrastrable para cambiar la altura.
  const handle = $('dock-resize');
  handle.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const startY = event.clientY;
    const startHeight = $('terminal-hosts').clientHeight;
    const move = (next) => setDockHeight(startHeight + startY - next.clientY);
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', () => handle.removeEventListener('pointermove', move), { once: true });
  });
}
