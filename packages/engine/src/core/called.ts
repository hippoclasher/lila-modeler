/**
 * R-PLAN-6: how a scenario reaches the elements of a process expanded at a call activity. Lives in
 * `core/` because `simulate` applies it, and the web worker bundles `core/` only.
 */
import type { ProcessIR } from './ir.js';

/**
 * The scenario as the expanded IR reads it: an entry for an id of the called model applies to
 * every qualified copy (`<callActivityId>__<id>`) that has no entry of its own, and an entry that
 * only names such an id is dropped rather than unknown. Without qualified copies, the scenario
 * itself.
 */
export function withCalledParameters<S extends { elements?: Readonly<Record<string, unknown>> | undefined }>(
  scenario: S,
  ir: Pick<ProcessIR, 'nodes' | 'flows' | 'source'> & { subprocesses?: ProcessIR['subprocesses'] },
): S {
  const qualified = ir.source?.qualifiedIds;
  if (qualified === undefined || scenario.elements === undefined) return scenario;
  const entries = Object.entries(qualified);
  if (entries.length === 0) return scenario;
  const elements: Record<string, unknown> = { ...scenario.elements };
  const bases = new Set<string>();
  for (const [id, base] of entries) {
    bases.add(base);
    if (elements[id] === undefined && scenario.elements[base] !== undefined) elements[id] = scenario.elements[base];
  }
  const calls = new Set(Object.keys(ir.source.calls ?? {}));
  for (const base of bases) {
    const known = ir.nodes[base] !== undefined || ir.flows[base] !== undefined || calls.has(base) || ir.subprocesses?.[base] !== undefined;
    if (!known) delete elements[base];
  }
  return { ...scenario, elements };
}
