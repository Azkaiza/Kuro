// Arranque: conecta la interfaz, los atajos y la sesión.

import 'material-symbols/outlined.css';
import '@fontsource/inter/300.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/source-code-pro/400.css';
import '@fontsource/source-code-pro/500.css';
import './styles.css';

import { invoke } from '@tauri-apps/api/core';
import { EditorView } from '@codemirror/view';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { app, commandPalette, commands, loadKeymap, loadSettings, menuItems, run, setZoom, toggleTheme } from './commands.js';
import { agentState, initAgent, refreshProjectContext, restoreAgent } from './agent.js';
import { closeSettingsModal, isSettingsModalOpen, openSettingsModal } from './settings-modal.js';
import { initDebug, reportDebugError, syncBreakpoints } from './debug.js';
import { closeDiff, isDiffOpen } from './diff-view.js';
import * as docs from './documents.js';
import { initInlineAi } from './inline-ai.js';
import { initLsp, onServerReady, scheduleSync } from './lsp.js';
import { initGit, onGitChange, refreshGit } from './git.js';
import { initMusicOrb } from './music-orb.js';
import { initExtras } from './extras.js';
import { initLinters } from './linters.js';
import { initHtmlPreview, previewAssets, previewFilesChanged } from './html-preview-view.js';
import { dockHeight, initTerminal, onTerminalOutput, setDockHeight, showTerminal } from './terminal.js';
import { addRoot, decorateTree, expandedDirs, initSearch, onTreeRendered, onWorkspaceChange, renderOutline, renderTree, treeBackgroundMenu } from './explorer.js';
import * as ui from './ui.js';

const { $ } = ui;

/* ---------- Menús superiores ---------- */
let openMenuKey = null;

function closeMenus() {
  $('menu-dropdown').classList.remove('is-open');
  document.querySelectorAll('.menu-btn').forEach((b) => b.classList.remove('bg-surface-subtle', 'text-on-surface'));
  openMenuKey = null;
}

function openMenu(button) {
  closeMenus();
  const dropdown = $('menu-dropdown');
  openMenuKey = button.dataset.menuTrigger;
  ui.fillMenu(dropdown, menuItems(openMenuKey), closeMenus);
  const rect = button.getBoundingClientRect();
  dropdown.style.left = rect.left + 'px';
  dropdown.style.top = rect.bottom + 4 + 'px';
  dropdown.classList.add('is-open');
  button.classList.add('bg-surface-subtle', 'text-on-surface');
}

function initMenus() {
  document.querySelectorAll('[data-menu-trigger]').forEach((button) => {
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      if (openMenuKey === button.dataset.menuTrigger) closeMenus();
      else openMenu(button);
    });
    button.addEventListener('mouseenter', () => {
      if (openMenuKey && openMenuKey !== button.dataset.menuTrigger) openMenu(button);
    });
  });
}

/* ---------- Atajos ---------- */
function chordOf(event) {
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'Dead'].includes(event.key)) return null;
  const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
  const isLetter = key.length === 1 && key.toLowerCase() !== key;
  let chord = '';
  if (event.ctrlKey || event.metaKey) chord += 'Ctrl-';
  if (event.altKey) chord += 'Alt-';
  // En signos el Shift depende de la distribución del teclado (en español "/" es Shift+7).
  if (event.shiftKey && (isLetter || event.key.length > 1)) chord += 'Shift-';
  return chord + key;
}

const TERMINAL_CHORDS = /^(Ctrl-%|Ctrl-Shift-.+|Ctrl-Alt-.+|Alt-Shift-T|Ctrl-J|Ctrl-Ñ|Ctrl-Tab|F11|Ctrl-[+=0-]|Ctrl--)$/;
let pendingChord = null;
let pendingTimer = null;

function findCommand(chord) {
  return [...commands.values()].find((c) => c.keys.includes(chord));
}

function onKeyDown(event) {
  if (event.key === 'Escape') {
    pendingChord = null;
    // Con un cuadro abierto encima de las diferencias, Escape cierra solo el cuadro.
    if (!$('dialog-modal').classList.contains('is-open')) closeDiff();
    ui.dismissDialog();
    ui.closePalette();
    ui.closeContextMenu();
    closeMenus();
    closeSettingsModal();
    $('model-dropdown').classList.remove('is-open');
    $('file-mention-popover').classList.remove('is-open');
    return;
  }
  if ($('dialog-modal').classList.contains('is-open') || ui.isPaletteOpen() || isSettingsModalOpen() || isDiffOpen()) return;
  const chord = chordOf(event);
  if (!chord) return;
  // AltGr llega como Ctrl+Alt: no robar caracteres como { } [ ] @.
  if (event.getModifierState('AltGraph') && !/-[A-Z,]$/.test(chord)) return;

  if (event.target.closest?.('.xterm') && !TERMINAL_CHORDS.test(chord)) return;

  const stop = () => {
    event.preventDefault();
    event.stopPropagation();
  };

  if (pendingChord) {
    clearTimeout(pendingTimer);
    const command = findCommand(`${pendingChord} ${chord}`) ?? findCommand(`${pendingChord} ${chord.replace('Ctrl-', '')}`);
    pendingChord = null;
    $('status-message').textContent = 'IDLE';
    stop();
    if (command) run(command.id);
    return;
  }
  if ([...commands.values()].some((c) => c.keys.some((k) => k.startsWith(chord + ' ')))) {
    pendingChord = chord;
    $('status-message').textContent = `${chord.replaceAll('-', '+')} · WAITING FOR SECOND KEY`;
    pendingTimer = setTimeout(() => {
      pendingChord = null;
      $('status-message').textContent = 'IDLE';
    }, 3000);
    stop();
    return;
  }
  const command = findCommand(chord);
  if (command) {
    closeMenus();
    stop();
    run(command.id);
  }
}

// Atajos del navegador que recargarían la app (se perderían los cambios) o abrirían paneles de Edge.
const BROWSER_CHORDS = new Set(['F3', 'F5', 'F7', 'Ctrl-F5', 'Ctrl-R', 'Ctrl-Shift-R', 'Ctrl-G', 'Ctrl-U', 'Ctrl-H', 'Ctrl-P', 'Ctrl-S', 'Ctrl-F', 'Ctrl-J']);

function initKeys() {
  window.addEventListener('keydown', onKeyDown, true);
  // En fase de burbuja, para no impedir que el editor use esas mismas teclas.
  window.addEventListener('keydown', (event) => {
    if (BROWSER_CHORDS.has(chordOf(event))) event.preventDefault();
  });
  window.addEventListener('contextmenu', (event) => {
    if (openEditorMenu(event)) return;
    if (!event.target.closest('input, textarea, .cm-content')) event.preventDefault();
  });
}

/** Menú del editor: sustituye al del navegador en los dos paneles de código. */
function openEditorMenu(event) {
  const host = event.target.closest('#editor-primary .cm-content, #editor-split .cm-content');
  if (!host) return false;
  event.preventDefault();
  const view = EditorView.findFromDOM(host);
  const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
  // Fuera de la selección, el clic derecho mueve el cursor a donde se pulsa.
  if (position !== null && !view.state.selection.ranges.some((r) => position >= r.from && position <= r.to && !r.empty)) {
    view.dispatch({ selection: { anchor: position } });
  }
  view.focus();
  const ids = ['go.definition', 'go.peek', 'go.references', 'edit.rename', '-', 'edit.cut', 'edit.copy', 'edit.paste'];
  ui.openContextMenu(event.clientX, event.clientY, ids.map((id) => (id === '-' ? { divider: true } : { label: commands.get(id).label, run: () => run(id) })));
  return true;
}

/* ---------- Botones fijos ---------- */
function initControls() {
  $('toggle-theme-btn').addEventListener('click', toggleTheme);
  $('toggle-left-dock').addEventListener('click', () => ui.setPanel('left'));
  $('toggle-right-dock').addEventListener('click', () => ui.setPanel('right'));
  $('toggle-bottom-dock').addEventListener('click', () => ui.setPanel('bottom'));
  $('toggle-split-btn').addEventListener('click', () => docs.toggleSplit());
  $('close-drawer-btn').addEventListener('click', () => ui.setPanel('left', false));
  $('rail-terminal-btn').addEventListener('click', () => ui.setPanel('bottom'));
  $('open-palette-btn').addEventListener('click', commandPalette);
  $('win-min').addEventListener('click', () => run('window.minimize'));
  $('win-max').addEventListener('click', () => run('window.zoom'));
  $('win-close').addEventListener('click', () => run('file.closeWindow'));
  document.querySelectorAll('[data-rail-tab]').forEach((button) => {
    button.addEventListener('click', () => ui.openRail(button.dataset.railTab, { toggle: true }));
  });
  document.querySelectorAll('.bottom-tab').forEach((button) => {
    button.addEventListener('click', () => ui.openBottomTab(button.dataset.bottomTab));
  });
  $('file-tree').parentElement.addEventListener('contextmenu', treeBackgroundMenu);

  const leftResizer = $('left-dock-resizer');
  const leftDock = $('left-dock');
  if (leftResizer && leftDock) {
    leftResizer.addEventListener('dblclick', () => {
      applyLeftWidth(null);
      ui.updateIndicators();
    });
    leftResizer.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      leftResizer.setPointerCapture(event.pointerId);
      leftResizer.classList.add('is-dragging');
      leftDock.classList.add('is-resizing');
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      const railWidth = 42;
      const onMove = (ev) => {
        const maxW = Math.max(260, Math.round(window.innerWidth * 0.48));
        const w = Math.max(180, Math.min(maxW, ev.clientX - railWidth));
        applyLeftWidth(w, false);
      };
      const onUp = () => {
        leftResizer.classList.remove('is-dragging');
        leftDock.classList.remove('is-resizing');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        leftResizer.removeEventListener('pointermove', onMove);
        leftResizer.removeEventListener('pointerup', onUp);
        leftResizer.removeEventListener('pointercancel', onUp);
        persist();
        ui.updateIndicators();
      };
      leftResizer.addEventListener('pointermove', onMove);
      leftResizer.addEventListener('pointerup', onUp);
      leftResizer.addEventListener('pointercancel', onUp);
    });
  }

  document.addEventListener('click', (event) => {
    const command = event.target.closest('[data-command]');
    if (command) run(command.dataset.command);
    if (!event.target.closest('#menu-dropdown, [data-menu-trigger]')) closeMenus();
    if (!event.target.closest('#context-menu')) ui.closeContextMenu();
    if (!event.target.closest('#model-dropdown, #model-selector-btn')) $('model-dropdown').classList.remove('is-open');
    if (!event.target.closest('#file-mention-popover, #btn-attach-file')) $('file-mention-popover').classList.remove('is-open');
  });
  window.addEventListener('resize', ui.updateIndicators);
}

/* ---------- Sesión ---------- */
let isSecondaryWindow = false;
let restoring = true;
let saveTimer = null;

let leftWidth = null;
function applyLeftWidth(px, save = true) {
  leftWidth = px;
  const dock = $('left-dock');
  if (!dock) return;
  if (px === null) dock.style.removeProperty('--left-panel-width');
  else dock.style.setProperty('--left-panel-width', `${Math.round(px)}px`);
  if (save) persist();
}

function sessionSnapshot(options) {
  return JSON.stringify({
    roots: docs.workspace.roots.map((r) => r.path),
    tabs: docs.sessionTabs(options),
    active: docs.currentDoc()?.path ?? null,
    theme: ui.theme(),
    zoom: app.zoom,
    dockHeight: dockHeight(),
    leftWidth,
    agent: agentState(),
    panels: { left: ui.isPanelOpen('left'), right: ui.isPanelOpen('right'), bottom: ui.isPanelOpen('bottom') },
  });
}

async function persistNow(options) {
  clearTimeout(saveTimer);
  if (restoring || isSecondaryWindow) return;
  await invoke('save_state', { json: sessionSnapshot(options) });
}

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => persistNow().catch(ui.showError), 600);
}

async function restoreSession() {
  isSecondaryWindow = await invoke('is_new_window');
  let session = {};
  try {
    session = JSON.parse((await invoke('load_state')) ?? '{}');
  } catch (error) {
    console.error(error);
  }
  ui.setTheme(session.theme);
  if (session.dockHeight) setDockHeight(session.dockHeight);
  if (typeof session.leftWidth === 'number' && session.leftWidth >= 180) applyLeftWidth(session.leftWidth, false);
  restoreAgent(session.agent);
  if (session.zoom && session.zoom !== 1) await setZoom(session.zoom);
  const panels = { left: true, right: true, bottom: false, ...session.panels };
  for (const [name, open] of Object.entries(panels)) ui.setPanel(name, open);
  if (isSecondaryWindow) return;

  const missing = [];
  const reopen = async (path) => {
    try {
      return await invoke('reopen', { path });
    } catch {
      missing.push(path);
      return null;
    }
  };
  for (const path of session.roots ?? []) {
    const found = await reopen(path);
    if (found) await addRoot(found.path);
  }
  let recovered = 0;
  const load = async (tab) => {
    if (!(await reopen(tab.path))) return null;
    try {
      return await invoke('read_file', { path: tab.path });
    } catch (error) {
      ui.showError(error);
      return null;
    }
  };
  const place = (tab, data) => {
    if (!data) return;
    const doc = docs.addTab(tab.path, data);
    if (tab.pinned) docs.setPinned(doc.id, true);
    if (docs.restoreUnsaved(tab.path, tab.unsaved, tab.base)) recovered += 1;
    docs.restoreBreakpoints(tab.path, tab.breakpoints);
    docs.restoreCursor(tab.path, tab.cursor ?? 0);
    return doc;
  };
  const tabs = session.tabs ?? [];
  // Primero se pinta la pestaña activa; el resto se lee de cuatro en cuatro.
  const first = tabs.find((tab) => tab.path === session.active) ?? tabs[0];
  if (first) {
    const doc = place(first, await load(first));
    if (doc) docs.show(doc.id);
  }
  const rest = tabs.filter((tab) => tab !== first);
  for (let i = 0; i < rest.length; i += 4) {
    const group = rest.slice(i, i + 4);
    const loaded = await Promise.all(group.map(load));
    group.forEach((tab, index) => place(tab, loaded[index]));
  }
  docs.setTabOrder(tabs.map((tab) => tab.path));
  if (recovered) ui.toast(`${recovered} FILE(S) RESTORED WITH UNSAVED CHANGES`);
  else if (missing.length) ui.toast(`${missing.length} ITEM(S) FROM LAST SESSION NOT FOUND`);
}

function showBranch(status) {
  const branch = status?.repo && !status.untrusted && !status.error ? status.branch : null;
  const el = $('status-branch');
  el.textContent = branch ? branch.toUpperCase() : '';
  el.classList.toggle('hidden', !branch);
}

// Cuando la terminal deja de escribir, es probable que algo haya cambiado en disco.
let quietTimer = null;
function refreshAfterTerminal() {
  clearTimeout(quietTimer);
  quietTimer = setTimeout(() => {
    docs.checkExternalChanges().then(renderTree).then(refreshGit).catch(ui.showError);
  }, 1500);
}

/* ---------- Vigilancia del disco (watch.rs) ---------- */
let watchTimer = null;
let watched = '';
/** Se vuelve a enviar solo cuando cambian las carpetas expandidas o los archivos abiertos. */
function syncWatch() {
  clearTimeout(watchTimer);
  watchTimer = setTimeout(() => {
    const request = {
      roots: docs.workspace.roots.map((r) => r.path),
      dirs: expandedDirs(),
      files: [...docs.allDocs().filter((d) => d.path && !d.config).map((d) => d.path), ...previewAssets()],
    };
    const key = JSON.stringify(request);
    if (key === watched) return;
    watched = key;
    invoke('watch_set', request).catch((error) => {
      watched = '';
      console.error(error);
    });
  }, 200);
}

let treeTimer = null;
function onDiskChange({ files, tree }) {
  if (files.length) {
    docs.checkExternalChanges(files).catch(ui.showError);
    previewFilesChanged(files);
  }
  if (!tree) return;
  clearTimeout(treeTimer);
  treeTimer = setTimeout(() => renderTree().then(refreshGit).catch(ui.showError), 150);
}

/* ---------- Reacciones a cambios ---------- */
let outlineTimer = null;
const scheduleOutline = () => {
  clearTimeout(outlineTimer);
  outlineTimer = setTimeout(renderOutline, 300);
};

let dirtyKey = '';
function onDocumentsChange(kind) {
  if (kind !== 'breakpoints') scheduleSync();
  if (kind === 'breakpoints' || kind === 'active') syncBreakpoints().catch(reportDebugError);
  // Repintar pestañas solo cuando cambia qué archivos tienen cambios, no en cada tecla.
  const key = docs.allDocs().filter(docs.isDirty).map((d) => d.id).join('|');
  if (key !== dirtyKey || kind !== 'content') {
    dirtyKey = key;
    if (kind !== 'active') docs.render();
    decorateTree();
  }
  if (kind === 'config') {
    loadSettings().catch(ui.showError);
    loadKeymap().catch(ui.showError);
  }
  if (kind === 'saved') {
    clearTimeout(window.__kuroSavedRefresh);
    window.__kuroSavedRefresh = setTimeout(() => {
      loadSettings().catch(ui.showError);
      renderTree().then(refreshGit).catch(ui.showError);
    }, 350);
  }
  if (kind !== 'breakpoints') scheduleOutline();
  if (kind !== 'content') syncWatch();
  persist();
}

async function start() {
  app.persist = persist;
  docs.initEditors();
  ui.initPalette();
  initSearch();
  initMenus();
  initKeys();
  initControls();
  initTerminal();
  initGit();
  initLsp();
  initDebug();
  onServerReady(scheduleOutline);
  onTreeRendered(syncWatch);
  await listen('kuro://fs', (event) => onDiskChange(event.payload));
  initExtras();
  initLinters();
  initHtmlPreview({ onAssets: syncWatch });
  initInlineAi({ openSettings: () => openSettingsModal('models') });
  initMusicOrb(false);
  $('status-tasks')?.addEventListener('click', () => run('run.task'));
  onGitChange((status) => {
    showBranch(status);
    renderTree().catch(ui.showError);
  });
  onTerminalOutput(refreshAfterTerminal);
  initAgent({ onPersist: persist, onFiles: () => renderTree().then(refreshGit).catch(ui.showError) });
  ui.onPanelChange((name) => {
    if (name === 'bottom') showTerminal();
    scheduleOutline();
    persist();
  });
  docs.onDocumentsChange(onDocumentsChange);
  onWorkspaceChange(() => {
    // Primero se retiran los permisos de las carpetas que ya no están.
    invoke('set_workspace_roots', {
      roots: docs.workspace.roots.map((r) => r.path),
      openFiles: docs.allDocs().filter((d) => d.path).map((d) => d.path),
    })
      .then(refreshProjectContext)
      .catch(ui.showError);
    refreshGit().catch(ui.showError);
    scheduleSync();
    loadSettings().catch(ui.showError);
    persist();
  });

  const win = getCurrentWindow();
  await win.onCloseRequested(async (event) => {
    for (const doc of docs.allDocs()) {
      if (!(await docs.resolveUnsaved(doc))) {
        event.preventDefault();
        return;
      }
    }
    // Lo descartado a propósito al cerrar no debe reaparecer.
    await persistNow({ unsaved: false }).catch(console.error);
  });
  window.addEventListener('focus', () => {
    docs.checkExternalChanges().then(renderTree).then(refreshGit).catch(ui.showError);
  });

  await renderTree();
  await loadKeymap();
  await restoreSession();
  await loadSettings();
  restoring = false;
  docs.render();
  await document.fonts.ready;
  ui.updateIndicators();
}

start().catch(ui.showError);
