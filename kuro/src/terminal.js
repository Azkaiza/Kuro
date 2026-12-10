// Terminales del panel inferior (xterm.js sobre ConPTY).

import { Channel, invoke } from '@tauri-apps/api/core';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { rootFor, settings } from './documents.js';
import { $, bottomTab, el, isDarkTheme, isPanelOpen, openBottomTab, showError } from './ui.js';

const sessions = [];
let active = null;
let counter = 0;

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

function renderChips() {
  const chips = sessions.map((session) => {
    const chip = el('span', `term-chip${session === active ? ' is-current' : ''}`);
    const select = el('button', '', `${session.number} ${session.shell === 'powershell' ? 'ps' : session.shell}${session.exited ? ' · exit' : ''}`);
    select.type = 'button';
    select.addEventListener('click', () => activate(session));
    const close = el('button', 'term-chip-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', `Kill terminal ${session.number}`);
    close.addEventListener('click', () => dispose(session));
    chip.append(select, close);
    return chip;
  });
  const add = el('button', 'term-chip', '+');
  add.type = 'button';
  add.title = 'New Terminal (Ctrl+Shift+T)';
  add.addEventListener('click', () => newTerminal().catch(showError));
  $('terminal-sessions').replaceChildren(...chips, add);
}

function fit() {
  if (!active || !isPanelOpen('bottom') || bottomTab !== 'terminal') return;
  if (!active.host.clientHeight) return;
  active.fit.fit();
}

function activate(session) {
  active = session;
  for (const other of sessions) other.host.classList.toggle('hidden', other !== session);
  renderChips();
  requestAnimationFrame(() => {
    fit();
    session.term.focus();
  });
}

function dispose(session) {
  if (!session.exited && session.id !== null) invoke('term_close', { id: session.id }).catch(() => {});
  session.task?.resolve(1);
  session.task = null;
  session.term.dispose();
  session.host.remove();
  sessions.splice(sessions.indexOf(session), 1);
  if (active === session) {
    active = null;
    if (sessions.length) activate(sessions[sessions.length - 1]);
  }
  renderChips();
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

export async function newTerminal({ choice = settings.terminalShell ?? 'auto', cwd = rootFor() } = {}) {
  const host = el('div', 'term-host');
  $('terminal-hosts').append(host);
  const term = new Terminal({
    fontFamily: "'Source Code Pro', monospace",
    fontSize: settings.fontSize,
    lineHeight: 1.2,
    scrollback: settings.terminalScrollback ?? 50000,
    theme: colors(),
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.open(host);
  clipboardKeys(term);

  // Se registra antes de abrir el panel para que este no cree otra terminal.
  const session = { id: null, number: ++counter, shell: 'shell', term, fit: fitAddon, host, exited: false, task: null, tail: '' };
  sessions.push(session);
  openBottomTab('terminal');
  activate(session);
  // El panel se abre con una animación: esperar a que tenga su tamaño.
  await new Promise((resolve) => setTimeout(resolve, 280));
  fit();

  const onData = new Channel();
  const decoder = new TextDecoder();
  onData.onmessage = (data) => {
    const bytes = new Uint8Array(data);
    term.write(bytes);
    if (session.task) watchTask(session, decoder.decode(bytes, { stream: true }));
    outputListeners.forEach((listener) => listener());
  };
  const onExit = new Channel();
  onExit.onmessage = (code) => {
    session.exited = true;
    session.task?.resolve(code);
    session.task = null;
    term.write(`\r\n[process exited with code ${code}]\r\n`);
    renderChips();
  };

  try {
    const opened = await invoke('term_open', {
      cwd,
      cols: term.cols,
      rows: term.rows,
      onData,
      onExit,
      choice,
      profile: settings.terminalProfile !== false,
    });
    session.id = opened.id;
    session.shell = opened.shell;
  } catch (error) {
    dispose(session);
    throw error;
  }
  term.onData((data) => {
    if (!session.exited) invoke('term_write', { id: session.id, data }).catch(showError);
  });
  term.onResize(({ cols, rows }) => invoke('term_resize', { id: session.id, cols, rows }).catch(() => {}));
  invoke('term_resize', { id: session.id, cols: term.cols, rows: term.rows }).catch(() => {});

  host.addEventListener('contextmenu', async (event) => {
    event.preventDefault();
    if (term.hasSelection()) {
      await invoke('clipboard_write', { text: term.getSelection() });
      term.clearSelection();
    } else {
      term.paste(await invoke('clipboard_read'));
    }
  });
  renderChips();
  return session;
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

let taskSession = null;
let taskCounter = 0;
const quote = (text) => `'${text.replaceAll("'", "''")}'`;

/**
 * Ejecuta una orden en la terminal de tareas (reutilizada si está libre) y
 * resuelve con su código de salida.
 */
export async function runInTerminal(command, cwd = rootFor()) {
  let session = taskSession;
  if (!session || session.exited || session.task || !sessions.includes(session)) {
    session = await newTerminal({ choice: 'auto', cwd });
    taskSession = session;
  } else {
    openBottomTab('terminal');
    activate(session);
  }
  const id = ++taskCounter;
  const finished = new Promise((resolve) => {
    session.task = { id, resolve };
  });
  session.tail = '';
  const move = cwd ? `Set-Location -LiteralPath ${quote(cwd)}; ` : '';
  const report = `$ok = $?; Write-Host "[task ${id} exit $(if ($ok) { 0 } elseif ($LASTEXITCODE) { $LASTEXITCODE } else { 1 })]"`;
  await invoke('term_write', { id: session.id, data: `${move}$global:LASTEXITCODE = 0; ${command}; ${report}\r` });
  return finished;
}

/** Últimas líneas de la terminal activa, para adjuntarlas al agente. */
export function terminalText(lines = 120) {
  if (!active) return '';
  const buffer = active.term.buffer.active;
  const out = [];
  for (let i = Math.max(0, buffer.length - lines); i < buffer.length; i += 1) out.push(buffer.getLine(i)?.translateToString(true) ?? '');
  return out.join('\n').trim();
}

/** Al mostrar el panel: crea la primera terminal o ajusta la activa. */
export function showTerminal() {
  if (!isPanelOpen('bottom') || bottomTab !== 'terminal') return;
  if (!sessions.length) newTerminal().catch(showError);
  else setTimeout(fit, 280);
}

export const dockHeight = () => parseInt(css('--dock-height'), 10) || 220;
export function setDockHeight(value) {
  const height = Math.min(Math.max(Math.round(value), 80), Math.round(window.innerHeight * 0.7));
  document.documentElement.style.setProperty('--dock-height', `${height}px`);
}

export function initTerminal() {
  renderChips();
  window.addEventListener('kuro:settings', () => {
    for (const session of sessions) {
      session.term.options.fontSize = settings.fontSize;
      session.term.options.scrollback = settings.terminalScrollback ?? 50000;
    }
    fit();
  });
  new ResizeObserver(() => fit()).observe($('terminal-hosts'));
  new MutationObserver(() => {
    for (const session of sessions) session.term.options.theme = colors();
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
