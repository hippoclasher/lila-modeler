// @vitest-environment jsdom
/**
 * #332 — parametrizar desde el diagrama: lo que el panel enseña depende de **qué** se ha
 * seleccionado en el lienzo, no del esquema entero.
 *
 * Cinco cosas, una por hueco de la auditoría del ticket: los campos por tipo de elemento, la
 * vista de compuerta, los selectores de grupo y calendario, la unidad de presentación de los
 * tiempos, `run.start` como fecha + desfase, y el JSON como vista avanzada.
 *
 * Los gestos son los de `ScenarioPanel.test.tsx` (setter nativo + evento); lo único nuevo es el
 * anfitrión, que trae botones para seleccionar cualquier id del IR: en la app la selección la da
 * el lienzo, y aquí hace falta poder tocar un `Gateway_…` que todavía no está en `elements`.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { ProcessIR } from '@lila-modeler/engine';
import { parseBpmn } from '@lila-modeler/engine/bpmn';
import { parseScenario, validateScenario } from '@lila-modeler/engine/schema';

import { VistaJson, ScenarioPanel } from './ScenarioPanel.js';
import { setLocale } from './i18n';
import { es } from './strings.es';

setLocale('es');

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = resolve(AQUI, '../../..');
const CASO = 'packages/engine/test/fixtures/service-request';

type Json = Record<string, unknown>;

let ir: ProcessIR;

beforeAll(async () => {
  const parsed = await parseBpmn(readFileSync(resolve(RAIZ, `${CASO}/model.bpmn`), 'utf8'));
  ir = parsed.ir;
}, 120_000);

/* ------------------------------------------------------------------ *
 * Montaje y gestos (los de `ScenarioPanel.test.tsx`)
 * ------------------------------------------------------------------ */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let raiz: Root | null = null;
let contenedor: HTMLDivElement | null = null;

function montar(nodo: React.JSX.Element): void {
  contenedor = document.createElement('div');
  document.body.appendChild(contenedor);
  raiz = createRoot(contenedor);
  act(() => {
    raiz!.render(nodo);
  });
}

afterEach(() => {
  if (raiz !== null) act(() => raiz!.unmount());
  contenedor?.remove();
  raiz = null;
  contenedor = null;
});

function teclear(id: string, texto: string): void {
  const campo = document.getElementById(id);
  if (!(campo instanceof HTMLInputElement)) throw new Error(`no hay input con id ${id}`);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(campo, texto);
    campo.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function elegir(id: string, valor: string): void {
  const campo = document.getElementById(id);
  if (!(campo instanceof HTMLSelectElement)) throw new Error(`no hay select con id ${id}`);
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(campo, valor);
    campo.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function areaTexto(etiqueta: string): HTMLTextAreaElement {
  const encontrada = [...document.querySelectorAll('textarea')].find(
    (t) => t.getAttribute('aria-label') === etiqueta,
  );
  if (encontrada === undefined) throw new Error(`no hay textarea «${etiqueta}»`);
  return encontrada;
}

function tecleaArea(etiqueta: string, texto: string): void {
  const campo = areaTexto(etiqueta);
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(campo, texto);
    campo.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function pulsar(texto: string): void {
  const destino = [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === texto,
  );
  if (destino === undefined) throw new Error(`no hay botón «${texto}»`);
  act(() => {
    destino.click();
  });
}

/**
 * #333: el panel abre en Tiempos (Lote M), así que una sección de otro paso hay que pedirla antes. El
 * rótulo va escrito a mano —es un test— y es el del catálogo español que fija `setLocale`.
 */
function irAPaso(paso: 'arrivals' | 'times' | 'routes' | 'resources' | 'calendars' | 'run'): void {
  // By `data-paso`: the button's text also carries the step's «! n» (Lote M).
  const destino = document.querySelector<HTMLButtonElement>(`.pasos button[data-paso="${paso}"]`);
  if (destino === null) throw new Error(`no step ${paso}`);
  act(() => {
    destino.click();
  });
}

/** El texto del `<option>` elegido de un `<select>`, por su id. */
function opciones(id: string): string[] {
  const campo = document.getElementById(id);
  if (!(campo instanceof HTMLSelectElement)) throw new Error(`no hay select con id ${id}`);
  return [...campo.options].map((o) => o.value);
}

function hay(id: string): boolean {
  return document.getElementById(id) !== null;
}

/* ------------------------------------------------------------------ *
 * Anfitrión con selección por id (en la app la da el lienzo)
 * ------------------------------------------------------------------ */

const ARCHIVO = 'as-is.scenario.json';

/** Prefijo del botón de selección: no puede chocar con ningún texto del panel. */
const SELECCIONAR = 'sel:';

let ultimo: Json = {};

function Anfitrion({ inicial, ir: irUsado = ir }: { inicial: Json; ir?: ProcessIR }): React.JSX.Element {
  const [escenarios, setEscenarios] = useState<Readonly<Record<string, Json>>>({
    [ARCHIVO]: inicial,
  });
  const [seleccion, setSeleccion] = useState<string | null>(null);
  ultimo = escenarios[ARCHIVO] ?? {};
  const ids = [...Object.keys(irUsado.nodes), ...Object.keys(irUsado.flows)];
  return (
    <>
      {ids.map((id) => (
        <button
          key={id}
          type="button"
          onClick={() => {
            setSeleccion(id);
          }}
        >
          {SELECCIONAR}
          {id}
        </button>
      ))}
      {/* Lote M: the JSON view lives in «Scenario ▾»; the harness draws it next to the panel. */}
      <VistaJson delta={escenarios[ARCHIVO] ?? {}} onAplicar={(e) => { setEscenarios((previos) => ({ ...previos, [ARCHIVO]: e })); }} />
      <ScenarioPanel
        archivo={ARCHIVO}
        escenarios={escenarios}
        onCambio={(a, e) => {
          setEscenarios((previos) => ({ ...previos, [a]: e }));
        }}
        onGuardar={() => {}}
        onDuplicar={() => {}}
        ir={irUsado}
        seleccion={seleccion}
        onSeleccionar={setSeleccion}
      />
    </>
  );
}

function seleccionar(id: string): void {
  pulsar(`${SELECCIONAR}${id}`);
}

/** El escenario mínimo del caso: sin él el panel no tiene ni `run` ni unidad de presentación. */
function base(extra: Json = {}): Json {
  return {
    version: 1,
    name: 'AS-IS',
    model: 'model.bpmn',
    run: { start: '2026-09-07T08:00:00-06:00', duration: 28_800, baseTimeUnit: 'min' },
    ...extra,
  };
}

/** Los códigos XOR que el motor saca del mismo escenario: el contraste del aviso del panel. */
function avisosXorDelMotor(escenario: Json): string[] {
  const parsed = parseScenario(escenario);
  if (!parsed.success) throw new Error(`el escenario del test no parsea: ${parsed.error.message}`);
  return validateScenario(parsed.data, ir)
    .filter((p) => p.code.includes('XOR'))
    .map((p) => p.code);
}

/* ------------------------------------------------------------------ *
 * 1 — Los campos que se ofrecen dependen del elemento (§ 2.5)
 * ------------------------------------------------------------------ */

describe('los campos que se ofrecen son los del tipo de elemento', () => {
  it('una tarea ofrece tiempo y recursos, y no las llegadas ni la probabilidad', () => {
    montar(<Anfitrion inicial={base()} />);
    seleccionar('Task_RegisterRequest');
    // #333/#396, Lote M: el tiempo de proceso vive en Tiempos; lo que este test fija es que en ese
    // paso la tarea lo ofrece y no ofrece ni las llegadas ni la probabilidad, que no son suyas.
    irAPaso('times');
    expect(hay('campo-elements.Task_RegisterRequest.processingTime')).toBe(true);
    expect(hay('campo-elements.Task_RegisterRequest.interTriggerTimer')).toBe(false);
    expect(hay('campo-elements.Task_RegisterRequest.probability')).toBe(false);
  });

  it('un inicio ofrece las llegadas y no el tiempo de proceso', () => {
    montar(<Anfitrion inicial={base()} />);
    seleccionar('StartEvent_Request');
    // #396: las dos llegadas —cada cuánto y cuántos casos— van juntas en el paso Llegadas.
    irAPaso('arrivals');
    expect(hay('campo-elements.StartEvent_Request.interTriggerTimer')).toBe(true);
    expect(hay('campo-elements.StartEvent_Request.triggerCount')).toBe(true);
    expect(hay('campo-elements.StartEvent_Request.processingTime')).toBe(false);
  });

  it('R-ARR-12: un inicio añade fases de llegada; el inicio de la fase se teclea en la unidad base', () => {
    montar(
      <Anfitrion
        inicial={base({ elements: { StartEvent_Request: { interTriggerTimer: { type: 'constant', value: 600 } } } })}
      />,
    );
    seleccionar('StartEvent_Request');
    irAPaso('arrivals');
    expect(hay('campo-elements.StartEvent_Request.arrivalPhases')).toBe(false);
    pulsar(es.escenario.anadirEtiqueta(es.escenario.campos['arrivalPhases']!));
    // The label of `from` inside a phase is the phase's own, not the calendar's «Desde».
    expect(document.body.textContent).toContain(es.escenario.campos['arrivalPhases.from']!);
    teclear('campo-elements.StartEvent_Request.arrivalPhases[0].from', '120');
    elegir('campo-elements.StartEvent_Request.arrivalPhases[0].interTriggerTimer', '0');
    const fase = ((ultimo['elements'] as Json)['StartEvent_Request'] as Json)['arrivalPhases'] as Json[];
    // 120 min are stored as 7 200 s.
    expect(fase[0]!['from']).toBe(7_200);
    expect(fase[0]!['interTriggerTimer']).toBeDefined();
  });

  it('un flujo solo ofrece la probabilidad', () => {
    montar(<Anfitrion inicial={base()} />);
    seleccionar('Flow_ScreeningGood');
    irAPaso('routes');
    // Lote M, C4: in Routes the share is the percent field of the gateway view, not a fraction field.
    expect(hay('rutas-elements.Flow_ScreeningGood.probability')).toBe(true);
    expect(hay('campo-elements.Flow_ScreeningGood.probability')).toBe(false);
    expect(hay('campo-elements.Flow_ScreeningGood.processingTime')).toBe(false);
    expect(hay('campo-elements.Flow_ScreeningGood.resources')).toBe(false);
  });

  it('un flujo con `conditions` las edita como lista, no como campo reservado (ADR-028)', () => {
    montar(
      <Anfitrion
        inicial={base({
          elements: {
            Flow_ScreeningGood: { conditions: [{ flowTaken: 'Flow_ScreeningBad', probability: 1 }] },
          },
        })}
      />,
    );
    seleccionar('Flow_ScreeningGood');
    irAPaso('routes');
    // Los dos campos de la entrada, con su ruta: si cayera en `CampoReservado` no existiría
    // ninguno de los dos y el único gesto posible sería borrar el campo entero.
    expect(hay('campo-elements.Flow_ScreeningGood.conditions[0].flowTaken')).toBe(true);
    expect(hay('campo-elements.Flow_ScreeningGood.conditions[0].probability')).toBe(true);
  });

  it('en un nodo `conditions` sigue siendo reservado y se puede borrar (OP-11)', () => {
    montar(
      <Anfitrion
        inicial={base({
          elements: {
            Task_RegisterRequest: {
              conditions: [{ flowTaken: 'Flow_ScreeningBad', probability: 1 }],
            },
          },
        })}
      />,
    );
    seleccionar('Task_RegisterRequest');
    irAPaso('routes');
    // El editor de lista no aparece: en una tarea el motor sigue diciendo `E-RESERVADO`, así que
    // lo único que ofrece el panel es el widget con su botón de borrar.
    expect(hay('campo-elements.Task_RegisterRequest.conditions[0].flowTaken')).toBe(false);
    pulsar(es.escenario.quitar);
    expect((ultimo['elements'] as Json)['Task_RegisterRequest']).toEqual({});
  });

  it('un fin solo ofrece su coste fijo', () => {
    montar(<Anfitrion inicial={base()} />);
    seleccionar('End_ServiceCompleted');
    irAPaso('times');
    expect(hay('campo-elements.End_ServiceCompleted.fixedCost')).toBe(true);
    expect(hay('campo-elements.End_ServiceCompleted.processingTime')).toBe(false);
  });

  it('un campo que no aplica pero **ya está escrito** se sigue viendo, con su error', () => {
    // Si no, un `probability` puesto por error en una tarea se volvería invisible y no habría
    // forma de borrarlo desde el panel; el error del linter seguiría ahí para siempre.
    montar(<Anfitrion inicial={base({ elements: { Task_RegisterRequest: { probability: 0.5 } } })} />);
    seleccionar('Task_RegisterRequest');
    irAPaso('routes');
    expect(hay('campo-elements.Task_RegisterRequest.probability')).toBe(true);
    // Y sigue saliendo el error del linter (`E-PROB-EN-NODO`) pegado al campo.
    expect(document.body.textContent).toContain('elements.Task_RegisterRequest.probability');
  });
});

/* ------------------------------------------------------------------ *
 * 2 — La compuerta y sus ramas
 * ------------------------------------------------------------------ */

describe('vista de compuerta', () => {
  it('lista los salientes, escribe elements[flujo].probability y suma', () => {
    montar(<Anfitrion inicial={base()} />);
    seleccionar('Gateway_Screening');
    irAPaso('routes');
    // La compuerta no tiene campos propios: lo que se parametriza son sus ramas.
    expect(hay('campo-elements.Gateway_Screening.processingTime')).toBe(false);
    expect(document.body.textContent).toContain(es.rutas.flujosSalientes);

    teclear('rutas-elements.Flow_ScreeningBad.probability', '40');
    teclear('rutas-elements.Flow_ScreeningGood.probability', '60');
    expect(ultimo['elements']).toEqual({
      Flow_ScreeningBad: { probability: 0.4 },
      Flow_ScreeningGood: { probability: 0.6 },
    });
    expect(document.body.textContent).toContain(es.rutas.suma100);
    expect(document.querySelector('.rutas-estado.mal')).toBeNull();
  });

  it('avisa cuando las ramas declaradas de una XOR no suman 1 (R10)', () => {
    montar(<Anfitrion inicial={base()} />);
    seleccionar('Gateway_Screening');
    irAPaso('routes');
    teclear('rutas-elements.Flow_ScreeningBad.probability', '40');
    teclear('rutas-elements.Flow_ScreeningGood.probability', '40');
    expect(document.body.textContent).toContain(es.rutas.sumaMal(80, 20));
  });

  it('sin ninguna probabilidad declarada no avisa: el reparto por igual es legítimo', () => {
    montar(<Anfitrion inicial={base()} />);
    seleccionar('Gateway_Eligibility');
    irAPaso('routes');
    expect(document.querySelector('.rutas-estado.mal')).toBeNull();
  });

  // R-XOR-2: una rama declarada y la otra sin número no es un escenario mal escrito; el motor le
  // da el residuo a la que falta y no avisa. El panel tiene que decir lo mismo que la lista de
  // validación que sale tres líneas más abajo, que es la del motor.
  it('una rama declarada y la otra sin número suman 1, sin aviso, como el motor', () => {
    const escenario = base({ elements: { Flow_ScreeningBad: { probability: 0.4 } } });
    montar(<Anfitrion inicial={escenario} />);
    seleccionar('Gateway_Screening');
    irAPaso('routes');
    expect(document.body.textContent).toContain(es.rutas.suma100);
    expect((document.getElementById('rutas-elements.Flow_ScreeningGood.probability') as HTMLInputElement).placeholder).toBe('60');
    expect(document.querySelector('.rutas-estado.mal')).toBeNull();
    expect(avisosXorDelMotor(escenario)).toEqual([]);
  });

  it('con flujo por defecto el resto es suyo: total 1 y ningún aviso', () => {
    const conDefecto: ProcessIR = {
      ...ir,
      flows: { ...ir.flows, Flow_ScreeningGood: { ...ir.flows['Flow_ScreeningGood']!, isDefault: true } },
    };
    const escenario = base({ elements: { Flow_ScreeningBad: { probability: 0.4 } } });
    montar(<Anfitrion inicial={escenario} ir={conDefecto} />);
    seleccionar('Gateway_Screening');
    irAPaso('routes');
    expect(document.body.textContent).toContain(es.rutas.porDefecto);
    expect(document.body.textContent).toContain(es.rutas.suma100);
    expect(document.querySelector('.rutas-estado.mal')).toBeNull();
  });

  it('avisa cuando las declaradas se pasan de 1, igual que el motor', () => {
    const escenario = base({
      elements: { Flow_ScreeningBad: { probability: 0.5 }, Flow_ScreeningGood: { probability: 0.6 } },
    });
    montar(<Anfitrion inicial={escenario} />);
    seleccionar('Gateway_Screening');
    irAPaso('routes');
    expect(document.body.textContent).toContain(es.rutas.sumaMal(110, -10));
    expect(avisosXorDelMotor(escenario)).toEqual(['W-XOR-NORMALIZADA']);
  });

  it('todas declaradas y sumando 1 no avisa', () => {
    const escenario = base({
      elements: { Flow_ScreeningBad: { probability: 0.4 }, Flow_ScreeningGood: { probability: 0.6 } },
    });
    montar(<Anfitrion inicial={escenario} />);
    seleccionar('Gateway_Screening');
    irAPaso('routes');
    expect(document.body.textContent).toContain(es.rutas.suma100);
    expect(document.querySelector('.rutas-estado.mal')).toBeNull();
    expect(avisosXorDelMotor(escenario)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ *
 * 3 — Las referencias (R9), como selector
 * ------------------------------------------------------------------ */

describe('grupos y calendarios se eligen de lo declarado', () => {
  const conPools = base({
    calendars: { tienda: { intervals: [{ days: ['MON'], from: '08:00', to: '16:00' }] } },
    resources: { executive: { capacity: 3 }, analyst: { capacity: 2 } },
  });

  it('resources[].ref ofrece los grupos del escenario, no una caja de texto', () => {
    montar(<Anfitrion inicial={conPools} />);
    seleccionar('Task_RegisterRequest');
    irAPaso('resources');
    pulsar(es.escenario.anadirEtiqueta(es.escenario.campos['resources']!));
    const id = 'campo-elements.Task_RegisterRequest.resources[0].ref';
    expect(opciones(id)).toEqual(['', 'executive', 'analyst']);
    elegir(id, 'analyst');
    expect(ultimo['elements']).toEqual({
      // Añadir la fila escribe ya el `quantity: 1` del § 2.5: el formulario enseña el mismo
      // número que acabará en el archivo, en vez de una casilla vacía.
      Task_RegisterRequest: { resources: [{ ref: 'analyst', quantity: 1 }] },
    });
  });

  it('elements[].calendar y resources[].calendar ofrecen los calendarios declarados', () => {
    montar(<Anfitrion inicial={conPools} />);
    seleccionar('Task_RegisterRequest');
    irAPaso('calendars');
    expect(opciones('campo-elements.Task_RegisterRequest.calendar')).toEqual(['', 'tienda']);
    elegir('campo-elements.Task_RegisterRequest.calendar', 'tienda');
    expect(ultimo['elements']).toEqual({ Task_RegisterRequest: { calendar: 'tienda' } });
  });

  it('una referencia rota se conserva como opción, para poder verla y quitarla', () => {
    montar(
      <Anfitrion
        inicial={base({
          calendars: { tienda: { intervals: [{ days: ['MON'], from: '08:00', to: '16:00' }] } },
          elements: { Task_RegisterRequest: { calendar: 'almacen' } },
        })}
      />,
    );
    seleccionar('Task_RegisterRequest');
    irAPaso('calendars');
    expect(opciones('campo-elements.Task_RegisterRequest.calendar')).toEqual([
      '',
      'almacen',
      'tienda',
    ]);
  });
});

/* ------------------------------------------------------------------ *
 * 4 — La unidad de presentación (R1, R2)
 * ------------------------------------------------------------------ */

describe('los tiempos se teclean en baseTimeUnit y se guardan en segundos', () => {
  it('con baseTimeUnit «min», teclear 5 guarda 300', () => {
    montar(<Anfitrion inicial={base()} />);
    seleccionar('Task_RegisterRequest');
    irAPaso('times');
    // `constant` es la primera variante del `discriminatedUnion`.
    elegir('campo-elements.Task_RegisterRequest.processingTime', '0');
    teclear('campo-elements.Task_RegisterRequest.processingTime.value', '5');
    expect(ultimo['elements']).toEqual({
      Task_RegisterRequest: { processingTime: { type: 'constant', value: 300 } },
    });
    expect(document.body.textContent).toContain(es.escenario.unidades['min']);
  });

  it('lo guardado en segundos se enseña en la unidad, y cambiar la unidad no toca el archivo', () => {
    montar(
      <Anfitrion
        inicial={base({
          elements: { Task_RegisterRequest: { processingTime: { type: 'constant', value: 300 } } },
        })}
      />,
    );
    seleccionar('Task_RegisterRequest');
    irAPaso('times');
    const campo = document.getElementById(
      'campo-elements.Task_RegisterRequest.processingTime.value',
    ) as HTMLInputElement;
    expect(campo.value).toBe('5');
    // `run.baseTimeUnit` se teclea en Ejecución, que es donde vive la corrida entera (Lote M).
    irAPaso('run');
    elegir('campo-run.baseTimeUnit', 'h');
    expect((ultimo['elements'] as Json)['Task_RegisterRequest']).toEqual({
      processingTime: { type: 'constant', value: 300 },
    });
  });

  it('la duración de la corrida también, y la semilla no', () => {
    montar(<Anfitrion inicial={base()} />);
    irAPaso('run');
    teclear('campo-run.duration', '480');
    teclear('campo-run.seed', '42');
    expect(ultimo['run']).toMatchObject({ duration: 28_800, seed: 42 });
  });
});

/* ------------------------------------------------------------------ *
 * 5 — `run.start` (R8) y la vista avanzada
 * ------------------------------------------------------------------ */

describe('run.start se compone de fecha y desfase (R8)', () => {
  it('la fecha y el desfase producen el instante ISO del formato', () => {
    montar(<Anfitrion inicial={{ version: 1, name: 'AS-IS', model: 'model.bpmn', run: {} }} />);
    irAPaso('run');
    teclear('campo-run.start', '2026-09-07T08:00:00');
    elegir('campo-run.start-desfase', '-06:00');
    expect(ultimo['run']).toEqual({ start: '2026-09-07T08:00:00-06:00' });
  });

  it('un instante ya escrito llega repartido entre los dos controles', () => {
    montar(<Anfitrion inicial={base()} />);
    // jsdom (como los navegadores sin `step` de segundos) normaliza el valor sin los segundos;
    // `componerInstante` los repone al escribir, que es lo que el esquema exige.
    irAPaso('run');
    expect((document.getElementById('campo-run.start') as HTMLInputElement).value).toBe(
      '2026-09-07T08:00',
    );
    expect((document.getElementById('campo-run.start-desfase') as HTMLSelectElement).value).toBe(
      '-06:00',
    );
  });
});

describe('la vista avanzada sigue siendo el JSON', () => {
  it('aplica un delta válido y rechaza el que no parsea, sin tocar el escenario', () => {
    montar(<Anfitrion inicial={base()} />);
    const etiqueta = es.escenario.seccionJson;
    expect(areaTexto(etiqueta).value).toContain('"baseTimeUnit": "min"');

    tecleaArea(etiqueta, '{ "version": 1, "name": ');
    pulsar(es.escenario.aplicarJson);
    expect(document.querySelector('[role="alert"]')?.textContent ?? '').toContain(
      es.escenario.jsonInvalido(''),
    );
    expect(ultimo['name']).toBe('AS-IS');

    tecleaArea(etiqueta, '{ "version": 1, "name": "OTRO", "model": "model.bpmn" }');
    pulsar(es.escenario.aplicarJson);
    expect(ultimo).toEqual({ version: 1, name: 'OTRO', model: 'model.bpmn' });
  });
});
