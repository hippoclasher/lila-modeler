/**
 * What the scenario panel may show for each kind of diagram element, and the two conversions the
 * form needs to stop being a JSON editor with labels (#332).
 *
 * Everything here is pure: no React, no engine, no DOM. `ScenarioPanel.tsx` is the only consumer,
 * and it is a lot easier to pin a table of "which fields apply to a task" in a `.test.ts` than
 * through jsdom.
 *
 * Three things live in this file:
 *
 * 1. `fieldsForKind`: the "Applies to" column of `docs/SCENARIO_FORMAT.md` § 2.5, as code. The
 *    linter already rejects a `probability` on a task (`E-PROB-EN-NODO`) and an
 *    `interTriggerTimer` on a gateway (`E-CAMPO-NO-APLICA`); this is the same table one step
 *    earlier, so the control is never offered in the first place.
 * 2. The presentation unit (`run.baseTimeUnit`, § 2.2 and R1/R2): every time is **stored in
 *    seconds** and only shown in the chosen unit. `esTiempoEnSegundos` says which paths are times.
 * 3. `run.start` (R8): splitting and composing `YYYY-MM-DDTHH:MM:SS±HH:MM`, so the field can be a
 *    `datetime-local` plus an offset instead of a free-text ISO string.
 */

/** Node kinds of the IR (`packages/engine/src/core/ir.ts`) plus the sequence flow. */
import type { PasoId } from './ids.js';
import { SECONDS_PER_UNIT } from '@lila-modeler/engine/format';

export type ClaseElemento =
  | 'start'
  | 'end'
  | 'terminate'
  | 'task'
  | 'xor'
  | 'or'
  | 'and'
  | 'eventGateway'
  | 'timer'
  | 'throw'
  | 'errorBoundary'
  | 'flow';

/**
 * The `elements[id]` fields that apply to `clase`, in the order § 2.5 lists them.
 *
 * `null` means "no idea": the diagram has not been parsed yet, or the id is not in the IR. Then
 * nothing is filtered — hiding every control because the IR is missing would leave the panel
 * unusable, and the linter is still there.
 *
 * A gateway gets `[]`: none of the element fields applies to it. Its outgoing flows' probability
 * is edited from the gateway view of the panel, which writes `elements[flowId].probability`.
 *
 * `marcadores` (ADR-033 § 1.7, #703) says what the class alone cannot: whether the task carries a
 * standard loop marker (`loop`) or a multi-instance marker (`instances`). Without it a task offers
 * neither, which is what the engine says of a task without the marker (`E-CAMPO-NO-APLICA`).
 */
export function fieldsForKind(
  clase: ClaseElemento | null,
  marcadores: MarcadoresTarea = SIN_MARCADORES,
): readonly string[] | null {
  switch (clase) {
    case 'task':
      return [
        'processingTime',
        ...(marcadores.bucle ? ['loop'] : []),
        ...(marcadores.multiInstancia ? ['instances'] : []),
        'resources',
        'selection',
        'fixedCost',
        'calendar',
      ];
    case 'start':
      return ['interTriggerTimer', 'arrivalPhases', 'triggerCount', 'calendar', 'fixedCost'];
    case 'timer':
      return ['processingTime', 'calendar', 'fixedCost'];
    case 'end':
    case 'terminate':
      return ['fixedCost'];
    case 'flow':
      // ADR-028: `conditions` only means something on a flow leaving a diverging XOR, and the
      // class alone does not say which; a flow elsewhere gets `E-CAMPO-NO-APLICA` from the lint.
      return ['probability', 'conditions'];
    // ADR-033 § 5: the share of the host's completions that leave through this boundary. Its
    // `processingTime`, `calendar` and `fixedCost` change nothing, so they are not offered.
    case 'errorBoundary':
      return ['errorProbability'];
    // ADR-033 R-THR-2: a none or message intermediate throw event is a milestone with no field of
    // its own; its `fixedCost` would charge nothing, as on a start or an end.
    case 'throw':
    case 'xor':
    case 'or':
    case 'and':
    // An event-based gateway takes no parameter of its own either: the race is run with the
    // `processingTime` of each branch event, which is edited on the event (SEMANTICS R-EVG-2).
    case 'eventGateway':
      return [];
    default:
      return null;
  }
}

/** The markers of a task that decide whether it offers `loop` or `instances` (ADR-033 § 3, § 4). */
export interface MarcadoresTarea {
  /** A standard loop marker: the IR node has `loop`. */
  bucle: boolean;
  /** A multi-instance marker, parallel or sequential: the IR node has `multiInstance`. */
  multiInstancia: boolean;
}

const SIN_MARCADORES: MarcadoresTarea = { bucle: false, multiInstancia: false };

/** The markers of `nodo`, an IR node (`ir.nodes[id]`), or none when there is no node. */
export function marcadoresDe(nodo: { loop?: unknown; multiInstance?: unknown } | undefined): MarcadoresTarea {
  return { bucle: nodo?.loop !== undefined, multiInstancia: nodo?.multiInstance !== undefined };
}

/* ------------------------------------------------------------------ *
 * #333: the steps, and which element fields belong to each
 * ------------------------------------------------------------------ */

/** § 4: no class declares them, the engine rejects them, the panel only offers to delete them. */
const RESERVADOS = new Set(['priority', 'preempt', 'batch', 'conditions']);

/**
 * The element fields each step of the Simulate panel owns (#333, regrouped in #396 and split in
 * six for Lote M). Every key of `ElementSchema` belongs to exactly one step, so no field becomes
 * unreachable by hiding the others:
 *
 * - `arrivals`: what a start event takes — how often a case arrives and how many do.
 * - `times`: how long each activity (and timer) takes and what it costs per case, how many times a
 *   looping task repeats and how many instances a multi-instance task runs (ADR-033 § 3, § 4),
 *   plus the reserved fields of § 4, which have no step of their own and are only ever shown to
 *   be deleted.
 * - `routes`: how the work branches — the probability and conditions of the flows, and the share
 *   of a host's completions that leave through an error boundary (ADR-033 § 5).
 * - `resources`: which pools a task takes, and `selection` (whether it needs all of them or any
 *   one, R14). The Lote M analysis put `selection` in Routes, but it is the resource choice of a
 *   task, not a gateway's: R14 rejects it without `resources`, so it lives next to them.
 * - `calendars`: which calendar an element follows.
 * - `run`: no element field at all; the step edits `run.*`.
 */
export const CAMPOS_DE_PASO: Record<PasoId, readonly string[]> = {
  arrivals: ['interTriggerTimer', 'arrivalPhases', 'triggerCount'],
  // ADR-033 § 3 and § 4: a task offers `loop` with a loop marker and `instances` with a
  // multi-instance marker (`fieldsForKind`); a `loop` problem (`E-BUCLE-SIN-SALIDA`) lands here.
  times: ['processingTime', 'fixedCost', 'priority', 'preempt', 'batch', 'loop', 'instances'],
  routes: ['probability', 'conditions', 'errorProbability'],
  resources: ['resources', 'selection'],
  calendars: ['calendar'],
  run: [],
};

/**
 * The fields the selected element offers in `paso`: its step's fields, kept only where they mean
 * something for `clase`. It is `fieldsForKind` composed with the table above, which is why a
 * task in Times offers `processingTime` and `fixedCost`, and a gateway offers nothing at all.
 *
 * With `clase === null` (no IR yet, or an id that is not in it) nothing is filtered by class —
 * same rule as `fieldsForKind` — and the step's own list is what comes out.
 */
export function fieldsForStep(
  paso: PasoId,
  clase: ClaseElemento | null,
  marcadores?: MarcadoresTarea,
): readonly string[] {
  const delPaso = CAMPOS_DE_PASO[paso];
  const delTipo = fieldsForKind(clase, marcadores);
  if (delTipo === null) return delPaso;
  // The reserved ones (§ 4) apply to no class and are drawn only when they are already written,
  // so they survive the filter: otherwise an inherited `priority` would have no step to be
  // deleted from.
  return delPaso.filter((campo) => delTipo.includes(campo) || RESERVADOS.has(campo));
}

/* ------------------------------------------------------------------ *
 * Presentation unit (§ 2.2 `baseTimeUnit`, R1 and R2)
 * ------------------------------------------------------------------ */

export type UnidadTiempo = 's' | 'min' | 'h' | 'day';

/** Seconds in one unit (the engine's table). `baseTimeUnit` is the only thing that scales a displayed time. */
export const SEGUNDOS_POR_UNIDAD: Readonly<Record<UnidadTiempo, number>> = SECONDS_PER_UNIT;

export function esUnidadTiempo(valor: unknown): valor is UnidadTiempo {
  return valor === 's' || valor === 'min' || valor === 'h' || valor === 'day';
}

/**
 * Distribution parameters that are a **time** when the distribution describes one (§ 3). The ones
 * left out are shapes and counts (`shape`, `scale`, `k`, `alpha`, `beta`, `n`, `p`) and the
 * `probability` of a `user` point: scaling those by the presentation unit would change the
 * distribution, not the way it is written.
 */
const PARAMETROS_DE_TIEMPO = new Set(['value', 'min', 'mode', 'max', 'mean', 'sd']);

/** `processingTime` and `interTriggerTimer` are the two distributions that measure time. */
const DISTRIBUCIONES_DE_TIEMPO = new Set(['processingTime', 'interTriggerTimer']);

/**
 * Whether the value at `ruta` is a duration in seconds, i.e. one to be shown in `baseTimeUnit`.
 *
 * `run.start` is not one of them (it is the only field that is not seconds, § 2.2) and neither
 * are the costs: `fixedCost` and `costPerHour` are money, and `costPerHour` is already per hour.
 */
export function esTiempoEnSegundos(ruta: readonly (string | number)[]): boolean {
  if (ruta.length === 2 && ruta[0] === 'run') {
    return ruta[1] === 'duration' || ruta[1] === 'warmup' || ruta[1] === 'serviceLevel';
  }
  if (ruta[0] !== 'elements' || ruta.length < 4) return false;
  // R-ARR-12: `arrivalPhases[i].from` is seconds since `run.start`, and each phase's
  // `interTriggerTimer` is a time like the start's own.
  if (ruta[2] === 'arrivalPhases') {
    if (ruta.length === 5) return ruta[4] === 'from';
    if (ruta[4] !== 'interTriggerTimer') return false;
  } else if (typeof ruta[2] !== 'string' || !DISTRIBUCIONES_DE_TIEMPO.has(ruta[2])) return false;
  const ultimo = ruta[ruta.length - 1];
  return typeof ultimo === 'string' && PARAMETROS_DE_TIEMPO.has(ultimo);
}

/**
 * Seconds → the number shown in `unidad`. `28800` s in `min` is `480`, not `480.0000000001`.
 *
 * ponytail: the round trip is pinned to 1e-6 s (a microsecond), which is far below the resolution
 * of anything the engine reports. Typing `0.0000001` days and getting `0` back is the ceiling;
 * the upgrade path is storing the unit alongside the number in the format, which v1 does not do.
 */
export function aUnidad(segundos: number, unidad: UnidadTiempo): number {
  return redondear(segundos / SEGUNDOS_POR_UNIDAD[unidad]);
}

/** The number typed in `unidad` → the seconds the file stores. */
export function aSegundos(valor: number, unidad: UnidadTiempo): number {
  return redondear(valor * SEGUNDOS_POR_UNIDAD[unidad]);
}

function redondear(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : n;
}

/* ------------------------------------------------------------------ *
 * `run.start` (R8): `YYYY-MM-DDTHH:MM:SS±HH:MM`
 * ------------------------------------------------------------------ */

/** Whole and half hours from −12:00 to +14:00: every offset in use today, and none invented. */
export const DESFASES: readonly string[] = (() => {
  const salida: string[] = [];
  for (let minutos = -12 * 60; minutos <= 14 * 60; minutos += 30) {
    const signo = minutos < 0 ? '-' : '+';
    const abs = Math.abs(minutos);
    salida.push(
      `${signo}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`,
    );
  }
  return salida;
})();

export interface PartesInstante {
  /** What a `datetime-local` holds: `YYYY-MM-DDTHH:MM:SS`, no offset. */
  fechaHora: string;
  /** `±HH:MM`. R8 requires it; without it the calendars have no timezone to be read in. */
  desfase: string;
}

const INSTANTE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?)([+-]\d{2}:\d{2})$/;

/** Splits an ISO instant with offset, or `null` if it is not one (then the panel falls back). */
export function partesInstante(valor: unknown): PartesInstante | null {
  if (typeof valor !== 'string') return null;
  const m = INSTANTE.exec(valor.trim());
  if (m === null) return null;
  const fechaHora = m[1]!.length === 16 ? `${m[1]!}:00` : m[1]!;
  return { fechaHora, desfase: m[2]! };
}

/**
 * The two controls → the string the schema validates. Seconds are filled in when the browser
 * omits them (`datetime-local` drops them unless a step asks for them).
 */
export function componerInstante(fechaHora: string, desfase: string): string {
  const limpio = fechaHora.trim();
  if (limpio === '') return '';
  return `${limpio.length === 16 ? `${limpio}:00` : limpio}${desfase}`;
}

/* ------------------------------------------------------------------ *
 * XOR split (§ 6 of `docs/SEMANTICS.md`, R-XOR-1…5)
 * ------------------------------------------------------------------ */

/** What an XOR split really weighs, once the undeclared flows take their share. */
export interface RepartoXor {
  /** Effective weight of each outgoing flow, in the order given. */
  pesos: number[];
  /** Their sum: what the gateway view shows as `Total`. */
  total: number;
  /** Whether R-XOR-4 would normalise the split (and warn). */
  avisa: boolean;
}

/**
 * The weights R-XOR-1…4 give an XOR split, from the `probability` each outgoing flow declares
 * (`undefined` = not declared, the `isDefault` flow included: the engine does not treat it
 * specially, it is just a flow without a number).
 *
 * Mirrors `packages/engine/src/scenario.ts::checkXorGateway` (R-XOR-4), which in turn mirrors
 * `core/sim.ts::xorWeights`: no declaration at all ⇒ `1/n` each (R-XOR-1); otherwise every
 * undeclared flow takes `max(0, 1 − declaredSum) / missing` (R-XOR-2 for one, R-XOR-3 for
 * several), and only then is the sum compared to 1. Summing just the declared numbers — which is
 * what the panel did before — warned about splits the engine never normalises, so the gateway
 * view and the validation list right below it disagreed.
 */
export function repartoXor(declaradas: readonly (number | undefined)[]): RepartoXor {
  const n = declaradas.length;
  const faltan = declaradas.filter((p) => p === undefined).length;
  const sumaDeclarada = declaradas.reduce<number>((acc, p) => acc + (p ?? 0), 0);
  const parte =
    faltan === 0 ? 0 : faltan === n ? 1 / n : Math.max(0, 1 - sumaDeclarada) / faltan;
  const pesos = declaradas.map((p) => redondear(p ?? parte));
  const total = redondear(declaradas.reduce<number>((acc, p) => acc + (p ?? parte), 0));
  // R-XOR-5 (sum 0) is an error of its own, `E-XOR-SUMA-CERO`; the engine does not warn there.
  return { pesos, total, avisa: total > 0 && Math.abs(total - 1) > 1e-9 };
}
