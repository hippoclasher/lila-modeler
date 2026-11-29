/**
 * R-ARR-12 — arrival phases (`docs/SEMANTICS.md` § 10).
 *
 * With constant times the arrival instants can be written down by hand: base 100 s, a phase of
 * 10 s from 250 s, and back to 100 s from 280 s gives 0, 100, 200, then the draw of 300 lands past
 * 250 and is drawn again from there: 260, 270, then 280 lands on the next phase and is drawn again
 * from 280: 380. The lint rejects phases without a base, out of order, or off a start.
 */
import { describe, expect, test } from 'vitest';

import { parseBpmn } from '../src/bpmn/parse.js';
import { validate } from '../src/bpmn/validate.js';
import type { ProcessIR } from '../src/core/ir.js';
import type { SimScenario } from '../src/core/sim.js';
import { simulate } from '../src/index.js';
import { ScenarioSchema, scenarioErrors, validateScenario } from '../src/scenario.js';

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="D" targetNamespace="urn:lila:test">
  <bpmn:process id="P" isExecutable="true">
    <bpmn:startEvent id="Start" />
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="Task" />
    <bpmn:task id="Task" />
    <bpmn:sequenceFlow id="F2" sourceRef="Task" targetRef="End" />
    <bpmn:endEvent id="End" />
  </bpmn:process>
</bpmn:definitions>`;

async function ir(): Promise<ProcessIR> {
  const { ir: parsed, unsupported } = await parseBpmn(XML);
  expect(validate(parsed, { unsupported }).errors).toEqual([]);
  return parsed;
}

const constant = (value: number) => ({ type: 'constant', value });

function scenario(start: Record<string, unknown>, duration = 400, extra: Record<string, unknown> = {}) {
  return {
    version: 1,
    name: 'Phases',
    model: 'model.bpmn',
    run: { start: '2026-09-07T08:00:00Z', duration, seed: 3, replications: 1 },
    elements: { Start: start, Task: { processingTime: constant(1) }, ...extra },
  };
}

async function started(start: Record<string, unknown>, duration = 400): Promise<number> {
  const model = await ir();
  const parsed = ScenarioSchema.parse(scenario(start, duration));
  expect(scenarioErrors(validateScenario(parsed, model))).toEqual([]);
  return simulate(model, parsed as unknown as SimScenario).elements.Start!.completed;
}

async function lint(start: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const parsed = ScenarioSchema.parse(scenario(start, 400, extra));
  return validateScenario(parsed, await ir()).filter((p) => p.severity === 'error');
}

describe('R-ARR-12 — arrival phases', () => {
  test('without phases nothing changes: 0, 100, 200, 300', async () => {
    expect(await started({ interTriggerTimer: constant(100) })).toBe(4);
  });

  test('a phase changes the cadence from its start and a draw past a boundary is drawn again', async () => {
    // 0, 100, 200 | 260, 270 | 380
    const phases = [
      { from: 250, interTriggerTimer: constant(10) },
      { from: 280, interTriggerTimer: constant(100) },
    ];
    expect(await started({ interTriggerTimer: constant(100), arrivalPhases: phases })).toBe(6);
    // One phase to the end: 0, 100, 200, 260, 270, …, 390.
    expect(await started({ interTriggerTimer: constant(100), arrivalPhases: phases.slice(0, 1) })).toBe(17);
  });

  test('triggerCount counts the arrivals of every phase together', async () => {
    const phases = [{ from: 250, interTriggerTimer: constant(10) }];
    expect(await started({ interTriggerTimer: constant(100), arrivalPhases: phases, triggerCount: 5 })).toBe(5);
  });

  test('exponential phases raise the rate by the expected share, and the run is deterministic', async () => {
    const run = (phases: unknown) => started({ interTriggerTimer: { type: 'exponential', mean: 100 }, arrivalPhases: phases }, 200_000);
    const phases = [
      { from: 50_000, interTriggerTimer: { type: 'exponential', mean: 50 } },
      { from: 150_000, interTriggerTimer: { type: 'exponential', mean: 100 } },
    ];
    const n = await run(phases);
    // 100 000 s at 1/100 and 100 000 s at 1/50: 3 000 expected.
    expect(n).toBeGreaterThan(2_800);
    expect(n).toBeLessThan(3_200);
    expect(await run(phases)).toBe(n);
  });

  test('phases need the base cadence, begin in order and only on a start', async () => {
    const codes = async (start: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      (await lint(start, extra)).map((p) => `${p.code} ${p.path}`);
    expect(await codes({ triggerCount: 3, arrivalPhases: [{ from: 10, interTriggerTimer: constant(1) }] })).toEqual([
      'E-FASES-LLEGADA elements.Start.arrivalPhases',
    ]);
    expect(
      await codes({
        interTriggerTimer: constant(100),
        arrivalPhases: [
          { from: 50, interTriggerTimer: constant(1) },
          { from: 50, interTriggerTimer: constant(2) },
        ],
      }),
    ).toEqual(['E-FASES-LLEGADA elements.Start.arrivalPhases.1.from']);
    expect(
      await codes({ interTriggerTimer: constant(100) }, { Task: { processingTime: constant(1), arrivalPhases: [{ from: 5, interTriggerTimer: constant(1) }] } }),
    ).toEqual(['E-CAMPO-NO-APLICA elements.Task.arrivalPhases']);
    expect(() => ScenarioSchema.parse(scenario({ interTriggerTimer: constant(1), arrivalPhases: [{ from: 0, interTriggerTimer: constant(1) }] }))).toThrow();
  });
});
