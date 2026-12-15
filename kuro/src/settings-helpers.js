// Lectura de settings.json (usuario y proyecto). Sin DOM, para poder probarlo.

import { normalizeInline } from './fim-helpers.js';
import { normalizeExternalTools } from './linters-helpers.js';

export const SERVER_SECTIONS = ['rust-analyzer', 'pyright', 'python', 'gopls', 'typescript', 'javascript', 'clangd', 'java', 'dart', 'csharp', 'html', 'css', 'scss', 'less', 'json'];

/** Claves con las que un settings.json de proyecto podría elegir qué ejecutable se lanza. */
const EXECUTABLE_KEY = /^(server|.*executable.*|.*interpreter.*|overrideCommand|extraEnv|pythonPath|javahome|sdk|toolchain|wrapper|linker)$/i;
const SERVER_EXEC_SUBKEY = /^(path|command|extraEnv|env)$/i;

function sanitize(value, trail = []) {
  if (Array.isArray(value)) return value.map((item) => sanitize(item, trail));
  if (!value || typeof value !== 'object') return value;
  const clean = {};
  for (const [key, child] of Object.entries(value)) {
    const segments = key.split('.');
    const full = [...trail, ...segments];
    const last = full.at(-1);
    const prev = full.at(-2);
    const isServerExec = prev === 'server' && SERVER_EXEC_SUBKEY.test(last);
    const isDirectExec = segments.some((s) => EXECUTABLE_KEY.test(s) && !(s === 'server' && typeof child === 'object' && !Array.isArray(child)));
    if (isServerExec || isDirectExec) continue;
    clean[key] = sanitize(child, full);
  }
  return clean;
}

const between = (value, min, max) => Math.min(Math.max(value, min), max);

/** Devuelve solo los ajustes conocidos; lanza si el JSON no es válido. */
export function parseSettings(text, { project = false } = {}) {
  if (!text) return {};
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object') return {};
  const clean = {};
  if (Number.isFinite(value.fontSize)) clean.fontSize = between(value.fontSize, 8, 32);
  if (Number.isFinite(value.lineHeight)) clean.lineHeight = between(value.lineHeight, 1.2, 2.4);
  if (Number.isInteger(value.tabSize)) clean.tabSize = between(value.tabSize, 1, 8);
  if (Number.isInteger(value.ruler)) clean.ruler = between(value.ruler, 0, 200);
  if (Number.isInteger(value.terminalScrollback)) clean.terminalScrollback = between(value.terminalScrollback, 1000, 200000);
  for (const key of ['wordWrap', 'trimTrailingWhitespace', 'insertFinalNewline', 'terminalProfile']) {
    if (typeof value[key] === 'boolean') clean[key] = value[key];
  }
  if (['auto', 'powershell', 'cmd'].includes(value.terminalShell)) clean.terminalShell = value.terminalShell;
  // Los perfiles (`terminal.profiles`) los lee y valida Rust; aquí solo el elegido.
  const defaultProfile = value['terminal.defaultProfile'];
  if (typeof defaultProfile === 'string' && /^[\w-]{1,40}$/.test(defaultProfile)) clean['terminal.defaultProfile'] = defaultProfile;
  for (const key of ['editor.formatOnSave', 'editor.inlayHints.enabled', 'editor.indentGuides', 'editor.bracketColors', 'editor.stickyScroll']) {
    if (typeof value[key] === 'boolean') clean[key] = value[key];
  }
  // Desactivar herramientas solo resta; activarlas no salta la confianza de carpeta.
  if (value['editor.externalTools']) clean['editor.externalTools'] = normalizeExternalTools(value['editor.externalTools']);
  // Por lenguaje: "[python]": { "editor.formatOnSave": false }.
  for (const [key, section] of Object.entries(value)) {
    const language = /^\[([a-z]+)\]$/.exec(key)?.[1];
    const format = section?.['editor.formatOnSave'];
    if (language && typeof format === 'boolean') (clean.formatOnSaveByLanguage ??= {})[language] = format;
  }
  // Solo en settings.json del usuario: un proyecto no puede activar la IA ni la nube.
  if (!project && value.aiInlineCompletion && typeof value.aiInlineCompletion === 'object') {
    clean.aiInlineCompletion = normalizeInline(value.aiInlineCompletion);
  }
  for (const section of SERVER_SECTIONS) {
    if (value[section] && typeof value[section] === 'object') clean[section] = project ? sanitize(value[section]) : value[section];
  }
  return clean;
}
