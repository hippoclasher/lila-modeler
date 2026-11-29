/**
 * R-MSG-3 — an intermediate message catch event on its own (`docs/SEMANTICS.md` § 9.2).
 *
 * The oracle is the intermediate timer: the same diagram drawn with a message catch event and with
 * a timer catch event, with the same ids and the same times, must give byte-identical results.
 * A catch event with two outgoing flows, and the message branch of an event-based gateway that is
 * outside the profile, stay `E-NOSOP`.
 */
import { describe, expect, test } from 'vitest';

import { parseBpmn } from '../src/bpmn/parse.js';
import { validate } from '../src/bpmn/validate.js';
import type { ProcessIR } from '../src/core/ir.js';
import type { SimScenario } from '../src/core/sim.js';
import { simulate } from '../src/index.js';
import { ScenarioSchema, scenarioErrors, validateScenario } from '../src/scenario.js';

type Trigger = 'timer' | 'message';

function definitions(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="D" targetNamespace="urn:lila:test">
  <bpmn:message id="Message_Approval" name="Approval" />
  <bpmn:process id="Process_Repair" isExecutable="true">
${body}
  </bpmn:process>
</bpmn:definitions>`;
}

function catchEvent(id: string, trigger: Trigger): string {
  const definition =
    trigger === 'timer'
      ? `<bpmn:timerEventDefinition id="Def_${id}" />`
      : `<bpmn:messageEventDefinition id="Def_${id}" messageRef="Message_Approval" />`;
  return `<bpmn:intermediateCatchEvent id="${id}">${definition}</bpmn:intermediateCatchEvent>`;
}

/** Plan, wait for the customer's approval, repair: the wait is the only element that changes. */
const repair = (trigger: Trigger): string =>
  definitions(`    <bpmn:startEvent id="Start" />
    <bpmn:sequenceFlow id="Flow_Start_Plan" sourceRef="Start" targetRef="Task_Plan" />
    <bpmn:task id="Task_Plan" />
    <bpmn:sequenceFlow id="Flow_Plan_Wait" sourceRef="Task_Plan" targetRef="Event_Approval" />
    ${catchEvent('Event_Approval', trigger)}
    <bpmn:sequenceFlow id="Flow_Wait_Repair" sourceRef="Event_Approval" targetRef="Task_Repair" />
    <bpmn:task id="Task_Repair" />
    <bpmn:sequenceFlow id="Flow_Repair_End" sourceRef="Task_Repair" targetRef="End" />
    <bpmn:endEvent id="End" />`);

const SCENARIO = {
  version: 1,
  name: 'Repair',
  model: 'model.bpmn',
  run: { start: '2026-09-07T08:00:00+01:00', seed: 11, replications: 3 },
  resources: { desk: { capacity: 1, costPerHour: 50 }, technician: { capacity: 2, costPerHour: 80 } },
  elements: {
    Start: { interTriggerTimer: { type: 'exponential', mean: 900 }, triggerCount: 60 },
    Task_Plan: { processingTime: { type: 'triangular', min: 120, mode: 300, max: 600 }, resources: [{ ref: 'desk' }] },
    Event_Approval: { processingTime: { type: 'exponential', mean: 3600 } },
    Task_Repair: { processingTime: { type: 'normal', mean: 1800, sd: 300 }, resources: [{ ref: 'technician' }] },
  },
};

async function parsed(xml: string): Promise<{ ir: ProcessIR; errors: unknown[]; messages: string[] }> {
  const { ir, unsupported } = await parseBpmn(xml);
  const errors = validate(ir, { unsupported }).errors;
  return { ir, errors, messages: errors.map((e) => (e as { message: string }).message) };
}

function run(ir: ProcessIR) {
  const scenario = ScenarioSchema.parse(SCENARIO);
  expect(scenarioErrors(validateScenario(scenario, ir))).toEqual([]);
  return simulate(ir, scenario as unknown as SimScenario);
}

describe('R-MSG-3 — a message catch event on its own', () => {
  test('is a `timer` node with the same edges as an intermediate timer', async () => {
    const message = await parsed(repair('message'));
    const timer = await parsed(repair('timer'));
    expect(message.errors).toEqual([]);
    expect(message.ir.nodes.Event_Approval?.type).toBe('timer');
    expect(message.ir.nodes).toEqual(timer.ir.nodes);
    expect(message.ir.flows).toEqual(timer.ir.flows);
  });

  test('gives byte-identical results to an intermediate timer with the same id and time', async () => {
    const withMessage = run((await parsed(repair('message'))).ir);
    const withTimer = run((await parsed(repair('timer'))).ir);
    expect(JSON.stringify(withMessage)).toBe(JSON.stringify(withTimer));
    // Not vacuous: the wait was passed and took time.
    expect(withMessage.elements.Event_Approval!.completed).toBeGreaterThan(0);
    expect(withMessage.process.cycleTime.mean).toBeGreaterThan(3600);
  });

  test('with two outgoing flows it stays outside the profile', async () => {
    const xml = repair('message').replace(
      '<bpmn:task id="Task_Repair" />',
      '<bpmn:task id="Task_Repair" />\n    <bpmn:sequenceFlow id="Flow_Wait_End" sourceRef="Event_Approval" targetRef="End" />',
    );
    const { messages } = await parsed(xml);
    expect(messages.some((m) => m.includes('Event_Approval') && /message event|evento de mensaje/.test(m))).toBe(true);
  });

  test('as the branch of an event-based gateway outside the profile it stays out with it', async () => {
    const xml = definitions(`    <bpmn:startEvent id="Start" />
    <bpmn:sequenceFlow id="Flow_Start_Gate" sourceRef="Start" targetRef="Gate" />
    <bpmn:eventBasedGateway id="Gate" />
    <bpmn:sequenceFlow id="Flow_Gate_Msg" sourceRef="Gate" targetRef="Event_Approval" />
    <bpmn:sequenceFlow id="Flow_Gate_Task" sourceRef="Gate" targetRef="Task_Other" />
    ${catchEvent('Event_Approval', 'message')}
    <bpmn:task id="Task_Other" />
    <bpmn:sequenceFlow id="Flow_Msg_End" sourceRef="Event_Approval" targetRef="End" />
    <bpmn:sequenceFlow id="Flow_Other_End" sourceRef="Task_Other" targetRef="End" />
    <bpmn:endEvent id="End" />`);
    const { messages } = await parsed(xml);
    expect(messages.some((m) => m.includes('Gate'))).toBe(true);
    expect(messages.some((m) => m.includes('Event_Approval') && /message event|evento de mensaje/.test(m))).toBe(true);
  });
});
