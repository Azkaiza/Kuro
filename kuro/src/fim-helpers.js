// Lógica pura del autocompletado FIM: plantillas, contexto, limpieza y caché. Sin DOM.

export const PREFIX_CHARS = 1500;
export const SUFFIX_CHARS = 500;
export const DEFAULT_MAX_TOKENS = 64;
const RELATED_CHARS = 300;
const MAX_LINES = 12;

export const FIM_PROVIDERS = ['lmstudio', 'ollama', 'openai', 'custom'];
export const LOCAL_PROVIDERS = ['lmstudio', 'ollama'];

export const TEMPLATES = {
  qwen: { format: '<|fim_prefix|>{prefix}<|fim_suffix|>{suffix}<|fim_middle|>', stop: ['<|endoftext|>', '<|fim_pad|>', '<|im_end|>', '<|file_sep|>', '<|fim_prefix|>', '<|fim_suffix|>', '<|fim_middle|>'] },
  starcoder: { format: '<fim_prefix>{prefix}<fim_suffix>{suffix}<fim_middle>', stop: ['<|endoftext|>', '<file_sep>', '<fim_prefix>', '<fim_suffix>', '<fim_middle>'] },
  deepseek: { format: '<｜fim▁begin｜>{prefix}<｜fim▁hole｜>{suffix}<｜fim▁end｜>', stop: ['<｜end▁of▁sentence｜>', '<|EOT|>', '<｜fim▁begin｜>', '<｜fim▁hole｜>', '<｜fim▁end｜>'] },
  mellum: { format: '<fim_suffix>{suffix}<fim_prefix>{prefix}<fim_middle>', stop: ['<|endoftext|>', '<fim_suffix>', '<fim_prefix>', '<fim_middle>'] },
  codestral: { format: '[SUFFIX]{suffix}[PREFIX]{prefix}', stop: ['</s>', '[PREFIX]', '[SUFFIX]', '[MIDDLE]'] },
};

export const DEFAULT_INLINE = Object.freeze({
  enabled: false,
  allowCloud: false,
  provider: 'lmstudio',
  model: '',
  template: 'auto',
  customTemplate: '',
  maxTokens: DEFAULT_MAX_TOKENS,
  disabledLanguages: [],
  pauseWithAgent: true,
});

/** Rellena y valida la sección `aiInlineCompletion` de settings.json. */
export function normalizeInline(value) {
  const v = value && typeof value === 'object' ? value : {};
  return {
    enabled: v.enabled === true,
    allowCloud: v.allowCloud === true,
    pauseWithAgent: v.pauseWithAgent !== false,
    provider: FIM_PROVIDERS.includes(v.provider) ? v.provider : DEFAULT_INLINE.provider,
    model: typeof v.model === 'string' ? v.model.trim() : '',
    template: v.template === 'custom' || Object.hasOwn(TEMPLATES, v.template) ? v.template : 'auto',
    customTemplate: typeof v.customTemplate === 'string' ? v.customTemplate : '',
    maxTokens: Number.isInteger(v.maxTokens) ? Math.min(256, Math.max(8, v.maxTokens)) : DEFAULT_MAX_TOKENS,
    disabledLanguages: Array.isArray(v.disabledLanguages) ? v.disabledLanguages.filter((l) => typeof l === 'string') : [],
  };
}

export function detectTemplate(model) {
  const name = String(model).toLowerCase();
  if (/mellum/.test(name)) return 'mellum';
  if (/codestral|mistral|devstral/.test(name)) return 'codestral';
  if (/deepseek/.test(name)) return 'deepseek';
  if (/starcoder|santacoder|refact/.test(name)) return 'starcoder';
  return 'qwen';
}

/** Familias que se sabe que rellenan en medio; el resto suele contestar como un chat. */
export const supportsFim = (model) => /qwen[\w.]*-?coder|codegemma|deepseek-?coder|starcoder|santacoder|refact|mellum|codestral/i.test(model);

export function templateFor(cfg) {
  if (cfg.template === 'custom') {
    const format = cfg.customTemplate;
    if (format.includes('{prefix}') && format.includes('{suffix}')) return { format, stop: ['<|endoftext|>'] };
  }
  return TEMPLATES[cfg.template] ?? TEMPLATES[detectTemplate(cfg.model)];
}

// `split` en vez de `replace`: el código puede llevar `$&` o `{suffix}`.
const fill = (format, prefix, suffix) =>
  format
    .split(/(\{prefix\}|\{suffix\})/)
    .map((part) => (part === '{prefix}' ? prefix : part === '{suffix}' ? suffix : part))
    .join('');

/** Ventana compacta alrededor del cursor, cortada en un salto de línea cuando se puede. */
export function contextWindow(before, after) {
  let prefix = before.slice(-PREFIX_CHARS);
  if (prefix.length < before.length) {
    const cut = prefix.indexOf('\n');
    if (cut >= 0 && cut < prefix.length - 1) prefix = prefix.slice(cut + 1);
  }
  return { prefix, suffix: after.slice(0, SUFFIX_CHARS) };
}

const SIGNATURE = /^\s*(import\b|from\s+\S+\s+import\b|#include\b|using\s|use\s|package\s|require\b|(export\s+)?(default\s+)?(async\s+)?(function|class|interface|type|enum|struct|trait|impl|fn|def)\b|pub(\([a-z]+\))?\s+(async\s+)?(fn|struct|enum|trait|type)\b|(public|private|protected|internal)\s[^=;]*\(|export\s+const\s+\w+\s*=\s*(async\s*)?\()/;

export function signaturesOf(text) {
  let out = '';
  for (const line of text.split('\n', 400)) {
    if (!SIGNATURE.test(line)) continue;
    const next = line.trim().replace(/\s*\{\s*$/, '');
    if (out.length + next.length > RELATED_CHARS) break;
    out += (out ? '\n' : '') + next;
  }
  return out;
}

/** Imports y firmas de hasta dos pestañas, como comentarios del lenguaje del cursor. */
export function preamble(related, comment) {
  if (!comment?.line && !comment?.block) return '';
  const wrap = (line) => (comment.line ? `${comment.line} ${line}` : `${comment.block.open} ${line} ${comment.block.close}`);
  return related
    .slice(0, 2)
    .map(({ name, text }) => {
      const found = signaturesOf(text);
      return found ? [`File: ${name}`, ...found.split('\n')].map(wrap).join('\n') + '\n' : '';
    })
    .join('');
}

/** Cuerpo de la petición según el proveedor. Devuelve también las paradas para limpiar. */
export function buildRequest(cfg, { prefix, suffix, header = '' }) {
  const template = templateFor(cfg);
  const full = header + prefix;
  const stop = [...template.stop, '\n```'];
  // Muchos servidores limitan el número de paradas: las propias de FIM van primero.
  const sent = [...template.stop.slice(0, 7), '\n```'];
  if (cfg.provider === 'ollama') {
    return { stop, body: { model: cfg.model, prompt: full, suffix, stream: false, options: { num_predict: cfg.maxTokens, temperature: 0.1, stop: sent } } };
  }
  const base = { model: cfg.model, max_tokens: cfg.maxTokens, temperature: 0.1, stream: false };
  if (!LOCAL_PROVIDERS.includes(cfg.provider)) return { stop, body: { ...base, prompt: full, suffix, stop: stop.slice(0, 4) } };
  return { stop, body: { ...base, prompt: fill(template.format, full, suffix), stop: sent } };
}

const CHATTER = /^\s*(here('s| is| are)\b|sure[,!.]|certainly[,!.]|of course[,!.]|this (code|function|snippet)\b|the (code|following|completion)\b|to (complete|fix) (this|the)\b|i('ll| will| would| can)\b|for example\b|por ejemplo\b|claro[,!.:]|aqu[ií] (tienes|est[aá])|este c[oó]digo\b|explicaci[oó]n\b)/i;

// Rasgos que delatan otro lenguaje distinto del que hay bajo el cursor.
const FOREIGN = {
  javascript: /^\s*(def \w+\(.*\)\s*(->[^:]+)?:\s*$|elif\b|fn \w+\s*[(<]|#include\b|<\?php)/m,
  typescript: /^\s*(def \w+\(.*\)\s*(->[^:]+)?:\s*$|elif\b|fn \w+\s*[(<]|#include\b|<\?php)/m,
  python: /^\s*((const|let|var) [\w{[]|function[\s*]|public (class|static)\b|#include\b|fn \w+\s*[(<])|=>\s*\{|^\s*\}\s*$/m,
  rust: /^\s*(def \w+\(|function[\s*]|#include\b|elif\b|public (class|static)\b)/m,
  css: /^\s*(def \w+|function[\s*]|(const|let) \w+\s*=|#include\b|<\/?[a-z]+[\s>])/m,
  html: /^\s*(def \w+\(|fn \w+|#include\b|elif\b)/m,
  sql: /^\s*(def \w+\(|function[\s*]|(const|let) \w+\s*=|#include\b)/m,
  c: /^\s*(def \w+\(|function[\s*]|(const|let) \w+\s*=>|elif\b|fn \w+\s*[(<])/m,
};

const count = (text, char) => text.split(char).length - 1;
const PAIRS = { ')': '(', ']': '[', '}': '{' };

/** Quita del final lo que ya está escrito justo después del cursor. */
function dropOverlap(text, suffix) {
  const rest = suffix.split('\n', 1)[0];
  for (let size = Math.min(rest.length, text.length); size > 0; size -= 1) {
    const overlap = rest.slice(0, size);
    if (!text.endsWith(overlap) || !overlap.trim()) continue;
    // Cierres y comillas solo sobran si en la sugerencia quedan sin pareja.
    if (/^[\s)\]}"'`;,]+$/.test(overlap)) {
      const needed = [...overlap].every((char) => {
        if (PAIRS[char]) return count(text, char) > count(text, PAIRS[char]);
        if (`"'\``.includes(char)) return count(text, char) % 2 === 1;
        return true;
      });
      if (!needed) continue;
    } else if (size < 2) continue;
    return text.slice(0, -size);
  }
  return text;
}

/** Devuelve el texto insertable, o '' si la respuesta no sirve. */
export function cleanCompletion(raw, { prefix = '', suffix = '', language = '', stop = [] } = {}) {
  let text = String(raw ?? '').replace(/\r\n?/g, '\n');

  const fence = /^\s*```[\w+#-]*[ \t]*\n/.exec(text);
  if (fence) text = text.slice(fence[0].length);
  const closing = text.search(/(^|\n)[ \t]*```/);
  if (closing >= 0) text = text.slice(0, closing);

  for (const mark of [...stop, '<|endoftext|>', '<|im_end|>']) {
    const at = mark.trim() ? text.indexOf(mark) : -1;
    if (at >= 0) text = text.slice(0, at);
  }

  if (CHATTER.test(text)) return '';
  const note = text.search(/\n\s*(Explanation|Explicaci[oó]n|Note|Output)\s*:/);
  if (note >= 0) text = text.slice(0, note);
  if (language === 'javascript' || language === 'css') {
    const tag = text.search(/<\/(script|style)>/i);
    if (tag >= 0) text = text.slice(0, tag);
  }

  // Algunos modelos repiten la línea ya escrita.
  const typed = prefix.slice(prefix.lastIndexOf('\n') + 1).trimStart();
  if (typed.length >= 4 && text.trimStart().startsWith(typed)) text = text.trimStart().slice(typed.length);

  // Un modelo de chat vuelve a escribir la función en la que está el cursor.
  const first = text.trimStart().split(/[({\n]/, 1)[0].trim();
  if (/^(export\s+)?(async\s+)?(function|def|class|fn)\s+[\w$]+$/.test(first) && prefix.split('\n').some((line) => line.trim().split(/[({:]/, 1)[0].trim() === first)) return '';

  // Cortar donde empieza a copiar lo que viene después.
  const next = suffix.split('\n').slice(1).find((line) => line.trim().length >= 6)?.trim();
  const kept = [];
  let repeats = 0;
  for (const [index, line] of text.split('\n').entries()) {
    if (index > 0 && next && line.trim() === next) break;
    repeats = line.trim().length > 3 && line === kept.at(-1) ? repeats + 1 : 0;
    if (repeats >= 2 || kept.length >= MAX_LINES) break;
    kept.push(line);
  }
  text = dropOverlap(kept.join('\n').replace(/\s+$/, ''), suffix).replace(/[ \t]+$/, '');

  if (!text.trim()) return '';
  if (FOREIGN[language]?.test(text)) return '';
  return text;
}

/** Espera según lo último escrito: corta en un límite natural, larga a mitad de palabra. */
export const debounceFor = (charBefore) => (/[\p{L}\p{N}_$]/u.test(charBefore) ? 420 : 260);

/** Si lo insertado coincide con el principio del fantasma, este avanza en vez de desaparecer. */
export function advanceGhost(ghost, from, to, inserted) {
  if (!ghost || from !== ghost.pos || to !== ghost.pos || !inserted || !ghost.text.startsWith(inserted)) return null;
  const text = ghost.text.slice(inserted.length);
  return text ? { pos: ghost.pos + inserted.length, text } : null;
}

/** Siguiente trozo para Ctrl+→: espacios iniciales más una palabra o un grupo de signos. */
export const nextWord = (text) => /^\s*([\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$]+)?/u.exec(text)[0] || text;

/** Última respuesta: sirve mientras lo tecleado siga coincidiendo con ella. */
export function createFimCache() {
  let entry = null;
  return {
    put(key, pos, head, tail, text) {
      entry = { key, pos, head, tail, text };
    },
    /** `slice(from, to)` lee el documento actual. */
    get(key, pos, slice) {
      if (!entry || entry.key !== key || pos < entry.pos) return null;
      const typed = slice(entry.pos, pos);
      if (typed.length >= entry.text.length || !entry.text.startsWith(typed)) return null;
      if (slice(Math.max(0, entry.pos - entry.head.length), entry.pos) !== entry.head) return null;
      if (slice(pos, pos + entry.tail.length) !== entry.tail) return null;
      return entry.text.slice(typed.length);
    },
    clear() {
      entry = null;
    },
  };
}

/** Dos modelos locales se disputan la memoria de la GPU; si el agente usa la nube no hay disputa. */
export const pausesCompletion = (cfg, agentProvider) => cfg.pauseWithAgent && LOCAL_PROVIDERS.includes(cfg.provider) && LOCAL_PROVIDERS.includes(agentProvider);

/** Orden único de Tab. Con la lista de sugerencias abierta, el texto fantasma nunca se acepta. */
export const tabChain = ({ popupOpen, completion, ghost, snippet, indent }) => (view) =>
  completion(view) || (!popupOpen(view) && ghost(view)) || snippet(view) || indent(view);
