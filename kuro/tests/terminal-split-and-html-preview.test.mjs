import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPreviewHtml, createRefresher, fitViewport, isLocalRef, resolveRef, SANDBOX, touchesPreview } from '../src/html-preview.js';
import { parseSettings } from '../src/settings-helpers.js';
import {
  createLayout, debounce, focusedPane, focusPane, focusStep, MAX_PANES, removePane, resizeDivider, resolveDefaultProfile, splitPane,
} from '../src/terminal-layout.js';

const total = (layout) => layout.sizes.reduce((sum, size) => sum + size, 0);
const three = () => splitPane(splitPane(createLayout('a'), 'b'), 'c');

test('dividir pone el panel a la derecha del que tiene el foco, hasta tres', () => {
  const two = splitPane(createLayout('a'), 'b');
  assert.deepEqual(two.panes, ['a', 'b']);
  assert.equal(focusedPane(two), 'b');
  assert.deepEqual(splitPane(focusPane(two, 'a'), 'c').panes, ['a', 'c', 'b']);
  const full = three();
  assert.equal(full.panes.length, MAX_PANES);
  assert.equal(splitPane(full, 'd'), full);
  assert.ok(Math.abs(total(full) - 1) < 1e-9);
});

test('el foco se mueve sin salirse y no cambia con un panel ajeno', () => {
  const layout = three();
  assert.equal(focusedPane(focusStep(layout, 1)), 'a');
  assert.equal(focusedPane(focusStep(focusPane(layout, 'a'), -1)), 'c');
  assert.equal(focusPane(layout, 'zz'), layout);
});

test('cerrar un panel reparte su ancho y deja el foco en un vecino', () => {
  const layout = three();
  const closed = removePane(focusPane(layout, 'b'), 'b');
  assert.deepEqual(closed.panes, ['a', 'c']);
  assert.equal(focusedPane(closed), 'a');
  assert.ok(Math.abs(total(closed) - 1) < 1e-9);
  // Cerrar otro panel no roba el foco.
  assert.equal(focusedPane(removePane(layout, 'a')), 'c');
  assert.equal(removePane(createLayout('a'), 'a'), null);
  assert.equal(removePane(layout, 'zz'), layout);
});

test('el divisor no deja paneles por debajo del mínimo', () => {
  const two = splitPane(createLayout('a'), 'b');
  const rounded = (delta) => resizeDivider(two, 0, delta).sizes.map((size) => Math.round(size * 100) / 100);
  assert.deepEqual(rounded(5), [0.85, 0.15]);
  assert.deepEqual(rounded(-5), [0.15, 0.85]);
  assert.equal(resizeDivider(two, 1, 0.1), two);
  assert.equal(resizeDivider(two, 0, NaN), two);
});

test('perfil por defecto: ajuste, ajuste antiguo y PowerShell', () => {
  const list = [{ id: 'powershell' }, { id: 'cmd' }, { id: 'git-bash' }];
  assert.equal(resolveDefaultProfile(list, { 'terminal.defaultProfile': 'git-bash', terminalShell: 'cmd' }), 'git-bash');
  assert.equal(resolveDefaultProfile(list, { 'terminal.defaultProfile': 'gone', terminalShell: 'cmd' }), 'cmd');
  assert.equal(resolveDefaultProfile(list, { terminalShell: 'auto' }), 'powershell');
  assert.equal(resolveDefaultProfile([...list, { id: 'pwsh' }]), 'pwsh');
  assert.equal(resolveDefaultProfile([{ id: 'wsl' }]), 'wsl');
  assert.equal(resolveDefaultProfile([]), 'auto');
});

test('settings.json acepta terminal.defaultProfile y descarta valores raros', () => {
  assert.equal(parseSettings('{"terminal.defaultProfile":"git-bash"}')['terminal.defaultProfile'], 'git-bash');
  assert.equal('terminal.defaultProfile' in parseSettings('{"terminal.defaultProfile":"a b"}'), false);
  assert.equal('terminal.profiles' in parseSettings('{"terminal.profiles":[{"path":"x.exe"}]}', { project: true }), false);
});

test('debounce: varios cambios de tamaño dan un solo ajuste a los 50 ms', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const fit = debounce(() => (calls += 1), 50);
  fit();
  t.mock.timers.tick(30);
  fit();
  t.mock.timers.tick(49);
  assert.equal(calls, 0);
  t.mock.timers.tick(1);
  assert.equal(calls, 1);
  fit();
  fit.cancel();
  t.mock.timers.tick(100);
  assert.equal(calls, 1);
});

test('la vista previa espera 300 ms y respeta Auto-reload', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let renders = 0;
  const refresher = createRefresher(() => (renders += 1));
  refresher.changed();
  t.mock.timers.tick(200);
  refresher.changed();
  t.mock.timers.tick(299);
  assert.equal(renders, 0);
  t.mock.timers.tick(1);
  assert.equal(renders, 1);

  refresher.setAuto(false);
  refresher.changed();
  t.mock.timers.tick(1000);
  assert.equal(renders, 1);
  refresher.now();
  assert.equal(renders, 2);
  refresher.changed();
  refresher.setAuto(true);
  assert.equal(renders, 3, 'al reactivar se pinta lo pendiente');
});

test('el iframe no puede ser del mismo origen que la app', () => {
  assert.deepEqual(SANDBOX.split(' '), ['allow-scripts', 'allow-forms', 'allow-modals']);
});

test('solo se consideran locales las rutas sin esquema', () => {
  for (const href of ['https://cdn.example/x.js', '//cdn/x.js', 'data:text/css,a', 'C:\\x.css', '#top', '\\\\server\\x', 'file:///c:/x', '']) {
    assert.equal(isLocalRef(href), false, href);
  }
  assert.equal(isLocalRef('css/app.css'), true);
  assert.equal(resolveRef('C:\\site\\pages\\a.html', '../css/my%20app.css?v=2'), 'C:\\site\\css\\my app.css');
  assert.equal(resolveRef('C:\\site\\pages\\a.html', '/app.js', 'C:\\site'), 'C:\\site\\app.js');
  assert.equal(resolveRef('C:\\a.html', '../../../x.css'), 'C:\\x.css');
  assert.equal(resolveRef(null, 'x.css'), null);
});

test('incrusta CSS y JS locales, deja fuera lo remoto y anota lo que falta', async () => {
  const files = {
    'C:\\site\\css\\app.css': '@import "base.css"; body { background: url(../img/bg.png) }',
    'C:\\site\\css\\base.css': 'p { color: red }',
    'C:\\site\\img\\bg.png': 'png',
    'C:\\site\\app.js': 'document.title = "</script>"',
  };
  const asked = [];
  const source = [
    '<!doctype html><html><head>',
    '<link rel="stylesheet" href="css/app.css">',
    '<link rel="stylesheet" href="https://cdn.example/remote.css">',
    '<!-- <script src="commented.js"></script> -->',
    '</head><body>',
    '<script>const s = "<img src=inside.png>";</script>',
    '<script defer src="app.js"></script>',
    '<img src="missing.png" data-src="other.png">',
    '</body></html>',
  ].join('\n');
  const { html, assets, missing } = await buildPreviewHtml({
    source,
    docPath: 'C:\\site\\index.html',
    loadAsset: async (path) => {
      asked.push(path);
      if (!(path in files)) throw new Error('missing');
      return new TextEncoder().encode(files[path]);
    },
  });
  const decode = (text) => Buffer.from(text, 'base64').toString();
  const css = decode(/href="data:text\/css[^,]*,([^"]+)"/.exec(html)[1]);
  assert.match(css, /@import url\("data:text\/css/);
  assert.match(css, /url\("data:image\/png;base64,/);
  assert.equal(decode(/<script defer src="data:text\/javascript[^,]*,([^"]+)"/.exec(html)[1]), files['C:\\site\\app.js']);
  assert.ok(html.includes('https://cdn.example/remote.css'), 'lo remoto no se toca: la CSP lo bloquea');
  assert.ok(html.includes('<!-- <script src="commented.js"></script> -->'));
  assert.ok(html.includes('"<img src=inside.png>"'));
  assert.ok(html.indexOf('<!doctype') === 0 && html.indexOf('kuroPreviewScroll') > html.indexOf('<head>'));
  assert.deepEqual(missing, ['missing.png']);
  assert.deepEqual(asked.filter((path) => /commented|inside|other|remote/.test(path)), []);
  assert.ok(assets.includes('C:\\site\\css\\base.css') && assets.includes('C:\\site\\missing.png'));
  assert.equal(touchesPreview(['c:\\site\\css\\app.css'], assets), true);
  assert.equal(touchesPreview(['c:\\site\\notes.txt'], assets), false);
});

test('sin archivo en disco no se lee nada', async () => {
  const { assets, html } = await buildPreviewHtml({ source: '<link rel="stylesheet" href="a.css">', loadAsset: () => assert.fail('no debe leer') });
  assert.deepEqual(assets, []);
  assert.ok(html.includes('href="a.css"'));
});

test('el ancho del dispositivo se reduce para caber en el panel', () => {
  assert.deepEqual(fitViewport('mobile', 575, 400), { width: 375, height: 400, scale: 1, left: 100 });
  assert.deepEqual(fitViewport('desktop', 640, 400), { width: 1280, height: 800, scale: 0.5, left: 0 });
});
