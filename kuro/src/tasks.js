// Tareas de `.kuro/tasks.json`: las usan la paleta y el depurador.

import { invoke } from '@tauri-apps/api/core';

/** Lista vacía si no hay archivo; lanza si el JSON no es válido. */
export async function readTasks(root) {
  const file = await invoke('read_file', { path: `${root}\\.kuro\\tasks.json` }).catch(() => null);
  if (!file) return [];
  return (JSON.parse(file.text).tasks ?? []).filter((t) => typeof t.label === 'string' && typeof t.command === 'string' && !/[\r\n]/.test(t.command));
}
