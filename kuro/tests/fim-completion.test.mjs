import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { LanguageDescription, ensureSyntaxTree } from '@codemirror/language';
import { runTab } from '../src/editor-setup.js';
import { acceptGhost, acceptGhostWord, cursorLanguage, ghostField, setGhost } from '../src/ghost-text.js';
import { kuroLanguages, languageCompletions } from '../src/completions/index.js';
import { parseSettings } from '../src/settings-helpers.js';
import {
  buildRequest, cleanCompletion, contextWindow, createFimCache, debounceFor, detectTemplate,
  nextWord, normalizeInline, preamble, tabChain, advanceGhost, supportsFim, pausesCompletion,
} from '../src/fim-helpers.js';

const cfg = (extra) => normalizeInline({ enabled: true, model: 'qwen2.5-coder-1.5b', ...extra });

test('la plantilla se detecta por el modelo', () => {
  const cases = { 'Qwen2.5-Coder-1.5B': 'qwen', 'deepseek-coder-v2-lite': 'deepseek', starcoder2: 'starcoder', 'mellum-4b': 'mellum', 'codestral-22b': 'codestral', otro: 'qwen' };
  for (const [model, expected] of Object.entries(cases)) assert.equal(detectTemplate(model), expected, model);
});

test('LM Studio recibe el prompt con marcadores, sin streaming y con 64 tokens', () => {
  const { body } = buildRequest(cfg(), { prefix: 'a = $& {suffix}', suffix: ')' });
  assert.equal(body.prompt, '<|fim_prefix|>a = $& {suffix}<|fim_suffix|>)<|fim_middle|>');
  assert.equal(body.max_tokens, 64);
  assert.equal(body.stream, false);
  assert.ok(body.stop.includes('<|endoftext|>'));
});

test('Mellum, Codestral y la plantilla propia respetan su orden', () => {
  const prompt = (extra) => buildRequest(cfg(extra), { prefix: 'P', suffix: 'S' }).body.prompt;
  assert.equal(prompt({ model: 'mellum-4b' }), '<fim_suffix>S<fim_prefix>P<fim_middle>');
  assert.equal(prompt({ model: 'codestral' }), '[SUFFIX]S[PREFIX]P');
  assert.equal(prompt({ template: 'custom', customTemplate: '<a>{prefix}<b>{suffix}' }), '<a>P<b>S');
  assert.equal(prompt({ template: 'custom', customTemplate: 'roto' }), prompt({}));
});

test('Ollama manda suffix aparte', () => {
  const { body } = buildRequest(cfg({ provider: 'ollama' }), { prefix: 'P', suffix: 'S', header: '# x\n' });
  assert.equal(body.prompt, '# x\nP');
  assert.equal(body.suffix, 'S');
  assert.equal(body.options.num_predict, 64);
});

test('el contexto queda en unos 1500 antes y 500 después, sin partir líneas', () => {
  const before = Array.from({ length: 300 }, (_, i) => `linea ${i}`).join('\n');
  const { prefix, suffix } = contextWindow(before, 'z'.repeat(900));
  assert.ok(prefix.length <= 1500 && prefix.startsWith('linea '));
  assert.ok(before.endsWith(prefix));
  assert.equal(suffix.length, 500);
});

test('la cabecera lleva imports y firmas de dos pestañas como comentarios', () => {
  const files = ['a', 'b', 'c'].map((name) => ({ name: `${name}.py`, text: `import os\ndef ${name}(x):\n    return x\n` }));
  const header = preamble(files, { line: '#' });
  assert.ok(header.includes('# File: a.py\n# import os\n# def a(x):\n'));
  assert.ok(!header.includes('c.py') && !header.includes('return'));
  assert.equal(preamble(files, undefined), '');
});

test('la salida se limpia', () => {
  const clean = (raw, context) => cleanCompletion(raw, context);
  assert.equal(clean('```js\nreturn a;\n```\nExplicación larga'), 'return a;');
  assert.equal(clean('return a;<|endoftext|>basura'), 'return a;');
  assert.equal(clean("Here's the completion:\nreturn a;"), '');
  assert.equal(clean('Claro, aquí tienes el código'), '');
  assert.equal(clean('a, b)', { suffix: ')' }), 'a, b');
  assert.equal(clean('foo()', { suffix: ')' }), 'foo()');
  assert.equal(clean('x = 1\n    return total', { suffix: '\n    return total\n}' }), 'x = 1');
  assert.equal(clean('a();\na();\na();\na();'), 'a();\na();');
  assert.equal(clean('  total = 1', { prefix: 'def f():\n  tota' }), 'l = 1');
  assert.equal(clean('   \n'), '');
});

// Respuestas reales de modelos sin FIM (LFM en LM Studio).
test('se descarta la charla y la función reescrita de un modelo sin FIM', () => {
  const prefix = 'function sum(values) {\n  let total = 0;\n  for (const v of values) {\n    ';
  assert.equal(cleanCompletion('for example, if you have an array [1, 2, 3]', { prefix }), '');
  assert.equal(cleanCompletion('function sum(values) { let total = 0; return total; }', { prefix }), '');
  assert.equal(cleanCompletion('function other() {}', { prefix }), 'function other() {}');
  assert.equal(supportsFim('lfm2.5-8b-a1b'), false);
  for (const model of ['qwen2.5-coder-1.5b', 'Qwen3-Coder-30B', 'deepseek-coder-v2', 'starcoder2-3b', 'mellum-4b']) assert.ok(supportsFim(model), model);
});

test('se descarta lo que mezcla otro lenguaje', () => {
  assert.equal(cleanCompletion('const x = () => {', { language: 'python' }), '');
  assert.equal(cleanCompletion('def suma(a, b):', { language: 'javascript' }), '');
  assert.equal(cleanCompletion('function f() {}', { language: 'css' }), '');
  assert.equal(cleanCompletion('return a\n</script>', { language: 'javascript' }), 'return a');
  assert.equal(cleanCompletion('def suma(a, b):', { language: 'python' }), 'def suma(a, b):');
});

test('el lenguaje es el del cursor, no el del archivo', async () => {
  const doc = '<p></p>\n<script>\nconst a = 1;\n</script>\n';
  const html = await LanguageDescription.matchFilename(kuroLanguages, 'a.html').load();
  const state = EditorState.create({ doc, extensions: [html, languageCompletions] });
  ensureSyntaxTree(state, doc.length, 5000);
  assert.equal(cursorLanguage(state, doc.indexOf('const') + 5, 'HTML'), 'javascript');
  assert.equal(cursorLanguage(state, 3, 'HTML'), 'html');
});

test('escribir lo sugerido hace avanzar el texto fantasma', () => {
  const ghost = { pos: 4, text: 'turn 1' };
  assert.deepEqual(advanceGhost(ghost, 4, 4, 't'), { pos: 5, text: 'urn 1' });
  assert.equal(advanceGhost(ghost, 4, 4, 'x'), null);
  assert.equal(advanceGhost(ghost, 2, 2, 't'), null);
});

test('la caché sirve mientras lo tecleado coincida', () => {
  const cache = createFimCache();
  const at = (doc) => (from, to) => doc.slice(from, to);
  cache.put('k', 2, 're', ';', 'turn 1');
  assert.equal(cache.get('k', 2, at('re;')), 'turn 1');
  assert.equal(cache.get('k', 4, at('retu;')), 'rn 1');
  assert.equal(cache.get('k', 4, at('rexx;')), null);
  assert.equal(cache.get('k', 2, at('xx;')), null);
  assert.equal(cache.get('k', 2, at('re)')), null);
  assert.equal(cache.get('otro', 2, at('re;')), null);
});

test('espera corta en los límites y larga a mitad de palabra', () => {
  for (const char of ['\n', ' ', '{', ':']) assert.equal(debounceFor(char), 260);
  assert.equal(debounceFor('a'), 420);
});

/** Vista mínima: estado y dispatch, sin DOM. */
function viewWith(text, ghostText) {
  const view = {
    state: EditorState.create({ doc: text, selection: { anchor: text.length }, extensions: [ghostField] }),
    dispatch(spec) {
      this.state = this.state.update(spec).state;
    },
  };
  if (ghostText) view.dispatch({ effects: setGhost.of({ pos: text.length, text: ghostText }) });
  return view;
}

test('Tab con la lista abierta acepta la sugerencia y no el texto fantasma', () => {
  const calls = [];
  const step = (name, result) => () => (calls.push(name), result);
  const run = (popupOpen, completion) =>
    tabChain({ popupOpen: () => popupOpen, completion: step('lista', completion), ghost: step('fantasma', true), snippet: step('snippet', false), indent: step('sangría', true) })({});
  run(true, true);
  assert.deepEqual(calls.splice(0), ['lista']);
  // Recién abierta, CodeMirror aún no deja aceptar: tampoco entonces entra el fantasma.
  run(true, false);
  assert.deepEqual(calls.splice(0), ['lista', 'snippet', 'sangría']);
  run(false, false);
  assert.deepEqual(calls, ['lista', 'fantasma']);
});

test('Tab real con la lista cerrada acepta todo el texto fantasma', () => {
  const view = viewWith('re', 'turn 1;');
  assert.equal(runTab(view), true);
  assert.equal(view.state.doc.toString(), 'return 1;');
  assert.equal(view.state.field(ghostField), null);
});

test('Ctrl+flecha acepta palabra a palabra', () => {
  assert.equal(nextWord(' foo.bar'), ' foo');
  const view = viewWith('x', ' = foo(1)');
  acceptGhostWord(view);
  assert.equal(view.state.doc.toString(), 'x =');
  assert.equal(view.state.field(ghostField).text, ' foo(1)');
  acceptGhost(view);
  assert.equal(view.state.doc.toString(), 'x = foo(1)');
});

test('el texto fantasma cae al mover el cursor', () => {
  const view = viewWith('abc', 'def');
  view.dispatch({ selection: { anchor: 0 } });
  assert.equal(view.state.field(ghostField), null);
});

test('el autocompletado se pausa solo si el agente y él son locales', () => {
  const on = (extra) => cfg({ pauseWithAgent: true, ...extra });
  assert.ok(pausesCompletion(on(), 'lmstudio'));
  assert.ok(pausesCompletion(on(), 'ollama'));
  assert.ok(!pausesCompletion(on(), 'google'));
  assert.ok(!pausesCompletion(on(), null));
  // Activada por defecto; quien la apagó a propósito la conserva apagada.
  assert.ok(pausesCompletion(cfg(), 'lmstudio'));
  assert.ok(!pausesCompletion(cfg({ pauseWithAgent: false }), 'lmstudio'));
  assert.equal(parseSettings('{"aiInlineCompletion": {"pauseWithAgent": false}}').aiInlineCompletion.pauseWithAgent, false);
  assert.ok(!pausesCompletion(on({ provider: 'openai' }), 'lmstudio'));
});

test('la IA y la nube nacen apagadas y un proyecto no puede encenderlas', () => {
  assert.deepEqual(parseSettings('{"aiInlineCompletion": {}}').aiInlineCompletion, normalizeInline());
  assert.equal(normalizeInline().enabled, false);
  assert.equal(normalizeInline().allowCloud, false);
  assert.equal(parseSettings('{"aiInlineCompletion": {"enabled": true, "allowCloud": true}}', { project: true }).aiInlineCompletion, undefined);
});
