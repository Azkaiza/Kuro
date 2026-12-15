// Revisión de una tarea del agente: cambios por archivo y comentarios al plan. Sin DOM.

import { isMcpTool } from './mcp-helpers.js';

/** Estados en los que el cambio sigue en pie (o a la espera de decidirse). */
const ALIVE = ['pending', 'applied', 'accepted'];

/**
 * Una fila por archivo tocado en la tarea.
 * `files`: Map clave → { path } de lo ya aplicado (con copia de restauración).
 * `pending`: [{ path, before }] propuestas sin decidir; mandan sobre lo aplicado.
 * `decisions`: Map clave → { path, status } con 'accepted', 'rejected' o 'reverted'.
 * La clave es la ruta en minúsculas.
 */
export function taskChanges(files, pending = [], decisions = new Map()) {
  const rows = new Map();
  for (const [key, { path }] of files) rows.set(key, { path, status: 'applied' });
  for (const [key, { path, status }] of decisions) rows.set(key, { path, status });
  for (const { path, before } of pending) rows.set(path.toLowerCase(), { path, status: 'pending', isNew: before === null });
  return [...rows.values()].sort((a, b) => a.path.localeCompare(b.path));
}

export const changedCount = (changes) => changes.filter((change) => ALIVE.includes(change.status)).length;
/** Lo que todavía admite aceptar. */
export const openChanges = (changes) => changes.filter((change) => change.status === 'pending' || change.status === 'applied');

export const needsPlanReview = ({ mode, permissions, reviewPlan }) => mode === 'agent' && (permissions === 'review' || reviewPlan === true);

const normal = (steps) => steps.map((step) => step.trim().replace(/\s+/g, ' ').toLowerCase()).join('\n');
/** Marcar avance repite los mismos pasos: no hay que volver a aprobarlos. */
export const samePlan = (approved, steps) => Boolean(approved) && normal(approved) === normal(steps);

/** Herramientas (propias o que algunos modelos inventan) que cambian el proyecto. */
const WRITE_CALLS = new Set(['edit_file', 'create_file', 'write_file', 'run_command']);
// Kuro no sabe qué hace una herramienta MCP: se trata como si escribiera.
const writes = (name) => WRITE_CALLS.has(name) || isMcpTool(name);

export const PLAN_FIRST = 'You must call set_plan first: send your steps as a list and wait for the user to approve them. Only then edit files or run commands.';

/**
 * Qué hacer cuando el modelo quiere escribir sin plan aprobado: la primera respuesta que lo
 * intenta recibe el error ('retry'); si insiste, decide el usuario ('ask'). Uno por tarea.
 */
export function createPlanGate() {
  const attempts = new Set(); // respuestas del modelo que lo intentaron
  let allowed = false;
  let closed = false; // el usuario ya dijo que no
  return {
    get allowed() {
      return allowed;
    },
    check(name, turn, { required, approved }) {
      if (!required || approved || allowed || !writes(name)) return 'run';
      if (closed) return 'refuse';
      attempts.add(turn);
      return attempts.size > 1 ? 'ask' : 'retry';
    },
    /** El modelo se rindió sin plan: hay que ofrecer el desbloqueo igualmente. */
    stuck: ({ required, approved }) => required && !approved && !allowed && !closed && attempts.size > 0,
    allow() {
      allowed = true;
    },
    close() {
      closed = true;
    },
  };
}

export const planMarkdown = (task, steps) => ['# Plan', '', task.trim(), '', ...steps.map((step, i) => `## Step ${i + 1}\n\n${step.trim()}\n`)].join('\n');

/** `comments`: Map índice de paso → texto. Devuelve '' si no hay ninguno. */
export function formatPlanFeedback(steps, comments, general = '') {
  const lines = [...comments]
    .filter(([index, text]) => index >= 0 && index < steps.length && text.trim())
    .sort(([a], [b]) => a - b)
    .map(([index, text]) => `- Step ${index + 1} ("${steps[index].trim()}"): ${text.trim()}`);
  if (general.trim()) lines.push(`- Whole plan: ${general.trim()}`);
  if (!lines.length) return '';
  return [
    'The user reviewed your plan and has NOT approved it yet. Apply these corrections:',
    ...lines,
    'Then call set_plan again with the complete revised plan. Do not edit files or run commands until it is approved.',
  ].join('\n');
}
