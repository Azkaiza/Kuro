// Autocompletado en línea: conecta el texto fantasma con los ajustes, el backend y la barra de estado.

import { invoke } from '@tauri-apps/api/core';
import * as docs from './documents.js';
import { LOCAL_PROVIDERS, normalizeInline, pausesCompletion } from './fim-helpers.js';
import { cursorLanguage, dismissGhost, inlineProvider } from './ghost-text.js';
import { $, openContextMenu, showError, toast } from './ui.js';

export const inlineConfig = () => normalizeInline(docs.settings.aiInlineCompletion);

/** Solo el settings.json del usuario: un proyecto no puede activar la IA ni la nube. */
export async function saveInline(patch) {
  const raw = await invoke('read_config', { name: 'settings.json' });
  let user = {};
  try {
    if (raw) user = JSON.parse(raw);
  } catch {
    throw new Error('settings.json is not valid JSON: fix it before changing this setting');
  }
  // Solo se guarda lo elegido: escribir también los valores por defecto los dejaría fijados.
  const saved = { ...user.aiInlineCompletion, ...patch };
  await invoke('write_config', { name: 'settings.json', text: JSON.stringify({ ...user, aiInlineCompletion: saved }, null, 2) + '\n' });
  docs.applySettings({ aiInlineCompletion: normalizeInline(saved) });
}

/* ---------- Indicador ---------- */
const LABELS = { off: 'AI OFF', inactive: 'AI ON', thinking: 'AI THINKING', loading: 'AI LOADING MODEL', paused: 'AI PAUSED', ready: 'AI READY', nomodel: 'AI NO MODEL', error: 'AI ERROR' };

function setStatus(status, detail = '') {
  const button = $('status-ai');
  if (!button) return;
  const cfg = inlineConfig();
  // Sin activar, los estados de reposo se muestran como apagado.
  const shown = !cfg.enabled && status === 'inactive' ? 'off' : status;
  button.textContent = LABELS[shown];
  button.title = `${detail ? detail + '. ' : ''}Click to turn inline completion ${cfg.enabled ? 'off' : 'on'}; right-click for options`;
  button.setAttribute('aria-pressed', String(cfg.enabled));
  button.classList.toggle('text-vermilion', shown === 'error');
}

const refreshStatus = () => {
  const cfg = inlineConfig();
  setStatus(paused(cfg) ? 'paused' : cfg.enabled && !cfg.model ? 'nomodel' : 'inactive');
};

/* ---------- Turnos con el agente ---------- */
let agentProvider = null; // proveedor del agente mientras trabaja
const paused = (cfg) => pausesCompletion(cfg, agentProvider);

/** Lo llama el agente al empezar (con su proveedor) y al terminar (con null). */
export function setAgentWorking(provider) {
  agentProvider = provider;
  if (!paused(inlineConfig())) return refreshStatus();
  // También se abandona la carga en segundo plano: echaría al modelo del agente.
  invoke('ai_complete_cancel', { load: true }).catch(() => {});
  setStatus('paused', 'Inline completion is paused while the agent is working');
}

/* ---------- Enganches del texto fantasma ---------- */
inlineProvider.status = setStatus;
inlineProvider.notify = toast;
inlineProvider.request = (provider, body) => invoke('ai_complete', { provider, body });
inlineProvider.cancel = () => invoke('ai_complete_cancel').catch(() => {});

inlineProvider.document = (docId) => {
  const doc = docs.docById(docId);
  if (!doc) return null;
  const related = docs
    .allDocs()
    .filter((d) => d.id !== docId && !d.config && d.languageName === doc.languageName)
    .slice(0, 2)
    .map((d) => ({ name: d.name, text: d.state.doc.sliceString(0, 8000) }));
  return { language: doc.languageName, related };
};

inlineProvider.config = (docId, language, manual) => {
  const cfg = inlineConfig();
  if (docs.docById(docId)?.config) return null;
  if (!manual && (!cfg.enabled || cfg.disabledLanguages.includes(language))) return null;
  if (paused(cfg)) {
    if (manual) toast('AI COMPLETION · PAUSED WHILE THE AGENT WORKS');
    return null;
  }
  if (!cfg.model) {
    setStatus('nomodel');
    if (manual) toast('AI COMPLETION · NO MODEL CONFIGURED');
    return null;
  }
  if (!LOCAL_PROVIDERS.includes(cfg.provider) && !cfg.allowCloud) {
    setStatus('error', 'Cloud completion is turned off in Settings');
    if (manual) toast('AI COMPLETION · CLOUD IS TURNED OFF');
    return null;
  }
  return cfg;
};

/* ---------- Botón y menú ---------- */
async function toggle() {
  const enabled = !inlineConfig().enabled;
  await saveInline({ enabled });
  if (!enabled) {
    // Apagar corta lo que esté en marcha, incluida la carga del modelo.
    invoke('ai_complete_cancel', { load: true }).catch(() => {});
    const view = docs.activeView();
    if (view) dismissGhost(view);
    refreshStatus();
  }
  toast(`INLINE COMPLETION ${enabled ? 'ON' : 'OFF'}`);
}

function openMenu(x, y, openSettings) {
  const cfg = inlineConfig();
  const view = docs.activeView();
  const doc = docs.activeDoc();
  const item = (label, run) => ({ label, run: () => Promise.resolve(run()).catch(showError) });
  const items = [item(cfg.enabled ? 'Turn Inline Completion Off' : 'Turn Inline Completion On', toggle)];
  if (view && doc) {
    const language = cursorLanguage(view.state, view.state.selection.main.head, doc.languageName);
    const off = cfg.disabledLanguages.includes(language);
    const disabledLanguages = off ? cfg.disabledLanguages.filter((l) => l !== language) : [...cfg.disabledLanguages, language];
    items.push(item(`${off ? 'Enable' : 'Disable'} for ${language}`, () => saveInline({ disabledLanguages })));
  }
  items.push({ divider: true }, item('Completion Settings...', openSettings));
  openContextMenu(x, y, items);
}

export function initInlineAi({ openSettings }) {
  $('status-ai')?.addEventListener('click', () => toggle().catch(showError));
  $('status-ai')?.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    openMenu(event.clientX, event.clientY, openSettings);
  });
  window.addEventListener('kuro:settings', refreshStatus);
  refreshStatus();
}
