/**
 * Bucle DES v1 (LILA-026): llegadas, tokens, gateways, timers y parada.
 *
 * Implementa `docs/SEMANTICS.md` regla por regla; cada decisión no obvia cita el id de la
 * regla (`R-ARR-n`, `R-TOK-n`, `R-XOR-n`, `R-OR-n`, `R-AND-n`, `R-EVT-n`, `R-DET-n`).
 *
 * Este archivo es `core/`: no importa nada fuera de `core/` (ni zod, ni bpmn-moddle, ni
 * `node:*`, ni React). Todo el azar sale de `stream(...)`; nunca `Math.random`, `Date` ni
 * `performance.now` (R-DET-5). Todos los tiempos son segundos desde `run.start`, que vale 0
 * (R-DURA-1, R-TOK-1). El `id` BPMN es la única clave (R-DURA-4).
 *
 * LILA-033 añade pools simples, cantidad y FIFO; LILA-034, la adquisición AND multi-pool
 * atómica. La selección OR multi-pool sigue en fail-fast hasta LILA-035; timers y tareas sin
 * asignación conservan capacidad infinita (R-REC-10).
 *
 * Salida: un resultado intermedio (contadores por elemento y por flujo, tiempos por caso y
 * filas del event log). Las métricas formales son LILA-028 y la función pública `simulate()`
 * es LILA-029; ninguna de las dos se adelanta aquí.
 */

import {
  addWorkingTime,
  capacityAt,
  compileCalendar,
  compileCapacity,
  intersect,
  nextCapacityRise,
  nextOpen,
  openTime,
  union,
  neverOpens,
  startEpochDay,
  weekOffsetSeconds,
  type Calendar,
  type CalendarDef,
  type CapacitySchedule,
} from './calendar.js';
import { sample, type Distribution } from './distributions.js';
import { assertNoEndlessCycle } from './endless.js';
import { Heap } from './heap.js';
import type { ProcessIR, Node } from './ir.js';
import { coded, coreMessages, type CoreCodeMessages, type Locale } from './messages/index.js';
import type { EventLogRow } from './result.js';
import {
  ResourceManager,
  type ResourceAllocation,
  type ResourcePoolDefinition,
  type ResourceRequirement,
} from './resources.js';
import { stream, type Rng } from './rng.js';

/* ------------------------------------------------------------------ *
 * Entrada
 * ------------------------------------------------------------------ */

/**
 * Subconjunto de `elements[id]` que consume el motor. Se declara aquí, y no se importa de
 * `src/scenario.ts`, porque ese módulo depende de zod y `core/` no importa nada fuera de
 * `core/`. Un `ResolvedScenario` encaja estructuralmente.
 */
export interface SimElement {
  processingTime?: Distribution | undefined;
  interTriggerTimer?: Distribution | undefined;
  /**
   * R-ARR-12: from `from` (seconds since `run.start`, clock time) the time between arrivals is the
   * phase's `interTriggerTimer`, until the next phase; before the first, the element's own.
   */
  arrivalPhases?: readonly { readonly from: number; readonly interTriggerTimer: Distribution }[] | undefined;
  triggerCount?: number | undefined;
  probability?: number | undefined;
  fixedCost?: number | undefined;
  resources?: readonly { readonly ref: string; readonly quantity?: number | undefined }[] | undefined;
  selection?: 'and' | 'or' | undefined;
  /** Calendario propio del elemento (llegadas, timer o tarea); se intersecta con el de sus pools. */
  calendar?: string | undefined;
  /**
   * ADR-028 (R-COND-1…5): probabilidad de este flujo **según lo que ya recorrió el caso**. Solo
   * en una salida de un XOR divergente; gana la primera entrada cuyo `flowTaken` esté recorrido.
   */
  conditions?: readonly { readonly flowTaken: string; readonly probability: number }[] | undefined;
  /** ADR-033 § 5 (R-ERR-1…5): share of the host's completions that leave through this error boundary. */
  errorProbability?: number | undefined;
  /**
   * ADR-033 § 3 (R-LOOP-1…6): how a task with a standard loop marker repeats. Exactly one of
   * `count` (iterations per entry) and `probability` (of another iteration after each one); the
   * scenario schema enforces it. Read only on a task whose IR node has `loop`.
   */
  loop?: { readonly count?: number | undefined; readonly probability?: number | undefined } | undefined;
  /** ADR-033 § 4 (R-MI-1): instances per entry of a multi-instance task, `floor(max(0, x) + 0.5)`. */
  instances?: Distribution | undefined;
}

/** Un tramo de `resources[pool].capacity` por intervalos: `capacity` unidades durante `calendar`. */
export interface SimCapacityInterval {
  readonly calendar: string;
  readonly capacity: number;
}

export interface SimResource {
  /**
   * Entero ≥ 1, o la lista de tramos `{ calendar, capacity }` de R-CAL-11 (LILA-164): 3 enfermeras
   * de día y 1 de noche es **un** pool con dos tramos, no dos pools. Excluyente con `calendar`.
   */
  capacity: number | readonly SimCapacityInterval[];
  type?: 'role' | 'equipment' | undefined;
  fixedCost?: number | undefined;
  costPerHour?: number | undefined;
  /** Clave de `calendars`; ausente ⇒ `default` si existe, y si no 24×7 (R-CAL-10). */
  calendar?: string | undefined;
}

/** Forma interna única de la capacidad de un pool (R-CAL-11): siempre una lista de tramos. */
export interface CapacitySlice {
  readonly calendar: string | undefined;
  readonly capacity: number;
}

/**
 * Los tramos de capacidad de un pool. Es el **único** camino por el que `core/` lee `capacity`:
 * la forma numérica es el tramo único `{ calendar: pool.calendar, capacity }`, así que ni el
 * planificador ni las métricas distinguen las dos formas del contrato.
 */
export function capacitySlices(pool: SimResource): readonly CapacitySlice[] {
  return typeof pool.capacity === 'number'
    ? [{ calendar: pool.calendar, capacity: pool.capacity }]
    : pool.capacity;
}

/**
 * Tope de capacidad del pool en toda la semana: el bound contra el que se valida `quantity`
 * (R-REC-2). Con capacidad por intervalos es el máximo de la función escalonada, que **no**
 * depende del `offset` y por eso se puede calcular sin `run.start`. Si un calendario citado no
 * existe o no compila, degrada a la suma declarada: ese caso ya lo reporta `E-CAL-DESCONOCIDO`
 * (o `E-REF-DESCONOCIDA` en el lint) y no toca inventar un segundo error encima.
 */
export function poolCapacityBound(
  pool: SimResource,
  calendars: Readonly<Record<string, CalendarDef>> = {},
): number {
  if (typeof pool.capacity === 'number') return pool.capacity;
  const slices = pool.capacity;
  try {
    return compileCapacity(
      slices.map((slice) => {
        const def = calendars[slice.calendar];
        return { calendar: def === undefined ? undefined : compileCalendar(def, 0), capacity: slice.capacity };
      }),
      0,
    ).max;
  } catch {
    return slices.reduce((total, slice) => total + slice.capacity, 0);
  }
}

/** Subconjunto de `run` que consume el motor. `warmup` y `replications` son LILA-027. */
export interface SimRun {
  /**
   * `run.start` en ISO 8601. Único uso en `core/`: situar el patrón semanal de los calendarios
   * dentro de la semana (R-CAL-1). Sin calendarios no se lee nunca.
   */
  start?: string | undefined;
  duration?: number | undefined;
  seed?: number | undefined;
  /** Segundos iniciales excluidos de todas las estadísticas (R-ARR-7). */
  warmup?: number | undefined;
  /** Número de corridas independientes; `runReplication` ejecuta una sola (R-ARR-8). */
  replications?: number | undefined;
  /**
   * Objetivo de tiempo de ciclo en segundos (#316). Con él, las métricas publican la fracción de
   * casos completados que lo cumplieron (`withinServiceLevel`), global y por desenlace. No
   * cambia la simulación: es solo un umbral de reporte.
   */
  serviceLevel?: number | undefined;
}

/** Escenario visto por el motor. */
export interface SimScenario {
  run: SimRun;
  calendars?: Record<string, CalendarDef> | undefined;
  resources?: Record<string, SimResource> | undefined;
  elements?: Record<string, SimElement> | undefined;
}

/* ------------------------------------------------------------------ *
 * Salida
 * ------------------------------------------------------------------ */

/** Tokens que entraron y que salieron de un elemento (LILA-028 agrega desde aquí). */
export interface ElementCounters {
  started: number;
  completed: number;
}

/** Un caso: instante de llegada e instante en que se quedó sin tokens. */
export interface CaseRecord {
  caseId: number;
  /** Id del `start` que lo generó (R-PERF-5: hay un generador por start). */
  startId: string;
  startedAt: number;
  /** `null` = seguía en vuelo al parar la corrida: cuenta en `started`, no en `completed` (R-ARR-5). */
  endedAt: number | null;
  /**
   * Id del `end` (o `terminate`) que cerró el caso: el desenlace con el que cuenta en
   * `process.byEndEvent` (#316). `null` mientras el caso sigue en vuelo, igual que `endedAt`.
   */
  endId: string | null;
}

/** Resultado intermedio de una replicación. */
export interface ReplicationRun {
  replication: number;
  /** Instante en que paró la corrida: `run.duration` o el vaciado del heap (R-ARR-3). */
  stoppedAt: number;
  /** Segundos que pueden alimentar estadísticas: `max(0, stoppedAt - warmup)` (R-ARR-7). */
  statisticsDuration: number;
  /**
   * Casos incluidos en estadísticas (inicio >= warmup), en orden de llegada. `caseId`
   * conserva el id real del log y por eso puede empezar después de 1 (R-ARR-7, R-TOK-2).
   */
  cases: CaseRecord[];
  /** Una fila por instancia de `task` o `timer` completada (R-TOK-5). */
  rows: EventLogRow[];
  /** Tokens que recorrieron cada sequence flow (R-TOK-4). Todo flujo del IR aparece. */
  flows: Record<string, number>;
  /** Todo nodo del IR aparece, aunque su conteo sea cero. */
  elements: Record<string, ElementCounters>;
  warnings: string[];
  /** Presente solo cuando la señal detuvo cooperativamente esta replicación. */
  cancelled?: true;
}

/** Subconjunto estructural de AbortSignal; mantiene `core/` utilizable sin DOM ni Node. */
export interface AbortSignalLike {
  readonly aborted: boolean;
}

/** Hooks internos que `simulate` conecta con su API pública. */
export interface ReplicationOptions {
  signal?: AbortSignalLike | undefined;
  onEvent?: ((row: EventLogRow) => void) | undefined;
  onStep?: ((simulatedTime: number) => void) | undefined;
  /** `false` suprime el stream externo; las filas internas siguen alimentando métricas. */
  log?: boolean | undefined;
  /**
   * Idioma de los avisos y de los errores del preflight (LILA-211). Viaja como cadena para que
   * `SimulateOptions` siga siendo serializable y pueda cruzar el Web Worker por `postMessage`;
   * se resuelve **una sola vez** al entrar, nunca dentro del bucle de eventos.
   */
  locale?: Locale | undefined;
}

/**
 * Preflight de recursos que debe ocurrir antes de cualquier callback público: una asignación
 * imposible (capacity inválida, `ref` colgante, pool repetido o `quantity > capacity`) nunca
 * puede emitir filas ni progreso antes de fallar, y el mensaje cita el `id` BPMN de la tarea,
 * no el id interno de la instancia (R-REC-2, R-DURA-4). `validateScenario` reporta los mismos
 * códigos fuera de `core/`; este guard los repite porque `core/` no importa el validador zod.
 * Se exporta solo desde el módulo interno para que `simulate` y `runReplication` compartan
 * exactamente el mismo guard; no forma parte del barrel de `@lila-modeler/engine`.
 */
export function assertSupportedResourceScenario(scenario: SimScenario, locale: Locale = 'en'): void {
  const M = coreMessages(locale).codes;
  const pools = scenario.resources ?? {};
  const bounds = new Map<string, number>();
  for (const [poolId, pool] of Object.entries(pools)) {
    // R-CAL-11: `capacity` por intervalos y `calendar` del pool son excluyentes; el calendario del
    // pool ya está en cada tramo y declarar los dos deja sin definir cuál manda.
    if (typeof pool.capacity !== 'number' && pool.calendar !== undefined) {
      throw new RangeError(
        coded('E-CAPACIDAD-Y-CALENDARIO', M['E-CAPACIDAD-Y-CALENDARIO'](poolId)),
      );
    }
    if (typeof pool.capacity !== 'number' && pool.capacity.length === 0) {
      throw new RangeError(coded('E-REC-CAPACIDAD', M['E-REC-CAPACIDAD/sin-tramos'](poolId)));
    }
    for (const slice of capacitySlices(pool)) {
      if (!Number.isInteger(slice.capacity) || slice.capacity < 1) {
        throw new RangeError(coded('E-REC-CAPACIDAD', M['E-REC-CAPACIDAD/entero'](poolId)));
      }
    }
    bounds.set(poolId, poolCapacityBound(pool, scenario.calendars ?? {}));
  }
  for (const [elementId, element] of Object.entries(scenario.elements ?? {})) {
    const uses = element.resources ?? [];
    const seen = new Set<string>();
    for (const use of uses) {
      const pool = pools[use.ref];
      if (pool === undefined) {
        throw new Error(coded('E-REC-DESCONOCIDO', M['E-REC-DESCONOCIDO/en-elemento'](elementId, use.ref)));
      }
      if (seen.has(use.ref)) {
        throw new Error(coded('E-REC-DUPLICADO', M['E-REC-DUPLICADO/pool'](elementId, use.ref)));
      }
      seen.add(use.ref);
      const quantity = use.quantity ?? 1;
      if (!Number.isInteger(quantity) || quantity < 1) {
        throw new RangeError(coded('E-REC-CANTIDAD', M['E-REC-CANTIDAD/entero'](elementId, use.ref)));
      }
      // R-CAL-11: con capacidad variable el tope es el máximo de la semana; una `quantity` mayor
      // no cabe nunca, en ningún turno.
      const bound = bounds.get(use.ref)!;
      if (quantity > bound) {
        throw new RangeError(
          coded('E-REC-CANTIDAD', M['E-REC-CANTIDAD/excede'](elementId, quantity, bound, use.ref)),
        );
      }
    }
  }
}

/**
 * ADR-033 § 5 (#702): the declared `errorProbability` of one host's error boundaries add up to at
 * most 1 (`E-PROB-ERROR-SUMA` above `1 + 1e-9`). `validateScenario` reports the same with the
 * path; this guard repeats it because `core/` does not import the validator, and runs before any
 * public callback like the two preflights next to it.
 */
export function assertSupportedErrorScenario(ir: ProcessIR, scenario: SimScenario, locale: Locale = 'en'): void {
  const sums = new Map<string, number>();
  for (const [nodeId, node] of Object.entries(ir.nodes)) {
    const p = scenario.elements?.[nodeId]?.errorProbability;
    if (node.type !== 'errorBoundary' || node.attachedTo === undefined || p === undefined) continue;
    sums.set(node.attachedTo, (sums.get(node.attachedTo) ?? 0) + p);
  }
  for (const [hostId, sum] of sums) {
    if (sum <= 1 + 1e-9) continue;
    throw new RangeError(
      coded('E-PROB-ERROR-SUMA', coreMessages(locale).codes['E-PROB-ERROR-SUMA'](hostId, String(Number(sum.toFixed(6))))),
    );
  }
}

/**
 * ADR-033 § 3 (R-LOOP-2): preflight of the loop marker, with the same contract as the resource
 * one (before any public callback). `validateScenario` reports `E-BUCLE-SIN-SALIDA` for the same
 * defect; `core/` repeats it because a loop that never ends would never let the run stop. A
 * `probability` above 1 (`E-PROB-RANGO` in the lint) never ends either, so it trips the same guard.
 */
export function assertSupportedLoopScenario(
  ir: ProcessIR,
  scenario: SimScenario,
  locale: Locale = 'en',
): void {
  for (const [nodeId, node] of Object.entries(ir.nodes)) {
    if (node.loop === undefined || node.loop.maximum !== undefined) continue;
    const loop = scenario.elements?.[nodeId]?.loop;
    if (loop?.count === undefined && (loop?.probability ?? 0) >= 1) {
      throw new RangeError(
        coded('E-BUCLE-SIN-SALIDA', coreMessages(locale).codes['E-BUCLE-SIN-SALIDA/elemento'](nodeId)),
      );
    }
  }
}

/* ------------------------------------------------------------------ *
 * Calendarios (§12, LILA-041)
 * ------------------------------------------------------------------ */

/**
 * Compila `scenario.calendars` una vez. Sin `calendars` el mapa queda **vacío** y todo el motor
 * toma literalmente el camino de M2: `undefined` es 24×7 y no se llama a ninguna primitiva de
 * calendario, que es lo que hace posible la igualdad bit a bit de R-DEG-2.
 */
export function compileCalendars(
  scenario: SimScenario,
  locale: Locale = 'en',
): Map<string, Calendar> {
  const compiled = new Map<string, Calendar>();
  const defs = Object.entries(scenario.calendars ?? {});
  if (defs.length === 0) return compiled;
  // R-CAL-1: el patrón semanal se ancla en `run.start`. Sin `start` (solo ocurre en pruebas de
  // `core/`, el esquema lo exige) el instante 0 es lunes 00:00, el offset neutro.
  const offset = scenario.run.start === undefined ? 0 : weekOffsetSeconds(scenario.run.start);
  // #82: the civil date of `t = 0`, which only dated calendars (monthly, annual, holidays) read.
  const epochDay = scenario.run.start === undefined ? undefined : startEpochDay(scenario.run.start);
  for (const [name, def] of defs) {
    if (def.intervals.length === 0) {
      throw new RangeError(
        coded('E-CAL-VACIO', coreMessages(locale).codes['E-CAL-VACIO/sin-intervalos'](name)),
      );
    }
    // A dated calendar whose every opening falls on a holiday never opens (R-CAL-14).
    if (neverOpens(def)) {
      throw new RangeError(coded('E-CAL-VACIO', coreMessages(locale).codes['E-CAL-VACIO/festivos'](name)));
    }
    compiled.set(name, compileCalendar(def, offset, locale, epochDay));
  }
  return compiled;
}

/**
 * R-CAL-10: el pool usa su `calendar`; si no lo declara, el llamado `default`; si no, 24×7.
 *
 * R-CAL-11: con capacidad por intervalos el pool está abierto cuando lo está **cualquiera** de
 * sus tramos, así que su calendario es la **unión** de los de los tramos (los tres turnos que
 * cubren las 24 h dan un 24×7, sin `offHoursWait`). Un tramo cuyo calendario no existe abre
 * siempre y por tanto absorbe la unión entera; ese escenario ya es error por R9.
 */
export function poolCalendar(
  calendars: ReadonlyMap<string, Calendar>,
  pool: SimResource | undefined,
): Calendar | undefined {
  if (calendars.size === 0 || pool === undefined) return undefined;
  let result: Calendar | undefined;
  for (const slice of capacitySlices(pool)) {
    const calendar = calendars.get(slice.calendar ?? 'default');
    if (calendar === undefined) return undefined;
    result = result === undefined ? calendar : union(result, calendar);
  }
  return result;
}

/**
 * Calendario efectivo de una actividad (R-CAL-4): intersección de los calendarios de los pools
 * que ocupa —todos en AND, el elegido en OR— con el de `elements[id].calendar`. `undefined` es
 * 24×7. Una intersección vacía es `E-CAL-VACIO` citando el elemento.
 *
 * A diferencia de los pools, un elemento **no** hereda el calendario `default`: R-CAL-10 habla de
 * la matriz recurso × calendario, y R-EVT-3 exige que un timer corra 24×7 salvo calendario propio.
 */
export function activityCalendar(
  scenario: SimScenario,
  calendars: ReadonlyMap<string, Calendar>,
  elementId: string,
  poolIds: readonly string[],
  locale: Locale = 'en',
): Calendar | undefined {
  if (calendars.size === 0) return undefined;
  const own = scenario.elements?.[elementId]?.calendar;
  let result = own === undefined ? undefined : calendars.get(own);
  for (const poolId of poolIds) {
    const pool = poolCalendar(calendars, scenario.resources?.[poolId]);
    if (pool === undefined) continue;
    if (result === undefined) {
      result = pool;
      continue;
    }
    try {
      result = intersect(result, pool);
    } catch {
      throw new RangeError(
        coded('E-CAL-VACIO', coreMessages(locale).codes['E-CAL-VACIO/interseccion'](elementId)),
      );
    }
  }
  return result;
}

/**
 * Preflight de calendarios, hermano de `assertSupportedResourceScenario` y con el mismo contrato:
 * ocurre **antes de cualquier callback público** (R-CAL-4, R-CAL-10). Devuelve el mapa compilado
 * para que `runReplication` no lo compile dos veces.
 *
 * `validateScenario` reporta `E-REF-DESCONOCIDA` para lo mismo (R9 de SCENARIO_FORMAT), pero
 * `core/` no importa el validador zod y tiene que defenderse solo.
 */
export function assertSupportedCalendarScenario(
  scenario: SimScenario,
  locale: Locale = 'en',
): Map<string, Calendar> {
  const M = coreMessages(locale).codes;
  const calendars = compileCalendars(scenario, locale);

  for (const [poolId, pool] of Object.entries(scenario.resources ?? {})) {
    // R-CAL-11: se comprueban los calendarios de todos los tramos, que en la forma numérica es
    // exactamente el `calendar` del pool.
    for (const slice of capacitySlices(pool)) {
      if (slice.calendar !== undefined && !calendars.has(slice.calendar)) {
        throw new Error(
          coded('E-CAL-DESCONOCIDO', M['E-CAL-DESCONOCIDO'](`resources.${poolId}`, slice.calendar)),
        );
      }
    }
  }
  for (const [elementId, element] of Object.entries(scenario.elements ?? {})) {
    if (element.calendar !== undefined && !calendars.has(element.calendar)) {
      throw new Error(
        coded('E-CAL-DESCONOCIDO', M['E-CAL-DESCONOCIDO'](elementId, element.calendar)),
      );
    }
  }
  if (calendars.size === 0) return calendars;

  for (const [elementId, element] of Object.entries(scenario.elements ?? {})) {
    const uses = element.resources ?? [];
    // R-CAL-4: en OR cada alternativa se comprueba por separado (una tarea puede arrancar por
    // cualquiera de ellas); en AND y sin recursos, la única combinación posible.
    if (element.selection === 'or') {
      for (const use of uses) activityCalendar(scenario, calendars, elementId, [use.ref], locale);
    } else {
      activityCalendar(scenario, calendars, elementId, uses.map((use) => use.ref), locale);
    }
  }
  return calendars;
}

/* ------------------------------------------------------------------ *
 * Eventos del scheduler
 * ------------------------------------------------------------------ */

/**
 * `arrive` nace un caso; `enter` es un token que llega a un nodo; `done` es el final de la
 * duración de una `task` o un `timer`. El tránsito por flujos y el paso por gateways consumen
 * 0 segundos (R-TOK-4), así que también viajan por el heap: con `t` igual, el orden lo fija
 * `seq` (R-TOK-3) y no hay ningún otro criterio de desempate.
 */
type SimEvent =
  | { readonly t: number; readonly kind: 'arrive'; readonly startId: string }
  | {
      readonly t: number;
      readonly kind: 'enter';
      readonly caseId: number;
      readonly nodeId: string;
      readonly marks: readonly number[];
      /**
       * R-EVG-3: delay already drawn by the event-based gateway that armed this node, so the
       * branch that won the race waits exactly the time it won it with instead of drawing again.
       * Absent everywhere else, which is every token that did not come out of one.
       */
      readonly duration?: number;
      /**
       * R-BND-17: the epoch of the innermost sub-process holding `nodeId` when the token was sent.
       * If that sub-process was cancelled since, the enabling is discarded. Only present when the
       * IR tracks sub-processes (`ProcessIR.subprocesses`) and the node is inside one.
       */
      readonly epoch?: number;
      /**
       * ADR-033 R-LOOP-2: the next iteration of a loop already open, keyed by the activity
       * instance of its iteration 1. Not a new entry: no flow counted, no boundary re-armed.
       */
      readonly loopEntry?: string;
    }
  | {
      readonly t: number;
      readonly kind: 'done';
      readonly activityInstanceId: string;
      readonly caseId: number;
      readonly nodeId: string;
    }
  /** R-BND-4: vence el temporizador de borde `nodeId` sobre la actividad `activityInstanceId`. */
  | {
      readonly t: number;
      readonly kind: 'boundary';
      readonly activityInstanceId: string;
      readonly caseId: number;
      readonly nodeId: string;
    }
  /** R-CAL-11: la capacidad del pool acaba de subir; hay que despertar su cola. */
  | { readonly t: number; readonly kind: 'capacity'; readonly poolId: string }
  /** R-BND-16: the boundary timer `nodeId` on a sub-process reaches the deadline of `instance`. */
  | {
      readonly t: number;
      readonly kind: 'deadline';
      readonly caseId: number;
      readonly nodeId: string;
      readonly subprocessId: string;
      readonly instance: number;
    }
  /**
   * R-MI-6: the boundary timer `nodeId` of a multi-instance task falls due over the whole entry
   * `entryId`, not over one of its instances.
   */
  | {
      readonly t: number;
      readonly kind: 'multiBoundary';
      readonly entryId: string;
      readonly caseId: number;
      readonly nodeId: string;
    };

/** ADR-033 § 6: one case's state in one embedded sub-process (R-BND-15). */
interface SubprocessState {
  /** Tokens of the case inside: at a node, held by an activity or a join, or on a flow into it. */
  tokens: number;
  /** Id of the open instance, or `undefined` while none is open. */
  instance: number | undefined;
  /** OR marks of the token that opened the instance (R-BND-17). */
  marks: readonly number[];
  /** Bumped when the sub-process is cancelled: enablings inside sent before it are stale. */
  epoch: number;
}

interface ActivityState {
  readonly id: string;
  readonly caseId: number;
  readonly nodeId: string;
  readonly marks: readonly number[];
  readonly enabledAt: number;
  readonly duration: number;
  readonly requirements: readonly ResourceRequirement[];
  /** Calendario efectivo (R-CAL-4); `undefined` es 24×7. Se afina al conceder los recursos. */
  calendar: Calendar | undefined;
  requestId?: string;
  allocation?: ResourceAllocation;
  startedAt: number | null;
  closed: boolean;
  /** ADR-033 R-LOOP-1: the loop this iteration belongs to (iteration 1's instance id). */
  loopEntry?: string;
  /** ADR-033 § 4: the multi-instance entry this activity is one instance of. */
  readonly entry?: MultiInstanceEntry;
}

/**
 * ADR-033 § 4: one entry of a token into a multi-instance task. The case keeps one token there
 * (R-MI-5) until its last instance completes (R-MI-4), or a boundary or an error takes it (R-MI-6).
 */
interface MultiInstanceEntry {
  readonly id: string;
  readonly caseId: number;
  readonly nodeId: string;
  readonly marks: readonly number[];
  readonly sequential: boolean;
  /** `N` of this entry (R-MI-1). */
  readonly total: number;
  /** Instances enabled so far; a sequential entry enables the next one as each completes. */
  enabled: number;
  /** Ids of the instances still open, in the order they were enabled. */
  readonly open: Set<string>;
  closed: boolean;
}

/**
 * ADR-033 R-LOOP-1/5: one entry of a token into a task whose scenario declares `loop`, shared by
 * all its iterations and keyed by iteration 1's activity instance id. A boundary timer armed at
 * iteration 1 acts on `current`, so it covers the whole loop.
 */
interface LoopEntry {
  /** Iterations enabled so far. */
  iteration: number;
  /** Activity instance of the iteration in flight (or the last one, once the token left). */
  current: string;
}

/** Estado vivo de un caso mientras corre. */
interface CaseState {
  /** R-TOK-7: effective events at this case's latest simulated instant. */
  instant: number;
  instantEvents: number;
  readonly id: number;
  readonly startId: string;
  readonly startedAt: number;
  /** Tokens vivos; los que esperan en un join siguen contando (R-EVT-4). */
  tokens: number;
  endedAt: number | null;
  /** Id del nodo final que cerró el caso; se fija junto a `endedAt` y nunca se reescribe. */
  endId: string | null;
  /** `false` tras un `terminate`: sus eventos futuros se descartan al salir del heap (R-EVT-5). */
  alive: boolean;
  /** Contador del AND join por `joinId` (R-AND-2). */
  andCounts: Map<string, number>;
  /** Contador del OR join por `"joinId#activationId"` (R-OR-5, R-OR-7). */
  orCounts: Map<string, number>;
  /** Instancias abiertas para que terminate libere/cierre recursos del caso. */
  activityIds: Set<string>;
  /**
   * R-COND-3: flujos que el caso ya recorrió, con semántica de conjunto. Solo existe si el
   * escenario declara algún `conditions`; sin eso no se crea ni se toca (R-DEG-2).
   */
  flowsTaken?: Set<string> | undefined;
  /** ADR-033 § 6: by sub-process id; only when the IR tracks sub-processes (R-BND-15). */
  subprocesses?: Map<string, SubprocessState> | undefined;
}

const NO_MARKS: readonly number[] = [];
/** Sin pools: el calendario de la actividad es solo el del elemento (R-CAL-4). */
const NO_POOLS: readonly string[] = [];

/* ------------------------------------------------------------------ *
 * Bucle
 * ------------------------------------------------------------------ */

/**
 * Corre una replicación completa. Determinista: dos llamadas con la misma entrada devuelven
 * el mismo resultado (R-DURA-6, R-DET-6).
 *
 * No valida: `validateIr`, `bpmn/validate.ts` y `validateScenario` ya rechazan lo que no se
 * puede simular (elementos fuera del perfil, `E-SIN-PARADA`, `E-XOR-SUMA-CERO`…).
 */
export function runReplication(
  ir: ProcessIR,
  scenario: SimScenario,
  replication = 0,
  options: ReplicationOptions = {},
): ReplicationRun {
  const spec = scenario.elements ?? {};
  // El catálogo se resuelve aquí y se pasa a los helpers: nada de esto ocurre en el camino
  // caliente del bucle de eventos (LILA-211).
  const locale = options.locale;
  const M: CoreCodeMessages = coreMessages(locale).codes;
  const chrome = coreMessages(locale).chrome;
  // Función (en vez de acceso inline) porque los callbacks pueden activar la señal entre checks.
  const isAborted = (): boolean => options.signal?.aborted === true;
  // R-ARR-3: sin `run.duration` la corrida termina cuando se vacía el heap. Que no haya ni
  // `duration` ni ningún `triggerCount` es `E-SIN-PARADA`, y lo caza `validateScenario`.
  const tStop = scenario.run.duration ?? Infinity;
  const seed = scenario.run.seed ?? 1;
  const warmup = scenario.run.warmup ?? 0;
  // R-TOK-7: independent of arrival count; larger graphs get a larger work budget.
  const instantEventLimit = Math.max(
    100_000,
    1_024 * (Object.keys(ir.nodes).length + Object.keys(ir.flows).length),
  );

  // La API core no depende del validador zod; comparte el preflight de recursos con `simulate`.
  assertSupportedResourceScenario(scenario, locale);
  assertSupportedErrorScenario(ir, scenario, locale);
  // R-CAL-4 / R-CAL-10: compilado una sola vez por replicación. Vacío ⇒ 24×7 en todas partes.
  const calendars = assertSupportedCalendarScenario(scenario, locale);
  // ADR-033 R-LOOP-2: a loop that can never end is rejected before the first event.
  assertSupportedLoopScenario(ir, scenario, locale);
  // R-ARR-11 (#727): without `run.duration`, a region a case can never leave would never let the
  // run stop.
  assertNoEndlessCycle(ir, scenario, locale);

  // Cache por `(nodeId, pools)`: una tarea AND con los mismos dos pools intersecta una vez, no
  // una vez por instancia. Con el mapa vacío ni siquiera se construye la clave.
  // Sin calendarios ni siquiera se llama a `calendarFor`: el camino caliente de M2 no gana un
  // solo `map` ni una sola llamada (R-DEG-2, y el benchmark de LILA-031 no se mueve).
  const hasCalendars = calendars.size > 0;
  // ADR-028: un escenario sin `conditions` no paga ni el `Set` por caso ni la firma por sorteo.
  const hasConditions = Object.values(spec).some((element) => element.conditions !== undefined);
  const calendarCache = new Map<string, Calendar | undefined>();
  const calendarFor = (nodeId: string, poolIds: readonly string[]): Calendar | undefined => {
    const key = poolIds.length === 0 ? nodeId : `${nodeId}\u0000${poolIds.join('\u0000')}`;
    if (calendarCache.has(key)) return calendarCache.get(key);
    const calendar = activityCalendar(scenario, calendars, nodeId, poolIds, locale);
    calendarCache.set(key, calendar);
    return calendar;
  };

  // R-DET-2: un stream por elemento (common random numbers, R-DET-3).
  const rngs = new Map<string, Rng>();
  const rngFor = (elementId: string): Rng => {
    let rng = rngs.get(elementId);
    if (rng === undefined) {
      rng = stream(seed, replication, elementId);
      rngs.set(elementId, rng);
    }
    return rng;
  };

  // Los avisos repetidos se agregan con un contador en vez de una línea por ocurrencia (§ 17).
  const warningCounts = new Map<string, number>();
  const warn = (message: string): void => {
    warningCounts.set(message, (warningCounts.get(message) ?? 0) + 1);
  };

  // R-DEG-3 (LILA-198): un escenario que no declara **ni un** `processingTime` —validación de
  // rutas, como el nivel 1 de Bizagi— sacaba un `W-TAREA-SIN-TIEMPO` por tarea en cada corrida:
  // ruido por diseño, no un olvido. Ahí el aviso es uno solo y lista los ids. Si el escenario
  // declara algún tiempo, cada tarea sin el suyo sigue avisando por separado: eso sí es un olvido.
  const noDeclaraTiempos = Object.values(spec).every((element) => element.processingTime === undefined);
  const tareasSinTiempo = noDeclaraTiempos
    ? Object.keys(ir.nodes).filter((nodeId) => ir.nodes[nodeId]!.type === 'task')
    : [];
  if (tareasSinTiempo.length > 0) {
    warn(coded('W-TAREA-SIN-TIEMPO', M['W-TAREA-SIN-TIEMPO/ninguno'](tareasSinTiempo.join(', '))));
  }

  const flows: Record<string, number> = {};
  for (const flowId of Object.keys(ir.flows)) flows[flowId] = 0;
  const elements: Record<string, ElementCounters> = {};
  for (const nodeId of Object.keys(ir.nodes)) elements[nodeId] = { started: 0, completed: 0 };

  /**
   * R-EVG-6: cases whose token reached an event-based gateway where no branch declared a
   * `processingTime`. That token can never leave, so the case is left in flight and the gateway
   * is named at the end of the replication, together with the joins that stayed blocked.
   */
  const blockedGateways = new Map<string, Set<number>>();

  /**
   * R-BND-1: temporizadores de borde de cada tarea, en orden de documento. ADR-033 § 6: also of
   * each sub-process, keyed by its id.
   */
  const boundariesByHost = new Map<string, string[]>();
  /** ADR-033 § 5: the error boundaries of each host (task or sub-process), in document order. */
  const errorBoundariesByHost = new Map<string, string[]>();
  for (const [nodeId, node] of Object.entries(ir.nodes)) {
    if (node.attachedTo === undefined) continue;
    const byHost = node.type === 'errorBoundary' ? errorBoundariesByHost : boundariesByHost;
    byHost.set(node.attachedTo, [...(byHost.get(node.attachedTo) ?? []), nodeId]);
  }

  const rows: EventLogRow[] = [];
  const caseStates: CaseState[] = [];
  const heap = new Heap<SimEvent>();
  const resources = scenario.resources ?? {};
  // R-CAL-11: la capacidad de un pool es una función escalonada de la semana. Con `capacity`
  // numérica (o sin calendarios) esa función es constante y **no** se pasa `capacityAt`: el
  // planificador toma literalmente el camino de M2, sin una sola llamada extra (R-DEG-2).
  const capacityOffset = scenario.run.start === undefined ? 0 : weekOffsetSeconds(scenario.run.start);
  const capacitySchedules = new Map<string, CapacitySchedule>();
  const poolDefinitions: Record<string, ResourcePoolDefinition> = {};
  for (const [poolId, pool] of Object.entries(resources)) {
    const schedule = hasCalendars
      ? compileCapacity(
          capacitySlices(pool).map((slice) => ({
            calendar: calendars.get(slice.calendar ?? 'default'),
            capacity: slice.capacity,
          })),
          capacityOffset,
          locale,
        )
      : undefined;
    if (schedule === undefined || schedule.constant !== undefined) {
      poolDefinitions[poolId] = { capacity: schedule?.constant ?? poolCapacityBound(pool, scenario.calendars ?? {}) };
      continue;
    }
    capacitySchedules.set(poolId, schedule);
    poolDefinitions[poolId] = { capacity: schedule.max, capacityAt: (t) => capacityAt(schedule, t) };
  }
  const resourceManager = new ResourceManager(poolDefinitions, locale);
  const activities = new Map<string, ActivityState>();
  let nextActivityInstanceId = 1;

  /* --- loop marker (ADR-033 § 3) ------------------------------------ */

  /** Open loops by iteration 1's activity instance id; empty in a model without `loop`. */
  const loops = new Map<string, LoopEntry>();
  /**
   * R-LOOP-5: a boundary event is armed once per entry, on iteration 1; on a loop it acts on the
   * iteration in flight. Any other boundary keeps its own activity instance.
   */
  const boundaryTarget = (activityInstanceId: string): string =>
    loops.get(activityInstanceId)?.current ?? activityInstanceId;
  /**
   * R-LOOP-2: when iteration `k` completes, does another one run? `count` and `maximum` cap it
   * without drawing; otherwise one uniform from the derived stream `<taskId>#loop` (R-DET-2,
   * ADR-033 § 1.3) decides with `probability`.
   */
  const loopAgain = (nodeId: string, maximum: number | undefined, k: number): boolean => {
    const loop = spec[nodeId]?.loop;
    if (loop?.count !== undefined) return k < Math.min(loop.count, maximum ?? Infinity);
    if (loop?.probability === undefined || (maximum !== undefined && k >= maximum)) return false;
    return rngFor(`${nodeId}#loop`).next() < loop.probability;
  };

  /**
   * R-CAL-11: los eventos de subida de capacidad se agendan **solo cuando hay alguien esperando**
   * en ese pool, y a lo sumo uno vivo por pool. Agendarlos de oficio dejaría el heap lleno para
   * siempre y una corrida sin `run.duration` (que para al vaciarse el heap, R-ARR-3) no
   * terminaría nunca.
   */
  const pendingCapacity = new Set<string>();
  // ponytail: el barrido es O(actividades vivas) por evento de capacidad. Medido (LILA-204, con un
  // contador temporal sobre esta función): con llegadas repartidas en el tiempo cuesta ≤ 2,5 % de
  // la corrida (0,0–4,4 ms de 28–382 ms en 10–50 pools con turnos y 2000–5000 casos); solo con
  // 5000 casos inyectados a la vez —cola permanente de miles— sube al 25–29 % (64 ms de 254 y
  // 191 ms de 668). Techo: modelos saturados con muchos pools de capacidad variable. Siguiente
  // paso si aparece uno real: un contador de esperas por pool mantenido en el alta, la concesión
  // y el cierre de la actividad, en vez de recorrer el mapa.
  const waitsOnPool = (poolId: string): boolean => {
    for (const activity of activities.values()) {
      if (activity.closed || activity.allocation !== undefined) continue;
      for (const requirement of activity.requirements) if (requirement.poolId === poolId) return true;
    }
    return false;
  };
  const scheduleCapacityRise = (poolId: string, from: number): void => {
    const schedule = capacitySchedules.get(poolId);
    if (schedule === undefined || pendingCapacity.has(poolId)) return;
    const at = nextCapacityRise(schedule, from, tStop);
    if (at >= tStop) return;
    pendingCapacity.add(poolId);
    heap.push({ t: at, kind: 'capacity', poolId });
  };

  /**
   * R-ARR-7: la inclusión depende únicamente del instante en que nació el caso. El caso
   * sigue atravesando el modelo y sus tareas siguen emitiendo filas; solo se excluye de los
   * acumuladores que alimentarán las métricas. Esto también evita el error sutil de incluir
   * un caso que nació antes del warmup pero terminó después.
   */
  const isMeasuredCase = (caseId: number): boolean => (caseStates[caseId - 1]?.startedAt ?? -Infinity) >= warmup;

  /** Inicia concesiones devueltas por el manager y agenda su fin. */
  const startAllocations = (allocations: readonly ResourceAllocation[]): void => {
    for (const allocation of allocations) {
      const activity = activities.get(allocation.requestId);
      if (activity === undefined || activity.closed) continue;
      activity.allocation = allocation;
      // R-CAL-4: el calendario de la tarea sale de los pools **efectivamente** concedidos, así
      // que una OR toma el del pool elegido. R-CAL-6: la unidad se reserva desde el instante de
      // concesión (`allocation.startedAt`) aunque el trabajo no empiece hasta la apertura.
      //
      // ponytail: reservar desde la concesión es lo que impide que dos tokens arranquen a la vez
      // al abrir, y tiene un techo conocido: si la tarea mezcla un pool 24×7 con uno de horario
      // reducido, el pool 24×7 queda retenido toda la noche sin acumular `busyTime`, así que otra
      // tarea que solo lo necesita a él espera hasta la mañana. Bizagi no documenta qué hace aquí;
      // se corrige cuando LILA-044 compare contra su nivel 4, no antes.
      const calendar = hasCalendars
        ? calendarFor(activity.nodeId, allocation.assignments.map((assignment) => assignment.poolId))
        : undefined;
      activity.calendar = calendar;
      const startedAt = calendar === undefined ? allocation.startedAt : nextOpen(calendar, allocation.startedAt);
      activity.startedAt = startedAt;
      heap.push({
        t: calendar === undefined ? startedAt + activity.duration : addWorkingTime(calendar, startedAt, activity.duration),
        kind: 'done',
        activityInstanceId: activity.id,
        caseId: activity.caseId,
        nodeId: activity.nodeId,
      });
    }
  };

  /** Convierte lifecycle normal/parcial en filas planas y cierra una actividad una sola vez. */
  const closeActivity = (
    activity: ActivityState,
    observedUntil: number,
    status: EventLogRow['status'],
  ): void => {
    if (activity.closed) return;
    activity.closed = true;
    activities.delete(activity.id);
    const caseState = caseStates[activity.caseId - 1];
    caseState?.activityIds.delete(activity.id);

    const assignments = activity.requirements.length === 0 || activity.startedAt === null
      ? [{ poolId: null, quantity: null, allocationIndex: null }]
      : (activity.allocation?.assignments ?? activity.requirements).map((assignment) => ({
          ...assignment,
          allocationIndex: activity.requirements.findIndex((candidate) => candidate.poolId === assignment.poolId),
        }));
    for (let index = 0; index < assignments.length; index++) {
      const assignment = assignments[index]!;
      // Una concesión que cae en tiempo cerrado fija `started` en la siguiente apertura, que
      // puede quedar **después** del corte de la corrida. La fila se recorta a `observedUntil`
      // para que nunca informe un arranque posterior al fin de la observación; sin calendarios
      // la concesión ya es el arranque y el recorte no toca nada (R-DEG-2).
      const startedAt = activity.startedAt === null ? null : Math.min(activity.startedAt, observedUntil);
      const endedAt = status === 'completed' ? observedUntil : null;
      const calendar = activity.calendar;
      // R-CAL-6: durante el cierre la unidad sigue reservada pero no acumula ocupación ni costo.
      const occupied = startedAt === null
        ? 0
        : calendar === undefined
          ? Math.max(0, observedUntil - startedAt)
          : openTime(calendar, startedAt, observedUntil);
      const pool = assignment.poolId === null ? undefined : resources[assignment.poolId];
      const elementCost = status === 'completed' && index === 0 ? (spec[activity.nodeId]?.fixedCost ?? 0) : 0;
      const resourceCost = startedAt === null || pool === undefined
        ? 0
        : (pool.fixedCost ?? 0) * assignment.quantity!
          + ((pool.costPerHour ?? 0) * assignment.quantity! * occupied) / 3600;
      const row: EventLogRow = {
        replication,
        caseId: String(activity.caseId),
        activityInstanceId: activity.id,
        elementId: activity.nodeId,
        resourceId: assignment.poolId,
        allocationIndex: assignment.allocationIndex,
        resourceQuantity: assignment.quantity,
        status,
        enabledAt: activity.enabledAt,
        startedAt,
        endedAt,
        observedUntil,
        // R-REC-8 y R-CAL-7: la espera se parte en abierta (falta de recurso) y cerrada. Sin
        // calendario las dos expresiones son literalmente las de M2 (R-DEG-2).
        resourceWait: calendar === undefined
          ? (startedAt === null ? Math.max(0, observedUntil - activity.enabledAt) : startedAt - activity.enabledAt)
          : openTime(calendar, activity.enabledAt, startedAt ?? observedUntil),
        offHoursWait: calendar === undefined
          ? 0
          : Math.max(0, observedUntil - activity.enabledAt - openTime(calendar, activity.enabledAt, observedUntil)),
        elementCost,
        resourceCost,
        cost: elementCost + resourceCost,
      };
      rows.push(row);
      if (options.log !== false) options.onEvent?.({ ...row });
    }
  };

  /* --- ramaje: pesos por gateway, calculados una vez --------------- */

  const xorCache = new Map<string, number[]>();
  /**
   * R-COND-1: índice de la condición que aplica en cada salida, o `-1` si ninguna. Es la firma
   * que distingue los vectores de pesos de un mismo gateway (`Gateway#-1,0` ≠ `Gateway#0,-1`).
   */
  const conditionSignature = (
    outs: readonly string[],
    taken: ReadonlySet<string> | undefined,
  ): number[] =>
    outs.map((flowId) => {
      const conditions = spec[flowId]?.conditions;
      return conditions === undefined
        ? -1
        : conditions.findIndex((condition) => taken?.has(condition.flowTaken) === true);
    });

  const xorWeights = (
    gatewayId: string,
    outs: readonly string[],
    key: string,
    matched: readonly number[] | undefined,
  ): number[] => {
    // R-COND-2: la declarada efectiva es la de la condición que aplica; si no aplica ninguna, la
    // `probability` a secas. De ahí en adelante manda R-XOR-1…5 sin un solo caso especial.
    const declared = outs.map((flowId, i) => {
      const index = matched?.[i] ?? -1;
      return index < 0 ? spec[flowId]?.probability : spec[flowId]!.conditions![index]!.probability;
    });
    const missing = declared.filter((p) => p === undefined).length;
    const declaredSum = declared.reduce<number>((acc, p) => acc + (p ?? 0), 0);
    // R-XOR-1: ninguna declarada ⇒ 1/n. R-XOR-2: |U| = 1 ⇒ ese flujo recibe el residuo (es el
    // caso del `isDefault`). R-XOR-3: |U| ≥ 2 ⇒ el residuo se reparte por igual, con aviso.
    const share = missing === outs.length ? 1 / outs.length : Math.max(0, 1 - declaredSum) / missing;
    if (missing >= 2 && missing < outs.length) {
      warn(
        coded(
          'W-XOR-RESIDUO-COMPARTIDO',
          M['W-XOR-RESIDUO-COMPARTIDO'](
            gatewayId,
            outs.filter((_, i) => declared[i] === undefined).join(', '),
          ),
        ),
      );
    }
    const weights = declared.map((p) => p ?? share);
    const total = weights.reduce<number>((acc, w) => acc + w, 0);
    // R-XOR-4: si la suma no es 1 se normaliza, con aviso. R-XOR-5: suma 0 es
    // `E-XOR-SUMA-CERO` (lo caza la validación); aquí no se normaliza para no producir NaN y
    // el sorteo cae en el descarte de R-XOR-7.
    if (total > 0 && Math.abs(total - 1) > 1e-9) {
      warn(coded('W-XOR-NORMALIZADA', M['W-XOR-NORMALIZADA'](gatewayId, total)));
      for (let i = 0; i < weights.length; i++) weights[i] = weights[i]! / total;
    }
    xorCache.set(key, weights);
    return weights;
  };

  const orCache = new Map<string, number[]>();
  const orWeights = (gatewayId: string, outs: readonly string[]): number[] => {
    const cached = orCache.get(gatewayId);
    if (cached !== undefined) return cached;
    const declared = outs.map((flowId) => spec[flowId]?.probability);
    // R-OR-2: una salida sin `probability` vale 1; un OR sin ninguna se comporta como un AND fork.
    if (declared.every((p) => p === undefined)) {
      warn(coded('W-OR-SIN-PROBABILIDAD', M['W-OR-SIN-PROBABILIDAD'](gatewayId)));
    }
    const weights = declared.map((p) => p ?? 1);
    orCache.set(gatewayId, weights);
    return weights;
  };

  /** R-XOR-7: un uniforme del stream del gateway y probabilidad acumulada en orden de documento. */
  const drawXor = (
    gatewayId: string,
    outs: readonly string[],
    taken: ReadonlySet<string> | undefined,
  ): string => {
    // R-COND-5: la firma solo se construye si el escenario declara condiciones; si no, la clave
    // es el gateway a secas y el camino es literalmente el de M2 (R-DEG-2).
    const matched = hasConditions ? conditionSignature(outs, taken) : undefined;
    const key = matched === undefined ? gatewayId : `${gatewayId}#${matched.join(',')}`;
    const weights = xorCache.get(key) ?? xorWeights(gatewayId, outs, key, matched);
    const u = rngFor(gatewayId).next();
    let acc = 0;
    for (let i = 0; i < outs.length; i++) {
      acc += weights[i]!;
      if (u < acc) return outs[i]!;
    }
    // Descarte por error de redondeo: el último con p > 0.
    for (let i = outs.length - 1; i >= 0; i--) if (weights[i]! > 0) return outs[i]!;
    return outs[outs.length - 1]!;
  };

  /** R-OR-1: un uniforme por salida, independientes, sin normalizar. R-OR-3: al menos una. */
  const drawOr = (gatewayId: string, outs: readonly string[]): string[] => {
    const weights = orWeights(gatewayId, outs);
    const rng = rngFor(gatewayId);
    const active: string[] = [];
    for (let i = 0; i < outs.length; i++) if (rng.next() < weights[i]!) active.push(outs[i]!);
    if (active.length > 0) return active;
    warn(coded('W-OR-VACIO', M['W-OR-VACIO'](gatewayId)));
    let pick = outs.findIndex((flowId) => ir.flows[flowId]?.isDefault === true);
    if (pick < 0) {
      pick = 0;
      for (let i = 1; i < outs.length; i++) if (weights[i]! > weights[pick]!) pick = i;
    }
    return [outs[pick]!];
  };

  /* --- movimiento de tokens ---------------------------------------- */

  /**
   * Recorre los flujos (0 segundos, R-TOK-4) y encola la llegada al nodo destino. `duration` solo
   * lo pasa el event gateway, con el retardo que ya sorteó para la rama ganadora (R-EVG-3).
   */
  const emit = (
    flowIds: readonly string[],
    caseId: number,
    marks: readonly number[],
    t: number,
    duration?: number,
  ): void => {
    // ADR-033 § 6: every flow of one call leaves the same node. If crossing one of them sent its
    // token to an error boundary and cancelled the sub-process holding that node (R-ERR-4), the
    // tokens the remaining flows would carry were cancelled with it and are never sent.
    const sourceId = flowIds.length > 0 && subprocesses !== undefined ? ir.flows[flowIds[0]!]?.from : undefined;
    const sourceEpoch = sourceId === undefined ? undefined : epochAt(caseId, sourceId);
    for (const flowId of flowIds) {
      if (sourceEpoch !== undefined && epochAt(caseId, sourceId!) !== sourceEpoch) break;
      if (isMeasuredCase(caseId)) flows[flowId] = (flows[flowId] ?? 0) + 1;
      // R-COND-3: se anota siempre, también en los casos de warm-up: ellos también ramifican.
      if (hasConditions) caseStates[caseId - 1]?.flowsTaken?.add(flowId);
      const to = ir.flows[flowId]?.to;
      // ADR-033 § 6: leaving and entering sub-processes; `false` when the token went to an error
      // boundary of the sub-process it was leaving instead (R-ERR-4).
      if (subprocesses !== undefined && !crossSubprocesses(flowId, caseId, marks, t)) continue;
      if (to !== undefined) {
        const epoch = subprocesses === undefined ? undefined : epochAt(caseId, to);
        heap.push({
          t,
          kind: 'enter',
          caseId,
          nodeId: to,
          marks,
          ...(duration === undefined ? {} : { duration }),
          ...(epoch === undefined ? {} : { epoch }),
        });
      }
    }
  };

  /** Pass-through: reenvía por la única salida (start, XOR convergente, fin de task/timer). */
  const forward = (node: Node, caseId: number, marks: readonly number[], t: number): void => {
    const flowId = node.outgoing[0];
    if (flowId !== undefined) emit([flowId], caseId, marks, t);
  };

  /* --- error boundaries and sub-process instances (ADR-033 § 5, § 6) -- */

  /**
   * R-ERR-2: the error boundary of `hostId` that one completion (or exit) fires, or `undefined`
   * for the normal path. One uniform from `<hostId>#error`, and only when at least one of the
   * host's error boundaries declares `errorProbability`, so a scenario without the field draws
   * nothing (ADR-033 § 1.3).
   */
  const drawError = (hostId: string): string | undefined => {
    const boundaries = errorBoundariesByHost.get(hostId);
    if (boundaries === undefined) return undefined;
    const weights = boundaries.map((boundaryId) => spec[boundaryId]?.errorProbability);
    if (weights.every((p) => p === undefined)) return undefined;
    const u = rngFor(`${hostId}#error`).next();
    let acc = 0;
    for (let i = 0; i < boundaries.length; i++) {
      acc += weights[i] ?? 0;
      if (u < acc) return boundaries[i]!;
    }
    // R-XOR-7's rounding rule: with a sum of 1, the last boundary with p > 0.
    if (Math.abs(acc - 1) <= 1e-9) {
      for (let i = boundaries.length - 1; i >= 0; i--) if ((weights[i] ?? 0) > 0) return boundaries[i]!;
    }
    return undefined;
  };

  /** Degradation (ADR-033 § 5): every error boundary of `hostId` without `errorProbability`. */
  const warnErrorWithoutProbability = (hostId: string): void => {
    for (const boundaryId of errorBoundariesByHost.get(hostId) ?? []) {
      if (spec[boundaryId]?.errorProbability !== undefined) continue;
      warn(coded('W-ERROR-SIN-PROBABILIDAD', M['W-ERROR-SIN-PROBABILIDAD'](boundaryId, hostId)));
    }
  };

  /** R-ERR-5 / R-BND-19: a boundary counts one `started` and one `completed` per firing, no row. */
  const countBoundaryFiring = (boundaryId: string, caseId: number): void => {
    if (!isMeasuredCase(caseId)) return;
    const counters = elements[boundaryId]!;
    counters.started++;
    counters.completed++;
  };

  // ADR-033 § 6: everything below only runs when a boundary event is attached to a sub-process
  // (`ProcessIR.subprocesses`); every other model keeps the code path it had (R-DEG-5).
  const subprocesses = ir.subprocesses;
  /** The sub-processes holding a node, innermost first (R-BND-15: following `parent`). */
  const containerCache = new Map<string, readonly string[]>();
  const containersOf = (nodeId: string): readonly string[] => {
    let chain = containerCache.get(nodeId);
    if (chain === undefined) {
      const found: string[] = [];
      for (let s = ir.nodes[nodeId]?.subprocessId; s !== undefined && !found.includes(s); s = subprocesses?.[s]?.parent) {
        found.push(s);
      }
      chain = found;
      containerCache.set(nodeId, chain);
    }
    return chain;
  };
  /**
   * What crossing a flow does: the sub-processes it leaves, innermost first, and those it enters,
   * outermost first (ADR-033 § 6). Computed once per flow.
   */
  const crossingCache = new Map<string, { leaves: readonly string[]; enters: readonly string[] }>();
  const crossingOf = (flowId: string): { leaves: readonly string[]; enters: readonly string[] } => {
    let crossing = crossingCache.get(flowId);
    if (crossing === undefined) {
      const flow = ir.flows[flowId];
      const from = flow === undefined ? [] : containersOf(flow.from);
      const to = flow === undefined ? [] : containersOf(flow.to);
      crossing = {
        leaves: from.filter((s) => !to.includes(s)),
        enters: to.filter((s) => !from.includes(s)).reverse(),
      };
      crossingCache.set(flowId, crossing);
    }
    return crossing;
  };
  const subprocessState = (caseId: number, subprocessId: string): SubprocessState => {
    const owner = caseStates[caseId - 1]!;
    owner.subprocesses ??= new Map();
    let sub = owner.subprocesses.get(subprocessId);
    if (sub === undefined) {
      sub = { tokens: 0, instance: undefined, marks: NO_MARKS, epoch: 0 };
      owner.subprocesses.set(subprocessId, sub);
    }
    return sub;
  };
  /** Epoch of the innermost sub-process holding `nodeId`, or `undefined` outside every one. */
  const epochAt = (caseId: number, nodeId: string): number | undefined => {
    const innermost = containersOf(nodeId)[0];
    return innermost === undefined ? undefined : subprocessState(caseId, innermost).epoch;
  };
  /**
   * `delta` tokens of the case appear (or disappear) at `nodeId`: every sub-process holding it
   * counts them, and one left with no token closes its instance (R-BND-15).
   */
  const adjustInside = (caseId: number, nodeId: string, delta: number): void => {
    if (subprocesses === undefined) return;
    for (const subprocessId of containersOf(nodeId)) {
      const sub = subprocessState(caseId, subprocessId);
      sub.tokens += delta;
      if (sub.tokens <= 0) sub.instance = undefined;
    }
  };
  let nextSubprocessInstance = 1;
  /**
   * R-BND-15 / R-BND-16: a token of the case enters `subprocessId`. With no open instance this
   * opens one and arms its deadlines, before the token's own enabling is queued, so a deadline
   * exactly as long as the work fires (R-BND-7).
   */
  const enterSubprocess = (subprocessId: string, caseId: number, marks: readonly number[], t: number): void => {
    const sub = subprocessState(caseId, subprocessId);
    sub.tokens += 1;
    if (sub.instance !== undefined) return;
    const instance = nextSubprocessInstance++;
    sub.instance = instance;
    sub.marks = marks;
    for (const boundaryId of boundariesByHost.get(subprocessId) ?? []) {
      const dist = spec[boundaryId]?.processingTime;
      // R-BND-8: with no time there is no deadline; the warning names the sub-process as host.
      if (dist === undefined) {
        warn(coded('W-BORDE-SIN-TIEMPO', M['W-BORDE-SIN-TIEMPO'](boundaryId, subprocessId)));
        continue;
      }
      const delay = Math.max(0, sample(dist, rngFor(boundaryId)));
      const calendar = hasCalendars ? calendarFor(boundaryId, NO_POOLS) : undefined;
      heap.push({
        t: calendar === undefined ? t + delay : addWorkingTime(calendar, nextOpen(calendar, t), delay),
        kind: 'deadline',
        caseId,
        nodeId: boundaryId,
        subprocessId,
        instance,
      });
    }
    warnErrorWithoutProbability(subprocessId);
  };
  /**
   * R-BND-17: cancel everything of the case inside `subprocessId` at `t`, and send one token
   * through `boundaryId` with `marks`. Used by an interrupting deadline and by an error on exit
   * (R-ERR-4).
   */
  const interruptSubprocess = (
    subprocessId: string,
    boundaryId: string,
    caseId: number,
    marks: readonly number[],
    t: number,
  ): void => {
    const owner = caseStates[caseId - 1]!;
    const inside = (nodeId: string): boolean => containersOf(nodeId).includes(subprocessId);
    const lost = subprocessState(caseId, subprocessId).tokens;
    // Open activity instances close `interrupted` with R-BND-5's accounting.
    const requestIds: string[] = [];
    for (const activityId of [...owner.activityIds]) {
      const activity = activities.get(activityId);
      if (activity === undefined || activity.closed || !inside(activity.nodeId)) continue;
      closeActivity(activity, t, 'interrupted');
      if (activity.requestId !== undefined) requestIds.push(activity.requestId);
      // R-MI-6 / R-BND-17: remaining multi-instance instances never run.
      if (activity.entry !== undefined) closeEntry(activity.entry);
    }
    // Join counters and blocked event gateways inside are discarded with their tokens.
    for (const joinId of [...owner.andCounts.keys()]) if (inside(joinId)) owner.andCounts.delete(joinId);
    for (const key of [...owner.orCounts.keys()]) {
      if (inside(key.slice(0, key.lastIndexOf('#')))) owner.orCounts.delete(key);
    }
    for (const [gatewayId, cases] of blockedGateways) if (inside(gatewayId)) cases.delete(caseId);
    // The sub-process and the ones nested in it close; the epoch makes their pending enablings
    // stale and the instance id their deadlines.
    for (const [nestedId, sub] of owner.subprocesses ?? []) {
      if (nestedId !== subprocessId && !isNestedIn(nestedId, subprocessId)) continue;
      sub.tokens = 0;
      sub.instance = undefined;
      sub.epoch += 1;
    }
    // The case loses those tokens and gains the boundary's, which is outside `subprocessId` but
    // inside every sub-process that encloses it: they never reach zero here.
    owner.tokens += 1 - lost;
    for (const enclosing of containersOf(boundaryId)) subprocessState(caseId, enclosing).tokens += 1 - lost;
    startAllocations(resourceManager.cancel(requestIds, t));
    countBoundaryFiring(boundaryId, caseId);
    forward(ir.nodes[boundaryId]!, caseId, marks, t);
  };
  /** Is `subprocessId` nested (at any depth) inside `ancestorId`? */
  const isNestedIn = (subprocessId: string, ancestorId: string): boolean => {
    const seen = new Set<string>();
    for (let s = subprocesses?.[subprocessId]?.parent; s !== undefined && !seen.has(s); s = subprocesses?.[s]?.parent) {
      if (s === ancestorId) return true;
      seen.add(s);
    }
    return false;
  };
  /**
   * The token of `caseId` crosses `flowId` (ADR-033 § 6): it leaves sub-processes innermost first,
   * each deciding its error (R-ERR-1, R-ERR-4), then enters the new ones outermost first. `false`
   * when an error boundary took the token, which then never reaches the flow's target.
   */
  const crossSubprocesses = (flowId: string, caseId: number, marks: readonly number[], t: number): boolean => {
    const { leaves, enters } = crossingOf(flowId);
    for (const subprocessId of leaves) {
      const boundaryId = drawError(subprocessId);
      if (boundaryId !== undefined) {
        interruptSubprocess(subprocessId, boundaryId, caseId, marks, t);
        return false;
      }
      const sub = subprocessState(caseId, subprocessId);
      sub.tokens -= 1;
      if (sub.tokens <= 0) sub.instance = undefined;
    }
    for (const subprocessId of enters) enterSubprocess(subprocessId, caseId, marks, t);
    return true;
  };

  /* --- actividades: tareas y timers ------------------------------- */

  /** Abre una instancia de actividad del caso, habilitada en `t`; no agenda nada todavía. */
  const createActivity = (
    node: Node,
    nodeId: string,
    caseId: number,
    marks: readonly number[],
    t: number,
    duration: number,
    entry?: MultiInstanceEntry,
  ): ActivityState => {
    const declaredResources = node.type === 'task' ? (spec[nodeId]?.resources ?? []) : [];
    // R-REC-4 / R-REC-6: los requisitos conservan el orden declarado en el escenario. La
    // adquisición AND es atómica en `ResourceManager` (no hay retención parcial que deshacer)
    // y la selección OR concede una sola alternativa, la primera declarada que esté libre.
    const requirements: ResourceRequirement[] = declaredResources.map((use) => ({
      poolId: use.ref,
      quantity: use.quantity ?? 1,
    }));
    // R-CAL-4: mientras la tarea espera no se sabe qué pool la atenderá, así que una OR
    // arrastra solo el calendario del elemento; `startAllocations` lo afina al conceder. En
    // AND y sin recursos la combinación ya es definitiva.
    const calendar = hasCalendars
      ? calendarFor(
          nodeId,
          spec[nodeId]?.selection === 'or' ? NO_POOLS : requirements.map((requirement) => requirement.poolId),
        )
      : undefined;
    // R-CAL-5 / R-EVT-3: sin recursos (y en un timer) el trabajo arranca en la apertura.
    const startedAt = requirements.length > 0
      ? null
      : calendar === undefined
        ? t
        : nextOpen(calendar, t);
    const activity: ActivityState = {
      id: String(nextActivityInstanceId++),
      caseId,
      nodeId,
      marks,
      enabledAt: t,
      duration,
      requirements,
      calendar,
      startedAt,
      closed: false,
      ...(entry === undefined ? {} : { entry }),
    };
    activities.set(activity.id, activity);
    caseStates[caseId - 1]?.activityIds.add(activity.id);
    return activity;
  };

  /**
   * R-BND-2/3/7: el borde cuenta desde que la tarea queda habilitada, con su propio flujo
   * de aleatorios (por eso las corridas sin bordes no cambian) y a reloj de pared salvo que
   * el borde declare calendario. Se encola **antes** que el `done` para que, con el mismo
   * instante, el desempate por orden de inserción lo gane el borde: interrumpa (R-BND-7) o
   * no (R-BND-13, donde «ganar» es encontrar al host todavía abierto y disparar). On a
   * multi-instance task it is armed once per entry, over the whole entry (R-MI-6).
   */
  const armBoundaries = (
    hostId: string,
    caseId: number,
    t: number,
    target: { readonly activityInstanceId: string } | { readonly entryId: string },
  ): void => {
    for (const boundaryId of boundariesByHost.get(hostId) ?? []) {
      const boundaryDist = spec[boundaryId]?.processingTime;
      // R-BND-8: sin tiempo no hay plazo que vencer; el borde nunca dispara.
      if (boundaryDist === undefined) {
        warn(coded('W-BORDE-SIN-TIEMPO', M['W-BORDE-SIN-TIEMPO'](boundaryId, hostId)));
        continue;
      }
      const delay = Math.max(0, sample(boundaryDist, rngFor(boundaryId)));
      const boundaryCalendar = hasCalendars ? calendarFor(boundaryId, NO_POOLS) : undefined;
      const at = boundaryCalendar === undefined
        ? t + delay
        : addWorkingTime(boundaryCalendar, nextOpen(boundaryCalendar, t), delay);
      heap.push(
        'entryId' in target
          ? { t: at, kind: 'multiBoundary', entryId: target.entryId, caseId, nodeId: boundaryId }
          : { t: at, kind: 'boundary', activityInstanceId: target.activityInstanceId, caseId, nodeId: boundaryId },
      );
    }
  };

  /** Agenda el fin de una actividad sin recursos, o pone en cola su solicitud. */
  const scheduleActivity = (activity: ActivityState): void => {
    if (activity.requirements.length === 0) {
      heap.push({
        t: activity.calendar === undefined
          ? activity.enabledAt + activity.duration
          : addWorkingTime(activity.calendar, activity.startedAt!, activity.duration),
        kind: 'done',
        activityInstanceId: activity.id,
        caseId: activity.caseId,
        nodeId: activity.nodeId,
      });
      return;
    }
    activity.requestId = activity.id;
    startAllocations(resourceManager.enqueue({
      id: activity.id,
      enabledAt: activity.enabledAt,
      requirements: activity.requirements,
      selection: spec[activity.nodeId]?.selection,
    }, activity.enabledAt));
    // R-CAL-11: si se quedó en cola, hay que despertarla cuando suba la capacidad de alguno
    // de sus pools; sin capacidad variable no agenda nada.
    if (activity.allocation === undefined) {
      for (const requirement of activity.requirements) scheduleCapacityRise(requirement.poolId, activity.enabledAt);
    }
  };

  /* --- multi-instance tasks (ADR-033 § 4) --------------------------- */

  /** Open multi-instance entries by id; an entry leaves the map when it closes. */
  const entries = new Map<string, MultiInstanceEntry>();
  let nextEntryId = 1;

  /** R-EVT-1: timer sin recurso. R-DEG-3 / R-EVT-2: sin processingTime dura 0. */
  const sampleTaskDuration = (nodeId: string): number => {
    const dist = spec[nodeId]?.processingTime;
    if (dist === undefined) {
      if (tareasSinTiempo.length === 0) warn(coded('W-TAREA-SIN-TIEMPO', M['W-TAREA-SIN-TIEMPO/elemento'](nodeId)));
      return 0;
    }
    return Math.max(0, sample(dist, rngFor(nodeId)));
  };

  /**
   * R-MI-2/R-MI-3: enables the next instance of `entry` at `t`, with its own `processingTime`
   * sample from the task's stream. Its enabling takes its own place in the resource queue, so
   * instances enabled at the same instant are ordered by `(enabledAt, seq)` (R-REC-3).
   */
  const enableInstance = (
    entry: MultiInstanceEntry,
    node: Node,
    t: number,
    duration = sampleTaskDuration(entry.nodeId),
  ): void => {
    entry.enabled += 1;
    if (isMeasuredCase(entry.caseId)) elements[entry.nodeId]!.started++;
    const activity = createActivity(node, entry.nodeId, entry.caseId, entry.marks, t, duration, entry);
    entry.open.add(activity.id);
    scheduleActivity(activity);
  };

  /** The entry is over: it leaves the map, and its boundary events find it closed (R-BND-9). */
  const closeEntry = (entry: MultiInstanceEntry): void => {
    entry.closed = true;
    entries.delete(entry.id);
  };

  /**
   * R-MI-6: every instance of `entry` still open closes `interrupted`, their requests (and, on an
   * error, the units of the instance that just completed) are dropped together (as `terminate` does, so a unit freed by one is never granted to a sibling that is
   * being cancelled), and instances not yet enabled are never created.
   */
  const interruptEntry = (entry: MultiInstanceEntry, t: number, completedRequestId?: string): void => {
    closeEntry(entry);
    const requestIds: string[] = completedRequestId === undefined ? [] : [completedRequestId];
    for (const activityId of entry.open) {
      const activity = activities.get(activityId);
      if (activity === undefined || activity.closed) continue;
      closeActivity(activity, t, 'interrupted');
      if (activity.requestId !== undefined) requestIds.push(activity.requestId);
    }
    entry.open.clear();
    startAllocations(resourceManager.cancel(requestIds, t));
  };

  /**
   * R-MI-1…R-MI-4: a token reaches a multi-instance task. `N` is one sample of `instances` from
   * the derived stream `<taskId>#instances`, drawn before any instance's duration; with
   * `cardinality` or the default nothing is drawn. With `N = 0` the token leaves in the same
   * instant: no instance, no row, no `started` and no boundary armed.
   */
  const enterMultiInstance = (
    node: Node,
    nodeId: string,
    caseId: number,
    marks: readonly number[],
    t: number,
  ): void => {
    const multiInstance = node.multiInstance!;
    const instances = spec[nodeId]?.instances;
    let total: number;
    if (instances !== undefined) {
      total = Math.floor(Math.max(0, sample(instances, rngFor(`${nodeId}#instances`))) + 0.5);
    } else if (multiInstance.cardinality !== undefined) {
      total = multiInstance.cardinality;
    } else {
      warn(coded('W-MULTI-SIN-CARDINALIDAD', M['W-MULTI-SIN-CARDINALIDAD'](nodeId)));
      total = 1;
    }
    if (total === 0) {
      forward(node, caseId, marks, t);
      return;
    }
    const entry: MultiInstanceEntry = {
      id: String(nextEntryId++),
      caseId,
      nodeId,
      marks,
      sequential: multiInstance.sequential,
      total,
      enabled: 0,
      open: new Set(),
      closed: false,
    };
    entries.set(entry.id, entry);
    // Instance 1's duration is sampled first, as on a plain task, so `N = 1` gives the plain
    // task's warnings in the same order; the draws come from other streams either way.
    const first = sampleTaskDuration(nodeId);
    warnErrorWithoutProbability(nodeId);
    // R-MI-6: armed once per entry, from the entry instant, before any instance's `done`.
    armBoundaries(nodeId, caseId, t, { entryId: entry.id });
    enableInstance(entry, node, t, first);
    if (!entry.sequential) for (let k = 1; k < total; k++) enableInstance(entry, node, t);
  };

  /**
   * R-MI-3/R-MI-4/R-MI-6: an instance of `entry` completed at `t` (its units already released,
   * unless an error was drawn for it).
   * With an error drawn for it (R-ERR-1), every other open instance closes `interrupted` and the
   * token leaves once, through the boundary. Otherwise a sequential entry enables the next
   * instance as a new enabling, behind the requests already waiting, and the token leaves through
   * the first outgoing flow when the last instance completes.
   */
  const completeInstance = (
    entry: MultiInstanceEntry,
    activity: ActivityState,
    node: Node,
    errorId: string | undefined,
    t: number,
  ): void => {
    entry.open.delete(activity.id);
    if (errorId !== undefined) {
      interruptEntry(entry, t, activity.requestId);
      countBoundaryFiring(errorId, entry.caseId);
      forward(ir.nodes[errorId]!, entry.caseId, entry.marks, t);
      return;
    }
    if (entry.enabled < entry.total) {
      if (entry.sequential) enableInstance(entry, node, t);
      return;
    }
    if (entry.open.size > 0) return;
    closeEntry(entry);
    forward(node, entry.caseId, entry.marks, t);
  };

  /* --- generadores de llegadas (R-PERF-5) --------------------------- */

  const emitted = new Map<string, number>();

  /** R-ARR-1: `triggerCount` sin `interTriggerTimer` = N llegadas en `t = 0`. */
  const ARRIVALS_AT_ZERO: Distribution = { type: 'constant', value: 0 };

  /**
   * Cadencia efectiva del start (R-ARR-1). Un `triggerCount` sin `interTriggerTimer` significa
   * N llegadas instantáneas en `t = 0`: es el nivel 1 de Bizagi, que solo pide "Max. arrival
   * count" y los porcentajes de los gateways, sin ningún campo de tiempo con el que espaciarlas
   * (help.bizagi.com/platform/en/level_1_example.htm). `undefined` = el start no genera nada.
   */
  const arrivalTimer = (nodeId: string): Distribution | undefined => {
    const element = spec[nodeId];
    if (element?.interTriggerTimer !== undefined) return element.interTriggerTimer;
    return element?.triggerCount === undefined ? undefined : ARRIVALS_AT_ZERO;
  };

  // Se recorre `ir.nodes` en orden de documento; solo fija el `seq` de las llegadas de t = 0
  // cuando hay varios starts, nunca una decisión (R-DET-1).
  for (const [nodeId, node] of Object.entries(ir.nodes)) {
    if (node.type !== 'start') continue;
    if (arrivalTimer(nodeId) === undefined) {
      warn(coded('W-START-SIN-LLEGADAS', M['W-START-SIN-LLEGADAS'](nodeId)));
      continue;
    }
    emitted.set(nodeId, 0);
    // R-ARR-1 / R-ARR-6: la primera llegada ocurre en t = 0, desplazada a la siguiente apertura
    // si el start declara calendario. El corte contra `tStop` se aplica al valor ya desplazado.
    const calendar = hasCalendars ? calendarFor(nodeId, NO_POOLS) : undefined;
    const first = calendar === undefined ? 0 : nextOpen(calendar, 0);
    if (first < tStop) heap.push({ t: first, kind: 'arrive', startId: nodeId });
  }

  // R-AND-1 / R-EVG-3: outgoing probabilities do not route AND or event-based gateways.
  for (const [nodeId, node] of Object.entries(ir.nodes)) {
    if (node.type !== 'and' && node.type !== 'eventGateway') continue;
    const message = node.type === 'eventGateway' ? M['W-PROB-IGNORADA/event'] : M['W-PROB-IGNORADA'];
    for (const flowId of node.outgoing) {
      if (spec[flowId]?.probability !== undefined) {
        warn(coded('W-PROB-IGNORADA', message(flowId, nodeId)));
      }
    }
  }

  /* --- bucle principal --------------------------------------------- */

  let nextActivationId = 1;
  /** Cuántas salidas activó cada fork OR: es la `k` que espera su join (R-OR-4). */
  const activationSize = new Map<number, number>();
  let clock = 0;
  let stoppedAt = 0;
  let cancelled = false;

  simulation: for (;;) {
    if (isAborted()) {
      cancelled = true;
      stoppedAt = clock;
      break;
    }
    const next = heap.peek();
    if (next === undefined) {
      stoppedAt = clock;
      break;
    }
    // R-ARR-5: en `t_stop` se descartan los eventos pendientes.
    if (next.t >= tStop) {
      stoppedAt = tStop;
      break;
    }
    heap.pop();
    // R-ARR-3 / R-CAL-11: una subida de capacidad a la que ya no espera nadie —porque la cola se
    // drenó antes con una liberación— no es un evento del modelo. Consumirla sin adelantar el
    // reloj evita que una corrida sin `run.duration` se alargue hasta esa subida y que
    // `stoppedAt` —y con él la ventana de todas las métricas— dependa del horario del pool.
    if (next.kind === 'capacity' && !waitsOnPool(next.poolId)) {
      pendingCapacity.delete(next.poolId);
      continue;
    }
    // R-BND-9: un borde cuya actividad ya se cerró (completó antes, o la mató un `terminate`) no
    // es un evento del modelo. Se consume sin tocar el reloj, por lo mismo que la subida de
    // capacidad: una corrida sin `run.duration` no debe estirar `stoppedAt` hasta un temporizador
    // que nunca iba a disparar (R-ARR-3).
    if (next.kind === 'boundary') {
      const pending = activities.get(boundaryTarget(next.activityInstanceId));
      if (pending === undefined || pending.closed) continue;
    }
    // R-EVT-5 / R-BND-9: el `done` de una actividad que ya cerró otro evento —el `terminate` que
    // mató el caso, o el borde que interrumpió al host— tampoco es un evento del modelo. Se
    // consume sin tocar el reloj por lo mismo que el borde zombi: una corrida sin `run.duration`
    // no debe estirar `stoppedAt` —y con él la ventana de todas las métricas (R-CAL-9)— hasta el
    // fin previsto de una tarea que ya nunca va a terminar (R-ARR-3).
    if (next.kind === 'done') {
      const pending = activities.get(next.activityInstanceId);
      if (pending === undefined || pending.closed) continue;
      const owner = caseStates[next.caseId - 1];
      if (owner === undefined || !owner.alive) continue;
    }
    // R-MI-6: the same for the boundary of a multi-instance entry that already closed, or whose
    // case a `terminate` killed.
    if (next.kind === 'multiBoundary') {
      const pending = entries.get(next.entryId);
      if (pending === undefined || pending.closed || caseStates[next.caseId - 1]?.alive !== true) continue;
    }
    // R-BND-16: a deadline whose sub-process instance already closed (the last token left, the
    // case died, or an enclosing sub-process was cancelled) is not a model event either.
    if (next.kind === 'deadline') {
      const owner = caseStates[next.caseId - 1];
      if (owner === undefined || !owner.alive || owner.subprocesses?.get(next.subprocessId)?.instance !== next.instance) {
        continue;
      }
    }
    // R-BND-17: an enabling sent into a sub-process that was cancelled since is discarded.
    if (next.kind === 'enter' && next.epoch !== undefined) {
      const owner = caseStates[next.caseId - 1];
      if (owner === undefined || !owner.alive || epochAt(next.caseId, next.nodeId) !== next.epoch) continue;
    }
    clock = next.t;
    options.onStep?.(clock);
    if (isAborted()) {
      cancelled = true;
      stoppedAt = clock;
      break;
    }

    if (next.kind === 'arrive') {
      const caseId = caseStates.length + 1; // R-TOK-2: entero monótono en orden de llegada.
      caseStates.push({
        instant: next.t,
        instantEvents: 0,
        id: caseId,
        startId: next.startId,
        startedAt: next.t,
        tokens: 1,
        endedAt: null,
        endId: null,
        alive: true,
        andCounts: new Map(),
        orCounts: new Map(),
        activityIds: new Set(),
        flowsTaken: hasConditions ? new Set() : undefined,
      });
      // ADR-033 § 6: a start left inside a sub-process (one that flattening did not rewire) puts
      // the case's token inside it from birth.
      const epoch = subprocesses === undefined ? undefined : epochAt(caseId, next.startId);
      adjustInside(caseId, next.startId, 1);
      heap.push({
        t: next.t,
        kind: 'enter',
        caseId,
        nodeId: next.startId,
        marks: NO_MARKS,
        ...(epoch === undefined ? {} : { epoch }),
      });

      // R-ARR-2: el generador para al emitir `triggerCount` casos o cuando la siguiente
      // llegada cae en `t ≥ t_stop`, lo primero que ocurra.
      const count = (emitted.get(next.startId) ?? 0) + 1;
      emitted.set(next.startId, count);
      const element = spec[next.startId];
      const interTrigger = arrivalTimer(next.startId);
      if (interTrigger !== undefined && count < (element?.triggerCount ?? Infinity)) {
        // La cadencia se mide en tiempo de reloj y **después** se desplaza a la apertura
        // (R-ARR-6): el muestreo consume el mismo uniforme haya calendario o no (R-DET-3).
        // R-ARR-12: with arrival phases the draw follows the phase in force; a draw that would
        // land past the start of the next phase is dropped and drawn again from that start with
        // the new phase's distribution (exact for exponential times, which have no memory).
        const phases = element?.arrivalPhases;
        let sampled: number;
        if (phases === undefined || phases.length === 0) {
          sampled = next.t + Math.max(0, sample(interTrigger, rngFor(next.startId)));
        } else {
          let from = next.t;
          let index = -1;
          while (index + 1 < phases.length && phases[index + 1]!.from <= from) index += 1;
          for (;;) {
            const dist = index < 0 ? interTrigger : phases[index]!.interTriggerTimer;
            sampled = from + Math.max(0, sample(dist, rngFor(next.startId)));
            const boundary = phases[index + 1];
            if (boundary === undefined || sampled < boundary.from) break;
            from = boundary.from;
            index += 1;
          }
        }
        const calendar = hasCalendars ? calendarFor(next.startId, NO_POOLS) : undefined;
        const at = calendar === undefined ? sampled : nextOpen(calendar, sampled);
        if (at < tStop) heap.push({ t: at, kind: 'arrive', startId: next.startId });
      }
      continue;
    }

    if (next.kind === 'capacity') {
      // R-CAL-11: la capacidad acaba de subir; se reevalúa la cola del pool. Una bajada no genera
      // evento: las tareas en curso no se interrumpen y `used` puede quedar por encima de la
      // capacidad hasta que terminen.
      pendingCapacity.delete(next.poolId);
      startAllocations(resourceManager.refresh([next.poolId], next.t));
      if (waitsOnPool(next.poolId)) scheduleCapacityRise(next.poolId, next.t);
      continue;
    }

    const state = caseStates[next.caseId - 1];
    // ponytail: cancelación perezosa de los eventos de un caso muerto por `terminate`
    // (R-EVT-5): se descartan al salir del heap en vez de buscarlos y borrarlos. Techo: el
    // heap carga eventos zombis de casos terminados. Camino de mejora: índice de eventos por
    // caso, si alguna vez `terminate` deja de ser marginal.
    if (state === undefined || !state.alive) continue;
    const node = ir.nodes[next.nodeId];
    if (node === undefined) continue;
    // Check only effective case events, after lazy cancellation and node lookup.
    // Exact comparison preserves every representable advance, however small.
    if (next.t > state.instant) {
      state.instant = next.t;
      state.instantEvents = 0;
    }
    if (state.instantEvents >= instantEventLimit) {
      throw new Error(coded('E-LIMITE-SIN-AVANCE', M['E-LIMITE-SIN-AVANCE'](
        next.nodeId, next.caseId, replication, next.t, instantEventLimit,
      )));
    }
    state.instantEvents += 1;
    const counters = elements[next.nodeId]!;

    if (next.kind === 'done') {
      const activity = activities.get(next.activityInstanceId);
      if (activity === undefined || activity.closed) continue;
      if (isMeasuredCase(next.caseId)) counters.completed++;
      closeActivity(activity, next.t, 'completed');
      // ADR-033 R-LOOP-2 + R-ERR-1: each completed iteration decides its error first; on error the
      // loop ends without drawing `#loop` and the token leaves through the boundary with the host
      // token's OR marks. Otherwise another iteration is a new enabling of the same task at this
      // instant, pushed to the heap like any other; the token only leaves after the last one.
      // The draw only reads `<taskId>#error`, so taking it before the release moves nothing else.
      const errorId = node.type === 'task' ? drawError(next.nodeId) : undefined;
      if (activity.requestId !== undefined) {
        // R-MI-6: on an error, a multi-instance instance gives its units back in the same batch
        // as its siblings' (`interruptEntry`), so none of them starts on the freed unit.
        if (activity.entry === undefined || errorId === undefined) {
          startAllocations(resourceManager.release([activity.requestId], next.t));
        }
      }
      const loop = activity.loopEntry === undefined ? undefined : loops.get(activity.loopEntry);
      if (activity.entry !== undefined) {
        completeInstance(activity.entry, activity, node, errorId, next.t);
      } else if (errorId === undefined && loop !== undefined && loopAgain(next.nodeId, node.loop?.maximum, loop.iteration)) {
        loop.iteration += 1;
        // R-BND-17: the next iteration carries the epoch of its sub-process, so a cancellation
        // queued at this same instant discards it like any other pending enabling.
        const epoch = subprocesses === undefined ? undefined : epochAt(next.caseId, next.nodeId);
        heap.push({
          t: next.t,
          kind: 'enter',
          caseId: next.caseId,
          nodeId: next.nodeId,
          marks: activity.marks,
          loopEntry: activity.loopEntry!,
          ...(epoch === undefined ? {} : { epoch }),
        });
      } else {
        if (loop !== undefined) loops.delete(activity.loopEntry!);
        // Completar una tarea incluye recorrer sus flujos salientes instantáneos (R-TOK-4).
        // Una cancelación activada por onEvent se observa después de cerrar esa transición
        // atómica, nunca entre el contador/row de la tarea y su forward.
        if (errorId === undefined) {
          forward(node, next.caseId, activity.marks, next.t);
        } else {
          countBoundaryFiring(errorId, next.caseId);
          forward(ir.nodes[errorId]!, next.caseId, activity.marks, next.t);
        }
      }
      if (isAborted()) {
        cancelled = true;
        stoppedAt = clock;
        break simulation;
      }
      continue;
    }

    if (next.kind === 'boundary') {
      const activity = activities.get(boundaryTarget(next.activityInstanceId));
      if (activity === undefined || activity.closed) continue;
      // R-BND-6: el borde cuenta un disparo entero (un `started` y un `completed` en el mismo
      // instante) y no emite fila de log propia, interrumpa o no.
      if (isMeasuredCase(next.caseId)) {
        counters.started++;
        counters.completed++;
      }
      if (node.interrupting === false) {
        // R-BND-11: el host sigue como si nada —su actividad no se cierra, su token no se toca—
        // y el disparo mete en el caso un token **nuevo**. R-BND-12: ese token no hereda las
        // marcas OR del host, porque ningún fork lo activó; duplicarlas rompería el conteo del
        // join que el token del host todavía tiene que cerrar (R-OR-5).
        //
        // R-BND-1 exige la salida; el `if` hace explícito que sin ella no se inventa un token
        // que nadie podría consumir y que dejaría el caso en vuelo para siempre (R-EVT-4).
        if (node.outgoing[0] !== undefined) {
          state.tokens += 1;
          adjustInside(next.caseId, next.nodeId, 1);
          forward(node, next.caseId, NO_MARKS, next.t);
        }
      } else {
        // R-BND-4/5: el borde cierra **esa** instancia de la tarea sin completarla (el host ya
        // contó `started`, nunca cuenta `completed`, como en R-EVT-6), suelta o cancela su
        // solicitud de recurso y sigue por su propia salida con las marcas OR que traía el host.
        closeActivity(activity, next.t, 'interrupted');
        if (activity.requestId !== undefined) {
          startAllocations(resourceManager.cancel([activity.requestId], next.t));
        }
        // ADR-033 R-LOOP-5: interrupting a loop closes the iteration in flight; no further one runs.
        if (activity.loopEntry !== undefined) loops.delete(activity.loopEntry);
        forward(node, next.caseId, activity.marks, next.t);
      }
      if (isAborted()) {
        cancelled = true;
        stoppedAt = clock;
        break simulation;
      }
      continue;
    }

    if (next.kind === 'deadline') {
      if (node.interrupting === false) {
        // R-BND-18: at most once per instance (one deadline per instance), a new token with no OR
        // marks, and the sub-process keeps running.
        countBoundaryFiring(next.nodeId, next.caseId);
        if (node.outgoing[0] !== undefined) {
          state.tokens += 1;
          adjustInside(next.caseId, next.nodeId, 1);
          forward(node, next.caseId, NO_MARKS, next.t);
        }
      } else {
        // R-BND-17: the token that leaves carries the marks of the one that opened the instance.
        const opened = subprocessState(next.caseId, next.subprocessId).marks;
        interruptSubprocess(next.subprocessId, next.nodeId, next.caseId, opened, next.t);
      }
      if (isAborted()) {
        cancelled = true;
        stoppedAt = clock;
        break simulation;
      }
      continue;
    }

    if (next.kind === 'multiBoundary') {
      const entry = entries.get(next.entryId);
      if (entry === undefined || entry.closed) continue;
      // R-MI-6 / R-BND-6: one whole firing, with no log row of its own.
      countBoundaryFiring(next.nodeId, next.caseId);
      if (node.interrupting === false) {
        // R-BND-11/12: the entry keeps running and the firing adds a token with no OR marks.
        if (node.outgoing[0] !== undefined) {
          state.tokens += 1;
          adjustInside(next.caseId, next.nodeId, 1);
          forward(node, next.caseId, NO_MARKS, next.t);
        }
      } else {
        interruptEntry(entry, next.t);
        forward(node, next.caseId, entry.marks, next.t);
      }
      if (isAborted()) {
        cancelled = true;
        stoppedAt = clock;
        break simulation;
      }
      continue;
    }

    // ADR-033 § 4: a multi-instance task counts its instances, not the token's entry (R-MI-5).
    if (node.multiInstance !== undefined) {
      enterMultiInstance(node, next.nodeId, next.caseId, next.marks, next.t);
      continue;
    }

    if (isMeasuredCase(next.caseId)) counters.started++;

    switch (node.type) {
      case 'start':
        // El start no consume tiempo ni recursos: reenvía el token.
        if (isMeasuredCase(next.caseId)) counters.completed++;
        forward(node, next.caseId, next.marks, next.t);
        break;

      case 'task':
      case 'timer': {
        // R-EVT-1: timer sin recurso. R-DEG-3 / R-EVT-2: sin processingTime dura 0.
        const dist = spec[next.nodeId]?.processingTime;
        if (dist === undefined) {
          if (node.type === 'timer') {
            warn(coded('W-TIMER-SIN-TIEMPO', M['W-TIMER-SIN-TIEMPO'](next.nodeId)));
          } else if (tareasSinTiempo.length === 0) {
            warn(coded('W-TAREA-SIN-TIEMPO', M['W-TAREA-SIN-TIEMPO/elemento'](next.nodeId)));
          }
        }
        // R-EVG-3: the winning branch of an event-based gateway arrives with its delay already
        // drawn — the very draw that won the race — so it is not sampled a second time here.
        const duration =
          next.duration ?? (dist === undefined ? 0 : Math.max(0, sample(dist, rngFor(next.nodeId))));
        const activity = createActivity(node, next.nodeId, next.caseId, next.marks, next.t, duration);
        // ADR-033 R-LOOP-1: every iteration is its own activity instance. Iteration 1 opens the
        // loop; a task with the marker and no `loop` in the scenario runs once, with a warning.
        if (next.loopEntry !== undefined) {
          activity.loopEntry = next.loopEntry;
          loops.get(next.loopEntry)!.current = activity.id;
        } else if (node.loop !== undefined) {
          if (spec[next.nodeId]?.loop === undefined) {
            warn(coded('W-BUCLE-SIN-PARAMETROS', M['W-BUCLE-SIN-PARAMETROS'](next.nodeId)));
          } else {
            activity.loopEntry = activity.id;
            loops.set(activity.id, { iteration: 1, current: activity.id });
          }
        }
        // ADR-033 § 5: an error boundary without its probability warns when its host is entered;
        // R-LOOP-5: on a loop the boundaries are armed once per entry, at iteration 1.
        if (node.type === 'task' && next.loopEntry === undefined) warnErrorWithoutProbability(next.nodeId);
        if (next.loopEntry === undefined) armBoundaries(next.nodeId, next.caseId, next.t, { activityInstanceId: activity.id });
        scheduleActivity(activity);
        break;
      }

      case 'throw':
        // R-THR-1: a none or message throw is a milestone: it counts the pass and forwards the
        // token in the same instant, with no time, no resource, no draw and no log row.
        if (isMeasuredCase(next.caseId)) counters.completed++;
        forward(node, next.caseId, next.marks, next.t);
        break;

      case 'xor':
        if (isMeasuredCase(next.caseId)) counters.completed++;
        // R-PERF-2: un XOR convergente (una sola salida) es una mezcla sin espera.
        if (node.outgoing.length <= 1) forward(node, next.caseId, next.marks, next.t);
        else emit([drawXor(next.nodeId, node.outgoing, state.flowsTaken)], next.caseId, next.marks, next.t);
        break;

      case 'eventGateway': {
        if (isMeasuredCase(next.caseId)) counters.completed++;
        // R-EVG-2/R-EVG-3: every branch is armed in this same instant, each with a delay drawn
        // from its **own** stream (§ 16), and R-EVG-4 gives the race to the earliest firing
        // instant. The comparison is strict, so a tie goes to the branch listed first in
        // `outgoing`, which is the document order of the gateway's flows (R-TOK-3).
        let winner: { flowId: string; delay: number; at: number } | undefined;
        for (const flowId of node.outgoing) {
          const eventId = ir.flows[flowId]?.to;
          if (eventId === undefined) continue;
          const dist = spec[eventId]?.processingTime;
          // R-EVG-5: a branch with no time has no delay to elapse, so it never fires.
          if (dist === undefined) {
            warn(coded('W-TIMER-SIN-TIEMPO', M['W-TIMER-SIN-TIEMPO/rama'](eventId, next.nodeId)));
            continue;
          }
          const delay = Math.max(0, sample(dist, rngFor(eventId)));
          // R-EVT-3: the branch waits 24×7 unless it declares its own calendar, so the race
          // compares the instants the branches would really fire at, not the raw delays. The
          // formula is the timer path's, which is what makes the winner's `done` land exactly on
          // the instant it won with.
          const calendar = hasCalendars ? calendarFor(eventId, NO_POOLS) : undefined;
          const at =
            calendar === undefined
              ? next.t + delay
              : addWorkingTime(calendar, nextOpen(calendar, next.t), delay);
          if (winner === undefined || at < winner.at) winner = { flowId, delay, at };
        }
        // R-EVG-6: with no branch able to fire the token stays at the gateway for good; the case
        // is counted as in flight and the gateway is named when the replication closes.
        if (winner === undefined) {
          const cases = blockedGateways.get(next.nodeId) ?? new Set<number>();
          cases.add(next.caseId);
          blockedGateways.set(next.nodeId, cases);
          break;
        }
        // R-EVG-3: one token, one branch. The losing branches are discarded without a trace: no
        // `started`, no `completed` and no flow count.
        emit([winner.flowId], next.caseId, next.marks, next.t, winner.delay);
        break;
      }

      case 'and': {
        if (node.incoming.length > 1) {
          // R-AND-2: contador por `(caso, join)`; el token que espera sigue vivo, así que el
          // caso no se da por terminado mientras haya joins a medias. R-AND-3: al disparar se
          // reinicia a 0, que es lo que hace correctos los bucles.
          const got = (state.andCounts.get(next.nodeId) ?? 0) + 1;
          if (got < node.incoming.length) {
            state.andCounts.set(next.nodeId, got);
            break;
          }
          state.andCounts.delete(next.nodeId);
          state.tokens -= node.incoming.length - 1;
          adjustInside(next.caseId, next.nodeId, -(node.incoming.length - 1));
        }
        if (isMeasuredCase(next.caseId)) counters.completed++;
        state.tokens += node.outgoing.length - 1; // R-AND-1: un token por salida, sin sorteo.
        adjustInside(next.caseId, next.nodeId, node.outgoing.length - 1);
        emit(node.outgoing, next.caseId, next.marks, next.t);
        break;
      }

      case 'or': {
        let marks = next.marks;
        if (node.incoming.length > 1) {
          const activation = marks[marks.length - 1];
          if (activation === undefined) {
            // R-OR-6: sin marca activa el join es pass-through (mezcla).
            warn(coded('W-OR-JOIN-SIN-FORK', M['W-OR-JOIN-SIN-FORK'](next.nodeId)));
          } else {
            // R-OR-5: el join espera los `k` tokens que activó el fork emparejado, contando
            // por la marca más reciente. R-OR-7: la clave incluye el `activationId`, así que
            // una vuelta nueva del ciclo estrena contador.
            const key = `${next.nodeId}#${activation}`;
            const expected = activationSize.get(activation) ?? 1;
            const got = (state.orCounts.get(key) ?? 0) + 1;
            if (got < expected) {
              state.orCounts.set(key, got);
              break;
            }
            state.orCounts.delete(key);
            state.tokens -= expected - 1;
            adjustInside(next.caseId, next.nodeId, -(expected - 1));
            marks = marks.slice(0, -1); // se desapila la marca (R-OR-4, LIFO).
          }
        }
        if (isMeasuredCase(next.caseId)) counters.completed++;
        if (node.outgoing.length <= 1) {
          forward(node, next.caseId, marks, next.t);
          break;
        }
        // R-OR-4: el fork registra `(caso, forkId, activationId, k)` y marca cada token emitido.
        const active = drawOr(next.nodeId, node.outgoing);
        const activationId = nextActivationId++;
        activationSize.set(activationId, active.length);
        state.tokens += active.length - 1;
        adjustInside(next.caseId, next.nodeId, active.length - 1);
        emit(active, next.caseId, [...marks, activationId], next.t);
        break;
      }

      case 'end':
        // R-EVT-4: el end consume el token; el caso termina cuando se queda sin tokens, no
        // cuando el primero toca un end.
        if (isMeasuredCase(next.caseId)) counters.completed++;
        state.tokens -= 1;
        adjustInside(next.caseId, next.nodeId, -1);
        if (state.tokens <= 0) {
          state.endedAt = next.t;
          // El desenlace es el end que consumió el último token: el caso termina ahí (R-EVT-4).
          state.endId = next.nodeId;
        }
        break;

      case 'terminate':
        // R-EVT-5: mata todos los tokens del caso, sus contadores de join y sus marcas; el
        // caso cuenta como completado en ese instante y no afecta a los demás.
        if (isMeasuredCase(next.caseId)) counters.completed++;
        state.tokens = 0;
        state.alive = false;
        state.andCounts.clear();
        state.orCounts.clear();
        state.endedAt = next.t;
        state.endId = next.nodeId;
        {
          const requestIds: string[] = [];
          for (const activityId of [...state.activityIds]) {
            const activity = activities.get(activityId);
            if (activity === undefined || activity.closed) continue;
            closeActivity(activity, next.t, 'terminated');
            if (activity.requestId !== undefined) requestIds.push(activity.requestId);
            if (activity.loopEntry !== undefined) loops.delete(activity.loopEntry);
            // R-MI-6: an open entry always has an open instance, so this closes every one of them.
            if (activity.entry !== undefined) closeEntry(activity.entry);
          }
          startAllocations(resourceManager.cancel(requestIds, next.t));
        }
        break;
    }
  }

  /* --- cierre ------------------------------------------------------- */

  // R-TOK-6: el corte conserva lifecycle de todas las tareas abiertas. Se cancelan juntas para
  // que ninguna concesión artificial ocurra mientras se está desmantelando la réplica.
  const openRequestIds: string[] = [];
  for (const activity of activities.values()) {
    if (activity.closed) continue;
    closeActivity(activity, stoppedAt, 'inFlight');
    if (activity.requestId !== undefined) openRequestIds.push(activity.requestId);
  }
  resourceManager.cancel(openRequestIds, stoppedAt);

  // R-OR-8 / R-AND-4: los tokens que quedan esperando en un join al parar cuentan como caso
  // en vuelo y avisan.
  const blocked = new Map<string, number>();
  for (const state of caseStates) {
    if (state.endedAt !== null) continue;
    const joins = new Set<string>();
    for (const [joinId, got] of state.andCounts) if (got > 0) joins.add(joinId);
    for (const key of state.orCounts.keys()) joins.add(key.slice(0, key.lastIndexOf('#')));
    for (const joinId of joins) blocked.set(joinId, (blocked.get(joinId) ?? 0) + 1);
  }
  // R-EVG-6: a token stuck at an event gateway whose branches have no time can never leave, so
  // its case is one more case left in flight. Same code as the blocked join, its own text.
  const stuck = new Map<string, number>();
  for (const [gatewayId, cases] of blockedGateways) {
    let affected = 0;
    for (const caseId of cases) if (caseStates[caseId - 1]?.endedAt === null) affected += 1;
    if (affected > 0) stuck.set(gatewayId, affected);
  }

  for (const nodeId of Object.keys(ir.nodes)) {
    const affected = blocked.get(nodeId);
    if (affected !== undefined) {
      warn(coded('W-JOIN-BLOQUEADO', M['W-JOIN-BLOQUEADO'](nodeId, affected)));
    }
    const held = stuck.get(nodeId);
    if (held !== undefined) {
      warn(coded('W-JOIN-BLOQUEADO', M['W-JOIN-BLOQUEADO/evento'](nodeId, held)));
    }
  }

  return {
    replication,
    stoppedAt,
    statisticsDuration: Math.max(0, stoppedAt - warmup),
    cases: caseStates
      .filter((state) => state.startedAt >= warmup)
      .map((state) => ({
        caseId: state.id,
        startId: state.startId,
        startedAt: state.startedAt,
        endedAt: state.endedAt,
        endId: state.endId,
      })),
    rows,
    flows,
    elements,
    warnings: [...warningCounts].map(([message, count]) =>
      count > 1 ? chrome.repeated(message, count) : message,
    ),
    ...(cancelled ? { cancelled: true as const } : {}),
  };
}
