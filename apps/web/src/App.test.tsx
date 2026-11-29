import type { SaveOutcome } from '../../desktop/src/bridge.js';
// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, StrictMode, useEffect } from 'react';
import { startStartup, finishStartup } from './startup';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Modelador } from './Modeler';
import { parseBpmn } from '@lila-modeler/engine/bpmn';
import { simulate } from '@lila-modeler/engine';
import { decodeLila, encodeLila } from '@lila-modeler/engine/project';
import { DesktopStore } from './store/DesktopStore';
import { newModelXml, seedModelXml } from './project';
import type { ProjectDocument, ProjectSessionStore } from './store/ProjectStore';
import { App, temaClaro } from './App';
import { applyTheme } from './theme/applyTheme';
// The app boots in English (jsdom's `navigator.language` is `en-US`), so the texts this suite
// clicks and reads come from the base catalog instead of being written by hand: a literal here
// would only pin which language the catalog happens to be in.
import { en as T } from './strings.en';
// The Spanish catalog is only read by the language tests (LILA-210): what they assert is
// that the app switched catalogs, and the only honest way to say that is with the other one.
import { es as ES } from './strings.es';
import { version } from '../package.json';
import { atajoPorId, etiqueta, type AtajoId } from './atajos';
import { publicarCarriles } from './carrilClic';

const mocks = vi.hoisted(() => ({ gate: vi.fn(), worker: vi.fn(), exportXml: vi.fn(), zoom: vi.fn(), ajustar: vi.fn(), changed: () => {}, scenarioChange: (_raw?: object) => {},
  // The panel header's Duplicate (C1): what App wires as the panel's `onDuplicar`.
  duplicarPanel: (_archivo: string, _escenario: Record<string, unknown>) => {},
  // #420: the scenario map the panel last received, to see what the seeding wrote.
  escenarios: {} as Record<string, { elements?: Record<string, unknown>; extends?: string }>,
  // #226: abrir y el overlay son mocks propios para poder fallar una apertura y mirar con qué
  // corrida se pinta o se limpia el lienzo.
  abrir: vi.fn(), cuellos: vi.fn(),
  // LILA-209: el shell lintea el escenario activo con la misma función que el panel; aquí se
  // sustituye por una lista fija para poder mirar los chips sin montar el panel de verdad.
  problemas: [] as { ruta: string; mensaje: string; severidad: 'error' | 'warning' }[], seleccionar: vi.fn(), validacion: vi.fn(),
  // LILA-065: enciende y apaga la animación de tokens de bpmn-js-token-simulation.
  simulacionTokens: vi.fn(),
  // LILA-113: `repintar` relee los tokens en el modelador vivo. `montajes` cuenta cuántas veces se
  // montó el lienzo: cambiar de tema ya no lo remonta, y ese es justamente el punto del ticket.
  repintar: vi.fn(), montajes: 0,
  // #451: the diagram as an image, and the browser-only ends of it (print, rasterise, download).
  exportarSvg: vi.fn(), imprimir: vi.fn(), aPng: vi.fn(), descargar: vi.fn(),
  // LILA-072: con `retrasarLienzo`, el lienzo falso NO avisa de que está listo al montar — el test
  // decide cuándo llamando a `mocks.listo()`, que es lo que separa "la app arrancó" de "el
  // modelador existe" y permite probar una ruta .bpmn que llega en medio.
  retrasarLienzo: false, listo: (() => {}) as () => void,
  // LILA-207: los servicios que la paleta usa para insertar una figura.
  fabricar: vi.fn(), crearFigura: vi.fn(), editarNombre: vi.fn(), arrastrar: vi.fn(),
  // #413: what the canvas has selected, for F2.
  seleccionados: [] as unknown[],
  // LILA-192/193: el shell publica pérdida e ids rotos por `onEstado`; aquí se guarda el
  // callback para poder empujar un estado de lienzo concreto desde los tests.
  publicarEstado: (_estado: unknown) => {},
  // #410: the command palette focuses the canvas after picking an element.
  enfocar: vi.fn(),
  // QA S1 of #507: the label editor bpmn-js opens on every append.
  edicionActiva: vi.fn(), completarEdicion: vi.fn(),
  // #453: how many shapes the selection has to align, what was asked, and the selection listener.
  alineable: vi.fn(), alinear: vi.fn(), seleccionCambio: () => {},
  // #461: the canvas double-click listener, to play a double-click on a call activity.
  dobleClic: ((_evento: unknown) => undefined) as (evento: unknown) => unknown,
  // The last props the results table received (its real rendering is `DockSimular.test.tsx`).
  dock: null as null | { pestana: string; plegada: boolean; corrida: { result: { warnings: string[]; bottlenecks: { elementId: string }[] } } | null;
    onPestana: (p: string) => void; onSeleccionar: (id: string) => void },
  // QA of #539: the canvas's `onSeleccion`, to play bpmn-js reporting a selection.
  onSeleccion: (_id: string | null) => {},
  // Lote M: the last props of the time bar over the Results map.
  replay: null as null | { reproduciendo?: boolean },
  // Lote M, C1: the props the shell wires into the Simulate panel.
  panel: {} as { seleccion?: string | null; onConteoProblemas?: (n: number) => void; onSimular?: () => void; irAlProblema?: number | null; onProblemaAtendido?: () => void; onPasoVisible?: (paso: string) => void; barraPasos?: HTMLElement | null; onElegirPaso?: () => void; pasoPedido?: string | null; enVentana?: boolean; pasoInicial?: string | null; cuerpoOculto?: boolean },
  // Lote M, C4 and C1: the Simulate layers of the canvas the shell feeds.
  porcentajes: vi.fn(), etiquetasPaso: vi.fn(),
  // Lote M, C5b: bpmn-js's `selection.select`, called with `[]` when the shell drops the selection.
  soltar: vi.fn(),
  // The live reparse's `validateBpmnModel` calls (the gate is mocked, so they are only App's):
  // what `esperarReparse` waits on instead of guessing how long a real parse takes under CI load.
  reparses: [] as Promise<unknown>[] }));
/**
 * The canvas elements the command palette lists (#410), with no box, so the shape palette's
 * drop-target search (which wants a width and a height) still ignores them. Three named shapes,
 * a lane, a named and an unnamed flow, an annotation, and two roots (no parent) that must stay
 * out: the process and a collapsed sub-process's plane (QA of #438).
 */
const ELEMENTOS = [
  { id: 'Task_1', type: 'bpmn:UserTask', parent: 'raiz', businessObject: { name: 'Revisar' } },
  { id: 'Task_2', type: 'bpmn:Task', parent: 'raiz', businessObject: { name: 'Enviar' } },
  { id: 'Gateway_1', type: 'bpmn:ExclusiveGateway', parent: 'raiz', businessObject: { name: 'Aprobado' } },
  { id: 'Lane_1', type: 'bpmn:Lane', parent: 'raiz', businessObject: { name: 'Ventas' } },
  { id: 'Flow_1', type: 'bpmn:SequenceFlow', parent: 'raiz', waypoints: [], businessObject: { name: 'Sí' } },
  { id: 'Flow_2', type: 'bpmn:SequenceFlow', parent: 'raiz', waypoints: [], businessObject: {} },
  { id: 'Ann_1', type: 'bpmn:TextAnnotation', parent: 'raiz', businessObject: { text: 'Llamar al cliente' } },
  { id: 'Process_1', type: 'bpmn:Process', businessObject: { name: 'Raíz' } },
  { id: 'Sub_1_plane', type: 'bpmn:SubProcess', businessObject: { name: 'Plano' } },
];
vi.mock('@lila-modeler/engine/bpmn', async (real) => {
  const bpmn = await real<typeof import('@lila-modeler/engine/bpmn')>();
  return { ...bpmn, validateBpmnModel: (...args: Parameters<typeof bpmn.validateBpmnModel>) => {
    const informe = bpmn.validateBpmnModel(...args);
    mocks.reparses.push(informe);
    return informe;
  } };
});
vi.mock('./simulationGate', () => ({ prepareSimulation: mocks.gate }));
vi.mock('./simulationClient', () => ({ runInWorker: mocks.worker }));
vi.mock('./exportarDiagrama', async (real) => ({ ...(await real<object>()), imprimirSvg: mocks.imprimir, aPng: mocks.aPng, descargar: mocks.descargar }));
// Mock parcial: `applyTheme` es un espía, pero `tokenToCssVar` sigue siendo el de verdad porque
// `App.tsx` lo usa para borrar las variables del tema anterior (QA de #277).
vi.mock('./theme/applyTheme', async (real) => ({ ...(await real<object>()), applyTheme: vi.fn() }));
vi.mock('./ResultsView', () => ({ ResultsView: ({ result }: { result: { warnings: string[] } }) => <div>Resultado actual {result.warnings.join(' ')}</div> }));
// The results table reads a full `RunResult`; this suite's runs are stubs, so it is a marker with
// the callbacks the shell wires (its real rendering is `DockSimular.test.tsx`).
vi.mock('./DockSimular', () => ({ TablaResultados: (props: NonNullable<typeof mocks.dock> & { id: string; plegada: boolean; onPlegar: () => void; detalle: React.ReactNode }) => {
  mocks.dock = props;
  return (
    <section id={props.id} data-mock="dock" data-pestana={props.pestana} data-plegada={String(props.plegada)}>
      Dock {props.corrida === null ? 'vacío' : `con corrida ${props.corrida.result.warnings.join(' ')}`}
      <button type="button" onClick={props.onPlegar}>plegar</button>
      {props.pestana === 'detalle' && props.detalle}
    </section>
  );
} }));
// The Results summary and the compare maps read full runs and draw bpmn-js: markers here.
vi.mock('./PanelResumen', async (real) => ({ ...(await real<object>()), PanelResumen: ({ result }: { result: { bottlenecks: { elementId: string }[] } }) =>
  <div data-mock="resumen">Resumen {result.bottlenecks.map((b) => b.elementId).join(' ')}</div> }));
vi.mock('./VistaComparar', async (real) => ({ ...(await real<object>()), VistaComparar: ({ nombreRef, nombreOtro, onCerrar }: { nombreRef: string; nombreOtro: string; onCerrar: () => void }) =>
  <div><span data-mock="comparar">{nombreRef} vs {nombreOtro}</span><button type="button" onClick={onCerrar}>{`${T.c5.comparar.cerrar} ✕`}</button></div> }));
vi.mock('./MapasComparados', () => ({ MapasComparados: ({ nombreRef, nombreOtro }: { nombreRef: string; nombreOtro: string }) => <div data-mock="mapas">{nombreRef} vs {nombreOtro}</div> }));
vi.mock('./PropertiesPanel', async (real) => ({ ...(await real<object>()), PanelPropiedades: () => null }));
// Animate (#419 test) mounts the replay controls, which drive a real bpmn-js; not this suite's business.
vi.mock('./replay/Replay', () => ({ Replay: (props: { reproduciendo?: boolean }) => { mocks.replay = props; return <div data-mock="tiempo" data-reproduciendo={String(props.reproduciendo)} />; } }));
vi.mock('./ScenarioPanel', async (importOriginal) => ({ problemasEscenario: () => mocks.problemas,
  // The rail «+» (#397) goes through the real naming, which is pure.
  duplicarEscenario: (await importOriginal<typeof import('./ScenarioPanel')>()).duplicarEscenario,
  VistaJson: (await importOriginal<typeof import('./ScenarioPanel')>()).VistaJson,
  ScenarioPanel: ({ onCambio, onDuplicar, escenarios, ...resto }: { onCambio: (file: string, raw: object) => void; onDuplicar: typeof mocks.duplicarPanel; escenarios: typeof mocks.escenarios } & typeof mocks.panel) => {
    mocks.panel = resto;
    mocks.scenarioChange = (raw = {}) => onCambio('as-is.scenario.json', raw);
    mocks.duplicarPanel = onDuplicar;
    mocks.escenarios = escenarios;
    // A marker, so the detached-window tests (design 2c) can tell which document it landed in.
    return <div data-mock="escenario" />;
  } }));
vi.mock('./Modeler', () => ({ Lienzo: ({ onListo, onEstado, onSeleccion }: { onListo: (model: Modelador) => void; onEstado: (estado: unknown) => void; onSeleccion: (id: string | null) => void }) => {
  mocks.onSeleccion = onSeleccion;
  useEffect(() => { mocks.montajes += 1; mocks.publicarEstado = onEstado; mocks.listo = () => onListo({
    exportar: mocks.exportXml, abrir: mocks.abrir, cuellos: mocks.cuellos, ajustar: mocks.ajustar, zoom: mocks.zoom,
    repintar: mocks.repintar, exportarSvg: mocks.exportarSvg,
    validacion: mocks.validacion, seleccionar: mocks.seleccionar, simulacionTokens: mocks.simulacionTokens, enfocar: mocks.enfocar,
    porcentajes: mocks.porcentajes, etiquetasPaso: mocks.etiquetasPaso,
    suscribir: (events: string[], callback: () => void) => {
      // The lane layer of C2 (`carrilClic.ts`) listens to several events at once: not the shell's.
      if (events.length > 1) return () => {};
      if (events.includes('selection.changed')) mocks.seleccionCambio = callback;
      else if (events.includes('element.dblclick')) mocks.dobleClic = callback as (evento: unknown) => unknown;
      else mocks.changed = callback;
      return () => {};
    },
    alineable: () => mocks.alineable(), alinear: mocks.alinear,
    // El viewbox es fijo: su centro (500, 250) es donde la paleta tiene que soltar la figura.
    servicios: {
      modeling: { createShape: mocks.crearFigura },
      elementFactory: { createShape: mocks.fabricar, createParticipantShape: vi.fn() },
      canvas: { viewbox: () => ({ x: 100, y: 50, width: 800, height: 400 }), getRootElement: () => 'raiz', scrollToElement: vi.fn() },
      create: { start: mocks.arrastrar },
      directEditing: { activate: mocks.editarNombre, isActive: () => mocks.edicionActiva(), complete: () => mocks.completarEdicion() },
      selection: { get: () => mocks.seleccionados, select: mocks.soltar },
      // Sin elementos con caja, la figura cuelga de la raíz visible, que es lo que aquí permiten
      // las reglas; el reparto entre pools y carriles es de bpmn-js y se prueba en el navegador.
      elementRegistry: { filter: (prueba: (el: object) => boolean) => ELEMENTOS.filter(prueba) },
      rules: { allowed: () => true },
    },
  } as unknown as Modelador); if (!mocks.retrasarLienzo) mocks.listo(); }, [onListo]);
  // The canvas container of bpmn-js, as far as the panel keys (#412) care: its focusable `<svg>`
  // and the contenteditable label editor that lives next to it.
  return <div>Modelo montado<div className="djs-container"><svg tabIndex={0} /><div className="djs-direct-editing-parent" contentEditable /></div></div>;
} }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let session: ProjectSessionStore;
let container: HTMLDivElement;
// `nodes` es lo que el panel lee para nombrar el cuello principal (#226): una tarea con nombre
// y otra sin él, que son los dos caminos de `nombreDeCuello`.
const ir = { id: 'Process_1', nodes: { Task_Preparar: { name: 'Prepare food' }, Task_Anonima: { name: '' } }, source: { originalIds: {} } };
/** Corrida con un cuello de botella pintable, para el overlay y el panel derecho (#226). */
const conCuello = (elementId: string) => ({ result: { warnings: [], bottlenecks: [{ elementId, utilization: 0.9 }] }, logSample: [] });
/** Última llamada a `Modelador.cuellos`: `[corrida, visible]`. */
const ultimoOverlay = () => mocks.cuellos.mock.calls.at(-1) as [{ result: { bottlenecks: { elementId: string }[] } } | null, boolean];
const scenario = { model: 'model.bpmn', run: { seed: 42 } };
const done = { result: { warnings: ['W-MOTOR'], bottlenecks: [] }, logSample: [] };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }
/** Los controles del lienzo y de las pestañas son iconos: se buscan por su etiqueta accesible. */
function porEtiqueta(etiqueta: string): HTMLButtonElement {
  const boton = container.querySelector<HTMLButtonElement>(`button[aria-label="${etiqueta}"]`);
  expect(boton, etiqueta).not.toBeNull();
  return boton!;
}
/**
 * Waits until the startup reparse has landed, not only fired (#494). Its 150 ms timer is followed by
 * a real `validateBpmnModel`, which under CI load could finish after a Run: its IR then replaced the
 * gate's, the #420 seeding rewrote AS-IS, and the run went stale mid-assertion. So: the timer, the
 * parse itself, then a macrotask so App's `.then` (setIr and the seeding) runs inside this act.
 */
async function esperarReparse(): Promise<void> {
  await act(async () => {
    await new Promise((listo) => { setTimeout(listo, 200); });
    // #645: under load the 150 ms timer can still be pending at 200 ms; wait until the test's
    // first reparse has started (`mocks.reparses` is reset per test, so this covers the first call).
    await vi.waitFor(() => { expect(mocks.reparses.length).toBeGreaterThan(0); }, { timeout: 5000 });
    await Promise.allSettled(mocks.reparses);
    await new Promise((listo) => { setTimeout(listo, 0); });
  });
}
/** Run once the startup reparse has landed (see `esperarReparse`). */
async function ejecutarTrasReparse(): Promise<void> {
  await esperarReparse();
  await click(T.app.ejecutar);
  // #645: the run is stored asynchronously (export → gate → worker); wait until it reaches the
  // canvas instead of relying on the click's act to cover the whole chain.
  await vi.waitFor(() => { expect(ultimoOverlay()?.[0]).toBeTruthy(); }, { timeout: 5000 });
}
async function click(label: string) {
  await act(async () => {
    const button = [...container.querySelectorAll('button')].filter((b) => b.textContent === label).at(-1);
    expect(button, label).toBeDefined(); button!.click();
  });
}
beforeEach(async () => {
  vi.resetAllMocks();
  mocks.reparses = [];
  mocks.problemas = [];
  mocks.retrasarLienzo = false;
  mocks.seleccionados = [];
  mocks.dock = null;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  // LILA-381: «Acerca de» cierra Ajustes con `close()` antes de abrir su propio diálogo; jsdom no
  // implementa ese método tampoco (mismo motivo que `showModal` arriba).
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ name: 'test', tokens: {} }) }));
  mocks.gate.mockResolvedValue({ ir, scenario, warnings: ['W-FRONTERA'] });
  mocks.abrir.mockResolvedValue(true);
  mocks.worker.mockResolvedValue(done);
  // El reparseo diferido de `App.tsx` (150 ms tras montar) sustituye `ir` por el del XML
  // exportado. Para que ese XML nombre la misma tarea que el `ir` falso de `gate` —y el test no
  // dependa de terminar antes del temporizador— la tarea del modelo nuevo pasa a ser
  // `Task_Preparar` («Preparar alimento»); ver `ir` arriba. `newModelXml()` (#409) ya no tiene
  // tareas —es un proceso vacío—, así que este fixture usa `seedModelXml()`, la plantilla
  // inicio→tarea→fin de antes de #409 conservada solo para pruebas.
  mocks.exportXml.mockResolvedValue(seedModelXml().replaceAll(/Task_[0-9a-f]{32}/g, 'Task_Preparar').replace(/(<bpmn:task id="Task_Preparar" name=")[^"]*/, '$1Preparar alimento'));
  mocks.fabricar.mockImplementation((atributos: object) => ({ ...atributos, id: 'Figura_nueva' }));
  mocks.crearFigura.mockImplementation((figura: object) => figura);
  session = { openProject: vi.fn().mockResolvedValue(null), createProject: vi.fn(async (doc) => doc), saveProject: vi.fn(async (doc) => doc), setDirty: vi.fn(), putProcess: vi.fn(async () => {}) } as unknown as ProjectSessionStore;
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  // Modo «Simular»: deja abierta la pestaña Simulación del panel derecho.
  await click(T.app.modos.simular);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); localStorage.clear(); });
/** The results table marker (Lote M; the Simulate dock of #394), or `null` when it is not drawn. */
const dock = () => container.querySelector<HTMLElement>('[data-mock="dock"]');
it('valida antes del Worker; la corrida salta sola a Resultados, sobre el mapa, con la tabla y los avisos preservados (Lote M)', async () => {
  // The startup reparse (150 ms) settles and rewrites `ir`/`noSoportados` on its own timer; wait
  // it out before running, same fix as «abrir un .bpmn inválido...» below (#494): under CI load
  // it could land mid-assertion instead of before the click and fail only there.
  await esperarReparse();
  await click(T.app.ejecutar);
  expect(mocks.worker).toHaveBeenCalledOnce();
  // Lote M (design 01): a finished run lands in Results by itself, on the same map.
  expect(container.querySelector('.modo.activo')!.textContent).toContain(T.app.modos.resultados);
  expect(dock()!.dataset['pestana']).toBe('tareas');
  expect(dock()!.textContent).toContain('con corrida W-FRONTERA W-MOTOR');
  expect(container.textContent).toContain('Modelo montado');
  expect((container.querySelector('.zona-modelo') as HTMLElement).style.visibility).toBe('visible');
  // «Full results» holds the Results view of before, warnings included.
  await act(async () => mocks.dock!.onPestana('detalle'));
  expect(container.textContent).toContain('Resultado actual W-FRONTERA W-MOTOR');
});
it('un error de validación impide iniciar Worker', async () => {
  mocks.gate.mockRejectedValueOnce(new Error('E-NOSOP: Task_1'));
  await click(T.app.ejecutar);
  expect(mocks.worker).not.toHaveBeenCalled();
  expect(container.textContent).toContain('E-NOSOP: Task_1');
});
it('cancelar durante preparación no crea Worker ni queda Simulando', async () => {
  const gate = deferred<{ ir: typeof ir; scenario: typeof scenario; warnings: string[] }>();
  mocks.gate.mockReturnValueOnce(gate.promise);
  await click(T.app.ejecutar); await click(T.app.cancelar);
  await act(async () => gate.resolve({ ir, scenario, warnings: [] }));
  expect(mocks.worker).not.toHaveBeenCalled();
  // La barra vuelve a la acción primaria: ni progreso ni botón de cancelar (#237).
  expect(container.querySelector('.progreso')).toBeNull();
  expect(container.textContent).toContain(T.app.ejecutar);
});
it.each(['modelo', 'escenario'])('editar %s aborta y descarta resultado y progreso tardíos', async (kind) => {
  const run = deferred<typeof done>(); mocks.worker.mockReturnValueOnce(run.promise);
  await click(T.app.ejecutar);
  const options = mocks.worker.mock.calls[0]![2] as { signal: AbortSignal; onProgress: (progress: unknown) => void };
  await act(async () => { if (kind === 'modelo') mocks.changed(); else mocks.scenarioChange(); });
  expect(options.signal.aborted).toBe(true);
  await act(async () => { options.onProgress({ fraction: 1, replication: 1 }); run.resolve(done); });
  expect(container.textContent).not.toContain('Resultado actual');
  // The late result is dropped: no jump to Results, no table.
  expect(container.querySelector('.modo.activo')!.textContent).toBe(T.app.modos.simular);
  expect(dock()).toBeNull();
  expect(container.querySelector('.progreso')).toBeNull();
});
it('desmontar termina la corrida activa', async () => {
  mocks.worker.mockReturnValueOnce(new Promise(() => {})); await click(T.app.ejecutar);
  const options = mocks.worker.mock.calls[0]![2] as { signal: AbortSignal };
  await act(async () => root.unmount()); expect(options.signal.aborted).toBe(true);
});

// #226 punto 4: el panel enseñaba `corrida.result.bottlenecks[0].elementId` en crudo. Since #447
// the id only comes back with «Advanced» (see the «Advanced» test below).
it.each([['Task_Preparar', 'Prepare food'], ['Task_Anonima', 'Task_Anonima']])(
  'el panel nombra el cuello principal %s',
  async (elementId, texto) => {
    mocks.worker.mockResolvedValue(conCuello(elementId));
    // Since #431 Run waits for the 150 ms startup reparse; under load it fires after the click,
    // so the run would still be pending when the panel is read. Same wait as «valida antes…».
    await esperarReparse();
    await click(T.app.ejecutar);
    // The run lands in Results; back in Simulate the panel still names the main bottleneck.
    await click(T.app.modos.simular);
    expect(container.querySelector('.simulacion > p.vacio')?.textContent).toBe(`${T.c5.resultados.cuellos}: ${texto}`);
  },
);

// #226 punto 6, Lote M: the «Bottlenecks» switch became Results' «Heat map» layer.
it('la capa «Mapa de calor» de Resultados limpia el overlay y lo vuelve a pintar; fuera de Resultados no se pinta', async () => {
  mocks.worker.mockResolvedValue(conCuello('Task_Preparar'));
  await ejecutarTrasReparse();
  expect(ultimoOverlay()[0]?.result.bottlenecks[0]?.elementId).toBe('Task_Preparar');
  expect(ultimoOverlay()[1]).toBe(true);

  const capa = [...container.querySelectorAll<HTMLButtonElement>('.c5-capas button')].find((b) => b.textContent === T.c5.resultados.mapaCalor)!;
  expect(capa.getAttribute('aria-pressed')).toBe('true');
  await act(async () => capa.click());
  // Apagar no descarta la corrida: `sincronizarOverlay` limpia el lienzo por `visible = false`.
  expect(ultimoOverlay()[0]).not.toBeNull();
  expect(ultimoOverlay()[1]).toBe(false);

  await act(async () => capa.click());
  expect(ultimoOverlay()[1]).toBe(true);
  expect(capa.getAttribute('aria-pressed')).toBe('true');
  // The modelling canvas stays clean: Simulate and Model do not paint it.
  await click(T.app.modos.simular);
  expect(ultimoOverlay()[1]).toBe(false);
});

/**
 * #226 punto 5. El ticket describía que tras un `abrir()` fallido había que mover el interruptor
 * dos veces, porque el lienzo se quedaba limpio con la corrida todavía en el estado. Ya no:
 * `Modeler.abrir` solo destruye la instancia anterior (y con ella su overlay) en el camino de
 * éxito, así que al fallar el diagrama en pantalla sigue siendo el de antes — y su overlay, su
 * corrida y su interruptor tienen que seguir intactos, que es lo que fija esta prueba.
 */
it('abrir un .bpmn inválido conserva el proyecto, la corrida y su overlay', async () => {
  // El reparseo con retardo del arranque (150 ms) reescribe `ir` cuando termina, y con el `ir`
  // del XML de mentira el cuello se queda sin nombre. Se le espera ANTES de simular: si no,
  // llegaba en mitad de las aserciones y el test fallaba solo bajo carga.
  await esperarReparse();
  mocks.worker.mockResolvedValue(conCuello('Task_Preparar'));
  await click(T.app.ejecutar);
  const pintadas = mocks.cuellos.mock.calls.length;

  const xml = newModelXml(); const parsed = await parseBpmn(xml);
  const doc: ProjectDocument = { version: 1, id: 'otro', name: 'Otra carpeta', model: { id: parsed.ir.id, name: 'roto.bpmn', xml, revision: 0 }, scenarios: {}, scenarioRevisions: {}, runs: [] };
  vi.mocked(session.openProject).mockResolvedValueOnce(doc);
  mocks.abrir.mockResolvedValueOnce(false);
  // Simular deja el proyecto sin guardar: abrir pasa antes por la guardia de cambios.
  await click(T.app.abrir); await click(T.app.descartar);

  expect(mocks.abrir).toHaveBeenCalledOnce();
  expect(container.textContent).toContain(T.app.proyectoDemo);
  expect(container.querySelector('[data-mock="resumen"]')?.textContent).toContain('Task_Preparar');
  // Ni una sola limpieza del overlay: nadie llamó `cuellos(null, …)` ni apagó el interruptor.
  expect(mocks.cuellos.mock.calls.slice(pintadas).filter((c) => c[0] === null || c[1] === false)).toEqual([]);
  expect(container.querySelector('.c5-capas button')!.getAttribute('aria-pressed')).toBe('true');
});

// ---------- File → Import BPMN… (#591) ----------

/** Clicks Import BPMN… and, when the demo project has unsaved changes, discards them. */
async function importar(): Promise<void> {
  await click(T.app.importarBpmn);
  if (container.querySelector<HTMLDialogElement>('dialog.confirmar-reemplazo')?.open === true) await click(T.app.descartar);
}
it('Import BPMN… opens the chosen file as the current diagram, with no folder dialog and no download (#591)', async () => {
  const xml = seedModelXml();
  const importBpmn = vi.fn().mockResolvedValue({ xml, name: 'De Signavio.xml' });
  Object.assign(session, { importBpmn, forget: vi.fn() });
  await importar();
  expect(importBpmn).toHaveBeenCalledOnce();
  expect(mocks.abrir).toHaveBeenCalledWith(xml);
  expect(container.textContent).toContain('De Signavio');
  expect(session.createProject).not.toHaveBeenCalled();
  expect(session.saveProject).not.toHaveBeenCalled();
  // Like a gallery example: nothing on disk behind it, so the first Save asks where.
  expect(session.forget).toHaveBeenCalledOnce();
});
it('Import BPMN… of a file that is not BPMN shows the open error and leaves the canvas as it was (#591)', async () => {
  Object.assign(session, { importBpmn: vi.fn().mockResolvedValue({ xml: '<html>no</html>', name: 'pagina.xml' }) });
  await importar();
  expect(mocks.abrir).not.toHaveBeenCalled();
  expect(container.querySelector('[role="alert"].error')?.textContent).toMatch(new RegExp(`^${T.app.errorAbrirDiagrama('')}`));
  expect(container.textContent).toContain(T.app.proyectoDemo);
});
it('a cancelled Import BPMN… changes nothing (#591)', async () => {
  Object.assign(session, { importBpmn: vi.fn().mockResolvedValue(null) });
  await importar();
  expect(mocks.abrir).not.toHaveBeenCalled();
  expect(container.querySelector('[role="alert"].error')).toBeNull();
  expect(container.textContent).toContain(T.app.proyectoDemo);
});
it("the native menu's Import BPMN… opens a .bpmn where it is, through the double-click's door (#591)", async () => {
  let menu: ((a: unknown) => void) | null = null;
  vi.stubGlobal('lila', { onMenu: (cb: (a: unknown) => void) => { menu = cb; return () => {}; },
    pendingOpenPath: async () => null, onOpenPath: () => () => {},
    readSettings: async () => ({}), writeSettings: async () => {} });
  const suelto = { version: 1, id: 'p9', name: 'De Camunda', loose: true, model: { id: 'Process_9', name: 'model.bpmn', xml: newModelXml(), revision: 0 }, scenarios: {}, scenarioRevisions: {}, runs: [] };
  const openRecent = vi.fn().mockResolvedValue(suelto);
  Object.assign(session, { importBpmn: vi.fn().mockResolvedValue({ dir: '/descargas', file: 'De Camunda.bpmn' }), openRecent, forget: vi.fn() });
  await montar();
  await act(async () => { menu!('importarBpmn'); });
  if (container.querySelector<HTMLDialogElement>('dialog.confirmar-reemplazo')?.open === true) await click(T.app.descartar);
  expect(openRecent).toHaveBeenCalledWith('/descargas', 'De Camunda.bpmn');
  expect(container.textContent).toContain('De Camunda');
  // It is the file on disk now: Save writes back to it, so the adapter keeps it.
  expect(session.forget).not.toHaveBeenCalled();
});
it('QA #593: a failed Import BPMN… of a broken .bpmn leaves the open project saveable in place (#591)', async () => {
  let abrirRuta: (p: unknown) => void = () => {};
  const writeProject = vi.fn().mockResolvedValue(undefined);
  const roto = { version: 1, id: 'roto', name: 'roto', loose: true, model: { id: 'x', name: 'model.bpmn', xml: '<html>no</html>', revision: 0 }, scenarios: {}, scenarioRevisions: {}, runs: [] };
  const puente = puenteRecuperacion(null, {
    onOpenPath: (cb: (p: unknown) => void) => { abrirRuta = cb; return () => {}; },
    openRecent: vi.fn(async (dir: string) => (dir === '/p/proj' ? proyecto('p1', 'Proyecto') : roto)),
    importBpmn: vi.fn().mockResolvedValue({ dir: '/descargas', file: 'roto.bpmn' }),
    writeProject, setDirty: vi.fn(), onCloseRequested: () => () => {},
  });
  await montar(new DesktopStore(puente as never));
  await act(async () => { abrirRuta({ dir: '/p/proj' }); });
  expect(container.textContent).toContain('Proyecto');
  await act(async () => { puente.menu('importarBpmn'); });
  if (container.querySelector<HTMLDialogElement>('dialog.confirmar-reemplazo')?.open === true) await click(T.app.descartar);
  expect(container.querySelector('[role="alert"].error')?.textContent).toMatch(new RegExp(`^${T.app.errorAbrirDiagrama('')}`));
  expect(container.textContent).toContain('Proyecto');
  // The canvas still shows «Proyecto», so ⌘S must write it back to /p/proj — not fail with
  // E-PROYECTO-DISTINTO because the store already moved to the broken file.
  await act(async () => { puente.menu('guardar'); });
  expect(container.querySelector('[role="alert"].error')?.textContent ?? '').not.toContain('E-PROYECTO-DISTINTO');
  expect(writeProject).toHaveBeenCalledWith('/p/proj', expect.objectContaining({ id: 'p1' }), expect.anything());
});

function puenteQa(openRecent: (dir: string, file?: string) => Promise<unknown>, extra: object = {}) {
  let abrirRuta: (p: unknown) => void = () => {};
  const writeProject = vi.fn().mockResolvedValue(undefined);
  const chooseSaveFile = vi.fn().mockResolvedValue(null);
  const watchProject = vi.fn(); const forgetProject = vi.fn();
  const puente = puenteRecuperacion(null, {
    onOpenPath: (cb: (p: unknown) => void) => { abrirRuta = cb; return () => {}; },
    openRecent: vi.fn(openRecent), writeProject, chooseSaveFile, watchProject, forgetProject,
    setDirty: vi.fn(), onCloseRequested: () => () => {}, ...extra,
  });
  return { puente, writeProject, chooseSaveFile, watchProject, forgetProject, abrir: async (p: unknown) => { await act(async () => { abrirRuta(p); }); } };
}
const ROTO = { version: 1, id: 'roto', name: 'roto', loose: true, model: { id: 'x', name: 'model.bpmn', xml: '<html>no</html>', revision: 0 }, scenarios: {}, scenarioRevisions: {}, runs: [] };
it('QA2 #593: double-click of a broken .bpmn over a LOOSE diagram goes back to that loose file', async () => {
  const suelto = { ...proyecto('s1', 'Suelto'), loose: true };
  const q = puenteQa(async (dir) => (dir === '/d' ? suelto : ROTO));
  await montar(new DesktopStore(q.puente as never));
  await q.abrir({ dir: '/d', file: 'ventas.bpmn' });
  expect(container.textContent).toContain('Suelto');
  await q.abrir({ dir: '/x', file: 'roto.bpmn' });
  expect(q.watchProject).toHaveBeenCalledWith('/d', 'ventas.bpmn');
  await act(async () => { q.puente.menu('guardar'); });
  expect(q.writeProject).toHaveBeenCalledWith('/d', expect.objectContaining({ id: 's1' }), expect.objectContaining({ modelFile: 'ventas.bpmn' }));
});
it('QA2 #593: with nothing open, a broken import forgets it and Save asks where', async () => {
  const q = puenteQa(async () => ROTO, { importBpmn: vi.fn().mockResolvedValue({ dir: '/x', file: 'roto.bpmn' }) });
  await montar(new DesktopStore(q.puente as never));
  await act(async () => { q.puente.menu('importarBpmn'); });
  if (container.querySelector<HTMLDialogElement>('dialog.confirmar-reemplazo')?.open === true) await click(T.app.descartar);
  expect(q.forgetProject).toHaveBeenCalled();
  await act(async () => { q.puente.menu('guardar'); });
  expect(container.querySelector('[role="alert"].error')?.textContent ?? '').not.toContain('E-PROYECTO-DISTINTO');
  expect(q.writeProject).not.toHaveBeenCalled();
});
it('QA2 #593: activate returning false (modeler refuses) also undoes the read', async () => {
  const q = puenteQa(async (dir) => (dir === '/p' ? proyecto('p1', 'Proyecto') : proyecto('p2', 'Otro')));
  await montar(new DesktopStore(q.puente as never));
  await q.abrir({ dir: '/p' });
  mocks.abrir.mockResolvedValueOnce(false);
  await q.abrir({ dir: '/o' });
  expect(container.textContent).toContain('Proyecto');
  expect(q.watchProject).toHaveBeenCalledWith('/p', undefined);
  await act(async () => { q.puente.menu('guardar'); });
  expect(q.writeProject).toHaveBeenCalledWith('/p', expect.objectContaining({ id: 'p1' }), expect.anything());
});
it('QA2 #593: a successful open commits: no undo, Save writes to the new folder', async () => {
  const q = puenteQa(async (dir) => (dir === '/p' ? proyecto('p1', 'Proyecto') : proyecto('p2', 'Otro')));
  await montar(new DesktopStore(q.puente as never));
  await q.abrir({ dir: '/p' });
  await q.abrir({ dir: '/o' });
  expect(container.textContent).toContain('Otro');
  expect(q.watchProject).not.toHaveBeenCalled();
  expect(q.forgetProject).not.toHaveBeenCalled();
  await act(async () => { q.puente.menu('guardar'); });
  expect(q.writeProject).toHaveBeenCalledWith('/o', expect.objectContaining({ id: 'p2' }), expect.anything());
});
it('QA2 #593: Open project… (folder) of a broken model undoes too', async () => {
  const q = puenteQa(async () => proyecto('p1', 'Proyecto'), {
    chooseFolder: vi.fn().mockResolvedValue('/r'),
    readProject: vi.fn().mockResolvedValue({ ...ROTO, loose: false }),
  });
  await montar(new DesktopStore(q.puente as never));
  await q.abrir({ dir: '/p' });
  await act(async () => { q.puente.menu('abrir'); });
  expect(container.textContent).toContain('Proyecto');
  expect(q.watchProject).toHaveBeenCalledWith('/p', undefined);
  await act(async () => { q.puente.menu('guardar'); });
  expect(q.writeProject).toHaveBeenCalledWith('/p', expect.objectContaining({ id: 'p1' }), expect.anything());
});

it('guardar cancelado mantiene cambios pendientes', async () => {
  await act(async () => mocks.changed());
  vi.mocked(session.saveProject).mockResolvedValueOnce(null);
  await click(T.app.guardar);
  expect(container.textContent).toContain(T.app.sinGuardar);
});
it('editar mientras se guarda conserva dirty y no confirma cierre limpio', async () => {
  await act(async () => mocks.changed());
  const pending = deferred<ProjectDocument | null>();
  vi.mocked(session.saveProject).mockReturnValueOnce(pending.promise);
  await click(T.app.guardar);
  const snapshot = vi.mocked(session.saveProject).mock.calls[0]![0];
  await act(async () => mocks.scenarioChange());
  await act(async () => pending.resolve(snapshot));
  expect(container.textContent).toContain(T.app.sinGuardar);
  expect(session.setDirty).toHaveBeenLastCalledWith(true);
});
it('abrir cancelado conserva proyecto y escenarios', async () => {
  await click(T.app.abrir);
  expect(container.textContent).toContain(T.app.proyectoDemo);
});
it('nuevo proyecto reemplaza escenarios del ejemplo por ids propios', async () => {
  await click(T.app.nuevo);
  expect(session.createProject).toHaveBeenCalledOnce();
  const doc = vi.mocked(session.createProject).mock.calls[0]![0];
  expect(doc.model.id).toMatch(/^Process_/);
  expect(JSON.stringify(doc.scenarios)).not.toContain('cajero');
  expect(Object.keys(doc.scenarios)).toHaveLength(2);
  expect(container.textContent).toContain(T.app.proyectoNuevo);
});
it('nuevo proyecto (#409) crea un diagrama vacío sin marcar E-SIN-START/E-SIN-END', async () => {
  await click(T.app.nuevo);
  const doc = vi.mocked(session.createProject).mock.calls[0]![0];
  expect(doc.model.xml).not.toContain('bpmn:startEvent');
  expect(doc.model.xml).not.toContain('bpmn:task');
  expect(doc.model.xml).not.toContain('bpmn:endEvent');
  expect(Object.keys(doc.scenarios)).toHaveLength(2);
  for (const escenario of Object.values(doc.scenarios) as Array<{ elements?: unknown }>) {
    expect(escenario.elements ?? {}).toEqual({});
  }
  // Un proceso sin figuras no es un error hasta que se dibuje la primera (ver el `ponytail` en
  // `App.tsx`, `validacion`): ni el chip flotante ni la cuenta del pie muestran errores o avisos.
  expect(container.querySelector('.chips-validacion')).toBeNull();
  expect(container.querySelector('.chip.error')).toBeNull();
  expect(container.textContent).not.toContain('E-SIN-START');
  expect(container.textContent).not.toContain('E-SIN-END');
  expect(container.textContent).toContain(T.app.errores(0));
  expect(container.textContent).toContain(T.app.avisos(0));
});

it('editar durante la exportación impide guardar un XML con revisión incorrecta', async () => {
  const pending = deferred<string>(); mocks.exportXml.mockReturnValueOnce(pending.promise);
  await click(T.app.guardar);
  await act(async () => mocks.changed());
  await act(async () => pending.resolve(newModelXml()));
  expect(session.saveProject).not.toHaveBeenCalled();
  expect(container.textContent).toContain(T.app.errorModeloCambio);
  expect(container.textContent).toContain(T.app.sinGuardar);
});
it('editar durante apertura conserva el proyecto activo y sus cambios', async () => {
  const xml = newModelXml(); const parsed = await parseBpmn(xml);
  const doc: ProjectDocument = { version: 1, id: 'new', name: 'Otra carpeta', model: { id: parsed.ir.id, name: 'model.bpmn', xml, revision: 0 }, scenarios: {}, scenarioRevisions: {}, runs: [] };
  const pending = deferred<ProjectDocument | null>(); vi.mocked(session.openProject).mockReturnValueOnce(pending.promise);
  await click(T.app.abrir);
  await act(async () => mocks.changed());
  await act(async () => pending.resolve(doc));
  expect(container.textContent).toContain(T.app.proyectoDemo);
  expect(container.textContent).toContain(T.app.errorProyectoCambio);
});

it('cancelar reemplazo conserva dirty y no abre otro proyecto', async () => {
  await act(async () => mocks.changed());
  await click(T.app.abrir);
  expect(container.querySelector('dialog')?.open).toBe(true);
  await click(T.app.cancelar);
  expect(session.openProject).not.toHaveBeenCalled();
  expect(container.textContent).toContain(T.app.sinGuardar);
});
it.each(['cancelado', 'fallido'])('guardar %s detiene reemplazo y conserva modelo', async (kind) => {
  await act(async () => mocks.changed());
  if (kind === 'cancelado') vi.mocked(session.saveProject).mockResolvedValueOnce(null);
  else vi.mocked(session.saveProject).mockRejectedValueOnce(new Error('E-PERMISO'));
  await click(T.app.nuevo); await click(T.app.guardarYContinuar);
  expect(session.createProject).not.toHaveBeenCalled();
  expect(container.querySelector('dialog')?.open).toBe(true);
  expect(container.textContent).toContain(T.app.sinGuardar);
});
it('guarda el proyecto actual antes de reemplazarlo', async () => {
  await act(async () => mocks.changed());
  await click(T.app.nuevo); await click(T.app.guardarYContinuar);
  expect(session.saveProject).toHaveBeenCalledOnce();
  expect(session.createProject).toHaveBeenCalledOnce();
  expect(vi.mocked(session.saveProject).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(session.createProject).mock.invocationCallOrder[0]!);
  expect(container.textContent).toContain(T.app.proyectoNuevo);
});
it('descartar permite reemplazar sin guardar', async () => {
  await act(async () => mocks.changed());
  await click(T.app.nuevo); await click(T.app.descartar);
  expect(session.saveProject).not.toHaveBeenCalled();
  expect(session.createProject).toHaveBeenCalledOnce();
});

it('bloquea interacción con edición durante apertura y la restaura al cancelar', async () => {
  const pending = deferred<ProjectDocument | null>(); vi.mocked(session.openProject).mockReturnValueOnce(pending.promise);
  await click(T.app.abrir);
  expect(container.querySelector('.zona-modelo')?.hasAttribute('inert')).toBe(true);
  expect(container.querySelector('.panel')?.hasAttribute('inert')).toBe(true);
  await act(async () => pending.resolve(null));
  expect(container.querySelector('.zona-modelo')?.hasAttribute('inert')).toBe(false);
  expect(container.querySelector('.panel')?.hasAttribute('inert')).toBe(false);
});

it('cambiar de tema aplica el JSON nuevo, lo recuerda y repinta SIN remontar el lienzo (LILA-113)', async () => {
  // Let the independent initial XML parse finish before measuring the theme change.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
  mocks.exportXml.mockClear();
  const papel = { name: 'Papel', tokens: { 'bg.base': '#F4F1EC' } };
  const montajesAntes = mocks.montajes;
  vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => papel } as Response);
  const select = selectTema();
  await act(async () => { select.value = 'papel'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(fetch).toHaveBeenLastCalledWith('./papel.json');
  expect(applyTheme).toHaveBeenLastCalledWith(papel);
  // La aceptación del ticket: el lienzo NO se vuelve a montar (antes cambiaba su `key`, lo que se
  // llevaba por delante la pila de deshacer) y tampoco hace falta exportar el XML para reabrirlo.
  expect(mocks.montajes).toBe(montajesAntes);
  expect(mocks.exportXml).not.toHaveBeenCalled();
  expect(mocks.repintar).toHaveBeenCalledOnce();
  expect(localStorage.getItem('lila.tema')).toBe('papel');
  // El tema ya no se anuncia en la barra de estado (#237): se ve y se cambia en Ajustes.
  expect(select.value).toBe('papel');
});
it('aplicar un tema parcial borra las variables del anterior (docs/THEMES.md)', async () => {
  // `docs/THEMES.md` promete que un token ausente se queda con el valor por defecto de
  // `tokens.css`. No era verdad en cuanto se había aplicado otro tema: `applyTheme` escribe en
  // línea sobre `:root` y no borra, así que un tema parcial —lo que sale de «Importar»— heredaba
  // en silencio los tokens del anterior y se veía distinto según lo que hubiera antes (QA de #277).
  const raiz = document.documentElement;
  raiz.style.setProperty('--bg-base', '#F3F2F2');
  raiz.style.setProperty('--accent-primary', '#EC3013');
  vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => ({ name: 'Cian', tokens: { 'accent.primary': '#00E5FF' } }) } as Response);
  const select = selectTema();
  await act(async () => { select.value = 'papel'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  // `applyTheme` es un mock aquí: lo que se mide es que el token que el tema nuevo NO trae ya no
  // está en línea, que es justo lo que lo devuelve al `:root` de `tokens.css` (Eva-01).
  expect(raiz.style.getPropertyValue('--bg-base')).toBe('');
  raiz.style.removeProperty('--accent-primary');
});
it('un tema que lanza no borra las variables del anterior (QA ronda 2 de #277)', async () => {
  // Es la razón de que `aplicarTema` borre DESPUÉS de escribir y no antes: la garantía de
  // `applyTheme` es que un tema malo deja el anterior intacto, y barrer primero la perdía.
  const raiz = document.documentElement;
  raiz.style.setProperty('--bg-base', '#F3F2F2');
  vi.mocked(applyTheme).mockImplementationOnce(() => { throw new Error('Tema "Malo": el token "x" no existe en Lila Modeler.'); });
  vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => ({ name: 'Malo', tokens: {} }) } as Response);
  const select = selectTema();
  await act(async () => { select.value = 'papel'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(raiz.style.getPropertyValue('--bg-base')).toBe('#F3F2F2');
  expect(container.textContent).toContain('no existe en Lila Modeler');
  raiz.style.removeProperty('--bg-base');
});
it('el lienzo se repinta DESPUÉS del barrido, no antes (QA ronda 2 de #277)', async () => {
  // `repintar()` relee los tokens del `:root`: si corriera antes del barrido, el diagrama se
  // quedaría con los colores del tema anterior hasta el siguiente repintado.
  const raiz = document.documentElement;
  raiz.style.setProperty('--bg-base', '#F3F2F2');
  let alRepintar = 'sin llamar';
  mocks.repintar.mockImplementationOnce(() => { alRepintar = raiz.style.getPropertyValue('--bg-base'); });
  vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => ({ name: 'Cian', tokens: { 'accent.primary': '#00E5FF' } }) } as Response);
  const select = selectTema();
  await act(async () => { select.value = 'papel'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(alRepintar).toBe('');
});
it('un `lila.temas` ilegible no se lleva por delante el tema ni la densidad (QA de #277)', async () => {
  localStorage.setItem('lila.tema', 'papel');
  localStorage.setItem('lila.densidad', 'compacta');
  localStorage.setItem('lila.temas', '{esto no es JSON');
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  expect(fetch).toHaveBeenLastCalledWith('./papel.json');
  expect(container.querySelector('.app')?.getAttribute('data-densidad')).toBe('compacta');
  // La lista ilegible se pierde sola: el selector solo trae los integrados.
  expect(selectTema().querySelectorAll('optgroup')).toHaveLength(1);
});
it('Enter en un campo de texto de Ajustes no cierra el diálogo (QA de #277)', async () => {
  const dialog = container.querySelector<HTMLDialogElement>('dialog.ajustes')!;
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', metaKey: true })); });
  expect(dialog.open).toBe(true);
  // El `<form method="dialog">` enviaba —o sea cerraba— al pulsar Enter en mitad de teclear un hex.
  // jsdom no implementa el envío implícito, así que lo que se mide es el `preventDefault`, que es
  // exactamente lo que en el navegador impide ese envío.
  const enHex = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  await act(async () => { hexDe('accent.primary').dispatchEvent(enHex); });
  expect(enHex.defaultPrevented).toBe(true);
  expect(dialog.open).toBe(true);
  // Y el botón «Cerrar» sigue cerrando con Enter: ahí el objetivo no es un `<input>`.
  const cerrar = [...container.querySelectorAll('dialog.ajustes button')].at(-1)!;
  const enBoton = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  await act(async () => { cerrar.dispatchEvent(enBoton); });
  expect(enBoton.defaultPrevented).toBe(false);
});
it('arranca con el tema recordado y la densidad como atributo', async () => {
  localStorage.setItem('lila.tema', 'papel'); localStorage.setItem('lila.densidad', 'compacta');
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  expect(fetch).toHaveBeenLastCalledWith('./papel.json');
  expect(container.querySelector('.app')?.getAttribute('data-densidad')).toBe('compacta');
  expect(document.documentElement.style.getPropertyValue('--density')).toBe('compacta');
});
it('con puente (escritorio) las preferencias salen y entran por userData, no por localStorage (LILA-113)', async () => {
  const escrito: unknown[] = [];
  // localStorage dice otra cosa a propósito: con puente no se lee ni se escribe.
  localStorage.setItem('lila.tema', 'centinela');
  localStorage.setItem('lila.idioma', 'centinela');
  vi.stubGlobal('lila', {
    pendingOpenPath: async () => null, onOpenPath: () => () => {}, onMenu: () => () => {},
    readSettings: async () => ({ tema: 'papel', densidad: 'comoda', idioma: 'es' }),
    writeSettings: async (a: unknown) => { escrito.push(a); },
  });
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  expect(fetch).toHaveBeenLastCalledWith('./papel.json');
  expect(container.querySelector('.app')?.getAttribute('data-densidad')).toBe('comoda');
  // Solo la densidad al arrancar (su efecto la reescribe tal cual); el tema, al cambiarlo.
  expect(escrito).toEqual([{ densidad: 'comoda' }]);
  vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => ({ name: 'Eva-01', tokens: {} }) } as Response);
  const select = selectTema();
  await act(async () => { select.value = 'eva-01'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(escrito).toContainEqual({ tema: 'eva-01' });
  expect(localStorage.getItem('lila.tema')).toBe('centinela');
  // El idioma viaja por el mismo camino (LILA-210): lo que dice el puente es lo que se aplica —la
  // app arranca en español aunque jsdom hable `en-US`— y lo que se cambia vuelve al puente.
  expect(container.textContent).toContain(ES.app.modos.simular);
  expect(document.documentElement.lang).toBe('es');
  const idioma = selectIdioma();
  await act(async () => { idioma.value = 'en'; idioma.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(escrito).toContainEqual({ idioma: 'en' });
  expect(localStorage.getItem('lila.idioma')).toBe('centinela');
});
it('un puente sin readSettings (preload viejo) arranca igual, con lienzo (QA #275)', async () => {
  // `preferencias()` no puede rechazar: el efecto que la llama no recoge el rechazo, así que la app
  // se quedaría con `tema === undefined` para siempre, o sea sin lienzo.
  vi.stubGlobal('lila', { pendingOpenPath: async () => null, onOpenPath: () => () => {}, onMenu: () => () => {} });
  const montajesAntes = mocks.montajes;
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  // jsdom has no `matchMedia`, so the system-based default is Lila Light (#404).
  expect(fetch).toHaveBeenLastCalledWith('./lila-light.json');
  expect(mocks.montajes).toBe(montajesAntes + 1);
});
it('un valor guardado que ya no existe cae al de fábrica sin pedirlo por fetch (LILA-113)', async () => {
  localStorage.setItem('lila.tema', 'tema-borrado'); localStorage.setItem('lila.densidad', 'gigante');
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  expect(fetch).toHaveBeenLastCalledWith('./lila-light.json');
  expect(container.querySelector('.app')?.getAttribute('data-densidad')).toBe('normal');
});

// ---------- default theme by prefers-color-scheme (#404) ----------

/**
 * A fake OS scheme: `matchMedia` answers only `(prefers-color-scheme: dark)` from it, and
 * `cambiarEsquema` fires `change` on the subscribed lists, as the OS does (#472).
 */
const sistema = { oscuro: false, oyentes: new Set<(e: { matches: boolean }) => void>() };
function esquemaDelSistema(oscuro: boolean): void {
  sistema.oscuro = oscuro;
  sistema.oyentes.clear();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() { return sistema.oscuro && query === '(prefers-color-scheme: dark)'; },
    media: query,
    addEventListener: (_tipo: string, oyente: (e: { matches: boolean }) => void) => { sistema.oyentes.add(oyente); },
    removeEventListener: (_tipo: string, oyente: (e: { matches: boolean }) => void) => { sistema.oyentes.delete(oyente); },
  }));
}
async function cambiarEsquema(oscuro: boolean): Promise<void> {
  sistema.oscuro = oscuro;
  await act(async () => { for (const oyente of [...sistema.oyentes]) oyente({ matches: oscuro }); });
}
/** Serves the real built-in theme JSONs, so `data-esquema` is computed from their `bg.base`. */
function temasReales(): void {
  vi.mocked(fetch).mockImplementation(async (url) => {
    const archivo = resolve(dirname(fileURLToPath(import.meta.url)), 'theme/themes', String(url).replace('./', ''));
    return { ok: true, json: async () => JSON.parse(readFileSync(archivo, 'utf8')) as unknown } as Response;
  });
}
async function rearrancar(): Promise<void> {
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
}
it.each([[true, 'lila-dark', 'oscuro'], [false, 'lila-light', 'claro']] as const)(
  'with nothing saved and a dark OS = %s it starts in %s (%s) and does not save it (#404)',
  async (oscuro, id, esquema) => {
    esquemaDelSistema(oscuro); temasReales();
    await rearrancar();
    expect(fetch).toHaveBeenLastCalledWith(`./${id}.json`);
    expect(container.querySelector('.app')?.getAttribute('data-esquema')).toBe(esquema);
    expect(localStorage.getItem('lila.tema')).toBeNull();
  },
);
it('a saved theme wins over the OS scheme (#404)', async () => {
  esquemaDelSistema(true);
  localStorage.setItem('lila.tema', 'papel');
  await rearrancar();
  expect(fetch).toHaveBeenLastCalledWith('./papel.json');
});
it('an invalid saved theme falls back to the OS-based Lila theme (#404)', async () => {
  esquemaDelSistema(true);
  localStorage.setItem('lila.tema', 'nope');
  await rearrancar();
  expect(fetch).toHaveBeenLastCalledWith('./lila-dark.json');
});
it('desktop without a saved theme follows the OS and never writes the automatic choice (#404)', async () => {
  esquemaDelSistema(true);
  const escrito: Record<string, unknown>[] = [];
  vi.stubGlobal('lila', {
    pendingOpenPath: async () => null, onOpenPath: () => () => {}, onMenu: () => () => {},
    readSettings: async () => ({}),
    writeSettings: async (a: Record<string, unknown>) => { escrito.push(a); },
  });
  await rearrancar();
  expect(fetch).toHaveBeenLastCalledWith('./lila-dark.json');
  expect(escrito.some((a) => 'tema' in a)).toBe(false);
});

// ---------- theme follows the system scheme (#472) ----------

const avisoSistema = (): HTMLDialogElement | null => container.querySelector<HTMLDialogElement>('dialog.aviso-sistema');
const ranura = (etiqueta: string): HTMLSelectElement | null =>
  container.querySelector<HTMLSelectElement>(`dialog.ajustes select[aria-label="${etiqueta}"]`);
async function responderAviso(texto: string): Promise<void> {
  const boton = [...avisoSistema()!.querySelectorAll('button')].find((b) => b.textContent === texto);
  expect(boton, texto).toBeDefined();
  await act(async () => { boton!.click(); });
}
it('follows the system by default: the theme is the current scheme\'s slot (#472)', async () => {
  esquemaDelSistema(true); temasReales();
  await rearrancar();
  expect(fetch).toHaveBeenLastCalledWith('./lila-dark.json');
  expect(selectTema().value).toBe('lila-dark');
  expect(container.querySelector<HTMLInputElement>('dialog.ajustes .campo.interruptor input')!.checked).toBe(true);
  expect(ranura(T.apariencia.temaClaro)!.value).toBe('lila-light');
  expect(ranura(T.apariencia.temaOscuro)!.value).toBe('lila-dark');
});
it('a system switch applies the other slot and asks once, saving that it asked (#472)', async () => {
  esquemaDelSistema(false); temasReales();
  await rearrancar();
  await cambiarEsquema(true);
  expect(fetch).toHaveBeenLastCalledWith('./lila-dark.json');
  expect(container.querySelector('.app')?.getAttribute('data-esquema')).toBe('oscuro');
  expect(avisoSistema()?.open).toBe(true);
  expect(avisoSistema()!.textContent).toContain(T.apariencia.avisoTexto(T.app.temas['lila-dark'], true));
  expect(localStorage.getItem('lila.avisoSeguirSistema')).toBe('1');
  // An automatic switch is not a choice: nothing but the prompt flag is saved.
  expect(localStorage.getItem('lila.tema')).toBeNull();
  expect(localStorage.getItem('lila.temaOscuro')).toBeNull();
  // A second switch while it is still open follows too, and the one prompt says so.
  await cambiarEsquema(false);
  expect(fetch).toHaveBeenLastCalledWith('./lila-light.json');
  expect(container.querySelectorAll('dialog.aviso-sistema')).toHaveLength(1);
  expect(avisoSistema()!.textContent).toContain(T.apariencia.avisoTexto(T.app.temas['lila-light'], false));
});
it('«Turn off» restores the previous theme, saves it and stops following (#472)', async () => {
  esquemaDelSistema(false); temasReales();
  await rearrancar();
  await cambiarEsquema(true);
  await responderAviso(T.apariencia.apagar);
  expect(avisoSistema()).toBeNull();
  expect(fetch).toHaveBeenLastCalledWith('./lila-light.json');
  expect(localStorage.getItem('lila.seguirSistema')).toBe('0');
  expect(localStorage.getItem('lila.tema')).toBe('lila-light');
  expect(container.querySelector<HTMLInputElement>('dialog.ajustes .campo.interruptor input')!.checked).toBe(false);
  expect(ranura(T.apariencia.temaOscuro)).toBeNull();
  vi.mocked(fetch).mockClear();
  await cambiarEsquema(false);
  await cambiarEsquema(true);
  expect(fetch).not.toHaveBeenCalled();
  expect(avisoSistema()).toBeNull();
  // And it survives a restart: off means the saved `tema` rules, whatever the OS says.
  await rearrancar();
  expect(fetch).toHaveBeenLastCalledWith('./lila-light.json');
});
it('«Keep» (or Esc) keeps following and the prompt never comes back (#472)', async () => {
  esquemaDelSistema(false); temasReales();
  await rearrancar();
  await cambiarEsquema(true);
  await responderAviso(T.apariencia.mantener);
  expect(avisoSistema()).toBeNull();
  await cambiarEsquema(false);
  expect(fetch).toHaveBeenLastCalledWith('./lila-light.json');
  expect(avisoSistema()).toBeNull();
  expect(localStorage.getItem('lila.seguirSistema')).toBeNull();
  // Esc on a fresh prompt is «Keep» too.
  localStorage.removeItem('lila.avisoSeguirSistema');
  await rearrancar();
  await cambiarEsquema(true);
  await act(async () => { avisoSistema()!.dispatchEvent(new Event('cancel', { cancelable: true })); });
  expect(avisoSistema()).toBeNull();
  expect(fetch).toHaveBeenLastCalledWith('./lila-dark.json');
  expect(localStorage.getItem('lila.seguirSistema')).toBeNull();
});
it('answering the prompt gives the focus back and the prompt describes itself (#472)', async () => {
  // The suite's `showModal`/`close` polyfill, plus what the browser does with the focus.
  let previo: HTMLElement | null = null;
  HTMLDialogElement.prototype.showModal = function () { previo = document.activeElement as HTMLElement; this.open = true; this.querySelector('button')?.focus(); };
  HTMLDialogElement.prototype.close = function () { this.open = false; previo?.focus(); };
  esquemaDelSistema(false); temasReales();
  await rearrancar();
  const boton = porEtiqueta(T.app.ajustes);
  boton.focus();
  await cambiarEsquema(true);
  expect(avisoSistema()!.getAttribute('aria-describedby')).toBe(avisoSistema()!.querySelector('p')!.id);
  await responderAviso(T.apariencia.mantener);
  expect(document.activeElement).toBe(boton);
});
it('migration: a saved non-Lila theme fills both slots, so a system switch changes nothing (#472)', async () => {
  esquemaDelSistema(false); temasReales();
  localStorage.setItem('lila.tema', 'akira');
  await rearrancar();
  expect(fetch).toHaveBeenLastCalledWith('./akira.json');
  expect(ranura(T.apariencia.temaClaro)!.value).toBe('akira');
  expect(ranura(T.apariencia.temaOscuro)!.value).toBe('akira');
  vi.mocked(fetch).mockClear();
  await cambiarEsquema(true);
  expect(fetch).not.toHaveBeenCalled();
  expect(avisoSistema()).toBeNull();
  expect(localStorage.getItem('lila.avisoSeguirSistema')).toBeNull();
});
it('picking a theme while following writes the current scheme\'s slot (#472)', async () => {
  esquemaDelSistema(true); temasReales();
  localStorage.setItem('lila.avisoSeguirSistema', '1');
  await rearrancar();
  const select = selectTema();
  await act(async () => { select.value = 'papel'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(fetch).toHaveBeenLastCalledWith('./papel.json');
  expect(localStorage.getItem('lila.temaOscuro')).toBe('papel');
  expect(localStorage.getItem('lila.temaClaro')).toBe('lila-light');
  expect(ranura(T.apariencia.temaOscuro)!.value).toBe('papel');
  await cambiarEsquema(false);
  expect(fetch).toHaveBeenLastCalledWith('./lila-light.json');
  await cambiarEsquema(true);
  expect(fetch).toHaveBeenLastCalledWith('./papel.json');
});

// ---------- idioma (LILA-210) ----------

it('sin nada guardado arranca en el idioma del sistema (LILA-210)', async () => {
  // `navigator.language` es de solo lectura y vive en el prototipo: se tapa con una propiedad
  // propia y se quita al terminar, que es como el resto de la suite vuelve a ver «en-US».
  Object.defineProperty(navigator, 'language', { value: 'es-MX', configurable: true });
  try {
    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () => root.render(<App store={session} />));
    expect(container.textContent).toContain(ES.app.modos.simular);
    expect(container.textContent).not.toContain(T.app.modos.simular);
    expect(document.documentElement.lang).toBe('es');
    // Y sin escribir nada: seguir al sistema es la preferencia de fábrica, no una elección.
    expect(localStorage.getItem('lila.idioma')).toBeNull();
    expect(selectIdioma().value).toBe('auto');
  } finally {
    delete (navigator as { language?: string }).language;
  }
});

it('cambiar de idioma repinta SIN remontar el lienzo y lo recuerda (LILA-210)', async () => {
  const montajesAntes = mocks.montajes;
  const validacionesAntes = mocks.validacion.mock.calls.length;
  const cuellosAntes = mocks.cuellos.mock.calls.length;
  expect(container.textContent).toContain(T.app.modos.simular);
  const select = selectIdioma();
  await act(async () => { select.value = 'es'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  // El árbol entero se repinta con el catálogo nuevo…
  expect(container.textContent).toContain(ES.app.modos.simular);
  expect(container.textContent).not.toContain(T.app.modos.simular);
  expect(document.documentElement.lang).toBe('es');
  // …y el lienzo sigue siendo el mismo: la pila de deshacer y la selección no se pierden por
  // cambiar de idioma, que es justo el punto (el mismo trato que el tema en LILA-113).
  expect(mocks.montajes).toBe(montajesAntes);
  // Lo que se escribe SOBRE el lienzo no lo repinta React, así que sus efectos tienen que volver
  // a correr: los discos de validación y el overlay de cuellos se vuelven a aplicar (QA de #301).
  expect(mocks.validacion.mock.calls.length).toBeGreaterThan(validacionesAntes);
  expect(mocks.cuellos.mock.calls.length).toBeGreaterThan(cuellosAntes);
  // Se guarda la PREFERENCIA, que aquí coincide con el idioma porque se eligió a mano.
  expect(localStorage.getItem('lila.idioma')).toBe('es');
});

it('volver a «auto» devuelve el idioma al sistema (LILA-210)', async () => {
  const select = selectIdioma();
  await act(async () => { select.value = 'es'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await act(async () => { select.value = 'auto'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  // jsdom habla `en-US`, así que seguir al sistema es volver al catálogo base.
  expect(container.textContent).toContain(T.app.modos.simular);
  expect(localStorage.getItem('lila.idioma')).toBe('auto');
});

it('un idioma guardado que no existe cae en «auto» sin romper nada (LILA-210)', async () => {
  // De una versión anterior, o de un `estado.json` tocado a mano: `fr` no es un catálogo que la
  // app tenga, y arrancar tiene que seguir arrancando.
  localStorage.setItem('lila.idioma', 'fr');
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  expect(container.textContent).toContain(T.app.modos.simular);
  expect(document.documentElement.lang).toBe('en');
  expect(selectIdioma().value).toBe('auto');
});

it('el idioma guardado manda sobre el del sistema (LILA-210)', async () => {
  localStorage.setItem('lila.idioma', 'es');
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  expect(container.textContent).toContain(ES.app.modos.simular);
  expect(selectIdioma().value).toBe('es');
});

// ---------- el idioma viaja al motor (#280) ----------

/**
 * La frontera de validación y el worker son mocks en esta suite, así que lo que se comprueba no
 * es el texto del motor —eso lo hace `simulationGate.test.ts`— sino lo que la app le **pide**:
 * el idioma activo en el momento de arrancar la corrida. Una corrida ya guardada conserva el
 * idioma en el que se produjo, y por eso el idioma se lee al arrancar y no al pintar.
 */
it('la corrida pide los mensajes del motor en el idioma activo (#280)', async () => {
  await click(T.app.ejecutar);
  expect(mocks.gate.mock.calls.at(-1)?.at(-1)).toMatchObject({ locale: 'en' });
  expect(mocks.worker.mock.calls.at(-1)?.[2]).toMatchObject({ locale: 'en' });

  const select = selectIdioma();
  await act(async () => { select.value = 'es'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await click(ES.app.ejecutar);

  expect(mocks.gate.mock.calls.at(-1)?.at(-1)).toMatchObject({ locale: 'es' });
  expect(mocks.worker.mock.calls.at(-1)?.[2]).toMatchObject({ locale: 'es' });
});

/** Un tema del usuario tal y como lo deja Apariencia (LILA-114). */
const temaMio = { id: 'u:1', tema: { name: 'Mío', tokens: { 'accent.primary': '#123456' } }, origen: { 'accent.primary': '#9EF01A' } };
/**
 * El selector de tema dentro del diálogo de Ajustes. Va por su `.campo`: el primer `<select>` del
 * diálogo es el del idioma, que se pinta encima de Apariencia (LILA-210).
 */
const selectTema = (): HTMLSelectElement =>
  container.querySelector<HTMLSelectElement>('dialog.ajustes .campo:not(.idioma) select')!;
/** El selector de idioma del mismo diálogo. */
const selectIdioma = (): HTMLSelectElement =>
  container.querySelector<HTMLSelectElement>('dialog.ajustes .idioma select')!;

/** El campo hex de un token dentro del diálogo de Ajustes. */
const hexDe = (token: string) =>
  container.querySelector<HTMLInputElement>(`dialog.ajustes input[aria-label="${T.apariencia.hex(token)}"]`)!;

it('un tema del usuario sobrevive a recargar y se aplica sin fetch (LILA-114)', async () => {
  localStorage.setItem('lila.tema', 'u:1');
  localStorage.setItem('lila.temas', JSON.stringify([temaMio]));
  await act(async () => root.unmount());
  root = createRoot(container);
  vi.mocked(fetch).mockClear();
  await act(async () => root.render(<App store={session} />));
  // Ni una petición: el tema del usuario sale del almacén, no de `themes/*.json`.
  expect(fetch).not.toHaveBeenCalled();
  expect(applyTheme).toHaveBeenLastCalledWith(temaMio.tema);
  expect(selectTema().value).toBe('u:1');
});

it('editar un token guarda la lista donde toca en cada modalidad (LILA-114)', async () => {
  // Web: la lista va a `localStorage`, junto al tema elegido.
  teclear(hexDe('accent.primary'), '#00FF00');
  const guardado = JSON.parse(localStorage.getItem('lila.temas')!) as (typeof temaMio)[];
  expect(guardado).toHaveLength(1);
  expect(guardado[0]!.tema.tokens['accent.primary']).toBe('#00FF00');
  expect(localStorage.getItem('lila.tema')).toBe(guardado[0]!.id);

  // Escritorio: la misma lista sale y entra por el puente, y el `localStorage` ni se mira.
  const escrito: { temas?: unknown }[] = [];
  vi.stubGlobal('lila', {
    pendingOpenPath: async () => null, onOpenPath: () => () => {}, onMenu: () => () => {},
    readSettings: async () => ({ tema: 'u:1', temas: [temaMio] }),
    writeSettings: async (a: { temas?: unknown }) => { escrito.push(a); },
  });
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  expect(applyTheme).toHaveBeenLastCalledWith(temaMio.tema);
  teclear(hexDe('accent.primary'), '#0000FF');
  // `toContainEqual` y no la última llamada: el efecto de la densidad escribe la suya después.
  expect(escrito).toContainEqual({ temas: [{ ...temaMio, tema: { ...temaMio.tema, tokens: { 'accent.primary': '#0000FF' } } }] });
});

/**
 * QA of #432 (S1 follow-up): `seleccionarTema`'s '' branch had no test through the real code path
 * — `Apariencia.test.tsx` only exercises a copy of the resolution logic written inside that test's
 * own bench, not `App.tsx`'s `seleccionarTema`. Reverting `recordar({ tema: id })` back to
 * `recordar({ tema: idAplicado })` left every existing test green. This one mounts the real `App`
 * in desktop mode (a `window.lila` stub, same as "editar un token guarda la lista…" above), makes
 * a user theme active via `readSettings`, deletes it from Appearance, and asserts on what actually
 * gets sent to `writeSettings`.
 */
it('eliminar el tema activo en escritorio persiste un `tema` vacío, no el id de Lila resuelto (QA de #432)', async () => {
  const escrito: { tema?: string }[] = [];
  vi.stubGlobal('lila', {
    pendingOpenPath: async () => null, onOpenPath: () => () => {}, onMenu: () => () => {},
    readSettings: async () => ({ tema: 'u:1', temas: [temaMio] }),
    writeSettings: async (a: { tema?: string }) => { escrito.push(a); },
  });
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  // The active theme is the user's ('u:1'), matching what `readSettings` seeded.
  expect(selectTema().value).toBe('u:1');
  const ajustes = container.querySelector<HTMLDialogElement>('dialog.ajustes')!;
  const botonEliminar = [...ajustes.querySelectorAll('button')].find((b) => b.textContent === T.apariencia.eliminar);
  expect(botonEliminar, T.apariencia.eliminar).toBeDefined();
  await act(async () => { botonEliminar!.click(); });
  // The selector now shows a resolved, concrete Lila id (jsdom has no `matchMedia`, so
  // `temaPorDefecto()` reads "not dark" and falls to Lila Light) …
  expect(selectTema().value).toBe('lila-light');
  // … but what got PERSISTED is an empty `tema`, not that resolved id: saving the resolved id
  // would freeze the app on today's OS scheme instead of following it on every future launch.
  expect(escrito).toContainEqual(expect.objectContaining({ tema: '' }));
  expect(escrito.some((a) => a.tema === 'lila-light')).toBe(false);
  // #472: the migration put the deleted theme in both slots; both fall back to their Lila theme.
  expect(escrito).toContainEqual({ temaClaro: 'lila-light', temaOscuro: 'lila-dark' });
});

it('⌘, abre Ajustes y ⌘S guarda; sin modificador no pasa nada', async () => {
  const dialog = container.querySelector<HTMLDialogElement>('dialog.ajustes')!;
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 's' })); });
  expect(session.saveProject).not.toHaveBeenCalled();
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', metaKey: true })); });
  expect(dialog.open).toBe(true);
  // #413: no shortcut reaches what is behind an open dialog.
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true })); });
  expect(session.saveProject).not.toHaveBeenCalled();
  await act(async () => dialog.close());
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true })); });
  expect(session.saveProject).toHaveBeenCalledOnce();
});
// ---------- About window (#408, LILA-381) ----------

/**
 * A fake popup for the About window: an `about:blank` iframe's window (same origin, its own
 * document, like the real popup), handed out by a stubbed `window.open`. jsdom's `close()` would
 * empty the body under React's feet, so it is only watched — as in the scenario-window tests.
 */
function ventanaAcercaFalsa() {
  const marco = document.createElement('iframe');
  marco.src = 'about:blank';
  document.body.append(marco);
  const hijo = marco.contentWindow!;
  const cerrar = vi.spyOn(hijo, 'close').mockImplementation(() => {});
  const abrir = vi.spyOn(window, 'open').mockReturnValue(hijo);
  const acerca = (): Element | null => hijo.document.querySelector('.acerca');
  const clic = async (nodo: Element): Promise<void> => {
    await act(async () => { nodo.dispatchEvent(new (hijo as unknown as typeof globalThis).MouseEvent('click', { bubbles: true, cancelable: true })); });
  };
  const clicarImagen = async (veces: number): Promise<void> => {
    for (let i = 0; i < veces; i += 1) await clic(hijo.document.querySelector('.acerca-icono')!);
  };
  const enviarClave = async (texto: string): Promise<void> => {
    const campo = hijo.document.querySelector<HTMLInputElement>('.acerca-clave input')!;
    const receptor = Object.getOwnPropertyDescriptor((hijo as unknown as typeof globalThis).HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { receptor.call(campo, texto); campo.dispatchEvent(new (hijo as unknown as typeof globalThis).Event('input', { bubbles: true })); });
    await clic(hijo.document.querySelector('.acerca-clave button[type="submit"]')!);
  };
  const tecla = async (key: string): Promise<void> => {
    await act(async () => { hijo.dispatchEvent(new (hijo as unknown as typeof globalThis).KeyboardEvent('keydown', { key })); });
  };
  return { hijo, cerrar, abrir, acerca, clicarImagen, enviarClave, tecla, quitar: () => { abrir.mockRestore(); marco.remove(); } };
}
/** «About» from the web File menu (a `<details>`, clicked directly: it needs no opening). */
function ejecutarArchivo(etiqueta: string): void {
  [...container.querySelectorAll<HTMLButtonElement>('.menu-archivo button')].find((b) => b.textContent === etiqueta)!.click();
}
async function remontarConMenu(): Promise<(a: unknown) => void> {
  let menu: ((a: unknown) => void) | null = null;
  vi.stubGlobal('lila', { onMenu: (cb: (a: unknown) => void) => { menu = cb; return () => {}; },
    pendingOpenPath: async () => null, onOpenPath: () => () => {},
    readSettings: async () => ({}), writeSettings: async () => {} });
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  expect(menu).not.toBeNull();
  return menu!;
}

it('in Settings, «About Lila Modeler» closes Settings and opens the About window (#408)', async () => {
  const v = ventanaAcercaFalsa();
  try {
    const ajustes = container.querySelector<HTMLDialogElement>('dialog.ajustes')!;
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', metaKey: true })); });
    expect(ajustes.open).toBe(true);
    await click(T.app.acercaDe);
    expect(ajustes.open).toBe(false);
    expect(v.abrir).toHaveBeenCalledWith('', 'lila-acerca', expect.stringMatching(/popup,width=440,height=600/));
    expect(v.acerca()!.textContent).toContain(T.bienvenida.nombre);
    expect(container.querySelector('.acerca')).toBeNull();
    expect(document.querySelector('dialog.acerca')).toBeNull();
    expect(v.hijo.document.title).toBe(T.app.acercaDe);
    // A window that docks nothing has no «Dock» header.
    expect(v.hijo.document.querySelector('.ventana-titulo')).toBeNull();
  } finally { v.quitar(); }
});
it('the native menu dispatches "acerca" and opens the About window (#408, LILA-381)', async () => {
  const menu = await remontarConMenu();
  const v = ventanaAcercaFalsa();
  try {
    expect(v.acerca()).toBeNull();
    await act(async () => { menu('acerca'); });
    expect(v.abrir).toHaveBeenCalledWith('', 'lila-acerca', expect.any(String));
    expect(v.acerca()).not.toBeNull();
  } finally { v.quitar(); }
});
it('six clicks reveal the key form; Esc closes the window and reopening starts the count over (#408)', async () => {
  const v = ventanaAcercaFalsa();
  try {
    await act(async () => { ejecutarArchivo(T.app.acercaDe); });
    await v.clicarImagen(5);
    expect(v.hijo.document.querySelector('.acerca-clave')).toBeNull();
    await v.clicarImagen(1);
    expect(v.hijo.document.querySelector('.acerca-clave')).not.toBeNull();
    await v.tecla('Escape');
    expect(v.cerrar).toHaveBeenCalled();
    expect(v.acerca()).toBeNull();
    await act(async () => { ejecutarArchivo(T.app.acercaDe); });
    expect(v.hijo.document.querySelector('.acerca-clave')).toBeNull();
    await v.clicarImagen(5);
    expect(v.hijo.document.querySelector('.acerca-clave')).toBeNull();
    await v.clicarImagen(1);
    expect(v.hijo.document.querySelector('.acerca-clave')).not.toBeNull();
  } finally { v.quitar(); }
});
it('a blocked About popup says so with its own message (QA of #427, S1)', async () => {
  const abrir = vi.spyOn(window, 'open').mockReturnValue(null);
  try {
    await act(async () => { ejecutarArchivo(T.app.acercaDe); });
    expect(abrir).toHaveBeenCalledWith('', 'lila-acerca', expect.any(String));
    expect(container.textContent).toContain(T.app.acercaBloqueada);
    expect(container.textContent).not.toContain(T.app.ventanaBloqueada);
  } finally { abrir.mockRestore(); }
});
it('«scuba» in the About window opens its YouTube link through the main window (#408)', async () => {
  const v = ventanaAcercaFalsa();
  try {
    await act(async () => { ejecutarArchivo(T.app.acercaDe); });
    await v.clicarImagen(6);
    await v.enviarClave('scuba');
    expect(v.abrir).toHaveBeenLastCalledWith('https://www.youtube.com/watch?v=1jvqMJ379rc', '_blank', 'noopener,noreferrer');
    expect(v.acerca()).not.toBeNull();
  } finally { v.quitar(); }
});
it('«brito» closes the About window and plays the karaoke in the main window; meanwhile neither ⌘, nor "acerca" open anything (QA of #387)', async () => {
  const menu = await remontarConMenu();
  const v = ventanaAcercaFalsa();
  vi.useFakeTimers();
  try {
    await act(async () => { menu('acerca'); });
    await v.clicarImagen(6);
    await v.enviarClave('brito');
    expect(v.cerrar).toHaveBeenCalled();
    expect(v.acerca()).toBeNull();
    expect(document.querySelector('.karaoke')!.parentElement).toBe(document.body);
    expect(v.hijo.document.querySelector('.karaoke')).toBeNull();
    const aperturas = v.abrir.mock.calls.length;
    const ajustes = container.querySelector<HTMLDialogElement>('dialog.ajustes')!;
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', metaKey: true })); });
    await act(async () => { menu('ajustes'); });
    await act(async () => { menu('acerca'); });
    expect(ajustes.open).toBe(false);
    expect(v.abrir.mock.calls.length).toBe(aperturas);
    expect(v.acerca()).toBeNull();
    // Cancelled so the test ends without live timers or the link opened.
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(document.querySelector('.karaoke')).toBeNull();
    expect(v.abrir.mock.calls.length).toBe(aperturas);
    // With the karaoke gone, the menu opens About again.
    await act(async () => { menu('acerca'); });
    expect(v.acerca()).not.toBeNull();
  } finally { vi.useRealTimers(); v.quitar(); }
});
it('no shortcut reaches the inert app behind the karaoke (QA of #436, N1)', async () => {
  const v = ventanaAcercaFalsa();
  vi.useFakeTimers();
  try {
    await act(async () => { ejecutarArchivo(T.app.acercaDe); });
    await v.clicarImagen(6);
    await v.enviarClave('brito');
    expect(document.querySelector('.karaoke')).not.toBeNull();
    await pulsar(document.body, { key: 'P', metaKey: true, shiftKey: true });
    expect(conClase('sin-panel')).toBe(false);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(document.querySelector('.karaoke')).toBeNull();
    // Control: with the karaoke gone the same key works.
    await pulsar(document.body, { key: 'P', metaKey: true, shiftKey: true });
    expect(conClase('sin-panel')).toBe(true);
  } finally { vi.useRealTimers(); v.quitar(); }
});
it('el menú nativo despacha a las mismas acciones y abrir reciente activa el proyecto', async () => {
  let menu: ((a: unknown) => void) | null = null;
  const doc = { version: 1, id: 'p2', name: 'Reciente', model: { id: 'Process_2', name: 'model.bpmn', xml: newModelXml(), revision: 0 }, scenarios: { 'as-is.scenario.json': {} }, scenarioRevisions: {}, runs: [] };
  // El puente falso trae también las dos rutas de apertura de LILA-072/074: `App` las llama al
  // montar y un puente a medias reventaría aquí igual que en Electron.
  vi.stubGlobal('lila', { onMenu: (cb: (a: unknown) => void) => { menu = cb; return () => {}; },
    pendingOpenPath: async () => null, onOpenPath: () => () => {},
    readSettings: async () => ({}), writeSettings: async () => {} });
  (session as unknown as { openRecent: unknown }).openRecent = vi.fn().mockResolvedValue(doc);
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  expect(menu).not.toBeNull();
  await act(async () => { menu!({ openRecent: '/p/reciente' }); });
  // Sin `file`: «Abrir reciente» abre el `model.bpmn` de la carpeta, como siempre.
  expect((session as unknown as { openRecent: ReturnType<typeof vi.fn> }).openRecent).toHaveBeenCalledWith('/p/reciente', undefined);
  expect(container.textContent).toContain('Reciente');
  await act(async () => { menu!('guardar'); });
  expect(session.saveProject).toHaveBeenCalledOnce();
});

// ---------- abrir un .bpmn por asociación de archivo / arranque en frío (LILA-072, LILA-074) ----------

/** Puente falso con solo lo que mira este bloque; devuelve el espía de baja de `onOpenPath`. */
function puenteConRutas(pendiente: { dir: string; file?: string } | null) {
  const quitar = vi.fn();
  let emitir: ((ruta: { dir: string; file?: string }) => void) | null = null;
  let menu: ((a: unknown) => void) | null = null;
  vi.stubGlobal('lila', {
    pendingOpenPath: vi.fn().mockResolvedValue(pendiente),
    onOpenPath: (cb: (ruta: { dir: string; file?: string }) => void) => { emitir = cb; return quitar; },
    onMenu: (cb: (a: unknown) => void) => { menu = cb; return () => {}; },
    readSettings: async () => ({}),
    writeSettings: async () => {},
  });
  return {
    quitar,
    emitir: (ruta: { dir: string; file?: string }) => emitir!(ruta),
    menu: (accion: unknown) => menu!(accion),
  };
}
function proyecto(id: string, name: string) {
  return { version: 1, id, name, model: { id: `Process_${id}`, name: 'model.bpmn', xml: newModelXml(), revision: 0 }, scenarios: { 'as-is.scenario.json': {} }, scenarioRevisions: {}, runs: [] };
}
async function remontar() {
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  // El efecto espera al modelador y `pendingOpenPath()` es asíncrono: un turno más de microtareas.
  await act(async () => {});
}

it('una ruta .bpmn pendiente al arrancar abre su carpeta en el editor', async () => {
  const abrirReciente = vi.fn().mockResolvedValue(proyecto('p3', 'Desde doble clic'));
  (session as unknown as { openRecent: unknown }).openRecent = abrirReciente;
  puenteConRutas({ dir: '/p/descargas', file: 'model.bpmn' });
  await remontar();
  expect(abrirReciente).toHaveBeenCalledWith('/p/descargas', 'model.bpmn');
  expect(container.textContent).toContain('Desde doble clic');
});

it('se abre EL .bpmn pulsado, no el model.bpmn de la carpeta (LILA-072)', async () => {
  const abrirReciente = vi.fn().mockResolvedValue(proyecto('p7', 'Ventas'));
  (session as unknown as { openRecent: unknown }).openRecent = abrirReciente;
  puenteConRutas({ dir: '/p/descargas', file: 'ventas.bpmn' });
  await remontar();
  expect(abrirReciente).toHaveBeenCalledWith('/p/descargas', 'ventas.bpmn');
});

// ---------- abrir un .lila por asociación de archivo / arranque en frío (issue #378) ----------
// Un `.lila` llega por la MISMA puerta que un `.bpmn` (arriba), pero SIN `ruta.file`: `ruta.dir`
// es entonces la ruta del propio `.lila`, no una carpeta que recorrer (ver `OpenPathRequest` en
// `bridge.ts`). El bug de #378 era reenviar `file` de todos modos con el nombre del `.lila`, lo
// que dejaba `DesktopStore.activeModelFile` mal puesto y reventaba el siguiente guardado normal
// en `lila:writeProject`/`requireBpmnName`.

it('una ruta .lila pendiente al arrancar abre el archivo SIN reenviar `file` a openRecent (issue #378)', async () => {
  const abrirReciente = vi.fn().mockResolvedValue(proyecto('p14', 'Desde .lila'));
  (session as unknown as { openRecent: unknown }).openRecent = abrirReciente;
  puenteConRutas({ dir: '/descargas/launch.lila' });
  await remontar();
  expect(abrirReciente).toHaveBeenCalledWith('/descargas/launch.lila', undefined);
  expect(container.textContent).toContain('Desde .lila');
});

it('una ruta .lila que llega con la app abierta también abre sin `file` (issue #378)', async () => {
  const abrirReciente = vi.fn().mockResolvedValue(proyecto('p15', 'Segundo .lila'));
  (session as unknown as { openRecent: unknown }).openRecent = abrirReciente;
  const puente = puenteConRutas(null);
  await remontar();
  await act(async () => { puente.emitir({ dir: '/descargas/otro.lila' }); });
  expect(abrirReciente).toHaveBeenCalledWith('/descargas/otro.lila', undefined);
  expect(container.textContent).toContain('Segundo .lila');
});

it('una ruta .lila que llega con una E/S en curso avisa con solo el nombre del archivo, sin "undefined" (issue #378)', async () => {
  const guardado = deferred<ProjectDocument | null>();
  session.saveProject = vi.fn().mockReturnValue(guardado.promise);
  const abrirReciente = vi.fn().mockResolvedValue(proyecto('p16', 'Nunca'));
  (session as unknown as { openRecent: unknown }).openRecent = abrirReciente;
  const puente = puenteConRutas(null);
  await remontar();
  await act(async () => { puente.menu('guardar'); }); // toma `ioLock` y no lo suelta.
  await act(async () => { puente.emitir({ dir: '/descargas/launch.lila' }); });
  expect(abrirReciente).not.toHaveBeenCalled();
  // Solo el nombre, como con un `.bpmn` (`ruta.file`) — no la ruta entera de `ruta.dir`.
  expect(container.textContent).toContain(T.app.errorAbrirOcupado('launch.lila'));
  expect(container.textContent).not.toContain('/descargas/launch.lila');
  expect(container.textContent).not.toContain('undefined');
  await act(async () => { guardado.resolve(null); });
});

it('una ruta .bpmn que llega con la app abierta cambia de proyecto', async () => {
  const abrirReciente = vi.fn()
    .mockResolvedValueOnce(proyecto('p4', 'Primero'))
    .mockResolvedValueOnce(proyecto('p5', 'Segundo'));
  (session as unknown as { openRecent: unknown }).openRecent = abrirReciente;
  const puente = puenteConRutas({ dir: '/p/uno', file: 'model.bpmn' });
  await remontar();
  expect(container.textContent).toContain('Primero');
  await act(async () => { puente.emitir({ dir: '/p/dos', file: 'model.bpmn' }); });
  expect(abrirReciente).toHaveBeenLastCalledWith('/p/dos', 'model.bpmn');
  expect(container.textContent).toContain('Segundo');
});

it('un .bpmn suelto (carpeta sin escenarios) abre con el AS-IS por defecto y sin errores', async () => {
  const suelto = { ...proyecto('p10', 'Suelto'), scenarios: {} };
  (session as unknown as { openRecent: unknown }).openRecent = vi.fn().mockResolvedValue(suelto);
  puenteConRutas({ dir: '/p/descargas', file: 'ventas.bpmn' });
  await remontar();
  expect(container.textContent).toContain('Suelto');
  const pie = container.querySelector('.estado')!;
  expect(pie.textContent).toContain(T.app.errores(0)); // sin AS-IS por defecto sería «escenario desconocido».
  expect(pie.textContent).toContain('AS-IS');
});

it('un diagrama suelto lo advierte en el pie, y «Guardar como» deja de advertirlo (LILA-072)', async () => {
  const suelto = { ...proyecto('p12', 'Suelto'), scenarios: {}, loose: true };
  (session as unknown as { openRecent: unknown }).openRecent = vi.fn().mockResolvedValue(suelto);
  const puente = puenteConRutas({ dir: '/p/descargas', file: 'ventas.bpmn' });
  await remontar();
  const pie = container.querySelector('.estado')!;
  expect(pie.textContent).toContain(T.app.diagramaSuelto);
  // El aviso nombra las dos cosas que un ⌘S en modo suelto NO escribe (LILA-208, aceptación 2).
  expect(T.app.diagramaSuelto).toContain('scenarios and runs are not saved');
  expect(T.app.diagramaSuelto).toContain(T.app.guardarComo);

  await act(async () => { puente.menu('guardarComo'); });
  expect(session.saveProject).toHaveBeenCalledWith(expect.anything(), { saveAs: true });
  expect(pie.textContent).not.toContain(T.app.diagramaSuelto);
});

// #610: a loose diagram is read with the opened file's name as its model's (`readProjectFolder`),
// and its default scenarios name model.bpmn. Run checked them against «ventas.bpmn» and never ran;
// it checks against model.bpmn, where the scenarios live once «Save As» writes the project.
it('Run on a loose ventas.bpmn checks its default scenarios against model.bpmn (#610)', async () => {
  const base = proyecto('p610', 'Ventas');
  const suelto = { ...base, model: { ...base.model, name: 'ventas.bpmn' }, scenarios: {}, loose: true };
  (session as unknown as { openRecent: unknown }).openRecent = vi.fn().mockResolvedValue(suelto);
  puenteConRutas({ dir: '/p/descargas', file: 'ventas.bpmn' });
  await remontar();
  await click(T.app.ejecutar);
  const [, file, escenarios, modelo] = mocks.gate.mock.calls.at(-1)!;
  expect(file).toBe('as-is.scenario.json');
  expect((escenarios as Record<string, { model?: string }>)[file]?.model).toBe('model.bpmn');
  expect(modelo).toEqual(['model.bpmn', 'ventas.bpmn']);
});

it('«Save As» of a loose ventas.bpmn writes a project whose model is model.bpmn, and so do its scenarios (#613)', async () => {
  const base = proyecto('p613', 'Ventas');
  // A CLI-style folder: one scenario names the loose file, another the folder's model.bpmn.
  const suelto = { ...base, model: { ...base.model, name: 'ventas.bpmn' }, loose: true, scenarios: {
    'as-is.scenario.json': { version: 1, name: 'AS-IS', model: 'ventas.bpmn' },
    'otro.scenario.json': { version: 1, name: 'Otro', model: 'model.bpmn' },
  } };
  (session as unknown as { openRecent: unknown }).openRecent = vi.fn().mockResolvedValue(suelto);
  const puente = puenteConRutas({ dir: '/p/descargas', file: 'ventas.bpmn' });
  await remontar();
  const rotulo = () => container.querySelector('header.barra .archivo')!.firstChild!.textContent;
  expect(rotulo()).toBe('ventas.bpmn');

  await act(async () => { puente.menu('guardarComo'); });
  const guardado = vi.mocked(session.saveProject).mock.calls.at(-1)![0];
  expect(guardado.model.name).toBe('model.bpmn');
  expect(Object.values(guardado.scenarios).map((e) => e['model'])).toEqual(['model.bpmn', 'model.bpmn']);
  // The session follows what was written: the bar names model.bpmn, the next save writes it again,
  // and Run checks the scenarios against model.bpmn alone, which they now name.
  expect(rotulo()).toBe('model.bpmn');
  await act(async () => { puente.menu('guardar'); });
  const otra = vi.mocked(session.saveProject).mock.calls.at(-1)![0];
  expect([otra.model.name, otra.scenarios['as-is.scenario.json']?.['model']]).toEqual(['model.bpmn', 'model.bpmn']);
  await click(T.app.ejecutar);
  const [, file, escenarios, modelo] = mocks.gate.mock.calls.at(-1)!;
  expect(modelo).toBe('model.bpmn');
  expect((escenarios as Record<string, { model?: string }>)[file]?.model).toBe('model.bpmn');
});

it('a loose diagram grown to two processes saves its own as model.bpmn, also from the other tab (#613)', async () => {
  const base = proyecto('p613b', 'Ventas');
  const suelto = { ...base, model: { ...base.model, name: 'ventas.bpmn' }, loose: true };
  (session as unknown as { openRecent: unknown }).openRecent = vi.fn().mockResolvedValue(suelto);
  const puente = puenteConRutas({ dir: '/p/descargas', file: 'ventas.bpmn' });
  await remontar();
  lienzoQueRecuerda();
  await nuevoProcesoConNombre('Cobro');
  // A repository is saved whole, as a new destination; the canvas is on the second process.
  await act(async () => { puente.menu('guardar'); });
  const nombres = (d: ProjectDocument) => [d.model.name, ...(d.processes ?? []).map((p) => p.model.name)];
  expect(nombres(vi.mocked(session.saveProject).mock.calls.at(-1)![0])).toEqual(['model.bpmn', 'model.bpmn']);
  await act(async () => { puente.menu('guardar'); });
  expect(nombres(vi.mocked(session.saveProject).mock.calls.at(-1)![0])).toEqual(['model.bpmn', 'model.bpmn']);
});

it.each([
  ['escenario editado', 'escenario', T.app.sinGuardar],
  ['corrida sin guardar', 'corrida', T.app.sinGuardar],
  ['solo el XML editado', 'modelo', T.app.guardado],
] as const)('diagrama suelto, %s: guardar solo limpia el indicador de lo escrito (LILA-208)', async (_caso, que, esperado) => {
  // Un guardado normal en modo suelto escribe SOLO el `.bpmn`: el escenario editado sigue sin
  // estar en disco, así que el indicador NO puede quedarse en «Guardado» (y la guardia de cierre
  // sale del mismo token).
  const suelto = { ...proyecto('p13', 'Suelto'), loose: true };
  (session as unknown as { openRecent: unknown }).openRecent = vi.fn().mockResolvedValue(suelto);
  let pedirGuardado!: () => Promise<SaveOutcome>;
  (session as unknown as { onSaveRequested: unknown }).onSaveRequested =
    (cb: () => Promise<SaveOutcome>) => { pedirGuardado = cb; return () => {}; };
  const puente = puenteConRutas({ dir: '/p/descargas', file: 'ventas.bpmn' });
  await remontar();
  expect(container.textContent).toContain(T.app.guardado);

  // El `onCambio` del panel de escenario solo existe con su pestaña montada.
  await click(T.app.pestanas.simulacion);
  if (que === 'corrida') await click(T.app.ejecutar);
  else await act(async () => { if (que === 'modelo') mocks.changed(); else mocks.scenarioChange(); });
  expect(container.textContent).toContain(T.app.sinGuardar);
  await act(async () => { puente.menu('guardar'); });
  expect(session.saveProject).toHaveBeenCalledWith(expect.anything(), { saveAs: false });
  expect(container.textContent).toContain(esperado);
  expect(session.setDirty).toHaveBeenLastCalledWith(esperado === T.app.sinGuardar);

  // La guardia de cierre (`onSaveRequested` → `closeGuard`) sale del MISMO token: con el escenario
  // todavía sin escribir, «Guardar» en el diálogo nativo devuelve `false` y la ventana no se
  // cierra, en vez de irse llevándose el escenario editado (QA de LILA-208).
  let cerrar: SaveOutcome | null = null;
  await act(async () => { cerrar = await pedirGuardado(); });
  expect(cerrar).toBe(esperado === T.app.guardado ? 'saved' : 'diagram-only');
});

it('una ruta que llega con el lienzo aún no listo se abre en cuanto lo está', async () => {
  mocks.retrasarLienzo = true;
  const abrirReciente = vi.fn().mockResolvedValue(proyecto('p8', 'Tardío'));
  (session as unknown as { openRecent: unknown }).openRecent = abrirReciente;
  const puente = puenteConRutas(null);
  await remontar();
  await act(async () => { puente.emitir({ dir: '/p/tres', file: 'ventas.bpmn' }); });
  expect(abrirReciente).not.toHaveBeenCalled(); // sin modelador `projectAction` no haría nada.
  await act(async () => { mocks.listo(); });
  expect(abrirReciente).toHaveBeenCalledWith('/p/tres', 'ventas.bpmn');
  expect(container.textContent).toContain('Tardío');
});

it('una ruta que llega con una E/S en curso avisa en vez de descartarse', async () => {
  const guardado = deferred<ProjectDocument | null>();
  session.saveProject = vi.fn().mockReturnValue(guardado.promise);
  const abrirReciente = vi.fn().mockResolvedValue(proyecto('p9', 'Nunca'));
  (session as unknown as { openRecent: unknown }).openRecent = abrirReciente;
  const puente = puenteConRutas(null);
  await remontar();
  await act(async () => { puente.menu('guardar'); }); // toma `ioLock` y no lo suelta.
  await act(async () => { puente.emitir({ dir: '/p/cuatro', file: 'ventas.bpmn' }); });
  expect(abrirReciente).not.toHaveBeenCalled();
  expect(container.textContent).toContain(T.app.errorAbrirOcupado('ventas.bpmn'));
  await act(async () => { guardado.resolve(null); });
});

it('una ruta que llega con el diálogo de cambios sin guardar abierto no pisa la acción pendiente', async () => {
  (session as unknown as { openRecent: unknown }).openRecent = vi.fn().mockResolvedValue(proyecto('p11', 'Nunca'));
  const puente = puenteConRutas(null);
  await remontar();
  await act(async () => mocks.changed());
  await click(T.app.nuevo); // deja `pendingAction = 'new'` con el diálogo abierto.
  await act(async () => { puente.emitir({ dir: '/p/cinco', file: 'ventas.bpmn' }); });
  expect(container.textContent).toContain(T.app.errorAbrirOcupado('ventas.bpmn'));
  // «Descartar» sigue haciendo lo que el usuario pidió (Nuevo), no la ruta que llegó en medio.
  await click(T.app.descartar);
  expect(session.createProject).toHaveBeenCalledOnce();
  expect((session as unknown as { openRecent: ReturnType<typeof vi.fn> }).openRecent).not.toHaveBeenCalled();
});

it('desmontar da de baja la suscripción a onOpenPath', async () => {
  const puente = puenteConRutas(null);
  await remontar();
  expect(puente.quitar).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  expect(puente.quitar).toHaveBeenCalled();
});

// ---------- lienzo: zoom, minimapa y pestañas de diagrama (LILA-208) ----------

it('los botones del lienzo acercan, alejan y ajustan el zoom', async () => {
  await act(async () => porEtiqueta(T.app.acercar).click());
  expect(mocks.zoom).toHaveBeenLastCalledWith(1.2);
  await act(async () => porEtiqueta(T.app.alejar).click());
  expect(mocks.zoom).toHaveBeenLastCalledWith(1 / 1.2);
  expect(mocks.ajustar).not.toHaveBeenCalled();
  await act(async () => porEtiqueta(T.app.ajustarPantalla).click());
  expect(mocks.ajustar).toHaveBeenCalledOnce();
});
it('cerrar la pestaña del diagrama abre un proyecto nuevo; «+» ya no (#498)', async () => {
  await act(async () => porEtiqueta(T.app.cerrarArchivo('model.bpmn')).click());
  expect(session.createProject).toHaveBeenCalledOnce();
  await act(async () => porEtiqueta(T.procesos.nuevo).click());
  expect(session.createProject).toHaveBeenCalledOnce();
  expect(container.querySelector<HTMLDialogElement>('dialog.dialogo-proceso')?.open).toBe(true);
});

// ---------- repository: several processes in one project (#498) and call activities (#461) ----------

/** The canvas follows what was last opened, so exporting gives back the diagram on screen. */
function lienzoQueRecuerda(): { xml: () => string } {
  let enLienzo = seedModelXml().replaceAll(/Task_[0-9a-f]{32}/g, 'Task_Preparar');
  mocks.abrir.mockImplementation(async (xml: string) => { enLienzo = xml; return true; });
  mocks.exportXml.mockImplementation(async () => enLienzo);
  return { xml: () => enLienzo };
}
async function nuevoProcesoConNombre(nombre: string): Promise<void> {
  await act(async () => porEtiqueta(T.procesos.nuevo).click());
  const campo = container.querySelector<HTMLInputElement>('dialog.dialogo-proceso input')!;
  expect(campo.value).toBe(T.procesos.nombrePorDefecto(2));
  teclear(campo, nombre);
  await act(async () => container.querySelector<HTMLButtonElement>('dialog.dialogo-proceso button[type="submit"]')!.click());
}
const pestanasProceso = () => [...container.querySelectorAll<HTMLButtonElement>('.diagramas .pestana-proceso')];

it('«+» crea un segundo proceso en el mismo proyecto y cada pestaña trae su diagrama y sus escenarios', async () => {
  const lienzo = lienzoQueRecuerda();
  const primero = lienzo.xml();
  expect(Object.keys(mocks.escenarios)).toContain('to-be-3-cajeros.scenario.json');

  await nuevoProcesoConNombre('Facturación');

  expect(session.createProject).not.toHaveBeenCalled();
  expect(pestanasProceso().map((b) => b.textContent)).toEqual([T.app.proyectoDemo, 'Facturación']);
  expect(pestanasProceso()[1]!.getAttribute('aria-current')).toBe('true');
  const segundo = mocks.abrir.mock.calls.at(-1)![0] as string;
  expect(segundo).toContain('name="Facturación"');
  expect(Object.keys(mocks.escenarios)).toEqual(['as-is.scenario.json', 'to-be.scenario.json']);

  // Back to the first tab: its own diagram and its own scenarios.
  await act(async () => pestanasProceso()[0]!.click());
  expect(mocks.abrir.mock.calls.at(-1)![0]).toBe(primero);
  expect(Object.keys(mocks.escenarios)).toContain('to-be-3-cajeros.scenario.json');
  // And forth again.
  await act(async () => pestanasProceso()[1]!.click());
  expect(mocks.abrir.mock.calls.at(-1)![0]).toBe(segundo);

  // The project is dirty and saves both processes, in tab order.
  await click(T.app.guardar);
  const guardado = vi.mocked(session.saveProject).mock.calls.at(-1)![0];
  expect(guardado.model.xml).toBe(primero);
  expect(guardado.process).toMatchObject({ name: T.app.proyectoDemo });
  expect(guardado.processes?.map((p) => [p.slug, p.name, p.model.xml])).toEqual([['facturacion', 'Facturación', segundo]]);
  expect(decodeLila(encodeLila(guardado))).toEqual(guardado);
});

it('with several processes the top bar names the process on the canvas, not model.bpmn (#537)', async () => {
  lienzoQueRecuerda();
  const rotulo = () => container.querySelector('header.barra .archivo')!.firstChild!.textContent;
  expect(rotulo()).toBe('model.bpmn');
  await nuevoProcesoConNombre('Facturación');
  expect(rotulo()).toBe('Facturación');
  await act(async () => pestanasProceso()[0]!.click());
  expect(rotulo()).toBe(T.app.proyectoDemo);
});

it('un proceso se renombra y se borra con confirmación; el último no se puede borrar', async () => {
  const lienzo = lienzoQueRecuerda();
  const primero = lienzo.xml();
  await nuevoProcesoConNombre('Facturación');

  await act(async () => porEtiqueta(T.procesos.renombrarProceso('Facturación')).click());
  const campo = container.querySelector<HTMLInputElement>('dialog.dialogo-proceso input')!;
  expect(campo.value).toBe('Facturación');
  teclear(campo, 'Cobro');
  await act(async () => container.querySelector<HTMLButtonElement>('dialog.dialogo-proceso button[type="submit"]')!.click());
  expect(pestanasProceso().map((b) => b.textContent)).toEqual([T.app.proyectoDemo, 'Cobro']);

  await act(async () => porEtiqueta(T.procesos.borrarProceso('Cobro')).click());
  expect(container.querySelector('dialog.dialogo-proceso')?.textContent).toContain(T.procesos.confirmarBorrar('Cobro'));
  await act(async () => container.querySelector<HTMLButtonElement>('dialog.dialogo-proceso button[type="submit"]')!.click());
  // One process again: the plain tab with its file name, and no delete button anywhere.
  expect(pestanasProceso()).toEqual([]);
  expect(mocks.abrir.mock.calls.at(-1)![0]).toBe(primero);
  expect(container.querySelector(`button[aria-label^="${T.procesos.borrarProceso('')}"]`)).toBeNull();
  porEtiqueta(T.app.cerrarArchivo('model.bpmn'));
});

it('a tab switch while the process document is being exported waits: the document is all of one process (#522)', async () => {
  const lienzo = lienzoQueRecuerda();
  await nuevoProcesoConNombre('Facturación');
  // The picture says which process was on the canvas when it was taken.
  mocks.exportarSvg.mockImplementation(async () => `<svg id="${lienzo.xml().includes('Facturación') ? 'facturacion' : 'primero'}"/>`);
  // A PNG header whose width tells the two pictures apart (the document drops what is not a PNG).
  const png = (ancho: number): Uint8Array => {
    const bytes = new Uint8Array(24);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(bytes.buffer).setUint32(16, ancho);
    new DataView(bytes.buffer).setUint32(20, 1);
    return bytes;
  };
  mocks.aPng.mockImplementation(async (svg: string) => new Blob([png(svg.includes('facturacion') ? 2 : 1).slice()], { type: 'image/png' }));
  let soltar!: () => void;
  const retenido = new Promise<void>((r) => { soltar = r; });
  await act(async () => {
    // The export's read of the canvas is slow; the tab click lands in the middle of it.
    mocks.exportXml.mockImplementationOnce(async () => { const xml = lienzo.xml(); await retenido; return xml; });
    ejecutarArchivo(T.app.exportarHtml);
  });
  await act(async () => pestanasProceso()[0]!.click());
  await act(async () => soltar());
  await vi.waitFor(() => expect(mocks.descargar).toHaveBeenCalledOnce());
  const [html, nombre] = mocks.descargar.mock.calls[0]! as [Blob, string];
  expect(nombre).toBe('Facturación.html');
  const texto = await html.text();
  expect(texto).toContain('<h1>Facturación</h1>');
  expect(texto).toContain(`data:image/png;base64,${btoa(String.fromCharCode(...png(2)))}"`);
  expect(pestanasProceso()[1]!.getAttribute('aria-current')).toBe('true');
  // Once the export is done the switch goes through.
  await act(async () => pestanasProceso()[0]!.click());
  expect(pestanasProceso()[0]!.getAttribute('aria-current')).toBe('true');
});

it('a tab switch, a save and an export started in the same JS task: only the export takes the file lock (#535)', async () => {
  const lienzo = lienzoQueRecuerda();
  await nuevoProcesoConNombre('Facturación');
  mocks.exportarSvg.mockResolvedValue('<svg id="papel"/>');
  mocks.aPng.mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
  const abiertos = mocks.abrir.mock.calls.length;
  let soltar!: () => void;
  const retenido = new Promise<void>((r) => { soltar = r; });
  await act(async () => {
    mocks.exportXml.mockImplementationOnce(async () => { const xml = lienzo.xml(); await retenido; return xml; });
    // QA of #533: three clicks dispatched in one task. The switch and the save await the loss
    // check before they lock; the export locks at once, in between.
    pestanasProceso()[0]!.click();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...mod('s') }));
    ejecutarArchivo(T.app.exportarHtml);
  });
  // Neither the switch nor the save ran next to the export: the canvas is still the second process.
  expect(mocks.abrir.mock.calls.length).toBe(abiertos);
  expect(pestanasProceso()[1]!.getAttribute('aria-current')).toBe('true');
  expect(session.saveProject).not.toHaveBeenCalled();
  expect(container.querySelector('footer.estado [role="alert"].error')?.textContent).toBe(T.app.guardadoOcupado);
  // The lock is still the export's, not released by an operation that finished first.
  await pulsar(document.body, mod('s'));
  expect(session.saveProject).not.toHaveBeenCalled();
  await act(async () => soltar());
  await vi.waitFor(() => expect(mocks.descargar).toHaveBeenCalledOnce());
  expect(mocks.descargar.mock.calls[0]![1]).toBe('Facturación.html');
  // Once the export is done, the switch goes through.
  await act(async () => pestanasProceso()[0]!.click());
  expect(pestanasProceso()[0]!.getAttribute('aria-current')).toBe('true');
});

it('a second process document export while one is running is refused with a notice (#522)', async () => {
  mocks.exportarSvg.mockResolvedValue('<svg id="papel"/>');
  let soltar!: () => void;
  const retenido = new Promise<void>((r) => { soltar = r; });
  mocks.aPng.mockImplementation(async () => { await retenido; return new Blob(['png'], { type: 'image/png' }); });
  await act(async () => ejecutarArchivo(T.app.exportarDocx));
  await act(async () => ejecutarArchivo(T.app.exportarHtml));
  expect(container.querySelector('footer.estado [role="alert"].error')?.textContent).toBe(T.app.exportacionOcupada);
  // ⌘S waits too, and says why (QA of #533).
  await pulsar(document.body, mod('s'));
  expect(container.querySelector('footer.estado [role="alert"].error')?.textContent).toBe(T.app.guardadoOcupado);
  expect(session.saveProject).not.toHaveBeenCalled();
  await act(async () => soltar());
  await vi.waitFor(() => expect(mocks.descargar).toHaveBeenCalled());
  await act(async () => {});
  expect(mocks.descargar.mock.calls.map((c) => c[1])).toEqual([`${T.app.proyectoDemo}.docx`]);
  // The notice goes with the export it was about, not with the next action (#537).
  expect(container.querySelector('footer.estado [role="alert"].error')).toBeNull();
  // Once it is done, the next export goes through and the notice goes away.
  await act(async () => ejecutarArchivo(T.app.exportarHtml));
  await vi.waitFor(() => expect(mocks.descargar).toHaveBeenCalledTimes(2));
  expect(container.querySelector('footer.estado [role="alert"].error')).toBeNull();
});

it('guardar desde la segunda pestaña guarda de verdad: «Guardar y continuar» continúa (QA de #511, must-fix 1)', async () => {
  lienzoQueRecuerda();
  // The first process ends at revision 1, the second at 0: they must not be compared.
  await act(async () => mocks.changed());
  await nuevoProcesoConNombre('Cobro');
  await act(async () => porEtiqueta(T.procesos.renombrarProceso('Cobro')).click());
  teclear(container.querySelector<HTMLInputElement>('dialog.dialogo-proceso input')!, 'Cobranza');
  await act(async () => container.querySelector<HTMLButtonElement>('dialog.dialogo-proceso button[type="submit"]')!.click());

  await click(T.app.nuevo);
  expect(container.querySelector<HTMLDialogElement>('dialog.confirmar-reemplazo')?.open).toBe(true);
  await click(T.app.guardarYContinuar);
  expect(session.saveProject).toHaveBeenCalledOnce();
  expect(vi.mocked(session.saveProject).mock.calls[0]![0].processes?.[0]?.name).toBe('Cobranza');
  expect(vi.mocked(session.setDirty!).mock.calls.at(-1)).toEqual([false]);
  expect(session.createProject).toHaveBeenCalledOnce();
});

it('borrar y volver a añadir un proceso en la misma sesión no reutiliza su slug (QA de #511)', async () => {
  lienzoQueRecuerda();
  await nuevoProcesoConNombre('Cobro');
  await act(async () => porEtiqueta(T.procesos.borrarProceso('Cobro')).click());
  await act(async () => container.querySelector<HTMLButtonElement>('dialog.dialogo-proceso button[type="submit"]')!.click());
  await act(async () => porEtiqueta(T.procesos.nuevo).click());
  teclear(container.querySelector<HTMLInputElement>('dialog.dialogo-proceso input')!, 'Cobro');
  await act(async () => container.querySelector<HTMLButtonElement>('dialog.dialogo-proceso button[type="submit"]')!.click());
  await click(T.app.guardar);
  expect(vi.mocked(session.saveProject).mock.calls.at(-1)![0].processes?.map((p) => p.slug)).toEqual(['cobro-2']);
});

it('las carpetas ocupadas que conoce el almacén tampoco se reutilizan (QA de #511)', async () => {
  (session as { occupiedSlugs?: () => readonly string[] }).occupiedSlugs = () => ['cobro', 'sample-order'];
  lienzoQueRecuerda();
  await nuevoProcesoConNombre('Cobro');
  await click(T.app.guardar);
  const guardado = vi.mocked(session.saveProject).mock.calls.at(-1)![0];
  expect(guardado.process?.slug).toBe('sample-order-2');
  expect(guardado.processes?.map((p) => p.slug)).toEqual(['cobro-2']);
});

it('borrar el primer proceso deja al otro con su nombre (QA de #511, nit 9)', async () => {
  lienzoQueRecuerda();
  await nuevoProcesoConNombre('Cobro');
  await act(async () => pestanasProceso()[0]!.click());
  await act(async () => porEtiqueta(T.procesos.borrarProceso(T.app.proyectoDemo)).click());
  await act(async () => container.querySelector<HTMLButtonElement>('dialog.dialogo-proceso button[type="submit"]')!.click());
  expect(pestanasProceso()).toEqual([]);
  // Growing again: the remaining process is still «Cobro».
  await act(async () => porEtiqueta(T.procesos.nuevo).click());
  teclear(container.querySelector<HTMLInputElement>('dialog.dialogo-proceso input')!, 'Envío');
  await act(async () => container.querySelector<HTMLButtonElement>('dialog.dialogo-proceso button[type="submit"]')!.click());
  expect(pestanasProceso().map((b) => b.textContent)).toEqual(['Cobro', 'Envío']);
});

/** A repository read from disk (#517): its processes' folders are on disk and listed by it. */
function repositorio(procesos: readonly { slug: string; name: string }[]): ProjectDocument {
  const proceso = ({ slug, name }: { slug: string; name: string }) => ({
    slug, name, model: { id: `Process_${slug}`, name: 'model.bpmn', xml: newModelXml(name), revision: 0 },
    scenarios: { 'as-is.scenario.json': { version: 1, name: 'AS-IS', model: 'model.bpmn' } }, scenarioRevisions: {}, runs: [],
  });
  const [first, ...rest] = procesos.map(proceso);
  return { version: 1, id: 'repo', name: 'Organización', model: first!.model, scenarios: first!.scenarios, scenarioRevisions: {}, runs: [],
    process: { slug: first!.slug, name: first!.name }, ...(rest.length > 0 ? { processes: rest } : {}) };
}
async function abrirRepositorio(doc: ProjectDocument): Promise<void> {
  (session as { occupiedSlugs?: () => readonly string[] }).occupiedSlugs = () => [doc.process!.slug, ...(doc.processes ?? []).map((p) => p.slug)];
  vi.mocked(session.openProject).mockResolvedValueOnce(doc);
  await click(T.app.abrir);
  if (container.querySelector<HTMLDialogElement>('dialog.confirmar-reemplazo')?.open === true) await click(T.app.descartar);
}
async function borrarConfirmando(nombre: string): Promise<void> {
  // The delete button is on the tab on the canvas.
  await act(async () => pestanasProceso().find((b) => b.textContent === nombre)!.click());
  await act(async () => porEtiqueta(T.procesos.borrarProceso(nombre)).click());
  await act(async () => container.querySelector<HTMLButtonElement>('dialog.dialogo-proceso button[type="submit"]')!.click());
}

it('deleting down to one process and adding another keeps the first in its own folder (#517, item 4)', async () => {
  lienzoQueRecuerda();
  await abrirRepositorio(repositorio([{ slug: 'pedido', name: 'Pedido' }, { slug: 'cobro', name: 'Cobro' }]));
  expect(pestanasProceso().map((b) => b.textContent)).toEqual(['Pedido', 'Cobro']);
  await borrarConfirmando('Cobro');
  await nuevoProcesoConNombre('Envío');
  expect(pestanasProceso().map((b) => b.textContent)).toEqual(['Pedido', 'Envío']);
  await click(T.app.guardar);
  const guardado = vi.mocked(session.saveProject).mock.calls.at(-1)![0];
  expect(guardado.process).toEqual({ slug: 'pedido', name: 'Pedido' });
  expect(guardado.processes?.map((p) => p.slug)).toEqual(['envio']);
});

it('a repository that lists a single process opens with its name and keeps its slug when it grows (#517, item 5)', async () => {
  lienzoQueRecuerda();
  await abrirRepositorio(repositorio([{ slug: 'facturacion', name: 'Facturación' }]));
  // One process: the plain tab, as for any one-process project.
  expect(pestanasProceso()).toEqual([]);
  await nuevoProcesoConNombre('Envío');
  expect(pestanasProceso().map((b) => b.textContent)).toEqual(['Facturación', 'Envío']);
  await click(T.app.guardar);
  const guardado = vi.mocked(session.saveProject).mock.calls.at(-1)![0];
  expect(guardado.process).toEqual({ slug: 'facturacion', name: 'Facturación' });
  expect(guardado.processes?.map((p) => p.slug)).toEqual(['envio']);
});

it('once saved back to one process (version 1), growing again takes a new folder: the old one is stale (#517)', async () => {
  lienzoQueRecuerda();
  await abrirRepositorio(repositorio([{ slug: 'pedido', name: 'Pedido' }, { slug: 'cobro', name: 'Cobro' }]));
  await borrarConfirmando('Cobro');
  await click(T.app.guardar);
  expect(vi.mocked(session.saveProject).mock.calls.at(-1)![0].processes).toBeUndefined();
  await nuevoProcesoConNombre('Envío');
  await click(T.app.guardar);
  const guardado = vi.mocked(session.saveProject).mock.calls.at(-1)![0];
  // `processes/pedido/` still holds the copy from before the version 1 save; it is not reused.
  expect(guardado.process).toEqual({ slug: 'pedido-2', name: 'Pedido' });
  expect(guardado.processes?.map((p) => p.slug)).toEqual(['envio']);
});

it('doble clic en una actividad de llamada abre el proceso llamado y «Volver a» regresa (#461)', async () => {
  const lienzo = lienzoQueRecuerda();
  const primero = lienzo.xml();
  await nuevoProcesoConNombre('Facturación');
  const segundo = lienzo.xml();
  const llamado = /<bpmn:process id="([^"]+)"/.exec(segundo)![1]!;
  await act(async () => pestanasProceso()[0]!.click());

  let respuesta: unknown;
  await act(async () => { respuesta = mocks.dobleClic({ element: { type: 'bpmn:CallActivity', businessObject: { calledElement: llamado } } }); });
  expect(respuesta).toBe(false);
  expect(mocks.abrir.mock.calls.at(-1)![0]).toBe(segundo);
  expect(pestanasProceso()[1]!.getAttribute('aria-current')).toBe('true');

  await click(T.procesos.volverA(T.app.proyectoDemo));
  expect(mocks.abrir.mock.calls.at(-1)![0]).toBe(primero);
  expect(container.textContent).not.toContain(T.procesos.volverA(T.app.proyectoDemo));

  // A calledElement that is not a process here: a notice, and the name editing goes on.
  const abiertos = mocks.abrir.mock.calls.length;
  await act(async () => { respuesta = mocks.dobleClic({ element: { type: 'bpmn:CallActivity', businessObject: { calledElement: 'Process_Otro' } } }); });
  expect(respuesta).toBeUndefined();
  expect(mocks.abrir.mock.calls.length).toBe(abiertos);
  expect(container.querySelector('.estado [role="status"]')?.textContent).toBe(T.procesos.llamadaSinResolver('Process_Otro'));
  // Its own process: said as such (QA of #511, nit 3).
  await act(async () => { mocks.dobleClic({ element: { type: 'bpmn:CallActivity', businessObject: { calledElement: /<bpmn:process id="([^"]+)"/.exec(primero)![1]! } } }); });
  expect(container.querySelector('.estado [role="status"]')?.textContent).toBe(T.procesos.llamadaMismoProceso);
  // A QName with its prefix names the same process.
  await act(async () => { respuesta = mocks.dobleClic({ element: { type: 'bpmn:CallActivity', businessObject: { calledElement: `tns:${llamado}` } } }); });
  expect(respuesta).toBe(false);
  expect(mocks.abrir.mock.calls.at(-1)![0]).toBe(segundo);
  // Any other element is none of this listener's business.
  await act(async () => { respuesta = mocks.dobleClic({ element: { type: 'bpmn:Task', businessObject: {} } }); });
  expect(respuesta).toBeUndefined();
});
it('cerrar la pestaña con cambios sin guardar pasa por la guardia', async () => {
  await act(async () => mocks.changed());
  await act(async () => porEtiqueta(T.app.cerrarArchivo('model.bpmn')).click());
  expect(container.querySelector<HTMLDialogElement>('dialog.confirmar-reemplazo')?.open).toBe(true);
  expect(session.createProject).not.toHaveBeenCalled();
});

it('los chips cuentan errores y avisos y llevan al primer elemento con problemas', async () => {
  await act(async () => {
    mocks.problemas = [
      { ruta: 'elements.Task_1', mensaje: 'sin parámetros', severidad: 'warning' },
      { ruta: 'run.duration', mensaje: 'falta parada', severidad: 'error' },
    ];
    mocks.scenarioChange();
  });
  // In Simulate the chips sit next to «Scenario ▾», once (QA of #603); in Model, over the canvas.
  const chips = (donde: string) => [...container.querySelectorAll(`${donde} .chips-validacion .chip`)].map((c) => c.textContent);
  expect(chips('.c5-subbarra')).toEqual([T.app.errores(1), T.app.avisos(1)]);
  expect(chips('.zona-modelo')).toEqual([]);
  await click(T.app.modos.modelar);
  expect(chips('.zona-modelo')).toEqual([T.app.errores(1), T.app.avisos(1)]);
  // El disco se pinta por el modelador, no por React: el shell no importa bpmn-js.
  const validacion = mocks.validacion.mock.calls.at(-1)![0] as { marcadores: Map<string, unknown> };
  expect([...validacion.marcadores.keys()]).toEqual(['Task_1']);

  await click(T.app.avisos(1));
  expect(mocks.seleccionar).toHaveBeenCalledWith('Task_1');
});

it('sin problemas no hay chips', () => {
  // Over the canvas only: the rail footer always shows its two counts (design 2a).
  expect(container.querySelector('.zona-modelo .chips-validacion')).toBeNull();
});

// --- «Validar rutas» (LILA-065), a Model tool since Lote M ---

/** Model, then the «Validate paths» toggle over the canvas. */
async function entrarRutas(): Promise<void> {
  await click(T.app.modos.modelar);
  await click(T.c5.validarRutas);
}

it('three modes; «Validar rutas» is a Model tool and says it is not the DES simulation (Lote M)', async () => {
  const modos = [...container.querySelectorAll('.modos .modo')].map((b) => b.textContent);
  expect(modos).toEqual([T.app.modos.modelar, T.app.modos.simular, T.app.modos.resultados]);
  // Not over the Simulate canvas: it is Model's.
  expect([...container.querySelectorAll('button')].some((b) => b.textContent === T.c5.validarRutas)).toBe(false);
  await entrarRutas();
  expect(container.querySelector('.c5-validar-rutas')!.getAttribute('aria-pressed')).toBe('true');
  expect(container.textContent).toContain(T.tokenSim.aviso);
});

it('the «Validate paths» toggle starts and stops the token walk, and leaving Model stops it', async () => {
  await entrarRutas();
  expect(mocks.simulacionTokens).toHaveBeenLastCalledWith(true);
  await click(T.c5.validarRutas);
  expect(mocks.simulacionTokens).toHaveBeenLastCalledWith(false);
  await click(T.c5.validarRutas);
  expect(mocks.simulacionTokens).toHaveBeenLastCalledWith(true);
  await click(T.app.modos.simular);
  expect(mocks.simulacionTokens).toHaveBeenLastCalledWith(false);
  await click(T.app.modos.modelar);
  expect(container.querySelector('.c5-validar-rutas')!.getAttribute('aria-pressed')).toBe('false');
});

it.each([
  ['Validar rutas', entrarRutas],
  ['Modelar', () => click(T.app.modos.modelar)],
] as const)('a T with any modifier never reaches bpmn-js-token-simulation, in %s (#492, QA of #504 M1)', async (_modo, entrar) => {
  // `alinearArriba` is Alt+Shift+T (#453) and matches Lila's own `ATAJOS` map, so its
  // `stopPropagation` used to run late, inside the `ALINEACIONES` branch, only for modes other
  // than Model. Ctrl+T, ⌘T, Alt+T and their ⇧ variants match no entry at all, so they used to fall
  // straight through `despachar`'s `a === undefined` return — in every mode, Model included — and
  // reach bpmn-js-token-simulation's any-modifier `T` binding, which locks the canvas. The listener
  // below is the assertion that can actually fail: `mocks.simulacionTokens` is Lila's own toggle
  // and a keypress never calls it either way (QA of #504, N2).
  await entrar();
  const alLienzo = vi.fn();
  svgLienzo().addEventListener('keydown', alLienzo);
  for (const init of [
    { key: 'T', code: 'KeyT', altKey: true, shiftKey: true },
    { key: 't', code: 'KeyT', ctrlKey: true },
    { key: 't', code: 'KeyT', metaKey: true },
    { key: 't', code: 'KeyT', altKey: true },
    { key: 't', code: 'KeyT', ctrlKey: true, shiftKey: true },
    { key: 't', code: 'KeyT', metaKey: true, shiftKey: true },
    { key: 't', code: 'KeyT', ctrlKey: true, altKey: true },
    // Dvorak: «t» sits on the physical K key; the guard reads the typed character.
    { key: 't', code: 'KeyK', ctrlKey: true },
    { key: 't', code: 'KeyK', altKey: true },
  ]) {
    alLienzo.mockClear();
    await pulsar(svgLienzo(), init);
    expect(alLienzo).not.toHaveBeenCalled();
  }
  // Dvorak: the physical T key types «y», which must still reach the canvas (Ctrl+Y = redo).
  alLienzo.mockClear();
  await pulsar(svgLienzo(), { key: 'y', code: 'KeyT', ctrlKey: true });
  expect(alLienzo).toHaveBeenCalled();
});

it('cambiar de tema con «Validar rutas» encendido reinicia el modo (QA #275)', async () => {
  // Los colores neutros del modo se escriben en el DI y el DI gana a lo que repinte `repintar()`:
  // sin apagar y volver a encender, el diagrama se queda con el relleno del tema anterior y la
  // etiqueta con el color del nuevo (medido: `#1F1A36` bajo texto `#201E1D`, contraste 1,0:1).
  await entrarRutas();
  mocks.simulacionTokens.mockClear();
  vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => ({ name: 'Papel', tokens: {} }) } as Response);
  const select = selectTema();
  await act(async () => { select.value = 'papel'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(mocks.simulacionTokens.mock.calls.map(([activa]) => activa)).toEqual([false, true]);
});

it('editar un token de diagrama con «Validar rutas» encendido reinicia el modo (QA #277)', async () => {
  // Con un tema del usuario ya activo, editar un token NO cambia `temaId`: si la `key` de
  // `TokenSim` fuera solo el id, el modo no se reiniciaría y el diagrama se quedaría con el
  // relleno viejo, porque `ColoresNeutrosDelTema` lo escribió en el DI al activar el modo y el DI
  // gana a `repintar()` (medido por CDP: `fill` en línea `rgb(31,26,54)` con `--diagram-fill`
  // ya en `#FFFFFF`).
  localStorage.setItem('lila.tema', 'u:1');
  localStorage.setItem('lila.temas', JSON.stringify([temaMio]));
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  await entrarRutas();
  mocks.simulacionTokens.mockClear();
  // Un token que el modo no congela en el DI no reinicia nada: no hay por qué cortar la animación.
  teclear(hexDe('accent.primary'), '#00FFAA');
  expect(mocks.simulacionTokens).not.toHaveBeenCalled();
  teclear(hexDe('diagram.fill'), '#FFFFFF');
  expect(mocks.simulacionTokens.mock.calls.map(([activa]) => activa)).toEqual([false, true]);
});

it('en «Validar rutas» no se pintan el overlay de cuellos ni los marcadores de validación', async () => {
  await act(async () => {
    mocks.problemas = [{ ruta: 'elements.Task_1', mensaje: 'sin parámetros', severidad: 'warning' }];
    mocks.scenarioChange();
  });
  mocks.validacion.mockClear();
  mocks.cuellos.mockClear();
  await entrarRutas();
  expect(mocks.validacion).toHaveBeenLastCalledWith(null);
  expect(mocks.cuellos).toHaveBeenLastCalledWith(null, false);
  await click(T.c5.validarRutas);
  expect(mocks.validacion).toHaveBeenLastCalledWith(expect.objectContaining({ marcadores: expect.anything() }));
});

// --- Barra superior y barra de estado como el artboard 01 (#237) ---

it('la barra tiene una sola acción primaria y corre el escenario desde cualquier modo', async () => {
  // Same wait as «valida antes del Worker…» (#494): the 150 ms startup reparse would make the run stale.
  await esperarReparse();
  await click(T.app.modos.modelar);
  expect(container.querySelectorAll('.barra .boton.primario')).toHaveLength(1);
  await click(T.app.ejecutar);
  expect(mocks.worker).toHaveBeenCalledOnce();
  // From Model too the run lands in Results, on the map, with its table (Lote M).
  expect(container.querySelector('.modo.activo')!.textContent).toBe(T.app.modos.resultados);
  expect(dock()!.textContent).toContain('con corrida');
});
it('mientras simula, la barra enseña la replicación, el porcentaje y CANCELAR', async () => {
  mocks.worker.mockReturnValueOnce(new Promise(() => {}));
  await click(T.app.ejecutar);
  const { onProgress } = mocks.worker.mock.calls[0]![2] as { onProgress: (p: unknown) => void };
  await act(async () => { onProgress({ replication: 2, totalReplications: 10, fraction: 0.31 }); });
  const barra = container.querySelector('.barra')!;
  expect(barra.textContent).toContain(T.app.replicacion(3, 10));
  expect(barra.textContent).toContain(T.app.porCiento(31));
  expect(barra.textContent).not.toContain(T.app.ejecutar);
  await click(T.app.cancelar);
  expect(barra.textContent).toContain(T.app.ejecutar);
});
it('las acciones de proyecto viven en el desplegable Archivo, no sueltas en la barra', async () => {
  const menu = container.querySelector('.menu-archivo')!;
  const acciones = [...menu.querySelectorAll('button')].map((b) => b.textContent);
  expect(acciones).toEqual(expect.arrayContaining([T.app.nuevo, T.app.abrir, T.app.guardar, T.app.guardarComo]));
  const sueltos = [...container.querySelectorAll('.barra > .boton')].map((b) => b.textContent);
  expect(sueltos).not.toContain(T.app.guardar);
  // El desplegable se cierra al elegir: `<details>` no lo hace solo.
  await click(T.app.guardar);
  expect((menu as HTMLDetailsElement).open).toBe(false);
  // …y con `Esc`, que `<details>` tampoco trae de serie (#237 [QA]).
  await act(async () => { (menu as HTMLDetailsElement).open = true; });
  await act(async () => { menu.querySelector('summary')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect((menu as HTMLDetailsElement).open).toBe(false);
});
it('el pie lleva errores, avisos, escenario y semilla heredada del escenario activo', async () => {
  const pie = container.querySelector('.estado')!;
  expect(pie.textContent).toContain(T.app.errores(0));
  expect(pie.textContent).toContain(T.app.avisos(0));
  expect(pie.textContent).toContain(T.app.escenario);
  expect(pie.textContent).toContain('AS-IS');
  expect(pie.textContent).toContain(T.app.semilla('42'));
  // The scenario is picked in «Scenario ▾» (Lote M), not in a `<select>`.
  await abrirEscenarios();
  await act(async () => { filaRail('TO-BE 3 cashiers').click(); });
  expect(pie.textContent).toContain('TO-BE 3 cashiers');
  expect(pie.textContent).toContain(T.app.semilla('42'));
});

/** El setter nativo + el evento `input` es lo que React traduce a `onChange`. */
function teclear(campo: HTMLInputElement, texto: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(campo, texto);
    campo.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** A row of «Scenario ▾» (Lote M, the rail before), by the scenario's name; open it first. */
const filaRail = (nombre: string): HTMLButtonElement =>
  [...container.querySelectorAll<HTMLButtonElement>('.c5-escenario-fila')].find((b) => b.querySelector('.c5-escenario-nombre')!.firstChild!.textContent === nombre)!;
/** Opens «Scenario ▾» when it is closed. */
async function abrirEscenarios(): Promise<void> {
  const boton = container.querySelector<HTMLButtonElement>('.c5-escenario-boton')!;
  if (boton.getAttribute('aria-expanded') !== 'true') await act(async () => boton.click());
}

const figuras = (): HTMLButtonElement[] => [...container.querySelectorAll<HTMLButtonElement>('.paleta .figura')];

it('la paleta inserta una tarea de usuario con el teclado, filtra la lista y se compacta', async () => {
  // The palette is Model's only since design 2a: in Simulate its column is the scenario rail.
  await click(T.app.modos.modelar);
  const tarea = figuras().find((b) => b.title === T.paleta.figuras.tareaUsuario);
  expect(tarea).toBeDefined();
  // `Enter` sobre un ítem es la activación por defecto del `<button>`; jsdom no la ejecuta
  // (no implementa el comportamiento de activación del teclado), así que se comprueba que el
  // ítem es un botón nativo enfocable —que es lo que da ese `Enter`— y se activa.
  await act(async () => { tarea!.focus(); });
  expect(document.activeElement).toBe(tarea);
  await act(async () => { tarea!.click(); });
  expect(mocks.fabricar).toHaveBeenCalledWith({ type: 'bpmn:UserTask', eventDefinitionType: undefined, isExpanded: undefined });
  // Centro del viewbox de arriba, y colgada de la raíz visible.
  expect(mocks.crearFigura).toHaveBeenCalledWith({ type: 'bpmn:UserTask', eventDefinitionType: undefined, isExpanded: undefined, id: 'Figura_nueva' }, { x: 500, y: 250 }, 'raiz');
  expect(mocks.editarNombre).toHaveBeenCalledOnce();

  // El filtro deja solo las coincidencias, sin mayúsculas, y se lleva los grupos vacíos. Que
  // tampoco mire los acentos se prueba en `Paleta.test.ts`, donde el catálogo sí los tiene.
  const filtro = container.querySelector<HTMLInputElement>('.paleta input[type="search"]')!;
  teclear(filtro, 'annotation');
  expect(figuras().map((b) => b.title)).toEqual([T.paleta.figuras.anotacion]);
  expect([...container.querySelectorAll('.paleta summary')].map((s) => s.textContent)).toEqual([T.paleta.grupos.artefactos]);
  teclear(filtro, '');
  expect(figuras().length).toBeGreaterThan(15);

  // Modo compacto: se va el campo de filtro y los nombres, pero cada ítem conserva su tooltip.
  await act(async () => { porEtiqueta(T.paleta.modoCompacto).click(); });
  expect(container.querySelector('.paleta.compacta')).not.toBeNull();
  expect(container.querySelector('.paleta input[type="search"]')).toBeNull();
  expect(figuras().find((b) => b.title === T.paleta.figuras.tareaUsuario)).toBeDefined();
  expect(localStorage.getItem('lila.paleta')).toBe('compacta');
});

// #447: Settings → General → «Advanced» brings the BPMN ids back; off by default, remembered.
it('the «Advanced» switch is off by default, persists as lila.avanzado and survives a remount (#447)', async () => {
  const general = container.querySelector('#ajustes-panel-general')!;
  const casilla = (): HTMLInputElement =>
    [...container.querySelectorAll<HTMLInputElement>('#ajustes-panel-general .interruptor input[type="checkbox"]')]
      .find((c) => c.closest('.fila')?.textContent?.includes(T.ajustes.avanzado))!;
  expect(general.textContent).toContain(T.ajustes.avanzadoAyuda);
  expect(casilla().checked).toBe(false);
  expect(localStorage.getItem('lila.avanzado')).toBeNull();

  await act(async () => casilla().click());
  expect(casilla().checked).toBe(true);
  expect(localStorage.getItem('lila.avanzado')).toBe('1');
  // The bottleneck line is one of the places the id returns to.
  mocks.worker.mockResolvedValue(conCuello('Task_Preparar'));
  await ejecutarTrasReparse();
  await click(T.app.modos.simular);
  expect(container.querySelector('.simulacion > p.vacio')?.textContent).toBe(`${T.c5.resultados.cuellos}: ${T.app.nombreDeCuello('Prepare food', 'Task_Preparar')}`);

  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  expect(casilla().checked).toBe(true);

  await act(async () => casilla().click());
  expect(localStorage.getItem('lila.avanzado')).toBeNull();
});

// --- «Scenario ▾» (Lote M; the Simulate rail of design 2a before) and the right panel ---

it('in Simulate «Scenario ▾» sits over the canvas with no left column; a row picks the scenario and clears the result', async () => {
  expect(container.querySelector('.c5-subbarra .c5-escenario-boton')).not.toBeNull();
  expect(container.querySelector('.paleta')).toBeNull();
  expect(container.querySelector('.divisor-izquierdo')).toBeNull();
  mocks.worker.mockResolvedValue(conCuello('Task_Preparar'));
  await ejecutarTrasReparse();
  expect(ultimoOverlay()[0]).not.toBeNull();
  await click(T.app.modos.simular);
  await abrirEscenarios();
  expect(filaRail('AS-IS').querySelector('.c5-escenario-sub')!.textContent).toContain(T.c5.escenario.simulado);
  expect(filaRail('TO-BE 3 cashiers').querySelector('.c5-escenario-sub')!.textContent).toContain(T.c5.escenario.sinSimular);
  await act(async () => { filaRail('TO-BE 3 cashiers').click(); });
  // Picking closes the dropdown and gives the focus back to its button.
  expect(container.querySelector('.c5-escenario-menu')).toBeNull();
  expect(document.activeElement).toBe(container.querySelector('.c5-escenario-boton'));
  expect(container.querySelector('.c5-escenario-boton')!.textContent).toContain('TO-BE 3 cashiers');
  await abrirEscenarios();
  expect(filaRail('TO-BE 3 cashiers').getAttribute('aria-current')).toBe('true');
  expect(filaRail('AS-IS').hasAttribute('aria-current')).toBe(false);
  expect(ultimoOverlay()[0]).toBeNull();
  // Esc closes it too.
  await act(async () => { container.querySelector('.c5-escenario-menu')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(container.querySelector('.c5-escenario-menu')).toBeNull();
  // Back in Model the palette returns, and «Scenario ▾» goes.
  await click(T.app.modos.modelar);
  expect(container.querySelector('.paleta')).not.toBeNull();
  expect(container.querySelector('.c5-escenario-boton')).toBeNull();
});

it('the visible Duplicate next to «Scenario ▾» is one click and opens the copy\'s name to edit (step 7)', async () => {
  const boton = container.querySelector<HTMLButtonElement>('.c5-subbarra .c5-duplicar')!;
  expect(boton.textContent).toContain(T.c5.escenario.duplicar);
  await act(async () => boton.click());
  const campo = container.querySelector<HTMLInputElement>('.c5-escenario-campo')!;
  expect(campo.value).toBe('AS-IS (copy)');
  expect(document.activeElement).toBe(campo);
  expect(container.querySelector('.c5-escenario-boton')!.textContent).toContain('AS-IS (copy)');
});

it('Duplicate twice numbers the copies, and the copy can be renamed right away (#397, #581)', async () => {
  const duplicar = async (): Promise<void> => {
    await abrirEscenarios();
    await act(async () => { [...container.querySelectorAll<HTMLButtonElement>('.c5-escenario-acciones button')].find((b) => b.textContent === T.c5.escenario.duplicar)!.click(); });
  };
  await duplicar();
  // The copy's name is ready to edit: type TO-BE and Enter.
  const campo = container.querySelector<HTMLInputElement>('.c5-escenario-campo')!;
  expect(campo.value).toBe('AS-IS (copy)');
  expect(document.activeElement).toBe(campo);
  teclear(campo, 'TO-BE');
  await act(async () => { campo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(container.querySelector('.c5-escenario-boton')!.textContent).toContain('TO-BE');
  expect(mocks.escenarios['as-is (copy).scenario.json']).toMatchObject({ name: 'TO-BE', extends: 'as-is.scenario.json' });
  // A second copy of AS-IS does not overwrite the first.
  await abrirEscenarios();
  await act(async () => { filaRail('AS-IS').click(); });
  await duplicar();
  await act(async () => { container.querySelector('.c5-escenario-campo')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await abrirEscenarios();
  expect(filaRail('TO-BE')).toBeDefined();
  expect(filaRail('AS-IS (copy 2)').getAttribute('aria-current')).toBe('true');
});

it('the divider resizes the right panel between 300 and 520 px and remembers it', async () => {
  const app = container.querySelector<HTMLElement>('.app')!;
  const divisor = container.querySelector<HTMLElement>('.divisor[role="separator"]')!;
  const ancho = () => app.style.getPropertyValue('--panel-ancho');
  const puntero = (tipo: string, clientX: number, button = 0) => act(async () => {
    divisor.dispatchEvent(new MouseEvent(tipo, { bubbles: true, clientX, button }));
  });
  expect(ancho()).toBe('320px');
  // Only the primary button drags.
  await puntero('pointerdown', 1000, 2); await puntero('pointermove', 900);
  expect(ancho()).toBe('320px');
  // Dragging left widens the panel: it grows from the right edge.
  await puntero('pointerdown', 1000); await puntero('pointermove', 900);
  expect(ancho()).toBe('420px');
  await puntero('pointermove', 100);
  expect(ancho()).toBe('520px');
  await puntero('pointermove', 1500);
  expect(ancho()).toBe('300px');
  await puntero('pointermove', 880); await puntero('pointerup', 880);
  expect(ancho()).toBe('440px');
  expect(localStorage.getItem('lila.panelAncho')).toBe('440');
  expect(container.querySelector('.panel.ancho')).not.toBeNull();
  // Moving without a pointerdown does nothing.
  await puntero('pointermove', 0);
  expect(ancho()).toBe('440px');
  // ARIA splitter convention: the arrow moves the divider, so ArrowLeft widens the panel.
  await act(async () => { divisor.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
  expect(ancho()).toBe('456px');
  expect(localStorage.getItem('lila.panelAncho')).toBe('456');
  await act(async () => { divisor.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
  expect(ancho()).toBe('440px');
  // A cancelled pointer ends the drag where the last move left it, and saves that.
  await puntero('pointerdown', 1000); await puntero('pointermove', 1040); await puntero('pointercancel', 0);
  expect(ancho()).toBe('400px');
  expect(localStorage.getItem('lila.panelAncho')).toBe('400');
  await puntero('pointermove', 0);
  expect(ancho()).toBe('400px');
});

it('the divider stays below the File menu (QA of #390)', () => {
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'app.css'), 'utf8');
  const zIndex = (selector: string) => Number(new RegExp(`^${selector.replace(/[.>]/g, '\\$&')} \\{[^}]*z-index: (\\d+)`, 'm').exec(css)![1]);
  expect(zIndex('.divisor')).toBeLessThan(zIndex('.menu-archivo > div'));
});

it('the panel width saved in the browser is restored, clamped', async () => {
  await act(async () => root.unmount());
  localStorage.setItem('lila.panelAncho', '9999');
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  expect(container.querySelector<HTMLElement>('.app')!.style.getPropertyValue('--panel-ancho')).toBe('520px');
  // Blank means never saved: the 320 default, not 0 clamped to 300.
  await act(async () => root.unmount());
  localStorage.setItem('lila.panelAncho', '  ');
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  expect(container.querySelector<HTMLElement>('.app')!.style.getPropertyValue('--panel-ancho')).toBe('320px');
});

// --- Hideable panels (#412) and the resizable left column (#406) ---

type RegionT = keyof typeof T.app.regiones;
const appEl = () => container.querySelector<HTMLElement>('.app')!;
const conClase = (clase: string) => appEl().classList.contains(clase);
const toggleDe = (r: RegionT) => container.querySelector<HTMLButtonElement>(`.vista-grupo [data-region="${r}"]`)!;
const itemVista = (r: RegionT) => container.querySelector<HTMLButtonElement>(`.menu-vista > div > [data-region="${r}"]`)!;
/** A keydown on `destino`; returns whether the app took it (`preventDefault`). */
async function pulsar(destino: EventTarget, init: KeyboardEventInit): Promise<boolean> {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  await act(async () => { destino.dispatchEvent(e); });
  return e.defaultPrevented;
}
const svgLienzo = () => container.querySelector<SVGElement>('.djs-container > svg')!;

it('each panel toggle hides its region with a class, keeps it mounted and flips aria-pressed (#412)', async () => {
  // The left column is Model's only since Lote M (the palette).
  await click(T.app.modos.modelar);
  const casos: [RegionT, string, string][] = [
    ['izquierda', 'sin-izquierda', '.paleta'],
    ['derecha', 'sin-panel', 'aside.panel'],
    ['diagramas', 'sin-diagramas', 'nav.diagramas'],
    ['estado', 'sin-estado', 'footer.estado'],
  ];
  for (const [r, clase, selector] of casos) {
    const boton = toggleDe(r);
    expect(boton.getAttribute('aria-pressed')).toBe('true');
    expect(boton.getAttribute('aria-controls')).toBe(container.querySelector(selector)!.id);
    expect(itemVista(r).getAttribute('aria-pressed')).toBe('true');
    expect(itemVista(r).textContent).toContain(T.app.regiones[r]);
    await act(async () => boton.click());
    expect(conClase(clase)).toBe(true);
    expect(boton.getAttribute('aria-pressed')).toBe('false');
    expect(itemVista(r).getAttribute('aria-pressed')).toBe('false');
    // Still mounted: its state survives, only the CSS hides it.
    expect(container.querySelector(selector)).not.toBeNull();
    // The «View» menu item is the same switch.
    await act(async () => itemVista(r).click());
    expect(conClase(clase)).toBe(false);
    expect(boton.getAttribute('aria-pressed')).toBe('true');
  }
});

it('hiding the region that holds the focus hands it to the toggle (#412)', async () => {
  await click(T.app.modos.modelar);
  const fila = container.querySelector<HTMLInputElement>('.paleta input[type="search"]')!;
  await act(async () => { fila.focus(); });
  await act(async () => toggleDe('izquierda').click());
  // jsdom has no layout, so the group counts as off screen and the «View» menu gets it.
  expect(document.activeElement).toBe(container.querySelector('.menu-vista > summary'));
});

it('panel visibility is remembered per mode in lila.paneles and restored, invalid JSON shows all (#412)', async () => {
  await act(async () => toggleDe('derecha').click());
  expect(conClase('sin-panel')).toBe(true);
  await click(T.app.modos.modelar);
  expect(conClase('sin-panel')).toBe(false);
  await act(async () => toggleDe('estado').click());
  await click(T.app.modos.simular);
  expect(conClase('sin-panel')).toBe(true);
  expect(conClase('sin-estado')).toBe(false);
  const guardado = JSON.parse(localStorage.getItem('lila.paneles')!) as Record<string, Record<string, boolean>>;
  // The whole map, every mode.
  expect(Object.keys(guardado)).toEqual(['modelar', 'simular', 'resultados']);
  expect(guardado['simular']).toEqual({ izquierda: true, derecha: false, diagramas: true, estado: true, dock: true });
  expect(guardado['modelar']).toEqual({ izquierda: true, derecha: true, diagramas: true, estado: false, dock: true });

  await remontar();
  expect(conClase('sin-estado')).toBe(true);
  expect(conClase('sin-panel')).toBe(false);
  await click(T.app.modos.simular);
  expect(conClase('sin-panel')).toBe(true);
  // Mounting does not write over what was saved.
  expect(JSON.parse(localStorage.getItem('lila.paneles')!)).toEqual(guardado);

  localStorage.setItem('lila.paneles', '{not json');
  await remontar();
  await click(T.app.modos.simular);
  expect([...appEl().classList].filter((c) => c.startsWith('sin-'))).toEqual([]);
});

it('with the desktop bridge the panel map and the left widths go through Ajustes, not localStorage (#406, #412)', async () => {
  const escrito: Record<string, unknown>[] = [];
  vi.stubGlobal('lila', {
    pendingOpenPath: async () => null, onOpenPath: () => () => {}, onMenu: () => () => {},
    readSettings: async () => ({ paneles: { simular: { derecha: false }, raro: { estado: false }, comparar: { estado: false } }, paletaAncho: 300, railAncho: 9999 }),
    writeSettings: async (a: Record<string, unknown>) => { escrito.push(a); },
  });
  await remontar();
  expect(appEl().style.getPropertyValue('--paleta-ancho')).toBe('300px');
  // The rail is gone (Lote M): its saved width is read and ignored.
  expect(appEl().style.getPropertyValue('--rail-ancho')).toBe('');
  await click(T.app.modos.simular);
  expect(conClase('sin-panel')).toBe(true);
  await act(async () => toggleDe('estado').click());
  const paneles = escrito.filter((a) => 'paneles' in a).at(-1)!['paneles'] as Record<string, Record<string, boolean>>;
  // Always the full map (the bridge merges shallowly), sanitised to the known modes.
  expect(Object.keys(paneles)).toEqual(['modelar', 'simular', 'resultados']);
  expect(paneles['simular']).toEqual({ izquierda: true, derecha: false, diagramas: true, estado: false, dock: true });
  expect(localStorage.getItem('lila.paneles')).toBeNull();
});

/** A ⌘/Ctrl key (jsdom is not a Mac: the labels read `Ctrl+…`, and both modifiers match). */
const mod = (key: string, extra: KeyboardEventInit = {}): KeyboardEventInit => ({ key, metaKey: true, ...extra });

it('⌘⇧L/P/D/B toggle the four regions, from the page and from the canvas (#413)', async () => {
  await click(T.app.modos.modelar);
  const casos: [string, string][] = [['L', 'sin-izquierda'], ['P', 'sin-panel'], ['D', 'sin-diagramas'], ['B', 'sin-estado']];
  for (const [key, clase] of casos) {
    expect(await pulsar(document.body, mod(key, { shiftKey: true })), key).toBe(true);
    expect(conClase(clase), key).toBe(true);
    expect(await pulsar(svgLienzo(), { key, ctrlKey: true, shiftKey: true }), key).toBe(true);
    expect(conClase(clase), key).toBe(false);
  }
  // Without Shift, ⌘D / ⌘B are not ours (⌘P prints since #451).
  expect(await pulsar(document.body, mod('d'))).toBe(false);
  expect(await pulsar(document.body, mod('b'))).toBe(false);
});

it('on the web ⌘1…⌘6 / Ctrl+1…6 stay the browser\'s: no mode change, nothing prevented (#413)', async () => {
  expect(container.querySelector('.modo.activo')!.textContent).toBe(T.app.modos.simular);
  expect(await pulsar(document.body, { key: '1', code: 'Digit1', ctrlKey: true })).toBe(false);
  expect(await pulsar(svgLienzo(), mod('3', { code: 'Digit3' }))).toBe(false);
  expect(container.querySelector('.modo.activo')!.textContent).toBe(T.app.modos.simular);
});

it('Tab on the canvas no longer toggles anything: it moves the focus again (#413, was #412)', async () => {
  expect(await pulsar(svgLienzo(), { key: 'Tab' })).toBe(false);
  expect(await pulsar(svgLienzo(), { key: 'Tab', shiftKey: true })).toBe(false);
  expect([...appEl().classList].filter((c) => c.startsWith('sin-'))).toEqual([]);
});

it('F2 renames the one selected element, not from a field and not with several selected (#413)', async () => {
  mocks.seleccionados = [{ id: 'Task_1' }];
  expect(await pulsar(svgLienzo(), { key: 'F2' })).toBe(true);
  expect(mocks.editarNombre).toHaveBeenCalledExactlyOnceWith({ id: 'Task_1' });
  await pulsar(selectIdioma(), { key: 'F2' });
  await pulsar(container.querySelector('.djs-direct-editing-parent')!, { key: 'F2' });
  mocks.seleccionados = [{ id: 'Task_1' }, { id: 'Task_2' }];
  await pulsar(svgLienzo(), { key: 'F2' });
  expect(mocks.editarNombre).toHaveBeenCalledOnce();
});

it('⌘↩ runs the simulation, not while Settings is open; Esc cancels only a run in flight (#413)', async () => {
  expect(await pulsar(document.body, { key: 'Escape' })).toBe(false);
  const dialog = container.querySelector<HTMLDialogElement>('dialog.ajustes')!;
  await act(async () => dialog.showModal());
  await pulsar(document.body, mod('Enter'));
  expect(mocks.gate).not.toHaveBeenCalled();
  await act(async () => dialog.close());

  mocks.worker.mockReturnValueOnce(new Promise(() => {}));
  expect(await pulsar(svgLienzo(), mod('Enter'))).toBe(true);
  await act(async () => {});
  expect(mocks.worker).toHaveBeenCalledOnce();
  const { signal } = mocks.worker.mock.calls[0]![2] as { signal: AbortSignal };
  // A second ⌘↩ while it runs does not restart it: the Run button is not there either.
  await pulsar(document.body, mod('Enter'));
  expect(signal.aborted).toBe(false);
  // Esc typed in a field is typing, not a cancel.
  await pulsar(selectIdioma(), { key: 'Escape' });
  expect(signal.aborted).toBe(false);
  expect(await pulsar(document.body, { key: 'Escape' })).toBe(true);
  expect(signal.aborted).toBe(true);
  expect(container.querySelector('.boton.cancelar')).toBeNull();
});

it('⌘P prints the diagram alone on paper, from the page or the canvas; not while Settings is open (#451)', async () => {
  mocks.exportarSvg.mockResolvedValue('<svg/>');
  expect(await pulsar(svgLienzo(), mod('p'))).toBe(true);
  await act(async () => {});
  expect(mocks.exportarSvg).toHaveBeenCalledExactlyOnceWith({ papel: true });
  expect(mocks.imprimir).toHaveBeenCalledExactlyOnceWith('<svg/>', T.app.proyectoDemo);
  const dialog = container.querySelector<HTMLDialogElement>('dialog.ajustes')!;
  await act(async () => dialog.showModal());
  await pulsar(document.body, mod('p'));
  await act(async () => {});
  expect(mocks.exportarSvg).toHaveBeenCalledOnce();
  await act(async () => dialog.close());
});

it('the web File menu downloads the SVG in the theme\'s colours and the PNG on paper (#451)', async () => {
  mocks.exportarSvg.mockImplementation(async ({ papel }: { papel: boolean }) => (papel ? '<svg id="papel"/>' : '<svg id="tema"/>'));
  const png = new Blob(['png'], { type: 'image/png' });
  mocks.aPng.mockResolvedValue(png);
  await act(async () => ejecutarArchivo(T.app.exportarSvg));
  const [svg, nombreSvg] = mocks.descargar.mock.calls[0]! as [Blob, string];
  expect([await svg.text(), svg.type, nombreSvg]).toEqual(['<svg id="tema"/>', 'image/svg+xml', `${T.app.proyectoDemo}.svg`]);
  await act(async () => ejecutarArchivo(T.app.exportarPng));
  expect(mocks.aPng).toHaveBeenCalledExactlyOnceWith('<svg id="papel"/>');
  expect(mocks.descargar).toHaveBeenLastCalledWith(png, `${T.app.proyectoDemo}.png`);
  // «Print / Save as PDF» is the print dialog on the web.
  await act(async () => ejecutarArchivo(T.app.imprimirPdf));
  expect(mocks.imprimir).toHaveBeenCalledExactlyOnceWith('<svg id="papel"/>', T.app.proyectoDemo);
});

it('the web File menu downloads the process document as <project>.docx and <project>.html (#454)', async () => {
  mocks.exportarSvg.mockResolvedValue('<svg id="papel"/>');
  mocks.aPng.mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
  await act(async () => ejecutarArchivo(T.app.exportarDocx));
  await vi.waitFor(() => expect(mocks.descargar).toHaveBeenCalledOnce());
  const [docx, nombreDocx] = mocks.descargar.mock.calls[0]! as [Blob, string];
  expect([docx.type, nombreDocx]).toEqual(['application/vnd.openxmlformats-officedocument.wordprocessingml.document', `${T.app.proyectoDemo}.docx`]);
  // A zip: the local file header signature.
  expect((await docx.text()).slice(0, 2)).toBe('PK');
  // The diagram is the paper PNG of #451, never the theme's colours.
  expect(mocks.exportarSvg).toHaveBeenCalledWith({ papel: true });
  expect(mocks.aPng).toHaveBeenCalledWith('<svg id="papel"/>');
  await act(async () => ejecutarArchivo(T.app.exportarHtml));
  await vi.waitFor(() => expect(mocks.descargar).toHaveBeenCalledTimes(2));
  const [html, nombreHtml] = mocks.descargar.mock.calls[1]! as [Blob, string];
  expect([html.type, nombreHtml]).toEqual(['text/html', `${T.app.proyectoDemo}.html`]);
  const texto = await html.text();
  expect(texto).toContain(`<h1>${T.app.proyectoDemo}</h1>`);
  expect(texto).toContain('<h3>Preparar alimento</h3>');
});

it('⌘0 fits and ⌘+/⌘− zoom once: the canvas never sees the key (#413)', async () => {
  const lienzoVe = vi.fn();
  svgLienzo().addEventListener('keydown', lienzoVe);
  expect(await pulsar(svgLienzo(), mod('0'))).toBe(true);
  expect(mocks.ajustar).toHaveBeenCalledOnce();
  await pulsar(svgLienzo(), mod('+', { shiftKey: true }));
  await pulsar(svgLienzo(), mod('-'));
  expect(mocks.zoom.mock.calls).toEqual([[1.2], [1 / 1.2]]);
  expect(lienzoVe).not.toHaveBeenCalled();
  // bpmn-js's own keys (⌘Z, ⌘A…) are left alone.
  expect(await pulsar(svgLienzo(), mod('z'))).toBe(false);
  expect(lienzoVe).toHaveBeenCalledOnce();
});

it('a held shortcut runs once and every repeat stays swallowed; zoom repeats (QA of #436, M1)', async () => {
  expect(await pulsar(document.body, mod('s'))).toBe(true);
  for (let i = 0; i < 3; i += 1) expect(await pulsar(document.body, mod('s', { repeat: true })), `repeat ${i}`).toBe(true);
  expect(session.saveProject).toHaveBeenCalledOnce();
  expect(await pulsar(document.body, mod('B', { shiftKey: true }))).toBe(true);
  expect(await pulsar(document.body, mod('B', { shiftKey: true, repeat: true }))).toBe(true);
  expect(conClase('sin-estado')).toBe(true);
  await pulsar(svgLienzo(), mod('+'));
  expect(await pulsar(svgLienzo(), mod('+', { repeat: true }))).toBe(true);
  expect(mocks.zoom).toHaveBeenCalledTimes(2);
});

it('Esc that closes an open bar dropdown does not cancel the run (QA of #436, M2)', async () => {
  mocks.worker.mockReturnValueOnce(new Promise(() => {}));
  await pulsar(document.body, mod('Enter'));
  await act(async () => {});
  const { signal } = mocks.worker.mock.calls[0]![2] as { signal: AbortSignal };
  const menu = container.querySelector<HTMLDetailsElement>('.menu-vista')!;
  menu.open = true;
  await pulsar(menu.querySelector('summary')!, { key: 'Escape' });
  expect(menu.open).toBe(false);
  expect(signal.aborted).toBe(false);
  // With the dropdown closed, Esc cancels again.
  await pulsar(document.body, { key: 'Escape' });
  expect(signal.aborted).toBe(true);
});

it('Results keeps the canvas and its keys; comparing hides it and they go back to the browser (QA of #436, S1, Lote M)', async () => {
  await click(T.app.modos.resultados);
  expect(await pulsar(document.body, mod('0'))).toBe(true);
  expect(mocks.ajustar).toHaveBeenCalledOnce();
  await compararCon('TO-BE 3 cashiers');
  expect(container.querySelector('[data-mock="comparar"]')!.textContent).toBe('AS-IS vs TO-BE 3 cashiers');
  expect((container.querySelector('.zona-modelo') as HTMLElement).style.visibility).toBe('hidden');
  expect(await pulsar(document.body, mod('0'))).toBe(false);
  expect(await pulsar(document.body, mod('+'))).toBe(false);
  expect(mocks.ajustar).toHaveBeenCalledOnce();
  expect(mocks.zoom).not.toHaveBeenCalled();
});

/** «Compare with…» in Results, picking `nombre`; waits for the runs it starts. */
async function compararCon(nombre: string): Promise<void> {
  await act(async () => container.querySelector<HTMLButtonElement>('.c5-comparar-con .c5-comparar-boton')!.click());
  const fila = [...container.querySelectorAll<HTMLButtonElement>('.c5-comparar-lista .c5-escenario-fila')].find((b) => b.querySelector('.c5-escenario-nombre')!.textContent === nombre)!;
  await act(async () => fila.click());
  // Each missing side is simulated in turn (the reparse first: 150 ms).
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((listo) => { setTimeout(listo, 200); }); });
}

it('tooltips carry the key from the map; the browser-kept ones stay quiet on the web (#413)', async () => {
  const titulo = (texto: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === texto)!.title;
  const tecla = (id: AtajoId) => `(${etiqueta(atajoPorId(id), false)})`;
  expect(titulo(T.app.guardar)).toContain(tecla('guardar'));
  expect(titulo(T.app.guardarComo)).toContain(tecla('guardarComo'));
  expect(container.querySelector<HTMLButtonElement>('.boton.ejecutar')!.title).toContain(tecla('ejecutar'));
  for (const r of ['izquierda', 'derecha', 'diagramas', 'estado'] as const) {
    expect(toggleDe(r).title, r).toContain(tecla(r));
    expect(itemVista(r).title, r).toContain(tecla(r));
  }
  expect(titulo(T.app.nuevo)).toBe(T.app.tituloNuevo);
  expect(porEtiqueta(T.app.ajustes).title).toBe(T.app.ajustes);
});

it('F6 goes to the modes and Shift+F6 to the right panel or its toggle, the way out of the canvas (#412)', async () => {
  expect(await pulsar(svgLienzo(), { key: 'F6' })).toBe(true);
  expect(document.activeElement).toBe(container.querySelector('.modos .modo'));
  await pulsar(svgLienzo(), { key: 'Tab' });
  await pulsar(svgLienzo(), { key: 'F6', shiftKey: true });
  expect(document.activeElement).toBe(container.querySelector('.menu-vista > summary'));
});

it('double-click and Enter on a divider hide and show its side without saving a width (#406, #412)', async () => {
  const derecho = container.querySelector<HTMLElement>('.divisor[role="separator"]')!;
  await act(async () => { derecho.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  expect(conClase('sin-panel')).toBe(true);
  // Hidden: arrows and drags do nothing.
  await pulsar(derecho, { key: 'ArrowLeft' });
  await act(async () => { derecho.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 1000, button: 0 })); });
  await act(async () => { derecho.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 900 })); });
  expect(appEl().style.getPropertyValue('--panel-ancho')).toBe('320px');
  await pulsar(derecho, { key: 'Enter' });
  expect(conClase('sin-panel')).toBe(false);
  expect(localStorage.getItem('lila.panelAncho')).toBeNull();

  // The left column is Model's palette (Lote M).
  await click(T.app.modos.modelar);
  const izquierdo = container.querySelector<HTMLElement>('.divisor-izquierdo[role="separator"]')!;
  expect(izquierdo.getAttribute('aria-label')).toBe(T.app.redimensionarIzquierda);
  await act(async () => { izquierdo.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  expect(conClase('sin-izquierda')).toBe(true);
  // The divider stays, so it can bring the column back.
  expect(container.querySelector('.divisor-izquierdo')).not.toBeNull();
  await pulsar(izquierdo, { key: 'ArrowRight' });
  expect(appEl().style.getPropertyValue('--paleta-ancho')).toBe('236px');
  await pulsar(izquierdo, { key: 'Enter' });
  expect(conClase('sin-izquierda')).toBe(false);
  expect(localStorage.getItem('lila.paletaAncho')).toBeNull();
  expect(JSON.parse(localStorage.getItem('lila.paneles')!)['modelar']['izquierda']).toBe(true);
});

it('the detached scenario window hides the right panel; its toggle peeks without saving, docking restores (#412)', async () => {
  const marco = document.createElement('iframe');
  document.body.append(marco);
  const hijo = marco.contentWindow!;
  vi.spyOn(hijo, 'close').mockImplementation(() => {});
  const abrir = vi.spyOn(window, 'open').mockReturnValue(hijo);
  try {
    await act(async () => porEtiqueta(T.app.escenarioAcoplado).click());
    expect(conClase('sin-panel')).toBe(true);
    expect(toggleDe('derecha').getAttribute('aria-pressed')).toBe('false');
    await act(async () => toggleDe('derecha').click());
    expect(conClase('sin-panel')).toBe(false);
    expect(container.querySelector('aside')!.textContent).toContain(T.app.enVentanaAparte);
    expect(localStorage.getItem('lila.paneles')).toBeNull();
    await act(async () => toggleDe('derecha').click());
    expect(conClase('sin-panel')).toBe(true);
    // Model on the Properties tab: the window is not what the panel shows, so it is not hidden.
    await click(T.app.modos.modelar);
    expect(conClase('sin-panel')).toBe(true);
    await click(T.app.pestanas.propiedades);
    expect(conClase('sin-panel')).toBe(false);
    await click(T.app.pestanas.simulacion);
    expect(conClase('sin-panel')).toBe(true);

    const acoplar = [...hijo.document.querySelectorAll('button')].find((b) => b.textContent === T.app.acoplar)!;
    await act(async () => {
      acoplar.dispatchEvent(new (hijo as unknown as typeof globalThis).MouseEvent('click', { bubbles: true }));
    });
    expect(conClase('sin-panel')).toBe(false);
    expect(localStorage.getItem('lila.paneles')).toBeNull();
  } finally {
    abrir.mockRestore();
    marco.remove();
  }
});

it('a hidden status bar comes back for an error, while its toggle keeps the saved choice (#412, QA of #429)', async () => {
  await act(async () => toggleDe('estado').click());
  expect(conClase('sin-estado')).toBe(true);
  const abrir = vi.spyOn(window, 'open').mockReturnValue(null);
  try {
    await act(async () => porEtiqueta(T.app.escenarioAcoplado).click());
    expect(conClase('sin-estado')).toBe(false);
    expect(container.querySelector('footer.estado [role="alert"]')!.textContent).toBe(T.app.ventanaBloqueada);
    // The toggle shows the preference (hidden), and says why the bar is there anyway.
    expect(toggleDe('estado').getAttribute('aria-pressed')).toBe('false');
    expect(toggleDe('estado').title).toBe(`${T.app.tituloEstadoForzado} (${etiqueta(atajoPorId('estado'), false)})`);
    // Pressing it is not dead: it records «shown»…
    await act(async () => toggleDe('estado').click());
    expect(toggleDe('estado').getAttribute('aria-pressed')).toBe('true');
    expect(JSON.parse(localStorage.getItem('lila.paneles')!)['simular']['estado']).toBe(true);
    // …and «hidden» again, which applies as soon as the error goes.
    await act(async () => toggleDe('estado').click());
    expect(JSON.parse(localStorage.getItem('lila.paneles')!)['simular']['estado']).toBe(false);
    expect(conClase('sin-estado')).toBe(false);
  } finally {
    abrir.mockRestore();
  }
});

it('import warnings do not pin the status bar: they are not errors (QA of #429)', async () => {
  await act(async () => toggleDe('estado').click());
  await act(async () => { mocks.publicarEstado({ zoom: 1, elementos: 3, avisos: 2, perdidas: [], refsRotas: [], error: null }); });
  expect(container.querySelector('footer.estado')!.textContent).toContain(T.app.avisosAlImportar(2));
  expect(conClase('sin-estado')).toBe(true);
  expect(toggleDe('estado').title).toBe(`${T.app.tituloRegiones.estado} (${etiqueta(atajoPorId('estado'), false)})`);
});

it('Escape in the View menu closes it and gives the focus back to its button (QA of #429)', async () => {
  const menu = container.querySelector<HTMLDetailsElement>('.menu-vista')!;
  expect(menu.querySelector('[role="menu"], [role="menuitemcheckbox"]')).toBeNull();
  menu.open = true;
  await act(async () => { itemVista('diagramas').focus(); });
  await pulsar(itemVista('diagramas'), { key: 'Escape' });
  expect(menu.open).toBe(false);
  expect(document.activeElement).toBe(menu.querySelector('summary'));
});

it('the View menu closes on a click outside and the File and View menus close each other (QA of #433)', async () => {
  const vista = container.querySelector<HTMLDetailsElement>('.menu-vista')!;
  const archivo = container.querySelector<HTMLDetailsElement>('.menu-archivo')!;
  const abrir = async (menu: HTMLDetailsElement) => {
    await act(async () => { menu.querySelector('summary')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
  await abrir(vista);
  expect(vista.open).toBe(true);
  await act(async () => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
  expect(vista.open).toBe(false);

  await abrir(vista);
  expect(vista.open).toBe(true);
  await abrir(archivo);
  expect(archivo.open).toBe(true);
  expect(vista.open).toBe(false);
  await abrir(vista);
  expect(vista.open).toBe(true);
  expect(archivo.open).toBe(false);
  // The late «closed» toggle of the other dropdown must not disarm this one (QA of #433, S1b):
  // let every queued `toggle` task run before clicking outside.
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  await act(async () => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
  expect(vista.open).toBe(false);
  await abrir(vista);
  // A click inside the open dropdown is not «outside».
  await act(async () => { itemVista('diagramas').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
  expect(vista.open).toBe(true);
});

it('the left divider sizes the palette in Model (180–360, compact below 114) (#406)', async () => {
  const izquierdo = () => container.querySelector<HTMLElement>('.divisor-izquierdo[role="separator"]')!;
  const puntero = (tipo: string, clientX: number) => act(async () => {
    izquierdo().dispatchEvent(new MouseEvent(tipo, { bubbles: true, clientX, button: 0 }));
  });
  const ancho = (v: string) => appEl().style.getPropertyValue(v);
  // Model: the palette.
  await click(T.app.modos.modelar);
  expect(ancho('--paleta-ancho')).toBe('236px');
  await puntero('pointerdown', 200); await puntero('pointermove', 500);
  expect(ancho('--paleta-ancho')).toBe('360px');
  await puntero('pointerup', 300);
  expect(ancho('--paleta-ancho')).toBe('336px');
  expect(localStorage.getItem('lila.paletaAncho')).toBe('336');
  // Below 114 px it snaps to the compact palette; the width is kept for later.
  await puntero('pointerdown', 300); await puntero('pointermove', 0); await puntero('pointerup', 0);
  expect(container.querySelector('.paleta.compacta')).not.toBeNull();
  expect(localStorage.getItem('lila.paleta')).toBe('compacta');
  expect(localStorage.getItem('lila.paletaAncho')).toBe('336');
  expect(izquierdo().getAttribute('aria-valuenow')).toBe('48');
  // ArrowRight from compact lands on 180, not compact; ArrowLeft at 180 goes back to compact.
  await pulsar(izquierdo(), { key: 'ArrowRight' });
  expect(container.querySelector('.paleta.compacta')).toBeNull();
  expect(ancho('--paleta-ancho')).toBe('180px');
  expect(localStorage.getItem('lila.paleta')).toBe('normal');
  expect(localStorage.getItem('lila.paletaAncho')).toBe('180');
  await pulsar(izquierdo(), { key: 'ArrowLeft' });
  expect(container.querySelector('.paleta.compacta')).not.toBeNull();
  // Dragging out of compact leaves at max(180, x).
  await puntero('pointerdown', 100); await puntero('pointermove', 200);
  expect(container.querySelector('.paleta.compacta')).toBeNull();
  expect(ancho('--paleta-ancho')).toBe('180px');
  await puntero('pointermove', 350); await puntero('pointerup', 350);
  expect(ancho('--paleta-ancho')).toBe('298px');
  expect(localStorage.getItem('lila.paletaAncho')).toBe('298');
  // The palette's own button still toggles it, under the same key.
  await act(async () => { porEtiqueta(T.paleta.modoCompacto).click(); });
  expect(localStorage.getItem('lila.paleta')).toBe('compacta');
});

it('saved left widths are clamped, blank means never saved; no left divider without a left column (#406)', async () => {
  localStorage.setItem('lila.paletaAncho', '9999');
  await remontar();
  expect(appEl().style.getPropertyValue('--paleta-ancho')).toBe('360px');
  for (const modo of [T.app.modos.simular, T.app.modos.resultados]) {
    await click(modo);
    expect(container.querySelector('.divisor-izquierdo')).toBeNull();
    expect(toggleDe('izquierda').disabled).toBe(true);
    expect(toggleDe('izquierda').getAttribute('aria-pressed')).toBe('false');
    // Nothing to toggle: ⌘⇧L does nothing.
    await pulsar(svgLienzo(), mod('L', { shiftKey: true }));
    expect(conClase('sin-izquierda')).toBe(false);
  }
});

// --- Pérdida al importar y al exportar (LILA-192 #214, LILA-193 #216) ---

const ESTADO_CON_PERDIDA = {
  zoom: 1, elementos: 12, avisos: 3, error: null,
  perdidas: ['unresolved reference <Flow_inexistente>'],
  refsRotas: ['Message_1373655174960', 'DS1373655174514'],
};
const dialogoPerdida = (): HTMLDialogElement | null => container.querySelector('.confirmar-perdida');
/** «Cancelar» existe también en la barra de simulación: los botones se buscan dentro del diálogo. */
function enDialogo(dialogo: HTMLDialogElement, etiqueta: string): HTMLButtonElement {
  const boton = [...dialogo.querySelectorAll('button')].find((b) => b.textContent === etiqueta);
  expect(boton, etiqueta).toBeDefined();
  return boton!;
}

it('la pérdida al importar se ve como error con los ids, y el resto sigue siendo el contador de avisos', async () => {
  await act(async () => { mocks.publicarEstado(ESTADO_CON_PERDIDA); });
  const pie = container.querySelector('.estado')!;
  const alerta = [...pie.querySelectorAll('[role="alert"]')].find((s) => s.classList.contains('error'))!;
  expect(alerta).toBeDefined();
  expect(alerta.textContent).toContain(T.app.perdidaAlExportar(3, ''));
  expect(alerta.textContent).toContain('Message_1373655174960');
  expect(alerta.textContent).toContain('DS1373655174514');
  expect(alerta.textContent).toContain('Flow_inexistente');
  // De los 3 avisos del import, 1 implicaba pérdida y ya se cuenta arriba: quedan 2.
  const aviso = [...pie.querySelectorAll('[role="alert"]')].find((s) => s.classList.contains('aviso'))!;
  expect(aviso.textContent).toContain(T.app.avisosAlImportar(2));
});

it('sin pérdida, exportar descarga directamente y no abre ningún diálogo', async () => {
  await click(T.app.exportarBpmn);
  expect(dialogoPerdida()).toBeNull();
  expect(session.putProcess).toHaveBeenCalledOnce();
});

it('con pérdida, exportar pide confirmación: cancelar no descarga y aceptar sí', async () => {
  await act(async () => { mocks.publicarEstado(ESTADO_CON_PERDIDA); });

  await click(T.app.exportarBpmn);
  const dialogo = dialogoPerdida()!;
  expect(dialogo).not.toBeNull();
  expect(dialogo.textContent).toContain(T.app.perdidaTitulo(3));
  expect([...dialogo.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
    'unresolved reference <Flow_inexistente>', 'Message_1373655174960', 'DS1373655174514',
  ]);
  expect(session.putProcess).not.toHaveBeenCalled();

  await act(async () => { [...dialogo.querySelectorAll('button')].find((b) => b.textContent === T.app.cancelar)!.click(); });
  expect(dialogoPerdida()).toBeNull();
  expect(session.putProcess).not.toHaveBeenCalled();

  await click(T.app.exportarBpmn);
  await act(async () => { [...dialogoPerdida()!.querySelectorAll('button')].find((b) => b.textContent === T.app.perdidaConfirmar(T.app.perdidaVerbo.exportar))!.click(); });
  expect(session.putProcess).toHaveBeenCalledOnce();
  expect(dialogoPerdida()).toBeNull();
});

it('sin pérdida, guardar escribe directamente y no abre ningún diálogo', async () => {
  await click(T.app.guardar);
  expect(dialogoPerdida()).toBeNull();
  expect(session.saveProject).toHaveBeenCalledOnce();
});

// QA de #258: guardar reescribe `model.bpmn` en disco, así que no puede aceptar la pérdida por
// el usuario. Pasa por el mismo diálogo que exportar, con el verbo de la acción que espera.
it('con pérdida, guardar pide la misma confirmación: cancelar no escribe nada y aceptar guarda una vez', async () => {
  await act(async () => { mocks.publicarEstado(ESTADO_CON_PERDIDA); });

  await click(T.app.guardar);
  const dialogo = dialogoPerdida()!;
  expect(dialogo).not.toBeNull();
  expect([...dialogo.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
    T.app.perdidaConfirmar(T.app.perdidaVerbo.guardar), T.app.cancelar,
  ]);
  expect(session.saveProject).not.toHaveBeenCalled();

  await act(async () => { enDialogo(dialogo, T.app.cancelar).click(); });
  expect(dialogoPerdida()).toBeNull();
  expect(session.saveProject).not.toHaveBeenCalled();

  // El atajo llega al mismo sitio que el botón: `guardar()` es el único camino al disco.
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true })); });
  expect(dialogoPerdida()).not.toBeNull();
  await act(async () => { enDialogo(dialogoPerdida()!, T.app.perdidaConfirmar(T.app.perdidaVerbo.guardar)).click(); });
  expect(session.saveProject).toHaveBeenCalledOnce();
  expect(dialogoPerdida()).toBeNull();
});

// QA de #258: el cierre de Electron pide guardar por `onSaveRequested` y espera un booleano. El
// diálogo se ve —la ventana sigue abierta—, y cancelar devuelve `false`, que `closeGuard` lee
// como «no se guardó» y le hace cancelar el cierre: nada se escribe y nada se queda colgado.
it.each([
  [T.app.cancelar, 'cancelled', 0],
  [T.app.perdidaConfirmar(T.app.perdidaVerbo.guardar), 'saved', 1],
] as const)('cerrar con pérdida espera el diálogo; «%s» devuelve %s al puente', async (accion, esperado, guardados) => {
  let pedirGuardado!: () => Promise<SaveOutcome>;
  await act(async () => root.unmount());
  const conCierre = { ...session, onSaveRequested: (cb: () => Promise<SaveOutcome>) => { pedirGuardado = cb; return () => {}; } } as unknown as ProjectSessionStore;
  root = createRoot(container);
  await act(async () => root.render(<App store={conCierre} />));
  await act(async () => { mocks.publicarEstado(ESTADO_CON_PERDIDA); });

  let resultado: SaveOutcome | 'pendiente' = 'pendiente';
  await act(async () => { void pedirGuardado().then((r) => { resultado = r; }); });
  expect(dialogoPerdida()).not.toBeNull();
  expect(resultado).toBe('pendiente');
  expect(session.saveProject).not.toHaveBeenCalled();

  await act(async () => { enDialogo(dialogoPerdida()!, accion).click(); });
  expect(resultado).toBe(esperado);
  expect(session.saveProject).toHaveBeenCalledTimes(guardados);
});

// QA de #258 (ronda 2): Escape dispara el `cancel` nativo del `<dialog>`; si no resolviera la
// espera, el cierre de Electron se quedaría 30 s colgado antes de cancelarse. Resuelve «cancelar».
it('Escape en el diálogo de pérdida resuelve la espera con «cancelar» y no escribe nada', async () => {
  let pedirGuardado!: () => Promise<SaveOutcome>;
  await act(async () => root.unmount());
  const conCierre = { ...session, onSaveRequested: (cb: () => Promise<SaveOutcome>) => { pedirGuardado = cb; return () => {}; } } as unknown as ProjectSessionStore;
  root = createRoot(container);
  await act(async () => root.render(<App store={conCierre} />));
  await act(async () => { mocks.publicarEstado(ESTADO_CON_PERDIDA); });

  let resultado: SaveOutcome | 'pendiente' = 'pendiente';
  await act(async () => { void pedirGuardado().then((r) => { resultado = r; }); });
  await act(async () => { dialogoPerdida()!.dispatchEvent(new Event('cancel', { cancelable: true })); });
  expect(resultado).toBe('cancelled');
  expect(dialogoPerdida()).toBeNull();
  expect(session.saveProject).not.toHaveBeenCalled();
});

// QA de #258 (ronda 2): el diálogo bloquea el ratón, pero no los atajos ni los aceleradores del
// menú nativo. Abrir o crear un proyecto mientras espera cambiaría el documento por debajo.
it('con el diálogo de pérdida abierto, Cmd+O y Cmd+N no tocan el proyecto', async () => {
  await act(async () => { mocks.publicarEstado(ESTADO_CON_PERDIDA); });
  await click(T.app.guardar);
  expect(dialogoPerdida()).not.toBeNull();

  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', metaKey: true })); });
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true })); });
  expect(session.openProject).not.toHaveBeenCalled();
  expect(dialogoPerdida()).not.toBeNull();

  // Contestado el diálogo, la puerta se abre otra vez.
  await act(async () => { enDialogo(dialogoPerdida()!, T.app.cancelar).click(); });
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', metaKey: true })); });
  expect(session.openProject).toHaveBeenCalledOnce();
});

// QA: con una sola referencia el texto va en singular, en el pie y en el diálogo.
it('el aviso de pérdida concuerda en singular', async () => {
  await act(async () => { mocks.publicarEstado({ zoom: 1, elementos: 4, avisos: 1, error: null, perdidas: [], refsRotas: ['Message_1'] }); });
  const pie = container.querySelector('.estado')!;
  expect(pie.textContent).toContain(T.app.perdidaAlExportar(1, 'Message_1'));
  expect(pie.textContent).toContain(T.app.avisosAlImportar(1));
  await click(T.app.exportarBpmn);
  expect(dialogoPerdida()!.querySelector('h2')!.textContent).toBe(T.app.perdidaTitulo(1));
});

it.each(['cancelled', 'failed'] as const)('close-time save distinguishes %s from a partial save', async (outcome) => {
  let requestSave!: () => Promise<SaveOutcome>;
  (session as unknown as { onSaveRequested: unknown }).onSaveRequested =
    (cb: () => Promise<SaveOutcome>) => { requestSave = cb; return () => {}; };
  await remontar();
  await act(async () => { mocks.changed(); });
  if (outcome === 'cancelled') vi.mocked(session.saveProject).mockResolvedValueOnce(null);
  else vi.mocked(session.saveProject).mockRejectedValueOnce(new Error('Disk write failed'));
  let result: SaveOutcome | undefined;
  await act(async () => { result = await requestSave(); });
  expect(result).toBe(outcome);
  expect(container.textContent).toContain(T.app.sinGuardar);
});

it('restores the saved browser project after the canvas becomes ready', async () => {
  const saved = proyecto('browser-project', 'Restored project');
  (session as unknown as { restoreSession: unknown }).restoreSession = vi.fn(() => saved);
  await remontar();
  expect(mocks.abrir).toHaveBeenCalledWith(saved.model.xml);
  expect(container.textContent).toContain('Restored project');
});

// Integration: the splash waits for the real shell's readiness callback, including StrictMode.
it('startup waits for the canvas and does not return after simulation', async () => {
  await act(async () => root.unmount());
  container.id = 'root'; container.setAttribute('inert', '');
  const splash = document.createElement('div'); splash.id = 'startup';
  splash.innerHTML = '<p id="startup-status"></p><a id="startup-reload" href=""></a>';
  document.body.append(splash); startStartup();
  mocks.retrasarLienzo = true;
  root = createRoot(container);
  try {
    await act(async () => root.render(<StrictMode><App store={session} /></StrictMode>));
    expect(document.getElementById('startup')).not.toBeNull();
    expect(container.hasAttribute('inert')).toBe(true);
    await act(async () => mocks.listo());
    expect(document.getElementById('startup')).toBeNull();
    expect(container.hasAttribute('inert')).toBe(false);
    await click(T.app.modos.simular); await click(T.app.ejecutar);
    expect(document.getElementById('startup')).toBeNull();
  } finally { finishStartup(); splash.remove(); container.removeAttribute('id'); }
});
it('an initial import error offers recovery on the startup screen', async () => {
  await act(async () => root.unmount());
  const splash = document.createElement('div'); splash.id = 'startup';
  splash.innerHTML = '<p id="startup-status"></p><a id="startup-reload" href=""></a>';
  document.body.append(splash); startStartup(); mocks.retrasarLienzo = true;
  root = createRoot(container);
  try {
    await act(async () => root.render(<App store={session} />));
    await act(async () => mocks.publicarEstado({ zoom: 1, elementos: 0, avisos: 0, error: 'broken XML', perdidas: [], refsRotas: [] }));
    expect(splash.dataset['state']).toBe('error');
    expect(splash.textContent).toContain('could not');
  } finally { finishStartup(); splash.remove(); }
});

// ---------- bienvenida de escritorio (artboard 08) ----------

/** Puente falso mínimo: `pendingOpenPath` decide si la bienvenida sale (`null`) o no (una ruta). */
function puenteBienvenida(pendiente: { dir: string; file: string } | null) {
  vi.stubGlobal('lila', {
    pendingOpenPath: async () => pendiente, onOpenPath: () => () => {}, onMenu: () => () => {},
    readSettings: async () => ({}), writeSettings: async () => {},
  });
}
it('la bienvenida sale en escritorio con los recientes y abre uno al pulsarlo', async () => {
  const doc = { version: 1, id: 'p3', name: 'Click&Go', model: { id: 'Process_3', name: 'model.bpmn', xml: newModelXml(), revision: 0 }, scenarios: { 'as-is.scenario.json': {} }, scenarioRevisions: {}, runs: [] };
  puenteBienvenida(null);
  const listRecents = vi.fn().mockResolvedValue([{ dir: '/p/clickandgo.lila', name: 'Click&Go', openedAt: new Date(Date.now() - 7_200_000).toISOString() }]);
  const openRecent = vi.fn().mockResolvedValue(doc);
  Object.assign(session, { listRecents, openRecent });
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  const bienvenida = container.querySelector('.bienvenida')!;
  expect(bienvenida).not.toBeNull();
  expect(bienvenida.textContent).toContain('/p/clickandgo.lila');
  expect(bienvenida.querySelector('time')!.textContent).toBe('2 hours ago');
  // #425: the heading follows the manifest and the paragraph is this version's CHANGELOG intro
  // (`__LILA_NOVEDADES__`), not a fixed text; the theme line never ends with a stray «·».
  expect(bienvenida.querySelector('.bienvenida-novedades h3')!.textContent).toBe(T.bienvenida.novedades(version));
  expect(__LILA_NOVEDADES__).not.toBe('');
  expect(bienvenida.querySelector('.bienvenida-novedades p')!.textContent).toBe(__LILA_NOVEDADES__);
  // One flex item after the swatch: text and link wrap inline together, and the «·» travels with
  // the link inside a `nowrap` span, so no line can end with it (QA of #427, M1).
  const lineaTema = bienvenida.querySelector('.bienvenida-tema')!;
  expect([...lineaTema.children].map((hijo) => hijo.tagName)).toEqual(['SPAN', 'SPAN']);
  const texto = lineaTema.children[1]!;
  expect(texto.firstChild!.textContent!.trim()).not.toMatch(/·$/);
  const enlace = texto.querySelector('.enlace-tema')!;
  expect(enlace.parentElement).toBe(texto);
  expect(enlace.textContent).toBe(`· ${T.bienvenida.cambiarApariencia}`);
  expect(enlace.querySelector('button.enlace')!.textContent).toBe(T.bienvenida.cambiarApariencia);
  await act(async () => { bienvenida.querySelector<HTMLButtonElement>('.bienvenida-recientes button')!.click(); });
  expect(openRecent).toHaveBeenCalledWith('/p/clickandgo.lila', undefined);
  expect(container.querySelector('.bienvenida')).toBeNull();
  expect(container.textContent).toContain('Click&Go');

  // Sin recientes: el hueco lo dice. La galería (#458) lista los ejemplos públicos junto a los
  // botones de arriba; pulsar uno los abre sin pasar por `openProject`/`openRecent`.
  listRecents.mockResolvedValue([]);
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  expect(container.querySelector('.bienvenida')!.textContent).toContain(T.bienvenida.sinRecientes);
  expect(container.querySelectorAll('.bienvenida-ejemplos li')).toHaveLength(7);
  const nivel1 = T.bienvenida.ejemplos['bizagi-level-1'];
  await act(async () => { [...container.querySelectorAll<HTMLElement>('.bienvenida-ejemplos strong')].find((el) => el.textContent === nivel1.titulo)!.closest('button')!.click(); });
  expect(container.querySelector('.bienvenida')).toBeNull();
  expect(session.openProject).not.toHaveBeenCalled();
  expect(openRecent).toHaveBeenCalledOnce();
});
it('abrir un ejemplo deja el proyecto limpio (sin ruta) y con su nombre', async () => {
  puenteBienvenida(null);
  Object.assign(session, { listRecents: vi.fn().mockResolvedValue([]) });
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  const nivel1 = T.bienvenida.ejemplos['bizagi-level-1'];
  await act(async () => { [...container.querySelectorAll<HTMLElement>('.bienvenida-ejemplos strong')].find((el) => el.textContent === nivel1.titulo)!.closest('button')!.click(); });
  expect(container.querySelector('.bienvenida')).toBeNull();
  // Clean and pathless: `dirty` reads false (no «unsaved» footer) and «Save» would ask for a
  // folder (`saveAs`), exactly like today's built-in `pedido` demo — never `session.createProject`
  // or `session.openProject`, neither of which this path touches.
  expect(container.textContent).not.toContain(T.app.sinGuardar);
  expect(container.textContent).toContain(nivel1.titulo);
  expect(session.createProject).not.toHaveBeenCalled();
  expect(session.openProject).not.toHaveBeenCalled();
});
it('a dirty project plus a click on an example asks first, and only activates it after Discard (QA of #505, S3)', async () => {
  puenteBienvenida(null);
  Object.assign(session, { listRecents: vi.fn().mockResolvedValue([]), forget: vi.fn() });
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  await act(async () => mocks.changed()); // the project behind the welcome overlay is now dirty.
  const nivel1 = T.bienvenida.ejemplos['bizagi-level-1'];
  await act(async () => { [...container.querySelectorAll<HTMLElement>('.bienvenida-ejemplos strong')].find((el) => el.textContent === nivel1.titulo)!.closest('button')!.click(); });
  // Asks first: the example isn't opened yet, and the welcome overlay stays up behind the dialog.
  expect(container.querySelector<HTMLDialogElement>('dialog.confirmar-reemplazo')?.open).toBe(true);
  expect(container.querySelector('.bienvenida')).not.toBeNull();
  expect(session.forget).not.toHaveBeenCalled();
  await click(T.app.descartar);
  expect(container.querySelector('.bienvenida')).toBeNull();
  expect(container.textContent).toContain(nivel1.titulo);
  expect(session.forget).toHaveBeenCalledOnce();
});
it("forget() runs only after the example's activation succeeds, not before (QA N3 of #505)", async () => {
  // If `activate` fails (`modelador.abrir` returning false), the old project must stay exactly as
  // it was — including the adapter's folder, which forgetting it early would have discarded even
  // though nothing new was actually activated.
  puenteBienvenida(null);
  Object.assign(session, { listRecents: vi.fn().mockResolvedValue([]), forget: vi.fn() });
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  mocks.abrir.mockResolvedValueOnce(false);
  const nivel1 = T.bienvenida.ejemplos['bizagi-level-1'];
  await act(async () => { [...container.querySelectorAll<HTMLElement>('.bienvenida-ejemplos strong')].find((el) => el.textContent === nivel1.titulo)!.closest('button')!.click(); });
  expect(session.forget).not.toHaveBeenCalled();
  // The failed activation left the welcome overlay up (`setBienvenida(false)` only runs inside a
  // successful `activate`).
  expect(container.querySelector('.bienvenida')).not.toBeNull();

  await act(async () => { [...container.querySelectorAll<HTMLElement>('.bienvenida-ejemplos strong')].find((el) => el.textContent === nivel1.titulo)!.closest('button')!.click(); });
  expect(session.forget).toHaveBeenCalledOnce();
  expect(container.querySelector('.bienvenida')).toBeNull();
});
it('la bienvenida no sale cuando el arranque trae un archivo que abrir (doble clic)', async () => {
  puenteBienvenida({ dir: '/p/suelto', file: 'ventas.bpmn' });
  Object.assign(session, { openRecent: vi.fn().mockResolvedValue(null) });
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  expect(container.querySelector('.bienvenida')).toBeNull();
});

// ---------- autosave and recovery on desktop (#459) ----------

/** A desktop bridge with the two autosave methods; the rest is the minimum the shell reads. */
function puenteRecuperacion(copia: Uint8Array | null, extra: object = {}) {
  const puente = {
    pendingOpenPath: vi.fn().mockResolvedValue(null), onOpenPath: () => () => {},
    onMenu: (cb: (a: unknown) => void) => { puente.menu = cb; return () => {}; },
    readSettings: async () => ({}), writeSettings: async () => {},
    writeRecovery: vi.fn().mockResolvedValue(undefined), takeRecovery: vi.fn().mockResolvedValue(copia),
    menu: (_a: unknown) => {}, ...extra,
  };
  vi.stubGlobal('lila', puente);
  return puente;
}
async function montar(store: ProjectSessionStore = session) {
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={store} />));
  await act(async () => {});
}
const EDITADO = () => seedModelXml().replace(/(<bpmn:task id="[^"]+" name=")[^"]*/, '$1Tarea renombrada');

it('5 s after an edit the desktop sends writeRecovery a .lila with the edit; with no changes it writes nothing (#459)', async () => {
  const puente = puenteRecuperacion(null);
  // Fake timers before mounting: a timer armed at mount must be one this test can run.
  vi.useFakeTimers();
  try {
    await montar();
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(puente.writeRecovery).not.toHaveBeenCalled();
    mocks.exportXml.mockResolvedValue(EDITADO());
    await act(async () => mocks.changed());
    await act(async () => { await vi.advanceTimersByTimeAsync(4900); });
    expect(puente.writeRecovery).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(puente.writeRecovery).toHaveBeenCalledOnce();
    const copia = decodeLila(puente.writeRecovery.mock.calls[0]![0] as Uint8Array);
    expect(copia.model.xml).toContain('Tarea renombrada');
  } finally { vi.useRealTimers(); }
});

it('steady editing every 3 s still writes a copy at most every 5 s (#459, a throttle, not a debounce)', async () => {
  const puente = puenteRecuperacion(null);
  vi.useFakeTimers();
  try {
    await montar();
    for (let t = 0; t < 21; t += 3) {
      mocks.exportXml.mockResolvedValue(seedModelXml().replace(/(<bpmn:task id="[^"]+" name=")[^"]*/, `$1Edit at ${t}s`));
      await act(async () => mocks.changed());
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    }
    // Edits at 0, 3, …, 18 s: writes at 5, 11 and 17 s.
    expect(puente.writeRecovery.mock.calls.length).toBeGreaterThanOrEqual(3);
  } finally { vi.useRealTimers(); }
});

it('an unreadable copy says so, shows the welcome screen and lets main delete it (#459)', async () => {
  const puente = puenteRecuperacion(new Uint8Array([1, 2, 3]));
  await montar();
  expect(container.textContent).toContain(T.app.errorCopiaRecuperacion('').trim());
  expect(container.querySelector('.bienvenida')).not.toBeNull();
  // A clean document AFTER the offer: main ignored the one sent at mount, while it was pending.
  const setDirty = session.setDirty as unknown as ReturnType<typeof vi.fn>;
  expect(setDirty).toHaveBeenLastCalledWith(false);
  expect(Math.max(...setDirty.mock.invocationCallOrder)).toBeGreaterThan(puente.takeRecovery.mock.invocationCallOrder[0]!);
});

it('takeRecovery opens the copy dirty, without the welcome screen (#459)', async () => {
  const doc = proyecto('p9', 'Recuperado') as ProjectDocument;
  const puente = puenteRecuperacion(encodeLila(doc));
  await montar();
  expect(puente.takeRecovery).toHaveBeenCalledOnce();
  expect(mocks.abrir).toHaveBeenLastCalledWith(doc.model.xml);
  expect(container.textContent).toContain('Recuperado');
  expect(container.textContent).toContain(T.app.sinGuardar);
  expect(container.querySelector('.bienvenida')).toBeNull();
});

it('saving a restored copy goes through «Save as», never back to a file (#459)', async () => {
  const chooseSaveFile = vi.fn().mockResolvedValue('/p/nuevo.lila');
  const writeProject = vi.fn().mockResolvedValue(undefined);
  const puente = puenteRecuperacion(encodeLila(proyecto('p9', 'Recuperado') as ProjectDocument),
    { chooseSaveFile, writeProject, setDirty: vi.fn(), onCloseRequested: () => () => {} });
  await montar(new DesktopStore(puente as never));
  await act(async () => { puente.menu('guardar'); });
  expect(chooseSaveFile).toHaveBeenCalledWith('Recuperado.lila');
  expect(writeProject).toHaveBeenCalledWith('/p/nuevo.lila', expect.objectContaining({ id: 'p9' }), expect.objectContaining({ saveAs: true }));
  expect(container.textContent).toContain(T.app.guardado);
});


it('scopes Montana decoration to successfully applied built-in themes', async () => {
  const select = selectTema();
  const choose = async (id: string) => {
    await act(async () => { select.value = id; select.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  const app = () => container.querySelector('.app')!;
  expect(app().hasAttribute('data-theme')).toBe(false);
  await choose('montana');
  expect(app().getAttribute('data-theme')).toBe('montana');
  vi.mocked(fetch).mockRejectedValueOnce(new Error('Unavailable theme'));
  await choose('papel');
  expect(app().getAttribute('data-theme')).toBe('montana');
  await choose('papel');
  expect(app().hasAttribute('data-theme')).toBe(false);
  await choose('montana');
  await click(T.apariencia.duplicar);
  expect(app().hasAttribute('data-theme')).toBe(false);
  expect(select.value).toMatch(/^u:/);
});

it('restores Montana decoration when the built-in theme was saved', async () => {
  localStorage.setItem('lila.tema', 'montana');
  await act(async () => { root.unmount(); });
  root = createRoot(container);
  await act(async () => { root.render(<App store={session} />); });
  expect(container.querySelector('.app')?.getAttribute('data-theme')).toBe('montana');
});

it('desacopla el escenario a una ventana propia y lo vuelve a acoplar (diseño 2c)', async () => {
  // The child is an `about:blank` iframe's window: same origin and its own document, like the popup.
  const marco = document.createElement('iframe');
  document.body.append(marco);
  const hijo = marco.contentWindow!;
  // jsdom's `close()` empties the body (its own teardown) under React's feet; a browser closes
  // asynchronously and keeps the nodes, so here it is only watched.
  const cerrar = vi.spyOn(hijo, 'close').mockImplementation(() => {});
  const abrir = vi.spyOn(window, 'open').mockReturnValue(hijo);
  try {
    await act(async () => porEtiqueta(T.app.escenarioAcoplado).click());
    expect(abrir).toHaveBeenCalledWith('', 'lila-escenario', expect.stringMatching(/popup/));
    expect(hijo.document.querySelector('[data-mock="escenario"]')).not.toBeNull();
    expect(container.querySelector('[data-mock="escenario"]')).toBeNull();
    expect(container.querySelector('aside')!.textContent).toContain(T.app.enVentanaAparte);
    expect(hijo.document.title).toBe(T.app.tituloVentanaEscenario('AS-IS'));

    const acoplar = [...hijo.document.querySelectorAll('button')].find((b) => b.textContent === T.app.acoplar);
    expect(acoplar).toBeDefined();
    await act(async () => {
      acoplar!.dispatchEvent(new (hijo as unknown as typeof globalThis).MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector('[data-mock="escenario"]')).not.toBeNull();
    expect(container.textContent).not.toContain(T.app.enVentanaAparte);
    expect(cerrar).toHaveBeenCalled();
  } finally {
    abrir.mockRestore();
    marco.remove();
  }
});

it('«Scenario ▾» marks the detached scenario and the popup gets data-esquema (seams of #390, #391, #392)', async () => {
  const marco = document.createElement('iframe');
  document.body.append(marco);
  const hijo = marco.contentWindow!;
  vi.spyOn(hijo, 'close').mockImplementation(() => {});
  const abrir = vi.spyOn(window, 'open').mockReturnValue(hijo);
  const sub = async (nombre: string): Promise<string> => { await abrirEscenarios(); return filaRail(nombre).querySelector('.c5-escenario-sub')!.textContent!; };
  try {
    expect(await sub('AS-IS')).not.toContain(T.c5.escenario.enVentana);
    await act(async () => porEtiqueta(T.app.escenarioAcoplado).click());
    // Only the scenario that lives in the window says so.
    expect(await sub('AS-IS')).toContain(T.c5.escenario.enVentana);
    expect(await sub('TO-BE 3 cashiers')).not.toContain(T.c5.escenario.enVentana);
    // The window follows the active scenario, and the subtitle follows the window.
    await abrirEscenarios();
    await act(async () => { filaRail('TO-BE 3 cashiers').click(); });
    expect(await sub('TO-BE 3 cashiers')).toContain(T.c5.escenario.enVentana);
    expect(await sub('AS-IS')).not.toContain(T.c5.escenario.enVentana);
    // Themed native controls (design 2d) key off `data-esquema`: the popup copies it like the theme.
    const esquema = container.querySelector('.app')!.getAttribute('data-esquema');
    expect(esquema).toMatch(/^(claro|oscuro)$/);
    expect(hijo.document.querySelector('.app.ventana-flotante')!.getAttribute('data-esquema')).toBe(esquema);

    const acoplar = [...hijo.document.querySelectorAll('button')].find((b) => b.textContent === T.app.acoplar);
    await act(async () => {
      acoplar!.dispatchEvent(new (hijo as unknown as typeof globalThis).MouseEvent('click', { bubbles: true }));
    });
    expect(await sub('TO-BE 3 cashiers')).not.toContain(T.c5.escenario.enVentana);
    expect(container.querySelector('.c5-escenario-menu')!.textContent).not.toContain(T.c5.escenario.enVentana);
  } finally {
    abrir.mockRestore();
    marco.remove();
  }
});

it('detaches Results to its own window that follows the current run, and docks it back (#395)', async () => {
  const marco = document.createElement('iframe');
  document.body.append(marco);
  const hijo = marco.contentWindow!;
  const cerrar = vi.spyOn(hijo, 'close').mockImplementation(() => {});
  const abrir = vi.spyOn(window, 'open').mockReturnValue(hijo);
  // The full Results view lives in the table's «Full results» tab now (Lote M).
  const zona = (): HTMLElement => dock()!;
  const acoplarEnHija = async (): Promise<void> => {
    const boton = [...hijo.document.querySelectorAll('button')].find((b) => b.textContent === T.app.acoplar);
    expect(boton).toBeDefined();
    await act(async () => {
      boton!.dispatchEvent(new (hijo as unknown as typeof globalThis).MouseEvent('click', { bubbles: true }));
    });
  };
  try {
    // Not in Simulate: the toggle only shows in Results.
    expect(container.querySelector(`button[aria-label="${T.app.resultadosAcoplados}"]`)).toBeNull();
    // The startup reparse (150 ms) bumps the revision and would make the run stale mid-test: wait
    // it out first, like «valida antes del Worker…» (#494).
    await esperarReparse();
    await click(T.app.ejecutar);
    // The run lands in Results by itself (Lote M).
    await act(async () => mocks.dock!.onPestana('detalle'));
    await vi.waitFor(() => expect(zona().textContent).toContain('Resultado actual W-FRONTERA W-MOTOR'));
    await act(async () => porEtiqueta(T.app.resultadosAcoplados).click());
    expect(abrir).toHaveBeenCalledWith('', 'lila-resultados', expect.stringMatching(/popup/));
    expect(hijo.document.title).toBe(T.app.tituloVentanaResultados);
    expect(hijo.document.body.textContent).toContain('Resultado actual W-FRONTERA W-MOTOR');
    expect(zona().textContent).not.toContain('Resultado actual');
    expect(zona().textContent).toContain(T.app.resultadosEnVentana);
    expect(porEtiqueta(T.app.resultadosDesacoplados).getAttribute('aria-pressed')).toBe('true');

    // A new run lands in the window.
    mocks.worker.mockResolvedValueOnce({ result: { warnings: ['W-NUEVA'], bottlenecks: [] }, logSample: [] });
    await click(T.app.ejecutar);
    await vi.waitFor(() => expect(hijo.document.body.textContent).toContain('Resultado actual W-FRONTERA W-NUEVA'));

    // While detached, the summary panel stands in for it and «Show window» raises it.
    const enfocar = vi.spyOn(hijo, 'focus').mockImplementation(() => {});
    expect(container.querySelector('aside.panel')!.textContent).toContain(T.c5.resultados.enVentana);
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>('aside.panel button')].find((b) => b.textContent === T.app.mostrarVentana)!.click());
    expect(enfocar).toHaveBeenCalled();

    // «Dock» in the stand-in brings it back and remembers where the window was.
    await click(T.app.acoplar);
    expect(cerrar).toHaveBeenCalled();
    expect(zona().textContent).toContain('Resultado actual');
    expect(zona().textContent).not.toContain(T.app.resultadosEnVentana);
    expect(JSON.parse(localStorage.getItem('lila.ventanaResultados')!)).toMatchObject({ width: hijo.innerWidth, height: hijo.innerHeight });

    // The window's own «Dock» button, and closing the window, dock it too.
    await act(async () => porEtiqueta(T.app.resultadosAcoplados).click());
    await acoplarEnHija();
    expect(zona().textContent).toContain('Resultado actual');
    await act(async () => porEtiqueta(T.app.resultadosAcoplados).click());
    expect(zona().textContent).toContain(T.app.resultadosEnVentana);
    await act(async () => { hijo.dispatchEvent(new (hijo as unknown as typeof globalThis).Event('pagehide')); });
    expect(zona().textContent).toContain('Resultado actual');
    expect(container.querySelector(`button[aria-label="${T.app.resultadosAcoplados}"]`)!.getAttribute('aria-pressed')).toBe('false');
  } finally {
    abrir.mockRestore();
    marco.remove();
  }
});

it('reopens the Results window where it was last left (#395)', async () => {
  localStorage.setItem('lila.ventanaResultados', JSON.stringify({ x: 12, y: 34, width: 640, height: 480 }));
  await act(async () => { root.unmount(); });
  root = createRoot(container);
  await act(async () => { root.render(<App store={session} />); });
  const abrir = vi.spyOn(window, 'open').mockReturnValue(null);
  try {
    // The startup reparse (150 ms) bumps the revision and would make the run stale mid-test: wait
    // it out first, like «valida antes del Worker…» (#494).
    await esperarReparse();
    await click(T.app.ejecutar);
    await act(async () => mocks.dock!.onPestana('detalle'));
    await vi.waitFor(() => expect(dock()?.textContent).toContain('Resultado actual'));
    await act(async () => porEtiqueta(T.app.resultadosAcoplados).click());
    expect(abrir).toHaveBeenCalledWith('', 'lila-resultados', 'popup,width=640,height=480,left=12,top=34');
    // Blocked: it stays docked and says why.
    expect(container.textContent).toContain(T.app.resultadosBloqueada);
    expect(dock()!.textContent).toContain('Resultado actual');
  } finally {
    abrir.mockRestore();
  }
});

it('si el navegador bloquea la ventana, el escenario se queda acoplado y lo dice (diseño 2c)', async () => {
  const abrir = vi.spyOn(window, 'open').mockReturnValue(null);
  try {
    await act(async () => porEtiqueta(T.app.escenarioAcoplado).click());
    expect(container.textContent).toContain(T.app.ventanaBloqueada);
    expect(container.querySelector('[data-mock="escenario"]')).not.toBeNull();
    expect(container.textContent).not.toContain(T.app.enVentanaAparte);
  } finally {
    abrir.mockRestore();
  }
});

it('desde la ventana desacoplada solo llegan Guardar, Guardar como y ⌘K, no Abrir ni Ajustes (QA de #391, #413)', async () => {
  const marco = document.createElement('iframe');
  document.body.append(marco);
  const hijo = marco.contentWindow!;
  vi.spyOn(hijo, 'close').mockImplementation(() => {});
  const abrir = vi.spyOn(window, 'open').mockReturnValue(hijo);
  const tecla = async (key: string): Promise<boolean> => {
    const e = new (hijo as unknown as typeof globalThis).KeyboardEvent('keydown', { key, metaKey: true, cancelable: true });
    await act(async () => { hijo.dispatchEvent(e); });
    return e.defaultPrevented;
  };
  try {
    await act(async () => porEtiqueta(T.app.escenarioAcoplado).click());
    // Open would click the main page's file input with the popup's activation: the browser never
    // settles it and the app stays busy. Settings would open behind the window.
    await tecla('o');
    await tecla('n');
    await tecla(',');
    expect(session.openProject).not.toHaveBeenCalled();
    expect(session.createProject).not.toHaveBeenCalled();
    expect(container.querySelector('dialog.confirmar-reemplazo')).toBeNull();
    expect(container.querySelector<HTMLDialogElement>('dialog.ajustes')!.open).toBe(false);
    await tecla('s');
    expect(session.saveProject).toHaveBeenCalledOnce();
    // #413: the command palette is forwarded (taken from the popup), Open is not.
    expect(await tecla('k')).toBe(true);
    expect(await tecla('o')).toBe(false);
  } finally {
    abrir.mockRestore();
    marco.remove();
  }
});

// QA de la ronda 1 de #392: `#fff` no casaba con la expresión de 6 dígitos que lee
// `temaClaro` y el tema se daba por oscuro sin serlo. Un `it.each` corto en vez de una función
// por caso: mismo assert, solo cambia el hex y lo que se espera.
it.each([
  ['#fff', true],
  ['#FFFFFF', true],
  ['#000', false],
  // Los siete temas integrados (`theme/themes/*.json`): Papel, Tieso, Montana y Lila Light son
  // claros; Eva-01, Akira y Lila Dark, oscuros.
  ['#12101A', false], // eva-01
  ['#F3F2F2', true], // papel
  ['#EEF3F8', true], // tieso
  ['#0B0A14', false], // akira
  ['#EBC7FA', true], // montana
  ['#FAF8EE', true], // lila-light
  ['#1C0F2E', false], // lila-dark
] as const)('temaClaro(%s) es %s', (bgBase, claro) => {
  expect(temaClaro({ name: 't', tokens: { 'bg.base': bgBase } })).toBe(claro);
});

// ---------- first use of an empty process (#419, #420) ----------

it('a failed Run outside the Simulation tab shows in the status bar, and only once with the tab open (#419)', async () => {
  const mensaje = 'E-SIN-START: Process_1: the process has no start event.\nE-SIN-END: Process_1: the process has no end event and no terminate.';
  mocks.gate.mockRejectedValue(new Error(mensaje));
  await click(T.app.pestanas.propiedades);
  await click(T.app.ejecutar);
  const alerta = container.querySelector<HTMLElement>('footer.estado [role="alert"].error');
  expect(alerta?.textContent).toBe(T.app.errorSimular('E-SIN-START: Process_1: the process has no start event.'));
  expect(alerta?.title).toBe(mensaje);
  await click(T.app.pestanas.simulacion);
  expect(container.querySelector('footer.estado [role="alert"].error')).toBeNull();
  expect(container.textContent!.split('E-SIN-START')).toHaveLength(2);
});

it('a failed Run with the right panel hidden goes to the status bar and brings a hidden bar back (#419 + #412)', async () => {
  mocks.gate.mockRejectedValue(new Error('E-SIN-START: Process_1: the process has no start event.'));
  await click(T.app.pestanas.simulacion);
  await act(async () => toggleDe('derecha').click());
  await act(async () => toggleDe('estado').click());
  expect(conClase('sin-panel')).toBe(true);
  expect(conClase('sin-estado')).toBe(true);
  await click(T.app.ejecutar);
  expect(conClase('sin-estado')).toBe(false);
  expect(container.querySelector('footer.estado [role="alert"].error')?.textContent).toBe(T.app.errorSimular('E-SIN-START: Process_1: the process has no start event.'));
  // The panel back on screen shows the error in the tab, so the bar no longer needs it.
  await act(async () => toggleDe('derecha').click());
  expect(container.querySelector('footer.estado [role="alert"].error')).toBeNull();
  expect(conClase('sin-estado')).toBe(true);
  expect(container.textContent!.split('E-SIN-START')).toHaveLength(2);
});

/** A process with the given start events and tasks, no flows: enough for `parseBpmn` to list them. */
function modelo(inicios: string[], tareas: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="D" targetNamespace="x"><bpmn:process id="Process_semilla" isExecutable="false">
${inicios.map((id) => `<bpmn:startEvent id="${id}"/>`).join('')}${tareas.map((id) => `<bpmn:task id="${id}"/>`).join('')}<bpmn:endEvent id="End_A"/>
</bpmn:process></bpmn:definitions>`;
}
/** Hands the canvas a new XML and lets the deferred reparse (150 ms) turn it into the next `ir`. */
async function reparsear(xml: string) {
  mocks.exportXml.mockResolvedValue(xml);
  // Two acts: React renders the new revision (and arms the timer) when the first one ends.
  await act(async () => mocks.changed());
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
}
const asIs = () => mocks.escenarios['as-is.scenario.json']!.elements ?? {};

it('a start and a task drawn on an empty process get the defaults in the BASE scenario only (#420)', async () => {
  mocks.exportXml.mockResolvedValue(modelo([], []));
  await click(T.app.nuevo);
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  await click(T.app.modos.simular);
  expect(asIs()).toEqual({});

  await reparsear(modelo(['Start_A'], ['Task_A']));
  expect(asIs()).toEqual({ Start_A: { triggerCount: 20, interTriggerTimer: { type: 'constant', value: 60 } }, Task_A: { processingTime: { type: 'constant', value: 60 } } });
  expect(mocks.escenarios['to-be.scenario.json']).toEqual(expect.not.objectContaining({ elements: expect.anything() }));

  // Task_A edited and Task_B configured before it is drawn: neither is overwritten.
  const editado = { processingTime: { type: 'constant', value: 7 } };
  const previo = { processingTime: { type: 'constant', value: 5 } };
  await act(async () => mocks.scenarioChange({ ...mocks.escenarios['as-is.scenario.json'], elements: { ...asIs(), Task_A: editado, Task_B: previo } }));
  await reparsear(modelo(['Start_A', 'Start_B'], ['Task_A', 'Task_B', 'Task_C']));
  expect(asIs()['Task_A']).toEqual(editado);
  expect(asIs()['Task_B']).toEqual(previo);
  expect(asIs()['Task_C']).toEqual({ processingTime: { type: 'constant', value: 60 } });
  // A second start does not get arrivals of its own.
  expect(asIs()['Start_B']).toBeUndefined();

  // Undo/delete: the untouched seed (Task_C) goes with its node; the edited entry stays.
  await reparsear(modelo(['Start_A'], []));
  expect(Object.keys(asIs()).sort()).toEqual(['Start_A', 'Task_A', 'Task_B']);
  // ⌘Z of that delete: Task_C comes back with its seed (#534).
  await reparsear(modelo(['Start_A', 'Start_B'], ['Task_A', 'Task_B', 'Task_C']));
  expect(asIs()['Task_C']).toEqual({ processingTime: { type: 'constant', value: 60 } });
});

it('nodes that come back (⌘Z of a pool delete) are not seeded: the scenario is the one before the delete (#534)', async () => {
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  const xml = modelo(['Start_A'], ['Task_A']);
  const llegadas = { triggerCount: 5, interTriggerTimer: { type: 'constant', value: 10 } };
  const doc = { version: 1, id: 'abierto', name: 'Abierto', model: { id: 'Process_semilla', name: 'model.bpmn', xml, revision: 0 },
    scenarios: { 'as-is.scenario.json': { version: 1, model: 'model.bpmn', run: { duration: 60 }, elements: { Start_A: llegadas } } }, scenarioRevisions: {}, runs: [] };
  vi.mocked(session.openProject).mockResolvedValueOnce(doc as unknown as ProjectDocument);
  mocks.exportXml.mockResolvedValue(xml);
  await click(T.app.abrir);
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  await click(T.app.modos.simular);
  // The first pool deleted: the engine simulates the other one, whose nodes are new.
  await reparsear(modelo(['Start_Z'], ['Task_Z']));
  // ⌘Z: the first pool is back, Task_A without a seed it never had, the other pool's seeds gone.
  await reparsear(xml);
  expect(asIs()).toEqual({ Start_A: llegadas });
});

it('Sample order with the Restaurant pool deleted and pasted back after Customer still runs the Restaurant (#546)', async () => {
  const aqui = dirname(fileURLToPath(import.meta.url));
  const pedido = readFileSync(resolve(aqui, '../../../examples/pedido/model.bpmn'), 'utf8');
  const asIsInicial = JSON.parse(readFileSync(resolve(aqui, '../../../examples/pedido/as-is.scenario.json'), 'utf8')) as Record<string, unknown>;
  const proceso = /\s*<bpmn:process id="Process_Restaurante"[\s\S]*?<\/bpmn:process>/.exec(pedido)![0];
  const participante = /\s*<bpmn:participant id="Participant_Restaurante"[^>]*\/>/.exec(pedido)![0];
  // Deleting the pool takes its process, its participant and its message flows.
  const borrado = pedido.replace(proceso, '').replace(participante, '').replace(/\s*<bpmn:messageFlow [^>]*\/>/g, '');
  // Pasting it back appends both at the end: Customer is now first in the document.
  const pegado = borrado
    .replace(/(\s*<\/bpmn:collaboration>)/, `${participante}$1`)
    .replace(/(\s*<bpmn:process id="Process_Cliente"[\s\S]*?<\/bpmn:process>)/, `$1${proceso}`);
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  const doc = { version: 1, id: 'pedido', name: 'Pedido', model: { id: 'Process_Restaurante', name: 'model.bpmn', xml: pedido, revision: 0 },
    scenarios: { 'as-is.scenario.json': asIsInicial }, scenarioRevisions: {}, runs: [] };
  vi.mocked(session.openProject).mockResolvedValueOnce(doc as unknown as ProjectDocument);
  mocks.exportXml.mockResolvedValue(pedido);
  await click(T.app.abrir);
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  await click(T.app.modos.simular);
  const antes = asIs();
  expect(Object.keys(antes)).toContain('StartEvent_Pedido');

  // With Restaurant gone, Customer is the only process: its start and task get seeds (#420).
  await reparsear(borrado);
  expect(Object.keys(asIs())).toEqual(expect.arrayContaining(['StartEvent_ClienteInicio', 'Task_ClienteRecibe']));
  // Pasted back, last: the scenario still targets Restaurant, so the reparse follows it and the
  // Customer seeds go away with their nodes.
  await reparsear(pegado);
  expect(asIs()).toEqual(antes);

  // And Run's gate (the real one) simulates Restaurant with those scenarios.
  const { prepareSimulation } = await vi.importActual<typeof import('./simulationGate')>('./simulationGate');
  const { ir } = await prepareSimulation(pegado, 'as-is.scenario.json', mocks.escenarios, 'model.bpmn', { locale: 'en' });
  expect(ir.id).toBe('Process_Restaurante');

});

it('opening a Sample order saved with Customer first does not touch its scenario (#546, QA of #560)', async () => {
  const aqui = dirname(fileURLToPath(import.meta.url));
  const pedido = readFileSync(resolve(aqui, '../../../examples/pedido/model.bpmn'), 'utf8');
  const asIsInicial = JSON.parse(readFileSync(resolve(aqui, '../../../examples/pedido/as-is.scenario.json'), 'utf8')) as Record<string, unknown>;
  const proceso = /\s*<bpmn:process id="Process_Restaurante"[\s\S]*?<\/bpmn:process>/.exec(pedido)![0];
  const participante = /\s*<bpmn:participant id="Participant_Restaurante"[^>]*\/>/.exec(pedido)![0];
  const clienteDelante = pedido.replace(proceso, '').replace(participante, '')
    .replace(/(\s*<\/bpmn:collaboration>)/, `${participante}$1`)
    .replace(/(\s*<bpmn:process id="Process_Cliente"[\s\S]*?<\/bpmn:process>)/, `$1${proceso}`);
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  const doc = { version: 1, id: 'pedido', name: 'Pedido', model: { id: 'Process_Restaurante', name: 'model.bpmn', xml: clienteDelante, revision: 0 },
    scenarios: { 'as-is.scenario.json': asIsInicial }, scenarioRevisions: {}, runs: [] };
  vi.mocked(session.openProject).mockResolvedValueOnce(doc as unknown as ProjectDocument);
  mocks.exportXml.mockResolvedValue(clienteDelante);
  await click(T.app.abrir);
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  await click(T.app.modos.simular);
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  // The open's baseline is Restaurant, like the live reparse: nothing is new, nothing is seeded.
  expect(asIs()).toEqual(asIsInicial['elements']);
});

it('a start configured with only an inter-arrival timer counts as the first start (#420)', async () => {
  mocks.exportXml.mockResolvedValue(modelo([], []));
  await click(T.app.nuevo);
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  await click(T.app.modos.simular);
  const soloTimer = { interTriggerTimer: { type: 'exponential', mean: 30 } };
  await act(async () => mocks.scenarioChange({ ...mocks.escenarios['as-is.scenario.json'], elements: { Start_A: soloTimer } }));
  await reparsear(modelo(['Start_A', 'Start_B'], []));
  expect(asIs()).toEqual({ Start_A: soloTimer });
});

it('Run pressed right after drawing waits for the reparse and the seeding, and keeps its results (#431)', async () => {
  mocks.exportXml.mockResolvedValue(modelo([], []));
  await click(T.app.nuevo);
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  await click(T.app.modos.simular);
  // The gate parses what it is given, like the real one: its IR is the canvas's, not the fixture's.
  mocks.gate.mockImplementation(async (xml: string) => ({ ir: (await parseBpmn(xml)).ir, scenario, warnings: [] }));
  // A start and a task drawn, and Run pressed before React has even rendered the edit (one act).
  mocks.exportXml.mockResolvedValue(modelo(['Start_A'], ['Task_A']));
  await act(async () => {
    mocks.changed();
    [...container.querySelectorAll('button')].find((b) => b.textContent === T.app.ejecutar)!.click();
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  expect(mocks.gate).toHaveBeenCalledOnce();
  const escenarios = mocks.gate.mock.calls[0]![2] as typeof mocks.escenarios;
  expect(Object.keys(escenarios['as-is.scenario.json']!.elements ?? {}).sort()).toEqual(['Start_A', 'Task_A']);
  expect(dock()!.textContent).toContain('con corrida');
});

it('Run with a label being typed commits it first and waits for that edit too (QA S1 of #507, #431)', async () => {
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  mocks.gate.mockImplementation(async (xml: string) => ({ ir: (await parseBpmn(xml)).ir, scenario, warnings: [] }));
  mocks.edicionActiva.mockReturnValue(true);
  // Committing the label is a command, like bpmn-js's `element.updateLabel`.
  mocks.completarEdicion.mockImplementation(() => { mocks.edicionActiva.mockReturnValue(false); mocks.changed(); });
  await click(T.app.ejecutar);
  expect(mocks.completarEdicion).toHaveBeenCalledOnce();
  expect(mocks.gate).not.toHaveBeenCalled();
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  expect(mocks.gate).toHaveBeenCalledOnce();
  expect(dock()!.textContent).toContain('con corrida');
});

it('a failed Run in Model shows in the status bar; in Results it is the card over the map, with Retry (#419, Lote M)', async () => {
  mocks.gate.mockRejectedValue(new Error('E-SIN-START: Process_1: the process has no start event.'));
  await click(T.app.modos.modelar);
  await act(async () => toggleDe('derecha').click());
  await click(T.app.ejecutar);
  expect(container.querySelector('footer.estado [role="alert"].error')?.textContent).toBe(T.app.errorSimular('E-SIN-START: Process_1: the process has no start event.'));
  await click(T.app.modos.resultados);
  const tarjeta = container.querySelector('.c5-tarjeta.error')!;
  expect(tarjeta.textContent).toContain(T.c5.resultados.errorKicker);
  expect(tarjeta.textContent).toContain('E-SIN-START');
  expect(container.querySelector('footer.estado .corrida-fallida')).toBeNull();
  mocks.gate.mockClear();
  await act(async () => [...tarjeta.querySelectorAll('button')].find((b) => b.textContent === T.c5.resultados.reintentar)!.click());
  expect(mocks.gate).toHaveBeenCalledOnce();
});

it('opening a project with unconfigured tasks does not modify its scenarios (#420)', async () => {
  // The demo diagram is parsed first, so the opened one would look like a batch of new nodes.
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  const xml = modelo(['Start_A'], ['Task_A']);
  const doc = { version: 1, id: 'abierto', name: 'Abierto', model: { id: 'Process_semilla', name: 'model.bpmn', xml, revision: 0 },
    scenarios: { 'as-is.scenario.json': { version: 1, model: 'model.bpmn', run: { duration: 60 }, elements: {} } }, scenarioRevisions: {}, runs: [] };
  vi.mocked(session.openProject).mockResolvedValueOnce(doc as unknown as ProjectDocument);
  mocks.exportXml.mockResolvedValue(xml);
  await click(T.app.abrir);
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  await click(T.app.modos.simular);
  expect(container.textContent).toContain('Abierto');
  expect(asIs()).toEqual({});
});

// ---------- Settings dialog: General / Appearance / Shortcuts sections (#407) ----------

/** A `role="tab"` button of the Settings nav, by its visible label. */
function pestanaAjustes(etiqueta: string): HTMLButtonElement {
  const b = [...container.querySelectorAll<HTMLButtonElement>('dialog.ajustes [role="tab"]')].find((x) => x.textContent === etiqueta);
  expect(b, etiqueta).toBeDefined();
  return b!;
}
function panelAjustes(id: 'general' | 'apariencia' | 'atajos'): HTMLElement {
  return container.querySelector<HTMLElement>(`#ajustes-panel-${id}`)!;
}

it('the three tabs of Settings swap the visible panel, General first (#407)', async () => {
  await act(async () => porEtiqueta(T.app.ajustes).click());
  // General is the section Settings always opens on.
  expect(pestanaAjustes(T.ajustes.secciones.general).getAttribute('aria-selected')).toBe('true');
  expect(panelAjustes('general').hidden).toBe(false);
  expect(panelAjustes('apariencia').hidden).toBe(true);
  expect(panelAjustes('atajos').hidden).toBe(true);

  await act(async () => { pestanaAjustes(T.ajustes.secciones.apariencia).click(); });
  expect(pestanaAjustes(T.ajustes.secciones.apariencia).getAttribute('aria-selected')).toBe('true');
  expect(pestanaAjustes(T.ajustes.secciones.general).getAttribute('aria-selected')).toBe('false');
  expect(panelAjustes('general').hidden).toBe(true);
  expect(panelAjustes('apariencia').hidden).toBe(false);

  await act(async () => { pestanaAjustes(T.ajustes.secciones.atajos).click(); });
  expect(pestanaAjustes(T.ajustes.secciones.atajos).getAttribute('aria-selected')).toBe('true');
  expect(panelAjustes('apariencia').hidden).toBe(true);
  expect(panelAjustes('atajos').hidden).toBe(false);
  // Hidden, not unmounted: the theme selector is still in the DOM under the panel that just hid.
  expect(selectTema()).not.toBeNull();
});

it('language and density keep working from the General section, and density stays there (#407, QA nit N4)', async () => {
  await act(async () => porEtiqueta(T.app.ajustes).click());
  const idioma = selectIdioma();
  await act(async () => { idioma.value = 'es'; idioma.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(container.querySelector('dialog.ajustes')!.textContent).toContain(ES.app.ajustes);

  // Scoped to `#ajustes-panel-general`, not just `dialog.ajustes`: a query against the whole
  // dialog would still find the control even if density moved to another panel, and would not
  // catch that regression (QA of #407, N4). The label reads in Spanish now that the language
  // above switched.
  const densidad = panelAjustes('general').querySelector<HTMLSelectElement>(`select[aria-label="${ES.app.densidad}"]`)!;
  expect(densidad).not.toBeNull();
  await act(async () => { densidad.value = 'compacta'; densidad.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(container.querySelector('.app')?.getAttribute('data-densidad')).toBe('compacta');
});

it('Appearance still shows the theme selector with its optgroup (#407)', async () => {
  await act(async () => porEtiqueta(T.app.ajustes).click());
  await act(async () => { pestanaAjustes(T.ajustes.secciones.apariencia).click(); });
  expect(selectTema()).not.toBeNull();
  expect(selectTema().querySelectorAll('optgroup')).toHaveLength(1);
});

it('Close is still the last button of the dialog and About sits in the header, from every tab (#407)', async () => {
  await act(async () => porEtiqueta(T.app.ajustes).click());
  const ultimo = () => [...container.querySelectorAll('dialog.ajustes button')].at(-1)!;
  expect(ultimo().textContent).toBe(T.app.cerrar);
  expect(container.querySelector('.ajustes-encabezado')?.textContent).toContain(T.app.acercaDe);

  await act(async () => { pestanaAjustes(T.ajustes.secciones.atajos).click(); });
  expect(ultimo().textContent).toBe(T.app.cerrar);
  expect(container.querySelector('.ajustes-encabezado')?.textContent).toContain(T.app.acercaDe);
});

// ---------- Command palette, ⌘K (#410) ----------

const paleta = () => container.querySelector<HTMLDialogElement>('dialog.paleta-comandos');
const campoPaleta = () => paleta()!.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const opciones = () => [...paleta()!.querySelectorAll('[role="option"]')].map((o) => o.querySelector('.nombre')!.textContent);
const modoActivo = () => container.querySelector('.modo.activo')!.textContent;
async function abrirConTeclado(init: KeyboardEventInit = { metaKey: true }): Promise<void> {
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', cancelable: true, ...init })); });
}
async function escribir(texto: string): Promise<void> {
  const campo = campoPaleta();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(campo, texto);
    campo.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function teclaPaleta(key: string): Promise<void> {
  await act(async () => { campoPaleta().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
}

it('⌘K finds an element by name; ↓ Enter selects and centres it and focuses the canvas, which Results keeps on screen (#410, Lote M)', async () => {
  await click(T.app.modos.resultados);
  await abrirConTeclado();
  expect(paleta()?.open).toBe(true);
  expect(document.activeElement).toBe(campoPaleta());
  await escribir('rev');
  expect(opciones()).toEqual(['Revisar']);
  const fila = paleta()!.querySelector('[role="option"]')!;
  expect(campoPaleta().getAttribute('aria-activedescendant')).toBe(fila.id);
  // One row: ↓ wraps around to it.
  await teclaPaleta('ArrowDown');
  await teclaPaleta('Enter');
  expect(paleta()).toBeNull();
  expect(mocks.seleccionar).toHaveBeenCalledWith('Task_1', { centrar: true });
  expect(mocks.enfocar).toHaveBeenCalled();
  expect(modoActivo()).toBe(T.app.modos.resultados);
});

it('the palette lists no elements with an empty query, and picks a scenario, a mode or an action (#410)', async () => {
  await abrirConTeclado({ ctrlKey: true });
  expect(opciones()).not.toContain('Revisar');
  expect(opciones()).toEqual(expect.arrayContaining(['AS-IS', 'TO-BE 3 cashiers', T.app.modos.resultados, T.atajos.guardar,
    T.c5.validarRutas, T.c5.compararConEscenario('TO-BE 3 cashiers')]));
  expect(opciones()).not.toContain('Compare');
  await escribir('to-be');
  await teclaPaleta('Enter');
  expect(container.querySelector('footer.estado')!.textContent).toContain('TO-BE 3 cashiers');
  expect(modoActivo()).toBe(T.app.modos.simular);

  await abrirConTeclado();
  await escribir(T.app.modos.resultados);
  await teclaPaleta('Enter');
  expect(modoActivo()).toBe(T.app.modos.resultados);

  // Validate paths lost its mode: ⌘K takes it to Model with the toggle on.
  await abrirConTeclado();
  await escribir(T.c5.validarRutas);
  await teclaPaleta('Enter');
  expect(modoActivo()).toBe(T.app.modos.modelar);
  expect(container.querySelector('.c5-validar-rutas')!.getAttribute('aria-pressed')).toBe('true');

  await abrirConTeclado();
  await escribir(T.atajos.guardar);
  expect(opciones()[0]).toBe(T.atajos.guardar);
  await teclaPaleta('Enter');
  expect(session.saveProject).toHaveBeenCalledOnce();
});

it('Esc closes the palette and gives the focus back; the bar button opens it; not over Settings (#410)', async () => {
  const engranaje = porEtiqueta(T.app.ajustes);
  engranaje.focus();
  await abrirConTeclado();
  await teclaPaleta('ArrowUp');
  await teclaPaleta('Escape');
  expect(paleta()).toBeNull();
  expect(document.activeElement).toBe(engranaje);

  await act(async () => container.querySelector<HTMLButtonElement>('.buscador-boton')!.click());
  expect(paleta()?.open).toBe(true);
  await teclaPaleta('Escape');

  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', metaKey: true })); });
  await abrirConTeclado();
  expect(paleta()).toBeNull();
});

it('in the browser ⌘K from the detached window opens nothing: the main window cannot take the focus (#410, QA of #438)', async () => {
  const marco = document.createElement('iframe');
  document.body.append(marco);
  const hijo = marco.contentWindow!;
  vi.spyOn(hijo, 'close').mockImplementation(() => {});
  const abrir = vi.spyOn(window, 'open').mockReturnValue(hijo);
  const enfocarPrincipal = vi.spyOn(window, 'focus').mockImplementation(() => {});
  try {
    await act(async () => porEtiqueta(T.app.escenarioAcoplado).click());
    await act(async () => {
      hijo.dispatchEvent(new (hijo as unknown as typeof globalThis).KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true }));
    });
    expect(paleta()).toBeNull();
    expect(enfocarPrincipal).not.toHaveBeenCalled();
  } finally {
    abrir.mockRestore();
    enfocarPrincipal.mockRestore();
    marco.remove();
  }
});

// ---------- Seams of Lote C: the map feeds Settings → Shortcuts and the palette ----------

it('Settings → Shortcuts lists every entry of the map the web app announces, with this platform\'s keys', async () => {
  await act(async () => porEtiqueta(T.app.ajustes).click());
  await act(async () => { pestanaAjustes(T.ajustes.secciones.atajos).click(); });
  const texto = panelAjustes('atajos').textContent!;
  // jsdom reports no platform, so the keys print as Ctrl+…; ⌘N and the modes stay desktop-only.
  expect(texto).toContain(T.atajos.derecha);
  expect(texto).toContain('Ctrl+Shift+P');
  expect(texto).toContain(T.atajos.deshacer);
  expect(texto).not.toContain(T.atajos['modo:simular']);
  expect(texto).not.toContain(T.atajos.nuevo);
});

it('the palette\'s actions are the map\'s entries, labelled with their keys, and run the same handlers', async () => {
  await abrirConTeclado();
  await escribir(T.atajos.derecha);
  const fila = paleta()!.querySelector('[role="option"]')!;
  expect(fila.querySelector('.nombre')!.textContent).toBe(T.atajos.derecha);
  expect(fila.querySelector('kbd')!.textContent).toBe('Ctrl+Shift+P');
  await teclaPaleta('Enter');
  expect(container.querySelector('.app')!.classList.contains('sin-panel')).toBe(true);
});

it('Settings resets to General when the dialog closes, whichever way it closes (#407, QA must-fix S4)', async () => {
  await act(async () => porEtiqueta(T.app.ajustes).click());
  await act(async () => { pestanaAjustes(T.ajustes.secciones.atajos).click(); });
  expect(panelAjustes('atajos').hidden).toBe(false);

  const dialog = container.querySelector<HTMLDialogElement>('dialog.ajustes')!;
  // jsdom's `close()` stub (above, LILA-381) only flips `.open`; a real `<dialog>` also dispatches
  // a `close` event on every closing path — Esc, the form's own `method="dialog"` submit, and
  // `cerrarDialogo()` alike — which is what `Ajustes.tsx`'s listener reacts to. Dispatching it here
  // exercises that listener the way any of those three paths would in a real browser.
  await act(async () => { dialog.close(); dialog.dispatchEvent(new Event('close')); });
  expect(dialog.open).toBe(false);

  await act(async () => porEtiqueta(T.app.ajustes).click());
  expect(pestanaAjustes(T.ajustes.secciones.general).getAttribute('aria-selected')).toBe('true');
  expect(panelAjustes('general').hidden).toBe(false);
  expect(panelAjustes('atajos').hidden).toBe(true);
});

it('roots, labels and unnamed flows stay out; lanes, flows and annotations are found by type or text in Spanish (#410, QA of #438)', async () => {
  localStorage.setItem('lila.idioma', 'es');
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  await abrirConTeclado();
  await escribir('carril');
  expect(opciones()).toEqual(['Ventas']);
  await escribir('flujo');
  expect(opciones()).toEqual(['Sí']);
  await escribir('llamar');
  expect(opciones()).toEqual(['Llamar al cliente']);
  for (const fuera of ['raíz', 'plano', 'flow_2']) {
    await escribir(fuera);
    expect(opciones(), fuera).toEqual([]);
  }
});

it('↑ from the first row wraps to the last and ↓ back to the first; a click picks a row (#410)', async () => {
  await abrirConTeclado();
  const filas = () => [...paleta()!.querySelectorAll('[role="option"]')];
  const activa = () => campoPaleta().getAttribute('aria-activedescendant');
  expect(activa()).toBe(filas()[0]!.id);
  await teclaPaleta('ArrowUp');
  expect(activa()).toBe(filas().at(-1)!.id);
  expect(filas().at(-1)!.getAttribute('aria-selected')).toBe('true');
  await teclaPaleta('ArrowDown');
  expect(activa()).toBe(filas()[0]!.id);
  const resultados = filas().find((f) => f.querySelector('.nombre')!.textContent === T.app.modos.resultados)!;
  await act(async () => { (resultados as HTMLElement).click(); });
  expect(paleta()).toBeNull();
  expect(modoActivo()).toBe(T.app.modos.resultados);
});

it('Enter that confirms an IME composition does not pick a row (#410)', async () => {
  await abrirConTeclado();
  await act(async () => { campoPaleta().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })); });
  expect(paleta()?.open).toBe(true);
});

it('the palette does not open while a file operation holds the app (#410, QA of #438)', async () => {
  const pending = deferred<ProjectDocument | null>(); vi.mocked(session.openProject).mockReturnValueOnce(pending.promise);
  await click(T.app.abrir);
  expect(container.querySelector('.zona-modelo')?.hasAttribute('inert')).toBe(true);
  await abrirConTeclado();
  await act(async () => container.querySelector<HTMLButtonElement>('.buscador-boton')!.click());
  expect(paleta()).toBeNull();
  await act(async () => pending.resolve(null));
  await abrirConTeclado();
  expect(paleta()?.open).toBe(true);
});

// --- #455: modelling without simulating ---

/** A signal intermediate catch event: correct BPMN, outside the simulated subset (E-NOSOP). A message one
 * with one way in and one out is a wait since R-MSG-3. */
const CON_MENSAJE = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="D" targetNamespace="x"><bpmn:process id="Process_mensaje" isExecutable="false">
<bpmn:startEvent id="Start_A"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
<bpmn:intermediateCatchEvent id="Msg_1" name="Wait"><bpmn:incoming>F1</bpmn:incoming><bpmn:outgoing>F2</bpmn:outgoing><bpmn:signalEventDefinition id="Def_1"/></bpmn:intermediateCatchEvent>
<bpmn:endEvent id="End_A"><bpmn:incoming>F2</bpmn:incoming></bpmn:endEvent>
<bpmn:sequenceFlow id="F1" sourceRef="Start_A" targetRef="Msg_1"/><bpmn:sequenceFlow id="F2" sourceRef="Msg_1" targetRef="End_A"/>
</bpmn:process></bpmn:definitions>`;
// Model: over the canvas; Simulate and Results: next to «Scenario ▾» (QA of #603).
const chipsDelLienzo = () => [...container.querySelectorAll('.zona-modelo .chips-validacion .chip, .c5-subbarra .chips-validacion .chip')].map((c) => c.textContent);

it('an unsupported construct is a warning in Model, an error in Simulate, and only Run fails (#455)', async () => {
  await click(T.app.modos.modelar);
  await reparsear(CON_MENSAJE);
  // No error while modelling: the unsupported construct is a warning, and so is what follows from
  // it (#722: the end behind it is E-INALCANZABLE because the parser left Msg_1 out of the graph).
  expect(chipsDelLienzo()).toEqual([T.app.avisos(2)]);
  const marcadores = (mocks.validacion.mock.calls.at(-1)![0] as { marcadores: Map<string, { nivel: string; mensajes: string[] }> }).marcadores;
  expect([...marcadores.keys()]).toEqual(['Msg_1', 'End_A']);
  expect(marcadores.get('Msg_1')).toEqual({ nivel: 'aviso', mensajes: [expect.stringContaining('not supported by the simulator')] });
  expect(marcadores.get('End_A')).toEqual({ nivel: 'aviso', mensajes: ['End_A: the node is not reachable from any start event.'] });

  await click(T.app.modos.simular);
  expect(chipsDelLienzo()).toEqual([T.app.errores(2)]);

  // Run goes through the gate with this model, and the gate's E-NOSOP (pinned for real in
  // `simulationGate.test.ts`) stops it before the Worker.
  mocks.gate.mockRejectedValueOnce(new Error('E-NOSOP: Msg_1'));
  await click(T.app.ejecutar);
  expect(mocks.gate.mock.calls.at(-1)![0]).toContain('Msg_1');
  expect(mocks.worker).not.toHaveBeenCalled();
  expect(container.textContent).toContain('E-NOSOP: Msg_1');
});

// ---------- Structural errors while editing (#722) ----------

/** A valid start → task → end, plus `extra` inside the process. */
const conExtra = (extra: string): string => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="D" targetNamespace="x"><bpmn:process id="Process_722" isExecutable="false">
<bpmn:startEvent id="Start_A"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
<bpmn:task id="Task_A" name="Prepare"><bpmn:incoming>F1</bpmn:incoming><bpmn:outgoing>F2</bpmn:outgoing></bpmn:task>
<bpmn:endEvent id="End_A"><bpmn:incoming>F2</bpmn:incoming></bpmn:endEvent>
<bpmn:sequenceFlow id="F1" sourceRef="Start_A" targetRef="Task_A"/><bpmn:sequenceFlow id="F2" sourceRef="Task_A" targetRef="End_A"/>
${extra}</bpmn:process></bpmn:definitions>`;
const ultimaValidacion = () => mocks.validacion.mock.calls.at(-1)![0] as { errores: number; avisos: number; marcadores: Map<string, { nivel: string; mensajes: string[] }> };

it('a task no flow reaches is an error while editing, named by its name, without running (#722)', async () => {
  await click(T.app.modos.modelar);
  await reparsear(conExtra(''));
  expect(ultimaValidacion().errores).toBe(0);
  expect(container.querySelector('.chip.error')).toBeNull();

  await reparsear(conExtra('<bpmn:task id="Activity_14428r5" name="Review order"/>'));
  // The canvas chip, the status bar's count and the marker on the task: all before any Run.
  expect(chipsDelLienzo()).toContain(T.app.errores(1));
  expect(container.querySelector('.estado')?.textContent ?? container.textContent).toContain(T.app.errores(1));
  expect([...ultimaValidacion().marcadores]).toEqual([
    ['Activity_14428r5', { nivel: 'error', mensajes: ['Review order (Activity_14428r5): the node is not reachable from any start event.'] }],
  ]);
  expect(mocks.gate).not.toHaveBeenCalled();
  expect(mocks.worker).not.toHaveBeenCalled();

  // QA of #722: with a warning listed first, «1 error» still goes to the unreachable task and
  // «1 warning» to the task with the warning.
  await act(async () => { mocks.problemas = [{ ruta: 'elements.Task_A', mensaje: 'no parameters', severidad: 'warning' }]; mocks.scenarioChange(); });
  expect(chipsDelLienzo()).toEqual([T.app.errores(1), T.app.avisos(1)]);
  await click(T.app.errores(1));
  expect(mocks.seleccionar).toHaveBeenLastCalledWith('Activity_14428r5');
  await click(T.app.avisos(1));
  expect(mocks.seleccionar).toHaveBeenLastCalledWith('Task_A');
  await act(async () => { mocks.problemas = []; mocks.scenarioChange(); });

  // In Simulate it is the same error (the panel's own list is pinned in `ScenarioPanel.test.tsx`
  // and `modeloEnVivo.test.ts`: this suite mocks the panel).
  await click(T.app.modos.simular);
  expect(chipsDelLienzo()).toEqual([T.app.errores(1)]);

  // Connecting it clears the error with the next reparse.
  await reparsear(conExtra(''));
  expect(ultimaValidacion().errores).toBe(0);
});

it('what flow never reaches by design is not flagged: boundary timer, annotation, data object (#722)', async () => {
  await click(T.app.modos.modelar);
  await reparsear(conExtra(`<bpmn:boundaryEvent id="Limit" attachedToRef="Task_A"><bpmn:outgoing>F3</bpmn:outgoing><bpmn:timerEventDefinition id="TD"/></bpmn:boundaryEvent>
<bpmn:endEvent id="End_Late"><bpmn:incoming>F3</bpmn:incoming></bpmn:endEvent><bpmn:sequenceFlow id="F3" sourceRef="Limit" targetRef="End_Late"/>
<bpmn:textAnnotation id="Note"><bpmn:text>note</bpmn:text></bpmn:textAnnotation><bpmn:association id="Assoc" sourceRef="Task_A" targetRef="Note"/>
<bpmn:dataObjectReference id="Data" dataObjectRef="DO"/><bpmn:dataObject id="DO"/>`));
  expect(ultimaValidacion().errores).toBe(0);
  expect([...ultimaValidacion().marcadores.keys()]).not.toEqual(expect.arrayContaining(['Limit', 'End_Late', 'Note', 'Data']));
});

it('the Bizagi sample A.3.0 shows its unreachable tasks on import, by name (#722)', async () => {
  const { readFileSync } = await import('node:fs');
  const a30 = readFileSync('examples/bizagi-exports/bizagi-miwg-A.3.0-roundtrip.bpmn', 'utf8');
  await click(T.app.modos.modelar);
  await reparsear(a30);
  const mensajes = [...ultimaValidacion().marcadores.values()].flatMap((m) => m.mensajes);
  const inalcanzables = mensajes.filter((m) => m.endsWith('the node is not reachable from any start event.'));
  expect(inalcanzables).toHaveLength(5);
  // Named, with the id behind: none is the bare `_<uuid>: …` Run used to print.
  for (const m of inalcanzables) expect(m).toMatch(/^.+ \(_[0-9a-f-]{36}\): the node/);
  // In Model they follow the two unsupported boundary events that cause them (warnings, #455)…
  expect(chipsDelLienzo()).toEqual([T.app.avisos(ultimaValidacion().avisos)]);
  expect(ultimaValidacion().avisos).toBeGreaterThanOrEqual(7);
  // …and in Simulate they are the errors Run raises.
  await click(T.app.modos.simular);
  expect(ultimaValidacion().errores).toBe(7);
});

it('boundary events and the lane wait for a fitting selection, and say which (#456)', async () => {
  await click(T.app.modos.modelar);
  const borde = figuras().find((b) => b.textContent!.startsWith(T.paleta.figuras.bordeTemporizador))!;
  expect(borde.disabled).toBe(true);
  expect(borde.title).toBe(T.paleta.requiereActividad(T.paleta.figuras.bordeTemporizador));
  const carril = figuras().find((b) => b.textContent!.startsWith(T.paleta.figuras.carril))!;
  expect(carril.disabled).toBe(true);
  expect(carril.title).toBe(T.paleta.requiereContenedor(T.paleta.figuras.carril));
  expect(carril.draggable).toBe(false);
  // The rest of the palette is not held back by the selection.
  expect(figuras().find((b) => b.title === T.paleta.figuras.tareaManual)!.disabled).toBe(false);
});

// ---------- Align and distribute (#453) ----------

it('the canvas group aligns and distributes when bpmn-js would move something; keys and ⌘K too, in Model only (#453)', async () => {
  const boton = (id: AtajoId) => container.querySelector<HTMLButtonElement>(`.alinear-grupo button[aria-label="${T.atajos[id as keyof typeof T.atajos]}"]`)!;
  const seleccionar = async (alinear: boolean, distribuir: boolean) => { mocks.alineable.mockReturnValue({ alinear, distribuir }); await act(async () => mocks.seleccionCambio()); };
  const altShift = (letra: string) => ({ key: letra, code: `Key${letra}`, altKey: true, shiftKey: true });
  // Simulate: no group, the keys stay the browser's and ⌘K offers nothing to align.
  await seleccionar(true, true);
  expect(container.querySelector('.alinear-grupo')).toBeNull();
  expect(await pulsar(svgLienzo(), altShift('T'))).toBe(false);
  await abrirConTeclado();
  await escribir(T.atajos.alinearArriba);
  expect(opciones()).toEqual([]);
  await teclaPaleta('Escape');
  expect(mocks.alinear).not.toHaveBeenCalled();

  await click(T.app.modos.modelar);
  await seleccionar(false, false);
  expect(boton('alinearArriba').disabled).toBe(true);
  await seleccionar(true, false);
  expect(boton('alinearArriba').disabled).toBe(false);
  expect(boton('distribuirHorizontal').disabled).toBe(true);
  await seleccionar(true, true);
  expect(boton('distribuirHorizontal').disabled).toBe(false);
  await act(async () => boton('alinearArriba').click());
  expect(mocks.alinear).toHaveBeenLastCalledWith('top');
  // ⌥⇧H on a Mac types «Ó»: the key is matched by its position. It never reaches the canvas:
  // bpmn-js's token simulation toggles on a T with any modifier and would lock it.
  const alLienzo = vi.fn();
  svgLienzo().addEventListener('keydown', alLienzo);
  expect(await pulsar(svgLienzo(), { key: 'Ó', code: 'KeyH', altKey: true, shiftKey: true })).toBe(true);
  expect(mocks.alinear).toHaveBeenLastCalledWith('horizontal');
  expect(await pulsar(svgLienzo(), altShift('T'))).toBe(true);
  expect(mocks.alinear).toHaveBeenLastCalledWith('top');
  expect(alLienzo).not.toHaveBeenCalled();
  await abrirConTeclado();
  await escribir(T.atajos.distribuirVertical);
  expect(opciones()).toEqual([T.atajos.distribuirVertical]);
  await teclaPaleta('Enter');
  expect(mocks.alinear).toHaveBeenLastCalledWith('vertical');
  // Aligning, but nothing to distribute: the palette offers only the first.
  await seleccionar(true, false);
  await abrirConTeclado();
  await escribir(T.atajos.distribuirVertical);
  expect(opciones()).toEqual([]);
});

// ---------- Simulate dock (#394) ----------

const divisorDock = () => container.querySelector<HTMLElement>('.divisor-dock[role="separator"]')!;

it('a run from Simulate lands in Results; the table keeps its tab and its collapsed state (Lote M)', async () => {
  // The startup reparse (150 ms) bumps the revision and would make a run stale mid-test: wait it
  // out first, like «valida antes del Worker…» (#494).
  await esperarReparse();
  // No table outside Results.
  expect(dock()).toBeNull();
  await click(T.app.modos.resultados);
  // Before any run: the card invites to simulate, on the map.
  expect(container.querySelector('.c5-tarjeta')!.textContent).toContain(T.c5.resultados.vacioTitulo('AS-IS'));
  await act(async () => mocks.dock!.onPestana('log'));
  expect(await pulsar(document.body, mod('j'))).toBe(true);
  expect(conClase('sin-dock')).toBe(true);
  expect(dock()!.dataset['plegada']).toBe('true');
  await click(T.app.modos.simular);
  await click(T.app.ejecutar);
  expect(modoActivo()).toBe(T.app.modos.resultados);
  expect(container.querySelector('.c5-tarjeta')).toBeNull();
  // A collapsed table stays collapsed: the summary and the map are what the run opens on.
  expect(conClase('sin-dock')).toBe(true);
  expect(dock()!.dataset['pestana']).toBe('log');
  expect(container.querySelector('[data-mock="resumen"]')).not.toBeNull();
  expect(JSON.parse(localStorage.getItem('lila.paneles')!).resultados.dock).toBe(false);
});

it('picking a task in the table selects and centres it on the canvas (Lote M)', async () => {
  mocks.worker.mockResolvedValue(conCuello('Task_Preparar'));
  await ejecutarTrasReparse();
  await act(async () => mocks.dock!.onSeleccionar(mocks.dock!.corrida!.result.bottlenecks[0]!.elementId));
  expect(mocks.seleccionar).toHaveBeenCalledWith('Task_Preparar', { centrar: true });
});

it('the table divider resizes it by drag and arrows, remembers the height and collapses it with Enter (#394)', async () => {
  await click(T.app.modos.resultados);
  const alto = () => appEl().style.getPropertyValue('--dock-alto');
  expect(alto()).toBe('240px');
  expect(divisorDock().getAttribute('aria-orientation')).toBe('horizontal');
  expect(divisorDock().getAttribute('aria-controls')).toBe(dock()!.id);
  // Dragging up makes it taller; the limits are 120 and the window height minus 360 (jsdom: 768).
  expect(window.innerHeight).toBe(768);
  const puntero = (tipo: string, clientY: number) => act(async () => {
    divisorDock().dispatchEvent(new MouseEvent(tipo, { bubbles: true, clientY, clientX: 5, button: 0 }));
  });
  await puntero('pointerdown', 600); await puntero('pointermove', 500);
  expect(alto()).toBe('340px');
  await puntero('pointermove', -2000);
  expect(alto()).toBe('408px');
  expect(divisorDock().getAttribute('aria-valuemax')).toBe('408');
  await puntero('pointermove', 2000); await puntero('pointerup', 2000);
  expect(alto()).toBe('120px');
  expect(localStorage.getItem('lila.dockAlto')).toBe('120');
  // ArrowUp moves the divider up: a taller dock, 16 px a step. Left and right do nothing here.
  expect(await pulsar(divisorDock(), { key: 'ArrowUp' })).toBe(true);
  expect(alto()).toBe('136px');
  expect(await pulsar(divisorDock(), { key: 'ArrowLeft' })).toBe(false);
  expect(localStorage.getItem('lila.dockAlto')).toBe('136');
  await remontar();
  expect(alto()).toBe('136px');
  localStorage.setItem('lila.dockAlto', '5');
  await remontar();
  expect(alto()).toBe('120px');
  // Enter collapses it (the divider stays to bring it back).
  await click(T.app.modos.resultados);
  await pulsar(divisorDock(), { key: 'Enter' });
  expect(conClase('sin-dock')).toBe(true);
  expect(divisorDock()).not.toBeNull();
  await act(async () => { divisorDock().dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  expect(conClase('sin-dock')).toBe(false);
});

it('the table is remembered: collapsed in Results stays collapsed after a trip to Model, and its tab too (#394)', async () => {
  await click(T.app.modos.resultados);
  await act(async () => mocks.dock!.onPestana('avisos'));
  await pulsar(document.body, mod('j'));
  expect(conClase('sin-dock')).toBe(true);
  await click(T.app.modos.modelar);
  // Only Results draws it.
  expect(dock()).toBeNull();
  expect(container.querySelector('.divisor-dock')).toBeNull();
  expect(conClase('sin-dock')).toBe(false);
  await click(T.app.modos.resultados);
  expect(conClase('sin-dock')).toBe(true);
  await pulsar(document.body, mod('j'));
  expect(dock()!.dataset['pestana']).toBe('avisos');
  await remontar();
  await click(T.app.modos.resultados);
  expect(conClase('sin-dock')).toBe(false);
  localStorage.setItem('lila.paneles', JSON.stringify({ resultados: { dock: false } }));
  await remontar();
  await click(T.app.modos.resultados);
  expect(conClase('sin-dock')).toBe(true);
});

it('⌘J toggles the table in Results only, and the palette offers it there (#394)', async () => {
  await click(T.app.modos.resultados);
  expect(etiqueta(atajoPorId('dock'), false)).toBe('Ctrl+J');
  expect(await pulsar(svgLienzo(), { key: 'j', ctrlKey: true })).toBe(true);
  expect(conClase('sin-dock')).toBe(true);
  expect(await pulsar(document.body, mod('j'))).toBe(true);
  expect(conClase('sin-dock')).toBe(false);
  await abrirConTeclado();
  await escribir(T.atajos.dock);
  expect(opciones()).toEqual([T.atajos.dock]);
  await teclaPaleta('Enter');
  expect(conClase('sin-dock')).toBe(true);
  await click(T.app.modos.modelar);
  await pulsar(document.body, mod('j'));
  expect(JSON.parse(localStorage.getItem('lila.paneles')!).modelar.dock).toBe(true);
  await abrirConTeclado();
  await escribir(T.atajos.dock);
  expect(opciones()).toEqual([]);
});

/** Plays a window resize to `alto` px (jsdom's `innerHeight` is a plain writable property). */
async function altoDeVentana(alto: number): Promise<void> {
  await act(async () => { Object.defineProperty(window, 'innerHeight', { value: alto, configurable: true, writable: true }); window.dispatchEvent(new Event('resize')); });
}

it('the dock never takes the canvas: its height is bounded by the window, saved or resized (QA of #394)', async () => {
  const alto = () => appEl().style.getPropertyValue('--dock-alto');
  try {
    localStorage.setItem('lila.dockAlto', '640');
    await altoDeVentana(1200);
    await remontar();
    await click(T.app.modos.resultados);
    expect(alto()).toBe('640px');
    // 1280×800, 1024×768, 1024×600 and Electron's 360 px floor: at least ~160 px of canvas stays.
    for (const [ventana, esperado] of [[800, 440], [768, 408], [600, 240], [360, 120]] as const) {
      await altoDeVentana(ventana);
      expect(alto(), String(ventana)).toBe(`${esperado}px`);
      expect(divisorDock().getAttribute('aria-valuenow'), String(ventana)).toBe(String(esperado));
    }
    // The saved preference is kept: a taller window gives it back.
    expect(localStorage.getItem('lila.dockAlto')).toBe('640');
    await altoDeVentana(1200);
    expect(alto()).toBe('640px');
    // Restoring a saved 640 into a small window draws it bounded too.
    await altoDeVentana(600);
    await remontar();
    await click(T.app.modos.resultados);
    expect(alto()).toBe('240px');
  } finally {
    await altoDeVentana(768);
  }
});

it('the View menu lists the table in Results only; collapsing it with the focus inside sends the focus to its divider (QA of #394)', async () => {
  await click(T.app.modos.resultados);
  const item = () => container.querySelector<HTMLButtonElement>('.menu-vista > div > [data-region="dock"]');
  expect(item()!.textContent).toContain(T.app.regiones.dock);
  await act(async () => item()!.click());
  expect(conClase('sin-dock')).toBe(true);
  await act(async () => item()!.click());
  expect(conClase('sin-dock')).toBe(false);
  // Focus on the table's header, ⌘J: collapsed, the header stays, and so does the focus.
  const boton = dock()!.querySelector('button')!;
  await act(async () => boton.focus());
  await pulsar(document.activeElement!, mod('j'));
  expect(conClase('sin-dock')).toBe(true);
  expect(document.activeElement).toBe(boton);
  await click(T.app.modos.modelar);
  expect(item()).toBeNull();
  // Outside Simulate ⌘J / Ctrl+J is not taken: the browser keeps it (Downloads).
  expect(await pulsar(document.body, { key: 'j', ctrlKey: true })).toBe(false);
});

it('a failed run opens the table on Warnings (QA of #394)', async () => {
  await click(T.app.modos.resultados);
  await act(async () => mocks.dock!.onPestana('log'));
  mocks.gate.mockRejectedValueOnce(new Error('E-NOSOP: Task_1'));
  await click(T.app.ejecutar);
  expect(dock()!.dataset['pestana']).toBe('avisos');
});

// ---------- the open project changed on disk (#539) ----------

/**
 * Mounts the app again on a session that has the desktop's `onExternalChange`/`reload`; `avisar`
 * plays main's watcher reporting a change Lila did not make.
 */
async function montarConVigilancia(): Promise<{ avisar: () => Promise<void>; reload: ReturnType<typeof vi.fn> }> {
  let avisar: () => void = () => {};
  const reload = vi.fn();
  session = { ...session, onExternalChange: (cb: () => void) => { avisar = cb; return () => {}; }, reload } as unknown as ProjectSessionStore;
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<App store={session} />));
  await click(T.app.modos.simular);
  return { avisar: async () => { await act(async () => { avisar(); await new Promise((r) => setTimeout(r, 0)); }); }, reload };
}
const avisoCambioExterno = () => [...container.querySelectorAll('[role="alert"]')].find((n) => n.textContent?.includes(T.app.cambioExterno));

it('a change on disk with nothing unsaved reloads, keeping the mode, the process and the scenario on screen (#539)', async () => {
  const { avisar, reload } = await montarConVigilancia();
  lienzoQueRecuerda();
  await nuevoProcesoConNombre('Cobro');
  await click(T.app.guardar);
  const guardado = vi.mocked(session.saveProject).mock.calls.at(-1)![0];
  await abrirEscenarios();
  await act(async () => { filaRail(T.proyecto.escenarioToBe).click(); });
  // An agent renames the second process's diagram through the CLI.
  const deFuera: ProjectDocument = { ...guardado, processes: guardado.processes!.map((p) => ({ ...p, model: { ...p.model, xml: p.model.xml.replace('name="Cobro"', 'name="Cobro por agente"') } })) };
  reload.mockResolvedValue(deFuera);

  await avisar();
  // The reload parses the BPMN for real: wait for it to put the second process back on the canvas.
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(mocks.abrir.mock.calls.at(-1)![0]).toContain('name="Cobro por agente"');
  });

  expect(reload).toHaveBeenCalledOnce();
  expect(avisoCambioExterno()).toBeUndefined();
  expect(pestanasProceso().map((b) => b.textContent)).toEqual([T.app.proyectoDemo, 'Cobro']);
  expect(pestanasProceso()[1]!.getAttribute('aria-current')).toBe('true');
  expect(container.querySelector('.estado')!.textContent).toContain(T.proyecto.escenarioToBe);
  expect(modoActivo()).toBe(T.app.modos.simular); // Still in Simulate.
  // Reloaded is saved: nothing asks before closing.
  expect(vi.mocked(session.setDirty!).mock.calls.at(-1)).toEqual([false]);
});

it('with unsaved changes it asks: «Keep mine» keeps them, «Reload» reads the file again (#539)', async () => {
  const { avisar, reload } = await montarConVigilancia();
  reload.mockResolvedValue(null);
  await act(async () => mocks.scenarioChange({ version: 1, name: 'AS-IS editado' }));
  expect(vi.mocked(session.setDirty!).mock.calls.at(-1)).toEqual([true]);

  await avisar();
  const aviso = avisoCambioExterno();
  expect(aviso).toBeDefined();
  expect(reload).not.toHaveBeenCalled();
  const botones = [...aviso!.querySelectorAll('button')];
  expect(botones.map((b) => b.textContent)).toEqual([T.app.recargarCambioExterno, T.app.mantenerMios]);
  expect(botones.every((b) => b.type === 'button')).toBe(true); // Reachable and pressed by keyboard.

  await click(T.app.mantenerMios);
  expect(avisoCambioExterno()).toBeUndefined();
  expect(mocks.enfocar).toHaveBeenCalledOnce(); // The button went away: the focus goes to the canvas.
  expect(reload).not.toHaveBeenCalled();
  expect(vi.mocked(session.setDirty!).mock.calls.at(-1)).toEqual([true]);

  await avisar();
  await click(T.app.recargarCambioExterno);
  expect(reload).toHaveBeenCalledOnce();
  expect(avisoCambioExterno()).toBeUndefined();
  expect(mocks.enfocar).toHaveBeenCalledTimes(2);
  // `null`: the file is gone from disk; the store already took it off the recents.
  expect(container.textContent).toContain(T.app.errorRecienteAusente);
});

it('an automatic reload gives the focus back to the canvas only if it had it (#539)', async () => {
  const { avisar, reload } = await montarConVigilancia();
  reload.mockImplementation(async () => vi.mocked(session.saveProject).mock.calls.at(-1)?.[0] ?? null);
  await click(T.app.guardar);
  const svg = container.querySelector<SVGSVGElement>('.djs-container svg')!;
  mocks.enfocar.mockClear();

  await act(async () => svg.focus());
  expect(document.activeElement).toBe(svg);
  await avisar();
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(mocks.enfocar).toHaveBeenCalledOnce();
  });
  expect(reload).toHaveBeenCalledOnce();

  // With the focus elsewhere (a field, a button) a reload leaves it to the user.
  await act(async () => porEtiqueta(T.procesos.nuevo).focus());
  await avisar();
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(reload).toHaveBeenCalledTimes(2);
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
  expect(mocks.enfocar).toHaveBeenCalledOnce();
});


it('an automatic reload selects the same element again in the new import (QA of #539)', async () => {
  const { avisar, reload } = await montarConVigilancia();
  reload.mockImplementation(async () => vi.mocked(session.saveProject).mock.calls.at(-1)?.[0] ?? null);
  await click(T.app.guardar);
  // The canvas reported `Task_TomarPedido` selected (the properties panel shows it).
  mocks.seleccionados = [{ id: 'Task_TomarPedido' }];
  await act(async () => { mocks.onSeleccion('Task_TomarPedido'); });
  mocks.abrir.mockClear();
  mocks.seleccionar.mockClear();

  await avisar();
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(mocks.seleccionar).toHaveBeenCalledWith(['Task_TomarPedido']);
  });
  expect(reload).toHaveBeenCalledOnce();
  // After the import, against its new elements: `Modeler.abrir` cleared the old selection, and
  // `seleccionar` finds the id in the reloaded diagram (or does nothing when it is gone).
  expect(mocks.abrir.mock.invocationCallOrder[0]!).toBeLessThan(mocks.seleccionar.mock.invocationCallOrder[0]!);

  // Several selected (`onSeleccion` says none, #568): all of them, in one selection.
  mocks.seleccionados = [{ id: 'Task_TomarPedido' }, { id: 'Task_Preparar' }];
  await act(async () => { mocks.onSeleccion(null); });
  mocks.seleccionar.mockClear();
  await avisar();
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(mocks.seleccionar).toHaveBeenCalledWith(['Task_TomarPedido', 'Task_Preparar']);
  });
  expect(mocks.seleccionar).toHaveBeenCalledOnce();

  // Nothing selected before: nothing is selected after.
  mocks.seleccionados = [];
  await act(async () => { mocks.onSeleccion(null); });
  mocks.seleccionar.mockClear();
  await avisar();
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(reload).toHaveBeenCalledTimes(3);
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  expect(mocks.seleccionar).not.toHaveBeenCalled();
});

it('after «Keep mine», a save refused with E-CAMBIO-EXTERNO offers «Reload» next to the error (#568)', async () => {
  const { avisar, reload } = await montarConVigilancia();
  reload.mockResolvedValue(null);
  await act(async () => mocks.scenarioChange({ version: 1, name: 'AS-IS editado' }));
  await avisar();
  await click(T.app.mantenerMios);
  expect(avisoCambioExterno()).toBeUndefined();
  // The next save meets the disk's guard, as before there was a watcher.
  vi.mocked(session.saveProject).mockRejectedValueOnce(new Error(T.almacen.errorCambioExterno('pedido.lila')));
  await click(T.app.guardar);
  const error = [...container.querySelectorAll('footer.estado [role="alert"].error')].find((n) => n.textContent?.startsWith('E-CAMBIO-EXTERNO'));
  expect(error).toBeDefined();
  const recargar = [...error!.querySelectorAll('button')];
  expect(recargar.map((b) => [b.textContent, b.type])).toEqual([[T.app.recargarCambioExterno, 'button']]);
  expect(reload).not.toHaveBeenCalled();
  await act(async () => recargar[0]!.click());
  expect(reload).toHaveBeenCalledOnce();
  // The reload took the error's place (here the file is gone from disk).
  expect(container.textContent).not.toContain('E-CAMBIO-EXTERNO');
  expect(container.textContent).toContain(T.app.errorRecienteAusente);
  // Another error has no such button.
  vi.mocked(session.saveProject).mockRejectedValueOnce(new Error('E-ARCHIVO-OCUPADO: boom'));
  await click(T.app.guardar);
  expect(container.querySelector('footer.estado [role="alert"].error button')).toBeNull();
});

it('the status bar shows the seed of the run on screen, not only the scenario\'s (QA of #539)', async () => {
  const { avisar, reload } = await montarConVigilancia();
  const pedido = decodeLila(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../examples/pedido.lila')));
  const nombre = 'as-is.scenario.json';
  const escenario = pedido.scenarios[nombre] as { run: Record<string, unknown> };
  expect(escenario.run.seed).toBe(42);
  // An agent ran AS-IS with `--seed 7` (short, so the test stays fast) and saved the run.
  const entradas = { ...escenario, run: { ...escenario.run, seed: 7, duration: 600, warmup: 0, replications: 1 } };
  const { ir: irPedido } = await parseBpmn(pedido.model.xml, { scenarios: Object.values(pedido.scenarios) });
  const result = simulate(irPedido, entradas as unknown as Parameters<typeof simulate>[1], { log: false });
  const corrida = { id: 'run-agente', scenarioName: nombre, result,
    inputs: { modelRevision: pedido.model.revision, scenarioRevision: pedido.scenarioRevisions[nombre] ?? 0, xml: pedido.model.xml, scenario: entradas } };
  reload.mockResolvedValue({ ...pedido, runs: [corrida] });

  await avisar();
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(container.querySelector('.estado')!.textContent).toContain(T.app.semilla('7'));
  });
  expect(container.querySelector('.estado')!.textContent).not.toContain(T.app.semilla('42'));
});

// ---------- Lote M, C5: results on the map, Space, compare from a duplicate ----------

it('Space plays and pauses the tokens on the Results map, never while typing, on a button, or outside Results (Lote M)', async () => {
  await esperarReparse();
  // Outside Results Space is not taken.
  expect(await pulsar(document.body, { key: ' ', code: 'Space' })).toBe(false);
  await click(T.app.ejecutar);
  expect(modoActivo()).toBe(T.app.modos.resultados);
  // The time bar is on the map from the start: one key, no click.
  const tiempo = () => container.querySelector<HTMLElement>('[data-mock="tiempo"]')!;
  expect(tiempo().dataset['reproduciendo']).toBe('false');
  expect(await pulsar(document.body, { key: ' ', code: 'Space' })).toBe(true);
  expect(tiempo().dataset['reproduciendo']).toBe('true');
  // On a focused button Space is the button's own key.
  const capa = container.querySelector<HTMLButtonElement>('.c5-capas button')!;
  expect(await pulsar(capa, { key: ' ', code: 'Space' })).toBe(false);
  expect(await pulsar(selectIdioma(), { key: ' ', code: 'Space' })).toBe(false);
  expect(tiempo().dataset['reproduciendo']).toBe('true');
  expect(await pulsar(svgLienzo(), { key: ' ', code: 'Space' })).toBe(true);
  expect(tiempo().dataset['reproduciendo']).toBe('false');
  // The «Tokens» layer off takes the bar away, and Space with it.
  await click(T.c5.resultados.tokens);
  expect(container.querySelector('[data-mock="tiempo"]')).toBeNull();
  expect(await pulsar(document.body, { key: ' ', code: 'Space' })).toBe(false);
});

it('Duplicate + Simulate opens the copy compared with the scenario it came from; Close comparison goes back to the map (#581, design 06)', async () => {
  await esperarReparse();
  await abrirEscenarios();
  await act(async () => { [...container.querySelectorAll<HTMLButtonElement>('.c5-escenario-acciones button')].find((b) => b.textContent === T.c5.escenario.duplicar)!.click(); });
  const campo = container.querySelector<HTMLInputElement>('.c5-escenario-campo')!;
  teclear(campo, 'TO-BE');
  await act(async () => { campo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  // Duplicate leaves Results for Simulate (the copy is made to be changed): here we are already.
  expect(modoActivo()).toBe(T.app.modos.simular);
  await click(T.app.ejecutar);
  // The copy ran; AS-IS had no run, so it is simulated for the comparison (same seed: its own).
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((listo) => { setTimeout(listo, 200); }); });
  expect(mocks.gate.mock.calls.map((c) => c[1])).toEqual(['as-is (copy).scenario.json', 'as-is.scenario.json']);
  expect(modoActivo()).toBe(T.app.modos.resultados);
  expect(container.querySelector('[data-mock="comparar"]')!.textContent).toBe('AS-IS vs TO-BE');
  expect(conClase('sin-panel')).toBe(true);
  expect(dock()).toBeNull();
  // A second run of the copy does not reopen a comparison that was closed.
  await click(`${T.c5.comparar.cerrar} ✕`);
  expect(container.querySelector('[data-mock="comparar"]')).toBeNull();
  expect(dock()).not.toBeNull();
  await click(T.app.ejecutar);
  await act(async () => { await new Promise((listo) => { setTimeout(listo, 50); }); });
  expect(container.querySelector('[data-mock="comparar"]')).toBeNull();
});

it('a side that fails to run shows its card with «Fix it in Simulate» instead of looping (design 06)', async () => {
  await esperarReparse();
  await click(T.app.ejecutar);
  mocks.gate.mockRejectedValue(new Error('E-SIN-RECURSO: Task_1'));
  await compararCon('TO-BE 3 cashiers');
  const tarjeta = container.querySelector('.c5-tarjeta.error')!;
  expect(tarjeta.textContent).toContain(T.c5.comparar.errorTitulo('TO-BE 3 cashiers'));
  expect(tarjeta.textContent).toContain('E-SIN-RECURSO');
  // Tried once: no retry loop.
  expect(mocks.gate.mock.calls.filter((c) => c[1] === 'to-be-3-cajeros.scenario.json')).toHaveLength(1);
  await act(async () => [...tarjeta.querySelectorAll('button')].find((b) => b.textContent === T.c5.comparar.corregir)!.click());
  expect(modoActivo()).toBe(T.app.modos.simular);
  expect(container.querySelector('.c5-escenario-boton')!.textContent).toContain('TO-BE 3 cashiers');
});

it('reopening a project puts each base scenario before the ones that extend it, and opens on the base (#581)', async () => {
  const xml = seedModelXml();
  const parsed = await parseBpmn(xml);
  // The engine stores scenarios sorted by file name: the copy first.
  const doc: ProjectDocument = { version: 1, id: 'orden', name: 'Orden', model: { id: parsed.ir.id, name: 'model.bpmn', xml, revision: 0 },
    scenarios: {
      'as-is (copy).scenario.json': { version: 1, name: 'TO-BE', extends: 'as-is.scenario.json' },
      'as-is.scenario.json': { version: 1, name: 'AS-IS', model: 'model.bpmn', run: { duration: 60 }, elements: {} },
    }, scenarioRevisions: {}, runs: [] };
  vi.mocked(session.openProject).mockResolvedValueOnce(doc);
  await click(T.app.abrir);
  await click(T.app.modos.simular);
  expect(container.querySelector('.c5-escenario-boton')!.textContent).toContain('AS-IS');
  await abrirEscenarios();
  expect([...container.querySelectorAll('.c5-escenario-fila .c5-escenario-nombre')].map((n) => n.firstChild!.textContent)).toEqual(['AS-IS', 'TO-BE']);
});

it('cancelling the run of a comparison side leaves a card with Retry, not «Simulating…» forever (QA of #603)', async () => {
  await esperarReparse();
  await click(T.app.ejecutar);
  const colgada = deferred<typeof done>();
  mocks.worker.mockReturnValueOnce(colgada.promise);
  await compararCon('TO-BE 3 cashiers');
  expect(container.querySelector('.c5-tarjeta')!.textContent).toContain(T.c5.comparar.simulando('TO-BE 3 cashiers'));
  await act(async () => [...container.querySelectorAll<HTMLButtonElement>('.c5-tarjeta button')].find((b) => b.textContent === T.app.cancelar)!.click());
  await act(async () => { await new Promise((listo) => { setTimeout(listo, 50); }); });
  const tarjeta = container.querySelector('.c5-tarjeta')!;
  expect(tarjeta.textContent).toContain(T.c5.comparar.cancelada('TO-BE 3 cashiers'));
  const llamadas = mocks.gate.mock.calls.length;
  await act(async () => [...tarjeta.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === T.c5.resultados.reintentar)!.click());
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((listo) => { setTimeout(listo, 200); }); });
  expect(mocks.gate.mock.calls.length).toBe(llamadas + 1);
  expect(container.querySelector('[data-mock="comparar"]')!.textContent).toBe('AS-IS vs TO-BE 3 cashiers');
});

it('a comparison side that finishes while the person is in another mode leaves them there (QA of #603)', async () => {
  await esperarReparse();
  await click(T.app.ejecutar);
  const lenta = deferred<typeof done>();
  mocks.worker.mockReturnValueOnce(lenta.promise);
  await compararCon('TO-BE 3 cashiers');
  await click(T.app.modos.modelar);
  await act(async () => { lenta.resolve(done); await new Promise((listo) => { setTimeout(listo, 50); }); });
  expect(modoActivo()).toBe(T.app.modos.modelar);
});

it('the Duplicate of the panel header (C1) also records the copy\'s origin: its first run opens compared (QA of #603)', async () => {
  await esperarReparse();
  await act(async () => mocks.duplicarPanel('as-is (copy).scenario.json', { version: 1, name: 'AS-IS (copy)', extends: 'as-is.scenario.json' }));
  await click(T.app.ejecutar);
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((listo) => { setTimeout(listo, 200); }); });
  expect(mocks.gate.mock.calls.map((c) => c[1])).toEqual(['as-is (copy).scenario.json', 'as-is.scenario.json']);
  expect(container.querySelector('[data-mock="comparar"]')!.textContent).toBe('AS-IS vs AS-IS (copy)');
});

it('«▶ Simulate» and ⌘↩ go to the first problem in the panel while the panel counts errors, and run otherwise (Lote M, C1)', async () => {
  await esperarReparse();
  await act(async () => mocks.panel.onConteoProblemas!(2));
  expect(container.querySelector('.ejecutar .c5-insignia')!.textContent).toBe('2');
  await click(T.app.modos.modelar);
  await act(async () => container.querySelector<HTMLButtonElement>('.ejecutar')!.click());
  expect(mocks.gate).not.toHaveBeenCalled();
  expect(modoActivo()).toBe(T.app.modos.simular);
  expect(mocks.panel.irAlProblema).toBe(1);
  await pulsar(document.body, mod('Enter'));
  expect(mocks.panel.irAlProblema).toBe(2);
  expect(mocks.gate).not.toHaveBeenCalled();
  // The panel's own «▶ Simulate» runs through the shell; with no problems the bar runs too.
  await act(async () => mocks.panel.onConteoProblemas!(0));
  expect(container.querySelector('.ejecutar .c5-insignia')).toBeNull();
  await act(async () => { mocks.panel.onSimular!(); });
  expect(mocks.gate).toHaveBeenCalledOnce();
});

it('the badge of «▶ Simulate» counts only the errors (E-*) while the panel is not mounted; warnings still run (Lote M, C1)', async () => {
  await click(T.app.modos.modelar);
  await click(T.app.pestanas.propiedades);
  await act(async () => {
    mocks.problemas = [
      { ruta: 'elements.Task_1', mensaje: 'sin duración', severidad: 'warning' },
      { ruta: 'run.duration', mensaje: 'falta parada', severidad: 'error' },
    ];
    mocks.scenarioChange();
  });
  expect(container.querySelector('.ejecutar .c5-insignia')!.textContent).toBe('1');
  await act(async () => {
    mocks.problemas = [{ ruta: 'elements.Task_1', mensaje: 'sin duración', severidad: 'warning' }];
    mocks.scenarioChange();
  });
  expect(container.querySelector('.ejecutar .c5-insignia')).toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('.ejecutar')!.click());
  expect(mocks.gate).toHaveBeenCalledOnce();
});

it('the panel acknowledging the jump clears it, and Alt+n from Model opens Simulate on step n (Lote M, C1)', async () => {
  await act(async () => mocks.panel.onConteoProblemas!(1));
  await pulsar(document.body, mod('Enter'));
  expect(mocks.panel.irAlProblema).toBe(1);
  await act(async () => mocks.panel.onProblemaAtendido!());
  expect(mocks.panel.irAlProblema).toBeNull();
  await click(T.app.modos.modelar);
  await click(T.app.pestanas.propiedades);
  expect(await pulsar(document.body, { key: '5', code: 'Digit5', altKey: true })).toBe(true);
  expect(modoActivo()).toBe(T.app.modos.simular);
  expect((mocks.panel as { pasoPedido?: string }).pasoPedido).toBe('calendars');
});

it('in Simulate the panel draws its steps in the full-width sub-bar; elsewhere it gets no slot (Lote M, C6)', async () => {
  await click(T.app.modos.simular);
  const ranura = mocks.panel.barraPasos;
  expect(ranura).toBeInstanceOf(HTMLElement);
  expect(ranura!.closest('.c5-subbarra')).not.toBeNull();
  // Next to «Scenario ▾», after its separator, inside the main window.
  expect(container.querySelector('.c5-subbarra .c6-separador')).not.toBeNull();
  expect(container.contains(ranura!)).toBe(true);
  await click(T.app.modos.modelar);
  expect(mocks.panel.barraPasos).toBeNull();
  expect(container.querySelector('.c6-ranura-pasos')).toBeNull();
});

it('in Simulate the panel stays mounted behind Properties, and picking a step brings its tab back (Lote M, C6)', async () => {
  await click(T.app.modos.simular);
  await click(T.app.pestanas.propiedades);
  const simulacion = container.querySelector<HTMLElement>('aside .simulacion');
  expect(simulacion).not.toBeNull();
  expect(simulacion!.hidden).toBe(true);
  expect(mocks.panel.barraPasos).toBeInstanceOf(HTMLElement);
  await act(async () => mocks.panel.onElegirPaso!());
  expect(container.querySelector<HTMLElement>('aside .simulacion')!.hidden).toBe(false);
});

it('Alt+n in the main window opens Simulate on step n while the panel is detached (Lote M, C6; QA of #604)', async () => {
  const marco = document.createElement('iframe');
  document.body.append(marco);
  const hijo = marco.contentWindow!;
  vi.spyOn(hijo, 'close').mockImplementation(() => {});
  const abrir = vi.spyOn(window, 'open').mockReturnValue(hijo);
  try {
    await act(async () => porEtiqueta(T.app.escenarioAcoplado).click());
    expect(mocks.panel.enVentana).toBe(true);
    await click(T.app.modos.modelar);
    expect(await pulsar(document.body, { key: '3', code: 'Digit3', altKey: true })).toBe(true);
    expect(modoActivo()).toBe(T.app.modos.simular);
    expect(mocks.panel.pasoPedido).toBe('routes');
    // The floating panel still draws the main window's sub-bar steps in Simulate (design 1a).
    expect(container.contains(mocks.panel.barraPasos!)).toBe(true);
    await act(async () => (mocks.panel as { onPasoAtendido?: () => void }).onPasoAtendido!());
    // Already in Simulate: the shell asks again, the panel (in its window) moves.
    expect(await pulsar(document.body, { key: '5', code: 'Digit5', altKey: true })).toBe(true);
    expect(mocks.panel.pasoPedido).toBe('calendars');
    // Inside a field of the main window the key is the field's (⌥2 types «@» on macOS).
    await act(async () => (mocks.panel as { onPasoAtendido?: () => void }).onPasoAtendido!());
    const campo = document.createElement('input');
    container.append(campo);
    expect(await pulsar(campo, { key: '2', code: 'Digit2', altKey: true })).toBe(false);
    expect(mocks.panel.pasoPedido).toBeNull();
    campo.remove();
  } finally {
    abrir.mockRestore();
    marco.remove();
  }
});

it('the panel remounts on the step it was on: detaching, docking and coming back from Results (Lote M, C6; QA of #605)', async () => {
  const marco = document.createElement('iframe');
  document.body.append(marco);
  const hijo = marco.contentWindow!;
  vi.spyOn(hijo, 'close').mockImplementation(() => {});
  const abrir = vi.spyOn(window, 'open').mockReturnValue(hijo);
  try {
    await click(T.app.modos.simular);
    await act(async () => mocks.panel.onPasoVisible!('resources'));
    await act(async () => porEtiqueta(T.app.escenarioAcoplado).click());
    expect(mocks.panel.enVentana).toBe(true);
    expect(mocks.panel.pasoInicial).toBe('resources');
    await act(async () => mocks.panel.onPasoVisible!('calendars'));
    const acoplar = [...hijo.document.querySelectorAll('button')].find((b) => b.textContent === T.app.acoplar)!;
    await act(async () => { acoplar.dispatchEvent(new (hijo as unknown as typeof globalThis).MouseEvent('click', { bubbles: true })); });
    expect(mocks.panel.enVentana).toBe(false);
    expect(mocks.panel.pasoInicial).toBe('calendars');
    await click(T.app.modos.resultados);
    await click(T.app.modos.simular);
    expect(mocks.panel.pasoInicial).toBe('calendars');
  } finally {
    abrir.mockRestore();
    marco.remove();
  }
});

it('Simulate shows the step\'s hint over the canvas; Model and Results do not (Lote M, C6, design 1a)', async () => {
  await click(T.app.modos.simular);
  await act(async () => mocks.panel.onPasoVisible!('routes'));
  const chip = container.querySelector('.zona-modelo .c6-chip-lienzo');
  expect(chip?.textContent).toBe(`${T.c6.pasoLienzo(3)}${T.c6.pistasLienzo.routes}`);
  await click(T.app.modos.modelar);
  expect(container.querySelector('.c6-chip-lienzo')).toBeNull();
});

it('the Resources hint mentions lanes only when the diagram has some, never the pool (Lote M, C7)', async () => {
  await click(T.app.modos.simular);
  await act(async () => mocks.panel.onPasoVisible!('resources'));
  // Sample order has pools and no lane (the mocked canvas may have published some earlier).
  await act(async () => publicarCarriles([]));
  const chip = (): string | null | undefined => container.querySelector('.zona-modelo .c6-chip-lienzo')?.textContent;
  expect(chip()).toBe(`${T.c6.pasoLienzo(4)}${T.c6.pistasLienzo.resources}`);
  expect(T.c6.pistasLienzo.resources).not.toMatch(/lane|pool/i);
  try {
    await act(async () => publicarCarriles([{ id: 'Lane_1', nombre: 'Kitchen', nodos: ['Task_A'] }]));
    expect(chip()).toBe(`${T.c6.pasoLienzo(4)}${T.c7.pistaRecursosCarril}`);
    expect(T.c7.pistaRecursosCarril).not.toMatch(/pool/i);
    await act(async () => publicarCarriles([]));
    expect(chip()).toBe(`${T.c6.pasoLienzo(4)}${T.c6.pistasLienzo.resources}`);
  } finally {
    await act(async () => publicarCarriles(null));
  }
});

it('with Properties in front the sub-bar tabs control nothing; Alt+n from the main window focuses the step tab (Lote M, C6)', async () => {
  await click(T.app.modos.simular);
  expect(mocks.panel.cuerpoOculto).toBe(false);
  await click(T.app.pestanas.propiedades);
  expect(mocks.panel.cuerpoOculto).toBe(true);
  // The shell's Alt+n (here from Model) focuses the tab the panel draws in the slot once it is the open one.
  await click(T.app.modos.modelar);
  expect(await pulsar(document.body, { key: '4', code: 'Digit4', altKey: true })).toBe(true);
  const tab = document.createElement('button');
  tab.id = 'sim-paso-resources';
  tab.setAttribute('aria-selected', 'true');
  mocks.panel.barraPasos!.append(tab);
  await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
  expect(document.activeElement).toBe(tab);
  tab.remove();
});

/** Start → XOR «Approved?» → Yes / No → end: one gateway that splits cases. */
const conCompuerta = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="D" targetNamespace="x"><bpmn:process id="Process_semilla" isExecutable="false">
<bpmn:startEvent id="Start_A"/><bpmn:exclusiveGateway id="Gw_A"/><bpmn:task id="Task_Si"/><bpmn:task id="Task_No"/><bpmn:endEvent id="End_A"/>
<bpmn:sequenceFlow id="F0" sourceRef="Start_A" targetRef="Gw_A"/><bpmn:sequenceFlow id="Flow_Si" name="Yes" sourceRef="Gw_A" targetRef="Task_Si"/>
<bpmn:sequenceFlow id="Flow_No" name="No" sourceRef="Gw_A" targetRef="Task_No"/><bpmn:sequenceFlow id="F3" sourceRef="Task_Si" targetRef="End_A"/><bpmn:sequenceFlow id="F4" sourceRef="Task_No" targetRef="End_A"/>
</bpmn:process></bpmn:definitions>`;

it('Routes turns the canvas percentages into fields that write 0.7/0.3; outside Simulate they go (Lote M, C4)', async () => {
  await reparsear(conCompuerta);
  await act(async () => mocks.panel.onPasoVisible!('times'));
  type Estado = { editable: boolean; repartos: { id: string }[]; onCambiar: (flujo: string, p: number | null) => void; onEnfocar: (g: string, f: string | null) => void };
  const ultimo = () => mocks.porcentajes.mock.calls.at(-1)![0] as Estado | null;
  expect(ultimo()!.editable).toBe(false);
  await act(async () => mocks.panel.onPasoVisible!('routes'));
  expect(ultimo()!.editable).toBe(true);
  expect(ultimo()!.repartos.map((r) => r.id)).toEqual(['Gw_A']);
  await act(async () => ultimo()!.onCambiar('Flow_Si', 70));
  await act(async () => ultimo()!.onCambiar('Flow_No', 30));
  expect(asIs()['Flow_Si']).toEqual({ probability: 0.7 });
  expect(asIs()['Flow_No']).toEqual({ probability: 0.3 });
  await act(async () => ultimo()!.onEnfocar('Gw_A', 'Flow_Si'));
  expect(mocks.seleccionar).toHaveBeenLastCalledWith('Flow_Si');
  await click(T.app.modos.modelar);
  expect(ultimo()).toBeNull();
});

it('the step labels follow the panel\'s step under each element and are cleared outside Simulate (Lote M, C1)', async () => {
  await reparsear(conCompuerta);
  await act(async () => mocks.panel.onPasoVisible!('times'));
  const ultima = () => mocks.etiquetasPaso.mock.calls.at(-1)![0] as { paso: string; ir: { nodes: object }; unidad: string } | null;
  expect(ultima()!.paso).toBe('times');
  expect(Object.keys(ultima()!.ir.nodes)).toContain('Task_Si');
  await act(async () => mocks.panel.onPasoVisible!('resources'));
  expect(ultima()!.paso).toBe('resources');
  await click(T.app.modos.resultados);
  expect(ultima()).toBeNull();
});

it('duplicating drops the selection, so the copy\'s next step is not filtered to the old element, and its first ▶ Simulate opens compared (Lote M, C5b)', async () => {
  await esperarReparse();
  await act(async () => mocks.onSeleccion('Flow_Si'));
  expect(mocks.panel.seleccion).toBe('Flow_Si');
  await act(async () => mocks.panel.onConteoProblemas!(0));
  await act(async () => container.querySelector<HTMLButtonElement>('.c5-subbarra .c5-duplicar')!.click());
  expect(mocks.panel.seleccion).toBeNull();
  expect(mocks.soltar).toHaveBeenLastCalledWith([]);
  await act(async () => container.querySelector<HTMLButtonElement>('.ejecutar')!.click());
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((listo) => { setTimeout(listo, 200); }); });
  expect(mocks.gate.mock.calls.map((c) => c[1])).toEqual(['as-is (copy).scenario.json', 'as-is.scenario.json']);
  expect(container.querySelector('[data-mock="comparar"]')!.textContent).toBe('AS-IS vs AS-IS (copy)');
});

// #572 (ADR-031): a `.lila` double-clicked with the installed PWA arrives through
// `window.launchQueue` and goes through the same door as Open.
describe('launchQueue (#572)', () => {
  /** Stubs `window.launchQueue`; `lanzar` plays Chromium handing the consumer a launch. */
  function colaDeLanzamiento() {
    let consumidor: ((params: { files: readonly unknown[] }) => void) | null = null;
    vi.stubGlobal('launchQueue', { setConsumer: (c: typeof consumidor) => { consumidor = c; } });
    return {
      lanzar: async (...files: unknown[]) => {
        await act(async () => { consumidor!({ files }); await new Promise((r) => setTimeout(r, 0)); });
      },
    };
  }
  const archivo = (name: string) => ({ kind: 'file', name, getFile: vi.fn() });

  it('a launched .lila opens like Open when nothing is unsaved', async () => {
    const cola = colaDeLanzamiento();
    const openHandle = vi.fn().mockResolvedValue(proyecto('p9', 'Lanzado'));
    session = { ...session, openHandle } as unknown as ProjectSessionStore;
    await remontar();
    const lila = archivo('Lanzado.lila');
    await cola.lanzar(lila);
    expect(openHandle).toHaveBeenCalledWith(lila);
    expect(container.textContent).toContain('Lanzado');
  });

  it('with unsaved changes it asks first, and opens the file after Discard', async () => {
    const cola = colaDeLanzamiento();
    const openHandle = vi.fn().mockResolvedValue(proyecto('p9', 'Lanzado'));
    session = { ...session, openHandle } as unknown as ProjectSessionStore;
    await remontar();
    await act(async () => mocks.changed());
    await cola.lanzar(archivo('Lanzado.lila'));
    expect(container.querySelector<HTMLDialogElement>('dialog.confirmar-reemplazo')?.open).toBe(true);
    expect(openHandle).not.toHaveBeenCalled();
    await click(T.app.descartar);
    expect(openHandle).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('Lanzado');
  });

  it('cold start: a launch queued before the canvas exists waits for the restored session, then opens once', async () => {
    // Chromium hands queued launches to the consumer as soon as it is set: before the canvas.
    const lila = archivo('Lanzado.lila');
    let consumidor: ((params: { files: readonly unknown[] }) => void) | null = null;
    vi.stubGlobal('launchQueue', { setConsumer: (c: typeof consumidor) => { consumidor = c; c!({ files: [lila] }); } });
    const openHandle = vi.fn().mockResolvedValue(proyecto('p9', 'Lanzado'));
    const restaurado = proyecto('p1', 'Restaurado');
    session = { ...session, openHandle, restoreSession: vi.fn(() => restaurado) } as unknown as ProjectSessionStore;
    // The restore holds the I/O lock for a while: the launch must wait for it, not be dropped.
    mocks.abrir.mockImplementationOnce(() => new Promise((ok) => setTimeout(() => ok(true), 400)));
    // The canvas holds the restored model: the startup reparse must not seed tasks into it.
    mocks.exportXml.mockResolvedValue(restaurado.model.xml);
    await remontar();
    expect(consumidor).not.toBeNull();
    expect(openHandle).not.toHaveBeenCalled();
    await vi.waitFor(async () => {
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      expect(openHandle).toHaveBeenCalledOnce();
      expect(container.textContent).toContain('Lanzado');
    }, { timeout: 3000 });
    expect(mocks.abrir).toHaveBeenNthCalledWith(1, restaurado.model.xml);
    expect(openHandle).toHaveBeenCalledWith(lila);
  });

  it('a second launch while the unsaved-changes dialog is up is refused; only the first file opens', async () => {
    const cola = colaDeLanzamiento();
    const openHandle = vi.fn().mockResolvedValue(proyecto('p9', 'Lanzado'));
    session = { ...session, openHandle } as unknown as ProjectSessionStore;
    await remontar();
    await act(async () => mocks.changed());
    const primero = archivo('Lanzado.lila');
    await cola.lanzar(primero);
    await cola.lanzar(archivo('Otro.lila'));
    expect(container.textContent).toContain(T.app.errorAbrirOcupado('Otro.lila'));
    expect(openHandle).not.toHaveBeenCalled();
    await click(T.app.descartar);
    expect(openHandle).toHaveBeenCalledOnce();
    expect(openHandle).toHaveBeenCalledWith(primero);
  });

  it('a plain launch with no files opens nothing', async () => {
    const cola = colaDeLanzamiento();
    const openHandle = vi.fn();
    session = { ...session, openHandle } as unknown as ProjectSessionStore;
    await remontar();
    await cola.lanzar();
    await cola.lanzar({ kind: 'directory', name: 'carpeta' });
    expect(openHandle).not.toHaveBeenCalled();
  });
});
