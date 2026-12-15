import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBody } from '../src/agent-protocol.js';
import { changedCount, createPlanGate, formatPlanFeedback, needsPlanReview, openChanges, planMarkdown, samePlan, taskChanges } from '../src/review-helpers.js';

const file = (path) => [path.toLowerCase(), { path }];
const decision = (path, status) => [path.toLowerCase(), { path, status }];

test('la lista consolidada reúne aplicados y propuestos, una fila por archivo', () => {
  const changes = taskChanges(
    new Map([file('C:\\p\\B.js'), file('C:\\p\\a.js')]),
    [{ path: 'C:\\p\\c.js', before: null }, { path: 'C:\\p\\a.js', before: 'x' }],
  );
  assert.deepEqual(changes.map((c) => [c.path, c.status]), [['C:\\p\\a.js', 'pending'], ['C:\\p\\B.js', 'applied'], ['C:\\p\\c.js', 'pending']]);
  assert.equal(changes[2].isNew, true);
  assert.equal(changedCount(changes), 3);
  assert.equal(openChanges(changes).length, 3);
});

test('aceptar, rechazar y revertir cambian el estado y el recuento', () => {
  const changes = taskChanges(
    new Map([file('a.js'), file('b.js')]),
    [],
    new Map([decision('a.js', 'accepted'), decision('b.js', 'reverted'), decision('c.js', 'rejected')]),
  );
  assert.deepEqual(changes.map((c) => c.status), ['accepted', 'reverted', 'rejected']);
  assert.equal(changedCount(changes), 1);
  assert.deepEqual(openChanges(changes), []);
  assert.deepEqual(taskChanges(new Map()), []);
});

test('los comentarios se atan a su paso y llegan al agente en el siguiente turno', () => {
  const steps = ['Leer math.js', 'Cambiar add', 'Probar'];
  const feedback = formatPlanFeedback(steps, new Map([[1, '  no toques la firma '], [0, ''], [9, 'fuera']]), 'sin dependencias');
  assert.match(feedback, /NOT approved/);
  assert.match(feedback, /- Step 2 \("Cambiar add"\): no toques la firma\n- Whole plan: sin dependencias\n/);
  assert.ok(!feedback.includes('Step 1') && !feedback.includes('fuera'));
  assert.equal(formatPlanFeedback(steps, new Map([[0, '   ']])), '');

  const history = [
    { role: 'user', text: 'arregla add' },
    { role: 'assistant', text: '', calls: [{ id: '1', name: 'set_plan', args: { steps } }] },
    { role: 'tool', id: '1', name: 'set_plan', result: feedback },
  ];
  const body = buildBody('lmstudio', { model: 'm', system: 's', history, tools: [] });
  assert.deepEqual(body.messages.at(-1), { role: 'tool', tool_call_id: '1', content: feedback });
});

test('cuándo se revisa el plan', () => {
  assert.ok(needsPlanReview({ mode: 'agent', permissions: 'review' }));
  assert.ok(needsPlanReview({ mode: 'agent', permissions: 'turbo', reviewPlan: true }));
  assert.ok(!needsPlanReview({ mode: 'agent', permissions: 'auto', reviewPlan: false }));
  assert.ok(!needsPlanReview({ mode: 'ask', permissions: 'review', reviewPlan: true }));
});

test('sin set_plan: un reintento automático y después decide el usuario', () => {
  const on = { required: true, approved: false };
  const gate = createPlanGate();
  // Leer nunca se bloquea.
  assert.equal(gate.check('read_file', 0, on), 'run');
  assert.ok(!gate.stuck(on));
  // Dos escrituras en la misma respuesta cuentan como un solo intento.
  assert.equal(gate.check('edit_file', 0, on), 'retry');
  assert.equal(gate.check('write_file', 0, on), 'retry');
  assert.ok(gate.stuck(on));
  assert.equal(gate.check('edit_file', 1, on), 'ask');
  gate.allow();
  assert.ok(gate.allowed && !gate.stuck(on));
  assert.equal(gate.check('run_command', 2, on), 'run');

  const denied = createPlanGate();
  denied.check('create_file', 0, on);
  denied.close();
  assert.equal(denied.check('create_file', 1, on), 'refuse');
  assert.ok(!denied.stuck(on));

  // Con plan aprobado o sin revisión no se interpone.
  assert.equal(createPlanGate().check('edit_file', 0, { required: true, approved: true }), 'run');
  assert.equal(createPlanGate().check('edit_file', 0, { required: false, approved: false }), 'run');
});

test('marcar avance no pide otra aprobación, cambiar un paso sí', () => {
  assert.ok(samePlan(['Leer  a', 'Editar'], ['leer a', 'Editar ']));
  assert.ok(!samePlan(['Leer a'], ['Leer a', 'Borrar b']));
  assert.ok(!samePlan(null, ['x']));
  assert.match(planMarkdown('tarea', ['uno', 'dos']), /^# Plan\n\ntarea\n\n## Step 1\n\nuno\n\n## Step 2\n\ndos\n/);
});
