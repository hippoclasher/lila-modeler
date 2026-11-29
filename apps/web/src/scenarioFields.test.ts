/**
 * #332. Las tres tablas puras del panel: qué campo aplica a qué elemento (§ 2.5), la unidad de
 * presentación (R1/R2) y el instante de `run.start` (R8). Sin DOM: lo que se comprueba aquí es
 * aritmética y una tabla, y un jsdom por delante solo la escondería.
 */
import { describe, expect, it } from 'vitest';

import { ElementSchema } from '@lila-modeler/engine/schema';

import {
  DESFASES,
  aSegundos,
  aUnidad,
  componerInstante,
  esTiempoEnSegundos,
  esUnidadTiempo,
  CAMPOS_DE_PASO,
  fieldsForKind,
  fieldsForStep,
  marcadoresDe,
  partesInstante,
  repartoXor,
} from './scenarioFields';
import { PASO_IDS } from './ids';

describe('fieldsForKind (§ 2.5, columna «Applies to»)', () => {
  it('una tarea ofrece su tiempo y sus recursos, y nunca los de un inicio ni la probabilidad', () => {
    const tarea = fieldsForKind('task')!;
    expect(tarea).toEqual(['processingTime', 'resources', 'selection', 'fixedCost', 'calendar']);
    expect(tarea).not.toContain('interTriggerTimer');
    expect(tarea).not.toContain('triggerCount');
    expect(tarea).not.toContain('probability');
  });

  it('un inicio ofrece las llegadas y un flujo solo la probabilidad', () => {
    expect(fieldsForKind('start')).toEqual([
      'interTriggerTimer',
      'arrivalPhases',
      'triggerCount',
      'calendar',
      'fixedCost',
    ]);
    expect(fieldsForKind('flow')).toEqual(['probability', 'conditions']);
  });

  it('un temporizador tiene tiempo pero no recursos, y un fin solo su coste fijo', () => {
    expect(fieldsForKind('timer')).toEqual(['processingTime', 'calendar', 'fixedCost']);
    expect(fieldsForKind('timer')).not.toContain('resources');
    expect(fieldsForKind('end')).toEqual(['fixedCost']);
    expect(fieldsForKind('terminate')).toEqual(['fixedCost']);
    // ADR-033 R-THR-2: an intermediate throw event is a milestone with no field of its own.
    expect(fieldsForKind('throw')).toEqual([]);
    // ADR-033 § 5 (#703): an error boundary takes only `errorProbability`.
    expect(fieldsForKind('errorBoundary')).toEqual(['errorProbability']);
  });

  it('ADR-033 § 1.7 (#703): a task offers loop and instances only with the marker that takes them', () => {
    const sin = { bucle: false, multiInstancia: false };
    expect(fieldsForKind('task', sin)).toEqual(fieldsForKind('task'));
    expect(fieldsForKind('task', { bucle: true, multiInstancia: false })).toEqual([
      'processingTime', 'loop', 'resources', 'selection', 'fixedCost', 'calendar',
    ]);
    expect(fieldsForKind('task', { bucle: false, multiInstancia: true })).toEqual([
      'processingTime', 'instances', 'resources', 'selection', 'fixedCost', 'calendar',
    ]);
    // A marker means nothing on another class: a timer is never a loop.
    expect(fieldsForKind('timer', { bucle: true, multiInstancia: true })).toEqual(fieldsForKind('timer'));
    expect(marcadoresDe({ loop: {} })).toEqual({ bucle: true, multiInstancia: false });
    expect(marcadoresDe({ multiInstance: { sequential: true } })).toEqual({ bucle: false, multiInstancia: true });
    expect(marcadoresDe(undefined)).toEqual(sin);
  });

  it('una compuerta no tiene ningún campo de elemento; sus ramas se editan en su vista', () => {
    // #81: la compuerta basada en eventos tampoco, y su carrera se parametriza en cada evento de
    // rama, que es un `timer` del IR y por eso ya ofrece `processingTime` (SEMANTICS R-EVG-2).
    for (const compuerta of ['xor', 'or', 'and', 'eventGateway'] as const) {
      expect(fieldsForKind(compuerta)).toEqual([]);
    }
  });

  it('sin IR no se filtra nada: null es «no sé», no «ninguno»', () => {
    expect(fieldsForKind(null)).toBe(null);
  });

  it('todo lo que ofrece existe en el esquema, y ningún campo del esquema se queda huérfano', () => {
    const delEsquema = new Set(Object.keys(ElementSchema.shape));
    // Los reservados de § 4 no los ofrece nadie a propósito: el motor los rechaza con error.
    const reservados = new Set(['priority', 'preempt', 'batch', 'conditions']);
    const ofrecidos = new Set(
      (['task', 'start', 'timer', 'end', 'terminate', 'flow', 'errorBoundary'] as const).flatMap(
        (c) => fieldsForKind(c, { bucle: true, multiInstancia: true })!,
      ),
    );
    // ADR-033 § 1.7: `loop` and `instances` are offered only on a task with a loop or a
    // multi-instance marker, which the class alone does not say.
    const conMarcador = new Set(['loop', 'instances']);
    for (const campo of ofrecidos) expect(delEsquema.has(campo)).toBe(true);
    for (const campo of conMarcador) {
      expect(delEsquema.has(campo)).toBe(true);
      expect(fieldsForKind('task')).not.toContain(campo);
    }
    for (const campo of delEsquema) {
      if (!reservados.has(campo)) expect(ofrecidos.has(campo)).toBe(true);
    }
  });
});

describe('unidad de presentación (R1, R2)', () => {
  it('el entero va y vuelve exacto en las cuatro unidades', () => {
    expect(aSegundos(5, 'min')).toBe(300);
    expect(aUnidad(300, 'min')).toBe(5);
    expect(aSegundos(480, 'min')).toBe(28_800);
    expect(aUnidad(28_800, 'min')).toBe(480);
    expect(aSegundos(8, 'h')).toBe(28_800);
    expect(aSegundos(1, 'day')).toBe(86_400);
    expect(aSegundos(42, 's')).toBe(42);
    expect(aUnidad(42, 's')).toBe(42);
  });

  it('el binario no deja cola: 0.1 min son 6 s, no 6.000000000000001', () => {
    expect(aSegundos(0.1, 'min')).toBe(6);
    expect(aUnidad(90, 'min')).toBe(1.5);
    expect(aUnidad(1, 'day')).toBe(0.000012);
  });

  it('esUnidadTiempo solo acepta las cuatro del formato', () => {
    expect(['s', 'min', 'h', 'day'].every(esUnidadTiempo)).toBe(true);
    expect(esUnidadTiempo('week')).toBe(false);
    expect(esUnidadTiempo(undefined)).toBe(false);
  });
});

/** Los reservados de § 4 salen en Tiempos para cualquier clase (se dibujan solo si están). */
const RESERVADOS = ['priority', 'preempt', 'batch', 'conditions'];

function sinReservados(campos: readonly string[]): readonly string[] {
  return campos.filter((campo) => !RESERVADOS.includes(campo));
}

describe('fieldsForStep (#333/#396, Lote M: Llegadas, Tiempos, Rutas, Recursos, Calendarios, Ejecución)', () => {
  it('una tarea enseña su tiempo y su costo en Tiempos y sus recursos en Recursos, nunca a la vez', () => {
    expect(sinReservados(fieldsForStep('times', 'task'))).toEqual(['processingTime', 'fixedCost']);
    expect(fieldsForStep('resources', 'task')).toEqual(['resources', 'selection']);
    expect(fieldsForStep('times', 'task')).not.toContain('resources');
    expect(fieldsForStep('resources', 'task')).not.toContain('processingTime');
    expect(fieldsForStep('calendars', 'task')).toEqual(['calendar']);
    expect(fieldsForStep('arrivals', 'task')).toEqual([]);
    expect(sinReservados(fieldsForStep('routes', 'task'))).toEqual([]);
    expect(fieldsForStep('run', 'task')).toEqual([]);
  });

  it('ADR-033 (#703): loop and instances go to Times with their marker, errorProbability to Routes', () => {
    const ambos = { bucle: true, multiInstancia: true };
    expect(sinReservados(fieldsForStep('times', 'task', ambos))).toEqual(['processingTime', 'fixedCost', 'loop', 'instances']);
    expect(fieldsForStep('resources', 'task', ambos)).toEqual(['resources', 'selection']);
    expect(sinReservados(fieldsForStep('routes', 'errorBoundary'))).toEqual(['errorProbability']);
    for (const paso of ['arrivals', 'times', 'resources', 'calendars', 'run'] as const) {
      expect(sinReservados(fieldsForStep(paso, 'errorBoundary'))).toEqual([]);
    }
  });

  it('un temporizador tiene su tiempo en Tiempos', () => {
    expect(sinReservados(fieldsForStep('times', 'timer'))).toEqual(['processingTime', 'fixedCost']);
  });

  it('las dos llegadas de un inicio van juntas al paso Llegadas', () => {
    expect(fieldsForStep('arrivals', 'start')).toEqual(['interTriggerTimer', 'arrivalPhases', 'triggerCount']);
    expect(sinReservados(fieldsForStep('times', 'start'))).toEqual(['fixedCost']);
  });

  it('un flujo lleva su probabilidad y sus condiciones a Rutas', () => {
    // `conditions` va al mismo paso: también decide el reparto (ADR-028).
    expect(sinReservados(fieldsForStep('routes', 'flow'))).toEqual(['probability']);
    expect(fieldsForStep('routes', 'flow')).toContain('conditions');
    for (const paso of ['arrivals', 'resources', 'calendars', 'run'] as const) {
      expect(fieldsForStep(paso, 'flow')).toEqual([]);
    }
    expect(sinReservados(fieldsForStep('times', 'flow'))).toEqual([]);
  });

  it('una compuerta no tiene campos propios en ningún paso', () => {
    for (const paso of PASO_IDS) expect(sinReservados(fieldsForStep(paso, 'xor'))).toEqual([]);
  });

  it('sin IR se ofrece el paso entero: filtrar por una clase que no se conoce sería inventar', () => {
    for (const paso of PASO_IDS) expect(fieldsForStep(paso, null)).toEqual(CAMPOS_DE_PASO[paso]);
  });

  it('los reservados de § 4 sobreviven al filtro, o no habría paso desde el que borrarlos', () => {
    // No los declara ninguna clase, así que sin la excepción se volverían invisibles: un
    // `priority` heredado se quedaría escrito para siempre, con su error y sin botón.
    for (const reservado of ['priority', 'preempt', 'batch']) {
      expect(fieldsForStep('times', 'task')).toContain(reservado);
    }
    expect(fieldsForStep('routes', 'task')).toContain('conditions');
  });

  it('cada campo del esquema pertenece exactamente a un paso', () => {
    const delEsquema = Object.keys(ElementSchema.shape);
    for (const campo of delEsquema) {
      const pasos = PASO_IDS.filter((paso) => CAMPOS_DE_PASO[paso].includes(campo));
      expect(pasos, campo).toHaveLength(1);
    }
    // Y ningún paso ofrece algo que el esquema no tenga.
    for (const paso of PASO_IDS) {
      for (const campo of CAMPOS_DE_PASO[paso]) expect(delEsquema).toContain(campo);
    }
  });
});

describe('esTiempoEnSegundos', () => {
  it('las duraciones de la corrida sí; el instante y los enteros de control no', () => {
    expect(esTiempoEnSegundos(['run', 'duration'])).toBe(true);
    expect(esTiempoEnSegundos(['run', 'warmup'])).toBe(true);
    expect(esTiempoEnSegundos(['run', 'serviceLevel'])).toBe(true);
    expect(esTiempoEnSegundos(['run', 'start'])).toBe(false);
    expect(esTiempoEnSegundos(['run', 'replications'])).toBe(false);
    expect(esTiempoEnSegundos(['run', 'seed'])).toBe(false);
  });

  it('los parámetros de una distribución de tiempo sí; sus formas y sus contadores no', () => {
    const t = (...resto: (string | number)[]): boolean =>
      esTiempoEnSegundos(['elements', 'Task_1', 'processingTime', ...resto]);
    expect(t('value')).toBe(true);
    expect(t('min')).toBe(true);
    expect(t('mode')).toBe(true);
    expect(t('max')).toBe(true);
    expect(t('mean')).toBe(true);
    expect(t('sd')).toBe(true);
    expect(t('shape')).toBe(false);
    expect(t('scale')).toBe(false);
    expect(t('k')).toBe(false);
    expect(t('alpha')).toBe(false);
    expect(t('beta')).toBe(false);
    expect(t('n')).toBe(false);
    expect(t('p')).toBe(false);
    // La `user` empírica: el valor del punto es un tiempo, su probabilidad no.
    expect(t('points', 0, 'value')).toBe(true);
    expect(t('points', 0, 'probability')).toBe(false);
  });

  it('el dinero y lo que no es una distribución de tiempo se quedan fuera', () => {
    expect(esTiempoEnSegundos(['elements', 'Task_1', 'fixedCost'])).toBe(false);
    expect(esTiempoEnSegundos(['elements', 'Flow_1', 'probability'])).toBe(false);
    expect(esTiempoEnSegundos(['elements', 'Start_1', 'triggerCount'])).toBe(false);
    expect(esTiempoEnSegundos(['resources', 'cajero', 'costPerHour'])).toBe(false);
    expect(esTiempoEnSegundos(['resources', 'cajero', 'capacity'])).toBe(false);
    // `interTriggerTimer` sí, que es la otra distribución de tiempo.
    expect(esTiempoEnSegundos(['elements', 'Start_1', 'interTriggerTimer', 'mean'])).toBe(true);
  });

  it('R-ARR-12: the start of an arrival phase and its distribution are times', () => {
    expect(esTiempoEnSegundos(['elements', 'Start_1', 'arrivalPhases', 0, 'from'])).toBe(true);
    expect(esTiempoEnSegundos(['elements', 'Start_1', 'arrivalPhases', 0, 'interTriggerTimer', 'mean'])).toBe(true);
    expect(esTiempoEnSegundos(['elements', 'Start_1', 'arrivalPhases', 0, 'interTriggerTimer', 'shape'])).toBe(false);
    expect(esTiempoEnSegundos(['elements', 'Start_1', 'arrivalPhases', 0])).toBe(false);
  });
});

describe('run.start (R8)', () => {
  it('parte y recompone el instante del ejemplo sin cambiarlo', () => {
    const partes = partesInstante('2026-09-07T08:00:00-06:00');
    expect(partes).toEqual({ fechaHora: '2026-09-07T08:00:00', desfase: '-06:00' });
    expect(componerInstante(partes!.fechaHora, partes!.desfase)).toBe('2026-09-07T08:00:00-06:00');
  });

  it('rellena los segundos que el datetime-local se deja', () => {
    expect(componerInstante('2026-09-07T08:00', '-06:00')).toBe('2026-09-07T08:00:00-06:00');
    expect(partesInstante('2026-09-07T08:00-06:00')?.fechaHora).toBe('2026-09-07T08:00:00');
  });

  it('lo que no es un instante con desfase devuelve null: el panel cae a la entrada de texto', () => {
    expect(partesInstante('2026-09-07T08:00:00')).toBe(null);
    expect(partesInstante('ayer por la mañana')).toBe(null);
    expect(partesInstante(undefined)).toBe(null);
    expect(partesInstante(1757250000)).toBe(null);
  });

  it('los desfases van de −12:00 a +14:00 en medias horas y no repiten', () => {
    expect(DESFASES[0]).toBe('-12:00');
    expect(DESFASES.at(-1)).toBe('+14:00');
    expect(DESFASES).toContain('+05:30');
    expect(DESFASES).toContain('-06:00');
    expect(new Set(DESFASES).size).toBe(DESFASES.length);
  });
});

describe('repartoXor (R-XOR-1…4, el reparto que hace el motor)', () => {
  it('sin ninguna declarada reparte por igual y no avisa (R-XOR-1)', () => {
    expect(repartoXor([undefined, undefined])).toEqual({ pesos: [0.5, 0.5], total: 1, avisa: false });
  });

  it('una declarada y otra sin número: la que falta se lleva el resto (R-XOR-2)', () => {
    expect(repartoXor([0.4, undefined])).toEqual({ pesos: [0.4, 0.6], total: 1, avisa: false });
  });

  it('dos sin número se reparten el residuo por igual (R-XOR-3)', () => {
    expect(repartoXor([0.4, undefined, undefined])).toEqual({
      pesos: [0.4, 0.3, 0.3],
      total: 1,
      avisa: false,
    });
  });

  it('todas declaradas y sumando 1: nada que normalizar', () => {
    expect(repartoXor([0.4, 0.6]).avisa).toBe(false);
  });

  it('solo avisa cuando los números declarados se pasan o se quedan cortos (R-XOR-4)', () => {
    expect(repartoXor([0.5, 0.6])).toEqual({ pesos: [0.5, 0.6], total: 1.1, avisa: true });
    expect(repartoXor([0.4, 0.4])).toEqual({ pesos: [0.4, 0.4], total: 0.8, avisa: true });
  });

  it('declaradas por encima de 1 no dejan residuo negativo a la que falta', () => {
    expect(repartoXor([0.7, 0.8, undefined])).toEqual({ pesos: [0.7, 0.8, 0], total: 1.5, avisa: true });
  });

  it('suma cero no avisa: es E-XOR-SUMA-CERO, que el linter da como error aparte (R-XOR-5)', () => {
    expect(repartoXor([0, 0])).toEqual({ pesos: [0, 0], total: 0, avisa: false });
  });
});
