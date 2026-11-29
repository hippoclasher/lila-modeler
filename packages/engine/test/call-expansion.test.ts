/**
 * R-PLAN-6 — a call activity marked `lila:expand="true"` runs the process it calls, in place
 * (`docs/SEMANTICS.md` § 4). A process called once runs exactly as the same process drawn
 * embedded with the same ids (R-PLAN-5); called twice, each copy's ids are qualified with the call
 * activity's id and an entry for the id of the called model reaches both. Without the mark, or
 * without the project's other processes, a call activity is still a task with its own duration
 * (R-PLAN-4).
 */
import { describe, expect, test } from 'vitest';

import { expandCallActivities, inPlaceCallers } from '../src/bpmn/expand-calls.js';
import { parseBpmn } from '../src/bpmn/parse.js';
import { validate } from '../src/bpmn/validate.js';
import { validateBpmnModel } from '../src/bpmn/validate-report.js';
import type { ProcessIR } from '../src/core/ir.js';
import type { SimScenario } from '../src/core/sim.js';
import { simulate } from '../src/index.js';
import { ScenarioSchema, scenarioErrors, validateScenario } from '../src/scenario.js';

const NS = 'xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:lila="https://lila-modeler.org/schema/bpmn/1"';

const EMBEDDED = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions ${NS} id="D" targetNamespace="urn:lila:test">
  <bpmn:process id="P" isExecutable="true">
    <bpmn:startEvent id="Start" />
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="A" />
    <bpmn:task id="A" />
    <bpmn:sequenceFlow id="F2" sourceRef="A" targetRef="Sub" />
    <bpmn:subProcess id="Sub" name="Repair">
      <bpmn:startEvent id="S_in" />
      <bpmn:sequenceFlow id="G1" sourceRef="S_in" targetRef="X" />
      <bpmn:exclusiveGateway id="X" />
      <bpmn:sequenceFlow id="G2" sourceRef="X" targetRef="B" />
      <bpmn:sequenceFlow id="G3" sourceRef="X" targetRef="C" />
      <bpmn:task id="B" />
      <bpmn:task id="C" />
      <bpmn:sequenceFlow id="G4" sourceRef="B" targetRef="E_in" />
      <bpmn:sequenceFlow id="G5" sourceRef="C" targetRef="E_in" />
      <bpmn:endEvent id="E_in" />
    </bpmn:subProcess>
    <bpmn:sequenceFlow id="F3" sourceRef="Sub" targetRef="End" />
    <bpmn:endEvent id="End" />
  </bpmn:process>
</bpmn:definitions>`;

const caller = (calls: string, expand = true) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions ${NS} id="D" targetNamespace="urn:lila:test">
  <bpmn:process id="P" isExecutable="true">
    <bpmn:startEvent id="Start" />
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="A" />
    <bpmn:task id="A" />
    ${calls.replaceAll('EXPAND', expand ? ' lila:expand="true"' : '')}
    <bpmn:endEvent id="End" />
  </bpmn:process>
</bpmn:definitions>`;

const ONE_CALL = `<bpmn:sequenceFlow id="F2" sourceRef="A" targetRef="Sub" />
    <bpmn:callActivity id="Sub" name="Repair" calledElement="Q"EXPAND />
    <bpmn:sequenceFlow id="F3" sourceRef="Sub" targetRef="End" />`;

const TWO_CALLS = `<bpmn:sequenceFlow id="F2" sourceRef="A" targetRef="Sub" />
    <bpmn:callActivity id="Sub" name="Repair" calledElement="Q"EXPAND />
    <bpmn:sequenceFlow id="F3" sourceRef="Sub" targetRef="Again" />
    <bpmn:callActivity id="Again" name="Repair again" calledElement="Q"EXPAND />
    <bpmn:sequenceFlow id="F4" sourceRef="Again" targetRef="End" />`;

// The called model in another file, with the default namespace: the prefixes must not matter.
const CALLED = `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" id="DQ" targetNamespace="urn:lila:test">
  <process id="Q" name="Repair">
    <laneSet id="LS"><lane id="L1" name="Workshop"><flowNodeRef>B</flowNodeRef></lane></laneSet>
    <startEvent id="S_in" />
    <sequenceFlow id="G1" sourceRef="S_in" targetRef="X" />
    <exclusiveGateway id="X" />
    <sequenceFlow id="G2" sourceRef="X" targetRef="B" />
    <sequenceFlow id="G3" sourceRef="X" targetRef="C" />
    <task id="B" />
    <task id="C" />
    <sequenceFlow id="G4" sourceRef="B" targetRef="E_in" />
    <sequenceFlow id="G5" sourceRef="C" targetRef="E_in" />
    <endEvent id="E_in" />
  </process>
</definitions>`;

const called = new Map([['Q', CALLED]]);
const constant = (value: number) => ({ type: 'constant', value });
const exponential = (mean: number) => ({ type: 'exponential', mean });

function scenario(elements: Record<string, unknown>) {
  return ScenarioSchema.parse({
    version: 1,
    name: 'Calls',
    model: 'model.bpmn',
    run: { start: '2026-09-07T08:00:00Z', duration: 20000, seed: 11, replications: 2 },
    elements: {
      Start: { interTriggerTimer: exponential(300) },
      A: { processingTime: exponential(100) },
      B: { processingTime: exponential(200) },
      C: { processingTime: exponential(50) },
      G2: { probability: 0.3 },
      G3: { probability: 0.7 },
      ...elements,
    },
  });
}

async function model(xml: string, options: Parameters<typeof parseBpmn>[1] = {}): Promise<ProcessIR> {
  const parsed = await parseBpmn(xml, options);
  expect(validate(parsed.ir, { unsupported: parsed.unsupported, callProblems: parsed.callProblems }).errors).toEqual([]);
  return parsed.ir;
}

function run(ir: ProcessIR, elements: Record<string, unknown> = {}) {
  const s = scenario(elements);
  expect(scenarioErrors(validateScenario(s, ir))).toEqual([]);
  return simulate(ir, s as unknown as SimScenario, { log: false });
}

describe('R-PLAN-6 — call activities that run the process they call', () => {
  test('called once, it runs exactly as the same process drawn embedded', async () => {
    const embedded = run(await model(EMBEDDED));
    const expanded = run(await model(caller(ONE_CALL), { called }));
    expect(expanded).toEqual(embedded);
  });

  test('without the mark, or without the other processes, a call activity is a task (R-PLAN-4)', async () => {
    const unmarked = await model(caller(ONE_CALL, false), { called });
    expect(unmarked.nodes['Sub']?.type).toBe('task');
    const alone = await model(caller(ONE_CALL));
    expect(alone.nodes['Sub']?.type).toBe('task');
  });

  test('called twice, each copy is qualified and an entry for the called id reaches both', async () => {
    const ir = await model(caller(TWO_CALLS), { called });
    expect(Object.keys(ir.nodes).sort()).toEqual(
      ['A', 'Again__B', 'Again__C', 'Again__X', 'End', 'Start', 'Sub__B', 'Sub__C', 'Sub__X'].sort(),
    );
    expect(ir.source.qualifiedIds?.['Again__B']).toBe('B');
    expect(ir.source.calls).toEqual({ Sub: 'Q', Again: 'Q' });
    const result = run(ir);
    expect(result.elements['Sub__B']!.completed).toBeGreaterThan(0);
    expect(result.elements['Again__B']!.completed).toBeGreaterThan(0);
    // An entry of the copy's own wins over the shared one.
    const slower = run(ir, { Again__B: { processingTime: constant(5000) } });
    expect(slower.elements['Again__B']!.processing.mean).toBe(5000);
    expect(slower.elements['Sub__B']!.processing.mean).not.toBe(5000);
  });

  test('an id the caller already uses qualifies the copy even when it is called once', async () => {
    const clash = caller(ONE_CALL).replace('<bpmn:task id="A" />', '<bpmn:task id="A" />').replace(/"A"/g, '"B"');
    const ir = await model(clash, { called });
    expect(ir.nodes['B']).toBeDefined();
    expect(ir.nodes['Sub__B']).toBeDefined();
  });

  test('a process that is not in the project, a cycle and a loop marker are E-LLAMADA', async () => {
    const missing = await validateBpmnModel(caller(ONE_CALL).replace('calledElement="Q"', 'calledElement="Nope"'), { called });
    expect(missing.errors.map((e) => [e.code, e.id])).toEqual([['E-LLAMADA', 'Sub']]);

    const selfCalling = CALLED.replace('<task id="C" />', '<callActivity id="C" calledElement="Q" lila:expand="true" xmlns:lila="https://lila-modeler.org/schema/bpmn/1" />');
    const cycle = expandCallActivities(caller(ONE_CALL), new Map([['Q', selfCalling]]));
    expect(cycle.problems.map((p) => p.kind)).toEqual(['ciclo']);

    const looped = caller(ONE_CALL).replace(
      '<bpmn:callActivity id="Sub" name="Repair" calledElement="Q" lila:expand="true" />',
      '<bpmn:callActivity id="Sub" name="Repair" calledElement="Q" lila:expand="true"><bpmn:standardLoopCharacteristics /></bpmn:callActivity>',
    );
    expect(expandCallActivities(looped, called).problems.map((p) => p.kind)).toEqual(['marcador']);
  });

  test('inPlaceCallers lists only the marked call activities of a process', () => {
    expect(inPlaceCallers(caller(TWO_CALLS), ['Q'])).toEqual(['Sub', 'Again']);
    expect(inPlaceCallers(caller(TWO_CALLS, false), ['Q'])).toEqual([]);
    expect(inPlaceCallers(caller(TWO_CALLS), ['Other'])).toEqual([]);
  });

  test('a scenario entry for the call activity itself is E-SUBPROC-PARAMETRO, as for an embedded one', async () => {
    const ir = await model(caller(ONE_CALL), { called });
    const problems = validateScenario(scenario({ Sub: { processingTime: constant(10) } }), ir);
    expect(problems.map((p) => p.code)).toContain('E-SUBPROC-PARAMETRO');
  });
});
