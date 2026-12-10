// Cliente DAP: lanza el programa con un adaptador ya instalado y pinta pila, variables y salida.

import { Channel, invoke } from '@tauri-apps/api/core';
import * as docs from './documents.js';
import { setExecutionLine } from './editor-setup.js';
import { askTrust } from './lsp.js';
import { readTasks } from './tasks.js';
import { runInTerminal } from './terminal.js';
import { $, askText, confirmAction, dialog, el, openBottomTab, openPalette, fuzzy, showError, toast } from './ui.js';

const REQUEST_TIMEOUT = 30000;
const ENDED = 'Debug session ended';
const MAX_CONSOLE_LINES = 1000;

export const DEBUG_TEMPLATE =
  JSON.stringify(
    {
      configurations: [
        { name: 'Current Python file', adapter: 'python', program: '${file}', args: [] },
        { name: 'Rust (debug build)', adapter: 'lldb', program: '${workspace}/target/debug/app.exe', args: [] },
      ],
    },
    null,
    2,
  ) + '\n';

let session = null;
let lastRun = null;
let starting = false;
let executionDoc = null;
let partialLine = null;
const approvedTasks = new Set(); // `raíz|orden` ya confirmada en esta sesión

/** Las peticiones que quedan a medias al terminar la sesión no son errores. */
export const reportDebugError = (error) => {
  if (error?.message !== ENDED) showError(error);
};

/* ---------- Consola ---------- */
function print(text, kind = 'info') {
  const box = $('debug-console');
  const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
  // La salida llega en trozos: solo se abre una línea nueva tras un salto.
  for (const piece of String(text).replaceAll('\r', '').split(/(?<=\n)/)) {
    if (!partialLine || partialLine.dataset.kind !== kind) {
      partialLine = el('div', `debug-line is-${kind}`);
      partialLine.dataset.kind = kind;
      box.append(partialLine);
    }
    partialLine.textContent += piece.replace(/\n$/, '');
    if (piece.endsWith('\n')) partialLine = null;
  }
  while (box.childElementCount > MAX_CONSOLE_LINES) box.firstChild.remove();
  if (atEnd) box.scrollTop = box.scrollHeight;
}
const say = (text, kind) => print(text + '\n', kind);

/* ---------- Protocolo ---------- */
function post(target, message) {
  return invoke('dap_send', { id: target.id, message: JSON.stringify({ seq: ++target.seq, ...message }) });
}

function request(target, command, args) {
  return new Promise((resolve, reject) => {
    const seq = target.seq + 1;
    const timer = setTimeout(() => {
      target.pending.delete(seq);
      reject(new Error(`${target.adapterName} did not answer "${command}"`));
    }, REQUEST_TIMEOUT);
    target.pending.set(seq, { resolve, reject, timer });
    post(target, { type: 'request', command, arguments: args }).catch(reject);
  });
}

function onMessage(target, raw) {
  if (session !== target) return;
  const message = JSON.parse(raw);
  if (message.type === 'response') {
    const waiting = target.pending.get(message.request_seq);
    if (!waiting) return;
    target.pending.delete(message.request_seq);
    clearTimeout(waiting.timer);
    if (message.success) waiting.resolve(message.body ?? {});
    else waiting.reject(new Error(message.body?.error?.format ?? message.message ?? `${message.command} failed`));
  } else if (message.type === 'request') {
    // Peticiones del adaptador (abrir terminal, depurar subprocesos): no se admiten.
    post(target, { type: 'response', request_seq: message.seq, command: message.command, success: false }).catch(console.error);
  } else if (message.type === 'event') {
    onEvent(target, message.event, message.body ?? {}).catch(reportDebugError);
  }
}

async function onEvent(target, event, body) {
  if (event === 'initialized') await configure(target);
  else if (event === 'stopped') await onStopped(target, body);
  else if (event === 'continued') {
    if (target.status === 'paused') resumed(target);
  } else if (event === 'output') {
    if (body.category !== 'telemetry') print(body.output, body.category === 'stderr' ? 'error' : 'output');
  } else if (event === 'exited') say(`Process exited with code ${body.exitCode}`);
  else if (event === 'terminated') {
    // La salida del programa llega por otro camino y puede venir justo detrás.
    await new Promise((resolve) => setTimeout(resolve, 250));
    await end(target);
  }
}

/* ---------- Puntos de interrupción ---------- */
const currentBreakpoints = () => new Map(docs.breakpointsByPath().map(({ path, items }) => [path, items]));

async function sendBreakpoints(target, path, items) {
  const result = await request(target, 'setBreakpoints', {
    source: { path, name: docs.baseName(path) },
    breakpoints: items.map(({ line, condition }) => (condition ? { line, condition } : { line })),
  });
  result.breakpoints?.forEach((point, index) => {
    // codelldb los deja sin verificar hasta cargar el módulo; solo se avisa si explica el motivo.
    if (!point.verified && point.message) say(`${docs.baseName(path)}:${items[index].line} · ${point.message}`, 'error');
  });
}

/** Reenvía al depurador los archivos cuyos puntos han cambiado. */
export async function syncBreakpoints() {
  const target = session;
  if (!target?.configured) return;
  const now = currentBreakpoints();
  for (const path of new Set([...target.breakpoints.keys(), ...now.keys()])) {
    const items = now.get(path) ?? [];
    const key = JSON.stringify(items);
    if ((target.breakpoints.get(path) ?? '[]') === key) continue;
    target.breakpoints.set(path, key);
    await sendBreakpoints(target, path, items);
  }
}

async function configure(target) {
  target.configured = true;
  await syncBreakpoints();
  const filters = (target.capabilities.exceptionBreakpointFilters ?? []).filter((f) => f.default).map((f) => f.filter);
  await request(target, 'setExceptionBreakpoints', { filters });
  if (target.capabilities.supportsConfigurationDoneRequest) await request(target, 'configurationDone', {});
}

/* ---------- Parada, pila y variables ---------- */
function clearExecutionLine() {
  if (executionDoc !== null) docs.dispatchToDoc(executionDoc, () => ({ effects: setExecutionLine.of(null) }));
  executionDoc = null;
}

function clearInspection() {
  clearExecutionLine();
  $('debug-stack').replaceChildren();
  $('debug-variables').replaceChildren();
}

function resumed(target) {
  target.epoch += 1;
  target.status = 'running';
  target.frameId = null;
  clearInspection();
  paintControls();
}

async function onStopped(target, body) {
  const epoch = (target.epoch += 1);
  target.status = 'paused';
  const threadId = body.threadId ?? (await request(target, 'threads', {})).threads[0]?.id;
  target.threadId = threadId;
  const first = await request(target, 'stackTrace', { threadId, startFrame: 0, levels: STACK_PAGE });
  const { stackFrames } = first;
  if (session !== target || target.epoch !== epoch) return;
  paintControls();
  openBottomTab('debugger');
  if (body.reason === 'exception') say(`Paused on exception: ${body.text ?? body.description ?? ''}`, 'error');
  $('debug-status').textContent = `PAUSED · ${(body.reason ?? '').toUpperCase()}`;
  $('debug-stack').replaceChildren();
  addFrames(target, stackFrames, 0, first.totalFrames);
  const top = stackFrames.find((frame) => frame.source?.path && frame.presentationHint !== 'subtle') ?? stackFrames[0];
  if (top) await selectFrame(target, top);
}

const STACK_PAGE = 50;
const VARIABLE_PAGE = 100;

function moreButton(load) {
  const more = el('button', 'debug-row', 'Show more…');
  more.type = 'button';
  more.addEventListener('click', () => {
    more.disabled = true;
    load()
      .then(() => more.remove())
      .catch(reportDebugError);
  });
  return more;
}

function addFrames(target, frames, start, total) {
  const list = $('debug-stack');
  list.append(
    ...frames.map((frame) => {
      const row = el('button', 'debug-row' + (frame.presentationHint === 'subtle' ? ' is-subtle' : ''));
      row.type = 'button';
      row.dataset.frame = frame.id;
      row.title = `${frame.name} · ${frame.source?.path ?? ''}:${frame.line}`;
      const place = frame.source?.path ? `${docs.baseName(frame.source.path)}:${frame.line}` : '';
      row.append(el('span', 'truncate', frame.name), el('span', 'debug-meta', place));
      row.addEventListener('click', () => selectFrame(target, frame).catch(reportDebugError));
      return row;
    }),
  );
  const next = start + frames.length;
  if (frames.length < STACK_PAGE || (total && next >= total)) return;
  const epoch = target.epoch;
  list.append(
    moreButton(async () => {
      const page = await request(target, 'stackTrace', { threadId: target.threadId, startFrame: next, levels: STACK_PAGE });
      if (session === target && target.epoch === epoch) addFrames(target, page.stackFrames, next, page.totalFrames);
    }),
  );
}

/** Los arreglos grandes se piden por páginas si el adaptador declara cuántos hay. */
async function loadVariables(target, variable, container, start = 0) {
  const total = variable.indexedVariables ?? 0;
  const paged = total > VARIABLE_PAGE;
  const reference = variable.variablesReference;
  const append = (list) => container.append(...list.map((child) => variableNode(target, child)));
  if (!paged) return append((await request(target, 'variables', { variablesReference: reference })).variables);
  if (start === 0 && variable.namedVariables) append((await request(target, 'variables', { variablesReference: reference, filter: 'named' })).variables);
  append((await request(target, 'variables', { variablesReference: reference, filter: 'indexed', start, count: VARIABLE_PAGE })).variables);
  if (start + VARIABLE_PAGE < total) container.append(moreButton(() => loadVariables(target, variable, container, start + VARIABLE_PAGE)));
}

async function selectFrame(target, frame) {
  const epoch = target.epoch;
  const stale = () => session !== target || target.epoch !== epoch || target.frameId !== frame.id;
  target.frameId = frame.id;
  $('debug-stack').querySelectorAll('.debug-row').forEach((row) => row.classList.toggle('is-selected', row.dataset.frame === String(frame.id)));
  clearExecutionLine();
  if (frame.source?.path) await showExecution(frame.source.path, frame.line, stale);
  if (stale()) return;
  const { scopes } = await request(target, 'scopes', { frameId: frame.id });
  if (stale()) return;
  const nodes = scopes.map((scope) => variableNode(target, { name: scope.name, value: '', variablesReference: scope.variablesReference }));
  $('debug-variables').replaceChildren(...nodes);
  if (scopes[0] && !scopes[0].expensive) nodes[0].querySelector('button').click();
}

async function showExecution(path, line, stale) {
  try {
    await docs.openPath(path, { line, focus: false });
  } catch {
    return; // Fuentes que no existen en disco (compiladas fuera de este equipo).
  }
  const doc = docs.allDocs().find((d) => d.path?.toLowerCase() === path.toLowerCase());
  if (!doc || stale()) return;
  executionDoc = doc.id;
  docs.dispatchToDoc(doc.id, (state) => ({ effects: setExecutionLine.of(state.doc.line(Math.min(Math.max(line, 1), state.doc.lines)).from) }));
}

function variableNode(target, variable) {
  const node = el('div');
  const row = el('button', 'debug-row');
  row.type = 'button';
  const expandable = variable.variablesReference > 0;
  const arrow = el('span', 'debug-arrow', expandable ? '▸' : '');
  const name = el('span', 'debug-name', variable.name);
  const value = el('span', 'debug-value truncate', variable.value ?? '');
  row.title = [variable.type, variable.value].filter(Boolean).join(' · ');
  row.append(arrow, name, value);
  node.append(row);
  if (!expandable) return node;

  let children = null;
  let loading = false;
  row.setAttribute('aria-expanded', 'false');
  row.addEventListener('click', async () => {
    if (loading) return;
    if (children) {
      const hidden = children.classList.toggle('hidden');
      arrow.textContent = hidden ? '▸' : '▾';
      row.setAttribute('aria-expanded', String(!hidden));
      return;
    }
    loading = true;
    try {
      const loaded = el('div', 'debug-children');
      await loadVariables(target, variable, loaded);
      children = loaded;
      node.append(children);
      arrow.textContent = '▾';
      row.setAttribute('aria-expanded', 'true');
    } catch (error) {
      reportDebugError(error);
    } finally {
      loading = false;
    }
  });
  return node;
}

async function evaluate(expression) {
  const target = session;
  if (!target) return;
  say(`› ${expression}`);
  try {
    const result = await request(target, 'evaluate', { expression, frameId: target.frameId ?? undefined, context: 'repl' });
    if (result.result) say(result.result, 'output');
  } catch (error) {
    say(String(error.message ?? error), 'error');
  }
}

/* ---------- Controles ---------- */
function paintControls() {
  const paused = session?.status === 'paused';
  const running = session?.status === 'running';
  const enabled = {
    'run.continue': paused,
    'run.pause': running,
    'run.stepOver': paused,
    'run.stepInto': paused,
    'run.stepOut': paused,
    'run.restart': Boolean(session),
    'run.stop': Boolean(session),
  };
  $('debug-controls').querySelectorAll('button').forEach((button) => {
    button.disabled = !enabled[button.dataset.command];
  });
  $('debug-input').disabled = !session;
  $('debug-status').textContent = session ? `${session.status.toUpperCase()} · ${session.config.name}` : 'NOT RUNNING';
  $('status-message').textContent = session ? `DEBUG · ${session.status.toUpperCase()}` : 'IDLE';
}

async function step(command) {
  const target = session;
  if (target?.status !== 'paused') return;
  const { threadId } = target;
  resumed(target);
  await request(target, command, { threadId });
}

export const continueRun = () => step('continue');
export const stepOver = () => step('next');
export const stepInto = () => step('stepIn');
export const stepOut = () => step('stepOut');

export async function pause() {
  const target = session;
  if (target?.status !== 'running') return;
  const { threads } = await request(target, 'threads', {});
  if (threads[0]) await request(target, 'pause', { threadId: threads[0].id });
}

/* ---------- Arranque y parada ---------- */
async function end(target) {
  if (session !== target) return;
  session = null;
  for (const waiting of target.pending.values()) {
    clearTimeout(waiting.timer);
    waiting.reject(new Error(ENDED));
  }
  target.pending.clear();
  clearInspection();
  paintControls();
  await invoke('dap_stop', { id: target.id }).catch(() => {});
  if (target.config.postDebugTask) await runDebugTask(target.root, target.config.postDebugTask).catch(showError);
}

/** Ejecuta una tarea de tasks.json en la terminal; devuelve false si no terminó bien. */
async function runDebugTask(root, label) {
  const task = (await readTasks(root)).find((t) => t.label === label);
  if (!task) {
    say(`Task "${label}" is not in .kuro/tasks.json`, 'error');
    return false;
  }
  const key = `${root}|${task.command}`;
  if (!approvedTasks.has(key)) {
    const yes = await confirmAction('Run this task?', `${task.command}\n\nIt comes from .kuro/tasks.json in ${root}.`, 'Run', { safe: true });
    if (!yes) return false;
    approvedTasks.add(key);
  }
  const code = await runInTerminal(task.command, root);
  if (code !== 0) say(`Task "${label}" failed with exit code ${code}`, 'error');
  return code === 0;
}

export async function stopDebugging() {
  const target = session;
  if (!target) return;
  const polite = request(target, 'disconnect', { terminateDebuggee: true }).catch(() => {});
  await Promise.race([polite, new Promise((resolve) => setTimeout(resolve, 1500))]);
  await end(target);
}

export async function restartDebugging() {
  if (!session) return;
  const { root, config } = session;
  await stopDebugging();
  await launch(root, config);
}

function launchArguments(config) {
  const common = { name: config.name, request: 'launch', program: config.program, args: config.args, cwd: config.cwd, env: config.env };
  if (config.adapter === 'python') {
    return {
      ...common,
      type: 'python',
      module: config.module,
      console: 'internalConsole',
      redirectOutput: true,
      justMyCode: config.justMyCode !== false,
      subProcess: false,
      stopOnEntry: config.stopOnEntry === true,
    };
  }
  return { ...common, type: 'lldb', terminal: 'console', stopOnEntry: config.stopOnEntry === true };
}

async function missing(detail) {
  const [name, command] = detail.split('|');
  const copy = await dialog({
    title: `${name} is not installed`,
    message: `Kuro does not install anything. To debug, install it yourself:\n\n${command}`,
    buttons: [
      { label: 'Close', value: null },
      { label: 'Copy command', value: 'copy', primary: true },
    ],
  });
  if (copy) await invoke('clipboard_write', { text: command });
}

async function connect(root, config) {
  let target = null;
  const early = [];
  // Canales nuevos en cada intento: Tauri cierra los de una llamada que falla.
  const open = () => {
    const onData = new Channel();
    // Los mensajes pueden llegar antes de que `dap_start` devuelva el id.
    onData.onmessage = (raw) => (target ? onMessage(target, raw) : early.push(raw));
    const onExit = new Channel();
    onExit.onmessage = (stderr) => {
      if (!target || session !== target) return;
      if (stderr) say(stderr.split('\n').slice(-5).join('\n'), 'error');
      end(target).catch(showError);
    };
    return invoke('dap_start', { root, adapter: config.adapter, onMessage: onData, onExit });
  };
  let started;
  try {
    started = await open();
  } catch (error) {
    if (error !== 'UNTRUSTED') throw error;
    const detail = `Debugging executes code from the folder (${config.program ?? config.module}).`;
    if (!(await askTrust(root, null, 'Run this project under the debugger?', detail))) return;
    started = await open();
  }
  target = {
    id: started.id,
    adapterName: started.name,
    root,
    config,
    seq: 0,
    pending: new Map(),
    breakpoints: new Map(),
    capabilities: {},
    configured: false,
    status: 'starting',
    epoch: 0,
    threadId: null,
    frameId: null,
  };
  session = target;
  early.forEach((raw) => onMessage(target, raw));
  paintControls();
  say(`— ${config.name} · ${started.name} —`);

  try {
    target.capabilities = await request(target, 'initialize', {
      clientID: 'kuro',
      adapterID: config.adapter,
      linesStartAt1: true,
      columnsStartAt1: true,
      pathFormat: 'path',
      supportsVariableType: true,
      supportsRunInTerminalRequest: false,
      supportsVariablePaging: true,
    });
    // La respuesta de `launch` llega después de `initialized` y `configurationDone`.
    await request(target, 'launch', launchArguments(config));
  } catch (error) {
    if (session !== target) return;
    say(String(error.message ?? error), 'error');
    await end(target);
    return;
  }
  if (session === target && target.status === 'starting') {
    target.status = 'running';
    paintControls();
  }
}

async function launch(root, config) {
  if (session || starting) return toast('ALREADY DEBUGGING');
  starting = true;
  lastRun = { root, config };
  openBottomTab('debugger');
  $('debug-console').replaceChildren();
  partialLine = null;
  try {
    // El programa se ejecuta desde disco: hay que guardar antes.
    if (!(await docs.saveAll())) return;
    if (config.preLaunchTask) {
      say(`— preLaunchTask: ${config.preLaunchTask} —`);
      if (!(await runDebugTask(root, config.preLaunchTask))) return;
      openBottomTab('debugger');
    }
    await connect(root, config);
  } catch (error) {
    const text = String(error?.message ?? error);
    if (text.startsWith('MISSING:')) await missing(text.slice(8));
    else {
      say(text, 'error');
      showError(error);
    }
  } finally {
    starting = false;
  }
}

/* ---------- Configuración ---------- */
function resolveConfig(raw, root) {
  const file = docs.currentDoc()?.path ?? '';
  const fill = (text) => text.replaceAll('${workspace}', root).replaceAll('${file}', file).replaceAll('/', '\\');
  const config = { ...raw, args: Array.isArray(raw.args) ? raw.args.map(String) : [] };
  config.name = String(raw.name ?? raw.program ?? raw.module);
  if (typeof raw.program === 'string') config.program = fill(raw.program);
  config.cwd = typeof raw.cwd === 'string' ? fill(raw.cwd) : root;
  return config;
}

/** Sin debug.json: el archivo Python abierto, o el ejecutable de depuración de Cargo. */
async function defaultConfig(root) {
  const file = docs.currentDoc()?.path;
  if (file?.toLowerCase().endsWith('.py')) return { name: docs.baseName(file), adapter: 'python', program: file };
  const manifest = await invoke('read_file', { path: `${root}\\Cargo.toml` }).catch(() => null);
  const section = manifest?.text.split(/^\s*\[/m).find((part) => part.startsWith('package]'));
  const name = section?.match(/^\s*name\s*=\s*"([^"]+)"/m)?.[1];
  if (!name) return null;
  return { name: `${name} (debug build)`, adapter: 'lldb', program: `${root}\\target\\debug\\${name}.exe` };
}

export async function startDebugging() {
  if (session) return session.status === 'paused' ? continueRun() : toast('ALREADY RUNNING');
  const file = docs.currentDoc()?.path?.toLowerCase();
  const root = (docs.workspace.roots.find((r) => file?.startsWith(r.path.toLowerCase() + '\\')) ?? docs.workspace.roots[0])?.path;
  if (!root) return toast('OPEN A FOLDER FIRST');

  let configs = [];
  const stored = await invoke('read_file', { path: `${root}\\.kuro\\debug.json` }).catch(() => null);
  if (stored) {
    try {
      configs = (JSON.parse(stored.text).configurations ?? []).filter(
        (c) => ['python', 'lldb'].includes(c.adapter) && (typeof c.program === 'string' || typeof c.module === 'string'),
      );
    } catch {
      return toast('INVALID JSON IN DEBUG.JSON');
    }
  }
  if (!configs.length) {
    const fallback = await defaultConfig(root);
    if (!fallback) return toast('ADD A CONFIGURATION IN DEBUG.JSON');
    configs = [fallback];
  }
  const resolved = configs.map((c) => resolveConfig(c, root));
  if (resolved.length === 1) return launch(root, resolved[0]);
  // Primero la última usada.
  resolved.sort((a, b) => Number(b.name === lastRun?.config.name) - Number(a.name === lastRun?.config.name));
  openPalette({
    placeholder: 'Start debugging...',
    items: (query) =>
      resolved
        .filter((c) => fuzzy(c.name, query) !== null)
        .map((c) => ({ group: c.adapter.toUpperCase(), label: c.name, hint: c.program ?? c.module, run: () => launch(root, c).catch(showError) })),
  });
}

export async function editBreakpoint() {
  const current = docs.breakpointAtCursor();
  if (!current) return toast('NO FILE OPEN');
  const condition = await askText(`Breakpoint on line ${current.line}`, current.condition, 'Pause only when this expression is true. Leave empty to always pause.');
  // askText devuelve null al cancelar y también al dejarlo vacío.
  if (condition === null && !current.condition) return;
  if (condition === null && !(await confirmAction('Remove the condition?', `Line ${current.line} will always pause.`, 'Remove'))) return;
  docs.setBreakpointCondition(current.pos, condition ?? '');
}

export function initDebug() {
  $('debug-input').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const expression = event.target.value.trim();
    event.target.value = '';
    if (expression) evaluate(expression).catch(showError);
  });
  paintControls();
}
